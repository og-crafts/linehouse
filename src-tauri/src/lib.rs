//! The desktop shell: thin commands over outreach-core. Secrets go in; none come out.
use outreach_core::{files::{safe_name, Entry, Files, Stamp}, import, model::*, pty, ssh::{self, Ask, Conn, Ctx}, store::Store, term::{Event, Sink, Term}, tmux::{self, Action, Tmux}, tunnel::{self, Tunnel}, vault::{self, Vault}};
use serde::Serialize;
use std::{collections::HashMap, path::PathBuf, sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex}};
use tauri::{ipc::{Channel, InvokeResponseBody}, AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;
use zeroize::Zeroizing;

mod updater;
type R<T> = Result<T, String>;
fn s<E: std::fmt::Display>(e: E) -> String { e.to_string() }
enum Answer { Host(oneshot::Sender<bool>), Secret(oneshot::Sender<Option<Zeroizing<String>>>) }
struct Live { conn: Arc<Conn>, files: tokio::sync::OnceCell<Files> }
struct App { dir: PathBuf, store: Store, vault: Arc<Vault>, conns: Mutex<HashMap<String, Arc<Live>>>, terms: Mutex<HashMap<String, Term>>, tmuxes: Mutex<HashMap<String, Tmux>>, tunnels: Mutex<HashMap<String, (String, Tunnel)>>, asks: Arc<Mutex<HashMap<String, Answer>>>, stops: Mutex<HashMap<String, Arc<AtomicBool>>>, tag: String }
struct Asker { app: AppHandle, asks: Arc<Mutex<HashMap<String, Answer>>> }
#[async_trait::async_trait]
impl Ask for Asker {
    async fn host_key(&self, host: &str, port: u16, kind: &str, fingerprint: &str) -> bool {
        let (t, r) = oneshot::channel(); let id = new_id();
        self.asks.lock().unwrap().insert(id.clone(), Answer::Host(t));
        let _ = self.app.emit("ask", serde_json::json!({ "id": id, "t": "host", "host": host, "port": port, "kind": kind, "fingerprint": fingerprint }));
        let a = tokio::time::timeout(std::time::Duration::from_secs(120), r).await;
        self.asks.lock().unwrap().remove(&id);
        matches!(a, Ok(Ok(true)))
    }
    async fn secret(&self, title: &str, prompt: &str, echo: bool) -> Option<Zeroizing<String>> {
        let (t, r) = oneshot::channel(); let id = new_id();
        self.asks.lock().unwrap().insert(id.clone(), Answer::Secret(t));
        let _ = self.app.emit("ask", serde_json::json!({ "id": id, "t": "secret", "title": title, "prompt": prompt, "echo": echo }));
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
fn term(a: &App, id: &str) -> R<Term> { a.terms.lock().unwrap().get(id).cloned().ok_or_else(|| "This terminal has ended.".into()) }
fn keep(a: &App, t: Term) -> String { let id = new_id(); a.terms.lock().unwrap().insert(id.clone(), t); id }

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
#[tauri::command] fn doc_get(a: State<App>, name: String) -> R<Option<serde_json::Value>> { a.store.doc(&name).map_err(s) }
#[tauri::command] fn doc_set(a: State<App>, name: String, value: serde_json::Value) -> R<()> { a.store.set_doc(&name, &value).map_err(s) }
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
#[tauri::command] fn host_forget(host: String, port: u16) -> R<()> { outreach_core::hostkeys::forget(&host, port, &known()?).map_err(s) }
fn known() -> R<PathBuf> { let d = std::env::home_dir().ok_or("No home folder.")?.join(".ssh"); std::fs::create_dir_all(&d).map_err(s)?; Ok(d.join("known_hosts")) }
#[derive(Serialize)] #[serde(rename_all = "camelCase")]
struct Connected { conn: String, tmux: Option<tmux::Probe> }
#[tauri::command] async fn connect(app: AppHandle, a: State<'_, App>, id: String) -> R<Connected> {
    let x = a.store.get(&id).map_err(s)?;
    let dir = a.dir.clone();
    let ctx = Ctx { known: known()?, vault: a.vault.clone(), ask: Arc::new(Asker { app, asks: a.asks.clone() }), lookup: Arc::new(move |i| Store::open(&dir)?.get(i)) };
    let c = ssh::connect(&ctx, &x).await.map_err(s)?;
    let tmux = if x.tmux == TmuxMode::Off { None } else { tmux::probe(&c).await.unwrap_or(None) };
    let cid = new_id();
    a.conns.lock().unwrap().insert(cid.clone(), Arc::new(Live { conn: c, files: Default::default() }));
    Ok(Connected { conn: cid, tmux })
}
#[tauri::command] async fn disconnect(a: State<'_, App>, conn: String) -> R<()> {
    let gone: Vec<_> = { let mut t = a.tunnels.lock().unwrap(); let k: Vec<_> = t.iter().filter(|(_, v)| v.0 == conn).map(|(k, _)| k.clone()).collect(); k.iter().filter_map(|k| t.remove(k)).collect() };
    for (_, t) in gone { t.stop().await; }
    let l = a.conns.lock().unwrap().remove(&conn);
    if let Some(l) = l { l.conn.bye().await; }
    Ok(())
}
#[tauri::command] async fn shell_open(a: State<'_, App>, conn: String, cols: u16, rows: u16, out: Channel<InvokeResponseBody>) -> R<String> {
    let t = live(&a, &conn)?.conn.shell(cols, rows, sink(out)).await.map_err(s)?; Ok(keep(&a, t))
}
#[tauri::command] async fn local_open(a: State<'_, App>, shell: String, cols: u16, rows: u16, out: Channel<InvokeResponseBody>) -> R<String> {
    // Only shells this app found itself: the web layer cannot name a program to run.
    if !shell.is_empty() && !pty::shells().iter().any(|(_, c)| *c == shell) { return Err("Unknown shell.".into()); }
    let t = pty::open(&shell, None, cols, rows, sink(out)).map_err(s)?; Ok(keep(&a, t))
}
#[tauri::command] fn local_shells() -> Vec<(String, String)> { pty::shells() }
#[tauri::command] async fn term_write(a: State<'_, App>, id: String, data: String) -> R<()> { if term(&a, &id)?.write(data.into_bytes()).await { Ok(()) } else { Err("This terminal has ended.".into()) } }
#[tauri::command] async fn term_resize(a: State<'_, App>, id: String, cols: u16, rows: u16) -> R<()> { term(&a, &id)?.resize(cols, rows).await; Ok(()) }
#[tauri::command] fn term_ack(a: State<App>, id: String, n: usize) { if let Ok(t) = term(&a, &id) { t.ack(n) } }
#[tauri::command] async fn term_close(a: State<'_, App>, id: String) -> R<()> { let t = a.terms.lock().unwrap().remove(&id); if let Some(t) = t { t.close().await; } Ok(()) }
#[tauri::command] async fn tmux_attach(a: State<'_, App>, conn: String, name: String, cols: u16, rows: u16, out: Channel<tmux::Event>) -> R<String> {
    let l = live(&a, &conn)?;
    let t = Tmux::attach(l.conn.clone(), &name, &a.tag, cols, rows, Arc::new(move |e| { let _ = out.send(e); })).await.map_err(s)?;
    let id = new_id(); a.tmuxes.lock().unwrap().insert(id.clone(), t); Ok(id)
}
fn tm(a: &App, id: &str) -> R<Tmux> { a.tmuxes.lock().unwrap().get(id).cloned().ok_or_else(|| "tmux is not connected.".into()) }
#[tauri::command] async fn tmux_pane(a: State<'_, App>, id: String, pane: u32, out: Channel<InvokeResponseBody>) -> R<String> { let t = tm(&a, &id)?.open(pane, sink(out)).await.map_err(s)?; Ok(keep(&a, t)) }
#[tauri::command] async fn tmux_act(a: State<'_, App>, id: String, action: Action) -> R<()> { tm(&a, &id)?.act(action).await.map_err(s) }
#[tauri::command] async fn tmux_size(a: State<'_, App>, id: String, cols: u16, rows: u16) -> R<()> { tm(&a, &id)?.size(cols, rows).await; Ok(()) }
#[tauri::command] async fn tmux_paste(a: State<'_, App>, id: String, pane: u32, text: String) -> R<()> { tm(&a, &id)?.paste(pane, text).await; Ok(()) }
async fn files(a: &App, conn: &str) -> R<Arc<Live>> { let l = live(a, conn)?; let c = l.conn.clone(); l.files.get_or_try_init(|| async move { Files::open(&c).await }).await.map_err(s)?; Ok(l) }
macro_rules! f { ($a:expr, $c:expr, $f:ident => $e:expr) => {{ let l = files(&$a, &$c).await?; let $f = l.files.get().unwrap(); $e.await.map_err(s) }} }
#[tauri::command] async fn file_real(a: State<'_, App>, conn: String, path: String) -> R<String> { f!(a, conn, f => f.real(&path)) }
#[tauri::command] async fn file_list(a: State<'_, App>, conn: String, path: String) -> R<Vec<Entry>> { f!(a, conn, f => f.list(&path)) }
#[tauri::command] async fn file_mkdir(a: State<'_, App>, conn: String, path: String) -> R<()> { f!(a, conn, f => f.mkdir(&path)) }
#[tauri::command] async fn file_rename(a: State<'_, App>, conn: String, from: String, to: String) -> R<()> { f!(a, conn, f => f.rename(&from, &to)) }
#[tauri::command] async fn file_remove(a: State<'_, App>, conn: String, path: String) -> R<()> { f!(a, conn, f => f.remove(&path)) }
#[tauri::command] async fn file_chmod(a: State<'_, App>, conn: String, path: String, mode: u32) -> R<()> { f!(a, conn, f => f.chmod(&path, mode)) }
#[tauri::command] async fn file_read(a: State<'_, App>, conn: String, path: String) -> R<(String, Stamp)> { f!(a, conn, f => f.read_text(&path)) }
#[tauri::command] async fn file_write(a: State<'_, App>, conn: String, path: String, text: String, was: Stamp, force: bool) -> R<Stamp> { f!(a, conn, f => f.write_text(&path, &text, &was, force)) }
fn job(a: &App, id: &str, out: Channel<(u64, u64)>) -> (Arc<AtomicBool>, outreach_core::files::Progress) {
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
        let to = outreach_core::files::join(&dir, &name);
        let x = f!(a, conn, f => f.upload(&p, &to, overwrite, &st, &pr));
        if let Err(e) = x { a.stops.lock().unwrap().remove(&job_id); return Err(e) }
        n += 1;
    }
    a.stops.lock().unwrap().remove(&job_id);
    Ok(n)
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
    if !(url.starts_with("https://") || url.starts_with("http://") || url == "mailto:hello@ogcrafts.cloud?subject=OutReach") || url.chars().any(char::is_control) { return Err("Only web links can be opened.".into()); }
    use tauri_plugin_opener::OpenerExt; app.opener().open_url(url, None::<&str>).map_err(s)
}
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| if let Some(w) = app.get_webview_window("main") { let _ = w.unminimize(); let _ = w.set_focus(); }))
        .plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_opener::init())
        .manage(updater::PendingUpdate::default())
        .setup(|app| {
            if updater::configured(app.handle()) { app.handle().plugin(tauri_plugin_updater::Builder::new().build())?; }
            let dir = app.path().app_data_dir()?;
            let store = Store::open(&dir)?;
            let tag = match store.doc("install")?.and_then(|v| v["tag"].as_str().map(String::from)) { Some(t) => t, None => { let t = uuid::Uuid::new_v4().simple().to_string(); store.set_doc("install", &serde_json::json!({ "tag": t }))?; t } };
            let vault = Arc::new(Vault::load(dir.join("vault.json"))?);
            app.manage(App { dir, store, vault, conns: Default::default(), terms: Default::default(), tmuxes: Default::default(), tunnels: Default::default(), asks: Default::default(), stops: Default::default(), tag });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![sessions, session_save, session_delete, session_secret, doc_get, doc_set, vault_state, vault_create, vault_unlock, vault_lock, vault_change, answer, host_forget, connect, disconnect, shell_open, local_open, local_shells, term_write, term_resize, term_ack, term_close, tmux_attach, tmux_pane, tmux_act, tmux_size, tmux_paste, file_real, file_list, file_mkdir, file_rename, file_remove, file_chmod, file_read, file_write, file_download, file_upload, job_stop, tunnel_start, tunnel_stop, import_read, open_link, updater::update_configured, updater::update_check, updater::update_install])
        .run(tauri::generate_context!()).expect("OutReach could not start");
}
