//! Linehouse core: sessions, secrets, SSH, tmux, files and tunnels. No UI and no Tauri.
pub mod files;
pub mod group;
pub mod host;
pub mod hostkeys;
pub mod import;
pub mod keys;
pub mod log;
pub mod model;
pub mod net;
pub mod places;
pub mod pty;
pub mod rdp;
pub mod servers;
pub mod ssh;
pub mod store;
pub mod sync;
pub mod term;
pub mod tmux;
pub mod tools;
pub mod tunnel;
pub mod vault;
pub mod x11;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Msg(String),
    #[error("The saved host key for {host} does not match. Expected {expected}, the server sent {got}.")]
    HostKeyChanged { host: String, expected: String, got: String },
    #[error("The host key was not accepted.")]
    HostKeyRefused,
    #[error("Sign-in failed. The server accepts: {0}")]
    Auth(String),
    #[error("The vault is locked.")]
    Locked,
    #[error("Wrong master password.")]
    WrongPassword,
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error("SSH: {0}")]
    Ssh(#[from] russh::Error),
    #[error("Key: {0}")]
    Key(#[from] russh::keys::Error),
    #[error("SFTP: {0}")]
    Sftp(#[from] russh_sftp::client::error::Error),
}
pub type Result<T> = std::result::Result<T, Error>;
pub fn err<T>(m: impl Into<String>) -> Result<T> {
    Err(Error::Msg(m.into()))
}
