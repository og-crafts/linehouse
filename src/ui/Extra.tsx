import { useEffect, useRef, useState } from 'react'
import { call, channel, hold, release, type Session } from '../core/api'
import { readWorkspaces, type Workspace } from '../core/extra'
import { matches, size } from '../core/text'
import { Modal, ready } from './Dialogs'
import { ui } from './state'
const bad = (e: unknown) => ui.notify(String(e))

export function Tools({ onClose }: { onClose(): void }) {
  const [host, setHost] = useState(''), [ports, setPorts] = useState('22,80,443,3389,5900,8000-8100'), [port, setPort] = useState(443), [mac, setMac] = useState(''), [bc, setBc] = useState(''), [res, setRes] = useState(''), [busy, setBusy] = useState(false)
  const jobId = useRef('')
  const go = async (what: string, f: () => Promise<string>) => { setBusy(true); setRes(`${what}…`); try { setRes(await f()) } catch (e) { setRes(String(e)) } setBusy(false) }
  const scan = () => go('Looking at ports', async () => { jobId.current = crypto.randomUUID(); const l = await call<number[]>('tool_scan', { host, ports, jobId: jobId.current, out: channel<[number, number]>(([a, n]) => setRes(`Looking at ports: ${a} of ${n}`)) }); return l.length ? `Open: ${l.join(', ')}` : 'No open ports found.' })
  return <Modal title="Network tools" onClose={onClose} wide><div className="grid"><label>Host<input value={host} spellCheck={false} onChange={(e) => setHost(e.target.value)} /></label><label>Port<input type="number" min={1} max={65535} value={port} onChange={(e) => setPort(Number(e.target.value))} /></label><label>Ports to look at<input value={ports} onChange={(e) => setPorts(e.target.value)} /></label></div>
    <div className="bar padTop"><button disabled={busy || !host} onClick={() => void go('Ping', async () => (await call<{ text: string }>('tool_run', { tool: 'ping', host })).text)}>Ping</button><button disabled={busy || !host} onClick={() => void go('Trace', async () => (await call<{ text: string }>('tool_run', { tool: 'trace', host })).text)}>Trace</button><button disabled={busy || !host} onClick={() => void go('Names', async () => (await call<string[]>('tool_dns', { host })).join('\n'))}>Look up name</button><button disabled={busy || !host} onClick={() => void go('Connecting', async () => (await call<(number | null)[]>('tool_reach', { host, port })).map((x) => (x === null ? 'no answer' : `${x} ms`)).join(', '))}>Connect time</button><button disabled={busy || !host} onClick={() => void scan()}>Open ports</button>{busy && jobId.current && <button onClick={() => void call('job_stop', { id: jobId.current })}>Stop</button>}</div>
    <div className="grid padTop"><label>Hardware address<input value={mac} placeholder="00:11:22:33:44:55" onChange={(e) => setMac(e.target.value)} /></label><label>Broadcast address<input value={bc} placeholder="255.255.255.255" onChange={(e) => setBc(e.target.value)} /></label><div className="end"><button disabled={!mac} onClick={() => void call('tool_wake', { mac, broadcast: bc }).then(() => setRes('Wake-up sent.'), (e) => setRes(String(e)))}>Wake computer</button></div></div>
    <pre className="detail mono" role="status">{res}</pre><p className="muted">Only look at computers you are allowed to check.</p><div className="end"><button onClick={onClose}>Close</button></div></Modal>
}
interface Srv { id: string; kind: string; port: number; dir: string; bind: string }
const servers: Srv[] = []
export function Servers({ onClose }: { onClose(): void }) {
  const [, redraw] = useState(0), [kind, setKind] = useState('http'), [bind, setBind] = useState('127.0.0.1'), [port, setPort] = useState(8080), [pw, setPw] = useState('')
  return <Modal title="Share a folder for a while" onClose={onClose}><p>Read only. It stops when you stop it or close the app.</p>
    <ul className="rows">{servers.map((s) => <li key={s.id} className="tun"><span>{s.kind === 'http' ? `http://${s.bind}:${s.port}/` : `TFTP on ${s.bind}:${s.port}`} <span className="muted">{s.dir}</span></span><button onClick={() => { void call('server_stop', { id: s.id }); servers.splice(servers.indexOf(s), 1); redraw((n) => n + 1) }}>Stop</button></li>)}</ul>
    <form className="grid" onSubmit={async (e) => { e.preventDefault(); try { const r = await call<[string, number, string] | null>('server_start', { kind, bind, port, password: pw }); if (r) servers.push({ id: r[0], port: r[1], dir: r[2], kind, bind }); setPw(''); redraw((n) => n + 1) } catch (x) { bad(x) } }}>
      <label>Kind<select value={kind} onChange={(e) => { setKind(e.target.value); setPort(e.target.value === 'http' ? 8080 : 6969) }}><option value="http">Web (HTTP)</option><option value="tftp">TFTP (no sign-in, unencrypted)</option></select></label><label>Who can connect<select value={bind} onChange={(e) => setBind(e.target.value)}><option value="127.0.0.1">This computer only</option><option value="0.0.0.0">Other computers on the network</option></select></label><label>Port<input type="number" min={0} max={65535} value={port} onChange={(e) => setPort(Number(e.target.value))} /></label>{kind === 'http' && <label>Password (user: linehouse)<input type="password" autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} /></label>}
      {bind !== '127.0.0.1' && <p className="err">{kind === 'tftp' ? 'Anyone who can reach this computer can read the folder.' : 'The password and the files travel unencrypted.'}</p>}<div className="end"><button type="button" onClick={onClose}>Close</button><button className="primary">Choose folder and start…</button></div></form></Modal>
}
export function Keys({ list, onClose }: { list: Session[]; onClose(): void }) {
  const [keys, setKeys] = useState<[string, string][]>([]), [name, setName] = useState('id_ed25519_linehouse'), [comment, setComment] = useState(''), [pp, setPp] = useState(''), [to, setTo] = useState<Record<string, string>>({})
  const load = () => call<[string, string][]>('key_list').then(setKeys, bad)
  useEffect(() => { void load() }, [])
  const put = async (line: string, s?: Session) => { if (!s) return; if ((s.passwordId || s.passphraseId) && !(await ready())) return; try { const c = await hold(s.id); try { await call('key_install', { conn: c.conn, line }); ui.notify(`Added to ${s.name}. Set it as the session's private key to use it.`) } finally { release(s.id, c.conn) } } catch (e) { bad(e) } }
  const ssh = list.filter((s) => s.kind === 'ssh')
  return <Modal title="Keys" onClose={onClose} wide><ul className="rows scroll">{keys.map(([n, l]) => <li key={n} className="tun"><span className="mono" title={l}>{n}</span><button onClick={() => void navigator.clipboard.writeText(l).then(() => ui.notify('Public key copied.'), bad)}>Copy public key</button><select aria-label={`Server for ${n}`} style={{ width: 160 }} value={to[n] ?? ''} onChange={(e) => setTo({ ...to, [n]: e.target.value })}><option value="">Choose a server</option>{ssh.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select><button disabled={!to[n]} onClick={() => void put(l, ssh.find((s) => s.id === to[n]))}>Add to server</button></li>)}{!keys.length && <li className="muted">No keys in ~/.ssh yet.</li>}</ul>
    <form className="grid" onSubmit={(e) => { e.preventDefault(); call('key_generate', { name, comment, passphrase: pp }).then(() => { setPp(''); ui.notify('Key made.'); void load() }, bad) }}><label>File name in ~/.ssh<input value={name} onChange={(e) => setName(e.target.value)} /></label><label>Comment<input value={comment} onChange={(e) => setComment(e.target.value)} /></label><label>Passphrase<input type="password" autoComplete="new-password" value={pp} placeholder="Empty: anyone with the file can use it" onChange={(e) => setPp(e.target.value)} /></label><div className="end"><button type="button" onClick={onClose}>Close</button><button className="primary">Make a key</button></div></form></Modal>
}
type Got = { code: number | null; text: string } | { err: string } | 'wait'
export function RunMany({ list, onClose }: { list: Session[]; onClose(): void }) {
  const [q, setQ] = useState(''), [cmd, setCmd] = useState(''), [off, setOff] = useState<Set<string>>(new Set()), [got, setGot] = useState<Record<string, Got>>({}), [busy, setBusy] = useState(false)
  const shown = q.trim() ? list.filter((s) => s.kind === 'ssh' && matches(q, s)) : [], on = shown.filter((s) => !off.has(s.id))
  const run = async () => {
    const prod = on.filter((s) => s.production)
    if (prod.length && !(await ui.confirm('Run on production servers?', `${cmd}\n\n${prod.map((s) => s.name).join('\n')}`, 'Run', true))) return
    if (on.some((s) => s.passwordId || s.passphraseId) && !(await ready())) return
    setBusy(true); setGot(Object.fromEntries(on.map((s) => [s.id, 'wait' as Got]))); const todo = [...on]
    const one = async () => { for (let s = todo.shift(); s; s = todo.shift()) { const id = s.id; let g: Got; try { const c = await hold(id); try { const [code, text] = await call<[number | null, string]>('run_command', { conn: c.conn, command: cmd }); g = { code, text } } finally { release(id, c.conn) } } catch (e) { g = { err: String(e) } } setGot((x) => ({ ...x, [id]: g })) } }
    await Promise.all(Array.from({ length: 6 }, one)); setBusy(false)
  }
  return <Modal title="Run on several servers" onClose={onClose} wide><div className="grid"><label>Servers (name, folder, tag or /regex/)<input value={q} disabled={busy} onChange={(e) => { setQ(e.target.value); setOff(new Set()) }} /></label><label>Command<input className="mono" value={cmd} spellCheck={false} onChange={(e) => setCmd(e.target.value)} /></label></div>
    <ul className="rows scroll">{shown.map((s) => { const g = got[s.id]; return <li key={s.id}><label className="pick"><input type="checkbox" disabled={busy} checked={!off.has(s.id)} onChange={() => setOff((o) => { const n = new Set(o); if (!n.delete(s.id)) n.add(s.id); return n })} /> {s.name}{s.production && <span className="tag">production</span>} <span className="muted">{g === 'wait' ? 'running…' : g && 'err' in g ? g.err : g ? (g.code === 0 ? 'done' : `exit code ${g.code ?? 'unknown'}`) : ''}</span></label>{g && g !== 'wait' && 'text' in g && g.text && <pre className="detail mono out">{g.text.slice(0, 20000)}</pre>}</li> })}</ul>
    <div className="end"><button onClick={onClose}>Close</button><button className="primary" disabled={busy || !cmd || !on.length} onClick={() => void run()}>Run on {on.length}</button></div></Modal>
}
export function Logs({ onClose }: { onClose(): void }) {
  const [l, setL] = useState<{ name: string; size: number }[]>([]), [at, setAt] = useState(''), [t, setT] = useState(''), [q, setQ] = useState('')
  const load = () => call<{ name: string; size: number }[]>('log_list').then(setL, bad)
  useEffect(() => { void load() }, [])
  const lines = q ? t.split('\n').filter((x) => x.toLowerCase().includes(q.toLowerCase())) : t.split('\n')
  return <Modal title="Session logs" onClose={onClose} wide>{!l.length && <p className="muted">No logs yet. Turn on “Keep a log” in a session.</p>}<ul className="rows scroll">{l.map((x) => <li key={x.name} className="tun"><span>{x.name} <span className="muted">{size(x.size)}</span></span><button onClick={() => call<string>('log_read', { name: x.name }).then((v) => { setAt(x.name); setT(v) }, bad)}>Open</button><button className="icon" aria-label={`Delete ${x.name}`} onClick={async () => { if (await ui.confirm('Delete this log?', x.name, 'Delete', true)) { await call('log_delete', { name: x.name }).catch(bad); if (at === x.name) setAt(''); void load() } }}>×</button></li>)}</ul>
    {at && <><label>Show lines with<input value={q} onChange={(e) => setQ(e.target.value)} /></label><pre className="detail mono out" tabIndex={0} aria-label={at}>{lines.slice(-5000).join('\n')}</pre></>}<div className="end"><button onClick={onClose}>Close</button></div></Modal>
}
export function Sync({ onDone }: { onDone(): void }) {
  const [dir, setDir] = useState<string | null>(null), [m, setM] = useState('')
  useEffect(() => { void call<string | null>('sync_state').then(setDir, bad) }, [])
  const run = () => call<{ sent: number; received: number; removed: number; copies: string[]; unreadable: string[] } | null>('sync_run').then((r) => { if (r) setM(`${r.sent} sent, ${r.received} received, ${r.removed} removed${r.copies.length ? `. Changed in both places, both kept: ${r.copies.join(', ')}` : ''}${r.unreadable.length ? `. Not readable: ${r.unreadable.length}` : ''}.`); onDone() }, (e) => setM(String(e)))
  return <fieldset><legend>Shared folder</legend><p className="muted">Keeps sessions the same on your computers through a folder you already sync. Passwords are never put there.</p><p>{dir ?? 'Off'}</p><div className="bar"><button onClick={() => void call<string | null>('sync_choose').then((d) => { if (d) { setDir(d); void run() } }, bad)}>Choose folder…</button>{dir && <><button onClick={() => void run()}>Sync now</button><button onClick={() => void call('sync_off').then(() => setDir(null), bad)}>Turn off</button></>}</div><p role="status">{m}</p></fieldset>
}
export function Workspaces({ current, open, onClose }: { current(): Workspace['tabs']; open(w: Workspace): void; onClose(): void }) {
  const [l, setL] = useState<Workspace[]>([]), [n, setN] = useState('')
  useEffect(() => { void call<unknown>('doc_get', { name: 'workspaces' }).then((v) => setL(readWorkspaces(v)), bad) }, [])
  const save = (x: Workspace[]) => { setL(x); void call('doc_set', { name: 'workspaces', value: x }).catch(bad) }
  return <Modal title="Workspaces" onClose={onClose}><p>A saved set of tabs and splits. Opening one connects again; programs go on only where tmux keeps them.</p><ul className="rows scroll">{l.map((w) => <li key={w.id} className="tun"><span>{w.name} <span className="muted">{w.tabs.length} tabs</span></span><button onClick={() => { open(w); onClose() }}>Open</button><button className="icon" aria-label={`Delete ${w.name}`} onClick={() => save(l.filter((x) => x !== w))}>×</button></li>)}</ul><form className="col" onSubmit={(e) => { e.preventDefault(); const tabs = current(); if (!tabs.length) return ui.notify('Open some tabs first.'); if (n.trim()) { save([...l.filter((x) => x.name !== n.trim()), { id: crypto.randomUUID(), name: n.trim(), tabs }]); setN('') } }}><label>Save the open tabs as<input value={n} onChange={(e) => setN(e.target.value)} /></label><div className="end"><button type="button" onClick={onClose}>Close</button><button className="primary">Save</button></div></form></Modal>
}
export interface Target { id: string; title: string; production: boolean; tags: string[]; folder: string; write(d: string): void }
/** One line typed into many terminals. */
export function CommandBar({ targets, onClose }: { targets(): Target[]; onClose(): void }) {
  const [q, setQ] = useState(''), [t, setT] = useState('')
  const pick = () => targets().filter((x) => !q.trim() || matches(q, { name: x.title, host: '', user: '', folder: x.folder, tags: x.tags }))
  const to = pick()
  const send = async () => { const l = pick(), prod = l.filter((x) => x.production); if (!t || !l.length) return; if (prod.length && !(await ui.confirm('Send to production servers?', `${t}\n\n${l.map((x) => x.title).join('\n')}`, 'Send', true))) return; l.forEach((x) => x.write(t + '\r')); setT('') }
  return <form className="cmd" aria-label="Command bar" onSubmit={(e) => { e.preventDefault(); void send() }}><input className="who" value={q} onChange={(e) => setQ(e.target.value)} placeholder="All open terminals" aria-label="Which terminals: name, folder or tag" /><input className="mono" value={t} onChange={(e) => setT(e.target.value)} aria-label="Command" placeholder="Command" spellCheck={false} /><button className="primary" disabled={!t || !to.length} title={to.map((x) => x.title).join(', ')}>Send to {to.length}</button><button type="button" className="icon" aria-label="Close command bar" onClick={onClose}>×</button></form>
}
