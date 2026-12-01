/**
 * Data for the profile-pollution evaluation: project facts, global
 * preferences, and 26 questions across three families.
 */

export const PROJECT = [
  { id: 'p01', importance: 4, kind: 'decision', content: '部署流程必须先跑 pnpm verify，通过后由值班同学在发布平台点灰度。' },
  { id: 'p02', importance: 4, kind: 'decision', content: '灰度比例固定 5%，观察 30 分钟无异常再全量。' },
  { id: 'p03', importance: 4, kind: 'decision', content: '缓存过期时间默认 10 分钟，热点数据 1 分钟。' },
  { id: 'p04', importance: 3, kind: 'fact', content: '缓存 key 前缀统一为 aurora:，不要混用业务前缀。' },
  { id: 'p05', importance: 4, kind: 'decision', content: '测试覆盖率门槛 80%，CI 不达标直接失败。' },
  { id: 'p06', importance: 3, kind: 'fact', content: '单元测试用 vitest，端到端用 Playwright。' },
  { id: 'p07', importance: 3, kind: 'fact', content: '日志落在 /var/log/aurora/app.log，按天切割保留 14 天。' },
  { id: 'p08', importance: 3, kind: 'fact', content: '鉴权用 JWT，访问令牌 2 小时过期，刷新令牌 7 天。' },
  { id: 'p09', importance: 3, kind: 'decision', content: '备份策略：每日全量加每小时增量，保留 30 天。' },
  { id: 'p10', importance: 3, kind: 'decision', content: '网关超时 3 秒，失败重试 2 次，指数退避。' },
  { id: 'p11', importance: 2, kind: 'fact', content: '国际化只支持 zh-CN 与 en-US，文案放在 locales/。' },
  { id: 'p12', importance: 3, kind: 'decision', content: '数据库迁移用 Prisma，迁移文件必须评审。' },
]

export const PROFILE = [
  { id: 'g01', importance: 5, kind: 'preference', content: '用户偏好用中文回答。' },
  { id: 'g02', importance: 5, kind: 'preference', content: '用户喜欢先给结论再给细节。' },
  { id: 'g03', importance: 5, kind: 'preference', content: '用户偏好覆盖式补丁，不改原文件，方便回退。' },
  { id: 'g04', importance: 5, kind: 'preference', content: '不要让用户环境里的应用自己启动，验证交给用户。' },
  { id: 'g05', importance: 4, kind: 'preference', content: '用户习惯用 @路径 引用文件。' },
  { id: 'g06', importance: 4, kind: 'preference', content: '用户文档里的表格一律用三线表。' },
  { id: 'g07', importance: 4, kind: 'preference', content: '提交信息用中文、动词开头。' },
  { id: 'g08', importance: 4, kind: 'preference', content: '用户偏好最小依赖，能不加库就不加。' },
]

export const QUESTIONS = [
  // Project facts: natural paraphrases, some with distractors.
  { query: '上线前要跑什么检查', family: 'project', expect: ['p01'] },
  { query: '发布时灰度放多少', family: 'project', expect: ['p02'] },
  { query: '缓存多久过期', family: 'project', expect: ['p03'] },
  { query: '缓存 key 怎么命名', family: 'project', expect: ['p04'] },
  { query: '覆盖率不到 80 能合并吗', family: 'project', expect: ['p05'] },
  { query: '端到端测试用什么框架', family: 'project', expect: ['p06'] },
  { query: '服务端报错去哪里翻记录', family: 'project', expect: ['p07'] },
  { query: '登录凭证多久失效', family: 'project', expect: ['p08'] },
  { query: '备份保留多久', family: 'project', expect: ['p09'] },
  { query: '网关超时和重试怎么配', family: 'project', expect: ['p10'] },
  // Preference-triggering asks.
  { query: '帮我写个总结', family: 'preference', expect: ['g02'] },
  { query: '你用什么语言回答我', family: 'preference', expect: ['g01'] },
  { query: '以后要改配置怎么改才安全', family: 'preference', expect: ['g03'] },
  { query: '改完要不要帮我启动游戏', family: 'preference', expect: ['g04'] },
  { query: '文件怎么引用给你', family: 'preference', expect: ['g05'] },
  { query: '文档里的表格什么样式', family: 'preference', expect: ['g06'] },
  { query: '提交信息怎么写', family: 'preference', expect: ['g07'] },
  { query: '这个功能要不要加个依赖库', family: 'preference', expect: ['g08'] },
  // Unrelated asks: nothing may be injected.
  { query: '推荐一部科幻电影', family: 'negative', expect: [] },
  { query: 'Rust 的借用检查器怎么绕过', family: 'negative', expect: [] },
  { query: '扩散模型的训练损失怎么设计', family: 'negative', expect: [] },
  { query: '红烧肉怎么做才不腻', family: 'negative', expect: [] },
  { query: '明天上海会下雨吗', family: 'negative', expect: [] },
  { query: '昨晚的足球比赛谁赢了', family: 'negative', expect: [] },
  { query: '写一首关于秋天的诗', family: 'negative', expect: [] },
  { query: 'Kubernetes 的 Pod 一直 CrashLoopBackOff 怎么办', family: 'negative', expect: [] },
]
