import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import pkg from '../package.json'
import changelog from '../changelog.json'
import conf from '../src-tauri/tauri.conf.json'
const toml = (p: string) => /^version = "(.+)"/m.exec(readFileSync(p, 'utf8'))![1]
it('every version and the newest changelog entry agree', () => {
  expect([conf.version, toml('src-tauri/Cargo.toml'), toml('crates/core/Cargo.toml'), changelog.releases[0].version]).toEqual(Array(4).fill(pkg.version))
})
it('the page may not run foreign code', () => {
  const csp = conf.app.security.csp
  expect(csp).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline|https:/)
  expect(JSON.stringify(conf)).not.toContain('withGlobalTauri')
})
