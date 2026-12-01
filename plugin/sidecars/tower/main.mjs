import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ackInboxItems,
  buildUnifiedAttentionBanner,
  cleanupWorkspaceInbox,
  clearDeferredReceipt,
  evaluateFocusGate,
  evaluateSentinelSweep,
  loadWorkspaceInbox,
  summarizeInbox,
} from '../../lib/inbox.mjs';
import {
  appendFlightEvent,
  buildDiagnosticReport,
  clearFlightLogs,
  getFlightLogPath,
  readFlightEvents,
  SLOW_OP_THRESHOLD_MS,
  SLOW_RPC_THRESHOLD_MS,
  summarizeFlightEvents,
} from '../../lib/logger.mjs';
import {
  assertSafeTargetWithinRoot,
  atomicWriteText,
  findExistingRegistry,
  getWorkspaceSettingsDir,
  isSidecarProjectInConfig,
  loadKnownWorkspaces,
  MANAGED_REGISTRY_VIRTUAL_REL,
  normalizeWorkspaceInput,
  PathError,
  readJsonSafe,
  recordKnownWorkspace,
  resolveAgentApiSpec,
  resolveAppDataDirs,
  resolvePluginDataDir,
  resolveRegistryTarget,
  resolveWorkspaceProjectIdFromConfig,
  sha256,
} from '../../lib/paths.mjs';
import {
  archiveActiveSession,
  deleteQueueRow,
  extractTemplatesFromMarkdown,
  parseRegistry,
  rolloverArchivedSessions,
  updateControllerSection,
  updateLeaseSection,
  upsertActiveSessionRow,
  upsertQueueRow,
} from '../../lib/registry.mjs';
import {
  loadWorkspaceRoadmap,
  updateRoadmapNodeStatus,
} from '../../lib/roadmap.mjs';
import {
  loadGlobalSettings,
  loadPluginSettings,
  MODEL_PRESETS,
  normalizeModelForAgentApi,
  resetDocOverride,
  resetGlobalSettings,
  resetPluginSettings,
  resetWorkspaceSettings,
  resolveEffectiveSettings,
  sanitizeGlobalSettings,
  saveDocOverride,
  saveGlobalSettings,
  savePluginSettings,
  saveWorkspaceSettings,
  validateDispatchModel,
} from '../../lib/settings.mjs';
import {
  inspectBoostPipeline,
  inspectById,
  inspectHiddenSurfaces,
  inspectNativeSwarm,
  inspectTranscript,
  isValidConvIdOrPrefix,
  loadPluginState,
  resolveBrainTranscript,
  updatePluginState,
} from '../../lib/transcript.mjs';
import {
  ALLOWED_DISPATCH_MODES,
  ALLOWED_SLASH_PREFIXES,
  buildControllerBoostDispatchMessage,
  buildDispatchPayload,
  buildDraftConversationTitle,
  buildSlashPlainNotice,
  clearMetadataCache,
  execAgentApiAsync,
  extractConversationIdFromResult,
  extractConversationProjectInfo,
  getConversationMetadataCached,
  hasModelToolBoostTag,
  invalidateMetadataCache,
  safePositionalMessage,
  stripLeadingSlashCommands,
} from './lib/agentapi.mjs';
import { createConversationViaLs, hasLsRpcConfig } from './lib/ls-rpc.mjs';
import { clearBoostDiscoveryCache, handleBoostRoute, isBoostTitle } from './routes/boost.mjs';
import { handleInboxAndSwarmRoute } from './routes/inbox.mjs';
import { handleRoadmapRoute } from './routes/roadmap.mjs';
import { buildMultiWorkspaceOverview, handleWorkspacesRoute } from './routes/workspaces.mjs';
import { buildClassicAppBundle, computeAssetStamp, computeBundleSignature } from './lib/bundle.mjs';
import { SseHub } from './lib/sse-hub.mjs';
import { isLeaseIdle } from './ui-logic.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..', '..');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_BODY_BYTES = 3 * 1024 * 1024;
const INLINE_RAW_CONTENT_MAX_BYTES = 128 * 1024;
const SNAPSHOT_ARCHIVED_LIMIT = 30;
const MAX_CACHE_ENTRIES = 240;
const MULTI_WS_CACHE_TTL_MS = 5000;
const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
});
const NO_STORE_HEADERS = Object.freeze({
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  ...SECURITY_HEADERS,
});

function isLoopbackHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
}

const RPC_API_ROUTES = new Set([
  '/api/dispatch/create',
  '/api/inbox/deliver',
  '/api/roadmap/node/dispatch-hidden',
  '/api/roadmap/node/dispatch-boost',
  '/api/boost/discover',
  '/api/boost/relay',
  '/api/swarm/cleanup-request',
]);

class HttpError extends Error {
  constructor(status, message, extra = null) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function getDataDir() {
  return resolvePluginDataDir({ env: process.env });
}

function getRecentPath() {
  return join(getDataDir(), 'recent-workspaces.json');
}

function findPreloadJs() {
  const require = createRequire(import.meta.url);
  try {
    const preloadPath = require.resolve('sidecar_sdk/preload.js');
    if (existsSync(preloadPath)) return readFileSync(preloadPath, 'utf8');
  } catch {
    // not loaded via sidecar_sdk register_loader
  }
  try {
    const sdkEntry = require.resolve('sidecar_sdk');
    const candidate = join(dirname(sdkEntry), 'preload.js');
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8');
  } catch {
    // fallback below
  }
  for (const appDir of resolveAppDataDirs({ env: process.env })) {
    const cand = join(appDir, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js');
    if (existsSync(cand)) {
      try {
        return readFileSync(cand, 'utf8');
      } catch {
        // ignore
      }
    }
  }
  return 'window.sidecar = window.sidecar || { getWorkspaceUris: async () => [], onWorkspaceChange: () => () => {} };\n';
}

function readPluginMeta() {
  const raw = readJsonSafe(join(PLUGIN_ROOT, 'plugin.json'), {});
  return {
    name: raw?.name || 'control-tower',
    displayName: raw?.displayName || 'Control Tower',
    version: raw?.version || '1.12.0',
  };
}

function loadRecentWorkspaces(seedWs = '') {
  return loadKnownWorkspaces(getDataDir(), {
    seedWorkspaces: seedWs ? [seedWs] : [],
    maxEntries: 24,
  });
}

function recordRecentWorkspace(wsReal) {
  try {
    return recordKnownWorkspace(getDataDir(), wsReal, { maxEntries: 24 });
  } catch {
    return wsReal ? [wsReal] : [];
  }
}

class ControlTowerServer {
  #port;
  #token;
  #staticAssets;
  #transcriptCache;
  #server;
  #activeWorkspace;
  #sentinelTimer;
  #sentinelRunning;
  #workspaceMutexes;
  #flushInFlight;
  #lastAuthRejectLogAt;
  #sseHub;
  #bundleCache;
  #multiWsCache;
  #cacheWarmLoaded;

  constructor({
    port = Number.parseInt(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || '0', 10),
    token = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '',
  } = {}) {
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error('Invalid ANTIGRAVITY_SIDECAR_WEB_PORT');
    }
    this.#port = port;
    this.#token = token;
    this.#transcriptCache = {};
    this.#cacheWarmLoaded = false;
    this.#activeWorkspace = '';
    this.#sentinelTimer = null;
    this.#sentinelRunning = false;
    this.#workspaceMutexes = new Map();
    this.#flushInFlight = new Set();
    this.#lastAuthRejectLogAt = 0;
    this.#bundleCache = null;
    this.#multiWsCache = null;
    this.#sseHub = new SseHub({
      onFsEvent: ({ workspace }) => {
        this.#invalidateMultiWsCache();
        const targetWs = workspace || this.#activeWorkspace;
        if (targetWs) {
          void this.#flushDeferredReceiptForWorkspace(targetWs);
        }
      },
    });
    this.#staticAssets = new Map([
      ['/', { file: join(__dirname, 'index.html'), type: 'text/html; charset=utf-8' }],
      ['/index.html', { file: join(__dirname, 'index.html'), type: 'text/html; charset=utf-8' }],
      ['/styles.css', { file: join(__dirname, 'styles.css'), type: 'text/css; charset=utf-8' }],
      ['/boot-guard.js', { file: join(__dirname, 'boot-guard.js'), type: 'application/javascript; charset=utf-8' }],
      ['/app.js', { file: join(__dirname, 'app.js'), type: 'application/javascript; charset=utf-8' }],
      ['/ui-logic.mjs', { file: join(__dirname, 'ui-logic.mjs'), type: 'application/javascript; charset=utf-8' }],
      ['/views/overview.mjs', { file: join(__dirname, 'views', 'overview.mjs'), type: 'application/javascript; charset=utf-8' }],
      ['/views/sessions.mjs', { file: join(__dirname, 'views', 'sessions.mjs'), type: 'application/javascript; charset=utf-8' }],
      ['/views/roadmap.mjs', { file: join(__dirname, 'views', 'roadmap.mjs'), type: 'application/javascript; charset=utf-8' }],
      ['/views/settings.mjs', { file: join(__dirname, 'views', 'settings.mjs'), type: 'application/javascript; charset=utf-8' }],
    ]);
  }

  #warmTranscriptCacheOnce(dataDir) {
    if (this.#cacheWarmLoaded) return;
    this.#cacheWarmLoaded = true;
    if (!dataDir || !existsSync(dataDir)) return;
    try {
      const persisted = loadPluginState(dataDir)?.transcriptCache;
      if (persisted && typeof persisted === 'object') {
        this.#transcriptCache = { ...persisted, ...this.#transcriptCache };
        this.#pruneCache();
      }
    } catch {
      // ignore warmup error
    }
  }

  #pruneCache() {
    const keys = Object.keys(this.#transcriptCache);
    if (keys.length <= MAX_CACHE_ENTRIES) return;
    keys.sort(
      (a, b) =>
        (this.#transcriptCache[b]?.updatedAt || 0) -
        (this.#transcriptCache[a]?.updatedAt || 0)
    );
    const next = {};
    for (const k of keys.slice(0, MAX_CACHE_ENTRIES)) {
      next[k] = this.#transcriptCache[k];
    }
    this.#transcriptCache = next;
  }

  #validToken(req, url) {
    if (!this.#token) return true;
    const raw = req.headers['x-sidecar-token'] ?? url.searchParams.get('token');
    if (typeof raw !== 'string' || !raw) return false;
    const a = createHash('sha256').update(raw, 'utf8').digest();
    const b = createHash('sha256').update(this.#token, 'utf8').digest();
    return timingSafeEqual(a, b);
  }

  #invalidateMultiWsCache() {
    this.#multiWsCache = null;
  }

  #getMultiWorkspaceOverview({ currentWorkspace = '', recentWorkspaces = [], dataDir = '' } = {}) {
    const recentList = Array.isArray(recentWorkspaces) ? recentWorkspaces : [];
    const key = `${currentWorkspace}::${recentList.join('|')}::${dataDir}`;
    const now = Date.now();
    if (
      this.#multiWsCache &&
      this.#multiWsCache.key === key &&
      now - this.#multiWsCache.ts < MULTI_WS_CACHE_TTL_MS
    ) {
      return this.#multiWsCache.data;
    }
    const data = buildMultiWorkspaceOverview({
      currentWorkspace,
      recentWorkspaces: recentList,
      dataDir,
      pluginRoot: PLUGIN_ROOT,
    });
    this.#multiWsCache = { key, ts: now, data };
    return data;
  }

  #getClassicBundle() {
    const sig = computeBundleSignature(__dirname);
    if (this.#bundleCache && this.#bundleCache.sig === sig) {
      return this.#bundleCache;
    }
    this.#bundleCache = buildClassicAppBundle(__dirname);
    return this.#bundleCache;
  }

  #validHost(req) {
    const host = req.headers.host;
    if (!host || typeof host !== 'string') return true;
    try {
      const parsed = new URL(`http://${host}`);
      return isLoopbackHostname(parsed.hostname);
    } catch {
      return false;
    }
  }

  #validOrigin(req) {
    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (secFetchSite === 'cross-site') return false;
    const origin = req.headers.origin;
    if (!origin || typeof origin !== 'string') return true;
    if (origin.startsWith('vscode-webview://') || origin.startsWith('file://')) return true;
    if (origin === 'null') {
      return Boolean(this.#token) || secFetchSite === 'same-origin' || secFetchSite === 'none';
    }
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      return isLoopbackHostname(parsed.hostname);
    } catch {
      return false;
    }
  }

  #logFlightSafe(entry, { allowCreate = true } = {}) {
    const d = getDataDir();
    if (!allowCreate && !existsSync(d)) return;
    if (appendFlightEvent(d, entry)) {
      this.#sseHub.notifyDiagnostics({ reason: entry?.event || 'flight_log' });
    }
  }

  #computeFlightLogStamp(dataDir) {
    if (!dataDir) return '0';
    try {
      const p = getFlightLogPath(dataDir);
      if (!existsSync(p)) return '0';
      const st = statSync(p);
      return `${st.size}:${Math.trunc(st.mtimeMs)}`;
    } catch {
      return '0';
    }
  }

  async #withWorkspaceMutex(wsReal, fn) {
    if (!wsReal) return fn();
    const prev = this.#workspaceMutexes.get(wsReal) || Promise.resolve();
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    const chain = prev.then(() => gate);
    this.#workspaceMutexes.set(wsReal, chain);
    try {
      await prev;
      return await fn();
    } finally {
      release();
      if (this.#workspaceMutexes.get(wsReal) === chain) {
        this.#workspaceMutexes.delete(wsReal);
      }
    }
  }

  #sendJson(res, status, obj, extraHeaders = {}) {
    if (res.headersSent || res.writableEnded) return;
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    });
    res.end(JSON.stringify(obj));
  }

  async #readBody(req) {
    return await new Promise((resolveBody, rejectBody) => {
      const chunks = [];
      let total = 0;
      let settled = false;

      const timer = setTimeout(() => {
        done(new HttpError(408, 'Request body read timeout'));
      }, 15000);
      if (typeof timer.unref === 'function') timer.unref();

      const done = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) rejectBody(err);
        else resolveBody(val);
      };

      req.on('data', (chunk) => {
        if (settled) return;
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          chunks.length = 0;
          req.pause();
          done(new HttpError(413, 'Request body too large'));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (settled) return;
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) return done(null, {});
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        if (!ct.includes('application/json')) {
          return done(
            new HttpError(415, 'Content-Type must be application/json', {
              error: 'unsupported_media_type',
            })
          );
        }
        try {
          const parsed = JSON.parse(raw);
          done(null, parsed && typeof parsed === 'object' ? parsed : {});
        } catch {
          done(new HttpError(400, 'Invalid JSON body'));
        }
      });
      req.on('aborted', () => done(new HttpError(400, 'Request aborted')));
      req.on('close', () => {
        if (!settled) done(new HttpError(400, 'Request stream closed early'));
      });
      req.on('error', (err) => done(err));
    });
  }

  #activateWorkspaceIfIdle(wsReal, dataDir) {
    if (!wsReal) return;
    if (!this.#activeWorkspace) {
      this.#activeWorkspace = wsReal;
      this.#sseHub.trackWorkspace(wsReal, dataDir);
      this.#ensureSentinelTimer();
    }
  }

  #buildSnapshot(
    wsRaw,
    { recentOverride = null, allowRecentFallback = true, includeRawContent = false } = {}
  ) {
    const dataDir = getDataDir();
    const plugin = readPluginMeta();
    const recent = recentOverride || loadRecentWorkspaces();
    const wsReal = wsRaw
      ? normalizeWorkspaceInput(wsRaw, { throwOnInvalid: true })
      : allowRecentFallback
        ? recent[0] || null
        : null;

    const resolved = resolveEffectiveSettings({
      dataDir,
      wsReal: wsReal || '',
      pluginRoot: PLUGIN_ROOT,
      env: process.env,
    });
    const templates = extractTemplatesFromMarkdown(resolved.docs['templates.md']?.content || '');
    const settingsPayload = { ...resolved, modelPresets: MODEL_PRESETS };
    const emptySwarm = { active: false, title: '', members: [], recentPosts: [] };
    const emptySurfaces = { swarm: emptySwarm, subagents: [], workflows: [], topLevel: [] };
    const emptyInbox = summarizeInbox(null, { focusCooldownSec: resolved.plugin.focusCooldownSec });
    const emptyRoadmap = {
      exists: false,
      isManaged: false,
      l1Rel: '',
      l2Rel: '',
      l1Path: '',
      l2Path: '',
      l1Content: '',
      northStarBrief: '',
      data: null,
      graph: null,
    };

    const capabilities = {
      agentapiAvailable: Boolean(resolveAgentApiSpec({ env: process.env }).available),
      lsRpcAvailable: hasLsRpcConfig(process.env),
    };

    if (!wsReal) {
      const multiWorkspace = this.#getMultiWorkspaceOverview({
        currentWorkspace: '',
        recentWorkspaces: recent,
        dataDir,
      });
      return this.#attachSnapshotSig({
        plugin,
        capabilities,
        workspace: '',
        recentWorkspaces: recent,
        multiWorkspace,
        registryExists: false,
        registryIsManaged: false,
        registryRelPath: '',
        registryPath: '',
        hash: '',
        content: '',
        parsed: parseRegistry(''),
        templates,
        settings: settingsPayload,
        nativeSwarm: emptySwarm,
        executionSurfaces: emptySurfaces,
        inbox: emptyInbox,
        roadmap: emptyRoadmap,
        attention: { items: [], handoverIgnored: false },
      });
    }

    const found = findExistingRegistry(wsReal, {
      dataDir,
      workspaceSettings: resolved.workspace,
    });
    const wsRoadmap = loadWorkspaceRoadmap(wsReal, {
      dataDir,
      workspaceSettings: resolved.workspace,
    });
    const multiWorkspace = this.#getMultiWorkspaceOverview({
      currentWorkspace: wsReal,
      recentWorkspaces: recent,
      dataDir,
    });

    if (!found) {
      const wsInboxSummary = summarizeInbox(loadWorkspaceInbox(dataDir, wsReal), {
        focusCooldownSec: resolved.plugin.focusCooldownSec,
      });
      return this.#attachSnapshotSig({
        plugin,
        capabilities,
        workspace: wsReal,
        recentWorkspaces: recent,
        multiWorkspace,
        registryExists: false,
        registryIsManaged: false,
        registryRelPath: '',
        registryPath: '',
        hash: '',
        content: '',
        parsed: parseRegistry(''),
        templates,
        settings: settingsPayload,
        nativeSwarm: emptySwarm,
        executionSurfaces: emptySurfaces,
        inbox: wsInboxSummary,
        roadmap: wsRoadmap,
        attention: { items: [], handoverIgnored: false },
      });
    }

    this.#warmTranscriptCacheOnce(dataDir);
    const content = readFileSync(found.absPath, 'utf8');
    const contentBytes = Buffer.byteLength(content, 'utf8');
    const parsed = parseRegistry(content);
    const archivedTotal = parsed.archivedSessions.length;
    parsed.archivedTotal = archivedTotal;
    if (parsed.archivedSessions.length > SNAPSHOT_ARCHIVED_LIMIT) {
      parsed.archivedSessions = parsed.archivedSessions.slice(-SNAPSHOT_ARCHIVED_LIMIT);
    }
    const ctrlId = String(parsed.controller.currentControllerId || '').trim();
    if (ctrlId) {
      parsed.controller.telemetry = inspectById(ctrlId, {
        env: process.env,
        cacheMap: this.#transcriptCache,
      });
      parsed.controller.boostActivated = Boolean(parsed.controller.telemetry?.boostActivated);
      parsed.controller.boostIntended = Boolean(parsed.controller.telemetry?.boostIntended);
    } else {
      parsed.controller.boostActivated = false;
      parsed.controller.boostIntended = false;
    }
    parsed.activeSessions = parsed.activeSessions.map((s) => {
      const tel = s.conversationId
        ? inspectById(s.conversationId, {
            env: process.env,
            cacheMap: this.#transcriptCache,
          })
        : null;
      const modelToolBoostHit = hasModelToolBoostTag(s.modelTool);
      const topicBoostHit = isBoostTitle(s.topic);
      let boostPipeline = null;
      if (tel && tel.exists && tel.boostActivated && s.conversationId) {
        boostPipeline = inspectBoostPipeline(s.conversationId, {
          env: process.env,
          cacheMap: this.#transcriptCache,
        });
        if (boostPipeline) {
          const rawMs = tel.lastUpdatedAt ? Date.parse(tel.lastUpdatedAt) : 0;
          const pipeMs = boostPipeline.effectiveLastUpdatedAt
            ? Date.parse(boostPipeline.effectiveLastUpdatedAt)
            : 0;
          tel.boostPipeline = boostPipeline;
          tel.effectiveLastUpdatedAt =
            (Number.isFinite(pipeMs) ? pipeMs : 0) > (Number.isFinite(rawMs) ? rawMs : 0)
              ? boostPipeline.effectiveLastUpdatedAt
              : tel.lastUpdatedAt || boostPipeline.effectiveLastUpdatedAt || '';
        }
      }
      const boostActivated = Boolean(tel?.boostActivated || boostPipeline);
      const boostIntended =
        !boostActivated && Boolean(tel?.boostIntended || modelToolBoostHit || topicBoostHit);
      return {
        ...s,
        isBoost: boostActivated,
        boostActivated,
        boostIntended,
        telemetry: tel,
      };
    });

    const nativeSwarm = ctrlId
      ? inspectNativeSwarm(ctrlId, { env: process.env, cacheMap: this.#transcriptCache })
      : emptySwarm;
    const hidden = ctrlId
      ? inspectHiddenSurfaces(ctrlId, { env: process.env, cacheMap: this.#transcriptCache })
      : { subagents: [], workflows: [] };
    this.#pruneCache();

    const pluginState = loadPluginState(dataDir);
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
    const wsInboxSummary = summarizeInbox(loadWorkspaceInbox(dataDir, wsReal), {
      focusCooldownSec: resolved.plugin.focusCooldownSec,
      activeControllerId: ctrlId,
      handoverIgnored,
      controllerLastUpdatedAt: parsed.controller?.telemetry?.lastUpdatedAt || '',
    });
    const attention = buildUnifiedAttentionBanner(wsInboxSummary, {
      activeControllerId: ctrlId,
      controllerCompactions: Number(parsed.controller?.telemetry?.compactions || 0),
      compactionThreshold: resolved.effective.controllerCompactionThreshold || 5,
      handoverIgnored,
    });

    const executionSurfaces = {
      swarm: nativeSwarm,
      subagents: hidden.subagents,
      workflows: hidden.workflows,
      topLevel: parsed.activeSessions,
    };

    const contentOmitted = !includeRawContent && contentBytes > INLINE_RAW_CONTENT_MAX_BYTES;
    return this.#attachSnapshotSig({
      plugin,
      capabilities,
      workspace: wsReal,
      recentWorkspaces: recent,
      multiWorkspace,
      registryExists: true,
      registryIsManaged: Boolean(found.isManaged),
      registryRelPath: found.relPath,
      registryPath: found.absPath,
      hash: sha256(content),
      content: contentOmitted ? '' : content,
      contentOmitted,
      contentBytes,
      parsed,
      templates,
      settings: settingsPayload,
      nativeSwarm,
      executionSurfaces,
      inbox: wsInboxSummary,
      roadmap: wsRoadmap,
      attention,
    });
  }

  #attachSnapshotSig(snap) {
    const sigPayload = JSON.stringify({
      ws: snap.workspace,
      recent: snap.recentWorkspaces,
      cap: Boolean(snap.capabilities?.agentapiAvailable),
      lsCap: Boolean(snap.capabilities?.lsRpcAvailable),
      mw: snap.multiWorkspace?.totalUnread,
      mwC: snap.multiWorkspace?.workspaceCount,
      h: snap.hash,
      arch: snap.parsed?.archivedTotal || 0,
      ctrlTel: snap.parsed?.controller?.telemetry,
      actTel: (snap.parsed?.activeSessions || []).map((s) => [
        s.conversationId,
        s.status,
        Boolean(s.boostActivated),
        Boolean(s.boostIntended),
        s.telemetry?.maxStepIndex,
        s.telemetry?.compactions,
        s.telemetry?.lastStatus,
        s.telemetry?.lastError,
        s.telemetry?.effectiveLastUpdatedAt || s.telemetry?.lastUpdatedAt,
        s.telemetry?.boostPipeline
          ? [
              s.telemetry.boostPipeline.active,
              s.telemetry.boostPipeline.runningWorkers,
              s.telemetry.boostPipeline.completedWorkers,
              s.telemetry.boostPipeline.totalSteps,
            ]
          : null,
      ]),
      swarm: snap.nativeSwarm,
      subs: snap.executionSurfaces?.subagents,
      wfs: snap.executionSurfaces?.workflows,
      inb: snap.inbox,
      rmL1: snap.roadmap?.l1Hash,
      rmL2: snap.roadmap?.l2Hash,
      att: snap.attention,
      set: snap.settings?.effective,
      plug: snap.settings?.plugin,
      docSrc: [
        snap.settings?.docs?.['model-routing.md']?.source,
        snap.settings?.docs?.['templates.md']?.source,
      ],
      diag: this.#computeFlightLogStamp(getDataDir()),
    });
    snap.stateSig = sha256(sigPayload).slice(0, 16);
    return snap;
  }

  async #flushDeferredReceiptForWorkspace(wsReal) {
    if (!wsReal) return false;
    if (!resolveAgentApiSpec({ env: process.env }).available) return false;
    if (this.#flushInFlight.has(wsReal)) return false;
    const dataDir = getDataDir();
    if (!existsSync(dataDir)) return false;
    this.#flushInFlight.add(wsReal);
    try {
      const rawInbox = loadWorkspaceInbox(dataDir, wsReal);
      if (!rawInbox.deferredReceipt) return false;
      const resolved = resolveEffectiveSettings({
        dataDir,
        wsReal,
        pluginRoot: PLUGIN_ROOT,
        env: process.env,
      });
      const found = findExistingRegistry(wsReal, {
        dataDir,
        workspaceSettings: resolved.workspace,
      });
      if (!found || !existsSync(found.absPath)) return false;
      const parsed = parseRegistry(readFileSync(found.absPath, 'utf8'));
      const ctrlId = String(parsed.controller?.currentControllerId || '').trim();
      if (!ctrlId || !isValidConvIdOrPrefix(ctrlId)) return false;

      const ctrlTel = inspectById(ctrlId, {
        env: process.env,
        cacheMap: this.#transcriptCache,
      });
      const gate = evaluateFocusGate(rawInbox.focus, {
        focusCooldownSec: resolved.plugin?.focusCooldownSec || 180,
        controllerLastUpdatedAt: ctrlTel?.lastUpdatedAt || '',
      });
      if (gate.isForegroundBusy) return false;

      const preferredConvIds = this.#collectRegistryCandidateConvIds(parsed, [ctrlId]);
      const resolvedProjId = await this.#resolveProjectId({
        wsReal,
        preferredConvIds,
        dataDir,
      });
      await execAgentApiAsync(
        [
          'send-message',
          '--title',
          '[CT延迟阶段回执]',
          ctrlId,
          safePositionalMessage(rawInbox.deferredReceipt.message),
        ],
        { projectId: resolvedProjId || undefined, cwd: wsReal }
      );
      clearDeferredReceipt(dataDir, wsReal);
      updatePluginState(dataDir, (st) => {
        for (const k of rawInbox.deferredReceipt.completedIds || []) {
          if (st.workers[k]) st.workers[k].pendingSilentDone = false;
        }
      });
      this.#logFlightSafe({
        level: 'info',
        source: 'sidecar',
        event: 'deferred_receipt_relayed',
        conv: ctrlId,
        message: 'Sidecar relayed queued Stop receipt to idle controller',
      });
      return true;
    } catch {
      return false;
    } finally {
      this.#flushInFlight.delete(wsReal);
    }
  }

  async #runSentinelSweepForWorkspace(wsReal) {
    if (!wsReal) return { detectedCount: 0, detected: [] };
    const dataDir = getDataDir();
    const snap = this.#buildSnapshot(wsReal);
    if (!snap.registryExists) return { detectedCount: 0, detected: [] };
    const sweep = evaluateSentinelSweep({
      dataDir,
      wsReal,
      activeControllerId: String(snap.parsed?.controller?.currentControllerId || '').trim(),
      activeSessions: snap.parsed?.activeSessions || [],
      nativeSwarm: snap.nativeSwarm,
      subagents: snap.executionSurfaces?.subagents || [],
      workerCompactionThreshold: snap.settings?.effective?.workerCompactionThreshold || 2,
      stuckThresholdMin: snap.settings?.plugin?.stuckThresholdMin || 15,
    });

    await this.#flushDeferredReceiptForWorkspace(wsReal);

    if (sweep.detectedCount > 0) {
      this.#invalidateMultiWsCache();
      this.#sseHub.notify({ workspace: wsReal, reason: 'sentinel_sweep' });
    }
    return sweep;
  }

  #ensureSentinelTimer() {
    if (this.#sentinelTimer) {
      clearInterval(this.#sentinelTimer);
      this.#sentinelTimer = null;
    }
    const dataDir = getDataDir();
    if (!this.#activeWorkspace || !existsSync(dataDir)) return;
    const resolved = resolveEffectiveSettings({
      dataDir,
      wsReal: this.#activeWorkspace,
      pluginRoot: PLUGIN_ROOT,
      env: process.env,
    });
    if (resolved.plugin.sentinelEnabled === false) return;
    const sec = Math.max(5, Number(resolved.plugin.sentinelIntervalSec || 15));
    this.#sentinelTimer = setInterval(async () => {
      if (this.#sentinelRunning) return;
      this.#sentinelRunning = true;
      try {
        if (!this.#activeWorkspace || !existsSync(getDataDir())) return;
        await this.#runSentinelSweepForWorkspace(this.#activeWorkspace);
      } catch (err) {
        this.#logFlightSafe({
          level: 'warn',
          source: 'sidecar',
          event: 'sentinel_sweep_error',
          ok: false,
          message: err?.message || 'Sentinel sweep failed',
        });
      } finally {
        this.#sentinelRunning = false;
      }
    }, sec * 1000);
    if (typeof this.#sentinelTimer.unref === 'function') {
      this.#sentinelTimer.unref();
    }
  }

  #loadRegistryForMutation(body) {
    const dataDir = getDataDir();
    const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
    if (!wsReal) throw new HttpError(400, 'workspace is required');
    const resolved = resolveEffectiveSettings({
      dataDir,
      wsReal,
      pluginRoot: PLUGIN_ROOT,
      env: process.env,
    });

    let target = null;
    if (body.relPath) {
      const allowCustomRel =
        resolved.workspace.registryMode === 'workspace_custom' &&
        body.relPath === resolved.workspace.customRegistryRelPath;
      target = {
        relPath: body.relPath,
        absPath: resolveRegistryTarget(wsReal, body.relPath, {
          allowMissing: false,
          dataDir,
          allowCustomRel,
        }),
      };
    } else {
      target = findExistingRegistry(wsReal, {
        dataDir,
        workspaceSettings: resolved.workspace,
      });
    }
    if (!target) throw new HttpError(404, 'SESSION-REGISTRY.md not found in workspace');
    const content = readFileSync(target.absPath, 'utf8');
    const currentHash = sha256(content);
    if (body.expectedHash && body.expectedHash !== currentHash) {
      throw new HttpError(409, '台账已被外部会话修改，请重载最新内容后再保存。', {
        error: 'hash_conflict',
        currentHash,
        content,
      });
    }
    this.#activateWorkspaceIfIdle(wsReal, dataDir);
    return { dataDir, wsReal, target, content, currentHash, resolved };
  }

  #isSyntheticSidecarProject(projId) {
    const clean = String(projId || '').trim();
    if (!clean) return false;
    const sidecarOwn = process.env.ANTIGRAVITY_SIDECAR_WEB_PORT
      ? String(process.env.ANTIGRAVITY_PROJECT_ID || '').trim()
      : '';
    if (sidecarOwn && clean === sidecarOwn) return true;
    return isSidecarProjectInConfig(clean, { env: process.env });
  }

  #resolveFullConversationId(cidOrPrefix) {
    const raw = String(cidOrPrefix || '').trim();
    if (!raw || !isValidConvIdOrPrefix(raw)) return '';
    if (raw.length === 36) return raw;
    const found = resolveBrainTranscript(raw, { env: process.env });
    return found.status === 'ok' && found.conversationId ? found.conversationId : raw;
  }

  #collectRegistryCandidateConvIds(parsedReg, extraIds = []) {
    const out = [];
    const seen = new Set();
    const push = (val) => {
      const s = String(val || '').trim();
      if (!s || !isValidConvIdOrPrefix(s) || seen.has(s)) return;
      seen.add(s);
      out.push(s);
    };
    for (const id of extraIds) push(id);
    if (parsedReg?.controller?.currentControllerId) {
      push(parsedReg.controller.currentControllerId);
    }
    const history = Array.isArray(parsedReg?.controller?.handoverHistory)
      ? [...parsedReg.controller.handoverHistory].reverse()
      : [];
    for (const h of history) push(h?.conversationId);
    for (const s of Array.isArray(parsedReg?.activeSessions) ? parsedReg.activeSessions : []) {
      push(s?.conversationId);
    }
    return out;
  }

  async #resolveProjectId({
    explicitProjectId = '',
    wsReal = '',
    preferredConvIds = [],
    fallbackConvId = '',
    dataDir = '',
    allowSidecarFallback = true,
    logFallback = true,
  } = {}) {
    const explicit = String(explicitProjectId || '').trim();
    if (explicit && !this.#isSyntheticSidecarProject(explicit)) {
      return explicit;
    }

    const canProbeMetadata = Boolean(resolveAgentApiSpec({ env: process.env }).available);
    if (canProbeMetadata) {
      for (const rawCid of preferredConvIds.slice(0, 4)) {
        const fullCid = this.#resolveFullConversationId(rawCid);
        if (!fullCid) continue;
        try {
          const data = await getConversationMetadataCached(fullCid, { timeoutMs: 4000 });
          const { projectId, workspacePaths } = extractConversationProjectInfo(data);
          if (!projectId || this.#isSyntheticSidecarProject(projectId)) continue;
          if (wsReal && workspacePaths.length > 0 && !workspacePaths.includes(wsReal)) {
            continue;
          }
          return projectId;
        } catch {
          // try next candidate
        }
      }
    }

    if (wsReal) {
      const cfgProj = resolveWorkspaceProjectIdFromConfig(wsReal, { env: process.env });
      if (cfgProj && !this.#isSyntheticSidecarProject(cfgProj)) {
        return cfgProj;
      }
    }

    if (wsReal && dataDir) {
      const wsHash = sha256(wsReal).slice(0, 16);
      const st = loadPluginState(dataDir);
      const hookedProj = String(st.workspaceProjects?.[wsHash] || '').trim();
      if (hookedProj && !this.#isSyntheticSidecarProject(hookedProj)) {
        return hookedProj;
      }
    }

    const fbCid = canProbeMetadata
      ? this.#resolveFullConversationId(fallbackConvId || process.env.ANTIGRAVITY_CONVERSATION_ID || '')
      : '';
    if (fbCid) {
      try {
        const data = await getConversationMetadataCached(fbCid, { timeoutMs: 4000 });
        const { projectId, workspacePaths } = extractConversationProjectInfo(data);
        if (projectId && !this.#isSyntheticSidecarProject(projectId)) {
          if (!wsReal || workspacePaths.length === 0 || workspacePaths.includes(wsReal)) {
            return projectId;
          }
        }
      } catch {
        // ignore
      }
    }

    if (!allowSidecarFallback) {
      return '';
    }
    if (wsReal && logFallback) {
      appendFlightEvent(dataDir || getDataDir(), {
        level: 'warn',
        source: 'sidecar',
        event: 'project_id_fallback_sidecar',
        message: '未找到目标工作区对应的 Antigravity 项目 ID，回退默认环境创建会话',
        detail: { workspaceName: basename(wsReal) },
      });
    }
    return String(process.env.ANTIGRAVITY_PROJECT_ID || '').trim();
  }

  async #handleSidecarBridge(req, res, url) {
    if (req.method !== 'POST') {
      return this.#sendJson(res, 405, { error: 'Method Not Allowed' });
    }
    const body = await this.#readBody(req);
    if (url.pathname === '/_sidecar/new-conversation') {
      const dataDir = getDataDir();
      const wsReal = body.workspace
        ? normalizeWorkspaceInput(body.workspace, { throwOnInvalid: false })
        : '';
      const resolved = resolveEffectiveSettings({
        dataDir,
        wsReal: wsReal || '',
        pluginRoot: PLUGIN_ROOT,
        env: process.env,
      });
      const check = validateDispatchModel(body.model, resolved.effective);
      if (!check.ok) {
        throw new HttpError(403, check.reason);
      }
      const message = String(body.message || '').trim();
      if (!message) {
        throw new HttpError(400, 'message is required');
      }
      let parsedReg = null;
      if (wsReal) {
        try {
          const regFound = findExistingRegistry(wsReal, { dataDir });
          if (regFound) parsedReg = parseRegistry(readFileSync(regFound.absPath, 'utf8'));
        } catch {
          parsedReg = null;
        }
      }
      const preferredConvIds = this.#collectRegistryCandidateConvIds(parsedReg, [
        body.targetControllerId,
      ]);
      const cliModel = normalizeModelForAgentApi(check.model, resolved.effective);
      const args = ['new-conversation', '--model', cliModel];
      if (body.title) args.push('--title', String(body.title).trim());
      args.push(safePositionalMessage(message));
      const resolvedProjId = await this.#resolveProjectId({
        explicitProjectId: body.projectId,
        wsReal,
        preferredConvIds,
        fallbackConvId: body.sourceConversationId,
        dataDir,
      });
      const result = await execAgentApiAsync(args, {
        projectId: resolvedProjId || undefined,
        cwd: wsReal || undefined,
      });
      const newConvId = extractConversationIdFromResult(result);

      // Pre-register legitimate handover successor so PreToolUse allows first registry takeover cleanly
      if (body.handoverForWorkspace && wsReal && newConvId) {
        try {
          const wsHash = sha256(wsReal).slice(0, 16);
          updatePluginState(dataDir, (st) => {
            st.pendingSuccessors[wsHash] = { convId: newConvId, createdAt: Date.now() };
          });
        } catch {
          // ignore
        }
      }
      return this.#sendJson(res, 200, {
        ok: true,
        cliModel,
        projectId: resolvedProjId,
        conversationId: newConvId,
        result,
      });
    }
    if (url.pathname === '/_sidecar/get-conversation-metadata') {
      const convId = String(body.conversationId || '').trim();
      if (!convId || !isValidConvIdOrPrefix(convId)) {
        throw new HttpError(400, 'Valid conversationId is required');
      }
      const result = await getConversationMetadataCached(convId, { projectId: body.projectId });
      return this.#sendJson(res, 200, result);
    }
    if (url.pathname === '/_sidecar/send-message') {
      const dataDir = getDataDir();
      const convId = String(body.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim();
      const message = String(body.message || '').trim();
      if (!convId || !isValidConvIdOrPrefix(convId) || !message) {
        throw new HttpError(400, 'Valid conversationId and message are required');
      }
      const wsReal = body.workspace
        ? normalizeWorkspaceInput(body.workspace, { throwOnInvalid: false })
        : '';
      const resolvedProjId = await this.#resolveProjectId({
        explicitProjectId: body.projectId,
        wsReal,
        preferredConvIds: [convId],
        fallbackConvId: body.sourceConversationId,
        dataDir,
      });
      const args = ['send-message'];
      if (body.title) args.push('--title', String(body.title));
      args.push(convId, safePositionalMessage(message));
      const result = await execAgentApiAsync(args, {
        projectId: resolvedProjId || undefined,
        cwd: wsReal || undefined,
      });
      invalidateMetadataCache(convId);
      return this.#sendJson(res, 200, result);
    }
    return this.#sendJson(res, 404, { error: 'Not Found' });
  }

  async #handleApi(req, res, url) {
    const dataDir = getDataDir();

    if (req.method === 'GET' && url.pathname === '/api/events') {
      const wsRaw = url.searchParams.get('workspace') || '';
      const wsReal = wsRaw ? normalizeWorkspaceInput(wsRaw, { throwOnInvalid: false }) || '' : '';
      if (wsReal) this.#activateWorkspaceIfIdle(wsReal, dataDir);
      this.#sseHub.subscribe(req, res, { workspace: wsReal, dataDir });
      return;
    }

    if (
      handleWorkspacesRoute({
        req,
        res,
        url,
        dataDir,
        pluginRoot: PLUGIN_ROOT,
        loadRecentWorkspaces,
        sendJson: (r, s, o) => this.#sendJson(r, s, o),
      })
    ) {
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/snapshot') {
      const wsParam = url.searchParams.get('workspace') || '';
      const unbound = url.searchParams.get('unbound') === '1';
      const includeRaw = url.searchParams.get('includeRaw') === '1';
      const snap = this.#buildSnapshot(wsParam, {
        allowRecentFallback: !unbound,
        includeRawContent: includeRaw,
      });
      if (wsParam && snap.workspace) {
        this.#activateWorkspaceIfIdle(snap.workspace, dataDir);
      }
      const sinceSig = (url.searchParams.get('sinceSig') || '').trim();
      if (sinceSig && snap.stateSig && sinceSig === snap.stateSig) {
        return this.#sendJson(res, 200, { unchanged: true, stateSig: snap.stateSig, workspace: snap.workspace });
      }
      return this.#sendJson(res, 200, snap);
    }

    if (req.method === 'GET' && url.pathname === '/api/registry/raw') {
      const wsReal = normalizeWorkspaceInput(url.searchParams.get('workspace') || '', {
        throwOnInvalid: true,
      });
      if (!wsReal) throw new HttpError(400, 'workspace is required');
      const resolved = resolveEffectiveSettings({
        dataDir,
        wsReal,
        pluginRoot: PLUGIN_ROOT,
        env: process.env,
      });
      const found = findExistingRegistry(wsReal, {
        dataDir,
        workspaceSettings: resolved.workspace,
      });
      if (!found) throw new HttpError(404, 'SESSION-REGISTRY.md not found in workspace');
      const content = readFileSync(found.absPath, 'utf8');
      return this.#sendJson(res, 200, {
        ok: true,
        workspace: wsReal,
        relPath: found.relPath,
        hash: sha256(content),
        contentBytes: Buffer.byteLength(content, 'utf8'),
        content,
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/settings') {
      const wsRaw = url.searchParams.get('workspace') || '';
      const wsReal = wsRaw ? normalizeWorkspaceInput(wsRaw, { throwOnInvalid: true }) : '';
      const resolved = resolveEffectiveSettings({
        dataDir,
        wsReal: wsReal || '',
        pluginRoot: PLUGIN_ROOT,
        env: process.env,
      });
      return this.#sendJson(res, 200, { ...resolved, modelPresets: MODEL_PRESETS });
    }

    if (req.method === 'GET' && url.pathname === '/api/diagnostics') {
      const limit = Math.max(1, Math.min(200, Number.parseInt(url.searchParams.get('limit') || '60', 10) || 60));
      const level = (url.searchParams.get('level') || '').trim();
      const source = (url.searchParams.get('source') || '').trim();
      const summary = summarizeFlightEvents(dataDir);
      const events = readFlightEvents(dataDir, { limit, level, source });
      return this.#sendJson(res, 200, { ok: true, summary, events });
    }

    if (req.method === 'GET' && url.pathname === '/api/diagnostics/report') {
      const wsRaw = url.searchParams.get('workspace') || '';
      const unbound = url.searchParams.get('unbound') === '1';
      const wsReal = wsRaw ? normalizeWorkspaceInput(wsRaw, { throwOnInvalid: false }) || '' : '';
      const snap = this.#buildSnapshot(wsReal || '', { allowRecentFallback: !wsRaw && !unbound });
      const report = buildDiagnosticReport({
        dataDir,
        pluginMeta: snap.plugin,
        agentApiAvailable: Boolean(snap.capabilities?.agentapiAvailable),
        workspaceSummary: {
          bound: Boolean(snap.workspace),
          registryExists: Boolean(snap.registryExists),
          registryMode: snap.registryIsManaged ? 'plugin_data' : snap.registryRelPath || 'none',
          contentBytes: Number(snap.contentBytes || 0),
          leaseSlots: Array.isArray(snap.parsed?.leases) ? snap.parsed.leases.length : 0,
          activeSessions: Array.isArray(snap.parsed?.activeSessions) ? snap.parsed.activeSessions.length : 0,
          archivedTotal: Number(snap.parsed?.archivedTotal || 0),
          unreadCounts: snap.inbox?.unreadCounts || { P0: 0, P1: 0, P2: 0, total: 0 },
        },
        effectiveSettings: {
          ...(snap.settings?.effective || {}),
          registryWriteGuard: snap.settings?.plugin?.registryWriteGuard || 'ask',
          logVerbose: Boolean(snap.settings?.plugin?.logVerbose),
        },
      });
      return this.#sendJson(res, 200, report);
    }

    if (req.method === 'GET' && url.pathname === '/api/session/inspect') {
      const q = (url.searchParams.get('id') || '').trim();
      const resInspect = resolveBrainTranscript(q, { env: process.env });
      if (resInspect.status !== 'ok') {
        return this.#sendJson(res, 200, {
          status: resInspect.status,
          conversationId: resInspect.conversationId,
          matches: resInspect.matches,
          info: null,
        });
      }
      const prevCache = this.#transcriptCache[resInspect.path] || null;
      const { info, nextCacheEntry } = inspectTranscript(resInspect.path, { cacheEntry: prevCache });
      if (nextCacheEntry) {
        this.#transcriptCache[resInspect.path] = nextCacheEntry;
        this.#pruneCache();
      }
      return this.#sendJson(res, 200, {
        status: 'ok',
        conversationId: resInspect.conversationId,
        matches: resInspect.matches,
        info,
      });
    }

    const body = req.method === 'POST' ? await this.#readBody(req) : {};

    const routeCtx = {
      req,
      res,
      url,
      body,
      dataDir,
      pluginRoot: PLUGIN_ROOT,
      buildSnapshot: (ws) => this.#buildSnapshot(ws),
      runSentinelSweep: (ws) => this.#runSentinelSweepForWorkspace(ws),
      resolveProjectId: (opts) => this.#resolveProjectId(opts),
      collectRegistryCandidateConvIds: (parsedReg, extra) =>
        this.#collectRegistryCandidateConvIds(parsedReg, extra),
      transcriptCache: this.#transcriptCache,
      pruneCache: () => this.#pruneCache(),
      logFlightSafe: (ev) => this.#logFlightSafe(ev),
      agentApiAvailable: () => Boolean(resolveAgentApiSpec({ env: process.env }).available),
      withWorkspaceMutex: (ws, fn) => this.#withWorkspaceMutex(ws, fn),
      sendJson: (r, s, o) => this.#sendJson(r, s, o),
      HttpError,
    };

    if (await handleBoostRoute(routeCtx)) return;
    if (await handleRoadmapRoute(routeCtx)) return;
    if (await handleInboxAndSwarmRoute(routeCtx)) return;

    if (req.method !== 'POST') {
      return this.#sendJson(res, 405, { error: 'Method Not Allowed' });
    }

    if (url.pathname === '/api/workspace/select') {
      const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
      if (!wsReal) throw new HttpError(400, 'workspace is required');
      this.#activeWorkspace = wsReal;
      const nextRecent = recordRecentWorkspace(wsReal);
      this.#sseHub.trackWorkspace(wsReal, dataDir);
      this.#ensureSentinelTimer();
      const snap = this.#buildSnapshot(wsReal, { recentOverride: nextRecent });
      return this.#sendJson(res, 200, { ok: true, snapshot: snap });
    }

    if (url.pathname === '/api/settings/plugin') {
      const next =
        body.action === 'reset' ? resetPluginSettings(dataDir) : savePluginSettings(dataDir, body);
      this.#ensureSentinelTimer();
      if (next.logVerbose) {
        this.#logFlightSafe({
          level: 'info',
          source: 'sidecar',
          event: 'settings_updated',
          message: 'Updated plugin runtime settings',
          detail: { scope: 'plugin', action: body.action || 'save' },
        });
      }
      const wsReal = body.workspace
        ? normalizeWorkspaceInput(body.workspace, { throwOnInvalid: false })
        : '';
      return this.#sendJson(res, 200, {
        ok: true,
        plugin: next,
        snapshot: this.#buildSnapshot(wsReal || ''),
      });
    }

    if (url.pathname === '/api/settings/global') {
      if (body.action !== 'reset') {
        const candidate = sanitizeGlobalSettings(body, loadGlobalSettings(dataDir));
        for (const key of [
          'l0ControllerModel',
          'l1LightModel',
          'l2StandardModel',
          'l3DeepModel',
          'boostModel',
          'l4IntegrationModel',
        ]) {
          if (body[key] !== undefined) {
            const mCheck = validateDispatchModel(String(body[key] ?? ''), candidate);
            if (!mCheck.ok) {
              throw new HttpError(400, `${key}: ${mCheck.reason}`);
            }
          }
        }
      }
      const next =
        body.action === 'reset' ? resetGlobalSettings(dataDir) : saveGlobalSettings(dataDir, body);
      const plugCfg = loadPluginSettings(dataDir);
      if (plugCfg.logVerbose) {
        this.#logFlightSafe({
          level: 'info',
          source: 'sidecar',
          event: 'settings_updated',
          message: 'Updated global default settings',
          detail: { scope: 'global', action: body.action || 'save' },
        });
      }
      const wsReal = body.workspace
        ? normalizeWorkspaceInput(body.workspace, { throwOnInvalid: false })
        : '';
      return this.#sendJson(res, 200, {
        ok: true,
        global: next,
        snapshot: this.#buildSnapshot(wsReal || ''),
      });
    }

    if (url.pathname === '/api/settings/workspace') {
      const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
      if (!wsReal) throw new HttpError(400, 'workspace is required');
      if (body.action !== 'reset' && body.overrides && typeof body.overrides === 'object') {
        const curEff = resolveEffectiveSettings({
          dataDir,
          wsReal,
          pluginRoot: PLUGIN_ROOT,
          env: process.env,
        }).effective;
        const candidateEff = {
          ...curEff,
          ...(typeof body.overrides.modelGuardPolicy === 'string' && body.overrides.modelGuardPolicy
            ? { modelGuardPolicy: body.overrides.modelGuardPolicy }
            : {}),
          ...(Array.isArray(body.overrides.customAllowedModels)
            ? { customAllowedModels: body.overrides.customAllowedModels }
            : {}),
        };
        for (const key of [
          'l0ControllerModel',
          'l1LightModel',
          'l2StandardModel',
          'l3DeepModel',
          'boostModel',
          'l4IntegrationModel',
        ]) {
          const ovVal = body.overrides[key];
          if (ovVal !== undefined && ovVal !== null) {
            const mCheck = validateDispatchModel(String(ovVal), candidateEff);
            if (!mCheck.ok) {
              throw new HttpError(400, `${key}: ${mCheck.reason}`);
            }
          }
        }
      }
      const next =
        body.action === 'reset'
          ? resetWorkspaceSettings(dataDir, wsReal)
          : saveWorkspaceSettings(dataDir, wsReal, body);
      const plugCfg = loadPluginSettings(dataDir);
      if (plugCfg.logVerbose) {
        this.#logFlightSafe({
          level: 'info',
          source: 'sidecar',
          event: 'settings_updated',
          message: 'Updated workspace override settings',
          detail: { scope: 'workspace', action: body.action || 'save' },
        });
      }
      return this.#sendJson(res, 200, {
        ok: true,
        workspaceSettings: next,
        snapshot: this.#buildSnapshot(wsReal),
      });
    }

    if (url.pathname === '/api/settings/override') {
      const scope = body.scope;
      const docName = body.docName;
      const wsReal =
        scope === 'workspace'
          ? normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true })
          : body.workspace
            ? normalizeWorkspaceInput(body.workspace, { throwOnInvalid: false })
            : '';
      if (scope === 'workspace' && !wsReal) {
        throw new HttpError(400, 'workspace is required');
      }
      if (body.action === 'reset') {
        resetDocOverride(dataDir, scope, docName, wsReal || '');
      } else {
        saveDocOverride(dataDir, scope, docName, body.content, wsReal || '');
      }
      return this.#sendJson(res, 200, {
        ok: true,
        snapshot: this.#buildSnapshot(wsReal || ''),
      });
    }

    if (url.pathname === '/api/attention/dismiss') {
      const wsReal = body.workspace
        ? normalizeWorkspaceInput(body.workspace, { throwOnInvalid: false })
        : '';
      let ctrlId = String(body.controllerId || '').trim();
      if (body.kind === 'handover' && !ctrlId && wsReal) {
        const found = findExistingRegistry(wsReal, { dataDir });
        if (found) {
          const parsed = parseRegistry(readFileSync(found.absPath, 'utf8'));
          ctrlId = parsed?.controller?.currentControllerId || '';
        }
      }
      updatePluginState(dataDir, (state) => {
        if (body.kind === 'handover') {
          if (ctrlId) {
            state.controllers[ctrlId] = {
              ...(state.controllers[ctrlId] || {}),
              handoverIgnored: body.ignoreForSession !== false,
              updatedAt: Date.now(),
            };
            state.pendingAttention = (state.pendingAttention || []).filter(
              (x) => !(x.kind === 'handover' && (!x.controllerId || x.controllerId === ctrlId))
            );
          }
        } else if (body.id) {
          state.pendingAttention = (state.pendingAttention || []).filter((x) => x.id !== body.id);
        }
      });
      if (wsReal && body.id) {
        ackInboxItems(dataDir, wsReal, { id: body.id });
      }
      if (body.kind === 'handover' && wsReal && body.ignoreForSession !== false) {
        cleanupWorkspaceInbox(dataDir, wsReal, { activeControllerId: ctrlId, handoverIgnored: true });
      }
      return this.#sendJson(res, 200, {
        ok: true,
        snapshot: this.#buildSnapshot(wsReal || ''),
      });
    }

    if (url.pathname === '/api/diagnostics/clear') {
      clearFlightLogs(dataDir);
      this.#sseHub.notifyDiagnostics({ reason: 'diagnostics_cleared' });
      return this.#sendJson(res, 200, {
        ok: true,
        summary: summarizeFlightEvents(dataDir),
        events: [],
      });
    }

    if (url.pathname === '/api/cache/clear') {
      const wsReal = body.workspace
        ? normalizeWorkspaceInput(body.workspace, { throwOnInvalid: false })
        : '';
      this.#transcriptCache = {};
      this.#cacheWarmLoaded = true;
      this.#invalidateMultiWsCache();
      clearMetadataCache();
      clearBoostDiscoveryCache();
      updatePluginState(dataDir, (state) => {
        state.transcriptCache = {};
      });
      return this.#sendJson(res, 200, {
        ok: true,
        snapshot: this.#buildSnapshot(wsReal || ''),
      });
    }

    if (url.pathname === '/api/dispatch/create') {
      const wsReal = body.workspace
        ? normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true })
        : '';
      return await this.#withWorkspaceMutex(wsReal, async () => {
        const resolved = resolveEffectiveSettings({
          dataDir,
          wsReal: wsReal || '',
          pluginRoot: PLUGIN_ROOT,
          env: process.env,
        });
        const chosenModel = String(body.model || resolved.effective.l2StandardModel || '').trim();
        const check = validateDispatchModel(chosenModel, resolved.effective);
        if (!check.ok) {
          throw new HttpError(403, check.reason);
        }
        const slashPrefix = String(body.slashPrefix || '').trim();
        if (!ALLOWED_SLASH_PREFIXES.has(slashPrefix)) {
          throw new HttpError(400, `Unsupported slashPrefix: ${slashPrefix}`);
        }
        const rawMode = String(body.dispatchMode ?? body.mode ?? '').trim().toLowerCase();
        if (!ALLOWED_DISPATCH_MODES.has(rawMode)) {
          throw new HttpError(400, `Unsupported dispatchMode: ${rawMode}`);
        }
        const dispatchMode = slashPrefix ? rawMode || 'plain' : 'plain';
        const rawPrompt = String(body.prompt || body.topic || '').trim();
        if (!rawPrompt) {
          throw new HttpError(400, 'prompt or topic is required');
        }

        let regFound = null;
        let parsedReg = null;
        if (wsReal) {
          regFound = findExistingRegistry(wsReal, {
            dataDir,
            workspaceSettings: resolved.workspace,
          });
          if (regFound) {
            const curContent = readFileSync(regFound.absPath, 'utf8');
            const curHash = sha256(curContent);
            if (body.expectedHash && body.expectedHash !== curHash) {
              throw new HttpError(409, '台账已被外部会话修改，请重载最新内容后再派遣。', {
                currentHash: curHash,
                content: curContent,
              });
            }
            parsedReg = parseRegistry(curContent);
          }
        }

        const lockStatus =
          resolved.effective.exclusiveLeaseEnabled === false
            ? '无独占资源限制'
            : String(body.lockStatus || '纯离线无锁').trim();
        const wantsExclusiveLock =
          resolved.effective.exclusiveLeaseEnabled !== false &&
          /^持独占锁|^LOCKED/i.test(lockStatus);

        if (wantsExclusiveLock && parsedReg && !isLeaseIdle(parsedReg.lease?.lockStatus || '')) {
          throw new HttpError(
            409,
            `当前工作区独占资源已被占用 (${parsedReg.lease?.holder || parsedReg.lease?.lockStatus})，请先释放租约或改为纯离线无锁派遣`,
            { error: 'lease_busy' }
          );
        }

        const cliModel = normalizeModelForAgentApi(check.model, resolved.effective);
        const rawCtrl = String(parsedReg?.controller?.currentControllerId || '').trim();
        const ctrlId = isValidConvIdOrPrefix(rawCtrl) ? rawCtrl : '';
        const title = String(body.title || body.topic || '').trim();
        const preferredConvIds = this.#collectRegistryCandidateConvIds(parsedReg, [
          ctrlId,
          body.targetControllerId,
        ]);
        const resolvedProjId = await this.#resolveProjectId({
          explicitProjectId: body.projectId,
          wsReal,
          preferredConvIds,
          fallbackConvId: body.sourceConversationId,
          dataDir,
        });

        const enrollNewConversation = (newConvId, modelToolLabel) => {
          if (!newConvId || !regFound || body.enroll === false) return false;
          let nextMd = readFileSync(regFound.absPath, 'utf8');
          const topicLabel = String(body.topic || title || rawPrompt.slice(0, 48)).trim();
          let effectiveLockLabel = lockStatus;
          if (wantsExclusiveLock) {
            try {
              const freshParsed = parseRegistry(nextMd);
              if (isLeaseIdle(freshParsed.lease?.lockStatus || '')) {
                nextMd = updateLeaseSection(nextMd, {
                  lockStatus: 'LOCKED（独占占用中）',
                  holder: newConvId,
                  since: new Date().toISOString().slice(0, 16).replace('T', ' '),
                });
              } else {
                effectiveLockLabel = '纯离线无锁 (锁已被并发抢占)';
              }
            } catch {
              // ignore non-standard Section 1
            }
          }
          nextMd = upsertActiveSessionRow(nextMd, {
            conversationId: newConvId,
            topic: topicLabel,
            modelTool: modelToolLabel,
            lockStatus: effectiveLockLabel,
            status: 'ACTIVE',
            paths: String(body.paths || '-').trim() || '-',
          });
          atomicWriteText(regFound.absPath, nextMd.endsWith('\n') ? nextMd : `${nextMd}\n`);
          return true;
        };

        const linkRoadmapNode = (linkedConvId) => {
          if (!wsReal || !body.workstreamId) return;
          try {
            updateRoadmapNodeStatus(
              wsReal,
              {
                id: body.workstreamId,
                status: 'active',
                ...(linkedConvId ? { linkedConvId } : {}),
              },
              { dataDir, workspaceSettings: resolved.workspace, onlyIfNotDone: true }
            );
          } catch {
            // ignore roadmap link mismatch
          }
        };

        if (slashPrefix && dispatchMode === 'controller_boost') {
          if (!ctrlId) {
            throw new HttpError(
              400,
              '当前台账未登记合法的现役总控 conversationId，请先登记总控或切换为独立窗口空白预建 (draft_window)'
            );
          }
          const cleanBody =
            stripLeadingSlashCommands(rawPrompt, slashPrefix) ||
            stripLeadingSlashCommands(title, slashPrefix);
          if (!cleanBody) {
            throw new HttpError(400, '剥离斜杠前缀后任务正文为空，请补充具体任务目标');
          }
          const ctrlTel = inspectById(ctrlId, {
            env: process.env,
            cacheMap: this.#transcriptCache,
          });
          const controllerBoostActivated = Boolean(ctrlTel?.boostActivated);
          const dispatchMsg = safePositionalMessage(
            buildControllerBoostDispatchMessage({
              topic: String(body.topic || title || '').trim(),
              prompt: cleanBody,
              slashPrefix,
              model: check.model,
              nodeId: String(body.workstreamId || '').trim(),
              isolation: String(body.isolation || 'share').trim() || 'share',
              lockStatus,
              exclusiveLeaseEnabled: resolved.effective.exclusiveLeaseEnabled !== false,
              controllerBoostActivated,
              registryRelPath: regFound?.relPath || '.agents/SESSION-REGISTRY.md',
            })
          );
          const sendTitle = `[${slashPrefix.slice(1)} 总控派单] ${String(body.topic || title || '').slice(0, 36)}`.trim();
          const apiResult = await execAgentApiAsync(
            ['send-message', '--title', sendTitle, ctrlId, dispatchMsg],
            {
              projectId: resolvedProjId || undefined,
              cwd: wsReal || undefined,
            }
          );
          invalidateMetadataCache(ctrlId);
          linkRoadmapNode('');
          this.#logFlightSafe({
            level: 'info',
            source: 'sidecar',
            event: 'boost_controller_dispatched',
            conv: ctrlId,
            message: `Dispatched [CT_BOOST_DISPATCH] (${slashPrefix}) to active controller`,
            detail: {
              cliModel,
              slashPrefix,
              controllerBoostActivated,
              workstreamId: body.workstreamId || '',
            },
          });
          const chipActive = slashPrefix === '/boost' ? controllerBoostActivated : false;
          const slashNotice =
            slashPrefix === '/boost'
              ? controllerBoostActivated
                ? '已投递 [CT_BOOST_DISPATCH] 给已激活 Boost 的现役总控，无人值守直接执行。'
                : '已投递 [CT_BOOST_DISPATCH] 给现役总控（暂未检测到总控 /boost 芯片激活，将按后台双轮复核协议执行并显式传入 Model="inherit"）。'
              : `已投递 [CT_BOOST_DISPATCH]（${slashPrefix}）给现役总控直接编排执行（公开 API 不支持纯文本自动点亮 ${slashPrefix} 芯片）。`;
          return this.#sendJson(res, 200, {
            ok: true,
            dispatchMode: 'controller_boost',
            slashPrefix,
            controllerId: ctrlId,
            conversationId: ctrlId,
            deliveredToController: true,
            controllerBoostActivated,
            slashChipActivated: chipActive,
            slashNotice,
            cliModel,
            projectId: resolvedProjId,
            enrolled: false,
            result: apiResult,
            snapshot: this.#buildSnapshot(wsReal || ''),
          });
        }

        if (slashPrefix && dispatchMode === 'draft_window') {
          const chipName = slashPrefix.replace(/^\//, '');
          const cleanBody =
            stripLeadingSlashCommands(rawPrompt, slashPrefix) ||
            stripLeadingSlashCommands(title, slashPrefix);
          if (!cleanBody) {
            throw new HttpError(400, '剥离斜杠前缀后任务正文为空，请补充具体任务目标');
          }
          const clipboardPrompt = buildDispatchPayload({
            prompt: cleanBody,
            slashPrefix,
            includeSlashPrefix: false,
            controllerId: ctrlId,
            exclusiveLeaseEnabled: resolved.effective.exclusiveLeaseEnabled,
            lockStatus,
            registryRelPath: regFound?.relPath || '.agents/SESSION-REGISTRY.md',
          });
          const draftTitle = buildDraftConversationTitle(title, slashPrefix, { fallback: cleanBody });
          const lsDraft = await createConversationViaLs({
            projectId: resolvedProjId || undefined,
            title: draftTitle,
            model: cliModel,
            tags: ['control-tower', 'draft', chipName],
            env: process.env,
          });
          if (!lsDraft.ok) {
            this.#logFlightSafe({
              level: 'info',
              source: 'sidecar',
              event: 'draft_window_fallback',
              message: `CreateConversation unavailable for ${slashPrefix}; degraded to copy-only prompt`,
              detail: { slashPrefix, errorCode: lsDraft.errorCode || '', workstreamId: body.workstreamId || '' },
            });
            return this.#sendJson(res, 200, {
              ok: true,
              dispatchMode: 'draft_window',
              draftCreated: false,
              fallbackCopyOnly: true,
              slashPrefix,
              slashChipActivated: false,
              conversationId: '',
              clipboardPrompt,
              lsError: lsDraft.errorMessage || 'Language Server 暂不可用',
              slashNotice: `Language Server 暂不可用，已复制纯净任务正文：请手动新建空白窗口，在输入框输入 / 点选 ${chipName} 芯片后粘贴发送（公开 API 不支持纯文本自动点亮 / 芯片）。`,
              cliModel,
              projectId: resolvedProjId,
              enrolled: false,
              snapshot: this.#buildSnapshot(wsReal || ''),
            });
          }

          clearBoostDiscoveryCache();
          const newConvId = lsDraft.conversationId;
          const enrolled = enrollNewConversation(newConvId, `${check.model} + ${slashPrefix} (待手选芯片)`);
          linkRoadmapNode(newConvId);
          this.#logFlightSafe({
            level: 'info',
            source: 'sidecar',
            event: 'draft_window_created',
            conv: newConvId,
            message: `Created empty ${slashPrefix} draft window via ConversationService`,
            detail: { cliModel, slashPrefix, enrolled, workstreamId: body.workstreamId || '' },
          });
          return this.#sendJson(res, 200, {
            ok: true,
            dispatchMode: 'draft_window',
            draftCreated: true,
            fallbackCopyOnly: false,
            slashPrefix,
            slashChipActivated: false,
            conversationId: newConvId,
            clipboardPrompt,
            slashNotice: `已打开空白窗口并复制任务正文：请在输入框输入 / 点选 ${chipName} 芯片后粘贴发送（公开 API 不支持纯文本自动点亮 / 芯片）。`,
            cliModel,
            projectId: resolvedProjId,
            enrolled,
            result: lsDraft.conversation,
            snapshot: this.#buildSnapshot(wsReal || ''),
          });
        }

        const finalMessage = buildDispatchPayload({
          prompt: rawPrompt,
          slashPrefix,
          controllerId: ctrlId,
          exclusiveLeaseEnabled: resolved.effective.exclusiveLeaseEnabled,
          lockStatus,
          registryRelPath: regFound?.relPath || '.agents/SESSION-REGISTRY.md',
        });

        const args = ['new-conversation', '--model', cliModel];
        if (title) args.push('--title', title);
        args.push(safePositionalMessage(finalMessage));
        const apiResult = await execAgentApiAsync(args, {
          projectId: resolvedProjId || undefined,
          cwd: wsReal || undefined,
        });
        const newConvId = extractConversationIdFromResult(apiResult);
        if (newConvId && slashPrefix === '/boost') clearBoostDiscoveryCache();
        const enrolled = enrollNewConversation(
          newConvId,
          slashPrefix ? `${check.model} + ${slashPrefix}` : check.model
        );
        if (newConvId) linkRoadmapNode(newConvId);

        this.#logFlightSafe({
          level: 'info',
          source: 'sidecar',
          event: 'dispatch_created',
          conv: newConvId,
          message: slashPrefix
            ? `Dispatched plain worker (${slashPrefix} chip not activated) via ${cliModel}`
            : `Dispatched worker via ${cliModel}`,
          detail: {
            cliModel,
            enrolled,
            dispatchMode: 'plain',
            hasSlash: Boolean(slashPrefix),
            ...(slashPrefix ? { slashChipActivated: false } : {}),
            workstreamId: body.workstreamId || '',
          },
        });

        return this.#sendJson(res, 200, {
          ok: true,
          dispatchMode: 'plain',
          slashPrefix,
          ...(slashPrefix
            ? {
                slashChipActivated: false,
                slashNotice: buildSlashPlainNotice(slashPrefix),
              }
            : {}),
          conversationId: newConvId,
          cliModel,
          projectId: resolvedProjId,
          enrolled,
          result: apiResult,
          snapshot: this.#buildSnapshot(wsReal || ''),
        });
      });
    }

    if (url.pathname === '/api/registry/init') {
      const wsReal = normalizeWorkspaceInput(body.workspace, { throwOnInvalid: true });
      if (!wsReal) throw new HttpError(400, 'workspace is required');
      return await this.#withWorkspaceMutex(wsReal, async () => {
        const relPath = String(body.relPath || '.agents/SESSION-REGISTRY.md').trim();
        const isStandard =
          relPath === '.agents/SESSION-REGISTRY.md' ||
          relPath === 'research/SESSION-REGISTRY.md' ||
          relPath === 'SESSION-REGISTRY.md';
        const isManaged = relPath === MANAGED_REGISTRY_VIRTUAL_REL;
        const target = resolveRegistryTarget(wsReal, relPath, {
          allowMissing: true,
          dataDir,
          allowCustomRel: !isStandard && !isManaged,
        });
        if (existsSync(target)) {
          throw new HttpError(409, `Target already exists: ${relPath}`);
        }
        const resolved = resolveEffectiveSettings({
          dataDir,
          wsReal,
          pluginRoot: PLUGIN_ROOT,
          env: process.env,
        });
        const { registrySkeleton } = extractTemplatesFromMarkdown(
          resolved.docs['templates.md']?.content || ''
        );
        atomicWriteText(target, `${registrySkeleton.trimEnd()}\n`);
        const wsPatch = {};
        if (isManaged) {
          wsPatch.registryMode = 'plugin_data';
        } else if (!isStandard) {
          wsPatch.registryMode = 'workspace_custom';
          wsPatch.customRegistryRelPath = relPath;
        }
        if (typeof body.exclusiveLeaseEnabled === 'boolean') {
          wsPatch.exclusiveLeaseEnabled = body.exclusiveLeaseEnabled;
        }
        if (Object.keys(wsPatch).length > 0) {
          saveWorkspaceSettings(dataDir, wsReal, wsPatch);
        }
        if (resolved.plugin?.logVerbose) {
          this.#logFlightSafe({
            level: 'info',
            source: 'sidecar',
            event: 'registry_initialized',
            message: `Initialized registry at ${relPath}`,
            detail: { relPath, exclusiveLeaseEnabled: body.exclusiveLeaseEnabled },
          });
        }
        this.#activeWorkspace = wsReal;
        const nextRecent = recordRecentWorkspace(wsReal);
        this.#sseHub.trackWorkspace(wsReal, dataDir);
        this.#ensureSentinelTimer();
        return this.#sendJson(res, 200, {
          ok: true,
          snapshot: this.#buildSnapshot(wsReal, { recentOverride: nextRecent }),
        });
      });
    }

    if (url.pathname === '/api/lease/update') {
      const { wsReal, target, content, resolved } = this.#loadRegistryForMutation(body);
      const hasSlotIndex =
        body.slotIndex !== undefined && body.slotIndex !== null && body.slotIndex !== '';
      const patch =
        body.action === 'release'
          ? {
              lockStatus: 'IDLE（空闲待分配）',
              holder: '-',
              since: '-',
              ...(hasSlotIndex ? { slotIndex: Number(body.slotIndex) } : { releaseAll: true }),
              ...(body.resource !== undefined ? { resource: body.resource } : {}),
              ...(body.scope !== undefined ? { scope: body.scope } : {}),
              ...(body.releaseCriteria !== undefined
                ? { releaseCriteria: body.releaseCriteria }
                : {}),
            }
          : {
              ...(hasSlotIndex ? { slotIndex: Number(body.slotIndex) } : {}),
              lockStatus: body.lockStatus,
              holder: body.holder,
              resource: body.resource,
              since: body.since,
              scope: body.scope,
              releaseCriteria: body.releaseCriteria,
            };
      const next = updateLeaseSection(content, patch);
      atomicWriteText(target.absPath, next.endsWith('\n') ? next : `${next}\n`);
      if (resolved.plugin?.logVerbose) {
        this.#logFlightSafe({
          level: 'info',
          source: 'sidecar',
          event: 'lease_updated',
          message: body.action === 'release' ? 'Released exclusive lease' : 'Updated exclusive lease',
          detail: { action: body.action || 'save', slotIndex: hasSlotIndex ? Number(body.slotIndex) : null },
        });
      }
      return this.#sendJson(res, 200, { ok: true, snapshot: this.#buildSnapshot(wsReal) });
    }

    if (url.pathname === '/api/controller/update') {
      const { wsReal, target, content, resolved } = this.#loadRegistryForMutation(body);
      if (body.defaultModel !== undefined && String(body.defaultModel).trim()) {
        const mCheck = validateDispatchModel(String(body.defaultModel).trim(), resolved.effective);
        if (!mCheck.ok) {
          throw new HttpError(400, mCheck.reason);
        }
      }
      const next = updateControllerSection(content, {
        controllerId: body.controllerId,
        status: body.status,
        defaultModel: body.defaultModel,
        appendHistory: Boolean(body.appendHistory),
        period: body.period,
        summary: body.summary,
      });
      atomicWriteText(target.absPath, next.endsWith('\n') ? next : `${next}\n`);
      if (resolved.plugin?.logVerbose) {
        this.#logFlightSafe({
          level: 'info',
          source: 'sidecar',
          event: 'controller_updated',
          conv: String(body.controllerId || ''),
          message: 'Updated active controller registry record',
          detail: { status: body.status || 'ONLINE', appendHistory: Boolean(body.appendHistory) },
        });
      }
      return this.#sendJson(res, 200, { ok: true, snapshot: this.#buildSnapshot(wsReal) });
    }

    if (url.pathname === '/api/sessions/upsert') {
      const { wsReal, target, content } = this.#loadRegistryForMutation(body);
      const next = upsertActiveSessionRow(content, {
        conversationId: body.conversationId,
        topic: body.topic,
        modelTool: body.modelTool,
        lockStatus: body.lockStatus,
        status: body.status,
        paths: body.paths,
      });
      atomicWriteText(target.absPath, next.endsWith('\n') ? next : `${next}\n`);
      return this.#sendJson(res, 200, { ok: true, snapshot: this.#buildSnapshot(wsReal) });
    }

    if (url.pathname === '/api/sessions/archive') {
      const { wsReal, target, content } = this.#loadRegistryForMutation(body);
      const next = archiveActiveSession(content, {
        conversationId: body.conversationId,
        milestone: body.milestone,
        summary: body.summary,
      });
      atomicWriteText(target.absPath, next.endsWith('\n') ? next : `${next}\n`);
      return this.#sendJson(res, 200, { ok: true, snapshot: this.#buildSnapshot(wsReal) });
    }

    if (url.pathname === '/api/queue/upsert') {
      const { wsReal, target, content } = this.#loadRegistryForMutation(body);
      const routeStr = String(body.route || '').trim();
      if (routeStr && /(?:\bargon\b|3\.8|flash[_-]?lite)/i.test(routeStr)) {
        throw new HttpError(400, '队列建议路线包含禁用模型（严禁 Argon / Gemini 3.8 / flash_lite）');
      }
      const next = upsertQueueRow(content, body);
      atomicWriteText(target.absPath, next.endsWith('\n') ? next : `${next}\n`);
      return this.#sendJson(res, 200, { ok: true, snapshot: this.#buildSnapshot(wsReal) });
    }

    if (url.pathname === '/api/queue/delete') {
      const { wsReal, target, content } = this.#loadRegistryForMutation(body);
      const next = deleteQueueRow(content, body.id);
      atomicWriteText(target.absPath, next.endsWith('\n') ? next : `${next}\n`);
      return this.#sendJson(res, 200, { ok: true, snapshot: this.#buildSnapshot(wsReal) });
    }

    if (url.pathname === '/api/registry/rollover-archive') {
      const { wsReal, target, content } = this.#loadRegistryForMutation(body);
      return await this.#withWorkspaceMutex(wsReal, async () => {
        const keepCount = Math.max(5, Math.min(500, Math.trunc(Number(body.keepCount) || 50)));
        const isManaged = target.relPath === MANAGED_REGISTRY_VIRTUAL_REL;
        let archiveAbs = '';
        let archiveRelPath = '';
        if (isManaged) {
          const wsSettingsDir = getWorkspaceSettingsDir(dataDir, wsReal);
          archiveAbs = assertSafeTargetWithinRoot(dataDir, join(wsSettingsDir, 'SESSION-ARCHIVE.md'), {
            allowMissing: true,
            rootLabel: 'plugin_data',
          });
          archiveRelPath = '@plugin_data/SESSION-ARCHIVE.md';
        } else {
          const regDir = dirname(target.absPath);
          archiveAbs = assertSafeTargetWithinRoot(wsReal, join(regDir, 'SESSION-ARCHIVE.md'), {
            allowMissing: true,
            rootLabel: 'workspace',
          });
          const relDir = dirname(target.relPath);
          archiveRelPath = relDir === '.' ? 'SESSION-ARCHIVE.md' : `${relDir}/SESSION-ARCHIVE.md`;
        }
        const existingArchive = existsSync(archiveAbs) ? readFileSync(archiveAbs, 'utf8') : '';
        const rolled = rolloverArchivedSessions(content, existingArchive, { keepCount });
        if (rolled.rolledCount > 0) {
          atomicWriteText(archiveAbs, rolled.nextArchiveMd);
          atomicWriteText(target.absPath, rolled.nextRegistryMd);
          this.#logFlightSafe({
            level: 'info',
            source: 'sidecar',
            event: 'registry_archive_rolled_over',
            message: `Rolled over ${rolled.rolledCount} archived rows to ${archiveRelPath} (kept ${rolled.keptCount})`,
            detail: { rolledCount: rolled.rolledCount, keptCount: rolled.keptCount, archiveRelPath },
          });
        }
        return this.#sendJson(res, 200, {
          ok: true,
          rolledCount: rolled.rolledCount,
          keptCount: rolled.keptCount,
          archiveRelPath,
          snapshot: this.#buildSnapshot(wsReal),
        });
      });
    }

    if (url.pathname === '/api/registry/save') {
      const { wsReal, target } = this.#loadRegistryForMutation(body);
      if (typeof body.content !== 'string') {
        throw new HttpError(400, 'content must be a string');
      }
      if (Buffer.byteLength(body.content, 'utf8') > MAX_FILE_BYTES) {
        throw new HttpError(413, 'SESSION-REGISTRY.md exceeds 2MB cap');
      }
      atomicWriteText(target.absPath, body.content);
      return this.#sendJson(res, 200, { ok: true, snapshot: this.#buildSnapshot(wsReal) });
    }

    return this.#sendJson(res, 404, { error: 'Not Found' });
  }

  start() {
    const preloadJs = findPreloadJs();
    const server = createServer(async (req, res) => {
      try {
        const rawUrl = String(req.url || '/');
        const safePath = rawUrl.startsWith('//') ? `/${rawUrl.replace(/^\/+/, '')}` : rawUrl;
        let url;
        try {
          url = new URL(safePath, 'http://127.0.0.1');
        } catch {
          return this.#sendJson(res, 400, { error: 'bad_request', message: 'Malformed request URL' });
        }

        if (!this.#validHost(req)) {
          return this.#sendJson(res, 403, { error: 'forbidden_host' });
        }

        const isProtectedRoute =
          url.pathname.startsWith('/api/') || url.pathname.startsWith('/_sidecar/');

        const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
        if (
          isProtectedRoute &&
          (secFetchSite === 'cross-site' || (req.method === 'POST' && !this.#validOrigin(req)))
        ) {
          return this.#sendJson(res, 403, { error: 'forbidden_origin' });
        }

        if (isProtectedRoute && !this.#validToken(req, url)) {
          const d = getDataDir();
          const nowMs = Date.now();
          if (existsSync(d) && nowMs - this.#lastAuthRejectLogAt >= 1000) {
            this.#lastAuthRejectLogAt = nowMs;
            this.#logFlightSafe(
              {
                level: 'warn',
                source: 'sidecar',
                event: 'auth_rejected',
                ok: false,
                message: `401 unauthorized on ${req.method} ${url.pathname}`,
              },
              { allowCreate: false }
            );
          }
          return this.#sendJson(res, 401, { error: 'unauthorized' });
        }

        const isReadMethod = req.method === 'GET' || req.method === 'HEAD';

        if (isReadMethod && url.pathname === '/preload.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', ...NO_STORE_HEADERS });
          res.end(req.method === 'HEAD' ? undefined : preloadJs);
          return;
        }

        if (isReadMethod && url.pathname === '/app.bundle.js') {
          try {
            const bundle = this.#getClassicBundle();
            res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', ...NO_STORE_HEADERS });
            res.end(req.method === 'HEAD' ? undefined : bundle.code);
          } catch (err) {
            this.#logFlightSafe(
              {
                level: 'error',
                source: 'sidecar',
                event: 'static_asset_error',
                ok: false,
                message: err?.message || 'Failed building /app.bundle.js',
              },
              { allowCreate: false }
            );
            this.#sendJson(res, 500, { error: err?.message || 'bundle_error' });
          }
          return;
        }

        if (isReadMethod && this.#staticAssets.has(url.pathname)) {
          const asset = this.#staticAssets.get(url.pathname);
          try {
            if (url.pathname === '/' || url.pathname === '/index.html') {
              const cssStamp = computeAssetStamp(join(__dirname, 'styles.css'));
              const guardStamp = computeAssetStamp(join(__dirname, 'boot-guard.js'));
              const bundle = this.#getClassicBundle();
              const html = readFileSync(asset.file, 'utf8')
                .replace('/styles.css', `/styles.css?v=${cssStamp}`)
                .replace('/boot-guard.js', `/boot-guard.js?v=${guardStamp}`)
                .replace('/app.bundle.js', `/app.bundle.js?v=${bundle.stamp}`);
              res.writeHead(200, { 'Content-Type': asset.type, ...NO_STORE_HEADERS });
              res.end(req.method === 'HEAD' ? undefined : html);
              return;
            }
            const buf = readFileSync(asset.file);
            res.writeHead(200, { 'Content-Type': asset.type, ...NO_STORE_HEADERS });
            res.end(req.method === 'HEAD' ? undefined : buf);
          } catch (err) {
            this.#logFlightSafe(
              {
                level: 'error',
                source: 'sidecar',
                event: 'static_asset_error',
                ok: false,
                message: err?.message || `Failed reading ${url.pathname}`,
              },
              { allowCreate: false }
            );
            this.#sendJson(res, 500, { error: err?.message || 'asset_error' });
          }
          return;
        }

        if (url.pathname.startsWith('/_sidecar/')) {
          const t0 = Date.now();
          try {
            await this.#handleSidecarBridge(req, res, url);
            const elapsed = Date.now() - t0;
            if (elapsed >= SLOW_RPC_THRESHOLD_MS) {
              this.#logFlightSafe({
                level: 'warn',
                source: 'sidecar',
                event: 'slow_rpc',
                durationMs: elapsed,
                message: `${req.method} ${url.pathname} took ${elapsed}ms`,
              });
            }
          } catch (err) {
            if (err instanceof HttpError || err instanceof PathError) {
              if (err.status >= 400) {
                this.#logFlightSafe({
                  level: err.status >= 500 ? 'error' : 'warn',
                  source: 'sidecar',
                  event: 'bridge_error',
                  ok: false,
                  durationMs: Date.now() - t0,
                  message: `${err.status} ${url.pathname}: ${err.message}`,
                });
              }
              const extraHdr = err.status === 413 ? { Connection: 'close' } : {};
              return this.#sendJson(
                res,
                err.status,
                {
                  error: err.extra?.error || 'error',
                  message: err.message,
                  ...(err.extra || {}),
                },
                extraHdr
              );
            }
            this.#logFlightSafe({
              level: 'error',
              source: 'sidecar',
              event: 'bridge_internal_error',
              ok: false,
              durationMs: Date.now() - t0,
              message: `${url.pathname}: ${err?.message || 'internal error'}`,
            });
            return this.#sendJson(res, 500, {
              error: 'internal',
              message: err?.message || 'internal error',
            });
          }
          return;
        }

        if (url.pathname.startsWith('/api/')) {
          const t0 = Date.now();
          const allowLogCreate = req.method !== 'GET';
          const isEventStream = url.pathname === '/api/events';
          const slowThreshold = RPC_API_ROUTES.has(url.pathname)
            ? SLOW_RPC_THRESHOLD_MS
            : SLOW_OP_THRESHOLD_MS;
          try {
            if (req.method === 'POST') {
              this.#invalidateMultiWsCache();
            }
            await this.#handleApi(req, res, url);
            if (req.method === 'POST' && res.statusCode < 400) {
              this.#invalidateMultiWsCache();
              this.#sseHub.notify({ workspace: this.#activeWorkspace, reason: url.pathname });
            }
            const elapsed = Date.now() - t0;
            if (
              !isEventStream &&
              elapsed >= slowThreshold &&
              url.pathname !== '/api/diagnostics' &&
              url.pathname !== '/api/diagnostics/report'
            ) {
              this.#logFlightSafe(
                {
                  level: 'warn',
                  source: 'sidecar',
                  event: RPC_API_ROUTES.has(url.pathname) ? 'slow_rpc' : 'slow_api',
                  durationMs: elapsed,
                  message: `${req.method} ${url.pathname} took ${elapsed}ms`,
                },
                { allowCreate: allowLogCreate }
              );
            }
          } catch (err) {
            if (err instanceof HttpError || err instanceof PathError) {
              if (err.status >= 400) {
                this.#logFlightSafe(
                  {
                    level: err.status >= 500 ? 'error' : 'warn',
                    source: 'sidecar',
                    event: 'api_error',
                    ok: false,
                    durationMs: Date.now() - t0,
                    message: `${err.status} ${url.pathname}: ${err.message}`,
                  },
                  { allowCreate: allowLogCreate }
                );
              }
              const extraHdr = err.status === 413 ? { Connection: 'close' } : {};
              return this.#sendJson(
                res,
                err.status,
                {
                  error: err.extra?.error || 'error',
                  message: err.message,
                  ...(err.extra || {}),
                },
                extraHdr
              );
            }
            this.#logFlightSafe(
              {
                level: 'error',
                source: 'sidecar',
                event: 'api_internal_error',
                ok: false,
                durationMs: Date.now() - t0,
                message: `${url.pathname}: ${err?.message || 'internal error'}`,
              },
              { allowCreate: allowLogCreate }
            );
            return this.#sendJson(res, 500, {
              error: 'internal',
              message: err?.message || 'internal error',
            });
          }
          return;
        }

        this.#sendJson(res, 404, { error: 'Not Found' });
      } catch (outerErr) {
        this.#sendJson(res, 500, {
          error: 'internal',
          message: outerErr?.message || 'Unhandled server error',
        });
      }
    });
    server.requestTimeout = 30000;
    server.headersTimeout = 15000;

    this.#server = server;
    return new Promise((resolveListen) => {
      server.listen(this.#port, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          console.log(`control-tower sidecar listening on http://127.0.0.1:${addr.port}`);
        }
        resolveListen({ server, port: addr?.port || this.#port });
      });
    });
  }

  close() {
    this.#sseHub.close();
    if (this.#sentinelTimer) {
      clearInterval(this.#sentinelTimer);
      this.#sentinelTimer = null;
    }
    return new Promise((resolveClose) => {
      if (this.#server) {
        this.#server.closeAllConnections?.();
        this.#server.close(() => resolveClose());
      } else {
        resolveClose();
      }
    });
  }
}

export { ControlTowerServer };

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const srv = new ControlTowerServer();
  srv.start();
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.once(sig, () => {
      srv.close().finally(() => process.exit(0));
    });
  }
}
