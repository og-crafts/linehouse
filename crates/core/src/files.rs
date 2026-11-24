//! Remote files over SFTP. Downloads and uploads go to a temporary name and are renamed when complete.
use crate::{err, ssh::Conn, Result};
use russh_sftp::{client::SftpSession, protocol::OpenFlags};
use serde::Serialize;
use std::{path::Path, sync::{atomic::{AtomicBool, Ordering}, Arc}};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry { pub name: String, pub dir: bool, pub link: bool, pub size: u64, pub modified: u32, pub mode: u32 }
pub struct Files { s: SftpSession }
pub type Progress = Arc<dyn Fn(u64, u64) + Send + Sync>;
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
            v.push(Entry { name, dir, link, size: m.size.unwrap_or(0), modified: m.mtime.unwrap_or(0), mode: m.permissions.unwrap_or(0) & 0o7777 });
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
    pub async fn chmod(&self, p: &str, mode: u32) -> Result<()> {
        let mut m = russh_sftp::protocol::FileAttributes::empty(); m.permissions = Some(mode & 0o7777);
        Ok(self.s.set_metadata(p, m).await?)
    }
    pub async fn stamp(&self, p: &str) -> Result<Stamp> { let m = self.s.metadata(p).await?; Ok(Stamp { size: m.size.unwrap_or(0), modified: m.mtime.unwrap_or(0) }) }
    pub async fn read_text(&self, p: &str) -> Result<(String, Stamp)> {
        let st = self.stamp(p).await?;
        if st.size > 5 * 1024 * 1024 { return err("This file is larger than 5 MB. Download it instead."); }
        match String::from_utf8(self.s.read(p).await?) { Ok(t) => Ok((t, st)), Err(_) => err("This is not a UTF-8 text file. Download it instead.") }
    }
    /// Saves only if the file is still the version that was opened, unless `force`.
    pub async fn write_text(&self, p: &str, text: &str, was: &Stamp, force: bool) -> Result<Stamp> {
        if !force && &self.stamp(p).await? != was { return err("changed: The file changed on the server since you opened it."); }
        // In place: keeps owner, permissions and links. A copy is uploaded first, so a failed write can be recovered.
        let tmp = format!("{p}.outreach-{}", uuid::Uuid::new_v4().simple());
        self.put(&tmp, text.as_bytes()).await?;
        self.put_existing(p, text.as_bytes()).await.map_err(|e| crate::Error::Msg(format!("{e} Your text is safe in {tmp}.")))?;
        let _ = self.s.remove_file(&tmp).await;
        self.stamp(p).await
    }
    async fn put(&self, p: &str, b: &[u8]) -> Result<()> {
        let mut f = self.s.open_with_flags(p, OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE).await?;
        f.write_all(b).await?; f.shutdown().await?; Ok(())
    }
    async fn put_existing(&self, p: &str, b: &[u8]) -> Result<()> {
        let mut f = self.s.open_with_flags(p, OpenFlags::WRITE | OpenFlags::TRUNCATE).await?;
        f.write_all(b).await?; f.shutdown().await?; Ok(())
    }
    pub async fn download(&self, from: &str, to: &Path, overwrite: bool, stop: &AtomicBool, pr: &Progress) -> Result<()> {
        if to.exists() && !overwrite { return err(format!("{} already exists.", to.display())); }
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
            if stop.load(Ordering::SeqCst) { l.flush().await?; return err("Stopped."); }
            let n = r.read(&mut b).await?;
            if n == 0 { break }
            l.write_all(&b[..n]).await?; at += n as u64; pr(at, st.size);
        }
        l.sync_all().await?; drop(l);
        if at != st.size || self.stamp(from).await? != st { let _ = std::fs::remove_file(&mark); return err("The file changed on the server during the download. Try again."); }
        std::fs::rename(&part, to)?;
        let _ = std::fs::remove_file(&mark);
        Ok(())
    }
    pub async fn upload(&self, from: &Path, to: &str, overwrite: bool, stop: &AtomicBool, pr: &Progress) -> Result<()> {
        let exists = self.s.try_exists(to).await?;
        if exists && !overwrite { return err(format!("{to} already exists.")); }
        let size = std::fs::metadata(from)?.len();
        let tmp = format!("{to}.outreach-{}", uuid::Uuid::new_v4().simple());
        let r = async {
            let mut l = tokio::fs::File::open(from).await?;
            let mut w = self.s.open_with_flags(&tmp, OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE).await?;
            let (mut b, mut at) = (vec![0; CHUNK], 0u64);
            loop {
                if stop.load(Ordering::SeqCst) { return err("Stopped."); }
                let n = l.read(&mut b).await?;
                if n == 0 { break }
                w.write_all(&b[..n]).await?; at += n as u64; pr(at, size);
            }
            w.shutdown().await?;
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
/// A remote name may not choose where a download lands.
pub fn safe_name(n: &str) -> Result<&str> {
    if n.is_empty() || n == "." || n == ".." || n.contains(['/', '\\', '\0', ':']) { err("This name cannot be used on this computer.") } else { Ok(n) }
}
