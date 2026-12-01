import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { call, drop, hold, release, typeTo, connectedCount, type Ask, type Connected, type Probe, type Session } from '../core/api'
import { leaf, leaves, remove, resize, split, type Tree } from '../core/layout'
import { parseTarget, RETRY } from '../core/text'
import { About, AskView, BoxView, PasteView, ready, type Box, type PasteAsk, type StepAt } from './Dialogs'
import { restartTunnels, running, startTunnel, stopTunnel, watchers } from '../core/tunnels'
import { effective, idle, type Groups } from '../core/groups'
import { search, type Row } from '../core/find'
import { GroupPage, Home, pageKey, SessionPage, addr, type Page } from './Home'
import { ImportPage, Settings, SyncPage, type Report } from './Setup'
import { Editor, SnippetDrawer, TunnelsPage, TwoFiles, type Doc, type Snip } from './Work'
import { readTabs, readWorkspaces, renew, type SavedTab, type Workspace } from '../core/extra'
import { CommandBar, Keys, Logs, manyWish, RunMany, serverEnded, Tools, Workspaces, type Target } from './Extra'
import { lineOf } from '../core/host'
import { type Assist } from './Assist'
import { Files } from './Files'
import { Hosts, IconBtn, StatusStrip, TopBar, type Tool } from './Workbench'
import { keepFocus, PREFS, readPrefs, showLook, ui, type Prefs } from './state'
import { TmuxView } from './TmuxView'
import { RdpView } from './RdpView'
import { VncView } from './VncView'
import { XTerm, type Source } from './XTerm'

interface Leaf { id: string; session: string | null; shell: string; title: string; production: boolean }
/** What a terminal told about itself: its connection, its id when it is a plain shell, and the folder it is in. */
interface Info { conn: string; term: string | null; cwd: string }
interface Tab { id: string; tree: Tree; at: string }
type Kept = { name: string; windows: number }[]
/** What ran on the servers when they were last connected; only a hint. */
const readKept = (v: unknown): Record<string, Kept> => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).map(([k, l]) => [k, Array.isArray(l) ? l.filter((x) => x && typeof x.name === 'string' && typeof x.windows === 'number') : []]))
const nid = () => crypto.randomUUID()
export function App() {
  const [raw, setRaw] = useState<Session[]>([]), [groups, setGroups] = useState<Groups>({}), [bad, setBad] = useState<string[]>([]), [pages, setPages] = useState<Page[]>([]), [docs, setDocs] = useState<Record<string, { doc: Doc; session: string }>>({}), dirtyDocs = useRef(new Set<string>()), [steps, setSteps] = useState<StepAt[]>([]), [paste, setPaste] = useState<{ p: PasteAsk; done(t: string | null): void } | null>(null), [spaces, setSpaces] = useState<Workspace[]>([]), [report, setReport] = useState<Report | null>(null), [kept, setKept] = useState<Record<string, Kept>>({}), [wish, setWish] = useState(0), [, redraw] = useState(0), [tabs, setTabs] = useState<Tab[]>([]), [cur, setCur] = useState('home'), [items, setItems] = useState<Record<string, Leaf>>({}), [prefs, setPrefs] = useState<Prefs>(PREFS), [boxes, setBoxes] = useState<Box[]>([]), [asks, setAsks] = useState<Ask[]>([]), [note, setNote] = useState(''), [about, setAbout] = useState(false), [drawer, setDrawer] = useState(false), [multi, setMulti] = useState(false), [view, setView] = useState<'' | 'files' | 'hosts'>(''), [infos, setInfos] = useState<Record<string, Info>>({}), [shells, setShells] = useState<[string, string][]>([]), [snips, setSnips] = useState<Snip[]>([])
  const prodOf = (l?: Leaf) => !!l && (l.session ? listRef.current.find((x) => x.id === l.session)?.production ?? l.production : false)
  const [cmdBar, setCmdBar] = useState(false), [rec, setRec] = useState<string | null>(null), [last, setLast] = useState<SavedTab[]>([])
  const list = useMemo(() => raw.map((s) => effective(s, groups)), [raw, groups])
  const recRef = useRef<string | null>(null); recRef.current = rec
  const listRef = useRef<Session[]>(list), loaded = useRef(false)
  const writers = useRef(new Map<string, (d: string) => void>()), multiRef = useRef(false), seen = useRef(items); multiRef.current = multi; seen.current = items
  useLayoutEffect(() => { showLook(prefs.theme) }, [prefs.theme])
  const push = (b: Box) => setBoxes((l) => [...l, b]), pop = (b: Box) => setBoxes((l) => l.filter((x) => x !== b))
  useEffect(() => {
    ui.confirm = (title, detail, ok, danger) => new Promise((r) => { const b: Box = { t: 'confirm', title, detail, ok, danger, done: (v) => { pop(b); r(v) } }; push(b) })
    ui.prompt = (title, label, value = '', hidden) => new Promise((r) => { const b: Box = { t: 'prompt', title, label, value, hidden, done: (v) => { pop(b); r(v) } }; push(b) })
    ui.paste = (p) => new Promise((r) => setPaste({ p, done: (v) => { setPaste(null); r(v) } }))
    ui.notify = (m) => { setNote(m); setTimeout(() => setNote((x) => (x === m ? '' : x)), 6000) }
    const win = getCurrentWebviewWindow(), main = win.label === 'main'
    const off = win.listen<Ask>('ask', (e) => { setAsks((l) => [...l, e.payload]); const c = e.payload.cell; if (c && shows.current !== c && seen.current[c]) ui.notify(`${seen.current[c].title} waits for an answer.`) }), off3 = win.listen<StepAt>('step', (e) => setSteps((l) => [...l, e.payload].slice(-200))), off4 = win.listen<string>('server-ended', (e) => serverEnded(e.payload)), off5 = win.listen<string>('ask-end', (e) => setAsks((l) => l.filter((a) => a.id !== e.payload))), off2 = win.listen<string>('launch', (e) => void launch(e.payload))
    void (async () => {
      if (main) await syncNow().then((m) => m && ui.notify(m))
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
    const tick = () => redraw((n) => n + 1); watchers.add(tick)
    void call<unknown>('doc_get', { name: 'kept' }).then((v) => setKept((k) => ({ ...readKept(v), ...k })), () => {})
    void call<unknown>('doc_get', { name: 'workspaces' }).then((v) => setSpaces(readWorkspaces(v)), () => {})
    return () => { watchers.delete(tick); for (const o of [off, off2, off3, off4, off5]) void o.then((f) => f()) }
  }, [])
  const reload = () => call<{ sessions: Session[]; unreadable: string[]; groups: Groups }>('sessions').then((r) => { listRef.current = r.sessions.map((s) => effective(s, r.groups)); setRaw(r.sessions); setGroups(r.groups); setBad(r.unreadable) }, (e) => ui.notify(String(e)))
  /** Empty when there is nothing to tell. */
  const syncNow = async (): Promise<string> => { try { const r = await call<Report | null>('sync_run'); setReport(r); await reload(); return !r ? '' : r.pending.length ? `Folder sync: ${r.pending.length} ${r.pending.length === 1 ? 'change' : 'changes'} to look at in Settings.` : r.unreadable.length ? `Folder sync: ${r.unreadable.length} files could not be read.` : '' } catch (e) { return String(e) } }
  const go = (p: Page) => { const k = pageKey(p); if (p.k !== 'home') setPages((l) => { const i = l.findIndex((x) => pageKey(x) === k); return i < 0 ? [...l, p] : l.map((x, j) => (j === i ? p : x)) }); setCur(k) }
  const closePage = async (k: string) => { if (k in docs && dirtyDocs.current.has(k) && !(await ui.confirm('Close without saving?', docs[k].doc.path, 'Close', true))) return; dirtyDocs.current.delete(k); setDocs(({ [k]: _, ...x }) => x); setPages((l) => l.filter((x) => pageKey(x) !== k)) }
  const openDoc = (session: string, doc: Doc) => { const p: Page = { k: 'edit', session, path: doc.path }, k = pageKey(p); if (docs[k]) return go(p); setDocs((d) => ({ ...d, [k]: { doc, session } })); go(p) }
  const storeSpaces = (l: Workspace[]) => { setSpaces(l); void call('doc_set', { name: 'workspaces', value: l }).catch((e) => ui.notify(String(e))) }
  const openSpace = async (w: Workspace) => { openTabs(w.tabs); const bads: string[] = []; for (const s of listRef.current) for (const t of s.tunnels) if (w.tunnels.includes(t.id)) { if ((s.passwordId || s.passphraseId) && !(await ready())) continue; await startTunnel(s.id, t).catch((e) => bads.push(`${s.name}: ${e}`)) } if (bads.length) ui.notify(`Tunnels not started: ${bads.join('; ')}`) }
  const keepWork = (sid: string, f: (l: Kept) => Kept) => setKept((k) => { const n = { ...k, [sid]: f(k[sid] ?? []) }; void call('doc_set', { name: 'kept', value: n }).catch(() => {}); return n })
  const storeSnips = (l: Snip[]) => { setSnips(l); void call('doc_set', { name: 'snippets', value: l }).catch((e) => ui.notify(String(e))) }
  const save = (p: Prefs) => { setPrefs(p); void call('doc_set', { name: 'prefs', value: p }).catch((e) => ui.notify(String(e))) }
  const add = (l: Leaf) => { const t: Tab = { id: nid(), tree: leaf(l.id), at: l.id }; setItems((i) => ({ ...i, [l.id]: l })); setTabs((x) => [...x, t]); setCur(t.id) }
  const info = useCallback((id: string, p: Partial<Info> | null) => setInfos((i) => { if (p) return { ...i, [id]: { ...(i[id] ?? { conn: '', term: null, cwd: '' }), ...p } }; const { [id]: _, ...rest } = i; return rest }), [])
  const openSession = async (s: Session) => { setView(''); if ((s.passwordId || s.passphraseId) && !(await ready())) return; add({ id: nid(), session: s.id, shell: '', title: s.name, production: s.production }) }
  const openLocal = (shell = '', title = 'Local shell') => add({ id: nid(), session: null, shell, title, production: false })
  // Read at the moment a key is pressed, so nothing stale is used. Off while typing to several or recording.
  const now = useRef({ prefs, infos, items, multi, rec, snips }); now.current = { prefs, infos, items, multi, rec, snips }
  const assists = useRef(new Map<string, Assist>())
  const assistFor = (id: string) => { const m = assists.current; let a = m.get(id); if (!a) m.set(id, a = { host: () => { const n = now.current, l = n.items[id], i = n.infos[id]; if (!l || !n.prefs.suggest || n.multi || n.rec !== null) return null; const s = listRef.current.find((x) => x.id === l.session); if (l.session ? s?.kind !== 'ssh' || !i?.conn : false) return null; const key = l.session ?? 'local'; return { id: key, on: !n.prefs.suggestOff.split(',').includes(key) && (!(s?.production ?? l.production) || n.prefs.suggestProd), conn: i?.conn ?? '', cwd: i?.cwd ?? '' } }, snippets: () => now.current.snips, off: (k) => { const p = now.current.prefs; save({ ...p, suggestOff: [...new Set([...p.suggestOff.split(',').filter(Boolean), k])].join(',') }); ui.notify('Suggestions are off for this host. Settings turns them on again.') } }); return a }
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
  const targets = (): Target[] => tabs.flatMap((t) => leaves(t.tree)).flatMap((id) => { const l = items[id], w = writers.current.get(id), s = list.find((x) => x.id === l?.session); return l && w ? [{ id, title: l.title, production: prodOf(l), tags: s?.tags ?? [], folder: s?.folder ?? '', write: w }] : [] })
  const tab = tabs.find((t) => t.id === cur), focus = tab ? items[tab.at] : undefined
  const shows = useRef(''); shows.current = focus?.id ?? ''
  const cur1 = list.find((x) => x.id === focus?.session), focusSsh = cur1?.kind === 'ssh', here = focus ? infos[focus.id] : undefined
  const [filed, setFiled] = useState<string[]>([]), canFiles = focusSsh && (!!here?.conn || filed.includes(focus!.session!)), showFiles = view !== 'hosts' && (canFiles || view === 'files')
  // A host's file panel stays, out of sight, while a terminal of it is open: transfers and unsaved text survive a reconnect.
  const opened = new Set(Object.values(items).flatMap((x) => x.session ?? [])), want = prefs.side && showFiles && canFiles ? focus!.session! : ''
  useEffect(() => { if (want) setFiled((l) => (l.includes(want) ? l : [...l, want])) }, [want])
  useEffect(() => setFiled((l) => (l.every((x) => opened.has(x)) ? l : l.filter((x) => opened.has(x)))), [items])
  const linkOf = (sid: string) => (focus?.session === sid && here?.conn) || Object.entries(infos).find(([id, x]) => x.conn && items[id]?.session === sid)?.[1].conn || ''
  const focusTerm = () => document.querySelector<HTMLElement>('.page:not(.hidden) .xt.on textarea')?.focus()
  const typeHere = (t: string) => { const w = focus && writers.current.get(focus.id); if (w) { w(t); focusTerm() } else ui.notify('Open a terminal first.') }
  const record = async () => { if (rec !== null) return; if (await ui.confirm('Record what you type?', 'Everything you type in terminals is kept until you stop, passwords too. Do not type secrets while recording.', 'Record')) setRec('') }
  const doSplit = (dir: 'row' | 'col') => { if (!tab || !focus) return; const l = { ...focus, id: nid() }; setItems((i) => ({ ...i, [l.id]: l })); setTabs((x) => x.map((t) => (t.id === tab.id ? { ...t, tree: split(t.tree, t.at, l.id, dir), at: l.id } : t))) }
  const closeLeaf = useCallback((id: string) => {
    // Nobody is left to see its question.
    setAsks((l) => l.filter((a) => { if (a.cell !== id) return true; void call('answer', { id: a.id, yes: false, value: null, save: false }).catch(() => {}); return false }))
    setTabs((x) => x.flatMap((t) => { if (!leaves(t.tree).includes(id)) return [t]; const n = remove(t.tree, id); return n ? [{ ...t, tree: n, at: leaves(n).includes(t.at) ? t.at : leaves(n)[0] }] : [] }))
    setItems((i) => { const { [id]: _, ...r } = i; return r }); writers.current.delete(id); assists.current.delete(id)
  }, [])
  // Right after the change is shown: a later run could undo a newer choice of tab.
  // A closed tab goes back to where the person was before.
  const been = useRef<string[]>([])
  useLayoutEffect(() => {
    const there = (k: string) => k === 'home' || tabs.some((x) => x.id === k) || pages.some((p) => pageKey(p) === k)
    if (there(cur)) been.current = [...been.current.filter((k) => k !== cur), cur].slice(-50)
    else setCur([...been.current].reverse().find(there) ?? 'home')
  }, [tabs, pages, cur])
  /** Typing goes to this terminal, or to every terminal in the tab when "type to all" is on. */
  const broadcast = useCallback((tree: Tree, d: string, self: (d: string) => void) => { if (recRef.current !== null) setRec((r) => (r === null ? r : (r + d).slice(0, 20000))); if (!multiRef.current) return self(d); for (const id of leaves(tree)) writers.current.get(id)?.(d) }, [])
  const toggleMulti = async () => {
    if (multi || !tab) return setMulti(false)
    const l = leaves(tab.tree).map((i) => items[i]), prod = l.filter(prodOf)
    if (prod.length && !(await ui.confirm('Type to production servers?', `Everything you type goes to:\n${l.map((x) => (prodOf(x) ? `${x.title} (production)` : x.title)).join('\n')}`, 'Type to all', true))) return
    setMulti(true)
  }
  // Any change of tab or of the terminals in it ends "type to all": the list you agreed to has changed.
  const members = tab ? leaves(tab.tree).join() : ''
  useEffect(() => setMulti(false), [cur, members])
  const quick = async (typed: string) => { const t = parseTarget(typed); if (!t) return; const old = listRef.current.find((s) => s.kind === 'ssh' && s.host === t.host && s.user === t.user && s.port === t.port); try { const s = old ?? (await call<Session>('session_save', { session: { ...t, id: '', kind: 'ssh', name: `${t.user}@${t.host}` } })); await reload(); void openSession(s) } catch (e) { ui.notify(String(e)) } }
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => { if (!(e.ctrlKey && e.shiftKey) && !e.metaKey) return; const k = e.key.toLowerCase(); const f = ({ t: () => openLocal(), d: () => doSplit('row'), e: () => doSplit('col'), w: () => (focus ? closeLeaf(focus.id) : pages.some((p) => pageKey(p) === cur) && void closePage(cur)), h: () => setCur('home'), b: () => save({ ...prefs, side: !prefs.side }) } as Record<string, () => void>)[k]; if (f) { e.preventDefault(); e.stopPropagation(); f() } }
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); addEventListener('keydown', f, true); return () => removeEventListener('keydown', f, true) }, [])
  const openIds = new Map<string, number>(); for (const x of Object.values(items)) if (x.session) openIds.set(x.session, (openIds.get(x.session) ?? 0) + 1)
  const show = (s: Session) => { const t = tabs.find((x) => leaves(x.tree).some((id) => items[id]?.session === s.id)); if (t) { setTabs((l) => l.map((x) => (x.id === t.id ? { ...x, at: leaves(x.tree).find((id) => items[id]?.session === s.id)! } : x))); setCur(t.id) } else void openSession(s) }
  const find = (q: string): Row[] => {
    const t = parseTarget(q), P: [string, Page][] = [['New session', { k: 'session', id: '' }], ['Files, two sides', { k: 'files' }], ['Tunnels', { k: 'tunnels' }], ['Run on many', { k: 'many' }], ['Keys and passwords', { k: 'keys' }], ['Workspaces', { k: 'spaces' }], ['Session logs', { k: 'logs' }], ['Tools', { k: 'tools' }], ['Import', { k: 'import' }], ['Folder sync', { k: 'sync' }], ['Settings', { k: 'settings' }]]
    const rows = search(q, [...list.map((s) => ({ key: s.id, name: s.name, sub: [addr(s), s.folder, ...s.tags].filter(Boolean).join(', '), act: openIds.has(s.id) ? 'Show tab' : 'Connect', color: lineOf(s), go: () => show(s) })),
      ...spaces.map((w) => ({ key: w.id, name: w.name, sub: 'Workspace', act: 'Open', color: 'var(--violet)', go: () => void openSpace(w) })),
      ...snips.filter((s) => !s.raw).map((s) => ({ key: s.id, name: s.name, sub: 'Snippet', act: 'Show', color: 'var(--muted)', go: () => { setDrawer(true); if (tabs.length && !tab) setCur(tabs[tabs.length - 1].id) } })),
      ...list.filter((s) => s.kind === 'ssh').flatMap((s) => s.tunnels.map((x) => ({ key: x.id, name: x.name || `Port ${x.kind === 'dynamic' ? x.bindPort : x.toPort}`, sub: `Tunnel on ${s.name}`, act: running.has(x.id) ? 'Stop' : 'Start', color: lineOf(s), go: () => void (async () => { try { if (running.has(x.id)) await stopTunnel(x.id); else if (!(s.passwordId || s.passphraseId) || await ready()) await startTunnel(s.id, x) } catch (e) { ui.notify(String(e)) } })() }))),
      ...P.map(([name, p]) => ({ key: pageKey(p), name, sub: '', act: 'Open', color: 'var(--outline)', go: () => go(p) }))])
    const same = t && list.some((s) => s.kind === 'ssh' && s.host === t.host && s.user === t.user && s.port === t.port)
    return t && !same ? [{ key: 'new', name: `Connect to ${t.user}@${t.host}`, sub: t.port === 22 ? 'As a new host' : `Port ${t.port}, as a new host`, act: 'Connect', color: 'transparent', go: () => void quick(q) }, ...rows] : rows
  }
  const draw = (t: Tab, n: Tree, path: number[] = []): React.ReactNode => n.t === 'leaf'
    ? items[n.id] && <Cell key={n.id} l={items[n.id]} s={list.find((s) => s.id === items[n.id].session)} prefs={prefs} on={t.id === cur && t.at === n.id} onFocus={() => setTabs((x) => (t.at === n.id ? x : x.map((y) => (y.id === t.id ? { ...y, at: n.id } : y))))} close={() => closeLeaf(n.id)} writers={writers.current} info={info} steps={steps} asks={asks} answered={(x) => setAsks((l) => l.filter((y) => y !== x))} started={(id) => setSteps((l) => l.filter((x) => x.cell !== id))} connected={(sid, c) => { if (c.note) ui.notify(c.note); if (c.saved) void reload(); if (c.tmux) keepWork(sid, () => c.tmux!.sessions.map(({ name, windows }) => ({ name, windows }))) }} working={(sid, name) => keepWork(sid, (l) => (l.some((x) => x.name === name) ? l : [...l, { name, windows: 1 }]))} editSession={(s) => go({ k: 'session', id: s.id })} assist={assistFor(n.id)} broadcast={(d, self) => broadcast(t.tree, d, self)} />
    : <div key={path.join('.') || 'root'} className={`sp ${n.t}`}>{n.kids.map((k, i) => <div key={leaves(k)[0]} className="spKid" style={{ flexGrow: n.share[i] * 1000 }}>{draw(t, k, [...path, i])}{i + 1 < n.kids.length && <Divider dir={n.t} on={(d) => setTabs((x) => x.map((y) => (y.id === t.id ? { ...y, tree: resize(y.tree, path, i, d) } : y)))} />}</div>)}</div>
  const title = (p: Page) => ({ home: 'Home', files: 'Files', tunnels: 'Tunnels', many: 'Run on many', keys: 'Keys', spaces: 'Workspaces', logs: 'Logs', tools: 'Tools', import: 'Import', settings: 'Settings', sync: 'Sync' } as Record<string, string>)[p.k] ?? (p.k === 'session' ? (p.id ? raw.find((s) => s.id === p.id)?.name ?? 'Session' : 'New session') : p.k === 'group' ? p.name || 'New group' : p.k === 'edit' ? p.path.split('/').pop()! : '')
  const body = (p: Page, k: string): React.ReactNode => {
    switch (p.k) {
      case 'session': { const s = p.id ? raw.find((x) => x.id === p.id) ?? null : null; return p.id && !s ? <p className="muted pad">This session was deleted.</p> : <SessionPage key={p.id || JSON.stringify(p.preset ?? {})} start={s} preset={p.preset} raw={raw} groups={groups} close={() => void closePage(k)} done={async (x, connect) => { void closePage(k); await reload(); const e = listRef.current.find((y) => y.id === x.id); if (connect && e) { if (p.id) show(e); else void openSession(e) } else setCur('home') }} /> }
      case 'group': return <GroupPage key={p.name} name={p.name} raw={raw} groups={groups} go={go} reload={() => void reload()} done={async (now) => { await reload(); if (!now) { void closePage(k); return setCur('home') } const n = pageKey({ k: 'group', name: now }); ui.notify('Saved.'); if (n === k) return; setPages((l) => l.map((x) => (pageKey(x) === k ? { k: 'group', name: now } : x))); setCur(n) }} />
      case 'files': return <TwoFiles list={list} start={lastSsh.current} />
      case 'tunnels': return <TunnelsPage list={list} raw={raw} at={lastSsh.current} reload={() => void reload()} />
      case 'many': return <RunMany list={list} wish={wish} />
      case 'keys': return <Keys list={list} groups={groups} prefs={prefs} save={save} reload={() => void reload()} />
      case 'spaces': return <Workspaces list={spaces} sessions={list} current={saved} store={storeSpaces} open={(w) => void openSpace(w)} />
      case 'logs': return <Logs list={list} />
      case 'tools': return <Tools go={go} />
      case 'import': return <ImportPage list={list} folders={[...new Set([...list.map((s) => s.folder), ...Object.keys(groups)])].filter(Boolean).sort()} close={() => void closePage(k)} done={() => void reload()} />
      case 'settings': return <Settings p={prefs} save={save} go={go} list={list} pending={report?.pending.length ?? 0} />
      case 'sync': return <SyncPage report={report} off={() => setReport(null)} run={async () => { const m = await syncNow(); return m || 'Up to date.' }} />
      case 'edit': { const d = docs[k], s = list.find((x) => x.id === p.session); return d && <Editor session={p.session} label={s?.name ?? 'server'} color={lineOf(s)} first={d.doc} dirty={(x) => { if (x) dirtyDocs.current.add(k); else dirtyDocs.current.delete(k) }} /> }
    }
  }
  const lastSsh = useRef(''); if (focusSsh && focus?.session) lastSsh.current = focus.session
  // Questions of a terminal show in it; the rest over the window.
  const over = asks.find((a) => !a.cell || !items[a.cell])
  return (
    <div className="app">
      <TopBar find={find} settingsOn={cur === 'settings'} settings={() => go({ k: 'settings' })}
        tools={([{ name: 'New session', icon: 'plus', on: cur === 'session:', go: () => go({ k: 'session', id: '' }) }, { name: 'Files', icon: 'files', on: cur === 'files', go: () => go({ k: 'files' }) }, { name: 'Run on many', icon: 'many', on: cur === 'many', go: () => go({ k: 'many' }) }, { name: 'Tunnels', icon: 'tunnel', on: cur === 'tunnels', go: () => go({ k: 'tunnels' }) }, { name: 'Snippets', icon: 'snip', on: drawer && !!tab, go: () => { if (tab) setDrawer(!drawer); else if (tabs.length) { setDrawer(true); setCur(tabs[tabs.length - 1].id) } else { setDrawer(true); ui.notify('Snippets show beside a terminal. Open one first.') } } }, { name: 'Keys', icon: 'key', on: cur === 'keys', go: () => go({ k: 'keys' }) }, { name: 'Workspaces', icon: 'spaces', on: cur === 'spaces', go: () => go({ k: 'spaces' }) }, { name: 'Logs', icon: 'log', on: cur === 'logs', go: () => go({ k: 'logs' }) }, { name: 'Tools', icon: 'tools', on: cur === 'tools', go: () => go({ k: 'tools' }) }] as Tool[])}
        more={[['Command bar', () => setCmdBar(true)], ['Record typing', () => void record()], ['Import', () => go({ k: 'import' })], ['Folder sync', () => go({ k: 'sync' })], ['About', () => setAbout(true)]]} />
      <div className="body">
      <aside className={prefs.side && cur !== 'home' ? 'side card' : 'side card gone'} aria-label="Files and hosts">
        <div className="seg" role="group" aria-label="Side panel" onMouseDown={keepFocus}><button aria-pressed={showFiles} className={showFiles ? 'on' : ''} onClick={() => setView('files')}>Files</button><button aria-pressed={!showFiles} className={showFiles ? '' : 'on'} onClick={() => setView('hosts')}>Hosts</button></div>
        {!showFiles && <Hosts shown={list} all={list} bad={bad} openIds={opened} current={focus?.session} shells={shells} local={openLocal} acts={{ open: (s) => void openSession(s), window: (s) => void call('window_open', { open: s.id }).catch((e) => ui.notify(String(e))), edit: (s) => go({ k: 'session', id: s.id }), group: (name) => go({ k: 'group', name }), remove: async (s) => { if (await ui.confirm(`Delete ${s.name}?`, 'The saved session and its saved passwords are removed from this computer.', 'Delete', true)) { await call('session_delete', { id: s.id }).catch((e) => ui.notify(String(e))); void reload() } } }} />}
        {filed.map((sid) => { const x = list.find((y) => y.id === sid), mine = sid === want; return x && <div key={sid} className={mine ? 'fwrap' : 'fwrap gone'}><Files session={sid} label={x.name} color={lineOf(x)} cwd={mine ? here?.cwd ?? '' : ''} follow={prefs.follow} setFollow={(v) => save({ ...prefs, follow: v })} hidden={prefs.hidden} setHidden={(v) => save({ ...prefs, hidden: v })} type={typeHere} link={linkOf(sid)} edit={(d) => openDoc(sid, d)} /></div> })}
        {showFiles && !canFiles && <p className="muted pad">{!focus ? 'Open a host and its files show here.' : focusSsh ? 'Files show here once you are connected.' : 'Files show here for SSH sessions.'}</p>}
      </aside>
      <main className="card">
        <div className="tabs" onMouseDown={keepFocus}><IconBtn n="side" label={prefs.side ? 'Hide side panel' : 'Show side panel'} aria-pressed={prefs.side} onClick={() => save({ ...prefs, side: !prefs.side })} /><div role="tablist" aria-label="Tabs" className="tabList"><span className={cur === 'home' ? 'tab on' : 'tab'}><button role="tab" aria-selected={cur === 'home'} className="homeTab" onClick={() => setCur('home')}>Home</button></span>{tabs.map((t) => { const s = list.find((x) => x.id === items[t.at]?.session), waits = asks.some((a) => leaves(t.tree).includes(a.cell)); return <span key={t.id} className={t.id === cur ? 'tab on' : 'tab'}><button role="tab" aria-selected={t.id === cur} onClick={() => setCur(t.id)}><span aria-hidden className="dot" style={{ background: lineOf(s) }} />{items[t.at]?.title ?? 'Terminal'}{s?.production && <span className="tag">production</span>}{waits && <span className="warnText">asks</span>}</button><button className="icon" aria-label={`Close ${items[t.at]?.title ?? 'tab'}`} onClick={() => leaves(t.tree).forEach(closeLeaf)}>×</button></span> })}{pages.map((p) => { const k = pageKey(p), n = title(p); return <span key={k} className={k === cur ? 'tab on' : 'tab'}><button role="tab" aria-selected={k === cur} onClick={() => setCur(k)}>{p.k === 'edit' && <span aria-hidden className="dot" style={{ background: lineOf(list.find((x) => x.id === p.session)) }} />}{n}</button><button className="icon" aria-label={`Close ${n}`} onClick={() => void closePage(k)}>×</button></span> })}</div>
          <IconBtn n="plus" label="New local shell" onClick={() => openLocal()} /><span className="grow" />
          {tab && <><button className="flat" onClick={() => doSplit('row')}>Split right</button><button className="flat" onClick={() => doSplit('col')}>Split down</button><button aria-pressed={multi} className={multi ? 'flat warn' : 'flat'} onClick={() => void toggleMulti()}>Type to all</button></>}</div>
        {rec !== null && <p className="multi" role="status">Recording what you type ({rec.length}) <button onClick={async () => { const text = rec; setRec(null); if (!text) return; const name = await ui.prompt('Keep this recording', 'Name'); if (name) storeSnips([...snips, { id: nid(), name, text, raw: true }]) }}>Stop</button></p>}
        {multi && tab && <p className="multi" role="status">Typing to {leaves(tab.tree).length} terminals: {leaves(tab.tree).map((i) => items[i]?.title).join(', ')}</p>}
        <div className="work" style={{ borderTopColor: focus ? lineOf(cur1) : 'var(--outline)' }}><div className="stage">{tabs.map((t) => <div key={t.id} className={t.id === cur ? 'page' : 'page hidden'}>{draw(t, t.tree)}</div>)}{cur === 'home' && <Home list={list} groups={groups} openIds={openIds} kept={kept} go={go} open={(s) => void openSession(s)} show={show} quick={(x) => void quick(x)} local={() => openLocal()} last={last.length} reopen={() => openTabs(last)} spaces={spaces} openSpace={(w) => void openSpace(w)} />}
          {pages.map((p) => { const k = pageKey(p); return <div key={k} className={k === cur ? 'sheetBox' : 'sheetBox hidden'}>{body(p, k)}</div> })}</div>
          {drawer && tab && <SnippetDrawer list={snips} save={storeSnips} close={() => setDrawer(false)} recording={rec !== null} record={() => void record()} many={(x) => { manyWish.current = x; setWish((n) => n + 1); go({ k: 'many' }) }} type={async (x) => { const w = focus && writers.current.get(focus.id); if (!w) return ui.notify('Open a terminal first.'); if (/\n/.test(x) && (multi ? leaves(tab.tree) : [focus.id]).some((y) => prodOf(items[y])) && !(await ui.confirm('Run this on a production server?', `${focus.title}\n\n${x}`, 'Run', true))) return; broadcast(tab.tree, x.replace(/\n/g, '\r'), w); focusTerm() }} replay={async (s) => { const w = focus && writers.current.get(focus.id); if (!w) return ui.notify('Open a terminal first.'); const ids = multi ? leaves(tab.tree) : [focus.id]; if (!ids.some((x) => prodOf(items[x])) || await ui.confirm('Replay on a production server?', focus.title, 'Replay', true)) { broadcast(tab.tree, s.text, w); focusTerm() } }} />}</div>
        {cmdBar && <CommandBar targets={targets} onClose={() => setCmdBar(false)} />}
      </main>
      </div>
      <StatusStrip label={focus ? cur1?.name ?? focus.title : 'Linehouse'} color={focus ? lineOf(cur1) : 'var(--muted)'} conn={here?.conn ?? ''} term={here?.term ?? null} show={prefs.status} extra={[...(focus ? [] : [['Connected', connectedCount() === 0 ? 'no hosts' : connectedCount() === 1 ? '1 host' : `${connectedCount()} hosts`] as [string, string]]), ...(running.size ? [['Tunnels', `${running.size} on`] as [string, string]] : [])]} follow={prefs.follow && prefs.side && showFiles} onCwd={(p) => focus && info(focus.id, { cwd: p })} />
      {note && <div className="toast" role="status">{note}</div>}
      {about && <About onClose={() => setAbout(false)} />}
      {paste && <PasteView p={paste.p} done={paste.done} />}
      {over && <AskView key={over.id} a={over} done={() => setAsks((l) => l.filter((x) => x !== over))} />}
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
function Cell({ l, s, prefs, on, onFocus, close, writers, broadcast, info, assist, steps, asks, answered, started, connected, working, editSession }: { working(session: string, name: string): void; steps: StepAt[]; asks: Ask[]; answered(a: Ask): void; started(id: string): void; connected(session: string, c: Connected): void; editSession(s: Session): void; l: Leaf; s?: Session; prefs: Prefs; on: boolean; onFocus(): void; close(): void; writers: Map<string, (d: string) => void>; broadcast(d: string, self: (d: string) => void): void; info(id: string, p: Partial<Info> | null): void; assist: Assist }) {
  const [ph, setPh] = useState<Phase>({ t: 'connecting' }), [epoch, setEpoch] = useState(0)
  const tries = useRef(0), held = useRef(''), gone = useRef(false), tmux = useRef<string | null>(null), plain = useRef(false), early = useRef(''), good = useRef<ReturnType<typeof setTimeout>>(), id = useRef<string>()
  const now = useRef(s); now.current = s
  const start = useCallback(async () => {
    const s = now.current
    if (!l.session) return setPh({ t: 'shell', conn: '' })
    if (!s) return setPh({ t: 'ended', why: 'This session was deleted.' })
    if (s.kind === 'vnc' || s.kind === 'rdp') return setPh({ t: 'vnc' })
    if (s.kind !== 'ssh') return setPh({ t: 'shell', conn: 'net' })
    setPh({ t: 'connecting' }); started(l.id)
    try {
      const c = await hold(l.session, l.id)
      if (gone.current) return release(l.session, c.conn) // closed while connecting
      held.current = c.conn; connected(l.session, c)
      good.current = setTimeout(() => (tries.current = 0), 30000)
      if (s && [...running.values()].some((x) => x.session === s.id && x.conn !== c.conn)) void restartTunnels(s.id, s.tunnels).then((b) => b.length && ui.notify(`Tunnels not restored: ${b.join('; ')}`))
      if (s) for (const t of s.tunnels) if (t.autoStart && !running.has(t.id)) void startTunnel(s.id, t).catch((e) => ui.notify(String(e)))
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
  useEffect(() => { if (ph.t === 'tmux' && l.session) working(l.session, ph.name) }, [ph.t === 'tmux' && ph.name])
  const at = useRef({ ph, conn, epoch }); at.current = { ph, conn, epoch }
  // The terminal as it was when the connection dropped: it stays in sight until there is a new one.
  const old = useRef<{ ph: Phase & { conn: string }; epoch: number; src: Source } | null>(null)
  const ended = async (why: string, lost: boolean) => { clearTimeout(good.current); if (!(lost && l.session && s?.kind === 'ssh')) old.current = null; if (lost && l.session && s?.kind === 'ssh') { held.current = ''; await drop(l.session, conn); fail(why, true) } else { tmux.current = null; setPh({ t: 'ended', why }) } }
  const cast = useRef(broadcast); cast.current = broadcast
  const src = useMemo<Source>(() => ({
    open: async (cols, rows, out) => { const t = await (l.session ? call<string>(conn === 'net' ? 'net_open' : 'shell_open', conn === 'net' ? { session: l.session, cell: l.id, cols, rows, out } : { conn, cols, rows, out }) : call<string>('local_open', { shell: l.shell, cols, rows, out })); id.current = t; if (early.current) { typeTo(t, early.current); early.current = '' } if (isLive.current) info(l.id, { term: t }); return t },
    onExit: (w) => at.current.ph.t === 'shell' && at.current.conn === conn && at.current.epoch === epoch && void ended(w.replace(/^lost: /, ''), w.startsWith('lost: ')),
    onInput: (d) => cast.current(d, self),
  }), [conn, epoch])
  // Keys typed while the shell is still opening wait for it.
  const self = (d: string) => { if (at.current.ph.t !== 'shell') return; if (id.current) typeTo(id.current, d); else early.current = (early.current + d).slice(0, 4096) }
  useEffect(() => { if (ph.t === 'shell') writers.set(l.id, self) }, [ph.t, epoch])
  if (ph.t === 'shell' || ph.t === 'tmux') old.current = { ph, epoch, src }
  else if (ph.t === 'choose' || ph.t === 'vnc') old.current = null
  if (ph.t === 'vnc' && s?.kind === 'rdp') return <RdpView production={s.production} session={l.session!} viewOnly={s.viewOnly} label={l.title} on={on} onFocus={onFocus} onExit={(w) => setPh({ t: 'ended', why: w })} />
  if (ph.t === 'vnc') return <VncView session={l.session!} viewOnly={s?.viewOnly ?? false} label={l.title} on={on} onFocus={onFocus} onExit={(w) => setPh({ t: 'ended', why: w })} />
  const v = old.current, ask = asks.find((x) => x.cell === l.id), lost = !!v && ph.t !== 'shell' && ph.t !== 'tmux', name = s?.name ?? l.title, prod = s?.production ?? l.production
  const again = () => { tries.current = 0; setEpoch((x) => x + 1); if (held.current && l.session) { release(l.session, held.current); held.current = '' } void start() }
  const key = ph.t === 'ended' ? /^The saved host key for (\S+) does not match\. Expected (.+), the server sent (\S+?)\.?$/.exec(ph.why) : null, mineKey = !!s && key?.[1] === s.host
  const openTmux = (n: string, c: string) => { tmux.current = n; setPh({ t: 'tmux', conn: c, name: n }) }
  return <div className="cell" onMouseDown={onFocus}>
    {v && <div className={lost ? 'was' : 'is'} {...(lost ? { inert: '' } : {})}>{v.ph.t === 'shell' ? <XTerm key={`${v.ph.conn}${v.epoch}`} src={v.src} prefs={prefs} focused={on && !lost} onFocus={onFocus} label={l.title} epoch={v.epoch} assist={assist} name={name} production={prod} /> : v.ph.t === 'tmux' && <TmuxView key={v.ph.conn} host={name} production={prod} conn={v.ph.conn} name={v.ph.name} prefs={prefs} active={on && !lost} onExit={(w, gone) => { if (at.current.ph.t === 'tmux' && at.current.conn === v.ph.conn) void ended(w, gone) }} onCwd={(p) => info(l.id, { cwd: p })} onWriter={(f) => writers.set(l.id, (d) => { if (at.current.ph.t === 'tmux') f(d) })} assist={assist} broadcast={(d, f) => { const g = (x: string) => { if (at.current.ph.t === 'tmux') f(x) }; writers.set(l.id, g); broadcast(d, g) }} />}</div>}
    {ask ? <div className="veil"><AskView key={ask.id} a={ask} steps={steps.filter((x) => x.cell === l.id)} done={() => answered(ask)} /></div>
      : lost && !key ? <div className="lostBar" role="status"><strong className="grow">{ph.t === 'ended' && ph.wait ? <>{name} stopped answering. Trying again in <Count n={ph.wait} />. {tmux.current ? 'Your work is still running there.' : 'This will be a new shell.'}</> : ph.t === 'ended' ? ph.why : `Connecting to ${name}…`}</strong>{ph.t === 'ended' && <>{ph.wait ? <><button onClick={again}>Try now</button><button onClick={() => setPh({ t: 'ended', why: `Not connected to ${name}.` })}>Stop trying</button></> : <><button onClick={again}>Connect again</button><button onClick={close}>Close</button></>}</>}</div>
      : key ? <div className="veil"><div className="box col" role="alertdialog" aria-label="Server key changed"><h1>{mineKey ? name : key[1]} is not showing the key it had before</h1><p>Someone may be between you and the server. It is safe to go on only if you know the server was reinstalled or its keys were replaced.</p><div className="well col"><div><span className="muted">Saved</span><br /><code className="fp">{key[2]}</code></div><div><span className="muted">Shown now</span><br /><code className="fp">{key[3]}</code></div></div><p>Nothing has been sent, not even your user name.</p><div className="bar"><button className="primary" data-focus onClick={close}>Don’t connect</button>{mineKey ? <button className="danger" onClick={async () => { if (await ui.confirm('Replace the saved key?', `${s.host}: the old key is removed and the new one is shown for checking.`, 'Remove old key', true)) { await call('host_forget', { host: s.host, port: s.port }).then(() => void start(), (e) => ui.notify(String(e))) } }}>I know why, replace the key</button> : <span className="muted">This is a host on the way. Open it on its own to replace its key.</span>}</div></div></div>
      : ph.t !== 'shell' && ph.t !== 'tmux' && <div className="mid fill">
        {ph.t === 'connecting' && <div className="col" role="status"><p>Connecting to {l.title}…</p></div>}
        {ph.t === 'choose' && <Resume label={name} conn={ph.conn} p={ph.p} mine={s?.tmuxSession || 'linehouse'} open={(n) => openTmux(n, ph.conn)} plain={() => { plain.current = true; setPh({ t: 'shell', conn: ph.conn }) }} />}
        {ph.t === 'ended' && <div className="box col" role="status"><p>{ph.why}</p>{ph.wait ? <p className="muted">Trying again in <Count n={ph.wait} />.</p> : null}<div className="bar"><button className="primary" onClick={again}>{l.session ? 'Connect again' : 'Start again'}</button>{s && <button onClick={() => editSession(s)}>Change session</button>}<button onClick={close}>Close</button></div></div>}
      </div>}
  </div>
}
function Count({ n }: { n: number }) {
  const [left, setLeft] = useState(n)
  useEffect(() => { setLeft(n); const t = setInterval(() => setLeft((x) => Math.max(0, x - 1)), 1000); return () => clearInterval(t) }, [n])
  return <>{left} {left === 1 ? 'second' : 'seconds'}</>
}
/** The work that goes on running on a server, each with its last lines. */
function Resume({ label, conn, p, mine, open, plain }: { label: string; conn: string; p: Probe; mine: string; open(name: string): void; plain(): void }) {
  const [list, setList] = useState(p.sessions), [text, setText] = useState<Record<string, string[]>>({})
  useEffect(() => { let on = true; void (async () => { for (const s of p.sessions.slice(0, 8)) { const t = await call<string[]>('tmux_preview', { conn, name: s.name }).catch(() => []); if (!on) return; setText((x) => ({ ...x, [s.name]: t })) } })(); return () => { on = false } }, [conn])
  const fresh = async () => { const taken = new Set(list.map((s) => s.name)); if (!taken.has(mine)) return open(mine); const n = (await ui.prompt('New tmux session', 'Name', ''))?.trim(); if (!n) return; if (/[.:]/.test(n)) return ui.notify('A name cannot contain . or :'); open(n) }
  return <div className="resume"><h1>{list.length ? `Your work is still running on ${label}` : `Keep your work running on ${label}?`}</h1><p className="muted">{list.length ? 'Nothing on the server stopped.' : `${p.version} is on the server. With it, your programs go on if the connection drops or you close the app.`}</p>
    <div className="two">{list.map((x, i) => <section key={x.name} className="kept2" aria-label={x.name}><div className="pad"><h2>{x.name}</h2><span className="muted">{x.windows} {x.windows === 1 ? 'window' : 'windows'}, {idle(x.idle)}{x.attached ? ', in use elsewhere' : ''}</span></div><pre className="mono">{(text[x.name] ?? []).join('\n')}</pre><div className="bar pad"><button className={i ? '' : 'primary'} onClick={() => open(x.name)}>Reopen {x.name}</button><button className="flat danger" aria-label={`End ${x.name}`} onClick={async () => { if (await ui.confirm(`End ${x.name}?`, 'Every program in it will be stopped on the server.', 'End it', true)) await call('tmux_end', { conn, name: x.name }).then(() => setList((l) => l.filter((y) => y !== x)), (e) => ui.notify(String(e))) }}>End it</button></div></section>)}</div>
    <div className="bar"><button className={list.length ? '' : 'primary'} onClick={() => void fresh()}>{list.some((x) => x.name === mine) ? 'New tmux session' : `Start “${mine}”`}</button><button onClick={plain}>Plain shell{list.length ? ', nothing kept' : ''}</button></div></div>
}
