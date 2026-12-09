# IELTS Workspace — Active Learning

**The IELTS system that remembers what you actually know.**
**一个真正"记得你学会了什么"的雅思学习系统。**

[![CI](https://github.com/0xAlchemist-cs/ielts-workspace/actions/workflows/ci.yml/badge.svg)](https://github.com/0xAlchemist-cs/ielts-workspace/actions/workflows/ci.yml)

[English](#english) · [中文](#中文)

---

<a id="english"></a>
## English

### The problem

Most IELTS products track what you **complete**: questions answered, lessons finished, words "learned", streaks. Completion is not ability. You can finish a thousand exercises and still freeze in speaking; you can "learn" a word and be unable to produce it a week later.

This system is built on the opposite assumption:

> Learning is not complete when you have seen something.
> Learning is complete when you can **retrieve it, use it, transfer it, and retain it.**

### One loop, not many modules

Every day runs the same loop — modules are just environments the loop passes through:

```
Learn  →  Retrieve  →  Use      →  Retain
(input)   (from memory)  (produce)  (keep)
```

**Personal Learning Memory** is the core difference. The system records what actually happened and lets that decide what happens next:

- You made the *"discuss about"* mistake 7 times → it keeps returning in new contexts until it's dead.
- You retrieved *"play a crucial role"* successfully → it's scheduled differently from the ones you fumbled.
- You understood something in reading but never produced it → classified as **passive knowledge**, pushed toward production.
- An expression you've previously retained can return for a **retention check** after a scheduled interval.
- Every recommendation shows its reason: *"Seen 5 times. Retrieved once. Last failed 6 days ago."* — never a vague "recommended for you".

### Evidence, not scores

Progress is the honest funnel, and a number only moves down when you produce English from memory:

**Exposed → Understood → Retrieved → Used → Retained**

见过 ≠ 会检索 ≠ 会用 ≠ 已保留 — this distinction is the product's core idea. Today's evidence funnel is under **Profile → Show the numbers**.

Every score also carries a source and a trust level (see `src/lib/evidence.ts`):

| Evidence | Can prove | Cannot prove |
|---|---|---|
| Live AI band (writing/speaking) | ability dimensions, readiness | an official exam result |
| Deterministic grade (retrieval, IELTS practice) | practice ability | exam performance |
| Behavioral event (real use in speech/writing) | an act happened | any score |
| Self-report (external sessions) | engagement | a band, a gate |
| Offline fallback (mock AI) | nothing — practice record only | everything ability-related |

Metrics follow the same honesty: **transfer** is only "verified" when a chunk was actually produced in a new context; **retention** only after a successful check across a real interval; a **mock-only day renders no fake IELTS band** — null ("insufficient evidence"), never a fabricated number.

The **target plan** (IELTS) on the Progress page follows the same rule, with the band you set in Settings as the anchor. Each skill gets its measured band and its gap to the target (no graded sample → no invented number), skills are ranked — measured but below target first — and your own daily minutes are split across them. It sets priority and practice volume; it does not predict when you will reach the target. The visuals beside it — target gap, graded bands over time, activity heatmap, memory ladder — are drawn only from graded evidence or your own event rows.

### Requirements and quick start

Use Node.js 22 and npm. Install dependencies from the repository root:

| Environment | Install command |
|---|---|
| Windows 11 x64 with x64 Node.js and the [Visual C++ v14 Redistributable (x64)](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist) | `npm ci --ignore-scripts` |
| Linux CI | `npm ci` |

On Windows x64 the locked npm package already includes the native SQLite binary. The install command skips lifecycle scripts for this invocation only, so npm does not try to rebuild it with MSVC. Keep optional dependencies enabled; the build uses platform packages from the lockfile.

Run these commands in order only in a **fresh checkout with no `data/app.db`**:

```bash
npm run db:push
npm run db:seed
```

Have an existing workspace? Skip schema push and seeding. For schema changes follow [Database migrations](./docs/migrations.md).

Start development with `npm run dev`. For production, run `npm run build` and then `npm start`; open `http://127.0.0.1:3000`.

The built-in Mock provider supports offline AI practice. For live grading, configure a directly reachable public OpenAI-compatible endpoint in **Settings → AI Provider**, or set `AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL` in `.env.local` (see [`.env.local.example`](./.env.local.example)). Use the final endpoint: redirects and private addresses are not supported. To add the full dictionary, put the ECDICT files `ecdict.csv` and `lemma.en.txt` in `data/`, then run `npm run db:dict` against the intended workspace; the importer writes to SQLite.

### A day looks like this

1. Open **Today** — the system names one focus and *why* (three concrete evidence points), plus what this session will change.
2. Run the mission: read/listen real Cambridge material → notice expressions in context → retrieve them closed-book → produce them in writing & speaking.
3. Mistakes land in **Your Recurring Mistakes** and return as parallel drills in new contexts.
4. End of day: the evidence funnel updates; trends shift; tomorrow's plan changes accordingly.

### Bring your own materials

Bring PDFs, Word documents, text, Markdown, subtitles, images or recordings into the Library. Imported text is deduplicated by a full-text fingerprint. Imported files and learning records are stored locally. If you enable live AI, AI features send the content needed for the task to your configured provider.

### The environments

| | |
| --- | --- |
| **External practice** | Real exams happen on external sites (IELTSCB for reading/full papers, your AI coach for speaking/listening); paste the report link back in and it becomes learning evidence |
| **Reading** | Guess-first word cards, 8-dimension sentence analysis, article-first workbench |
| **Listening** | Real Cambridge audio, segment-level control, connected-speech annotation, shadowing |
| **Writing** | Task → Plan → Write (instant local feedback + AI examiner) → Rewrite → Transfer |
| **Speaking** | Your external coach; the workspace stores what happened and feeds it back into the loop |
| **Review** | "Think first" — produce from memory, never flip flashcards |

### Corpus snapshot (v1-corpus-complete)

At that release: Listening **249 sections / 2267 questions** (Cambridge 5–20, transcript-verified) · Reading **234 exams / 3147 questions** · Writing **T1 315 + T2 259** · 37 bilingual model essays · 657 graded contents · 8413 vocabulary entries · 23 contrast grammar patterns. Your local corpus depends on which importers you ran. Third-party material is personal-use only.

### Everyday commands

| Command | What it does |
|---|---|
| `npm run dev` | dev server on 127.0.0.1:3000 |
| `npm run build && npm run start` | build and serve this checkout on 127.0.0.1:3000 |
| `scripts\start-windows.bat` | double-click launcher (Windows): serves the last build with this folder's `data\` on 127.0.0.1:3000 |
| `node scripts/with-test-db.mjs npm run verify:all` | full gate on an isolated database; use the wrapper, not the bare npm script |

### Under the hood

Next.js 16 (App Router, Server Actions) · TypeScript · Tailwind v4 · Drizzle + SQLite (local-first, WAL) · Zod-validated AI adapter (live provider with automatic Mock fallback; Mock is practice evidence only) · Web Speech + MediaRecorder · bilingual/immersion modes, dark mode.

### Development workflow

Read [AGENTS.md](./AGENTS.md) first. Enable the versioned pre-push hook in each clone with `git config core.hooksPath .githooks`. The hook runs the isolated gate and aborts on failure. Fix failing checks instead of bypassing the hook. [CI](./.github/workflows/ci.yml) also runs the isolated gate and then builds.

If an SSH push exits with 141 **after** the hook reports all green and the SSH connection was idle, check transport before changing the gate. The repository's existing keepalive workaround is `git config core.sshCommand "ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=20"`.

### Documentation

- [Database migrations](./docs/migrations.md) — workflow, rehearsal, rollback
- [Backup & restore](./docs/backup-restore.md)

---

<a id="中文"></a>
## 中文

### 问题所在

大多数雅思产品统计的是你**完成了什么**：做了多少题、学了多少课、"背"了多少词、连续打卡多少天。完成不等于能力——做完一千道题开口仍可能卡壳；"学过"的词一周后未必能产出。

本系统建立在对立的假设上：

> 见过 ≠ 学会。
> 能**提取、使用、迁移、留存**，才算学会。

### 一个闭环，而非一堆模块

每天运行同一个学习闭环——模块只是闭环经过的环境：

```
输入  →  提取        →  使用      →  留存
(学习)    (凭记忆回想)    (真实产出)    (长期保持)
```

**个人学习记忆**是核心差异。系统记录真实发生的学习行为，并由它决定接下来发生什么：

- *"discuss about"* 这个错误你犯了 7 次 → 它会不断以新语境回来，直到彻底消灭。
- *"play a crucial role"* 你成功提取过 → 它的复习排期与那些你磕绊过的表达完全不同。
- 阅读里读懂但从未产出过的表达 → 归类为**被动知识**，持续推向产出。
- 已经留存的表达会按排期回来做**延迟留存检查**。
- 每条推荐都给出理由：*"见过 5 次，成功提取 1 次，上次失败在 6 天前"*——绝不含糊地说"为你推荐"。

### 证据，而非分数

进度就是那条诚实的漏斗，数字只有在你凭记忆产出英语时才会前进：

**接触 → 理解 → 提取 → 使用 → 留存**

这一区分是本产品的核心思想——可在 **学习画像 → 显示数字** 查看当天的证据漏斗。每个分数也都带来源与信任级别（见 `src/lib/evidence.ts`）：

| 证据 | 能证明 | 不能证明 |
|---|---|---|
| 真实 AI 评分（写作/口语） | 能力维度、备考状态 | 官方考试成绩 |
| 确定性评分（检索、真题练习） | 练习水平 | 考场表现 |
| 行为事件（口语/写作中真实使用） | 行为发生过 | 任何分数 |
| 自报记录（外部练习） | 参与度 | 分数、状态门槛 |
| 离线回落（Mock AI） | 什么都不能——仅练习记录 | 一切能力相关的事 |

指标同样诚实：**迁移**只有在真实跨情境产出后才算"已验证"；**留存**只在跨真实间隔的检查成功后计入；**只有 Mock 数据的一天不会显示假雅思分数**——返回 null（证据不足），绝不编造数字。

进步页的**目标规划**（雅思）遵循同一条规则，以你在设置里定的目标分为锚点。每一科给出已测分数和距目标的差距（没有评分样本就不编数字），按优先级排序——有成绩但低于目标的排在最前——并把你每天的学习分钟数分配到各科。规划给出的是优先级和练习量，不预测你什么时候达到目标。旁边的图表（目标差距、评分趋势、活跃度热力图、记忆库阶梯）只由评分证据和你自己的学习事件绘制。

### 环境要求与快速开始

使用 Node.js 22 和 npm，在仓库根目录安装依赖：

| 运行环境 | 安装命令 |
|---|---|
| Windows 11 x64，使用 x64 版 Node.js 和 [Visual C++ v14 运行库（x64）](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist) | `npm ci --ignore-scripts` |
| Linux CI | `npm ci` |

Windows x64 所需的原生 SQLite 二进制已随锁定的 npm 包发布。该命令只在本次安装跳过生命周期脚本，避免 npm 调用 MSVC 重新编译。保留可选依赖，构建需要锁文件中的平台专用包。

仅当 **新检出的仓库还没有 `data/app.db`** 时依次运行：

```bash
npm run db:push
npm run db:seed
```

已有工作区就跳过 schema push 和种子导入；库结构有变化时按[数据库迁移](./docs/migrations.md)手册操作。

开发使用 `npm run dev`。运行生产版本时先执行 `npm run build`，再执行 `npm start`，打开 `http://127.0.0.1:3000`。

内置 Mock 支持离线 AI 练习。启用真实评分可在**设置 → AI Provider** 填入可直连的公网 OpenAI 兼容端点，或在 `.env.local` 设置 `AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL`（见 [`.env.local.example`](./.env.local.example)）。请填写最终地址，不支持重定向或私网地址。导入完整词典时，把 ECDICT 的 `ecdict.csv`、`lemma.en.txt` 放入 `data/`，再在目标工作区运行 `npm run db:dict`；导入器会写入 SQLite。

### 一天是这样的

1. 打开**今日**——系统给出唯一焦点及其*为什么*（三条具体证据），以及本次学习会改变什么。
2. 执行任务：阅读/听真实的剑桥材料 → 在语境中注意表达 → 闭卷提取 → 在写作与口语中产出。
3. 错误进入**反复错误库**，以新语境的平行练习回归。
4. 一天结束：证据漏斗更新、趋势移动、明日计划随之改变。

### 自带你的材料

可向内容库导入 PDF、Word、文本、Markdown、字幕、图片和录音。导入文本按全文指纹去重。导入文件和学习记录保存在本机；启用在线 AI 后，相关功能会把完成任务所需的内容发给你配置的服务商。

### 各环境

| | |
| --- | --- |
| **外部实战** | 真实模考发生在外部站点（IELTSCB 阅读/整卷、你的 AI 教练口语/听力）；把成绩报告链接贴回来，它就成为学习证据 |
| **阅读** | 先猜词卡、8 维句子分析、以文章为核心的工作台 |
| **听力** | 剑桥真题音频、逐段控制、连读标注、跟读 |
| **写作** | 审题 → 规划 → 写作（即时本地反馈 + AI 考官）→ 重写 → 迁移 |
| **口语** | 你的外部教练；工作台记录发生了什么并回馈进闭环 |
| **复习** | "先想后翻"——凭记忆产出，绝不翻卡片 |

### 语料快照（v1-corpus-complete）

该版本记录：听力 **249 节 / 2267 题**（剑桥 5–20，逐字稿校验）· 阅读 **234 套 / 3147 题** · 写作 **T1 315 + T2 259** · 37 篇双语范文 · 657 篇分级内容 · 8413 词条 · 23 组对比语法。本机语料取决于实际导入内容。第三方材料仅供个人使用。

### 日常命令

| 命令 | 作用 |
|---|---|
| `npm run dev` | 开发服务器 127.0.0.1:3000 |
| `npm run build && npm run start` | 构建并在 127.0.0.1:3000 启动当前工作区 |
| `scripts\start-windows.bat` | 双击启动器（Windows）：用本目录的 `data\` 在 127.0.0.1:3000 服务上一次构建 |
| `node scripts/with-test-db.mjs npm run verify:all` | 在隔离数据库运行完整门禁；不要裸跑 npm 脚本 |

### 技术内幕

Next.js 16（App Router、Server Actions）· TypeScript · Tailwind v4 · Drizzle + SQLite（本地优先、WAL）· Zod 校验的 AI 适配层（在线服务失败时自动回落到 Mock，Mock 只用于练习）· Web Speech + MediaRecorder · 中英双语/沉浸模式、深色模式。

### 开发工作流

开发先读 [AGENTS.md](./AGENTS.md)。每个克隆用 `git config core.hooksPath .githooks` 启用仓库的 pre-push 钩子。钩子运行隔离门禁，失败则中止推送；修复失败项，不跳过钩子。[CI](./.github/workflows/ci.yml) 也跑隔离门禁，之后执行构建。

如果 SSH 推送在钩子已报通过后以 141 退出，且期间连接长时间空闲，先排查传输。现有的 SSH 保活处理是 `git config core.sshCommand "ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=20"`。

### 文档

- [数据库迁移](./docs/migrations.md)——工作流、演练、回滚
- [备份与恢复](./docs/backup-restore.md)
