//! Terminals over plain sockets and serial lines. Telnet, Rlogin and raw TCP are unencrypted: the UI says so.
use crate::{err, ssh::Conn, model::{Kind, Session}, term::{pair, Cmd, Out, Sink, Term}, Result};
use bytes::Bytes;
use std::{io::{Read, Write}, sync::Arc, time::Duration};
use tokio::{io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt}, net::TcpStream};

const IAC: u8 = 255; const DONT: u8 = 254; const DO: u8 = 253; const WONT: u8 = 252; const WILL: u8 = 251; const SB: u8 = 250; const SE: u8 = 240;
const BINARY: u8 = 0; const ECHO: u8 = 1; const SGA: u8 = 3; const TTYPE: u8 = 24; const NAWS: u8 = 31;
/// Telnet, as a filter: bytes in, screen bytes and answers out. Pure, so it can be tested without a server.
pub struct Telnet { st: u8, cmd: u8, sb: Vec<u8>, us: [bool; 256], them: [bool; 256], size: (u16, u16), cr: bool }
impl Telnet {
    pub fn new(c: u16, r: u16) -> Telnet { Telnet { st: 0, cmd: 0, sb: vec![], us: [false; 256], them: [false; 256], size: (c, r), cr: false } }
    pub fn take(&mut self, d: &[u8]) -> (Vec<u8>, Vec<u8>) {
        let (mut show, mut reply) = (vec![], vec![]);
        for &b in d {
            match self.st {
                0 if b == IAC => self.st = 1,
                0 => { if !(self.cr && b == 0) { show.push(b); } self.cr = b == b'\r'; }
                1 => match b { IAC => { show.push(IAC); self.st = 0 } WILL | WONT | DO | DONT => { self.cmd = b; self.st = 2 } SB => { self.sb.clear(); self.st = 3 } _ => self.st = 0 },
                2 => { self.st = 0; self.negotiate(self.cmd, b, &mut reply); }
                3 if b == IAC => self.st = 4,
                3 => if self.sb.len() < 1024 { self.sb.push(b) },
                _ => match b { SE => { self.st = 0; if self.sb == [TTYPE, 1] { reply.extend([IAC, SB, TTYPE, 0]); reply.extend(b"xterm-256color"); reply.extend([IAC, SE]); } } IAC => { self.sb.push(IAC); self.st = 3 } _ => self.st = 0 },
            }
        }
        (show, reply)
    }
    fn negotiate(&mut self, cmd: u8, o: u8, out: &mut Vec<u8>) {
        let i = o as usize;
        // Answer only when the state changes: that is what prevents endless loops.
        match cmd {
            DO => { let yes = matches!(o, TTYPE | NAWS | SGA | BINARY); if yes != self.us[i] || !yes { out.extend([IAC, if yes { WILL } else { WONT }, o]); } let new = yes && !self.us[i]; self.us[i] = yes; if new && o == NAWS { out.extend(self.naws()); } }
            DONT => if self.us[i] { self.us[i] = false; out.extend([IAC, WONT, o]); },
            WILL => { let yes = matches!(o, ECHO | SGA | BINARY); if yes != self.them[i] || !yes { out.extend([IAC, if yes { DO } else { DONT }, o]); } self.them[i] = yes; }
            _ => if self.them[i] { self.them[i] = false; out.extend([IAC, DONT, o]); },
        }
    }
    fn naws(&self) -> Vec<u8> {
        let mut v = vec![IAC, SB, NAWS];
        for b in [self.size.0.to_be_bytes(), self.size.1.to_be_bytes()].concat() { v.push(b); if b == IAC { v.push(IAC); } }
        v.extend([IAC, SE]); v
    }
    pub fn resize(&mut self, c: u16, r: u16) -> Vec<u8> { self.size = (c, r); if self.us[NAWS as usize] { self.naws() } else { vec![] } }
    pub fn send(&self, d: &[u8]) -> Vec<u8> {
        let mut v = Vec::with_capacity(d.len());
        for &b in d { v.push(b); if b == IAC { v.push(IAC) } else if b == b'\r' && !self.us[BINARY as usize] { v.push(0) } }
        v
    }
}
/// `via` is an SSH connection to go through (the session's jump host).
pub async fn open(s: &Session, via: Option<Arc<Conn>>, cols: u16, rows: u16, sink: Sink) -> Result<Term> {
    if s.kind == Kind::Serial { return serial(s, sink); }
    match &via {
        Some(c) => { let ch = c.h.channel_open_direct_tcpip(s.host.clone(), s.port as u32, "127.0.0.1", 0).await?; start(s, ch.into_stream(), via.clone(), cols, rows, sink).await }
        None => { let t = tcp(&s.host, s.port, &s.proxy).await?; let _ = t.set_nodelay(true); start(s, t, None, cols, rows, sink).await }
    }
}
async fn start<S: AsyncRead + AsyncWrite + Send + 'static>(s: &Session, io: S, via: Option<Arc<Conn>>, cols: u16, rows: u16, sink: Sink) -> Result<Term> {
    let (mut r, mut w) = tokio::io::split(io);
    let (term, out, mut rx) = pair(sink);
    let kind = s.kind;
    if kind == Kind::Rlogin {
        let me = std::env::var("USER").or_else(|_| std::env::var("USERNAME")).unwrap_or_else(|_| s.user.clone());
        w.write_all(format!("\0{me}\0{}\0xterm-256color/38400\0", s.user).as_bytes()).await?;
    }
    tokio::spawn(async move {
        let mut t = Telnet::new(cols, rows);
        let mut b = vec![0; 32 * 1024]; let mut first = kind == Kind::Rlogin;
        let why = loop {
            tokio::select! {
                n = r.read(&mut b) => match n {
                    Ok(0) => break "The other side closed the connection.".to_string(), Err(e) => break e.to_string(),
                    Ok(n) => {
                        let mut d = &b[..n];
                        // Rlogin starts with one zero byte, or a one followed by an error message.
                        if std::mem::take(&mut first) && d[0] <= 1 { d = &d[1..]; }
                        if kind == Kind::Telnet { let (show, reply) = t.take(d); if !reply.is_empty() && w.write_all(&reply).await.is_err() { break "The connection dropped.".into() } out.data(Bytes::from(show)).await }
                        else { out.data(Bytes::copy_from_slice(d)).await }
                    }
                },
                c = rx.recv() => {
                    let v = match c { Some(Cmd::Write(d)) => if kind == Kind::Telnet { t.send(&d) } else { d.to_vec() }, Some(Cmd::Resize(c, r)) => if kind == Kind::Telnet { t.resize(c, r) } else { vec![] }, Some(Cmd::Close) | None => break "Closed.".into() };
                    if !v.is_empty() && w.write_all(&v).await.is_err() { break "lost: The connection dropped.".into() }
                }
            }
        };
        out.exit(why);
        drop(via);
    });
    Ok(term)
}
/// host may be a bare IPv6 address. `proxy` is empty, socks5://host:port or http://host:port.
pub async fn tcp(host: &str, port: u16, proxy: &str) -> Result<TcpStream> {
    let dial = |h: String, p: u16| async move {
        match tokio::time::timeout(Duration::from_secs(20), TcpStream::connect((h.as_str(), p))).await {
            Err(_) => err(format!("{h} did not answer within 20 seconds.")),
            Ok(Err(e)) => err(format!("Could not reach {h}:{p}: {e}")),
            Ok(Ok(t)) => Ok(t),
        }
    };
    if proxy.is_empty() { return dial(host.into(), port).await; }
    let Some((scheme, rest)) = proxy.split_once("://") else { return err("A proxy looks like socks5://host:port or http://host:port.") };
    let Some((h, p)) = rest.trim_end_matches('/').rsplit_once(':').and_then(|(h, p)| Some((h.trim_matches(['[', ']']).to_string(), p.parse::<u16>().ok()?))) else { return err("The proxy needs a port.") };
    if h.contains('@') { return err("Proxy passwords are not supported."); }
    let mut s = dial(h, p).await?;
    let talk = async {
        match scheme {
            "socks5" | "socks5h" => {
                if host.len() > 255 { return err("The host name is too long."); }
                s.write_all(&[5, 1, 0]).await?;
                let mut b = [0; 2]; s.read_exact(&mut b).await?;
                if b != [5, 0] { return err("The proxy wants a sign-in, which is not supported."); }
                let mut q = vec![5, 1, 0, 3, host.len() as u8]; q.extend(host.as_bytes()); q.extend(port.to_be_bytes());
                s.write_all(&q).await?;
                let mut r = [0; 4]; s.read_exact(&mut r).await?;
                if r[1] != 0 { return err(format!("The proxy could not reach {host} (code {}).", r[1])); }
                let n = match r[3] { 1 => 4, 4 => 16, 3 => s.read_u8().await? as usize, _ => return err("The proxy answered in an unknown way.") };
                let mut skip = vec![0; n + 2]; s.read_exact(&mut skip).await?;
                Ok(())
            }
            "http" => {
                let at = if host.contains(':') { format!("[{host}]:{port}") } else { format!("{host}:{port}") };
                s.write_all(format!("CONNECT {at} HTTP/1.1\r\nHost: {at}\r\n\r\n").as_bytes()).await?;
                let mut head = vec![];
                while !head.ends_with(b"\r\n\r\n") { if head.len() > 16_384 { return err("The proxy answered in an unknown way."); } head.push(s.read_u8().await?); }
                let l = String::from_utf8_lossy(&head); let first = l.lines().next().unwrap_or_default();
                if first.split(' ').nth(1) != Some("200") { return err(format!("The proxy refused: {first}")); }
                Ok(())
            }
            _ => err("A proxy looks like socks5://host:port or http://host:port."),
        }
    };
    match tokio::time::timeout(Duration::from_secs(20), talk).await { Ok(r) => r?, Err(_) => return err("The proxy did not answer.") }
    Ok(s)
}
pub fn serial_ports() -> Vec<String> { serialport::available_ports().map(|l| l.into_iter().map(|p| p.port_name).collect()).unwrap_or_default() }
fn serial(s: &Session, sink: Sink) -> Result<Term> {
    let mut p = serialport::new(&s.host, if s.baud == 0 { 115_200 } else { s.baud }).timeout(Duration::from_millis(50));
    let mut it = s.serial.chars(); // "8N1", "7E2"; then optional x (software) or h (hardware) flow control
    p = p.data_bits(match it.next() { Some('7') => serialport::DataBits::Seven, Some('6') => serialport::DataBits::Six, Some('5') => serialport::DataBits::Five, _ => serialport::DataBits::Eight });
    p = p.parity(match it.next() { Some('E' | 'e') => serialport::Parity::Even, Some('O' | 'o') => serialport::Parity::Odd, _ => serialport::Parity::None });
    p = p.stop_bits(if it.next() == Some('2') { serialport::StopBits::Two } else { serialport::StopBits::One });
    p = p.flow_control(match it.next() { Some('x') => serialport::FlowControl::Software, Some('h') => serialport::FlowControl::Hardware, _ => serialport::FlowControl::None });
    let fail = |e: serialport::Error| crate::Error::Msg(format!("{}: {e}", s.host));
    let mut rd = p.open().map_err(fail)?;
    let mut wr = rd.try_clone().map_err(fail)?;
    let (term, out, mut rx) = pair(sink);
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)); let st = stop.clone();
    let rt = tokio::runtime::Handle::current();
    std::thread::spawn(move || { let why = read_serial(&mut *rd, &out, &rt, &st); out.exit(why); });
    std::thread::spawn(move || { while let Some(c) = rx.blocking_recv() { match c { Cmd::Write(d) => if wr.write_all(&d).is_err() { break }, Cmd::Close => break, Cmd::Resize(..) => {} } } stop.store(true, std::sync::atomic::Ordering::SeqCst); });
    Ok(term)
}
fn read_serial(rd: &mut dyn Read, out: &Out, rt: &tokio::runtime::Handle, stop: &std::sync::atomic::AtomicBool) -> String {
    let mut b = vec![0; 4096];
    loop {
        if stop.load(std::sync::atomic::Ordering::SeqCst) { return "Closed.".into(); }
        match rd.read(&mut b) { Ok(0) => return "The serial port closed.".into(), Ok(n) => rt.block_on(out.data(Bytes::copy_from_slice(&b[..n]))), Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::Interrupted) => {} Err(e) => return e.to_string() }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::term::Event;
    use std::sync::Mutex;
    #[test]
    fn telnet_filter() {
        let mut t = Telnet::new(80, 255);
        assert_eq!(t.take(&[b'a', IAC]).0, b"a"); // a command split across packets
        let (s, r) = t.take(&[DO, NAWS, b'b', IAC, IAC, b'\r', 0, b'c']);
        assert_eq!(s, [b'b', 255, b'\r', b'c']);
        assert_eq!(r, [IAC, WILL, NAWS, IAC, SB, NAWS, 0, 80, 0, 255, 255, IAC, SE]);
        assert!(t.take(&[IAC, DO, NAWS]).1.is_empty()); // no loop
        assert_eq!(t.take(&[IAC, WILL, 99]).1, [IAC, DONT, 99]);
        assert_eq!(t.take(&[IAC, DO, TTYPE, IAC, SB, TTYPE, 1, IAC, SE]).1, [&[IAC, WILL, TTYPE, IAC, SB, TTYPE, 0][..], b"xterm-256color", &[IAC, SE]].concat());
        assert_eq!(t.send(b"x\r\xff"), [b'x', b'\r', 0, 255, 255]);
        let mut x = 7u32; for _ in 0..200 { let v: Vec<u8> = (0..60).map(|_| { x = x.wrapping_mul(1103515245).wrapping_add(12345); (x >> 16) as u8 | 0xf0 }).collect(); t.take(&v); }
    }
    fn catch() -> (Sink, Arc<Mutex<(Vec<u8>, Option<String>)>>) { let g = Arc::new(Mutex::new((vec![], None))); let h = g.clone(); (Arc::new(move |e| match e { Event::Data(b) => h.lock().unwrap().0.extend(b), Event::Exit(w) => h.lock().unwrap().1 = Some(w), _ => {} }), g) }
    #[tokio::test]
    async fn raw_rlogin_and_proxies() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap(); let port = l.local_addr().unwrap().port();
        tokio::spawn(async move { loop { let (mut s, _) = l.accept().await.unwrap(); tokio::spawn(async move { let mut b = [0; 200]; let n = s.read(&mut b).await.unwrap(); let _ = s.write_all(&[&[0u8][..], b"got:", &b[..n]].concat()).await; }); } });
        let (sink, g) = catch();
        let _t = open(&Session { kind: Kind::Rlogin, host: "127.0.0.1".into(), port, user: "bob".into(), ..Default::default() }, None, 80, 24, sink).await.unwrap();
        for _ in 0..50 { tokio::time::sleep(Duration::from_millis(20)).await; if g.lock().unwrap().1.is_some() { break } }
        let s = String::from_utf8_lossy(&g.lock().unwrap().0).to_string();
        assert!(s.starts_with("got:\0") && s.contains("\0bob\0xterm-256color/38400\0"), "{s:?}");
        // a proxy that answers as HTTP, then echoes
        let p = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap(); let pp = p.local_addr().unwrap().port();
        tokio::spawn(async move { loop { let (mut s, _) = p.accept().await.unwrap(); let mut b = [0; 300]; let n = s.read(&mut b).await.unwrap();
            if b[0] == 5 { s.write_all(&[5, 0]).await.unwrap(); let n = s.read(&mut b).await.unwrap(); assert_eq!(&b[..n], [&[5u8, 1, 0, 3, 5][..], b"h.one", &[0, 22]].concat()); s.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0, b'K']).await.unwrap(); }
            else { let t = String::from_utf8_lossy(&b[..n]).to_string(); s.write_all(if t.starts_with("CONNECT h.one:22 ") { b"HTTP/1.1 200 ok\r\n\r\nK" } else { b"HTTP/1.1 403 no\r\n\r\n" }).await.unwrap(); } } });
        for x in ["socks5", "http"] { let mut s = tcp("h.one", 22, &format!("{x}://127.0.0.1:{pp}")).await.unwrap(); assert_eq!(s.read_u8().await.unwrap(), b'K'); }
        assert!(tcp("other", 22, &format!("http://127.0.0.1:{pp}")).await.is_err());
        assert!(tcp("h.one", 22, "http://u:p@127.0.0.1:1").await.is_err());
    }
    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread")]
    async fn serial_line() {
        let p = portable_pty::native_pty_system().openpty(Default::default()).unwrap();
        let name = p.master.tty_name().unwrap().display().to_string();
        let (sink, g) = catch();
        let t = open(&Session { kind: Kind::Serial, host: name, baud: 9600, serial: "8N1".into(), ..Default::default() }, None, 80, 24, sink).await.unwrap();
        let mut w = p.master.take_writer().unwrap(); w.write_all(b"hello").unwrap(); w.flush().unwrap();
        let mut r = p.master.try_clone_reader().unwrap();
        t.write("ping").await;
        let h = std::thread::spawn(move || { let mut b = [0; 4]; r.read_exact(&mut b).unwrap(); b });
        for _ in 0..100 { tokio::time::sleep(Duration::from_millis(20)).await; if g.lock().unwrap().0.len() >= 5 && h.is_finished() { break } }
        assert_eq!(g.lock().unwrap().0, b"hello"); assert_eq!(&h.join().unwrap(), b"ping");
    }
}
