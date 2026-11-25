import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { call, drop, hold, release, typeTo, type Ask, type Probe, type Session, type TunnelDef } from '../core/api'
import { leaf, leaves, remove, resize, split, type Tree } from '../core/layout'
import { fillSnippet, matches, parseTarget, RETRY, snippetVars } from '../core/text'
import { About, AskView, BoxView, Modal, ready, SessionForm, type Box } from './Dialogs'
import { restartTunnels, running, startTunnel, stopTunnel } from '../core/tunnels'
import { readTabs, readRules, renew, type SavedTab } from '../core/extra'
import { CommandBar, Keys, Logs, RunMany, Servers, Sync, Tools, Workspaces, type Target } from './Extra'
import { lineOf } from '../core/host'
import { clearHistory, type Assist } from './Assist'
import { Files } from './Files'
import { Hosts, IconBtn, StatusStrip, TopBar, type Tool } from './Workbench'
import { keepFocus, LOOKS, PREFS, readPrefs, showLook, ui, type Prefs } from './state'
import { TmuxView } from './TmuxView'
import { RdpView } from './RdpView'
import { VncView } from './VncView'
import { XTerm, type Source } from './XTerm'

interface Leaf { id: string; session: string | null; shell: string; title: string; production: boolean }
/** What a terminal told about itself: its connection, its id when it is a plain shell, and the folder it is in. */
interface Info { conn: string; term: string | null; cwd: string }
interface Tab { id: string; tree: Tree; at: string }
interface Snip { id: string; name: string; text: string; raw?: boolean }
const nid = () => crypto.randomUUID()
export function App() {
  const [list, setList] = useState<Session[]>([]), [bad, setBad] = useState<string[]>([]), [q, setQ] = useState(''), [tabs, setTabs] = useState<Tab[]>([]), [cur, setCur] = useState(''), [items, setItems] = useState<Record<string, Leaf>>({}), [prefs, setPrefs] = useState<Prefs>(PREFS), [boxes, setBoxes] = useState<Box[]>([]), [asks, setAsks] = useState<Ask[]>([]), [note, setNote] = useState(''), [dlg, setDlg] = useState<'' | 'new' | 'about' | 'settings' | 'import' | 'snips' | 'tools' | 'servers' | 'keys' | 'many' | 'logs' | 'spaces'>(''), [edit, setEdit] = useState<Session | null>(null), [multi, setMulti] = useState(false), [tunnels, setTunnels] = useState(false), [view, setView] = useState<'' | 'files' | 'hosts'>(''), [infos, setInfos] = useState<Record<string, Info>>({}), [shells, setShells] = useState<[string, string][]>([]), [snips, setSnips] = useState<Snip[]>([])
  const [cmdBar, setCmdBar] = useState(false), [rec, setRec] = useState<string | null>(null), [last, setLast] = useState<SavedTab[]>([])
  const recRef = useRef<string | null>(null); recRef.current = rec
  const listRef = useRef(list), loaded = useRef(false); listRef.current = list
  const writers = useRef(new Map<string, (d: string) => void>()), multiRef = useRef(false), seen = useRef(items); multiRef.current = multi; seen.current = items
  useLayoutEffect(() => { showLook(prefs.theme) }, [prefs.theme])
  const push = (b: Box) => setBoxes((l) => [...l, b]), pop = (b: Box) => setBoxes((l) => l.filter((x) => x !== b))
  useEffect(() => {
    ui.confirm = (title, detail, ok, danger) => new Promise((r) => { const b: Box = { t: 'confirm', title, detail, ok, danger, done: (v) => { pop(b); r(v) } }; push(b) })
    ui.prompt = (title, label, value = '', hidden) => new Promise((r) => { const b: Box = { t: 'prompt', title, label, value, hidden, done: (v) => { pop(b); r(v) } }; push(b) })
    ui.notify = (m) => { setNote(m); setTimeout(() => setNote((x) => (x === m ? '' : x)), 6000) }
    const win = getCurrentWebviewWindow(), main = win.label === 'main'
    const off = win.listen<Ask>('ask', (e) => setAsks((l) => [...l, e.payload])), off2 = win.listen<string>('launch', (e) => void launch(e.payload))
    void (async () => {
      if (main) await call('sync_run').catch((e) => ui.notify(String(e)))
      await reload()
      const p = readPrefs(await call<unknown>('doc_get', { name: 'prefs' }).catch(() => null)); setPrefs(p)
      const want = new URLSearchParams(location.search).get('open')
      if (want) { const s = listRef.current.find((x) => x.id === want); if (s) void openSession(s); else openLocal() }
      if (main) {
        const l = readTabs(await call<unknown>('doc_get', { name: 'last' }).catch(() => null)); const a = await call<string | null>('launch').catch(() => null)
        if (a) void launch(a); else if (p.reopen && l.length) openTabs(l); else setLast(l)
        loaded.current = true
      }
    })(); void call<[string, string][]>('local_shells').then(setShells).catch(() => {}); void call<Snip[] | null>('doc_get', { name: 'snippets' }).then((v) => setSnips(Array.isArray(v) ? v : [])).catch(() => {})
    return () => { void off.then((f) => f()); void off2.then((f) => f()) }
  }, [])
  const reload = () => call<{ sessions: Session[]; unreadable: string[] }>('sessions').then((r) => { listRef.current = r.sessions; setList(r.sessions); setBad(r.unreadable) }, (e) => ui.notify(String(e)))
  const save = (p: Prefs) => { setPrefs(p); void call('doc_set', { name: 'prefs', value: p }).catch((e) => ui.notify(String(e))) }
  const add = (l: Leaf) => { const t: Tab = { id: nid(), tree: leaf(l.id), at: l.id }; setItems((i) => ({ ...i, [l.id]: l })); setTabs((x) => [...x, t]); setCur(t.id) }
  const info = useCallback((id: string, p: Partial<Info> | null) => setInfos((i) => { if (p) return { ...i, [id]: { ...(i[id] ?? { conn: '', term: null, cwd: '' }), ...p } }; const { [id]: _, ...rest } = i; return rest }), [])
  const openSession = async (s: Session) => { setView(''); setQ(''); if ((s.passwordId || s.passphraseId) && !(await ready())) return; add({ id: nid(), session: s.id, shell: '', title: s.name, production: s.production }) }
  const openLocal = (shell = '', title = 'Local shell') => add({ id: nid(), session: null, shell, title, production: false })
  // Read at the moment a key is pressed, so nothing stale is used. Off while typing to several or recording.
  const now = useRef({ prefs, infos, items, multi, rec, snips }); now.current = { prefs, infos, items, multi, rec, snips }
  const assists = useRef(new Map<string, Assist>())
  const assistFor = (id: string) => { const m = assists.current; let a = m.get(id); if (!a) m.set(id, a = { host: () => { const n = now.current, l = n.items[id], i = n.infos[id]; if (!l || !n.prefs.suggest || n.multi || n.rec !== null) return null; const s = listRef.current.find((x) => x.id === l.session); if (l.session ? s?.kind !== 'ssh' || !i?.conn : false) return null; const key = l.session ?? 'local'; return { id: key, on: !n.prefs.suggestOff.split(',').includes(key) && (!l.production || n.prefs.suggestProd), conn: i?.conn ?? '', cwd: i?.cwd ?? '' } }, snippets: () => now.current.snips, off: (k) => { const p = now.current.prefs; save({ ...p, suggestOff: [...new Set([...p.suggestOff.split(',').filter(Boolean), k])].join(',') }); ui.notify('Suggestions are off for this host. Settings turns them on again.') } }); return a }
  const openTabs = (l: SavedTab[]) => {
    const fresh = l.map((t) => renew(t, nid)).map((t) => ({ ...t, id: nid() }))
    // A session deleted meanwhile becomes a note in its place, not a broken tab.
    const it: Record<string, Leaf> = {}
    for (const t of fresh) for (const [id, i] of Object.entries(t.items)) { const s = i.session ? listRef.current.find((x) => x.id === i.session) : undefined; it[id] = { id, session: i.session, shell: i.shell, title: s?.name ?? i.title, production: s?.production ?? false } }
    setItems((x) => ({ ...x, ...it })); setTabs((x) => [...x, ...fresh.map(({ id, tree, at }) => ({ id, tree, at }))]); if (fresh[0]) setCur(fresh[0].id); setLast([])
  }
  const saved = (): SavedTab[] => tabs.map((t) => ({ tree: t.tree, at: t.at, items: Object.fromEntries(leaves(t.tree).map((id) => [id, { session: items[id]?.session ?? null, shell: items[id]?.shell ?? '', title: items[id]?.title ?? '' }])) }))
  useEffect(() => { if (!loaded.current || !tabs.length) return; const t = setTimeout(() => void call('doc_set', { name: 'last', value: saved() }).catch(() => {}), 1000); return () => clearTimeout(t) }, [tabs, items])
  useEffect(() => {
    if (!prefs.idleLock) return
    let t: ReturnType<typeof setTimeout>
    const f = () => { clearTimeout(t); t = setTimeout(() => void call('vault_lock').catch(() => {}), prefs.idleLock * 60000) }
    f(); for (const e of ['keydown', 'pointerdown', 'wheel']) addEventListener(e, f, true)
    return () => { clearTimeout(t); for (const e of ['keydown', 'pointerdown', 'wheel']) removeEventListener(e, f, true) }
  }, [prefs.idleLock])
  const launch = async (a: string) => { const s = listRef.current.find((x) => x.name === a); if (s) return openSession(s); const t = parseTarget(a); if (t && await ui.confirm('Connect?', `${t.user}@${t.host}:${t.port}`, 'Connect')) void quick(a) }
  const targets = (): Target[] => tabs.flatMap((t) => leaves(t.tree)).flatMap((id) => { const l = items[id], w = writers.current.get(id), s = list.find((x) => x.id === l?.session); return l && w ? [{ id, title: l.title, production: l.production, tags: s?.tags ?? [], folder: s?.folder ?? '', write: w }] : [] })
  const tab = tabs.find((t) => t.id === cur), focus = tab ? items[tab.at] : undefined
  const cur1 = list.find((x) => x.id === focus?.session), focusSsh = cur1?.kind === 'ssh', here = focus ? infos[focus.id] : undefined
  const [filed, setFiled] = useState<string[]>([]), canFiles = focusSsh && (!!here?.conn || filed.includes(focus!.session!)), showFiles = view !== 'hosts' && !q && (canFiles || view === 'files')
  // A host's file panel stays, out of sight, while a terminal of it is open: transfers and unsaved text survive a reconnect.
  const opened = new Set(Object.values(items).flatMap((x) => x.session ?? [])), want = prefs.side && showFiles && canFiles ? focus!.session! : ''
  useEffect(() => { if (want) setFiled((l) => (l.includes(want) ? l : [...l, want])) }, [want])
  useEffect(() => setFiled((l) => (l.every((x) => opened.has(x)) ? l : l.filter((x) => opened.has(x)))), [items])
  const linkOf = (sid: string) => (focus?.session === sid && here?.conn) || Object.entries(infos).find(([id, x]) => x.conn && items[id]?.session === sid)?.[1].conn || ''
  const typeHere = (t: string) => { const w = focus && writers.current.get(focus.id); if (w) { w(t); document.querySelector<HTMLElement>('.page:not(.hidden) .xt.on textarea')?.focus() } else ui.notify('Open a terminal first.') }
  const record = async () => { if (rec !== null) return; if (await ui.confirm('Record what you type?', 'Everything you type in terminals is kept until you stop, passwords too. Do not type secrets while recording.', 'Record')) setRec('') }
  const doSplit = (dir: 'row' | 'col') => { if (!tab || !focus) return; const l = { ...focus, id: nid() }; setItems((i) => ({ ...i, [l.id]: l })); setTabs((x) => x.map((t) => (t.id === tab.id ? { ...t, tree: split(t.tree, t.at, l.id, dir), at: l.id } : t))) }
  const closeLeaf = useCallback((id: string) => {
    setTabs((x) => x.flatMap((t) => { if (!leaves(t.tree).includes(id)) return [t]; const n = remove(t.tree, id); return n ? [{ ...t, tree: n, at: leaves(n).includes(t.at) ? t.at : leaves(n)[0] }] : [] }))
    setItems((i) => { const { [id]: _, ...r } = i; return r }); writers.current.delete(id); assists.current.delete(id)
  }, [])
  useEffect(() => { if (tabs.length && !tabs.some((t) => t.id === cur)) setCur(tabs[tabs.length - 1].id) }, [tabs, cur])
  /** Typing goes to this terminal, or to every terminal in the tab when "type to all" is on. */
  const broadcast = useCallback((tree: Tree, d: string, self: (d: string) => void) => { if (recRef.current !== null) setRec((r) => (r === null ? r : (r + d).slice(0, 20000))); if (!multiRef.current) return self(d); for (const id of leaves(tree)) writers.current.get(id)?.(d) }, [])
  const toggleMulti = async () => {
    if (multi || !tab) return setMulti(false)
    const l = leaves(tab.tree).map((i) => items[i]), prod = l.filter((x) => x.production)
    if (prod.length && !(await ui.confirm('Type to production servers?', `Everything you type goes to:\n${l.map((x) => (x.production ? `${x.title} (production)` : x.title)).join('\n')}`, 'Type to all', true))) return
    setMulti(true)
  }
  // Any change of tab or of the terminals in it ends "type to all": the list you agreed to has changed.
  const members = tab ? leaves(tab.tree).join() : ''
  useEffect(() => setMulti(false), [cur, members])
  const quick = async (typed = q) => { const t = parseTarget(typed); if (!t) return; const old = listRef.current.find((s) => s.kind === 'ssh' && s.host === t.host && s.user === t.user && s.port === t.port); try { const s = old ?? (await call<Session>('session_save', { session: { ...t, id: '', kind: 'ssh', name: `${t.user}@${t.host}` } })); await reload(); setQ(''); void openSession(s) } catch (e) { ui.notify(String(e)) } }
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => { if (!(e.ctrlKey && e.shiftKey) && !e.metaKey) return; const k = e.key.toLowerCase(); const f = ({ t: () => openLocal(), d: () => doSplit('row'), e: () => doSplit('col'), w: () => focus && closeLeaf(focus.id), b: () => save({ ...prefs, side: !prefs.side }) } as Record<string, () => void>)[k]; if (f) { e.preventDefault(); e.stopPropagation(); f() } }
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); addEventListener('keydown', f, true); return () => removeEventListener('keydown', f, true) }, [])
  const shown = list.filter((s) => matches(q, s))
  const draw = (t: Tab, n: Tree, path: number[] = []): React.ReactNode => n.t === 'leaf'
    ? items[n.id] && <Cell key={n.id} l={items[n.id]} s={list.find((s) => s.id === items[n.id].session)} prefs={prefs} on={t.id === cur && t.at === n.id} onFocus={() => setTabs((x) => (t.at === n.id ? x : x.map((y) => (y.id === t.id ? { ...y, at: n.id } : y))))} close={() => closeLeaf(n.id)} writers={writers.current} info={info} assist={assistFor(n.id)} broadcast={(d, self) => broadcast(t.tree, d, self)} />
    : <div key={path.join('.') || 'root'} className={`sp ${n.t}`}>{n.kids.map((k, i) => <div key={leaves(k)[0]} className="spKid" style={{ flexGrow: n.share[i] * 1000 }}>{draw(t, k, [...path, i])}{i + 1 < n.kids.length && <Divider dir={n.t} on={(d) => setTabs((x) => x.map((y) => (y.id === t.id ? { ...y, tree: resize(y.tree, path, i, d) } : y)))} />}</div>)}</div>
  return (
    <div className="app">
      <TopBar q={q} setQ={(v) => { setQ(v); if (v && !prefs.side) save({ ...prefs, side: true }) }} submit={() => { if (parseTarget(q)) void quick(); else if (q && shown[0]) void openSession(shown[0]) }} settings={() => setDlg('settings')}
        tools={([{ name: 'New session', icon: 'plus', go: () => setDlg('new') }, { name: 'Files', icon: 'files', off: !focusSsh, on: prefs.side && showFiles, go: () => { if (prefs.side && showFiles) return save({ ...prefs, side: false }); setView('files'); setQ(''); if (!prefs.side) save({ ...prefs, side: true }) } }, { name: 'Run on many', icon: 'many', go: () => setDlg('many') }, { name: 'Tunnels', icon: 'tunnel', off: !focusSsh, on: tunnels && focusSsh, go: () => setTunnels(!tunnels) }, { name: 'Snippets', icon: 'snip', go: () => setDlg('snips') }, { name: 'Keys', icon: 'key', go: () => setDlg('keys') }, { name: 'Workspaces', icon: 'spaces', go: () => setDlg('spaces') }, { name: 'Logs', icon: 'log', go: () => setDlg('logs') }, { name: 'Tools', icon: 'tools', go: () => setDlg('tools') }] as Tool[])}
        more={[['Command bar', () => setCmdBar(true)], ['Record typing', () => void record()], ['Share a folder', () => setDlg('servers')], ['Import', () => setDlg('import')], ['About', () => setDlg('about')]]} />
      <div className="body">
      <aside className={prefs.side ? 'side card' : 'side card gone'} aria-label="Files and hosts">
        <div className="seg" role="group" aria-label="Side panel" onMouseDown={keepFocus}><button aria-pressed={showFiles} className={showFiles ? 'on' : ''} onClick={() => { setView('files'); setQ('') }}>Files</button><button aria-pressed={!showFiles} className={showFiles ? '' : 'on'} onClick={() => setView('hosts')}>Hosts</button></div>
        {!showFiles && <Hosts shown={shown} all={list} bad={bad} openIds={opened} current={focus?.session} shells={shells} local={openLocal} acts={{ open: (s) => void openSession(s), window: (s) => void call('window_open', { open: s.id }).catch((e) => ui.notify(String(e))), edit: setEdit, remove: async (s) => { if (await ui.confirm(`Delete ${s.name}?`, 'The saved session and its saved passwords are removed from this computer.', 'Delete', true)) { await call('session_delete', { id: s.id }).catch((e) => ui.notify(String(e))); void reload() } } }} />}
        {filed.map((sid) => { const x = list.find((y) => y.id === sid), mine = sid === want; return x && <div key={sid} className={mine ? 'fwrap' : 'fwrap gone'}><Files session={sid} label={x.name} color={lineOf(x)} cwd={mine ? here?.cwd ?? '' : ''} follow={prefs.follow} setFollow={(v) => save({ ...prefs, follow: v })} hidden={prefs.hidden} setHidden={(v) => save({ ...prefs, hidden: v })} type={typeHere} link={linkOf(sid)} /></div> })}
        {showFiles && !canFiles && <p className="muted pad">{!focus ? 'Open a host and its files show here.' : focusSsh ? 'Files show here once you are connected.' : 'Files show here for SSH sessions.'}</p>}
      </aside>
      <main className="card">
        <div className="tabs" onMouseDown={keepFocus}><IconBtn n="side" label={prefs.side ? 'Hide side panel' : 'Show side panel'} aria-pressed={prefs.side} onClick={() => save({ ...prefs, side: !prefs.side })} /><div role="tablist" aria-label="Terminals" className="tabList">{tabs.map((t) => { const s = list.find((x) => x.id === items[t.at]?.session); return <span key={t.id} className={t.id === cur ? 'tab on' : 'tab'}><button role="tab" aria-selected={t.id === cur} onClick={() => setCur(t.id)}><span aria-hidden className="dot" style={{ background: lineOf(s) }} />{items[t.at]?.title ?? 'Terminal'}{s?.production && <span className="tag">production</span>}</button><button className="icon" aria-label={`Close ${items[t.at]?.title ?? 'tab'}`} onClick={() => leaves(t.tree).forEach(closeLeaf)}>×</button></span> })}</div>
          <IconBtn n="plus" label="New local shell" onClick={() => openLocal()} /><span className="grow" />
          {tab && <><button className="flat" onClick={() => doSplit('row')}>Split right</button><button className="flat" onClick={() => doSplit('col')}>Split down</button><button aria-pressed={multi} className={multi ? 'flat warn' : 'flat'} onClick={() => void toggleMulti()}>Type to all</button></>}</div>
        {rec !== null && <p className="multi" role="status">Recording what you type ({rec.length}) <button onClick={async () => { const text = rec; setRec(null); if (!text) return; const name = await ui.prompt('Keep this recording', 'Name'); if (name) { const l = [...snips, { id: nid(), name, text, raw: true }]; setSnips(l); void call('doc_set', { name: 'snippets', value: l }).catch((e) => ui.notify(String(e))) } }}>Stop</button></p>}
        {multi && tab && <p className="multi" role="status">Typing to {leaves(tab.tree).length} terminals: {leaves(tab.tree).map((i) => items[i]?.title).join(', ')}</p>}
        <div className="work" style={{ borderTopColor: focus ? lineOf(cur1) : 'var(--outline)' }}><div className="stage">{tabs.map((t) => <div key={t.id} className={t.id === cur ? 'page' : 'page hidden'}>{draw(t, t.tree)}</div>)}{!tabs.length && <div className="empty"><h1>Where to?</h1><p>Type <span className="mono">user@host</span> at the top, pick a host on the left, or open a shell on this computer.</p>{last.length > 0 && <p><button onClick={() => openTabs(last)}>Reopen last time’s tabs ({last.length})</button></p>}</div>}</div>
          {tunnels && focusSsh && focus?.session && <Tunnels key={focus.session} s={cur1!} onChange={reload} />}</div>
        {cmdBar && <CommandBar targets={targets} onClose={() => setCmdBar(false)} />}
      </main>
      </div>
      <StatusStrip label={focus ? cur1?.name ?? focus.title : 'Linehouse'} color={focus ? lineOf(cur1) : 'var(--muted)'} conn={here?.conn ?? ''} term={here?.term ?? null} show={prefs.status} follow={prefs.follow && prefs.side && showFiles} onCwd={(p) => focus && info(focus.id, { cwd: p })} />
      {note && <div className="toast" role="status">{note}</div>}
      {(dlg === 'new' || edit) && <SessionForm start={edit} all={list} onClose={() => { setDlg(''); setEdit(null); void reload() }} onSaved={() => { setDlg(''); setEdit(null); void reload() }} />}
      {dlg === 'about' && <About onClose={() => setDlg('')} />}
      {dlg === 'settings' && <Settings p={prefs} save={save} reload={() => void reload()} onClose={() => setDlg('')} />}
      {dlg === 'import' && <Import onClose={() => { setDlg(''); void reload() }} />}
      {dlg === 'tools' && <Tools onClose={() => setDlg('')} />}{dlg === 'servers' && <Servers onClose={() => setDlg('')} />}{dlg === 'keys' && <Keys list={list} onClose={() => setDlg('')} />}{dlg === 'many' && <RunMany list={list} onClose={() => setDlg('')} />}{dlg === 'logs' && <Logs onClose={() => setDlg('')} />}{dlg === 'spaces' && <Workspaces current={saved} open={(w) => openTabs(w.tabs)} onClose={() => setDlg('')} />}
      {dlg === 'snips' && <Snippets list={snips} save={(l) => { setSnips(l); void call('doc_set', { name: 'snippets', value: l }).catch((e) => ui.notify(String(e))) }} onClose={() => setDlg('')} run={async (s) => { if (s.raw) { if (!focus || !tab) return ui.notify('Open a terminal first.'); setDlg(''); const w = writers.current.get(focus.id); if (w && (!focus.production || await ui.confirm('Replay on a production server?', focus.title, 'Replay', true))) broadcast(tab.tree, s.text, w); return } const v: Record<string, string> = {}; for (const k of snippetVars(s.text)) { const x = await ui.prompt(s.name, k); if (x === null) return; v[k] = x } if (!focus || !tab) return ui.notify('Open a terminal first.'); setDlg(''); const w = writers.current.get(focus.id); if (w) broadcast(tab.tree, fillSnippet(s.text, v).replace(/\n/g, '\r'), w) }} />}
      {asks[0] && <AskView key={asks[0].id} a={asks[0]} done={() => setAsks((l) => l.slice(1))} />}
      {boxes.length > 0 && <BoxView key={boxes.length} b={boxes[boxes.length - 1]} />}
    </div>
  )
}
function Divider({ dir, on }: { dir: 'row' | 'col'; on(d: number): void }) {
  const last = useRef<number | null>(null)
  return <div className={`div ${dir}`} role="separator" tabIndex={0} aria-label="Resize" aria-orientation={dir === 'row' ? 'vertical' : 'horizontal'} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); last.current = dir === 'row' ? e.clientX : e.clientY }} onPointerMove={(e) => { if (last.current === null) return; const p = dir === 'row' ? e.clientX : e.clientY, box = e.currentTarget.parentElement!.parentElement!, n = dir === 'row' ? box.clientWidth : box.clientHeight; on((p - last.current) / n); last.current = p }} onPointerUp={() => (last.current = null)} onPointerCancel={() => (last.current = null)} onKeyDown={(e) => { const d = { ArrowLeft: -0.03, ArrowUp: -0.03, ArrowRight: 0.03, ArrowDown: 0.03 }[e.key]; if (d) { e.preventDefault(); on(d) } }} />
}
type Phase = { t: 'connecting' } | { t: 'choose'; conn: string; p: Probe } | { t: 'shell'; conn: string } | { t: 'vnc' } | { t: 'tmux'; conn: string; name: string } | { t: 'ended'; why: string; wait?: number }
/** One terminal: connects, asks about tmux, reconnects. */
function Cell({ l, s, prefs, on, onFocus, close, writers, broadcast, info, assist }: { l: Leaf; s?: Session; prefs: Prefs; on: boolean; onFocus(): void; close(): void; writers: Map<string, (d: string) => void>; broadcast(d: string, self: (d: string) => void): void; info(id: string, p: Partial<Info> | null): void; assist: Assist }) {
  const [ph, setPh] = useState<Phase>({ t: 'connecting' }), [epoch, setEpoch] = useState(0)
  const tries = useRef(0), held = useRef(''), gone = useRef(false), tmux = useRef<string | null>(null), plain = useRef(false), early = useRef(''), good = useRef<ReturnType<typeof setTimeout>>(), id = useRef<string>()
  const start = useCallback(async () => {
    if (!l.session) return setPh({ t: 'shell', conn: '' })
    if (!s) return setPh({ t: 'ended', why: 'This session was deleted.' })
    if (s.kind === 'vnc' || s.kind === 'rdp') return setPh({ t: 'vnc' })
    if (s.kind !== 'ssh') return setPh({ t: 'shell', conn: 'net' })
    setPh({ t: 'connecting' })
    try {
      const c = await hold(l.session)
      if (gone.current) return release(l.session, c.conn) // closed while connecting
      held.current = c.conn
      good.current = setTimeout(() => (tries.current = 0), 30000)
      if (tries.current && s) void restartTunnels(s.id, s.tunnels).then((b) => b.length && ui.notify(`Tunnels not restored: ${b.join('; ')}`))
      else if (s) for (const t of s.tunnels) if (t.autoStart) void startTunnel(s.id, t).catch((e) => ui.notify(String(e)))
      if (tmux.current) return setPh({ t: 'tmux', conn: c.conn, name: tmux.current })
      if (plain.current) return setPh({ t: 'shell', conn: c.conn })
      if (c.tmux?.native && s?.tmux === 'always') { tmux.current = s.tmuxSession || 'linehouse'; return setPh({ t: 'tmux', conn: c.conn, name: tmux.current }) }
      setPh(c.tmux?.native && s?.tmux === 'auto' ? { t: 'choose', conn: c.conn, p: c.tmux } : { t: 'shell', conn: c.conn })
    } catch (e) { fail(String(e), tries.current > 0 && !/Sign-in failed|host key|revoked|Cancelled/i.test(String(e))) }
  }, [l.session, s?.tmux])
  const fail = (why: string, again: boolean) => { if (again && tries.current < RETRY.length) { const w = RETRY[tries.current++]; setPh({ t: 'ended', why, wait: w }) } else setPh({ t: 'ended', why }) }
  useEffect(() => { gone.current = false; void start(); return () => { gone.current = true; clearTimeout(good.current); if (held.current && l.session) release(l.session, held.current); held.current = ''; writers.delete(l.id) } }, [])
  useEffect(() => { if (ph.t !== 'ended' || !ph.wait) return; const t = setTimeout(() => { setEpoch((x) => x + 1); void start() }, ph.wait * 1000); return () => clearTimeout(t) }, [ph])
  const conn = 'conn' in ph ? ph.conn : ''
  const live = s?.kind === 'ssh' && (ph.t === 'shell' || ph.t === 'tmux') ? conn : '', isLive = useRef(''); isLive.current = live
  useEffect(() => { if (ph.t !== 'shell') { id.current = undefined; early.current = '' } info(l.id, { conn: live, term: null, cwd: '' }) }, [live, ph.t, epoch])
  useEffect(() => () => info(l.id, null), [])
  const ended = async (why: string, lost: boolean) => { clearTimeout(good.current); if (lost && l.session && s?.kind === 'ssh') { held.current = ''; await drop(l.session, conn); fail(why, true) } else { tmux.current = null; setPh({ t: 'ended', why }) } }
  const cast = useRef(broadcast); cast.current = broadcast
  const src = useMemo<Source>(() => ({
    open: async (cols, rows, out) => { const t = await (l.session ? call<string>(conn === 'net' ? 'net_open' : 'shell_open', conn === 'net' ? { session: l.session, cols, rows, out } : { conn, cols, rows, out }) : call<string>('local_open', { shell: l.shell, cols, rows, out })); id.current = t; if (early.current) { typeTo(t, early.current); early.current = '' } if (isLive.current) info(l.id, { term: t }); return t },
    onExit: (w) => void ended(w.replace(/^lost: /, ''), w.startsWith('lost: ')),
    onInput: (d) => cast.current(d, self),
  }), [conn, epoch])
  // Keys typed while the shell is still opening wait for it.
  const self = (d: string) => { if (id.current) typeTo(id.current, d); else early.current = (early.current + d).slice(0, 4096) }
  useEffect(() => { if (ph.t === 'shell') writers.set(l.id, self) }, [ph.t, epoch])
  if (ph.t === 'shell') return <XTerm key={`${conn}${epoch}`} src={src} prefs={prefs} focused={on} onFocus={onFocus} label={l.title} epoch={epoch} assist={assist} />
  if (ph.t === 'vnc' && s?.kind === 'rdp') return <RdpView session={l.session!} viewOnly={s.viewOnly} label={l.title} on={on} onFocus={onFocus} onExit={(w) => setPh({ t: 'ended', why: w })} />
  if (ph.t === 'vnc') return <VncView session={l.session!} viewOnly={s?.viewOnly ?? false} label={l.title} on={on} onFocus={onFocus} onExit={(w) => setPh({ t: 'ended', why: w })} />
  if (ph.t === 'tmux') return <div className="cell" onMouseDown={onFocus}><TmuxView key={conn} conn={ph.conn} name={ph.name} prefs={prefs} active={on} onExit={(w, lost) => void ended(w, lost)} onCwd={(p) => info(l.id, { cwd: p })} onWriter={(f) => writers.set(l.id, f)} assist={assist} broadcast={(d, f) => { writers.set(l.id, f); broadcast(d, f) }} /></div>
  const changed = ph.t === 'ended' && /saved host key/.test(ph.why)
  return <div className="cell mid" onMouseDown={onFocus}>
    {ph.t === 'connecting' && <p role="status">Connecting to {l.title}…</p>}
    {ph.t === 'choose' && <div className="card"><h2>Keep this session running on {l.title}?</h2><p>{ph.p.version} is on the server. With it, your programs go on if the connection drops or you close the app.</p><div className="col">{ph.p.sessions.map((x) => <button key={x.name} onClick={() => { tmux.current = x.name; setPh({ t: 'tmux', conn: ph.conn, name: x.name }) }}>Open “{x.name}” ({x.windows} {x.windows === 1 ? 'window' : 'windows'}{x.attached ? ', in use elsewhere' : ''})</button>)}{!ph.p.sessions.some((x) => x.name === (s?.tmuxSession || 'linehouse')) && <button className="primary" onClick={() => { tmux.current = s?.tmuxSession || 'linehouse'; setPh({ t: 'tmux', conn: ph.conn, name: tmux.current }) }}>Start “{s?.tmuxSession || 'linehouse'}”</button>}<button onClick={() => { plain.current = true; setPh({ t: 'shell', conn: ph.conn }) }}>Plain shell</button></div></div>}
    {ph.t === 'ended' && <div className="card" role="status"><p>{ph.why}</p>{ph.wait ? <p className="muted">Trying again in {ph.wait} s. {tmux.current ? 'Your tmux session is still on the server.' : 'This will be a new shell.'}</p> : null}{changed && <p className="err">This can mean someone is intercepting the connection. Replace the key only if you know the server was reinstalled.</p>}<div className="end">{changed && s && <button className="danger" onClick={async () => { if (await ui.confirm('Replace the saved key?', `${s.host}: the old key is removed and the new one is shown for checking.`, 'Remove old key', true)) { await call('host_forget', { host: s.host, port: s.port }).catch((e) => ui.notify(String(e))); void start() } }}>Replace key…</button>}<button className="primary" onClick={() => { tries.current = 0; setEpoch((x) => x + 1); if (held.current && l.session) { release(l.session, held.current); held.current = '' } void start() }}>{l.session ? 'Connect again' : 'Start again'}</button><button onClick={close}>Close</button></div></div>}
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
function Settings({ p, save, onClose, reload }: { p: Prefs; save(p: Prefs): void; onClose(): void; reload(): void }) {
  const badRules = readRules(p.highlights).bad
  const check = (k: 'pasteWarn' | 'copyOnSelect' | 'screenReader' | 'rightClickPaste' | 'reopen' | 'side' | 'status' | 'suggest' | 'suggestProd', t: string) => <label><input type="checkbox" checked={p[k]} onChange={(e) => save({ ...p, [k]: e.target.checked })} /> {t}</label>
  return <Modal title="Settings" onClose={onClose} wide><div className="grid"><label>Look<select value={p.theme} onChange={(e) => save(readPrefs({ ...p, theme: e.target.value }))}>{Object.entries(LOOKS).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label><label>Text size<input type="number" min={8} max={40} defaultValue={p.fontSize} onBlur={(e) => save(readPrefs({ ...p, fontSize: Number(e.target.value) }))} /></label><label>Font<input defaultValue={p.font} onBlur={(e) => save({ ...p, font: e.target.value || PREFS.font })} /></label><label>Lines kept<input type="number" min={0} max={200000} defaultValue={p.scrollback} onBlur={(e) => save(readPrefs({ ...p, scrollback: Number(e.target.value) }))} /></label><label>Lock saved passwords after (minutes, 0 = never)<input type="number" min={0} max={1440} defaultValue={p.idleLock} onBlur={(e) => save(readPrefs({ ...p, idleLock: Number(e.target.value) }))} /></label><label>Colour words in new terminals (one per line: error = #ff8080)<textarea rows={3} defaultValue={p.highlights} spellCheck={false} onBlur={(e) => save({ ...p, highlights: e.target.value })} />{badRules.length > 0 && <span className="err">Not understood: {badRules.join('; ')}</span>}</label><div className="checks">{check('pasteWarn', 'Ask before pasting several lines')}{check('copyOnSelect', 'Copy when text is selected')}{check('rightClickPaste', 'Right click copies the selection or pastes')}{check('reopen', 'Open last time’s tabs at start')}{check('side', 'Show files and hosts on the left (Ctrl+Shift+B)')}{check('status', 'Show server status along the bottom')}{check('suggest', 'Suggest commands while I type (kept on this computer, never for passwords)')}{check('suggestProd', 'Suggest on production hosts too')}<div className="bar">{p.suggestOff && <button type="button" onClick={() => save({ ...p, suggestOff: '' })}>Suggest again on every host</button>}<button type="button" onClick={async () => { if (await ui.confirm('Forget remembered commands?', 'Suggestions start again from nothing. The history on your servers is not touched.', 'Forget', true)) await clearHistory().then(() => ui.notify('Forgotten.'), (e) => ui.notify(String(e))) }}>Forget remembered commands</button></div>{check('screenReader', 'Screen reader support in terminals (slower)')}</div></div><Sync onDone={reload} /><div className="end"><button onClick={async () => { const o = await ui.prompt('Change master password', 'Current password', '', true); if (!o) return; const n = await ui.prompt('Change master password', 'New password', '', true); if (!n || (await ui.prompt('Change master password', 'New password once more', '', true)) !== n) return ui.notify('Not changed.'); await call('vault_change', { old: o, new: n }).then(() => ui.notify('Changed.'), (e) => ui.notify(String(e))) }}>Change master password</button><button onClick={() => void call('vault_lock').then(() => ui.notify('Saved passwords are locked.'))}>Lock now</button><button className="primary" onClick={onClose}>Done</button></div></Modal>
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
