//! SSH connections: host keys, sign-in, jump hosts, agent, shells.
use crate::{err, hostkeys::{self, Verdict}, model::Session, term::{pair, Cmd, Sink, Term}, vault::Vault, Error, Result};
use async_trait::async_trait;
use russh::{client::{self, AuthResult, ChannelOpenHandle, Handle, KeyboardInteractiveAuthResponse, Msg}, keys::{self, PrivateKeyWithHashAlg, PublicKeyOrCertificate}, Channel, ChannelMsg, MethodKind};
use std::{collections::HashMap, path::PathBuf, sync::{Arc, Mutex}, time::Duration};
use zeroize::Zeroizing;

/// Questions only a person can answer.
#[async_trait]
pub trait Ask: Send + Sync {
    async fn host_key(&self, host: &str, port: u16, kind: &str, fingerprint: &str) -> bool;
    /// `echo` false = hide what is typed. None = cancelled.
    async fn secret(&self, q: &Question<'_>) -> Option<Zeroizing<String>>;
    /// How far the connection has come, for the person to see.
    fn step(&self, _host: &str, _step: Step) {}
}
/// `session` and `slot`: where the answer belongs when the person wants it saved. No slot = a one-time code; never saved.
pub struct Question<'a> { pub title: &'a str, pub prompt: &'a str, pub echo: bool, pub session: &'a str, pub slot: Option<Slot> }
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Slot { Password, Passphrase }
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Step { Reached, KeyKnown, KeyAccepted, KeyRefused, AgentRefused, PasswordRefused, SignedIn }
pub type Remotes = Arc<Mutex<HashMap<u32, (String, u16)>>>;
pub struct Client { host: String, port: u16, known: PathBuf, ask: Arc<dyn Ask>, refused: Arc<Mutex<Option<Error>>>, remotes: Remotes, agent_ok: bool, x11: Option<[u8; 16]> }
impl client::Handler for Client {
    type Error = russh::Error;
    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> std::result::Result<bool, russh::Error> {
        let key = key.public_key().to_owned();
        let got = hostkeys::fingerprint(&key);
        let refuse = |e| { *self.refused.lock().unwrap() = Some(e); Ok(false) };
        match hostkeys::check(&self.host, self.port, &key, &self.known) {
            Ok(Verdict::Known) => { self.ask.step(&self.host, Step::KeyKnown); Ok(true) }
            Ok(Verdict::Changed { expected }) => refuse(Error::HostKeyChanged { host: self.host.clone(), expected, got }),
            Ok(Verdict::Revoked) => refuse(Error::Msg(format!("The key of {} is marked as revoked.", self.host))),
            Ok(Verdict::Unknown) => {
                if !self.ask.host_key(&self.host, self.port, key.algorithm().as_str(), &got).await { return refuse(Error::HostKeyRefused); }
                match hostkeys::learn(&self.host, self.port, &key, &self.known) { Ok(()) => { self.ask.step(&self.host, Step::KeyAccepted); Ok(true) } Err(e) => refuse(e) }
            }
            Err(e) => refuse(e),
        }
    }
    async fn server_channel_open_forwarded_tcpip(&mut self, ch: Channel<Msg>, _a: &str, port: u32, _o: &str, _op: u32, reply: ChannelOpenHandle, _s: &mut client::Session) -> std::result::Result<(), russh::Error> {
        // Only ports this app asked for.
        let to = self.remotes.lock().unwrap().get(&port).cloned();
        let Some((h, p)) = to else { reply.reject(russh::ChannelOpenFailure::AdministrativelyProhibited).await; return Ok(()) };
        reply.accept().await;
        tokio::spawn(async move {
            if let Ok(mut s) = tokio::net::TcpStream::connect((h.as_str(), p)).await { let _ = tokio::io::copy_bidirectional(&mut s, &mut ch.into_stream()).await; }
        });
        Ok(())
    }
    async fn server_channel_open_x11(&mut self, ch: Channel<Msg>, _a: &str, _p: u32, reply: ChannelOpenHandle, _s: &mut client::Session) -> std::result::Result<(), russh::Error> {
        let Some(c) = self.x11 else { reply.reject(russh::ChannelOpenFailure::AdministrativelyProhibited).await; return Ok(()) };
        reply.accept().await;
        tokio::spawn(async move { let _ = crate::x11::serve(ch.into_stream(), c).await; });
        Ok(())
    }
    async fn server_channel_open_agent_forward(&mut self, ch: Channel<Msg>, reply: ChannelOpenHandle, _s: &mut client::Session) -> std::result::Result<(), russh::Error> {
        if !self.agent_ok { reply.reject(russh::ChannelOpenFailure::AdministrativelyProhibited).await; return Ok(()) }
        #[cfg(unix)]
        if let Some(p) = std::env::var_os("SSH_AUTH_SOCK") {
            reply.accept().await;
            tokio::spawn(async move {
                if let Ok(mut s) = tokio::net::UnixStream::connect(p).await { let _ = tokio::io::copy_bidirectional(&mut s, &mut ch.into_stream()).await; }
            });
            return Ok(());
        }
        let _ = ch;
        reply.reject(russh::ChannelOpenFailure::AdministrativelyProhibited).await;
        Ok(())
    }
}
pub struct Conn { pub h: Handle<Client>, pub remotes: Remotes, pub session: Session, x11: Option<[u8; 16]>, _via: Option<Arc<Conn>>, shells: Arc<tokio::sync::Mutex<std::collections::HashSet<u32>>>, unsure: Arc<std::sync::atomic::AtomicBool> }
/// The process behind a plain shell, once known.
pub type Pid = Arc<std::sync::OnceLock<u32>>;
pub struct Ctx { pub known: PathBuf, pub vault: Arc<Vault>, pub ask: Arc<dyn Ask>, pub lookup: Arc<dyn Fn(&str) -> Result<Session> + Send + Sync> }

pub fn expand(p: &str) -> PathBuf {
    match p.strip_prefix("~/").or_else(|| p.strip_prefix("~\\")) { Some(r) => std::env::home_dir().unwrap_or_default().join(r), None => p.into() }
}
pub async fn connect(ctx: &Ctx, s: &Session) -> Result<Arc<Conn>> { connect_depth(ctx, s, 0).await }
fn connect_depth<'a>(ctx: &'a Ctx, s: &'a Session, depth: u8) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Arc<Conn>>> + Send + 'a>> {
    Box::pin(async move {
        if depth > 5 { return err("Too many jump hosts, or they point at each other."); }
        if s.user.is_empty() { return err("Enter a user name."); }
        let refused = Arc::new(Mutex::new(None));
        let remotes: Remotes = Default::default();
        let x11 = s.x11.then(crate::x11::cookie);
        let cl = Client { x11, host: s.host.clone(), port: s.port, known: ctx.known.clone(), ask: ctx.ask.clone(), refused: refused.clone(), remotes: remotes.clone(), agent_ok: s.agent_forward };
        let mut cfg = client::Config { keepalive_interval: Some(Duration::from_secs(15)), keepalive_max: 3, nodelay: true, ..Default::default() };
        // Ask for the key types we already know, so a different type is not offered by accident.
        let saved = hostkeys::saved_algorithms(&s.host, s.port, &ctx.known);
        if !saved.is_empty() {
            let mut l: Vec<_> = cfg.preferred.key.iter().filter(|a| saved.contains(a)).cloned().collect();
            l.extend(cfg.preferred.key.iter().filter(|a| !saved.contains(a)).cloned());
            cfg.preferred.key = l.into();
        }
        if s.compress { cfg.preferred.compression = vec![russh::compression::ZLIB_LEGACY, russh::compression::ZLIB, russh::compression::NONE].into(); }
        let cfg = Arc::new(cfg);
        let (r, via) = match &s.jump {
            Some(j) => {
                let js = (ctx.lookup)(j)?;
                let up = connect_depth(ctx, &js, depth + 1).await?;
                let ch = up.h.channel_open_direct_tcpip(s.host.clone(), s.port as u32, "127.0.0.1", 0).await?; ctx.ask.step(&s.host, Step::Reached);
                (client::connect_stream(cfg, ch.into_stream(), cl).await, Some(up))
            }
            None => {
                let tcp = crate::net::tcp(&s.host, s.port, &s.proxy).await?;
                let _ = tcp.set_nodelay(true); ctx.ask.step(&s.host, Step::Reached);
                (client::connect_stream(cfg, tcp, cl).await, None)
            }
        };
        let mut h = match r { Ok(h) => h, Err(e) => return Err(refused.lock().unwrap().take().unwrap_or(e.into())) };
        sign_in(ctx, s, &mut h).await?; ctx.ask.step(&s.host, Step::SignedIn);
        Ok(Arc::new(Conn { h, remotes, session: s.clone(), x11, _via: via, shells: Default::default(), unsure: Default::default() }))
    })
}
async fn sign_in(ctx: &Ctx, s: &Session, h: &mut Handle<Client>) -> Result<()> {
    let user = s.user.as_str();
    let mut left = match h.authenticate_none(user).await? { AuthResult::Success => return Ok(()), AuthResult::Failure { remaining_methods, .. } => remaining_methods };
    macro_rules! done { ($r:expr) => { match $r { AuthResult::Success => return Ok(()), AuthResult::Failure { remaining_methods, .. } => left = remaining_methods } } }
    if left.contains(&MethodKind::PublicKey) {
        let rsa = h.best_supported_rsa_hash().await?.flatten();
        if !s.key_path.is_empty() {
            let p = expand(&s.key_path);
            let saved = match &s.passphrase_id { Some(i) => Some(ctx.vault.get(i)?), None => None };
            let key = match keys::load_secret_key(&p, saved.as_ref().map(|x| x.as_str())) {
                Ok(k) => k,
                Err(keys::Error::KeyIsEncrypted) => {
                    let Some(pw) = ctx.ask.secret(&Question { title: &p.display().to_string(), prompt: "Key passphrase", echo: false, session: &s.id, slot: Some(Slot::Passphrase) }).await else { return err("Cancelled.") };
                    keys::load_secret_key(&p, Some(pw.as_str()))?
                }
                Err(e) => return err(format!("Could not read {}: {e}", p.display())),
            };
            let mut cp = p.into_os_string(); cp.push("-cert.pub");
            let hash = if key.algorithm().is_rsa() { rsa } else { None };
            let key = Arc::new(key);
            if let Ok(c) = keys::load_openssh_certificate(&cp) { done!(h.authenticate_openssh_cert(user, key.clone(), c).await?); }
            done!(h.authenticate_publickey(user, PrivateKeyWithHashAlg::new(key, hash)).await?);
            ctx.ask.step(&s.host, Step::KeyRefused);
        }
        if s.use_agent && left.contains(&MethodKind::PublicKey) {
            if let Some(mut a) = agent().await {
                let mut tried = false;
                // Servers usually allow about six tries; leave room for a password.
                for id in a.request_identities().await.unwrap_or_default().into_iter().take(4) {
                    let k = id.public_key().into_owned();
                    let hash = if k.algorithm().is_rsa() { rsa } else { None };
                    if let Ok(r) = h.authenticate_publickey_with(user, k, hash, &mut a).await { done!(r); tried = true; }
                }
                if tried { ctx.ask.step(&s.host, Step::AgentRefused); }
            }
        }
    }
    let who = format!("{user}@{}", s.host);
    let saved = match &s.password_id { Some(i) => Some(ctx.vault.get(i)?), None => None };
    if left.contains(&MethodKind::KeyboardInteractive) {
        let mut r = h.authenticate_keyboard_interactive_start(user, None).await?;
        let mut used = false;
        loop {
            match r {
                KeyboardInteractiveAuthResponse::Success => return Ok(()),
                KeyboardInteractiveAuthResponse::Failure { remaining_methods, .. } => { left = remaining_methods; break }
                KeyboardInteractiveAuthResponse::InfoRequest { prompts, instructions, .. } => {
                    let mut ans = vec![];
                    for p in &prompts {
                        // A saved password answers one hidden password question, once.
                        let a = match &saved { Some(v) if !used && !p.echo && p.prompt.to_lowercase().contains("password") => { used = true; v.clone() }
                            _ => match ctx.ask.secret(&Question { title: &who, prompt: if p.prompt.is_empty() { &instructions } else { &p.prompt }, echo: p.echo, session: &s.id, slot: (!p.echo && prompts.len() == 1 && p.prompt.to_lowercase().contains("password")).then_some(Slot::Password) }).await { Some(v) => v, None => return err("Cancelled.") } };
                        ans.push(a.to_string());
                    }
                    r = h.authenticate_keyboard_interactive_respond(ans).await?;
                }
            }
        }
    }
    if left.contains(&MethodKind::Password) {
        if let Some(v) = &saved { done!(h.authenticate_password(user, v.to_string()).await?); ctx.ask.step(&s.host, Step::PasswordRefused); }
        for _ in 0..2 {
            if !left.contains(&MethodKind::Password) { break }
            let Some(v) = ctx.ask.secret(&Question { title: &who, prompt: "Password", echo: false, session: &s.id, slot: Some(Slot::Password) }).await else { return err("Cancelled.") };
            done!(h.authenticate_password(user, v.to_string()).await?); ctx.ask.step(&s.host, Step::PasswordRefused);
        }
    }
    Err(Error::Auth(left.iter().map(|m| <&str>::from(m).to_string()).collect::<Vec<_>>().join(", ")))
}
type Agent = keys::agent::client::AgentClient<Box<dyn keys::agent::client::AgentStream + Send + Unpin>>;
async fn agent() -> Option<Agent> {
    #[cfg(unix)]
    { keys::agent::client::AgentClient::connect_env().await.ok().map(|a| a.dynamic()) }
    #[cfg(windows)]
    {
        if let Ok(a) = keys::agent::client::AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent").await { return Some(a.dynamic()); }
        keys::agent::client::AgentClient::connect_pageant().await.ok().map(|a| a.dynamic())
    }
}
/// How many keys the SSH agent offers; None = no agent.
pub async fn agent_keys() -> Option<usize> { Some(agent().await?.request_identities().await.ok()?.len()) }
impl Conn {
    pub fn closed(&self) -> bool { self.h.is_closed() }
    pub async fn bye(&self) { let _ = self.h.disconnect(russh::Disconnect::ByApplication, "", "").await; }
    /// Runs a command; returns (exit status, stdout).
    pub async fn run(&self, cmd: &str) -> Result<(Option<u32>, Vec<u8>)> { self.run_for(cmd, Duration::from_secs(20)).await }
    pub async fn run_for(&self, cmd: &str, limit: Duration) -> Result<(Option<u32>, Vec<u8>)> {
        // Dropping the channel closes it.
        match tokio::time::timeout(limit, self.run_free(cmd)).await { Ok(r) => r, Err(_) => err("The server did not answer in time.") }
    }
    /// A POSIX script, given to sh on its input: whatever the sign-in shell is, it only sees the word sh.
    pub async fn script(&self, text: &str, limit: Duration) -> Result<(Option<u32>, Vec<u8>)> {
        match tokio::time::timeout(limit, self.run_fed("sh", Some(text))).await { Ok(r) => r, Err(_) => err("The server did not answer in time.") }
    }
    async fn run_free(&self, cmd: &str) -> Result<(Option<u32>, Vec<u8>)> { self.run_fed(cmd, None).await }
    async fn run_fed(&self, cmd: &str, input: Option<&str>) -> Result<(Option<u32>, Vec<u8>)> {
        let mut ch = self.h.channel_open_session().await?;
        ch.exec(true, cmd).await?;
        if let Some(t) = input { ch.data_bytes(format!("{t}\n")).await?; ch.eof().await?; }
        let (mut out, mut code) = (vec![], None);
        while let Some(m) = ch.wait().await {
            match m { ChannelMsg::Data { data } => { let n = data.len().min((1usize << 20).saturating_sub(out.len())); out.extend_from_slice(&data[..n]) }, ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status), _ => {} }
        }
        Ok((code, out))
    }
    pub async fn shell(self: &Arc<Self>, cols: u16, rows: u16, sink: Sink) -> Result<Term> { Ok(self.shell_pid(cols, rows, sink).await?.0) }
    /// Also finds the shell's process, so the folder it is in can be read later.
    pub async fn shell_pid(self: &Arc<Self>, cols: u16, rows: u16, sink: Sink) -> Result<(Term, Pid)> {
        // One at a time: the new process is told from the ones already known.
        // A slow search never holds up another shell for long; that one then goes without a known process.
        use std::sync::atomic::Ordering::SeqCst;
        let known = tokio::time::timeout(Duration::from_secs(2), self.shells.clone().lock_owned()).await.ok();
        if known.is_none() { self.unsure.store(true, SeqCst); }
        let ch = self.h.channel_open_session().await?;
        if self.session.agent_forward { let _ = ch.agent_forward(false).await; }
        if let Some(c) = self.x11 { ch.request_x11(false, false, crate::x11::PROTO, crate::x11::hex(&c), 0).await?; }
        for (k, v) in &self.session.env { ch.set_env(false, k.clone(), v.clone()).await?; }
        ch.request_pty(false, "xterm-256color", cols.max(1) as u32, rows.max(1) as u32, 0, 0, &[]).await?;
        ch.request_shell(true).await?;
        let (term, out, mut rx) = pair(sink);
        let (mut r, w) = ch.split();
        let keep = self.clone();
        let pid = Pid::default();
        let (c, found, unsure) = (self.clone(), pid.clone(), self.unsure.clone());
        tokio::spawn(async move {
            let Some(mut known) = known else { return };
            for wait in [150, 400, 1200] {
                tokio::time::sleep(Duration::from_millis(wait)).await;
                // Once one shell could not be told apart, later ones cannot be either.
                if unsure.load(SeqCst) { return }
                let Some(l) = c.shell_pids().await else { break };
                let new: Vec<u32> = l.iter().copied().filter(|p| !known.contains(p)).collect();
                known.retain(|p| l.contains(p));
                // Two at once means we cannot tell which is ours.
                if let [p] = new[..] { known.insert(p); let _ = found.set(p); return }
                if !new.is_empty() { break }
            }
            unsure.store(true, SeqCst);
        });
        if !self.session.start_command.is_empty() { w.data_bytes(format!("{}\n", self.session.start_command)).await?; }
        let wt = tokio::spawn(async move {
            while let Some(c) = rx.recv().await {
                let ok = match c {
                    Cmd::Write(b) => w.data_bytes(b).await.is_ok(),
                    Cmd::Resize(c, r) => w.window_change(c as u32, r as u32, 0, 0).await.is_ok(),
                    Cmd::Close => { let _ = w.close().await; false }
                };
                if !ok { break }
            }
        });
        tokio::spawn(async move {
            let mut clean = None;
            while let Some(m) = r.wait().await {
                match m {
                    ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => out.data(data.into()).await,
                    ChannelMsg::ExitStatus { exit_status } => clean = Some(format!("Session ended ({exit_status}).")),
                    ChannelMsg::ExitSignal { .. } => clean = Some("Session ended by a signal.".into()),
                    _ => {}
                }
            }
            wt.abort();
            // "lost:" tells the app to reconnect; a normal exit does not.
            out.exit(clean.unwrap_or_else(|| "lost: The connection dropped.".into()));
            drop(keep);
        });
        Ok((term, pid))
    }
}
