/**
 * LOCOMO-style evaluation set for DSHMem.
 *
 * Four question families, matching what mainstream memory layers (Mem0,
 * Letta/MemGPT, LangMem) are measured on:
 *   - single-hop: paraphrase of one stored fact (vector recall's home turf);
 *   - multi-hop: two facts in the same answer;
 *   - temporal: the newer of two conflicting facts must win;
 *   - negative: no stored fact is relevant, nothing may be returned.
 *
 * All content is synthetic, so the set can live in the repository.
 */

export const MEMORIES = [
  { id: 'm01', session: 1, kind: 'decision', content: '项目用 pnpm 作为包管理器，Node 版本锁定 22.x。' },
  { id: 'm02', session: 1, kind: 'decision', content: '部署流程必须先跑 pnpm verify，通过后由值班同学在发布平台点「灰度」。' },
  { id: 'm03', session: 1, kind: 'decision', content: '灰度比例固定 5%，观察 30 分钟无异常再全量。' },
  { id: 'm04', session: 2, kind: 'fact', content: '生产数据库只读账号在 1Password 的「Aurora Prod」条目里。' },
  { id: 'm05', session: 2, kind: 'fact', content: '日志落在 /var/log/aurora/app.log，按天切割，保留 14 天。' },
  { id: 'm06', session: 2, kind: 'decision', content: '告警发到飞书「Aurora 值班」群，P1 事件电话升级给组长。' },
  { id: 'm07', session: 3, kind: 'preference', content: '前端主题默认跟随系统，同时支持暗色与亮色切换。' },
  { id: 'm08', session: 3, kind: 'preference', content: '设计规范要求主色使用品牌蓝 #2563EB，卡片圆角 8px。' },
  { id: 'm09', session: 3, kind: 'preference', content: '文档里的表格一律用三线表，不要全框线。' },
  { id: 'm10', session: 3, kind: 'preference', content: '提交信息用中文书写，以动词开头。' },
  { id: 'm-coverage', session: 4, kind: 'decision', content: '测试覆盖率门槛 80%，CI 不达标直接失败。' },
  { id: 'm12', session: 4, kind: 'fact', content: '单元测试用 vitest，端到端用 Playwright。' },
  { id: 'm13', session: 4, kind: 'fact', content: '缓存层用 Redis 7，key 前缀统一为 aurora:。' },
  { id: 'm14', session: 4, kind: 'decision', content: '缓存过期时间默认 10 分钟，热点数据 1 分钟。' },
  { id: 'm15', session: 5, kind: 'fact', content: '鉴权用 JWT，访问令牌 2 小时过期，刷新令牌 7 天。' },
  { id: 'm16', session: 5, kind: 'decision', content: '网关超时 3 秒，失败重试 2 次，采用指数退避。' },
  { id: 'm17', session: 5, kind: 'fact', content: '2026 Q3 目标：把首屏时间从 2.1s 降到 1.5s。' },
  { id: 'm18', session: 5, kind: 'decision', content: '性能预算：单页 JS 不超过 300KB（gzip）。' },
  { id: 'm19', session: 6, kind: 'fact', content: '移动端适配断点为 768px 和 1024px。' },
  { id: 'm20', session: 6, kind: 'decision', content: '国际化只支持 zh-CN 与 en-US，文案放在 locales/ 目录。' },
  { id: 'm21', session: 6, kind: 'decision', content: '数据库迁移用 Prisma，迁移文件必须经过评审。' },
  { id: 'm22', session: 6, kind: 'decision', content: '备份策略：每日全量加每小时增量，保留 30 天。' },
  { id: 'm23', session: 6, kind: 'decision', content: '安全扫描每周一跑 pnpm audit，高危漏洞 24 小时内修复。' },
  { id: 'm24', session: 6, kind: 'fact', content: '值班表在飞书文档「Aurora Oncall」，每周五更新。' },
  // The updated fact: both copies stay, the newer one must answer "现在".
  { id: 'm25', session: 7, kind: 'decision', content: '灰度比例自 2026-11 起调整为 10%，其余发布流程不变。' },
]

/**
 * `expected` lists the memories that must appear in the top five.
 * `clean` marks negatives: no hit may pass the injection threshold.
 */
export const QUESTIONS = [
  { id: 'q01', family: 'single', query: '上线前要跑什么检查', expected: ['m02'] },
  { id: 'q02', family: 'single', query: '服务端报错去哪里翻记录', expected: ['m05'] },
  { id: 'q03', family: 'single', query: '品牌色和圆角是多少', expected: ['m08'] },
  { id: 'q04', family: 'single', query: '提交记录该怎么写', expected: ['m10'] },
  { id: 'q05', family: 'single', query: '不达标能不能合并代码', expected: ['m-coverage'] },
  { id: 'q06', family: 'single', query: '登录凭证多久失效', expected: ['m15'] },
  { id: 'q07', family: 'multi', query: '发布要跑什么命令，之后在哪儿点灰度', expected: ['m02', 'm03'] },
  { id: 'q08', family: 'multi', query: '数据库只读账号在哪，迁移文件怎么评审', expected: ['m04', 'm21'] },
  { id: 'q09', family: 'multi', query: '缓存 key 前缀和过期策略是什么', expected: ['m13', 'm14'] },
  { id: 'q10', family: 'multi', query: '告警发到哪里，P1 怎么升级', expected: ['m06'] },
  { id: 'q11', family: 'temporal', query: '现在的灰度比例是多少', expected: ['m25'] },
  { id: 'q12', family: 'temporal', query: '首屏时间的目标是多少', expected: ['m17'] },
  { id: 'q13', family: 'temporal', query: '备份保留多久', expected: ['m22'] },
  { id: 'q14', family: 'negative', query: 'Rust 的借用检查器怎么绕过', expected: [] },
  { id: 'q15', family: 'negative', query: '推荐一部科幻电影', expected: [] },
  { id: 'q16', family: 'negative', query: '扩散模型的训练损失怎么设计', expected: [] },
]

/** Injection threshold used by the production defaults. */
export const THRESHOLD = 0.28
