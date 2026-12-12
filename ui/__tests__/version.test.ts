import { describe, expect, it } from 'vitest'
import cargoLock from '../../app/Cargo.lock?raw'
import cargoToml from '../../app/Cargo.toml?raw'
import tauriConf from '../../app/tauri.conf.json?raw'
import packageJson from '../../package.json?raw'

// Each tool reads the version from its own file, so a release bump must change
// all of them; Cargo.lock follows on the next cargo build without --locked.
describe('app version', () => {
  it('is the same in Cargo.toml, Cargo.lock, tauri.conf.json and package.json', () => {
    const cargo = /^\[package\][^[]*?^version = "([^"]+)"/m.exec(cargoToml)?.[1]
    const lock = /name = "markdownviewer"\r?\nversion = "([^"]+)"/.exec(cargoLock)?.[1]
    expect(cargo).toMatch(/^\d+\.\d+\.\d+$/)
    expect({
      lock,
      tauri: (JSON.parse(tauriConf) as { version?: string }).version,
      package: (JSON.parse(packageJson) as { version?: string }).version,
    }).toEqual({ lock: cargo, tauri: cargo, package: cargo })
  })
})
