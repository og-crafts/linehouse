import type { Session } from './api'
export interface Group { color: string; production: boolean; user: string; keyPath: string; jump: string }
export type Groups = Record<string, Group>
export const NO_KEY = '-'
export const blankGroup = (): Group => ({ color: '', production: false, user: '', keyPath: '', jump: '' })
/** The same rule the core connects by (crates/core/src/group.rs). */
export function effective(s: Session, all: Groups): Session {
  const g = s.folder && Object.hasOwn(all, s.folder) ? all[s.folder] : null, o = { ...s }
  if (g) {
    o.production = s.production || g.production; o.color = s.color || g.color
    if (s.kind === 'ssh') { o.user = s.user || g.user; o.keyPath = s.keyPath || g.keyPath }
    if (s.jump === null && s.kind !== 'serial' && s.kind !== 'local' && g.jump && g.jump !== s.id) o.jump = g.jump
  }
  if (o.keyPath === NO_KEY) o.keyPath = ''
  if (o.jump === '') o.jump = null
  return o
}
/** What a host sets itself although its group has a value for it. */
export function own(s: Session, g: Group | undefined): ('user' | 'keyPath' | 'jump' | 'color')[] {
  if (!g) return []
  return ([g.user && s.user && s.user !== g.user && 'user', g.keyPath && s.keyPath && s.keyPath !== g.keyPath && 'keyPath', g.jump && g.jump !== s.id && s.jump !== null && s.jump !== g.jump && 'jump', g.color && s.color && s.color !== g.color && 'color'] as const).filter((x) => !!x) as ('user' | 'keyPath' | 'jump' | 'color')[]
}
/** Back to what the group says. */
export function follow(s: Session, g: Group | undefined): Session { const o = { ...s }; for (const k of own(s, g)) { if (k === 'jump') o.jump = null; else o[k] = '' } return o }
export function idle(sec: number): string { return sec < 90 ? 'used just now' : sec < 5400 ? `last used ${Math.round(sec / 60)} minutes ago` : sec < 129600 ? `last used ${Math.round(sec / 3600)} hours ago` : `last used ${Math.round(sec / 86400)} days ago` }
