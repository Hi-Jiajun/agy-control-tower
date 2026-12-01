import { existsSync, readFileSync } from 'node:fs';
import { loadWorkspaceInbox, summarizeInbox } from '../../../lib/inbox.mjs';
import {
  findExistingRegistry,
  loadKnownWorkspaces,
  normalizeWorkspaceInput,
} from '../../../lib/paths.mjs';
import { parseRegistry } from '../../../lib/registry.mjs';
import { loadWorkspaceRoadmap } from '../../../lib/roadmap.mjs';
import {
  loadGlobalSettings,
  loadPluginSettings,
  readHostPermissionPolicy,
  resolveEffectiveSettings,
} from '../../../lib/settings.mjs';
import { loadPluginState } from '../../../lib/transcript.mjs';
import {
  disambiguateWorkspaceLabels,
  formatWorkspaceLabel,
  isLeaseIdle,
} from '../ui-logic.mjs';

/**
 * Strictly read-only cross-workspace global summary across all Control Tower workspaces.
 * Focuses on workspaces that have an active SESSION-REGISTRY.md (or roadmap) plus the current workspace.
 */
export function buildMultiWorkspaceOverview({
  currentWorkspace = '',
  recentWorkspaces = [],
  dataDir = '',
  pluginRoot = '',
} = {}) {
  const cleanCurrent = currentWorkspace
    ? normalizeWorkspaceInput(currentWorkspace, { throwOnInvalid: false }) || ''
    : '';
  const candidates = loadKnownWorkspaces(dataDir, {
    seedWorkspaces: [cleanCurrent, ...(Array.isArray(recentWorkspaces) ? recentWorkspaces : [])],
    maxEntries: 24,
  });
  // Sort shallower directories first (except current workspace) so parent workspace wins when sharing a subdirectory registry
  candidates.sort((a, b) => {
    if (a === cleanCurrent) return -1;
    if (b === cleanCurrent) return 1;
    const depthA = a.split(/[\\/]+/).filter(Boolean).length;
    const depthB = b.split(/[\\/]+/).filter(Boolean).length;
    return depthA - depthB;
  });

  const pluginState = dataDir && existsSync(dataDir) ? loadPluginState(dataDir) : { controllers: {} };
  const preloadedPlugin = loadPluginSettings(dataDir);
  const preloadedGlobal = loadGlobalSettings(dataDir);
  const preloadedHostPerm = readHostPermissionPolicy({ env: process.env });
  const seenRegistryPaths = new Set();
  const workspaces = [];
  let totalP0 = 0;
  let totalP1 = 0;
  let totalUnread = 0;
  let otherAttentionCount = 0;

  for (const wsReal of candidates) {
    if (!existsSync(wsReal)) continue;
    const resolved = resolveEffectiveSettings({
      dataDir,
      wsReal,
      pluginRoot,
      env: process.env,
      includeDocs: false,
      preloadedPlugin,
      preloadedGlobal,
      preloadedHostPerm,
    });
    const found = findExistingRegistry(wsReal, {
      dataDir,
      workspaceSettings: resolved.workspace,
    });
    const isCurrent = Boolean(cleanCurrent && wsReal === cleanCurrent);
    if (found?.absPath) {
      if (seenRegistryPaths.has(found.absPath) && !isCurrent) {
        continue;
      }
      seenRegistryPaths.add(found.absPath);
    }

    let roadmapDone = 0;
    let roadmapTotal = 0;
    let roadmapReady = 0;
    let roadmapExists = false;
    try {
      const rm = loadWorkspaceRoadmap(wsReal, {
        dataDir,
        workspaceSettings: resolved.workspace,
        includeHandoffs: false,
      });
      if (rm.exists && rm.graph) {
        roadmapExists = true;
        roadmapDone = rm.graph.counts?.done || 0;
        roadmapTotal = rm.graph.counts?.total || 0;
        roadmapReady = rm.graph.counts?.ready || 0;
      }
    } catch {
      roadmapExists = false;
    }

    // Focus global drawer on Control Tower workspaces (plus currently open workspace)
    if (!found && !roadmapExists && !isCurrent) {
      continue;
    }

    let ctrlId = '';
    let ctrlStatus = '';
    let leaseStatus = '未建台账';
    let leaseIdle = true;
    let activeCount = 0;
    let queueCount = 0;

    if (found && existsSync(found.absPath)) {
      try {
        const parsed = parseRegistry(readFileSync(found.absPath, 'utf8'));
        ctrlId = String(parsed.controller?.currentControllerId || '').trim();
        ctrlStatus = String(parsed.controller?.currentControllerStatus || '').trim();
        const leaseEnabled = resolved.effective.exclusiveLeaseEnabled !== false;
        leaseStatus = leaseEnabled ? String(parsed.lease?.lockStatus || 'IDLE').trim() : '无独占锁';
        leaseIdle = isLeaseIdle(leaseStatus, leaseEnabled);
        activeCount = (parsed.activeSessions || []).length;
        queueCount = (parsed.queue || []).length;
      } catch {
        leaseStatus = '解析异常';
      }
    }

    const ctrlLower = ctrlId.toLowerCase();
    const handoverIgnored = Boolean(
      ctrlId &&
        (pluginState.controllers?.[ctrlId]?.handoverIgnored ||
          (ctrlLower.length >= 8 &&
            Object.entries(pluginState.controllers || {}).some(([k, v]) => {
              if (!v?.handoverIgnored) return false;
              const kl = String(k || '').trim().toLowerCase();
              return kl.length >= 8 && (kl.startsWith(ctrlLower) || ctrlLower.startsWith(kl));
            })))
    );
    const inboxSummary = summarizeInbox(loadWorkspaceInbox(dataDir, wsReal), {
      focusCooldownSec: resolved.plugin.focusCooldownSec,
      activeControllerId: ctrlId,
      handoverIgnored,
    });

    const p0 = inboxSummary.unreadCounts?.P0 || 0;
    const p1 = inboxSummary.unreadCounts?.P1 || 0;
    const p2 = inboxSummary.unreadCounts?.P2 || 0;
    const unread = inboxSummary.unreadCounts?.total || 0;

    totalP0 += p0;
    totalP1 += p1;
    totalUnread += unread;
    if (!isCurrent && (p0 > 0 || p1 > 0)) {
      otherAttentionCount += p0 + p1;
    }

    const lbl = formatWorkspaceLabel(wsReal);
    workspaces.push({
      workspace: wsReal,
      shortName: lbl.name,
      isCurrent,
      registryExists: Boolean(found),
      registryIsManaged: Boolean(found?.isManaged),
      controllerId: ctrlId,
      controllerStatus: ctrlStatus,
      leaseStatus,
      leaseIdle,
      activeSessionCount: activeCount,
      queueCount,
      focusMode: inboxSummary.focus?.mode || 'idle',
      unreadCounts: { P0: p0, P1: p1, P2: p2, total: unread },
      roadmapExists,
      roadmapDone,
      roadmapTotal,
      roadmapReady,
    });
  }

  const labelMap = disambiguateWorkspaceLabels(workspaces.map((w) => w.workspace));
  for (const w of workspaces) {
    w.shortName = labelMap.get(w.workspace) || w.shortName;
  }

  workspaces.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    if (b.unreadCounts.P0 !== a.unreadCounts.P0) return b.unreadCounts.P0 - a.unreadCounts.P0;
    if (b.unreadCounts.P1 !== a.unreadCounts.P1) return b.unreadCounts.P1 - a.unreadCounts.P1;
    if (b.activeSessionCount !== a.activeSessionCount) return b.activeSessionCount - a.activeSessionCount;
    return a.shortName.localeCompare(b.shortName);
  });

  return {
    workspaceCount: workspaces.length,
    totalP0,
    totalP1,
    totalUnread,
    otherAttentionCount,
    workspaces,
  };
}

export function handleWorkspacesRoute({
  req,
  res,
  url,
  dataDir,
  pluginRoot,
  loadRecentWorkspaces,
  sendJson,
}) {
  if (req.method === 'GET' && url.pathname === '/api/workspaces/overview') {
    const currentRaw = url.searchParams.get('workspace') || '';
    const currentWs = currentRaw ? normalizeWorkspaceInput(currentRaw, { throwOnInvalid: false }) || '' : '';
    const overview = buildMultiWorkspaceOverview({
      currentWorkspace: currentWs,
      recentWorkspaces: loadRecentWorkspaces(),
      dataDir,
      pluginRoot,
    });
    sendJson(res, 200, { ok: true, multiWorkspace: overview });
    return true;
  }
  return false;
}
