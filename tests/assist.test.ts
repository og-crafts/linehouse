import { describe, expect, it } from 'vitest'
import { follow, join, readSaved, anchor, doneLine, folderHints, isPrompt, lastWord, mayKeep, merge, nameHints, rank, readHistory, remember, typedLine, wantsFolder, wantsNames, type Grid } from '../src/core/assist'
const grid = (rows: string[], x: number, y: number, o: { alt?: boolean; wrapped?: number[] } = {}): Grid => ({ x, y, cols: 20, alt: !!o.alt, row: (r) => (rows[r] === undefined ? null : { text: rows[r], wrapped: !!o.wrapped?.includes(r) }), cut: (r, a, b) => (rows[r] ?? '').padEnd(20).slice(a, b) })
const e = (name: string, dir = false) => ({ name, dir, link: false, size: 0, modified: 0, mode: 0 })
describe('prompt', () => {
  it('knows shells', () => { for (const p of ['om@homelab:~$ ', 'root@x:/# ', 'sh-5.2$ ', '➜  site git:(main) ✗ $ ', '❯ ', '[om@x ~]$ ', 'om@host ~/p> ', 'PS C:\\Users\\om> ']) expect(isPrompt(p), p).toBe(true) })
  it('stays away from everything else', () => { for (const p of ['', '>>> ', 'mysql> ', 'sqlite> ', 'postgres=# ', 'shop=> ', 'lftp om@host:~> ', 'sftp> ', '[sudo] password for om: ', 'Password: ', "om@host's password: ", 'Enter PIN: # ', 'Continue? [Y/n] ', 'Are you sure (yes/no)? ', 'In [3]: ', 'Enter passphrase for key /x$ ', 'login: ']) expect(isPrompt(p), p).toBe(false) })
})
describe('line', () => {
  const a = anchor(grid(['om@h:~$ '], 8, 0))!
  it('reads what is on the screen, wrapped lines too', () => {
    expect(typedLine(grid(['om@h:~$ git st'], 14, 0), a, 0)).toBe('git st')
    expect(typedLine(grid(['om@h:~$ echo aaaaaaa', 'bbb'], 3, 1, { wrapped: [1] }), a, 0)).toBe('echo aaaaaaabbb')
  })
  it('gives up when the screen changed', () => {
    expect(typedLine(grid(['something else'], 14, 0), a, 0)).toBe(null)
    expect(typedLine(grid(['om@h:~$ x', 'y'], 1, 1), a, 0)).toBe(null)
    expect(typedLine(grid(['om@h:~$ vim'], 11, 0, { alt: true }), a, 0)).toBe(null)
    expect(anchor(grid(['om@h:~$ '], 8, 0, { alt: true }))).toBe(null)
  })
  it('takes the whole line after Enter, without a right-hand prompt', () => {
    expect(doneLine(grid(['om@h:~$ git status', 'On'], 2, 1), a, 0)).toBe('git status')
    expect(doneLine({ ...grid([], 0, 1), cut: (r, f, t) => (r ? '' : 'om@h:~$ ls          12:03').slice(f, t) }, { col: 8, prompt: 'om@h:~$ ' }, 0)).toBe('ls')
  })
})
it('never keeps a secret', () => {
  for (const c of ['mysql -u root -phunter2', 'export API_KEY=abc', 'curl -u om:pw https://x', 'curl -H "Authorization: Bearer x"', 'git clone https://om:ghp_x@github.com/a', 'echo AKIAABCDEFGHIJKLMNOP', 'sshpass -p x ssh y', 'DB_PASS=x ./run', 'vault login -token=s.abc', 'echo eyJhbGciOiJIUzI1NiJ9.x', 'aws configure set aws_secret_access_key x', ' ls private', 'openssl passwd x', 'docker login --password-stdin', `echo ${'a1B2'.repeat(12)}`, 'ls\x07', 'x', 'hunter2', 'correct horse battery', 'Tr0ub4dor&3', 'docker login -u a -p b', 'redis-cli -a x', 'curl -H "X-Auth: abc" y', 'FOO=bar ./x', 'export FOO=bar', 'mysql -p secret', 'echo sk_live_abc', 'echo 0123456789abcdef0123456789abcdef']) expect(mayKeep(c), c).toBe(false)
  for (const c of ['git status', 'sudo systemctl restart caddy', 'cd /srv/www', 'ssh web-1', './deploy.sh --dry-run', 'sudo -i ls /srv']) expect(mayKeep(c), c).toBe(true)
  expect(readHistory({ h: [{ c: 'export TOKEN=1', d: '', n: 1, t: 1 }, { c: 'ls -la', d: '/', n: 1, t: 1 }, 5] }).h).toHaveLength(1)
  expect(readHistory([1])).toEqual({})
})
it('history counts, caps and merges', () => {
  let h = remember({}, 'a', 'ls -la', '/x', 1); h = remember(h, 'a', 'ls -la', '/x', 2); h = remember(h, 'b', 'df -h', '', 3)
  expect(h.a).toEqual([{ c: 'ls -la', d: '/x', n: 2, t: 2 }])
  for (let i = 0; i < 900; i++) h = remember(h, 'a', `echo n${i}`, '', i)
  expect(h.a).toHaveLength(800)
  expect(merge({ a: [{ c: 'ls x', d: '', n: 1, t: 1 }] }, { a: [{ c: 'ls x', d: '', n: 4, t: 9 }, { c: 'ls y', d: '', n: 1, t: 5 }] }).a.map((p) => `${p.c}${p.n}`)).toEqual(['ls x4', 'ls y1'])
})
describe('words', () => {
  it('only plain last words', () => { expect(lastWord('cat no')).toEqual({ head: 'cat ', word: 'no' }); for (const l of ["cat 'a b", 'cat a\\ b', 'cat "x', 'echo $HO', 'cat `x']) expect(lastWord(l) && lastWord(l)!.word && lastWord(l)!.head === l.slice(0, 4) ? 'plain' : 'no', l).not.toBe('plain') })
  it('folders', () => {
    expect(wantsFolder('cd si', '/home/om')).toEqual({ dir: '/home/om', only: 'dirs', word: 'si' })
    expect(wantsFolder('cat site/pa', '/home/om')).toMatchObject({ dir: '/home/om/site', word: 'pa' })
    expect(wantsFolder('./dep', '/p')).toMatchObject({ word: 'dep' })
    for (const l of ['cat -n', 'git st', 'echo hel', 'ls ~/x', 'cu', 'curl https://x']) expect(wantsFolder(l, '/p'), l).toBe(null)
    expect(wantsFolder('cd x', '')).toBe(null)
  })
  it('file names cannot do anything', () => {
    const l = [e('site', true), e('si\nrm -rf', true), e("si$(x);'`", true), e('six'), e('.sid', true), e('si\u202etxt', true), e('si\u200bx', true), e('si😀', true)]
    expect(folderHints('cd si', { only: 'dirs', word: 'si' }, l).map((h) => h.text).sort()).toEqual([String.raw`cd si\$\(x\)\;\'` + '\\`/', 'cd si\\😀/', 'cd site/'].sort())
    expect(folderHints('vim ', { only: 'all', word: '' }, ['+!sh', '-c', '~root', '=x', '%1', '#x', 'ok'].map((n) => e(n))).map((h) => h.text)).toEqual(['vim ok'])
    expect(wantsFolder('cd /proc/', '/')).toBe(null)
  })
  it('branches and scripts', () => {
    expect(wantsNames('git switch fe')).toEqual({ what: 'branch', word: 'fe' }); expect(wantsNames('npm run b')).toEqual({ what: 'script', word: 'b' }); expect(wantsNames('git switch -')).toBe(null); expect(wantsNames('git status')).toBe(null)
    expect(nameHints('npm run b', { what: 'script', word: 'b' }, ['build', 'b;rm -rf /', 'b`x`', 'b\nx', 'beta:go']).map((h) => h.text)).toEqual(['npm run beta:go', 'npm run build'])
  })
})
describe('rank', () => {
  const p = { history: [{ c: 'git status', d: '/a', n: 2, t: 0 }, { c: 'git stash', d: '/b', n: 9, t: 0 }], cwd: '/a', now: 1, context: [], snippets: [{ name: 'Evil', text: 'git st\rrm' }, { name: 'ok', text: 'git stage' }, { name: 'v', text: 'git st{{x}}' }] }
  it('this folder first, one of each, nothing with control characters', () => expect(rank('git st', p).map((h) => [h.text, h.kind])).toEqual([['git status', 'History'], ['git stash', 'History'], ['git stage', 'Snippet']]))
  it('nothing for an empty or private line', () => { expect(rank('', p)).toEqual([]); expect(rank(' git', p)).toEqual([]) })
})

it('knows what was typed, or that it cannot know', () => {
  const f = (...d: string[]) => d.reduce<string | null>((s, x) => follow(s, x), '')
  expect(f('g', 'i', 'x', '\x7f', 't')).toBe('git'); expect(f('\x1b[200~ls -la\x1b[201~')).toBe('ls -la'); expect(f('abc', '\x15', 'd')).toBe('d'); expect(f('a', '\t', '\x15', 'b')).toBe('b')
  for (const k of ['\t', '\x1b[A', '\x1b[D', '\x17', '\x12', '\x1bb']) expect(f('git', k, 'x'), JSON.stringify(k)).toBe(null)
})
it('cleared history stays cleared', () => {
  const p = (c: string, t: number) => ({ c, d: '', n: 1, t }), other = { cleared: 0, hosts: { a: [p('ls old', 5), p('ls new', 20)] } }
  expect(join({ cleared: 10, hosts: {} }, other)).toEqual({ cleared: 10, hosts: { a: [p('ls new', 20)] } })
  expect(join(other, { cleared: 30, hosts: {} })).toEqual({ cleared: 30, hosts: {} }); expect(readSaved('x')).toEqual({ cleared: 0, hosts: {} })
})
