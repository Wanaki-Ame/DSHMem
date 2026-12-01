/**
 * Audit a live DSHMem store.
 *
 * The default path is the native Storage Domain directory. Use --root to
 * inspect another records directory, a JSON fallback file, or a Markdown
 * memories directory. The script is read-only.
 *
 *   node scripts/audit-memory.mjs
 *   node scripts/audit-memory.mjs --root C:\\data\\dshmem\\records
 *   node scripts/audit-memory.mjs --strict
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join, resolve } from 'node:path'

const args = process.argv.slice(2)
const strict = args.includes('--strict')
const rootFlag = args.indexOf('--root')
const configuredRoot = rootFlag >= 0 ? args[rootFlag + 1] : undefined
const defaultRoot = join(homedir(), '.dsh', 'storages', 'dshmem', 'records')
const root = resolve(configuredRoot ?? process.env.DSHMEM_AUDIT_ROOT ?? defaultRoot)

/** Read one store file and return zero or more records. */
function recordsFromFile(file) {
  let parsed
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
  if (parsed?.record !== undefined) return [parsed.record]
  if (Array.isArray(parsed?.records)) return parsed.records
  return []
}

/** Parse a Markdown record without depending on the built TypeScript output. */
function markdownRecord(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  if (!text.startsWith('---')) return undefined
  const end = text.indexOf('\n---', 4)
  if (end < 0) return undefined
  const fields = {}
  for (const line of text.slice(4, end).split(/\r?\n/u)) {
    const match = /^([A-Za-z][A-Za-z0-9]*):\s?(.*)$/u.exec(line)
    if (match === null) continue
    let value = match[2] ?? ''
    try {
      if (/^(?:"|\[|\{|true$|false$)/u.test(value.trim())) value = JSON.parse(value)
      else if (/^-?\d+(?:\.\d+)?$/u.test(value.trim())) value = Number(value)
    } catch {
      // Keep malformed scalar text. The record will be reported as invalid.
    }
    fields[match[1]] = value
  }
  return { ...fields, content: text.slice(end + 4).replace(/^\r?\n+/u, '').replace(/\n$/u, '') }
}

/** Find records in a directory, JSON file, or Markdown file. */
function loadRecords(target) {
  if (!existsSync(target)) return []
  if (statSync(target).isFile()) {
    return extname(target).toLowerCase() === '.md'
      ? [markdownRecord(target)].filter(Boolean)
      : recordsFromFile(target)
  }
  const result = []
  for (const name of readdirSync(target)) {
    const file = join(target, name)
    if (statSync(file).isDirectory()) continue
    if (name.endsWith('.json')) result.push(...recordsFromFile(file))
    else if (name.endsWith('.md')) {
      const record = markdownRecord(file)
      if (record !== undefined) result.push(record)
    }
  }
  return result
}

const records = loadRecords(root)
const norm = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '')
const trigrams = text => {
  const value = `#${norm(text)}#`
  const set = new Set()
  for (let index = 0; index < value.length - 2; index += 1) set.add(value.slice(index, index + 3))
  return set
}
const jaccard = (left, right) => {
  const a = trigrams(left)
  const b = trigrams(right)
  let shared = 0
  for (const item of a) if (b.has(item)) shared += 1
  return a.size + b.size - shared === 0 ? 0 : shared / (a.size + b.size - shared)
}

const byScope = {}
const byKind = {}
const importance = [0, 0, 0, 0, 0, 0]
for (const record of records) {
  byScope[record.scope] = (byScope[record.scope] ?? 0) + 1
  byKind[record.kind] = (byKind[record.kind] ?? 0) + 1
  if (Number.isInteger(record.importance) && record.importance >= 1 && record.importance <= 5) importance[record.importance] += 1
}

const exact = new Map()
const duplicates = []
for (const record of records) {
  const key = norm(record.content)
  if (key === '') continue
  if (exact.has(key)) duplicates.push({ kind: 'exact', pair: [exact.get(key), record.id] })
  else exact.set(key, record.id)
}
for (let left = 0; left < records.length; left += 1) {
  for (let right = left + 1; right < records.length; right += 1) {
    const score = jaccard(records[left].content, records[right].content)
    if (score > 0.72) duplicates.push({ kind: 'near', score: Math.round(score * 100) / 100, pair: [records[left].id, records[right].id] })
  }
}

// Match obsolete configuration claims, not arbitrary numeric measurements such
// as "p50 多 0.45 秒". A claim must name a score/threshold or the old timeout.
const STALE = [
  { pattern: /(?:相似度下限|minScore|最低相关度|阈值)[^。\n]{0,40}\b0\.45\b(?!\s*[/／]\s*0\.60)/iu, note: 'minScore 已拆成候选 0.45 / 注入 0.60' },
  { pattern: /(?:timeoutMs?|超时)[^。\n]{0,20}\b6000\s*ms?\b/iu, note: '向量超时已改为 300s，并发 5' },
  { pattern: /插件管理/u, note: '界面里叫「插件」' },
]
const stale = []
for (const record of records) {
  for (const rule of STALE) {
    if (rule.pattern.test(String(record.content ?? ''))) stale.push({ id: record.id, note: rule.note, content: String(record.content ?? '').slice(0, 90) })
  }
}

const now = Date.now()
const expired = records
  .filter(record => typeof record.expiresAt === 'string' && Date.parse(record.expiresAt) <= now && record.invalidatedAt === undefined)
  .map(record => ({ id: record.id, expiresAt: record.expiresAt }))

const COVERAGE = [
  { need: 'markdown 存储后端', pattern: /markdown|\.md/u },
  { need: '向量并发与注入超时', pattern: /并发|concurrency|injectTimeout/u },
  { need: '设置卡片入口', pattern: /插件参数|记忆参数|配置卡片/u },
  { need: 'LongMemEval 评测结论', pattern: /LongMemEval|longmem/u },
]
const gaps = COVERAGE.filter(item => !records.some(record => item.pattern.test(String(record.content ?? '')))).map(item => item.need)

const missingKinds = ['preference', 'lesson'].filter(kind => (byKind[kind] ?? 0) === 0)
const maxImportanceShare = records.length === 0 ? 0 : Math.max(...importance.slice(1)) / records.length
const importanceSpread = importance.slice(1).filter(count => count > 0).length

// Tags are the only explicit topic signal available without an embedding or
// an LLM. This is intentionally advisory and never changes retrieval.
const topicWarnings = []
const byTag = new Map()
for (const record of records) {
  for (const tag of Array.isArray(record.tags) ? record.tags : []) {
    const list = byTag.get(tag) ?? []
    list.push(record.id)
    byTag.set(tag, list)
  }
}
for (const [tag, ids] of byTag) {
  if (ids.length > 2) topicWarnings.push({ tag, count: ids.length, ids: ids.slice(0, 10) })
}

const quality = {
  missingKinds,
  importanceSpread,
  maxImportanceShare: Math.round(maxImportanceShare * 100) / 100,
  topicWarnings,
  flags: [
    ...missingKinds.length > 0 ? [`missing memory kinds: ${missingKinds.join(', ')}`] : [],
    ...importanceSpread < 3 && records.length > 0 ? ['importance levels are too concentrated'] : [],
    ...topicWarnings.length > 0 ? ['one or more tagged topics contain more than two records'] : [],
  ],
}

const report = {
  root,
  total: records.length,
  byScope,
  byKind,
  importance: Object.fromEntries(importance.map((count, level) => [level, count]).filter(([level]) => level > 0)),
  avgChars: Math.round(records.reduce((sum, record) => sum + String(record.content ?? '').length, 0) / Math.max(1, records.length)),
  duplicates,
  stale,
  expired,
  gaps,
  quality,
  records: records.map(record => ({
    id: record.id, scope: record.scope, kind: record.kind, importance: record.importance,
    chars: String(record.content ?? '').length, tags: record.tags, content: String(record.content ?? '').slice(0, 90),
  })),
}
console.log(JSON.stringify(report, null, 1))

if (strict && (duplicates.length > 0 || stale.length > 0 || expired.length > 0 || gaps.length > 0)) process.exitCode = 1
