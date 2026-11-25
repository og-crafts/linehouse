import { call, hold, release, type TunnelDef } from './api'
/** Running tunnels live here, not in a panel: closing the panel must not stop them. Each holds its connection. */
export const running = new Map<string, { id: string; session: string; port: number; conn: string }>()
/** Told whenever a tunnel starts or stops, so every list shows the same. */
export const watchers = new Set<() => void>()
const tell = () => { for (const f of watchers) f() }
export async function startTunnel(session: string, def: TunnelDef) {
  if (running.has(def.id)) return
  const c = await hold(session)
  try { const [id, port] = await call<[string, number]>('tunnel_start', { conn: c.conn, def }); running.set(def.id, { id, session, port, conn: c.conn }); tell() } catch (e) { release(session, c.conn); throw e }
}
export async function stopTunnel(def: string) {
  const r = running.get(def)
  if (!r) return
  running.delete(def); tell()
  try { await call('tunnel_stop', { id: r.id }) } finally { release(r.session, r.conn) }
}
/** After a dropped link: whatever was running starts again on the new connection. */
export async function restartTunnels(session: string, defs: TunnelDef[]): Promise<string[]> {
  const bad: string[] = []
  for (const d of defs) if (running.get(d.id)?.session === session) { const old = running.get(d.id)!; running.delete(d.id); tell(); await call('tunnel_stop', { id: old.id }).catch(() => {}); try { await startTunnel(session, d) } catch (e) { bad.push(`${d.kind} ${d.bindPort}: ${e}`) } }
  return bad
}
