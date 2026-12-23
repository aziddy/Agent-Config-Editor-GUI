//! Which plugins Codex loads. The config's on/off switch isn't the whole answer: OpenAI's curated
//! plugins depend on how the user signs in.
//!
//! - Signed in with ChatGPT, Codex ignores `openai-curated` entries in the config and loads the
//!   plugins installed on the account instead, from its plugin cache. An account copy of `sites` or
//!   `visualize` also takes the place of the bundled one.
//! - Signed in with an API key, it leaves out both `openai-curated` and the account's plugins.
//! - An app of the ChatGPT account takes the place of a plugin's MCP server of the same name.

use super::Cx;
use crate::codex::plugins::{
    self, split_plugin_id, ACCOUNT_CURATED_MARKETPLACE, ACCOUNT_MARKETPLACES,
};
use crate::fsutil::read_text_opt;
use crate::model::{AppSettings, LoadStatus, McpServer, Plugin};
use crate::scan::{ScanCtx, ScanOut};
use serde::de::IgnoredAny;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::Path;

const CURATED_MARKETPLACE: &str = "openai-curated";
const API_CURATED_MARKETPLACE: &str = "openai-api-curated";
const BUNDLED_MARKETPLACE: &str = "openai-bundled";
/// Bundled plugins that step aside for the account's copy.
const REPLACED_WHEN_ON_ACCOUNT: [&str; 2] = ["sites", "visualize"];

/// What decides the sign-in type in `auth.json`. Only `auth_mode` is kept: for the credentials,
/// all that matters is whether they are there.
#[derive(Deserialize, Default)]
#[serde(default)]
struct AuthFile {
    auth_mode: Option<String>,
    personal_access_token: Option<IgnoredAny>,
    bedrock_api_key: Option<IgnoredAny>,
    bedrock_access_keys: Option<IgnoredAny>,
    #[serde(rename = "OPENAI_API_KEY")]
    openai_api_key: Option<IgnoredAny>,
}

impl AuthFile {
    fn uses_chatgpt(&self) -> bool {
        match self.auth_mode.as_deref() {
            Some(mode) => !matches!(mode, "apikey" | "bedrockApiKey" | "bedrockAccessKeys"),
            None => {
                self.personal_access_token.is_some()
                    || (self.bedrock_api_key.is_none()
                        && self.bedrock_access_keys.is_none()
                        && self.openai_api_key.is_none())
            }
        }
    }
}

/// Whether the user signs in with ChatGPT. `None` when the answer is in the system keychain.
fn chatgpt_sign_in(cx: &Cx<'_>) -> Option<bool> {
    let store = cx
        .user
        .get("cli_auth_credentials_store")
        .and_then(Value::as_str);
    let file = || {
        read_text_opt(&cx.homes.codex_home.join("auth.json"))
            .ok()
            .flatten()
            .and_then(|text| serde_json::from_str::<AuthFile>(&text).ok())
            .map(|auth| auth.uses_chatgpt())
    };
    match store {
        Some("keyring") => None,
        Some("auto") => file(),
        _ => Some(file().unwrap_or(false)),
    }
}

pub(super) struct PluginLoad {
    pub status: LoadStatus,
    pub why: String,
    /// Apps that take the place of the plugin's MCP servers of the same name.
    apps: HashSet<String>,
}

impl PluginLoad {
    pub fn on(&self) -> bool {
        self.status == LoadStatus::On
    }
}

pub(super) struct PluginRules {
    plugins: HashMap<String, PluginLoad>,
    /// The sign-in type couldn't be read, and some plugin depends on it.
    pub assumed_chatgpt: bool,
}

impl PluginRules {
    /// Adds the account's plugins to `out` when Codex would load them, then settles every plugin.
    pub fn resolve(cx: &Cx<'_>, settings: &AppSettings, out: &mut ScanOut) -> Self {
        let feature_off = |key: &str| {
            cx.effective_in("features", &[key])
                .filter(|(value, _)| value.as_bool() == Some(false))
                .map(|(_, file)| file)
        };
        let sign_in = chatgpt_sign_in(cx);
        let chatgpt = sign_in.unwrap_or(true);
        let plugins_off = feature_off("plugins");
        let from_account =
            chatgpt && plugins_off.is_none() && feature_off("remote_plugin").is_none();
        if from_account {
            let ctx = ScanCtx {
                homes: cx.homes,
                settings,
            };
            plugins::scan_account(&ctx, cx.config, out);
        }

        let on_account: HashSet<&str> = out
            .plugins
            .iter()
            .filter(|p| p.installed)
            .map(|p| split_plugin_id(&p.id))
            .filter(|(_, marketplace)| *marketplace == ACCOUNT_CURATED_MARKETPLACE)
            .map(|(name, _)| name)
            .collect();
        let load = |plugin: &Plugin| -> (LoadStatus, String) {
            let (name, marketplace) = split_plugin_id(&plugin.id);
            let account = ACCOUNT_MARKETPLACES.contains(&marketplace);
            if let Some(file) = &plugins_off {
                return (
                    LoadStatus::Off,
                    format!("Plugins are turned off as a whole: {file} sets plugins to false under [features]."),
                );
            }
            // The account decides for its own plugins, whatever the config says.
            if !(account && from_account) && plugin.enabled.enabled != Some(true) {
                return if plugin.installed {
                    (
                        LoadStatus::Off,
                        "Turned off under [plugins] in your config, so its skills and MCP servers don’t load.".to_string(),
                    )
                } else {
                    not_installed()
                };
            }
            let replaced = from_account
                && on_account.contains(name)
                && (marketplace == CURATED_MARKETPLACE
                    || (marketplace == BUNDLED_MARKETPLACE
                        && REPLACED_WHEN_ON_ACCOUNT.contains(&name)));
            if replaced {
                return (
                    LoadStatus::Replaced,
                    format!("You’re signed in with ChatGPT, so Codex uses the copy installed on your account, {name}@{ACCOUNT_CURATED_MARKETPLACE}, instead."),
                );
            }
            if marketplace == CURATED_MARKETPLACE && from_account {
                return (
                    LoadStatus::Skipped,
                    format!("You’re signed in with ChatGPT, so Codex takes OpenAI’s curated plugins from your account, not from your config. {name} isn’t installed on your account."),
                );
            }
            if !chatgpt && (marketplace == CURATED_MARKETPLACE || account) {
                return (
                    LoadStatus::Skipped,
                    format!("Codex loads plugins from {marketplace} only when you’re signed in with ChatGPT."),
                );
            }
            if chatgpt && marketplace == API_CURATED_MARKETPLACE {
                return (
                    LoadStatus::Skipped,
                    format!("Codex leaves out plugins from {marketplace} when you’re signed in with ChatGPT."),
                );
            }
            if !plugin.installed {
                return not_installed();
            }
            (
                LoadStatus::On,
                if account {
                    "Installed on your ChatGPT account. Its skills and MCP servers load in every project."
                } else {
                    "Turned on under [plugins] in your config. Its skills and MCP servers load in every project."
                }
                .to_string(),
            )
        };

        let plugins: HashMap<String, PluginLoad> = out
            .plugins
            .iter()
            .map(|plugin| {
                let (status, why) = load(plugin);
                let apps = match &plugin.install_path {
                    Some(path) if chatgpt && status == LoadStatus::On => {
                        plugins::app_names(Path::new(path)).into_iter().collect()
                    }
                    _ => HashSet::new(),
                };
                (plugin.id.clone(), PluginLoad { status, why, apps })
            })
            .collect();
        let assumed_chatgpt = sign_in.is_none()
            && out.plugins.iter().any(|p| {
                let (_, marketplace) = split_plugin_id(&p.id);
                [CURATED_MARKETPLACE, API_CURATED_MARKETPLACE].contains(&marketplace)
                    || ACCOUNT_MARKETPLACES.contains(&marketplace)
            });
        Self {
            plugins,
            assumed_chatgpt,
        }
    }

    pub fn get(&self, id: &str) -> Option<&PluginLoad> {
        self.plugins.get(id)
    }

    /// Why a skill of plugin `id` doesn't load; `None` when the plugin is on.
    pub fn skill_blocked(&self, id: &str) -> Option<(LoadStatus, String)> {
        match self.get(id) {
            Some(plugin) if plugin.on() => None,
            Some(plugin) if matches!(plugin.status, LoadStatus::Replaced | LoadStatus::Skipped) => {
                Some((
                    plugin.status,
                    format!(
                        "Comes with the {id} plugin, which Codex doesn’t load. {}",
                        plugin.why
                    ),
                ))
            }
            _ => Some((
                LoadStatus::Off,
                format!("Its plugin, {id}, is turned off or not installed."),
            )),
        }
    }

    pub fn server(&self, id: &str, server: &McpServer) -> (LoadStatus, String) {
        match self.get(id) {
            Some(plugin) if plugin.on() && server.enabled.enabled == Some(false) => (
                LoadStatus::Off,
                format!("Comes with the {id} plugin, which is on, but the server itself is off."),
            ),
            Some(plugin) if plugin.on() && plugin.apps.contains(&server.name) => (
                LoadStatus::Replaced,
                format!("Comes with the {id} plugin. Codex uses the {} app of your ChatGPT account instead of this server.", server.name),
            ),
            Some(plugin) if plugin.on() => (
                LoadStatus::On,
                format!("Comes with the {id} plugin, which is on."),
            ),
            Some(plugin)
                if matches!(plugin.status, LoadStatus::Replaced | LoadStatus::Skipped) =>
            {
                (
                    plugin.status,
                    format!("Comes with the {id} plugin, which Codex doesn’t load. {}", plugin.why),
                )
            }
            _ => (
                LoadStatus::Off,
                format!("Comes with the {id} plugin, which is off or not installed."),
            ),
        }
    }
}

fn not_installed() -> (LoadStatus, String) {
    (
        LoadStatus::NotInstalled,
        "Listed under [plugins] in your config, but its files aren’t in the plugin cache."
            .to_string(),
    )
}

/// The plugin comes from the user's ChatGPT account, not from the config.
pub(super) fn is_account_plugin(plugin: &Plugin) -> bool {
    ACCOUNT_MARKETPLACES.contains(&split_plugin_id(&plugin.id).1)
}
