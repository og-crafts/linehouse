import { useEffect, useRef, useState } from 'react'
import RFB from '@novnc/novnc'
import { invoke } from '@tauri-apps/api/core'
import { call, out } from '../core/api'
import { ui } from './state'

/** Looks like a WebSocket to the VNC engine; the bytes go through the core. */
class Pipe {
  binaryType = 'arraybuffer'; protocol = ''; readyState = 'connecting'
  onopen: (e?: unknown) => void = () => {}; onmessage: (e: { data: ArrayBuffer }) => void = () => {}; onclose: (e: { code: number; reason: string }) => void = () => {}; onerror: (e?: unknown) => void = () => {}
  private id = ''; private last: Promise<unknown> = Promise.resolve(); private owed = 0
  constructor(session: string) {
    const ch = out((m) => {
      if (m.k === 'exit') return this.end(m.why)
      if (this.readyState === 'closed') return
      this.onmessage({ data: m.b.slice().buffer as ArrayBuffer })
      this.owed += m.b.length
      if (this.id && this.owed >= 65536) { void call('term_ack', { id: this.id, n: this.owed }).catch(() => {}); this.owed = 0 }
    })
    call<string>('net_open', { session, cell: '', cols: 80, rows: 24, out: ch }).then((id) => { if (this.readyState === 'closed') return void call('term_close', { id }); this.id = id; if (this.owed) { void call('term_ack', { id, n: this.owed }); this.owed = 0 } if (this.readyState !== 'open') { this.readyState = 'open'; this.onopen({}) } }, (e) => this.end(String(e)))
  }
  send(d: ArrayBuffer | ArrayBufferView) {
    const b = d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice()
    // One at a time: the order of the bytes is the protocol.
    this.last = this.last.then(() => invoke('term_send', b, { headers: { id: this.id } })).catch((e) => this.end(String(e)))
  }
  close() { if (this.id) void call('term_close', { id: this.id }).catch(() => {}); this.end('Closed.') }
  private end(why: string) { if (this.readyState === 'closed') return; this.readyState = 'closed'; this.onclose({ code: 1000, reason: why }) }
}
export function VncView({ session, viewOnly, label, on, onFocus, onExit }: { session: string; viewOnly: boolean; label: string; on: boolean; onFocus(): void; onExit(why: string): void }) {
  const box = useRef<HTMLDivElement>(null), rfb = useRef<RFB>(), end = useRef(onExit); end.current = onExit
  const [fit, setFit] = useState(true), [name, setName] = useState('')
  useEffect(() => {
    const pipe = new Pipe(session), r = new RFB(box.current!, pipe as unknown as WebSocket)
    rfb.current = r; r.viewOnly = viewOnly; r.scaleViewport = true; r.background = 'transparent'
    let why = '', gone = false
    r.addEventListener('connect', () => r.focus())
    r.addEventListener('desktopname', (e) => setName(e.detail.name))
    r.addEventListener('securityfailure', (e) => { why = e.detail.reason || 'Sign-in failed.' })
    r.addEventListener('credentialsrequired', async (e) => {
      const c: Record<string, string> = {}
      for (const k of e.detail.types) { const v = await ui.prompt(label, k === 'username' ? 'User' : k === 'password' ? 'Desktop password' : k, '', k === 'password'); if (gone) return; if (v === null) return r.disconnect(); c[k] = v }
      r.sendCredentials(c as never)
    })
    // The other side's clipboard is offered, never taken over.
    r.addEventListener('clipboard', async (e) => { const t = e.detail.text; if (t && await ui.confirm(`Copy from ${label}?`, t.slice(0, 500), 'Copy')) void navigator.clipboard.writeText(t).catch(() => {}) })
    r.addEventListener('disconnect', (e) => { if (!gone) end.current(why || (e.detail.clean ? 'The desktop closed.' : 'The desktop connection dropped.')) })
    return () => { gone = true; try { r.disconnect() } catch { /* already closed */ } }
  }, [session])
  useEffect(() => { if (on) rfb.current?.focus() }, [on])
  return <div className="cell vnc" onMouseDown={onFocus}>
    <div className="subtabs"><span className="muted">{name || label}{viewOnly ? ' (view only)' : ''}</span><span className="grow" /><button aria-pressed={fit} onClick={() => { const r = rfb.current; if (r) { r.scaleViewport = !fit; r.clipViewport = fit; r.dragViewport = fit } setFit(!fit) }}>Fit</button><button disabled={viewOnly} onClick={() => rfb.current?.sendCtrlAltDel()}>Ctrl+Alt+Del</button><button disabled={viewOnly} onClick={() => void navigator.clipboard.readText().then((t) => rfb.current?.clipboardPasteFrom(t)).catch(() => ui.notify('The clipboard could not be read.'))}>Send clipboard</button></div>
    <div ref={box} className="vncBox" role="group" aria-label={label} />
  </div>
}
