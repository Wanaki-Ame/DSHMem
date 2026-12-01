# 更新日志

本文件记录 Engram（原 DSHMem）的版本变更。格式参考 Keep a Changelog，版本号遵循语义化版本。

## [0.3.0] - 2026-12-01

### 变更（不兼容）

- **更名**：产品名 DSHMem → **Engram**，包名 `dshmem` → **`dsh-engram`**。内部标识保持不变：插件行 `id` 仍为 `dshmem`、工具名仍为 `memory_*`、存储域与 `dataRoot` 仍为 `dshmem` / `~/.dsh/dshmem`，已有数据与设置命名空间无需迁移。升级时需要把 profile 补丁里的 `name: dshmem` 改成 `name: dsh-engram`（`cordis.patch.yml` 已同步）。

### 新增

- **上下文视图（context view）**：每次召回/注入返回不可变的 `view` 信封——`view.id`（`view:<12 hex>`，输入为 kind、query、预算、命中 `id@rev`、渲染文本与诊断，同输入必得同 id）、`view.budget`、`view.layers`（`recall` / `profile` 各贡献多少条）、`view.diagnostics`、`view.dropped`、`view.stubbed`。自动注入的审计条目记录 `viewId`。
- **预算 v2**：在"对最终渲染串重新计数"的不变量周围增加三条策略——
  - **分档渲染**：整条放不下时降级为一行摘要（`stubChars`，默认 40；保留 `scope · kind · id@rev` 与预览），摘要也放不下才丢弃；结构化命中带 `stub: true`。
  - **截断披露**（`discloseTruncation`，默认开）：有丢弃时在块末追加"另有 N 条未展示"，并**预先为这行预留 token**，保证追加后仍不超预算。
  - **边际效用门限**（`scoreDecay`，默认 0 关闭）：低于 `最高分 × decay^位次` 时停止填充，默认关闭以免改变已标定的召回。
- **诊断码**：`vector-degraded` / `budget-dropped` / `budget-stubbed` / `first-hit-capped` / `profile-budget-capped` / `dedupe-dropped` / `session-cap-dropped` / `profile-truncated` / `records-truncated`。向量通道降级不再只是日志，而是随 `view.diagnostics` 返回。
- **每项预算上限**：`perItemRatio`（打包策略层，默认 1），可防止单条长命中吃掉全部预算。
- **首条预算比例** `firstHitRatio`（0.05–1，默认 1）：首条最多占用预算的比例。默认 1 保持"一条深读"的标定行为；调低（如 0.5）把预算让给更多条，代价是首条正文变浅。实测 16 题离线回放三种比例均为 13/16，标定语料可达召回均为 24/46（52.2%），因此默认不变。
- **首条截断诊断** `first-hit-capped`：首条正文被预算截断时随 `view.diagnostics` 返回，并提示"加预算或调低 firstHitRatio"。
- **分层预算** `profileTokens`（默认 128，0 = 不预留）现在真正生效：开启 `autoProfile` 且命中稳定记忆时，稳定层先按该额度渲染，主召回层使用剩余额度；两层仍是同一条消息、同一个硬预算。打包器为此改为按"层"工作（`packLayers`），每行都以"标题 + 已提交内容 + 新行"重新计数。
- **稳定层截断诊断** `profile-budget-capped`：稳定层被自己的额度裁掉时随 `view.diagnostics` 返回。
- **大语料验证**：新增 `scripts/profile-budget.mjs`（`npm run profile-budget`）。5,000 条合成记忆 / 200 条查询、512 预算下，`profileTokens=0` 的目标命中率 35.5%、平均 418 tokens；`profileTokens=64` 起目标命中率 100%、平均 233 tokens。LongMemEval-S（50 题 × 20 会话）分层改造前后 `evidenceAt5` 48/50、`answerAt10` 42/50、`answerInHits` 21/50 不变，`answerAt5` 37→38，tokens 2891→2898。
- **设置卡补齐预算旋钮**：浏览器配置卡现在渲染 `firstHitChars`、`firstHitRatio`、`stubChars`、`discloseTruncation`、`scoreDecay`、`tokenCalibration`（`profileTokens` 原有），标签走 locale，保存仍写回同一配置命名空间。
- **对话内视图摘要**：自动注入的消息 `source` 新增 `view`（id、limit、used、layers、diagnostics、dropped、stubbed）；浏览器半边注册 `conversation.chat.turnTail`（`dshmem-turn-view`），从槽位数据或会话事件读取并渲染一行"记忆视图 · N 条 · used/limit tokens · 诊断: …"。无数据返回 `null`，旧 shell 缺槽位时安全跳过，不新增 RPC。
- **`scoreDecay` 标定**：新增 `scripts/score-decay.mjs`（`npm run score-decay`）。16 题回放与标定语料在 0/0.4/0.5/0.6 均为 13/16、可达召回 24/46、误注入不变，0.8 降到 10/16；LongMemEval-S 下 0.5/0.6 指标不变而 tokens 仅省约 0.5%。因此默认保持 0，只在自有语料复跑不丢分时再考虑 0.5–0.6。
- **文档准确性**：README 五工具表补回真实返回/参数字段（`scope`、`considered`、`view`、`includeInvalidated`）。
- **token 校准**：`tokenCalibration`（0.3–1.5，默认 1），估算器 id 会带上校准因子（`heuristic-cjk-v1@0.6`）。

### 修复

- **截断不再切开代理对**：预算截断改为按 Unicode 码点切片，含 emoji 的长正文不会产生孤立代理对（`encodeURIComponent` 可验证）。
- **首条放不下时不再直接降级为摘要**：仍优先截断正文，保持"最强命中给出可读正文"的既有语义。

### 测试

- 核心测试 78 → **120**（新增预算策略、分层预算、视图摘要、分档渲染、诊断、码点安全、设置卡与回合视图用例），宿主测试 19 项保持全绿；`npm test` 通过。

### 文档

- README 增加「上下文视图与预算 v2」一节，说明 `view` 字段、三条预算策略、`firstHitChars`（字符）与 `injectTokens`（token）的单位张力，以及分层预算的大语料实测表。


## [0.2.0] - 2026-11-29

### 新增

- **Markdown 存储后端**（`storage: markdown`）：一条记忆一个 `.md` 文件，YAML frontmatter 存结构化字段、正文原文照录，方便用户直接阅读、`grep`、手改和进 git；旧的 `memories.json` 会在首次打开时自动导入并改名为 `.migrated`。默认仍为 `domain`，避免升级后旧数据“看起来消失”。
- **记忆审计工具** `scripts/audit-memory.mjs`（`npm run audit:memory` / `audit:memory:strict`）：检查重复与近似重复、过期记录、旧配置事实、`preference`/`lesson` 缺失、重要度集中度、同主题超过 2 条；支持 Storage Domain、JSON、Markdown 三种后端。
- **浏览器端配置卡片**：通过 `plugins.bundle.config` 槽在插件页渲染「记忆参数」表单，直接读写同一个设置命名空间；`vector.apiKey` 为只写字段，界面掩码、接口不回传明文。
- **向量注入双门槛**：`vector.minScore`（候选，0.45）与 `vector.minScoreInject`（自动注入，0.60）分开标定。
- **嵌入并发**：`vector.concurrency`（默认 5，上限 5），批内顺序保持不变；`vector.timeoutMs` 默认提到 300s，`vector.injectTimeoutMs` 默认 6s——注入超时只降级当前轮，后台继续嵌入并回填缓存，避免“永远超时、缓存永远建不起来”。
- **同会话命中上限** `maxHitsPerSession`（默认 0 = 不限制）：可选治理手段，实测在 top-k=10 下开启会丢掉答案轮次，因此默认关闭。
- **冲突记忆的新近优先** `recencyBand`（实验项，默认 0 = 关闭）：RRF 分数落在同一窄带内时优先较新的记录。MemoryAgentBench 冲突消解 6k 规模上答案进 top-1 从 38/50 提到 42/50、top-5 保持 50/50；但 32k 规模下降到 11/20（基线 15/20），因此不做默认开启。
- **评测驱动的两个新开关**：`dedupeHits`（同一次召回丢弃近重复命中，默认开；LongMemEval 50 题与 MemoryAgentBench 100 题上均为噪声内持平）；`supersedeOnWrite`（写入时作废高相似冲突旧记录，默认关；MemoryAgentBench 100 题无稳定收益）。`showDates`（默认关）可在注入块里给每条记忆加日期前缀，解决“证据在 top-1 但只有 yesterday、算不出多少天前”的判分发现。
- **首条正文预算** `firstHitChars`（默认 900）：注入块给第一条命中更大空间，长回复里的答案（清单类助手回答）不再被 280 字符截断；打包器改为“首条放不下就截断”而不是丢弃整块。12 题样本上答案覆盖 5/12→6/12，平均注入 token 300→359。
- **人工判分样例**：按完整上下文逐题判分 5 题，结论是 2 题可答、3 题不可（缺时间信息、聚合证据不足、长列表被截断）；据此加入了首条正文预算与截断回退。
- **多证据覆盖指标**：LongMemEval 多证据题（≥2 个证据会话）在 top-10 内全部命中 29/32（91%）。- **评测**：`scripts/longmem-batch.mjs` 与 `scripts/slice-longmem.py`，基于 LongMemEval 的 `longmemeval_s` 划分（500 题 × 每题约 50 会话）做检索评测，支持 10%–20% 采样与按题型分层；`scripts/eval-profile-mix.mjs` 对照 `autoProfile` 开关对项目召回的影响；`scripts/mab-convert.py` 与 `scripts/mab-conflict-eval.mjs` 接入 MemoryAgentBench 冲突消解（456–2311 条冲突事实）。

### 变更

- 查询词法过滤通用对话填充词，正文索引不受影响。
- `lexicalMode=bm25`、`queryAliases`、`autoProfile` 作为可选实验项，默认行为不变。
- 配置页字段全部改为中文说明，并由 `volatile` 字段驱动 DSH 设置表单。

### 修复

- 过期/冲突记忆不会与更新后的事实同时注入（`update` 版本冲突拒绝、`invalidate` 作废、TTL 过期）。
- 全角标点在存储与渲染中保持原样（仅匹配时做 NFKC 归一）。
- 审计脚本对「p50 多 0.45 秒」这类表述的误报。

### 已知限制

- 长语料下列表逐轮排序会稀释 top-k：`longmemeval_s` 50 会话/题时证据会话 top-5 约 11/12，100 会话/题时降到 4/6。
- 向量冷启动成本随语料线性增长（约 500 条正文 ≈ 8 秒，1000 条 ≈ 22 秒）。
- 聚合类问题（求和、计数、平均）检索层无法给出答案，只能保证证据进上下文。

## [0.1.0] - 2026-11-23

首个可用版本：五个记忆工具、词法 n-gram 召回 + RRF、token 预算注入、作用域与版本治理、TTL/容量回收、审计与观测、可选向量与 LLM 蒸馏 provider。



