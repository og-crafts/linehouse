//! Secrets at rest: XChaCha20-Poly1305 under a random data key, which is sealed by a master password (Argon2id) or
//! by a key the host app keeps in the OS keychain. Values are used inside the core; the UI cannot read them back.
use crate::{err, store::write_atomic, Error, Result};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chacha20poly1305::{aead::{Aead, KeyInit, Payload}, XChaCha20Poly1305, XNonce};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::PathBuf, sync::Mutex};
use zeroize::Zeroizing;

type Key = Zeroizing<[u8; 32]>;
#[derive(Serialize, Deserialize, Clone)]
struct File { format: u32, salt: String, m: u32, t: u32, p: u32, by: String, key: String, entries: BTreeMap<String, String> }
pub struct Vault { path: PathBuf, st: Mutex<St> }
struct St { file: Option<File>, key: Option<Key> }

fn seal(k: &[u8; 32], aad: &str, plain: &[u8]) -> String {
    let mut n = [0u8; 24]; OsRng.fill_bytes(&mut n);
    let ct = XChaCha20Poly1305::new(k.into()).encrypt(XNonce::from_slice(&n), Payload { msg: plain, aad: aad.as_bytes() }).expect("encrypt");
    B64.encode([&n[..], &ct].concat())
}
fn open(k: &[u8; 32], aad: &str, s: &str) -> Result<Zeroizing<Vec<u8>>> {
    let b = B64.decode(s).map_err(|_| Error::Msg("The vault file is damaged.".into()))?;
    if b.len() < 40 { return err("The vault file is damaged."); }
    XChaCha20Poly1305::new(k.into()).decrypt(XNonce::from_slice(&b[..24]), Payload { msg: &b[24..], aad: aad.as_bytes() })
        .map(Zeroizing::new).map_err(|_| Error::WrongPassword)
}
fn derive(pw: &[u8], salt: &[u8], m: u32, t: u32, p: u32) -> Result<Key> {
    // Bounds: a tampered file must not be able to demand endless memory or trivial work.
    if !(19_456..=1_048_576).contains(&m) || !(1..=20).contains(&t) || !(1..=8).contains(&p) { return err("The vault file is damaged."); }
    let mut k = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, Params::new(m, t, p, Some(32)).map_err(|e| Error::Msg(e.to_string()))?)
        .hash_password_into(pw, salt, &mut k[..]).map_err(|e| Error::Msg(e.to_string()))?;
    Ok(k)
}
#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum State { New, Locked, Open }
impl Vault {
    pub fn load(path: impl Into<PathBuf>) -> Result<Vault> {
        let path = path.into();
        let file = match std::fs::read(&path) {
            Ok(b) => Some(serde_json::from_slice::<File>(&b)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        };
        if file.as_ref().is_some_and(|f| f.format != 1) { return err("This vault was made by a newer version."); }
        Ok(Vault { path, st: Mutex::new(St { file, key: None }) })
    }
    pub fn state(&self) -> State {
        let s = self.st.lock().unwrap();
        match (&s.file, &s.key) { (None, _) => State::New, (_, None) => State::Locked, _ => State::Open }
    }
    fn wrap(secret: &[u8], by: &str) -> Result<(File, Key)> {
        let mut salt = [0u8; 16]; OsRng.fill_bytes(&mut salt);
        let (m, t, p) = (65_536, 3, 1);
        let mut k = Zeroizing::new([0u8; 32]); OsRng.fill_bytes(&mut k[..]);
        let kek = derive(secret, &salt, m, t, p)?;
        Ok((File { format: 1, salt: B64.encode(salt), m, t, p, by: by.into(), key: seal(&kek, "key", &k[..]), entries: BTreeMap::new() }, k))
    }
    pub fn create(&self, master: &str) -> Result<()> {
        if master.chars().count() < 8 { return err("Use at least 8 characters."); }
        let mut s = self.st.lock().unwrap();
        if s.file.is_some() { return err("A vault already exists."); }
        let (f, k) = Self::wrap(master.as_bytes(), "password")?;
        write_atomic(&self.path, &serde_json::to_vec(&f)?)?;
        *s = St { file: Some(f), key: Some(k) };
        Ok(())
    }
    pub fn unlock(&self, master: &str) -> Result<()> {
        let mut s = self.st.lock().unwrap();
        let f = s.file.as_ref().ok_or(Error::Msg("There is no vault yet.".into()))?;
        let salt = B64.decode(&f.salt).map_err(|_| Error::Msg("The vault file is damaged.".into()))?;
        let kek = derive(master.as_bytes(), &salt, f.m, f.t, f.p)?;
        let raw = open(&kek, "key", &f.key)?;
        let mut k = Zeroizing::new([0u8; 32]);
        if raw.len() != 32 { return err("The vault file is damaged."); }
        k.copy_from_slice(&raw);
        s.key = Some(k);
        Ok(())
    }
    pub fn lock(&self) { self.st.lock().unwrap().key = None; }
    pub fn change_password(&self, old: &str, new: &str) -> Result<()> {
        if new.chars().count() < 8 { return err("Use at least 8 characters."); }
        self.unlock(old)?;
        let mut s = self.st.lock().unwrap();
        let k = s.key.clone().ok_or(Error::Locked)?;
        let (mut f, _) = Self::wrap(new.as_bytes(), "password")?;
        let salt = B64.decode(&f.salt).unwrap();
        f.key = seal(&*derive(new.as_bytes(), &salt, f.m, f.t, f.p)?, "key", &k[..]);
        f.entries = s.file.as_ref().unwrap().entries.clone();
        write_atomic(&self.path, &serde_json::to_vec(&f)?)?;
        s.file = Some(f);
        Ok(())
    }
    /// Stores a value and returns its id.
    pub fn put(&self, id: Option<String>, value: &str) -> Result<String> {
        let mut s = self.st.lock().unwrap();
        let k = s.key.clone().ok_or(Error::Locked)?;
        let id = id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let mut f = s.file.clone().ok_or(Error::Locked)?;
        f.entries.insert(id.clone(), seal(&k, &id, value.as_bytes()));
        write_atomic(&self.path, &serde_json::to_vec(&f)?)?;
        s.file = Some(f);
        Ok(id)
    }
    pub fn get(&self, id: &str) -> Result<Zeroizing<String>> {
        let s = self.st.lock().unwrap();
        let k = s.key.as_ref().ok_or(Error::Locked)?;
        let e = s.file.as_ref().and_then(|f| f.entries.get(id)).ok_or(Error::Msg("The saved password is missing.".into()))?;
        let b = open(k, id, e)?;
        Ok(Zeroizing::new(std::str::from_utf8(&b).map_err(|_| Error::Msg("The vault file is damaged.".into()))?.to_owned()))
    }
    pub fn remove(&self, id: &str) -> Result<()> {
        let mut s = self.st.lock().unwrap();
        if s.key.is_none() { return Err(Error::Locked); }
        let mut f = s.file.clone().ok_or(Error::Locked)?;
        f.entries.remove(id);
        write_atomic(&self.path, &serde_json::to_vec(&f)?)?;
        s.file = Some(f);
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn full_cycle() {
        let d = tempfile::tempdir().unwrap(); let p = d.path().join("vault.json");
        let v = Vault::load(&p).unwrap();
        assert_eq!(v.state(), State::New);
        assert!(v.create("short").is_err());
        v.create("correct horse").unwrap();
        let id = v.put(None, "hunter2-sekret").unwrap();
        assert!(!std::fs::read_to_string(&p).unwrap().contains("hunter2"));
        let w = Vault::load(&p).unwrap();
        assert!(matches!(w.get(&id), Err(Error::Locked)));
        assert!(matches!(w.unlock("wrong password"), Err(Error::WrongPassword)));
        w.unlock("correct horse").unwrap();
        assert_eq!(&*w.get(&id).unwrap(), "hunter2-sekret");
        w.change_password("correct horse", "battery staple").unwrap();
        let x = Vault::load(&p).unwrap();
        assert!(x.unlock("correct horse").is_err());
        x.unlock("battery staple").unwrap();
        assert_eq!(&*x.get(&id).unwrap(), "hunter2-sekret");
        x.lock();
        assert!(x.put(None, "x").is_err());
    }
    /// Made with argon2 0.5 + chacha20poly1305 0.10 (2026-11-30). Crate updates must still open vaults people already have.
    const OLD_VAULT: &str = r#"{"format":1,"salt":"IFd69kJ6rinp2lXJLZxCww==","m":65536,"t":3,"p":1,"by":"password","key":"UsRNHj7a/5y9dxkvDa9aJGqodPvZi4fa0R+NxlXxIbai6WJ7WIuUrK1lOcbEZFJeQjOnFq5yeRM6A46uu0lm0gVc4vX2HbM8","entries":{"c8ce1d38-8416-43cf-9ad9-a1fffd44a41a":"loS4fCIm2Wzb9TXORjoHbk1WbZDHuv9Qrc/yKjNCSOlejnBF7tOWaah4z0QTrrtFMicq9MvU"}}"#;
    #[test]
    fn opens_a_vault_made_by_earlier_crate_versions() {
        let d = tempfile::tempdir().unwrap(); let p = d.path().join("vault.json");
        std::fs::write(&p, OLD_VAULT).unwrap();
        let v = Vault::load(&p).unwrap();
        assert!(matches!(v.unlock("wrong password"), Err(Error::WrongPassword)));
        v.unlock("correct horse").unwrap();
        assert_eq!(&*v.get("c8ce1d38-8416-43cf-9ad9-a1fffd44a41a").unwrap(), "hunter2-sekret");
    }
    #[test]
    fn swapped_entries_and_weak_parameters_are_refused() {
        let d = tempfile::tempdir().unwrap(); let p = d.path().join("vault.json");
        let v = Vault::load(&p).unwrap(); v.create("correct horse").unwrap();
        let (a, b) = (v.put(None, "aaa").unwrap(), v.put(None, "bbb").unwrap());
        let mut f: File = serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
        let (x, y) = (f.entries[&a].clone(), f.entries[&b].clone());
        f.entries.insert(a.clone(), y); f.entries.insert(b, x);
        std::fs::write(&p, serde_json::to_vec(&f).unwrap()).unwrap();
        let w = Vault::load(&p).unwrap(); w.unlock("correct horse").unwrap();
        assert!(w.get(&a).is_err());
        f.m = 8; std::fs::write(&p, serde_json::to_vec(&f).unwrap()).unwrap();
        assert!(Vault::load(&p).unwrap().unlock("correct horse").is_err());
    }
}
