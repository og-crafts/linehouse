// Builds the remote desktop helper and puts it where the bundler looks: src-tauri/binaries/linehouse-rdp-<target>.
// Usage: node scripts/build-helper.mjs [target] [--debug]. "universal-apple-darwin" joins both Mac builds.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
const args = process.argv.slice(2), debug = args.includes('--debug')
const host = /host: (.+)/.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))[1].trim()
const target = args.find((a) => !a.startsWith('--')) ?? host
const sh = (c, a) => execFileSync(c, a, { stdio: 'inherit' })
const one = (t) => { sh('cargo', ['build', '--manifest-path', 'rdp/Cargo.toml', '--locked', '--target', t, ...(debug ? [] : ['--release'])]); return `rdp/target/${t}/${debug ? 'debug' : 'release'}/linehouse-rdp${t.includes('windows') ? '.exe' : ''}` }
mkdirSync('src-tauri/binaries', { recursive: true })
const to = `src-tauri/binaries/linehouse-rdp-${target}${target.includes('windows') ? '.exe' : ''}`
if (target === 'universal-apple-darwin') { const l = ['aarch64-apple-darwin', 'x86_64-apple-darwin'].map(one); sh('lipo', ['-create', '-output', to, ...l]); ['aarch64-apple-darwin', 'x86_64-apple-darwin'].forEach((t, i) => copyFileSync(l[i], `src-tauri/binaries/linehouse-rdp-${t}`)) } else copyFileSync(one(target), to)
console.log(to)
