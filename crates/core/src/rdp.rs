//! Remote desktop (RDP) through the helper program. The password goes from the vault, or from the person's answer,
//! straight to the helper; the window never sees it. A jump host carries the connection through a private local port.
use crate::{err, model::{Session, TunnelDef, TunnelKind}, ssh::{Conn, Ctx, Question}, term::{pair, Cmd, Sink, Term}, tunnel, Error, Result};
use bytes::Bytes;
use std::{path::Path, process::Stdio, sync::Arc};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use zeroize::Zeroizing;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Start<'a> { host: &'a str, port: u16, user: &'a str, domain: &'a str, password: &'a str, width: u16, height: u16, allow_tls: bool }
pub async fn open(ctx: &Ctx, s: &Session, via: Option<Arc<Conn>>, helper: &Path, w: u16, h: u16, sink: Sink) -> Result<Term> {
    if !s.proxy.is_empty() { return err("A remote desktop cannot use a proxy. Use a jump host."); }
    if !helper.is_file() { return err("The remote desktop helper is missing from this installation."); }
    if s.user.is_empty() { return err("Enter a user name."); }
    let (domain, user) = s.user.split_once('\\').unwrap_or(("", &s.user));
    let pw: Zeroizing<String> = match &s.password_id { Some(i) => ctx.vault.get(i)?, None => match ctx.ask.secret(&Question { title: &format!("{}@{}", s.user, s.host), prompt: "Password", echo: false, session: &s.id, slot: None }).await { Some(p) => p, None => return err("Cancelled.") } };
    let tun = match via {
        Some(c) => Some(tunnel::start(c, TunnelDef { name: String::new(), id: String::new(), kind: TunnelKind::Local, bind: "127.0.0.1".into(), bind_port: 0, to_host: s.host.clone(), to_port: s.port, auto_start: false }).await?),
        None => None,
    };
    let (host, port) = tun.as_ref().map(|t| ("127.0.0.1", t.port)).unwrap_or((&s.host, s.port));
    let mut line = Zeroizing::new(serde_json::to_vec(&Start { host, port, user, domain, password: &pw, width: w.clamp(200, 8192), height: h.clamp(200, 8192), allow_tls: s.rdp_allow_tls })?);
    line.push(b'\n');
    let mut c = tokio::process::Command::new(helper);
    c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)] c.creation_flags(0x0800_0000);
    let mut child = c.spawn().map_err(|e| Error::Msg(format!("The remote desktop helper did not start: {e}")))?;
    let (mut i, mut o) = (child.stdin.take().unwrap(), child.stdout.take().unwrap());
    i.write_all(&line).await?; i.flush().await?; drop(line);
    let (term, out, mut rx) = pair(sink);
    tokio::spawn(async move {
        while let Some(c) = rx.recv().await { match c { Cmd::Write(b) => if i.write_all(&b).await.is_err() { break }, Cmd::Close => break, Cmd::Resize(..) => {} } }
        drop(i); // the helper leaves the session when its input ends
    });
    tokio::spawn(async move {
        let mut b = vec![0; 64 * 1024];
        loop { match o.read(&mut b).await { Ok(0) | Err(_) => break, Ok(n) => out.data(Bytes::copy_from_slice(&b[..n])).await } }
        let _ = child.kill().await;
        out.exit("The desktop closed.");
        if let Some(t) = tun { t.stop().await; }
    });
    Ok(term)
}
