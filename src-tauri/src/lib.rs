//! The desktop shell: thin commands over linehouse-core. Secrets go in; none come out.
use linehouse_core::{keys, log, net, rdp, servers, sync, tools, files::{safe_name, Entry, Files, Stamp}, import, model::*, pty, ssh::{self, Ask, Conn, Ctx}, store::Store, term::{Event, Sink, Term}, tmux::{self, Action, Tmux}, tunnel::{self, Tunnel}, vault::{self, Vault}};
use serde::Serialize;
use std::{collections::HashMap, path::PathBuf, sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex}};
use tauri::{ipc::{Channel, InvokeBody, InvokeResponseBody, Request}, AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;
use zeroize::Zeroizing;

mod updater;
type R<T> = Result<T, String>;
fn s<E: std::fmt::Display>(e: E) -> String { e.to_string() }
enum Answer { Host(oneshot::Sender<bool>), Secret(oneshot::Sender<Option<Zeroizing<String>>>) }
struct Live { win: String, conn: Arc<Conn>, files: tokio::sync::OnceCell<Files> }
struct App { dir: PathBuf, store: Store, vault: Arc<Vault>, conns: Mutex<HashMap<String, Arc<Live>>>, terms: Mutex<HashMap<String, (String, Term)>>, pids: Mutex<HashMap<String, ssh::Pid>>, tmuxes: Mutex<HashMap<String, (Tmux, Arc<Conn>)>>, servers: Mutex<HashMap<String, servers::Server>>, tunnels: Mutex<HashMap<String, (String, Tunnel)>>, syncing: Mutex<()>, launch: Mutex<Option<String>>, asks: Arc<Mutex<HashMap<String, Answer>>>, stops: Mutex<HashMap<String, Arc<AtomicBool>>>, tag: String }
struct Asker { app: AppHandle, win: String, asks: Arc<Mutex<HashMap<String, Answer>>> }
#[async_trait::async_trait]
impl Ask for Asker {
    async fn host_key(&self, host: &str, port: u16, kind: &str, fingerprint: &str) -> bool {
        let (t, r) = oneshot::channel(); let id = new_id();
        self.asks.lock().unwrap().insert(id.clone(), Answer::Host(t));
        let _ = self.app.emit_to(self.win.as_str(), "ask", serde_json::json!({ "id": id, "t": "host", "host": host, "port": port, "kind": kind, "fingerprint": fingerprint }));
        let a = tokio::time::timeout(std::time::Duration::from_secs(120), r).await;
        self.asks.lock().unwrap().remove(&id);
        matches!(a, Ok(Ok(true)))
    }
    async fn secret(&self, title: &str, prompt: &str, echo: bool) -> Option<Zeroizing<String>> {
        let (t, r) = oneshot::channel(); let id = new_id();
        self.asks.lock().unwrap().insert(id.clone(), Answer::Secret(t));
        let _ = self.app.emit_to(self.win.as_str(), "ask", serde_json::json!({ "id": id, "t": "secret", "title": title, "prompt": prompt, "echo": echo }));
        let a = tokio::time::timeout(std::time::Duration::from_secs(120), r).await;
        self.asks.lock().unwrap().remove(&id);
        a.ok().and_then(|x| x.ok()).flatten()
    }
}
fn new_id() -> String { uuid::Uuid::new_v4().to_string() }
/// Terminal bytes go as raw binary: one kind byte, then the data.
fn sink(ch: Channel<InvokeResponseBody>) -> Sink {
    Arc::new(move |e| { let (k, b): (u8, Vec<u8>) = match e { Event::Data(b) => (0, b.to_vec()), Event::Reset(b) => (1, b.to_vec()), Event::Exit(w) => (2, w.into_bytes()) };
        let mut v = Vec::with_capacity(b.len() + 1); v.push(k); v.extend(b); let _ = ch.send(InvokeResponseBody::Raw(v)); })
}
fn live(a: &App, id: &str) -> R<Arc<Live>> { a.conns.lock().unwrap().get(id).cloned().ok_or_else(|| "Not connected.".into()) }
fn term(a: &App, id: &str) -> R<Term> { a.terms.lock().unwrap().get(id).map(|x| x.1.clone()).ok_or_else(|| "This terminal has ended.".into()) }
fn keep(a: &App, w: &WebviewWindow, t: Term) -> String { let id = new_id(); a.terms.lock().unwrap().insert(id.clone(), (w.label().into(), t)); id }
/// Adds a log file when the session asks for one.
fn logged(a: &App, on: bool, title: &str, sk: Sink) -> R<Sink> {
    if !on { return Ok(sk) }
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    log::tee(sk, &a.dir.join("logs").join(log::name(title, t))).map_err(|e| format!("The log could not be started: {e}"))
}

#[derive(Serialize)] #[serde(rename_all = "camelCase")]
struct Listed { sessions: Vec<Session>, unreadable: Vec<String> }
#[tauri::command] fn sessions(a: State<App>) -> R<Listed> { let (sessions, unreadable) = a.store.list().map_err(s)?; Ok(Listed { sessions, unreadable }) }
#[tauri::command] fn session_save(a: State<App>, session: Session) -> R<Session> { a.store.save(session).map_err(s) }
#[tauri::command] fn session_delete(a: State<App>, id: String) -> R<()> {
    let x = a.store.get(&id).map_err(s)?;
    a.store.delete(&id).map_err(s)?;
    for v in [x.password_id, x.passphrase_id].into_iter().flatten() { let _ = a.vault.remove(&v); }
    Ok(())
}
/// Saves a secret for a session; the value never comes back.
#[tauri::command] fn session_secret(a: State<App>, id: String, passphrase: bool, value: Option<String>) -> R<Session> {
    let value = value.map(Zeroizing::new);
    let mut x = a.store.get(&id).map_err(s)?;
    let slot = if passphrase { &mut x.passphrase_id } else { &mut x.password_id };
    match value { Some(v) => *slot = Some(a.vault.put(slot.clone(), &v).map_err(s)?), None => if let Some(v) = slot.take() { a.vault.remove(&v).map_err(s)?; } }
    a.store.save(x).map_err(s)
}
fn doc_ok(n: &str) -> R<()> { if ["prefs", "snippets", "workspaces", "last", "history"].contains(&n) { Ok(()) } else { Err("Unknown document.".into()) } }
#[tauri::command] fn doc_get(a: State<App>, name: String) -> R<Option<serde_json::Value>> { doc_ok(&name)?; a.store.doc(&name).map_err(s) }
#[tauri::command] fn doc_set(a: State<App>, name: String, value: serde_json::Value) -> R<()> { doc_ok(&name)?; a.store.set_doc(&name, &value).map_err(s) }
#[tauri::command] fn vault_state(a: State<App>) -> vault::State { a.vault.state() }
#[tauri::command(async)] fn vault_create(a: State<App>, password: String) -> R<()> { a.vault.create(&Zeroizing::new(password)).map_err(s) }
#[tauri::command(async)] fn vault_unlock(a: State<App>, password: String) -> R<()> { a.vault.unlock(&Zeroizing::new(password)).map_err(s) }
#[tauri::command] fn vault_lock(a: State<App>) { a.vault.lock() }
#[tauri::command(async)] fn vault_change(a: State<App>, old: String, new: String) -> R<()> { a.vault.change_password(&Zeroizing::new(old), &Zeroizing::new(new)).map_err(s) }
#[tauri::command] fn answer(a: State<App>, id: String, yes: bool, value: Option<String>) {
    match a.asks.lock().unwrap().remove(&id) {
        Some(Answer::Host(t)) => { let _ = t.send(yes); }
        Some(Answer::Secret(t)) => { let _ = t.send(if yes { value.map(Zeroizing::new) } else { None }); }
        None => {}
    }
}
#[tauri::command] fn host_forget(host: String, port: u16) -> R<()> { linehouse_core::hostkeys::forget(&host, port, &known()?).map_err(s) }
fn known() -> R<PathBuf> { let d = std::env::home_dir().ok_or("No home folder.")?.join(".ssh"); std::fs::create_dir_all(&d).map_err(s)?; Ok(d.join("known_hosts")) }
#[derive(Serialize)] #[serde(rename_all = "camelCase")]
struct Connected { conn: String, tmux: Option<tmux::Probe> }
fn ctx(app: &AppHandle, a: &App, w: &WebviewWindow) -> R<Ctx> {
    let dir = a.dir.clone();
    Ok(Ctx { known: known()?, vault: a.vault.clone(), ask: Arc::new(Asker { app: app.clone(), win: w.label().into(), asks: a.asks.clone() }), lookup: Arc::new(move |i| Store::open(&dir)?.get(i)) })
}
#[tauri::command] async fn connect(app: AppHandle, w: WebviewWindow, a: State<'_, App>, id: String) -> R<Connected> {
    let x = a.store.get(&id).map_err(s)?;
    let c = ssh::connect(&ctx(&app, &a, &w)?, &x).await.map_err(s)?;
    let tmux = if x.tmux == TmuxMode::Off { None } else { tmux::probe(&c).await.unwrap_or(None) };
    let cid = new_id();
    a.conns.lock().unwrap().insert(cid.clone(), Arc::new(Live { win: w.label().into(), conn: c, files: Default::default() }));
    Ok(Connected { conn: cid, tmux })
}
/// Telnet, rlogin, raw TCP, serial and the byte stream of a VNC desktop.
#[tauri::command] async fn net_open(app: AppHandle, w: WebviewWindow, a: State<'_, App>, session: String, cols: u16, rows: u16, out: Channel<InvokeResponseBody>) -> R<String> {
    let x = a.store.get(&session).map_err(s)?;
    if matches!(x.kind, Kind::Ssh | Kind::Local | Kind::Rdp) { return Err("This session opens another way.".into()); }
    let via = match &x.jump { Some(j) => Some(ssh::connect(&ctx(&app, &a, &w)?, &a.store.get(j).map_err(s)?).await.map_err(s)?), None => None };
    let sk = logged(&a, x.log && x.kind != Kind::Vnc, &x.name, sink(out))?;
    let t = net::open(&x, via, cols, rows, sk).await.map_err(s)?; Ok(keep(&a, &w, t))
}
/// Next to the app when installed, in its own build folder during development.
fn helper() -> PathBuf {
    let name = if cfg!(windows) { "linehouse-rdp.exe" } else { "linehouse-rdp" };
    let p = std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.join(name))).unwrap_or_default();
    if cfg!(debug_assertions) && !p.is_file() { PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("rdp/target/debug").join(name) } else { p }
}
#[tauri::command] async fn rdp_open(app: AppHandle, w: WebviewWindow, a: State<'_, App>, session: String, width: u16, height: u16, out: Channel<InvokeResponseBody>) -> R<String> {
    let x = a.store.get(&session).map_err(s)?;
    if x.kind != Kind::Rdp { return Err("This session opens another way.".into()); }
    let c = ctx(&app, &a, &w)?;
    let via = match &x.jump { Some(j) => Some(ssh::connect(&c, &a.store.get(j).map_err(s)?).await.map_err(s)?), None => None };
    let t = rdp::open(&c, &x, via, &helper(), width, height, sink(out)).await.map_err(s)?; Ok(keep(&a, &w, t))
}
#[tauri::command] fn serial_ports() -> Vec<String> { net::serial_ports() }
/// Raw bytes (VNC): the body is the data, the terminal id is in a header.
#[tauri::command] async fn term_send(a: State<'_, App>, request: Request<'_>) -> R<()> {
    let id = request.headers().get("id").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    let InvokeBody::Raw(b) = request.body() else { return Err("Bytes expected.".into()) };
    if term(&a, &id)?.write(b.clone()).await { Ok(()) } else { Err("The connection has ended.".into()) }
}
#[tauri::command] async fn run_command(a: State<'_, App>, conn: String, command: String) -> R<(Option<u32>, String)> {
    let c = live(&a, &conn)?.conn.clone();
    let (code, out) = c.run_for(&format!("{{ {command}\n}} 2>&1"), std::time::Duration::from_secs(120)).await.map_err(s)?;
    Ok((code, String::from_utf8_lossy(&out).into()))
}
#[tauri::command(async)] fn key_generate(name: String, comment: String, passphrase: String) -> R<(String, String)> {
    let passphrase = Zeroizing::new(passphrase);
    let n = safe_name(&name).map_err(s)?;
    let p = std::env::home_dir().ok_or("No home folder.")?.join(".ssh").join(n);
    let line = keys::generate(&p, &comment, &passphrase).map_err(s)?; Ok((format!("~/.ssh/{n}"), line))
}
#[tauri::command] fn key_list() -> R<Vec<(String, String)>> {
    let d = std::env::home_dir().ok_or("No home folder.")?.join(".ssh");
    let mut v: Vec<(String, String)> = std::fs::read_dir(d).map(|r| r.flatten().filter_map(|e| { let n = e.file_name().to_str()?.strip_suffix(".pub")?.to_string(); Some((n, std::fs::read_to_string(e.path()).ok()?.trim().to_string())) }).collect()).unwrap_or_default();
    v.sort(); Ok(v)
}
#[tauri::command] async fn key_install(a: State<'_, App>, conn: String, line: String) -> R<()> { keys::install(&live(&a, &conn)?.conn, &line).await.map_err(s) }
#[tauri::command] async fn tool_run(tool: String, host: String) -> R<tools::Ran> { tools::system(&tool, &host).await.map_err(s) }
#[tauri::command] async fn tool_dns(host: String) -> R<Vec<String>> { tools::dns(&host).await.map_err(s) }
#[tauri::command] async fn tool_reach(host: String, port: u16) -> R<Vec<Option<u32>>> { tools::reach(&host, port).await.map_err(s) }
#[tauri::command] async fn tool_wake(mac: String, broadcast: String) -> R<()> { tools::wake(&mac, &broadcast).await.map_err(s) }
#[tauri::command] async fn tool_scan(a: State<'_, App>, host: String, ports: String, job_id: String, out: Channel<(u64, u64)>) -> R<Vec<u16>> {
    let l = tools::ports(&ports).map_err(s)?; let n = l.len() as u64; let (st, pr) = job(&a, &job_id, out);
    let r = tools::scan(&host, l, st, move |i| pr(i as u64, n)).await.map_err(s); a.stops.lock().unwrap().remove(&job_id); r
}
async fn pick_dir(app: &AppHandle) -> Option<PathBuf> { let (t, r) = oneshot::channel(); app.dialog().file().pick_folder(move |p| { let _ = t.send(p); }); r.await.ok().flatten().and_then(|p| p.into_path().ok()) }
#[tauri::command] async fn server_start(app: AppHandle, a: State<'_, App>, kind: servers::Kind, bind: String, port: u16, password: String) -> R<Option<(String, u16, String)>> {
    let password = Zeroizing::new(password);
    let Some(d) = pick_dir(&app).await else { return Ok(None) };
    let x = servers::start(kind, &d, &bind, port, &password).await.map_err(s)?; let (id, p) = (new_id(), x.port);
    a.servers.lock().unwrap().insert(id.clone(), x); Ok(Some((id, p, d.display().to_string())))
}
#[tauri::command] fn server_stop(a: State<App>, id: String) { a.servers.lock().unwrap().remove(&id); }
#[derive(Serialize)] #[serde(rename_all = "camelCase")] struct LogFile { name: String, size: u64 }
#[tauri::command] fn log_list(a: State<App>) -> Vec<LogFile> {
    let mut v: Vec<LogFile> = std::fs::read_dir(a.dir.join("logs")).map(|r| r.flatten().filter_map(|e| Some(LogFile { name: e.file_name().to_str()?.into(), size: e.metadata().ok()?.len() })).collect()).unwrap_or_default();
    v.sort_by(|a, b| b.name.cmp(&a.name)); v
}
#[tauri::command(async)] fn log_read(a: State<App>, name: String) -> R<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(a.dir.join("logs").join(safe_name(&name).map_err(s)?)).map_err(s)?;
    let n = f.metadata().map_err(s)?.len(); let max = 2_000_000; if n > max { f.seek(SeekFrom::Start(n - max)).map_err(s)?; }
    let mut b = vec![]; f.read_to_end(&mut b).map_err(s)?; Ok(String::from_utf8_lossy(&b).into())
}
#[tauri::command] fn log_delete(a: State<App>, name: String) -> R<()> { std::fs::remove_file(a.dir.join("logs").join(safe_name(&name).map_err(s)?)).map_err(s) }
fn sync_dir(a: &App) -> R<Option<PathBuf>> { Ok(a.store.doc("sync").map_err(s)?.and_then(|v| v["dir"].as_str().map(PathBuf::from))) }
#[tauri::command] fn sync_state(a: State<App>) -> R<Option<String>> { Ok(sync_dir(&a)?.map(|p| p.display().to_string())) }
#[tauri::command] async fn sync_choose(app: AppHandle, a: State<'_, App>) -> R<Option<String>> {
    let Some(d) = pick_dir(&app).await else { return Ok(None) };
    let _one = a.syncing.lock().unwrap();
    a.store.set_doc("sync", &serde_json::json!({ "dir": d, "base": {} })).map_err(s)?; Ok(Some(d.display().to_string()))
}
#[tauri::command] fn sync_off(a: State<App>) -> R<()> { let _one = a.syncing.lock().unwrap(); a.store.set_doc("sync", &serde_json::json!({})).map_err(s) }
#[tauri::command(async)] fn sync_run(a: State<App>) -> R<Option<sync::Report>> {
    let _one = a.syncing.lock().unwrap();
    let Some(d) = sync_dir(&a)? else { return Ok(None) };
    // A folder that has gone missing (an unplugged drive) must not look like "everything was deleted".
    if !d.is_dir() { return Err(format!("The shared folder {} is not there.", d.display())); }
    let mut base: sync::Base = a.store.doc("sync").map_err(s)?.and_then(|v| serde_json::from_value(v["base"].clone()).ok()).unwrap_or_default();
    if !base.0.is_empty() && !std::fs::read_dir(&d).map_err(s)?.flatten().any(|e| e.file_name().to_string_lossy().ends_with(".linehouse.json")) { return Err("The shared folder is empty. Nothing was changed. Choose the folder again if that is right.".into()); }
    let r = sync::run(&a.store, &d, &mut base);
    a.store.set_doc("sync", &serde_json::json!({ "dir": d, "base": base })).map_err(s)?;
    r.map(Some).map_err(s)
}
/// A new window on the same sessions. It gets its own connections.
#[tauri::command] async fn window_open(app: AppHandle, open: String) -> R<()> {
    if !open.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') { return Err("Invalid id.".into()); }
    tauri::WebviewWindowBuilder::new(&app, format!("w-{}", new_id()), tauri::WebviewUrl::App(format!("index.html?open={open}").into())).title("Linehouse").inner_size(1000., 700.).min_inner_size(480., 320.).disable_drag_drop_handler().build().map_err(s)?; Ok(())
}
#[tauri::command] fn launch(a: State<App>) -> Option<String> { a.launch.lock().unwrap().take() }
/// `linehouse user@host`, `linehouse "session name"`.
fn wanted(args: &[String]) -> Option<String> { args.iter().skip(1).find(|x| !x.starts_with('-')).map(|x| x.chars().filter(|c| !c.is_control()).take(300).collect()) }
async fn close_window(app: AppHandle, label: String) {
    let a = app.state::<App>();
    let t: Vec<Term> = { let mut m = a.terms.lock().unwrap(); let k: Vec<_> = m.iter().filter(|(_, v)| v.0 == label).map(|(k, _)| k.clone()).collect(); { let mut p = a.pids.lock().unwrap(); for x in &k { p.remove(x); } } k.iter().filter_map(|k| m.remove(k)).map(|x| x.1).collect() };
    for x in t { x.close().await; }
    let c: Vec<String> = a.conns.lock().unwrap().iter().filter(|(_, v)| v.win == label).map(|(k, _)| k.clone()).collect();
    for x in c { let _ = disconnect(app.state::<App>(), x).await; }
}
#[tauri::command] async fn disconnect(a: State<'_, App>, conn: String) -> R<()> {
    let gone: Vec<_> = { let mut t = a.tunnels.lock().unwrap(); let k: Vec<_> = t.iter().filter(|(_, v)| v.0 == conn).map(|(k, _)| k.clone()).collect(); k.iter().filter_map(|k| t.remove(k)).collect() };
    for (_, t) in gone { t.stop().await; }
    let l = a.conns.lock().unwrap().remove(&conn);
    if let Some(l) = l { a.tmuxes.lock().unwrap().retain(|_, x| !Arc::ptr_eq(&x.1, &l.conn)); l.conn.bye().await; }
    Ok(())
}
#[tauri::command] async fn shell_open(w: WebviewWindow, a: State<'_, App>, conn: String, cols: u16, rows: u16, out: Channel<InvokeResponseBody>) -> R<String> {
    let l = live(&a, &conn)?; let sk = logged(&a, l.conn.session.log, &l.conn.session.name, sink(out))?;
    let (t, pid) = l.conn.shell_pid(cols, rows, sk).await.map_err(s)?; let id = keep(&a, &w, t); a.pids.lock().unwrap().insert(id.clone(), pid); Ok(id)
}
#[tauri::command] async fn local_open(w: WebviewWindow, a: State<'_, App>, shell: String, cols: u16, rows: u16, out: Channel<InvokeResponseBody>) -> R<String> {
    // Only shells this app found itself: the web layer cannot name a program to run.
    if !shell.is_empty() && !pty::shells().iter().any(|(_, c)| *c == shell) { return Err("Unknown shell.".into()); }
    let t = pty::open(&shell, None, cols, rows, sink(out)).map_err(s)?; Ok(keep(&a, &w, t))
}
#[tauri::command] fn local_shells() -> Vec<(String, String)> { pty::shells() }
#[tauri::command] async fn term_write(a: State<'_, App>, id: String, data: String) -> R<()> { if term(&a, &id)?.write(data.into_bytes()).await { Ok(()) } else { Err("This terminal has ended.".into()) } }
#[tauri::command] async fn term_resize(a: State<'_, App>, id: String, cols: u16, rows: u16) -> R<()> { term(&a, &id)?.resize(cols, rows).await; Ok(()) }
#[tauri::command] fn term_ack(a: State<App>, id: String, n: usize) { if let Ok(t) = term(&a, &id) { t.ack(n) } }
#[tauri::command] async fn term_close(a: State<'_, App>, id: String) -> R<()> { a.pids.lock().unwrap().remove(&id); let t = a.terms.lock().unwrap().remove(&id); if let Some((_, t)) = t { t.close().await; } Ok(()) }
#[tauri::command] async fn tmux_attach(a: State<'_, App>, conn: String, name: String, cols: u16, rows: u16, out: Channel<tmux::Event>) -> R<String> {
    let l = live(&a, &conn)?;
    let t = Tmux::attach(l.conn.clone(), &name, &a.tag, cols, rows, Arc::new(move |e| { let _ = out.send(e); })).await.map_err(s)?;
    let id = new_id(); a.tmuxes.lock().unwrap().insert(id.clone(), (t, l.conn.clone())); Ok(id)
}
fn tm(a: &App, id: &str) -> R<Tmux> { a.tmuxes.lock().unwrap().get(id).map(|x| x.0.clone()).ok_or_else(|| "tmux is not connected.".into()) }
#[tauri::command] async fn tmux_pane(w: WebviewWindow, a: State<'_, App>, id: String, pane: u32, out: Channel<InvokeResponseBody>) -> R<String> {
    let c = a.tmuxes.lock().unwrap().get(&id).map(|x| x.1.session.clone()).ok_or("tmux is not connected.")?;
    let sk = logged(&a, c.log, &format!("{}-pane{pane}", c.name), sink(out))?;
    let t = tm(&a, &id)?.open(pane, sk).await.map_err(s)?; Ok(keep(&a, &w, t))
}
#[tauri::command] async fn tmux_act(a: State<'_, App>, id: String, action: Action) -> R<()> { tm(&a, &id)?.act(action).await.map_err(s) }
#[tauri::command] async fn tmux_size(a: State<'_, App>, id: String, cols: u16, rows: u16) -> R<()> { tm(&a, &id)?.size(cols, rows).await; Ok(()) }
#[tauri::command] async fn tmux_paste(a: State<'_, App>, id: String, pane: u32, text: String) -> R<()> { tm(&a, &id)?.paste(pane, text).await; Ok(()) }
async fn files(a: &App, conn: &str) -> R<Arc<Live>> { let l = live(a, conn)?; let c = l.conn.clone(); l.files.get_or_try_init(|| async move { Files::open(&c).await }).await.map_err(s)?; Ok(l) }
macro_rules! f { ($a:expr, $c:expr, $f:ident => $e:expr) => {{ let l = files(&$a, &$c).await?; let $f = l.files.get().unwrap(); $e.await.map_err(s) }} }
#[tauri::command] async fn file_real(a: State<'_, App>, conn: String, path: String) -> R<String> { f!(a, conn, f => f.real(&path)) }
#[tauri::command] async fn file_list(a: State<'_, App>, conn: String, path: String) -> R<Vec<Entry>> { f!(a, conn, f => f.list(&path)) }
#[tauri::command] async fn git_branches(a: State<'_, App>, conn: String, dir: String) -> R<Vec<String>> { live(&a, &conn)?.conn.clone().branches(&dir).await.map_err(s) }
/// What the server is doing, and the folder of a plain shell (`term`) on this connection.
#[tauri::command] async fn host_stats(a: State<'_, App>, conn: String, term: Option<String>) -> R<Option<linehouse_core::host::Stats>> {
    let c = live(&a, &conn)?.conn.clone();
    let pid = term.and_then(|t| a.pids.lock().unwrap().get(&t).and_then(|p| p.get().copied()));
    c.stats(pid).await.map_err(s)
}
#[tauri::command] async fn file_create(a: State<'_, App>, conn: String, path: String) -> R<()> { f!(a, conn, f => f.create(&path)) }
#[tauri::command] async fn file_mkdir(a: State<'_, App>, conn: String, path: String) -> R<()> { f!(a, conn, f => f.mkdir(&path)) }
#[tauri::command] async fn file_rename(a: State<'_, App>, conn: String, from: String, to: String) -> R<()> { f!(a, conn, f => f.rename(&from, &to)) }
#[tauri::command] async fn file_remove(a: State<'_, App>, conn: String, path: String) -> R<()> { f!(a, conn, f => f.remove(&path)) }
#[tauri::command] async fn file_chmod(a: State<'_, App>, conn: String, path: String, mode: u32) -> R<()> { f!(a, conn, f => f.chmod(&path, mode)) }
#[tauri::command] async fn file_read(a: State<'_, App>, conn: String, path: String) -> R<(String, Stamp)> { f!(a, conn, f => f.read_text(&path)) }
#[tauri::command] async fn file_write(a: State<'_, App>, conn: String, path: String, text: String, was: Stamp, force: bool) -> R<Stamp> { f!(a, conn, f => f.write_text(&path, &text, &was, force)) }
fn job(a: &App, id: &str, out: Channel<(u64, u64)>) -> (Arc<AtomicBool>, linehouse_core::files::Progress) {
    let st = Arc::new(AtomicBool::new(false)); a.stops.lock().unwrap().insert(id.into(), st.clone());
    let last = Mutex::new(std::time::Instant::now());
    (st, Arc::new(move |x, n| { let mut l = last.lock().unwrap(); if x == n || l.elapsed().as_millis() > 100 { *l = std::time::Instant::now(); let _ = out.send((x, n)); } }))
}
/// The person picks the place in a system dialog, so the web layer never names a local path.
#[tauri::command] async fn file_download(app: AppHandle, a: State<'_, App>, conn: String, path: String, job_id: String, out: Channel<(u64, u64)>) -> R<bool> {
    let name = path.rsplit('/').next().unwrap_or("file").to_string();
    let (t, r) = oneshot::channel();
    app.dialog().file().set_file_name(safe_name(&name).unwrap_or("download")).save_file(move |p| { let _ = t.send(p); });
    let Some(p) = r.await.ok().flatten().and_then(|p| p.into_path().ok()) else { return Ok(false) };
    let (st, pr) = job(&a, &job_id, out);
    let x = f!(a, conn, f => f.download(&path, &p, true, &st, &pr));
    a.stops.lock().unwrap().remove(&job_id);
    x.map(|_| true)
}
#[tauri::command] async fn file_upload(app: AppHandle, a: State<'_, App>, conn: String, dir: String, overwrite: bool, job_id: String, out: Channel<(u64, u64)>) -> R<u32> {
    let (t, r) = oneshot::channel();
    app.dialog().file().pick_files(move |p| { let _ = t.send(p); });
    let l = r.await.ok().flatten().unwrap_or_default();
    let (st, pr) = job(&a, &job_id, out); let mut n = 0;
    for p in l.into_iter().filter_map(|p| p.into_path().ok()) {
        let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
        let to = linehouse_core::files::join(&dir, &name);
        let x = f!(a, conn, f => f.upload(&p, &to, overwrite, &st, &pr));
        if let Err(e) = x { a.stops.lock().unwrap().remove(&job_id); return Err(e) }
        n += 1;
    }
    a.stops.lock().unwrap().remove(&job_id);
    Ok(n)
}
#[tauri::command] async fn file_remove_tree(a: State<'_, App>, conn: String, path: String, job_id: String) -> R<()> {
    let st = Arc::new(AtomicBool::new(false)); a.stops.lock().unwrap().insert(job_id.clone(), st.clone());
    let x = f!(a, conn, f => f.remove_tree(&path, &st)); a.stops.lock().unwrap().remove(&job_id); x
}
#[tauri::command] async fn file_download_tree(app: AppHandle, a: State<'_, App>, conn: String, path: String, job_id: String, out: Channel<(u64, u64)>) -> R<Option<usize>> {
    let Some(d) = pick_dir(&app).await else { return Ok(None) };
    let to = d.join(safe_name(path.trim_end_matches('/').rsplit('/').next().unwrap_or("folder")).map_err(s)?);
    let (st, pr) = job(&a, &job_id, out); let x = f!(a, conn, f => f.download_tree(&path, &to, &st, &pr)); a.stops.lock().unwrap().remove(&job_id); x.map(Some)
}
#[tauri::command] async fn file_upload_tree(app: AppHandle, a: State<'_, App>, conn: String, dir: String, job_id: String, out: Channel<(u64, u64)>) -> R<Option<usize>> {
    let Some(d) = pick_dir(&app).await else { return Ok(None) };
    let to = linehouse_core::files::join(&dir, &d.file_name().ok_or("Choose a folder with a name.")?.to_string_lossy());
    let (st, pr) = job(&a, &job_id, out); let x = f!(a, conn, f => f.upload_tree(&d, &to, &st, &pr)); a.stops.lock().unwrap().remove(&job_id); x.map(Some)
}
#[tauri::command] fn job_stop(a: State<App>, id: String) { if let Some(x) = a.stops.lock().unwrap().get(&id) { x.store(true, Ordering::SeqCst) } }
#[tauri::command] async fn tunnel_start(a: State<'_, App>, conn: String, def: TunnelDef) -> R<(String, u16)> {
    let t = tunnel::start(live(&a, &conn)?.conn.clone(), def).await.map_err(s)?;
    let (id, p) = (new_id(), t.port); a.tunnels.lock().unwrap().insert(id.clone(), (conn, t)); Ok((id, p))
}
#[tauri::command] async fn tunnel_stop(a: State<'_, App>, id: String) -> R<()> { let t = a.tunnels.lock().unwrap().remove(&id); if let Some((_, t)) = t { t.stop().await; } Ok(()) }
#[derive(Serialize)] struct Found { sessions: Vec<Session>, skipped: Vec<String> }
/// Reads an import for review. Nothing is saved until the person agrees.
#[tauri::command] async fn import_read(app: AppHandle, kind: String) -> R<Option<Found>> {
    let p = if kind == "openssh" { let p = std::env::home_dir().ok_or("No home folder.")?.join(".ssh/config"); if !p.exists() { return Err("There is no ~/.ssh/config.".into()); } p }
        else { let (t, r) = oneshot::channel(); app.dialog().file().pick_file(move |p| { let _ = t.send(p); }); match r.await.ok().flatten().and_then(|p| p.into_path().ok()) { Some(p) => p, None => return Ok(None) } };
    let b = std::fs::read(&p).map_err(s)?;
    if b.len() > 20_000_000 { return Err("This file is too large.".into()); }
    // PuTTY exports are UTF-16
    let text = if b.starts_with(&[0xff, 0xfe]) { String::from_utf16_lossy(&b[2..].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()) } else { String::from_utf8_lossy(&b).into() };
    let f = match kind.as_str() { "openssh" => import::openssh(&text), "putty" => import::putty(&text), _ => import::moba(&text) };
    Ok(Some(Found { sessions: f.sessions, skipped: f.skipped }))
}
#[tauri::command] fn open_link(app: AppHandle, url: String) -> R<()> {
    if !(url.starts_with("https://") || url.starts_with("http://") || url == "mailto:hello@ogcrafts.cloud?subject=Linehouse") || url.chars().any(char::is_control) { return Err("Only web links can be opened.".into()); }
    use tauri_plugin_opener::OpenerExt; app.opener().open_url(url, None::<&str>).map_err(s)
}
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| { if let Some(w) = app.get_webview_window("main") { let _ = w.unminimize(); let _ = w.set_focus(); } if let Some(x) = wanted(&args) { let _ = app.emit_to("main", "launch", x); } }))
        .plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_opener::init())
        .manage(updater::PendingUpdate::default())
        .setup(|app| {
            if updater::configured(app.handle()) { app.handle().plugin(tauri_plugin_updater::Builder::new().build())?; }
            let dir = app.path().app_data_dir()?;
            let store = Store::open(&dir)?;
            let tag = match store.doc("install")?.and_then(|v| v["tag"].as_str().map(String::from)) { Some(t) => t, None => { let t = uuid::Uuid::new_v4().simple().to_string(); store.set_doc("install", &serde_json::json!({ "tag": t }))?; t } };
            let vault = Arc::new(Vault::load(dir.join("vault.json"))?);
            app.manage(App { dir, store, vault, conns: Default::default(), pids: Default::default(), terms: Default::default(), tmuxes: Default::default(), tunnels: Default::default(), syncing: Default::default(), launch: Mutex::new(wanted(&std::env::args().collect::<Vec<_>>())), servers: Default::default(), asks: Default::default(), stops: Default::default(), tag });
            Ok(())
        })
        .on_window_event(|w, e| if let tauri::WindowEvent::Destroyed = e { let (app, l) = (w.app_handle().clone(), w.label().to_string()); tauri::async_runtime::spawn(close_window(app, l)); })
        .invoke_handler(tauri::generate_handler![sessions, session_save, session_delete, session_secret, doc_get, doc_set, vault_state, vault_create, vault_unlock, vault_lock, vault_change, answer, host_forget, connect, disconnect, shell_open, local_open, local_shells, term_write, term_resize, term_ack, term_close, tmux_attach, tmux_pane, tmux_act, tmux_size, tmux_paste, file_real, file_list, host_stats, git_branches, file_create, file_mkdir, file_rename, file_remove, file_chmod, file_read, file_write, file_download, file_upload, job_stop, tunnel_start, tunnel_stop, import_read, open_link, net_open, rdp_open, serial_ports, term_send, run_command, key_generate, key_list, key_install, tool_run, tool_dns, tool_reach, tool_wake, tool_scan, server_start, server_stop, log_list, log_read, log_delete, sync_state, sync_choose, sync_off, sync_run, window_open, launch, file_remove_tree, file_download_tree, file_upload_tree, updater::update_configured, updater::update_check, updater::update_install])
        .run(tauri::generate_context!()).expect("Linehouse could not start");
}
