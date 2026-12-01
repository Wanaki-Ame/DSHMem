# Engram（dsh-engram）

**DSH长期记忆插件**，面向 DeepSeek Harness（宿主联调版本 `0.2.2-rc.3`）。Engram 是"记忆痕迹"——每一次注入都是一次可回放的编译结果，而不是一段随手拼起来的检索文本。

默认零外部服务：一份本地记录、一个 n-gram 倒排索引、一个**带视图信封的 token 预算块**。向量召回与 LLM 蒸馏是可选 provider，默认关闭，不可用时自动退回词法路径，不影响主推理链路。

## 版本

当前版本 **0.3.0**，变更见 [CHANGELOG.md](CHANGELOG.md)。

> **改名说明（0.2.0 → 0.3.0）**：产品名从 DSHMem 改为 **Engram**，包名 `dshmem` → `dsh-engram`。内部标识全部保持不变：插件行 id 仍是 `dshmem`（profile 补丁里的 `id: dshmem` 不用改），工具名仍是 `memory_*`，存储域仍是 `dshmem`，数据目录 `~/.dsh/dshmem` 不变。升级时只需把补丁里的 `name: dshmem` 改成 `name: dsh-engram`。
>
> 0.3.0 的主题是**上下文视图（view）**：每次召回/注入都会返回一个不可变的 `view` 信封（预算、层、丢弃数、诊断、id 摘要），预算引擎支持分档渲染、截断披露与校准。

评测脚本都在 `scripts/`，数据与用例在 `test/`：自造语料 16 题上词法 13/16、词法 + 向量 14/16；LongMemEval 与 MemoryAgentBench 的检索评测结果见 CHANGELOG。
## 快速开始

```powershell
# 1. 安装本地依赖并构建（依赖只装在项目内，不写全局）
npm install
npm run build

# 2. 安装到当前 profile（也可在「插件」页用「添加插件 → 本地目录」选择本目录）
#    这一步由 DSH 完成 pnpm 安装与 bundle 注册
# 3. 重启 DSH，新建会话后即可用 memory_remember / memory_recall
```

安装后可在 **插件**（左侧栏的面板列表里）找到 `Engram`（安装名 `dsh-engram`）：进入详情页的「包含的组件」列表，点 `dshmem` 这一行的「配置」即可编辑参数。停用该行会同时卸载五个工具、全部钩子和内存索引。

## 五个工具

| 工具 | 用途 | 关键输入 | 结果 |
|---|---|---|---|
| `memory_remember` | 写入记忆 | `content`、`kind`；可选 `scope`、`tags`、`importance`、`ttlSeconds` | `status`、`id`、`rev`、`scope`、`warnings` |
| `memory_recall` | 检索记忆 | `query`；可选 `topK`、`maxTokens`、`scope`、`tags`、`kind` | `hits`、`text`、`usage`、`truncated`、`hasMore`、`considered`、`view` |
| `memory_update` | 修正记忆 | `memoryId`、`expectedRev`；至少一项 `content`、`tags`、`importance`、`ttlSeconds`、`invalidate` | `id`、`rev`、`scope`、`updatedAt` |
| `memory_forget` | 删除记忆 | `memoryId`、`expectedRev`；可选 `mode`、`reason` | `status` |
| `memory_list` | 浏览记忆 | 可选 `scope`、`tag`、`kind`、`pageSize`、`cursor`、`includeInvalidated` | `items`、`total`、`nextCursor` |

写入时用 `kind` 区分事实、决定、偏好、教训或临时笔记：`fact` / `decision` / `preference` / `lesson` / `scratch`。`memory_recall` 在 token 预算内返回最佳匹配；`memory_list` 用于按时间浏览或定位待修正的 id。

失败使用稳定错误码：`SCOPE_UNAVAILABLE`、`INVALID_INPUT`、`REV_CONFLICT`、`DUPLICATE_MEMORY`、`CAPACITY_REACHED`、`READ_ONLY`、`NOT_FOUND`、`STORE_ERROR`、`CLOSED`。所有写操作都要求 `expectedRev`，并发修正只有一个能成功。

## 作用域

| 作用域 | 分区标识 | 规则 |
|---|---|---|
| `session` | 当前会话 id | 只驻内存；会话销毁或插件重载即清空；`scratch` 只能用这一级 |
| `project` | 会话 cwd 最近的仓库根（无 `.git` 时取规范化 cwd） | 默认写入级别；同一仓库子目录共享；不同路径的同名项目隔离 |
| `global` | `global` | 整个 profile 可见；写入必须显式指定；多人共享 profile 时用 `allowGlobal: false` 关闭 |

读取顺序是 session → project → global，`scopeFilter` 只能收窄，不能越权。按 id 的更新/删除与召回执行同一套可见性检查，标签也不能扩大可见范围。

## 检索、融合与预算

1. **特征**：正文与查询统一做 NFKC 和小写；中文取二元/三元片段与短整句；英文按词；命令、路径、点号标识符另存为完整标识符，并可精确命中。
2. **打分**：以 IDF 加权的查询覆盖率为主，`(命中权重/查询权重)^0.6 × 0.8`，子线性压缩避免长问句被虚词稀释；完整标识符 +0.18，标签原样出现 +0.25。
3. **多路召回**：词法通道始终启用；启用向量时向量通道也产出独立排名，两路用 RRF（k=60）融合，先按各通道原始分过阈值，再按融合分排序；同分依次比 importance、更新时间、作用域具体程度、id。
4. **预算**：默认自动注入 ≤4 条 / 512 tokens，显式召回 ≤8 条 / 800 tokens。**逐条累加后对最终渲染串重新计数**（含标题、来源字段、分隔符），放不下就尝试降级为一行摘要，仍放不下才跳过。
5. **计量**：内置估算器按 CJK 1 token/字、其余非空白 0.3 token/字向上取整；若宿主提供 `tokenMeter`，取两者较大值，估算模式随结果返回（`usage.estimator`）。`tokenCalibration` 可按实际分词器校准（DeepSeek 中文约 0.6–0.7 token/字）。

### 上下文视图与预算 v2（0.3.0）

每次召回/注入都编译成一个不可变的 **view**，随结果返回：

| 字段 | 含义 |
|---|---|
| `view.id` | `view:<12 hex>` 摘要，输入 = kind + query + 预算 + 命中 `id@rev` + 渲染文本 + 诊断；同样输入必得同样 id |
| `view.budget` | `{ limit, used, estimator }`，与 `usage` 同源 |
| `view.layers` | 各层贡献条数：`recall`、`profile` |
| `view.diagnostics` | 有代码的降级说明：`vector-degraded` / `budget-dropped` / `budget-stubbed` / `dedupe-dropped` / `session-cap-dropped` / `profile-truncated` / `records-truncated` |
| `view.dropped` / `view.stubbed` | 被整条丢弃 / 只以摘要出现的条数 |

预算引擎在"渲染后重新计数"这个不变量周围加了三条策略：

1. **每条上限**（`stubbed` 之外）：单条不允许吃掉全部预算；默认 1（不限制），调低可让位给更多条。
2. **分档渲染**：整条放不下时先降级为一行摘要（`stubChars`，默认 40 字符；0 关闭），保留 `scope · kind · id@rev` 和预览，模型仍能按 id 继续读；只有摘要也放不下才丢弃。
3. **截断披露**（`discloseTruncation`，默认开）：有丢弃时在块末追加一行"另有 N 条未展示"，并**预先为这行预留 token**，保证追加后仍不超预算——模型因此不会把"预算用完"误读成"没有更多记忆"。

可选的门限 `scoreDecay`（默认 0，关闭）在分数低于 `最高分 × decay^位次` 时停止填充，用于"少而准"的场景；默认关闭是因为它会改变已标定的召回结果。

#### 首条预算：`firstHitChars` 与 `injectTokens` 怎么对齐（0.3.0 实测）

`firstHitChars` 是**字符**，`injectTokens` 是 **token**，两者没有换算关系。中文下 512 tokens ≈ 512 字，所以默认的 900 字符上限在自动注入里**永远到不了**——首条实际在约 500 字处被预算截断；英文 0.3 token/字时，900 字符 ≈ 270 tokens 才真正生效。

实测（949 字长记忆，查询命中，答案在正文末尾）：

| 配置 | 注入正文 | 末尾答案 | tokens | 诊断 |
|---|---|---|---|---|
| `injectTokens=512`，`firstHitRatio=1`（默认） | 516 字 | 丢失 | 489 | `first-hit-capped` |
| `injectTokens=512`，`firstHitRatio=0.5` | 288 字 | 丢失 | 261 | `first-hit-capped` |
| `injectTokens=512`，`firstHitRatio=0.3` | 185 字 | 丢失 | 158 | `first-hit-capped` |
| `injectTokens=1024`，`firstHitRatio=1` | 658 字 | **保留** | 624 | — |

结论：**要"读得深"，加预算是唯一有效手段**（`firstHitRatio` 只决定预算怎么分，不能凭空变出正文）；**要"读得多"，调低 `firstHitRatio`**。两者都不影响短记忆的召回指标：16 题离线回放三种比例都是 13/16，标定语料可达召回都是 24/46（52.2%）、寒暄误注入 0、普通请求误注入 2/25。因此默认保持 `firstHitRatio=1`（"一条深读"），与 0.2.0 的标定一致；`firstHitRatio` 是给"广度优先"部署的显式旋钮。

#### 分层预算：稳定层固定，主召回拿剩余（0.3.0 落地 + 大语料实测）

`profileTokens` 以前只是一个没被使用的配置项。0.3.0 把它变成**真正的分层预算**：

```
预算 B（injectTokens / toolTokens）
├─ 稳定层（autoProfile 命中时）：先按 profileTokens 渲染，最多花 P 个 token
└─ 主召回层：绝对上限仍是 B，因此自动拿到 B − 已用 的剩余额度
```

两层拼成**同一条消息、同一个硬预算**：每渲染一行都用"标题 + 已提交内容 + 新行"重新计数，追加披露行时也会为它预留 token。`profileTokens=0` 表示不单独预留，稳定记忆退回主预算（等价于旧行为）；稳定层被自己的额度裁掉时，`view.diagnostics` 给出 `profile-budget-capped`。

**为什么值得做**（合成语料，5,000 条记忆 / 200 条查询，每条查询恰好对应"一条长稳定偏好 + 一条目标事实"）：

| 配置 | 平均 tokens | 平均命中 | 目标命中率 | profile 层 | p50 / p95 |
|---|---:|---:|---:|---:|---:|
| `profileTokens=0`，`injectTokens=512` | 418 | 1.4 | **35.5%** | — | 5.9 / 10.3 ms |
| `profileTokens=64`，512 | 233 | 2.0 | **100%** | 100% | 5.3 / 8.6 ms |
| `profileTokens=128`，512 | 277 | 2.0 | 100% | 100% | 5.4 / 8.2 ms |
| `profileTokens=256`，512 | 340 | 2.0 | 100% | 100% | 5.1 / 6.3 ms |
| `profileTokens=0`，`injectTokens=1024` | 485 | 2.0 | 100% | — | 5.3 / 8.9 ms |

读法：在默认的 512 预算下，一条 520 字的稳定偏好会**吃掉整份共享预算**，目标事实进不来（命中率 35.5%）；把稳定层钉到 64 token 后，目标事实稳定进入（100%），而平均 token 反而从 418 降到 233——不是"多给"，而是"分对"。预算放宽到 1024 时两种做法都能命中，所以分层预算的价值集中在**紧预算**，也就是自动注入的默认场景。

大语料回归（LongMemEval-S，50 题 × 每题目 20 个会话的真实语料）：分层改造前后 `evidenceAt5` 48/50、`answerAt10` 42/50、`answerInHits` 21/50 不变，`answerAt5` 37→38（噪声内），平均 tokens 2891→2898。复现命令：

```powershell
npm run profile-budget -- --records 5000 --queries 200   # 合成大语料分层预算实验
node scripts/longmem-batch.mjs --limit 50 --sessions 20  # 真实大语料回归（需 .calib/longmemeval_s.json）
```

**更大样本（100 题 × 每题 50 会话，约 4.8 万轮对话）**：

| 指标 | 50 题 × 20 会话 | 100 题 × 50 会话 |
|---|---|---|
| 证据会话进前 5 | 48/50（96%） | 96/100（96%） |
| 答案 @5 / @10 | 76% / 84% | 67% / 76% |
| 答案文本在命中中 | 42% | 42% |
| 多证据全中 | 29/32（91%） | 51/66（77%） |
| 平均 tokens | 2898 | 3025 |
| 每题记录数 | 197 | 477 |

读法：证据召回在 10 倍语料下仍是 96%（其中排第 1 的有 82/100），答案覆盖的下降来自每题干扰会话 20→50 的难度变化（多证据全中 91%→77%），不是预算不够——token p90 是 3702/4000，只有 1/100 题用到 3900 以上。每题 p50 11.5 s / p95 13.4 s，绝大部分花在 477 条记录的写入与索引上，单次召回本身在毫秒级。同题复跑 50 题 × 50 会话：证据 47/50、答案@5 36/50、@10 41/50、答案在命中中 21/50、2958 tokens。复现：`node scripts/longmem-batch.mjs --limit 100 --sessions 50`。注：`.calib/` 里的旧报告生成于 2026-11-29，早于 0.2.0 提交，token 口径不同，不能直接当跨版本基线。

渲染细节：截断按 **Unicode 码点**切片，不会切开代理对（emoji 不会变成半个字符）；估算器带 `+1` 的固定开销，因此预算语义是"宁少勿爆"。

#### 对话内可见：注入消息带 `view`，回合尾部一行摘要（0.3.0）

`view` 不只出现在 `memory_recall` 的结构化结果里。自动注入时，宿主把同一份摘要挂到注入消息的 `source` 上：

```json
{ "kind": "dshmem", "form": "snapshot", "inputId": "…",
  "view": { "id": "view:…", "limit": 512, "used": 233,
            "layers": [{ "name": "profile", "records": 1 }, { "name": "recall", "records": 2 }],
            "diagnostics": ["budget-stubbed"], "dropped": 0, "stubbed": 1 } }
```

浏览器半边注册了 `conversation.chat.turnTail`（id `dshmem-turn-view`，order 90）：它从槽位 props（`view` 或会话事件里的 `user/message` source）读取这份摘要，渲染一行

```text
记忆视图 · 3 条 · 233/512 tokens · 诊断: budget-stubbed
```

没有降级时省掉诊断段；拿不到数据时组件返回 `null`，不会在对话里留下空行。旧版 shell 没有该槽位时注册被安全跳过，配置卡不受影响。这个组件只读展示、不发请求——插件没有新增 RPC。

#### `scoreDecay` 标定（默认仍为 0）

`scoreDecay` 在"下一条分数低于 `最高分 × decay^位次`"时停止填充。它默认关闭，因为会改变标定行为；三套语料的实测：

| `scoreDecay` | 16 题回放 | 平均 tokens | 可达召回 | 寒暄误注入 | 普通误注入 | 注入平均 tokens |
|---|---:|---:|---|---:|---:|---:|
| **0（默认）** | 13/16 | 43 | 24/46（52.2%） | 0 | 2/25 | 15.9 |
| 0.4 | 13/16 | 42 | 24/46 | 0 | 2/25 | 15.8 |
| 0.5 | 13/16 | 40 | 24/46 | 0 | 2/25 | 15.7 |
| 0.6 | 13/16 | 38 | 24/46 | 0 | 2/25 | 14.2 |
| 0.8 | **10/16** | 27 | 24/46 | 0 | 2/25 | 14.2 |

LongMemEval-S（50 题 × 20 会话）：`decay=0.5` 与 `0.6` 的 `evidenceAt5` 48/50、`answerAt10` 42/50、`answerInHits` 21/50、多证据 29/32 全部不变，平均 tokens 2898 → 2882 / 2884。

结论：**收益很小（LongMemEval 只省 0.5%），而 0.8 已经明显伤召回**，所以默认保持 0。只有在自己的语料上复跑 16 题不丢分、又确实需要压 token 时，0.5–0.6 才是合理档位。

```powershell
npm run score-decay   # 上表：16 题回放 + 标定语料，一次跑完
```

自动注入只在**新的真实用户输入**上触发一次：取本步最新一条 `source.kind === 'user'` 的消息，用其消息 id 作去重键；只有观察到该快照真正提交（`session/event` 中出现本插件来源）才记为已注入。工具循环、重试、被拒绝的步骤都不会重复或吞掉召回。

注入块形如：

```text
【记忆参考】
[project · decision · m0k3x9q2ab@1] 本仓库用 npm test 运行测试
```

正文中的换行与控制字符会被压成空格，记录无法伪造新的来源行。

## 阈值标定（实测）

默认阈值不是拍的：`test/calibration.test.mjs` 用自造语料（标注查询 + 负样本）做回归门禁，改动评分或默认值导致指标下降会直接测试失败。

词法对照可运行 `npm run benchmark -- --bm25`。查询别名通过 `DSHMEM_QUERY_ALIASES_JSON` 提供，例如 `{"最新日志":"日志"}`，对照结果只改变本次 benchmark，不会写回记忆正文。

关键结论（`topK=4`，`budget=512`）：

| `autoRecallMinScore` | 词法可达召回 | 同项目普通请求误注入 | 寒暄误注入 | 跨项目真实探针 |
|---:|---:|---:|---:|---:|
| 0.20 | 67.4% | 8.0%（2/25） | 0% | 12.8% |
| 0.24 | 56.5% | 8.0%（2/25） | 0% | 10.1% |
| **0.28** | **52.2%** | **4.0%（1/25）** | **0%** | **6.1%** |
| 0.32 | 30.4% | 0% | 0% | 3.4% |

- **保留 0.28**：再降 0.04 只多 4 个百分点召回，却会多注入一条无关记忆（“你能看到这个文件吗” → `invalidatedAt` 说明）；再升 0.04 召回掉到 30%。0.28 下唯一残留的注入是“用 PowerShell 跑一下 → 用户在 Windows 上开发”，属于可接受的主题相关。
- **预算 512 偏保守**：正样本平均只用 16 tokens，96–768 之间召回不变；余量留给单条长记忆（注入块首条正文上限 900 字符、其余 280 字符）。
- **词法上限**：55 条正样本里 46 条与记忆共享稀有词或标识符，其中 52.2% 能在 0.28 下自动召回；其余 9 条只能靠同义词理解，属于可选向量通道的场景。
- **性能**：10,000 条时热召回 p50 15.0 ms / p95 22.4 ms，冷建索引 302 ms，索引常驻堆约 50 MB；100 条时 p95 0.53 ms。

## 配置

所有字段都有默认值，可在 **插件 → Engram → 配置** 卡片里填写（browser half 通过 `plugins.bundle.config` 槽渲染，直接读写同一个设置命名空间）。保存写回 profile 补丁；插件在激活时快照配置，因此**保存后需要重启 DSH**（或重新加载该插件）才生效。密钥字段带 `role('secret')`：输入框掩码，设置接口返回时会被结构性剥离，只告诉界面“已设置/未设置”，不会回传明文；卡片也只显示“已设置，留空保持不变”。

| 配置 | 默认 | 说明 |
|---|---|---|
| `enabled` / `readOnly` | `true` / `false` | 总开关；只读时仍可 recall、list、自动召回 |
| `defaultScope` / `allowGlobal` | `project` / `true` | 默认写入级别；是否开放 global |
| `autoRecall` / `autoRecallMinScore` | `true` / `0.28` | 是否自动注入、注入门槛 |
| `autoProfile` / `profileTopK` / `profileMinScore` | `false` / `1` / `0.15` | 可选稳定层；偏好意图可进入稳定层，普通问题仍需通过相关度门槛 |
| `profileTokens` | `128` | 稳定层的固定 token 预算；命中时该层先按此额度渲染，主召回自动用剩余额度（0 = 不单独预留） |
| `injectTopK` / `injectTokens` | `4` / `512` | 自动注入条数与 token 上限 |
| `firstHitChars` | `900` | 首条正文的字符上限；受预算约束，中文默认预算下实际到不了 900 |
| `firstHitRatio` | `1` | 首条最多占用预算的比例（0.05–1）；1 = 一条深读，调低 = 让位给更多条 |
| `toolTopK` / `toolTokens` | `8` / `800` | 显式召回条数与 token 上限 |
| `stubChars` | `40` | 预算不足时的一行摘要长度；0 关闭摘要降级 |
| `discloseTruncation` | `true` | 有丢弃时在块末追加“另有 N 条未展示”（内容用 token 预先预留） |
| `scoreDecay` | `0` | 边际效用门限（0–0.95）；大于 0 时低分尾部提前停止填充 |
| `tokenCalibration` | `1` | token 估算校准系数（0.3–1.5）；按实际分词器调低可更填满预算 |
| `listPageSize` / `maxContentChars` | `20` / `1000` | 列表分页；单条正文上限（Unicode 码点） |
| `defaultImportance` / `defaultTtlSeconds` | `3` / `0` | 重要度与 TTL 默认值，0 表示不过期 |
| `maxRecordsPerScope` / `eviction` | `2000` / `safe` | 分区容量；`safe` 只回收过期、作废、超 1 小时的 scratch |
| `nearDuplicateThreshold` | `0.7` | 字符二元组 Jaccard 达到该值即提示“近似条目” |
| `lexicalMode` | `coverage` | `coverage` 为默认标定模式，`bm25` 用于对照评测 |
| `queryAliases` | `{}` | 查询短语替换，例如 `{"最新日志":"日志"}`，不修改记忆正文 |
| `projectId` | 空 | 固定项目键，多仓库共用一份项目记忆 |
| `dataRoot` | `~/.dsh/dshmem` | 仅在存储域不可用时使用的 JSON 回退目录 |
| `header` | `【记忆参考】` | 注入块标题 |
| `vector.*` | 关闭 | 见下节：`enabled`、`baseUrl`、`model`、`apiKey`（掩码）、`apiKeyEnv`、`apiKeyFile`、`dimensions`、`topK`、`timeoutMs`、`minScore`（候选 0.45）、`minScoreInject`（注入 0.60）、`maxCandidates`、`provider` |
| `distill.*` | 关闭 | `enabled`、`allowPromotion`、`provider`、`maxRecords`、`timeoutMs`。晋升默认关闭，开启后 provider 才能把带证据候选写入 project/global |
| `audit.*` | 关闭 | `enabled`、`path`(JSONL)、`maxEntries` |
| `observe.toolErrors` / `threshold` | `false` / `3` | 同一工具同一错误重复 N 次后注入一条提醒（不自动写记忆） |

## 存储

优先使用宿主存储域：插件声明 `dshmem` 域与 `records` 表，`per-record` 布局，一条记忆一个文档，落在 profile 的 storage root（本机为 `~/.dsh/storages/dshmem/records/<id>.json`）。损坏的单条文档按 `backup-and-skip` 移出并记录日志，不会拖垮整库。

宿主没有存储插件时退化为 `${dataRoot}/memories.json`：临时文件 + fsync + 原子重命名，写入失败不会产生“假成功”，损坏文件保留原样并在错误信息里给出路径。

一致性：同一宿主内所有写入排在同一条队列上，“去重/版本检查 → 单条提交 → 索引更新”串行执行；提交成功后才更新内存与索引。JSON 后端没有跨进程写锁，约定每个可写数据根由一个宿主独占。

## 治理

- **TTL**：过期记录在所有读路径立即不可见，但仍占位，直到被容量回收。
- **容量**：达到 `maxRecordsPerScope` 时，`safe` 策略按“过期 → 作废 → 超龄 scratch”顺序回收；没有可回收对象时返回 `CAPACITY_REACHED` 并指向 `memory_list` / `memory_forget`，不会静默删掉有效事实。
- **去重**：同分区、同类型、同规范化正文直接返回既有记录；正文近似（字符二元组 Jaccard ≥ 阈值）只提示复核，仍然各自保存。
- **作废**：`memory_forget({mode:"invalidate"})` 或 `memory_update({invalidate:true})` 保留记录用于审计，但从所有读路径消失；`memory_list({includeInvalidated:true})` 可查看。
- **审计**：内存环形缓冲（默认 500 条），可选追加 JSONL。条目只含动作、时间、来源、id、版本、结果，**不含正文**。

## 可选增强

两个 provider 都是 `default` 导出的对象，用 `file:///…` 绝对路径或已安装包名在配置里指定；加载失败、超时或抛错时自动退回词法路径。

### 内置向量通道（OpenAI 兼容）

填 `vector.baseUrl` 就会启用内置 provider，不需要额外安装包；`vector.provider` 只在没有 `baseUrl` 时生效。密钥三选一，优先级 **设置页的 `apiKey` > `apiKeyFile` > `apiKeyEnv`**：

- 设置页的 `apiKey`：最省事，输入框掩码、设置接口不回传明文，但值会随配置写进 profile 补丁（本机明文）。
- `apiKeyFile`：把 token 写进一个文件，配置里只留路径，适合桌面快捷方式启动、环境变量带不进来的情况。
- `apiKeyEnv`：只留变量名，密钥不落盘。

```yaml
vector:
  enabled: true
  baseUrl: https://your-endpoint.example/v1    # OpenAI 兼容的 /embeddings 端点
  model: text-embedding-3-small
  apiKey: ''                                   # 设置页填写即可；这里留空
  apiKeyEnv: DSHMEM_EMBEDDING_KEY
  apiKeyFile: ~/.dsh/embedding.key             # 可选；桌面快捷方式启动时环境变量常常带不进来
  topK: 8
  timeoutMs: 300000
  injectTimeoutMs: 6000
  concurrency: 5
  minScore: 0.45
  maxCandidates: 200
```

先验证连通性，再重启 DSH：

```powershell
$env:DSHMEM_EMBEDDING_KEY = '...'; npm run check:embedding
# 或 node scripts/check-embedding.mjs --key-file ~/.dsh/embedding.key
```

- **代价**：一次冷召回最多把 `maxCandidates` 条记忆正文和查询一起发给端点（200 条约 6k tokens，`text-embedding-3-small` 的成本可忽略）；向量按“provider + 维度 + 正文指纹”缓存在进程内，之后每次只嵌入查询本身。网络失败、401 或超时都会静默退回词法通道，主链路不受影响。
- **隐私**：启用后记忆正文与用户查询会发到该端点；默认关闭时插件自身不发起任何网络请求。
- **融合**：向量与词法各自排名后走 RRF，不会因为向量命中就绕开阈值或 token 预算。

```js
// vector-provider.mjs
export default {
  id: 'my-embedding',
  dimension: 1024,
  async embed(texts, signal) {
    // 返回与 texts 等长的向量数组；注意转发 signal
  },
}
```

```js
// distill-provider.mjs
export default {
  id: 'my-distiller',
  async extract({ userText, assistantText }, signal) {
    // 每条候选必须带 evidence，且 evidence 必须是本轮原文片段
    return [{ content: '本仓库用 pnpm test 运行测试', kind: 'decision', evidence: '用 pnpm test 跑测试' }]
  },
}
```

蒸馏默认只写 `session` 作用域，`agent/turn-stopping` 只做入队（有界队列，满则丢弃并计数），抽取在自有截止时间内完成；候选的 `evidence` 必须能在本轮原文中找到，否则丢弃。开启 `distill.allowPromotion` 后，provider 才能把带证据的候选显式晋升到 project/global，默认关闭。

向量通道按“provider + 维度 + 正文指纹”缓存向量，每次只为最近更新的至多 `maxCandidates` 条记录补算，超时即降级。关闭两项增强时，插件自身不发起任何网络或模型请求。

## 项目结构

```
src/
  index.ts            插件入口：配置、存储、服务、工具、钩子、卸载
  config.ts           配置接口、默认值与归一化（纯函数，可在无宿主环境测试）
  config-schema.ts    schemastery 配置声明（设置页/加载器校验）
  host/
    types.ts          只声明本插件用到的宿主结构
    contracts.d.ts    @deepseek-ai/* 的环境类型声明
    identity.ts       会话/项目身份解析与缓存
    prestep.ts        自动召回决策（纯逻辑，可单测）
    runtime.ts        工具注册、钩子、会话状态、失败观察、卸载
  memory/
    record.ts         原子记录 schema、指纹、别名与 ID
    scope.ts          分区、可见域、项目根探测
    service.ts        remember/recall/update/forget/list 与写队列
    cursor.ts         列表游标
    errors.ts         稳定错误码
  search/
    tokenize.ts       NFKC/大小写、CJK n-gram、标识符、二元组
    index.ts          分区倒排索引与打分
    rank.ts           RRF 融合、同分规则、Jaccard
    budget.ts         token 估算、分层预算装包、分档渲染与披露（0.3.0：视图级预算）
  context/
    block.ts          注入块渲染（全文 + 摘要两档）与预算调用
    view.ts           不可变上下文视图：id 摘要、层、诊断、预算（0.3.0 新增）
  storage/            记录存储接口、存储域后端、JSON 回退、选择逻辑
  governance/         容量回收、审计
  providers/          provider 契约、懒加载、向量通道、蒸馏、有界队列
  tools/definitions.ts 五个工具的定义与渲染
test/
  *.test.mjs          核心测试与回归门禁（node:test，无需宿主）
  host/               宿主契约与插件行为测试（Electron 运行时 + 解析钩子）
  calibration/        自造语料（bank/queries/profile-mix）
scripts/
  benchmark.mjs       自造语料离线回放（单跳/多跳/时序/负例）
  profile-budget.mjs  合成大语料的分层预算实验（稳定层 vs 共享预算）
  score-decay.mjs     scoreDecay 标定（16 题回放 + 标定语料）
  audit-memory.mjs    记忆库只读体检与发布前检查
  run-host-tests.mjs  用 DSH 自带 Electron 运行时跑宿主测试
  longmem-batch.mjs   LongMemEval 批量检索评测
```

## 开发与测试

依赖只装在项目内（`node_modules`），不写全局。

```powershell
npm run typecheck   # 类型检查
npm run build       # 输出 dist/
npm test            # 构建 + 109 个核心测试 + 19 个宿主测试（有真实 runtime 才执行）
npm run test:unit   # 只跑核心测试（普通 node）
npm run test:host   # 只跑宿主测试（使用 DSH 自带 Electron 运行时）
npm run audit:memory       # 只读体检当前 profile 的记忆库
npm run audit:memory:strict # 发布前检查重复、过期和旧事实
npm run benchmark   # 自造语料离线回放
npm run profile-budget -- --records 5000 --queries 200   # 合成大语料的分层预算实验
npm run score-decay   # scoreDecay 标定：16 题回放 + 标定语料
```

宿主测试通过 `test/host/bootstrap.mjs` 的解析钩子，直接从已安装的 DSH 读取真实的 `defineTool`、`createUserMessage`、`defineDomain`，因此工具 schema、输出值、消息来源与存储域声明都由宿主实现校验。其中 `runtime.test.mjs` 会启动一个真实的 Cordis 组合（storage + storage-json + storage-domain + system-prompt + tools + native executor），把插件按 profile 的方式挂载进去，经真实工具注册表调用五个工具、触发真实 `agent/pre-step` 瀑布，并确认记录以 `dshmem/records/<id>.json` 落盘。缺少 `DSH_NODE_EXECUTABLE` / `DSH_INSTALL_DIR` 时这些测试自动跳过。

## 已核验行为

以下结论来自 `npm test`（核心 + 宿主测试，全绿）与实际运行标定，不是设计推演：

| 场景 | 证据 |
|---|---|
| 真实宿主激活 | 重启后在活宿主里调用 `memory_remember`/`memory_recall`/`memory_list` 成功，记录落到 `~/.dsh/storages/dshmem/records/<id>.json` |
| 跨项目不串读 | 项目 A 的记录在项目 B 的召回结果为 0；按 id 修正返回 `NOT_FOUND` |
| global 跨项目可见 | 另一个项目的会话可召回 `scope: global` 的记录 |
| session 不落盘 | 会话销毁后 `memory_list` 为 0；JSON 存储在会话写入后仍为空 |
| 并发修正 | 用旧 `rev` 再修正返回 `REV_CONFLICT`，新正文立刻替换旧索引项 |
| 删除后不可找回 | 删除后召回为 0，重复删除返回 `absent`，重建索引（重开存储）也不会复活 |
| 预算严格性 | 40 tokens 预算下返回条数减少且 `usage.tokens <= 40`；0 预算不产生任何块；有丢弃时块末出现披露行且总 token 仍不超预算 |
| 视图信封 | 同一查询连续两次召回得到相同 `view.id`；正文、预算、`id@rev` 任一变化都会换 id；`view.budget` 与 `usage` 一致 |
| 分档渲染 | 预算装不下整条时出现摘要行，`hits[].stub === true`，摘要仍带 `id@rev` 以便继续读取 |
| 降级可见 | 向量通道抛错时 `view.diagnostics` 含 `vector-degraded`，词法结果仍完整返回 |
| 码点安全 | 含 emoji 的长正文被截断后仍是合法 UTF-8，不会出现孤立代理对 |
| 分层预算 | `profileTokens>0` 时 `view.layers` 为 `profile` + `recall`，稳定层先渲染、主召回拿剩余；`profileTokens=0` 时合回单层；稳定层被额度裁掉时出现 `profile-budget-capped` |
| 大语料 | 5,000 条合成语料、512 预算下，钉住稳定层把目标命中率从 35.5% 提到 100% 且平均 token 418→233；LongMemEval-S 50 题指标不回退 |
| 设置卡 | 浏览器配置卡渲染 `profileTokens`、`firstHitChars`、`firstHitRatio`、`stubChars`、`discloseTruncation`、`scoreDecay`、`tokenCalibration` 七个旋钮，标签走 locale |
| 回合视图 | 注入消息 `source.view` 带 id/limit/used/layers/diagnostics；turn-tail 组件从 `view` 或会话事件读取并渲染一行，无数据时返回 `null` |
| scoreDecay 标定 | 0/0.4/0.5/0.6 均为 13/16、可达召回 24/46、误注入不变；0.8 降到 10/16，因此默认保持 0 |
| 自动注入去重 | 同一用户消息提交前重试只注入一次；提交后不再注入；工具步骤与被拒步骤为 0 块 |
| 只读模式 | 写工具返回 `READ_ONLY`，recall/list 正常 |
| 故障注入 | 存储写失败返回 `STORE_ERROR` 且内存无幽灵记录；损坏的 JSON 文件保留原文并报路径 |
| 默认可选调用 | 未配置 provider 时不加载向量/蒸馏模块，激活日志 `vector=off, distill=off` |
| 真实宿主组合 | 真实 Cordis 组合中五个工具可见、可执行，pre-step 注入生效，域内 `dshmem/records/*.json` 生成与删除 |
| 阈值回归 | 0.28 下词法可达召回 ≥45%、同项目误注入 ≤2/25、寒暄 0、每次注入 tokens ≤512 |

## 与实施方案的差异

| 项 | 方案 | 实现 | 原因 |
|---|---|---|---|
| 记录 id | UUID | `m` + 10 位 base36（11 字符） | 注入块里每条引用只占约 3 tokens；冲突时重试，风险可忽略 |
| 词法打分 | Dice 系数 | IDF 加权覆盖率 + 子线性压缩 + 精确加成 | 长问句里的虚词不会稀释相关性；标定显示其排名质量优于 BM25、饱和证据等候选（AUC 0.915 vs 0.85–0.88） |
| 自动召回阈值 | 初始 0.28 | 保留 0.28 | 用真实会话数据标定后确认：0.24 只多 4pp 召回却会多一条误导注入，0.32 召回掉到 30% |
| 作废标记 | 仅在 `forget` 中删除 | 增加 `invalidatedAt`、`mode:"invalidate"` | 满足“作废标记”需求，同时保留审计痕迹 |
| 自动写入 | `autoSave` 开关 | 仅由蒸馏 provider 写入 `session` 作用域 | 没有 provider 时不存在任何隐式写入，避免污染记忆库 |
| 项目索引 | 持久化倒排索引 | 常驻内存、按分区懒建 | 标定实测 10k 条冷建 319 ms、热召回 p95 26 ms，够用 |
| 正文渲染 | 单一路径 | 注入块 280 字符、显式召回最长 1000 字符；放不下时先降级为摘要行（0.3.0），再截断。
| 文本规范化 | 统一 NFKC | 存储与渲染保留原文（含中文标点），只在匹配与指纹时 NFKC | NFKC 会把“，：”改成 ASCII，改变用户写下的内容；匹配仍需宽度不敏感 |
| 详情页 | 独立文档 | 不声明 `meta.detail`，功能与用法写在插件描述与 README | 宿主规范要求 `meta.detail` 只放单张功能图；纯文字说明走 README 回退 |
| 勾子去重 | 快照来源标记 | 用户消息 id + 提交后确认 | 与宿主消息身份一致；被拒绝的步骤不会吞掉后续召回 |

## 评测与限制

`npm run benchmark` 是 LOCOMO 式的离线回放（25 条记忆 / 16 题：单跳、多跳、时序、负例）：纯词法 13/16，词法 + 向量 14/16，单跳 3/6 → 4/6，多跳与时序全中，负例零注入；向量把无关提问误判的下限实测在余弦 0.41，因此 `vector.minScore` 定为 0.45。

## 已知限制

- 默认词法通道的自动召回覆盖“与记忆共享稀有词/标识符”的追问约 52%；同义改写（如“夜间配色” ↔ “深色主题”）只能靠可选向量 provider，标定中这类正样本占 16%。
- 启用向量通道后，首次召回要嵌入至多 200 条记忆正文，冷启动多几百毫秒到数秒；之后命中进程内缓存，只嵌入查询。端点不可用时自动退回词法，不会阻塞对话。
- 单字中文查询不做 n-gram 扩展，仅接受标签或原文子串命中，避免召回噪声。
- JSON 回退存储每次写入重写整文件，适合 ≤ 2000 条的分区；更大规模应使用存储域或 SQLite 后端。
- 10,000 条时热召回 p95 约 25 ms、索引常驻堆约 50 MB；再大应改为倒排候选集 + 存储域/SQLite，而不是全分区扫描。
- 自动注入块中单条正文超过 280 字符会省略（首条按 `firstHitChars` 放宽）；放不下时先降级为一行摘要，需要完整原文时调用 `memory_recall`。
- `firstHitChars`（字符）与 `injectTokens`（token）是两套单位：默认 900 字符 / 512 tokens 下，中文首条实际在约 500 字符处就被预算截断，900 只在英文或更大预算下生效。实测把 `injectTokens` 提到 1024 才能让 949 字长记忆末尾的答案进入注入（详见「上下文视图与预算 v2」的实测表）；这是 0.3.0 明确写出的既有张力，不是回归。
- 预算只约束本插件渲染出的块，不含宿主消息封装开销；`usage.tokens` 是估算值，不是分词器实测值。
- 会话级记忆不落盘；宿主的对话历史保留策略与插件存储生命周期是两件事。
- 自动注入的预算只约束本插件贡献的块，不包含宿主已有对话。
- 插件自身的 LLM 蒸馏与向量调用只在你显式配置 provider 后发生；默认配置下网络与模型调用为 0。






