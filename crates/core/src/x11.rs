//! X11 forwarding to a display that is already running here. The server only ever sees a made-up cookie; the real
//! one is put in on this side, and a connection without our cookie is refused.
use crate::{err, Result};
use rand::RngCore;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub const PROTO: &str = "MIT-MAGIC-COOKIE-1";
pub fn cookie() -> [u8; 16] { let mut c = [0; 16]; rand::rngs::OsRng.fill_bytes(&mut c); c }
pub fn hex(c: &[u8]) -> String { c.iter().map(|b| format!("{b:02x}")).collect() }
pub trait Both: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Both for T {}
#[derive(Debug, PartialEq)]
pub enum At { Unix(String), Tcp(String, u16) }
/// ":0", "host:1.0", "unix:0" or a launchd socket path.
pub fn parse(d: &str) -> Option<(At, u16)> {
    let (h, n) = d.rsplit_once(':')?;
    let n: u16 = n.split('.').next()?.parse().ok()?;
    if h.starts_with('/') { return Some((At::Unix(d.split('.').next().unwrap_or(d).into()), n)); }
    if (h.is_empty() || h == "unix") && cfg!(unix) { return Some((At::Unix(format!("/tmp/.X11-unix/X{n}")), n)); }
    Some((At::Tcp(if h.is_empty() { "127.0.0.1".into() } else { h.into() }, 6000u16.checked_add(n)?), n))
}
pub fn display() -> String { std::env::var("DISPLAY").ok().filter(|d| !d.is_empty()).unwrap_or_else(|| if cfg!(windows) { "127.0.0.1:0".into() } else { String::new() }) }
async fn connect(at: &At) -> Result<Box<dyn Both>> {
    Ok(match at {
        #[cfg(unix)]
        At::Unix(p) => Box::new(tokio::net::UnixStream::connect(p).await?),
        #[cfg(not(unix))]
        At::Unix(_) => return err("No local sockets here."),
        At::Tcp(h, p) => Box::new(tokio::net::TcpStream::connect((h.as_str(), *p)).await?),
    })
}
/// The cookie for a display number in an Xauthority file: family, then four counted fields per entry.
pub fn real(file: &[u8], number: u16) -> Option<Vec<u8>> {
    fn field<'a>(b: &mut &'a [u8]) -> Option<&'a [u8]> {
        let n = u16::from_be_bytes(b.get(..2)?.try_into().ok()?) as usize;
        let v = b.get(2..2 + n)?; *b = &b[2 + n..]; Some(v)
    }
    let mut b = file;
    loop {
        b = b.get(2..)?;
        let (_addr, num, name, data) = (field(&mut b)?, field(&mut b)?, field(&mut b)?, field(&mut b)?);
        let same = num.is_empty() || std::str::from_utf8(num).ok().and_then(|s| s.parse().ok()) == Some(number);
        if same && name == PROTO.as_bytes() { return Some(data.to_vec()); }
    }
}
fn pad(n: usize) -> usize { n.div_ceil(4) * 4 }
/// Reads the opening message, checks our cookie and returns it with the real one in place.
pub async fn swap<R: AsyncRead + Unpin>(r: &mut R, fake: &[u8], real: Option<&[u8]>) -> Result<Vec<u8>> {
    let mut h = [0; 12]; r.read_exact(&mut h).await?;
    let be = match h[0] { b'B' => true, b'l' => false, _ => return err("Not an X11 connection.") };
    let get = |a: usize| { let x = [h[a], h[a + 1]]; (if be { u16::from_be_bytes(x) } else { u16::from_le_bytes(x) }) as usize };
    let (n, d) = (get(6), get(8));
    if n > 64 || d > 64 { return err("Not an X11 connection."); }
    let mut b = vec![0; pad(n) + pad(d)]; r.read_exact(&mut b).await?;
    if &b[..n] != PROTO.as_bytes() || &b[pad(n)..pad(n) + d] != fake { return err("Wrong X11 cookie."); }
    let put = |x: usize| if be { (x as u16).to_be_bytes() } else { (x as u16).to_le_bytes() };
    let (name, data): (&[u8], &[u8]) = match real { Some(c) => (PROTO.as_bytes(), c), None => (b"", b"") };
    let mut o = h[..6].to_vec(); o.extend(put(name.len())); o.extend(put(data.len())); o.extend([0, 0]);
    for f in [name, data] { let at = o.len(); o.extend(f); o.resize(at + pad(f.len()), 0); }
    Ok(o)
}
/// Joins one forwarded X11 connection to the display here.
pub async fn serve<S: AsyncRead + AsyncWrite + Unpin>(mut s: S, fake: [u8; 16]) -> Result<()> {
    let Some((at, n)) = parse(&display()) else { return err("There is no display here.") };
    let file = std::env::var_os("XAUTHORITY").map(Into::into).or_else(|| std::env::home_dir().map(|h| h.join(".Xauthority")));
    let cookie = file.and_then(|f: std::path::PathBuf| std::fs::read(f).ok()).and_then(|b| real(&b, n));
    let first = match tokio::time::timeout(std::time::Duration::from_secs(20), swap(&mut s, &fake, cookie.as_deref())).await { Ok(r) => r?, Err(_) => return err("timeout") };
    let mut x = connect(&at).await?;
    x.write_all(&first).await?;
    tokio::io::copy_bidirectional(&mut s, &mut x).await?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn entry(num: &str, data: &[u8]) -> Vec<u8> { let mut v = vec![1, 0]; for f in [b"host".as_slice(), num.as_bytes(), PROTO.as_bytes(), data] { v.extend((f.len() as u16).to_be_bytes()); v.extend(f); } v }
    #[test]
    fn files_and_names() {
        let f = [entry("1", b"one"), entry("0", b"zero")].concat();
        assert_eq!(real(&f, 0).unwrap(), b"zero"); assert_eq!(real(&f, 1).unwrap(), b"one"); assert!(real(&f, 2).is_none()); assert!(real(&f[..9], 0).is_none());
        assert_eq!(parse("box:2.1"), Some((At::Tcp("box".into(), 6002), 2))); assert!(parse("nope").is_none() && parse("").is_none());
    }
    #[tokio::test]
    async fn the_server_never_gets_the_real_cookie_and_a_wrong_one_is_refused() {
        let fake = [7u8; 16];
        for be in [true, false] {
            let n = |x: u16| if be { x.to_be_bytes() } else { x.to_le_bytes() };
            let mut m = vec![if be { b'B' } else { b'l' }, 0]; m.extend(n(11)); m.extend(n(0)); m.extend(n(18)); m.extend(n(16)); m.extend([0, 0]); m.extend(PROTO.as_bytes()); m.extend([0, 0]); m.extend(fake);
            let o = swap(&mut &m[..], &fake, Some(&[9; 16])).await.unwrap();
            assert_eq!(o.len(), m.len()); assert!(o.ends_with(&[9; 16]));
            assert_eq!(swap(&mut &m[..], &fake, None).await.unwrap().len(), 12);
            assert!(swap(&mut &m[..], &[8; 16], Some(&[9; 16])).await.is_err());
        }
    }
}
