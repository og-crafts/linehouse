import { useEffect, useRef, useState } from 'react'
import { call, channel, dropped, hold, release, type Entry, type Stamp } from '../core/api'
import { arrange, cdLine, when, type Sort } from '../core/host'
import { perms, size } from '../core/text'
import { ui } from './state'
import { IconBtn } from './Workbench'
const join = (d: string, n: string) => (d.endsWith('/') ? d + n : `${d}/${n}`)
interface Job { id: string; name: string; at: number; of: number; err?: string }
/** The server's files. With `follow`, the folder moves with the terminal; moving around here never moves the terminal. */
export function Files({ session, label, color, cwd, follow, setFollow, hidden, setHidden, type, link }: { session: string; label: string; color: string; cwd: string; follow: boolean; setFollow(v: boolean): void; hidden: boolean; setHidden(v: boolean): void; type(text: string): void; /** The terminal's connection: a new one means the host is back. */ link: string }) {
  const [conn, setConn] = useState(''), [dir, setDir] = useState(''), [list, setList] = useState<Entry[]>([]), [err, setErr] = useState(''), [sel, setSel] = useState(''), [jobs, setJobs] = useState<Job[]>([]), [edit, setEdit] = useState<{ path: string; text: string; was: Stamp; dirty: boolean; crlf: boolean } | null>(null)
  const [sort, setSort] = useState<Sort>({ by: 'name', down: false })
  const [again, setAgain] = useState(0), turn = useRef(0), went = useRef('')
  useEffect(() => { const f = (s: string) => { if (s === session) { setConn(''); setErr('The connection dropped. Files come back with it.') } }; dropped.add(f); return () => { dropped.delete(f) } }, [session])
  useEffect(() => {
    let on = true, mine = ''
    hold(session).then(async (c) => {
      if (!on) return release(session, c.conn)
      mine = c.conn; setErr(''); setConn(c.conn)
      if (dir) return
      const n = ++turn.current, show = async (d: string) => { const l = await call<Entry[]>('file_list', { conn: c.conn, path: d }); if (on && n === turn.current) { setDir(d); setList(l) } }
      const home = async () => show(await call<string>('file_real', { conn: c.conn, path: '.' }))
      // A folder the shell may be in but not list: start at home instead.
      if (follow && cwd) { went.current = cwd; await show(cwd).catch(home) } else await home()
    }).catch((e) => on && setErr(String(e)))
    return () => { on = false; if (mine) release(session, mine) }
  }, [session, again])
  useEffect(() => { if (link && !conn) setAgain((n) => n + 1) }, [link])
  // The folder changes only together with its list, so a button can never act on a name from another folder.
  const load = (d = dir) => { const n = ++turn.current; return call<Entry[]>('file_list', { conn, path: d }).then((l) => { if (n !== turn.current) return; setList(l); setDir(d); setSel(''); setErr('') }, (e) => { if (n === turn.current) setErr(String(e)) }) }
  useEffect(() => { if (conn && dir) void load() }, [conn])
  // Only when the terminal's folder changes: browsing elsewhere meanwhile is left alone.
  useEffect(() => { if (!follow) went.current = ''; else if (conn && cwd && cwd !== went.current) { went.current = cwd; void load(cwd) } }, [conn, follow, cwd])
  useEffect(() => setSel(''), [hidden])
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
  const e = list.find((x) => x.name === sel), shown = arrange(list, sort, hidden)
  const head = (by: Sort['by'], t: string, c: string) => <button className={c} aria-label={`${t}, ${sort.by === by ? (sort.down ? 'sorted down' : 'sorted up') : 'not sorted'}`} onClick={() => setSort({ by, down: sort.by === by && !sort.down })}>{t}{sort.by === by ? (sort.down ? ' ↓' : ' ↑') : ''}</button>
  return (
    <section className="files" aria-label="Remote files">
      <div className="fhead"><span aria-hidden className="dot" style={{ background: color }} /><b>{label}</b><span className="muted">SFTP</span></div>
      <div className="acts" role="toolbar" aria-label="File actions">
        <IconBtn n="home" label="Home folder" disabled={!conn || !dir} onClick={() => void call<string>('file_real', { conn, path: '.' }).then(load, (x) => setErr(String(x)))} /><IconBtn n="refresh" label="Refresh" disabled={!conn || !dir} onClick={() => void load()} />
        <IconBtn n="upload" label="Upload files" disabled={!conn || !dir} onClick={async () => { const x = await run('file_upload', 'Upload', { dir, overwrite: false }); if (x) void load() }} />
        <IconBtn n="uploadDir" label="Upload folder" disabled={!conn || !dir} onClick={async () => { const x = await run('file_upload_tree', 'Upload folder', { dir }); if (typeof x === 'number') { if (x) ui.notify(`${x} links were not uploaded.`); void load() } }} />
        <IconBtn n="download" label="Download" disabled={!conn || !e} onClick={async () => { if (!e) return; if (!e.dir) return void run('file_download', e.name, { path: join(dir, e.name) }); const x = await run('file_download_tree', e.name, { path: join(dir, e.name) }); if (x) ui.notify(`${x} links were not downloaded.`) }} />
        <IconBtn n="newDir" label="New folder" disabled={!conn || !dir} onClick={async () => { const n = await ui.prompt('New folder', 'Name'); if (n) await tryIt(() => call('file_mkdir', { conn, path: join(dir, n) })) }} />
        <IconBtn n="newFile" label="New file" disabled={!conn || !dir} onClick={async () => { const n = await ui.prompt('New file', 'Name'); if (n) await tryIt(() => call('file_create', { conn, path: join(dir, n) })) }} />
        <IconBtn n="rename" label="Rename" disabled={!conn || !e} onClick={async () => { const n = e && await ui.prompt('Rename', 'New name', e.name); if (e && n && n !== e.name) await tryIt(() => call('file_rename', { conn, from: join(dir, e.name), to: join(dir, n) })) }} />
        <IconBtn n="lock" label="Permissions" disabled={!conn || !e} onClick={async () => { const v = e && await ui.prompt(`Permissions of ${e.name} (now ${perms(e.mode)})`, 'Octal, such as 644', e.mode.toString(8)); if (e && v) { if (/^[0-7]{3,4}$/.test(v)) await tryIt(() => call('file_chmod', { conn, path: join(dir, e.name), mode: parseInt(v, 8) })); else ui.notify('Enter three or four digits from 0 to 7.') } }} />
        <IconBtn n="bin" label="Delete" disabled={!conn || !e} onClick={async () => { if (!e) return; const tree = e.dir && !e.link, p = join(dir, e.name); if (!(await ui.confirm(`Delete ${e.name}?`, tree ? `The folder ${p} and everything in it is deleted from the server. This cannot be undone.` : `${p} is deleted from the server. This cannot be undone.`, 'Delete', true))) return; if (tree) { await run('file_remove_tree', `Delete ${e.name}`, { path: p }); void load() } else await tryIt(() => call('file_remove', { conn, path: p })) }} />
        <IconBtn n="eye" label="Show hidden files" aria-pressed={hidden} onClick={() => setHidden(!hidden)} />
      </div>
      <form className="path" onSubmit={(x) => { x.preventDefault(); const v = new FormData(x.currentTarget).get('p') as string; void load(v) }}><IconBtn n="up" label="Parent folder" onClick={up} /><input name="p" key={dir} defaultValue={dir} aria-label="Folder" spellCheck={false} className="mono" /></form>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="cols">{head('name', 'Name', 'nm')}{head('size', 'Size', 'c1')}{head('modified', 'Changed', 'c2')}</div>
      <ul className="rows" aria-label={`Files in ${dir}`}>{shown.map((x) => <li key={x.name}><button className={x.name === sel ? 'on' : ''} title={`${x.name}\n${perms(x.mode)}`} aria-pressed={x.name === sel} onClick={() => setSel(x.name)} onDoubleClick={() => void open(x)} onKeyDown={(k) => { if (k.key === 'Enter') { k.preventDefault(); void open(x) } }}><span className={x.dir ? 'sq d' : x.link ? 'sq l' : 'sq'} aria-hidden /><span className="nm">{x.name}</span><span className="muted c1">{x.dir ? '' : size(x.size)}</span><span className="muted c2">{when(x.modified)}</span></button></li>)}
        {conn && !shown.length && !err && <li className="muted pad">{list.length ? 'Only hidden files here.' : 'This folder is empty.'}</li>}</ul>
      {jobs.map((j) => <div key={j.id} className="job"><span>{j.name}</span>{j.err ? <span className="err" role="alert">{j.err}</span> : <progress value={j.at} max={j.of || 1} aria-label={j.name} />}<button onClick={() => { if (j.err) setJobs((l) => l.filter((x) => x.id !== j.id)); else void call('job_stop', { id: j.id }) }}>{j.err ? 'Dismiss' : 'Stop'}</button></div>)}
      <div className="follow"><label className="pick"><input type="checkbox" checked={follow} onChange={(x) => setFollow(x.target.checked)} /> Follow the terminal</label><span className="grow" /><button className="flat" disabled={!dir || !link || dir === cwd} title="Types the cd command in the terminal. Press Enter there to run it." onClick={() => { const c = cdLine(dir); if (c) type(c); else ui.notify('This folder name cannot be typed safely.') }}>cd here</button></div>
      {edit && <div className="editor" role="dialog" aria-label={`Edit ${edit.path}`}><div className="bar"><b className="mono">{edit.path}{edit.dirty ? ' •' : ''}</b><span className="grow" /><button className="primary" onClick={() => void save()}>Save</button><button onClick={async () => { if (!edit.dirty || await ui.confirm('Close without saving?', edit.path, 'Close', true)) setEdit(null) }}>Close</button></div><textarea spellCheck={false} value={edit.text} onChange={(x) => setEdit({ ...edit, text: x.target.value, dirty: true })} onKeyDown={(k) => { if ((k.ctrlKey || k.metaKey) && k.key === 's') { k.preventDefault(); void save() } }} aria-label="File text" /></div>}
    </section>
  )
}
