//! Small network tools. They only contact what the person typed in.
use crate::{err, Result};
use serde::Serialize;
use std::{sync::{atomic::{AtomicBool, Ordering}, Arc}, time::{Duration, Instant}};
use tokio::net::{TcpStream, UdpSocket};

fn clean(h: &str) -> Result<&str> { let h = h.trim(); if h.is_empty() || h.starts_with('-') || h.chars().any(|c| c.is_whitespace() || c.is_control()) { err("Enter a host name or address.") } else { Ok(h) } }
pub async fn dns(h: &str) -> Result<Vec<String>> {
    let mut v: Vec<String> = tokio::net::lookup_host((clean(h)?, 0)).await?.map(|a| a.ip().to_string()).collect(); v.sort(); v.dedup(); Ok(v)
}
/// "22,80,8000-8010"
pub fn ports(s: &str) -> Result<Vec<u16>> {
    let mut v = vec![];
    for p in s.split([',', ' ']).filter(|p| !p.is_empty()) {
        let (a, b) = p.split_once('-').unwrap_or((p, p));
        match (a.parse::<u16>(), b.parse::<u16>()) { (Ok(a), Ok(b)) if a > 0 && a <= b => v.extend(a..=b), _ => return err(format!("{p} is not a port or a range.")) }
    }
    v.sort_unstable(); v.dedup();
    if v.is_empty() { err("Enter ports, such as 22,80,8000-8010.") } else { Ok(v) }
}
/// Open TCP ports on one host.
pub async fn scan(h: &str, list: Vec<u16>, stop: Arc<AtomicBool>, done: impl Fn(usize) + Send) -> Result<Vec<u16>> {
    let Some(a) = tokio::net::lookup_host((clean(h)?, 0)).await?.next() else { return err("This name has no address.") };
    let (mut set, mut it, mut open, mut n) = (tokio::task::JoinSet::new(), list.into_iter(), vec![], 0);
    loop {
        while set.len() < 64 && !stop.load(Ordering::SeqCst) { let Some(p) = it.next() else { break }; set.spawn(async move { (p, matches!(tokio::time::timeout(Duration::from_millis(1500), TcpStream::connect((a.ip(), p))).await, Ok(Ok(_)))) }); }
        match set.join_next().await { Some(Ok((p, yes))) => { if yes { open.push(p) } n += 1; done(n) } Some(Err(_)) => {} None => break }
    }
    open.sort_unstable(); Ok(open)
}
/// How long a TCP connection takes, four times. None = no answer.
pub async fn reach(h: &str, port: u16) -> Result<Vec<Option<u32>>> {
    let h = clean(h)?; let mut v = vec![];
    for i in 0..4 {
        if i > 0 { tokio::time::sleep(Duration::from_millis(300)).await; }
        let t = Instant::now();
        v.push(matches!(tokio::time::timeout(Duration::from_secs(3), TcpStream::connect((h, port))).await, Ok(Ok(_))).then(|| t.elapsed().as_millis() as u32));
    }
    Ok(v)
}
pub fn magic(mac: &str) -> Result<Vec<u8>> {
    let d: String = mac.chars().filter(|c| !matches!(c, ':' | '-' | '.' | ' ')).collect();
    if d.len() != 12 || !d.chars().all(|c| c.is_ascii_hexdigit()) { return err("A hardware address looks like 00:11:22:33:44:55."); }
    let m: Vec<u8> = (0..6).map(|i| u8::from_str_radix(&d[i * 2..i * 2 + 2], 16).unwrap()).collect();
    Ok([vec![0xff; 6], m.repeat(16)].concat())
}
pub async fn wake(mac: &str, broadcast: &str) -> Result<()> {
    let p = magic(mac)?;
    let s = UdpSocket::bind("0.0.0.0:0").await?; s.set_broadcast(true)?;
    s.send_to(&p, (if broadcast.trim().is_empty() { "255.255.255.255" } else { clean(broadcast)? }, 9)).await?; Ok(())
}
#[derive(Serialize)]
pub struct Ran { pub ok: bool, pub text: String }
/// The system's own ping or trace. The host is one argument, never a shell line.
pub async fn system(tool: &str, h: &str) -> Result<Ran> {
    let h = clean(h)?.to_string();
    let w = cfg!(windows);
    let (prog, args): (&str, &[&str]) = match tool { "ping" => ("ping", if w { &["-n", "4"] } else { &["-c", "4"] }), "trace" => if w { ("tracert", &["-d"]) } else { ("traceroute", &["-n"]) }, _ => return err("Unknown tool.") };
    let mut c = std::process::Command::new(prog); c.args(args).arg(&h).stdin(std::process::Stdio::null());
    #[cfg(windows)] { use std::os::windows::process::CommandExt; c.creation_flags(0x0800_0000); }
    let o = tokio::task::spawn_blocking(move || c.output()).await.map_err(|e| crate::Error::Msg(e.to_string()))?.map_err(|e| crate::Error::Msg(format!("{prog}: {e}")))?;
    let mut t = o.stdout; t.extend(o.stderr);
    Ok(Ran { ok: o.status.success(), text: String::from_utf8_lossy(&t).into() })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parsing() {
        assert_eq!(ports("80, 22,8000-8002").unwrap(), [22, 80, 8000, 8001, 8002]);
        assert!(ports("0").is_err() && ports("9-1").is_err() && ports("x").is_err() && ports("").is_err());
        assert_eq!(magic("00:11:22:33:44:55").unwrap().len(), 102); assert!(magic("00:11").is_err());
        assert!(clean("-c x").is_err() && clean("a b").is_err());
    }
    #[tokio::test]
    async fn scan_finds_only_what_listens() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap(); let p = l.local_addr().unwrap().port();
        let closed = { let x = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap(); x.local_addr().unwrap().port() };
        assert_eq!(scan("127.0.0.1", vec![p, closed], Default::default(), |_| {}).await.unwrap(), [p]);
        assert!(reach("127.0.0.1", p).await.unwrap()[0].is_some()); assert!(dns("localhost").await.unwrap().iter().any(|a| a == "127.0.0.1" || a == "::1"));
    }
}
