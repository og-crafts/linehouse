# Releasing

1. Bump the version in `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `crates/core/Cargo.toml`; add the release at
   the top of `changelog.json`. `tests/release.test.ts` fails until they agree.
2. Merge to `main`, then `git tag -a vX.Y.Z -m "Linehouse X.Y.Z" && git push origin vX.Y.Z`.
3. CI attaches installers to a **draft** release (Windows, Linux x64/ARM64, macOS universal). The owner publishes it.
   A plain tag becomes Latest and reaches installed apps; `-SNAPSHOT` and `-rc` tags are pre-releases and do not.

## In-app updates (once, owner)

`npx tauri signer generate -w <path outside the repo>`; put the public key in `tauri.conf.json` under
`plugins.updater.pubkey` with the endpoint, and the private key and password in the repository secrets
`TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Losing the key means installed apps can never be
updated in place, so back it up. Until then the updater is not loaded and says updates are not set up.

Windows and macOS builds are unsigned until the owner arranges certificates.
