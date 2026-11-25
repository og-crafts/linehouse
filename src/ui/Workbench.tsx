import { useEffect, useRef, useState } from 'react'
import { call, type Session } from '../core/api'
import type { Row } from '../core/find'
import { lineOf, status, type Reading, type Stats } from '../core/host'
import { keepFocus } from './state'

const D = {
  plus: 'M12 5v14M5 12h14', files: 'M3 6h6l2 2h10v11H3z', many: 'M12 20V9M12 13L5 7M12 13l7-6M5 4v3h3M19 4v3h-3', tunnel: 'M3 18v-4a9 9 0 0 1 18 0v4M8 18v-4a4 4 0 0 1 8 0v4', snip: 'M8 6l-5 6 5 6M16 6l5 6-5 6',
  key: 'M14 10a4 4 0 1 0-3 3l2 2h2v2h2v2h3v-3z', spaces: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z', log: 'M5 4h14v16H5zM9 9h6M9 13h6', tools: 'M14 6a4 4 0 0 0 5 5l-9 9-4-4 9-9z', more: 'M5 12h.01M12 12h.01M19 12h.01', gear: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  up: 'M12 19V6M6 12l6-6 6 6', home: 'M4 11l8-7 8 7v9H4z', refresh: 'M20 12a8 8 0 1 1-3-6M20 4v5h-5', upload: 'M12 16V4M7 9l5-5 5 5M4 20h16', uploadDir: 'M3 6h6l2 2h10v11H3zM12 17v-6M9 13l3-3 3 3', download: 'M12 4v12M7 11l5 5 5-5M4 20h16', newDir: 'M3 6h6l2 2h10v11H3zM12 11v5M9.500 13.500h5', newFile: 'M6 3h8l4 4v14H6zM12 11v6M9 14h6',
  rename: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4', lock: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3', bin: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13', eye: 'M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12zM12 9.500a2.500 2.500 0 1 0 .01 0', side: 'M4 5h16v14H4zM10 5v14', win: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6', close: 'M6 6l12 12M18 6L6 18',
}
export type IconName = keyof typeof D
export const Icon = ({ n, s = 17 }: { n: IconName; s?: number }) => <svg aria-hidden width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={n === 'more' ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round"><path d={D[n]} /></svg>
export const IconBtn = ({ n, label, ...p }: { n: IconName; label: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) => <button type="button" {...p} className={`ic ${p.className ?? ''}`} aria-label={label} title={label}><Icon n={n} /></button>

export interface Tool { name: string; icon: IconName; go(): void; on?: boolean; off?: boolean }
export function TopBar({ find, tools, more, settings, settingsOn }: { find(q: string): Row[]; tools: Tool[]; more: [string, () => void][]; settings(): void; settingsOn: boolean }) {
  const [q, setQ] = useState(''), [at, setAt] = useState(0), [on, setOn] = useState(false), field = useRef<HTMLInputElement>(null)
  const rows = q.trim() && on ? find(q) : [], cur = Math.min(at, rows.length - 1)
  useEffect(() => { const f = (e: KeyboardEvent) => { if ((e.ctrlKey && e.shiftKey || e.metaKey) && e.key.toLowerCase() === 'p') { e.preventDefault(); e.stopPropagation(); field.current?.focus(); field.current?.select() } }; addEventListener('keydown', f, true); return () => removeEventListener('keydown', f, true) }, [])
  const run = (r?: Row) => { if (!r) return; setQ(''); setOn(false); field.current?.blur(); r.go() }
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const out = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }, esc = (e: KeyboardEvent) => { const l = [...(box.current?.querySelectorAll<HTMLElement>('.menu button') ?? [])], i = l.indexOf(document.activeElement as HTMLElement); if (e.key === 'Escape') { setOpen(false); box.current?.querySelector('button')?.focus() } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); l[(i + (e.key === 'ArrowDown' ? 1 : l.length - 1) + l.length) % l.length]?.focus() } }, blur = () => setOpen(false)
    box.current?.querySelector<HTMLElement>('.menu button')?.focus()
    addEventListener('pointerdown', out, true); addEventListener('keydown', esc, true); addEventListener('blur', blur)
    return () => { removeEventListener('pointerdown', out, true); removeEventListener('keydown', esc, true); removeEventListener('blur', blur) }
  }, [open])
  return (
    <header className="top card">
      <form role="search" className="findBox" onSubmit={(e) => { e.preventDefault(); run(rows[cur]) }}><input ref={field} className="search" role="combobox" aria-expanded={rows.length > 0} aria-controls="found" aria-activedescendant={rows.length ? `found${cur}` : undefined} value={q} onFocus={() => setOn(true)} onBlur={() => setOn(false)} onChange={(e) => { setQ(e.target.value); setAt(0); setOn(true) }} onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (rows.length) setAt((cur + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length) } else if (e.key === 'Escape') { setQ(''); field.current?.blur() } }} placeholder="Find, or user@host" aria-label="Find a session or type user@host" title="Ctrl+Shift+P" spellCheck={false} />
        {rows.length > 0 && <div id="found" role="listbox" aria-label="Found" className="found" onMouseDown={(e) => e.preventDefault()}>{rows.map((r, i) => <div key={r.key} id={`found${i}`} role="option" aria-selected={i === cur} className={i === cur ? 'foundRow on' : 'foundRow'} onClick={() => run(r)}><span aria-hidden className="stripe" style={{ background: r.color }} /><span className="grow cut">{r.name} <span className="muted">{r.sub}</span></span><span className="muted">{r.act}</span></div>)}</div>}</form>
      <div className="tools" role="toolbar" aria-label="Tools" onMouseDown={keepFocus}>
        {tools.map((t) => <button key={t.name} className="tool" title={t.name} aria-label={t.name} aria-pressed={t.on} disabled={t.off} onClick={t.go}><Icon n={t.icon} /><span>{t.name}</span></button>)}
        <div ref={box} className="menuBox"><button className="tool" aria-label="More" title="More" aria-expanded={open} onClick={() => setOpen(!open)}><Icon n="more" /><span>More</span></button>
          {open && <div className="menu" role="group" aria-label="More">{more.map(([n, f]) => <button key={n} onClick={() => { setOpen(false); f() }}>{n}</button>)}</div>}</div>
      </div>
      <button className="tool" aria-label="Settings" title="Settings" aria-pressed={settingsOn} onClick={settings}><Icon n="gear" /><span>Settings</span></button>
    </header>
  )
}

export interface HostActs { open(s: Session): void; window(s: Session): void; edit(s: Session): void; group(name: string): void; remove(s: Session): void }
/** Groups as lines, hosts as stops: a filled stop is open. */
export function Hosts({ shown, all, bad, openIds, current, acts, shells, local }: { shown: Session[]; all: Session[]; bad: string[]; openIds: Set<string>; current?: string | null; acts: HostActs; shells: [string, string][]; local(cmd: string, name: string): void }) {
  const folders = [...new Set(shown.map((s) => s.folder))].sort((a, b) => Number(!!a) - Number(!!b) || a.localeCompare(b))
  return (
    <nav className="hosts" aria-label="Sessions">
      {folders.map((f) => { const l = shown.filter((s) => s.folder === f); return <section key={f}>{f && <h3 style={{ color: lineOf(l[0]) }}><span className="grow">{f}</span><IconBtn n="gear" label={`Edit group ${f}`} onClick={() => acts.group(f)} /></h3>}
        {l.map((s, i) => { const c = lineOf(s); return <div key={s.id} className={s.id === current ? 'srow on' : 'srow'}>
          <span aria-hidden className="track" style={{ background: c, top: i ? 0 : '50%', bottom: i === l.length - 1 ? '50%' : 0 }} /><span aria-hidden className="stop" style={{ borderColor: c, background: openIds.has(s.id) ? c : 'var(--surface)' }} />
          <button className="nm" title={s.kind === 'ssh' ? `${s.user}@${s.host}:${s.port}` : `${s.kind}: ${s.host}${s.kind === 'serial' ? '' : `:${s.port}`}`} onClick={() => acts.open(s)}>{s.name}{s.production && <span className="tag">production</span>}</button>
          {openIds.has(s.id) && <span className="muted st">Open</span>}
          <span className="acts"><IconBtn n="win" label={`Open ${s.name} in a new window`} onClick={() => acts.window(s)} /><IconBtn n="rename" label={`Edit ${s.name}`} onClick={() => acts.edit(s)} /><IconBtn n="bin" label={`Delete ${s.name}`} onClick={() => acts.remove(s)} /></span>
        </div> })}</section> })}
      {!all.length && <p className="muted pad">No hosts yet. Type user@host at the top and press Enter.</p>}
      {all.length > 0 && !shown.length && <p className="muted pad">Nothing matches.</p>}
      {bad.length > 0 && <p className="err pad">Could not read: {bad.join(', ')}. The files were left as they are.</p>}
      <section className="locals"><h3>This computer</h3>{shells.map(([n, c]) => <button key={c} onClick={() => local(c, n)}>{n}</button>)}</section>
    </nav>
  )
}

/** Reads the server every few seconds while it is in view; also tells which folder a plain shell is in. */
export function StatusStrip({ label, color, conn, term, show, follow, onCwd, extra }: { extra: [string, string][]; label: string; color: string; conn: string; term: string | null; show: boolean; follow: boolean; onCwd(p: string): void }) {
  const [r, setR] = useState<{ now: Reading; before: Reading | null } | null>(null), [none, setNone] = useState(false)
  const told = useRef(onCwd); told.current = onCwd
  const want = !!conn && (show || (follow && !!term))
  useEffect(() => { setR(null); setNone(false) }, [conn])
  useEffect(() => {
    if (!want) return
    let gone = false, t: ReturnType<typeof setTimeout>, last = '', fails = 0, empty = 0
    const tick = async () => {
      let wait = term && follow ? 2000 : 5000
      if (!document.hidden) try {
        const s = await call<Stats | null>('host_stats', { conn, term })
        if (gone) return
        // Not a Linux server: asking again would not help.
        if (!s) { if (++empty >= 3) return setNone(true); t = setTimeout(() => void tick(), wait); return }
        fails = empty = 0
        const now = { s, at: performance.now() }
        setR((x) => ({ now, before: x?.now ?? null }))
        if (s.cwd && s.cwd !== last) { last = s.cwd; told.current(s.cwd) }
      } catch { if (gone) return; if (++fails >= 5) return setNone(true); wait = 3000 * 2 ** fails }
      t = setTimeout(() => void tick(), wait)
    }
    void tick()
    return () => { gone = true; clearTimeout(t) }
  }, [conn, term, want, follow])
  if (!show) return null
  return (
    <footer className="status" aria-label="Server status"><span className="who"><span aria-hidden className="dot" style={{ background: color }} /><b>{label}</b></span>
      {conn && r && status(r.now, r.before).map((x) => <span key={x.k} className="stat"><span className="muted">{x.k}</span>{x.pct !== undefined && <span aria-hidden className={x.pct >= 90 ? 'meter full' : 'meter'}><span style={{ width: `${x.pct}%` }} /></span>}{x.v}</span>)}
      {extra.map(([k, v]) => <span key={k} className="stat"><span className="muted">{k}</span>{v}</span>)}
      {conn && none && <span className="muted">This server does not report its status.</span>}
    </footer>
  )
}
