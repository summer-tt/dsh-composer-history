import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'tsdown'

// Standalone test runs can overlap each other and the package build. Keep
// their bundles under this ESM package, without cleaning the tracked lib/.
mkdirSync('.tmp', { recursive: true })
const outDir = mkdtempSync(resolve('.tmp/test-'))
try {
  await build({ outDir })
  const vitest = fileURLToPath(import.meta.resolve('vitest/vitest.mjs'))
  const result = spawnSync(process.execPath, [vitest, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, COMPOSER_TEST_DIR: outDir },
  })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  rmSync(outDir, { recursive: true, force: true })
}
