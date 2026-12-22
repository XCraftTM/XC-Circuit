//! Uploading over SFTP (SSH). The server's key is trusted the first time and
//! kept (in `known_hosts`, a JSON file of "host:port" → fingerprint); a server
//! that later shows another key is refused, as it may not be the same server.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use russh::client;
use russh::keys::{HashAlg, PrivateKeyWithHashAlg};
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::FileAttributes;
use tokio::io::AsyncWriteExt;

use super::{Hosting, Remote};

pub(super) struct Sftp {
    runtime: tokio::runtime::Runtime,
    session: SftpSession,
    ssh: client::Handle<Keys>,
    /// The bot's folder, ending in "/" (empty: the login's own folder).
    base: String,
    created_dirs: HashSet<String>,
}

/// Checks the server's key against the one kept for it.
struct Keys {
    place: String,
    known_hosts: PathBuf,
    /// What happened: the key was new (and is now trusted), or it changed.
    note: Arc<Mutex<Option<KeyNote>>>,
}

enum KeyNote {
    New(String),
    Changed { was: String, now: String },
}

impl client::Handler for Keys {
    type Error = russh::Error;

    async fn check_server_key(&mut self, key: &russh::keys::PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        let now = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        let mut known = read_known(&self.known_hosts);
        match known.get(&self.place) {
            Some(was) if *was == now => Ok(true),
            Some(was) => {
                *self.note.lock().unwrap() = Some(KeyNote::Changed { was: was.clone(), now });
                Ok(false)
            }
            None => {
                known.insert(self.place.clone(), now.clone());
                let _ = write_known(&self.known_hosts, &known);
                *self.note.lock().unwrap() = Some(KeyNote::New(now));
                Ok(true)
            }
        }
    }
}

fn read_known(path: &Path) -> BTreeMap<String, String> {
    std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn write_known(path: &Path, known: &BTreeMap<String, String>) -> Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, serde_json::to_string_pretty(known)?)?;
    Ok(())
}

/// Forgets the key kept for a server, so the next connection trusts the one
/// it shows (after the server really got a new one).
pub fn forget_key(known_hosts: &Path, host: &str, port: u16) -> Result<()> {
    let mut known = read_known(known_hosts);
    known.remove(&format!("{host}:{port}"));
    write_known(known_hosts, &known)
}

impl Sftp {
    pub(super) fn open(h: &Hosting, password: Option<&str>, known_hosts: &Path, log: &mut dyn FnMut(String)) -> Result<Sftp> {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
        let host = h.host.trim().to_string();
        let port = h.port();
        let note = Arc::new(Mutex::new(None));
        let keys = Keys { place: format!("{host}:{port}"), known_hosts: known_hosts.to_path_buf(), note: note.clone() };
        let config = Arc::new(client::Config { inactivity_timeout: Some(Duration::from_secs(60)), ..Default::default() });
        log(format!("Connecting to {host}:{port} (SFTP) …"));
        let connected = runtime.block_on(async { tokio::time::timeout(Duration::from_secs(20), client::connect(config, (host.as_str(), port), keys)).await });
        let note = note.lock().unwrap().take();
        if let Some(KeyNote::Changed { was, now }) = &note {
            bail!(
                "{host} shows another key than before ({now}, it was {was}). That can mean it isn't your server. If the server really got a new key, choose Forget the server's key and upload again."
            );
        }
        let mut ssh = connected.map_err(|_| anyhow!("{host}:{port} didn't answer within 20 seconds"))?.with_context(|| format!("couldn't connect to {host}:{port}"))?;
        if let Some(KeyNote::New(key)) = note {
            log(format!("First connection to {host}: its key {key} is kept, to make sure it's the same server next time."));
        }
        let user = h.user.trim().to_string();
        let base = runtime.block_on(async {
            tokio::time::timeout(Duration::from_secs(30), async {
                let accepted = if h.key_file.trim().is_empty() {
                    ssh.authenticate_password(user.clone(), password.unwrap_or_default()).await?.success()
                } else {
                    let key = russh::keys::load_secret_key(h.key_file.trim(), password).map_err(|e| anyhow!("couldn't read the key file {}: {e}", h.key_file.trim()))?;
                    let hash = ssh.best_supported_rsa_hash().await?.flatten();
                    ssh.authenticate_publickey(user.clone(), PrivateKeyWithHashAlg::new(Arc::new(key), hash)).await?.success()
                };
                if !accepted {
                    bail!("{host} didn't accept the user name and {}", if h.key_file.trim().is_empty() { "password" } else { "key" });
                }
                Ok::<_, anyhow::Error>(())
            })
            .await
            .unwrap_or_else(|_| Err(anyhow!("{host} didn't finish logging in within 30 seconds")))
        });
        base?;
        let session = runtime
            // The time limit is made inside the runtime: tokio's timers need it.
            .block_on(async {
                tokio::time::timeout(Duration::from_secs(30), async {
                    let channel = ssh.channel_open_session().await?;
                    channel.request_subsystem(true, "sftp").await?;
                    SftpSession::new(channel.into_stream()).await.map_err(|e| anyhow!("{host} doesn't offer SFTP: {e}"))
                })
                .await
            })
            .unwrap_or_else(|_| Err(anyhow!("{host} didn't open SFTP within 30 seconds")))?;
        // The folder, made where it's missing.
        let (absolute, parts) = h.folder_parts();
        let mut path = if absolute { "/".to_string() } else { String::new() };
        runtime
            .block_on(async {
                tokio::time::timeout(Duration::from_secs(30), async {
                    for part in &parts {
                        path.push_str(part);
                        if !session.try_exists(path.clone()).await.unwrap_or(false) {
                            session.create_dir(path.clone()).await.map_err(|e| anyhow!("couldn't make the folder {path}: {e}"))?;
                        }
                        path.push('/');
                    }
                    Ok::<_, anyhow::Error>(())
                })
                .await
            })
            .unwrap_or_else(|_| Err(anyhow!("{host} didn't make the bot's folder within 30 seconds")))?;
        log(format!("Logged in to {host} as {user}."));
        Ok(Sftp { runtime, session, ssh, base: path, created_dirs: HashSet::new() })
    }
}

/// How long writing one file may take: a minute, and half a minute more for
/// each megabyte. A connection that stops answering doesn't hang the upload.
fn time_for(bytes: usize) -> Duration {
    Duration::from_secs(60 + 30 * (bytes as u64 / 1_048_576))
}

impl Remote for Sftp {
    /// Written beside the file, then put in its place: a bot running there
    /// never reads half a file, and a connection that drops leaves the old
    /// one whole.
    fn put(&mut self, name: &str, data: &[u8]) -> Result<()> {
        let mut dirs_to_create = Vec::new();
        if let Some((parent, _)) = name.rsplit_once('/') {
            let mut cur = self.base.clone();
            for part in parent.split('/').filter(|p| !p.is_empty()) {
                cur.push_str(part);
                if self.created_dirs.insert(cur.clone()) {
                    dirs_to_create.push(cur.clone());
                }
                cur.push('/');
            }
        }
        let path = format!("{}{name}", self.base);
        let temp = format!("{path}.xc-upload");
        let session = &self.session;
        let done = self.runtime.block_on(async {
            tokio::time::timeout(time_for(data.len()), async {
                for dir in dirs_to_create {
                    if !session.try_exists(dir.clone()).await.unwrap_or(false) {
                        session.create_dir(dir.clone()).await.map_err(|e| anyhow!("couldn't make the folder {dir}: {e}"))?;
                    }
                }
                let mut file = session.create(temp.clone()).await.map_err(|e| anyhow!("couldn't write {path}: {e}"))?;
                file.write_all(data).await?;
                file.shutdown().await?;
                // Keep uploaded secrets readable only by the remote owner.
                if name == ".env" {
                    let _ = session.set_metadata(temp.clone(), FileAttributes { permissions: Some(0o600), ..Default::default() }).await;
                }
                // Most servers don't rename onto a file that is there (SFTP 3):
                // then the old one goes first.
                if session.rename(temp.clone(), path.clone()).await.is_err() {
                    let _ = session.remove_file(path.clone()).await;
                    session.rename(temp.clone(), path.clone()).await.map_err(|e| anyhow!("couldn't put {path} in place: {e}"))?;
                }
                Ok::<_, anyhow::Error>(())
            })
            .await
        });
        match done {
            Ok(result) => result,
            Err(_) => bail!("writing {path} took too long: the connection may be gone"),
        }
    }

    fn finish(&mut self, _: &mut dyn FnMut(String)) -> Result<()> {
        self.runtime.block_on(async {
            let _ = self.session.close().await;
            let _ = self.ssh.disconnect(russh::Disconnect::ByApplication, "", "en").await;
        });
        Ok(())
    }
}
