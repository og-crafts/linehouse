p='src/ui/Files.tsx';s=open(p).read()
s=s.replace("const r = await call(cmd,","const r = await call<unknown>(cmd,");open(p,'w').write(s)
p='src/ui/App.tsx';s=open(p).read()
a=s.index("function Tunnels(");b=s.index("function Settings(")
t=s[a:b]
t=t.replace("const [conn, setConn] = useState(''), [run, setRun] = useState<Record<string, [string, number]>>({}), [err","const [, redraw] = useState(0), [err")
t=t.replace("""  const mine = useRef<string[]>([])
  useEffect(() => { let on = true; hold(s.id).then((c) => on && setConn(c.conn), (e) => on && setErr(String(e))); return () => { on = false; mine.current.forEach((id) => void call('tunnel_stop', { id })); release(s.id) } }, [s.id])
""","")
import re
i=t.index("<button onClick={async () => { try { setErr('');");j=t.index("<button className=\"icon\" aria-label={`Delete tunnel")
t=t[:i]+"<button onClick={async () => { try { setErr(''); if (running.has(t.id)) await stopTunnel(t.id); else await startTunnel(s.id, t) } catch (e) { setErr(String(e)) } redraw((n) => n + 1) }}>{running.has(t.id) ? 'Stop' : 'Start'}</button>"+t[j:]
t=t.replace("{run[t.id] && <b> on</b>}","{running.has(t.id) && <b> on</b>}").replace("disabled={!!run[t.id]}","disabled={running.has(t.id)}")
s=s[:a]+t+s[b:]
s=s.replace("import { Files } from './Files'","import { running, startTunnel, stopTunnel } from '../core/tunnels'\nimport { Files } from './Files'")
open(p,'w').write(s)
open('src/core/tunnels.ts','w').write("""import { call, hold, release, type TunnelDef } from './api'
/** Running tunnels live here, not in a panel: closing the panel must not stop them. Each holds its connection. */
export const running = new Map<string, { id: string; session: string; port: number }>()
export async function startTunnel(session: string, def: TunnelDef) {
  if (running.has(def.id)) return
  const c = await hold(session)
  try { const [id, port] = await call<[string, number]>('tunnel_start', { conn: c.conn, def }); running.set(def.id, { id, session, port }) } catch (e) { release(session); throw e }
}
export async function stopTunnel(def: string) {
  const r = running.get(def)
  if (!r) return
  running.delete(def)
  try { await call('tunnel_stop', { id: r.id }) } finally { release(r.session) }
}
/** After a dropped link: whatever was running starts again on the new connection. */
export async function restartTunnels(session: string, defs: TunnelDef[]): Promise<string[]> {
  const bad: string[] = []
  for (const d of defs) if (running.get(d.id)?.session === session) { const old = running.get(d.id)!; running.delete(d.id); await call('tunnel_stop', { id: old.id }).catch(() => {}); try { await startTunnel(session, d) } catch (e) { bad.push(`${d.kind} ${d.bindPort}: ${e}`) } }
  return bad
}
""")
s=open(p).read()
s=s.replace("good.current = setTimeout(() => (tries.current = 0), 30000)","good.current = setTimeout(() => (tries.current = 0), 30000)\n      if (tries.current && s) void restartTunnels(s.id, s.tunnels).then((b) => b.length && ui.notify(`Tunnels not restored: ${b.join('; ')}`))\n      else if (s) for (const t of s.tunnels) if (t.autoStart) void startTunnel(s.id, t).catch((e) => ui.notify(String(e)))")
s=s.replace("import { running, startTunnel","import { restartTunnels, running, startTunnel")
s=s.replace("{!/^(127","<label className=\"checks\"><input type=\"checkbox\" checked={d.autoStart} onChange={(e) => setD({ ...d, autoStart: e.target.checked })} /> Start when the session opens</label>{!/^(127")
open(p,'w').write(s)
