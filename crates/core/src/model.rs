//! What is saved on disk. No secret is ever part of these types: they hold vault ids.
use serde::{Deserialize, Serialize};
pub const FORMAT: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Session {
    pub format: u32,
    pub id: String,
    pub name: String,
    pub folder: String,
    pub tags: Vec<String>,
    pub color: String,
    /// Commands sent to production hosts need a confirmation in multi-exec.
    pub production: bool,
    pub kind: Kind,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub key_path: String,
    pub use_agent: bool,
    pub agent_forward: bool,
    /// Session id of the jump host.
    pub jump: Option<String>,
    pub start_command: String,
    pub tmux: TmuxMode,
    pub tmux_session: String,
    pub shell: String,
    /// Vault entry ids, never values.
    pub password_id: Option<String>,
    pub passphrase_id: Option<String>,
    pub tunnels: Vec<TunnelDef>,
    /// Unknown fields from a newer version survive a save.
    #[serde(flatten)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}
impl Default for Session {
    fn default() -> Self {
        Session {
            format: FORMAT, id: String::new(), name: String::new(), folder: String::new(), tags: vec![], color: String::new(),
            production: false, kind: Kind::Ssh, host: String::new(), port: 22, user: String::new(), key_path: String::new(),
            use_agent: true, agent_forward: false, jump: None, start_command: String::new(), tmux: TmuxMode::Auto,
            tmux_session: "outreach".into(), shell: String::new(), password_id: None, passphrase_id: None, tunnels: vec![],
            extra: Default::default(),
        }
    }
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Kind { Ssh, Local }
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum TmuxMode { Auto, Always, Off }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TunnelDef {
    pub id: String,
    pub kind: TunnelKind,
    pub bind: String,
    pub bind_port: u16,
    #[serde(default)]
    pub to_host: String,
    #[serde(default)]
    pub to_port: u16,
    #[serde(default)]
    pub auto_start: bool,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum TunnelKind { Local, Remote, Dynamic }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Snippet { pub id: String, pub name: String, pub text: String }
