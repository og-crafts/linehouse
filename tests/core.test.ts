import { describe, expect, it, vi, beforeEach } from 'vitest'
const invoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a), Channel: class { onmessage = () => {} } }))
import { drop, decode, hold, release } from '../src/core/api'
import { leaf, leaves, remove, resize, split, valid } from '../src/core/layout'
import { cleanPaste, fillSnippet, matches, parseTarget, pasteRisk, perms, size, snippetVars } from '../src/core/text'

describe('layout', () => {
  it('splits, joins the same direction, nests the other', () => {
    let t = split(leaf('a'), 'a', 'b', 'row'); t = split(t, 'b', 'c', 'row'); t = split(t, 'c', 'd', 'col')
    expect(leaves(t)).toEqual(['a', 'b', 'c', 'd']); expect(t.t === 'row' && t.kids.length).toBe(3); expect(valid(t)).toBe(true)
    expect(t.t === 'row' && t.share.reduce((x, y) => x + y)).toBeCloseTo(1)
  })
  it('removes and collapses', () => {
    let t = split(split(leaf('a'), 'a', 'b', 'row'), 'b', 'c', 'col')
    t = remove(t, 'c')!; expect(leaves(t)).toEqual(['a', 'b']); t = remove(t, 'a')!; expect(t).toEqual(leaf('b')); expect(remove(t, 'b')).toBeNull()
  })
  it('keeps every pane visible when resizing', () => {
    const t = resize(split(leaf('a'), 'a', 'b', 'row'), [], 0, 5); expect(t.t === 'row' && t.share[1]).toBeCloseTo(0.08)
    expect(resize(t, [], 9, 1)).toBe(t)
  })
  it('refuses damaged layouts', () => { for (const x of [null, {}, { t: 'row', kids: [], share: [] }, { t: 'row', kids: [leaf('a'), 3], share: [0.5, 0.5] }, { t: 'row', kids: [leaf('a'), leaf('b')], share: [1, NaN] }]) expect(valid(x)).toBe(false) })
})
describe('text', () => {
  it('strips what could end a paste or press keys', () => { expect(cleanPaste('a\x1b[201~\x03b\r\nc\td\x9b')).toBe('a[201~b\nc\td'); expect(pasteRisk('ls')).toBe('none'); expect(pasteRisk('ls\n')).toBe('lines'); expect(pasteRisk('a\nb')).toBe('lines') })
  it('fills snippets without re-reading values', () => { expect(fillSnippet('{{a}} {{b}} {{toString}}', { a: '{{b}}', b: '2' })).toBe('{{b}} 2 {{toString}}'); expect(snippetVars('{{a}}{{a}}{{b}}')).toEqual(['a', 'b']) })
  it('searches', () => { const s = { name: 'Web 1', host: 'w1.example', user: 'me', folder: 'prod', tags: ['eu'] }; expect(matches('prod eu', s)).toBe(true); expect(matches('/w\\d\\./', s)).toBe(true); expect(matches('/(/', s)).toBe(false); expect(matches('', s)).toBe(true) })
  it('reads targets', () => { expect(parseTarget('ssh me@h:2200')).toEqual({ user: 'me', host: 'h', port: 2200 }); expect(parseTarget('me@[::1]')).toEqual({ user: 'me', host: '::1', port: 22 }); for (const x of ['h', 'me@-oX', 'me@h:99999', 'me@h x']) expect(parseTarget(x)).toBeNull() })
  it('formats', () => { expect(size(1536)).toBe('1.5 KB'); expect(size(0)).toBe('0 B'); expect(perms(0o754)).toBe('rwxr-xr--') })
})
describe('messages', () => { it('decodes', () => { expect(decode([0, 65])).toEqual({ k: 'data', b: new Uint8Array([65]) }); expect(decode(new Uint8Array([2, 111, 107]).buffer)).toEqual({ k: 'exit', why: 'ok' }); expect(decode([1]).k).toBe('reset') }) })
describe('connections', () => {
  beforeEach(() => { invoke.mockReset(); let n = 0; invoke.mockImplementation(async (c: string) => (c === 'connect' ? { conn: `c${++n}`, tmux: null } : undefined)) })
  const calls = (c: string) => invoke.mock.calls.filter((x) => x[0] === c).length
  it('shares one and closes it with the last user', async () => { const { conn } = await hold('s'); await hold('s'); expect(calls('connect')).toBe(1); release('s', conn); expect(calls('disconnect')).toBe(0); release('s', conn); await Promise.resolve(); await Promise.resolve(); expect(calls('disconnect')).toBe(1) })
  it('two terminals losing the same link reconnect once', async () => { const a = await hold('x'); await hold('x'); await drop('x', a.conn); const b = await hold('x'); await drop('x', a.conn); const c = await hold('x'); expect(b.conn).toBe('c2'); expect(c.conn).toBe('c2') })
  it('a panel closed after a reconnect leaves the new connection alone', async () => { const old = await hold('z'); await hold('z'); await drop('z', old.conn); await hold('z'); const n = calls('disconnect'); release('z', old.conn); expect(calls('disconnect')).toBe(n) })
  it('a failed connect is not remembered', async () => { invoke.mockRejectedValueOnce('no'); await expect(hold('y')).rejects.toBe('no'); await hold('y'); expect(calls('connect')).toBe(2) })
})
describe('tunnels', () => {
  it('survive a dropped link and are not started twice', async () => {
    const { restartTunnels, running, startTunnel, stopTunnel } = await import('../src/core/tunnels')
    invoke.mockReset(); let n = 0
    invoke.mockImplementation(async (c: string) => (c === 'connect' ? { conn: `k${++n}`, tmux: null } : c === 'tunnel_start' ? [`t${n}`, 1] : undefined))
    const d = { id: 'd', name: '', kind: 'local' as const, bind: '', bindPort: 1, toHost: 'h', toPort: 2, autoStart: true }
    await startTunnel('tt', d); await startTunnel('tt', d); expect(invoke.mock.calls.filter((x) => x[0] === 'tunnel_start').length).toBe(1)
    await drop('tt', 'k1'); expect(await restartTunnels('tt', [d])).toEqual([]); expect(running.get('d')!.id).toBe('t2')
    await stopTunnel('d'); expect(running.size).toBe(0)
  })
})
