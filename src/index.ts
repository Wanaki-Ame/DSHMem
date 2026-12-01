/**
 * DSHMem plugin entry: resolve configuration, open the record store, build the
 * memory service, register the five tools, install the hooks, and release
 * everything when the plugin unloads.
 * @module dshmem
 */

import type { DshMemConfig } from './config.js'
import { resolveConfig } from './config.js'
import { AuditLog } from './governance/audit.js'
import { createEstimator } from './search/budget.js'
import type { HostTokenMeter } from './search/budget.js'
import { MemoryService } from './memory/service.js'
import { openRecordStore } from './storage/open-store.js'
import { IdentityResolver } from './host/identity.js'
import { MemoryRuntime } from './host/runtime.js'
import { ProviderLoader } from './providers/loader.js'
import { OpenAIEmbeddingProvider, resolveApiKey } from './providers/embedding.js'
import { VectorChannel } from './providers/vector-channel.js'
import { Distiller } from './providers/distill.js'
import type { DistillProvider, VectorProvider } from './providers/types.js'
import type { HostContext } from './host/types.js'

export { Config } from './config-schema.js'

/**
 * Cordis plugin name used by loader diagnostics and by the settings namespace.
 * It intentionally stays `dshmem` after the 0.3.0 rename: the browser half, the
 * profile entry id, and the storage domain all key on this identity, so changing
 * it would orphan saved settings. The package is published as `dsh-engram`.
 */
export const name = 'dshmem'

/** The tools registry is the one service this plugin cannot work without. */
export const inject = ['tools']

/**
 * Activate the plugin.
 *
 * Activation order follows the implementation plan: validate configuration,
 * open the store, load persisted records, then register tools and hooks. A
 * store failure rejects activation with a path in the message instead of
 * serving a half-working memory.
 * @param ctx - plugin context.
 * @param raw - configuration supplied by the profile patch.
 * @returns when tools and hooks are installed.
 */
export async function apply(ctx: HostContext, raw: DshMemConfig | undefined): Promise<void> {
  const config = resolveConfig(raw)
  if (!config.enabled) {
    ctx.logger.info('dshmem: disabled by configuration; no tools or hooks registered')
    return
  }
  const warn = (message: string): void => {
    ctx.logger.warn(message)
  }

  const estimator = createEstimator(asHostMeter(ctx.get('tokenMeter')), config.tokenCalibration)
  const audit = new AuditLog({
    fileEnabled: config.audit.enabled && config.audit.path !== '',
    file: config.audit.path,
    maxEntries: config.audit.maxEntries,
    warn,
  })
  const store = await openRecordStore(ctx, config, warn)

  const loader = new ProviderLoader(warn)
  const channels: VectorChannel[] = []
  let vectorMode = 'off'
  if (config.vector.enabled) {
    const channelOptions = {
      timeoutMs: config.vector.timeoutMs,
      maxCandidates: config.vector.maxCandidates,
      topK: config.vector.topK,
      minScore: config.vector.minScore,
      concurrency: config.vector.concurrency,
      cacheLimit: 4096,
    }
    if (config.vector.baseUrl !== '') {
      const credentials = resolveApiKey(config.vector.apiKeyEnv, config.vector.apiKeyFile, config.vector.apiKey)
      if (credentials.key === '') {
        warn(`dshmem: vector recall needs a key (settings field, ${config.vector.apiKeyEnv}, or vector.apiKeyFile); continuing with lexical recall only`)
      } else {
        channels.push(new VectorChannel(new OpenAIEmbeddingProvider({
          baseUrl: config.vector.baseUrl,
          model: config.vector.model,
          apiKey: credentials.key,
          ...config.vector.dimensions > 0 ? { dimensions: config.vector.dimensions } : {},
        }), channelOptions))
        vectorMode = `openai:${config.vector.model}(${credentials.source})`
      }
    } else if (config.vector.provider !== '') {
      const provider = await loader.load<VectorProvider>(config.vector.provider, 'vector', isVectorProvider)
      if (provider === undefined) {
        warn('dshmem: vector recall is enabled but no provider loaded; continuing with lexical recall only')
      } else {
        channels.push(new VectorChannel(provider, channelOptions))
        vectorMode = provider.id
      }
    } else {
      warn('dshmem: vector recall is enabled but neither vector.baseUrl nor vector.provider is set')
    }
  }

  const service = new MemoryService({
    store,
    config,
    audit,
    estimator,
    channels,
    warn,
  })
  await service.init()

  const resolver = new IdentityResolver({ projectId: config.projectId, warn })

  let runtime: MemoryRuntime | undefined
  let distiller: Distiller | undefined
  if (config.distill.enabled) {
    const provider = await loader.load<DistillProvider>(config.distill.provider, 'distillation', isDistillProvider)
    if (provider === undefined) {
      warn('dshmem: distillation is enabled but no provider loaded; turns are not distilled')
    } else {
      distiller = new Distiller({
        provider,
        service,
        config,
        audit,
        isSessionActive: (sessionId: string) => runtime?.isSessionActive(sessionId) ?? false,
        warn,
      })
    }
  }

  runtime = new MemoryRuntime({
    ctx,
    config,
    service,
    audit,
    resolver,
    ...distiller === undefined ? {} : { distiller },
  })
  runtime.registerTools()
  runtime.installHooks()
  ctx.effect(() => () => runtime.dispose())

  ctx.logger.info(
    `dshmem: ready (store=${store.kind}, autoRecall=${config.autoRecall}, `
    + `vector=${vectorMode}, distill=${distiller === undefined ? 'off' : distiller.providerId})`,
  )
}

/** Read the optional host token meter without failing when it is absent. */
function asHostMeter(value: unknown): HostTokenMeter | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as { estimateMessage?: unknown }
  return typeof candidate.estimateMessage === 'function' ? candidate as HostTokenMeter : undefined
}



/** Shape check for one vector provider module. */
function isVectorProvider(value: unknown): value is VectorProvider {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { id?: unknown; embed?: unknown }
  return typeof candidate.id === 'string' && candidate.id !== '' && typeof candidate.embed === 'function'
}

/** Shape check for one distillation provider module. */
function isDistillProvider(value: unknown): value is DistillProvider {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { id?: unknown; extract?: unknown }
  return typeof candidate.id === 'string' && candidate.id !== '' && typeof candidate.extract === 'function'
}


