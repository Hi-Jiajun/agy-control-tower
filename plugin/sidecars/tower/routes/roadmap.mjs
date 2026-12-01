import { readFileSync } from 'node:fs';
import {
  atomicWriteText,
  findExistingRegistry,
  normalizeWorkspaceInput,
} from '../../../lib/paths.mjs';
import { upsertActiveSessionRow } from '../../../lib/registry.mjs';
import {
  buildWorkstreamContractPrompt,
  deleteRoadmapNode,
  initWorkspaceRoadmap,
  loadWorkspaceRoadmap,
  saveRoadmapL1,
  updateRoadmapNodeStatus,
  upsertRoadmapMilestone,
  upsertRoadmapNode,
} from '../../../lib/roadmap.mjs';
import {
  normalizeModelForAgentApi,
  resolveEffectiveSettings,
  validateDispatchModel,
} from '../../../lib/settings.mjs';
import { inspectById, isValidConvIdOrPrefix } from '../../../lib/transcript.mjs';
import {
  ALLOWED_DISPATCH_MODES,
  buildControllerBoostDispatchMessage,
  buildDispatchPayload,
  buildDraftConversationTitle,
  buildSlashPlainNotice,
  execAgentApiAsync,
  extractConversationIdFromResult,
  invalidateMetadataCache,
  safePositionalMessage,
} from '../lib/agentapi.mjs';
import { createConversationViaLs } from '../lib/ls-rpc.mjs';
import { clearBoostDiscoveryCache } from './boost.mjs';

export async function handleRoadmapRoute({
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
  logFlightSafe,
  withWorkspaceMutex,
  sendJson,
  HttpError,
}) {
  if (req.method === 'GET' && url.pathname === '/api/roadmap') {
    const wsRaw = url.searchParams.get('workspace') || '';
    const wsReal = wsRaw ? normalizeWorkspaceInput(wsRaw, { throwOnInvalid: true }) : '';
    const resolved = resolveEffectiveSettings({
      dataDir,
      wsReal: wsReal || '',
      pluginRoot,
      env: process.env,
    });
    const roadmap = wsReal
      ? loadWorkspaceRoadmap(wsReal, { dataDir, workspaceSettings: resolved.workspace })
      : { exists: false };
    sendJson(res, 200, { ok: true, roadmap });
    return true;
  }

  if (req.method !== 'POST') return false;

  if (url.pathname === '/api/roadmap/init') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const storageMode = body.storageMode === 'plugin_data' ? 'plugin_data' : 'workspace';
    initWorkspaceRoadmap(wsReal, {
      dataDir,
      storageMode,
      projectName: body.projectName || '',
    });
    sendJson(res, 200, { ok: true, snapshot: buildSnapshot(wsReal) });
    return true;
  }

  if (url.pathname === '/api/roadmap/l1/save') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const resolved = resolveEffectiveSettings({ dataDir, wsReal, pluginRoot, env: process.env });
    saveRoadmapL1(wsReal, body.content, {
      dataDir,
      workspaceSettings: resolved.workspace,
      expectedL1Hash: body.expectedL1Hash || '',
    });
    sendJson(res, 200, { ok: true, snapshot: buildSnapshot(wsReal) });
    return true;
  }

  if (url.pathname === '/api/roadmap/milestone/upsert') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const resolved = resolveEffectiveSettings({ dataDir, wsReal, pluginRoot, env: process.env });
    upsertRoadmapMilestone(wsReal, body, {
      dataDir,
      workspaceSettings: resolved.workspace,
      expectedL2Hash: body.expectedL2Hash || '',
    });
    sendJson(res, 200, { ok: true, snapshot: buildSnapshot(wsReal) });
    return true;
  }

  if (url.pathname === '/api/roadmap/node/upsert') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const resolved = resolveEffectiveSettings({ dataDir, wsReal, pluginRoot, env: process.env });
    if (typeof body.recommendedModel === 'string' && body.recommendedModel.trim()) {
      const mCheck = validateDispatchModel(body.recommendedModel, resolved.effective);
      if (!mCheck.ok) throw new HttpError(403, mCheck.reason);
    }
    upsertRoadmapNode(wsReal, body, {
      dataDir,
      workspaceSettings: resolved.workspace,
      expectedL2Hash: body.expectedL2Hash || '',
    });
    sendJson(res, 200, { ok: true, snapshot: buildSnapshot(wsReal) });
    return true;
  }

  if (url.pathname === '/api/roadmap/node/status') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const resolved = resolveEffectiveSettings({ dataDir, wsReal, pluginRoot, env: process.env });
    const { newlyUnlocked } = updateRoadmapNodeStatus(
      wsReal,
      { id: body.id, status: body.status, linkedConvId: body.linkedConvId },
      {
        dataDir,
        workspaceSettings: resolved.workspace,
        expectedL2Hash: body.expectedL2Hash || '',
      }
    );
    sendJson(res, 200, {
      ok: true,
      newlyUnlocked,
      snapshot: buildSnapshot(wsReal),
    });
    return true;
  }

  if (url.pathname === '/api/roadmap/node/delete') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const resolved = resolveEffectiveSettings({ dataDir, wsReal, pluginRoot, env: process.env });
    deleteRoadmapNode(wsReal, body.id, {
      dataDir,
      workspaceSettings: resolved.workspace,
      expectedL2Hash: body.expectedL2Hash || '',
    });
    sendJson(res, 200, { ok: true, snapshot: buildSnapshot(wsReal) });
    return true;
  }

  if (url.pathname === '/api/roadmap/node/contract') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const snap = buildSnapshot(wsReal);
    if (!snap.roadmap?.exists) throw new HttpError(404, 'Roadmap not initialized in workspace');
    const node = (snap.roadmap.graph?.nodes || []).find((n) => n.id === body.id);
    if (!node) throw new HttpError(404, `Workstream node ${body.id} not found`);
    const overlaps = (snap.roadmap.graph?.overlaps || []).filter(
      (o) => o.nodeA === node.id || o.nodeB === node.id
    );
    const contractPrompt = buildWorkstreamContractPrompt(node, {
      controllerId: snap.parsed?.controller?.currentControllerId || '',
      exclusiveLeaseEnabled: snap.settings?.effective?.exclusiveLeaseEnabled !== false,
      registryRelPath: snap.registryRelPath || '.agents/SESSION-REGISTRY.md',
      northStarBrief: snap.roadmap.northStarBrief || '',
      overlaps,
    });
    sendJson(res, 200, { ok: true, node, contractPrompt });
    return true;
  }

  if (url.pathname === '/api/roadmap/node/dispatch-hidden') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const snap = buildSnapshot(wsReal);
    if (!snap.roadmap?.exists) throw new HttpError(404, 'Roadmap not initialized in workspace');
    const ctrlId = String(snap.parsed?.controller?.currentControllerId || '').trim();
    if (!ctrlId || !isValidConvIdOrPrefix(ctrlId)) {
      throw new HttpError(400, '当前台账未登记合法的现役总控 conversationId，请先登记总控');
    }
    const node = (snap.roadmap.graph?.nodes || []).find((n) => n.id === body.id);
    if (!node) throw new HttpError(404, `Workstream node ${body.id} not found`);
    if (!body.force) {
      if (node.effectiveStatus === 'blocked') {
        const blockers = [...(node.unmetDeps || []), ...(node.missingDeps || [])].join(', ');
        throw new HttpError(409, `分支 ${node.id} 前置依赖尚未完成 (${blockers || '未知'})，请先推进前置节点`, {
          error: 'node_not_ready',
        });
      }
      if (node.effectiveStatus === 'done') {
        throw new HttpError(409, `分支 ${node.id} 已标记完成，无需重复派单`, {
          error: 'node_not_ready',
        });
      }
    }
    if (body.expectedL2Hash && snap.roadmap.l2Hash && body.expectedL2Hash !== snap.roadmap.l2Hash) {
      throw new HttpError(409, 'roadmap.json 已被外部修改，请刷新后再派单', {
        error: 'hash_conflict',
      });
    }

    const resolved = resolveEffectiveSettings({ dataDir, wsReal, pluginRoot, env: process.env });
    const chosenModel = node.recommendedModel || 'Gemini 4 Neon (High)';
    const mCheck = validateDispatchModel(chosenModel, resolved.effective);
    if (!mCheck.ok) {
      throw new HttpError(403, mCheck.reason);
    }

    const overlaps = (snap.roadmap.graph?.overlaps || []).filter(
      (o) => o.nodeA === node.id || o.nodeB === node.id
    );
    const contractPrompt = buildWorkstreamContractPrompt(node, {
      controllerId: ctrlId,
      exclusiveLeaseEnabled: snap.settings?.effective?.exclusiveLeaseEnabled !== false,
      registryRelPath: snap.registryRelPath || '.agents/SESSION-REGISTRY.md',
      northStarBrief: snap.roadmap.northStarBrief || '',
      overlaps,
    });
    const dispatchMsg = safePositionalMessage(
      `[CT_ROADMAP_DISPATCH] 请按「隐藏面优先」原则（优先原生 swarm 成员或 invoke_subagent，隔离档位 workspace="${node.isolation || 'share'}"，建议模型 ${mCheck.model}）为以下路线图分支派单并推进（零左侧栏污染）：\n\n` +
        contractPrompt
    );
    const preferredConvIds = collectRegistryCandidateConvIds
      ? collectRegistryCandidateConvIds(snap.parsed, [ctrlId])
      : [ctrlId];
    const resolvedProjId = resolveProjectId
      ? await resolveProjectId({
          explicitProjectId: body.projectId,
          wsReal,
          preferredConvIds,
          fallbackConvId: body.sourceConversationId,
          dataDir,
        })
      : body.projectId;
    await execAgentApiAsync(['send-message', '--title', `[路线图派单 ${node.id}]`, ctrlId, dispatchMsg], {
      projectId: resolvedProjId || undefined,
      cwd: wsReal,
    });
    invalidateMetadataCache(ctrlId);

    updateRoadmapNodeStatus(
      wsReal,
      { id: node.id, status: 'active' },
      {
        dataDir,
        workspaceSettings: resolved.workspace,
        onlyIfNotDone: true,
      }
    );
    sendJson(res, 200, {
      ok: true,
      nodeId: node.id,
      controllerId: ctrlId,
      snapshot: buildSnapshot(wsReal),
    });
    return true;
  }

  if (url.pathname === '/api/roadmap/node/dispatch-boost') {
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const execBoostDispatch = async () => {
      const snap = buildSnapshot(wsReal);
      if (!snap.roadmap?.exists) throw new HttpError(404, 'Roadmap not initialized in workspace');
      const node = (snap.roadmap.graph?.nodes || []).find((n) => n.id === body.id);
      if (!node) throw new HttpError(404, `Workstream node ${body.id} not found`);
      if (!body.force) {
        if (node.effectiveStatus === 'blocked') {
          const blockers = [...(node.unmetDeps || []), ...(node.missingDeps || [])].join(', ');
          throw new HttpError(
            409,
            `分支 ${node.id} 前置依赖尚未完成 (${blockers || '未知'})，请先推进前置节点`,
            { error: 'node_not_ready' }
          );
        }
        if (node.effectiveStatus === 'done') {
          throw new HttpError(409, `分支 ${node.id} 已标记完成，无需重复攻坚`, {
            error: 'node_not_ready',
          });
        }
      }
      if (body.expectedL2Hash && snap.roadmap.l2Hash && body.expectedL2Hash !== snap.roadmap.l2Hash) {
        throw new HttpError(409, 'roadmap.json 已被外部修改，请刷新后再派单', {
          error: 'hash_conflict',
        });
      }

      const resolved = resolveEffectiveSettings({ dataDir, wsReal, pluginRoot, env: process.env });
      const chosenModel =
        String(body.model || '').trim() ||
        resolved.effective.boostModel ||
        node.recommendedModel ||
        'Gemini 4 Neon (XHigh)';
      const mCheck = validateDispatchModel(chosenModel, resolved.effective);
      if (!mCheck.ok) {
        throw new HttpError(403, mCheck.reason);
      }

      const rawMode = String(body.dispatchMode ?? body.mode ?? '').trim().toLowerCase();
      if (!ALLOWED_DISPATCH_MODES.has(rawMode)) {
        throw new HttpError(400, `Unsupported dispatchMode: ${rawMode}`);
      }
      const dispatchMode = rawMode || 'plain';

      const rawCtrl = String(snap.parsed?.controller?.currentControllerId || '').trim();
      const ctrlId = isValidConvIdOrPrefix(rawCtrl) ? rawCtrl : '';
      const overlaps = (snap.roadmap.graph?.overlaps || []).filter(
        (o) => o.nodeA === node.id || o.nodeB === node.id
      );
      const contractPrompt = buildWorkstreamContractPrompt(node, {
        controllerId: ctrlId,
        exclusiveLeaseEnabled: resolved.effective.exclusiveLeaseEnabled !== false,
        registryRelPath: snap.registryRelPath || '.agents/SESSION-REGISTRY.md',
        northStarBrief: snap.roadmap.northStarBrief || '',
        overlaps,
      });
      const boostLockLabel =
        resolved.effective.exclusiveLeaseEnabled === false ? '无独占资源限制' : '纯离线无锁';
      const cliModel = normalizeModelForAgentApi(mCheck.model, resolved.effective);
      const preferredConvIds = collectRegistryCandidateConvIds
        ? collectRegistryCandidateConvIds(snap.parsed, [ctrlId])
        : ctrlId
          ? [ctrlId]
          : [];
      const resolvedProjId = resolveProjectId
        ? await resolveProjectId({
            explicitProjectId: body.projectId,
            wsReal,
            preferredConvIds,
            fallbackConvId: body.sourceConversationId,
            dataDir,
          })
        : '';

      if (dispatchMode === 'controller_boost') {
        if (!ctrlId) {
          throw new HttpError(
            400,
            '当前台账未登记合法的现役总控 conversationId，请先登记总控或切换为独立窗口空白预建 (draft_window)'
          );
        }
        const ctrlTel = inspectById(ctrlId, { env: process.env, cacheMap: transcriptCache });
        const controllerBoostActivated = Boolean(ctrlTel?.boostActivated);
        const dispatchMsg = safePositionalMessage(
          buildControllerBoostDispatchMessage({
            topic: `${node.id} ${node.title}`.trim(),
            prompt: contractPrompt,
            slashPrefix: '/boost',
            model: mCheck.model,
            nodeId: node.id,
            isolation: node.isolation || 'share',
            lockStatus: boostLockLabel,
            exclusiveLeaseEnabled: resolved.effective.exclusiveLeaseEnabled !== false,
            controllerBoostActivated,
            registryRelPath: snap.registryRelPath || '.agents/SESSION-REGISTRY.md',
          })
        );
        const apiResult = await execAgentApiAsync(
          ['send-message', '--title', `[Boost 派单 ${node.id}]`, ctrlId, dispatchMsg],
          { projectId: resolvedProjId || undefined, cwd: wsReal }
        );
        invalidateMetadataCache(ctrlId);
        updateRoadmapNodeStatus(
          wsReal,
          { id: node.id, status: 'active' },
          {
            dataDir,
            workspaceSettings: resolved.workspace,
            onlyIfNotDone: true,
          }
        );
        if (typeof logFlightSafe === 'function') {
          logFlightSafe({
            level: 'info',
            source: 'sidecar',
            event: 'boost_controller_dispatched',
            conv: ctrlId,
            message: `Dispatched [CT_BOOST_DISPATCH] for ${node.id} to active controller`,
            detail: { nodeId: node.id, cliModel, controllerBoostActivated },
          });
        }
        const slashNotice = controllerBoostActivated
          ? `已投递 [CT_BOOST_DISPATCH] 给已激活 Boost 的现役总控，无人值守直接执行。`
          : `已投递 [CT_BOOST_DISPATCH] 给现役总控（暂未检测到总控 /boost 芯片激活，将按后台双轮复核协议执行并显式传入 Model="inherit"）。`;
        sendJson(res, 200, {
          ok: true,
          dispatchMode: 'controller_boost',
          slashPrefix: '/boost',
          nodeId: node.id,
          controllerId: ctrlId,
          conversationId: ctrlId,
          deliveredToController: true,
          controllerBoostActivated,
          slashChipActivated: controllerBoostActivated,
          slashNotice,
          projectId: resolvedProjId,
          cliModel,
          enrolled: false,
          result: apiResult,
          snapshot: buildSnapshot(wsReal),
        });
        return true;
      }

      if (dispatchMode === 'draft_window') {
        const clipboardPrompt = buildDispatchPayload({
          prompt: contractPrompt,
          slashPrefix: '/boost',
          includeSlashPrefix: false,
          controllerId: ctrlId,
          exclusiveLeaseEnabled: resolved.effective.exclusiveLeaseEnabled !== false,
          lockStatus: boostLockLabel,
          registryRelPath: snap.registryRelPath || '.agents/SESSION-REGISTRY.md',
        });
        const draftTitle = buildDraftConversationTitle(`${node.id} ${node.title}`.trim(), '/boost');
        const lsDraft = await createConversationViaLs({
          projectId: resolvedProjId || undefined,
          title: draftTitle,
          model: cliModel,
          tags: ['control-tower', 'draft', 'boost'],
          env: process.env,
        });
        if (!lsDraft.ok) {
          if (typeof logFlightSafe === 'function') {
            logFlightSafe({
              level: 'info',
              source: 'sidecar',
              event: 'draft_window_fallback',
              message: `CreateConversation unavailable for ${node.id}; degraded to copy-only prompt`,
              detail: { nodeId: node.id, errorCode: lsDraft.errorCode || '' },
            });
          }
          sendJson(res, 200, {
            ok: true,
            dispatchMode: 'draft_window',
            draftCreated: false,
            fallbackCopyOnly: true,
            slashPrefix: '/boost',
            slashChipActivated: false,
            nodeId: node.id,
            conversationId: '',
            clipboardPrompt,
            lsError: lsDraft.errorMessage || 'Language Server 暂不可用',
            slashNotice:
              'Language Server 暂不可用，已复制纯净任务正文：请手动新建空白窗口，在输入框输入 / 点选 boost 芯片后粘贴发送（公开 API 不支持纯文本自动点亮 / 芯片）。',
            projectId: resolvedProjId,
            cliModel,
            enrolled: false,
            snapshot: buildSnapshot(wsReal),
          });
          return true;
        }

        clearBoostDiscoveryCache();
        const newConvId = lsDraft.conversationId;
        let enrolled = false;
        const regFound = findExistingRegistry(wsReal, {
          dataDir,
          workspaceSettings: resolved.workspace,
        });
        if (newConvId && regFound && body.enroll !== false) {
          const curMd = readFileSync(regFound.absPath, 'utf8');
          const ownerPaths = Array.isArray(node.ownership)
            ? node.ownership
            : Array.isArray(node.ownedPaths)
              ? node.ownedPaths
              : [];
          const nextMd = upsertActiveSessionRow(curMd, {
            conversationId: newConvId,
            topic: `${node.id} ${node.title}`.trim(),
            modelTool: `${mCheck.model} + /boost (待手选芯片)`,
            lockStatus: boostLockLabel,
            status: 'ACTIVE',
            paths: ownerPaths.length > 0 ? ownerPaths.join(', ') : '-',
          });
          atomicWriteText(regFound.absPath, nextMd.endsWith('\n') ? nextMd : `${nextMd}\n`);
          enrolled = true;
        }
        updateRoadmapNodeStatus(
          wsReal,
          { id: node.id, status: 'active', linkedConvId: newConvId || undefined },
          {
            dataDir,
            workspaceSettings: resolved.workspace,
            onlyIfNotDone: true,
          }
        );
        if (typeof logFlightSafe === 'function') {
          logFlightSafe({
            level: 'info',
            source: 'sidecar',
            event: 'draft_window_created',
            conv: newConvId,
            message: `Created empty /boost draft window for ${node.id} via ConversationService`,
            detail: { nodeId: node.id, cliModel, enrolled },
          });
        }
        sendJson(res, 200, {
          ok: true,
          dispatchMode: 'draft_window',
          draftCreated: true,
          fallbackCopyOnly: false,
          slashPrefix: '/boost',
          slashChipActivated: false,
          nodeId: node.id,
          conversationId: newConvId,
          clipboardPrompt,
          slashNotice:
            '已打开空白窗口并复制任务正文：请在输入框输入 / 点选 boost 芯片后粘贴发送（公开 API 不支持纯文本自动点亮 / 芯片）。',
          projectId: resolvedProjId,
          cliModel,
          enrolled,
          result: lsDraft.conversation,
          snapshot: buildSnapshot(wsReal),
        });
        return true;
      }

      const finalMessage = buildDispatchPayload({
        prompt: contractPrompt,
        slashPrefix: '/boost',
        controllerId: ctrlId,
        exclusiveLeaseEnabled: resolved.effective.exclusiveLeaseEnabled !== false,
        lockStatus: boostLockLabel,
        registryRelPath: snap.registryRelPath || '.agents/SESSION-REGISTRY.md',
      });

      const title = `${node.id} /boost ${node.title}`.slice(0, 80);
      const args = ['new-conversation', '--model', cliModel, '--title', title, safePositionalMessage(finalMessage)];
      const apiResult = await execAgentApiAsync(args, {
        projectId: resolvedProjId || undefined,
        cwd: wsReal,
      });
      const newConvId = extractConversationIdFromResult(apiResult);
      if (newConvId) clearBoostDiscoveryCache();

      let enrolled = false;
      const regFound = findExistingRegistry(wsReal, {
        dataDir,
        workspaceSettings: resolved.workspace,
      });
      if (newConvId && regFound) {
        const curMd = readFileSync(regFound.absPath, 'utf8');
        const ownerPaths = Array.isArray(node.ownership)
          ? node.ownership
          : Array.isArray(node.ownedPaths)
            ? node.ownedPaths
            : [];
        const nextMd = upsertActiveSessionRow(curMd, {
          conversationId: newConvId,
          topic: `${node.id} ${node.title}`.trim(),
          modelTool: `${mCheck.model} + /boost`,
          lockStatus: boostLockLabel,
          status: 'ACTIVE',
          paths: ownerPaths.length > 0 ? ownerPaths.join(', ') : '-',
        });
        atomicWriteText(regFound.absPath, nextMd.endsWith('\n') ? nextMd : `${nextMd}\n`);
        enrolled = true;
      }

      updateRoadmapNodeStatus(
        wsReal,
        { id: node.id, status: 'active', linkedConvId: newConvId || undefined },
        {
          dataDir,
          workspaceSettings: resolved.workspace,
          onlyIfNotDone: true,
        }
      );

      if (typeof logFlightSafe === 'function') {
        logFlightSafe({
          level: 'info',
          source: 'sidecar',
          event: 'boost_dispatched',
          conv: newConvId,
          message: `Launched plain /boost-labeled workstream ${node.id} via ${cliModel} (slash chip not activated)`,
          detail: { nodeId: node.id, cliModel, enrolled, dispatchMode: 'plain', slashChipActivated: false },
        });
      }

      sendJson(res, 200, {
        ok: true,
        dispatchMode: 'plain',
        slashPrefix: '/boost',
        slashChipActivated: false,
        slashNotice: buildSlashPlainNotice('/boost'),
        nodeId: node.id,
        conversationId: newConvId,
        projectId: resolvedProjId,
        cliModel,
        enrolled,
        result: apiResult,
        snapshot: buildSnapshot(wsReal),
      });
      return true;
    };

    if (typeof withWorkspaceMutex === 'function') {
      return await withWorkspaceMutex(wsReal, execBoostDispatch);
    }
    return await execBoostDispatch();
  }

  return false;
}
