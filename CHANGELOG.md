# Changelog

All notable changes to `control-tower` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.12.0] - 2026-12-02

### Added
- **`/boost` 深度攻坚全链路集成（一键派发、独立模型、2 层嵌套管线透视防误报与外部成果汇回总控）**：
  - `plugin/lib/settings.mjs` 与看板「设置 -> 模型与规则 / 当前项目」新增独立 **`boostModel`（深度攻坚 `/boost`）** 模型与思考强度配置项（默认 `Gemini 4 Neon (XHigh)`，支持全局与单项目覆盖）；总览页、子任务页新增「发起 `/boost` 攻坚」与**执行模式快捷胶囊**（`常规 / /plan / /boost / /teamwork / /goal`），路线图节点新增 **`/boost` 深度攻坚**按钮与 `POST /api/roadmap/node/dispatch-boost` 接口，自动绑定目标工作区真实 `projectId` 并登记入账。
  - `plugin/lib/transcript.mjs` 与 `plugin/lib/inbox.mjs` 新增 `/boost` 与 `DeepInvestigator` 等 2 层有界嵌套流水线透视（`inspectBoostPipeline`）及 `effectiveLastUpdatedAt` 聚合：在「子任务」页直接展示 `L0 -> 纠偏复核` 嵌套阶段步数，同时彻底杜绝 `/boost` 深度长跑期间被哨兵误判为 `worker_stuck` 卡死或提前触发待归档提醒。
  - 新增 `plugin/sidecars/tower/routes/boost.mjs`（`GET /api/boost/discover`、`POST /api/boost/relay`）与「本项目 `/boost` 深度攻坚追踪」卡片：自动发现本项目近期 `/boost` 会话（含手动新开或 Fork 分叉窗口），支持一键提取核心结论并带焦点防打扰保护汇回现役总控（`[CT_REPORT:BOOST_SYNC]`）或纳入台账；同步升级 `SKILL.md`、`model-routing.md` 与 `templates.md` 新增 `/boost` 与纯后台双轮独立证伪复核模板。
- **一键脱敏诊断反馈包与结构化中文运行日志中心**：
  - `plugin/lib/logger.mjs` 新增 `FLIGHT_EVENT_LABELS` 中文事件字典与 `buildDiagnosticReport()`，Sidecar 新增 `GET /api/diagnostics/report` 接口；在看板「设置 -> 运行与日志」新增「复制反馈诊断包」与「导出日志」一键操作、模块与级别双维度筛选、详细参数折叠展示及「记录详细调试日志」开关，自动抹除个人路径、内网 IP、令牌与完整会话 UUID，可直接粘贴至社区论坛或 GitHub Issue 辅助排障。
- **多槽位独占设备/环境锁原生支持与无 `agentapi` 免 CLI 自动降级**：
  - `plugin/lib/registry.mjs` 与看板总览页原生解析第 1 节 `###` 多槽位租约数组（`leases[]`），支持分槽位独立展示、按指定槽位编辑/释放而不冲毁其他槽位定义；快照自动下发 `capabilities.agentapiAvailable`，在未安装可选 `agentapi` CLI 的环境中自动切换为一键复制完整开场指令模式。

### Changed
- **全站直白中文文案重构、按模型精确匹配独立思考档位与 `Orchestrator` 双阶段选档**：
  - 全面重写看板 6 大视图、首次引导页、按钮与空状态提示为直观易懂的日常中文，消除晦涩内部术语；首次初始化支持一键勾选是否启用独占设备锁。
  - 严格对齐 Antigravity 客户端模型与思考档位矩阵：单模型下拉框保持零括号纯净名称（`Orchestrator`、`Gemini 4 Neon`、`Gemini 4 Carbon`、`Gemini 4 Hydrogen`，兼容模式下自动开放 `Claude Opus 5.5`、`Claude Sonnet 5.5`、`GPT-OSS 120B`），全站 14 处选择器旁配对独立的思考强度下拉框并严格匹配各模型真实支持的档位（`Neon / Hydrogen` 为 `Extra High / High / Medium / Low` 四档，`Carbon / Claude 5.5` 为 `High / Medium / Low` 三档，`GPT-OSS 120B` 固定 `Medium`，自定义外部模型开放扩展档位）；选中 `Orchestrator` 时自动展开「规划模型 + 思考强度」与「执行模型 + 思考强度」双阶段独立配置面板。
  - 全面升级 `templates.md`、`model-routing.md`、`SKILL.md` 及内联派单提示词模板：统一换用直白易懂的中文表述，同步覆盖按场景独立思考档位、`Orchestrator` 规划+执行双阶段配置、多槽位设备锁与第 4 节归档滚动说明，并为所有子任务汇报补齐「无 `agentapi` 时首行输出 `[CT_REPORT:DONE/DECISION]` 免报错自动捕获入箱」的双轨闭环。

### Fixed
- **根治新开接班总控与派单会话落入 `control-tower/tower` 独立虚拟项目的问题**：
  - 查明 Antigravity 启动 Sidecar 时会注入指向 `control-tower/tower` 无目录虚拟项目的 `process.env.ANTIGRAVITY_PROJECT_ID`，旧版 `#resolveProjectId` 被其短路导致新会话脱离原工作区；现重构 `plugin/sidecars/tower/main.mjs` 与 `plugin/lib/paths.mjs` 的项目归属解析链，自动识别并剔除 Sidecar 虚拟项目 ID，严格按「目标工作区前任/现役总控元数据（含工作区 URI 核验防跨仓污染） -> Hook 实测记录的项目 ID -> `~/.gemini/config/projects/*.json` 单目录专属项目精确匹配」直接将新总控与子任务会话创建在对应项目分组内，并把接班会话标题优化为 `<项目名> 总控（第 N 任）`、自动补全交接单时间与待办快照。
- **项目切换下拉框纯净命名、临时子工作区过滤与打开下拉框防后台刷新打断**：
  - `plugin/sidecars/tower/ui-logic.mjs` 与 `app.js` 移除项目下拉框无条件追加的 `(父目录)` 冗余后缀（仅在确实存在同名项目时自动按 `父目录/项目名` 消歧），并将下拉列表按「已启用总控的项目 / 其他项目目录」分组展示；顶栏状态徽章统一改为直白的 `实时同步 / 自动同步` 与 `紧急 / 待办 / N 项目`，引导页路径自动折叠主目录为 `~/...`。
  - `plugin/lib/paths.mjs` 新增 `isEphemeralSubWorktreePath()`，在读取与记录最近项目时自动过滤主仓库下未初始化的 `workspaces/` 子目录及 Git `worktree` 临时目录，并修复 `app.js` 中 `shouldDeferSilentRefresh()` 选择器失效导致的下拉框展开期间被静默刷新打断的问题。
- **收件箱异常单键原地合并、Sidecar 日志缓存预热与同台账跨目录去重**：
  - `plugin/lib/inbox.mjs` 将 `worker_error` 与 `worker_stuck` 收敛为每会话唯一去重键原地更新，并自动消解已转入 `STANDBY`/`DONE` 的完工回执；Sidecar 启动时从 `state.json` 预热大日志缓存并对指向同一物理台账的父子工作区自动去重；`PreToolUse` 对预注册接班总控放行分步台账接管并优化高压缩提醒阶梯。
- **深度审查修复 `/boost` 闭环、诊断包脱敏排版与多场景边界缺陷**：
  - 修复 `POST /api/boost/relay` 焦点保护传参与判定失效（`evaluateFocusGate(inbox.focus)` + `gate.isForegroundBusy`）、直发失败返回 500 未捕获、直发成功后未自动标已读及非 `/boost` 英文标题误检；新增 `ct-hook.mjs` 对 `[CT_REPORT:BOOST_SYNC]` 的专属处理指引并补齐 `Stop` 钩子 `hintPath` 透传。
  - 修复 `POST /api/roadmap/node/dispatch-boost` 读取错误字段 `ownedPaths` 导致文件所有权丢失、关闭独占锁时仍写入 `纯离线无锁`，以及 `inbox/roadmap/main` 多个 `send-message` 路径未透传工作区 `projectId` 与 `cwd`、`#resolveProjectId` 串行探测超时过长、`#attachSnapshotSig` 漏哈希嵌套 `/boost` 步数与报错状态的问题。
  - 修复 `buildDiagnosticReport()` 误删 Markdown 空行破坏论坛 `<details>` 折叠排版与 JSON `detail` / `summary.recentErrors` 内完整 UUID 未脱敏问题，补齐请求头/Basic 认证/密钥前缀脱敏、`boostModel` 摘要及全量中文日志事件字典，并修复前端切换项目或重置工作区单字段覆盖后诊断缓存串台。
  - 修复 `GET /api/boost/discover` 用 HTTP/1.1 `fetch` 请求实机纯 `h2c`（明文 HTTP/2）Antigravity Language Server 导致 100% 3 秒超时并跨项目退回 `brain_fallback` 的缺陷（改用 `node:http2` 优先直连 `h2c` 并自动回落 HTTP/1.1、过滤子代理 `rootConversationId`、严禁回退虚拟 Sidecar `projectId` 且阻止总控自回流）；同步收紧 `transcript.mjs` `/boost` 命令锚定正则消除正文与 `[CT_REPORT:BOOST_SYNC]` 误标。
  - 修复前端 `loadBoostDiscovery` 在频繁刷新下的并发请求风暴与工作区切换后 `#boost-radar-list` 缓存失步空白问题、`/boost` 模式胶囊残留、离线开场指令替换错误锁占位符（补齐 `templates.md` 4.6 `/boost` 模板直填）、带 `/` 自定义模型名（如 `anthropic/claude-opus-4-6 (High)`）思考档位往返失配、精简中文台账标题写入报错与 `updateControllerSection` 历史模式下丢模型行、`#flushDeferredReceiptForWorkspace` 并发重发竞态、以及 `/_sidecar/send-message` 补齐工作区 `projectId` / `cwd` 透传。
- **彻底消除公开 API 纯文本斜杠命令「假绿静默失效」与长提示词截断误判（100% 官方公开接口）**：
  - 抽离官方 `ConversationService` 共享传输模块 `plugin/sidecars/tower/lib/ls-rpc.mjs`（严格限定 `/product.v1.ConversationService/*` 白名单、保留回环 `h2c` + HTTP/1.1 安全回退、Connect 错误码/消息解析、响应字节上限、超时不二次重试与 `localhost` 仅 `ECONNREFUSED` 回退 `[::1]`），同时支撑 `ListConversations` 与官方 `CreateConversation`。
  - 提供**双模式 100% 真实生效闭环**：`POST /api/dispatch/create` 与 `POST /api/roadmap/node/dispatch-boost` 支持 `controller_boost`（向现役总控投递 `[CT_BOOST_DISPATCH]`，显式透传 `projectId`/`cwd`，要求 `invoke_subagent` 显式传 `Model="inherit"` 防回落 `flash`，无人值守零人工点击）、`draft_window`（调用官方 `CreateConversation` 省略 `prompt` 创建空闲空白会话，返回不含伪斜杠前缀的纯净 `clipboardPrompt`，自动打开窗口、复制正文并弹出非阻塞引导弹窗提示输入 `/` 手选芯片；LS 不可用时优雅降级为复制纯净正文），`plain` 兼容路径携带非空 `slashPrefix` 时诚实返回 `slashChipActivated: false` 与说明文案；将总览与子任务页「总结经验」按钮由纯文本 `"/learn ..."` 改为无需 UI 芯片即可生效的自包含 `[CT_LEARN_REQUEST]` 结构化复盘指令。
  - **抗截断双态 Boost 真源拆分（`boostActivated` vs `boostIntended`）**：`plugin/lib/transcript.mjs`（`BOOST_DETECT_VERSION = 3`）区分强真源 `boostActivated`（`[Slash Command]` 展开标记或真实 Boost 子代理；当 `transcript.jsonl` 存在 `<truncated N bytes>` 且尚未命中时，对同目录 `transcript_full.jsonl` 执行有界流式字节核查，仅解析 `USER_INPUT` 行防误报与防大文件 OOM）与弱意图 `boostIntended`（纯文本 `/boost` 头部、标题或台账标注）；联动 `boost.mjs`、`main.mjs`、`ct-hook.mjs`、`ui-logic.mjs`、`views/sessions.mjs` 与 `views/overview.mjs`，已激活显示 `BOOST 已激活` 与 2 层嵌套流水线，未激活显式标琥珀色 `未激活(纯文本)` 并保留在雷达中引导补点激活，绝不假绿。
  - 将 `'/api/boost/discover'` 加入 `main.mjs` 的 `RPC_API_ROUTES`，消除冷缓存约 1.5s Language Server 查询误记 `slow_api` 警告日志的噪音；同步更新 `SKILL.md`、`model-routing.md`、`templates.md`、`README.md`、`README.en.md` 与 `plugin/README.md`，透明说明常规工具/MCP/`read_file` 加载 `SKILL.md` 100% 可用而 `/` 芯片需在界面点选。

## [1.11.0] - 2026-12-01

### Added
- **长周期大台账第 4 节归档冷热滚动与快照按需瘦身**：
  - `plugin/lib/registry.mjs` 新增 `rolloverArchivedSessions()` 与 `normalizeStatusHead()`，并在 Sidecar 新增 `POST /api/registry/rollover-archive` 与 `GET /api/registry/raw`：当第 4 节归档超过 50 条时，支持在看板「执行面 -> 近期已归档里程碑」或「台账」页一键将旧归档无损迁入同目录（或 `plugin_data` 托管目录）`SESSION-ARCHIVE.md`，同时将单台账保存上限提升至 `2MB`。
  - `GET /api/snapshot` 默认仅内联最近 30 条归档索引（附 `archivedTotal` 总数），对超过 `128KB` 的大体积 `SESSION-REGISTRY.md` 自动省略内联 `content` 并改为切入「台账」编辑器时按需拉取，消除百 KB 级长周期项目快照的重复序列化开销。
- **高压缩总控阶梯式换届提醒与 `research/` 路线图发现**：
  - `plugin/scripts/ct-hook.mjs` 将现役总控压缩阈值提醒升级为按 `1x / 2x / 3x` 阈值整数倍触发的阶梯单次提醒（中间步静默不刷屏，点击忽略后永久静默）；`plugin/lib/roadmap.mjs` 扩展自动发现 `research/ROADMAP.md` 与 `research/roadmap.json`，并对仅有 L1 的半初始化状态给出明确徽章提示。

### Fixed
- **根治哨兵收件箱 `worker_compaction` 同会话重复刷屏与结项不自愈**：
  - `plugin/lib/inbox.mjs` 将专职会话压缩提醒去重键收敛为按会话唯一（`sentinel:comp:<shortId>`），原地更新最新压缩次数；并在子会话结项、移出活跃表或完成超过静默期后自动将未读 `worker_compaction` 与已归档阶段回执消解为已读。
- **修复 `"UNLOCKED"` 空闲锁误判、带括号备注的总控模型提取与重启悬挂 `inFlight` 锁自愈**：
  - `plugin/sidecars/tower/ui-logic.mjs` 扩充 `isLeaseIdle()` 识别 `UNLOCKED` / `FREE` / `未锁定` / `已释放`，增强 `canonicalizePresetModel()` 自动从附带中文括号备注的第 2 节 `常驻模型配置` 中提取合法预设模型；`evaluateFocusGate()` 在宿主重启中断回合且总控日志静止超过 90 秒后自动释放悬挂的 `inFlight` 锁。
- **抑制 `state.json` 膨胀并钉住现役总控大体积日志缓存**：
  - `plugin/lib/transcript.mjs` 分离 `controllers` / `workers` / `transcriptCache` 容量上限并清理过期 `pendingSilentDone` 标记，在 `transcriptCache` 淘汰时优先钉住活跃总控与 `>= 2MB` 大日志偏移，避免被大量短期子代理挤出引发慢钩子。

## [1.10.0] - 2026-11-28

### Security
- **Sidecar 本地跨站与防 DNS 重绑定纵深加固**：
  - `plugin/sidecars/tower/main.mjs` 将 `#validOrigin` 从前缀匹配升级为 `new URL(origin)` 精确环回主机名比对，彻底阻断 `http://127.0.0.1.evil.example`、`http://localhost.evil.example` 等子域前缀伪造与未授权跨站沙箱 `Origin: null`。
  - 新增 `#validHost` 环回主机名校验阻断 DNS Rebinding 攻击，在 `/api/*` 与 `/_sidecar/*` 全量拦截 `Sec-Fetch-Site: cross-site`，对非空 `POST` 请求强制校验 `Content-Type: application/json`（`415` 阻断跨端口 `no-cors` 简单请求），并为所有静态资源与 JSON 响应附加 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer` 与 `Cross-Origin-Resource-Policy: same-origin` 安全头。
  - `plugin/scripts/ct-hook.mjs` 加固 `PreToolUse` 台账候选全集合写保护，阻断在托管或自定义台账工作区通过新建高优先级 `.agents/SESSION-REGISTRY.md` 实施遮蔽夺权；`plugin/lib/logger.mjs` 与 `scripts/ct-precommit-check.mjs` 补齐 Windows 个人目录与 UTF-16 文本脱敏扫描。

### Added
- **开源社区治理、中英双语文档与三端 GitHub Actions CI**：
  - 新增英文完整文档 `README.en.md`、开源贡献指南 `CONTRIBUTING.md`、安全威胁模型与私密披露说明 `SECURITY.md`、GitHub Issue/PR 模板及三操作系统（Ubuntu / macOS / Windows）GitHub Actions 流水线 `.github/workflows/ci.yml`（含 Ubuntu 无头 Chrome CDP 真浏览器 UI 冒烟）。
  - 新增零依赖离线插件包严格校验器 `scripts/ct-validate-offline.mjs`（`npm run validate:offline`）与跨平台合规检查入口 `scripts/ct-precommit-check.mjs`（`npm run hygiene` / `npm run ci`），使无 `agy` CLI 的公共 CI 与外部贡献者环境也能 100% 校验插件清单、钩子、看板与纯净包边界。

### Changed
- **看板 UI 与信息架构全面升级为 Google Antigravity 原生风格**：
  - `plugin/sidecars/tower/*` 与 `plugin/assets/logo.svg` 对齐官方内置 Aux Pane 交互与视觉规范：采用双行紧凑粘性顶栏（高度 `<= 88px`）、`项目名 (父目录)` 精简工作区切换器、单行 6 标签页配实时数字角标、启动骨架屏与未绑定工作区引导卡、双模式台账初始化选择卡（`.agents/` 标准 vs `@plugin_data/` 零侵入托管）。
  - 全面引入静默降噪与渐进式披露：总览页将现役总控卡置顶，在单锁 `IDLE` 与 `0` 未读时自动收敛占位键值网格与冗余主按钮；执行面、队列、台账与设置页对归档历史、新增表单、高级阈值与文档覆写采用 `<details>` 按需展开，并免疫宿主 `preload.js` 内联背景样式覆盖。
  - 重构全站 13 处模型选择器为原生分组 `<select>` + 自定义模型输入联动（彻底解决宿主 WebView 下 `<datalist>` 无法弹出与预填值过滤锁死问题），动态同步 `customAllowedModels` 白名单，并在 `/api/settings/{global,workspace}` 与 `/api/controller/update` 补齐模型合规校验；同时补齐跨源 iframe 同步手势剪贴板兜底、直派与接班 `projectId` 自动反查、静默 SSE 刷新防冲毁二次确认及新台账 `<T1>` 占位过滤。
  - **质感微动效与前后端渲染性能深度优化**：新增 GPU `translate3d` 滑动底栏标签指示条与三段式设置滑块、磨砂半透吸顶阴影、暗色卡片 `1px` 高光微浮雕、刷新旋钮微反馈与折叠/面板入场缓动（严格兼容 `减弱动效` 与 `prefers-reduced-motion`）；后端消除跨工作区概览重复文件 I/O 并引入 `stateSig`/`sinceSig` 零载荷静默轮询短路，前端引入仅渲染当前活跃标签页（`dirtyTabs` 按需刷新）、`setHtmlIfChanged` DOM 签名记忆化与 `content-visibility: auto` 布局隔离。
  - `scripts/ct-ui-smoke.mjs` 与 `tests/ui-logic.test.mjs` 升级为覆盖全部 6 大标签页、13 处模型选择、滑动指示条、DOM 零重绘记忆化、RPC 派单/巡检/投递及 `360px` / `390px` / `960px` 亮暗主题的 36 项全功能真浏览器回归门禁；`scripts/ct-doctor.mjs` 与 `ct-release.mjs` 同步支持识别并在实装时自动回收旧驻留 Sidecar 进程。
- **全平台（Linux / macOS / Windows）运行态与工具链兼容增强**：
  - `plugin/lib/paths.mjs`、`plugin/lib/registry.mjs`、`plugin/lib/roadmap.mjs`、`plugin/lib/transcript.mjs`、`plugin/scripts/ct-hook.mjs`、`plugin/sidecars/tower/lib/{agentapi,sse-hub,bundle}.mjs`、`scripts/ct-{doctor,release,miner,ui-smoke}.mjs` 与 `.gitattributes` 全面打通跨平台细节：修复 Windows CRLF 模板提取、macOS `/private/var` 软链哈希对齐、桌面图标启动宿主下 `<appDataDir>/bin/agentapi` 自动寻址、`SseHub` 新建子目录动态补挂与 LRU 回收、`PreInvocation` 哨兵引用级增量缓存、`hasOutboundAgentApiReport` 报错过滤、`<SYSTEM_MESSAGE>` 焦点隔离以及路线图/队列重命名防覆盖保护。
  - 重构升级中文主页 `README.md`（新增 Mermaid 系统架构图、3 分钟快速开始、零侵入 `PLUGIN_DATA` 托管指引与实证路由表），并同步更新 `plugin/README.md` 与 `docs/ARCHITECTURE-ROADMAP.md`。

## [1.9.1] - 2026-11-27

### Changed
- **基于 45 小时实测遥测回调 `L0` 常驻主总控默认模型为纯单模型 `Gemini 4 Neon (XHigh)`，保留 `Swarm` 与 `L2` / `L4` 为 `Orchestrator (Neon Extra High)`**：
  - `plugin/lib/settings.mjs` 将 `DEFAULT_GLOBAL_SETTINGS.l0ControllerModel` 调整为 `'Gemini 4 Neon (XHigh)'`（`gemini-4-neon-xhigh`），消除短对话多轮互动中的双层模型切层冷输入损耗与 `[plan review]` 往返；`L1` 轻扫与含写盘 `self` 的 `run_workflow` 保持单模型。
  - 保留原生 `Swarm` 编码/验证 worker 及 `L2` 常规开发、`L4` 集成发布为 `Orchestrator (Neon Extra High)`（`gemini-pro-orchestrator-neon`），`L3` 跨层疑难攻坚保持 `Orchestrator (Carbon)`（`gemini-pro-orchestrator`）。
  - 同步更新 `plugin/skills/control-tower/SKILL.md`、`references/model-routing.md`、`references/templates.md`、看板总控默认回退项（`index.html`、`views/overview.mjs`、`views/settings.mjs`）、`tests/settings.test.mjs` 与 `scripts/ct-skill-eval.mjs` 契约校验。

## [1.9.0] - 2026-11-27

### Added
- **`agy-fast` MCP `apply_edits` / `call_mcp_tool` 台账写保护与条件式 Swarm `--cli` 速查**：
  - 合流并完善 `plugin/hooks.json` 与 `plugin/scripts/ct-hook.mjs`：`PreToolUse` 钩子扩展匹配 `call_mcp_tool`、`mcp_.*apply_edits` 与 `apply_edits`，自动解包 JSON 字符串参数、多文件批量改动及子目录跨仓目标，彻底堵住专职会话通过 MCP 工具绕过 `SESSION-REGISTRY.md` 写保护的漏洞（含伪造换届卡防线）。
  - 更新 `plugin/skills/control-tower/SKILL.md` 与 `references/templates.md` 新增第 4.5 节：当且仅当本机存在 `$HOME/.gemini/config/plugins/agy-fast/dist/mcp-server.mjs` 时，为原生 `swarm` 编码/验证 worker 条件附带 3 行 `--cli` 速查指令，保持零强依赖。
- **扩展质量门禁与事故回放**：新增 L2 回放夹具 `INC-016`（双层 `Orchestrator` 压缩去重 + `/learn` 里程碑 15 分钟节流与显式候选放行）及对应的单元测试回归。

### Fixed
- **根治双层 `Orchestrator` 上下文压缩双计与换届提醒刷屏**：
  - `plugin/lib/transcript.mjs` 在 `CHECKPOINT` / `token_drop` 记入压缩时同步清空跨模型残留高水位 `prevUsedByModel`，避免切层执行模型时因旧水位引发二次误判（例如 4 次压缩误算为 8 次）；增量缓存新增 `accVersion: 2`，自动重算并修正历史虚高计数。
  - `plugin/scripts/ct-hook.mjs` 收敛总控换届提醒频率，每个现役总控会话越过阈值后仅触发一次 `handover_warned` 与换届提示，后续仅由看板角标静默提示。
- **智能收敛 `/learn` 里程碑检查点频次并补全黑匣子审计**：
  - `[CT_REPORT:DONE]` / `[CT_AUTO_RECEIPT]` 若携带非空 `【可沉淀经验候选】` 则立即放行检查点，否则按 15 分钟冷却静默节流（`LEARN_MILESTONE_THROTTLE_MS`），同步写入 `learn_checkpoint_injected` 黑匣子事件。
- **修复 `ct-miner.mjs` 参数解析与新版 `Orchestrator` 四分类口径**：
  - `scripts/ct-miner.mjs` `parseArgs` 同步支持 `--days 3` 空格写法与 `--days=3` 等号写法，并将无切层步的新版 `Orchestrator` 单独拆分为「新版 Orchestrator (纯规划/直答)」桶，不再混入「旧版 Orchestrator」。
- **大模型日志与跨工作区概览慢调用优化**：
  - `plugin/sidecars/tower/main.mjs` 为 `buildMultiWorkspaceOverview` 接入 5 秒短 TTL 缓存（写操作与 SSE 变更即刻失效）；`inspectTranscript` 增量续扫优先只校验 512 字节头哈希，命中缓存后跳过 32KB 头部重读解析。

## [1.8.1] - 2026-11-26

### Fixed
- **Antigravity 2.35.1 鉴权网关下看板零响应彻底兼容加固（经典单脚本内联打包 + 零缓存 + 启动守卫）**：
  - 新增零依赖内存经典脚本打包器 `plugin/sidecars/tower/lib/bundle.mjs`：继续保留 `ui-logic.mjs`、`views/*.mjs` 与 `app.js` 磁盘模块化单一真源，在 `plugin/sidecars/tower/main.mjs` 服务端按需编译并缓存经典 IIFE 包 `/app.bundle.js`；`index.html` 改为通过经典 `<script src="/boot-guard.js">` 与 `<script src="/app.bundle.js">` 加载，彻底规避宿主 `gateway.go` 对 `<script type="module">`（CORS 模式与子目录 `.mjs` 依赖图）的拦截。
  - 新增外部经典启动守卫 `plugin/sidecars/tower/boot-guard.js` 与 `#boot-fallback` 异常横幅（无内联脚本，兼容严格 CSP），在 4 秒未完成初始化或捕捉启动期异常时给出清晰诊断提示；`app.js` 同步为 `connectSseStream` 增加连续 3 次握手失败静默降级为自适应轮询的护栏。
  - 所有静态资源（`/`、`/index.html`、`/preload.js`、`/styles.css`、`/boot-guard.js`、`/app.bundle.js`）均附加 `Cache-Control: no-store, no-cache, must-revalidate`、`?v=` 内容/时间戳防缓存戳以及 `HEAD` 请求支持，并扩展 `#validOrigin` 本地环回白名单。
  - 补充 L1（`tests/sidecar.test.mjs`）与 L3（`scripts/ct-ui-smoke.mjs`）回归门禁：校验零 `type="module"` 标签、零 `.mjs` / `/views/` 网络请求与 `vm.Script` 经典脚本解析通过。

## [1.8.0] - 2026-11-25

### Added
- **全最高思考档位 + 新版 `Orchestrator` 舒适区主力路由与 `Swarm` 显式配模**：
  - `plugin/lib/settings.mjs`、`plugin/skills/control-tower/references/model-routing.md` 与 `SKILL.md` 将全模型思考默认拉至各自最高档（`Carbon High`、`Neon XHigh`、`Hydrogen XHigh`），并把新版可自定义 `Orchestrator` 设为 `L0` 总控 / `L2` 常规开发 / `L4` 集成发布（`Orchestrator (Neon Extra High)` -> `gemini-pro-orchestrator-neon`）与 `L3` 疑难攻坚（`Orchestrator (Carbon)` -> `gemini-pro-orchestrator`）首选；`L1` 纯只读扫描与归档使用单模型 `Gemini 4 Hydrogen (XHigh)`。
  - 原生 `swarm` 派单规范明确要求调用 `swarm{action:"add"}` 时必须显式传入 `model` 参数按舒适区分配；`validateDispatchModel` 同步兼容宿主 `gemini-4-hydrogen-tiered-*` 标识。
- **`ct-miner` 新版 `Orchestrator` vs 纯单模型横向实测对比**：
  - `scripts/ct-miner.mjs` 新增对含 `exit_plan_mode` 切层的新版自定义 `Orchestrator` 会话归类统计，在复盘报告输出「新版 Orchestrator vs 纯单模型实测对比」表，直观对比切层次数、平均缓存命中、冷输入与 `edit_file` 失配率。
- **智能双触发 `/learn` 自动学习闭环（`autoLearnMode` + 看板一键发送 `/learn`）**：
  - 新增三层配置 `autoLearnMode`（默认 `smart_proposal`，支持 `milestone_only` 与 `off`）；`SessionStart` 与派单/路线图模板禁止专职会话私改规则或技能，仅允许在 `[CT_REPORT:DONE]` 末尾附 1~3 行可选经验候选。
  - `PreInvocation` 实现双触发检查点：在 `[CT_REPORT:DONE]` / `[CT_AUTO_RECEIPT]` / 换届提醒时注入 `[control-tower 自学习检查点]`，并在 `smart_proposal` 模式下捕捉明确纠偏信号（15 分钟节流）注入 `[control-tower 纠偏自学习提醒]`，严格镜像原生 `/learn` 生成 `learning_proposal.md` 经审批后再落盘（优先当前工作区）。
  - Aux Pane 看板总控卡与活跃会话卡新增一键「发送 `/learn`」按钮，设置中心接入全局与单工作区 `autoLearnMode` 覆写。
- **扩展 L2 / L4 质量门禁**：新增 L2 回放样本 `INC-015`（双触发 `/learn` 与节流）及 L4 契约评测 `EVAL-17`（全最高思考路由、`Swarm` 显式配模与 `/learn` 审批边界）。

## [1.7.1] - 2026-11-24

### Fixed
- **完工回执纯零 Token 双轨投递（消除 `stop_agentapi_failed`）**：
  - 针对 Antigravity `hooks.json` 子进程不注入 `ANTIGRAVITY_LS_ADDRESS` 的宿主契约，升级 `plugin/scripts/ct-hook.mjs`：无 `LS_ADDRESS` 时不再盲调 `agentapi`，改为零报错落盘 `inbox.json` 的 `deferredReceipt` 与阶段回执项（`stop_receipt_queued_inbox`）。
  - 看板在线时由 `plugin/sidecars/tower/main.mjs` 结合 `SseHub` `fs.watch` 实时感知与后台哨兵，在主总控空闲期自动代发唤醒总控；看板未开时由主总控下次 `PreInvocation` 在清零焦点状态前自动捕获并注入 `[control-tower 待收阶段回执]`，固化为 L2 回放样本 `INC-013`。
- **哨兵信箱 `P0` 严格终态判据、自愈消解与 `version=2` 迁移**：
  - 修复 `plugin/lib/transcript.mjs` 末尾 `64KB` 扫描循环在后续无错步骤未清零历史 `lastError` 的缺陷；`plugin/lib/inbox.mjs` 排除原生 Swarm 中的主总控 `coordinator` 自身，仅当子会话尾步真正停在未恢复异常终态时才触发 `P0`，并在会话继续推进、完工、归档或销毁后自动将旧告警消解为已读（固化为 L2 回放样本 `INC-014`）。
  - `inbox.json` 升级至 `version: 2` 并持久化 `workspace` 真实路径，首次读取自动无感清洗旧版遗留的假阳性 `P0` 并清空旧版 `state.pendingAttention` 残留。
- **跨工作区双端自动纳管与慢钩子 I/O 剪枝**：
  - `plugin/lib/paths.mjs` 新增 `loadKnownWorkspaces()` 与 `recordKnownWorkspace()`（支持有界父级目录哈希回填已有总控仓），Hook 与 Sidecar 双端自动登记，且 `routes/workspaces.mjs` 全局抽屉默认仅聚焦「有总控台账的工作区 + 当前打开仓」。
  - `inspectNativeSwarm()` 在磁盘读取前直接跳过已 `killed` 成员并短期缓存单回合 `brain` 目录项列表；在看板与路线图派单锚点补入跨回合 `edit_file` 先 `read_file` 对齐缩进及连续 2 次失配止损提醒。

## [1.7.0] - 2026-11-24

### Added
- **零依赖 `fs.watch` + `/api/events` SSE 实时推送引擎**：
  - 新增 `plugin/sidecars/tower/lib/sse-hub.mjs`：基于 Node 原生 `fs.watch` 与 HTTP `text/event-stream` 实现 `120ms` 去抖实时推送，监听 `dataDir`、工作区信箱/路线图目录及 `.agents/` 台账变更（自动忽略 `.tmp.*` / `.tmp-*` / `*.lock` 临时锁文件，零订阅客户端时自动释放文件句柄，`close()` 时瞬时销毁全部连接与心跳）。
  - Sidecar 写操作与后台哨兵发现新告警后即时广播 `workspace_changed`；前端接入 `EventSource`（顶栏展示 `SSE 实时` 绿点），在 SSE 在线时将安全兜底轮询自动降频至 `24s+`，断线时无缝回退自适应轮询。
- **WebView 原生内联二次确认微交互（零 `window.confirm`）**：
  - 在 `plugin/sidecars/tower/ui-logic.mjs` 与 `app.js` 新增纯状态机 `nextInlineConfirmState()` 与 `confirmInline()`：破坏性删除与重置操作（路线图删除分支、队列删除任务、三层设置恢复默认、文档覆盖恢复内置、清空诊断日志）首次点击变更为 `确认删除?` / `确认重置?` / `确认清空?` 高亮确认态（3 秒超时自动恢复，二次点击才提交），且确认窗口期内自动暂停后台刷新防止按钮重绘丢失。
- **跨工作区全局概览抽屉与顶栏 `P0/P1` 汇总角标**：
  - 新增 `plugin/sidecars/tower/routes/workspaces.mjs`（`GET /api/workspaces/overview` 与 `snapshot.multiWorkspace`）：零写入聚合当前与最近全部工作区的现役主总控、独占锁状态、活跃专职会话数、路线图完成度及未读 `P0/P1` 告警数。
  - 看板顶栏工作区选择栏新增 `#global-ws-btn` 全局角标按钮与可折叠 `#global-ws-drawer` 跨仓卡片列表，支持异常工作区置顶排序与一键跨工作区秒切。

## [1.6.1] - 2026-11-24

### Fixed
- **核心库与四事件钩子并发安全加固（Carbon 深度审查）**：
  - **多级父目录软链防逃逸与有界读取**：升级 `plugin/lib/paths.mjs` 的 `assertSafeTargetWithinRoot` 向上回溯校验最近存在祖先目录的 `realpathSync`，接入 `roadmap.mjs` 工作区路径与 `inspectNodeHandoff`（限定 `.md` 后缀与 `4KB` 有界读取），阻断父目录软链跨工作区读/写逃逸。
  - **零依赖跨进程文件锁与两段式 `Stop` 状态同步**：新增 `withFileLockSync` 与 `updatePluginState` 保护 `state.json`、`inbox.json`、`roadmap.json` 并发读写，根治多专职会话同时停机覆写 `pendingSilentDone` 导致阶段回执漏报的竞态，并支持 8 位短前缀匹配与焦点忙碌期延迟回执持久化补投。
  - **双证换届与多工作区写保护收紧**：`PreToolUse` 遍历全部挂载工作区匹配台账路径，递归提取编辑参数并校验第 2 节 `当前现役总控会话` 确实更新为自身 ID，剥离 `<SYSTEM_MESSAGE>` 头部并排除隐藏面 Swarm/子代理成员后核验交接卡，同时为 `pendingSuccessors` 提供 60 秒多步编辑幂等宽限期。
  - **纯 `Buffer` 字节换行增量扫描与超 64KB 尾行遥测回退**：重写 `transcript.mjs` 分片扫描器避免跨块截断 UTF-8 多字节字符导致偏移漂移或无换行尾行双倍计次；在尾行超 64KB 时自动回退增量累加器最新模型/状态，修复并行多 `invoke_subagent` 认领丢失与 `hasOutboundAgentApiReport` 正文假阳性。
  - **健康空信箱节流落盘**：修复 `evaluateSentinelSweep` 在已存在空 `inbox.json` 时未持久化 `lastSweepAt` 导致每轮重复扫描的问题。
- **Sidecar 看板前后端安全与状态一致性加固**：
  - **后端安全与并发**：顶层 HTTP 回调包裹畸形 URL 防崩溃容错；Token 鉴权升级为恒定时间 `timingSafeEqual` 并增加 `POST` Origin 同源保护；剥离 `GET /api/snapshot` 隐式挂载定时器副作用与 `GET` 慢日志建目录副作用；新增工作区异步互斥锁与持独占锁直派第 1 节原子授锁；路线图 `dispatch-hidden` 增加 `blocked`/`done` 依赖门禁与模型合规校验；`agentapi` 缓存按 `projectId` 隔离并支持并发合并、写后失效与 `SIGKILL` 超时升级。
  - **前端防覆盖与无障碍**：将 `#conflict-banner` 提升至全局顶栏，独立维护 `rawBaseHash` 与 L1/L2 乐观锁哈希；修复路线图编辑丢失隐藏字段、重命名迁移下游依赖及「编辑 -> 新增」残留 `originalId` 误删节点；为设置页、文档编辑器、租约与总控表单增加脏状态防轮询覆盖、请求序号防旧响应回退、耗时按钮防连点锁、窄栏单列自适应与 `.switch` 键盘焦点样式。
- **技能规程对齐与五环工具链加固**：
  - 在 `SKILL.md` 与 `templates.md` 补齐 `[CT_ROADMAP_DISPATCH]`、`[CT_SWARM_CLEANUP]`、`[CT_INBOX_DELIVER]` 处置规范、`slot_reuse` 操作契约、双证换届保留前任 ID 要求及 `[CT_REPORT:DONE] [<节点ID>]` 汇报格式。
  - `pre-commit` 升级为优先校验 Git 暂存区索引（覆盖 RFC1918 全网段与双间隔号）；`ct-release.mjs` 快照改为 `.tmp-*` 原子暂存转正并过滤残损目录；`ct-doctor.mjs` 支持识别升级前旧版 Sidecar 进程并同步 `--config-dir` 子进程环境；`ct-miner.mjs` 改为真有界 `8MB` 尾切片读取；新增 `EVAL-16` 端到端换届交接卡契约评测。

## [1.6.0] - 2026-11-24

### Fixed
- **总控换届双证放行与静默版本戳**：修复现役总控合法换届交接时新总控首次更新 `SESSION-REGISTRY.md` 被 `PreToolUse` 误拦截及 2 秒后收到虚假 `[control-tower 版本同步]` 提醒的问题。`ct-hook.mjs` 引入双证校验（看板一键换届预登记 `pendingSuccessors` 或首轮提示含换届交接卡与卸任总控 ID，且写入内容须含自身 ID，绝不放行已入账专职会话），换届接班或冷启动登记成功时自动静默写入 `lastSyncedVersion` 并清理卸任总控遗留项。
- **提醒单真源收敛、双擎零 Token 哨兵与焦点锁无条件释放**：
  - 看板顶部横幅统一收敛至 `inbox.json` 单真源，自动裁剪已卸任总控的换届/决策僵尸条目及超期已读或低优项，彻底消除跨天僵尸横幅。
  - 修复总控 `Stop` 因非 `NO_TOOL_CALL` 或 `fullyIdle: false` 跳过而导致 `focusModeInFlight` 长期卡死 `true` 的缺陷（改为总控任意 `Stop` 无条件释放 `inFlight` 且 `inbox.mjs` 将过期兜底窗收紧至 5 分钟）；同时补齐 Sidecar `GET /api/snapshot` 自动激活哨兵定时与 `PreInvocation` 节流兜底哨兵双引擎。
- **消除 WebView 原生弹窗阻塞与 Sidecar 同步阻塞**：
  - 将看板归档操作的 `window.prompt()` 替换为原生内联表单 `#archive-form`，消除 Antigravity WebView 静默屏蔽风险。
  - 将 Sidecar `agentapi` 调用由同步阻塞 `execFileSync` 升级为异步 `execFile`，为 `/_sidecar/get-conversation-metadata` 增加 5 秒 TTL 内存缓存，并区分本地接口慢阈值（`100ms`）与外部 RPC 慢阈值（`SLOW_RPC_THRESHOLD_MS = 500ms`），消除误报 `slow_api`。

### Added
- **路线图派单三按钮与 Handoff 契约预览**：路线图分支卡片新增主按钮「交总控隐藏面派单」（`POST /api/roadmap/node/dispatch-hidden`）、次按钮「填入白名单直派」（自动预填 `#dispatch-form` 与 `workstreamId`）及「复制契约词」；`plugin/lib/roadmap.mjs` 新增防路径穿越的只读 `inspectNodeHandoff()`，自动发现并折叠展示 `.agents/handoffs/<id>.md` 交付摘要。
- **Swarm 隔离徽章与休眠回收请求**：看板原生 Swarm 成员卡展示 `workspace` 隔离档位徽章（`share` / `branch` / `inherit`），并提供「回收休眠成员」按钮（`POST /api/swarm/cleanup-request`）通知现役总控安全收尾。
- **`[CT_REPORT:DONE]` 路线图闭环联动**：`PreInvocation` 识别 `[CT_REPORT:DONE]` 回执时自动写入工作区信箱并在命中活跃路线图节点时向总控注入 1 行 `[control-tower 路线图联动]` 进度更新提示。
- **深化 L2 / L3 / L4 质量门禁**：沉淀 4 条线上实战事故为脱敏 L2 回放样本（`INC-009` ~ `INC-012`，共 12 条）；L3 无头 Chrome CDP 真浏览器冒烟升级为端到端交互测试（路线图初始化、新建分支、Handoff 预览、循环依赖错误提示、填入白名单直派、原生内联归档表单与设置保存）；新增 `EVAL-15` 禁止 Sidecar 使用阻塞式弹窗或同步 `execFileSync`（共 15 项评测）。

### Changed
- **Sidecar 前后端模块化拆分**：后端 `plugin/sidecars/tower/main.mjs` 拆出 `lib/agentapi.mjs`、`routes/roadmap.mjs`、`routes/inbox.mjs`；前端 `plugin/sidecars/tower/app.js` 拆出 `views/{overview,sessions,roadmap,settings}.mjs`，保持零第三方依赖与纯 ESM 架构。

## [1.5.0] - 2026-11-23

### Added
- **第三阶段（方向三）：子会话四象限物理隔离与协作契约协议**
  - 在 `plugin/lib/roadmap.mjs` 实现文件所有权边界（Ownership Map）重叠冲突检测 `detectOwnershipOverlaps()` 与四象限契约派单词生成器 `buildWorkstreamContractPrompt()`（内嵌 `workspace: share/branch/inherit` 隔离档位、Swarm 频道 / Workflow 流水线 / `.agents/handoffs/` 协作拓扑、所有权边界、验收命令与 L4 统一合流门禁）。
  - 在 `plugin/skills/control-tower/SKILL.md` 新增第 7 节「子会话四象限隔离与协作协议」并在 `references/templates.md` 新增「模板 D：跨波次接力契约卡片」。
- **第三阶段（方向四）：大型长期项目三层混合存储路线图（L1 + L2 + L3）与看板联动**
  - 新增 `plugin/lib/roadmap.mjs`：按需启用（小项目零负担），支持工作区 `.agents/` 与 `PLUGIN_DATA` 零侵入托管双落点；管理 L1 战略北极星 `ROADMAP.md` 与 L2 结构化分支依赖图 `roadmap.json`（含循环依赖拦截、自动就绪度计算、分支标记完成后的下游新解锁分支提示与里程碑进度汇总）。
  - 升级 `plugin/scripts/ct-hook.mjs`：`SessionStart` 为已启用路线图的工作区现役总控自动注入 1 行 L1/L2 进度、就绪并行分支与所有权冲突速览，防多轮换届战略漂移。
  - 升级 Aux Pane 看板 `plugin/sidecars/tower/`：新增 6 标签响应式导航（窄栏 3x2 零溢出）与「路线图」交互树页签（含里程碑进度条、L1 在线编辑、所有权冲突预警横幅、分支依赖树与一键复制四象限契约派单词 / 标记完成自动解锁下游），并新增 `/api/roadmap/*` 全套鉴权路由及 `/api/dispatch/create` 的 `workstreamId` 自动回链。
- 扩充四维自动化门禁：新增 `tests/roadmap.test.mjs`、`tests/inbox-and-surfaces.test.mjs`、2 份新回放样本（`INC-007` 焦点门禁暂缓唤醒与 `INC-008` 路线图循环依赖/所有权冲突），L3 无头 Chrome CDP 真浏览器冒烟覆盖全部 6 标签与路线图交互初始化，L4 Skill 行为契约评测扩充至 14 项黄金场景。

## [1.4.0] - 2026-11-23

### Added
- **第二阶段（方向一）：左侧会话栏瘦身与四执行面统一任务导航**
  - 在 `plugin/lib/transcript.mjs` 新增 `inspectHiddenSurfaces()`，增量扫描主总控尾步自动聚合零左侧栏污染的隐藏执行面（原生 `swarm` + `invoke_subagent` + `run_workflow`），与顶层 `agentapi` 会话共同组成看板「四执行面统一任务导航器」。
  - 在 `plugin/lib/settings.mjs` 新增全局 `dispatchSurfacePolicy`（默认 `hidden_first` 隐藏面优先，支持 `slot_reuse` 与 `allow_toplevel`）；看板受控直派卡片改为白名单折叠态并在顶层会话达 3 个以上时给出瘦身提示。
- **第二阶段（方向二）：冷热解耦零 Token 后台哨兵 + 焦点防打扰门禁（Focus Gate）**
  - 新增 `plugin/lib/inbox.mjs`：实现工作区隔离优先级事件队列 `inbox.json`（`P0` 紧急阻塞 / `P1` 阶段里程碑 / `P2` 静默例行）、前台聚焦状态跟踪与防打扰门禁 `evaluateFocusGate()`，以及零 Token 哨兵巡检引擎 `evaluateSentinelSweep()`（自动检测报错、卡死、高压缩与停稳待归档）。
  - 升级 `plugin/scripts/ct-hook.mjs`：`PreInvocation` 识别真实用户前台对话记录焦点态并被动注入 1 行信箱摘要；`Stop` 钩子在总控回复结束时释放 `inFlight`，在专职会话停下时若主总控处于前台聚焦窗口则自动暂缓抢占式唤醒并沉淀至 `inbox.json`。
  - 升级 Sidecar `plugin/sidecars/tower/`：新增零 Token 后台巡检定时器、`/api/inbox`、`/api/inbox/ack`、`/api/inbox/deliver`、`/api/sentinel/sweep` 路由与总览页「零 Token 哨兵与优先级收件箱」交互卡片。
  - 在 `plugin/skills/control-tower/{SKILL.md,references/templates.md}` 落地隐藏面优先白名单、冷热解耦防打扰规程与「模板 C：按需临时域分总控（Domain Lead）」授权契约。

## [1.3.0] - 2026-11-23

### Added
- **第一阶段：五环自演化研发闭环底座（Self-Evolving Plugin Foundry）**：
  - **环 1（零侵入黑匣子飞行记录仪）**：新增零依赖轮转脱敏 JSONL 日志模块 `plugin/lib/logger.mjs`（落盘 `<PLUGIN_DATA>/logs/ct-flight.jsonl`，2MB 轮转保留 3 份，自动脱敏路径、内网 IP 与敏感凭据）；全面消除 `ct-hook.mjs` 与 Sidecar `main.mjs` 的静默错误吞没，记录异常、慢调用（`>= 100ms`）、写保护拦截与 `Stop` 唤醒跳过原因；看板「插件设置」新增轻量只读「黑匣子飞行诊断日志」面板与 `/api/diagnostics` 接口。
  - **环 2（本机遥测复盘与改进提案引擎）**：新增仓根只读分析器 `scripts/ct-miner.mjs`（`npm run mine`），聚合本机近期 `transcript.jsonl` 与黑匣子日志，自动聚类缓存穿透、`edit_file` 失配、高压缩老化与运行态异常并输出脱敏实证改进提案。
  - **环 3（隔离沙箱与事故轨迹回放库）**：新增 `scripts/ct-replay.mjs`（`npm run replay`）及 `tests/replays/` 6 份脱敏真实历史事故样本（覆盖跨插件 `PLUGIN_DATA` 隔离、收件人校验、旧版台账提示、Git SHA 过滤、一次性版本同步与新版 Orchestrator 护栏），并支持 `--freeze-latest` 从黑匣子异常冻结生成新回放骨架。
  - **环 4（四维立体自动化门禁）**：抽离纯前端状态逻辑至 `plugin/sidecars/tower/ui-logic.mjs` 并补充 L1 单测（`tests/ui-logic.test.mjs`、`tests/logger-and-miner.test.mjs`）；接入 L2 回放回归测试（`tests/replays.test.mjs`）；新增零依赖无头 Chrome CDP 真浏览器 UI 冒烟测试 `scripts/ct-ui-smoke.mjs`（`npm run test:ui`，校验 Aux Pane `390x844` 暗/亮双主题与 `960x844` 宽栏 0 Console Error 与 0 横向溢出）；新增 10 项黄金场景 Skill 与 Prompt 行为契约评测套件 `scripts/ct-skill-eval.mjs`（`npm run test:eval`）。
  - **环 5（发布前快照、实装健康体检与一键秒回滚）**：新增 `scripts/ct-doctor.mjs`（`npm run doctor`）校验已装版本一致性、无旧散装 Skill 残留、无失效 Sidecar 进程与黑匣子 24h 健康度；新增 `scripts/ct-release.mjs` 支持实装前自动备份最近 3 版快照至 `<PLUGIN_DATA>/releases/`，支持一键经官方 `agy plugin install` 回滚与复检（附全沙箱测试 `tests/release-and-doctor.test.mjs`）。
- 新增仓根三阶段演进战略蓝图文档 `docs/ARCHITECTURE-ROADMAP.md`（不打入 `./plugin/` 运行包）。

### Changed
- 适配 Antigravity 客户端新版 **Orchestrator 双层自定义能力**（支持分别自定义规划模型与执行模型及含 `Extra High` 的思考档位，并支持单会话菜单覆盖规划模型）：同步更新 `plugin/skills/control-tower/references/model-routing.md`、`SKILL.md` 及 `plugin/lib/settings.mjs`（新增 `Orchestrator (Neon Extra High)`、`Orchestrator (Carbon High)`、`Gemini 4 Neon/Hydrogen Extra High` 等别名映射与预设）。

## [1.2.3] - 2026-11-23

### Added
- 在 `plugin/scripts/ct-hook.mjs` 的 `PreInvocation` 中新增一次性去重的「插件版本升级自动感知提醒」（比对 `plugin.json` 当前版本与 `state.json` 中各现役总控的 `lastSyncedVersion`）：当插件升级后，本机所有已有历史步数的在位老总控在下一轮被唤醒时均会自动收到一次重读最新版 `SKILL.md`、`model-routing.md` 与 `templates.md` 的提示（全新首轮总控静默记账不打扰）。

## [1.2.2] - 2026-11-23

### Changed
- 基于近 7 天实战遥测与缓存命中率分析重构 `plugin/skills/control-tower/references/model-routing.md`：
  - 将 `L0` 常驻总控与 `L2` 常规单模块明确开发首选切换为单模型 `Gemini 4 Neon (High)` / `Hydrogen (High)`（轻量短交互可选 `Neon (Medium)`），避免高频短交互下双层切换导致的缓存穿透；`L2` 跨多文件复合任务与 `L3`/`L4` 保留 `Orchestrator`（复杂规划优先 `Orchestrator (Carbon)`）。
  - 放宽 `XHigh` 思考档位为「不全局默认，按需直接启用」。
  - 新增第 6 节「单模型 / `Orchestrator` 与 `swarm`、`/plan`、`/boost`、`/teamwork`、`/goal`、`run_workflow` 协同搭配矩阵」与第 7 节「上下文缓存保护三条护栏」。
  - 在降级阶梯中补充「当前切换账号 `Carbon` 模型不可用时临时降档至 `Neon (XHigh)` / `Orchestrator (Neon)` / `Neon (High)`」策略。
- 同步升级 `plugin/skills/control-tower/SKILL.md` 与 `references/templates.md`：在派单开场骨架内嵌「精确 `read_file` 后再 `edit_file`、连续 2 次不匹配立即重读或改用 `write_file`」及「独立只读操作同轮批量合并」纪律。
- 同步更新 `plugin/lib/settings.mjs` 默认全局预设（`l0ControllerModel` 与 `l2StandardModel` 默认调整为 `Gemini 4 Neon (High)`）并在看板 `MODEL_PRESETS` 补充 `Gemini 4 Neon (XHigh)` 与 `Gemini 4 Hydrogen (XHigh)`。

## [1.2.1] - 2026-11-22

### Fixed
- 加固 `plugin/lib/paths.mjs` 的 `resolvePluginDataDir()`：仅在 `PLUGIN_DATA` 环境变量尾段目录名为 `control-tower` 时采信，防止跨插件共享终端环境中 `PLUGIN_DATA` 指向其他插件目录导致的串目录风险（显式 `AGY_CONTROL_TOWER_DATA_DIR` 保持最高优先）。
- 在 `plugin/scripts/ct-hook.mjs` 的现役总控 `SessionStart` 注入中新增标准台账结构合规自检提示（如第 1 节未匹配标准独占资源租约表头或第 3 节存在无有效会话 ID 占位行时发出温和对齐提醒，不破坏标准解析契约）。

## [1.2.0] - 2026-11-22

### Added
- 新增三层物理隔离配置中心 `plugin/lib/settings.mjs`（`plugin-settings.json`、`global-settings.json` + 全局文档覆盖、`workspaces/<wsHash>/settings.json` + 工作区覆盖，全部托管于 `<appData>/plugin_data/control-tower/`，读操作零副作用）。
- 支持只读读取宿主 `~/.gemini/config/config.json`（及 `$AGY_CONFIG_DIR`）权限配置并映射为总控默认代决策档位（`autonomous` / `balanced` / `strict`），同时支持工作区级独占资源单锁模式开关与 `PLUGIN_DATA` 零侵入托管台账模式（`@plugin_data/SESSION-REGISTRY.md`）及工作区自定义相对路径。
- 扩展 `plugin/hooks.json` 与 `plugin/scripts/ct-hook.mjs` 为四事件协同架构：新增双角色感知（`SessionStart` 向已入账专职会话注入锁边界与双向汇报锚点）、`PreToolUse` 台账防误改写保护（默认 `ask`，支持 `deny`/`off`）、以及 `Stop` 钩子自动防漏报阶段回执兜底。
- 在 `plugin/lib/transcript.mjs` 新增原生 `swarm` 状态与消息板动态解析（`inspectNativeSwarm`）、长汇报上下文精确会话 ID 过滤（自动跳过无关 Git SHA）、以及 `Stop` 主动汇报检测（`hasOutboundAgentApiReport`）。
- 升级 Aux Pane 看板 UI 与后端（`plugin/sidecars/tower/`）：新增「受控直派」通道（`/api/dispatch/create` 与模型合规校验的 `/_sidecar/new-conversation`）、原生 Swarm 实时集群面板、智能无感自动轮询、顶部待办/换届提醒横幅、精美微动效与无障碍降级支持，以及三段式隔离「设置中心」标签页（无台账工作区亦可随时打开）。

### Changed
- 将默认总控换届上下文压缩提醒阈值从 `2` 次提高至 `5` 次（非强制、看板可调），并支持一键拉起新总控接班或标记「本会话忽略不再提醒」。
- 升级 `plugin/skills/control-tower/SKILL.md` 与 `references/templates.md`，引入环境自适应派遣（优先推荐原生 `swarm`、次选 `agentapi` 直派并支持斜杠前缀、保留手动兜底）、三档代决策与 100% Antigravity 原生系统通知边界。
- 放宽 `PreInvocation` 默认速查输入阈值至 `2000` 字符 / `6` 个 ID，并对 `[CT_AUTO_RECEIPT]` 回执自动跳过重复速查。

## [1.1.0] - 2026-11-21

### Added
- 采用官方标准 `./plugin/` 子目录纯净包布局，直接支持 `agy plugin validate --strict ./plugin` 零警告及 `agy plugin install ./plugin` 原生安装与升级。
- 在 `plugin/lib/` 收敛为纯零依赖 Node.js ESM 共享库（`paths.mjs`、`registry.mjs`、`transcript.mjs`），彻底消除 Python Hooks 与 Node Sidecar 的双语言解析重复。
- 支持多宿主 `appData/brain`（`antigravity`、`antigravity-ide`、`antigravity-cli`）及官方 `<appData>/plugin_data/control-tower` 状态存储。
- `inspectTranscript()` 新增头 `32KB` + 尾 `64KB` 分片读取及字节偏移增量扫描缓存（含 `state.json` 200 条 LRU 裁剪），解决大体积 `transcript.jsonl` 全量读盘性能瓶颈。
- `PreInvocation` 钩子扩展短口令多十六进制会话 ID 识别（忽略代码块与非命中 SHA 哈希）。
- Sidecar 总控看板补齐第 1~5 节全章节结构化写表操作（含现役总控登记、裸 ID 探针一键入账活跃表、活跃会话一键归档至里程碑）与 `/_sidecar/send-message` 投递现役总控联动，并显式阻断默认 `flash` 的 `/_sidecar/new-conversation`。
- 仓根引入零依赖 `node:test` 分层单测与沙箱 E2E 套件（`tests/*.test.mjs`）、`scripts/cleanup-legacy-skill.sh` 与本地 `scripts/git-hooks/pre-commit` 合规门禁。

### Changed
- 将 `PreInvocation` / `SessionStart` 钩子入口收敛至 `plugin/scripts/ct-hook.mjs`（`hooks.json` 使用 `node ./scripts/ct-hook.mjs`）。
- 加固 Sidecar 全量 `/api/*` 与 `/_sidecar/*`（含 `GET` 路由）的 `x-sidecar-token` 鉴权，并剥离 `GET /api/snapshot` 隐式写盘副作用（改为显式 `POST /api/workspace/select`）。
- 更新 `plugin/skills/control-tower/references/templates.md` 去除硬编码 `~/.gemini/config` 路径，改为兼容原生插件安装位置与同目录相对引用。

### Removed
- 移除根目录手写文件拷贝版 `install.sh` / `uninstall.sh` 与旧 Python 钩子脚本（`scripts/ctlib.py`、`scripts/hook-*.py`），改由 Antigravity 官方 `agy plugin` 生命周期接管。

## [1.0.0] - 2026-11-21

### Added
- 完成 `control-tower` 初始原生插件化改造（`plugin.json`、`hooks.json`、总控定向感知 Hooks、可读写 Aux Pane Sidecar 看板与 12 项隔离沙箱自检）。
