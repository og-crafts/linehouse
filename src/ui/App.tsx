import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { call, drop, hold, release, type Ask, type Probe, type Session, type TunnelDef } from '../core/api'
import { leaf, leaves, remove, resize, split, type Tree } from '../core/layout'
import { fillSnippet, matches, parseTarget, RETRY, snippetVars } from '../core/text'
import { About, AskView, BoxView, Modal, ready, SessionForm, type Box } from './Dialogs'
import { restartTunnels, running, startTunnel, stopTunnel } from '../core/tunnels'
import { Files } from './Files'
import { keepFocus, PREFS, readPrefs, ui, type Prefs } from './state'
import { TmuxView } from './TmuxView'
import { XTerm, type Source } from './XTerm'

interface Leaf { id: string; session: string | null; shell: string; title: string; production: boolean }
interface Tab { id: string; tree: Tree; at: string }
interface Snip { id: string; name: string; text: string }
const nid = () => crypto.randomUUID()
export function App() {
  const [list, setList] = useState<Session[]>([]), [bad, setBad] = useState<string[]>([]), [q, setQ] = useState(''), [tabs, setTabs] = useState<Tab[]>([]), [cur, setCur] = useState(''), [items, setItems] = useState<Record<string, Leaf>>({}), [prefs, setPrefs] = useState<Prefs>(PREFS), [boxes, setBoxes] = useState<Box[]>([]), [asks, setAsks] = useState<Ask[]>([]), [note, setNote] = useState(''), [dlg, setDlg] = useState<'' | 'new' | 'about' | 'settings' | 'import' | 'snips'>(''), [edit, setEdit] = useState<Session | null>(null), [multi, setMulti] = useState(false), [side, setSide] = useState<'' | 'files' | 'tunnels'>(''), [shells, setShells] = useState<[string, string][]>([]), [snips, setSnips] = useState<Snip[]>([])
  const writers = useRef(new Map<string, (d: string) => void>()), multiRef = useRef(false), seen = useRef(items); multiRef.current = multi; seen.current = items
  const push = (b: Box) => setBoxes((l) => [...l, b]), pop = (b: Box) => setBoxes((l) => l.filter((x) => x !== b))
  useEffect(() => {
    ui.confirm = (title, detail, ok, danger) => new Promise((r) => { const b: Box = { t: 'confirm', title, detail, ok, danger, done: (v) => { pop(b); r(v) } }; push(b) })
    ui.prompt = (title, label, value = '', hidden) => new Promise((r) => { const b: Box = { t: 'prompt', title, label, value, hidden, done: (v) => { pop(b); r(v) } }; push(b) })
    ui.notify = (m) => { setNote(m); setTimeout(() => setNote((x) => (x === m ? '' : x)), 6000) }
    const off = listen<Ask>('ask', (e) => setAsks((l) => [...l, e.payload]))
    void reload(); void call<unknown>('doc_get', { name: 'prefs' }).then((v) => setPrefs(readPrefs(v))).catch(() => {}); void call<[string, string][]>('local_shells').then(setShells).catch(() => {}); void call<Snip[] | null>('doc_get', { name: 'snippets' }).then((v) => setSnips(Array.isArray(v) ? v : [])).catch(() => {})
    return () => { void off.then((f) => f()) }
  }, [])
  const reload = () => call<{ sessions: Session[]; unreadable: string[] }>('sessions').then((r) => { setList(r.sessions); setBad(r.unreadable) }, (e) => ui.notify(String(e)))
  const save = (p: Prefs) => { setPrefs(p); void call('doc_set', { name: 'prefs', value: p }).catch((e) => ui.notify(String(e))) }
  const add = (l: Leaf) => { const t: Tab = { id: nid(), tree: leaf(l.id), at: l.id }; setItems((i) => ({ ...i, [l.id]: l })); setTabs((x) => [...x, t]); setCur(t.id) }
  const openSession = async (s: Session) => { if ((s.passwordId || s.passphraseId) && !(await ready())) return; add({ id: nid(), session: s.id, shell: '', title: s.name, production: s.production }) }
  const openLocal = (shell = '', title = 'Local shell') => add({ id: nid(), session: null, shell, title, production: false })
  const tab = tabs.find((t) => t.id === cur), focus = tab ? items[tab.at] : undefined
  const doSplit = (dir: 'row' | 'col') => { if (!tab || !focus) return; const l = { ...focus, id: nid() }; setItems((i) => ({ ...i, [l.id]: l })); setTabs((x) => x.map((t) => (t.id === tab.id ? { ...t, tree: split(t.tree, t.at, l.id, dir), at: l.id } : t))) }
  const closeLeaf = useCallback((id: string) => {
    setTabs((x) => x.flatMap((t) => { if (!leaves(t.tree).includes(id)) return [t]; const n = remove(t.tree, id); return n ? [{ ...t, tree: n, at: leaves(n).includes(t.at) ? t.at : leaves(n)[0] }] : [] }))
    setItems((i) => { const { [id]: _, ...r } = i; return r }); writers.current.delete(id)
  }, [])
  useEffect(() => { if (tabs.length && !tabs.some((t) => t.id === cur)) setCur(tabs[tabs.length - 1].id) }, [tabs, cur])
  /** Typing goes to this terminal, or to every terminal in the tab when "type to all" is on. */
  const broadcast = useCallback((tree: Tree, d: string, self: (d: string) => void) => { if (!multiRef.current) return self(d); for (const id of leaves(tree)) writers.current.get(id)?.(d) }, [])
  const toggleMulti = async () => {
    if (multi || !tab) return setMulti(false)
    const l = leaves(tab.tree).map((i) => items[i]), prod = l.filter((x) => x.production)
    if (prod.length && !(await ui.confirm('Type to production servers?', `Everything you type goes to:\n${l.map((x) => (x.production ? `${x.title} (production)` : x.title)).join('\n')}`, 'Type to all', true))) return
    setMulti(true)
  }
  // Any change of tab or of the terminals in it ends "type to all": the list you agreed to has changed.
  const members = tab ? leaves(tab.tree).join() : ''
  useEffect(() => setMulti(false), [cur, members])
  const quick = async () => { const t = parseTarget(q); if (!t) return; const old = list.find((s) => s.host === t.host && s.user === t.user && s.port === t.port); try { const s = old ?? (await call<Session>('session_save', { session: { ...t, id: '', name: `${t.user}@${t.host}` } })); await reload(); setQ(''); void openSession(s) } catch (e) { ui.notify(String(e)) } }
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => { if (!(e.ctrlKey && e.shiftKey) && !e.metaKey) return; const k = e.key.toLowerCase(); const f = ({ t: () => openLocal(), d: () => doSplit('row'), e: () => doSplit('col'), w: () => focus && closeLeaf(focus.id) } as Record<string, () => void>)[k]; if (f) { e.preventDefault(); e.stopPropagation(); f() } }
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); addEventListener('keydown', f, true); return () => removeEventListener('keydown', f, true) }, [])
  const shown = list.filter((s) => matches(q, s)), folders = [...new Set(shown.map((s) => s.folder))]
  const draw = (t: Tab, n: Tree, path: number[] = []): React.ReactNode => n.t === 'leaf'
    ? items[n.id] && <Cell key={n.id} l={items[n.id]} s={list.find((s) => s.id === items[n.id].session)} prefs={prefs} on={t.id === cur && t.at === n.id} onFocus={() => setTabs((x) => (t.at === n.id ? x : x.map((y) => (y.id === t.id ? { ...y, at: n.id } : y))))} close={() => closeLeaf(n.id)} writers={writers.current} broadcast={(d, self) => broadcast(t.tree, d, self)} />
    : <div key={path.join('.') || 'root'} className={`sp ${n.t}`}>{n.kids.map((k, i) => <div key={leaves(k)[0]} className="spKid" style={{ flexGrow: n.share[i] * 1000 }}>{draw(t, k, [...path, i])}{i + 1 < n.kids.length && <Divider dir={n.t} on={(d) => setTabs((x) => x.map((y) => (y.id === t.id ? { ...y, tree: resize(y.tree, path, i, d) } : y)))} />}</div>)}</div>
  return (
    <div className="app" data-theme={prefs.theme}>
      <aside aria-label="Sessions">
        <div className="brand"><b>OutReach</b><span className="grow" /><button className="icon" aria-label="Settings" onClick={() => setDlg('settings')}>⚙</button><button className="icon" aria-label="About" onClick={() => setDlg('about')}>?</button></div>
        <form onSubmit={(e) => { e.preventDefault(); if (parseTarget(q)) void quick(); else if (shown[0]) void openSession(shown[0]) }}><input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find, or user@host" aria-label="Find a session or type user@host" spellCheck={false} /></form>
        <div className="bar"><button className="primary" aria-label="New session" onClick={() => setDlg('new')}>New</button><button onClick={() => setDlg('import')}>Import</button><button onClick={() => setDlg('snips')}>Snippets</button></div>
        <nav>{folders.map((f) => <div key={f}>{f && <h3>{f}</h3>}{shown.filter((s) => s.folder === f).map((s) => <div key={s.id} className="srow"><button className="nm" title={`${s.user}@${s.host}:${s.port}`} onClick={() => void openSession(s)}>{s.name}{s.production && <span className="tag">production</span>}</button><button className="icon" aria-label={`Edit ${s.name}`} onClick={() => setEdit(s)}>✎</button><button className="icon" aria-label={`Delete ${s.name}`} onClick={async () => { if (await ui.confirm(`Delete ${s.name}?`, 'The saved session and its saved passwords are removed from this computer.', 'Delete', true)) { await call('session_delete', { id: s.id }).catch((e) => ui.notify(String(e))); void reload() } }}>×</button></div>)}</div>)}
          {!list.length && <p className="muted pad">No sessions yet. Type user@host above and press Enter.</p>}
          {bad.length > 0 && <p className="err pad">Could not read: {bad.join(', ')}. The files were left as they are.</p>}</nav>
        <div className="locals"><h3>This computer</h3>{shells.map(([n, c]) => <button key={c} onClick={() => openLocal(c, n)}>{n}</button>)}</div>
      </aside>
      <main>
        <div className="tabs" onMouseDown={keepFocus}><div role="tablist" aria-label="Terminals" className="tabList">{tabs.map((t) => <span key={t.id} className={t.id === cur ? 'tab on' : 'tab'}><button role="tab" aria-selected={t.id === cur} onClick={() => setCur(t.id)}>{items[t.at]?.title ?? 'Terminal'}</button><button className="icon" aria-label={`Close ${items[t.at]?.title ?? 'tab'}`} onClick={() => leaves(t.tree).forEach(closeLeaf)}>×</button></span>)}</div>
          <button className="icon" aria-label="New local shell" onClick={() => openLocal()}>+</button><span className="grow" />
          {tab && <><button onClick={() => doSplit('row')}>Split right</button><button onClick={() => doSplit('col')}>Split down</button><button aria-pressed={multi} className={multi ? 'warn' : ''} onClick={() => void toggleMulti()}>Type to all</button>{focus?.session && <><button aria-pressed={side === 'files'} onClick={() => setSide(side === 'files' ? '' : 'files')}>Files</button><button aria-pressed={side === 'tunnels'} onClick={() => setSide(side === 'tunnels' ? '' : 'tunnels')}>Tunnels</button></>}</>}</div>
        {multi && tab && <p className="multi" role="status">Typing to {leaves(tab.tree).length} terminals: {leaves(tab.tree).map((i) => items[i]?.title).join(', ')}</p>}
        <div className="work"><div className="stage">{tabs.map((t) => <div key={t.id} className={t.id === cur ? 'page' : 'page hidden'}>{draw(t, t.tree)}</div>)}{!tabs.length && <div className="empty"><h1>Where to?</h1><p>Type <span className="mono">user@host</span> on the left, pick a session, or open a shell on this computer.</p></div>}</div>
          {side === 'files' && focus?.session && <Files key={focus.session} session={focus.session} />}{side === 'tunnels' && focus?.session && <Tunnels key={focus.session} s={list.find((x) => x.id === focus.session)!} onChange={reload} />}</div>
      </main>
      {note && <div className="toast" role="status">{note}</div>}
      {(dlg === 'new' || edit) && <SessionForm start={edit} all={list} onClose={() => { setDlg(''); setEdit(null); void reload() }} onSaved={() => { setDlg(''); setEdit(null); void reload() }} />}
      {dlg === 'about' && <About onClose={() => setDlg('')} />}
      {dlg === 'settings' && <Settings p={prefs} save={save} onClose={() => setDlg('')} />}
      {dlg === 'import' && <Import onClose={() => { setDlg(''); void reload() }} />}
      {dlg === 'snips' && <Snippets list={snips} save={(l) => { setSnips(l); void call('doc_set', { name: 'snippets', value: l }).catch((e) => ui.notify(String(e))) }} onClose={() => setDlg('')} run={async (s) => { const v: Record<string, string> = {}; for (const k of snippetVars(s.text)) { const x = await ui.prompt(s.name, k); if (x === null) return; v[k] = x } if (!focus || !tab) return ui.notify('Open a terminal first.'); setDlg(''); const w = writers.current.get(focus.id); if (w) broadcast(tab.tree, fillSnippet(s.text, v).replace(/\n/g, '\r'), w) }} />}
      {asks[0] && <AskView key={asks[0].id} a={asks[0]} done={() => setAsks((l) => l.slice(1))} />}
      {boxes.length > 0 && <BoxView key={boxes.length} b={boxes[boxes.length - 1]} />}
    </div>
  )
}
function Divider({ dir, on }: { dir: 'row' | 'col'; on(d: number): void }) {
  const last = useRef<number | null>(null)
  return <div className={`div ${dir}`} role="separator" tabIndex={0} aria-label="Resize" aria-orientation={dir === 'row' ? 'vertical' : 'horizontal'} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); last.current = dir === 'row' ? e.clientX : e.clientY }} onPointerMove={(e) => { if (last.current === null) return; const p = dir === 'row' ? e.clientX : e.clientY, box = e.currentTarget.parentElement!.parentElement!, n = dir === 'row' ? box.clientWidth : box.clientHeight; on((p - last.current) / n); last.current = p }} onPointerUp={() => (last.current = null)} onPointerCancel={() => (last.current = null)} onKeyDown={(e) => { const d = { ArrowLeft: -0.03, ArrowUp: -0.03, ArrowRight: 0.03, ArrowDown: 0.03 }[e.key]; if (d) { e.preventDefault(); on(d) } }} />
}
type Phase = { t: 'connecting' } | { t: 'choose'; conn: string; p: Probe } | { t: 'shell'; conn: string } | { t: 'tmux'; conn: string; name: string } | { t: 'ended'; why: string; wait?: number }
/** One terminal: connects, asks about tmux, reconnects. */
function Cell({ l, s, prefs, on, onFocus, close, writers, broadcast }: { l: Leaf; s?: Session; prefs: Prefs; on: boolean; onFocus(): void; close(): void; writers: Map<string, (d: string) => void>; broadcast(d: string, self: (d: string) => void): void }) {
  const [ph, setPh] = useState<Phase>({ t: 'connecting' }), [epoch, setEpoch] = useState(0)
  const tries = useRef(0), held = useRef(false), tmux = useRef<string | null>(null), good = useRef<ReturnType<typeof setTimeout>>(), id = useRef<string>()
  const start = useCallback(async () => {
    if (!l.session) return setPh({ t: 'shell', conn: '' })
    setPh({ t: 'connecting' })
    try {
      const c = await hold(l.session); held.current = true
      good.current = setTimeout(() => (tries.current = 0), 30000)
      if (tries.current && s) void restartTunnels(s.id, s.tunnels).then((b) => b.length && ui.notify(`Tunnels not restored: ${b.join('; ')}`))
      else if (s) for (const t of s.tunnels) if (t.autoStart) void startTunnel(s.id, t).catch((e) => ui.notify(String(e)))
      if (tmux.current) return setPh({ t: 'tmux', conn: c.conn, name: tmux.current })
      if (c.tmux?.native && s?.tmux === 'always') { tmux.current = s.tmuxSession || 'outreach'; return setPh({ t: 'tmux', conn: c.conn, name: tmux.current }) }
      setPh(c.tmux?.native && s?.tmux === 'auto' ? { t: 'choose', conn: c.conn, p: c.tmux } : { t: 'shell', conn: c.conn })
    } catch (e) { fail(String(e), tries.current > 0 && !/Sign-in failed|host key|revoked|Cancelled/i.test(String(e))) }
  }, [l.session, s?.tmux])
  const fail = (why: string, again: boolean) => { if (again && tries.current < RETRY.length) { const w = RETRY[tries.current++]; setPh({ t: 'ended', why, wait: w }) } else setPh({ t: 'ended', why }) }
  useEffect(() => { void start(); return () => { clearTimeout(good.current); if (held.current && l.session) release(l.session); writers.delete(l.id) } }, [])
  useEffect(() => { if (ph.t !== 'ended' || !ph.wait) return; const t = setTimeout(() => { setEpoch((x) => x + 1); void start() }, ph.wait * 1000); return () => clearTimeout(t) }, [ph])
  const conn = 'conn' in ph ? ph.conn : ''
  const ended = async (why: string, lost: boolean) => { clearTimeout(good.current); if (lost && l.session) { held.current = false; await drop(l.session, conn); fail(why, true) } else { tmux.current = null; setPh({ t: 'ended', why }) } }
  const src = useMemo<Source>(() => ({
    open: async (cols, rows, out) => (id.current = await (l.session ? call<string>('shell_open', { conn, cols, rows, out }) : call<string>('local_open', { shell: l.shell, cols, rows, out }))),
    onExit: (w) => void ended(w.replace(/^lost: /, ''), w.startsWith('lost: ')),
    onInput: (d) => broadcast(d, self),
  }), [conn, epoch, broadcast])
  const self = (d: string) => { if (id.current) void call('term_write', { id: id.current, data: d }).catch(() => {}) }
  useEffect(() => { if (ph.t === 'shell') writers.set(l.id, self) }, [ph.t, epoch])
  if (ph.t === 'shell') return <XTerm key={`${conn}${epoch}`} src={src} prefs={prefs} focused={on} onFocus={onFocus} label={l.title} epoch={epoch} />
  if (ph.t === 'tmux') return <div className="cell" onMouseDown={onFocus}><TmuxView key={conn} conn={ph.conn} name={ph.name} prefs={prefs} active={on} onExit={(w, lost) => void ended(w, lost)} broadcast={(d, f) => { writers.set(l.id, f); broadcast(d, f) }} /></div>
  const changed = ph.t === 'ended' && /saved host key/.test(ph.why)
  return <div className="cell mid" onMouseDown={onFocus}>
    {ph.t === 'connecting' && <p role="status">Connecting to {l.title}…</p>}
    {ph.t === 'choose' && <div className="card"><h2>Keep this session running on {l.title}?</h2><p>{ph.p.version} is on the server. With it, your programs go on if the connection drops or you close the app.</p><div className="col">{ph.p.sessions.map((x) => <button key={x.name} onClick={() => { tmux.current = x.name; setPh({ t: 'tmux', conn: ph.conn, name: x.name }) }}>Open “{x.name}” ({x.windows} {x.windows === 1 ? 'window' : 'windows'}{x.attached ? ', in use elsewhere' : ''})</button>)}{!ph.p.sessions.some((x) => x.name === (s?.tmuxSession || 'outreach')) && <button className="primary" onClick={() => { tmux.current = s?.tmuxSession || 'outreach'; setPh({ t: 'tmux', conn: ph.conn, name: tmux.current }) }}>Start “{s?.tmuxSession || 'outreach'}”</button>}<button onClick={() => setPh({ t: 'shell', conn: ph.conn })}>Plain shell</button></div></div>}
    {ph.t === 'ended' && <div className="card" role="status"><p>{ph.why}</p>{ph.wait ? <p className="muted">Trying again in {ph.wait} s. {tmux.current ? 'Your tmux session is still on the server.' : 'This will be a new shell.'}</p> : null}{changed && <p className="err">This can mean someone is intercepting the connection. Replace the key only if you know the server was reinstalled.</p>}<div className="end">{changed && s && <button className="danger" onClick={async () => { if (await ui.confirm('Replace the saved key?', `${s.host}: the old key is removed and the new one is shown for checking.`, 'Remove old key', true)) { await call('host_forget', { host: s.host, port: s.port }).catch((e) => ui.notify(String(e))); void start() } }}>Replace key…</button>}<button className="primary" onClick={() => { tries.current = 0; setEpoch((x) => x + 1); if (held.current && l.session) { release(l.session); held.current = false } void start() }}>{l.session ? 'Connect again' : 'Start again'}</button><button onClick={close}>Close</button></div></div>}
  </div>
}
function Tunnels({ s, onChange }: { s: Session; onChange(): void }) {
  const [, redraw] = useState(0), [err, setErr] = useState(''), [d, setD] = useState<TunnelDef>({ id: '', kind: 'local', bind: '127.0.0.1', bindPort: 8080, toHost: 'localhost', toPort: 80, autoStart: false })
  const store = (t: TunnelDef[]) => call('session_save', { session: { ...s, tunnels: t } }).then(onChange, (e) => setErr(String(e)))
  const name = (t: TunnelDef) => t.kind === 'dynamic' ? `SOCKS proxy on ${t.bind}:${t.bindPort}` : t.kind === 'local' ? `${t.bind}:${t.bindPort} here → ${t.toHost}:${t.toPort} there` : `${t.bind}:${t.bindPort} there → ${t.toHost}:${t.toPort} here`
  return <section className="files" aria-label="Tunnels"><h2>Tunnels</h2>{err && <p className="err" role="alert">{err}</p>}
    <ul className="rows">{s.tunnels.map((t) => <li key={t.id} className="tun"><span>{name(t)}{running.has(t.id) && <b> on</b>}</span><button onClick={async () => { try { setErr(''); if (running.has(t.id)) await stopTunnel(t.id); else await startTunnel(s.id, t) } catch (e) { setErr(String(e)) } redraw((n) => n + 1) }}>{running.has(t.id) ? 'Stop' : 'Start'}</button><button className="icon" aria-label={`Delete tunnel ${name(t)}`} disabled={running.has(t.id)} onClick={() => void store(s.tunnels.filter((x) => x.id !== t.id))}>×</button></li>)}</ul>
    <form className="grid" onSubmit={(e) => { e.preventDefault(); void store([...s.tunnels, { ...d, id: nid() }]) }}><label>Kind<select value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value as TunnelDef['kind'] })}><option value="local">Reach a port there</option><option value="remote">Offer a port here to the server</option><option value="dynamic">SOCKS proxy</option></select></label><label>Listen address<input value={d.bind} onChange={(e) => setD({ ...d, bind: e.target.value })} /></label><label>Listen port<input type="number" min={1} max={65535} value={d.bindPort} onChange={(e) => setD({ ...d, bindPort: Number(e.target.value) })} /></label>{d.kind !== 'dynamic' && <><label>To host<input value={d.toHost} onChange={(e) => setD({ ...d, toHost: e.target.value })} /></label><label>To port<input type="number" min={1} max={65535} value={d.toPort} onChange={(e) => setD({ ...d, toPort: Number(e.target.value) })} /></label></>}<label className="checks"><input type="checkbox" checked={d.autoStart} onChange={(e) => setD({ ...d, autoStart: e.target.checked })} /> Start when the session opens</label>{!/^(127\.|localhost$|::1$|$)/.test(d.bind) && <p className="err">Other computers will be able to use this port.</p>}<div className="end"><button className="primary">Add tunnel</button></div></form></section>
}
function Settings({ p, save, onClose }: { p: Prefs; save(p: Prefs): void; onClose(): void }) {
  const check = (k: 'pasteWarn' | 'copyOnSelect' | 'screenReader', t: string) => <label><input type="checkbox" checked={p[k]} onChange={(e) => save({ ...p, [k]: e.target.checked })} /> {t}</label>
  return <Modal title="Settings" onClose={onClose}><div className="grid"><label>Look<select value={p.theme} onChange={(e) => save(readPrefs({ ...p, theme: e.target.value }))}><option value="harbor">Harbor (dark)</option><option value="dawn">Dawn (light)</option></select></label><label>Text size<input type="number" min={8} max={40} defaultValue={p.fontSize} onBlur={(e) => save(readPrefs({ ...p, fontSize: Number(e.target.value) }))} /></label><label>Font<input defaultValue={p.font} onBlur={(e) => save({ ...p, font: e.target.value || PREFS.font })} /></label><label>Lines kept<input type="number" min={0} max={200000} defaultValue={p.scrollback} onBlur={(e) => save(readPrefs({ ...p, scrollback: Number(e.target.value) }))} /></label><div className="checks">{check('pasteWarn', 'Ask before pasting several lines')}{check('copyOnSelect', 'Copy when text is selected')}{check('screenReader', 'Screen reader support in terminals (slower)')}</div></div><div className="end"><button onClick={async () => { const o = await ui.prompt('Change master password', 'Current password', '', true); if (!o) return; const n = await ui.prompt('Change master password', 'New password', '', true); if (!n || (await ui.prompt('Change master password', 'New password once more', '', true)) !== n) return ui.notify('Not changed.'); await call('vault_change', { old: o, new: n }).then(() => ui.notify('Changed.'), (e) => ui.notify(String(e))) }}>Change master password</button><button onClick={() => void call('vault_lock').then(() => ui.notify('Saved passwords are locked.'))}>Lock now</button><button className="primary" onClick={onClose}>Done</button></div></Modal>
}
function Import({ onClose }: { onClose(): void }) {
  const [f, setF] = useState<{ sessions: Session[]; skipped: string[] } | null>(null), [err, setErr] = useState('')
  const read = (kind: string) => call<typeof f>('import_read', { kind }).then((x) => { setF(x); setErr('') }, (e) => setErr(String(e)))
  return <Modal title="Import sessions" onClose={onClose}>{!f ? <><p>Passwords are never imported.</p><div className="col"><button onClick={() => void read('openssh')}>OpenSSH (~/.ssh/config)</button><button onClick={() => void read('putty')}>PuTTY (.reg file)…</button><button onClick={() => void read('moba')}>MobaXterm (.mxtsessions file)…</button></div></> : <><p>{f.sessions.length} found.</p><ul className="scroll">{f.sessions.map((s) => <li key={s.id}>{s.name}: {s.user || '(no user)'}@{s.host}:{s.port}</li>)}</ul>{f.skipped.length > 0 && <p className="muted">Not imported: {f.skipped.join('; ')}</p>}</>}{err && <p className="err" role="alert">{err}</p>}<div className="end"><button onClick={onClose}>Cancel</button>{f && <button className="primary" disabled={!f.sessions.length} onClick={async () => { const failed: string[] = []; for (const s of f.sessions) await call('session_save', { session: s }).catch((e) => failed.push(`${s.name}: ${e}`)); if (failed.length) setErr(failed.join('; ')); else onClose() }}>Import</button>}</div></Modal>
}
function Snippets({ list, save, run, onClose }: { list: Snip[]; save(l: Snip[]): void; run(s: Snip): void; onClose(): void }) {
  const [n, setN] = useState(''), [t, setT] = useState('')
  return <Modal title="Snippets" onClose={onClose}><ul className="rows scroll">{list.map((s) => <li key={s.id} className="tun"><span title={s.text}>{s.name}</span><button onClick={() => run(s)}>Type it</button><button className="icon" aria-label={`Delete ${s.name}`} onClick={() => save(list.filter((x) => x !== s))}>×</button></li>)}</ul><form className="col" onSubmit={(e) => { e.preventDefault(); if (n && t) { save([...list, { id: nid(), name: n, text: t }]); setN(''); setT('') } }}><label>Name<input value={n} onChange={(e) => setN(e.target.value)} /></label><label>Text. {'{{name}}'} is asked for. It is typed without pressing Enter unless it ends with a new line.<textarea rows={3} value={t} onChange={(e) => setT(e.target.value)} /></label><div className="end"><button type="button" onClick={onClose}>Close</button><button className="primary">Add</button></div></form></Modal>
}
