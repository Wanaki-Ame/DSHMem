/**
 * Runs the host-contract suite with the Electron binary, which is the only
 * runtime that can read modules out of DSH's `app.asar`.
 *
 * Uses `stdio: 'inherit'` because the sandbox forbids piped child stdio.
 */

import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const projectRoot = resolve(here, '..')
const hostDir = join(projectRoot, 'test', 'host')
const node = process.env.DSH_NODE_EXECUTABLE
const strict = process.argv.includes('--strict')

if (node === undefined || node === '' || process.env.DSH_INSTALL_DIR === undefined) {
  if (strict) {
    console.error('dshmem host tests: strict mode requires DSH_NODE_EXECUTABLE and DSH_INSTALL_DIR')
    process.exit(2)
  }
  console.log('dshmem host tests: skipped (DSH_NODE_EXECUTABLE or DSH_INSTALL_DIR is not set)')
  process.exit(0)
}

// Node's ESM loader treats a raw Windows path as a URL with a drive-letter
// scheme, so every specifier handed to the CLI must be relative or a file URL.
const asSpecifier = path => `./${relative(projectRoot, path).split('\\').join('/')}`

const files = readdirSync(hostDir)
  .filter(name => name.endsWith('.test.mjs'))
  .sort()
  .map(name => asSpecifier(join(hostDir, name)))

const result = spawnSync(
  node,
  ['--import', asSpecifier(join(hostDir, 'bootstrap.mjs')), '--test', ...files],
  {
    cwd: projectRoot,
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...strict ? { DSHMEM_HOST_STRICT: '1' } : {} },
  },
)

if (result.error !== undefined) {
  console.error(`dshmem host tests: cannot start the host runtime: ${result.error.message}`)
  process.exit(1)
}
process.exit(result.status ?? 1)
