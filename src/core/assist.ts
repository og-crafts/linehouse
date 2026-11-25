/** Suggestions while typing. The line is read off the screen, so nothing is added to anyone's shell: what does not echo
 * (a password) is never seen, and a screen that does not look like a prompt gives nothing. Pure, no React. */
import type { Entry } from './api'

/** The part of a terminal this needs. Rows are absolute (scrollback included). */
export interface Grid { x: number; y: number; cols: number; alt: boolean; row(y: number): { text: string; wrapped: boolean } | null; cut(y: number, from: number, to?: number): string }
export interface Anchor { col: number; prompt: string }

/** Does the text before the cursor look like a shell waiting for a command? */
export function isPrompt(t: string): boolean {
  if (!t.trim() || t.length > 200) return false
  if (/(?:>>>|\.\.\.|In \[\d+\]:)\s*$/.test(t) || /pass(word|phrase|code)|pin\b|otp|verification|\[y\/n\]/i.test(t)) return false
  // psql (postgres=# ) and the like are not shells.
  if (/=[#>*(]?\s*$|=[#>]\s*$/.test(t) || /^\s*(?:lftp|s?ftp|mysql|mariadb|sqlite|redis|mongo|psql)\b/i.test(t)) return false
  if (/[$#%❯➜λ»]\s*$/.test(t)) return /\s$/.test(t) || /[$#%]$/.test(t)
  // ">" alone belongs to many programs (mysql>); a shell prompt with it also shows where you are.
  return />\s$/.test(t) && /[@~/\\]/.test(t)
}
/** Called when a key is about to be sent and nothing is being followed yet. */
export function anchor(g: Grid): Anchor | null {
  if (g.alt) return null
  const prompt = g.cut(g.y, 0, g.x)
  return isPrompt(prompt) ? { col: g.x, prompt } : null
}
/** What has been typed since the prompt, up to the cursor. Null when the screen is no longer what it was. */
export function typedLine(g: Grid, a: Anchor, at: number): string | null {
  if (g.alt || at < 0 || g.y < at || g.cut(at, 0, a.col) !== a.prompt) return null
  let o = ''
  for (let y = at; y <= g.y; y++) {
    if (y > at && !g.row(y)?.wrapped) return null
    o += g.cut(y, y === at ? a.col : 0, y === g.y ? g.x : undefined)
  }
  return o
}
/** The whole line, once Enter has moved the cursor past it. */
export function doneLine(g: Grid, a: Anchor, at: number): string | null {
  if (g.alt || at < 0 || g.cut(at, 0, a.col) !== a.prompt) return null
  let o = g.cut(at, a.col)
  for (let y = at + 1; g.row(y)?.wrapped; y++) o += g.cut(y, 0)
  // Anything after a long gap is a right-hand prompt, not part of the command.
  return o.trimEnd().replace(/ {4,}\S.*$/, '').trimEnd()
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u
/** Typed at a prompt by mistake, a password is a line of its own: only lines that start like a command are kept. */
const KNOWN = new Set('ansible apt apt-get awk aws basename bash brew bzip2 cargo cat cd certbot chmod chown chgrp clear cmake code composer cp crontab curl cut date dd df diff dig dirname dmesg dnf docker docker-compose du echo emacs env fail2ban-client fdisk find firewall-cmd free gcc gh git go grep groups gunzip gzip head helm history hostname hostnamectl htop id ifconfig ip iptables java jobs journalctl jq kill killall kubectl last less ln locate ls lsblk lscpu lsof make man mkdir mount mv nano nc netstat nginx node npm npx nslookup pacman ping pip pip3 pkill pnpm podman ps python python3 rg rm rmdir rsync ruby rustup scp screen sed service snap sort ss ssh stat strace sudo systemctl tail tar tee terraform tmux touch tr traceroute tree ufw umount uname unzip uptime useradd usermod vi vim watch wc wget which whoami xargs yarn yum zcat zfs zip zpool'.split(' '))
const SECRET = [/^\s*(?:export\s+|set\s+|declare\s.*\s)?[A-Za-z_]\w*=/, /\blogin\b/, /\b(?:mysql|mariadb|mysqldump|mysqladmin|docker|podman|mongo\w*|psql)\b.*\s-p\s+\S/, /\bredis-cli\b.*\s-a\b/, /\b(?:sk|pk|rk)_(?:live|test)_\w+/, /\b[0-9a-f]{32,}\b/i, /\b(?:X|Cookie|Set)-?[\w-]*:\s/i, /pass(word|wd|phrase)?\b|passwd|pwd=|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|credential|bearer|authorization|\bauth\b/i, /:\/\/[^/\s:@]+:[^/\s@]+@/, /\b(?:mysql|mariadb|mysqldump|mysqladmin)\b.*\s-p\S/, /\b(?:sshpass|curl\b.*\s(?:-u|--user)|htpasswd|openssl\s+passwd|chpasswd|smbclient\b.*%|ldap\w+\b.*\s-w)\b/, /\b(?:AKIA|ASIA)[A-Z0-9]{12,}|gh[pousr]_\w{16,}|github_pat_\w+|xox[a-z]-\w+|eyJ[\w-]{10,}\.|sk-[\w-]{16,}|glpat-\w+/, /\b[A-Za-z0-9+/_-]{40,}={0,2}\b/, /\b[A-Z][A-Z0-9_]*(?:KEY|PASS|PW|SECRET|TOKEN|CRED)[A-Z0-9_]*=/, /-----BEGIN/]
const starts = (line: string) => { const w = line.replace(/^sudo\s+(?:-\w+\s+)*/, '').split(/\s/)[0]; return /^\.{0,2}\//.test(w) || KNOWN.has(w) }
/** Whether a command may be remembered. A leading space means "do not keep this", as in shells. */
export function mayKeep(line: string): boolean { return line.length > 1 && line.length <= 300 && !/^\s/.test(line) && !CONTROL.test(line) && /^(?:sudo\s+)?(?:\.{0,2}\/\S|(\S+)\s)/.test(line) && starts(line) && !SECRET.some((r) => r.test(line)) }

export interface Past { c: string; d: string; n: number; t: number }
/** Per host, newest use first. */
export type History = Record<string, Past[]>
/** What is on disk. Lines from before `cleared` never come back, whichever window still has them. */
export interface Saved { cleared: number; hosts: History }
export function readSaved(x: unknown): Saved { const o = (x && typeof x === 'object' ? x : {}) as { cleared?: unknown; hosts?: unknown }; return { cleared: typeof o.cleared === 'number' && Number.isFinite(o.cleared) ? o.cleared : 0, hosts: readHistory(o.hosts) } }
export function join(a: Saved, b: Saved): Saved { const cleared = Math.max(a.cleared, b.cleared), m = merge(a.hosts, b.hosts); return { cleared, hosts: Object.fromEntries(Object.entries(m).map(([h, l]) => [h, l.filter((p) => p.t > cleared)] as [string, Past[]]).filter(([, l]) => l.length)) } }
const PER_HOST = 800, HOSTS = 200
export function readHistory(x: unknown): History {
  const o: History = {}
  if (!x || typeof x !== 'object' || Array.isArray(x)) return o
  for (const [h, l] of Object.entries(x).slice(0, HOSTS)) if (Array.isArray(l) && h !== '__proto__') o[h] = l.filter((p) => p && typeof p.c === 'string' && typeof p.d === 'string' && typeof p.n === 'number' && typeof p.t === 'number' && p.d.length <= 300 && mayKeep(p.c)).slice(0, PER_HOST)
  return o
}
export function remember(h: History, host: string, c: string, d: string, t: number): History {
  if (!mayKeep(c)) return h
  if (d.length > 300 || CONTROL.test(d)) d = ''
  const l = h[host] ?? [], was = l.find((p) => p.c === c && p.d === d)
  return { ...h, [host]: [{ c, d, n: (was?.n ?? 0) + 1, t }, ...l.filter((p) => p !== was)].slice(0, PER_HOST) }
}
/** Two windows may both have added: keep every line, the higher count and the later time. */
export function merge(a: History, b: History): History {
  const o: History = {}
  for (const h of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const m = new Map<string, Past>()
    for (const p of [...(a[h] ?? []), ...(b[h] ?? [])]) { const k = `${p.d}\n${p.c}`, q = m.get(k); m.set(k, q ? { ...p, n: Math.max(p.n, q.n), t: Math.max(p.t, q.t) } : p) }
    o[h] = [...m.values()].sort((x, y) => y.t - x.t).slice(0, PER_HOST)
  }
  return o
}

export interface Hint { text: string; kind: 'History' | 'Folder' | 'File' | 'Branch' | 'Script' | 'Snippet' | 'Command'; note: string }
const esc = (s: string) => s.replace(/[^\p{L}\p{N}\p{M}_./+@:,-]/gu, (c) => `\\${c}`)
/** Ordinary names only. A name that starts with - or + is an option to many programs, ~ = % # mean something to a shell. */
const ordinary = (n: string) => n.length <= 200 && !CONTROL.test(n) && /^[\p{L}\p{N}._][\p{L}\p{N}\p{M}\p{P}\p{S} ]*$/u.test(n)
/** The last word, when it can be completed safely (no quotes, escapes or expansions in it). */
export function lastWord(line: string): { head: string; word: string } | null {
  const m = /^(.*?)([^\s'"\\$`;&|<>(){}*?!]*)$/s.exec(line)
  return m && (m[1] === '' || /[\s=]$/.test(m[1])) && !/['"\\`]/.test(m[1]) ? { head: m[1], word: m[2] } : null
}
/** Which folder has to be listed for this line, if any. */
export function wantsFolder(line: string, cwd: string): { dir: string; only: 'dirs' | 'all'; word: string } | null {
  const w = lastWord(line)
  if (!w || !cwd) return null
  const cmd = w.head.trim().split(/[|;&]+/).pop()!.trim().replace(/^(sudo|time|nohup)\s+/, '').split(/\s+/)[0]
  const first = w.head.trim() === ''
  if (first ? !/^(\.{0,2}\/)/.test(w.word) : !w.word && !/^(cd|pushd|ls|cat|less|vim?|nano|tail|head|source|rmdir)$/.test(cmd)) return null
  if (!first && (w.word.startsWith('-') || /:\/\//.test(w.word))) return null
  if (!first && /^(git|npm|pnpm|yarn|systemctl|apt|docker|podman|kubectl|ssh|ping|kill|echo|man|export)$/.test(cmd) && !w.word.includes('/')) return null
  const i = w.word.lastIndexOf('/'), base = w.word.slice(0, i + 1)
  if (base.startsWith('~')) return null
  const dir = base.startsWith('/') ? base : `${cwd.replace(/\/$/, '')}/${base}`
  // Listing these can hang or mount things.
  if (/^\/(proc|sys|dev|net|run)(\/|$)/.test(dir)) return null
  return { dir: dir.length > 1 ? dir.replace(/\/+$/, '') || '/' : dir, only: /^(cd|pushd|rmdir)$/.test(cmd) ? 'dirs' : 'all', word: w.word.slice(i + 1) }
}
export function folderHints(line: string, want: { only: 'dirs' | 'all'; word: string }, list: Entry[]): Hint[] {
  return list.filter((e) => e.name.startsWith(want.word) && e.name !== want.word && ordinary(e.name) && (want.only === 'all' || e.dir || e.link) && (want.word.startsWith('.') || !e.name.startsWith('.')))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)).slice(0, 5)
    .map((e) => ({ text: line + esc(e.name.slice(want.word.length)) + (e.dir ? '/' : ''), kind: e.dir ? 'Folder' : 'File', note: e.dir ? 'In this folder' : 'File in this folder' }))
}
/** `git switch fe` wants branches, `npm run b` wants scripts. */
export function wantsNames(line: string): { what: 'branch' | 'script'; word: string } | null {
  const b = /^\s*git\s+(?:switch|checkout|merge|rebase|branch\s+-[dD])\s+([\w./-]*)$/.exec(line)
  if (b && !b[1].startsWith('-')) return { what: 'branch', word: b[1] }
  const s = /^\s*(?:npm|pnpm|yarn)\s+run\s+([\w.:-]*)$/.exec(line)
  return s && !s[1].startsWith('-') ? { what: 'script', word: s[1] } : null
}
export function nameHints(line: string, want: { what: 'branch' | 'script'; word: string }, names: string[]): Hint[] {
  const ok = want.what === 'branch' ? /^\w[\w./-]*$/ : /^\w[\w.:-]*$/
  return names.filter((n) => n.startsWith(want.word) && n !== want.word && n.length <= 120 && ok.test(n)).sort().slice(0, 5).map((n) => ({ text: line + n.slice(want.word.length), kind: want.what === 'branch' ? 'Branch' : 'Script', note: want.what === 'branch' ? 'In this repository' : 'From package.json' }))
}
const COMMON: [string, string][] = [['git status', 'What has changed'], ['git diff', 'Changes not staged'], ['git log --oneline -20', 'Last 20 commits'], ['git pull', 'Get and merge remote changes'], ['git stash', 'Set changes aside'], ['git switch ', 'Change branch'], ['git add -p', 'Stage piece by piece'], ['git commit -m ', 'Commit with a message'], ['ls -la', 'All files with details'], ['df -h', 'Free disk space'], ['du -sh * | sort -h', 'Size of each item here'], ['free -h', 'Memory in use'], ['tail -f ', 'Follow a file'], ['grep -rn ', 'Find text in files'], ['find . -name ', 'Find files by name'], ['ps aux --sort=-%mem | head', 'Biggest programs by memory'], ['ss -tlnp', 'Listening ports'], ['systemctl status ', 'State of a service'], ['systemctl list-units --failed', 'Services that failed'], ['sudo systemctl restart ', 'Restart a service'], ['journalctl -fu ', 'Follow a service’s log'], ['journalctl -p err -b', 'Errors since start'], ['docker ps', 'Running containers'], ['docker compose up -d', 'Start in the background'], ['docker compose logs -f', 'Follow logs'], ['podman ps', 'Running containers'], ['kubectl get pods', 'Pods in this namespace'], ['tar -czf ', 'Make a .tar.gz'], ['tar -xzf ', 'Unpack a .tar.gz'], ['chmod +x ', 'Make runnable'], ['uptime', 'Load and time since start'], ['htop', 'Watch processes'], ['apt list --upgradable', 'Updates waiting'], ['npm run ', 'Run a script'], ['rsync -av ', 'Copy a folder'], ['curl -I ', 'Headers of a page']]
/** What the person has really typed since the prompt. Null once keys were used whose effect only the shell knows. */
export function follow(shadow: string | null, sent: string): string | null {
  // eslint-disable-next-line no-control-regex
  const d = sent.replace(/^\x1b\[200~([^\x1b]*)\x1b\[201~$/, '$1')
  // An emptied line can be followed again; should the shell have kept a part of it, the screen will not match.
  if (d === '\x15') return ''
  if (shadow === null) return null
  if (d === '\x7f' || d === '\b') return [...shadow].slice(0, -1).join('')
  // eslint-disable-next-line no-control-regex
  return /[\x00-\x1f\x7f]/.test(d) ? null : shadow + d
}
/** Everything known at once, best first, each line offered once. */
export function rank(line: string, p: { history: Past[]; cwd: string; now: number; context: Hint[]; snippets: { name: string; text: string; raw?: boolean }[] }): Hint[] {
  if (!line.trim() || /^\s/.test(line)) return []
  const past = new Map<string, { n: number; t: number; here: number }>()
  for (const x of p.history) if (x.c.startsWith(line) && x.c !== line) { const q = past.get(x.c) ?? { n: 0, t: 0, here: 0 }; past.set(x.c, { n: q.n + x.n, t: Math.max(q.t, x.t), here: q.here + (x.d === p.cwd && p.cwd ? x.n : 0) }) }
  const score = (x: { n: number; t: number; here: number }) => Math.log2(1 + x.n) + 3 * Math.log2(1 + x.here) + 4 / (1 + (p.now - x.t) / 86400000)
  const hist: Hint[] = [...past].sort((a, b) => score(b[1]) - score(a[1])).slice(0, 5).map(([c, x]) => ({ text: c, kind: 'History', note: x.here ? `Ran here ${x.here === 1 ? 'once' : `${x.here} times`}` : `Ran ${x.n === 1 ? 'once' : `${x.n} times`} on this host` }))
  const snip: Hint[] = line.length < 2 ? [] : p.snippets.filter((s) => !s.raw && !s.text.includes('{{') && !CONTROL.test(s.text) && s.text.startsWith(line) && s.text !== line).map((s) => ({ text: s.text, kind: 'Snippet', note: s.name }))
  const com: Hint[] = line.length < 2 ? [] : COMMON.filter(([c]) => c.startsWith(line) && c !== line).map(([text, note]) => ({ text, kind: 'Command', note }))
  const seen = new Set<string>()
  return [...hist.slice(0, 2), ...p.context, ...hist.slice(2), ...snip, ...com].filter((h) => h.text.startsWith(line) && !CONTROL.test(h.text) && !seen.has(h.text.trimEnd()) && seen.add(h.text.trimEnd())).slice(0, 5)
}
