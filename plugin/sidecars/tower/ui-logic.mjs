/**
 * Pure side-effect-free UI state & formatting helpers for Control Tower Sidecar.
 * Imported directly by browser app.js (ESM) and Node unit tests (L1 gate).
 */

export function escHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

export function shortenHomePath(rawPath) {
  const raw = String(rawPath || '').trim();
  if (!raw) return '';
  return raw
    .replace(/^\/home\/[^/]+(?=\/|$)/, '~')
    .replace(/^\/Users\/[^/]+(?=\/|$)/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~');
}

export function formatWorkspaceLabel(wsPath) {
  const raw = String(wsPath || '').trim();
  if (!raw) return { name: '未绑定工作区', parent: '', display: '未绑定工作区' };
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  const name = parts[parts.length - 1] || raw;
  const parent = parts.length >= 2 ? parts[parts.length - 2] : '';
  return {
    name,
    parent,
    display: name,
  };
}

export function disambiguateWorkspaceLabels(wsPaths = []) {
  const rawList = Array.isArray(wsPaths)
    ? wsPaths.filter((x) => typeof x === 'string' && x.trim())
    : [];
  const normKeyOf = (ws) => {
    const trimmed = ws.trim();
    const stripped = trimmed.replace(/[\\/]+$/, '');
    return stripped || trimmed;
  };
  const uniqueNorms = new Map();
  for (const ws of rawList) {
    const nk = normKeyOf(ws);
    if (!uniqueNorms.has(nk)) uniqueNorms.set(nk, formatWorkspaceLabel(nk));
  }
  const counts = new Map();
  for (const lbl of uniqueNorms.values()) {
    const key = lbl.name.toLowerCase();
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const out = new Map();
  for (const ws of rawList) {
    const lbl = uniqueNorms.get(normKeyOf(ws)) || formatWorkspaceLabel(ws);
    const key = lbl.name.toLowerCase();
    const dup = (counts.get(key) || 0) > 1;
    out.set(ws, dup && lbl.parent ? `${lbl.parent}/${lbl.name}` : lbl.name);
  }
  return out;
}

export function computeTabVisibility({ tab = 'overview', hasReg = false, hasWorkspace = false } = {}) {
  const alwaysAllowed = tab === 'settings' || tab === 'roadmap';
  const showEmpty = !hasReg && Boolean(hasWorkspace) && !alwaysAllowed;
  const tabs = ['overview', 'sessions', 'roadmap', 'queue', 'raw', 'settings'];
  const visibleTabs = {};
  for (const name of tabs) {
    if (name === 'settings') visibleTabs[name] = tab === 'settings';
    else if (name === 'roadmap') visibleTabs[name] = tab === 'roadmap' && Boolean(hasWorkspace);
    else visibleTabs[name] = Boolean(hasReg) && name === tab;
  }
  return { showEmpty, visibleTabs };
}

export function computePaneChromeState({
  tab = 'overview',
  hasSnapshot = false,
  hasWorkspace = false,
  hasReg = false,
  unreadTotal = 0,
  activeSurfacesCount = 0,
  roadmapDone = 0,
  roadmapTotal = 0,
  queueCount = 0,
} = {}) {
  const showSkeleton = !hasSnapshot;
  const showUnbound = Boolean(hasSnapshot) && !hasWorkspace && tab !== 'settings';
  const needsInitTabs = hasSnapshot && hasWorkspace && !hasReg ? ['sessions', 'queue', 'raw'] : [];
  const unread = Math.max(0, Number(unreadTotal) || 0);
  const act = Math.max(0, Number(activeSurfacesCount) || 0);
  const rDone = Math.max(0, Number(roadmapDone) || 0);
  const rTotal = Math.max(0, Number(roadmapTotal) || 0);
  const qCnt = Math.max(0, Number(queueCount) || 0);

  return {
    showSkeleton,
    showUnbound,
    needsInitTabs,
    emptyTabHint:
      hasSnapshot && hasWorkspace && !hasReg && ['sessions', 'queue', 'raw'].includes(tab)
        ? '先完成下方初始化，即可使用「子任务 / 待办 / 台账」全部功能。'
        : '',
    tabCounts: {
      overview: unread > 0 ? String(unread) : '',
      sessions: hasReg && act > 0 ? String(act) : '',
      roadmap: rTotal > 0 ? `${rDone}/${rTotal}` : '',
      queue: hasReg && qCnt > 0 ? String(qCnt) : '',
    },
  };
}

export function isLeaseIdle(lockStatus, leaseEnabled = true) {
  if (!leaseEnabled) return true;
  return /\bIDLE\b|\bUNLOCKED\b|\bFREE\b|空闲|无独占|未锁定|已释放/i.test(String(lockStatus || ''));
}

export function computeOverviewRestraint({
  leaseEnabled = true,
  lockStatus = '',
  unreadTotal = 0,
} = {}) {
  const idle = isLeaseIdle(lockStatus, leaseEnabled);
  const unread = Math.max(0, Number(unreadTotal) || 0);
  return {
    leaseIdle: idle,
    showReleaseLeaseBtn: Boolean(leaseEnabled) && !idle,
    showFullLeaseGrid: Boolean(leaseEnabled) && !idle,
    canDeliverInbox: unread > 0,
    canAckAllInbox: unread > 0,
  };
}

export function computeControllerHealth({ compactions = 0, threshold = 5, ignored = false } = {}) {
  const comps = Math.max(0, Number(compactions) || 0);
  const thresh = Math.max(1, Number(threshold) || 5);
  const exceeded = !ignored && comps >= thresh;
  return {
    badgeText: ignored ? `已压缩 ${comps} 次 (已忽略)` : `压缩 ${comps} / ${thresh} 次`,
    badgeClass: exceeded ? 'badge-danger' : 'badge-ok',
    showAlert: exceeded,
    alertText: `当前总控上下文已压缩 ${comps} 次（提醒线 ${thresh} 次），建议新开会话接班以保持响应清晰，也可忽略提醒。`,
  };
}

export function computeLivePollPlan({
  pluginPollEnabled = true,
  pausedByUser = false,
  intervalSec = 4,
  activeSessionCount = 0,
  swarmActive = false,
  sseConnected = false,
} = {}) {
  const sec = Math.max(2, Math.min(60, Number(intervalSec) || 4));
  const hasActiveWork = Number(activeSessionCount) > 0 || Boolean(swarmActive);
  const isLive = Boolean(pluginPollEnabled) && !pausedByUser;
  if (isLive && sseConnected) {
    return {
      isLive: true,
      dotLive: true,
      buttonText: '实时同步',
      shouldSchedule: hasActiveWork,
      intervalMs: Math.max(sec * 6, 24) * 1000,
      mode: 'sse',
    };
  }
  return {
    isLive,
    dotLive: isLive && hasActiveWork,
    buttonText: !isLive ? '已暂停' : hasActiveWork ? '自动同步' : '实时同步',
    shouldSchedule: isLive && hasActiveWork,
    intervalMs: sec * 1000,
    mode: isLive ? 'poll' : 'paused',
  };
}

export function nextInlineConfirmState({
  armed = false,
  nowMs = Date.now(),
  expiresAt = 0,
  defaultLabel = '删除',
  confirmLabel = '确认删除?',
  timeoutMs = 3000,
} = {}) {
  if (armed && Number(expiresAt) > nowMs) {
    return {
      execute: true,
      nextArmed: false,
      nextExpiresAt: 0,
      label: defaultLabel,
    };
  }
  return {
    execute: false,
    nextArmed: true,
    nextExpiresAt: nowMs + Math.max(500, Number(timeoutMs) || 3000),
    label: confirmLabel,
  };
}

export function formatGlobalWorkspacesBadge(multiWorkspace) {
  const mw = multiWorkspace && typeof multiWorkspace === 'object' ? multiWorkspace : {};
  const p0 = Number(mw.totalP0 || 0);
  const p1 = Number(mw.totalP1 || 0);
  const count = Number(mw.workspaceCount || 0);
  if (p0 > 0) {
    return { text: `紧急 ${p0}`, badgeClass: 'badge-danger', hasAlert: true };
  }
  if (p1 > 0) {
    return { text: `待办 ${p1}`, badgeClass: 'badge-warn', hasAlert: true };
  }
  return { text: `${count} 项目`, badgeClass: 'badge-muted', hasAlert: false };
}

export function buildPrefilledHandoverText(snap) {
  const raw = snap?.templates?.handoverTemplate || '';
  if (!snap || !snap.registryExists) return raw;
  const ctrl = snap.parsed?.controller || {};
  const eff = snap.settings?.effective || {};
  const nextTerm = (ctrl.handoverHistory?.length || 0) + 1;
  const lease = snap.parsed?.lease || {};
  const activeText =
    (snap.parsed?.activeSessions || [])
      .slice(0, 3)
      .map((s) => `${s.conversationId} (${s.topic})`)
      .join('; ') || '无';
  const swarmPart = snap.nativeSwarm?.active ? ` | Swarm: ${snap.nativeSwarm.title}` : '';
  const settingsSnapshot =
    `${eff.exclusiveLeaseEnabled === false ? '无独占锁' : '单锁开启'} | ` +
    `${eff.effectiveAutonomy || 'balanced'} | 阈值 ${eff.controllerCompactionThreshold || 5} 次`;
  const now = new Date();
  const pad2 = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  const compactions = Number(ctrl.telemetry?.compactions ?? snap.controllerTelemetry?.compactions ?? 0);
  const handoverReason =
    compactions > 0 ? `累计上下文压缩 ${compactions} 次，执行主动换届` : '看板发起主动换届接班';
  const realQueue = (snap.parsed?.queue || []).filter(
    (q) => q.id && q.id !== '<T1>' && q.summary && q.summary !== '<待填>'
  );
  const priorityText =
    realQueue.length > 0
      ? realQueue
          .slice(0, 3)
          .map((q) => `${q.id}: ${q.summary}`)
          .join('; ')
      : '请结合台账第 3、5 节与路线图就绪节点核对当前待办';
  return raw
    .replace('<N>', String(nextTerm))
    .replace('<YYYY-MM-DD HH:MM>', stamp)
    .replace('<旧 conversationId>', ctrl.currentControllerId || '<旧 conversationId>')
    .replace('<压缩次数 / 里程碑收口 / 主动换届>', handoverReason)
    .replace(
      '<列出 AGENTS.md / 状态总账 / SESSION-REGISTRY.md（含托管标记）精确路径>',
      snap.registryPath || snap.registryRelPath || 'SESSION-REGISTRY.md'
    )
    .replace(
      '<独占锁开启或关闭 | 代决策档位 autonomous/balanced/strict | 换届阈值 | 生效覆盖文档路径>',
      settingsSnapshot
    )
    .replace(
      '<无独占资源模式 / IDLE / 会话 conversationId（任务编号）>',
      eff.exclusiveLeaseEnabled === false
        ? '无独占资源模式'
        : `${lease.lockStatus || 'IDLE'} | ${lease.holder || '-'}`
    )
    .replace(
      '<列出仍在推进的 conversationId 或活跃原生 swarm 标题与停靠点，没有填 无>',
      `${activeText}${swarmPart}`
    )
    .replace('<说清当前最高优先级、未闭环子项与阻塞点>', priorityText)
    .replace('<如有则列，没有填 无>', '沿用项目 AGENTS.md 与控制塔生效设置');
}

export const FLIGHT_EVENT_TITLES = Object.freeze({
  write_guard_triggered: '拦截非总控会话修改台账',
  handover_takeover_allowed: '新总控换届接班放行',
  handover_warned: '总控上下文压缩达提醒线',
  version_sync_notified: '插件版本升级同步通知',
  learn_checkpoint_injected: '触发阶段经验总结提醒',
  learn_hint_injected: '追加周期经验复盘提醒',
  deferred_receipt_injected: '补注暂存的子任务完工回执',
  slow_api: '看板接口响应偏慢',
  slow_hook: '钩子脚本执行偏慢',
  slow_rpc: '会话调用耗时偏高',
  bridge_internal_error: '外部会话 CLI 调用失败',
  bridge_error: '会话桥接指令执行异常',
  api_error: '看板接口请求参数或状态异常',
  api_internal_error: '看板后端接口内部异常',
  static_asset_error: '看板静态资源读取异常',
  stop_agentapi_failed: '子任务完工回执发送失败',
  stop_receipt_sent: '子任务完工回执已发送',
  stop_receipt_queued_inbox: '免打扰期暂存完工回执',
  stop_wake_skipped: '子任务收尾未触发总控唤醒',
  stop_wake_deferred_focus_gate: '前台专注保护期延后唤醒总控',
  deferred_receipt_relayed: '免打扰结束补发完工回执',
  sentinel_sweep_error: '后台状态检查异常',
  state_save_failed: '运行状态缓存落盘失败',
  registry_parse_failed: '调度台账解析失败',
  hook_uncaught_error: '生命周期钩子未捕获异常',
  auth_rejected: '拦截未授权本地请求',
  dispatch_created: '新建独立子任务会话',
  registry_initialized: '初始化项目调度台账',
  registry_archive_rolled_over: '拆分归档历史记录',
  lease_updated: '更新设备或环境占用锁',
  controller_updated: '更新当前总控配置',
  settings_updated: '保存控制塔设置',
  project_id_fallback_sidecar: '未匹配到工作区专属项目 ID',
  boost_dispatched: '启动 /boost 深度攻坚会话',
  boost_controller_dispatched: '投递 /boost 攻坚任务给总控',
  draft_window_created: '预建空白斜杠命令窗口',
  draft_window_fallback: '空白预建降级为复制纯净正文',
  boost_relayed: '外部 /boost 成果汇回总控',
  boost_relay_deliver_failed: '外部 /boost 成果直发总控失败',
  sidecar_recycled_on_install: '升级自动重启旧看板进程',
  release_snapshot_created: '创建实装发布前快照',
  release_rollback_executed: '执行插件版本回滚',
  release_installed: '插件版本安装完成',
});

const FLIGHT_SOURCE_LABELS = Object.freeze({
  hook: '钩子',
  sidecar: '看板',
  release: '安装',
  core: '核心',
});

export function summarizeDiagnosticsBadge(summary) {
  if (!summary || typeof summary !== 'object') {
    return { text: '未加载', badgeClass: 'badge-muted' };
  }
  const errs = Number(summary.byLevel?.error || 0);
  const warns = Number(summary.byLevel?.warn || 0);
  if (errs > 0) {
    return { text: `${errs} 错误 / ${warns} 警告`, badgeClass: 'badge-danger' };
  }
  if (warns > 0) {
    return { text: `0 错误 / ${warns} 警告`, badgeClass: 'badge-warn' };
  }
  return { text: `运行正常 (${Number(summary.total || 0)} 条)`, badgeClass: 'badge-ok' };
}

export function formatFlightEventRow(ev) {
  const ts = String(ev?.ts || '');
  const timeLabel = ts.length >= 19 ? ts.slice(11, 19) : ts || '-';
  const level = ev?.level === 'error' || ev?.level === 'warn' ? ev.level : 'info';
  const levelText = level === 'error' ? '错误' : level === 'warn' ? '警告' : '记录';
  const levelClass = level === 'error' ? 'badge-danger' : level === 'warn' ? 'badge-warn' : 'badge-muted';
  const srcKey = String(ev?.source || 'core').toLowerCase();
  const srcLabel = FLIGHT_SOURCE_LABELS[srcKey] || ev?.source || '核心';
  const evCode = String(ev?.event || 'event');
  const humanTitle = FLIGHT_EVENT_TITLES[evCode] || evCode;
  const metaParts = [srcLabel];
  if (ev?.conv) metaParts.push(`#${ev.conv}`);
  if (Number.isFinite(ev?.durationMs)) metaParts.push(`${ev.durationMs}ms`);
  return {
    timeLabel,
    level,
    levelText,
    levelClass,
    eventCode: evCode,
    title: `${humanTitle} (${metaParts.join(' | ')})`,
    message: ev?.message || '',
    detailText: ev?.detail ? JSON.stringify(ev.detail, null, 2) : '',
  };
}

export function formatFocusGateBadge(focus) {
  const mode = focus?.mode || 'idle';
  if (mode === 'in_flight') {
    return { text: '回复中 (免打扰)', badgeClass: 'badge-warn' };
  }
  if (mode === 'focused') {
    const sec = Number(focus?.remainingCooldownSec || 0);
    return { text: `对话免打扰 (${sec}s)`, badgeClass: 'badge-warn' };
  }
  return { text: '可随时提醒', badgeClass: 'badge-ok' };
}

export function formatInboxPriorityClass(priority) {
  const p = String(priority || 'P2').toUpperCase();
  if (p === 'P0') return 'badge-danger';
  if (p === 'P1') return 'badge-warn';
  return 'badge-muted';
}

export function summarizeExecutionSurfaces(surfaces) {
  const s = surfaces && typeof surfaces === 'object' ? surfaces : {};
  const swarmAlive = (s.swarm?.members || []).filter((m) => m.state !== 'killed').length;
  const subagents = Array.isArray(s.subagents) ? s.subagents.length : 0;
  const workflows = Array.isArray(s.workflows) ? s.workflows.length : 0;
  const topLevel = Array.isArray(s.topLevel) ? s.topLevel.length : 0;
  return {
    swarm: swarmAlive,
    subagents,
    workflows,
    topLevel,
    hiddenTotal: swarmAlive + subagents + workflows,
    totalActive: swarmAlive + subagents + workflows + topLevel,
    sidebarWarning: topLevel >= 3,
  };
}

export function formatBoostPipelineSummary(pipeline) {
  if (!pipeline || typeof pipeline !== 'object') return null;
  const topCount = Number(pipeline.topCount || (Array.isArray(pipeline.stages) ? pipeline.stages.length : 0));
  const totalWorkers = Number(pipeline.totalWorkers || topCount || 0);
  const running = Number(pipeline.runningWorkers || 0);
  const totalSteps = Number(pipeline.totalSteps || 0);
  const parts = [];
  if (topCount > 0) parts.push(`${topCount} 路深挖`);
  if (totalWorkers > topCount) parts.push(`${totalWorkers} 子节点`);
  if (totalSteps > 0) parts.push(`${totalSteps} 步`);
  const badgeText = running > 0 ? `BOOST 运行中 (${running})` : 'BOOST 管线';
  return {
    active: running > 0,
    running,
    badgeText,
    badgeClass: running > 0 ? 'badge-boost' : 'badge-muted',
    summaryLine: parts.join(' | ') || 'Boost 深度管线',
  };
}

export function formatBoostStatusBadge({
  boostActivated = false,
  boostIntended = false,
  boostPipeline = null,
  running = false,
} = {}) {
  const pipeSum = formatBoostPipelineSummary(boostPipeline);
  if (boostActivated || pipeSum) {
    const activeCount = pipeSum ? Number(pipeSum.running || 0) : 0;
    const badgeText =
      activeCount > 0
        ? `BOOST 已激活 (${activeCount})`
        : running
          ? 'BOOST 已激活'
          : 'BOOST 已激活';
    return {
      state: 'activated',
      badgeText,
      badgeClass: 'badge-boost',
      hint: '',
      summaryLine: pipeSum ? pipeSum.summaryLine : '',
    };
  }
  if (boostIntended) {
    return {
      state: 'intended',
      badgeText: '未激活(纯文本)',
      badgeClass: 'badge-warn',
      hint: '仅检测到纯文本 /boost（芯片未激活）：请打开窗口在输入框输入 / 手选 boost 芯片后再发送。',
      summaryLine: '',
    };
  }
  return null;
}

const UI_LEADING_SLASH_RE = /^\/(?:boost|plan|teamwork|goal)(?=$|[\s:：])[:：\s]*/i;

export function stripLeadingSlashPrefix(text, slashPrefix = '') {
  let out = String(text || '').trim();
  const cleanPrefix = String(slashPrefix || '').trim().toLowerCase();
  while (out) {
    const prev = out;
    if (cleanPrefix && out.toLowerCase().startsWith(cleanPrefix)) {
      const rest = out.slice(cleanPrefix.length);
      if (!rest || /^[\s:：]/.test(rest)) {
        out = rest.replace(/^[\s:：]+/, '').trim();
      }
    }
    if (out === prev && UI_LEADING_SLASH_RE.test(out)) {
      out = out.replace(UI_LEADING_SLASH_RE, '').trim();
    }
    if (out === prev || out.length >= prev.length) break;
  }
  return out;
}

export function buildLearnRequestPrompt({ target = 'controller' } = {}) {
  const scopeLine =
    target === 'session'
      ? '请结合本专职会话近期用户纠偏、排障根因与可复用避坑点，直接执行结构化经验复盘（本指令自包含，无需触发 UI 斜杠芯片）：'
      : '请结合本总控会话近期用户纠偏、排障根因与子任务上报的阶段经验候选，直接执行结构化经验复盘（本指令自包含，无需触发 UI 斜杠芯片）：';
  return (
    `[CT_LEARN_REQUEST] ${scopeLine}\n` +
    `1. 回顾近期反复踩坑、用户明确纠正的约定、根因结论以及【可沉淀经验候选】；\n` +
    `2. 若确有高价值可复用经验，请产出精简 learning_proposal.md 提案（设置 request_feedback=true 供我审批，优先落入当前工作区 .agents/rules/ 或 .agents/skills/）；\n` +
    `3. 严禁未经审批直接修改 AGENTS.md、.agents/rules/、.agents/skills/ 或全局配置；\n` +
    `4. 若无新的可复用经验，请直接简明说明无需变更。`
  );
}

export function buildOfflineControllerBoostPrompt({
  topic = '',
  prompt = '',
  slashPrefix = '/boost',
  model = '',
  lockText = '纯离线无锁',
  workstreamId = '',
  registryRelPath = '.agents/SESSION-REGISTRY.md',
  controllerBoostActivated = false,
} = {}) {
  const cmd = String(slashPrefix || '/boost').trim() || '/boost';
  const cleanBody = stripLeadingSlashPrefix(prompt, cmd);
  const cleanTopic = String(topic || '').trim();
  const headerTag = workstreamId
    ? `分支 ${workstreamId}`
    : cleanTopic
      ? `任务「${cleanTopic}」`
      : '专项攻坚任务';
  const chipHint =
    cmd === '/boost' && controllerBoostActivated
      ? '当前总控已点亮 /boost 芯片，请直接利用深度攻坚能力推进。'
      : `若需在总控窗口使用原生 ${cmd} 芯片，请先手动输入 / 点选对应芯片；无人值守期间请直接按双轮复核协议执行。`;
  return (
    `[CT_BOOST_DISPATCH] 请在总控会话内无人值守执行 ${headerTag}（模式：${cmd}${model ? `，建议模型：${model}` : ''}）：\n` +
    `- ${chipHint}\n` +
    `- 直接通过 invoke_subagent（务必显式传入 Model="inherit"，避免回落被禁用的 flash）、原生 swarm（显式传 model）或 run_workflow 真实落地；插件技能可显式指示 read_file 对应 SKILL.md 路径激活。\n` +
    `- 资源锁边界：${lockText}；完成后同步更新 ${registryRelPath}，严禁私改 AGENTS.md / .agents/rules/ / .agents/skills/。\n\n` +
    `${cleanTopic && !cleanBody.includes(cleanTopic) ? `【任务主题】：${cleanTopic}\n` : ''}` +
    `${cleanBody}`
  );
}

export function formatRoadmapStatusBadge(effectiveStatus) {
  switch (String(effectiveStatus || 'planned').toLowerCase()) {
    case 'ready':
      return { text: '就绪可做', badgeClass: 'badge-ok' };
    case 'active':
      return { text: '进行中', badgeClass: 'badge-warn' };
    case 'blocked':
      return { text: '等待前置', badgeClass: 'badge-danger' };
    case 'verified':
      return { text: '已验证', badgeClass: 'badge-ok' };
    case 'done':
      return { text: '已完成', badgeClass: 'badge-muted' };
    default:
      return { text: '待开始', badgeClass: 'badge-muted' };
  }
}

export function formatIsolationLabel(mode) {
  if (mode === 'branch') return '独立分支克隆';
  if (mode === 'inherit') return '共享当前目录';
  return '独立工作树';
}

export function formatCollabLabel(mode) {
  if (mode === 'workflow_pipeline') return '工作流串联';
  if (mode === 'handoff_file') return '交接文件传递';
  if (mode === 'solo') return '独立完成';
  return 'Swarm 组内沟通';
}

export const MODEL_SELECT_GROUPS = Object.freeze([
  {
    label: '双阶段编排',
    options: [{ value: 'Orchestrator', label: 'Orchestrator' }],
  },
  {
    label: 'Gemini 4 单模型',
    options: [
      { value: 'Gemini 4 Neon', label: 'Gemini 4 Neon' },
      { value: 'Gemini 4 Carbon', label: 'Gemini 4 Carbon' },
      { value: 'Gemini 4 Hydrogen', label: 'Gemini 4 Hydrogen' },
    ],
  },
]);

export const COMPATIBLE_MODEL_GROUP = Object.freeze({
  label: 'Claude 与 GPT 订阅模型',
  options: [
    { value: 'Claude Opus 5.5', label: 'Claude Opus 5.5' },
    { value: 'Claude Sonnet 5.5', label: 'Claude Sonnet 5.5' },
    { value: 'GPT-OSS 120B', label: 'GPT-OSS 120B' },
  ],
});

export const THINKING_LABELS = Object.freeze({
  auto: '自动默认 Auto',
  max: '极限推理 Max',
  xhigh: '超高 Extra High',
  high: '高思考 High',
  medium: '中思考 Medium',
  low: '低思考 Low',
  minimal: '极简 Minimal',
  off: '不思考 Off',
});

export function getThinkingOptionsForModel(modelKey) {
  const key = String(modelKey ?? '').trim();
  if (!key) {
    return [{ value: '', label: '继承全局' }];
  }
  const lower = key.toLowerCase();
  if (lower === 'gemini 4 neon' || lower === 'gemini 4 hydrogen') {
    return [
      { value: 'xhigh', label: THINKING_LABELS.xhigh },
      { value: 'high', label: THINKING_LABELS.high },
      { value: 'medium', label: THINKING_LABELS.medium },
      { value: 'low', label: THINKING_LABELS.low },
    ];
  }
  if (lower === 'gemini 4 carbon' || lower === 'claude opus 5.5' || lower === 'claude sonnet 5.5') {
    return [
      { value: 'high', label: THINKING_LABELS.high },
      { value: 'medium', label: THINKING_LABELS.medium },
      { value: 'low', label: THINKING_LABELS.low },
    ];
  }
  if (lower === 'gpt-oss 120b') {
    return [{ value: 'medium', label: THINKING_LABELS.medium }];
  }
  return [
    { value: 'auto', label: THINKING_LABELS.auto },
    { value: 'max', label: THINKING_LABELS.max },
    { value: 'xhigh', label: THINKING_LABELS.xhigh },
    { value: 'high', label: THINKING_LABELS.high },
    { value: 'medium', label: THINKING_LABELS.medium },
    { value: 'low', label: THINKING_LABELS.low },
    { value: 'minimal', label: THINKING_LABELS.minimal },
    { value: 'off', label: THINKING_LABELS.off },
  ];
}

export function clampThinkingForModel(modelKey, wantTier) {
  const opts = getThinkingOptionsForModel(modelKey);
  const cleanTier = String(wantTier ?? '').trim().toLowerCase();
  if (opts.some((o) => o.value === cleanTier)) return cleanTier;
  // Intelligent semantic fallback across model families (e.g. max/xhigh -> high on Carbon)
  if ((cleanTier === 'max' || cleanTier === 'xhigh') && opts.some((o) => o.value === 'xhigh')) {
    return 'xhigh';
  }
  if ((cleanTier === 'max' || cleanTier === 'xhigh') && opts.some((o) => o.value === 'high')) {
    return 'high';
  }
  if ((cleanTier === 'minimal' || cleanTier === 'off') && opts.some((o) => o.value === 'low')) {
    return 'low';
  }
  return opts[0]?.value ?? '';
}

export function buildThinkingSelectOptionsHtml(modelKey) {
  return getThinkingOptionsForModel(modelKey)
    .map((o) => `<option value="${escHtml(o.value)}">${escHtml(o.label)}</option>`)
    .join('');
}

export const QUEUE_ROUTE_PRESETS = Object.freeze([
  { value: '只读速查', label: '只读速查' },
  { value: '常规开发', label: '常规开发' },
  { value: '疑难攻坚', label: '疑难攻坚' },
  { value: '集成验收', label: '集成验收' },
]);

const DEFAULT_ORCH_SPEC = Object.freeze({
  plannerModel: 'Gemini 4 Neon',
  plannerThinking: 'xhigh',
  executorModel: 'Gemini 4 Hydrogen',
  executorThinking: 'xhigh',
});

const LEGACY_ORCH_TO_SPEC = new Map([
  ['orchestrator', { ...DEFAULT_ORCH_SPEC }],
  ['orchestrator neon', { ...DEFAULT_ORCH_SPEC }],
  ['orchestrator (neon extra high)', { ...DEFAULT_ORCH_SPEC }],
  ['orchestrator (neon xhigh)', { ...DEFAULT_ORCH_SPEC }],
  ['orchestrator (gemini 4 neon extra high)', { ...DEFAULT_ORCH_SPEC }],
  ['orchestrator (gemini 4 neon xhigh)', { ...DEFAULT_ORCH_SPEC }],
  ['gemini-pro-orchestrator-neon', { ...DEFAULT_ORCH_SPEC }],
  ['orchestrator (neon)', { ...DEFAULT_ORCH_SPEC, plannerThinking: 'high' }],
  ['orchestrator (neon high)', { ...DEFAULT_ORCH_SPEC, plannerThinking: 'high' }],
  ['orchestrator (gemini 4 neon high)', { ...DEFAULT_ORCH_SPEC, plannerThinking: 'high' }],
  ['orchestrator (neon medium)', { ...DEFAULT_ORCH_SPEC, plannerThinking: 'medium' }],
  ['orchestrator (neon low)', { ...DEFAULT_ORCH_SPEC, plannerThinking: 'low' }],
  ['orchestrator (neon auto)', { ...DEFAULT_ORCH_SPEC, plannerThinking: 'auto' }],
  ['orchestrator carbon', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Carbon', plannerThinking: 'high' }],
  ['orchestrator (carbon)', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Carbon', plannerThinking: 'high' }],
  ['orchestrator (carbon high)', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Carbon', plannerThinking: 'high' }],
  ['orchestrator (gemini 4 carbon high)', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Carbon', plannerThinking: 'high' }],
  ['orchestrator (carbon medium)', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Carbon', plannerThinking: 'medium' }],
  ['orchestrator (carbon low)', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Carbon', plannerThinking: 'low' }],
  ['orchestrator (carbon auto)', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Carbon', plannerThinking: 'auto' }],
  ['gemini-pro-orchestrator', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Carbon', plannerThinking: 'high' }],
  ['orchestrator hydrogen', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Hydrogen', plannerThinking: 'xhigh' }],
  ['orchestrator (hydrogen)', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Hydrogen', plannerThinking: 'high' }],
  ['orchestrator (hydrogen xhigh)', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Hydrogen', plannerThinking: 'xhigh' }],
  ['orchestrator (hydrogen extra high)', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Hydrogen', plannerThinking: 'xhigh' }],
  ['orchestrator (hydrogen high)', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Hydrogen', plannerThinking: 'high' }],
  ['orchestrator (hydrogen medium)', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Hydrogen', plannerThinking: 'medium' }],
  ['orchestrator (hydrogen low)', { ...DEFAULT_ORCH_SPEC, plannerModel: 'Gemini 4 Hydrogen', plannerThinking: 'low' }],
]);

const LEGACY_SINGLE_TO_SPLIT = new Map([
  ['gemini 4 neon', { model: 'Gemini 4 Neon', thinking: 'xhigh' }],
  ['gemini 4 neon (xhigh)', { model: 'Gemini 4 Neon', thinking: 'xhigh' }],
  ['gemini 4 neon (extra high)', { model: 'Gemini 4 Neon', thinking: 'xhigh' }],
  ['gemini 4 neon extra high', { model: 'Gemini 4 Neon', thinking: 'xhigh' }],
  ['gemini 4 neon (high)', { model: 'Gemini 4 Neon', thinking: 'high' }],
  ['gemini 4 neon high', { model: 'Gemini 4 Neon', thinking: 'high' }],
  ['gemini 4 neon (medium)', { model: 'Gemini 4 Neon', thinking: 'medium' }],
  ['gemini 4 neon medium', { model: 'Gemini 4 Neon', thinking: 'medium' }],
  ['gemini 4 neon (low)', { model: 'Gemini 4 Neon', thinking: 'low' }],
  ['gemini 4 neon low', { model: 'Gemini 4 Neon', thinking: 'low' }],
  ['gemini 4 neon (minimal)', { model: 'Gemini 4 Neon', thinking: 'minimal' }],
  ['gemini 4 neon (auto)', { model: 'Gemini 4 Neon', thinking: 'auto' }],
  ['gemini-4-neon', { model: 'Gemini 4 Neon', thinking: 'auto' }],
  ['gemini-4-neon-xhigh', { model: 'Gemini 4 Neon', thinking: 'xhigh' }],
  ['gemini-4-neon-high', { model: 'Gemini 4 Neon', thinking: 'high' }],
  ['gemini-4-neon-medium', { model: 'Gemini 4 Neon', thinking: 'medium' }],
  ['gemini-4-neon-low', { model: 'Gemini 4 Neon', thinking: 'low' }],
  ['gemini 4 carbon', { model: 'Gemini 4 Carbon', thinking: 'high' }],
  ['gemini 4 carbon (high)', { model: 'Gemini 4 Carbon', thinking: 'high' }],
  ['gemini 4 carbon high', { model: 'Gemini 4 Carbon', thinking: 'high' }],
  ['gemini 4 carbon (medium)', { model: 'Gemini 4 Carbon', thinking: 'medium' }],
  ['gemini 4 carbon medium', { model: 'Gemini 4 Carbon', thinking: 'medium' }],
  ['gemini 4 carbon (low)', { model: 'Gemini 4 Carbon', thinking: 'low' }],
  ['gemini 4 carbon low', { model: 'Gemini 4 Carbon', thinking: 'low' }],
  ['gemini 4 carbon (auto)', { model: 'Gemini 4 Carbon', thinking: 'auto' }],
  ['gemini-4-carbon', { model: 'Gemini 4 Carbon', thinking: 'auto' }],
  ['gemini-4-carbon-high', { model: 'Gemini 4 Carbon', thinking: 'high' }],
  ['gemini-4-carbon-medium', { model: 'Gemini 4 Carbon', thinking: 'medium' }],
  ['gemini-4-carbon-low', { model: 'Gemini 4 Carbon', thinking: 'low' }],
  ['gemini 4 hydrogen', { model: 'Gemini 4 Hydrogen', thinking: 'xhigh' }],
  ['gemini 4 hydrogen (xhigh)', { model: 'Gemini 4 Hydrogen', thinking: 'xhigh' }],
  ['gemini 4 hydrogen (extra high)', { model: 'Gemini 4 Hydrogen', thinking: 'xhigh' }],
  ['gemini 4 hydrogen extra high', { model: 'Gemini 4 Hydrogen', thinking: 'xhigh' }],
  ['gemini 4 hydrogen (high)', { model: 'Gemini 4 Hydrogen', thinking: 'high' }],
  ['gemini 4 hydrogen high', { model: 'Gemini 4 Hydrogen', thinking: 'high' }],
  ['gemini 4 hydrogen (medium)', { model: 'Gemini 4 Hydrogen', thinking: 'medium' }],
  ['gemini 4 hydrogen medium', { model: 'Gemini 4 Hydrogen', thinking: 'medium' }],
  ['gemini 4 hydrogen (low)', { model: 'Gemini 4 Hydrogen', thinking: 'low' }],
  ['gemini 4 hydrogen low', { model: 'Gemini 4 Hydrogen', thinking: 'low' }],
  ['gemini 4 hydrogen (minimal)', { model: 'Gemini 4 Hydrogen', thinking: 'minimal' }],
  ['gemini 4 hydrogen (auto)', { model: 'Gemini 4 Hydrogen', thinking: 'auto' }],
  ['gemini-4-hydrogen', { model: 'Gemini 4 Hydrogen', thinking: 'auto' }],
  ['gemini-4-hydrogen-xhigh', { model: 'Gemini 4 Hydrogen', thinking: 'xhigh' }],
  ['gemini-4-hydrogen-high', { model: 'Gemini 4 Hydrogen', thinking: 'high' }],
  ['gemini-4-hydrogen-medium', { model: 'Gemini 4 Hydrogen', thinking: 'medium' }],
  ['gemini-4-hydrogen-low', { model: 'Gemini 4 Hydrogen', thinking: 'low' }],
  ['claude opus 5.5', { model: 'Claude Opus 5.5', thinking: 'high' }],
  ['claude opus 5.5 (max)', { model: 'Claude Opus 5.5', thinking: 'max' }],
  ['claude opus 5.5 (high)', { model: 'Claude Opus 5.5', thinking: 'high' }],
  ['claude opus 5.5 (medium)', { model: 'Claude Opus 5.5', thinking: 'medium' }],
  ['claude opus 5.5 (low)', { model: 'Claude Opus 5.5', thinking: 'low' }],
  ['claude opus 5.5 (off)', { model: 'Claude Opus 5.5', thinking: 'off' }],
  ['claude opus 5.5 (auto)', { model: 'Claude Opus 5.5', thinking: 'auto' }],
  ['claude-opus-5-5-high', { model: 'Claude Opus 5.5', thinking: 'high' }],
  ['claude-opus-5-5-medium', { model: 'Claude Opus 5.5', thinking: 'medium' }],
  ['claude-opus-5-5-low', { model: 'Claude Opus 5.5', thinking: 'low' }],
  ['claude sonnet 5.5', { model: 'Claude Sonnet 5.5', thinking: 'high' }],
  ['claude sonnet 5.5 (high)', { model: 'Claude Sonnet 5.5', thinking: 'high' }],
  ['claude sonnet 5.5 (medium)', { model: 'Claude Sonnet 5.5', thinking: 'medium' }],
  ['claude sonnet 5.5 (low)', { model: 'Claude Sonnet 5.5', thinking: 'low' }],
  ['claude sonnet 5.5 (off)', { model: 'Claude Sonnet 5.5', thinking: 'off' }],
  ['claude sonnet 5.5 (auto)', { model: 'Claude Sonnet 5.5', thinking: 'auto' }],
  ['claude-sonnet-5-5-high', { model: 'Claude Sonnet 5.5', thinking: 'high' }],
  ['claude-sonnet-5-5-medium', { model: 'Claude Sonnet 5.5', thinking: 'medium' }],
  ['claude-sonnet-5-5-low', { model: 'Claude Sonnet 5.5', thinking: 'low' }],
  ['gpt-oss 120b', { model: 'GPT-OSS 120B', thinking: 'medium' }],
  ['gpt-oss 120b (medium)', { model: 'GPT-OSS 120B', thinking: 'medium' }],
  ['gpt-oss 120b (high)', { model: 'GPT-OSS 120B', thinking: 'high' }],
  ['gpt-oss 120b (low)', { model: 'GPT-OSS 120B', thinking: 'low' }],
  ['gpt-oss 120b (auto)', { model: 'GPT-OSS 120B', thinking: 'auto' }],
]);

const ALL_LEGACY_ORCH_SORTED = [...LEGACY_ORCH_TO_SPEC.entries()].sort(
  (a, b) => b[0].length - a[0].length
);
const ALL_LEGACY_SINGLE_SORTED = [...LEGACY_SINGLE_TO_SPLIT.entries()].sort(
  (a, b) => b[0].length - a[0].length
);

export function parseOrchestratorSpec(rawVal) {
  const clean = String(rawVal ?? '').replace(/^`+|`+$/g, '').trim();
  if (!clean) return null;
  if (clean.includes('+')) return null;

  const pairMatch = clean.match(/^Orchestrator\s*\((.+?)\s*->\s*(.+)\)\s*$/i);
  if (pairMatch) {
    const pSplit = splitModelAndThinking(pairMatch[1].trim());
    const eSplit = splitModelAndThinking(pairMatch[2].trim());
    const pModel = pSplit.model || DEFAULT_ORCH_SPEC.plannerModel;
    const eModel = eSplit.model || DEFAULT_ORCH_SPEC.executorModel;
    return {
      plannerModel: pModel,
      plannerThinking: clampThinkingForModel(pModel, pSplit.thinking || 'xhigh'),
      executorModel: eModel,
      executorThinking: clampThinkingForModel(eModel, eSplit.thinking || 'xhigh'),
    };
  }

  const lower = clean.toLowerCase();
  if (LEGACY_ORCH_TO_SPEC.has(lower)) {
    return { ...LEGACY_ORCH_TO_SPEC.get(lower) };
  }

  const beforeFullWidthParen = clean.replace(/\s*（[\s\S]*$/, '').trim();
  if (beforeFullWidthParen && beforeFullWidthParen !== clean) {
    const hit = LEGACY_ORCH_TO_SPEC.get(beforeFullWidthParen.toLowerCase());
    if (hit) return { ...hit };
  }

  if (/[\u4e00-\u9fff；，]/.test(clean)) {
    for (const [legacyKey, spec] of ALL_LEGACY_ORCH_SORTED) {
      if (lower.includes(legacyKey)) return { ...spec };
    }
  }
  return null;
}

export function composeOrchestratorSpec({
  plannerModel = 'Gemini 4 Neon',
  plannerThinking = 'xhigh',
  executorModel = 'Gemini 4 Hydrogen',
  executorThinking = 'xhigh',
} = {}) {
  const pMod = String(plannerModel || 'Gemini 4 Neon').trim();
  const eMod = String(executorModel || 'Gemini 4 Hydrogen').trim();
  const pTh = clampThinkingForModel(pMod, plannerThinking);
  const eTh = clampThinkingForModel(eMod, executorThinking);

  const isDefaultExec = eMod.toLowerCase() === 'gemini 4 hydrogen' && eTh === 'xhigh';
  if (isDefaultExec) {
    if (pMod.toLowerCase() === 'gemini 4 neon' && pTh === 'xhigh') {
      return 'Orchestrator (Neon Extra High)';
    }
    if (pMod.toLowerCase() === 'gemini 4 carbon' && pTh === 'high') {
      return 'Orchestrator (Carbon)';
    }
  }
  const pFull = composeModelWithThinking(pMod, pTh);
  const eFull = composeModelWithThinking(eMod, eTh);
  return `Orchestrator (${pFull} -> ${eFull})`;
}

export function splitModelAndThinking(rawVal) {
  const clean = String(rawVal ?? '').replace(/^`+|`+$/g, '').trim();
  if (!clean) return { model: '', thinking: '' };

  const orch = parseOrchestratorSpec(clean);
  if (orch) {
    return {
      model: 'Orchestrator',
      thinking: orch.plannerThinking,
      orchestrator: orch,
    };
  }

  const matchSingle = (cand) => {
    const lower = cand.toLowerCase();
    if (LEGACY_SINGLE_TO_SPLIT.has(lower)) return { ...LEGACY_SINGLE_TO_SPLIT.get(lower) };
    return null;
  };
  const exact = matchSingle(clean);
  if (exact) return exact;

  const beforeFullWidthParen = clean.replace(/\s*（[\s\S]*$/, '').trim();
  if (beforeFullWidthParen && beforeFullWidthParen !== clean) {
    const hitBefore = matchSingle(beforeFullWidthParen);
    if (hitBefore) return hitBefore;
  }

  if (/[\u4e00-\u9fff；，]/.test(clean)) {
    const runningOnMatch = clean.match(/运行于\s*([A-Za-z0-9 ()_.-]+)/);
    if (runningOnMatch) {
      const hitRun = matchSingle(runningOnMatch[1].trim());
      if (hitRun) return hitRun;
    }
    const lowerClean = clean.toLowerCase();
    for (const [legacyKey, splitObj] of ALL_LEGACY_SINGLE_SORTED) {
      if (lowerClean.includes(legacyKey)) return { ...splitObj };
    }
  }

  // Custom model with optional trailing thinking suffix like "claude-sonnet-4-6 (High)" or "anthropic/claude-opus-4-6 (High)"
  if (!clean.includes('+') && !/\s\/\s/.test(clean) && !clean.startsWith('/')) {
    const tailTier = clean.match(
      /^(.+?)\s*\((auto|off|minimal|low|medium|high|xhigh|extra[\s_-]*high|max)\)\s*$/i
    );
    if (tailTier) {
      const rawTier = tailTier[2].toLowerCase();
      const normTier = rawTier.startsWith('extra') ? 'xhigh' : rawTier;
      return { model: tailTier[1].trim(), thinking: normTier };
    }
  }

  return { model: clean, thinking: '' };
}

export function composeModelWithThinking(modelName, thinkingTier = '') {
  const m = String(modelName ?? '').trim();
  if (!m) return '';
  const lower = m.toLowerCase();
  if (lower === 'orchestrator') {
    return composeOrchestratorSpec({ plannerThinking: thinkingTier || 'xhigh' });
  }
  const t = clampThinkingForModel(m, thinkingTier);

  const canonicalBaseMap = new Map([
    ['gemini 4 neon', 'Gemini 4 Neon'],
    ['gemini 4 hydrogen', 'Gemini 4 Hydrogen'],
    ['gemini 4 carbon', 'Gemini 4 Carbon'],
    ['claude opus 5.5', 'Claude Opus 5.5'],
    ['claude sonnet 5.5', 'Claude Sonnet 5.5'],
    ['gpt-oss 120b', 'GPT-OSS 120B'],
  ]);
  const suffixMap = {
    auto: 'Auto',
    max: 'Max',
    xhigh: 'XHigh',
    high: 'High',
    medium: 'Medium',
    low: 'Low',
    minimal: 'Minimal',
    off: 'Off',
  };

  if (canonicalBaseMap.has(lower)) {
    const base = canonicalBaseMap.get(lower);
    const sfx = suffixMap[t] || 'High';
    return `${base} (${sfx})`;
  }

  if (!t || t === 'auto') return m;
  if (/\((?:auto|off|minimal|low|medium|high|xhigh|extra[\s_-]*high|max)\)\s*$/i.test(m)) return m;
  return suffixMap[t] ? `${m} (${suffixMap[t]})` : m;
}

export function formatModelDisplay(rawVal) {
  const clean = String(rawVal ?? '').replace(/^`+|`+$/g, '').trim();
  if (!clean || clean === '-') return '-';
  const orch = parseOrchestratorSpec(clean);
  if (orch) {
    const pShort = orch.plannerModel.replace(/^Gemini 4\s+/i, '');
    const eShort = orch.executorModel.replace(/^Gemini 4\s+/i, '');
    const pLabel = THINKING_LABELS[orch.plannerThinking] || orch.plannerThinking;
    const eLabel = THINKING_LABELS[orch.executorThinking] || orch.executorThinking;
    return `Orchestrator | 规划 ${pShort} / ${pLabel} -> 执行 ${eShort} / ${eLabel}`;
  }
  const sp = splitModelAndThinking(clean);
  if (!sp.model) return clean;
  if (!sp.thinking) return sp.model;
  const tLabel = THINKING_LABELS[sp.thinking] || sp.thinking;
  return `${sp.model} / ${tLabel}`;
}

export function canonicalizePresetModel(rawVal) {
  return splitModelAndThinking(rawVal).model;
}

export function canonicalizeQueueRoute(rawVal) {
  const clean = String(rawVal ?? '').trim();
  if (!clean) return '常规开发';
  const hitExact = QUEUE_ROUTE_PRESETS.find((p) => p.value === clean);
  if (hitExact) return hitExact.value;
  if (/^L1\b|只读|扫描|速查/i.test(clean)) return '只读速查';
  if (/^L2\b|常规开发/i.test(clean)) return '常规开发';
  if (/^L3\b|攻坚|深推/i.test(clean)) return '疑难攻坚';
  if (/^L4\b|集成|发布|验收/i.test(clean)) return '集成验收';
  return clean;
}

export function getEffectiveModelGroups(guardPolicy = 'compatible') {
  if (guardPolicy === 'compatible') {
    return [...MODEL_SELECT_GROUPS, COMPATIBLE_MODEL_GROUP];
  }
  return [...MODEL_SELECT_GROUPS];
}

export function buildSubModelSelectOptionsHtml({
  guardPolicy = 'compatible',
  extraModels = [],
} = {}) {
  const groups = getEffectiveModelGroups(guardPolicy).filter((g) => g.label !== '双阶段编排');
  const parts = [];
  const presetLower = new Set();
  for (const grp of groups) {
    parts.push(`<optgroup label="${escHtml(grp.label)}">`);
    for (const opt of grp.options) {
      presetLower.add(opt.value.toLowerCase());
      parts.push(`<option value="${escHtml(opt.value)}">${escHtml(opt.label)}</option>`);
    }
    parts.push('</optgroup>');
  }
  const extras = (Array.isArray(extraModels) ? extraModels : [])
    .map((m) => String(m || '').trim())
    .filter((m) => m && !presetLower.has(m.toLowerCase()));
  if (extras.length > 0) {
    parts.push('<optgroup label="已添加模型">');
    for (const m of extras) {
      parts.push(`<option value="${escHtml(m)}">${escHtml(m)}</option>`);
    }
    parts.push('</optgroup>');
  }
  return parts.join('');
}

export function buildModelSelectOptionsHtml({
  mode = 'standard',
  inheritLabel = '继承全局设置',
  extraModels = [],
  guardPolicy = 'compatible',
} = {}) {
  const parts = [];
  if (mode === 'inherit') {
    parts.push(`<option value="" data-inherit-opt="1">${escHtml(inheritLabel)}</option>`);
  }
  if (mode === 'route') {
    parts.push('<optgroup label="任务类型">');
    for (const opt of QUEUE_ROUTE_PRESETS) {
      parts.push(`<option value="${escHtml(opt.value)}">${escHtml(opt.label)}</option>`);
    }
    parts.push('</optgroup>');
    parts.push('<optgroup label="自定义"><option value="__custom__">自定义说明...</option></optgroup>');
    return parts.join('');
  }

  const groups = getEffectiveModelGroups(guardPolicy);
  const presetLower = new Set();
  for (const grp of groups) {
    parts.push(`<optgroup label="${escHtml(grp.label)}">`);
    for (const opt of grp.options) {
      presetLower.add(opt.value.toLowerCase());
      parts.push(`<option value="${escHtml(opt.value)}">${escHtml(opt.label)}</option>`);
    }
    parts.push('</optgroup>');
  }

  const extras = (Array.isArray(extraModels) ? extraModels : [])
    .map((m) => String(m || '').trim())
    .filter((m) => m && !presetLower.has(m.toLowerCase()));
  if (extras.length > 0) {
    parts.push('<optgroup label="已添加模型">');
    for (const m of extras) {
      parts.push(`<option value="${escHtml(m)}">${escHtml(m)}</option>`);
    }
    parts.push('</optgroup>');
  }

  parts.push('<optgroup label="其他模型"><option value="__custom__">其他模型名称...</option></optgroup>');
  return parts.join('');
}

export function resolveModelSelectState(
  rawVal,
  { mode = 'standard', extraModels = [], guardPolicy = 'compatible', fallback = '' } = {}
) {
  const raw = String(rawVal ?? '').replace(/^`+|`+$/g, '').trim();
  if (mode === 'inherit' && !raw) {
    return {
      selectValue: '',
      customValue: '',
      showCustom: false,
      thinkingValue: '',
      orchestrator: null,
    };
  }
  if (mode === 'route') {
    const target = canonicalizeQueueRoute(raw || fallback || '常规开发');
    const hit = QUEUE_ROUTE_PRESETS.find((p) => p.value.toLowerCase() === target.toLowerCase());
    if (hit) {
      return { selectValue: hit.value, customValue: '', showCustom: false, thinkingValue: '', orchestrator: null };
    }
    return { selectValue: '__custom__', customValue: raw || target, showCustom: true, thinkingValue: '', orchestrator: null };
  }

  const split = splitModelAndThinking(raw || fallback || 'Orchestrator (Neon Extra High)');
  if (split.model === 'Orchestrator' && split.orchestrator) {
    return {
      selectValue: 'Orchestrator',
      customValue: '',
      showCustom: false,
      thinkingValue: split.orchestrator.plannerThinking,
      orchestrator: { ...split.orchestrator },
    };
  }

  const target = split.model;
  const lower = target.toLowerCase();
  const groups = getEffectiveModelGroups(guardPolicy);

  for (const grp of groups) {
    const hit = grp.options.find((o) => o.value.toLowerCase() === lower);
    if (hit) {
      return {
        selectValue: hit.value,
        customValue: '',
        showCustom: false,
        thinkingValue: clampThinkingForModel(hit.value, split.thinking),
        orchestrator: null,
      };
    }
  }
  for (const ex of Array.isArray(extraModels) ? extraModels : []) {
    const cleanEx = String(ex || '').trim();
    if (cleanEx && cleanEx.toLowerCase() === lower) {
      return {
        selectValue: cleanEx,
        customValue: '',
        showCustom: false,
        thinkingValue: clampThinkingForModel(cleanEx, split.thinking || 'auto'),
        orchestrator: null,
      };
    }
  }
  return {
    selectValue: '__custom__',
    customValue: split.thinking && !raw.includes('+') ? split.model : raw || target,
    showCustom: true,
    thinkingValue: split.thinking ? clampThinkingForModel('__custom__', split.thinking) : 'auto',
    orchestrator: null,
  };
}

export const DIAG_REPORT_CACHE_TTL_MS = 15000;

export function getFreshDiagnosticReport(
  cacheState,
  { workspace = '', stateSig = '', nowMs = Date.now(), ttlMs = DIAG_REPORT_CACHE_TTL_MS } = {}
) {
  if (!cacheState || !cacheState.lastDiagReport || typeof cacheState.lastDiagReport.markdown !== 'string') {
    return null;
  }
  if (!cacheState.lastDiagReport.markdown.trim()) return null;
  if (String(cacheState.lastDiagReportWs || '') !== String(workspace || '')) return null;
  if (String(cacheState.lastDiagReportSig || '') !== String(stateSig || '')) return null;
  const fetchedAt = Number(cacheState.lastDiagReportAt || 0);
  if (!Number.isFinite(fetchedAt) || fetchedAt <= 0) return null;
  const ageMs = nowMs - fetchedAt;
  if (ageMs < 0 || ageMs > ttlMs) return null;
  return cacheState.lastDiagReport;
}
