import { useEffect, useRef, useState } from 'react'
import { call, channel, dropped, hold, release, type Entry, type Stamp } from '../core/api'
import { perms, size } from '../core/text'
import { ui } from './state'
const join = (d: string, n: string) => (d.endsWith('/') ? d + n : `${d}/${n}`)
interface Job { id: string; name: string; at: number; of: number; err?: string }
export function Files({ session }: { session: string }) {
  const [conn, setConn] = useState(''), [dir, setDir] = useState(''), [list, setList] = useState<Entry[]>([]), [err, setErr] = useState(''), [sel, setSel] = useState(''), [jobs, setJobs] = useState<Job[]>([]), [edit, setEdit] = useState<{ path: string; text: string; was: Stamp; dirty: boolean; crlf: boolean } | null>(null)
  const [again, setAgain] = useState(0), turn = useRef(0)
  useEffect(() => { const f = (s: string) => { if (s === session) { setConn(''); setErr('The connection dropped.'); setTimeout(() => setAgain((n) => n + 1), 3000) } }; dropped.add(f); return () => { dropped.delete(f) } }, [session])
  useEffect(() => { let on = true, mine = ''; hold(session).then(async (c) => { if (!on) return release(session, c.conn); mine = c.conn; setErr(''); setConn(c.conn); if (dir) return; const p = await call<string>('file_real', { conn: c.conn, path: '.' }); if (on) { const l = await call<Entry[]>('file_list', { conn: c.conn, path: p }); if (on) { setDir(p); setList(l) } } }).catch((e) => on && setErr(String(e))); return () => { on = false; if (mine) release(session, mine) } }, [session, again])
  // The folder changes only together with its list, so a button can never act on a name from another folder.
  const load = (d = dir) => { const n = ++turn.current; return call<Entry[]>('file_list', { conn, path: d }).then((l) => { if (n !== turn.current) return; setList(l); setDir(d); setSel(''); setErr('') }, (e) => { if (n === turn.current) setErr(String(e)) }) }
  useEffect(() => { if (conn && dir) void load() }, [conn])
  const tryIt = async (f: () => Promise<unknown>) => { try { await f(); await load() } catch (e) { ui.notify(String(e)) } }
  const up = () => void load(dir.replace(/\/[^/]+\/?$/, '') || '/')
  const run = async (cmd: string, name: string, args: Record<string, unknown>) => {
    const id = crypto.randomUUID(), patch = (p: Partial<Job>) => setJobs((j) => j.map((x) => (x.id === id ? { ...x, ...p } : x)))
    setJobs((j) => [...j, { id, name, at: 0, of: 0 }])
    try { const r = await call<unknown>(cmd, { conn, jobId: id, out: channel<[number, number]>(([at, of]) => patch({ at, of })), ...args }); setJobs((j) => j.filter((x) => x.id !== id)); return r } catch (e) { patch({ err: String(e) }) }
  }
  const open = async (e: Entry) => { if (e.dir) return void load(join(dir, e.name)); try { const p = join(dir, e.name); const [text, was] = await call<[string, Stamp]>('file_read', { conn, path: p }); setEdit({ path: p, text, was, dirty: false, crlf: /\r\n/.test(text) && !/[^\r]\n/.test(text) }) } catch (x) { ui.notify(String(x)) } }
  const save = async (force = false) => {
    if (!edit) return
    const sent = edit.text
    try { const was = await call<Stamp>('file_write', { conn, path: edit.path, text: edit.crlf ? sent.replace(/\r?\n/g, '\r\n') : sent, was: edit.was, force }); setEdit((x) => x && { ...x, was, dirty: x.text !== sent }); ui.notify('Saved.') }
    catch (e) { const m = String(e); if (m.startsWith('changed:')) { if (await ui.confirm('The file changed on the server', 'Someone or something else changed it since you opened it. Replace their version with yours?', 'Replace', true)) await save(true) } else ui.notify(m) }
  }
  const e = list.find((x) => x.name === sel)
  return (
    <section className="files" aria-label="Remote files">
      <form className="path" onSubmit={(x) => { x.preventDefault(); const v = new FormData(x.currentTarget).get('p') as string; void load(v) }}><button type="button" className="icon" aria-label="Parent folder" onClick={up}>↑</button><input name="p" key={dir} defaultValue={dir} aria-label="Folder" spellCheck={false} /><button type="button" className="icon" aria-label="Refresh" onClick={() => void load()}>⟳</button></form>
      <div className="bar">
        <button disabled={!conn} onClick={async () => { const x = await run('file_upload', 'Upload', { dir, overwrite: false }); if (x) void load() }}>Upload…</button>
        <button disabled={!conn} onClick={async () => { const x = await run('file_upload_tree', 'Upload folder', { dir }); if (typeof x === 'number') { if (x) ui.notify(`${x} links were not uploaded.`); void load() } }}>Upload folder…</button>
        <button disabled={!e} onClick={async () => { if (!e) return; if (!e.dir) return void run('file_download', e.name, { path: join(dir, e.name) }); const x = await run('file_download_tree', e.name, { path: join(dir, e.name) }); if (x) ui.notify(`${x} links were not downloaded.`) }}>Download…</button>
        <button disabled={!conn} onClick={async () => { const n = await ui.prompt('New folder', 'Name'); if (n) await tryIt(() => call('file_mkdir', { conn, path: join(dir, n) })) }}>New folder</button>
        <button disabled={!e} onClick={async () => { const n = e && await ui.prompt('Rename', 'New name', e.name); if (e && n && n !== e.name) await tryIt(() => call('file_rename', { conn, from: join(dir, e.name), to: join(dir, n) })) }}>Rename</button>
        <button disabled={!e} onClick={async () => { const v = e && await ui.prompt('Permissions', 'Octal, such as 644', e.mode.toString(8)); if (e && v) { if (/^[0-7]{3,4}$/.test(v)) await tryIt(() => call('file_chmod', { conn, path: join(dir, e.name), mode: parseInt(v, 8) })); else ui.notify('Enter three or four digits from 0 to 7.') } }}>Permissions</button>
        <button className="danger" disabled={!e} onClick={async () => { if (!e) return; const tree = e.dir && !e.link, p = join(dir, e.name); if (!(await ui.confirm(`Delete ${e.name}?`, tree ? `The folder ${p} and everything in it is deleted from the server. This cannot be undone.` : `${p} is deleted from the server. This cannot be undone.`, 'Delete', true))) return; if (tree) { await run('file_remove_tree', `Delete ${e.name}`, { path: p }); void load() } else await tryIt(() => call('file_remove', { conn, path: p })) }}>Delete</button>
      </div>
      {err && <p className="err" role="alert">{err}</p>}
      <ul className="rows" aria-label={`Files in ${dir}`}>{list.map((x) => <li key={x.name}><button className={x.name === sel ? 'on' : ''} aria-pressed={x.name === sel} onClick={() => setSel(x.name)} onDoubleClick={() => void open(x)} onKeyDown={(k) => { if (k.key === 'Enter') { k.preventDefault(); void open(x) } }}><span className="ico" aria-hidden>{x.dir ? '▸' : x.link ? '↗' : '·'}</span><span className="nm">{x.name}</span><span className="muted">{x.dir ? '' : size(x.size)}</span><span className="muted mono">{perms(x.mode)}</span></button></li>)}</ul>
      {jobs.map((j) => <div key={j.id} className="job"><span>{j.name}</span>{j.err ? <span className="err" role="alert">{j.err}</span> : <progress value={j.at} max={j.of || 1} aria-label={j.name} />}<button onClick={() => { if (j.err) setJobs((l) => l.filter((x) => x.id !== j.id)); else void call('job_stop', { id: j.id }) }}>{j.err ? 'Dismiss' : 'Stop'}</button></div>)}
      {edit && <div className="editor" role="dialog" aria-label={`Edit ${edit.path}`}><div className="bar"><b className="mono">{edit.path}{edit.dirty ? ' •' : ''}</b><span className="grow" /><button className="primary" onClick={() => void save()}>Save</button><button onClick={async () => { if (!edit.dirty || await ui.confirm('Close without saving?', edit.path, 'Close', true)) setEdit(null) }}>Close</button></div><textarea spellCheck={false} value={edit.text} onChange={(x) => setEdit({ ...edit, text: x.target.value, dirty: true })} onKeyDown={(k) => { if ((k.ctrlKey || k.metaKey) && k.key === 's') { k.preventDefault(); void save() } }} aria-label="File text" /></div>}
    </section>
  )
}
