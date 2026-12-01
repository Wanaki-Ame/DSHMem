/**
 * Schemastery declaration of every configuration field. The profile patch (and
 * the Plugin Manager form) validate against this; the plugin then applies the
 * same defaults again in {@link resolveConfig} so a directly constructed test
 * configuration behaves identically.
 *
 * The whole schema is `volatile`: DSH only builds a settings form for volatile
 * fields, and the settings service writes edits back into the profile patch.
 * `vector.apiKey` carries `role('secret')`, so the form masks it and the
 * settings API redacts it from every read.
 * @module dshmem/config-schema
 */

import z from '@deepseek-ai/schemastery'
import type { DshMemConfig } from './config.js'

/** Configuration schema for the plugin row. */
export const Config = z.object({
  enabled: z.boolean().default(true)
    .description('总开关。关闭后不注册任何工具与钩子；改动在插件重新加载后生效。'),
  storage: z.union([z.const('markdown'), z.const('domain'), z.const('json')]).default('domain')
    .description('持久化后端：markdown（一条一个 .md，人在 ~/.dsh/dshmem/memories 里直接读改）、domain（DSH 存储域）、json（单个 JSON 文件）。'),
  readOnly: z.boolean().default(false)
    .description('只读模式：禁止写入，memory_recall 与 memory_list 仍可用。'),
  defaultScope: z.string().default('project')
    .description('写入未指定 scope 时的默认级别：project、global 或 session。'),
  allowGlobal: z.boolean().default(true)
    .description('是否允许 profile 级（global）记忆。多人共用同一 profile 时建议关闭。'),
  autoRecall: z.boolean().default(true)
    .description('每次新的用户提问前，自动注入一段记忆快照。'),
  autoRecallMinScore: z.number().default(0.28)
    .description('自动注入的最低相关度（0–1）。越高越保守，0.28 是实测标定值。'),
  autoProfile: z.boolean().default(false)
    .description('自动注入稳定的 global 偏好和高重要度 project 决策；默认关闭。'),
  firstHitChars: z.number().default(900)
    .description('第一条命中的正文字符上限，默认 900。长回复（清单、步骤）的答案常在正文深处，给首条更大空间；整体仍受 token 预算约束。注意字符与 token 是两套单位：中文 512 tokens 约 500 字，900 字符在默认预算下会被预算先截断。'),
  firstHitRatio: z.number().default(1)
    .description('首条最多占用预算的比例（0.05–1）：1 表示首条可用满预算（默认，保持“一条深读”）；调低（如 0.55）会把预算让给更多条，代价是首条正文变浅。'),
  showDates: z.boolean().default(false)
    .description('在注入块里给每条记忆加日期前缀，时序类问题（多少天前）会更好算，代价是每条多几个 token。'),
  dedupeHits: z.boolean().default(true)
    .description('同一次召回里丢弃近重复命中，把预算让给不同信息。'),
  supersedeOnWrite: z.boolean().default(false)
    .description('写入新事实时，若同分区存在高相似且数值或否定冲突的旧记录，自动作废旧记录。'),
  supersedeThreshold: z.number().default(0.7)
    .description('判定同一事实的相似度阈值（0.5–0.99）。'),
  profileTopK: z.number().default(1)
    .description('稳定记忆最多注入几条。'),
  profileTokens: z.number().default(128)
    .description('稳定记忆层的固定 token 预算（默认 128）。开启 autoProfile 且命中稳定记忆时，这一层先按该额度渲染，主召回自动使用剩余额度；0 表示不单独预留（稳定记忆与普通命中共用一份预算）。'),
  profileMinScore: z.number().default(0.15)
    .description('稳定记忆进入自动召回所需的最低词法相关度；避免无关问题被强行注入。'),
  injectTopK: z.number().default(4)
    .description('自动注入最多几条记忆。'),
  injectTokens: z.number().default(512)
    .description('自动注入的 token 上限；0 表示关闭自动注入。'),
  toolTopK: z.number().default(8)
    .description('memory_recall 一次最多返回几条。'),
  toolTokens: z.number().default(800)
    .description('memory_recall 结果的 token 上限。'),
  stubChars: z.number().default(40)
    .description('预算放不下整条时，降级显示的一行摘要长度（字符）。0 关闭摘要降级。'),
  discloseTruncation: z.boolean().default(true)
    .description('有记忆被丢弃或降级时，在注入块末尾加一行说明（“另有 N 条未展示”），让模型知道可以继续读。'),
  scoreDecay: z.number().default(0)
    .description('边际效用门限：下一条分数低于 最高分 × decay^位次 时停止填充（0–0.95，0 关闭）。默认关闭，因为会改变已标定的召回结果。'),
  tokenCalibration: z.number().default(1)
    .description('token 估算校准系数（0.3–1.5）。1 是保守默认值；DeepSeek 中文约 0.6–0.7 token/字，可据此调低以更填满预算。'),
  maxHitsPerSession: z.number().default(0)
    .description('同一次会话最多保留几条命中；0 表示不限制。实测 top-k=10 时设成 2 会丢掉 3 条答案轮次，所以默认关闭，只建议在很小的注入预算下开启。'),
  recencyBand: z.number().default(0)
    .description('RRF 分数落在同一带宽内时优先较新的记录（0 关闭）。用于冲突记忆：更新过的事实会压过旧副本。默认关闭——6k 语料有效（top-1 76%→84%），32k 语料反而下降（75%→55%），是否开启需按语料规模评估。'),
  listPageSize: z.number().default(20)
    .description('memory_list 默认每页条数。'),
  maxContentChars: z.number().default(1000)
    .description('单条记忆正文的最大字符数，超过会被拒绝并提示拆分。'),
  defaultImportance: z.number().default(3)
    .description('写入未指定重要度时的默认值（1–5）。'),
  maxRecordsPerScope: z.number().default(2000)
    .description('单个分区的记忆上限。'),
  eviction: z.string().default('safe')
    .description('容量策略：safe 只回收过期、作废、超龄 scratch；off 到达上限直接拒绝。'),
  defaultTtlSeconds: z.number().default(0)
    .description('默认有效期（秒）。0 表示永不过期。'),
  nearDuplicateThreshold: z.number().default(0.7)
    .description('近似重复提示阈值（0.5–0.999），只提示不拦截。'),
  lexicalMode: z.union([z.const('coverage'), z.const('bm25')]).default('coverage')
    .description('词法排序模式。coverage 是默认标定模式，bm25 用于对照评测。'),
  queryAliases: z.dict(z.string()).default({})
    .description('可选查询别名，例如“最新日志”映射为“日志”；只改查询，不改记忆正文。'),
  projectId: z.string().default('')
    .description('固定项目键。留空时按 cwd 最近的 .git 根区分项目；填写后多个目录共用一份项目记忆。'),
  dataRoot: z.string().default('')
    .description('存储域不可用时 JSON 回退目录，默认 ~/.dsh/dshmem。'),
  header: z.string().default('【记忆参考】')
    .description('注入块与召回结果上方的标题行。'),

  vector: z.object({
    enabled: z.boolean().default(false)
      .description('启用向量召回。填了 baseUrl 就用内置 OpenAI 兼容 provider。'),
    baseUrl: z.string().default('')
      .description('OpenAI 兼容端点，例如 https://api.openai.com/v1。填写后不再需要 provider 模块。'),
    model: z.string().default('text-embedding-3-small')
      .description('嵌入模型名，例如 text-embedding-3-small。'),
    apiKey: z.string()
      .description('API 密钥。填在这里会随配置写入 profile 补丁（界面掩码显示）；想完全不落盘就留空，改用 apiKeyFile 或 apiKeyEnv。密钥优先级：此处 > apiKeyFile > apiKeyEnv。')
      .role('secret'),
    apiKeyFile: z.string().default('')
      .description('密钥文件路径（支持 ~/）。桌面快捷方式启动时环境变量常常带不进来，用文件更稳。'),
    apiKeyEnv: z.string().default('DSHMEM_EMBEDDING_KEY')
      .description('存放密钥的环境变量名。'),
    dimensions: z.number().default(0)
      .description('请求的向量维度；0 使用模型默认值。'),
    topK: z.number().default(8)
      .description('参与 RRF 融合的向量候选条数。'),
    timeoutMs: z.number().default(300000)
      .description('一次嵌入请求的总超时（毫秒）。超时自动退回词法召回。'),
    minScore: z.number().default(0.45)
      .description('余弦相似度下限，低于该值的候选不进入融合。0.45 是 LOCOMO 式标定值：0.40 以下会让无关提问命中 0.41 的弱相似记忆。'),
    minScoreInject: z.number().default(0.6)
      .description('自动注入专用的余弦门槛，比 minScore 更严：词法召回不受影响。真实会话回放里 0.45 会在短上下文消息上过度注入，0.60 的标注召回与词法相当、误注入相同且更省 token。'),
    injectTimeoutMs: z.number().default(6000)
      .description('自动注入等待向量的上限（毫秒）。超时只影响这一轮，嵌入请求会在后台继续并把结果写入缓存。'),
    concurrency: z.number().default(5)
      .description('嵌入请求的并发数，上限 5。'),
    maxCandidates: z.number().default(200)
      .description('每次召回最多嵌入多少条最近更新的记忆正文。'),
    provider: z.string().default('')
      .description('自定义 provider 模块路径（仅在没有 baseUrl 时使用）。'),
  }).default({}).description('可选向量召回。'),

  distill: z.object({
    enabled: z.boolean().default(false)
      .description('后台把已完成的回合蒸馏成 session 记忆（异步，不阻塞主链路）。'),
    allowPromotion: z.boolean().default(false)
      .description('允许 provider 将带证据的候选晋升到 project/global；默认仍只写 session。'),
    provider: z.string().default('')
      .description('蒸馏 provider 模块路径。没有 provider 时不会发生任何自动写入。'),
    maxRecords: z.number().default(3)
      .description('单轮最多沉淀几条。'),
    timeoutMs: z.number().default(20000)
      .description('一次蒸馏调用的超时（毫秒）。'),
  }).default({}).description('可选 LLM 蒸馏。'),

  audit: z.object({
    enabled: z.boolean().default(false)
      .description('除内存环形缓冲外，再追加 JSONL 审计文件。'),
    path: z.string().default('')
      .description('审计 JSONL 的绝对路径；启用文件审计时必填。'),
    maxEntries: z.number().default(500)
      .description('内存审计环大小。'),
  }).default({}).description('审计。条目只含动作与元数据，不含正文。'),

  observe: z.object({
    toolErrors: z.boolean().default(false)
      .description('统计同一工具同一错误的重复次数。'),
    threshold: z.number().default(3)
      .description('重复多少次后注入一条提醒。'),
  }).default({}).description('重复失败观察。'),
}).volatile() as unknown as { (config: DshMemConfig): DshMemConfig }









