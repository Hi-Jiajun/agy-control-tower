# Control Tower for Google Antigravity

**[简体中文](README.md) | [English](README.en.md)**

[![CI](https://github.com/Hi-Jiajun/agy-control-tower/actions/workflows/ci.yml/badge.svg)](https://github.com/Hi-Jiajun/agy-control-tower/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-1.12.0-0ea5e9)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20.0.0-339933)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-8b5cf6)](plugin/plugin.json)

面向 **Google Antigravity** 的常驻任务总控（Chief-of-Staff）原生插件。它帮你在任意项目建立**一条干净清醒的主对话 + 右侧实时可视化控制面板**：主会话专心和你聊需求、拆方案、做验收，把耗时的读大代码、改多文件、跑编译测试统统交给后台（原生 `swarm` / `invoke_subagent` / `run_workflow`）并行完成，彻底解决长项目「越聊越笨、窗口乱飞、并发撞车」的问题。

---

## 它解决什么痛点？相比普通插件有什么不同？

在跨多天、多模块的真实开发项目里，直接用单窗口硬聊或手动开一堆窗口，通常会遇到这 5 个让人头疼的问题：

1. **主窗口越聊越健忘**：同一个对话既讨论架构，又塞进几千行报错日志和几十次改代码过程，上下文反复压缩后开始忘掉你前面交代的规矩。
2. **左侧聊天栏窗口爆炸**：每做一个子功能就新开一个聊天窗口，十几个窗口混在一起，根本分不清哪个跑完了、哪个卡住了。
3. **多任务互改同一文件或抢测试环境**：两个子代理同时改同一个目录互相覆盖，或者同时连同一台真机/测试端口导致崩溃。
4. **正在聊方案时被后台弹窗频繁打断**：你正和主模型深入推演方案，后台跑完一个小任务就突然插话打断思路。
5. **模型与思考档位一刀切**：简单查资料用了最慢的重型档位白白烧额度，复杂攻坚或 `Orchestrator` 规划与执行阶段却没法按场景单独调档。

### 相比常见规则包或状态监控插件的差异优势

| 对比维度 | 普通全局规则 / 提示词包 | 单纯的会话状态查看器 | **Control Tower 原生插件** |
| --- | --- | --- | --- |
| **平时聊普通小问题** | 常驻塞入长规则，拖慢所有普通对话 | 无调度能力 | **`components.rules === 0` 零全局污染**，未开启项目 100% 静默零开销 |
| **对代码仓库的侵入性** | 必须在仓库里放一堆配置文件 | 只读无法协作记账 | 支持**项目内保存**与**插件目录独立托管（零改仓库文件）**双模式一键切换 |
| **多任务并发防冲突** | 靠口头叮嘱，子任务经常误改状态表 | 只能看，拦不住越界修改 | **`PreToolUse` 钩子真拦截**非总控改台账 + 路线图目录冲突预警 + 单锁/多槽位设备锁 |
| **模型与思考强度控制** | 手写硬编码模型名 | 无配置能力 | **全站 14 处选择器均按模型精确匹配独立思考档位**，支持 **`Orchestrator` 规划+执行双阶段独立选档**与专属 **`/boost` 深度攻坚模型** |
| **Boost 深度攻坚闭环** | 手工新开窗口，结论和主线脱节；纯文本 `/boost` 假绿失效 | 仅看父会话，易误报卡死 | **双模式真实生效**（总控内 `[CT_BOOST_DISPATCH]` 无人值守直派 + 官方 `CreateConversation` 空白预建手选 `/` 芯片）+ 抗截断双态真源（`BOOST 已激活` vs `未激活(纯文本)`）+ 2 层管线透视防卡死误报 + **一键汇回总控** |
| **无额外 CLI 工具可用性** | 依赖外部脚本，缺命令即报错 | 仅限本地展示 | **零第三方 npm 依赖**；无可选 `agentapi` 时自动切换复制指令与回复首行标记自动入箱 |
| **问题排查与社区反馈** | 手工翻找日志，容易泄露本地路径 | 无统一诊断 | 内置中文运行日志中心 + **一键复制脱敏反馈诊断包**（自动抹除路径/IP/令牌） |

---

## 系统架构总览

```mermaid
flowchart TB
  User["开发者 (单一主线对话 & Aux Pane 看板)"]
  L0["L0 常驻主交流总控 (Neon XHigh 单模型稳态)"]
  Board["Aux Pane 实时看板 (SSE 推送 / 跨工作区概览 / 三层设置)"]
  Hooks["四事件生命周期 Hooks (SessionStart / PreInvocation / PreToolUse / Stop)"]
  Sentinel["零 Token 双擎哨兵 & Focus Gate 优先级信箱 (P0 / P1 / P2)"]
  Store["三层状态真源 (ROADMAP.md + roadmap.json + SESSION-REGISTRY.md)"]

  subgraph Surfaces["四执行面统一调度 (隐藏面优先, 零左侧栏污染)"]
    Swarm["原生 Swarm (Orchestrator Neon/Carbon + share/branch 隔离)"]
    Subagent["Subagent (research / self 轻量单路深潜)"]
    Workflow["Workflow (确定性多节点流水线)"]
    TopLevel["白名单顶层会话 (人工盯屏实操 / 跨天史诗槽位复用)"]
  end

  User <--> L0
  User <--> Board
  L0 --> Surfaces
  Board <--> Store
  Hooks <--> Store
  Surfaces --> Hooks
  Hooks --> Sentinel
  Sentinel --> Board
  Sentinel -. "空闲态汇总唤醒 / 聚焦态静默摘要" .-> L0
```

---

## 3 分钟快速开始

### 1. 环境要求
- **Google Antigravity**（IDE 客户端与官方 `agy` CLI）
- **Node.js `>= 20.0.0`**（纯零第三方 npm 依赖，克隆即装，无需 `npm install`；运行仓根无头浏览器 UI 冒烟门禁推荐 Node `>= 22`）
- 支持 **Linux / macOS / Windows**

### 2. 安装插件

```bash
git clone https://github.com/Hi-Jiajun/agy-control-tower.git
cd agy-control-tower

# 可选：使用官方严格模式校验纯净插件包
agy plugin validate --strict ./plugin

# 使用 Antigravity 官方 CLI 安装插件
agy plugin install ./plugin
```

> **提示**：若早期手动配置过旧版散装全局技能 `$HOME/.gemini/config/skills/control-tower`，安装前可先运行 `bash scripts/cleanup-legacy-skill.sh --status` 检查并清理，避免同名技能双重发现。

### 3. 在任意项目启动总控与看板

1. 在 Antigravity 右侧辅助面板（Aux Pane）打开 **Control Tower**，在首次引导页一键启用：
   - **保存在项目目录（推荐）**：创建 `.agents/SESSION-REGISTRY.md`，方便随代码仓沉淀归档；
   - **插件目录独立托管（不改仓库）**：将台账保存在 `<appData>/plugin_data/control-tower/`，不在业务 Git 仓库新增任何文件（纯软件项目可顺手取消勾选「独占设备/测试环境锁」）。
2. 点击引导页或台账页的「**复制总控开场词**」，新建一个主对话（默认推荐 **`Gemini 4 Neon / 超高 Extra High`**）粘贴发送，总控即会自动完成只读摸底并登记上岗。

---

## 右侧 Control Tower 实时面板导览

面板贴合 Google Antigravity 原生视觉与亮暗主题变量，采用双行紧凑磨砂顶栏、GPU 滑动指示条与 `stateSig` 静默轮询短路，在 `360px` 超窄侧栏到宽屏下均保持零横向溢出：

| 页签 | 核心视图与一键交互能力 |
| --- | --- |
| **总览** | **当前总控会话**（在线绿点、压缩进度、总控 Boost 激活态徽章、一键打开会话、一键发起 `/boost` 攻坚、自包含 `[CT_LEARN_REQUEST]` 总结经验、修改/接班、达提醒线一键新开接班会话）；**独占设备与环境锁**（空闲自动一行折叠，原生支持单锁与第 1 节 `### 1.x` 多槽位锁独立编辑/释放）；**后台提醒收件箱**（正在聊天时自动免打扰，一键汇总发给总控） |
| **子任务** | 一屏统览 **Swarm 协作组、后台子代理、自动化工作流与独立聊天窗口**，支持一键通知清理已完成 Swarm 成员、新建/登记独立会话（含 `/plan` / `/boost` / `/teamwork` / `/goal` 模式胶囊与**双模式斜杠通道**：`总控内执行` / `独立窗口空白预建`，未装 `agentapi` 或无 LS 自动降级复制）、**本项目 `/boost` 深度攻坚追踪（区分 `BOOST 已激活` 与 `未激活(纯文本)`）与成果一键汇回总控**及会话 ID 进度查询 |
| **路线图** | 大项目可选开启：在线编辑项目总目标（`ROADMAP.md`）与子任务依赖图（`roadmap.json`），实时标出可开工（`READY`）/ 等待前置（`BLOCKED`）状态、拦截循环依赖、提醒并行目录冲突、预览 `.agents/handoffs/` 交接单并一键交后台执行、发起 **`/boost` 深度攻坚**（总控内直派）或 **空白 `/boost` 窗**（手选芯片） |
| **待办** | 待办任务卡片列表，支持按直观任务类型（`只读速查 / 常规开发 / 疑难攻坚 / 集成验收`）管理与两步内联防误删确认 |
| **台账** | 置顶 6 套直白中文提示词模板一键复制，下方提供带 SHA-256 防覆盖保护的 `SESSION-REGISTRY.md` 在线编辑器（历史归档超过 50 条支持一键拆分至 `SESSION-ARCHIVE.md`） |
| **设置** | 分栏管理「**运行与日志 / 模型与规则 / 当前项目**」：全站 **14 处模型选择器**均配对按模型真实能力联动的**独立思考强度下拉框**（`Neon / Hydrogen` 四档 `Extra High / High / Medium / Low`，`Carbon / Claude 5.5` 三档 `High / Medium / Low`，`GPT-OSS 120B` 固定 `Medium`，自定义模型开放完整档位），选中 `Orchestrator` 自动展开**规划阶段 + 执行阶段**双模型与档位配置；默认开放兼容模式并内置**一键复制脱敏反馈诊断包** |

---

## 四步日常核心工作流

1. **只读冷启动入驻**：新开总控对话运行冷启动提示词 -> 总控盘点仓库规范与是否存在独占硬件/环境资源，登记自身 `conversationId` 并输出全景就位摘要。
2. **隐藏面优先任务拆解与并发派单**：直接告诉总控「帮我实现 `<某特性>` 并补齐回归测试」 -> 总控通过 `ask_question` 推荐最优隐藏执行面（如原生 `swarm` `workspace: "share"` + `Orchestrator (Neon Extra High)`），零左侧栏污染并发推进。
3. **零打扰后台巡检与路线图解锁**：你继续在前台与总控推演下一阶段架构，后台哨兵以 0 Token 静默吸收子任务进度；阶段收口或点击面板「投递总控」时集中验收，标记 `W1` 完成后自动解锁下游依赖分支 `W2`。
4. **经验沉淀与弹性接班**：阶段收口或纠偏时按 `autoLearnMode` 生成 `learning_proposal.md` 供审批落盘；当总控累计压缩达阈值（默认 `5` 次）时，一键拉起新总控无缝继承台账、锁状态与路线图北极星。

---

## 核心特性一览

- **隐藏执行面优先与四执行面统一导航**：80%+ 常规编码与验证优先走原生 `swarm`（支持 `workspace: "share" | "branch"` 工作树隔离与休眠唤醒）、`invoke_subagent` 与 `run_workflow`，彻底告别左侧会话栏爆炸；看板一屏聚合全部顶层与隐藏任务。
- **冷热解耦零 Token 哨兵与焦点防打扰门禁（Focus Gate）**：Sidecar 后台与 Hook 节流双引擎 0 Token 巡检报错、卡死（Stuck）与高压缩老化，分级沉淀至 `inbox.json`（`P0` 紧急阻塞 / `P1` 阶段收口 / `P2` 例行）；用户前台连续对话期间自动暂缓抢占式唤醒。
- **`PreToolUse` 全通道台账写保护与双证换届闭环**：同时拦截内置 `write_file` / `edit_file` 与 MCP 批量编辑工具（`apply_edits` / `call_mcp_tool`），防止并行 worker 误改台账；总控累计压缩达阈值（默认 `5` 次，可调可忽略）时支持看板一键生成预填交接卡并预授权新总控平滑接班。
- **三层混合路线图 DAG 与文件所有权冲突预警**：大型项目可一键开启 `L1 ROADMAP.md` + `L2 roadmap.json` + `L3 SESSION-REGISTRY.md`，自动计算就绪（`ready`）分支、拦截循环依赖与并行文件所有权（Ownership）重叠，并支持看板一键派单与 `[CT_REPORT:DONE]` 自动联动。
- **智能双触发 `/learn` 经验沉淀闭环**：专职会话严禁私改 `AGENTS.md` 或全局规则，仅在完工回执提炼可选经验候选；看板「总结经验」发送无需 UI 芯片即可 100% 生效的自包含 **`[CT_LEARN_REQUEST]`** 结构化复盘指令；总控在阶段收口或识别纠偏信号（带 15 分钟冷却防刷屏）时生成 `learning_proposal.md` 供用户审批。
- **公开 API 能力边界透明化与双模式 `/` 闭环**：在官方 `POST /product.v1.ConversationService/CreateConversation` 与 `agentapi` 创建的纯文本会话中，**常规内置工具、已启用 MCP 工具与显式 `read_file` 加载 `SKILL.md` 的插件技能 100% 正常可用**，但服务端不会将纯文本 `/boost`、`/plan`、`/teamwork`、`/goal`、`/learn` 解析为结构化 `/` 芯片。本插件仅使用官方公开接口，提供 **无人值守总控内直派**（`[CT_BOOST_DISPATCH]` + `invoke_subagent` 显式 `Model="inherit"`）与 **独立窗口空白预建**（省略 `prompt` + 复制纯净正文 + 弹窗引导输入 `/` 点选芯片）双模式，并通过 `transcript.jsonl` + 同目录 `transcript_full.jsonl` 有界回查抗截断拆分 `BOOST 已激活` 与 `未激活(纯文本)`，彻底消除假绿。
- **本地纵深安全防护**：Sidecar 仅监听 `127.0.0.1`，内置 `timingSafeEqual` 恒定时间鉴权、`Host` 防 DNS 重绑定校验、`Origin` 主机名精确解析与 `Sec-Fetch-Site: cross-site` 拦截；飞行日志自动脱敏三端个人路径、内网 IP 与敏感凭据。

---

## 全场景独立思考模式与默认推荐路由表

基于上万步真实会话遥测（上下文缓存命中率、切模型冷输入开销与编辑失配率），面板在**全局 6 大场景、当前项目覆盖与每次派发**处均提供**「纯净模型选择 + 按模型精确匹配的独立思考档位」**，选中 **`Orchestrator`** 时更可分别指定**规划阶段**与**执行阶段**的模型和思考档位：

| 场景 | 典型工作内容 | 内置默认组合 | CLI / Swarm 标识 | 为什么这样配 |
| --- | --- | --- | --- | --- |
| **总控会话** | 需求沟通、任务拆解、设备锁与台账维护、换届交接 | **`Gemini 4 Neon / 超高 Extra High`** | `gemini-4-neon-xhigh` | 短对话多轮互动不跨模型切层，缓存命中率最高、响应稳健 |
| **只读速查** | 代码搜索、阅读大日志、核对配置与整理归档 | **`Gemini 4 Hydrogen / 超高 Extra High`** | `gemini-4-hydrogen-xhigh` | 单层极速直出，省额度且准确率高（也可按需调为 `Medium / Low`） |
| **常规开发** | 功能实现、修 Bug、补单测、Swarm 主力编码成员 | **`Orchestrator`（规划 `Neon Extra High` -> 执行 `Hydrogen Extra High`）** | `gemini-pro-orchestrator-neon` | 先把修改路径与测试命令规划透彻，再交高速执行层一次落地 |
| **疑难攻坚** | 复杂崩溃定位、深层并发竞态、跨模块核心重构 | **`Gemini 4 Carbon / 高思考 High`**（或 `Orchestrator Carbon`） | `gemini-4-carbon-high` / `gemini-pro-orchestrator` | 旗舰 `Carbon` 深度推理兜底（无 `Carbon` 账号可一键改选 `Neon`） |
| **深度攻坚 (`/boost`)** | 反复卡壳的底层逆向、多轮独立证伪复核与极端难题 | **`Gemini 4 Neon / 超高 Extra High`** | `gemini-4-neon-xhigh` | 配合 Antigravity 原生 `/boost` 多阶段深挖与 2 层管线透视，结论可一键汇回总控 |
| **集成验收** | 多分支代码合流、全量回归门禁、发版前检查 | **`Orchestrator`（规划 `Neon Extra High` -> 执行 `Hydrogen Extra High`）** | `gemini-pro-orchestrator-neon` | 兼顾多模块合并复核深度与批量测试执行速度 |

---

## 仓库目录结构

```text
control-tower/
├── .github/                         # 多系统 GitHub Actions CI (Ubuntu/macOS/Windows) 与 Issue/PR 模板
├── AGENTS.md                        # 源码仓开发协作规范（不打入 ./plugin/ 安装包）
├── CHANGELOG.md                     # 版本演进记录（Keep a Changelog）
├── CONTRIBUTING.md                  # 开源贡献者开发与门禁指南
├── LICENSE                          # MIT 开源许可证
├── README.md / README.en.md         # 中英双语说明文档
├── SECURITY.md                      # 安全威胁模型与漏洞披露策略
├── docs/ARCHITECTURE-ROADMAP.md     # 架构不变量与演进蓝图
├── package.json                     # 仓根工程脚本清单（零第三方依赖）
├── plugin/                          # Antigravity 官方标准原生插件纯净包
│   ├── plugin.json                  # 插件清单与唯一 SemVer 版本真源
│   ├── hooks.json                   # 四事件钩子配置 -> node ./scripts/ct-hook.mjs
│   ├── README.md & LICENSE          # 随包说明与许可证
│   ├── assets/logo.svg              # 插件矢量图标
│   ├── lib/                         # 零依赖共享核心 (paths/logger/inbox/roadmap/registry/settings/transcript)
│   ├── scripts/ct-hook.mjs          # 四事件统一生命周期钩子入口
│   ├── sidecars/tower/              # Aux Pane 实时总控看板 (SSE 推送 / 经典单包兼容网关 / 模块化视图)
│   └── skills/control-tower/        # 总控核心规程、路由手册与标准文本模板
├── scripts/                         # 五环自演化研发与运维工具链
│   ├── ct-validate-offline.mjs      # 无 agy CLI 环境的离线插件包严格校验器
│   ├── ct-precommit-check.mjs       # 跨平台隐私脱敏、零间隔号与版本一致性门禁
│   ├── ct-ui-smoke.mjs              # 零依赖无头浏览器 CDP 36 项全功能与窄宽栏几何冒烟门禁
│   ├── ct-skill-eval.mjs            # 17 项黄金行为契约评测套件
│   ├── ct-replay.mjs                # 脱敏事故轨迹沙箱回放与冻结器
│   ├── ct-miner.mjs                 # 只读遥测与黑匣子聚类复盘工具
│   ├── ct-doctor.mjs                # 实装健康探针（版本、残留、宿主 Sidecar 进程与快照体检）
│   └── ct-release.mjs               # 发布前自动快照、旧驻留 Sidecar 自动优雅回收与一键秒回滚
└── tests/                           # 基于内置 node:test 的 32 项单测与 17 份脱敏事故回放库
```

---

## 升级、体检、快照回滚与卸载

```bash
# 查看当前本机实装健康状态（版本对齐、旧散装残留、24h 黑匣子与可回滚快照）
npm run doctor

# 自动备份旧版快照（保留最近 3 份）并安全实装当前源码版本
node scripts/ct-release.mjs install --confirm

# 查看历史快照并在需要时一键秒级回滚
npm run release:list
npm run release:rollback

# 使用官方 CLI 卸载插件
agy plugin uninstall control-tower
```

---

## 研发验证与开源贡献

欢迎提交 Issue 或 Pull Request！完整开发约束请参阅 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [SECURITY.md](SECURITY.md)。

```bash
# 启用跨平台本地 pre-commit 自动脱敏与包边界检查钩子
npm run setup-hooks

# 跨平台 CI 核心门禁（无需本机安装 agy CLI）
npm run ci

# 完整本地四维发布门禁（含无头 Chrome UI 冒烟与官方 agy strict 校验）
npm run gate
```

## 许可证

本项目基于 [MIT License](LICENSE) 开源。
