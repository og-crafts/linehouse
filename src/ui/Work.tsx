import { useEffect, useRef, useState } from 'react'
import { call, channel, dropped, hold, release, type Entry, type Over, type Session, type Stamp, type TunnelDef } from '../core/api'
import { around, diff, type DiffLine } from '../core/find'
import { arrange, lineOf, when } from '../core/host'
import { fillSnippet, size, snippetVars } from '../core/text'
import { running, startTunnel, stopTunnel, watchers } from '../core/tunnels'
import { ready } from './Dialogs'
import { tunnelWish } from './Extra'
import { IconBtn } from './Workbench'
import { ui } from './state'
const bad = (e: unknown) => ui.notify(String(e))
export const join = (d: string, n: string) => (d.endsWith('/') ? d + n : `${d}/${n}`)
/** A connection held for as long as the panel needs it; a new one after a drop. */
export function useConn(session: string): { conn: string; err: string; again(): void } {
  const [conn, setConn] = useState(''), [err, setErr] = useState(''), [n, setN] = useState(0)
  useEffect(() => {
    if (!session) return
    let on = true, mine = ''
    setErr('')
    hold(session).then((c) => { if (!on) return release(session, c.conn); mine = c.conn; setConn(c.conn) }, (e) => on && setErr(String(e)))
    const f = (s: string) => { if (s === session && on) { setConn(''); setErr('The connection dropped.') } }
    dropped.add(f)
    return () => { on = false; dropped.delete(f); setConn(''); if (mine) release(session, mine) }
  }, [session, n])
  return { conn, err, again: () => setN((x) => x + 1) }
}
interface Copy { id: string; text: string; run(over: Over): Promise<unknown>; at: number; of: number; since: number; st: 'run' | 'pause' | 'there' | 'err'; note: string; compare?: () => Promise<[string, string]> }
export function TwoFiles({ list, start }: { list: Session[]; start: string }) {
  const ssh = list.filter((s) => s.kind === 'ssh'), [sid, setSid] = useState(start), host = list.find((s) => s.id === sid), c = useConn(sid)
  const [pl, setPl] = useState<{ id: string; path: string } | null>(null), [parts, setParts] = useState<string[]>([]), [here, setHere] = useState<Entry[]>([]), [dir, setDir] = useState(''), [there, setThere] = useState<Entry[]>([]), [sel, setSel] = useState<Set<string>>(new Set()), [rsel, setRsel] = useState<Set<string>>(new Set()), [jobs, setJobs] = useState<Copy[]>([]), [err, setErr] = useState(''), [cmp, setCmp] = useState<{ name: string; d: DiffLine[] | null } | null>(null)
  const lt = useRef(0), rt = useRef(0), now = useRef({ dir, parts, pl, conn: c.conn }); now.current = { dir, parts, pl, conn: c.conn }
  const loadHere = async (p = now.current.parts, place = now.current.pl) => { if (!place) return; const n = ++lt.current; try { const l = await call<Entry[]>('place_list', { placeId: place.id, parts: p }); if (n === lt.current) { setHere(l); setParts(p); setSel(new Set()) } } catch (e) { bad(e) } }
  const loadThere = async (d = now.current.dir) => { const n = ++rt.current, conn = now.current.conn; if (!conn) return; try { const l = await call<Entry[]>('file_list', { conn, path: d }); if (n === rt.current) { setThere(l); setDir(d); setRsel(new Set()); setErr('') } } catch (e) { if (n === rt.current) setErr(String(e)) } }
  useEffect(() => { void call<{ id: string; path: string } | null>('place_last').then((p) => { if (p) { setPl(p); void loadHere([], p) } }, () => {}) }, [])
  const shownFor = useRef('')
  useEffect(() => { if (!c.conn) return; if (shownFor.current === sid && dir) return void loadThere(dir); shownFor.current = sid; setThere([]); setDir(''); void call<string>('file_real', { conn: c.conn, path: '.' }).then((d) => loadThere(d), (e) => setErr(String(e))) }, [c.conn])
  const pick = async (id: string) => { const s = list.find((x) => x.id === id); if (s && (s.passwordId || s.passphraseId) && !(await ready())) return; rt.current++; setThere([]); setDir(''); setErr(''); setSid(id) }
  const choose = () => call<{ id: string; path: string } | null>('place_pick').then((p) => { if (p) { setPl(p); void loadHere([], p) } }, bad)
  const patch = (id: string, p: Partial<Copy>) => setJobs((l) => l.map((x) => (x.id === id ? { ...x, ...p } : x)))
  const go = async (j: Copy, over: Over) => {
    patch(j.id, { st: 'run', at: 0, of: 0, since: Date.now(), note: '' })
    try { const n = await j.run(over); setJobs((l) => l.filter((x) => x.id !== j.id)); if (typeof n === 'number' && n) ui.notify(`${j.text}: ${n} items were left out (links, or already there).`); void loadHere(); void loadThere() }
    catch (e) { const m = String(e); patch(j.id, m.startsWith('exists:') ? { st: 'there', note: 'Already there' } : { st: 'err', note: m }) }
  }
  const add = (j: Copy) => { setJobs((l) => [...l, j]); if (j.st === 'run') void go(j, 'no') }
  const out = (id: string) => channel<[number, number]>(([at, of]) => patch(id, { at, of }))
  const copy = (up: boolean) => {
    if (!pl || !c.conn || !host) return
    const conn = c.conn, place = pl.id, d = dir, p = parts
    for (const e of up ? here.filter((x) => sel.has(x.name)) : there.filter((x) => rsel.has(x.name))) {
      const o = (up ? there : here).find((x) => x.name === e.name), note = !o ? '' : o.dir !== e.dir ? (o.dir ? 'A folder with this name is there' : 'A file with this name is there') : o.dir ? 'This folder is already there' : `Already there, and ${o.modified > e.modified ? 'newer' : o.modified < e.modified ? 'older' : 'just as old'}`
      const id = crypto.randomUUID()
      add({ id, at: 0, of: 0, since: 0, st: note ? 'there' : 'run', note, text: `${e.name} to ${up ? host.name : 'this computer'}`, run: (over) => up ? call('place_upload', { conn, placeId: place, parts: [...p, e.name], dir: d, over, jobId: id, out: out(id) }) : call('place_download', { conn, path: join(d, e.name), tree: e.dir && !e.link, placeId: place, parts: p, over, jobId: id, out: out(id) }), compare: o && !o.dir && !e.dir ? async () => [await call<string>('place_text', { placeId: place, parts: [...p, e.name] }), (await call<[string, Stamp]>('file_read', { conn, path: join(d, e.name) }))[0]] : undefined })
    }
  }
  const left = (j: Copy) => { const s = (Date.now() - j.since) / 1000, v = s > 1 ? j.at / s : 0; return j.of ? `${size(j.at)} of ${size(j.of)}${v ? `, ${size(v)}/s, ${Math.ceil((j.of - j.at) / v)} s left` : ''}` : 'Starting…' }
  const pause = (j: Copy, on: boolean) => { void call('job_pause', { id: j.id, on }); patch(j.id, { st: on ? 'pause' : 'run', ...(on ? {} : { since: Date.now() - 1 }) }) }
  const rows = (l: Entry[], s: Set<string>, set: (x: Set<string>) => void, open: (e: Entry) => void, label: string) => <ul className="rows" aria-label={label}>{arrange(l, { by: 'name', down: false }, false).map((e) => <li key={e.name}><button aria-pressed={s.has(e.name)} className={s.has(e.name) ? 'on' : ''} title={e.name} onClick={(x) => { const n = new Set(x.ctrlKey || x.metaKey ? s : []); if (s.has(e.name) && (x.ctrlKey || x.metaKey)) n.delete(e.name); else n.add(e.name); set(n) }} onDoubleClick={() => open(e)} onKeyDown={(k) => { if (k.key === 'Enter') { k.preventDefault(); open(e) } }}><span aria-hidden className={e.dir ? 'sq d' : e.link ? 'sq l' : 'sq'} /><span className="nm">{e.name}</span><span className="muted c2">{when(e.modified)}</span><span className="muted c1">{e.dir ? '' : size(e.size)}</span></button></li>)}</ul>
  const active = jobs.filter((j) => j.st === 'run' || j.st === 'pause')
  return <section className="sheet plain" aria-label="Files, two sides"><div className="sides">
    <section aria-label="This computer"><div className="sideHead"><span aria-hidden className="stripe" style={{ background: 'var(--muted)' }} /><b>This computer</b><IconBtn n="up" label="Up one folder here" disabled={!parts.length} onClick={() => void loadHere(parts.slice(0, -1))} /><input className="mono grow" readOnly aria-label="Folder here" value={pl ? [pl.path, ...parts].join(pl.path.includes('\\') ? '\\' : '/') : ''} placeholder="No folder chosen" /><button onClick={() => void choose()}>Choose…</button></div>
      {pl ? rows(here, sel, setSel, (e) => e.dir && void loadHere([...parts, e.name]), 'Files here') : <p className="muted pad">Choose a folder. Linehouse sees only what is in it.</p>}</section>
    <div className="mids"><button className="primary" disabled={!sel.size || !c.conn || !dir} onClick={() => copy(true)}>Copy →</button><button disabled={!rsel.size || !c.conn || !pl} onClick={() => copy(false)}>← Copy</button></div>
    <section aria-label="Server"><div className="sideHead"><span aria-hidden className="stripe" style={{ background: lineOf(host) }} /><select aria-label="Server" value={sid} onChange={(e) => void pick(e.target.value)}><option value="">Choose a server</option>{ssh.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select><IconBtn n="up" label="Up one folder there" disabled={!c.conn || !dir || dir === '/'} onClick={() => void loadThere(dir.replace(/\/[^/]+\/?$/, '') || '/')} /><form className="grow" onSubmit={(e) => { e.preventDefault(); void loadThere(new FormData(e.currentTarget).get('p') as string) }}><input className="mono" name="p" key={dir} defaultValue={dir} aria-label="Folder there" spellCheck={false} /></form></div>
      {(err || c.err) && <p className="err pad" role="alert">{err || c.err} {c.err && <button onClick={c.again}>Connect again</button>}</p>}{sid && !c.conn && !c.err && <p className="muted pad" role="status">Connecting…</p>}
      {rows(there, rsel, setRsel, (e) => e.dir && void loadThere(join(dir, e.name)), 'Files there')}</section></div>
    <section aria-label="Transfers" className="xfer"><div className="bar"><h2 className="grow">Transfers</h2>{active.length > 0 && <button className="flat" onClick={() => { const on = active.some((j) => j.st === 'run'); for (const j of active) pause(j, on) }}>{active.some((j) => j.st === 'run') ? 'Pause all' : 'Go on with all'}</button>}</div>
      {!jobs.length && <p className="muted">Choose files on one side, then Copy. Ctrl+click chooses several.</p>}
      {jobs.map((j) => <div key={j.id} className="li"><span className="xname">{j.text}</span>{j.st === 'run' || j.st === 'pause' ? <><progress className="grow" value={j.at} max={j.of || 1} aria-label={j.text} /><span className="muted">{j.st === 'pause' ? 'Paused' : left(j)}</span><button className="flat" onClick={() => pause(j, j.st === 'run')}>{j.st === 'pause' ? 'Go on' : 'Pause'}</button><button className="flat" onClick={() => void call('job_stop', { id: j.id })}>Stop</button></>
        : <><span className={j.st === 'there' ? 'grow warnText' : 'grow err'} role="alert">{j.note}</span>{j.st === 'there' && <>{/^This folder/.test(j.note) && <button className="flat" onClick={() => void go(j, 'skip')}>Only what is missing</button>}{!/with this name/.test(j.note) && <button className="flat" onClick={() => void go(j, 'replace')}>Replace</button>}{j.compare && <button className="flat" onClick={async () => { try { const [a, b] = await j.compare!(); setCmp({ name: j.text.replace(/ to .*$/, ''), d: diff(b, a) }) } catch (e) { bad(e) } }}>Compare</button>}</>}{j.st === 'err' && <button className="flat" onClick={() => void go(j, 'no')}>Try again</button>}<button className="flat" onClick={() => setJobs((l) => l.filter((x) => x.id !== j.id))}>{j.st === 'there' ? 'Keep what is there' : 'Dismiss'}</button></>}</div>)}
      {cmp && <div className="well cmp"><div className="bar"><b className="grow">{cmp.name}: − on the server, + on this computer</b><button className="flat" onClick={() => setCmp(null)}>Close</button></div>{!cmp.d ? <p>These files differ too much to show line by line.</p> : cmp.d.every((x) => x.t === ' ') ? <p>They are the same.</p> : <pre className="mono">{around(cmp.d).map((x, i) => typeof x === 'number' ? <div key={i} className="muted">… {x} same {x === 1 ? 'line' : 'lines'}</div> : <div key={i} className={x.t === '-' ? 'err' : x.t === '+' ? 'good' : ''}>{x.t} {x.s}</div>)}</pre>}</div>}</section></section>
}
const empty = (): TunnelDef => ({ id: '', name: '', kind: 'local', bind: '127.0.0.1', bindPort: 8080, toHost: 'localhost', toPort: 80, autoStart: false })
export function TunnelsPage({ list, raw, at, reload }: { list: Session[]; raw: Session[]; at: string; reload(): void }) {
  const ssh = list.filter((s) => s.kind === 'ssh'), [, redraw] = useState(0), [d, setD] = useState<TunnelDef>(empty), [via, setVia] = useState(at || ssh[0]?.id || ''), [more, setMore] = useState(false), [errs, setErrs] = useState<Record<string, string>>({}), [busy, setBusy] = useState('')
  useEffect(() => { const f = () => redraw((n) => n + 1); watchers.add(f); return () => { watchers.delete(f) } }, [])
  useEffect(() => { const w = tunnelWish.current; if (w) { tunnelWish.current = null; setD({ ...empty(), ...w, bindPort: w.toPort < 1024 ? w.toPort + 8000 : w.toPort }) } })
  // Saved onto the session as it is stored: what its group gives must not be written into it.
  const store = async (sid: string, f: (l: TunnelDef[]) => TunnelDef[]) => { const s = raw.find((x) => x.id === sid); if (!s) throw new Error('This session was deleted.'); await call('session_save', { session: { ...s, tunnels: f(s.tunnels) } }); reload() }
  const all = ssh.flatMap((s) => s.tunnels.map((t) => ({ s, t })))
  const flip = async (s: Session, t: TunnelDef) => { setBusy(t.id); setErrs(({ [t.id]: _, ...r }) => r); try { if (running.has(t.id)) await stopTunnel(t.id); else { if ((s.passwordId || s.passphraseId) && !(await ready())) return setBusy(''); await startTunnel(s.id, t) } } catch (e) { setErrs((x) => ({ ...x, [t.id]: String(e) })) } setBusy('') }
  const ends = (s: Session, t: TunnelDef): [string, string, string, string] => t.kind === 'local' ? ['This computer', `${t.bind || '127.0.0.1'}:${t.bindPort}`, t.toHost === 'localhost' ? s.name : 'There', `${t.toHost}:${t.toPort}`] : t.kind === 'remote' ? [s.name, `${t.bind || '127.0.0.1'}:${t.bindPort}`, 'This computer', `${t.toHost}:${t.toPort}`] : ['This computer', `SOCKS ${t.bindPort}`, 'Any site', `as ${s.name}`]
  const name = (t: TunnelDef) => t.name || (t.kind === 'dynamic' ? 'Browse' : t.kind === 'local' ? `Port ${t.toPort}` : `Offer ${t.toPort}`)
  const editing = !!d.id && all.some((x) => x.t.id === d.id)
  const submit = async () => { try { if (editing) { const was = all.find((x) => x.t.id === d.id)!; if (running.has(d.id)) await stopTunnel(d.id); if (was.s.id !== via) { await store(was.s.id, (l) => l.filter((x) => x.id !== d.id)); await store(via, (l) => [...l, d]) } else await store(via, (l) => l.map((x) => (x.id === d.id ? d : x))); setD(empty()); setMore(false) } else { const t = { ...d, id: crypto.randomUUID() }, s = list.find((x) => x.id === via)!; await store(via, (l) => [...l, t]); setD(empty()); setMore(false); await flip(s, t) } } catch (e) { bad(e) } }
  return <section className="sheet" aria-label="Tunnels"><h1>Tunnels</h1>
    {all.map(({ s, t }) => { const on = running.has(t.id), c = on ? lineOf(s) : 'var(--outline)', e = ends(s, t); return <div key={t.id} className="li wrap tunnel" aria-label={name(t)} role="group"><label className="ck"><input type="checkbox" disabled={busy === t.id} checked={on} aria-label={`${name(t)} on ${s.name}`} onChange={() => void flip(s, t)} /><span><strong>{name(t)}</strong><span className="muted">{busy === t.id ? 'Working…' : on ? 'On' : 'Off'}{t.autoStart ? ', starts with the session' : ''}</span></span></label>
      <span className="well">{e[0]}<span className="sub mono">{e[1]}</span></span><span aria-hidden className="pipe" style={{ background: c }} /><span className="well" style={{ borderColor: c }}>{s.name}{s.production && <span className="tag">production</span>}</span><span aria-hidden className="pipe" style={{ background: c }} /><span className="well">{e[2]}<span className="sub mono">{e[3]}</span></span><span className="grow" />
      <button className="flat" aria-label={`Edit ${name(t)}`} onClick={() => { setD(t); setVia(s.id); setMore(true) }}>Edit</button><button className="flat danger" aria-label={`Delete ${name(t)}`} disabled={on} onClick={async () => { if (await ui.confirm(`Delete ${name(t)}?`, `${e[0]} ${e[1]} to ${e[2]} ${e[3]}`, 'Delete', true)) await store(s.id, (l) => l.filter((x) => x.id !== t.id)).catch(bad) }}>Delete</button>{errs[t.id] && <p className="err full" role="alert">{errs[t.id]}</p>}</div> })}
    {!all.length && <p className="muted">No tunnels yet.</p>}
    <form className="bar ask" onSubmit={(e) => { e.preventDefault(); void submit() }}><label className="f">{editing ? 'Change the tunnel' : 'Add a tunnel'}<select value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value as TunnelDef['kind'] })}><option value="local">Reach a port on the server</option><option value="remote">Offer a port here to the server</option><option value="dynamic">Browse through the server</option></select></label>
      <label className="f">Through<select value={via} onChange={(e) => setVia(e.target.value)}>{!ssh.length && <option value="">No SSH host yet</option>}{ssh.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label className="f short">{d.kind === 'remote' ? 'Port there' : 'Port here'}<input type="number" min={1} max={65535} value={d.bindPort} onChange={(e) => setD({ ...d, bindPort: Number(e.target.value) })} /></label>
      {d.kind !== 'dynamic' && <><label className="f">{d.kind === 'remote' ? 'Address here' : 'Address there'}<input value={d.toHost} spellCheck={false} onChange={(e) => setD({ ...d, toHost: e.target.value })} /></label><label className="f short">To port<input type="number" min={1} max={65535} value={d.toPort} onChange={(e) => setD({ ...d, toPort: Number(e.target.value) })} /></label></>}
      {more && <><label className="f">Name<input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} /></label><label className="f">Who can use it (listen address)<input value={d.bind} spellCheck={false} onChange={(e) => setD({ ...d, bind: e.target.value })} /></label><label className="ck"><input type="checkbox" checked={d.autoStart} onChange={(e) => setD({ ...d, autoStart: e.target.checked })} /><span>Start when the session opens</span></label></>}
      <button className="primary" disabled={!via}>{editing ? 'Save' : 'Add and start'}</button><button type="button" className="flat" aria-expanded={more} onClick={() => { if (editing) setD(empty()); setMore(!more) }}>{editing ? 'Cancel' : more ? 'Less' : 'More'}</button></form>
    {/^(127\.|localhost$|::1$|$)/.test(d.bind) ? <p className="muted">Only {d.kind === 'remote' ? 'programs on the server' : 'this computer'} can use the port unless you choose otherwise.</p> : <p className="err">Other computers will be able to use this port.</p>}</section>
}
export interface Snip { id: string; name: string; text: string; raw?: boolean }
export function SnippetDrawer({ list, save, type, replay, many, record, recording, close }: { list: Snip[]; save(l: Snip[]): void; type(text: string): void; replay(s: Snip): void; many(text: string): void; record(): void; recording: boolean; close(): void }) {
  const [q, setQ] = useState(''), [at, setAt] = useState(''), [v, setV] = useState<Record<string, string>>({}), [ed, setEd] = useState<Snip | null>(null)
  const shown = list.filter((s) => !q.trim() || `${s.name}\n${s.raw ? '' : s.text}`.toLowerCase().includes(q.trim().toLowerCase()))
  const go = (s: Snip, f: (t: string) => void) => { const vars = snippetVars(s.text); if (vars.some((k) => !v[k]?.trim())) { if (at !== s.id) { setAt(s.id); setV({}) } else ui.notify('Fill in every field first.'); return } f(fillSnippet(s.text, v)); setAt('') }
  return <aside className="drawer" aria-label="Snippets"><div className="bar"><h2 className="grow">Snippets</h2><button className="flat" onClick={() => setEd({ id: '', name: '', text: '' })}>New</button><button className="flat" aria-label="Close snippets" onClick={close}>Close</button></div>
    {ed && <form className="col well" onSubmit={(e) => { e.preventDefault(); if (!ed.name.trim() || !ed.text) return; save(ed.id ? list.map((x) => (x.id === ed.id ? ed : x)) : [...list, { ...ed, id: crypto.randomUUID() }]); setEd(null) }}><label className="f">Name<input autoFocus value={ed.name} onChange={(e) => setEd({ ...ed, name: e.target.value })} /></label>{!ed.raw && <label className="f">Text<textarea rows={3} className="mono" spellCheck={false} value={ed.text} onChange={(e) => setEd({ ...ed, text: e.target.value })} /><span className="muted">{'{{name}}'} is asked for. Enter is yours, unless the text ends with a new line.</span></label>}<div className="bar"><button className="primary">{ed.id ? 'Save' : 'Add'}</button><button type="button" onClick={() => setEd(null)}>Cancel</button></div></form>}
    <input aria-label="Find a snippet" placeholder="Find a snippet" value={q} onChange={(e) => setQ(e.target.value)} />
    <div className="drawerList">{shown.map((s) => { const vars = s.raw ? [] : snippetVars(s.text), open = at === s.id; return <div key={s.id} className={open ? 'well col' : 'li'}>{open ? <><div><h3>{s.name}</h3><span className="muted mono">{s.text}</span></div>{vars.map((k, i) => <label key={k} className="f">{k}<input autoFocus={!i} value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go(s, type) } }} /></label>)}<div className="bar"><button className="primary" onClick={() => go(s, type)}>Type it</button><button onClick={() => go(s, (t) => many(t.replace(/\n+$/, '')))}>Run on many</button><button className="flat" onClick={() => setEd(s)}>Edit</button><button className="flat danger" onClick={() => { save(list.filter((x) => x !== s)); setAt('') }}>Delete</button></div></>
      : <><button className="lead grow" aria-expanded={false} title="Show" onClick={() => { setAt(s.id); setV({}) }}>{s.name}<span className="sub mono cut">{s.raw ? `Recorded, ${s.text.length} keys` : s.text}</span></button><button className="flat" aria-label={s.raw ? `Replay ${s.name}` : `Type ${s.name}`} onClick={() => (s.raw ? replay(s) : go(s, type))}>{s.raw ? 'Replay' : 'Type it'}</button>{s.raw && <button className="flat danger" aria-label={`Delete ${s.name}`} onClick={() => save(list.filter((x) => x !== s))}>×</button>}</>}</div> })}{!list.length && <p className="muted">Commands you use often. Type them with one click.</p>}</div>
    <button disabled={recording} onClick={record}>{recording ? 'Recording…' : 'Record what I type'}</button></aside>
}
export interface Doc { path: string; text: string; was: Stamp; crlf: boolean }
/** A server's text file in its own tab. */
export function Editor({ session, label, color, first, dirty }: { session: string; label: string; color: string; first: Doc; dirty(d: boolean): void }) {
  const c = useConn(session), [doc, setDoc] = useState(first), [text, setText] = useState(first.text), gut = useRef<HTMLPreElement>(null), busy = useRef(false)
  const changed = text !== doc.text
  useEffect(() => { dirty(changed) }, [changed])
  const n = text.split('\n').length, was = doc.text.split('\n'), diffs = changed ? Math.max(1, text.split('\n').filter((l, i) => l !== was[i]).length) : 0
  const save = async (force = false): Promise<void> => {
    if (!c.conn) return ui.notify('Not connected.')
    if (busy.current) return
    busy.current = true; const sent = text; let again = false
    try { const w = await call<Stamp>('file_write', { conn: c.conn, path: doc.path, text: doc.crlf ? sent.replace(/\r?\n/g, '\r\n') : sent, was: doc.was, force }); setDoc((d) => ({ ...d, text: sent, was: w })); ui.notify('Saved.') }
    catch (e) { const m = String(e); if (m.startsWith('changed:')) again = await ui.confirm('The file changed on the server', 'Someone or something else changed it since you opened it. Replace their version with yours?', 'Replace', true); else ui.notify(m) }
    busy.current = false; if (again) await save(true)
  }
  return <section className="sheet plain" aria-label={`Edit ${doc.path}`} style={{ borderTop: `2px solid ${color}` }}><div className="strip"><span className="mono grow cut">{label}:{doc.path}</span>{changed && <span className="warnText">{diffs} {diffs === 1 ? 'line' : 'lines'} not saved</span>}{!c.conn && <span className="muted">{c.err || 'Connecting…'}</span>}{c.err && <button onClick={c.again}>Connect again</button>}<button disabled={!changed} onClick={async () => { if (await ui.confirm('Undo all changes?', doc.path, 'Undo all', true)) setText(doc.text) }}>Undo all</button><button className="primary" disabled={!changed || !c.conn} onClick={() => void save()}>Save to {label}</button></div>
    <div className="code"><pre ref={gut} aria-hidden className="gutter mono">{Array.from({ length: n }, (_, i) => i + 1).join('\n')}</pre><textarea className="mono" wrap="off" spellCheck={false} value={text} aria-label="File text" onScroll={(e) => { if (gut.current) gut.current.scrollTop = e.currentTarget.scrollTop }} onChange={(e) => setText(e.target.value)} onKeyDown={(k) => { if ((k.ctrlKey || k.metaKey) && k.key === 's') { k.preventDefault(); void save() } }} /></div></section>
}
