import { describe, expect, it } from 'vitest'
import { arrange, cdLine, lineOf, status, uptime, when, type Stats } from '../src/core/host'
import { readPrefs, showLook } from '../src/ui/state'
const s = (x: Partial<Stats>): Stats => ({ name: 'h', cpuBusy: 0, cpuAll: 0, memUsed: 0, memAll: 0, diskUsed: 0, diskAll: 0, netIn: 0, netOut: 0, uptime: 0, replyMs: 0, cwd: null, ...x })
const e = (name: string, dir = false, size = 0, modified = 0) => ({ name, dir, link: false, size, modified, mode: 0o644 })
describe('status', () => {
  it('needs two readings for rates', () => {
    const a = { s: s({ cpuAll: 100, cpuBusy: 10, netIn: 0, netOut: 0, memUsed: 6.16 * 2 ** 30, memAll: 15 * 2 ** 30 }), at: 0 }, b = { s: s({ ...a.s, cpuAll: 200, cpuBusy: 35, netIn: 1_000_000, netOut: 125_000, uptime: 172800, replyMs: 4 }), at: 2000 }
    expect(status(a, null).map((x) => x.k)).toEqual(['Memory'])
    expect(status(b, a).map((x) => `${x.k} ${x.v}`)).toEqual(['CPU 25%', 'Memory 6.2 of 15 GB', 'Network 0.50 up, 4.00 down Mb/s', 'Up 48 hours', 'Reply 4 ms'])
  })
  it('shows no rates after a restart', () => expect(status({ s: s({ cpuAll: 5, cpuBusy: 1, netIn: 1 }), at: 9 }, { s: s({ cpuAll: 500, cpuBusy: 50, netIn: 900 }), at: 1 })).toEqual([]))
  it('says uptime', () => expect([30, 3600, 7300, 3 * 86400].map(uptime)).toEqual(['1 min', '1 hour', '2 hours', '3 days']))
})
it('production is always red, then own colour, then the group', () => {
  expect(lineOf({ production: true, color: '#00ff00', folder: 'x' })).toBe('var(--danger)')
  expect(lineOf({ production: false, color: '#00ff00', folder: 'x' })).toBe('#00ff00')
  expect(lineOf({ production: false, color: 'url(x)', folder: 'Home' })).toBe(lineOf({ production: false, color: '', folder: 'Home' }))
})
it('arranges files', () => {
  const l = [e('b10', false, 5), e('.x'), e('b2', false, 9), e('z', true), e('a', true)]
  expect(arrange(l, { by: 'name', down: false }, false).map((x) => x.name)).toEqual(['a', 'z', 'b2', 'b10'])
  expect(arrange(l, { by: 'size', down: true }, true).map((x) => x.name)).toEqual(['z', 'a', 'b2', 'b10', '.x'])
})
it('dates', () => { const n = new Date(2026, 10, 25, 12); expect(when(0, n)).toBe(''); expect(when(new Date(2026, 10, 25, 9, 5).getTime() / 1000, n)).toMatch(/05/); expect(when(new Date(2025, 1, 3).getTime() / 1000, n)).toMatch(/2025/) })
it('cd cannot run anything else', () => {
  expect(cdLine('/srv/www')).toBe('cd /srv/www')
  expect(cdLine("/a b/it's; rm -rf $(x)")).toBe("cd '/a b/it'\\''s; rm -rf $(x)'")
  expect(cdLine('/x\nrm')).toBe(null); expect(cdLine('/x\u0085')).toBe(null)
})
it('old looks move to the new ones', () => expect([{ theme: 'harbor' }, { theme: 'dawn' }, { theme: 'grove' }, { theme: 'toString' }].map((x) => readPrefs(x).theme)).toEqual(['graphite', 'graphite-day', 'grove', 'graphite']))

it('a look is the kit’s theme and palette', () => {
  const at = (l: Parameters<typeof showLook>[0]) => { showLook(l); const d = document.documentElement.dataset; return [d.theme, d.look] }
  expect([at('graphite'), at('grove-day'), at('grove'), at('graphite-day')]).toEqual([['dark', undefined], ['light', 'grove'], ['dark', 'grove'], ['light', undefined]])
})
