//! Port forwarding: local, remote and dynamic (SOCKS5). No limit on how many.
use crate::{err, model::*, ssh::Conn, Result};
use std::sync::Arc;
use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::{TcpListener, TcpStream}, task::JoinHandle};

pub struct Tunnel { pub def: TunnelDef, pub port: u16, conn: Arc<Conn>, task: Option<JoinHandle<()>>, remote: Option<u32> }
pub async fn start(conn: Arc<Conn>, def: TunnelDef) -> Result<Tunnel> {
    let bind = if def.bind.is_empty() { "127.0.0.1".to_string() } else { def.bind.clone() };
    if def.kind != TunnelKind::Dynamic && (def.to_host.is_empty() || def.to_port == 0) { return err("Enter where the tunnel goes."); }
    if def.kind == TunnelKind::Remote {
        // Registered before asking: a connection can arrive right after the answer.
        if def.bind_port != 0 { conn.remotes.lock().unwrap().insert(def.bind_port as u32, (def.to_host.clone(), def.to_port)); }
        let got = match conn.h.tcpip_forward(bind, def.bind_port as u32).await { Ok(p) => p, Err(e) => { conn.remotes.lock().unwrap().remove(&(def.bind_port as u32)); return Err(e.into()) } };
        let p = if def.bind_port == 0 { got } else { def.bind_port as u32 };
        conn.remotes.lock().unwrap().insert(p, (def.to_host.clone(), def.to_port));
        return Ok(Tunnel { port: p as u16, def, conn, task: None, remote: Some(p) });
    }
    let l = TcpListener::bind((bind.as_str(), def.bind_port)).await.map_err(|e| crate::Error::Msg(format!("Port {} on {bind}: {e}", def.bind_port)))?;
    let port = l.local_addr()?.port();
    let (c, d) = (conn.clone(), def.clone());
    let task = tokio::spawn(async move {
        let mut set = tokio::task::JoinSet::new(); // dropped with the task: stopping a tunnel ends its connections
        loop {
            tokio::select! {
                a = l.accept() => { let Ok((s, _)) = a else { continue }; let (c, d) = (c.clone(), d.clone()); set.spawn(async move { let _ = serve(s, c, d).await; }); }
                Some(_) = set.join_next(), if !set.is_empty() => {}
            }
        }
    });
    Ok(Tunnel { def, port, conn, task: Some(task), remote: None })
}
async fn serve(mut s: TcpStream, c: Arc<Conn>, d: TunnelDef) -> Result<()> {
    let (h, p) = if d.kind == TunnelKind::Dynamic {
        match tokio::time::timeout(std::time::Duration::from_secs(10), socks(&mut s)).await { Ok(r) => r?, Err(_) => return err("timeout") }
    } else { (d.to_host, d.to_port) };
    match c.h.channel_open_direct_tcpip(h, p as u32, "127.0.0.1", 0).await {
        Ok(ch) => {
            if d.kind == TunnelKind::Dynamic { s.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await?; }
            tokio::io::copy_bidirectional(&mut s, &mut ch.into_stream()).await?;
        }
        Err(e) => { if d.kind == TunnelKind::Dynamic { s.write_all(&[5, 5, 0, 1, 0, 0, 0, 0, 0, 0]).await?; } return Err(e.into()) }
    }
    Ok(())
}
async fn socks(s: &mut TcpStream) -> Result<(String, u16)> {
    let mut h = [0; 2]; s.read_exact(&mut h).await?;
    if h[0] != 5 { return err("Only SOCKS5."); }
    let mut m = vec![0; h[1] as usize]; s.read_exact(&mut m).await?;
    if !m.contains(&0) { s.write_all(&[5, 255]).await?; return err("No supported method."); }
    s.write_all(&[5, 0]).await?;
    let mut r = [0; 4]; s.read_exact(&mut r).await?;
    if r[1] != 1 { s.write_all(&[5, 7, 0, 1, 0, 0, 0, 0, 0, 0]).await?; return err("Only CONNECT."); }
    let host = match r[3] {
        1 => { let mut a = [0; 4]; s.read_exact(&mut a).await?; std::net::Ipv4Addr::from(a).to_string() }
        4 => { let mut a = [0; 16]; s.read_exact(&mut a).await?; std::net::Ipv6Addr::from(a).to_string() }
        3 => { let n = s.read_u8().await?; let mut a = vec![0; n as usize]; s.read_exact(&mut a).await?; match String::from_utf8(a) { Ok(x) => x, Err(_) => return err("Bad name.") } }
        _ => return err("Bad address."),
    };
    Ok((host, s.read_u16().await?))
}
impl Tunnel {
    pub async fn stop(mut self) {
        if let Some(t) = self.task.take() { t.abort(); }
        if let Some(p) = self.remote { self.conn.remotes.lock().unwrap().remove(&p); let b = if self.def.bind.is_empty() { "127.0.0.1" } else { &self.def.bind }; let _ = self.conn.h.cancel_tcpip_forward(b, p).await; }
    }
}
impl Drop for Tunnel { fn drop(&mut self) { if let Some(t) = &self.task { t.abort(); } } }
