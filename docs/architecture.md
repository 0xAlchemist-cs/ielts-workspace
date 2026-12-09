# 架构契约 — 唯一规则来源与明确边界

保留当前 Next.js App Router、React、TypeScript、SQLite、Drizzle 与本地优先技术路线。除非有可测量的真实问题，不引入微服务、事件总线、全局状态框架、缓存基础设施或额外数据库。

## 职责导航

以下是当前源码入口，不是要求创建新的目录或抽象。遇到实现不一致时先查实际调用链；逐步收敛，不因这张表强制重写。

| 职责 | 优先查找 |
| --- | --- |
| 页面、路由与用户操作边界 | [App Router](../src/app/)、[Route Handlers](../src/app/api/)、[Server Actions 入口](../src/app/actions.ts)及[实现](../src/app/actions/) |
| 共享 UI 与交互 | [设计系统入口](design-system.md) |
| 学习者证据读取与单次决策共享 | [learner.ts](../src/server/services/learner.ts) |
| 证据政策与纯领域规则 | [evidence.ts](../src/lib/evidence.ts)、[focus-policy.ts](../src/lib/focus-policy.ts)、[error-lifecycle.ts](../src/lib/error-lifecycle.ts)、[retrieval-engine.ts](../src/lib/retrieval-engine.ts) |
| 今日计划与焦点决策 | [mission.ts](../src/server/services/mission.ts) 编排，[planner.ts](../src/server/services/planner.ts) 分配预算，[priority-engine.ts](../src/server/services/priority-engine.ts) 使用共享焦点规则，今日计划可按就绪度差距调整主技能 |
| 复习选择与评分 | [retention.ts](../src/server/services/retention.ts) 提供共用队列与评分，[served-review.ts](../src/server/services/served-review.ts) 记录单次作答凭证，[retrieval.ts](../src/server/services/retrieval.ts) 提供检索条目工具 |
| 画像、就绪度与进步 | [learning-profile.ts](../src/server/services/learning-profile.ts)、[readiness.ts](../src/server/services/readiness.ts)、[progress.ts](../src/server/services/progress.ts)、[trajectory.ts](../src/server/services/trajectory.ts)、[goal-plan.ts](../src/server/services/goal-plan.ts) |
| 学习材料与导入 | [content-selection.ts](../src/server/services/content-selection.ts)、[import-resource.ts](../src/server/services/import-resource.ts)、[content-analysis.ts](../src/server/services/content-analysis.ts) |
| 外部 AI 与模型边界 | [src/lib/ai/](../src/lib/ai/) |
| 持久化与迁移 | [数据库入口和 Schema](../src/db/)、[迁移 SQL 与记录](../drizzle/)、[迁移脚本](../scripts/db-migrate.mjs) |

## 依赖与所有权

页面及 API 组织用户任务；共享 UI 只表达展示与交互；服务负责领域流程与数据读写；纯规则不依赖 React、路由、数据库或外部网络。保持现有合理边界，不为形式上的分层额外创建 Repository、DTO 或透传服务。

业务规则应有唯一所有者，而不是每个消费者重新推导。不同视图可以拥有不同投影，但必须共享证据语义。一次学习决策需要多个引擎时，优先复用现有 Learner 读取通道；写入后遵守新读取周期，不制造跨请求的陈旧缓存。新增规则应明确原有规则是否被替代，并同步所有消费者。

同一次操作中，持久状态、派生状态、缓存和展示值必须区分。可重建投影不得成为另一份事实来源。跨表不可分割的变更使用事务；重复提交、失败恢复只为真实存在的调用语义设计，不为所有操作强行增加机制。

## 学习正确性

学习行为、可信测量、推断、掌握程度与延迟留存不是同一概念。Mock 可以服务练习，不能伪装真实评分；没有证据则明确未知。实际呈现的题型、已提交的作答与状态推进必须相符。复习队列只使用权威选择规则；每日任务可规划数量和顺序，但不偷偷建立第二套判定。切换计划保留已完成学习事实。没有有效测量时保持未知，实测零分仍是测量；计算失败不能冒充缺证。个人目标只来自 IELTS 用户设置；CET 不套用 IELTS 目标。禁止未经验证的能力提升与静默降级。

普通复习和错题专练共用评分写入。检索状态、关联条目、复习历史、证据事件与进度计数在同一个同步 SQLite 事务内提交。普通复习只在事务提交后消费发题凭证；失败可用原凭证合法重试。凭证只在发题的服务进程内有效；过期或重启后须重新领题。错题专练以「会话＋阶段」识别同一次提交，阶段结果随评分落库，原错题记录保持不变。

## 材料身份与所有权

粘贴、文件文本导入及文本材料脚本共用 [saveTextMaterial](../src/server/services/content-selection.ts)。文本按考试空间和归一化全文查重；优先匹配全文指纹，旧前缀或无指纹候选必须复核全文。导入来源与材料身份分离；[删除来源](../src/server/services/import-resource.ts)不删除仍由其他来源持有或被学习事实引用的材料。磁盘清理在数据库提交后执行。

## 数据和运行边界

- `data/app.db` 及其 WAL、真实材料、历史记录、备份不得作为可写测试夹具。[门禁包装器](../scripts/with-test-db.mjs) 只读打开默认库生成一致性快照，并向子进程传入隔离路径和强制隔离标志；[数据库入口](../src/db/index.ts) 在标志已设置但路径缺失时拒绝打开数据库。直开 SQLite、写文件或访问外部服务的脚本不受这层守卫覆盖，须核对其目标及权限。
- 完整门禁按 [AGENTS.md](../AGENTS.md#每次变更的最小闭环) 运行。定向数据库测试沿用包装器；脚本自管夹具时先确认实际路径。[CI](../.github/workflows/ci.yml) 在新库上跑门禁，再执行生产构建。验证时若构建可能写库，同样必须隔离。
- Schema 变化遵循[迁移](migrations.md)与[恢复](backup-restore.md)手册；真实迁移需要单独授权和可恢复备份。禁止对真实数据库执行强制 schema push。
- 真实数据与密钥不得进入提交、日志或测试报告；外部输入校验与权限边界不可为了简化而删除。

## 复杂度改造验收

先找到真实消费者、数据流和变化原因，再做合并或删除。确认动态路由、脚本入口、运行时引用与数据兼容性；不因为静态工具报告就删除。性能问题先复现并对照 [引擎基准](../scripts/bench-engine.ts)（用门禁包装器运行 `npm run test:engine-budget`）等现有基准，不能用推测制造缓存或索引。避免新增通用框架或治理平台。只有当变更改善真实任务、消除重复或明确边界，且现有业务契约仍成立，才算完成。
