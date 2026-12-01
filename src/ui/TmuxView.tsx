import { useEffect, useMemo, useRef, useState } from 'react'
import { call, channel, typeTo, type Action, type TEvent, type TNode, type TWindow } from '../core/api'
import type { Assist } from './Assist'
import { XTerm, type Source } from './XTerm'
import { keepFocus, ui, type Prefs } from './state'

const panes = (n: TNode): number[] => (n.t === 'pane' ? [n.id] : n.kids.flatMap(panes))
/** A tmux session: its windows as tabs, its panes as splits. The server decides the layout; we ask it to change. */
export function TmuxView({ conn, name, prefs, active, onExit, broadcast, onCwd, onWriter, assist, host, production }: { host: string; production: boolean; conn: string; name: string; prefs: Prefs; active: boolean; onExit(why: string, lost: boolean): void; broadcast(d: string, self: (d: string) => void): void; onCwd(path: string): void; /** Where typed text goes: the active pane. */ onWriter(f: (d: string) => void): void; assist?: Assist }) {
  const [tid, setTid] = useState<string>(), [wins, setWins] = useState<TWindow[]>([]), [cell, setCell] = useState({ w: 0, h: 0 })
  const [paths, setPaths] = useState<Record<number, string>>({}), box = useRef<HTMLDivElement>(null), probe = useRef<HTMLSpanElement>(null)
  const end = useRef(onExit); end.current = onExit
  const grid = () => { const p = probe.current!.getBoundingClientRect(), b = box.current!, w = p.width / 40, h = Math.ceil(p.height); return { w, h, cols: Math.max(20, Math.floor(b.clientWidth / w)), rows: Math.max(5, Math.floor(b.clientHeight / h)) } }
  useEffect(() => {
    let gone = false, id: string | undefined
    const g = grid(); setCell(g)
    call<string>('tmux_attach', { conn, name, cols: g.cols, rows: g.rows, out: channel<TEvent>((e) => { if (gone) return; if (e.t === 'windows') setWins(e.windows); else if (e.t === 'path') setPaths((p) => ({ ...p, [e.pane]: e.path })); else end.current(e.why, e.lost) }) })
      .then((x) => { id = x; if (gone) void call('tmux_act', { id: x, action: { t: 'detach' } }).catch(() => {}); else setTid(x) }, (e) => { if (!gone) end.current(String(e), false) })
    return () => { gone = true; if (id) void call('tmux_act', { id, action: { t: 'detach' } }).catch(() => {}) }
  }, [conn, name])
  useEffect(() => {
    if (!tid) return
    let last = '', t: ReturnType<typeof setTimeout>
    const f = () => { clearTimeout(t); t = setTimeout(() => { if (!box.current?.clientWidth) return; const g = grid(); setCell(g); const k = `${g.cols}x${g.rows}`; if (k !== last) { last = k; void call('tmux_size', { id: tid, cols: g.cols, rows: g.rows }).catch(() => {}) } }, 80) }
    const ro = new ResizeObserver(f); ro.observe(box.current!); f()
    return () => { clearTimeout(t); ro.disconnect() }
  }, [tid, prefs.fontSize, prefs.font])
  const act = (action: Action) => { if (tid) void call('tmux_act', { id: tid, action }).catch((e) => ui.notify(String(e))) }
  const win = wins.find((w) => w.active) ?? wins[0], cur = win?.activePane, at = cur === undefined ? '' : paths[cur] ?? ''
  const told = useRef(onCwd); told.current = onCwd
  useEffect(() => { if (at) told.current(at) }, [at, cur])
  const draw = (n: TNode): React.ReactNode => n.t === 'pane'
    ? <Pane key={n.id} tid={tid!} n={n} prefs={prefs} on={active && cur === n.id} onFocus={() => { if (cur !== n.id) act({ t: 'selectPane', pane: n.id }) }} broadcast={broadcast} onWriter={cur === n.id ? onWriter : undefined} assist={cur === n.id ? assist : undefined} host={host} production={production} />
    : <div key={panes(n).join()} className={`tm ${n.t}`}>{n.kids.map(draw)}</div>
  return (
    <div className="tmux">
      <div ref={box} className="tmBox">
        <span ref={probe} className="probe" style={{ fontFamily: prefs.font, fontSize: prefs.fontSize }} aria-hidden>{'W'.repeat(40)}</span>
        {tid && win && cell.w > 0 && draw(win.layout)}
      </div>
      <div className="subtabs" onMouseDown={keepFocus} role="tablist" aria-label={`tmux windows in ${name}`}>
        {wins.map((w) => <button key={w.id} role="tab" aria-selected={w === win} className={w === win ? 'on' : ''} onClick={() => act({ t: 'selectWindow', window: w.id })} onDoubleClick={async () => { const v = await ui.prompt('Rename window', 'Name', w.name); if (v) act({ t: 'renameWindow', window: w.id, name: v }) }}>{w.name}</button>)}
        <button className="icon" aria-label="New tmux window" onClick={() => act({ t: 'newWindow' })}>+</button>
        <span className="muted">tmux: {name}</span><span className="grow" /><span className="kept">Keeps running if you disconnect</span>
        {cur !== undefined && <>
          <button onClick={() => act({ t: 'split', pane: cur, down: false })}>Split right</button><button onClick={() => act({ t: 'split', pane: cur, down: true })}>Split down</button>
          <button onClick={() => act({ t: 'zoom', pane: cur })} aria-pressed={win?.zoomed}>Zoom</button>
          <button onClick={async () => { if (await ui.confirm('Close this pane?', 'The program in it will be stopped on the server.', 'Close pane', true)) act({ t: 'killPane', pane: cur }) }}>Close pane</button></>}
        <button title="Leave it running on the server" onClick={() => act({ t: 'detach' })}>Detach</button>
        <button className="danger" onClick={async () => { if (await ui.confirm(`End tmux session ${name}?`, 'Every program in it will be stopped on the server.', 'End session', true)) act({ t: 'killSession' }) }}>End</button>
      </div>
    </div>
  )
}
function Pane({ tid, n, prefs, on, onFocus, broadcast, onWriter, assist, host, production }: { host: string; production: boolean; tid: string; n: { id: number; w: number; h: number }; prefs: Prefs; on: boolean; onFocus(): void; broadcast(d: string, self: (d: string) => void): void; onWriter?(f: (d: string) => void): void; assist?: Assist }) {
  const id = useRef<string>(), cast = useRef(broadcast); cast.current = broadcast
  const write = useRef((x: string) => { if (id.current) typeTo(id.current, x) }), mine = !!onWriter
  useEffect(() => { onWriter?.(write.current) }, [mine])
  const src = useMemo<Source>(() => ({
    open: async (_c, _r, out) => (id.current = await call<string>('tmux_pane', { id: tid, pane: n.id, out })),
    onExit: () => {}, fixed: { cols: n.w, rows: n.h },
    onInput: (d) => cast.current(d, write.current),
    paste: (t) => void call('tmux_paste', { id: tid, pane: n.id, text: t }).catch((e) => ui.notify(String(e))),
  }), [tid, n.id, n.w, n.h])
  return <div className="tmPane" style={{ flexGrow: 0, flexShrink: 0 }}><XTerm src={src} prefs={prefs} focused={on} onFocus={onFocus} label={`tmux pane ${n.id}`} name={host} production={production} assist={assist} /></div>
}
