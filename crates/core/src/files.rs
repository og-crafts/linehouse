//! Remote files over SFTP. Downloads and uploads go to a temporary name and are renamed when complete.
use crate::{err, ssh::Conn, Result};
use russh_sftp::{client::SftpSession, protocol::OpenFlags};
use serde::Serialize;
use std::{path::Path, sync::{atomic::{AtomicBool, Ordering}, Arc}, time::Duration};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry { pub name: String, pub dir: bool, pub link: bool, pub size: u64, pub modified: u32, pub mode: u32, pub special: bool }
pub struct Files { s: SftpSession }
pub type Progress = Arc<dyn Fn(u64, u64) + Send + Sync>;
/// Stops or pauses a running copy.
#[derive(Default)]
pub struct Stop { off: AtomicBool, hold: AtomicBool }
impl Stop {
    pub fn stop(&self) { self.off.store(true, Ordering::SeqCst) }
    pub fn pause(&self, on: bool) { self.hold.store(on, Ordering::SeqCst) }
    pub fn stopped(&self) -> bool { self.off.load(Ordering::SeqCst) }
    /// Waits while paused; true = go on.
    async fn go(&self) -> bool { while self.hold.load(Ordering::SeqCst) && !self.stopped() { tokio::time::sleep(Duration::from_millis(150)).await } !self.stopped() }
}
/// What to do with a file that is already there. `No` fails with a message that starts with "exists:".
#[derive(Debug, Clone, Copy, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Over { No, Skip, Replace }
fn there<T>(p: impl std::fmt::Display) -> Result<T> { err(format!("exists: {p} already exists.")) }
const CHUNK: usize = 128 * 1024;
/// Identifies a version of a file, to notice that it changed on the server.
#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
pub struct Stamp { pub size: u64, pub modified: u32 }

impl Files {
    pub async fn open(c: &Conn) -> Result<Files> {
        let ch = c.h.channel_open_session().await?;
        ch.request_subsystem(true, "sftp").await?;
        Ok(Files { s: SftpSession::new(ch.into_stream()).await? })
    }
    pub async fn real(&self, p: &str) -> Result<String> { Ok(self.s.canonicalize(p).await?.to_string()) }
    pub async fn list(&self, p: &str) -> Result<Vec<Entry>> {
        let mut v = vec![];
        for e in self.s.read_dir(p).await? {
            let m = e.metadata(); let name = e.file_name().to_string();
            if name == "." || name == ".." { continue }
            let link = m.is_symlink();
            let dir = if link { self.s.metadata(join(p, &name)).await.map(|m| m.is_dir()).unwrap_or(false) } else { m.is_dir() };
            v.push(Entry { name, dir, link, size: m.size.unwrap_or(0), modified: m.mtime.unwrap_or(0), mode: m.permissions.unwrap_or(0) & 0o7777, special: !matches!(m.permissions.unwrap_or(0) & 0o170000, 0 | 0o040000 | 0o100000 | 0o120000) });
        }
        v.sort_by(|a, b| b.dir.cmp(&a.dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
        Ok(v)
    }
    pub async fn mkdir(&self, p: &str) -> Result<()> { Ok(self.s.create_dir(p).await?) }
    pub async fn rename(&self, a: &str, b: &str) -> Result<()> {
        if self.s.try_exists(b).await? { return err(format!("{b} already exists.")); }
        Ok(self.s.rename(a, b).await?)
    }
    /// A file, a link, or an EMPTY folder. Folders with content are refused by the server on purpose.
    pub async fn remove(&self, p: &str) -> Result<()> {
        let m = self.s.symlink_metadata(p).await?;
        Ok(if m.is_dir() { self.s.remove_dir(p).await? } else { self.s.remove_file(p).await? })
    }
    /// Everything below a folder: (path relative to it, entry). Links are listed but not followed.
    pub async fn walk(&self, root: &str) -> Result<Vec<(String, Entry)>> {
        let (mut v, mut todo) = (vec![], vec![String::new()]);
        while let Some(d) = todo.pop() {
            for e in self.list(&if d.is_empty() { root.to_string() } else { join(root, &d) }).await? {
                let rel = if d.is_empty() { e.name.clone() } else { format!("{d}/{}", e.name) };
                if e.dir && !e.link { todo.push(rel.clone()); }
                if v.len() > 500_000 { return err("This folder has too many files."); }
                v.push((rel, e));
            }
        }
        Ok(v)
    }
    /// A whole folder. Links are removed, never what they point to.
    pub async fn remove_tree(&self, p: &str, stop: &Stop) -> Result<()> {
        if matches!(p.trim_end_matches('/'), "" | "." | "..") { return err("This folder cannot be deleted here."); }
        if !self.s.symlink_metadata(p).await?.is_dir() { return self.remove(p).await; }
        let mut v = self.walk(p).await?;
        v.sort_by_key(|(r, _)| std::cmp::Reverse(r.matches('/').count()));
        for (r, _) in v { if !stop.go().await { return err("Stopped."); } self.remove(&join(p, &r)).await?; }
        self.remove(p).await
    }
    /// A folder to a new local folder. Links are skipped and counted.
    pub async fn download_tree(&self, from: &str, to: &Path, over: Over, stop: &Stop, pr: &Progress) -> Result<usize> {
        if over == Over::No && to.exists() { return there(to.display()); }
        std::fs::create_dir_all(to)?;
        let v = self.walk(from).await?; let total: u64 = v.iter().filter(|(_, e)| !e.dir && !e.link).map(|(_, e)| e.size).sum();
        let (mut at, mut skipped, mut seen) = (0, 0, std::collections::HashSet::new());
        for (r, e) in v {
            if e.link { skipped += 1; continue }
            let mut l = to.to_path_buf(); for part in r.split('/') { l.push(safe_name(part)?); }
            if e.dir { std::fs::create_dir_all(&l)?; continue }
            if let Some(d) = l.parent() { std::fs::create_dir_all(d)?; }
            // Unchanged files are not copied again, so a stopped folder goes on where it was.
            if std::fs::metadata(&l).is_ok_and(|m| m.len() == e.size && m.modified().ok() == Some(std::time::UNIX_EPOCH + std::time::Duration::from_secs(e.modified as u64))) { at += e.size; continue }
            // Names that this computer cannot tell apart must not replace one another.
            if !seen.insert(r.to_lowercase()) && cfg!(any(windows, target_os = "macos")) { skipped += 1; continue }
            if e.special { skipped += 1; continue }
            let (base, p) = (at, pr.clone()); let inner: Progress = Arc::new(move |n, _| p(base + n, total));
            if over == Over::Skip && l.exists() { at += e.size; skipped += 1; continue }
            self.download(&join(from, &r), &l, Over::Replace, stop, &inner).await?; at += e.size;
            if let Ok(f) = std::fs::OpenOptions::new().write(true).open(&l) { let _ = f.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(e.modified as u64)); }
        }
        Ok(skipped)
    }
    /// A local folder into `to` on the server. Links are skipped and counted.
    pub async fn upload_tree(&self, from: &Path, to: &str, over: Over, stop: &Stop, pr: &Progress) -> Result<usize> {
        if over == Over::No && self.s.try_exists(to).await? { return there(to); }
        let (mut v, mut todo, mut skipped, mut total) = (vec![], vec![(from.to_path_buf(), to.to_string())], 0, 0u64);
        while let Some((l, r)) = todo.pop() {
            v.push((l.clone(), r.clone(), None));
            for e in std::fs::read_dir(&l)? {
                let e = e?; let t = e.file_type()?; let name = e.file_name(); let Some(n) = name.to_str() else { skipped += 1; continue };
                if t.is_dir() { todo.push((e.path(), join(&r, n))) } else if t.is_file() { let z = e.metadata()?.len(); total += z; v.push((e.path(), join(&r, n), Some(z))) } else { skipped += 1 }
            }
        }
        let mut at = 0;
        for (l, r, size) in v {
            match size {
                None => if !self.s.try_exists(&r).await? { self.mkdir(&r).await? },
                Some(z) => { if over == Over::Skip && self.s.try_exists(&r).await? { at += z; skipped += 1; continue }
                    let (base, p) = (at, pr.clone()); let inner: Progress = Arc::new(move |n, _| p(base + n, total)); self.upload(&l, &r, over, stop, &inner).await?; at += z; }
            }
        }
        Ok(skipped)
    }
    pub async fn chmod(&self, p: &str, mode: u32) -> Result<()> {
        let mut m = russh_sftp::protocol::FileAttributes::empty(); m.permissions = Some(mode & 0o7777);
        Ok(self.s.set_metadata(p, m).await?)
    }
    pub async fn stamp(&self, p: &str) -> Result<Stamp> { let m = self.s.metadata(p).await?; Ok(Stamp { size: m.size.unwrap_or(0), modified: m.mtime.unwrap_or(0) }) }
    pub async fn read_text(&self, p: &str) -> Result<(String, Stamp)> {
        let st = self.stamp(p).await?;
        if st.size > 5 * 1024 * 1024 { return err("This file is larger than 5 MB. Download it instead."); }
        let mut b = vec![]; self.s.open(p).await?.take(5 * 1024 * 1024 + 1).read_to_end(&mut b).await?;
        if b.len() > 5 * 1024 * 1024 { return err("This file is larger than 5 MB. Download it instead."); }
        match String::from_utf8(b) { Ok(t) => Ok((t, st)), Err(_) => err("This is not a UTF-8 text file. Download it instead.") }
    }
    /// Saves only if the file is still the version that was opened, unless `force`.
    pub async fn write_text(&self, p: &str, text: &str, was: &Stamp, force: bool) -> Result<Stamp> {
        if !force && &self.stamp(p).await? != was { return err("changed: The file changed on the server since you opened it."); }
        // In place: keeps owner, permissions and links. A copy is uploaded first, so a failed write can be recovered.
        let tmp = format!("{p}.linehouse-{}", uuid::Uuid::new_v4().simple());
        self.put(&tmp, text.as_bytes()).await?;
        self.put_existing(p, text.as_bytes()).await.map_err(|e| crate::Error::Msg(format!("{e} Your text is safe in {tmp}.")))?;
        let _ = self.s.remove_file(&tmp).await;
        self.stamp(p).await
    }
    /// A new empty file; never touches one that is already there.
    pub async fn create(&self, p: &str) -> Result<()> { self.put(p, b"").await }
    async fn put(&self, p: &str, b: &[u8]) -> Result<()> {
        let mut f = self.s.open_with_flags(p, OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE).await?;
        f.write_all(b).await?; f.shutdown().await?; Ok(())
    }
    async fn put_existing(&self, p: &str, b: &[u8]) -> Result<()> {
        let mut f = self.s.open_with_flags(p, OpenFlags::WRITE | OpenFlags::TRUNCATE).await?;
        f.write_all(b).await?; f.shutdown().await?; Ok(())
    }
    pub async fn download(&self, from: &str, to: &Path, over: Over, stop: &Stop, pr: &Progress) -> Result<()> {
        if to.exists() { match over { Over::No => return there(to.display()), Over::Skip => return Ok(()), Over::Replace => {} } }
        let st = self.stamp(from).await?;
        let part = part_name(to);
        let mark = part.with_extension("part-stamp");
        // Resume only if the remote file is the one the partial copy came from.
        let same = std::fs::read(&mark).ok().and_then(|b| serde_json::from_slice::<Stamp>(&b).ok()).as_ref() == Some(&st);
        let mut at = if same { std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0) } else { 0 };
        if at > st.size { at = 0; }
        std::fs::write(&mark, serde_json::to_vec(&st)?)?;
        let mut l = tokio::fs::OpenOptions::new().write(true).create(true).truncate(at == 0).open(&part).await?;
        l.seek(std::io::SeekFrom::Start(at)).await?;
        let mut r = self.s.open(from).await?;
        r.seek(std::io::SeekFrom::Start(at)).await?;
        let mut b = vec![0; CHUNK];
        loop {
            if !stop.go().await { l.flush().await?; return err("Stopped."); }
            let n = r.read(&mut b).await?;
            if n == 0 { break }
            l.write_all(&b[..n]).await?; at += n as u64; pr(at, st.size);
            // Never more than the server announced: an endless file must not fill the disk.
            if at > st.size { break }
        }
        l.sync_all().await?; drop(l);
        if at != st.size || self.stamp(from).await? != st { let _ = std::fs::remove_file(&mark); return err("The file changed on the server during the download. Try again."); }
        std::fs::rename(&part, to)?;
        let _ = std::fs::remove_file(&mark);
        Ok(())
    }
    pub async fn upload(&self, from: &Path, to: &str, over: Over, stop: &Stop, pr: &Progress) -> Result<()> {
        let exists = self.s.try_exists(to).await?;
        if exists { match over { Over::No => return there(to), Over::Skip => return Ok(()), Over::Replace => {} } }
        let size = std::fs::metadata(from)?.len();
        self.put_from(tokio::fs::File::open(from).await?, None, size, exists, to, stop, pr).await
    }
    /// From a stream that must give exactly `size` bytes; a shorter one leaves nothing behind.
    pub async fn upload_from(&self, from: impl tokio::io::AsyncRead + Unpin, size: u64, to: &str, over: Over, stop: &Stop, pr: &Progress) -> Result<()> {
        let exists = self.s.try_exists(to).await?;
        if exists { match over { Over::No => return there(to), Over::Skip => return Ok(()), Over::Replace => {} } }
        self.put_from(from, Some(size), size, exists, to, stop, pr).await
    }
    #[allow(clippy::too_many_arguments)]
    async fn put_from(&self, mut l: impl tokio::io::AsyncRead + Unpin, exact: Option<u64>, size: u64, exists: bool, to: &str, stop: &Stop, pr: &Progress) -> Result<()> {
        let tmp = format!("{to}.linehouse-{}", uuid::Uuid::new_v4().simple());
        let r = async {
            let mut w = self.s.open_with_flags(&tmp, OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE).await?;
            let (mut b, mut at) = (vec![0; CHUNK], 0u64);
            loop {
                if !stop.go().await { return err("Stopped."); }
                let n = l.read(&mut b).await?;
                if n == 0 { break }
                w.write_all(&b[..n]).await?; at += n as u64; pr(at, size);
            }
            w.shutdown().await?;
            if stop.stopped() { return err("Stopped."); }
            if exact.is_some_and(|x| x != at) { return err("The file could not be read to its end."); }
            if self.stamp(&tmp).await?.size != at { return err("The server kept fewer bytes than were sent."); }
            if exists {
                if let Ok(m) = self.s.metadata(to).await { if let Some(p) = m.permissions { let _ = self.chmod(&tmp, p).await; } }
                // Plain SFTP rename does not replace; use the OpenSSH extension, else refuse rather than delete first.
                if !self.s.posix_rename(&tmp, to).await? { return err(format!("This server cannot replace a file safely. Your upload is in {tmp}.")); }
            } else { self.s.rename(&tmp, to).await?; }
            Ok(())
        }.await;
        if let Err(e) = &r { if !e.to_string().contains("Your upload is in") { let _ = self.s.remove_file(&tmp).await; } }
        r
    }
}
fn part_name(p: &Path) -> std::path::PathBuf { let mut s = p.as_os_str().to_owned(); s.push(".part"); s.into() }
pub fn join(d: &str, n: &str) -> String { if d.ends_with('/') { format!("{d}{n}") } else { format!("{d}/{n}") } }
fn reserved(n: &str) -> bool {
    let b = n.split('.').next().unwrap_or(n).trim_end().to_ascii_uppercase();
    n.ends_with(['.', ' ']) || n.chars().any(|c| c.is_control() || "<>\"|?*".contains(c)) || matches!(b.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") || ((b.starts_with("COM") || b.starts_with("LPT")) && b.chars().count() == 4)
}
/// A remote name may not choose where a download lands.
pub fn safe_name(n: &str) -> Result<&str> {
    if n.is_empty() || n == "." || n == ".." || n.contains(['/', '\0']) || (cfg!(windows) && (n.contains(['\\', ':']) || reserved(n))) { err("This name cannot be used on this computer.") } else { Ok(n) }
}
