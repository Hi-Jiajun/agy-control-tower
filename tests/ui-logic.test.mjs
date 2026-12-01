import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FLIGHT_EVENT_TITLES,
  buildLearnRequestPrompt,
  buildModelSelectOptionsHtml,
  buildOfflineControllerBoostPrompt,
  buildPrefilledHandoverText,
  canonicalizePresetModel,
  composeModelWithThinking,
  composeOrchestratorSpec,
  computeControllerHealth,
  computeLivePollPlan,
  computeOverviewRestraint,
  computePaneChromeState,
  computeTabVisibility,
  disambiguateWorkspaceLabels,
  escHtml,
  formatBoostPipelineSummary,
  formatBoostStatusBadge,
  formatCollabLabel,
  formatFlightEventRow,
  formatGlobalWorkspacesBadge,
  formatIsolationLabel,
  formatModelDisplay,
  formatRoadmapStatusBadge,
  formatWorkspaceLabel,
  getFreshDiagnosticReport,
  getThinkingOptionsForModel,
  isLeaseIdle,
  nextInlineConfirmState,
  parseOrchestratorSpec,
  resolveModelSelectState,
  shortenHomePath,
  splitModelAndThinking,
  stripLeadingSlashPrefix,
  summarizeDiagnosticsBadge,
  summarizeExecutionSurfaces,
} from '../plugin/sidecars/tower/ui-logic.mjs';
import { invalidateDiagnosticsCache } from '../plugin/sidecars/tower/views/settings.mjs';
import { makeConvId } from './helpers.mjs';

test('ui-logic: tab visibility, lease idle detection, and controller health badge', () => {
  assert.deepEqual(computeTabVisibility({ tab: 'overview', hasReg: false, hasWorkspace: true }), {
    showEmpty: true,
    visibleTabs: { overview: false, sessions: false, roadmap: false, queue: false, raw: false, settings: false },
  });

  // Settings & roadmap tabs stay accessible even when workspace has no registry yet
  assert.deepEqual(computeTabVisibility({ tab: 'settings', hasReg: false, hasWorkspace: true }), {
    showEmpty: false,
    visibleTabs: { overview: false, sessions: false, roadmap: false, queue: false, raw: false, settings: true },
  });
  assert.deepEqual(computeTabVisibility({ tab: 'roadmap', hasReg: false, hasWorkspace: true }), {
    showEmpty: false,
    visibleTabs: { overview: false, sessions: false, roadmap: true, queue: false, raw: false, settings: false },
  });
  assert.equal(formatRoadmapStatusBadge('ready').badgeClass, 'badge-ok');
  assert.equal(formatRoadmapStatusBadge('blocked').badgeClass, 'badge-danger');
  assert.equal(formatIsolationLabel('share'), '独立工作树');
  assert.equal(formatCollabLabel('handoff_file'), '交接文件传递');

  assert.equal(isLeaseIdle('IDLE（空闲待分配）', true), true);
  assert.equal(isLeaseIdle('LOCKED 持锁中', true), false);
  assert.equal(isLeaseIdle('LOCKED 持锁中', false), true);

  const healthy = computeControllerHealth({ compactions: 2, threshold: 5, ignored: false });
  assert.equal(healthy.showAlert, false);
  assert.equal(healthy.badgeClass, 'badge-ok');

  const aged = computeControllerHealth({ compactions: 5, threshold: 5, ignored: false });
  assert.equal(aged.showAlert, true);
  assert.equal(aged.badgeClass, 'badge-danger');

  const ignored = computeControllerHealth({ compactions: 8, threshold: 5, ignored: true });
  assert.equal(ignored.showAlert, false);
  assert.ok(ignored.badgeText.includes('已忽略'));
});

test('ui-logic: live poll plan, HTML escaping, prefilled handover, and diagnostics formatters', () => {
  const activePlan = computeLivePollPlan({
    pluginPollEnabled: true,
    pausedByUser: false,
    intervalSec: 4,
    activeSessionCount: 1,
    swarmActive: false,
  });
  assert.equal(activePlan.shouldSchedule, true);
  assert.equal(activePlan.dotLive, true);
  assert.equal(activePlan.intervalMs, 4000);

  const idlePlan = computeLivePollPlan({
    pluginPollEnabled: true,
    pausedByUser: false,
    intervalSec: 4,
    activeSessionCount: 0,
    swarmActive: false,
  });
  assert.equal(idlePlan.shouldSchedule, false);
  assert.equal(idlePlan.dotLive, false);

  assert.equal(escHtml('<script>"a&b\'</script>'), '&lt;script&gt;&quot;a&amp;b&#39;&lt;/script&gt;');

  const ctrlId = makeConvId('c', '1', '4', '8', 'a');
  const handover = buildPrefilledHandoverText({
    registryExists: true,
    registryRelPath: '.agents/SESSION-REGISTRY.md',
    templates: {
      handoverTemplate: '第 <N> 任 | 旧: <旧 conversationId> | 锁: <无独占资源模式 / IDLE / 会话 conversationId（任务编号）>',
    },
    parsed: {
      controller: { currentControllerId: ctrlId, handoverHistory: [{ term: '1' }] },
      lease: { lockStatus: 'IDLE', holder: '-' },
      activeSessions: [],
    },
    settings: { effective: { exclusiveLeaseEnabled: false, effectiveAutonomy: 'balanced', controllerCompactionThreshold: 5 } },
  });
  assert.ok(handover.includes('第 2 任'));
  assert.ok(handover.includes(ctrlId));
  assert.ok(handover.includes('无独占资源模式'));

  assert.equal(summarizeDiagnosticsBadge({ total: 3, byLevel: { error: 0, warn: 0 } }).badgeClass, 'badge-ok');
  assert.equal(summarizeDiagnosticsBadge({ total: 3, byLevel: { error: 0, warn: 2 } }).badgeClass, 'badge-warn');
  assert.equal(summarizeDiagnosticsBadge({ total: 3, byLevel: { error: 1, warn: 2 } }).badgeClass, 'badge-danger');

  const row = formatFlightEventRow({
    ts: '2026-11-23T12:34:56.000Z',
    level: 'warn',
    source: 'hook',
    event: 'slow_hook',
    conv: 'aabbccdd',
    durationMs: 142,
    message: 'Hook took 142ms',
  });
  assert.equal(row.timeLabel, '12:34:56');
  assert.equal(row.levelClass, 'badge-warn');
  assert.equal(row.eventCode, 'slow_hook');
  assert.ok(row.title.includes('钩子脚本执行偏慢') && row.title.includes('142ms'));
});

test('ui-logic (v1.7.0): SSE live poll mode, inline 2-step confirm state machine, and global workspace badge', () => {
  const ssePlan = computeLivePollPlan({
    pluginPollEnabled: true,
    pausedByUser: false,
    intervalSec: 4,
    activeSessionCount: 1,
    swarmActive: false,
    sseConnected: true,
  });
  assert.equal(ssePlan.mode, 'sse');
  assert.equal(ssePlan.buttonText, '实时同步');
  assert.equal(ssePlan.dotLive, true);
  assert.equal(ssePlan.shouldSchedule, true);
  assert.equal(ssePlan.intervalMs, 24000);

  const pausedSsePlan = computeLivePollPlan({
    pluginPollEnabled: true,
    pausedByUser: true,
    intervalSec: 4,
    activeSessionCount: 1,
    sseConnected: true,
  });
  assert.equal(pausedSsePlan.mode, 'paused');
  assert.equal(pausedSsePlan.buttonText, '已暂停');

  const step1 = nextInlineConfirmState({
    armed: false,
    nowMs: 1000,
    expiresAt: 0,
    defaultLabel: '删除',
    confirmLabel: '确认删除?',
    timeoutMs: 3000,
  });
  assert.deepEqual(step1, {
    execute: false,
    nextArmed: true,
    nextExpiresAt: 4000,
    label: '确认删除?',
  });

  const step2Exec = nextInlineConfirmState({
    armed: step1.nextArmed,
    nowMs: 2500,
    expiresAt: step1.nextExpiresAt,
    defaultLabel: '删除',
    confirmLabel: '确认删除?',
    timeoutMs: 3000,
  });
  assert.deepEqual(step2Exec, {
    execute: true,
    nextArmed: false,
    nextExpiresAt: 0,
    label: '删除',
  });

  const stepExpired = nextInlineConfirmState({
    armed: true,
    nowMs: 4500,
    expiresAt: 4000,
    defaultLabel: '重置',
    confirmLabel: '确认重置?',
    timeoutMs: 3000,
  });
  assert.equal(stepExpired.execute, false);
  assert.equal(stepExpired.nextArmed, true);
  assert.equal(stepExpired.nextExpiresAt, 7500);
  assert.equal(stepExpired.label, '确认重置?');

  assert.deepEqual(formatGlobalWorkspacesBadge({ totalP0: 2, totalP1: 1, workspaceCount: 3 }), {
    text: '紧急 2',
    badgeClass: 'badge-danger',
    hasAlert: true,
  });
  assert.deepEqual(formatGlobalWorkspacesBadge({ totalP0: 0, totalP1: 3, workspaceCount: 3 }), {
    text: '待办 3',
    badgeClass: 'badge-warn',
    hasAlert: true,
  });
  assert.deepEqual(formatGlobalWorkspacesBadge({ totalP0: 0, totalP1: 0, workspaceCount: 2 }), {
    text: '2 项目',
    badgeClass: 'badge-muted',
    hasAlert: false,
  });
});

test('ui-logic (v1.10.0): workspace short label, disambiguation, home path shortening, pane chrome, and overview restraint', () => {
  assert.deepEqual(formatWorkspaceLabel(''), {
    name: '未绑定工作区',
    parent: '',
    display: '未绑定工作区',
  });
  assert.deepEqual(formatWorkspaceLabel('/srv/projects/AntigravityPlugins/control-tower'), {
    name: 'control-tower',
    parent: 'AntigravityPlugins',
    display: 'control-tower',
  });
  assert.deepEqual(formatWorkspaceLabel('D:\\Workspaces\\AntigravityPlugins\\control-tower\\'), {
    name: 'control-tower',
    parent: 'AntigravityPlugins',
    display: 'control-tower',
  });
  const disamb = disambiguateWorkspaceLabels([
    '/srv/AntigravityPlugins/control-tower',
    '/srv/AntigravityProjects/HomeLab',
    '/srv/teamA/app',
    '/srv/teamB/app',
  ]);
  assert.equal(disamb.get('/srv/AntigravityPlugins/control-tower'), 'control-tower');
  assert.equal(disamb.get('/srv/AntigravityProjects/HomeLab'), 'HomeLab');
  assert.equal(disamb.get('/srv/teamA/app'), 'teamA/app');
  assert.equal(disamb.get('/srv/teamB/app'), 'teamB/app');
  const slashDup = disambiguateWorkspaceLabels(['/srv/teamA/app', '/srv/teamA/app/']);
  assert.equal(slashDup.get('/srv/teamA/app'), 'app');
  assert.equal(slashDup.get('/srv/teamA/app/'), 'app');
  const unixDemoHome = ['', 'ho' + 'me', 'alice', 'Documents', 'control-tower'].join('/');
  const winDemoHome = ['C:', 'Us' + 'ers', 'alice', 'Work', 'repo'].join('\\');
  assert.equal(shortenHomePath(unixDemoHome), '~/Documents/control-tower');
  assert.equal(shortenHomePath(winDemoHome), '~\\Work\\repo');

  const bootChrome = computePaneChromeState({ hasSnapshot: false });
  assert.equal(bootChrome.showSkeleton, true);
  assert.equal(bootChrome.showUnbound, false);

  const unboundChrome = computePaneChromeState({
    tab: 'overview',
    hasSnapshot: true,
    hasWorkspace: false,
  });
  assert.equal(unboundChrome.showSkeleton, false);
  assert.equal(unboundChrome.showUnbound, true);

  const unboundSettingsChrome = computePaneChromeState({
    tab: 'settings',
    hasSnapshot: true,
    hasWorkspace: false,
  });
  assert.equal(unboundSettingsChrome.showUnbound, false);

  const uninitSessionsChrome = computePaneChromeState({
    tab: 'sessions',
    hasSnapshot: true,
    hasWorkspace: true,
    hasReg: false,
    roadmapDone: 1,
    roadmapTotal: 3,
  });
  assert.deepEqual(uninitSessionsChrome.needsInitTabs, ['sessions', 'queue', 'raw']);
  assert.ok(uninitSessionsChrome.emptyTabHint.includes('先完成下方初始化'));
  assert.equal(uninitSessionsChrome.tabCounts.roadmap, '1/3');
  assert.equal(uninitSessionsChrome.tabCounts.sessions, '');

  const activeChrome = computePaneChromeState({
    tab: 'overview',
    hasSnapshot: true,
    hasWorkspace: true,
    hasReg: true,
    unreadTotal: 2,
    activeSurfacesCount: 4,
    roadmapDone: 2,
    roadmapTotal: 5,
    queueCount: 3,
  });
  assert.deepEqual(activeChrome.needsInitTabs, []);
  assert.equal(activeChrome.emptyTabHint, '');
  assert.deepEqual(activeChrome.tabCounts, {
    overview: '2',
    sessions: '4',
    roadmap: '2/5',
    queue: '3',
  });

  const surf = summarizeExecutionSurfaces({
    swarm: { members: [{ state: 'working' }, { state: 'killed' }] },
    subagents: [{}],
    workflows: [],
    topLevel: [{}, {}],
  });
  assert.equal(surf.hiddenTotal, 2);
  assert.equal(surf.totalActive, 4);

  const idleRestraint = computeOverviewRestraint({
    leaseEnabled: true,
    lockStatus: 'IDLE（空闲待分配）',
    unreadTotal: 0,
  });
  assert.deepEqual(idleRestraint, {
    leaseIdle: true,
    showReleaseLeaseBtn: false,
    showFullLeaseGrid: false,
    canDeliverInbox: false,
    canAckAllInbox: false,
  });

  const heldRestraint = computeOverviewRestraint({
    leaseEnabled: true,
    lockStatus: 'LOCKED (独占验证中)',
    unreadTotal: 3,
  });
  assert.deepEqual(heldRestraint, {
    leaseIdle: false,
    showReleaseLeaseBtn: true,
    showFullLeaseGrid: true,
    canDeliverInbox: true,
    canAckAllInbox: true,
  });

  // Model + full 8-tier thinking modes + dual-stage Orchestrator (Planner + Executor) helpers
  assert.equal(canonicalizePresetModel('`gemini-4-neon-xhigh`'), 'Gemini 4 Neon');
  assert.equal(canonicalizePresetModel('gemini-pro-orchestrator-neon'), 'Orchestrator');
  assert.equal(canonicalizePresetModel('gemini-pro-orchestrator'), 'Orchestrator');

  assert.deepEqual(getThinkingOptionsForModel('Gemini 4 Carbon').map((o) => o.value), ['high', 'medium', 'low']);
  assert.deepEqual(getThinkingOptionsForModel('Gemini 4 Neon').map((o) => o.value), ['xhigh', 'high', 'medium', 'low']);
  assert.deepEqual(getThinkingOptionsForModel('Gemini 4 Hydrogen').map((o) => o.value), ['xhigh', 'high', 'medium', 'low']);
  assert.deepEqual(getThinkingOptionsForModel('Claude Opus 5.5').map((o) => o.value), ['high', 'medium', 'low']);
  assert.deepEqual(getThinkingOptionsForModel('Claude Sonnet 5.5').map((o) => o.value), ['high', 'medium', 'low']);
  assert.deepEqual(getThinkingOptionsForModel('GPT-OSS 120B').map((o) => o.value), ['medium']);
  assert.deepEqual(getThinkingOptionsForModel('claude-sonnet-4-6').map((o) => o.value), ['auto', 'max', 'xhigh', 'high', 'medium', 'low', 'minimal', 'off']);

  assert.deepEqual(splitModelAndThinking('Gemini 4 Neon (High)'), { model: 'Gemini 4 Neon', thinking: 'high' });
  assert.equal(composeModelWithThinking('Gemini 4 Neon', 'high'), 'Gemini 4 Neon (High)');
  assert.equal(composeModelWithThinking('Gemini 4 Hydrogen', 'minimal'), 'Gemini 4 Hydrogen (Low)');
  assert.equal(composeModelWithThinking('Gemini 4 Carbon', 'xhigh'), 'Gemini 4 Carbon (High)');
  assert.equal(composeModelWithThinking('Claude Opus 5.5', 'high'), 'Claude Opus 5.5 (High)');
  assert.equal(composeModelWithThinking('GPT-OSS 120B', 'high'), 'GPT-OSS 120B (Medium)');
  assert.equal(composeModelWithThinking('claude-sonnet-4-6', 'auto'), 'claude-sonnet-4-6');
  assert.equal(composeModelWithThinking('claude-sonnet-4-6', 'max'), 'claude-sonnet-4-6 (Max)');
  assert.equal(composeModelWithThinking('claude-sonnet-4-6', 'off'), 'claude-sonnet-4-6 (Off)');

  const orchCustom = composeOrchestratorSpec({
    plannerModel: 'Gemini 4 Carbon',
    plannerThinking: 'medium',
    executorModel: 'Gemini 4 Hydrogen',
    executorThinking: 'low',
  });
  assert.equal(orchCustom, 'Orchestrator (Gemini 4 Carbon (Medium) -> Gemini 4 Hydrogen (Low))');
  assert.deepEqual(parseOrchestratorSpec(orchCustom), {
    plannerModel: 'Gemini 4 Carbon',
    plannerThinking: 'medium',
    executorModel: 'Gemini 4 Hydrogen',
    executorThinking: 'low',
  });

  assert.equal(formatModelDisplay('Gemini 4 Neon (XHigh)'), 'Gemini 4 Neon / 超高 Extra High');
  assert.equal(
    formatModelDisplay('Orchestrator (Carbon)'),
    'Orchestrator | 规划 Carbon / 高思考 High -> 执行 Hydrogen / 超高 Extra High'
  );

  assert.deepEqual(resolveModelSelectState('Gemini 4 Neon (High)', { mode: 'standard' }), {
    selectValue: 'Gemini 4 Neon',
    customValue: '',
    showCustom: false,
    thinkingValue: 'high',
    orchestrator: null,
  });
  assert.deepEqual(resolveModelSelectState('', { mode: 'inherit' }), {
    selectValue: '',
    customValue: '',
    showCustom: false,
    thinkingValue: '',
    orchestrator: null,
  });
  assert.deepEqual(
    resolveModelSelectState('custom-corp-v4 (Max)', { mode: 'standard', extraModels: ['custom-corp-v4'] }),
    {
      selectValue: 'custom-corp-v4',
      customValue: '',
      showCustom: false,
      thinkingValue: 'max',
      orchestrator: null,
    }
  );
  assert.deepEqual(splitModelAndThinking('anthropic/claude-opus-4-6 (High)'), {
    model: 'anthropic/claude-opus-4-6',
    thinking: 'high',
  });
  assert.deepEqual(
    resolveModelSelectState('anthropic/claude-opus-4-6 (High)', {
      mode: 'standard',
      extraModels: ['anthropic/claude-opus-4-6'],
    }),
    {
      selectValue: 'anthropic/claude-opus-4-6',
      customValue: '',
      showCustom: false,
      thinkingValue: 'high',
      orchestrator: null,
    }
  );
  assert.deepEqual(resolveModelSelectState('Orchestrator + /plan', { mode: 'standard' }), {
    selectValue: '__custom__',
    customValue: 'Orchestrator + /plan',
    showCustom: true,
    thinkingValue: 'auto',
    orchestrator: null,
  });
  assert.deepEqual(resolveModelSelectState('L3 Orchestrator (Carbon)', { mode: 'route' }), {
    selectValue: '疑难攻坚',
    customValue: '',
    showCustom: false,
    thinkingValue: '',
    orchestrator: null,
  });
  assert.deepEqual(resolveModelSelectState('特殊专项流程', { mode: 'route' }), {
    selectValue: '__custom__',
    customValue: '特殊专项流程',
    showCustom: true,
    thinkingValue: '',
    orchestrator: null,
  });

  const stdHtml = buildModelSelectOptionsHtml({ mode: 'standard', guardPolicy: 'compatible' });
  assert.equal(/[()[\]（）【】]/.test(stdHtml), false, 'Standard model select options must contain zero parenthetical or bracket clutter');
  assert.ok(stdHtml.includes('Claude Opus 5.5'), 'Compatible mode should include built-in Claude Opus 5.5');
  const strictHtml = buildModelSelectOptionsHtml({ mode: 'standard', guardPolicy: 'strict_gemini4' });
  assert.equal(strictHtml.includes('Claude Opus 5.5'), false, 'Strict Gemini 4 mode should hide non-Gemini group');

  const inheritHtml = buildModelSelectOptionsHtml({
    mode: 'inherit',
    inheritLabel: '继承全局设置',
    extraModels: ['custom-corp-v4'],
  });
  assert.ok(inheritHtml.includes('继承全局设置'));
  assert.ok(inheritHtml.includes('custom-corp-v4'));
  assert.ok(inheritHtml.includes('value="__custom__"'));

  // v1.11.0 + v1.12.0: UNLOCKED lease recognition & annotated controller model extraction to clean preset
  assert.equal(isLeaseIdle('UNLOCKED'), true);
  assert.equal(isLeaseIdle('FREE'), true);
  assert.equal(isLeaseIdle('LOCKED（独占占用中）'), false);
  assert.equal(
    canonicalizePresetModel('Gemini 4 Neon (XHigh)（v1.10.0 规范已重读同步）'),
    'Gemini 4 Neon'
  );
  assert.equal(
    canonicalizePresetModel('Orchestrator (Neon Extra High)（第 5 任常驻主交流总控）'),
    'Orchestrator'
  );
  assert.equal(
    canonicalizePresetModel('第 13 任沿用纯 Gemini 4 分层路由（本总控会话运行于 Gemini 4 Neon (XHigh)）'),
    'Gemini 4 Neon'
  );
  assert.equal(canonicalizePresetModel('custom-corp-v4'), 'custom-corp-v4');

  const boostRun = formatBoostPipelineSummary({
    topCount: 2,
    totalWorkers: 5,
    runningWorkers: 2,
    totalSteps: 64,
  });
  assert.equal(boostRun.active, true);
  assert.equal(boostRun.badgeClass, 'badge-boost');
  assert.equal(boostRun.badgeText, 'BOOST 运行中 (2)');
  assert.equal(boostRun.summaryLine, '2 路深挖 | 5 子节点 | 64 步');

  const boostDone = formatBoostPipelineSummary({
    topCount: 1,
    totalWorkers: 3,
    runningWorkers: 0,
    totalSteps: 40,
  });
  assert.equal(boostDone.active, false);
  assert.equal(boostDone.badgeText, 'BOOST 管线');

  // Handover prefill reads real snapshot path parsed.controller.telemetry.compactions
  const handoverText = buildPrefilledHandoverText({
    registryExists: true,
    templates: {
      handoverTemplate: '第 <N> 任 | 旧 <旧 conversationId> | 原因 <压缩次数 / 里程碑收口 / 主动换届>',
    },
    parsed: {
      controller: {
        currentControllerId: makeConvId('c', '1', '4', '8', '0'),
        telemetry: { compactions: 6 },
      },
      handoverHistory: [{ term: '1' }],
      lease: { lockStatus: 'IDLE', holder: '-' },
      activeSessions: [],
      queue: [],
    },
    settings: { effective: { exclusiveLeaseEnabled: true, controllerCompactionThreshold: 5 } },
  });
  assert.ok(handoverText.includes('累计上下文压缩 6 次'), 'Handover card must read parsed.controller.telemetry.compactions');

  // disambiguateWorkspaceLabels deduplicates identical paths without false parent prefix
  const dedupLabels = disambiguateWorkspaceLabels(['/opt/work/alpha', '/opt/work/alpha', '/opt/work/beta']);
  assert.equal(dedupLabels.get('/opt/work/alpha'), 'alpha');
  assert.equal(dedupLabels.get('/opt/work/beta'), 'beta');

  // New flight event titles map to plain Chinese labels
  assert.ok(
    formatFlightEventRow({ event: 'boost_relay_deliver_failed', level: 'warn', source: 'sidecar' }).title.includes(
      '直发总控失败'
    )
  );
  assert.ok(
    formatFlightEventRow({ event: 'stop_wake_deferred_focus_gate', level: 'info', source: 'hook' }).title.includes(
      '前台专注保护期延后唤醒总控'
    )
  );

  // Diagnostic feedback report cache freshness guard (workspace, stateSig, TTL, invalidation)
  const diagState = {
    diagSeq: 3,
    diagInFlightKey: 'wsA::sig1:::',
    lastDiagReport: { ok: true, markdown: '<details>fresh</details>' },
    lastDiagReportWs: '/srv/ws-a',
    lastDiagReportSig: 'sig-1',
    lastDiagReportAt: 100_000,
  };
  assert.equal(
    getFreshDiagnosticReport(diagState, { workspace: '/srv/ws-a', stateSig: 'sig-1', nowMs: 105_000 })?.markdown,
    '<details>fresh</details>'
  );
  assert.equal(
    getFreshDiagnosticReport(diagState, { workspace: '/srv/ws-b', stateSig: 'sig-1', nowMs: 105_000 }),
    null,
    'Workspace switch must reject cached diagnostic report'
  );
  assert.equal(
    getFreshDiagnosticReport(diagState, { workspace: '/srv/ws-a', stateSig: 'sig-2', nowMs: 105_000 }),
    null,
    'New snapshot stateSig must reject stale cached diagnostic report'
  );
  assert.equal(
    getFreshDiagnosticReport(diagState, { workspace: '/srv/ws-a', stateSig: 'sig-1', nowMs: 120_000 }),
    null,
    'Expired TTL must reject stale cached diagnostic report'
  );
  assert.equal(
    getFreshDiagnosticReport(diagState, { workspace: '/srv/ws-a', stateSig: 'sig-1', nowMs: 99_000 }),
    null,
    'Negative clock skew must reject cached diagnostic report'
  );
  invalidateDiagnosticsCache(diagState);
  assert.equal(diagState.diagSeq, 4, 'invalidateDiagnosticsCache must bump diagSeq to discard in-flight responses');
  assert.equal(diagState.diagInFlightKey, '');
  assert.equal(diagState.lastDiagReport, null);
  assert.equal(diagState.lastDiagReportWs, '');
  assert.equal(diagState.lastDiagReportSig, '');
  assert.equal(diagState.lastDiagReportAt, 0);
});

test('ui-logic: dual-state Boost badges, prefix stripping, self-contained [CT_LEARN_REQUEST], and offline [CT_BOOST_DISPATCH]', () => {
  const activated = formatBoostStatusBadge({ boostActivated: true, boostIntended: false });
  assert.equal(activated.state, 'activated');
  assert.equal(activated.badgeClass, 'badge-boost');
  assert.equal(activated.badgeText, 'BOOST 已激活');

  const activatedRunning = formatBoostStatusBadge({
    boostActivated: true,
    boostPipeline: { topCount: 1, totalWorkers: 3, runningWorkers: 2, totalSteps: 20 },
  });
  assert.equal(activatedRunning.state, 'activated');
  assert.equal(activatedRunning.badgeClass, 'badge-boost');
  assert.equal(activatedRunning.badgeText, 'BOOST 已激活 (2)');

  const intended = formatBoostStatusBadge({ boostActivated: false, boostIntended: true });
  assert.equal(intended.state, 'intended');
  assert.equal(intended.badgeClass, 'badge-warn');
  assert.equal(intended.badgeText, '未激活(纯文本)');
  assert.ok(intended.hint.includes('手选 boost 芯片'));

  assert.equal(formatBoostStatusBadge({ boostActivated: false, boostIntended: false }), null);

  assert.equal(stripLeadingSlashPrefix('/boost 请排查崩溃', '/boost'), '请排查崩溃');
  assert.equal(stripLeadingSlashPrefix('/boost: /plan 嵌套前缀', '/boost'), '嵌套前缀');
  assert.equal(stripLeadingSlashPrefix('/boosted 保留普通词', '/boost'), '/boosted 保留普通词');
  assert.equal(stripLeadingSlashPrefix('纯净任务正文', '/boost'), '纯净任务正文');

  const learnCtrl = buildLearnRequestPrompt({ target: 'controller' });
  assert.ok(learnCtrl.startsWith('[CT_LEARN_REQUEST]'));
  assert.equal(learnCtrl.startsWith('/learn'), false);
  assert.ok(learnCtrl.includes('learning_proposal.md') && learnCtrl.includes('request_feedback=true'));

  const learnSess = buildLearnRequestPrompt({ target: 'session' });
  assert.ok(learnSess.startsWith('[CT_LEARN_REQUEST]') && learnSess.includes('专职会话'));

  const offBoost = buildOfflineControllerBoostPrompt({
    topic: '根因攻坚',
    prompt: '/boost 复核底层日志',
    slashPrefix: '/boost',
    model: 'Gemini 4 Neon (XHigh)',
    workstreamId: 'W3',
  });
  assert.ok(offBoost.startsWith('[CT_BOOST_DISPATCH]'));
  assert.ok(offBoost.includes('Model="inherit"') && offBoost.includes('read_file') && offBoost.includes('SKILL.md'));
  assert.equal(offBoost.includes('\n/boost '), false, 'Must strip pseudo /boost prefix from prompt body');

  assert.ok(FLIGHT_EVENT_TITLES.boost_controller_dispatched);
  assert.ok(FLIGHT_EVENT_TITLES.draft_window_created);
  assert.ok(FLIGHT_EVENT_TITLES.draft_window_fallback);
});
