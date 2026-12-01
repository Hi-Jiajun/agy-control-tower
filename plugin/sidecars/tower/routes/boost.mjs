import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  ackInboxItems,
  evaluateFocusGate,
  loadWorkspaceInbox,
  upsertInboxItem,
} from '../../../lib/inbox.mjs';
import {
  atomicWriteText,
  findExistingRegistry,
  normalizeWorkspaceInput,
  resolveAppDataDirs,
  sha256,
} from '../../../lib/paths.mjs';
import { parseRegistry, upsertActiveSessionRow } from '../../../lib/registry.mjs';
import { resolveEffectiveSettings } from '../../../lib/settings.mjs';
import {
  inspectBoostPipeline,
  inspectById,
  isValidConvIdOrPrefix,
  resolveBrainTranscript,
} from '../../../lib/transcript.mjs';
import {
  execAgentApiAsync,
  hasModelToolBoostTag,
  invalidateMetadataCache,
  safePositionalMessage,
} from '../lib/agentapi.mjs';
import {
  callConversationServiceRpc,
  DEFAULT_LS_RPC_TIMEOUT_MS,
  DEFAULT_MAX_LS_RESPONSE_BYTES,
  normalizeLsBaseUrl,
} from '../lib/ls-rpc.mjs';

export { normalizeLsBaseUrl };

const LS_LIST_CACHE_TTL_MS = 15000;
const MAX_LS_CACHE_ENTRIES = 16;
const BOOST_TITLE_LEADING_RE =
  /^(?:(?:@\[[^\]\r\n]{1,200}\]\s*|@[^\s@[\]<>]+\s+)*)\/boost(?=$|[\s:：\]\)）])/i;
const BOOST_TITLE_TASK_PREFIX_RE = /^[A-Z][A-Z0-9._-]{0,15}\s+\/boost(?=$|[\s:：\]\)）])/;
const BOOST_TITLE_TAG_RE = /[\[(（]\/boost[\])）]/i;

export function isBoostTitle(title) {
  const s = String(title || '').trim();
  if (!s) return false;
  return (
    BOOST_TITLE_LEADING_RE.test(s) ||
    BOOST_TITLE_TASK_PREFIX_RE.test(s) ||
    BOOST_TITLE_TAG_RE.test(s)
  );
}

const lsListCache = new Map();
const inflightLsList = new Map();
const lsKeySeq = new Map();
let lsCacheEpoch = 0;

export function clearBoostDiscoveryCache() {
  lsCacheEpoch += 1;
  lsListCache.clear();
  inflightLsList.clear();
  lsKeySeq.clear();
}

function sameConvPrefix(a, b) {
  if (!a || !b) return false;
  const x = String(a).trim().toLowerCase();
  const y = String(b).trim().toLowerCase();
  return x === y || (x.length >= 8 && y.length >= 8 && (x.startsWith(y) || y.startsWith(x)));
}

/**
 * Fetch recent non-archived conversations from Antigravity Language Server WITHOUT server-side projectId filtering
 * (server-side projectId filter triggers a 16-29s full scan when a project has fewer rows than pageSize).
 * Results are cached briefly per (LS baseUrl, CSRF hash, pageSize) with single-flight in-flight deduplication.
 */
export async function listRecentConversationsFromLs({
  env = process.env,
  pageSize = 30,
  timeoutMs = DEFAULT_LS_RPC_TIMEOUT_MS,
  ttlMs = LS_LIST_CACHE_TTL_MS,
  bypassCache = false,
  maxResponseBytes = DEFAULT_MAX_LS_RESPONSE_BYTES,
} = {}) {
  const lsAddr = String(env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = String(env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  const baseUrl = normalizeLsBaseUrl(lsAddr);
  if (!baseUrl || !csrf) {
    return { ok: false, conversations: [], cached: false };
  }

  const normPageSize = Math.max(1, Math.min(100, Number.parseInt(String(pageSize || 30), 10) || 30));
  const cacheKey = `${baseUrl}::${sha256(csrf).slice(0, 16)}::${normPageSize}`;

  if (bypassCache) {
    lsListCache.delete(cacheKey);
    inflightLsList.delete(cacheKey);
  } else {
    const cached = lsListCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < ttlMs) {
      return { ok: true, conversations: cached.conversations.slice(), cached: true };
    }
    if (inflightLsList.has(cacheKey)) {
      const shared = await inflightLsList.get(cacheKey);
      return {
        ...shared,
        conversations: Array.isArray(shared?.conversations) ? shared.conversations.slice() : [],
      };
    }
  }

  const body = { pageSize: normPageSize, includeArchived: false };
  const reqEpoch = lsCacheEpoch;
  const reqSeq = (lsKeySeq.get(cacheKey) || 0) + 1;
  lsKeySeq.set(cacheKey, reqSeq);

  const fetchPromise = callConversationServiceRpc('ListConversations', body, {
    env,
    timeoutMs,
    maxResponseBytes,
  })
    .then((rpcRes) => {
      if (!rpcRes.ok) {
        return {
          ok: false,
          conversations: [],
          cached: false,
          status: rpcRes.status || 0,
          timedOut: Boolean(rpcRes.timedOut),
          tooLarge: Boolean(rpcRes.tooLarge),
          connRefused: Boolean(rpcRes.connRefused),
          invalidJson: Boolean(rpcRes.invalidJson),
          errorCode: rpcRes.errorCode || '',
          errorMessage: rpcRes.errorMessage || '',
        };
      }
      const conversations = Array.isArray(rpcRes.data?.conversations)
        ? rpcRes.data.conversations
        : [];
      if (reqEpoch === lsCacheEpoch && lsKeySeq.get(cacheKey) === reqSeq) {
        lsListCache.delete(cacheKey);
        lsListCache.set(cacheKey, { ts: Date.now(), conversations: conversations.slice() });
        if (lsListCache.size > MAX_LS_CACHE_ENTRIES) {
          const oldestKey = lsListCache.keys().next().value;
          if (oldestKey) lsListCache.delete(oldestKey);
        }
      }
      return {
        ok: true,
        conversations,
        cached: false,
      };
    })
    .finally(() => {
      if (inflightLsList.get(cacheKey) === fetchPromise) {
        inflightLsList.delete(cacheKey);
      }
    });

  inflightLsList.set(cacheKey, fetchPromise);
  const res = await fetchPromise;
  return {
    ...res,
    conversations: Array.isArray(res?.conversations) ? res.conversations.slice() : [],
  };
}

function scanRecentBrainBoostCandidates({ env = process.env, limit = 24 } = {}) {
  const appDirs = resolveAppDataDirs({ env });
  const entries = [];
  const seen = new Set();
  for (const appDir of appDirs) {
    const brainDir = join(appDir, 'brain');
    if (!existsSync(brainDir)) continue;
    try {
      for (const ent of readdirSync(brainDir, { withFileTypes: true })) {
        if (!ent.isDirectory() || seen.has(ent.name) || !isValidConvIdOrPrefix(ent.name)) continue;
        const tp = join(brainDir, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
        if (!existsSync(tp)) continue;
        try {
          const st = statSync(tp);
          seen.add(ent.name);
          entries.push({ id: ent.name, mtimeMs: st.mtimeMs || 0 });
        } catch {
          // skip unreadable
        }
      }
    } catch {
      // skip unreadable brain dir
    }
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return entries.slice(0, limit);
}

function pickNewerIso(a, b) {
  const ta = a ? Date.parse(a) : NaN;
  const tb = b ? Date.parse(b) : NaN;
  const va = Number.isFinite(ta) ? ta : 0;
  const vb = Number.isFinite(tb) ? tb : 0;
  if (vb > va) return b;
  if (va > 0) return a;
  return b || a || '';
}

export async function handleBoostRoute({
  req,
  res,
  url,
  body,
  dataDir,
  pluginRoot,
  buildSnapshot,
  resolveProjectId,
  collectRegistryCandidateConvIds,
  transcriptCache,
  pruneCache,
  logFlightSafe,
  agentApiAvailable,
  withWorkspaceMutex,
  sendJson,
  HttpError,
}) {
  if (req.method === 'GET' && url.pathname === '/api/boost/discover') {
    const wsRaw = url.searchParams.get('workspace') || '';
    const wsReal = wsRaw ? normalizeWorkspaceInput(wsRaw, { throwOnInvalid: false }) : '';
    if (!wsReal) {
      sendJson(res, 200, { ok: true, workspace: '', projectId: '', source: 'none', sessions: [] });
      return true;
    }

    let parsedReg = null;
    try {
      const regFound = findExistingRegistry(wsReal, { dataDir });
      if (regFound) parsedReg = parseRegistry(readFileSync(regFound.absPath, 'utf8'));
    } catch {
      parsedReg = null;
    }
    const ctrlId = String(parsedReg?.controller?.currentControllerId || '').trim();
    const activeSessions = Array.isArray(parsedReg?.activeSessions) ? parsedReg.activeSessions : [];
    const preferredConvIds = collectRegistryCandidateConvIds
      ? collectRegistryCandidateConvIds(parsedReg, [])
      : ctrlId
        ? [ctrlId]
        : [];
    const projectId = resolveProjectId
      ? await resolveProjectId({
          wsReal,
          preferredConvIds,
          dataDir,
          allowSidecarFallback: false,
          logFallback: false,
        })
      : '';

    const inbox = loadWorkspaceInbox(dataDir, wsReal);
    const syncedIds = (inbox.items || [])
      .filter((it) => it && it.kind === 'boost_finding' && it.convId)
      .map((it) => it.convId);

    let source = 'ls';
    let candidates = [];
    const lsEnrichById = new Map();
    const bypassCache = url.searchParams.get('refresh') === '1';
    const lsRes = await listRecentConversationsFromLs({
      env: process.env,
      pageSize: 30,
      bypassCache,
    });
    if (lsRes.ok) {
      for (const c of lsRes.conversations) {
        const cid = String(c?.id || '').trim();
        if (!cid) continue;
        const rootId = String(c?.metadata?.rootConversationId || '').trim();
        if (rootId && rootId !== cid) continue;
        const convProjId = String(c?.metadata?.projectId || '').trim();
        const mapped = {
          id: cid,
          title: String(c?.annotations?.title || '').trim(),
          stateSummary: String(c?.state?.summary || '').trim(),
          runState: String(c?.state?.runState || '').trim(),
          updatedAt: String(c?.state?.updateTime || c?.metadata?.createTime || '').trim(),
        };
        if (!convProjId || (projectId && convProjId === projectId)) {
          lsEnrichById.set(cid.toLowerCase(), mapped);
        }
        const belongsToWorkspace = projectId
          ? convProjId === projectId
          : !convProjId || activeSessions.some((s) => sameConvPrefix(s.conversationId, cid));
        if (belongsToWorkspace) {
          candidates.push(mapped);
        }
      }
    } else {
      source = 'brain_fallback';
      const recentBrain = scanRecentBrainBoostCandidates({ env: process.env, limit: 24 });
      candidates = recentBrain.map((e) => ({
        id: e.id,
        title: '',
        stateSummary: '',
        runState: '',
        updatedAt: e.mtimeMs ? new Date(e.mtimeMs).toISOString() : '',
      }));
    }

    // Merge enrolled Section 3 active sessions so registered /boost sessions outside the latest 30 LS rows are never missed.
    for (const row of activeSessions) {
      const rawRowId = String(row?.conversationId || '').trim();
      if (!rawRowId || !isValidConvIdOrPrefix(rawRowId)) continue;
      if (ctrlId && sameConvPrefix(rawRowId, ctrlId)) continue;
      const resolvedBrain = resolveBrainTranscript(rawRowId, { env: process.env });
      const fullRowId =
        resolvedBrain.status === 'ok' && resolvedBrain.conversationId
          ? resolvedBrain.conversationId
          : rawRowId;
      if (candidates.some((c) => sameConvPrefix(c.id, fullRowId))) continue;
      const lsMeta = lsEnrichById.get(fullRowId.toLowerCase()) || null;
      candidates.push({
        id: fullRowId,
        title: lsMeta?.title || String(row?.topic || '').trim(),
        stateSummary: lsMeta?.stateSummary || '',
        runState: lsMeta?.runState || '',
        updatedAt: lsMeta?.updatedAt || '',
      });
    }

    let boostSessions = [];
    for (const c of candidates) {
      if (!c.id || !isValidConvIdOrPrefix(c.id)) continue;
      if (ctrlId && sameConvPrefix(c.id, ctrlId)) continue;

      const enrolledRow = activeSessions.find((s) => sameConvPrefix(s.conversationId, c.id));
      const tel = inspectById(c.id, { env: process.env, cacheMap: transcriptCache });
      const titleHit = isBoostTitle(c.title);
      const enrolledBoostHit = enrolledRow ? hasModelToolBoostTag(enrolledRow.modelTool) : false;
      const pipeline =
        tel?.exists && tel.boostActivated
          ? inspectBoostPipeline(c.id, { env: process.env, cacheMap: transcriptCache })
          : null;
      const boostActivated = Boolean(tel?.boostActivated || pipeline);
      const boostIntended = !boostActivated && Boolean(tel?.boostIntended || titleHit || enrolledBoostHit);
      if (!boostActivated && !boostIntended) continue;

      const effectiveUpdatedAt = pickNewerIso(
        pickNewerIso(c.updatedAt, tel?.lastUpdatedAt || ''),
        pipeline?.effectiveLastUpdatedAt || ''
      );
      const isRunning =
        c.runState === 'RUN_STATE_RUNNING' ||
        Boolean(pipeline?.active) ||
        String(tel?.lastStatus || '').toUpperCase() === 'RUNNING';
      const isEmptyIdleDraft =
        !isRunning &&
        !boostActivated &&
        !tel?.exists &&
        !c.stateSummary &&
        (!c.runState || c.runState === 'RUN_STATE_IDLE');
      const title =
        c.title ||
        enrolledRow?.topic ||
        (tel?.goal ? tel.goal.slice(0, 60) : `Boost 会话 ${c.id.slice(0, 8)}`);
      const summary =
        tel?.lastPlannerSummary ||
        c.stateSummary ||
        tel?.goal ||
        (boostActivated
          ? '已完成或正在执行 /boost 深度攻坚'
          : isEmptyIdleDraft
            ? '已预建空白窗口（芯片未激活），请打开窗口输入 / 手选 boost 芯片后粘贴发送'
            : '仅检测到纯文本 /boost（芯片未激活），请打开窗口输入 / 手选 boost 芯片');

      boostSessions.push({
        id: c.id,
        title,
        status: isRunning ? 'RUNNING' : isEmptyIdleDraft ? 'IDLE' : 'DONE',
        isBoost: boostActivated,
        boostActivated,
        boostIntended,
        boostState: boostActivated ? 'activated' : 'intended',
        enrolled: Boolean(enrolledRow),
        alreadySynced: syncedIds.some((sid) => sameConvPrefix(sid, c.id)),
        model: tel?.lastModel || enrolledRow?.modelTool || '',
        steps: tel?.maxStepIndex || tel?.lineCount || 0,
        compactions: tel?.compactions || 0,
        updatedAt: effectiveUpdatedAt,
        summary,
        boostPipeline: boostActivated ? pipeline : null,
      });
    }

    if (source === 'brain_fallback' && boostSessions.length > 1) {
      const childSubIds = new Set();
      for (const s of boostSessions) {
        for (const st of s.boostPipeline?.stages || []) {
          if (st?.conversationId) childSubIds.add(String(st.conversationId).toLowerCase());
          for (const nc of st?.nestedStages || []) {
            if (nc?.conversationId) childSubIds.add(String(nc.conversationId).toLowerCase());
          }
        }
      }
      if (childSubIds.size > 0) {
        boostSessions = boostSessions.filter(
          (s) => s.enrolled || !childSubIds.has(String(s.id || '').toLowerCase())
        );
      }
    }

    if (typeof pruneCache === 'function') pruneCache();
    boostSessions.sort((a, b) => {
      const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
      const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
      return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
    });

    sendJson(res, 200, {
      ok: true,
      workspace: wsReal,
      projectId,
      source,
      sessions: boostSessions.slice(0, 12),
    });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/boost/relay') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const rawId = String(body.conversationId || '').trim();
    if (!rawId || !isValidConvIdOrPrefix(rawId)) {
      throw new HttpError(400, '请提供有效的 /boost 会话 ID（至少 8 位）');
    }

    const execRelay = async () => {
      const resolvedBrain = resolveBrainTranscript(rawId, { env: process.env });
      const fullId =
        resolvedBrain.status === 'ok' && resolvedBrain.conversationId
          ? resolvedBrain.conversationId
          : rawId;
      const shortId = fullId.slice(0, 8);
      const tel = inspectById(fullId, { env: process.env, cacheMap: transcriptCache });
      const pipeline =
        tel?.exists && tel.boostActivated
          ? inspectBoostPipeline(fullId, { env: process.env, cacheMap: transcriptCache })
          : null;
      const relayBoostActivated = Boolean(tel?.boostActivated || pipeline);
      if (typeof pruneCache === 'function') pruneCache();

      const resolved = resolveEffectiveSettings({
        dataDir,
        wsReal,
        pluginRoot,
        env: process.env,
      });
      const regFound = findExistingRegistry(wsReal, {
        dataDir,
        workspaceSettings: resolved.workspace,
      });
      const parsedReg = regFound ? parseRegistry(readFileSync(regFound.absPath, 'utf8')) : null;
      const ctrlId = String(parsedReg?.controller?.currentControllerId || '').trim();
      if (ctrlId && sameConvPrefix(fullId, ctrlId)) {
        throw new HttpError(400, '不能将当前现役总控会话自身作为外部 /boost 会话汇回');
      }

      const title = String(body.title || tel?.goal?.slice(0, 60) || `Boost 攻坚 ${shortId}`).trim();
      const customSummary = String(body.summary || '').trim();
      const summary =
        customSummary ||
        tel?.lastPlannerSummary ||
        tel?.goal ||
        '外部 /boost 深度攻坚会话已完成，请查阅原会话完整证据链。';
      const pipeNote = pipeline
        ? `（Boost 管线 ${pipeline.topCount} 路 / ${pipeline.totalWorkers} 子节点 / ${pipeline.totalSteps} 步）`
        : '';

      const relayDedupKey = `boost:relay:${shortId}`;
      const updatedInbox = upsertInboxItem(dataDir, wsReal, {
        dedupKey: relayDedupKey,
        priority: 'P1',
        kind: 'boost_finding',
        source: 'boost',
        convId: fullId,
        title: `[Boost 成果回流] ${title}`,
        summary: `${summary}${pipeNote}`.slice(0, 280),
        reopenOnUpdate: true,
      });
      const relayInboxItem = (updatedInbox?.items || []).find((x) => x.dedupKey === relayDedupKey);

      let enrolled = false;
      if (body.enroll && regFound) {
        const currentMd = readFileSync(regFound.absPath, 'utf8');
        const freshParsed = parseRegistry(currentMd);
        const existsAlready = (freshParsed.activeSessions || []).some((s) =>
          sameConvPrefix(s.conversationId, fullId)
        );
        if (!existsAlready) {
          const isStillRunning =
            Boolean(pipeline?.active) || String(tel?.lastStatus || '').toUpperCase() === 'RUNNING';
          const baseBoostModel = tel?.lastModel || resolved.effective.boostModel || 'Gemini 4 Neon (XHigh)';
          const nextMd = upsertActiveSessionRow(currentMd, {
            conversationId: fullId,
            topic: title,
            modelTool: tel?.boostActivated || pipeline ? `${baseBoostModel} + /boost` : `${baseBoostModel} + /boost (未激活)`,
            lockStatus: resolved.effective.exclusiveLeaseEnabled === false ? '无独占资源限制' : '纯离线无锁',
            status: isStillRunning ? 'ACTIVE' : 'DONE',
            paths: '-',
          });
          atomicWriteText(regFound.absPath, nextMd.endsWith('\n') ? nextMd : `${nextMd}\n`);
          enrolled = true;
        }
      }

      let deliveredDirect = false;
      let deferredByFocusGate = false;
      let deliverError = '';
      const canAgentApi = typeof agentApiAvailable === 'function' ? agentApiAvailable() : true;
      if (body.deliverNow !== false && ctrlId && isValidConvIdOrPrefix(ctrlId) && canAgentApi) {
        const inboxNow = loadWorkspaceInbox(dataDir, wsReal);
        const ctrlTel = inspectById(ctrlId, { env: process.env, cacheMap: transcriptCache });
        const gate = evaluateFocusGate(inboxNow.focus, {
          focusCooldownSec: resolved.plugin.focusCooldownSec,
          controllerLastUpdatedAt: ctrlTel?.lastUpdatedAt || '',
        });
        if (gate.isForegroundBusy && !body.forceDeliver) {
          deferredByFocusGate = true;
        } else {
          const preferredConvIds = collectRegistryCandidateConvIds
            ? collectRegistryCandidateConvIds(parsedReg, [ctrlId])
            : [ctrlId];
          const resolvedProjId = resolveProjectId
            ? await resolveProjectId({
                explicitProjectId: body.projectId,
                wsReal,
                preferredConvIds,
                dataDir,
              })
            : '';
          const unactNote = relayBoostActivated ? '' : '（注：未检测到 /boost 芯片激活，仅纯文本会话）';
          const relayMsg = safePositionalMessage(
            `[CT_REPORT:BOOST_SYNC] 外部${relayBoostActivated ? ' /boost 深度攻坚' : ''}会话 ${fullId}（${title}）${unactNote}${pipeNote} 核心结论已回流：\n\n` +
              `${summary}\n\n` +
              `如需查看完整证据链与多轮纠偏过程，请直接检阅会话 ${fullId} 并按需吸纳进主线规划或路线图。`
          );
          try {
            await execAgentApiAsync(
              ['send-message', '--title', '[Boost 成果回流]', ctrlId, relayMsg],
              { projectId: resolvedProjId || undefined, cwd: wsReal }
            );
            invalidateMetadataCache(ctrlId);
            deliveredDirect = true;
            if (relayInboxItem?.id) {
              ackInboxItems(dataDir, wsReal, { id: relayInboxItem.id });
            }
          } catch (err) {
            deliverError = String(err?.message || '直发总控失败，已保留在后台收件箱中');
            if (typeof logFlightSafe === 'function') {
              logFlightSafe({
                level: 'warn',
                source: 'sidecar',
                event: 'boost_relay_deliver_failed',
                conv: fullId,
                message: `Direct /boost relay to controller failed: ${deliverError}`,
                detail: { enrolled, deferredByFocusGate },
              });
            }
          }
        }
      }

      if (typeof logFlightSafe === 'function') {
        logFlightSafe({
          level: 'info',
          source: 'sidecar',
          event: 'boost_relayed',
          conv: fullId,
          message: `Relayed external /boost session ${shortId} to controller`,
          detail: { enrolled, deliveredDirect, deferredByFocusGate, hasDeliverError: Boolean(deliverError) },
        });
      }

      sendJson(res, 200, {
        ok: true,
        conversationId: fullId,
        title,
        summary,
        boostActivated: relayBoostActivated,
        boostIntended: !relayBoostActivated && Boolean(tel?.boostIntended || isBoostTitle(title)),
        enrolled,
        deliveredDirect,
        deferredByFocusGate,
        deliverError: deliverError || undefined,
        snapshot: buildSnapshot(wsReal),
      });
      return true;
    };

    if (typeof withWorkspaceMutex === 'function') {
      return await withWorkspaceMutex(wsReal, execRelay);
    }
    return await execRelay();
  }

  return false;
}
