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
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Trusted { pub host: String, pub port: u16, pub kind: String, pub fingerprint: String, /// False for hashed, shared or marked lines: those are edited by hand.
    pub single: bool }
/// What the known_hosts file trusts, one entry per readable line.
pub fn list(path: &Path) -> Result<Vec<Trusted>> {
    let text = match std::fs::read_to_string(path) { Ok(t) => t, Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]), Err(e) => return Err(e.into()) };
    Ok(text.lines().filter_map(|l| {
        let l = l.trim(); if l.is_empty() || l.starts_with(['#', '@']) { return None }
        let mut w = l.split_whitespace(); let (names, kind, blob) = (w.next()?, w.next()?, w.next()?);
        let key = PublicKey::from_openssh(&format!("{kind} {blob}")).ok()?;
        let single = !names.starts_with('|') && !names.contains([',', '*', '?', '!']);
        let (host, port) = match names.strip_prefix('[').and_then(|n| n.rsplit_once("]:")) { Some((h, p)) if single => (h.to_string(), p.parse().ok()?), _ => (names.to_string(), 22) };
        Some(Trusted { host: if names.starts_with('|') { String::new() } else { host }, port, kind: kind.into(), fingerprint: fingerprint(&key), single })
    }).collect())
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
    fn lists_what_is_trusted() {
        let d = tempfile::tempdir().unwrap(); let p = d.path().join("kh"); assert!(list(&p).unwrap().is_empty());
        std::fs::write(&p, format!("# x\nh {A}\n[o]:2222 {B}\na,b {A}\n|1|aa|bb {A}\n@revoked * {A}\nbad line\n")).unwrap();
        let l = list(&p).unwrap(); let v: Vec<_> = l.iter().map(|t| (t.host.as_str(), t.port, t.single)).collect();
        assert_eq!(v, [("h", 22, true), ("o", 2222, true), ("a,b", 22, false), ("", 22, false)]); assert!(l[0].fingerprint.starts_with("SHA256:"));
    }
    #[test]
    fn a_different_key_type_is_a_change() {
        let d = tempfile::tempdir().unwrap(); let p = d.path().join("kh");
        std::fs::write(&p, "h ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEmKSENjQEezOmxkZMy7opKgwFB9nkt5YRrYMjNuG5N87uRgg6CLrbo5wAdT/y6v0mKV0U2w0WZ2YB/++Tpockg=\n").unwrap();
        assert!(matches!(check("h", 22, &k(A), &p).unwrap(), Verdict::Changed { .. }));
    }
}
