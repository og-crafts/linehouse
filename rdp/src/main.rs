//! Linehouse's remote desktop helper. A separate program: it keeps a large protocol engine out of the app, and its
//! crypto libraries cannot be built together with the SSH ones. It is started by the app and talks over stdin/stdout.
//! In: one line of JSON settings, then events. Out: [length u32 le][kind u8][payload].
use ironrdp_client::{config::{ConfigBuilder, Destination}, rdp::{RdpClient, RdpInputEvent, RdpOutputEvent}};
use ironrdp_pdu::rdp::capability_sets::MajorPlatformType;
use ironrdp_pdu::input::{fast_path::{FastPathInputEvent, KeyboardFlags}, mouse::PointerFlags, MousePdu};
use smallvec::smallvec;
use std::io::Write;
use tokio::{io::{AsyncBufReadExt, AsyncReadExt}, sync::mpsc};
use zeroize::{Zeroize, Zeroizing};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Start { host: String, port: u16, user: String, #[serde(default)] domain: String, password: Zeroizing<String>, width: u16, height: u16, #[serde(default)] allow_tls: bool }
const BAND: usize = 32;
fn put(kind: u8, parts: &[&[u8]]) -> std::io::Result<()> {
    let n = 1 + parts.iter().map(|p| p.len()).sum::<usize>();
    let mut o = std::io::stdout().lock();
    o.write_all(&(n as u32).to_le_bytes())?; o.write_all(&[kind])?;
    for p in parts { o.write_all(p)?; }
    o.flush()
}
/// What changed since the last frame, as bands of rows narrowed to the changed columns.
fn areas(old: &[u32], new: &[u32], w: usize, h: usize) -> Vec<(usize, usize, usize, usize)> {
    let mut v = vec![];
    let mut y = 0;
    while y < h {
        let e = (y + BAND).min(h); let (mut l, mut r, mut t, mut b) = (w, 0, e, y);
        for row in y..e {
            let (n, o) = (&new[row * w..][..w], &old[row * w..][..w]);
            if n == o { continue }
            let a = n.iter().zip(o).position(|(a, b)| a != b).unwrap_or(0); let z = n.iter().zip(o).rposition(|(a, b)| a != b).unwrap_or(w - 1);
            l = l.min(a); r = r.max(z + 1); t = t.min(row); b = row + 1;
        }
        if r > l { v.push((l, t, r - l, b - t)); }
        y = e;
    }
    v
}
fn frame(old: &mut Vec<u32>, new: Vec<u32>, w: usize, h: usize, full: bool) -> std::io::Result<()> {
    if new.len() < w * h { return Ok(()) }
    let list = if full || old.len() != new.len() { (0..h).step_by(BAND).map(|y| (0, y, w, BAND.min(h - y))).collect() } else { areas(old, &new, w, h) };
    for (x, y, aw, ah) in list {
        let mut px = Vec::with_capacity(aw * ah * 4);
        for row in y..y + ah { for p in &new[row * w + x..][..aw] { let [_, r, g, b] = p.to_be_bytes(); px.extend([r, g, b, 255]); } }
        let head: Vec<u8> = [w, h, x, y, aw, ah].iter().flat_map(|v| (*v as u16).to_le_bytes()).collect();
        put(1, &[&head, &px])?;
    }
    put(6, &[])?;
    *old = new; Ok(())
}
#[tokio::main(flavor = "current_thread")]
async fn main() {
    if let Err(e) = run().await { let _ = put(5, &[e.as_bytes()]); }
    // Waiting for stdin happens on a thread that nothing else would end.
    std::process::exit(0);
}
async fn run() -> Result<(), String> {
    let e = |x: &dyn std::fmt::Display| x.to_string();
    let mut rd = tokio::io::BufReader::new(tokio::io::stdin());
    let mut line = Vec::new();
    (&mut rd).take(65_536).read_until(b'\n', &mut line).await.map_err(|x| e(&x))?;
    let s: Start = serde_json::from_slice(&line).map_err(|_| "Bad settings.".to_string())?;
    line.zeroize();
    let mut b = ConfigBuilder::new().with_destination(Destination::from_parts(s.host.clone(), s.port)).with_username(s.user.clone()).with_password(s.password.to_string())
        .with_client_build(1).with_client_name("linehouse").with_client_dir("").with_desktop_width(s.width).with_desktop_height(s.height)
        // Network level authentication ties the sign-in to this server's key, so someone in between cannot use it.
        // Without it the certificate is not checked, so it is off unless the person allowed it.
        .with_credssp(true).with_tls(s.allow_tls).with_autologon(true).with_platform(if cfg!(windows) { MajorPlatformType::WINDOWS } else if cfg!(target_os = "macos") { MajorPlatformType::MACINTOSH } else { MajorPlatformType::UNIX }).with_pointer_software_rendering(false);
    if !s.domain.is_empty() { b = b.with_domain(s.domain.clone()); }
    let cfg = b.build().map_err(|x| format!("{x:#}"))?;
    drop(s);
    let (tx, mut rx) = mpsc::channel(2);
    let client = RdpClient::new(cfg, tx);
    let input = client.input_sender();
    tokio::spawn(async move { while event(&mut rd, &input).await.is_ok() {} let _ = input.send(RdpInputEvent::Close); tokio::time::sleep(std::time::Duration::from_secs(2)).await; std::process::exit(0) });
    let run = client.run(); tokio::pin!(run);
    let (mut old, mut size) = (vec![], (0, 0)); let mut over = false;
    loop {
        let ev = tokio::select! { _ = &mut run, if !over => { over = true; continue } m = rx.recv() => m };
        let Some(m) = ev else { return Ok(()) };
        // Only the newest picture matters when several wait.
        let w = |x: std::io::Result<()>| x.map_err(|_| "closed".to_string());
        match m {
            RdpOutputEvent::Image { buffer, width, height } => { let n = (width.get(), height.get()); w(frame(&mut old, buffer, n.0 as usize, n.1 as usize, n != size))?; size = n; }
            RdpOutputEvent::PointerDefault => w(put(2, &[]))?, RdpOutputEvent::PointerHidden => w(put(3, &[]))?, RdpOutputEvent::PointerPosition { .. } => {}
            RdpOutputEvent::PointerBitmap(p) => { let h: Vec<u8> = [p.width, p.height, p.hotspot_x, p.hotspot_y].iter().flat_map(|v| v.to_le_bytes()).collect(); w(put(4, &[&h, &p.bitmap_data]))? }
            RdpOutputEvent::ConnectionFailure(x) => { let mut t = x.to_string(); let mut s = std::error::Error::source(&x); while let Some(i) = s { t += &format!(": {i}"); s = i.source(); } return Err(t) }
            RdpOutputEvent::Terminated(Ok(r)) => { put(5, &[r.to_string().as_bytes()]).ok(); return Ok(()) }
            RdpOutputEvent::Terminated(Err(x)) => return Err(x.to_string()),
        }
    }
}
async fn event(r: &mut (impl AsyncReadExt + Unpin), to: &mpsc::UnboundedSender<RdpInputEvent>) -> Result<(), ()> {
    let mut b = [0u8; 9]; r.read_exact(&mut b).await.map_err(|_| ())?;
    let n = |i: usize| u16::from_le_bytes([b[i], b[i + 1]]);
    let ev = match b[0] {
        1 => FastPathInputEvent::KeyboardEvent(KeyboardFlags::from_bits_truncate(b[1]), b[2]),
        2 => FastPathInputEvent::UnicodeKeyboardEvent(KeyboardFlags::from_bits_truncate(b[1]), n(2)),
        3 => FastPathInputEvent::MouseEvent(MousePdu { flags: PointerFlags::from_bits_truncate(n(1)), x_position: n(3), y_position: n(5), number_of_wheel_rotation_units: (n(7) as i16).clamp(-255, 255) }),
        4 => return to.send(RdpInputEvent::Resize { width: n(1).clamp(200, 8192), height: n(3).clamp(200, 8192), scale_factor: 100, physical_size: None }).map_err(|_| ()),
        _ => return Err(()),
    };
    to.send(RdpInputEvent::FastPath(smallvec![ev])).map_err(|_| ())
}
#[cfg(test)]
mod tests {
    #[test]
    fn only_changes() {
        let (w, h) = (10, 70); let old = vec![0u32; w * h]; let mut new = old.clone();
        assert!(super::areas(&old, &new, w, h).is_empty());
        new[5 * w + 3] = 1; new[6 * w + 7] = 1; new[69 * w] = 1;
        assert_eq!(super::areas(&old, &new, w, h), [(3, 5, 5, 2), (0, 69, 1, 1)]);
    }
}
