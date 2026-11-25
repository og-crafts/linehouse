//! Native tmux through control mode. Rules proved in the phase 0 test: state and capture on one command line; output
//! received before the capture reply is dropped; a pause at any time means "resync"; an unanswered command means the
//! link is dead; our own stale client is detached on return; an empty line is never sent.
use crate::{err, ssh::Conn, term::{pair, Cmd, Out, Sink, Term}, Error, Result};
use bytes::Bytes;
use russh::{client::Msg, Channel, ChannelMsg};
use serde::Serialize;
use std::{collections::{HashMap, VecDeque}, sync::Arc, time::{Duration, Instant}};
use tokio::sync::{mpsc, oneshot};

const HISTORY: u32 = 5000;
const REPLY_LIMIT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "t", rename_all = "camelCase")]
pub enum Node { Pane { id: u32, w: u32, h: u32 }, Row { w: u32, h: u32, kids: Vec<Node> }, Col { w: u32, h: u32, kids: Vec<Node> } }
/// Parses "csum,WxH,X,Y[,pane | {..} | [..]]".
pub fn layout(s: &str) -> Option<Node> {
    let (sum, rest) = s.split_once(',')?;
    if sum.len() != 4 { return None }
    let mut p = P { b: rest.as_bytes(), i: 0, n: 0 };
    let r = p.node(0)?;
    (p.i == p.b.len()).then_some(r)
}
struct P<'a> { b: &'a [u8], i: usize, n: usize }
impl P<'_> {
    fn num(&mut self) -> Option<u32> { let s = self.i; while self.i < self.b.len() && self.b[self.i].is_ascii_digit() { self.i += 1 } std::str::from_utf8(&self.b[s..self.i]).ok()?.parse().ok() }
    fn eat(&mut self, c: u8) -> Option<()> { (self.b.get(self.i) == Some(&c)).then(|| self.i += 1) }
    fn node(&mut self, d: u32) -> Option<Node> {
        self.n += 1;
        if d > 64 || self.n > 2000 { return None }
        let w = self.num()?; self.eat(b'x')?; let h = self.num()?; self.eat(b',')?; self.num()?; self.eat(b',')?; self.num()?;
        match *self.b.get(self.i)? {
            b',' => { self.i += 1; Some(Node::Pane { id: self.num()?, w, h }) }
            o @ (b'{' | b'[') => {
                self.i += 1; let mut kids = vec![];
                loop { kids.push(self.node(d + 1)?); if self.eat(b',').is_none() { break } }
                self.eat(if o == b'{' { b'}' } else { b']' })?;
                Some(if o == b'{' { Node::Row { w, h, kids } } else { Node::Col { w, h, kids } })
            }
            _ => None,
        }
    }
}
pub fn unescape(s: &[u8]) -> Vec<u8> {
    let (mut o, mut i) = (Vec::with_capacity(s.len()), 0);
    while i < s.len() {
        if s[i] == b'\\' && i + 3 < s.len() && s[i + 1..i + 4].iter().all(|c| (b'0'..=b'7').contains(c)) {
            o.push(((s[i + 1] - 48) as u32 * 64 + (s[i + 2] - 48) as u32 * 8 + (s[i + 3] - 48) as u32) as u8); i += 4
        } else { o.push(s[i]); i += 1 }
    }
    o
}
/// Quotes one argument for a tmux command line. Control characters could end the line, so they are refused.
pub fn quote(s: &str) -> Result<String> {
    if s.chars().any(char::is_control) { return err("Control characters are not allowed here."); }
    Ok(format!("'{}'", s.replace('\'', "'\\''")))
}
pub fn version(s: &str) -> Option<(u32, u32)> {
    let v = s.trim().strip_prefix("tmux ")?; let v = v.strip_prefix("next-").unwrap_or(v);
    let (a, b) = v.split_once('.')?;
    Some((a.parse().ok()?, b.chars().take_while(char::is_ascii_digit).collect::<String>().parse().ok()?))
}
#[derive(Debug, Clone, PartialEq)]
pub enum Line { Begin(Vec<u8>, bool), Output(u32, Vec<u8>), Pause(u32), Layout, Sessions, Path(u32, String), Exit(String), Other }
pub fn parse(l: &[u8]) -> Line {
    let pane = |b: &[u8]| std::str::from_utf8(b).ok()?.strip_prefix('%')?.parse::<u32>().ok();
    if let Some(x) = l.strip_prefix(b"%begin ") { return Line::Begin(x.to_vec(), x.ends_with(b" 1")) }
    if let Some(x) = l.strip_prefix(b"%output ") {
        if let Some(i) = x.iter().position(|c| *c == b' ') { if let Some(p) = pane(&x[..i]) { return Line::Output(p, unescape(&x[i + 1..])) } }
    }
    if let Some(x) = l.strip_prefix(b"%extended-output ") {
        if let (Some(i), Some(j)) = (x.iter().position(|c| *c == b' '), x.windows(3).position(|w| w == b" : ")) { if let Some(p) = pane(&x[..i]) { return Line::Output(p, unescape(&x[j + 3..])) } }
    }
    if let Some(x) = l.strip_prefix(b"%pause ") { if let Some(p) = pane(x) { return Line::Pause(p) } }
    if l.starts_with(b"%exit") { return Line::Exit(String::from_utf8_lossy(&l[5..]).trim().into()) }
    for k in [&b"%layout-change"[..], b"%window-", b"%unlinked-window", b"%session-window-changed", b"%session-changed"] { if l.starts_with(k) { return Line::Layout } }
    if let Some(x) = l.strip_prefix(b"%subscription-changed linehouse_cwd ") {
        if let Some(j) = x.windows(3).position(|w| w == b" : ") { if let Some(p) = x[..j].rsplit(|c| *c == b' ').next().and_then(pane) { return Line::Path(p, String::from_utf8_lossy(&x[j + 3..]).into()) } }
    }
    if l.starts_with(b"%sessions-changed") || l.starts_with(b"%session-renamed") { return Line::Sessions }
    Line::Other
}
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Window { pub id: u32, pub name: String, pub active: bool, pub zoomed: bool, pub active_pane: u32, pub layout: Node }
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "t", rename_all = "camelCase")]
pub enum Event { Windows { session: String, windows: Vec<Window> }, Path { pane: u32, path: String }, Exit { why: String, lost: bool } }
pub type EventSink = Arc<dyn Fn(Event) + Send + Sync>;
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe { pub version: String, pub native: bool, pub sessions: Vec<SessionInfo> }
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo { pub name: String, pub windows: u32, pub attached: u32, /// Seconds since something last happened in it, by the server's clock.
    pub idle: u64 }

/// Looks for tmux. None = not installed.
pub async fn probe(c: &Conn) -> Result<Option<Probe>> {
    let (code, out) = c.run("PATH=\"$PATH:/usr/local/bin:/opt/homebrew/bin\"; command -v tmux >/dev/null 2>&1 && tmux -V").await?;
    if code != Some(0) { return Ok(None) }
    let v = String::from_utf8_lossy(&out).trim().to_string();
    let (_, l) = c.run("PATH=\"$PATH:/usr/local/bin:/opt/homebrew/bin\"; date +%s; tmux list-sessions -F '#{session_windows} #{session_attached} #{session_activity} #{session_name}' 2>/dev/null").await?;
    let l = String::from_utf8_lossy(&l); let mut l = l.lines(); let now: u64 = l.next().and_then(|x| x.trim().parse().ok()).unwrap_or(0);
    let sessions = l.filter_map(|l| { let mut p = l.splitn(4, ' '); Some(SessionInfo { windows: p.next()?.parse().ok()?, attached: p.next()?.parse().ok()?, idle: now.saturating_sub(p.next()?.parse().ok()?), name: p.next()?.into() }) }).collect();
    Ok(Some(Probe { native: version(&v).is_some_and(|x| x >= (3, 2)), version: v, sessions }))
}
const PATHS: &str = "PATH=\"$PATH:/usr/local/bin:/opt/homebrew/bin\"; ";
/// The last lines a session shows, as plain text.
pub async fn preview(c: &Conn, name: &str) -> Result<Vec<String>> {
    let (_, o) = c.run(&format!("{PATHS}tmux capture-pane -p -t {}", quote(&format!("={name}:"))?)).await?;
    let t = String::from_utf8_lossy(&o); let l: Vec<String> = t.lines().map(|l| l.chars().filter(|c| !c.is_control()).take(200).collect::<String>()).collect();
    let end = l.iter().rposition(|x| !x.trim().is_empty()).map_or(0, |i| i + 1);
    Ok(l[end.saturating_sub(8)..end].to_vec())
}
/// Ends a session that is not open here.
pub async fn end(c: &Conn, name: &str) -> Result<()> {
    let (code, _) = c.run(&format!("{PATHS}tmux kill-session -t {}", quote(&format!("={name}"))?)).await?;
    if code == Some(0) { Ok(()) } else { err("The server did not end it.") }
}
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(tag = "t", rename_all = "camelCase")]
pub enum Action { Split { pane: u32, down: bool }, NewWindow, KillPane { pane: u32 }, KillWindow { window: u32 }, SelectPane { pane: u32 }, SelectWindow { window: u32 }, Zoom { pane: u32 }, ResizePane { pane: u32, w: u32, h: u32 }, RenameWindow { window: u32, name: String }, KillSession, Detach }
enum Op { Act(Action, oneshot::Sender<Result<()>>), Open(u32, Sink, oneshot::Sender<Term>), Pane(u32, Cmd), Paste(u32, String), Size(u16, u16) }
#[derive(Clone)]
pub struct Tmux { tx: mpsc::Sender<Op> }
enum Want { Ignore, Act(oneshot::Sender<Result<()>>), Windows, Path(u32), State(u32), Capture(u32), Stale, Me }
struct Pane { out: Out, sync: Link, state: Vec<String> }
#[derive(PartialEq)]
enum Link { Live, Waiting, Dirty }

impl Tmux {
    /// `tag` is stable per installation: it finds our own client left over from a dropped connection.
    pub async fn attach(c: Arc<Conn>, name: &str, tag: &str, cols: u16, rows: u16, ev: EventSink) -> Result<Tmux> {
        if !tag.chars().all(|c| c.is_ascii_alphanumeric()) || tag.is_empty() { return err("Invalid tag."); }
        if name.is_empty() || name.contains(['.', ':']) { return err("A tmux session name cannot be empty or contain . or :"); }
        let Some(p) = probe(&c).await? else { return err("tmux is not installed on this server.") };
        let Some(v) = version(&p.version) else { return err(format!("Unknown tmux version: {}", p.version)) };
        if v < (3, 2) { return err(format!("{} is too old to show natively (3.2 or newer needed).", p.version)); }
        let ch = c.h.channel_open_session().await?;
        let q = quote(name)?;
        ch.exec(true, format!("PATH=\"$PATH:/usr/local/bin:/opt/homebrew/bin\"; TERM=xterm-256color exec tmux -u -C new-session -A -s {q} -x {} -y {}", cols.max(2), rows.max(2))).await?;
        let (tx, rx) = mpsc::channel(512);
        let a = Actor { ch, _conn: c, ev, v, tag: tag.into(), name: name.into(), want: VecDeque::new(), block: None, panes: HashMap::new(), tx: tx.clone(), refresh: false, buf: vec![], size: (cols, rows), bye: None };
        tokio::spawn(a.run(rx));
        Ok(Tmux { tx })
    }
    pub async fn act(&self, a: Action) -> Result<()> {
        let (t, r) = oneshot::channel();
        self.tx.send(Op::Act(a, t)).await.map_err(|_| Error::Msg("tmux is not connected.".into()))?;
        r.await.unwrap_or_else(|_| err("tmux is not connected."))
    }
    pub async fn open(&self, pane: u32, sink: Sink) -> Result<Term> {
        let (t, r) = oneshot::channel();
        self.tx.send(Op::Open(pane, sink, t)).await.map_err(|_| Error::Msg("tmux is not connected.".into()))?;
        r.await.map_err(|_| Error::Msg("tmux is not connected.".into()))
    }
    pub async fn size(&self, c: u16, r: u16) { let _ = self.tx.send(Op::Size(c, r)).await; }
    pub async fn paste(&self, pane: u32, text: String) { let _ = self.tx.send(Op::Paste(pane, text)).await; }
}
struct Actor { ch: Channel<Msg>, _conn: Arc<Conn>, ev: EventSink, v: (u32, u32), tag: String, name: String, want: VecDeque<(Instant, Want)>, block: Option<(Vec<u8>, bool, Vec<Vec<u8>>)>, panes: HashMap<u32, Pane>, tx: mpsc::Sender<Op>, refresh: bool, buf: Vec<u8>, size: (u16, u16), bye: Option<(String, bool)> }
impl Actor {
    async fn send(&mut self, c: &str, w: Want) -> Result<()> {
        debug_assert!(!c.is_empty() && !c.contains('\n'));
        self.want.push_back((Instant::now(), w));
        Ok(self.ch.data_bytes(format!("{c}\n")).await?)
    }
    async fn run(mut self, mut rx: mpsc::Receiver<Op>) {
        let r = self.main(&mut rx).await;
        let (why, lost) = match (self.bye.take(), r) { (Some(b), _) => b, (None, Err(e)) => (e.to_string(), true), (None, Ok(())) => ("The connection dropped.".into(), true) };
        for (_, w) in self.want.drain(..) { if let Want::Act(t) = w { let _ = t.send(err("tmux is not connected.")); } }
        for (_, p) in self.panes.drain() { p.out.exit(if lost { format!("lost: {why}") } else { why.clone() }); }
        let _ = self.ch.close().await;
        (self.ev)(Event::Exit { why, lost });
    }
    async fn main(&mut self, rx: &mut mpsc::Receiver<Op>) -> Result<()> {
        let tag = self.tag.clone();
        self.send(&format!("show-options -sqv @linehouse_{tag}"), Want::Stale).await?;
        self.send("display-message -p '#{client_name} #{client_pid}'", Want::Me).await?;
        self.send("refresh-client -f pause-after=10", Want::Ignore).await?;
        // Told when a pane changes folder. Anything but plain ASCII arrives as ?, so a line break in a folder name cannot
        // become a line of its own; such names are then asked for, and the answer comes inside a block.
        self.send("refresh-client -B 'linehouse_cwd:%*:#{s|[^ -~]|?|:pane_current_path}'", Want::Ignore).await?;
        self.resize().await?;
        self.refresh = true;
        let mut tick = tokio::time::interval(Duration::from_millis(40));
        loop {
            tokio::select! {
                m = self.ch.wait() => match m {
                    None => return Ok(()),
                    Some(ChannelMsg::Data { data }) => { self.feed(&data).await?; if self.bye.is_some() { return Ok(()) } }
                    Some(ChannelMsg::ExtendedData { data, .. }) if self.want.len() > 2 => { let t = String::from_utf8_lossy(&data).trim().to_string(); if !t.is_empty() { self.bye = Some((t, false)); return Ok(()) } }
                    _ => {}
                },
                o = rx.recv() => match o { Some(o) => self.op(o).await?, None => return Ok(()) },
                _ = tick.tick() => {
                    if self.want.front().is_some_and(|(t, _)| t.elapsed() > REPLY_LIMIT) { return err("tmux stopped answering."); }
                    if self.refresh { self.refresh = false; self.send("list-windows -F '#{window_id} #{window_active} #{window_zoomed_flag} #{pane_id} #{window_visible_layout} #{session_name}\t#{window_name}'", Want::Windows).await?; }
                    let due: Vec<u32> = self.panes.iter().filter(|(_, p)| p.sync == Link::Dirty && p.out.room()).map(|(i, _)| *i).collect();
                    for i in due { self.sync(i).await?; }
                }
            }
        }
    }
    async fn resize(&mut self) -> Result<()> { let (c, r) = self.size; self.send(&format!("refresh-client -C {}x{}", c.max(2), r.max(2)), Want::Ignore).await }
    async fn sync(&mut self, id: u32) -> Result<()> {
        let Some(p) = self.panes.get_mut(&id) else { return Ok(()) };
        p.sync = Link::Waiting;
        if self.v >= (3, 2) { self.send(&format!("refresh-client -A '%{id}:continue'"), Want::Ignore).await?; }
        // One line, two commands: tmux reads nothing from the pane in between.
        self.want.push_back((Instant::now(), Want::State(id)));
        self.send(&format!("display-message -p -t %{id} '#{{cursor_x}} #{{cursor_y}} #{{pane_height}} #{{alternate_on}} #{{cursor_flag}} #{{keypad_cursor_flag}} #{{keypad_flag}} #{{mouse_standard_flag}} #{{mouse_button_flag}} #{{mouse_all_flag}} #{{mouse_sgr_flag}} #{{scroll_region_upper}} #{{scroll_region_lower}} #{{wrap_flag}} #{{insert_flag}}' ; capture-pane -p -e -S -{HISTORY} -t %{id}"), Want::Capture(id)).await
    }
    async fn feed(&mut self, d: &[u8]) -> Result<()> {
        self.buf.extend_from_slice(d);
        if self.buf.len() > 64 << 20 { return err("tmux sent an endless line."); }
        let mut all = std::mem::take(&mut self.buf);
        let mut s = 0;
        while let Some(n) = all[s..].iter().position(|c| *c == b'\n') {
            let mut l = &all[s..s + n];
            if l.ends_with(b"\r") { l = &l[..l.len() - 1]; }
            s += n + 1;
            let l = l.to_vec();
            self.line(l).await?;
        }
        all.drain(..s);
        self.buf = all;
        Ok(())
    }
    async fn line(&mut self, l: Vec<u8>) -> Result<()> {
        if let Some((id, own, lines)) = &mut self.block {
            let end = l.strip_prefix(b"%end ").is_some_and(|x| x == &id[..]);
            let bad = l.strip_prefix(b"%error ").is_some_and(|x| x == &id[..]);
            if !end && !bad { lines.push(l); return Ok(()) }
            let (own, lines) = (*own, std::mem::take(lines));
            self.block = None;
            return if own { self.reply(end, lines).await } else if bad { self.bye = Some((String::from_utf8_lossy(&lines.join(&b' ')).into(), false)); Ok(()) } else { Ok(()) };
        }
        match parse(&l) {
            Line::Begin(id, own) => self.block = Some((id, own, vec![])),
            Line::Output(p, b) => if let Some(x) = self.panes.get_mut(&p) { if x.sync == Link::Live && !x.out.try_data(&Bytes::from(b)) { x.sync = Link::Dirty; } },
            Line::Pause(p) => match self.panes.get_mut(&p) { Some(x) => x.sync = Link::Dirty, None => self.send(&format!("refresh-client -A '%{p}:continue'"), Want::Ignore).await? },
            Line::Path(pane, path) if path.contains('?') => self.send(&format!("display-message -p -t %{pane} '#{{pane_current_path}}'"), Want::Path(pane)).await?,
            Line::Path(pane, path) => if path.starts_with('/') { (self.ev)(Event::Path { pane, path }) },
            Line::Layout | Line::Sessions => self.refresh = true,
            Line::Exit(w) => self.bye = Some((if w.is_empty() { "Detached. The session keeps running on the server.".into() } else { w }, false)),
            Line::Other => {}
        }
        Ok(())
    }
    async fn reply(&mut self, ok: bool, lines: Vec<Vec<u8>>) -> Result<()> {
        let Some((_, w)) = self.want.pop_front() else { return err("tmux sent an answer nobody asked for.") };
        let text = || String::from_utf8_lossy(&lines.join(&b'\n')).to_string();
        match w {
            Want::Ignore => {}
            // A name of several lines is left out.
            Want::Path(pane) => if let [l] = &lines[..] { let path = String::from_utf8_lossy(l).to_string(); if ok && path.starts_with('/') && !path.chars().any(char::is_control) { (self.ev)(Event::Path { pane, path }) } },
            Want::Act(t) => { let _ = t.send(if ok { Ok(()) } else { err(text()) }); }
            Want::Stale => {
                // Only a control client with the same name and process id as the one we recorded.
                if let Some((n, pid)) = text().trim().rsplit_once(' ') {
                    if let (Ok(q), Ok(pid)) = (quote(n), pid.parse::<u32>()) { self.send(&format!("if-shell -F -t {q} '#{{&&:#{{client_control_mode}},#{{==:#{{client_pid}},{pid}}}}}' \"detach-client -t {}\"", n.chars().filter(|c| c.is_ascii_alphanumeric() || "/._-".contains(*c)).collect::<String>()), Want::Ignore).await?; }
                }
            }
            Want::Me => { let q = quote(text().trim())?; let tag = self.tag.clone(); self.send(&format!("set-option -s @linehouse_{tag} {q}"), Want::Ignore).await?; }
            Want::Windows if ok => {
                let mut v = vec![];
                for l in text().lines() {
                    let Some((a, name)) = l.split_once('\t') else { continue };
                    let f: Vec<&str> = a.splitn(6, ' ').collect();
                    if f.len() < 6 { continue }
                    let id = |s: &str| s[1.min(s.len())..].parse().ok();
                    let (Some(w), Some(p), Some(n)) = (id(f[0]), id(f[3]), layout(f[4])) else { continue };
                    self.name = f[5].into();
                    v.push(Window { id: w, name: name.into(), active: f[1] == "1", zoomed: f[2] == "1", active_pane: p, layout: n });
                }
                (self.ev)(Event::Windows { session: self.name.clone(), windows: v });
            }
            Want::Windows => {}
            Want::State(p) => if let Some(x) = self.panes.get_mut(&p) {
                if ok { x.state = text().split(' ').map(Into::into).collect(); } else { x.state.clear(); }
            },
            Want::Capture(p) => {
                if !ok { if let Some(x) = self.panes.remove(&p) { x.out.exit("The pane closed."); } return Ok(()) }
                if let Some(x) = self.panes.get_mut(&p) {
                    // A pause or overflow during the wait means this snapshot may already be stale: take another.
                    let dirty = x.sync == Link::Dirty;
                    x.out.reset(Bytes::from(screen(&x.state, &lines)));
                    x.sync = if dirty { Link::Dirty } else { Link::Live };
                }
            }
        }
        Ok(())
    }
    async fn op(&mut self, o: Op) -> Result<()> {
        match o {
            Op::Size(c, r) => { self.size = (c, r); self.resize().await?; }
            Op::Open(id, sink, t) => {
                let (term, out, mut rx) = pair(sink);
                let tx = self.tx.clone();
                tokio::spawn(async move { while let Some(c) = rx.recv().await { if tx.send(Op::Pane(id, c)).await.is_err() { break } } });
                self.panes.insert(id, Pane { out, sync: Link::Dirty, state: vec![] });
                let _ = t.send(term);
                self.sync(id).await?;
            }
            Op::Pane(id, Cmd::Write(b)) => for c in b.chunks(256) {
                let h = c.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(" ");
                self.send(&format!("send-keys -t %{id} -H {h}"), Want::Ignore).await?;
            },
            Op::Pane(id, Cmd::Close) => { self.panes.remove(&id); }
            Op::Pane(_, Cmd::Resize(..)) => {} // tmux owns pane sizes
            Op::Paste(id, t) => self.paste(id, t).await?,
            Op::Act(a, t) => {
                let c = match a {
                    Action::Split { pane, down } => format!("split-window {} -t %{pane} -c '#{{pane_current_path}}'", if down { "-v" } else { "-h" }),
                    Action::NewWindow => "new-window -c '#{pane_current_path}'".into(),
                    Action::KillPane { pane } => format!("kill-pane -t %{pane}"),
                    Action::KillWindow { window } => format!("kill-window -t @{window}"),
                    Action::SelectPane { pane } => format!("select-pane -t %{pane}"),
                    Action::SelectWindow { window } => format!("select-window -t @{window}"),
                    Action::Zoom { pane } => format!("resize-pane -Z -t %{pane}"),
                    Action::ResizePane { pane, w, h } => format!("resize-pane -t %{pane} -x {} -y {}", w.max(1), h.max(1)),
                    Action::RenameWindow { window, name } => match quote(&name) { Ok(q) => format!("rename-window -t @{window} -- {q}"), Err(e) => { let _ = t.send(Err(e)); return Ok(()) } },
                    Action::KillSession => "kill-session".into(),
                    Action::Detach => "detach-client".into(),
                };
                self.send(&c, Want::Act(t)).await?;
            }
        }
        Ok(())
    }
    /// Through a tmux buffer, so tmux itself adds bracketed-paste marks when the program asked for them. Line breaks
    /// cannot travel inside a command line, so each line is appended with an escaped newline.
    async fn paste(&mut self, id: u32, t: String) -> Result<()> {
        let clean: String = t.replace("\r\n", "\n").chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect();
        if clean.is_empty() { return Ok(()) }
        let buf = format!("linehouse-{}", uuid::Uuid::new_v4().simple());
        let mut rest = clean.as_str(); let mut first = true;
        while !rest.is_empty() {
            let mut n = rest.len().min(4000); while !rest.is_char_boundary(n) { n -= 1 }
            let part: String = rest[..n].chars().map(|c| match c { '\\' => "\\\\".into(), '"' => "\\\"".into(), '$' => "\\$".into(), '\n' => "\\n".into(), '\t' => "\\t".into(), c => c.to_string() }).collect();
            rest = &rest[n..];
            self.send(&format!("set-buffer {}-b {buf} -- \"{part}\"", if first { "" } else { "-a " }), Want::Ignore).await?;
            first = false;
        }
        self.send(&format!("paste-buffer -d -p -b {buf} -t %{id}"), Want::Ignore).await
    }
}
/// What to write to a cleared terminal so it equals the pane.
fn screen(st: &[String], lines: &[Vec<u8>]) -> Vec<u8> {
    let n = |i: usize| st.get(i).and_then(|s| s.trim().parse::<usize>().ok()).unwrap_or(0);
    let on = |i| n(i) == 1;
    let (x, y, height) = (n(0), n(1), n(2).max(1));
    let hist = lines.len().saturating_sub(height);
    let mut o = b"\x1bc".to_vec();
    let put = |o: &mut Vec<u8>, ls: &[Vec<u8>]| for (i, l) in ls.iter().enumerate() { if i > 0 { o.extend(b"\r\n") } o.extend(l); };
    if on(3) {
        put(&mut o, &lines[..hist]);
        o.extend(b"\x1b[0m\x1b[?1049h\x1b[H\x1b[2J");
        put(&mut o, &lines[hist..]);
    } else {
        put(&mut o, lines);
        // capture-pane may leave out empty rows at the bottom
        for _ in lines.len()..height { o.extend(b"\r\n"); }
    }
    o.extend(b"\x1b[0m");
    let (u, l) = (n(11), n(12));
    if l > u && (u > 0 || l + 1 < height) { o.extend(format!("\x1b[{};{}r", u + 1, l + 1).bytes()); }
    o.extend(format!("\x1b[{};{}H", y + 1, x + 1).bytes());
    if st.len() > 4 && !on(4) { o.extend(b"\x1b[?25l"); }
    if on(5) { o.extend(b"\x1b[?1h"); }
    if on(6) { o.extend(b"\x1b="); }
    for (i, m) in [(7, 1000), (8, 1002), (9, 1003), (10, 1006)] { if on(i) { o.extend(format!("\x1b[?{m}h").bytes()); } }
    if st.len() > 13 && !on(13) { o.extend(b"\x1b[?7l"); }
    if on(14) { o.extend(b"\x1b[4h"); }
    o
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn layouts() {
        assert_eq!(layout("a87d,100x30,0,0,0"), Some(Node::Pane { id: 0, w: 100, h: 30 }));
        let n = layout("6b8b,100x30,0,0{50x30,0,0,0,49x30,51,0[49x15,51,0,1,49x14,51,16,7]}").unwrap();
        let Node::Row { kids, .. } = n else { panic!() };
        assert!(matches!(&kids[1], Node::Col { kids, .. } if kids.len() == 2));
        for bad in ["", "x", "6b8b,100x30,0,0{", "6b8b,100x30,0,0{50x30,0,0,0]", "6b8b,9999999999999x1,0,0,1", "6b8b,1x1,0,0,1junk"] { assert_eq!(layout(bad), None, "{bad}"); }
        assert_eq!(layout(&format!("6b8b,{}", "1x1,0,0{".repeat(5000))), None);
    }
    #[test]
    fn lines() {
        assert_eq!(parse(br"%output %3 a\033[1mb\134\015\012"), Line::Output(3, b"a\x1b[1mb\\\r\n".to_vec()));
        assert_eq!(parse(b"%extended-output %3 0 : x : y"), Line::Output(3, b"x : y".to_vec()));
        assert_eq!(parse(b"%output %x nope"), Line::Other);
        assert_eq!(parse(b"%pause %9"), Line::Pause(9));
        assert_eq!(unescape(b"\\12"), b"\\12");
    }
    #[test]
    fn versions_and_quotes() {
        assert_eq!(version("tmux 3.2a\n"), Some((3, 2))); assert_eq!(version("tmux next-3.7"), Some((3, 7))); assert_eq!(version("x"), None);
        assert_eq!(quote("a'b").unwrap(), "'a'\\''b'"); assert!(quote("a\nkill-server").is_err());
    }
    #[test]
    fn parsers_survive_noise() {
        let mut x = 1u64;
        for _ in 0..20_000 {
            let b: Vec<u8> = (0..40).map(|_| { x ^= x << 13; x ^= x >> 7; x ^= x << 17; b"%output extnd:\\0127{}[],x% \xff"[(x % 28) as usize] }).collect();
            let _ = parse(&b); let _ = parse(&[b"%output %1 ", &b[..]].concat()); let _ = layout(&String::from_utf8_lossy(&b));
        }
    }
}
