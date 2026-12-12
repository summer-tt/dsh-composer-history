/**
 * Real Loader composition + built-artifact + export-contract suite (community
 * five-layer model, layer 4). An independent process mounts the vendored
 * Loader over a cordis.yml with the settings service row + the plugin row +
 * config, proving module unwrapping, config schema application, and the
 * `0.1.7` settings contract on the host half (the entry claims the
 * generated-form presentation, and the Loader-resolved config reaches its
 * fiber as the LIVE references the browser half reads). It also carries the
 * invalid-config regression and the function-plugin namespace contract (no
 * default export) against the built `lib/index.js`.
 * @module dsh-composer-history/tests/composition.spec
 */

import { afterAll, describe, expect, it } from 'vitest'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as plugin from '../src/index.ts'
import { SETTINGS_ENTRY_ID } from '../src/index.ts'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const runner = join(repositoryRoot, 'scripts', 'loader-runner.mjs')
const builtEntry = resolve(repositoryRoot, process.env.COMPOSER_TEST_DIR ?? 'lib', 'index.js')

/** One cordis.yml: just the plugin row with config (the runner fakes settings). */
function configFor(pluginRow: string, configLines: string[] = []): string {
  return [
    `- name: ${JSON.stringify(pluginRow)}`,
    ...(configLines.length > 0 ? ['  config:', ...configLines.map(line => `    ${line}`)] : []),
    '',
  ].join('\n')
}

const temporaryRoot = mkdtempSync(join(tmpdir(), 'dsh-composer-history-loader-'))

function runLoader(configPath: string) {
  const result = spawnSync(process.execPath, [runner, configPath], {
    cwd: temporaryRoot,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: temporaryRoot,
      USERPROFILE: temporaryRoot,
      TMPDIR: temporaryRoot,
      TMP: temporaryRoot,
      TEMP: temporaryRoot,
      DSH_HOME: join(temporaryRoot, 'dsh'),
      DSH_AGENTS_HOME: join(temporaryRoot, 'agents'),
      GIT_CONFIG_NOSYSTEM: '1',
      NO_PROXY: '*',
    },
    timeout: 120_000,
  })
  if (result.error !== undefined) throw result.error
  return result
}

afterAll(() => {
  rmSync(temporaryRoot, { recursive: true, force: true })
})

describe('function-plugin contract', () => {
  it('carries no default export and the Loader unwrap round-trips the namespace', () => {
    expect('default' in plugin).toBe(false)
    expect(plugin.name).toBe('dsh-composer-history')
    expect(plugin.inject).toEqual([])
    expect(typeof plugin.apply).toBe('function')
    expect(plugin.Config).toBeDefined()
    const loader = Object.create(Loader.prototype)
    const unwrapped = loader.unwrapExports(plugin)
    expect(unwrapped).toBe(plugin)
    expect(unwrapped.name).toBe('dsh-composer-history')
  })

  it('names its settings form after the profile entry the bundle patch mounts', () => {
    // A `0.1.7` form namespace IS the local id of its profile entry, and the
    // browser half binds the same string through `ctx.configForms.get()`. The
    // bundle patch is what fixes that id for a `dsh plugin add` install, so
    // the two halves only agree while the row id matches this constant.
    expect(SETTINGS_ENTRY_ID).toBe('composer-history')
    const patch = readFileSync(join(repositoryRoot, 'cordis.patch.yml'), 'utf8')
    expect(patch).toMatch(new RegExp(`^\\s*(?:-\\s*)?id:\\s*${SETTINGS_ENTRY_ID}\\s*$`, 'mu'))
  })
})

describe('real Loader composition', () => {
  it('claims the generated settings form and honors the config through the Loader', () => {
    const configPath = join(temporaryRoot, 'valid.yml')
    writeFileSync(configPath, configFor(pathToFileURL(builtEntry).href, ['maxHistory: 123']))
    const evidence = runLoader(configPath)
    expect(evidence.status, `stdout:\n${evidence.stdout}\nstderr:\n${evidence.stderr}`).toBe(0)
    expect(evidence.stdout).toMatch(/DSH_LOADER_RESULT/u)
    const marker = evidence.stdout.match(/DSH_LOADER_RESULT (.+)$/mu)
    expect((JSON.parse(marker![1]!) as { maxHistory: number }).maxHistory).toBe(123)
  })

  it.each([
    ['maxHistory', '-1', 'number >= 0', '-1'],
    ['historyScope', 'universe', '"session" | "workspace"', '"universe"'],
  ])('rejects invalid %s through the Loader schema', (field, value, rule, received) => {
    const configPath = join(temporaryRoot, `invalid-${field}.yml`)
    writeFileSync(configPath, configFor(pathToFileURL(builtEntry).href, [`${field}: ${value}`]))
    const evidence = runLoader(configPath)
    expect(evidence.signal).toBeNull()
    expect(evidence.status, evidence.stderr).toBe(1)
    const issues = [{ path: [field], message: `$.${field} expected ${rule} but got ${received}` }]
    expect(evidence.stderr.trim()).toBe(`DSH_LOADER_VALIDATION ${JSON.stringify(issues)}`)
  })
})
