# 备份与恢复

## 备份机制

[`scripts/backup-workspace.py`](../scripts/backup-workspace.py) 可由 Windows 任务计划或人工触发。实际触发时间和最近成功情况以部署机器的任务设置和备份产物为准。脚本保存：

1. Git bundle（`git bundle create <目标文件> --all`）→ `~/OneDrive/IELTS-Workspace-Backup/repo/ielts-workspace-YYYYMMDD.bundle`（保留 3 份）
2. `app.db` 经 **`VACUUM INTO`** 一致性快照（WAL 安全，运行中亦可）→ `~/OneDrive/IELTS-Workspace-Backup/db/app-db-YYYYMMDD.sqlite`（保留 14 份）

这个脚本只备份 Git 中的历史和默认数据库，不包含未提交的改动、`data/uploads/` 中的原始上传文件或 `.env.local`。恢复前按需另行取得相应文件和配置。

## 已验证的恢复演练（2026-10-18）

在隔离目录用 **标签 `v16.0-audit-closed` 的代码** + 当日快照完成全链路演练：

| 步骤 | 结果 |
|---|---|
| 快照拷入为 `data/app.db`，integrity_check | ok |
| `next build`（对恢复库构建） | 成功，24/24 页面 |
| `next start -H 127.0.0.1`（隔离端口） | 启动 |
| `/`、`/library`、`/review`、`/chunks`、`/api/export` | 全部 200，导出返回真实用户数据 |
| 生产库前后哈希比对 | **分毫未动** |

## 环境限制（重要）

这次演练验证了**当时那台 Windows 机器上的恢复能力**，跨机器恢复仍需演练。
演练中 `npm ci` 因 node-gyp 原生编译失败（better-sqlite3），最终复用了主仓库已构建的
`node_modules`（注意：目录联接/junction 会被 Turbopack 拒绝，必须是真实文件）。

跨机器恢复前需确保：

- **Node.js 版本一致**（当前 v22；better-sqlite3 的原生绑定与 Node 大版本绑定）
- **可用依赖**：要么提前备好与代码版本匹配、已在本机构建好的 `node_modules`，
  要么机器上有完整的原生构建工具链（Windows: VS Build Tools + Python）供 `npm ci` 编译
- 恢复时代码取自 git（仓库或 bundle），数据库取自快照，两者版本需对应
  （本次对应关系：快照 20261018 ↔ `v16.0-audit-closed`/`7f0faf5` 之后的 schema）

## 恢复步骤

1. 在隔离目录从仓库或 bundle 取得与快照匹配的代码版本，按上文准备依赖。
2. 把数据库快照拷贝为该目录的 `data/app.db`，核对数据库完整性；工作流需要原始文件时，同时恢复相应上传文件。
3. 运行 `npm run build`，再用 `npm start` 启动。同机演练且 3001 空闲时，可用 `npm start -- -p 3001`，避免与已有服务争用端口。启动命令绑定 `127.0.0.1`；检查首页、需要的材料和导出是否可用。
4. 只有验证通过且获授权后才替换正在使用的库：先停服务并保留旧库及其 WAL/SHM 文件，不将旧侧文件与快照混用；按匹配版本重启并检查。
