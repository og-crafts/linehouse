// Writes THIRD-PARTY-NOTICES.txt from the packages that ship in the app.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
const pkg = JSON.parse(readFileSync('package.json', 'utf8')), out = []
for (const n of Object.keys(pkg.dependencies)) { const p = JSON.parse(readFileSync(`node_modules/${n}/package.json`, 'utf8')); out.push(`${n} ${p.version}: ${p.license}`) }
const seen = new Set()
for (const m of ['Cargo.toml', 'rdp/Cargo.toml']) { const d = JSON.parse(execFileSync('cargo', ['metadata', '--format-version=1', '--locked', '--manifest-path', m], { encoding: 'utf8', maxBuffer: 1 << 28 })); for (const p of d.packages) if (p.source) seen.add(`${p.name} ${p.version}: ${p.license ?? `see ${p.license_file}`}`) }
writeFileSync('THIRD-PARTY-NOTICES.txt', `Third-party software. The web parts are used unmodified; sources are on npm and crates.io.\n\n${out.join('\n')}\n\n${[...seen].sort().join('\n')}\n`)
