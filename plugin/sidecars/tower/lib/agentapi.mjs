import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normalizeWorkspaceInput, resolveAgentApiSpec } from '../../../lib/paths.mjs';

const UUID_EXTRACT_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const DEFAULT_META_CACHE_TTL_MS = 5000;
const MAX_META_CACHE_ENTRIES = 100;

export const ALLOWED_SLASH_PREFIXES = new Set(['', '/plan', '/boost', '/teamwork', '/goal']);
export const ALLOWED_DISPATCH_MODES = new Set(['', 'controller_boost', 'draft_window', 'plain']);

const LEADING_SLASH_CMD_RE = /^\/(?:boost|plan|teamwork|goal)(?=$|[\s:：])[:：\s]*/i;
const MODEL_TOOL_BOOST_RE = /(?:^|[\s+,(（\[])\/boost(?=$|[\s:：,，;；+)\]）])/i;

export function hasModelToolBoostTag(modelTool) {
  return MODEL_TOOL_BOOST_RE.test(String(modelTool || '').trim());
}

export function stripLeadingSlashCommands(text, slashPrefix = '') {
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
    if (out === prev && LEADING_SLASH_CMD_RE.test(out)) {
      out = out.replace(LEADING_SLASH_CMD_RE, '').trim();
    }
    if (out === prev || out.length >= prev.length) break;
  }
  return out;
}

export function buildDraftConversationTitle(
  rawTitle,
  slashPrefix = '',
  { fallback = '', maxLen = 80 } = {}
) {
  const limit = Math.max(16, Number(maxLen) || 80);
  const cmd = String(slashPrefix || '').trim();
  const base = String(rawTitle || '').trim() || String(fallback || '').trim().slice(0, 48);
  if (!cmd) return base.slice(0, limit).trim();
  const escCmd = cmd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const leadingRe = new RegExp(
    `^(?:(?:@\\[[^\\]\\r\\n]{1,200}\\]\\s*|@[^\\s@\\[\\]<>]+\\s+)*)${escCmd}(?=$|[\\s:：\\])）])`,
    'i'
  );
  const taskPrefixRe = new RegExp(`^[A-Z][A-Z0-9._-]{0,15}\\s+${escCmd}(?=$|[\\s:：\\])）])`);
  const tagRe = new RegExp(`[\\[(（]${escCmd}[\\])）]`, 'i');
  const suffix = ` (${cmd})`;
  if (base) {
    const clipped = base.slice(0, limit).trimEnd();
    if (leadingRe.test(clipped) || taskPrefixRe.test(clipped) || tagRe.test(clipped)) return clipped;
    const headBudget = Math.max(1, limit - suffix.length);
    return `${base.slice(0, headBudget).trimEnd()}${suffix}`;
  }
  return cmd;
}

export function buildSlashPlainNotice(slashPrefix) {
  const cmd = String(slashPrefix || '').trim() || '/boost';
  const chipName = cmd.replace(/^\//, '');
  return `官方公开 API 仅支持纯文本 prompt，不会自动点亮 ${cmd} 芯片（当前会话常规工具、MCP 与 read_file 加载 SKILL.md 正常可用）；如需真正激活 ${chipName} 芯片，请改用 controller_boost（总控内执行）或 draft_window（空白预建后输入 / 手选芯片）。`;
}

export function buildControllerBoostDispatchMessage({
  topic = '',
  prompt = '',
  slashPrefix = '/boost',
  model = '',
  nodeId = '',
  isolation = 'share',
  lockStatus = '纯离线无锁',
  exclusiveLeaseEnabled = true,
  controllerBoostActivated = false,
  registryRelPath = '.agents/SESSION-REGISTRY.md',
} = {}) {
  const cmd = String(slashPrefix || '/boost').trim() || '/boost';
  const chipName = cmd.replace(/^\//, '');
  const cleanBody = stripLeadingSlashCommands(prompt, cmd);
  const cleanTopic = String(topic || '').trim();
  const headerTag = nodeId ? `分支 ${nodeId}` : cleanTopic ? `任务「${cleanTopic}」` : '专项攻坚任务';
  const lockLine = exclusiveLeaseEnabled
    ? `资源锁边界：${lockStatus || '纯离线无锁'}。`
    : '当前工作区处于无独占资源模式。';
  const boostStateLine =
    cmd === '/boost'
      ? controllerBoostActivated
        ? '当前总控会话已检测到 /boost 芯片激活：请直接利用已点亮的深度攻坚能力推进。'
        : '提示：暂未在当前总控日志检测到 /boost 芯片激活（若需原生 Boost 芯片请由用户在本窗口输入 / 手选 boost）；无人值守期间请先按「初查 -> 独立证伪纠偏 -> 裁决」双轮复核协议执行。'
      : `目标模式为 ${cmd}（公开 API 不支持纯文本自动点亮 ${chipName} 芯片，请在总控会话内直接按该模式编排推进）。`;
  return (
    `[CT_BOOST_DISPATCH] 请以无人值守方式在总控会话内直接执行 ${headerTag}（模式：${cmd}${model ? `，建议模型：${model}` : ''}，隔离档位：workspace="${isolation || 'share'}"）：\n` +
    `- ${boostStateLine}\n` +
    `- 执行通道：直接通过 invoke_subagent（调用 DeepInvestigator / DeepCoder / teamwork / research 等子代理时务必显式传入 Model="inherit"，避免默认配置静默回落到被禁用的 flash）、原生 swarm（显式传 model）或 run_workflow 真实落地，零左侧栏污染、无需人工点击。\n` +
    `- 工具与技能：常规内置工具与已启用 MCP 工具在 API 会话中 100% 正常可用；若需激活特定插件技能，请显式指示子代理使用 read_file 读取对应 SKILL.md 路径。\n` +
    `- ${lockLine}完成后请同步更新 ${registryRelPath}${nodeId ? ` 与路线图节点 ${nodeId}` : ''}，严禁私改 AGENTS.md / .agents/rules/ / .agents/skills/。\n\n` +
    `${cleanTopic && !cleanBody.includes(cleanTopic) ? `【任务主题】：${cleanTopic}\n` : ''}` +
    `${cleanBody}`
  );
}

const metadataCache = new Map();
const inflightMetadata = new Map();

export function safePositionalMessage(msg) {
  const s = String(msg || '').trim();
  return s.startsWith('-') ? `\n${s}` : s;
}

/**
 * Async non-blocking agentapi CLI invocation so Sidecar never blocks the Node event loop.
 */
export function execAgentApiAsync(args, { projectId, cwd = '', timeoutMs = 15000 } = {}) {
  return new Promise((resolveCall, rejectCall) => {
    const env = { ...process.env };
    if (projectId) env.ANTIGRAVITY_PROJECT_ID = projectId;
    const { file, prefixArgs } = resolveAgentApiSpec({ env });
    const execArgs = [...prefixArgs, ...args];
    const execCwd = cwd && existsSync(cwd) ? cwd : undefined;
    let settled = false;
    let killEscalationTimer = null;

    const child = execFile(
      file,
      execArgs,
      { encoding: 'utf8', env, cwd: execCwd, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        settled = true;
        if (killEscalationTimer) clearTimeout(killEscalationTimer);
        if (err) {
          const msg = (stderr || err.message || 'agentapi invocation failed').trim();
          rejectCall(new Error(msg));
          return;
        }
        const trimmed = String(stdout || '').trim();
        if (!trimmed) {
          resolveCall({});
          return;
        }
        try {
          resolveCall(JSON.parse(trimmed));
        } catch {
          resolveCall({ raw: trimmed });
        }
      }
    );

    if (timeoutMs > 0) {
      killEscalationTimer = setTimeout(() => {
        if (!settled && child && !child.killed) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, timeoutMs + 2000);
      if (typeof killEscalationTimer.unref === 'function') {
        killEscalationTimer.unref();
      }
    }
  });
}

export async function getConversationMetadataCached(
  convId,
  { projectId = '', ttlMs = DEFAULT_META_CACHE_TTL_MS, timeoutMs = 15000 } = {}
) {
  const cleanId = String(convId || '').trim();
  const cacheKey = `${String(projectId || '').trim()}::${cleanId}`;
  const now = Date.now();
  const cached = metadataCache.get(cacheKey);
  if (cached && now - cached.ts < ttlMs) {
    if (cached.data && typeof cached.data === 'object' && !Array.isArray(cached.data)) {
      return { ...cached.data, _cached: true };
    }
    return cached.data;
  }

  if (inflightMetadata.has(cacheKey)) {
    return inflightMetadata.get(cacheKey);
  }

  const p = execAgentApiAsync(['get-conversation-metadata', cleanId], { projectId, timeoutMs })
    .then((data) => {
      metadataCache.set(cacheKey, { ts: Date.now(), data });
      if (metadataCache.size > MAX_META_CACHE_ENTRIES) {
        const oldestKey = metadataCache.keys().next().value;
        if (oldestKey) metadataCache.delete(oldestKey);
      }
      return data;
    })
    .finally(() => {
      inflightMetadata.delete(cacheKey);
    });

  inflightMetadata.set(cacheKey, p);
  return p;
}

export function invalidateMetadataCache(convId = '') {
  if (!convId) {
    metadataCache.clear();
    return;
  }
  const suffix = `::${String(convId).trim()}`;
  for (const k of metadataCache.keys()) {
    if (k.endsWith(suffix)) metadataCache.delete(k);
  }
}

export function clearMetadataCache() {
  metadataCache.clear();
  inflightMetadata.clear();
}

export function extractConversationIdFromResult(res) {
  if (!res || typeof res !== 'object') return '';
  const direct =
    res.conversationId ||
    res.conversation_id ||
    res.id ||
    res.response?.conversationId ||
    res.response?.conversation_id ||
    res.result?.conversationId;
  if (typeof direct === 'string' && direct.trim()) {
    return direct.trim();
  }
  const m = JSON.stringify(res).match(UUID_EXTRACT_RE);
  return m ? m[0] : '';
}

export function extractConversationProjectInfo(data) {
  const metaEvent =
    data?.response?.conversationMetadata ||
    data?.response?.conversation_metadata ||
    data?.conversationMetadata ||
    data?.conversation_metadata ||
    null;
  const meta = metaEvent?.metadata || data?.metadata || {};
  const projectId = String(meta?.projectId || meta?.project_id || '').trim();
  const rawUris = [];
  if (Array.isArray(meta?.workspaceUris)) {
    for (const u of meta.workspaceUris) {
      if (typeof u === 'string' && u.trim()) rawUris.push(u.trim());
    }
  }
  if (Array.isArray(meta?.workspaces)) {
    for (const w of meta.workspaces) {
      const u = w?.workspaceFolderAbsoluteUri || w?.workspace_folder_absolute_uri || '';
      if (typeof u === 'string' && u.trim()) rawUris.push(u.trim());
    }
  }
  const seen = new Set();
  const workspacePaths = [];
  for (const u of rawUris) {
    let fsPath = u;
    if (u.startsWith('file://')) {
      try {
        fsPath = fileURLToPath(u);
      } catch {
        continue;
      }
    }
    const norm = normalizeWorkspaceInput(fsPath, { throwOnInvalid: false });
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      workspacePaths.push(norm);
    }
  }
  return { projectId, workspacePaths };
}

export function buildDispatchPayload({
  prompt,
  slashPrefix = '',
  includeSlashPrefix = true,
  controllerId = '',
  exclusiveLeaseEnabled = true,
  lockStatus = '纯离线无锁',
  registryRelPath = '.agents/SESSION-REGISTRY.md',
}) {
  const prefix = String(slashPrefix || '').trim();
  let body = includeSlashPrefix
    ? String(prompt || '').trim()
    : stripLeadingSlashCommands(prompt, prefix);
  if (includeSlashPrefix && prefix) {
    const lowerBody = body.toLowerCase();
    const lowerPrefix = prefix.toLowerCase();
    const alreadyHasPrefix =
      lowerBody === lowerPrefix ||
      (lowerBody.startsWith(lowerPrefix) && /^[\s:：]/.test(body.slice(prefix.length)));
    if (!alreadyHasPrefix) {
      body = `${prefix} ${body}`;
    }
  }
  if (!controllerId || body.includes('[CT_REPORT:')) {
    return body;
  }
  const lockLine = exclusiveLeaseEnabled
    ? `当前资源锁约束: ${lockStatus || '纯离线无锁'}。`
    : '当前工作区处于无独占资源模式。';
  return (
    `${body}\n\n` +
    `【Control Tower 跨会话汇报约定（现役总控: ${controllerId}）】\n` +
    `1. ${lockLine}严禁直接改写 ${registryRelPath}，亦严禁私改 AGENTS.md / .agents/rules/ / .agents/skills/。\n` +
    `2. 遇需要拍板的架构/接口/范围分叉或连续两轮假设失败时，若本机已安装 agentapi（command -v agentapi >/dev/null 2>&1）请执行：\n` +
    `   agentapi send-message "${controllerId}" "[CT_REPORT:DECISION] <分叉简述与备选方案>"\n` +
    `   若未安装 agentapi，请直接在回复首行输出 [CT_REPORT:DECISION] <分叉简述与备选方案> 并暂停等待指示。\n` +
    `3. 完成收口时汇报交付摘要、验证结果及可选经验候选（无则写无）：若已安装 agentapi 请执行：\n` +
    `   agentapi send-message "${controllerId}" "[CT_REPORT:DONE] [<任务或分支ID>] <交付摘要与验证结论> | 【可沉淀经验候选】：<1~3行或无>"\n` +
    `   若未安装 agentapi，请直接在最终回复首行输出上述 [CT_REPORT:DONE] 标记并正常结束回合。\n` +
    `4. 已知独立只读操作尽量同轮并行执行；跨回合 edit_file 前必须先 read_file 对齐最新缩进，同一文件连续 2 次不匹配立即重读目标行段，严禁循环盲试。`
  );
}
