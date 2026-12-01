/**
 * Connectivity check for the built-in OpenAI-compatible embedding provider.
 *
 * The key is read from the environment (preferred) or `--key` (visible in shell
 * history, so use it only for a throwaway token):
 *
 *   $env:DSHMEM_EMBEDDING_KEY = '...'; npm run check:embedding
 *   node scripts/check-embedding.mjs --base-url https://api.openai.com/v1 --model text-embedding-3-small
 *
 * Exits 0 and prints one JSON line when the endpoint answers with a vector.
 */

import { performance } from 'node:perf_hooks'
import { OpenAIEmbeddingProvider, embeddingEndpoint, readApiKey, readApiKeyFile } from '../dist/providers/embedding.js'

const ENV_NAMES = ['DSHMEM_EMBEDDING_KEY', 'DSHMEM_EMBEDDING_KEY', 'OPENAI_API_KEY']
const args = process.argv.slice(2)

/** Read one `--name value` flag. */
function flag(name) {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : undefined
}

const baseUrl = flag('base-url') ?? process.env.DSHMEM_EMBEDDING_BASE_URL ?? 'https://api.openai.com/v1'
const model = flag('model') ?? process.env.DSHMEM_EMBEDDING_MODEL ?? 'text-embedding-3-small'
const keyFile = flag('key-file') ?? process.env.DSHMEM_EMBEDDING_KEY_FILE ?? ''
const key = flag('key') ?? readApiKeyFile(keyFile) ?? ''
const resolved = key !== '' ? key : ENV_NAMES.map(readApiKey).find(value => value !== '')

if (resolved === undefined || resolved === '') {
  console.error(`No embedding key found. Set one of ${ENV_NAMES.join(', ')}, pass --key, or pass --key-file.`)
  console.error('PowerShell: $env:DSHMEM_EMBEDDING_KEY = "your-token"; npm run check:embedding')
  console.error('Or:         node scripts/check-embedding.mjs --key-file ~/.dsh/embedding.key')
  process.exit(2)
}

try {
  const provider = new OpenAIEmbeddingProvider({ baseUrl, model, apiKey: resolved })
  const started = performance.now()
  const vectors = await provider.embed(['记忆插件的向量召回连通性测试：深色主题'], AbortSignal.timeout(20_000))
  const [vector] = vectors
  console.log(JSON.stringify({
    ok: true,
    endpoint: embeddingEndpoint(baseUrl),
    model,
    dimension: vector?.length ?? 0,
    latencyMs: Math.round(performance.now() - started),
  }, null, 2))
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    endpoint: embeddingEndpoint(baseUrl),
    model,
    error: error instanceof Error ? error.message : String(error),
  }, null, 2))
  process.exit(1)
}
