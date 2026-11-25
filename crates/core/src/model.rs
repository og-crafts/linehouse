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
    /// "", socks5://host:port or http://host:port
    pub proxy: String,
    pub x11: bool,
    pub compress: bool,
    /// Write what the terminal shows to a file.
    pub log: bool,
    pub env: std::collections::BTreeMap<String, String>,
    pub baud: u32,
    /// "8N1", with x or h for flow control
    pub serial: String,
    pub view_only: bool,
    /// Sign in without network level authentication: the server is then not verified.
    pub rdp_allow_tls: bool,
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
            tmux_session: "linehouse".into(), shell: String::new(), password_id: None, passphrase_id: None, tunnels: vec![], proxy: String::new(), x11: false, compress: false, log: false, env: Default::default(), baud: 115_200, serial: "8N1".into(), view_only: false, rdp_allow_tls: false,
            extra: Default::default(),
        }
    }
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Kind { Ssh, Local, Telnet, Rlogin, Raw, Serial, Vnc, Rdp }
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum TmuxMode { Auto, Always, Off }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TunnelDef {
    pub id: String,
    #[serde(default)]
    pub name: String,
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
