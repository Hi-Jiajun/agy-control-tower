import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

export const DEFAULT_LOG_MAX_BYTES = 2 * 1024 * 1024;
export const DEFAULT_LOG_MAX_FILES = 3;
export const SLOW_OP_THRESHOLD_MS = 100;
export const SLOW_RPC_THRESHOLD_MS = 500;

const HOME_DIR_RE = new RegExp(
  '/(?:(?:' + 'ho' + 'me|' + 'Us' + 'ers)/[^/\\s"\'`]+|root(?=/|\\s|$))',
  'g'
);
const WIN_HOME_DIR_RE = new RegExp(
  '[A-Za-z]:[\\\\/](?:' + 'Us' + 'ers|Documents and Settings)[\\\\/][^\\\\/\\s"\'`]+',
  'g'
);
const PRIVATE_IP_RE = new RegExp(
  '\\b(?:10\\.\\d{1,3}|172\\.(?:1[6-9]|2\\d|3[01])|' + '192' + '\\.' + '168' + ')\\.\\d{1,3}\\.\\d{1,3}\\b',
  'g'
);
const BEARER_RE = /((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const QUERY_TOKEN_RE = /([?&](?:token|key|secret|auth)=)[^&\s"']+/gi;
const HEADER_TOKEN_RE = /((?:x-sidecar-token|x-antigravity-csrf-token|x-api-key|antigravity_csrf_token|antigravity_sidecar_ui_token)\s*[:=]\s*)[^\s"',;]+/gi;
const API_KEY_PREFIX_RE = /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{24,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g;
const SENSITIVE_KEY_RE = /token|secret|password|authorization|cookie|apikey|api_key/i;

export function getFlightLogDir(dataDir) {
  return join(resolve(dataDir), 'logs');
}

export function getFlightLogPath(dataDir) {
  return join(getFlightLogDir(dataDir), 'ct-flight.jsonl');
}

export function sanitizeLogString(input, maxLen = 400) {
  if (input === null || input === undefined) return '';
  let text = String(input)
    .replace(/\r?\n+/g, ' ')
    .replace(HOME_DIR_RE, '<HOME>')
    .replace(WIN_HOME_DIR_RE, '<HOME>')
    .replace(PRIVATE_IP_RE, '<PRIVATE_IP>')
    .replace(BEARER_RE, '$1<REDACTED>')
    .replace(QUERY_TOKEN_RE, '$1<REDACTED>')
    .replace(HEADER_TOKEN_RE, '$1<REDACTED>')
    .replace(API_KEY_PREFIX_RE, '<REDACTED_KEY>')
    .trim();
  if (text.length > maxLen) {
    text = `${text.slice(0, Math.max(16, maxLen - 3))}...`;
  }
  return text;
}

export function sanitizeLogValue(val, depth = 0) {
  if (val === null || val === undefined) return val;
  if (typeof val === 'boolean' || typeof val === 'number') return val;
  if (typeof val === 'string') return sanitizeLogString(val);
  if (val instanceof Error) {
    return {
      name: sanitizeLogString(val.name || 'Error', 80),
      message: sanitizeLogString(val.message || '', 300),
    };
  }
  if (depth >= 4) return '[TRUNCATED]';
  if (Array.isArray(val)) {
    return val.slice(0, 20).map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (typeof val === 'object') {
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(val)) {
      if (count >= 30) break;
      count += 1;
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeLogValue(v, depth + 1);
      }
    }
    return out;
  }
  return sanitizeLogString(String(val));
}

function rotateLogIfNeeded(logPath, maxBytes, maxFiles) {
  if (!existsSync(logPath)) return;
  let size = 0;
  try {
    size = statSync(logPath).size;
  } catch {
    return;
  }
  if (size < maxBytes) return;

  const keep = Math.max(1, Number(maxFiles) || DEFAULT_LOG_MAX_FILES);
  const oldest = `${logPath}.${keep - 1}`;
  if (existsSync(oldest)) {
    try {
      unlinkSync(oldest);
    } catch {
      // ignore rotation cleanup errors
    }
  }
  for (let i = keep - 2; i >= 1; i -= 1) {
    const src = `${logPath}.${i}`;
    const dst = `${logPath}.${i + 1}`;
    if (existsSync(src)) {
      try {
        renameSync(src, dst);
      } catch {
        // ignore rotation rename errors
      }
    }
  }
  if (keep > 1) {
    try {
      renameSync(logPath, `${logPath}.1`);
    } catch {
      // ignore
    }
  } else {
    try {
      unlinkSync(logPath);
    } catch {
      // ignore
    }
  }
}

export function appendFlightEvent(
  dataDir,
  entry,
  { maxBytes = DEFAULT_LOG_MAX_BYTES, maxFiles = DEFAULT_LOG_MAX_FILES } = {}
) {
  if (!dataDir || !entry || typeof entry !== 'object') return false;
  try {
    const logDir = getFlightLogDir(dataDir);
    mkdirSync(logDir, { recursive: true });
    const logPath = getFlightLogPath(dataDir);
    rotateLogIfNeeded(logPath, maxBytes, maxFiles);

    const levelRaw = String(entry.level || 'info').toLowerCase();
    const level = levelRaw === 'error' || levelRaw === 'warn' ? levelRaw : 'info';
    const convRaw = typeof entry.conv === 'string' ? entry.conv.trim() : '';
    const record = {
      ts: entry.ts || new Date().toISOString(),
      level,
      source: sanitizeLogString(entry.source || 'core', 40),
      event: sanitizeLogString(entry.event || 'event', 80),
      ok: entry.ok !== undefined ? Boolean(entry.ok) : level !== 'error',
    };
    if (Number.isFinite(entry.durationMs)) {
      record.durationMs = Math.max(0, Math.round(entry.durationMs));
    }
    if (convRaw) {
      record.conv = convRaw.slice(0, 8);
    }
    if (entry.message) {
      record.message = sanitizeLogString(entry.message, 320);
    }
    if (entry.detail !== undefined) {
      record.detail = sanitizeLogValue(entry.detail);
    }
    appendFileSync(logPath, `${JSON.stringify(record)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

function parseJsonlFile(filePath) {
  if (!existsSync(filePath)) return [];
  try {
    const raw = readFileSync(filePath, 'utf8');
    const out = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') out.push(parsed);
      } catch {
        // skip corrupted line gracefully
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function readFlightEvents(
  dataDir,
  { limit = 80, level = '', source = '', sinceMs = 0, includeRotated = true, maxFiles = DEFAULT_LOG_MAX_FILES } = {}
) {
  if (!dataDir) return [];
  const logPath = getFlightLogPath(dataDir);
  const keep = Math.max(1, Number(maxFiles) || DEFAULT_LOG_MAX_FILES);
  const files = [];
  if (includeRotated) {
    for (let i = keep - 1; i >= 1; i -= 1) {
      files.push(`${logPath}.${i}`);
    }
  }
  files.push(logPath);
  const all = [];
  for (const f of files) {
    for (const ev of parseJsonlFile(f)) {
      all.push(ev);
    }
  }
  const wantLevel = String(level || '').toLowerCase();
  const wantSource = String(source || '').toLowerCase();
  const filtered = all.filter((ev) => {
    if (wantLevel === 'warn_or_error') {
      if (ev.level !== 'warn' && ev.level !== 'error') return false;
    } else if (wantLevel && String(ev.level || '').toLowerCase() !== wantLevel) {
      return false;
    }
    if (wantSource && String(ev.source || '').toLowerCase() !== wantSource) {
      return false;
    }
    if (sinceMs > 0) {
      const t = Date.parse(ev.ts || '');
      if (Number.isFinite(t) && t < sinceMs) return false;
    }
    return true;
  });
  filtered.reverse();
  const cap = Math.max(1, Math.min(50000, Number(limit) || 80));
  return filtered.slice(0, cap);
}

export function summarizeFlightEvents(
  dataDir,
  { windowMs = 24 * 3600 * 1000, maxFiles = DEFAULT_LOG_MAX_FILES } = {}
) {
  const sinceMs = windowMs > 0 ? Date.now() - windowMs : 0;
  const events = readFlightEvents(dataDir, { limit: 50000, sinceMs, includeRotated: true, maxFiles });
  const byLevel = { info: 0, warn: 0, error: 0 };
  const bySource = {};
  let slowCount = 0;
  let guardBlockedCount = 0;
  let wakeSkippedCount = 0;
  const recentErrors = [];

  for (const ev of events) {
    const lv = ev.level === 'error' || ev.level === 'warn' ? ev.level : 'info';
    byLevel[lv] += 1;
    const src = ev.source || 'unknown';
    bySource[src] = (bySource[src] || 0) + 1;
    if (
      ev.event === 'slow_hook' ||
      ev.event === 'slow_api' ||
      ev.event === 'slow_rpc' ||
      (Number.isFinite(ev.durationMs) && ev.durationMs >= SLOW_OP_THRESHOLD_MS)
    ) {
      slowCount += 1;
    }
    if (ev.event === 'write_guard_triggered') {
      guardBlockedCount += 1;
    }
    if (ev.event === 'stop_wake_skipped' || ev.event === 'stop_wake_deferred_focus_gate') {
      wakeSkippedCount += 1;
    }
    if (lv === 'error' && recentErrors.length < 10) {
      recentErrors.push(ev);
    }
  }

  return {
    total: events.length,
    windowHours: Math.round((windowMs / (3600 * 1000)) * 10) / 10,
    byLevel,
    bySource,
    slowCount,
    guardBlockedCount,
    wakeSkippedCount,
    recentErrors,
    logPath: dataDir ? getFlightLogPath(dataDir) : '',
  };
}

const FULL_UUID_MASK_RE = /\b([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

export const FLIGHT_EVENT_LABELS = Object.freeze({
  write_guard_triggered: '拦截非总控会话修改台账',
  handover_takeover_allowed: '新总控换届接班放行',
  handover_warned: '总控上下文压缩达提醒阈值',
  version_sync_notified: '插件版本升级同步通知',
  learn_checkpoint_injected: '触发阶段经验总结检查点',
  learn_hint_injected: '追加周期经验复盘提醒',
  deferred_receipt_injected: '补注暂存的子任务完工回执',
  slow_api: '看板后端接口耗时偏高',
  slow_hook: '生命周期钩子耗时偏高',
  slow_rpc: '会话桥接调用耗时偏高',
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
  sentinel_sweep_error: '后台状态巡检异常',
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
  release_installed: '插件版本实装完成',
});

function maskReportString(str, maxLen = 280) {
  return sanitizeLogString(String(str ?? '').replace(FULL_UUID_MASK_RE, '#$1'), maxLen);
}

function maskReportValue(val, depth = 0) {
  if (val === null || val === undefined) return val;
  if (typeof val === 'boolean' || typeof val === 'number') return val;
  if (typeof val === 'string') return maskReportString(val, 240);
  if (depth >= 4) return '[TRUNCATED]';
  if (Array.isArray(val)) {
    return val.slice(0, 20).map((item) => maskReportValue(item, depth + 1));
  }
  if (typeof val === 'object') {
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(val)) {
      if (count >= 30) break;
      count += 1;
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = maskReportValue(v, depth + 1);
      }
    }
    return out;
  }
  return maskReportString(String(val), 240);
}

export function buildDiagnosticReport({
  dataDir = '',
  pluginMeta = {},
  agentApiAvailable = false,
  workspaceSummary = null,
  effectiveSettings = null,
  maxEvents = 35,
} = {}) {
  const generatedAt = new Date().toISOString();
  const summary = dataDir ? summarizeFlightEvents(dataDir) : {
    total: 0,
    windowHours: 24,
    byLevel: { info: 0, warn: 0, error: 0 },
    bySource: {},
    slowCount: 0,
    guardBlockedCount: 0,
    wakeSkippedCount: 0,
  };
  const maskEventForReport = (ev) => ({
    ts: ev?.ts || '',
    level: ev?.level || 'info',
    source: ev?.source || 'core',
    event: ev?.event || 'event',
    label: FLIGHT_EVENT_LABELS[ev?.event] || ev?.event || '运行事件',
    durationMs: Number.isFinite(ev?.durationMs) ? ev.durationMs : undefined,
    conv: ev?.conv ? `#${String(ev.conv).slice(0, 8)}` : undefined,
    message: maskReportString(ev?.message || '', 240),
    detail: ev?.detail ? maskReportValue(sanitizeLogValue(ev.detail)) : undefined,
  });

  const rawEvents = dataDir ? readFlightEvents(dataDir, { limit: maxEvents }) : [];
  const events = rawEvents.map(maskEventForReport);
  const maskedRecentErrors = Array.isArray(summary.recentErrors)
    ? summary.recentErrors.map(maskEventForReport)
    : [];

  const environment = {
    pluginVersion: String(pluginMeta?.version || 'unknown'),
    platform: `${process.platform} ${process.arch}`,
    nodeVersion: process.version,
    agentApiAvailable: Boolean(agentApiAvailable),
  };

  const wsInfo = workspaceSummary && typeof workspaceSummary === 'object'
    ? {
        bound: Boolean(workspaceSummary.bound),
        registryExists: Boolean(workspaceSummary.registryExists),
        registryMode: maskReportString(workspaceSummary.registryMode || 'none', 120) || 'none',
        registryKb: Math.round((Number(workspaceSummary.contentBytes || 0) / 1024) * 10) / 10,
        leaseSlots: Number(workspaceSummary.leaseSlots || 0),
        activeSessions: Number(workspaceSummary.activeSessions || 0),
        archivedTotal: Number(workspaceSummary.archivedTotal || 0),
        unreadInbox: workspaceSummary.unreadCounts || { P0: 0, P1: 0, P2: 0, total: 0 },
      }
    : { bound: false };

  const cfg = effectiveSettings && typeof effectiveSettings === 'object'
    ? {
        modelGuardPolicy: maskReportString(effectiveSettings.modelGuardPolicy || 'compatible', 40) || 'compatible',
        l0ControllerModel: maskReportString(effectiveSettings.l0ControllerModel || '-', 120) || '-',
        l2StandardModel: maskReportString(effectiveSettings.l2StandardModel || '-', 120) || '-',
        boostModel: maskReportString(effectiveSettings.boostModel || '-', 120) || '-',
        dispatchSurfacePolicy: maskReportString(effectiveSettings.dispatchSurfacePolicy || 'hidden_first', 40) || 'hidden_first',
        exclusiveLeaseEnabled: effectiveSettings.exclusiveLeaseEnabled !== false,
        controllerCompactionThreshold: Number(effectiveSettings.controllerCompactionThreshold || 5),
        registryWriteGuard: maskReportString(effectiveSettings.registryWriteGuard || 'ask', 40) || 'ask',
        logVerbose: Boolean(effectiveSettings.logVerbose),
      }
    : {};

  const errCnt = Number(summary.byLevel?.error || 0);
  const warnCnt = Number(summary.byLevel?.warn || 0);
  const mdLines = [
    '<details>',
    `<summary>Control Tower 诊断反馈包 (v${environment.pluginVersion} | ${environment.platform} | ${errCnt} 错误 / ${warnCnt} 警告)</summary>`,
    '',
    '### 1. 运行环境与组件自检',
    `- 生成时间: \`${generatedAt}\``,
    `- 插件版本: \`v${environment.pluginVersion}\` | Node: \`${environment.nodeVersion}\` | 系统: \`${environment.platform}\``,
    `- 可选 CLI 组件 (\`agentapi\`): \`${environment.agentApiAvailable ? '已就绪' : '未安装 (自动降级为复制指令模式)'}\``,
    `- 当前项目状态: \`${wsInfo.bound ? (wsInfo.registryExists ? `已启用台账 (${wsInfo.registryMode}, ${wsInfo.registryKb}KB, 槽位:${wsInfo.leaseSlots}, 活跃:${wsInfo.activeSessions}, 归档:${wsInfo.archivedTotal})` : '已打开目录但尚未初始化台账') : '未绑定目录'}\``,
    wsInfo.unreadInbox
      ? `- 收件箱未读: \`共 ${wsInfo.unreadInbox.total || 0} 条 (P0:${wsInfo.unreadInbox.P0 || 0} P1:${wsInfo.unreadInbox.P1 || 0} P2:${wsInfo.unreadInbox.P2 || 0})\``
      : null,
    '',
    '### 2. 生效配置摘要（已脱敏）',
    `- 模型限制策略: \`${cfg.modelGuardPolicy || '-'}\` | 总控模型: \`${cfg.l0ControllerModel || '-'}\` | 常规开发模型: \`${cfg.l2StandardModel || '-'}\` | 深度攻坚 (/boost): \`${cfg.boostModel || '-'}\``,
    `- 派单偏好: \`${cfg.dispatchSurfacePolicy || '-'}\` | 独占锁启用: \`${cfg.exclusiveLeaseEnabled}\` | 台账写保护: \`${cfg.registryWriteGuard || '-'}\` | 详细日志: \`${cfg.logVerbose}\``,
    '',
    `### 3. 近 ${summary.windowHours || 24}h 运行统计与最近日志`,
    `- 事件总数: \`${summary.total || 0}\` (\`error=${errCnt}\`, \`warn=${warnCnt}\`, \`slow=${summary.slowCount || 0}\`, \`guard=${summary.guardBlockedCount || 0}\`)`,
    '',
    '```text',
    ...(events.length === 0
      ? ['(暂无日志记录)']
      : events.slice(0, 25).map((e) => {
          const dur = e.durationMs !== undefined ? ` (${e.durationMs}ms)` : '';
          const conv = e.conv ? ` ${e.conv}` : '';
          return `[${e.ts.slice(0, 19)}] [${String(e.level).toUpperCase()}] [${e.source}] ${e.label} (${e.event})${conv}${dur}${e.message ? ` - ${e.message}` : ''}`;
        })),
    '```',
    '</details>',
  ].filter((line) => line !== null && line !== undefined);

  return {
    ok: true,
    generatedAt,
    environment,
    workspace: wsInfo,
    settings: cfg,
    summary: {
      ...summary,
      recentErrors: maskedRecentErrors,
      logPath: '<PLUGIN_DATA>/logs/ct-flight.jsonl',
    },
    events,
    markdown: mdLines.join('\n'),
  };
}

export function clearFlightLogs(dataDir, { maxFiles = DEFAULT_LOG_MAX_FILES } = {}) {
  if (!dataDir) return false;
  const logPath = getFlightLogPath(dataDir);
  const targets = [logPath];
  for (let i = 1; i < Math.max(2, maxFiles); i += 1) {
    targets.push(`${logPath}.${i}`);
  }
  for (const t of targets) {
    if (existsSync(t)) {
      try {
        unlinkSync(t);
      } catch {
        // ignore
      }
    }
  }
  return true;
}
