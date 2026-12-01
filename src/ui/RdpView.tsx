import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { call, out } from '../core/api'
import { Frames, keyEvent, mouseButton, mouseMove, mouseWheel, resizeEvent, textEvents, u16 } from '../core/rdp'
import { cleanPaste } from '../core/text'
import { ui } from './state'
export function RdpView({ session, viewOnly, label, on, onFocus, onExit, production }: { production: boolean; session: string; viewOnly: boolean; label: string; on: boolean; onFocus(): void; onExit(why: string): void }) {
  const box = useRef<HTMLDivElement>(null), cv = useRef<HTMLCanvasElement>(null), end = useRef(onExit); end.current = onExit
  const send = useRef<(b: Uint8Array | null) => void>(() => {})
  const [look, setLook] = useState(viewOnly), all = useRef<HTMLDivElement>(null), quiet = useRef(look), [live, setLive] = useState(false), [fit, setFit] = useState(true), [size, setSize] = useState({ w: 0, h: 0 })
  quiet.current = look
  useEffect(() => {
    let id = '', gone = false, owed = 0, why = '', last: Promise<unknown> = Promise.resolve()
    const f = new Frames(), c = cv.current!, g = c.getContext('2d')!
    send.current = (b) => { if (b && id && !gone) last = last.then(() => invoke('term_send', b, { headers: { id } })).catch(() => {}) }
    const ch = out((m) => {
      if (gone) return
      if (m.k === 'exit') return end.current(why || m.why)
      try {
        for (const x of f.push(m.b)) {
          const d = x.data
          if (x.kind === 1) {
            const [w, h, px, py, aw, ah] = [0, 1, 2, 3, 4, 5].map((i) => u16(d, i))
            if (c.width !== w || c.height !== h) { c.width = w; c.height = h; setSize({ w, h }); setLive(true) }
            if (d.length === 12 + aw * ah * 4 && aw && ah) g.putImageData(new ImageData(new Uint8ClampedArray(d.slice(12).buffer), aw, ah), px, py)
          } else if (x.kind === 2) c.style.cursor = 'default'
          else if (x.kind === 3) c.style.cursor = 'none'
          else if (x.kind === 4) {
            const [w, h, hx, hy] = [0, 1, 2, 3].map((i) => u16(d, i))
            if (w && h && w <= 128 && h <= 128 && d.length === 8 + w * h * 4) { const t = document.createElement('canvas'); t.width = w; t.height = h; t.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(d.slice(8).buffer), w, h), 0, 0); c.style.cursor = `url(${t.toDataURL()}) ${hx} ${hy}, default` }
          } else if (x.kind === 5) why = new TextDecoder().decode(d)
        }
      } catch (e) { why = String(e); gone = true; if (id) void call('term_close', { id }); return end.current(why) }
      owed += m.b.length; if (id && owed >= 65536) { void call('term_ack', { id, n: owed }).catch(() => {}); owed = 0 }
    })
    const b = box.current!
    const dim = () => ({ width: Math.max(640, b.clientWidth & ~1), height: Math.max(480, b.clientHeight & ~1) })
    call<string>('rdp_open', { session, cell: '', ...dim(), out: ch }).then((x) => { if (gone) return void call('term_close', { id: x }); id = x; if (owed) { void call('term_ack', { id, n: owed }); owed = 0 } }, (e) => { if (!gone) end.current(String(e)) })
    let t: ReturnType<typeof setTimeout>, first = true
    const ro = new ResizeObserver(() => { if (first) { first = false; return } clearTimeout(t); t = setTimeout(() => { const d = dim(); if (d.width !== c.width || d.height !== c.height) send.current(resizeEvent(d.width, d.height)) }, 600) })
    ro.observe(b)
    const wheel = (e: WheelEvent) => { e.preventDefault(); if (!quiet.current) { const p = at(e); if (e.deltaY) send.current(mouseWheel(p.x, p.y, e.deltaY > 0 ? -120 : 120, false)); if (e.deltaX) send.current(mouseWheel(p.x, p.y, e.deltaX > 0 ? 120 : -120, true)) } }
    c.addEventListener('wheel', wheel, { passive: false })
    return () => { gone = true; clearTimeout(t); ro.disconnect(); c.removeEventListener('wheel', wheel); if (id) void call('term_close', { id }).catch(() => {}) }
  }, [session])
  useEffect(() => { if (on) cv.current?.focus() }, [on, live])
  const at = (e: { clientX: number; clientY: number }) => { const c = cv.current!, r = c.getBoundingClientRect(); const k = (v: number, o: number, l: number, n: number) => Math.max(0, Math.min(n - 1, Math.round(((v - o) / l) * n))); return { x: k(e.clientX, r.left, r.width, c.width), y: k(e.clientY, r.top, r.height, c.height) } }
  const down = useRef(new Set<string>())
  const key = (e: React.KeyboardEvent, press: boolean) => {
    if (look) return
    // The app's own shortcuts still work; everything else belongs to the desktop.
    if (e.ctrlKey && e.shiftKey && 'tdew'.includes(e.key.toLowerCase())) return
    e.preventDefault(); e.stopPropagation()
    if (press && e.ctrlKey && e.altKey && e.code === 'Home') { up(); cv.current?.blur(); return }
    const k = keyEvent(e.code, press)
    if (k) { if (press) down.current.add(e.code); else down.current.delete(e.code); send.current(k) } else if (press && e.key.length === 1) send.current(textEvents(e.key))
  }
  /** Leaving must not leave keys held down on the other side. */
  const up = () => { for (const k of down.current) send.current(keyEvent(k, false)); down.current.clear() }
  const cad = () => { const l = ['ControlLeft', 'AltLeft', 'Delete']; for (const k of l) send.current(keyEvent(k, true)); for (const k of l.reverse()) send.current(keyEvent(k, false)) }
  return <div ref={all} className="cell vnc" onMouseDown={onFocus}>
    <div className="strip"><span className="grow">{look ? <>Looking only at {label}.</> : <>Keys go to {label}. <span className="muted">Press Ctrl+Alt+Home to get them back.</span></>} <span className="muted">{live ? `${size.w} × ${size.h}` : 'Connecting…'}</span></span><button disabled={look || !live} onClick={cad}>Send Ctrl+Alt+Del</button><button disabled={look || !live} onClick={() => void navigator.clipboard.readText().then(async (t) => { if (production && /\n/.test(t) && !(await ui.confirm(`Type into ${label}?`, `This is a production machine.\n\n${t.slice(0, 2000)}`, 'Type it', true))) return; const c = cleanPaste(t).replace(/\n/g, '\r'); if (c.length > 2000) ui.notify('Only short text can be typed: 2000 characters.'); else send.current(textEvents(c)) }).catch(() => ui.notify('The clipboard could not be read.'))}>Type clipboard</button><button aria-pressed={look} disabled={viewOnly} onClick={() => { up(); setLook(!look) }}>Look only</button><button aria-pressed={fit} onClick={() => setFit(!fit)}>Fit to window</button><button onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : all.current?.requestFullscreen())?.catch(() => {})}>Full screen</button></div>
    <div ref={box} className={fit ? 'vncBox rdpFit' : 'vncBox scrollBox'}><canvas ref={cv} tabIndex={0} aria-label={label} onKeyDown={(e) => key(e, true)} onKeyUp={(e) => key(e, false)} onBlur={up} onContextMenu={(e) => e.preventDefault()}
      onPointerMove={(e) => { if (!quiet.current) { const p = at(e); send.current(mouseMove(p.x, p.y)) } }} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.focus(); if (!quiet.current) { const p = at(e); send.current(mouseButton(p.x, p.y, e.button, true)) } }} onPointerUp={(e) => { if (!quiet.current) { const p = at(e); send.current(mouseButton(p.x, p.y, e.button, false)) } }} /></div>
  </div>
}
