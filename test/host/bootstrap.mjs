/**
 * Test bootstrap for the host-contract suite.
 *
 * The installed DSH ships its packages inside `app.asar`, and a profile plugin
 * resolves `@deepseek-ai/*` through the host's runtime interception rather than
 * through `node_modules`. This hook reproduces that routing for the test
 * process, so tests exercise the exact host modules the plugin will use.
 *
 * Run with the Electron binary (`ELECTRON_RUN_AS_NODE=1`) and `--import`:
 *   node --import ./test/host/bootstrap.mjs --test ./test/host/*.test.mjs
 */

import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Package roots searched in order: the DSH installation, then the profile. */
const roots = []
const installDir = process.env.DSH_INSTALL_DIR
const strict = process.env.DSHMEM_HOST_STRICT === '1'
if (installDir !== undefined && installDir !== '') {
  // <root>/node_modules/@deepseek-ai/dsh -> <root>/node_modules
  roots.push(resolve(installDir, '..', '..'))
}
const profileDir = process.env.DSH_PROFILE_DIR
if (profileDir !== undefined && profileDir !== '') {
  roots.push(join(profileDir, 'node_modules'))
}

/** Supported bare specifiers, limited to what the plugin imports at runtime. */
function isHostSpecifier(specifier) {
  return specifier === 'zod'
    || specifier.startsWith('@deepseek-ai/')
}

/** Read the export target of one package subpath. */
function targetOf(manifest, subpath) {
  const exportsField = manifest.exports
  if (exportsField !== undefined) {
    if (subpath === '' && typeof exportsField === 'string') return exportsField
    const entry = subpath === '' ? exportsField['.'] : exportsField[subpath]
    if (typeof entry === 'string') return entry
    if (entry !== null && typeof entry === 'object') {
      return entry.import ?? entry.default ?? entry.node ?? undefined
    }
  }
  return subpath === '' ? manifest.main ?? undefined : undefined
}

/** Resolve one bare specifier to a file URL inside the first root that has it. */
function resolveHost(specifier) {
  const parts = specifier.split('/')
  const name = specifier.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]
  const subpath = specifier.slice(name.length)
  for (const root of roots) {
    const packageDir = join(root, name)
    const manifestPath = join(packageDir, 'package.json')
    if (!existsSync(manifestPath)) continue
    let manifest
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    } catch {
      continue
    }
    const target = targetOf(manifest, subpath)
    if (typeof target !== 'string') continue
    const file = join(packageDir, target)
    if (!existsSync(file)) continue
    return pathToFileURL(file).href
  }
  return undefined
}

export const hostSkipReason = installDir === undefined || installDir === ''
  ? 'DSH_INSTALL_DIR is not set'
  : resolveHost('@deepseek-ai/dsh-tools') === undefined
    ? 'the installed DSH packages cannot be resolved from DSH_INSTALL_DIR'
    : undefined

export const hostAvailable = hostSkipReason === undefined

if (strict && !hostAvailable) {
  throw new Error(`dshmem host tests: ${hostSkipReason}`)
}

if (hostAvailable) {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (!isHostSpecifier(specifier)) return nextResolve(specifier, context)
      const url = resolveHost(specifier)
      if (url === undefined) return nextResolve(specifier, context)
      return { url, shortCircuit: true }
    },
  })
}
