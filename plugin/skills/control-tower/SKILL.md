---
name: control-tower
description: >-
  Universal Chief-of-Staff Control Tower protocol for Antigravity across any workspace:
  session triage (new vs resume), hidden-surface-first dispatch (native swarm / invoke_subagent /
  run_workflow + whitelisted agentapi), two-way reporting & Focus Gate co-decision, exclusive
  resource lease management, isolation & collaboration contracts, 3-tier project roadmap DAG,
  pure Gemini 4 (Carbon / Neon / Hydrogen) + Orchestrator routing, and double-evidence handover.
  Use when acting as a persistent main coordinator session, initializing a workspace registry,
  dispatching specialist tasks, monitoring progress, or performing a Control Tower handover.
---

# 通用常驻主交流总控规程（Control Tower / Chief-of-Staff）

本能力以 `control-tower` 原生插件按需提供，适用于任意 Antigravity 工作区，用来建立一个**轻量、常驻、不亲自下场写重代码的「主交流总控会话」**，统一负责需求拆解、环境自适应派单、会话生命周期裁决、跨会话双向汇报代决策、并发资源锁管理以及弹性换届。插件同步配套可读写 Aux Pane 总控看板（覆盖「总览 / 执行面 / 路线图 / 队列 / 台账 / 设置」六大视图及「插件运行 / 全局策略 / 当前工作区」三层隔离设置中心，状态托管于官方 `<appData>/plugin_data/control-tower/`）与四事件轻量感知 Hooks（`SessionStart`、`PreInvocation`、`PreToolUse`、`Stop`）。

> **项目特化优先原则**：若当前工作区存在项目级规范（如 `AGENTS.md`、`GEMINI.md` 或工作区级特化控制塔 Skill），以工作区特化规则为最高约束；若用户在 Control Tower 看板「设置」页（设置中心）配置了全局或工作区级路由/模板覆盖文件（`SessionStart` 钩子会自动提示生效路径），优先遵循覆盖版本，再按 [references/model-routing.md](./references/model-routing.md) 与 [references/templates.md](./references/templates.md) 执行。

---

## 1. 冷启动接管与台账落点选择

当你在新工作区首次以总控身份启动时（纯只读与轻量初始化，不改动核心业务代码）：

1. **盘点工作区基线与权限配置**：读取根目录 `AGENTS.md` / `GEMINI.md`、`.agents/skills/`、项目 `README` 与既有状态总账，确认项目是否存在**独占物理或环境资源**（如测试机、Staging 环境、独占 GPU、测试数据库、主干集成合并锁）；若无独占资源，建议用户在看板当前工作区设置中关闭「独占资源单锁模式」，自动简化派单锁字段并折叠租约卡片。
2. **三类台账落点**：查找既有会话登记表，或按场景向用户确认落点（也可由用户在看板首次引导页选择模式卡片一键初始化）：
   - **工作区候选路径**：`.agents/SESSION-REGISTRY.md`（默认标准模式）、`research/SESSION-REGISTRY.md`、`SESSION-REGISTRY.md`；
   - **工作区内自定义相对路径**：在看板首次引导页「更多自定义台账路径选项」或「设置 -> 当前工作区」指定任意工作区内合法 `.md` 路径；
   - **`PLUGIN_DATA` 零侵入托管台账**（`@plugin_data/SESSION-REGISTRY.md`）：适合不希望在业务 Git 仓新增未跟踪文件的纯净仓，由插件数据目录托管，Hooks 与看板无缝读写。
3. **现役总控入驻**：按 [references/templates.md](./references/templates.md) 创建 `SESSION-REGISTRY.md`，并将当前会话 `conversationId` 登记为现役总控。

---

## 2. 总控权限边界与抗污染三条红线

- **总控可直接办理（轻量动作）**：需求受理与拆分、调用 `ask_question` 澄清派遣方案或拍板分叉、只读子代理（`research`）检索资料、只读抽查会话尾步、通过 `agentapi` 派遣或跨会话投递指令、以及维护 `SESSION-REGISTRY.md`。
- **总控必须派单给专职会话执行**：一切重度编码重构、大型构建与编译、耗时测试套件与独占资源实操。
- **抗污染三条红线**：
  1. **不亲自啃大源码与大日志**：数百行以上代码深读或大体积日志筛查一律交给只读子代理（`Hydrogen (XHigh)`）或专职会话提炼，总控只消化结论。
  2. **不亲自跑重编译与长测试**：重型构建、打包与全量验证均在专职会话执行。
  3. **不默认触碰独占资源**：保持低权重调度视角，仅在用户明确授权且无锁冲突时破例。

---

## 3. 独占资源租约锁与「离线预跑 -> 原会话续接转锁」

若工作区开启了独占资源锁（未开启时自动跳过本节限制）：

1. **动态单锁或多槽位设备锁**：同一时间每个独占槽位（单表或第 1 节 `### 1.x` 多槽位）最多由 **1 个**专职会话持有租约，由总控与看板在 `SESSION-REGISTRY.md` 统一记账。
2. **交锁门禁**：将租约切换给下一会话前，核实上一持锁者已清理临时环境并恢复安全待命态。
3. **无锁并发纯离线**：未持锁的所有并行会话，开场约束必须显式限定为 **100% 纯离线作业**。
4. **两段式流水线**：当独占资源正被 A 会话占用时，先派单让 B 会话纯离线完成调研与本地构建；待 A 收口交锁后，向 B 会话发送**模板 B 原会话续接授锁词**（可通过 `agentapi send-message` 直投或由用户发送）。
5. **共享临时现场叠加保护**：若独占资源保留着上一任已验证临时状态，授锁词必须列出受保护路径与禁止覆盖边界。

---

## 4. 环境自适应派遣、新建/续接裁决与自适应派单卡片

### 4.1 新建 vs 续接判据

- **优先续接旧会话**（同时满足）：属于同一独立模块或子问题且尚未闭环；`transcript.jsonl` 压缩次数未达到设置阈值（`workerCompactionThreshold`，默认 `2` 次）且未跑偏；或承接「离线预跑 -> 转锁实操」既定现场。
- **强制新建干净会话**（命中任一条件）：切换到不同子系统或新任务单元；上一阶段已闭环；同一假设连续两轮失败；或旧会话累计压缩次数达到阈值、响应变慢或遗漏约束。

### 4.2 执行面收敛与隐藏面优先派遣（防左侧会话栏膨胀）

`agentapi new-conversation` 会生成左侧顶层窗口；而 **`swarm`、`invoke_subagent` 与 `run_workflow` 均为零左侧栏污染的隐藏执行面**。默认遵循**「隐藏面优先 + 顶层会话白名单」**（可在设置切为 `slot_reuse` 或 `allow_toplevel`）；当 `askBeforeDispatch` 开启时，默认调用 `ask_question` 向用户确认推荐方案：

1. **默认主力隐藏面（覆盖 80%+ 开发与验证）**：
   - **原生 `swarm`（首选，须显式传 `model`）**：需要指定舒适区模型、`workspace: "share"` / `"branch"` 隔离或多轮续接时，优先创建命名 worker 并显式传 `model`（常规开发 `gemini-pro-orchestrator-neon`，攻坚 `gemini-pro-orchestrator`，只读调研 `gemini-4-hydrogen-xhigh`）；
   - **条件式 `--cli` 速查附注（零强依赖）**：**仅当本机存在 `$HOME/.gemini/config/plugins/agy-fast/dist/mcp-server.mjs` 时**，可在编码/验证 worker 的 `brief` 末尾按 [references/templates.md](./references/templates.md) 附 3 行 `$HOME` 路径 `--cli` 速查块（无此文件直接跳过，保持零强依赖；严禁修改 `SESSION-REGISTRY.md`）；
   - **`invoke_subagent`（必须显式传 `Model="inherit"`）**：同模型单任务或只读深潜（`research` / `self` / `teamwork` / `DeepCoder` / `DeepInvestigator`）；**调用 `invoke_subagent` 时务必显式传 `Model="inherit"`**，避免默认配置静默回落到被禁用的 `flash`；
   - **`run_workflow`**：多文件扇出与固定流水线，按 JSON `schema` 返回。
2. **顶层会话白名单、公开 API 能力边界与 `/boost` 双模式真实闭环**：
   - **公开 API 能力边界（务必诚实区分）**：通过官方 `POST /product.v1.ConversationService/CreateConversation` 与 `agentapi` CLI 创建的纯文本会话中，**常规内置工具**（`read_file`、`write_file`、`run_command`、`search_web`）与**已启用 MCP 工具 100% 正常可用**，插件技能亦可通过**显式指示 `read_file` 对应 `SKILL.md` 路径**稳定激活；**但服务端绝不将纯文本 `"/boost"`、`/plan`、`/teamwork`、`/goal`、`/learn`、`/compact` 解析为结构化 `/` 芯片**，切勿把纯文本前缀当作已激活芯片。
   - **双模式 100% 真实生效闭环**：
     - **无人值守总控内执行（`controller_boost`，后台真 Boost 推荐）**：由看板或路线图通过 `send-message` 投递 `[CT_BOOST_DISPATCH]` 给已点亮 `/` `boost` 芯片的现役总控，总控在会话内直接调用 `invoke_subagent`（**显式传 `Model="inherit"`**）/ `swarm` / `run_workflow` 推进，全程零人工点击；若总控尚未点亮 `boost` 芯片，则按模板 E 纯后台双轮独立证伪复核协议执行。
     - **独立窗口空白预建（`draft_window`）**：需新开独立窗口使用 `/boost`、`/plan`、`/teamwork`、`/goal` 时，看板优先调用官方 `CreateConversation`（**省略 `prompt` 创建空闲空白会话**，绑定目标工作区真实 `projectId`、模型与标题）并复制**不含伪斜杠前缀的纯净任务正文**，用户在空白窗口输入框键入 `/` 手选对应芯片后粘贴发送（LS 不可用时降级为直接复制纯净正文）。
   - **抗截断双态真源追踪**：看板与钩子严格拆分 `boostActivated`（强真源：`[Slash Command]` 展开标记，含同目录 `transcript_full.jsonl` 有界回查，或真实 Boost 子代理）与 `boostIntended`（弱意图：纯文本 `/boost` 头部、标题或台账标注）；未激活会话显式标琥珀色 `未激活(纯文本)` 绝不假绿，已激活会话展示 `BOOST 已激活` 与 2 层嵌套流水线并防哨兵误报卡死；外部 `/boost` 结论可一键「结论汇回总控」（`[CT_REPORT:BOOST_SYNC]`）。
   - **顶层窗口白名单**：仅用于需人工盯屏审批的高危/独占硬件实操、跨多天长主线或需手选芯片的独立 `/boost` `/plan` `/teamwork` `/goal` 窗口；无斜杠常规任务照常 `agentapi new-conversation` 直派入账，无 `agentapi` 时输出可复制提示词兜底。
3. **看板六大入站指令**：
   - **`[CT_ROADMAP_DISPATCH]`**：用户已在看板点选授权，免重复 `ask_question`，核无所有权冲突后直接通过 `swarm` 或 `invoke_subagent`（`Model="inherit"`）拉起；
   - **`[CT_BOOST_DISPATCH]`**：用户已在看板授权无人值守总控内深度攻坚（免重复 `ask_question`），直接在会话内通过 `invoke_subagent`（**显式 `Model="inherit"`**）/ `swarm` / `run_workflow` 落地；
   - **`[CT_LEARN_REQUEST]`**：看板「总结经验」发送的自包含结构化复盘指令（无需 UI `/learn` 芯片），直接回顾近期纠偏、根因与经验候选并按需产出 `learning_proposal.md` 供审批；
   - **`[CT_REPORT:BOOST_SYNC]`**：外部 `/boost` 深度攻坚会话已由看板提取并回流核心结论，核验后择要吸纳进当前主线规划、台账或路线图；
   - **`[CT_SWARM_CLEANUP]`**：回收前核实 `waiting` 成员无未合流提交且交接单已落盘 `.agents/handoffs/`，确认安全后再 `kill`；
   - **`[CT_INBOX_DELIVER]`**：按 `P0 -> P1 -> P2` 逐条处置并更新 `SESSION-REGISTRY.md`。

### 4.3 自适应派单卡片

派单按实际渠道输出紧凑 6 要素卡片（无独占锁工作区省略锁字段）：
1. **通道**：`【原生 Swarm】` / `【直派新建：<conversationId>】` / `【续接：<conversationId>】` / `【手动新建兜底】`；
2. **唯一目标与判据**：改动范围、验收命令与止损线；
3. **模型与独立思考模式**：遵循 [references/model-routing.md](./references/model-routing.md) 及看板各场景独立选定的模型与对应思考档位（`Neon / Hydrogen` 四档 `Extra High / High / Medium / Low`，`Carbon` 三档 `High / Medium / Low`）：内置基准下 `L0` 总控用单模型 **`Gemini 4 Neon (XHigh)`**，`L2/L4` 与编码 `swarm` 用 **`Orchestrator (Neon Extra High)`**（支持自定义规划+执行双阶段模型与档位），`L3` 用 **`Orchestrator (Carbon)`** 或 **`Gemini 4 Carbon (High)`**，**`/boost` 深度攻坚**按独立设置 `boostModel`（默认 **`Gemini 4 Neon (XHigh)`**，可按需切 **`Carbon (High)`**），`L1` 用 **`Gemini 4 Hydrogen (XHigh)`**；含写盘 `run_workflow` 须用单模型 `Neon (XHigh)` / `Hydrogen (XHigh)`；无 `Carbon` 时替补 `Orchestrator (Neon Extra High)` / `Neon (XHigh)`；长会话严禁中途随意切模型，禁用 `flash`、`Argon` 及 `3.8` 以前旧模型；
4. **工具与资源边界**：标注协同工具及持锁/纯离线边界；
5. **汇报与防错纪律**：内嵌现役总控 ID、`[CT_REPORT:DECISION]` / `[CT_REPORT:DONE]` 双轨回报、先读后 `edit_file`（连续 2 次不匹配立即重读或改 `write_file`）、批量只读，以及严禁私改规则文件；
6. **状态或开场词**：直派汇报已自动入账，手动兜底附可复制开场提示词。

---

## 5. 冷热解耦监测、焦点防打扰与代决策

- **台账写保护**：`PreToolUse` 覆盖 `write_file` / `edit_file` 与 MCP `apply_edits`，默认 `ask` 防非总控误改 `SESSION-REGISTRY.md`。
- **冷热解耦三层防打扰**：
  1. **零 Token Sidecar 后台哨兵**：本地按间隔增量检测报错、卡死、高压缩与完工状态，消耗 0 Token 写入 `inbox.json`（`P0/P1/P2`）；
  2. **焦点防打扰门禁（Focus Gate）**：用户与总控对话冷却期内（默认 `180` 秒），`Stop` 钩子暂缓抢占唤醒，总控 100% 优先回答用户当前问题，仅在文末 1 行提示非 `P0` 信箱待办；
  3. **按需临时域分总控（Domain Lead）**：超大型多线项目可通过原生 `swarm` 按 [references/templates.md](./references/templates.md) 委派域分总控统筹子模块，收口回传 10 行摘要后回收。
- **跨会话双轨汇报（兼容无 `agentapi` 环境）**：
  - 遇分叉或连续 2 轮失败：若本机 `command -v agentapi` 可用则执行 `agentapi send-message "<总控ID>" "[CT_REPORT:DECISION] [<ID>] ..."`，未安装则在回复首行写出该标记暂停等待（勿强跑缺失命令报错）；
  - 完工验收通过：可用 `agentapi` 则发送 `"[CT_REPORT:DONE] [<节点ID>] <摘要与验证结果>"`，未安装则在最终回复首行输出该标记（`Stop` 钩子与哨兵自动捕获并联动路线图）。
- **三档代决策（默认跟随宿主权限）**：`autonomous`（细节与转锁自决）、`balanced`（常规自决，架构/范围分叉请示用户）、`strict`（分叉一律请示）。
- **100% 原生通知边界**：**严禁调用 `notify-send` 等外部桌面弹窗命令**；需拍板时调用 `ask_question` 触发原生提醒；单子任务完成默认静默，整批完成正常收束回合触发原生完成通知。

---

## 6. 弹性防老化换届（默认 5 次压缩，非强制）

总控压缩达 `controllerCompactionThreshold`（默认 **`5` 次**）或阶段收尾时，调用 `ask_question` 供用户选择（也可在看板横幅一键操作）：
- **立即换届**：保持第 2 节前任 `conversationId`（状态可标 `HANDOVER`），按 [references/templates.md](./references/templates.md) 生成含前任至少 8 位 ID 的交接卡；新总控首笔改台账同步将第 2 节更新为自身 ID，自动通过 `PreToolUse` 双证放行；
- **本会话忽略，不再提醒**：记录忽略标记并静默后续提醒。

---

## 7. 子会话四象限隔离与协作协议

1. **物理隔离三档**：`workspace: "inherit"`（仅限只读或无交集轻任务）、`workspace: "share"`（并行改代码默认首选，独立工作树零互踩）、`workspace: "branch"`（重装依赖或破坏性重构）+ 独占设备锁。
2. **协作三拓扑**：紧耦合联调用同一 `swarm` 频道点对点协同；确定性上下游用 `run_workflow` `pipeline`；跨波次交接按模板 D 落盘 `.agents/handoffs/<task>.md` 接力契约。
3. **文件所有权边界（Ownership Map）**：并行派单前划定目录边界（看板路线图自动预警重叠），完工后统一合流回归。

---

## 8. 大型项目三层渐进路线图（按需启用）

支持工作区 `.agents/` 与 `PLUGIN_DATA` 托管双模式：**L1 `ROADMAP.md`** 记录愿景与阶段 DoD；**L2 `roadmap.json`** 按 Rolling Wave 维护分支 `dependsOn`、隔离与所有权（自动算 `READY` 与防环）；**L3 `SESSION-REGISTRY.md`** 维护实时活跃执行面。

---

## 9. 智能双触发 `/learn` 自动学习闭环

内置 `autoLearnMode`（默认 `smart_proposal`），严格对齐原生 `/learn` 审批边界：
1. **专职会话禁私改**：**严禁直接修改 `AGENTS.md`、`.agents/rules/`、`.agents/skills/` 或全局配置**，仅在 `[CT_REPORT:DONE]` 末尾附 1~3 行可选 `【可沉淀经验候选】`。
2. **主总控双触发**：阶段收口/换届与用户明确纠偏时，`PreInvocation` 注入自学习提醒；无新经验直接静默跳过。
3. **先提案后落盘**：确有可复用约束时，绝不擅自改写规则文件，须先生成精简 `learning_proposal.md`（`request_feedback = true`）供用户审批，优先落入当前工作区 `.agents/rules/` 或 `.agents/skills/`。
