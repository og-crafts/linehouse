//! Making a key pair and putting the public half on a server.
use crate::{err, ssh::Conn, Error, Result};
use russh::keys::{key::safe_rng, ssh_key::LineEnding, Algorithm, PrivateKey};
use std::{io::Write, path::Path};

/// Writes `path` and `path.pub`; never replaces a file. Returns the public line.
pub fn generate(path: &Path, comment: &str, passphrase: &str) -> Result<String> {
    let bad = |e: russh::keys::ssh_key::Error| Error::Msg(e.to_string());
    let pubp = { let mut p = path.as_os_str().to_owned(); p.push(".pub"); std::path::PathBuf::from(p) };
    if path.exists() || pubp.exists() { return err(format!("{} already exists.", path.display())); }
    let mut k = PrivateKey::random(&mut safe_rng(), Algorithm::Ed25519).map_err(bad)?;
    k.set_comment(comment.chars().filter(|c| !c.is_control()).collect::<String>());
    let line = k.public_key().to_openssh().map_err(bad)?;
    let k = if passphrase.is_empty() { k } else { k.encrypt(&mut safe_rng(), passphrase).map_err(bad)? };
    if let Some(d) = path.parent() { std::fs::create_dir_all(d)?; }
    let mut o = std::fs::OpenOptions::new(); o.write(true).create_new(true);
    #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; o.mode(0o600); }
    o.open(path)?.write_all(k.to_openssh(LineEnding::LF).map_err(bad)?.as_bytes())?;
    std::fs::write(pubp, format!("{line}\n"))?;
    Ok(line)
}
/// Adds one public key to ~/.ssh/authorized_keys on the server, once.
pub async fn install(c: &Conn, line: &str) -> Result<()> {
    let line = line.trim();
    if line.contains(['\'', '\n', '\r']) || line.chars().any(char::is_control) || russh::keys::PublicKey::from_openssh(line).is_err() { return err("This is not one public key."); }
    let (code, _) = c.run(&format!("umask 077; mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && (grep -qxF '{line}' ~/.ssh/authorized_keys || {{ [ -z \"$(tail -c1 ~/.ssh/authorized_keys)\" ] || echo >> ~/.ssh/authorized_keys; echo '{line}' >> ~/.ssh/authorized_keys; }})")).await?;
    if code == Some(0) { Ok(()) } else { err("The server did not accept the change.") }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn makes_and_never_replaces() {
        let d = tempfile::tempdir().unwrap(); let p = d.path().join("k");
        let l = generate(&p, "me@here", "").unwrap();
        assert!(l.starts_with("ssh-ed25519 ") && l.ends_with("me@here"));
        russh::keys::load_secret_key(&p, None).unwrap();
        assert!(generate(&p, "", "").is_err());
        let q = d.path().join("q"); generate(&q, "", "open sesame").unwrap();
        assert!(russh::keys::load_secret_key(&q, None).is_err() && russh::keys::load_secret_key(&q, Some("open sesame")).is_ok());
    }
}
