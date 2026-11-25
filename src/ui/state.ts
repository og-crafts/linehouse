import type React from 'react'
import { call } from '../core/api'
export const LOOKS = { graphite: 'Graphite night', 'graphite-day': 'Graphite day', grove: 'Grove night', 'grove-day': 'Grove day' } as const
export type Look = keyof typeof LOOKS
/** The page's palette: the kit's `data-theme` and, for Grove, `data-look`. */
export function showLook(l: Look) {
  const d = document.documentElement; d.dataset.theme = l.endsWith('day') ? 'light' : 'dark'
  if (l.startsWith('grove')) d.dataset.look = 'grove'; else delete d.dataset.look
}
export interface Prefs { theme: Look; font: string; fontSize: number; scrollback: number; pasteWarn: boolean; copyOnSelect: boolean; screenReader: boolean; idleLock: number; highlights: string; rightClickPaste: boolean; reopen: boolean; side: boolean; follow: boolean; hidden: boolean; status: boolean; suggest: boolean; suggestProd: boolean; suggestOff: string }
export const PREFS: Prefs = { theme: 'graphite', font: '"JetBrains Mono", "Cascadia Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace', fontSize: 14, scrollback: 10000, pasteWarn: true, copyOnSelect: false, screenReader: false, idleLock: 15, highlights: '', rightClickPaste: false, reopen: false, side: true, follow: true, hidden: false, status: true, suggest: true, suggestProd: false, suggestOff: '' }
export function readPrefs(v: unknown): Prefs {
  const o = { ...PREFS }, x = (v ?? {}) as Record<string, unknown>
  for (const k of Object.keys(PREFS) as (keyof Prefs)[]) if (typeof x[k] === typeof PREFS[k]) (o as Record<string, unknown>)[k] = x[k]
  o.fontSize = Math.min(40, Math.max(8, o.fontSize)); o.scrollback = Math.min(200000, Math.max(0, Math.round(o.scrollback))); o.idleLock = Math.min(1440, Math.max(0, Math.round(o.idleLock))); // The first looks had other names.
  if (!Object.hasOwn(LOOKS, o.theme)) o.theme = (o.theme as string) === 'dawn' ? 'graphite-day' : 'graphite'
  return o
}
/** Filled in by App: lets code outside React ask and tell. */
export const ui = {
  confirm: async (_title: string, _detail: string, _ok: string, _danger?: boolean): Promise<boolean> => false,
  prompt: async (_title: string, _label: string, _value?: string, _hidden?: boolean): Promise<string | null> => null,
  paste: async (_p: { label: string; text: string; production: boolean; held: boolean }): Promise<string | null> => null,
  notify: (_m: string) => {},
  link: async (u: string) => { if (await ui.confirm('Open this link?', u, 'Open')) await call('open_link', { url: u }).catch((e) => ui.notify(String(e))) },
}
/** Clicking a toolbar button must not take the keyboard away from the terminal. */
export const keepFocus = (e: React.MouseEvent) => { if (document.activeElement?.closest('.xterm')) e.preventDefault() }
