//! Slash command data model and Discord protocol tables (permissions, contexts,
//! integration types, channel types, option kinds).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::locales::LocaleMap;

pub const DATA_KEY: &str = "slashCommands";
/// The side bar's folders for slash commands, in their order (kept while empty).
pub const FOLDERS_KEY: &str = "slashFolders";

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct SlashCommand {
    /// One word, or two or three for a subcommand: `"ticket open"`. A name that
    /// others continue (`"ticket"`, `"ticket admin"`) holds that command's or
    /// group's description and translations.
    pub name: String,
    pub description: String,
    /// The name and description in other languages (a subcommand's name is its last word).
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub locales: LocaleMap,
    pub options: Vec<SlashOption>,
    /// Permissions people need to see and use it (discord.js flag names); none: everyone.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub permissions: Vec<String>,
    /// Where it can be used: `"guild"`, `"botDm"`, `"privateChannel"`.
    pub contexts: Vec<String>,
    /// How the bot must be added for it: `"guild"` (to the server), `"user"` (to an
    /// account, so it works everywhere). None: Discord's default, servers.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub installs: Vec<String>,
    /// Only usable in age-restricted channels.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub nsfw: bool,
    /// The side bar folder it is listed in (on every entry of a command).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    /// Turned off: not registered with Discord, so it can't be used (on
    /// every entry of a command).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub disabled: bool,
    /// Older projects had one permission, and DMs on or off.
    #[doc(hidden)]
    #[serde(skip_serializing)]
    pub permission: String,
    #[doc(hidden)]
    #[serde(skip_serializing)]
    pub dm: bool,
}

impl SlashCommand {
    /// Brings commands saved by older versions up to date.
    pub fn upgrade(&mut self) {
        if self.permissions.is_empty() && !self.permission.is_empty() {
            self.permissions.push(std::mem::take(&mut self.permission));
        }
        if self.contexts.is_empty() {
            self.contexts = if self.dm {
                vec!["guild".into(), "botDm".into()]
            } else {
                vec!["guild".into()]
            };
        }
        for o in &mut self.options {
            // Text options used Max for their length.
            if o.kind == "string" {
                if o.max_length.is_none() {
                    o.max_length = o.max.map(|m| m.max(1.0) as u32);
                }
                (o.min, o.max) = (None, None);
            }
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct SlashOption {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub description: String,
    pub required: bool,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub locales: LocaleMap,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<Choice>,
    /// Numbers: the smallest and largest value allowed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    /// Text: the shortest and longest length allowed.
    #[serde(rename = "minLength", skip_serializing_if = "Option::is_none")]
    pub min_length: Option<u32>,
    #[serde(rename = "maxLength", skip_serializing_if = "Option::is_none")]
    pub max_length: Option<u32>,
    /// Channels: the kinds that can be picked; none: all.
    #[serde(rename = "channelTypes", skip_serializing_if = "Vec::is_empty")]
    pub channel_types: Vec<String>,
    /// Files (attachments): allowed file types (up to 10: image, video, audio, `.pdf`, MIME).
    #[serde(rename = "fileTypes", skip_serializing_if = "Vec::is_empty")]
    pub file_types: Vec<String>,
    /// Suggestions come from an Autocomplete block while people type.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub autocomplete: bool,
}

impl Default for SlashOption {
    fn default() -> Self {
        SlashOption {
            name: String::new(),
            kind: "string".into(),
            description: String::new(),
            required: false,
            locales: LocaleMap::new(),
            choices: Vec::new(),
            min: None,
            max: None,
            min_length: None,
            max_length: None,
            channel_types: Vec::new(),
            file_types: Vec::new(),
            autocomplete: false,
        }
    }
}

/// A fixed answer to an option: the name people see and the value the bot gets.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Choice {
    pub name: String,
    pub value: Value,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub locales: LocaleMap,
}

/// All 52 Discord permission flags with their discord.js flag names and bit positions.
pub const PERMISSION_BITS: [(&str, u32); 52] = [
    ("Administrator", 3),
    ("ManageGuild", 5),
    ("ManageRoles", 28),
    ("ManageChannels", 4),
    ("KickMembers", 1),
    ("BanMembers", 2),
    ("ModerateMembers", 40),
    ("ManageMessages", 13),
    ("ManageNicknames", 27),
    ("ManageWebhooks", 29),
    ("ManageThreads", 34),
    ("ManageEvents", 33),
    ("ManageGuildExpressions", 30),
    ("ViewAuditLog", 7),
    ("ViewGuildInsights", 19),
    ("ViewCreatorMonetizationAnalytics", 41),
    ("MentionEveryone", 17),
    ("CreateInstantInvite", 0),
    ("ChangeNickname", 26),
    ("ViewChannel", 10),
    ("SendMessages", 11),
    ("SendMessagesInThreads", 38),
    ("CreatePublicThreads", 35),
    ("CreatePrivateThreads", 36),
    ("EmbedLinks", 14),
    ("AttachFiles", 15),
    ("AddReactions", 6),
    ("UseExternalEmojis", 18),
    ("UseExternalStickers", 37),
    ("ReadMessageHistory", 16),
    ("SendTTSMessages", 12),
    ("SendVoiceMessages", 46),
    ("SendPolls", 49),
    ("PinMessages", 51),
    ("BypassSlowmode", 52),
    ("UseApplicationCommands", 31),
    ("UseExternalApps", 50),
    ("UseEmbeddedActivities", 39),
    ("CreateGuildExpressions", 43),
    ("CreateEvents", 44),
    ("Connect", 20),
    ("Speak", 21),
    ("Stream", 9),
    ("UseVAD", 25),
    ("PrioritySpeaker", 8),
    ("MuteMembers", 22),
    ("DeafenMembers", 23),
    ("MoveMembers", 24),
    ("RequestToSpeak", 32),
    ("UseSoundboard", 42),
    ("UseExternalSounds", 45),
    ("SetVoiceChannelStatus", 48),
];

/// Where a command can be used, with Discord's numeric context id.
pub const CONTEXT_CODES: [(&str, u64); 3] = [("guild", 0), ("botDm", 1), ("privateChannel", 2)];

/// How the bot must be installed for a command, with Discord's numeric integration type id.
pub const INSTALL_CODES: [(&str, u64); 2] = [("guild", 0), ("user", 1)];

/// Channel types selectable in slash command options and channel menus.
pub const CHANNEL_TYPE_CODES: [(&str, u64); 10] = [
    ("text", 0),
    ("voice", 2),
    ("category", 4),
    ("announcement", 5),
    ("announcementThread", 10),
    ("publicThread", 11),
    ("privateThread", 12),
    ("stage", 13),
    ("forum", 15),
    ("media", 16),
];

/// Application command option types (excluding subcommand/subcommand group).
pub const OPTION_KIND_CODES: [(&str, u64); 9] = [
    ("string", 3),
    ("integer", 4),
    ("number", 10),
    ("boolean", 5),
    ("user", 6),
    ("channel", 7),
    ("role", 8),
    ("mentionable", 9),
    ("attachment", 11),
];

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;
    use serde_json::json;

    #[test]
    fn permission_bits_are_unique_and_valid() {
        let mut names = HashSet::new();
        let mut bits = HashSet::new();
        for &(name, bit) in &PERMISSION_BITS {
            assert!(names.insert(name), "duplicate permission name: {name}");
            assert!(bits.insert(bit), "duplicate permission bit: {bit}");
            assert!(bit < 64, "bit out of u64 range: {name}={bit}");
        }
    }

    #[test]
    fn upgrades_legacy_slash_command() {
        let legacy = json!({
            "name": "say",
            "description": "Says text",
            "permission": "ManageMessages",
            "dm": true,
            "options": [{ "name": "text", "type": "string", "description": "t", "max": 200 }]
        });
        let mut cmd: SlashCommand = serde_json::from_value(legacy).unwrap();
        cmd.upgrade();
        assert_eq!(cmd.permissions, vec!["ManageMessages"]);
        assert_eq!(cmd.contexts, vec!["guild", "botDm"]);
        assert_eq!(cmd.options[0].max_length, Some(200));
        assert_eq!(cmd.options[0].max, None);
    }
}
