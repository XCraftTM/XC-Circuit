//! The wire of a live session: a room at a relay (an XC Circuit Host, or
//! the public relay), with everything in it sealed between the apps.
//!
//! The relay passes messages on and can't read them: each one is packed
//! (deflate) and sealed with the session's key, which only travels in the
//! invitation, from person to person. One too big for the relay goes in
//! sealed parts, put together again at the other end.
//!
//! When the host's connection drops, the relay keeps the room for a while
//! and the host's wire takes it back (with the room's own key, which only
//! the host has); the guests are told to say hello again, and catch up.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, Sender, TryRecvError, channel};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Result, anyhow, bail};
use base64::Engine;
use serde_json::{Value, json};

use crate::host_link::VaultKey;
use crate::hosting::calagopus::connect_socket;

/// The relay everyone can use, for people without a host of their own.
pub const PUBLIC_RELAY: &str = "https://xcrelay.xcrafttm.dev";
/// What an invitation starts with.
const SCHEME: &str = "xc-live:";
/// The most a relay passes on in one message, with room to spare.
const MOST: usize = 240 * 1024;
/// A message bigger than that goes in parts of this many packed bytes: a
/// part sealed stays under `MOST` even when nothing of it packs.
const PART: usize = 120 * 1024;
/// The most parts one message may have, max total packed size (16 MB), and
/// how many messages in parts one sender may have on their way at once.
const MOST_PARTS: usize = 256;
const MAX_PART_BYTES: usize = PART + 1024;
const MAX_MESSAGE_PACKED: usize = 16 * 1024 * 1024;
const ON_THE_WAY_PER_PEER: usize = 4;
/// Nothing at all from the relay for this long (it pings every 30 s and
/// answers ours): the connection is gone, whatever the system says.
const QUIET: Duration = Duration::from_secs(75);
/// How long the host tries to get its room back after a dropped
/// connection (the relay keeps it a minute).
const HOST_AWAY: Duration = Duration::from_secs(55);

/// What the wire says.
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    /// The host's room is open: the invitation to pass on.
    Opened { invite: String },
    /// This guest is in the room; or, after the host was away, the host is
    /// back (and wants to hear hello again).
    Joined,
    /// A guest came (`on`) or went.
    Peer { id: String, on: bool },
    /// A message, opened: from the guest `id`, or from `host`.
    From { id: String, data: Value },
    /// The host's connection dropped: it is trying to get back (`why`).
    Away { why: String },
    /// The host is back in its room.
    Back,
    /// A guest: the host's connection dropped; the relay waits for them.
    HostAway,
    /// Something couldn't be sent, but the session goes on.
    Trouble { why: String },
    /// The session is over: the host ended it, or the connection is gone.
    Closed { why: String },
}

enum Out {
    /// To one guest, or to everyone (`None`). A guest's goes to the host.
    To(Option<String>, Value),
    Kick(String),
    Leave,
}

/// One end of a session. Dropping it leaves the room.
pub struct Wire {
    out: Sender<Out>,
    events: Receiver<Event>,
}

impl Wire {
    /// A disconnected wire that never opens a socket (for offline UI tests/screenshots).
    pub fn offline() -> Wire {
        let (out, _rx) = channel();
        let (_tx, events) = channel();
        Wire { out, events }
    }
}

/// Called from the wire's thread whenever an event arrives: the window
/// draws again then, instead of looking every few milliseconds.
pub type Wake = Arc<dyn Fn() + Send + Sync>;

/// An invitation taken apart: the relay, the room, and the session's key.
pub fn read_invite(invite: &str) -> Result<(String, String, VaultKey)> {
    let rest = invite.trim().strip_prefix(SCHEME).ok_or_else(|| anyhow!("That isn't an invitation: one starts with {SCHEME}"))?;
    let (place, key) = rest.rsplit_once('#').ok_or_else(|| anyhow!("The invitation isn't complete: copy all of it."))?;
    let (relay, room) = place.rsplit_once('/').ok_or_else(|| anyhow!("The invitation isn't complete: copy all of it."))?;
    if !relay.starts_with("https://") && !relay.starts_with("http://") {
        bail!("The invitation isn't complete: copy all of it.");
    }
    Ok((relay.to_string(), room.to_string(), VaultKey::from_recovery_code(key).map_err(|_| anyhow!("The invitation isn't complete: copy all of it."))?))
}

fn write_invite(relay: &str, room: &str, key: &VaultKey) -> String {
    format!("{SCHEME}{}/{room}#{}", relay.trim_end_matches('/'), key.recovery_code().replace('-', ""))
}

fn deflate(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut packed = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::fast());
    packed.write_all(bytes)?;
    Ok(packed.finish()?)
}

/// Directional AEAD AAD binding room, sender, and recipient so a relay cannot
/// reflect a guest's ciphertext as the host or copy one guest's Welcome (with
/// their ticket) to another guest.
fn wire_aad(room: &str, sender: &str, target: &str) -> Vec<u8> {
    format!("xc-live-v1:{room}:{sender}:{target}").into_bytes()
}

/// A message packed and sealed: one piece, or several parts when it is
/// too big for one message at the relay. `next` numbers messages in parts.
fn pack(key: &VaultKey, data: &Value, aad: &[u8], seq: &mut u64, next: &mut u64) -> Result<Vec<String>> {
    *seq += 1;
    let envelope = json!({ "xcSeq": *seq, "v": data });
    let packed = deflate(envelope.to_string().as_bytes())?;
    let sealed = key.seal_aad(&packed, aad)?;
    if sealed.len() <= MOST {
        return Ok(vec![sealed]);
    }
    if packed.len() > MAX_MESSAGE_PACKED {
        bail!("That is too much for a session (a workspace of many megabytes).");
    }
    let n = packed.len().div_ceil(PART);
    if n > MOST_PARTS {
        bail!("That is too much for a session (a workspace of many megabytes).");
    }
    *next += 1;
    let id = *next;
    packed
        .chunks(PART)
        .enumerate()
        .map(|(i, chunk)| {
            let part = json!({ "xcPart": { "id": id, "i": i, "n": n, "d": base64::engine::general_purpose::STANDARD.encode(chunk) } });
            let sealed = key.seal_aad(&deflate(part.to_string().as_bytes())?, aad)?;
            if sealed.len() > MOST {
                bail!("A part of a message came out too big.");
            }
            Ok(sealed)
        })
        .collect()
}

fn inflate(packed: &[u8]) -> Result<Value> {
    let mut text = String::new();
    flate2::read::DeflateDecoder::new(packed).take(64 * 1024 * 1024).read_to_string(&mut text)?;
    Ok(serde_json::from_str(&text)?)
}

fn unpack(key: &VaultKey, sealed: &str, aad: &[u8]) -> Result<Value> {
    let packed = key.open_aad(sealed, aad).map_err(|_| anyhow!("A message couldn't be opened: it isn't from this session."))?;
    inflate(&packed)
}

/// Unwraps the replay-protected envelope `{ xcSeq, v }`, rejecting replayed or
/// out-of-order sequence numbers from the same `(from, channel)` stream.
fn unwrap_seq(seen: &mut HashMap<(String, bool), u64>, from: &str, targeted: bool, value: Value) -> Option<Value> {
    let seq = value.get("xcSeq").and_then(Value::as_u64)?;
    let last = seen.entry((from.to_string(), targeted)).or_insert(0);
    if seq <= *last {
        return None;
    }
    *last = seq;
    value.get("v").cloned()
}

/// Buffered multi-part message: total bytes and received chunks.
type PendingParts = (usize, Vec<Option<Vec<u8>>>);

/// Messages in parts on their way: by who sent them and their number.
#[derive(Default)]
struct Parts {
    waiting: HashMap<(String, u64), PendingParts>,
}

impl Parts {
    /// Takes an opened message. A whole one comes back as it is; a part
    /// comes back as the whole message once its last part is here.
    fn take(&mut self, from: &str, data: Value) -> Option<Value> {
        let Some(part) = data.get("xcPart") else { return Some(data) };
        let (Some(id), Some(i), Some(n), Some(d)) = (part["id"].as_u64(), part["i"].as_u64(), part["n"].as_u64(), part["d"].as_str()) else { return None };
        let (i, n) = (i as usize, n as usize);
        if n == 0 || n > MOST_PARTS || i >= n {
            return None;
        }
        let bytes = base64::engine::general_purpose::STANDARD.decode(d).ok()?;
        if bytes.len() > MAX_PART_BYTES {
            return None;
        }
        let key = (from.to_string(), id);
        if !self.waiting.contains_key(&key) {
            // Evict only the oldest in-flight message for THIS sender so one
            // peer cannot starve other peers' chunked transfers.
            let mut mine: Vec<u64> = self.waiting.keys().filter(|(s, _)| s == from).map(|(_, id)| *id).collect();
            if mine.len() >= ON_THE_WAY_PER_PEER {
                mine.sort_unstable();
                if let Some(&oldest) = mine.first() {
                    self.waiting.remove(&(from.to_string(), oldest));
                }
            }
        }
        let (total_bytes, pieces) = self.waiting.entry(key.clone()).or_insert_with(|| (0, vec![None; n]));
        if pieces.len() != n {
            *total_bytes = 0;
            *pieces = vec![None; n];
        }
        let prev_len = pieces[i].as_ref().map_or(0, Vec::len);
        let next_total = total_bytes.saturating_sub(prev_len).saturating_add(bytes.len());
        if next_total > MAX_MESSAGE_PACKED {
            self.waiting.remove(&key);
            return None;
        }
        *total_bytes = next_total;
        pieces[i] = Some(bytes);
        if pieces.iter().any(Option::is_none) {
            return None;
        }
        let whole: Vec<u8> = self.waiting.remove(&key)?.1.into_iter().flatten().flatten().collect();
        inflate(&whole).ok()
    }
}

impl Wire {
    /// Opens a room at `relay` as its host. [`Event::Opened`] brings the
    /// invitation.
    pub fn host(relay: &str, wake: Wake) -> Result<Wire> {
        let key = VaultKey::new()?;
        Wire::start(relay.trim().trim_end_matches('/').to_string(), None, key, wake)
    }

    /// Joins the session an invitation is for.
    pub fn join(invite: &str, wake: Wake) -> Result<Wire> {
        let (relay, room, key) = read_invite(invite)?;
        Wire::start(relay, Some(room), key, wake)
    }

    fn start(relay: String, room: Option<String>, key: VaultKey, wake: Wake) -> Result<Wire> {
        if !relay.starts_with("https://") && !relay.starts_with("http://") {
            bail!("A relay's address starts with https://");
        }
        let (out, outgoing) = channel::<Out>();
        let (tell, events) = channel::<Event>();
        thread::spawn(move || {
            let say = |e: Event| {
                let _ = tell.send(e);
                wake();
            };
            let why = match run(&relay, room, &key, &outgoing, &say) {
                Ok(()) => String::new(),
                Err(e) => format!("{e:#}"),
            };
            say(Event::Closed { why });
        });
        Ok(Wire { out, events })
    }

    /// Sends to one guest, or to all (`None`). A guest's goes to the host.
    pub fn send(&self, to: Option<&str>, data: Value) {
        let _ = self.out.send(Out::To(to.map(str::to_string), data));
    }

    /// The host sends a guest away.
    pub fn kick(&self, id: &str) {
        let _ = self.out.send(Out::Kick(id.to_string()));
    }

    /// What arrived since the last call.
    pub fn events(&self) -> Vec<Event> {
        let mut all = Vec::new();
        loop {
            match self.events.try_recv() {
                Ok(e) => all.push(e),
                Err(TryRecvError::Empty) => return all,
                Err(TryRecvError::Disconnected) => return all,
            }
        }
    }
}

impl Drop for Wire {
    fn drop(&mut self) {
        let _ = self.out.send(Out::Leave);
    }
}

/// How one connection to the relay ended.
enum End {
    /// The window left the session, or the relay closed the room.
    Done,
    /// The connection broke: worth trying again (the host).
    Cut(anyhow::Error),
    /// The relay refused: trying again won't help.
    Over(anyhow::Error),
}

/// What a connection keeps across connections: the room, our relay id, and
/// the host's key to get the room back.
struct Room {
    hosting: bool,
    id: Option<String>,
    me: Option<String>,
    reclaim: Option<String>,
}

fn run(relay: &str, room: Option<String>, key: &VaultKey, outgoing: &Receiver<Out>, say: &dyn Fn(Event)) -> Result<()> {
    let mut room = Room { hosting: room.is_none(), id: room, me: None, reclaim: None };
    let mut parts = Parts::default();
    let mut seen_seq: HashMap<(String, bool), u64> = HashMap::new();
    let mut send_seq = 0u64;
    let mut next = 0u64;
    let mut away_since: Option<Instant> = None;
    loop {
        let cut = match serve(relay, &mut room, key, outgoing, say, &mut parts, &mut seen_seq, &mut send_seq, &mut next, &mut away_since) {
            End::Done => return Ok(()),
            End::Over(e) => return Err(e),
            End::Cut(e) => e,
        };
        // Only the host gets its room back, once it had one.
        if !room.hosting || room.reclaim.is_none() {
            return Err(cut);
        }
        let since = *away_since.get_or_insert_with(|| {
            say(Event::Away { why: format!("{cut:#}") });
            Instant::now()
        });
        if since.elapsed() > HOST_AWAY {
            return Err(cut);
        }
        // A moment between tries; meanwhile what the window sends is
        // dropped (the guests catch up when the host is back), unless it
        // leaves.
        for _ in 0..20 {
            loop {
                match outgoing.try_recv() {
                    Ok(Out::Leave) | Err(TryRecvError::Disconnected) => return Ok(()),
                    Ok(_) => {}
                    Err(TryRecvError::Empty) => break,
                }
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn serve(
    relay: &str,
    room: &mut Room,
    key: &VaultKey,
    outgoing: &Receiver<Out>,
    say: &dyn Fn(Event),
    parts: &mut Parts,
    seen_seq: &mut HashMap<(String, bool), u64>,
    send_seq: &mut u64,
    next: &mut u64,
    away_since: &mut Option<Instant>,
) -> End {
    let mut socket = match connect_socket(&format!("{relay}/ws")) {
        Ok(s) => s,
        Err(e) => return End::Cut(anyhow!("Couldn't reach the relay at {relay}: {e:#}")),
    };
    let send = |socket: &mut tungstenite::WebSocket<_>, message: Value| socket.send(tungstenite::Message::text(message.to_string())).map_err(|e| anyhow!("The connection to the relay broke: {e}"));
    macro_rules! cut {
        ($e:expr) => {
            match $e {
                Ok(v) => v,
                Err(e) => return End::Cut(e),
            }
        };
    }
    let mut asked = false;
    let mut last_ping = Instant::now();
    let mut heard = Instant::now();
    let mut deferred: Vec<(Option<String>, Value)> = Vec::new();
    loop {
        // What the window wants sent. Leave/Disconnected is handled immediately
        // even before `opened`/`joined` arrives; messages wait until the room & id are known.
        let mut ready = Vec::new();
        if room.id.is_some() && room.me.is_some() && !deferred.is_empty() {
            ready.append(&mut deferred);
        }
        loop {
            match outgoing.try_recv() {
                Ok(Out::Leave) | Err(TryRecvError::Disconnected) => {
                    let _ = send(&mut socket, json!({ "t": "leave" }));
                    let _ = socket.close(None);
                    return End::Done;
                }
                Ok(Out::Kick(id)) => cut!(send(&mut socket, json!({ "t": "kick", "id": id }))),
                Ok(Out::To(to, data)) => {
                    if room.id.is_some() && room.me.is_some() {
                        ready.push((to, data));
                    } else if deferred.len() < 64 {
                        deferred.push((to, data));
                    }
                }
                Err(TryRecvError::Empty) => break,
            }
        }
        if let (Some(room_id), Some(me)) = (room.id.as_deref(), room.me.as_deref()) {
            for (to, data) in ready {
                let target = if room.hosting { to.as_deref().unwrap_or("*") } else { "host" };
                let aad = wire_aad(room_id, me, target);
                match pack(key, &data, &aad, send_seq, next) {
                    Ok(sealed) => {
                        for piece in sealed {
                            cut!(send(&mut socket, match &to {
                                Some(id) => json!({ "t": "to", "id": id, "data": piece }),
                                None => json!({ "t": "to", "data": piece }),
                            }));
                        }
                    }
                    // The session goes on without this one message.
                    Err(e) => say(Event::Trouble { why: format!("{e:#}") }),
                }
            }
        }
        // A sign of life: proxies cut connections that say nothing.
        if last_ping.elapsed() > Duration::from_secs(25) {
            cut!(send(&mut socket, json!({ "t": "ping" })));
            last_ping = Instant::now();
        }
        if heard.elapsed() > QUIET {
            return End::Cut(anyhow!("The relay stopped answering."));
        }
        let text = match socket.read() {
            Ok(message) => {
                heard = Instant::now();
                match message {
                    tungstenite::Message::Text(text) => text,
                    tungstenite::Message::Close(_) => return End::Cut(anyhow!("The relay closed the connection.")),
                    _ => continue,
                }
            }
            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,
            Err(e) => return End::Cut(anyhow!("The connection to the relay broke: {e}")),
        };
        let v: Value = serde_json::from_str(&text).unwrap_or_default();
        match v["t"].as_str().unwrap_or_default() {
            // The relay says what it is first: then the room is asked for
            // (or, for a host back after a dropped connection, asked back).
            "status" if !asked => {
                if v["name"] != "xc-circuit-host" {
                    return End::Over(anyhow!("That address answers, but not as an XC Circuit relay."));
                }
                asked = true;
                let ask = match (&room.id, &room.reclaim) {
                    (Some(id), Some(reclaim)) if room.hosting => json!({ "t": "reopen", "room": id, "key": reclaim }),
                    (Some(id), _) if !room.hosting => json!({ "t": "join", "room": id }),
                    _ => json!({ "t": "open" }),
                };
                cut!(send(&mut socket, ask));
            }
            "opened" => {
                let id = v["room"].as_str().unwrap_or_default().to_string();
                if away_since.take().is_some() {
                    say(Event::Back);
                }
                room.reclaim = v["key"].as_str().map(str::to_string).filter(|k| !k.is_empty());
                room.me = Some("host".into());
                say(Event::Opened { invite: write_invite(relay, &id, key) });
                room.id = Some(id);
            }
            // A guest: in the room, or the host is back in it.
            "joined" => {
                if let Some(you) = v["you"].as_str().filter(|s| !s.is_empty()) {
                    room.me = Some(you.to_string());
                }
                say(Event::Joined);
            }
            "back" => say(Event::Joined),
            "away" => say(Event::HostAway),
            "peer" => say(Event::Peer { id: v["id"].as_str().unwrap_or_default().into(), on: v["on"].as_bool().unwrap_or(false) }),
            "from" => {
                let from = v["id"].as_str().unwrap_or_default().to_string();
                let (Some(room_id), Some(me), Some(sealed)) = (room.id.as_deref(), room.me.as_deref(), v["data"].as_str()) else {
                    continue;
                };
                // Directional AAD verification: host accepts only `<guest>:host`;
                // guest accepts only `host:<me>` (targeted) or `host:*` (broadcast).
                let opened = if room.hosting {
                    unpack(key, sealed, &wire_aad(room_id, &from, "host")).ok().map(|d| (d, true))
                } else if from == "host" {
                    unpack(key, sealed, &wire_aad(room_id, "host", me))
                        .ok()
                        .map(|d| (d, true))
                        .or_else(|| unpack(key, sealed, &wire_aad(room_id, "host", "*")).ok().map(|d| (d, false)))
                } else {
                    None
                };
                if let Some((raw, targeted)) = opened
                    && let Some(whole) = parts.take(&from, raw)
                    && let Some(data) = unwrap_seq(seen_seq, &from, targeted, whole)
                {
                    say(Event::From { id: from, data });
                }
            }
            "closed" => return End::Done,
            "error" => return End::Over(anyhow!("{}", v["why"].as_str().unwrap_or("The relay refused."))),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invitations_and_sealed_messages() {
        let key = VaultKey::new().unwrap();
        let invite = write_invite("https://xcrelay.xcrafttm.dev/", "0123abcd", &key);
        assert!(invite.starts_with("xc-live:https://xcrelay.xcrafttm.dev/0123abcd#") && !invite.contains(' '), "{invite}");
        let (relay, room, read) = read_invite(&format!("  {invite}\n")).unwrap();
        assert!(relay == "https://xcrelay.xcrafttm.dev" && room == "0123abcd" && read == key);
        for bad in ["", "https://xcrelay.xcrafttm.dev/room#key", "xc-live:room#key", &invite[..invite.len() - 5], "xc-live:https://relay/room"] {
            assert!(read_invite(bad).is_err(), "{bad}");
        }
        // Packed and sealed: small, unreadable, bound to sender/recipient, and replay-checked.
        let mut seq = 0;
        let mut next = 0;
        let aad = wire_aad("0123abcd", "host", "g1");
        let data = json!({ "m": "update", "state": { "nodes": "x".repeat(50_000) } });
        let sealed = pack(&key, &data, &aad, &mut seq, &mut next).unwrap();
        assert!(sealed.len() == 1 && sealed[0].len() < 2000 && !sealed[0].contains("update"), "{}", sealed[0].len());
        let mut seen = HashMap::new();
        let opened = unpack(&key, &sealed[0], &aad).unwrap();
        assert_eq!(unwrap_seq(&mut seen, "host", true, opened.clone()), Some(data.clone()));
        // Replay is rejected.
        assert_eq!(unwrap_seq(&mut seen, "host", true, opened), None);
        // Wrong AAD (another guest or reversed direction) and wrong key fail to open.
        assert!(unpack(&key, &sealed[0], &wire_aad("0123abcd", "host", "g2")).is_err());
        assert!(unpack(&key, &sealed[0], &wire_aad("0123abcd", "g1", "host")).is_err());
        assert!(unpack(&VaultKey::new().unwrap(), &sealed[0], &aad).is_err());
    }

    /// A message bigger than the relay passes on goes in parts, each small
    /// enough, and comes out whole once the last part is in, whatever the
    /// order; parts from two senders don't mix.
    #[test]
    fn big_messages_go_in_parts() {
        let key = VaultKey::new().unwrap();
        let mut seq = 0;
        let mut next = 0;
        let aad = wire_aad("room1", "host", "*");
        // Random letters: nothing to pack, about a megabyte.
        let noise: String = (0..12_000).map(|_| VaultKey::new().unwrap().to_text()).collect();
        let data = json!({ "m": "welcome", "docs": { "main": noise } });
        let sealed = pack(&key, &data, &aad, &mut seq, &mut next).unwrap();
        assert!(sealed.len() > 2 && sealed.iter().all(|s| s.len() <= MOST), "{} parts", sealed.len());
        let mut parts = Parts::default();
        let opened: Vec<Value> = sealed.iter().map(|s| unpack(&key, s, &aad).unwrap()).collect();
        let mut order: Vec<usize> = (0..opened.len()).collect();
        order.reverse();
        let (last, rest) = order.split_last().unwrap();
        for i in rest {
            assert_eq!(parts.take("a", opened[*i].clone()), None, "not whole yet");
            assert_eq!(parts.take("b", opened[*i].clone()), None);
        }
        let mut seen = HashMap::new();
        assert_eq!(unwrap_seq(&mut seen, "a", false, parts.take("a", opened[*last].clone()).unwrap()), Some(data.clone()));
        assert_eq!(unwrap_seq(&mut seen, "b", false, parts.take("b", opened[*last].clone()).unwrap()), Some(data));
        assert!(parts.waiting.is_empty());
        // A whole message passes straight through.
        assert_eq!(parts.take("a", json!({ "m": "hello" })), Some(json!({ "m": "hello" })));
    }

    /// Through a running relay (`XC_RELAY_TEST` is its address): a host, a
    /// guest, and a stranger with another key. Skipped without one.
    #[test]
    fn a_session_over_a_relay() {
        let Ok(relay) = std::env::var("XC_RELAY_TEST") else { return };
        let next = |wire: &Wire| -> Event {
            for _ in 0..200 {
                if let Some(e) = wire.events().into_iter().next() {
                    return e;
                }
                thread::sleep(Duration::from_millis(50));
            }
            panic!("nothing came");
        };
        let wake: Wake = Arc::new(|| {});
        let host = Wire::host(&relay, wake.clone()).unwrap();
        let Event::Opened { invite } = next(&host) else { panic!("not opened") };
        let guest = Wire::join(&invite, wake.clone()).unwrap();
        assert_eq!(next(&guest), Event::Joined);
        let Event::Peer { id, on: true } = next(&host) else { panic!("no guest") };
        guest.send(None, json!({ "m": "hello", "name": "Grace" }));
        assert_eq!(next(&host), Event::From { id: id.clone(), data: json!({ "m": "hello", "name": "Grace" }) });
        host.send(Some(&id), json!({ "big": "y".repeat(300_000) }));
        let Event::From { id: from, data } = next(&guest) else { panic!("nothing from the host") };
        assert!(from == "host" && data["big"].as_str().unwrap().len() == 300_000);
        // Too big for one message at the relay (random, so it doesn't pack):
        // in parts, and whole again at the guest's.
        let noise: String = (0..12_000).map(|_| VaultKey::new().unwrap().to_text()).collect();
        host.send(Some(&id), json!({ "noise": noise }));
        let Event::From { data, .. } = next(&guest) else { panic!("nothing big from the host") };
        assert_eq!(data["noise"].as_str(), Some(noise.as_str()));
        host.send(None, json!("to all"));
        assert_eq!(next(&guest), Event::From { id: "host".into(), data: json!("to all") });
        // The host leaves: over for the guest.
        drop(host);
        assert!(matches!(next(&guest), Event::Closed { .. }));
        assert!(matches!(next(&Wire::join(&invite, wake).unwrap()), Event::Closed { why } if why.contains("isn't open")));
    }
}
