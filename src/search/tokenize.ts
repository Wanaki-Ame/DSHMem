/**
 * Query and document features for the built-in lexical channel: Unicode NFKC,
 * case folding, CJK bigrams/trigrams, word tokens, and whole identifiers
 * (paths, commands, dotted names) kept as exact-match material.
 * @module dshmem/search/tokenize
 */

/** Han, kana, and Hangul ranges treated as CJK runs. */
const CJK_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x3040, 0x30ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xf900, 0xfaff],
  [0xac00, 0xd7af],
]

/** Characters that separate words but still make a chunk an identifier. */
const IDENTIFIER_SEPARATORS = /[.:_/\\@#$%&+=~-]/u

/** Trim characters that never carry meaning in a query. */
const CHUNK_TRIM = /^["'`([{<,;!?]+|["'`)\]}>,;!?]+$/gu

/** Query-only conversational fillers removed from coverage scoring. */
const QUERY_FILLERS = new Set([
  '你看', '看看', '这个', '那个', '问题', '一下', '怎么', '如何', '什么', '最新',
  '是不是', '有没有', '帮我', '给我', '请问', '能否', '可以', '需要',
])

/**
 * Lightweight intent gate for stable profile memories. It deliberately uses
 * broad interaction vocabulary and excludes creative writing prompts, so the
 * profile layer is available for questions about response style and working
 * conventions without becoming a per-turn banner.
 */
export function looksLikeProfileIntent(text: string): boolean {
  const query = text.normalize('NFKC').toLowerCase()
  if (/^(?:写一首|写诗|写歌词|写故事)/u.test(query)) return false
  if (/(?:偏好|喜欢|习惯|回答|语言|总结|格式|样式|表格|引用|文件)/u.test(query)) return true
  return /(?:怎么|如何|要不要|能不能)[^。\n]{0,18}(?:改|配置|修改|补丁|提交|依赖|启动|引用|写)/u.test(query)
}

/** Whether one code point belongs to a CJK run. */
export function isCjk(codePoint: number): boolean {
  for (const [start, end] of CJK_RANGES) {
    if (codePoint >= start && codePoint <= end) return true
  }
  return false
}

/** Whether one code point can continue a word token. */
function isWordCodePoint(codePoint: number): boolean {
  if (codePoint >= 0x30 && codePoint <= 0x39) return true
  if (codePoint >= 0x61 && codePoint <= 0x7a) return true
  if (codePoint >= 0x41 && codePoint <= 0x5a) return true
  if (codePoint === 0x5f) return true
  // Non-CJK letters (accented Latin, Greek, Cyrillic, …).
  return !isCjk(codePoint) && /\p{L}|\p{N}/u.test(String.fromCodePoint(codePoint))
}

/** Features extracted from one text. */
export interface TextFeatures {
  /** Words, CJK n-grams, and phrase tokens used for coverage scoring. */
  readonly tokens: ReadonlySet<string>
  /** Whole chunks that look like paths, commands, or dotted names. */
  readonly identifiers: ReadonlySet<string>
}

/** Add CJK bi/trigrams and a short phrase token for one run. */
function addCjkRun(run: string, tokens: Set<string>, includeTrigrams: boolean): void {
  const points = [...run]
  if (includeTrigrams && points.length >= 2 && points.length <= 8) tokens.add(run)
  for (let index = 0; index + 1 < points.length; index += 1) {
    tokens.add(`${points[index]}${points[index + 1]}`)
  }
  if (!includeTrigrams) return
  for (let index = 0; index + 2 < points.length; index += 1) {
    tokens.add(`${points[index]}${points[index + 1]}${points[index + 2]}`)
  }
}

/**
 * Extract lexical features from one text.
 * @param text - any user, query, or record body text.
 * @returns word/CJK tokens and whole-chunk identifiers.
 */
export function featuresOf(text: string): TextFeatures {
  const { tokens, identifiers } = scan(text)
  return { tokens, identifiers }
}

/** Extract query features after removing conversational filler grams. */
export function queryFeaturesOf(text: string): TextFeatures {
  const features = featuresOf(text)
  return {
    tokens: new Set([...features.tokens].filter(token => !QUERY_FILLERS.has(token))),
    identifiers: features.identifiers,
  }
}

/** Apply configured phrase aliases longest-first before query tokenization. */
export function applyQueryAliases(text: string, aliases: Readonly<Record<string, string>>): string {
  let result = text.normalize('NFKC').toLowerCase()
  const entries = Object.entries(aliases).sort((left, right) => right[0].length - left[0].length)
  for (const [from, to] of entries) result = result.split(from).join(to)
  return result
}

/**
 * Character-bigram features used for near-duplicate detection. Bigrams alone
 * survive small edits ("部署前" vs "部署之前") better than the trigram-and-phrase
 * set used for relevance.
 * @param text - record or query text.
 * @returns CJK bigrams, path segments, and words of at least two characters.
 */
export function bigramsOf(text: string): ReadonlySet<string> {
  const { tokens } = scan(text, false)
  return tokens
}

/** Scan one text into raw tokens and identifiers; shared by both feature views. */
function scan(text: string, includeTrigrams = true): TextFeatures {
  const tokens = new Set<string>()
  const identifiers = new Set<string>()
  const normalized = text.normalize('NFKC').toLowerCase()
  for (const rawChunk of normalized.split(/\s+/u)) {
    const chunk = rawChunk.replace(CHUNK_TRIM, '')
    if (chunk === '') continue
    if (chunk.length >= 3 && IDENTIFIER_SEPARATORS.test(chunk)) {
      identifiers.add(chunk)
      // Keep the trailing path segment searchable on its own.
      for (const segment of chunk.split(/[.:_/\\@#$%&+=~-]+/u)) {
        if (segment.length >= 2) tokens.add(segment)
      }
    }
    let word = ''
    let cjkRun = ''
    const flushWord = (): void => {
      if (word.length >= 2) tokens.add(word)
      word = ''
    }
    const flushCjk = (): void => {
      if (cjkRun !== '') addCjkRun(cjkRun, tokens, includeTrigrams)
      cjkRun = ''
    }
    for (const character of chunk) {
      const codePoint = character.codePointAt(0) ?? 0
      if (isCjk(codePoint)) {
        flushWord()
        cjkRun += character
        continue
      }
      flushCjk()
      if (isWordCodePoint(codePoint)) {
        word += character
        continue
      }
      flushWord()
    }
    flushWord()
    flushCjk()
  }
  return { tokens, identifiers }
}
