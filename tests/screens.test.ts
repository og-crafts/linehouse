import { describe, expect, it } from 'vitest'
import { blank, type Session } from '../src/core/api'
import { effective, follow, own, type Groups } from '../src/core/groups'
import { around, diff, logName, search, type Row } from '../src/core/find'
import { readWorkspaces } from '../src/core/extra'
import { pastePlan } from '../src/core/text'
const s = (x: Partial<Session>): Session => ({ ...blank(), id: 'a', host: 'h', folder: 'W', ...x })
const g: Groups = { W: { color: '#112233', production: true, user: 'deploy', keyPath: '~/.ssh/k', jump: 'j' } }
describe('groups', () => {
  it('gives what a host does not set itself', () => {
    expect(effective(s({}), g)).toMatchObject({ user: 'deploy', keyPath: '~/.ssh/k', jump: 'j', production: true, color: '#112233' })
    expect(effective(s({ user: 'me', keyPath: '-', jump: '', color: '#000000' }), g)).toMatchObject({ user: 'me', keyPath: '', jump: null, production: true, color: '#000000' })
    expect(effective(s({ id: 'j' }), g).jump).toBeNull()
    expect(effective(s({ kind: 'rdp' }), g)).toMatchObject({ user: '', keyPath: '', jump: 'j' })
    expect(effective(s({ folder: 'toString' }), g)).toMatchObject({ user: '', production: false })
  })
  it('tells what is its own and can go back', () => {
    expect(own(s({ jump: 'x', user: 'deploy' }), g.W)).toEqual(['jump']); expect(own(s({ jump: '' }), g.W)).toEqual(['jump']); expect(own(s({}), g.W)).toEqual([])
    expect(own(follow(s({ jump: 'x', user: 'b' }), g.W), g.W)).toEqual([])
    expect(follow(s({ user: 'root', keyPath: 'k2', color: '#010101' }), { ...g.W, user: '', color: '', jump: '' })).toMatchObject({ user: 'root', keyPath: '', color: '#010101' })
  })
})
it('compares two texts', () => {
  const d = diff('a\nb\nc', 'a\nx\nc\nd')!
  expect(d.map((l) => l.t + l.s)).toEqual([' a', '-b', '+x', ' c', '+d'])
  expect(diff('', '')).toEqual([{ t: ' ', s: '' }]); expect(diff(Array(3000).fill('a').map((x, i) => x + i).join('\n'), Array(3000).fill('b').map((x, i) => x + i).join('\n'))).toBeNull()
  expect(around(diff(['x', ...Array(20).fill('s')].join('\n'), ['y', ...Array(20).fill('s')].join('\n'))!).at(-1)).toBe(17)
})
it('finds names first, then details', () => {
  const r = (name: string, sub = ''): Row => ({ key: name, name, sub, act: '', color: '', go: () => {} })
  expect(search('we', [r('follow web log'), r('zz', 'web'), r('web-1'), r('other')]).map((x) => x.name)).toEqual(['web-1', 'follow web log', 'zz']); expect(search(' ', [r('a')])).toEqual([])
})
it('reads log names', () => { expect(logName('a-b-1764049812345.log')).toEqual({ title: 'a-b', at: 1764049812345 }); expect(logName('x.log')).toEqual({ title: 'x', at: 0 }) })
it('workspaces keep their tunnels, damaged ones lose only them', () => expect(readWorkspaces([{ id: '1', name: 'n', tabs: [], tunnels: ['t', 4] }, { id: '2', name: 'm', tabs: [] }]).map((w) => w.tunnels)).toEqual([['t'], []]))
it('says what a paste will do', () => {
  expect(pastePlan('a\nb\n', false)).toEqual({ lines: 2, runs: 2, quiet: null }); expect(pastePlan('a\nb', false)).toEqual({ lines: 2, runs: 1, quiet: null })
  expect(pastePlan('a\n', false)).toEqual({ lines: 1, runs: 1, quiet: 'a' }); expect(pastePlan('a\nb\n', true)).toEqual({ lines: 2, runs: 0, quiet: 'a\nb' })
})
