//! Folders on this computer that the person chose in a system dialog. The window names files only below such a folder,
//! by parts; links that lead outside are refused.
use crate::{err, files::{safe_name, Entry}, Result};
use std::path::{Path, PathBuf};

pub struct Place { root: PathBuf }
impl Place {
    pub fn new(p: &Path) -> Result<Place> { let root = p.canonicalize()?; if !root.is_dir() { return err("Choose a folder."); } Ok(Place { root }) }
    pub fn root(&self) -> &Path { &self.root }
    /// An existing file or folder below the root, after following links.
    pub fn at(&self, parts: &[String]) -> Result<PathBuf> {
        let mut p = self.root.clone(); for x in parts { p.push(safe_name(x)?); }
        let p = p.canonicalize()?;
        if !p.starts_with(&self.root) { return err("This is outside the chosen folder."); }
        Ok(p)
    }
    /// Where a new file would go.
    pub fn target(&self, parts: &[String], name: &str) -> Result<PathBuf> {
        let p = self.at(parts)?.join(safe_name(name)?);
        if std::fs::symlink_metadata(&p).is_ok_and(|m| m.is_symlink()) { return err("There is a link with this name. Remove it first."); }
        Ok(p)
    }
    pub fn list(&self, parts: &[String]) -> Result<Vec<Entry>> {
        let mut v = vec![];
        for e in std::fs::read_dir(self.at(parts)?)?.flatten() {
            let (Ok(m), Some(name)) = (e.metadata(), e.file_name().to_str().map(String::from)) else { continue };
            let link = m.is_symlink();
            let t = std::fs::metadata(e.path()).ok();
            let modified = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs() as u32);
            v.push(Entry { name, dir: t.as_ref().is_some_and(|t| t.is_dir()), link, size: t.as_ref().map_or(0, |t| t.len()), modified, mode: 0, special: t.is_none_or(|t| !t.is_dir() && !t.is_file()) });
        }
        v.sort_by(|a, b| b.dir.cmp(&a.dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
        Ok(v)
    }
    /// A text to compare; not for large files.
    pub fn text(&self, parts: &[String]) -> Result<String> {
        let p = self.at(parts)?;
        let m = std::fs::metadata(&p)?;
        if !m.is_file() || m.len() > 2_000_000 { return err("Only text files up to 2 MB can be compared."); }
        String::from_utf8(std::fs::read(p)?).map_err(|_| crate::Error::Msg("This is not a UTF-8 text file.".into()))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn v(x: &[&str]) -> Vec<String> { x.iter().map(|s| s.to_string()).collect() }
    #[test]
    fn stays_inside() {
        let d = tempfile::tempdir().unwrap(); let r = d.path().join("in"); std::fs::create_dir_all(r.join("sub")).unwrap(); std::fs::write(d.path().join("secret"), "s").unwrap(); std::fs::write(r.join("sub/a.txt"), "hi").unwrap();
        let p = Place::new(&r).unwrap();
        assert_eq!(p.text(&v(&["sub", "a.txt"])).unwrap(), "hi"); assert_eq!(p.list(&[]).unwrap()[0].name, "sub");
        for bad in [&["..", "secret"][..], &["sub/../../secret"], &["/etc/passwd"], &["sub", "..", "..", "secret"], &["nope"]] { assert!(p.at(&v(bad)).is_err(), "{bad:?}"); }
        assert!(p.target(&[], "../x").is_err() && p.target(&v(&["sub"]), "new").is_ok() && Place::new(&r.join("sub/a.txt")).is_err());
        #[cfg(unix)] { std::os::unix::fs::symlink(d.path(), r.join("out")).unwrap(); std::os::unix::fs::symlink(d.path().join("secret"), r.join("l")).unwrap();
            assert!(p.at(&v(&["out", "secret"])).is_err() && p.text(&v(&["l"])).is_err() && p.target(&[], "l").is_err() && p.list(&v(&["out"])).is_err()); }
    }
}
