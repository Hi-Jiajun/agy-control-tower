import {
  ackInboxItems,
  summarizeInbox,
} from '../../../lib/inbox.mjs';
import { normalizeWorkspaceInput } from '../../../lib/paths.mjs';
import { resolveEffectiveSettings } from '../../../lib/settings.mjs';
import { isValidConvIdOrPrefix } from '../../../lib/transcript.mjs';
import {
  execAgentApiAsync,
  invalidateMetadataCache,
  safePositionalMessage,
} from '../lib/agentapi.mjs';

export async function handleInboxAndSwarmRoute({
  req,
  res,
  url,
  body,
  dataDir,
  pluginRoot,
  buildSnapshot,
  runSentinelSweep,
  resolveProjectId,
  collectRegistryCandidateConvIds,
  sendJson,
  HttpError,
}) {
  if (req.method === 'GET' && url.pathname === '/api/inbox') {
    const wsRaw = url.searchParams.get('workspace') || '';
    const wsReal = wsRaw ? normalizeWorkspaceInput(wsRaw, { throwOnInvalid: true }) : '';
    if (wsReal) {
      const snap = buildSnapshot(wsReal);
      sendJson(res, 200, { ok: true, inbox: snap.inbox });
      return true;
    }
    const resolved = resolveEffectiveSettings({
      dataDir,
      wsReal: '',
      pluginRoot,
      env: process.env,
    });
    const summary = summarizeInbox(null, {
      focusCooldownSec: resolved.plugin.focusCooldownSec,
    });
    sendJson(res, 200, { ok: true, inbox: summary });
    return true;
  }

  if (req.method !== 'POST') return false;

  if (url.pathname === '/api/inbox/ack') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    ackInboxItems(dataDir, wsReal, {
      id: body.id || '',
      ids: Array.isArray(body.ids) ? body.ids : [],
      ackAll: Boolean(body.ackAll),
      priority: body.priority || '',
    });
    sendJson(res, 200, {
      ok: true,
      snapshot: buildSnapshot(wsReal),
    });
    return true;
  }

  if (url.pathname === '/api/inbox/deliver') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const snapBefore = buildSnapshot(wsReal);
    const ctrlId = String(snapBefore.parsed?.controller?.currentControllerId || '').trim();
    if (!ctrlId || !isValidConvIdOrPrefix(ctrlId)) {
      throw new HttpError(400, '当前台账未登记合法的现役总控 conversationId');
    }
    const unread = (snapBefore.inbox?.items || []).filter((x) => !x.acked);
    const targets = body.id ? unread.filter((x) => x.id === body.id) : unread;
    if (targets.length === 0) {
      sendJson(res, 200, { ok: true, deliveredCount: 0, snapshot: snapBefore });
      return true;
    }
    const lines = targets.map((t) => `[${t.priority}] ${t.title}: ${t.summary}`);
    const msg = safePositionalMessage(
      `[CT_INBOX_DELIVER] 用户从看板主动投递以下 ${targets.length} 条后台信箱事件，请核查处理：\n${lines.join('\n')}`
    );
    const preferredConvIds = collectRegistryCandidateConvIds
      ? collectRegistryCandidateConvIds(snapBefore.parsed, [ctrlId])
      : [ctrlId];
    const resolvedProjId = resolveProjectId
      ? await resolveProjectId({
          explicitProjectId: body.projectId,
          wsReal,
          preferredConvIds,
          dataDir,
        })
      : body.projectId;
    await execAgentApiAsync(['send-message', '--title', '[CT信箱投递]', ctrlId, msg], {
      projectId: resolvedProjId || undefined,
      cwd: wsReal,
    });
    invalidateMetadataCache(ctrlId);
    ackInboxItems(dataDir, wsReal, { ids: targets.map((t) => t.id) });
    sendJson(res, 200, {
      ok: true,
      deliveredCount: targets.length,
      snapshot: buildSnapshot(wsReal),
    });
    return true;
  }

  if (url.pathname === '/api/sentinel/sweep') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const sweep = await runSentinelSweep(wsReal);
    sendJson(res, 200, {
      ok: true,
      detectedCount: sweep.detectedCount,
      snapshot: buildSnapshot(wsReal),
    });
    return true;
  }

  if (url.pathname === '/api/swarm/cleanup-request') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const snap = buildSnapshot(wsReal);
    const ctrlId = String(snap.parsed?.controller?.currentControllerId || '').trim();
    if (!ctrlId || !isValidConvIdOrPrefix(ctrlId)) {
      throw new HttpError(400, '当前台账未登记合法的现役总控 conversationId');
    }
    const requested = Array.isArray(body.memberNames)
      ? body.memberNames.map((n) => String(n || '').trim()).filter(Boolean)
      : (snap.nativeSwarm?.members || [])
          .filter((m) => m.state === 'waiting')
          .map((m) => m.name);
    if (requested.length === 0) {
      sendJson(res, 200, { ok: true, requested: [], snapshot: snap });
      return true;
    }
    const msg = safePositionalMessage(
      `[CT_SWARM_CLEANUP] 请核查以下处于 waiting 休眠态的 Swarm 成员是否已完成成果合流：${requested.join(', ')}。` +
        `确认无未落地改动或已落盘 .agents/handoffs/ 后，调用 swarm(action="kill", name="...") 逐个回收以释放临时工作树。`
    );
    const preferredConvIds = collectRegistryCandidateConvIds
      ? collectRegistryCandidateConvIds(snap.parsed, [ctrlId])
      : [ctrlId];
    const resolvedProjId = resolveProjectId
      ? await resolveProjectId({
          explicitProjectId: body.projectId,
          wsReal,
          preferredConvIds,
          dataDir,
        })
      : body.projectId;
    await execAgentApiAsync(['send-message', '--title', '[Swarm 回收提醒]', ctrlId, msg], {
      projectId: resolvedProjId || undefined,
      cwd: wsReal,
    });
    invalidateMetadataCache(ctrlId);
    sendJson(res, 200, { ok: true, requested, snapshot: snap });
    return true;
  }

  return false;
}
