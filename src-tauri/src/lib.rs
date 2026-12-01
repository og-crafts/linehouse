//! The desktop shell: thin commands over linehouse-core. Secrets go in; none come out.
use linehouse_core::{keys, log, net, rdp, servers, sync, tools, files::{safe_name, Entry, Files, Over, Stamp, Stop}, group::Group, places::Place, import, model::*, pty, ssh::{self, Ask, Conn, Ctx, Question, Slot, Step}, store::Store, term::{Event, Sink, Term}, tmux::{self, Action, Tmux}, tunnel::{self, Tunnel}, vault::{self, Vault}};
use serde::Serialize;
use std::{collections::HashMap, path::PathBuf, sync::{Arc, Mutex}};
use tauri::{ipc::{Channel, InvokeBody, InvokeResponseBody, Request}, AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;
use zeroize::Zeroizing;

type R<T> = Result<T, String>;
fn s<E: std::fmt::Display>(e: E) -> String { e.to_string() }
enum Answer { Host(oneshot::Sender<bool>), Secret(oneshot::Sender<Option<(Zeroizing<String>, bool)>>) }
struct Live { win: String, conn: Arc<Conn>, files: tokio::sync::OnceCell<Files> }
type Dropped = (Option<tokio::io::DuplexStream>, Option<tauri::async_runtime::JoinHandle<R<()>>>);
struct App { dir: PathBuf, store: Store, vault: Arc<Vault>, conns: Mutex<HashMap<String, Arc<Live>>>, terms: Mutex<HashMap<String, (String, Term)>>, pids: Mutex<HashMap<String, ssh::Pid>>, tmuxes: Mutex<HashMap<String, (Tmux, Arc<Conn>)>>, servers: Mutex<HashMap<String, servers::Server>>, tunnels: Mutex<HashMap<String, (String, Tunnel)>>, syncing: Mutex<()>, launch: Mutex<Option<String>>, asks: Arc<Mutex<HashMap<String, Answer>>>, stops: Mutex<HashMap<String, Arc<Stop>>>, places: Mutex<HashMap<String, Arc<Place>>>, drops: Mutex<HashMap<String, (String, Arc<tokio::sync::Mutex<Dropped>>)>>, tag: String }
/// `keep`: answers to save once the sign-in worked. `cell`: which terminal asks, so the question shows in it.
struct Asker { app: AppHandle, win: String, cell: String, asks: Arc<Mutex<HashMap<String, Answer>>>, keep: Mutex<Vec<(String, Slot, Zeroizing<String>)>> }
#[async_trait::async_trait]
impl Ask for Asker {
    async fn host_key(&self, host: &str, port: u16, kind: &str, fingerprint: &str) -> bool {
        let (t, r) = oneshot::channel(); let id = new_id();
        self.asks.lock().unwrap().insert(id.clone(), Answer::Host(t));
        let _ = self.app.emit_to(self.win.as_str(), "ask", serde_json::json!({ "id": id, "t": "host", "cell": self.cell, "host": host, "port": port, "kind": kind, "fingerprint": fingerprint }));
        let a = tokio::time::timeout(std::time::Duration::from_secs(120), r).await;
        self.asks.lock().unwrap().remove(&id);
        let _ = self.app.emit_to(self.win.as_str(), "ask-end", &id);
        matches!(a, Ok(Ok(true)))
    }
    async fn secret(&self, q: &Question<'_>) -> Option<Zeroizing<String>> {
        let (t, r) = oneshot::channel(); let id = new_id();
        self.asks.lock().unwrap().insert(id.clone(), Answer::Secret(t));
        let _ = self.app.emit_to(self.win.as_str(), "ask", serde_json::json!({ "id": id, "t": "secret", "cell": self.cell, "title": q.title, "prompt": q.prompt, "echo": q.echo, "slot": q.slot }));
        let a = tokio::time::timeout(std::time::Duration::from_secs(120), r).await;
        self.asks.lock().unwrap().remove(&id);
        let _ = self.app.emit_to(self.win.as_str(), "ask-end", &id);
        let (v, save) = a.ok().and_then(|x| x.ok()).flatten()?;
        if let Some(slot) = q.slot {
            let mut k = self.keep.lock().unwrap(); k.retain(|x| (x.0.as_str(), x.1) != (q.session, slot));
            if save { k.push((q.session.into(), slot, v.clone())); }
        }
        Some(v)
    }
    fn step(&self, host: &str, step: Step) { let _ = self.app.emit_to(self.win.as_str(), "step", serde_json::json!({ "cell": self.cell, "host": host, "step": step })); }
}
/// Nothing is saved for a sign-in that failed.
fn keep_secrets(a: &App, k: &Asker) -> R<bool> {
    let l = std::mem::take(&mut *k.keep.lock().unwrap()); let n = l.len();
    for (id, slot, v) in l { put_secret(a, &id, slot == Slot::Passphrase, Some(v))?; }
    Ok(n > 0)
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
struct Listed { sessions: Vec<Session>, unreadable: Vec<String>, groups: linehouse_core::group::Groups }
#[tauri::command] fn sessions(a: State<App>) -> R<Listed> { let (sessions, unreadable) = a.store.list().map_err(s)?; Ok(Listed { sessions, unreadable, groups: a.store.groups().map_err(|e| format!("Group settings could not be read: {e}"))? }) }
#[tauri::command] fn group_save(a: State<App>, from: String, name: String, group: Group) -> R<()> { let _one = a.syncing.lock().unwrap(); a.store.group_save(&from, &name, group).map_err(s) }
#[tauri::command] fn group_delete(a: State<App>, name: String) -> R<()> { let _one = a.syncing.lock().unwrap(); a.store.group_delete(&name).map_err(s) }
#[tauri::command] fn session_save(a: State<App>, mut session: Session) -> R<Session> {
    let _one = a.syncing.lock().unwrap();
    // Which secrets belong to it is only for the secret commands: a form opened earlier must not undo them.
    if let Ok(now) = a.store.get(&session.id) { session.password_id = now.password_id; session.passphrase_id = now.passphrase_id; } else { session.password_id = None; session.passphrase_id = None; }
    a.store.save(session).map_err(s)
}
#[tauri::command] fn session_delete(a: State<App>, id: String) -> R<()> {
    let x = a.store.get(&id).map_err(s)?;
    a.store.delete(&id).map_err(s)?;
    for v in [x.password_id, x.passphrase_id].into_iter().flatten() { let _ = a.vault.remove(&v); }
    Ok(())
}
/// Saves a secret for a session; the value never comes back.
#[tauri::command] fn session_secret(a: State<App>, id: String, passphrase: bool, value: Option<String>) -> R<Session> { put_secret(&a, &id, passphrase, value.map(Zeroizing::new)) }
fn put_secret(a: &App, id: &str, passphrase: bool, value: Option<Zeroizing<String>>) -> R<Session> {
    let _one = a.syncing.lock().unwrap();
    let mut x = a.store.get(id).map_err(s)?;
    let slot = if passphrase { &mut x.passphrase_id } else { &mut x.password_id };
    match value { Some(v) => *slot = Some(a.vault.put(slot.clone(), &v).map_err(s)?), None => if let Some(v) = slot.take() { a.vault.remove(&v).map_err(s)?; } }
    a.store.save(x).map_err(s)
}
fn doc_ok(n: &str) -> R<()> { if ["prefs", "snippets", "workspaces", "last", "history", "kept"].contains(&n) { Ok(()) } else { Err("Unknown document.".into()) } }
#[tauri::command] fn doc_get(a: State<App>, name: String) -> R<Option<serde_json::Value>> { doc_ok(&name)?; a.store.doc(&name).map_err(s) }
#[tauri::command] fn doc_set(a: State<App>, name: String, value: serde_json::Value) -> R<()> { doc_ok(&name)?; a.store.set_doc(&name, &value).map_err(s) }
#[tauri::command] fn vault_state(a: State<App>) -> vault::State { a.vault.state() }
#[tauri::command(async)] fn vault_create(a: State<App>, password: String) -> R<()> { a.vault.create(&Zeroizing::new(password)).map_err(s) }
#[tauri::command(async)] fn vault_unlock(a: State<App>, password: String) -> R<()> { a.vault.unlock(&Zeroizing::new(password)).map_err(s) }
#[tauri::command] fn vault_lock(a: State<App>) { a.vault.lock() }
#[tauri::command(async)] fn vault_change(a: State<App>, old: String, new: String) -> R<()> { a.vault.change_password(&Zeroizing::new(old), &Zeroizing::new(new)).map_err(s) }
#[tauri::command] fn answer(a: State<App>, id: String, yes: bool, value: Option<String>, save: bool) {
    match a.asks.lock().unwrap().remove(&id) {
        Some(Answer::Host(t)) => { let _ = t.send(yes); }
        Some(Answer::Secret(t)) => { let _ = t.send(if yes { value.map(|v| (Zeroizing::new(v), save)) } else { None }); }
        None => {}
    }
}
#[tauri::command] fn host_forget(host: String, port: u16) -> R<()> { linehouse_core::hostkeys::forget(&host, port, &known()?).map_err(s) }
fn known() -> R<PathBuf> { let d = std::env::home_dir().ok_or("No home folder.")?.join(".ssh"); std::fs::create_dir_all(&d).map_err(s)?; Ok(d.join("known_hosts")) }
#[derive(Serialize)] #[serde(rename_all = "camelCase")]
struct Connected { conn: String, saved: bool, note: Option<String>, tmux: Option<tmux::Probe> }
fn ctx(app: &AppHandle, a: &App, w: &WebviewWindow, cell: &str) -> R<(Ctx, Arc<Asker>)> {
    let dir = a.dir.clone(); let k = Arc::new(Asker { app: app.clone(), win: w.label().into(), cell: cell.into(), asks: a.asks.clone(), keep: Default::default() });
    Ok((Ctx { known: known()?, vault: a.vault.clone(), ask: k.clone(), lookup: Arc::new(move |i| Store::open(&dir)?.effective(i)) }, k))
}
#[tauri::command] async fn connect(app: AppHandle, w: WebviewWindow, a: State<'_, App>, id: String, cell: String) -> R<Connected> {
    let x = a.store.effective(&id).map_err(s)?;
    let (cx, k) = ctx(&app, &a, &w, &cell)?;
    let c = ssh::connect(&cx, &x).await.map_err(s)?;
    let (saved, note) = match keep_secrets(&a, &k) { Ok(x) => (x, None), Err(e) => (false, Some(format!("The password was not saved: {e}"))) };
    let tmux = if x.tmux == TmuxMode::Off { None } else { tmux::probe(&c).await.unwrap_or(None) };
    let cid = new_id();
    a.conns.lock().unwrap().insert(cid.clone(), Arc::new(Live { win: w.label().into(), conn: c, files: Default::default() }));
    Ok(Connected { conn: cid, saved, note, tmux })
}
#[tauri::command] async fn tmux_preview(a: State<'_, App>, conn: String, name: String) -> R<Vec<String>> { tmux::preview(&live(&a, &conn)?.conn, &name).await.map_err(s) }
#[tauri::command] async fn tmux_end(a: State<'_, App>, conn: String, name: String) -> R<()> { tmux::end(&live(&a, &conn)?.conn, &name).await.map_err(s) }
#[tauri::command] fn host_known() -> R<Vec<linehouse_core::hostkeys::Trusted>> { linehouse_core::hostkeys::list(&known()?).map_err(s) }
#[tauri::command] async fn agent_keys() -> Option<usize> { ssh::agent_keys().await }
/// Telnet, rlogin, raw TCP, serial and the byte stream of a VNC desktop.
#[tauri::command] async fn net_open(app: AppHandle, w: WebviewWindow, a: State<'_, App>, session: String, cell: String, cols: u16, rows: u16, out: Channel<InvokeResponseBody>) -> R<String> {
    let x = a.store.effective(&session).map_err(s)?;
    if matches!(x.kind, Kind::Ssh | Kind::Local | Kind::Rdp) { return Err("This session opens another way.".into()); }
    let via = match &x.jump { Some(j) => Some(ssh::connect(&ctx(&app, &a, &w, &cell)?.0, &a.store.effective(j).map_err(s)?).await.map_err(s)?), None => None };
    let sk = logged(&a, x.log && x.kind != Kind::Vnc, &x.name, sink(out))?;
    let t = net::open(&x, via, cols, rows, sk).await.map_err(s)?; Ok(keep(&a, &w, t))
}
/// Next to the app when installed, in its own build folder during development.
fn helper() -> PathBuf {
    let name = if cfg!(windows) { "linehouse-rdp.exe" } else { "linehouse-rdp" };
    let p = std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.join(name))).unwrap_or_default();
    if cfg!(debug_assertions) && !p.is_file() { PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("rdp/target/debug").join(name) } else { p }
}
#[tauri::command] async fn rdp_open(app: AppHandle, w: WebviewWindow, a: State<'_, App>, session: String, cell: String, width: u16, height: u16, out: Channel<InvokeResponseBody>) -> R<String> {
    let x = a.store.effective(&session).map_err(s)?;
    if x.kind != Kind::Rdp { return Err("This session opens another way.".into()); }
    let c = ctx(&app, &a, &w, &cell)?.0;
    let via = match &x.jump { Some(j) => Some(ssh::connect(&c, &a.store.effective(j).map_err(s)?).await.map_err(s)?), None => None };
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
#[derive(Serialize)] #[serde(rename_all = "camelCase")] struct KeyFile { name: String, path: String, line: String, added: bool }
fn added(a: &App) -> R<Vec<PathBuf>> { Ok(a.store.doc("keys").map_err(s)?.and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default()) }
#[tauri::command] fn key_list(a: State<App>) -> R<Vec<KeyFile>> {
    let d = std::env::home_dir().ok_or("No home folder.")?.join(".ssh");
    let mut v: Vec<KeyFile> = std::fs::read_dir(d).map(|r| r.flatten().filter_map(|e| {
        use std::io::Read;
        let n = e.file_name().to_str()?.to_string(); if n.ends_with(".pub") || !e.path().is_file() { return None }
        // Only whether it is a private key is looked at here.
        let mut b = vec![]; std::fs::File::open(e.path()).ok()?.take(64).read_to_end(&mut b).ok()?; if !String::from_utf8_lossy(&b).contains("PRIVATE KEY") { return None }
        let mut q = e.path().into_os_string(); q.push(".pub");
        Some(KeyFile { path: format!("~/.ssh/{n}"), line: std::fs::read_to_string(q).map(|t| t.trim().to_string()).unwrap_or_default(), name: n, added: false })
    }).collect()).unwrap_or_default();
    v.sort_by(|a, b| a.name.cmp(&b.name));
    for p in added(&a)? { let mut q = p.clone().into_os_string(); q.push(".pub"); v.push(KeyFile { name: p.file_name().unwrap_or_default().to_string_lossy().into(), path: p.display().to_string(), line: std::fs::read_to_string(q).map(|t| t.trim().to_string()).unwrap_or_default(), added: true }); }
    Ok(v)
}
/// A private key file somewhere else. Only its place is remembered; the file is not copied.
#[tauri::command] async fn key_add(app: AppHandle, a: State<'_, App>) -> R<Option<String>> {
    let (t, r) = oneshot::channel(); app.dialog().file().pick_file(move |p| { let _ = t.send(p); });
    let Some(p) = r.await.ok().flatten().and_then(|p| p.into_path().ok()) else { return Ok(None) };
    if std::fs::metadata(&p).map_err(s)?.len() > 100_000 || !std::fs::read_to_string(&p).is_ok_and(|t| t.contains("PRIVATE KEY") || t.starts_with("PuTTY-User-Key-File")) { return Err("This is not a private key file.".into()); }
    let mut l = added(&a)?; if !l.contains(&p) { l.push(p.clone()); a.store.set_doc("keys", &serde_json::to_value(l).map_err(s)?).map_err(s)?; }
    Ok(Some(p.display().to_string()))
}
#[tauri::command] fn key_remove(a: State<App>, path: String) -> R<()> { let mut l = added(&a)?; l.retain(|p| p.display().to_string() != path); a.store.set_doc("keys", &serde_json::to_value(l).map_err(s)?).map_err(s) }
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
#[tauri::command] async fn server_start(app: AppHandle, a: State<'_, App>, kind: servers::Kind, bind: String, port: u16, password: String, minutes: u64) -> R<Option<(String, u16, String)>> {
    let password = Zeroizing::new(password);
    let Some(d) = pick_dir(&app).await else { return Ok(None) };
    let x = servers::start(kind, &d, &bind, port, &password).await.map_err(s)?; let (id, p) = (new_id(), x.port);
    a.servers.lock().unwrap().insert(id.clone(), x);
    if minutes > 0 { let (h, i) = (app.clone(), id.clone()); tauri::async_runtime::spawn(async move { tokio::time::sleep(std::time::Duration::from_secs(minutes.min(1440) * 60)).await; h.state::<App>().servers.lock().unwrap().remove(&i); let _ = h.emit("server-ended", i); }); }
    Ok(Some((id, p, d.display().to_string())))
}
#[tauri::command] fn server_stop(a: State<App>, id: String) { a.servers.lock().unwrap().remove(&id); }
#[derive(Serialize)] #[serde(rename_all = "camelCase")] struct LogFile { name: String, size: u64, modified: u64 }
#[tauri::command] fn log_list(a: State<App>) -> Vec<LogFile> {
    let mut v: Vec<LogFile> = std::fs::read_dir(a.dir.join("logs")).map(|r| r.flatten().filter_map(|e| { let m = e.metadata().ok()?; Some(LogFile { name: e.file_name().to_str()?.into(), size: m.len(), modified: m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs()) }) }).collect()).unwrap_or_default();
    v.sort_by(|a, b| b.modified.cmp(&a.modified)); v
}
#[tauri::command(async)] fn log_read(a: State<App>, name: String) -> R<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(a.dir.join("logs").join(safe_name(&name).map_err(s)?)).map_err(s)?;
    let n = f.metadata().map_err(s)?.len(); let max = 2_000_000; if n > max { f.seek(SeekFrom::Start(n - max)).map_err(s)?; }
    let mut b = vec![]; f.read_to_end(&mut b).map_err(s)?; Ok(String::from_utf8_lossy(&b).into())
}
/// Name and number of matches of every log that has any.
#[tauri::command(async)] fn log_search(a: State<App>, q: String) -> Vec<(String, usize)> {
    std::fs::read_dir(a.dir.join("logs")).map(|r| r.flatten().filter_map(|e| { let n = log::count(&e.path(), &q).ok()?; (n > 0).then(|| Some((e.file_name().to_str()?.to_string(), n))).flatten() }).collect()).unwrap_or_default()
}
#[tauri::command] fn log_folder(app: AppHandle, a: State<App>) -> R<()> { let d = a.dir.join("logs"); std::fs::create_dir_all(&d).map_err(s)?; use tauri_plugin_opener::OpenerExt; app.opener().open_path(d.display().to_string(), None::<&str>).map_err(s) }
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
#[tauri::command(async)] fn sync_decide(a: State<App>, id: String, mine: bool, seen: String) -> R<()> {
    let _one = a.syncing.lock().unwrap();
    let Some(d) = sync_dir(&a)? else { return Err("The shared folder is off.".into()) };
    let mut base: sync::Base = a.store.doc("sync").map_err(s)?.and_then(|v| serde_json::from_value(v["base"].clone()).ok()).unwrap_or_default();
    let had = a.store.get(&id).ok();
    sync::decide(&a.store, &d, &mut base, &id, mine, &seen).map_err(s)?;
    a.store.set_doc("sync", &serde_json::json!({ "dir": d, "base": base })).map_err(s)?;
    // What the session no longer uses leaves the vault; a locked vault keeps it until the next clean-up by hand.
    let left = a.store.get(&id).ok();
    for v in had.into_iter().flat_map(|h| [h.password_id, h.passphrase_id]).flatten() { if !left.as_ref().is_some_and(|x| x.password_id.as_ref() == Some(&v) || x.passphrase_id.as_ref() == Some(&v)) { let _ = a.vault.remove(&v); } }
    Ok(())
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
    // A half-sent file ends here: without its sender it is short, so nothing of it stays on the server.
    a.drops.lock().unwrap().retain(|id, x| { if x.0 == label { a.stops.lock().unwrap().remove(id); } x.0 != label });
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
fn job(a: &App, id: &str, out: Channel<(u64, u64)>) -> (Arc<Stop>, linehouse_core::files::Progress) {
    let st = Arc::new(Stop::default()); a.stops.lock().unwrap().insert(id.into(), st.clone());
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
    let x = f!(a, conn, f => f.download(&path, &p, Over::Replace, &st, &pr));
    a.stops.lock().unwrap().remove(&job_id);
    x.map(|_| true)
}
#[tauri::command] async fn file_upload(app: AppHandle, a: State<'_, App>, conn: String, dir: String, over: Over, job_id: String, out: Channel<(u64, u64)>) -> R<u32> {
    let (t, r) = oneshot::channel();
    app.dialog().file().pick_files(move |p| { let _ = t.send(p); });
    let l = r.await.ok().flatten().unwrap_or_default();
    let (st, pr) = job(&a, &job_id, out); let mut n = 0;
    for p in l.into_iter().filter_map(|p| p.into_path().ok()) {
        let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
        let to = linehouse_core::files::join(&dir, &name);
        let x = f!(a, conn, f => f.upload(&p, &to, over, &st, &pr));
        if let Err(e) = x { a.stops.lock().unwrap().remove(&job_id); return Err(e) }
        n += 1;
    }
    a.stops.lock().unwrap().remove(&job_id);
    Ok(n)
}
#[tauri::command] async fn file_remove_tree(a: State<'_, App>, conn: String, path: String, job_id: String) -> R<()> {
    let st = Arc::new(Stop::default()); a.stops.lock().unwrap().insert(job_id.clone(), st.clone());
    let x = f!(a, conn, f => f.remove_tree(&path, &st)); a.stops.lock().unwrap().remove(&job_id); x
}
#[tauri::command] async fn file_download_tree(app: AppHandle, a: State<'_, App>, conn: String, path: String, job_id: String, out: Channel<(u64, u64)>) -> R<Option<usize>> {
    let Some(d) = pick_dir(&app).await else { return Ok(None) };
    let to = d.join(safe_name(path.trim_end_matches('/').rsplit('/').next().unwrap_or("folder")).map_err(s)?);
    let (st, pr) = job(&a, &job_id, out); let x = f!(a, conn, f => f.download_tree(&path, &to, Over::Replace, &st, &pr)); a.stops.lock().unwrap().remove(&job_id); x.map(Some)
}
#[tauri::command] async fn file_upload_tree(app: AppHandle, a: State<'_, App>, conn: String, dir: String, over: Over, job_id: String, out: Channel<(u64, u64)>) -> R<Option<usize>> {
    let Some(d) = pick_dir(&app).await else { return Ok(None) };
    let to = linehouse_core::files::join(&dir, &d.file_name().ok_or("Choose a folder with a name.")?.to_string_lossy());
    let (st, pr) = job(&a, &job_id, out); let x = f!(a, conn, f => f.upload_tree(&d, &to, over, &st, &pr)); a.stops.lock().unwrap().remove(&job_id); x.map(Some)
}
#[tauri::command] fn job_stop(a: State<App>, id: String) { if let Some(x) = a.stops.lock().unwrap().get(&id) { x.stop() } }
#[tauri::command] fn job_pause(a: State<App>, id: String, on: bool) { if let Some(x) = a.stops.lock().unwrap().get(&id) { x.pause(on) } }
#[derive(Serialize)] struct Opened { id: String, path: String }
fn place(a: &App, id: &str) -> R<Arc<Place>> { a.places.lock().unwrap().get(id).cloned().ok_or_else(|| "Choose a folder on this computer first.".into()) }
fn open_place(a: &App, p: &std::path::Path) -> R<Opened> {
    let x = Place::new(p).map_err(s)?; let path = x.root().display().to_string(); let id = new_id();
    a.places.lock().unwrap().insert(id.clone(), Arc::new(x));
    Ok(Opened { id, path: path.strip_prefix(r"\\?\").map(String::from).unwrap_or(path) })
}
/// The person chooses a folder of this computer; the window then works only below it.
#[tauri::command] async fn place_pick(app: AppHandle, a: State<'_, App>) -> R<Option<Opened>> {
    let Some(d) = pick_dir(&app).await else { return Ok(None) };
    a.store.set_doc("place", &serde_json::json!({ "dir": d })).map_err(s)?; open_place(&a, &d).map(Some)
}
/// The folder chosen last time, if it is still there.
#[tauri::command] fn place_last(a: State<App>) -> Option<Opened> { let d = a.store.doc("place").ok()??["dir"].as_str().map(PathBuf::from)?; open_place(&a, &d).ok() }
#[tauri::command(async)] fn place_list(a: State<App>, place_id: String, parts: Vec<String>) -> R<Vec<Entry>> { place(&a, &place_id)?.list(&parts).map_err(s) }
#[tauri::command(async)] fn place_text(a: State<App>, place_id: String, parts: Vec<String>) -> R<String> { place(&a, &place_id)?.text(&parts).map_err(s) }
async fn send_up(a: &App, conn: &str, from: &std::path::Path, dir: &str, over: Over, job_id: &str, out: Channel<(u64, u64)>) -> R<usize> {
    let name = from.file_name().ok_or("Choose a file or folder with a name.")?.to_string_lossy().to_string(); let to = linehouse_core::files::join(dir, &name);
    let (st, pr) = job(a, job_id, out);
    let x = if from.is_dir() { f!(a, conn, f => f.upload_tree(from, &to, over, &st, &pr)) } else { f!(a, conn, f => f.upload(from, &to, over, &st, &pr)).map(|_| 0) };
    a.stops.lock().unwrap().remove(job_id); x
}
#[tauri::command] async fn place_upload(a: State<'_, App>, conn: String, place_id: String, parts: Vec<String>, dir: String, over: Over, job_id: String, out: Channel<(u64, u64)>) -> R<usize> {
    if parts.is_empty() { return Err("Choose a file.".into()); }
    let from = place(&a, &place_id)?.at(&parts).map_err(s)?; send_up(&a, &conn, &from, &dir, over, &job_id, out).await
}
#[tauri::command] async fn place_download(a: State<'_, App>, conn: String, path: String, tree: bool, place_id: String, parts: Vec<String>, over: Over, job_id: String, out: Channel<(u64, u64)>) -> R<usize> {
    let to = place(&a, &place_id)?.target(&parts, path.trim_end_matches('/').rsplit('/').next().unwrap_or_default()).map_err(s)?;
    let (st, pr) = job(&a, &job_id, out);
    let x = if tree { f!(a, conn, f => f.download_tree(&path, &to, over, &st, &pr)) } else { f!(a, conn, f => f.download(&path, &to, over, &st, &pr)).map(|_| 0) };
    a.stops.lock().unwrap().remove(&job_id); x
}
/// A file dropped on the window arrives in pieces: the page has its bytes, never its path.
#[tauri::command] async fn drop_open(w: WebviewWindow, a: State<'_, App>, conn: String, dir: String, name: String, size: u64, over: Over, job_id: String, out: Channel<(u64, u64)>) -> R<()> {
    let l = files(&a, &conn).await?; let to = linehouse_core::files::join(&dir, safe_name(&name).map_err(s)?);
    let (st, pr) = job(&a, &job_id, out); let (tx, r) = tokio::io::duplex(1 << 20);
    let task = tauri::async_runtime::spawn(async move { let f = l.files.get().unwrap(); f.upload_from(r, size, &to, over, &st, &pr).await.map_err(s) });
    a.drops.lock().unwrap().insert(job_id, (w.label().into(), Arc::new(tokio::sync::Mutex::new((Some(tx), Some(task)))))); Ok(())
}
#[tauri::command] async fn drop_chunk(a: State<'_, App>, request: Request<'_>) -> R<()> {
    use tokio::io::AsyncWriteExt;
    let id = request.headers().get("id").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    let InvokeBody::Raw(b) = request.body() else { return Err("Bytes expected.".into()) };
    let d = a.drops.lock().unwrap().get(&id).map(|x| x.1.clone()).ok_or("This upload has ended.")?;
    let mut g = d.lock().await; let w = g.0.as_mut().ok_or("This upload has ended.")?;
    w.write_all(b).await.map_err(|_| "Stopped.".to_string())
}
/// `ok` false: the page could not read the file. What has arrived so far is thrown away.
#[tauri::command] async fn drop_close(a: State<'_, App>, job_id: String, ok: bool) -> R<()> {
    let d = a.drops.lock().unwrap().remove(&job_id).ok_or("This upload has ended.")?.1;
    if !ok { if let Some(x) = a.stops.lock().unwrap().get(&job_id) { x.stop() } }
    let task = { let mut g = d.lock().await; g.0 = None; g.1.take() };
    let r = match task { Some(t) => t.await.map_err(s)?, None => Ok(()) };
    a.stops.lock().unwrap().remove(&job_id); r
}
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
        .plugin(tauri_plugin_single_instance::init(|app, args, _| { ogc_kit::focus_main(app); if let Some(x) = wanted(&args) { let _ = app.emit_to("main", "launch", x); } }))
        .plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_opener::init())
        .manage(ogc_kit::commands::PendingUpdate::default())
        .setup(|app| {
            ogc_kit::setup(app.handle())?;
            let dir = app.path().app_data_dir()?;
            let store = Store::open(&dir)?;
            let tag = match store.doc("install")?.and_then(|v| v["tag"].as_str().map(String::from)) { Some(t) => t, None => { let t = uuid::Uuid::new_v4().simple().to_string(); store.set_doc("install", &serde_json::json!({ "tag": t }))?; t } };
            let vault = Arc::new(Vault::load(dir.join("vault.json"))?);
            app.manage(App { dir, store, vault, conns: Default::default(), pids: Default::default(), terms: Default::default(), tmuxes: Default::default(), tunnels: Default::default(), syncing: Default::default(), launch: Mutex::new(wanted(&std::env::args().collect::<Vec<_>>())), servers: Default::default(), asks: Default::default(), stops: Default::default(), places: Default::default(), drops: Default::default(), tag });
            Ok(())
        })
        .on_window_event(|w, e| if let tauri::WindowEvent::Destroyed = e { let (app, l) = (w.app_handle().clone(), w.label().to_string()); tauri::async_runtime::spawn(close_window(app, l)); })
        .invoke_handler(tauri::generate_handler![sessions, session_save, session_delete, session_secret, doc_get, doc_set, vault_state, vault_create, vault_unlock, vault_lock, vault_change, answer, host_forget, connect, disconnect, shell_open, local_open, local_shells, term_write, term_resize, term_ack, term_close, tmux_attach, tmux_pane, tmux_act, tmux_size, tmux_paste, file_real, file_list, host_stats, git_branches, file_create, file_mkdir, file_rename, file_remove, file_chmod, file_read, file_write, file_download, file_upload, job_stop, job_pause, place_pick, place_last, place_list, place_text, place_upload, place_download, drop_open, drop_chunk, drop_close, group_save, group_delete, tmux_preview, tmux_end, host_known, agent_keys, key_add, key_remove, log_search, log_folder, sync_decide, tunnel_start, tunnel_stop, import_read, open_link, net_open, rdp_open, serial_ports, term_send, run_command, key_generate, key_list, key_install, tool_run, tool_dns, tool_reach, tool_wake, tool_scan, server_start, server_stop, log_list, log_read, log_delete, sync_state, sync_choose, sync_off, sync_run, window_open, launch, file_remove_tree, file_download_tree, file_upload_tree, ogc_kit::commands::update_configured, ogc_kit::commands::update_check, ogc_kit::commands::update_install])
        .run(tauri::generate_context!()).expect("Linehouse could not start");
}
