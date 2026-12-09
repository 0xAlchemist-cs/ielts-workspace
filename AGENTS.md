<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# IELTS Workspace — Agent entry point

## 必读与按需阅读

每次开始开发，先读 [ROLE.md](ROLE.md)、[代码风格](docs/code-style.md)。阅读当前任务涉及的源码和测试，再按需查阅：

| 任务 | 权威规范 |
| --- | --- |
| 模块职责、业务规则、数据、依赖、测试边界 | [architecture.md](docs/architecture.md) |
| 页面、组件、样式、交互、主题、文案 | [design-system.md](docs/design-system.md) |
| 文档新增、修改、归档、清理 | [documentation.md](docs/documentation.md) |
| 数据库演进与恢复操作 | [migrations.md](docs/migrations.md)、[backup-restore.md](docs/backup-restore.md) |
| 评估某项已知技术债 | [tech-debt.md](docs/tech-debt.md) |

不默认通读历史计划、审计记录、生成物及数据集。`CLAUDE.md` 沿用现有 `@AGENTS.md` 引用，不复制规则。源码、Schema、运行结果是现状证据；这些规范是目标约束。发现冲突时说明差异，不把陈旧文档当作事实，也不擅自降低安全边界。

## 每次变更的最小闭环

1. 理解用户真正的目标和不可破坏的契约，搜索现有实现及引用。
2. 判断能否复用、简化或删除；只有必要时才新增实现。复杂变更先建立可复现基准，比较方案。
3. 在授权范围内实施完整的最小改变，同步迁移调用方，淘汰被替代且确实无用的实现。
4. 用相关测试、类型检查和必要的真实交互验证证明结果。完整门禁使用 `node scripts/with-test-db.mjs npm run verify:all`；不裸跑会写入默认数据库的测试命令。若现有隔离机制不足，停止相关测试并报告。
5. 仅当当前契约变化时更新对应权威文档。完成报告直接回复用户：结果、证据、删减、未解决事项。不要另写任务总结文件。

不得擅自修改真实学习数据、运行生产库迁移、删除备份、扩大需求范围、推送或合并远端分支。明确授权后仍须遵守安全及验证边界。
