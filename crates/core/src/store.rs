//! One JSON file per session, written to a temporary file and renamed. No limit on their number.
use crate::{err, model::*, Result};
use std::{fs, io::Write, path::{Path, PathBuf}};

pub struct Store { dir: PathBuf }
/// Writes a private file so a crash leaves either the old or the new content.
pub fn write_atomic(p: &Path, data: &[u8]) -> Result<()> {
    // A linked file stays a link: its target is replaced.
    let real = fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf()); let p = real.as_path();
    let tmp = p.with_extension(format!("tmp{}", uuid::Uuid::new_v4().simple()));
    let mut o = fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    { use std::os::unix::fs::OpenOptionsExt; o.mode(0o600); }
    let r = (|| { let mut f = o.open(&tmp)?; f.write_all(data)?; f.sync_all()?; drop(f);
        // On Windows a sync client or scanner can hold the file for a moment.
        let mut left = if cfg!(windows) { 10 } else { 0 };
        loop { match fs::rename(&tmp, p) { Err(_) if left > 0 => { left -= 1; std::thread::sleep(std::time::Duration::from_millis(50)) } r => return r } } })();
    if r.is_err() { let _ = fs::remove_file(&tmp); }
    Ok(r?)
}
pub(crate) fn safe_id(id: &str) -> Result<()> {
    if !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') { Ok(()) } else { err("Invalid id.") }
}
impl Store {
    pub fn open(dir: impl Into<PathBuf>) -> Result<Store> {
        let dir = dir.into();
        fs::create_dir_all(dir.join("sessions"))?;
        Ok(Store { dir })
    }
    fn path(&self, id: &str) -> Result<PathBuf> { safe_id(id)?; Ok(self.dir.join("sessions").join(format!("{id}.json"))) }
    /// Sessions, plus the names of files that could not be read (kept on disk, never deleted).
    pub fn list(&self) -> Result<(Vec<Session>, Vec<String>)> {
        let (mut ok, mut bad) = (vec![], vec![]);
        for e in fs::read_dir(self.dir.join("sessions"))? {
            let p = e?.path();
            if p.extension().and_then(|x| x.to_str()) != Some("json") { continue }
            match fs::read(&p).map_err(|e| e.to_string()).and_then(|b| serde_json::from_slice::<Session>(&b).map_err(|e| e.to_string())) {
                Ok(s) if s.format <= FORMAT && p.file_stem().and_then(|x| x.to_str()) == Some(&s.id) => ok.push(s),
                _ => bad.push(p.file_name().unwrap_or_default().to_string_lossy().into()),
            }
        }
        ok.sort_by(|a, b| (&a.folder, a.name.to_lowercase()).cmp(&(&b.folder, b.name.to_lowercase())));
        Ok((ok, bad))
    }
    pub fn get(&self, id: &str) -> Result<Session> { Ok(serde_json::from_slice(&fs::read(self.path(id)?)?)?) }
    pub fn save(&self, mut s: Session) -> Result<Session> {
        if s.id.is_empty() { s.id = uuid::Uuid::new_v4().to_string(); }
        s.format = FORMAT;
        if s.name.trim().is_empty() { s.name = if s.host.is_empty() { "Local shell".into() } else { s.host.clone() }; }
        if s.kind != Kind::Local && s.host.trim().is_empty() { return err("Enter a host name (or the serial port)."); }
        if s.host.starts_with('-') || s.host.chars().any(|c| c.is_whitespace() || c.is_control()) { return err("The host name is not valid."); }
        write_atomic(&self.path(&s.id)?, &serde_json::to_vec_pretty(&s)?)?;
        Ok(s)
    }
    pub fn delete(&self, id: &str) -> Result<()> { Ok(fs::remove_file(self.path(id)?)?) }
    /// Small named documents: snippets, layouts, settings.
    pub fn doc(&self, name: &str) -> Result<Option<serde_json::Value>> {
        safe_id(name)?;
        match fs::read(self.dir.join(format!("{name}.json"))) {
            Ok(b) => Ok(Some(serde_json::from_slice(&b)?)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    pub fn set_doc(&self, name: &str, v: &serde_json::Value) -> Result<()> {
        safe_id(name)?;
        if name == "vault" { return err("Reserved name."); }
        write_atomic(&self.dir.join(format!("{name}.json")), &serde_json::to_vec_pretty(v)?)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn round_trip_unknown_fields_and_no_limit() {
        let d = tempfile::tempdir().unwrap(); let s = Store::open(d.path()).unwrap();
        let mut a = Session { host: "h".into(), ..Default::default() };
        a.extra.insert("future".into(), 7.into());
        let a = s.save(a).unwrap();
        assert_eq!(s.get(&a.id).unwrap().extra["future"], 7);
        for i in 0..200 { s.save(Session { host: format!("h{i}"), ..Default::default() }).unwrap(); }
        assert_eq!(s.list().unwrap().0.len(), 201);
    }
    #[test]
    fn broken_and_newer_files_are_reported_and_kept() {
        let d = tempfile::tempdir().unwrap(); let s = Store::open(d.path()).unwrap();
        fs::write(d.path().join("sessions/x.json"), "{").unwrap();
        fs::write(d.path().join("sessions/y.json"), r#"{"format":99,"id":"y"}"#).unwrap();
        assert_eq!(s.list().unwrap().1.len(), 2);
        assert!(d.path().join("sessions/x.json").exists());
    }
    #[test]
    fn refuses_path_escapes_and_option_hosts() {
        let d = tempfile::tempdir().unwrap(); let s = Store::open(d.path()).unwrap();
        assert!(s.get("../x").is_err() && s.doc("../x").is_err() && s.set_doc("vault", &1.into()).is_err());
        assert!(s.save(Session { host: "-oProxyCommand=x".into(), ..Default::default() }).is_err());
    }
}
