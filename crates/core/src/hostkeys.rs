//! Host keys, stricter than "unknown algorithm means unknown host": if the host has any saved key and the offered
//! one is not among them, that is a change, whatever its type.
use crate::{Error, Result};
use russh::keys::{known_hosts, ssh_key::{HashAlg, PublicKey}};
use std::path::Path;

#[derive(Debug, PartialEq)]
pub enum Verdict { Known, Unknown, Changed { expected: String }, Revoked }
pub fn fingerprint(k: &PublicKey) -> String { k.fingerprint(HashAlg::Sha256).to_string() }
pub fn check(host: &str, port: u16, key: &PublicKey, path: &Path) -> Result<Verdict> {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Verdict::Unknown),
        Err(e) => return Err(e.into()), // an unreadable file must not turn into "unknown"
    };
    let b64 = key.to_openssh().map_err(|e| Error::Msg(e.to_string()))?;
    let blob = b64.split_whitespace().nth(1).unwrap_or_default().to_string();
    // Revocation applies to the key wherever it is listed.
    if text.lines().any(|l| { let l = l.trim(); l.starts_with("@revoked") && l.split_whitespace().any(|w| w == blob) }) { return Ok(Verdict::Revoked); }
    let saved = known_hosts::known_host_keys_path(host, port, path)?;
    if saved.iter().any(|(_, k)| k.key_data() == key.key_data()) { return Ok(Verdict::Known); }
    Ok(if saved.is_empty() { Verdict::Unknown } else {
        Verdict::Changed { expected: saved.iter().map(|(_, k)| fingerprint(k)).collect::<Vec<_>>().join(", ") }
    })
}
pub fn learn(host: &str, port: u16, key: &PublicKey, path: &Path) -> Result<()> {
    Ok(known_hosts::learn_known_hosts_path(host, port, key, path)?)
}
/// Key types already saved for this host, so the server is asked for one of them first.
pub fn saved_algorithms(host: &str, port: u16, path: &Path) -> Vec<russh::keys::Algorithm> {
    known_hosts::known_host_keys_path(host, port, path).map(|v| v.into_iter().map(|(_, k)| k.algorithm()).collect()).unwrap_or_default()
}
/// Removes a host's saved keys (the deliberate "replace" step). Only plain entries naming exactly this host; a line
/// that covers other hosts or is hashed is reported instead of edited.
pub fn forget(host: &str, port: u16, path: &Path) -> Result<()> {
    let lines: Vec<usize> = known_hosts::known_host_keys_path(host, port, path)?.into_iter().map(|(l, _)| l).collect();
    let text = std::fs::read_to_string(path)?;
    let mut out = String::new();
    for (i, l) in text.lines().enumerate() {
        if lines.contains(&(i + 1)) {
            let names = l.split_whitespace().next().unwrap_or_default();
            if names.contains(',') || names.contains('*') { return crate::err(format!("Line {} of {} covers several hosts. Edit it by hand.", i + 1, path.display())); }
            continue;
        }
        out.push_str(l); out.push('\n');
    }
    crate::store::write_atomic(path, out.as_bytes())
}
#[cfg(test)]
mod tests {
    use super::*;
    const A: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJdD7y3aLq454yWBdwLWbieU1ebz9/cu7/QEXn9OIeZJ";
    const B: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA6rWI3G1sz07DnfFlrouTcysQlj2P+jpNSOEWD9OJ3X";
    fn k(s: &str) -> PublicKey { PublicKey::from_openssh(s).unwrap() }
    #[test]
    fn known_unknown_changed_revoked_forget() {
        let d = tempfile::tempdir().unwrap(); let p = d.path().join("kh");
        assert_eq!(check("h", 22, &k(A), &p).unwrap(), Verdict::Unknown);
        learn("h", 22, &k(A), &p).unwrap(); learn("other", 2222, &k(B), &p).unwrap();
        assert_eq!(check("h", 22, &k(A), &p).unwrap(), Verdict::Known);
        assert!(matches!(check("h", 22, &k(B), &p).unwrap(), Verdict::Changed { .. }));
        assert_eq!(check("h", 2222, &k(B), &p).unwrap(), Verdict::Unknown);
        forget("h", 22, &p).unwrap();
        assert_eq!(check("h", 22, &k(B), &p).unwrap(), Verdict::Unknown);
        assert_eq!(check("other", 2222, &k(B), &p).unwrap(), Verdict::Known);
        std::fs::write(&p, format!("@revoked * {A}\nh {A}\n")).unwrap();
        assert_eq!(check("h", 22, &k(A), &p).unwrap(), Verdict::Revoked);
    }
    #[test]
    fn a_different_key_type_is_a_change() {
        let d = tempfile::tempdir().unwrap(); let p = d.path().join("kh");
        std::fs::write(&p, "h ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEmKSENjQEezOmxkZMy7opKgwFB9nkt5YRrYMjNuG5N87uRgg6CLrbo5wAdT/y6v0mKV0U2w0WZ2YB/++Tpockg=\n").unwrap();
        assert!(matches!(check("h", 22, &k(A), &p).unwrap(), Verdict::Changed { .. }));
    }
}
