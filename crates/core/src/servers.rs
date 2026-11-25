//! Small read-only servers for one folder. They bind to this computer unless asked otherwise, run only while the app
//! does, and never serve anything outside the folder, links included.
use crate::{err, Result};
use serde::{Deserialize, Serialize};
use std::{path::{Path, PathBuf}, sync::Arc, time::Duration};
use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::{TcpListener, TcpStream, UdpSocket}, task::JoinHandle};

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind { Http, Tftp }
pub struct Server { pub port: u16, task: JoinHandle<()> }
impl Drop for Server { fn drop(&mut self) { self.task.abort(); } }
/// `password` empty = open to whoever can reach the port; refused for HTTP when other computers can.
pub async fn start(kind: Kind, root: &Path, bind: &str, port: u16, password: &str) -> Result<Server> {
    let root = Arc::new(root.canonicalize()?);
    if !root.is_dir() { return err("Choose a folder."); }
    let ip: std::net::IpAddr = bind.parse().map_err(|_| crate::Error::Msg("Enter an address, such as 127.0.0.1.".into()))?;
    match kind {
        Kind::Http => {
            if !ip.is_loopback() && password.len() < 8 { return err("Set a password of at least 8 characters when other computers can connect."); }
            let l = TcpListener::bind((ip, port)).await?; let port = l.local_addr()?.port();
            let want = Arc::new(if password.is_empty() { None } else { use base64::Engine; Some(format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("linehouse:{password}")))) });
            // A page in a browser could point its own name at this computer; only plain addresses and localhost are answered.
            let task = tokio::spawn(async move { let mut set = tokio::task::JoinSet::new(); loop { tokio::select! { a = l.accept(), if set.len() < 64 => { let Ok((s, _)) = a else { continue }; let (r, w) = (root.clone(), want.clone()); set.spawn(async move { let _ = tokio::time::timeout(Duration::from_secs(3600), http(s, &r, w.as_deref())).await; }); } Some(_) = set.join_next(), if !set.is_empty() => {} } } });
            Ok(Server { port, task })
        }
        Kind::Tftp => {
            let s = UdpSocket::bind((ip, port)).await?; let port = s.local_addr()?.port();
            let task = tokio::spawn(async move { let mut set = tokio::task::JoinSet::new(); let mut b = [0; 1024]; loop { tokio::select! { r = s.recv_from(&mut b), if set.len() < 32 => { let Ok((n, from)) = r else { continue }; let (q, root) = (b[..n].to_vec(), root.clone()); set.spawn(async move { let _ = tftp(q, from, ip, &root).await; }); } Some(_) = set.join_next(), if !set.is_empty() => {} } } });
            Ok(Server { port, task })
        }
    }
}
/// The file or folder a request names, only if it really is inside the root after following links.
pub fn inside(root: &Path, path: &str) -> Option<PathBuf> {
    let mut p = root.to_path_buf();
    for part in path.split('/').filter(|x| !x.is_empty() && *x != ".") { if part == ".." || part.contains(['\\', ':', '\0']) { return None } p.push(part); }
    let p = p.canonicalize().ok()?;
    p.starts_with(root).then_some(p)
}
fn unpct(s: &str) -> Option<String> {
    let b = s.as_bytes(); let (mut o, mut i) = (vec![], 0);
    while i < b.len() { if b[i] == b'%' { o.push(u8::from_str_radix(std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?, 16).ok()?); i += 3 } else { o.push(b[i]); i += 1 } }
    String::from_utf8(o).ok()
}
fn pct(s: &str) -> String { s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect() }
fn esc(s: &str) -> String { s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;") }
fn same(a: &[u8], b: &[u8]) -> bool { a.len() == b.len() && a.iter().zip(b).fold(0, |x, (a, b)| x | (a ^ b)) == 0 }
async fn http(mut s: TcpStream, root: &Path, want: Option<&str>) -> Result<()> {
    let mut head = vec![];
    let read = async { while !head.ends_with(b"\r\n\r\n") { if head.len() > 16_384 { return err("too long"); } head.push(s.read_u8().await?); } Ok(()) };
    match tokio::time::timeout(Duration::from_secs(15), read).await { Ok(r) => r?, Err(_) => return Ok(()) }
    let text = String::from_utf8_lossy(&head).to_string(); let mut lines = text.lines();
    let mut f = lines.next().unwrap_or_default().split(' ');
    let (method, target) = (f.next().unwrap_or_default().to_string(), f.next().unwrap_or("/").to_string());
    let get = |k: &str| text.lines().skip(1).find_map(|l| l.split_once(':').filter(|(a, _)| a.eq_ignore_ascii_case(k)).map(|(_, v)| v.trim().to_string()));
    let mut say = async |code: &str, extra: &str, body: &[u8]| -> Result<()> { let h = format!("HTTP/1.1 {code}\r\nContent-Length: {}\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'\r\n{extra}\r\n", body.len()); s.write_all(h.as_bytes()).await?; if method != "HEAD" { s.write_all(body).await?; } Ok(()) };
    let host = get("host").unwrap_or_default(); let name = if host.starts_with('[') { host.split(']').next().unwrap_or_default().trim_start_matches('[').to_string() } else { host.split(':').next().unwrap_or_default().to_string() };
    if name != "localhost" && name.parse::<std::net::IpAddr>().is_err() { return say("421 Misdirected Request", "", b"Use the address, not a name.").await; }
    if let Some(w) = want { if !same(get("authorization").unwrap_or_default().as_bytes(), w.as_bytes()) { tokio::time::sleep(Duration::from_millis(300)).await; return say("401 Unauthorized", "WWW-Authenticate: Basic realm=\"Linehouse\"\r\n", b"Sign in.").await; } }
    if method != "GET" && method != "HEAD" { return say("405 Method Not Allowed", "Allow: GET, HEAD\r\n", b"").await; }
    let path = target.split(['?', '#']).next().unwrap_or("/");
    let Some(p) = unpct(path).and_then(|x| inside(root, &x)) else { return say("404 Not Found", "", b"Not found").await };
    if p.is_dir() {
        if !path.ends_with('/') { return say("301 Moved Permanently", &format!("Location: {}/\r\n", path.trim_start_matches('/').split('/').map(|x| format!("/{}", pct(&unpct(x).unwrap_or_default()))).collect::<String>()), b"").await; }
        let mut v: Vec<(bool, String)> = std::fs::read_dir(&p)?.flatten().map(|e| (e.path().is_dir(), e.file_name().to_string_lossy().into())).collect(); v.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        let body = format!("<!doctype html><meta charset=utf-8><title>Files</title><ul><li><a href=\"../\">..</a>{}</ul>", v.iter().map(|(d, n)| format!("<li><a href=\"./{}{}\">{}</a>", pct(n), if *d { "/" } else { "" }, esc(n))).collect::<String>());
        return say("200 OK", "Content-Type: text/html; charset=utf-8\r\n", body.as_bytes()).await;
    }
    let mut f = tokio::fs::File::open(&p).await?; let n = f.metadata().await?.len();
    s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {n}\r\nContent-Type: application/octet-stream\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n").as_bytes()).await?;
    if method != "HEAD" { tokio::io::copy(&mut (&mut f).take(n), &mut s).await?; }
    Ok(())
}
async fn tftp(q: Vec<u8>, from: std::net::SocketAddr, ip: std::net::IpAddr, root: &Path) -> Result<()> {
    let s = UdpSocket::bind((ip, 0)).await?; s.connect(from).await?;
    let no = async |m: &str| { let _ = s.send(&[&[0, 5, 0, 2][..], m.as_bytes(), &[0]].concat()).await; };
    if q.get(..2) != Some(&[0, 1]) { if q.get(..2) == Some(&[0, 2]) { no("Read only").await; } return Ok(()) }
    let Some(name) = q[2..].split(|b| *b == 0).next().and_then(|b| std::str::from_utf8(b).ok()) else { return Ok(()) };
    let Some(p) = inside(root, name).filter(|p| p.is_file()) else { no("Not found").await; return Ok(()) };
    let mut f = tokio::fs::File::open(p).await?; let mut n = 0u16;
    loop {
        let mut d = vec![]; (&mut f).take(512).read_to_end(&mut d).await?; n = n.wrapping_add(1);
        let m = [&[0, 3][..], &n.to_be_bytes(), &d].concat(); let mut ok = false;
        for _ in 0..5 {
            s.send(&m).await?; let mut a = [0; 4];
            while let Ok(Ok(k)) = tokio::time::timeout(Duration::from_secs(1), s.recv(&mut a)).await { if k >= 4 && a == [&[0u8, 4][..], &n.to_be_bytes()].concat()[..] { ok = true; break } if k >= 2 && a[1] == 5 { return Ok(()) } }
            if ok { break }
        }
        if !ok || d.len() < 512 { return Ok(()) }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    async fn ask(port: u16, r: &str) -> String { let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap(); s.write_all(r.as_bytes()).await.unwrap(); let mut v = vec![]; s.read_to_end(&mut v).await.unwrap(); String::from_utf8_lossy(&v).into() }
    #[tokio::test]
    async fn http_serves_only_the_folder() {
        let d = tempfile::tempdir().unwrap(); let r = d.path().join("pub"); std::fs::create_dir_all(r.join("sub")).unwrap(); std::fs::write(r.join("a <b>.txt"), "hello").unwrap(); std::fs::write(d.path().join("secret"), "no").unwrap();
        #[cfg(unix)] std::os::unix::fs::symlink(d.path().join("secret"), r.join("link")).unwrap();
        let s = start(Kind::Http, &r, "127.0.0.1", 0, "").await.unwrap(); let p = s.port; let g = |t: &str| format!("GET {t} HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\n\r\n");
        assert!(ask(p, &g("/a%20%3Cb%3E.txt")).await.ends_with("hello"));
        let l = ask(p, &g("/")).await; assert!(l.contains("a &lt;b&gt;.txt") && l.contains("./sub/"), "{l}");
        for bad in ["/../secret", "/%2e%2e/secret", "/sub/..%2f..%2fsecret", "/link", "/..%5csecret"] { assert!(ask(p, &g(bad)).await.starts_with("HTTP/1.1 404"), "{bad}"); }
        assert!(ask(p, "GET / HTTP/1.1\r\nHost: evil.example\r\n\r\n").await.starts_with("HTTP/1.1 421"));
        assert!(ask(p, &format!("PUT /x HTTP/1.1\r\nHost: localhost:{p}\r\n\r\n")).await.starts_with("HTTP/1.1 405"));
        assert!(start(Kind::Http, &r, "0.0.0.0", 0, "short").await.is_err());
        let s2 = start(Kind::Http, &r, "127.0.0.1", 0, "a password").await.unwrap(); assert!(ask(s2.port, &format!("GET / HTTP/1.1\r\nHost: localhost:{}\r\n\r\n", s2.port)).await.starts_with("HTTP/1.1 401"));
        drop(s); tokio::time::sleep(Duration::from_millis(50)).await; assert!(TcpStream::connect(("127.0.0.1", p)).await.is_err());
    }
    #[tokio::test]
    async fn tftp_reads() {
        let d = tempfile::tempdir().unwrap(); std::fs::write(d.path().join("f"), vec![7u8; 1024]).unwrap();
        let s = start(Kind::Tftp, d.path(), "127.0.0.1", 0, "").await.unwrap();
        let c = UdpSocket::bind("127.0.0.1:0").await.unwrap(); c.send_to(b"\0\x01f\0octet\0", ("127.0.0.1", s.port)).await.unwrap();
        let (mut got, mut b) = (0, [0; 600]);
        loop { let (n, a) = tokio::time::timeout(Duration::from_secs(3), c.recv_from(&mut b)).await.unwrap().unwrap(); got += n - 4; c.send_to(&[0, 4, b[2], b[3]], a).await.unwrap(); if n < 516 { break } }
        assert_eq!(got, 1024);
        c.send_to(b"\0\x01../x\0octet\0", ("127.0.0.1", s.port)).await.unwrap(); let (_, _) = c.recv_from(&mut b).await.unwrap(); assert_eq!(b[1], 5);
    }
}
