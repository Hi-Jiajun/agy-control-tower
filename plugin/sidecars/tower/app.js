import {
  COMPATIBLE_MODEL_GROUP,
  MODEL_SELECT_GROUPS,
  buildLearnRequestPrompt,
  buildModelSelectOptionsHtml,
  buildSubModelSelectOptionsHtml,
  buildThinkingSelectOptionsHtml,
  clampThinkingForModel,
  composeModelWithThinking,
  composeOrchestratorSpec,
  computeLivePollPlan,
  computePaneChromeState,
  computeTabVisibility,
  disambiguateWorkspaceLabels,
  escHtml as esc,
  formatModelDisplay,
  formatWorkspaceLabel,
  getFreshDiagnosticReport,
  nextInlineConfirmState,
  resolveModelSelectState,
  shortenHomePath,
  stripLeadingSlashPrefix,
  summarizeExecutionSurfaces,
} from './ui-logic.mjs';
import {
  bindOverviewEvents,
  renderAttentionBanner,
  renderGlobalWorkspacesDrawer,
  renderOverview,
  spawnHandoverController,
} from './views/overview.mjs';
import {
  bindRoadmapEvents,
  renderRoadmap,
} from './views/roadmap.mjs';
import {
  bindSessionsAndQueueEvents,
  loadBoostDiscovery,
  openBoostDispatchForm,
  openInlineArchiveForm,
  renderQueue,
  renderRaw,
  renderSessions,
  syncDispatchModeUi,
} from './views/sessions.mjs';
import {
  bindSettingsEvents,
  invalidateDiagnosticsCache,
  loadDiagnostics,
  renderSettings,
} from './views/settings.mjs';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const uiToken = params.get('token') || '';

const state = {
  tab: 'overview',
  settingsScope: 'plugin',
  workspace: '',
  snap: null,
  toastTimer: null,
  pollTimer: null,
  pollInFlight: false,
  pollPausedByUser: false,
  sse: null,
  sseConnected: false,
  sseWorkspace: '',
  sseFailCount: 0,
  sseRefreshTimer: null,
  sseDiagTimer: null,
  pendingSilentRefresh: false,
  rawDirty: false,
  rawBaseHash: '',
  rawFullCache: null,
  rawLoadingHash: '',
  rmL1Dirty: false,
  rmL1BaseHash: '',
  globalDocDirty: false,
  wsDocDirty: false,
  settingsDirty: {
    plugin: false,
    global: false,
    workspace: false,
  },
  refreshSeq: 0,
  activePollSeq: 0,
  diagSeq: 0,
  diagInFlightKey: '',
  boostDiscoverSeq: 0,
  boostDiscoverInFlightWs: '',
  boostDiscovery: null,
  boostDiscoveryWs: '',
  probeSeq: 0,
  lastProbe: null,
  diagLoaded: false,
  lastDiagReport: null,
  lastDiagReportWs: '',
  lastDiagReportSig: '',
  lastDiagReportAt: 0,
  extraModels: [],
  guardPolicy: 'compatible',
  extraModelsSig: null,
  renderedWorkspace: null,
  dirtyTabs: new Set(),
};

function setHtmlIfChanged(el, nextHtml) {
  if (!el) return false;
  if (el.__ctHtmlSig === nextHtml) return false;
  el.__ctHtmlSig = nextHtml;
  el.innerHTML = nextHtml;
  return true;
}

function syncTabInkBar() {
  const nav = document.querySelector('.tabs');
  const ink = $('tab-ink-bar');
  const activeBtn = nav?.querySelector('.tab.active');
  if (!nav || !ink || !activeBtn) return;
  const w = activeBtn.offsetWidth;
  if (w <= 0) return;
  ink.style.width = `${w}px`;
  ink.style.transform = `translate3d(${activeBtn.offsetLeft}px, 0, 0)`;
  nav.classList.add('ink-ready');
}

function syncTheme() {
  const prefersDark =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const fallbackBg = prefersDark ? '#161719' : '#f7f7f8';
  const probe = document.createElement('span');
  probe.style.cssText = `position:absolute;visibility:hidden;color:var(--background, ${fallbackBg})`;
  (document.body || document.documentElement).appendChild(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  const nums = (c.match(/[\d.]+/g) || []).map(Number);
  if (nums.length >= 3) {
    const scale = c.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const nextTheme = lum < 0.5 ? 'dark' : 'light';
    if (document.documentElement.dataset.theme !== nextTheme) {
      document.documentElement.dataset.theme = nextTheme;
    }
  }
}
syncTheme();
new MutationObserver(syncTheme).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['style', 'class'],
});
if (typeof window.matchMedia === 'function') {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', syncTheme);
  }
}

function showToast(msg, isErr = false) {
  const el = $('toast');
  el.textContent = msg;
  el.className = isErr ? 'toast error' : 'toast';
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.add('hidden'), 3600);
}

let activeSlashDraftConvId = '';
let activeSlashDraftPrompt = '';

function closeSlashDraftModal({ flush = true } = {}) {
  const modal = $('slash-draft-modal');
  if (!modal) return;
  const wasOpen = !modal.classList.contains('hidden');
  modal.classList.add('hidden');
  activeSlashDraftConvId = '';
  if (flush && wasOpen) {
    flushPendingSilentRefresh();
  }
}

function openSlashDraftModal({
  slashPrefix = '/boost',
  conversationId = '',
  clipboardPrompt = '',
  draftCreated = false,
  copied = true,
  lsError = '',
  notice = '',
} = {}) {
  const modal = $('slash-draft-modal');
  if (!modal) return;
  const cmd = String(slashPrefix || '/boost').trim() || '/boost';
  const chipName = cmd.replace(/^\//, '');
  activeSlashDraftConvId = String(conversationId || '').trim();
  activeSlashDraftPrompt = String(clipboardPrompt || '');

  const titleEl = $('sdm-title');
  const msgEl = $('sdm-message');
  const errEl = $('sdm-error-note');
  const promptEl = $('sdm-prompt');
  const openBtn = $('sdm-open-btn');

  if (titleEl) {
    titleEl.textContent = draftCreated
      ? copied
        ? `已打开 ${cmd} 空白窗口并复制正文`
        : `已打开 ${cmd} 空白窗口（请手动复制正文）`
      : copied
        ? `请手动新建 ${cmd} 空白窗口`
        : `请手动新建 ${cmd} 空白窗口并复制正文`;
  }
  if (msgEl) {
    const idTag = activeSlashDraftConvId ? ` (${activeSlashDraftConvId.slice(0, 8)})` : '';
    msgEl.textContent =
      (copied && notice) ||
      (draftCreated
        ? copied
          ? `已打开空白窗口${idTag}并复制任务正文：请在输入框输入 / 点选 ${chipName} 芯片后粘贴发送（公开 API 不支持纯文本自动点亮 / 芯片）。`
          : `已打开空白窗口${idTag}，但自动写入剪贴板受限：请先点击下方「重新复制正文」，再在输入框输入 / 点选 ${chipName} 芯片后粘贴发送（公开 API 不支持纯文本自动点亮 / 芯片）。`
        : copied
          ? `已复制纯净任务正文：请手动新建空白窗口，在输入框输入 / 点选 ${chipName} 芯片后粘贴发送（公开 API 不支持纯文本自动点亮 / 芯片）。`
          : `自动写入剪贴板受限：请先点击下方「重新复制正文」，手动新建空白窗口并在输入框输入 / 点选 ${chipName} 芯片后粘贴发送（公开 API 不支持纯文本自动点亮 / 芯片）。`);
  }
  if (errEl) {
    const cleanErr = String(lsError || '').trim();
    errEl.textContent = cleanErr ? `降级原因：${cleanErr}` : '';
    errEl.classList.toggle('hidden', !cleanErr || draftCreated);
  }
  if (promptEl) {
    promptEl.value = activeSlashDraftPrompt;
  }
  if (openBtn) {
    openBtn.classList.toggle('hidden', !activeSlashDraftConvId);
  }
  modal.classList.remove('hidden');
}

$('sdm-close-x')?.addEventListener('click', closeSlashDraftModal);
$('sdm-done-btn')?.addEventListener('click', closeSlashDraftModal);
$('slash-draft-modal')?.addEventListener('click', (e) => {
  if (e.target === $('slash-draft-modal')) closeSlashDraftModal();
});
$('sdm-copy-btn')?.addEventListener('click', async () => {
  const ok = await copyText(activeSlashDraftPrompt || $('sdm-prompt')?.value || '');
  showToast(ok ? '已重新复制纯净任务正文' : '复制失败，请手动选中复制', !ok);
});
$('sdm-open-btn')?.addEventListener('click', async () => {
  if (!activeSlashDraftConvId) return;
  if (typeof window.sidecar?.ui?.toggleConversation === 'function') {
    window.sidecar.ui.toggleConversation(activeSlashDraftConvId);
  } else {
    const ok = await copyText(activeSlashDraftConvId);
    showToast(ok ? '当前环境不支持直接跳转，已复制空白窗口 ID' : '复制失败', !ok);
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('slash-draft-modal') && !$('slash-draft-modal').classList.contains('hidden')) {
    closeSlashDraftModal();
  }
});

const confirmTimers = new WeakMap();

function disarmInlineConfirm(btn) {
  if (!btn) return;
  const prevTimer = confirmTimers.get(btn);
  if (prevTimer) {
    clearTimeout(prevTimer);
    confirmTimers.delete(btn);
  }
  if (btn.dataset.origText) {
    btn.textContent = btn.dataset.origText;
  }
  delete btn.dataset.confirmArmed;
  delete btn.dataset.confirmExpiresAt;
  btn.classList.remove('btn-confirm-armed');
}

async function confirmInline(btn, confirmLabel, asyncFn, timeoutMs = 3000) {
  if (!btn) return asyncFn();
  if (!btn.dataset.origText) {
    btn.dataset.origText = btn.textContent || '';
  }
  const decision = nextInlineConfirmState({
    armed: btn.dataset.confirmArmed === '1',
    nowMs: Date.now(),
    expiresAt: Number(btn.dataset.confirmExpiresAt || 0),
    defaultLabel: btn.dataset.origText,
    confirmLabel,
    timeoutMs,
  });

  if (!decision.execute) {
    btn.dataset.confirmArmed = '1';
    btn.dataset.confirmExpiresAt = String(decision.nextExpiresAt);
    btn.textContent = decision.label;
    btn.classList.add('btn-confirm-armed');
    const prevTimer = confirmTimers.get(btn);
    if (prevTimer) clearTimeout(prevTimer);
    const t = setTimeout(() => {
      disarmInlineConfirm(btn);
      flushPendingSilentRefresh();
    }, timeoutMs);
    confirmTimers.set(btn, t);
    return;
  }

  disarmInlineConfirm(btn);
  return await withBusyButton(btn, asyncFn);
}

async function withBusyButton(btn, asyncFn) {
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  try {
    return await asyncFn();
  } finally {
    if (btn) btn.disabled = false;
  }
}

function execCommandCopy(text) {
  try {
    const prevFocus = document.activeElement;
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (prevFocus && typeof prevFocus.focus === 'function') {
      try {
        prevFocus.focus({ preventScroll: true });
      } catch {
        // ignore
      }
    }
    return Boolean(ok);
  } catch {
    return false;
  }
}

async function copyText(text) {
  if (!text) return false;
  // Run synchronous execCommand('copy') first while user-gesture activation is still on stack
  if (execCommandCopy(text)) return true;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

const BUILTIN_PRESET_LOWER = new Set(
  [...MODEL_SELECT_GROUPS, COMPATIBLE_MODEL_GROUP].flatMap((g) =>
    g.options.map((o) => o.value.toLowerCase())
  )
);

function isBuiltInPresetModel(val) {
  const clean = String(val || '').trim().toLowerCase();
  return Boolean(clean) && BUILTIN_PRESET_LOWER.has(clean);
}

function buildOrchSubrowDom(baseId, roleKey, roleLabel, ariaPrefix) {
  const row = document.createElement('div');
  row.className = 'orch-subrow';

  const lbl = document.createElement('span');
  lbl.className = 'orch-role-label';
  lbl.textContent = roleLabel;

  const modSel = document.createElement('select');
  modSel.id = `${baseId}-orch-${roleKey}`;
  modSel.className = 'select orch-submodel-select';
  modSel.setAttribute('aria-label', `${ariaPrefix}模型`);

  const thSel = document.createElement('select');
  thSel.id = `${baseId}-orch-${roleKey}-thinking`;
  thSel.className = 'select orch-subthinking-select';
  thSel.setAttribute('aria-label', `${ariaPrefix}思考强度`);

  row.appendChild(lbl);
  row.appendChild(modSel);
  row.appendChild(thSel);
  return row;
}

function ensureModelAuxControls(sel) {
  if (!sel) return null;
  const mode = sel.dataset.modelPicker || 'standard';
  if (mode === 'route') return null;

  let thSel = $(`${sel.id}-thinking`);
  if (!thSel) {
    thSel = document.createElement('select');
    thSel.id = `${sel.id}-thinking`;
    thSel.className = 'select thinking-select';
    thSel.setAttribute('aria-label', '思考强度');
    thSel.title = '独立选择该模型的思考模式';

    if (sel.parentElement?.classList.contains('inline-row')) {
      sel.insertAdjacentElement('afterend', thSel);
    } else if (sel.parentElement?.classList.contains('model-thinking-pair')) {
      sel.parentElement.appendChild(thSel);
    } else {
      const pair = document.createElement('div');
      pair.className = 'model-thinking-pair';
      sel.parentNode.insertBefore(pair, sel);
      pair.appendChild(sel);
      pair.appendChild(thSel);
    }
  }

  let orchBox = $(`${sel.id}-orch-box`);
  if (!orchBox) {
    orchBox = document.createElement('div');
    orchBox.id = `${sel.id}-orch-box`;
    orchBox.className = 'orch-subbox hidden';
    orchBox.appendChild(buildOrchSubrowDom(sel.id, 'planner', '规划', 'Orchestrator 规划'));
    orchBox.appendChild(buildOrchSubrowDom(sel.id, 'executor', '执行', 'Orchestrator 执行'));

    const anchor = sel.parentElement?.classList.contains('inline-row')
      ? sel.parentElement
      : sel.parentElement?.classList.contains('model-thinking-pair')
        ? sel.parentElement
        : thSel;
    anchor.insertAdjacentElement('afterend', orchBox);
  }
  return { thSel, orchBox };
}

function syncOrchSubpair(subModelSel, subThinkingSel, desiredModel, desiredThinking, fallbackModel) {
  if (!subModelSel || !subThinkingSel) return;
  const targetMod = String(desiredModel || subModelSel.value || fallbackModel).trim();
  subModelSel.innerHTML = buildSubModelSelectOptionsHtml({
    guardPolicy: state.guardPolicy || 'compatible',
    extraModels: state.extraModels || [],
  });
  if (targetMod && ![...subModelSel.options].some((o) => o.value === targetMod)) {
    const opt = document.createElement('option');
    opt.value = targetMod;
    opt.textContent = targetMod;
    subModelSel.appendChild(opt);
  }
  subModelSel.value = targetMod || fallbackModel;
  const targetTh = desiredThinking !== undefined ? desiredThinking : subThinkingSel.value || 'xhigh';
  subThinkingSel.innerHTML = buildThinkingSelectOptionsHtml(subModelSel.value);
  subThinkingSel.value = clampThinkingForModel(subModelSel.value, targetTh);
}

function syncModelAuxControls(sel, { desiredThinking = undefined, orchSpec = null } = {}) {
  const aux = ensureModelAuxControls(sel);
  if (!aux) return;
  const { thSel, orchBox } = aux;
  const mode = sel.dataset.modelPicker || 'standard';
  const modelKey = sel.value;

  if (mode === 'inherit' && !modelKey) {
    thSel.innerHTML = '';
    thSel.classList.add('hidden');
    orchBox.classList.add('hidden');
    return;
  }

  if (modelKey === 'Orchestrator') {
    thSel.classList.add('hidden');
    orchBox.classList.remove('hidden');
    syncOrchSubpair(
      $(`${sel.id}-orch-planner`),
      $(`${sel.id}-orch-planner-thinking`),
      orchSpec?.plannerModel,
      orchSpec?.plannerThinking,
      'Gemini 4 Neon'
    );
    syncOrchSubpair(
      $(`${sel.id}-orch-executor`),
      $(`${sel.id}-orch-executor-thinking`),
      orchSpec?.executorModel,
      orchSpec?.executorThinking,
      'Gemini 4 Hydrogen'
    );
    return;
  }

  orchBox.classList.add('hidden');
  thSel.classList.remove('hidden');
  const prevVal = desiredThinking !== undefined ? desiredThinking : thSel.value;
  thSel.innerHTML = buildThinkingSelectOptionsHtml(modelKey);
  thSel.value = clampThinkingForModel(modelKey, prevVal);
}

function getModelField(id) {
  const sel = $(id);
  if (!sel) return '';
  const mode = sel.dataset.modelPicker || 'standard';
  if (mode === 'inherit' && !sel.value) return '';
  if (sel.value === 'Orchestrator') {
    return composeOrchestratorSpec({
      plannerModel: $(`${id}-orch-planner`)?.value || 'Gemini 4 Neon',
      plannerThinking: $(`${id}-orch-planner-thinking`)?.value || 'xhigh',
      executorModel: $(`${id}-orch-executor`)?.value || 'Gemini 4 Hydrogen',
      executorThinking: $(`${id}-orch-executor-thinking`)?.value || 'xhigh',
    });
  }
  const base =
    sel.value === '__custom__'
      ? String($(`${id}-custom`)?.value || '').trim()
      : String(sel.value || '').trim();
  if (!base || mode === 'route') return base;
  const th = String($(`${id}-thinking`)?.value || '').trim();
  return composeModelWithThinking(base, th);
}

function setModelField(id, rawVal, { inheritLabel = '' } = {}) {
  const sel = $(id);
  if (!sel) return;
  const mode = sel.dataset.modelPicker || 'standard';
  if (mode === 'inherit' && inheritLabel) {
    const inhOpt = sel.querySelector('option[data-inherit-opt="1"]');
    if (inhOpt) inhOpt.textContent = inheritLabel;
  }
  const resolved = resolveModelSelectState(rawVal, {
    mode,
    extraModels: state.extraModels || [],
    guardPolicy: state.guardPolicy || 'compatible',
  });
  sel.value = resolved.selectValue;
  sel.dataset.lastBuiltIn = isBuiltInPresetModel(resolved.selectValue) ? '1' : '0';
  sel.dataset.lastModelVal = resolved.selectValue;
  const cust = $(`${id}-custom`);
  if (cust) {
    cust.value = resolved.customValue;
    cust.classList.toggle('hidden', !resolved.showCustom);
    cust.required = resolved.showCustom;
  }
  if (mode !== 'route') {
    syncModelAuxControls(sel, {
      desiredThinking: resolved.thinkingValue,
      orchSpec: resolved.orchestrator,
    });
  }
}

function syncModelPickerSelects(extraModels = [], guardPolicy = state.guardPolicy || 'compatible') {
  const cleanExtras = Array.isArray(extraModels) ? extraModels.filter(Boolean) : [];
  const cleanGuard = guardPolicy || 'compatible';
  const sig = JSON.stringify({ extras: cleanExtras, guard: cleanGuard });
  if (state.extraModelsSig === sig) return;
  const prevValues = new Map();
  if (state.extraModelsSig !== null) {
    document.querySelectorAll('.model-select').forEach((sel) => {
      prevValues.set(sel.id, {
        val: getModelField(sel.id),
        inheritText: sel.querySelector('option[data-inherit-opt="1"]')?.textContent || '',
      });
    });
  }
  state.extraModels = cleanExtras;
  state.guardPolicy = cleanGuard;
  state.extraModelsSig = sig;
  document.querySelectorAll('.model-select').forEach((sel) => {
    const mode = sel.dataset.modelPicker || 'standard';
    const prev = prevValues.get(sel.id);
    sel.innerHTML = buildModelSelectOptionsHtml({
      mode,
      inheritLabel: prev?.inheritText || '继承全局设置',
      extraModels: cleanExtras,
      guardPolicy: cleanGuard,
    });
    if (prev) {
      setModelField(sel.id, prev.val, { inheritLabel: prev.inheritText });
    } else if (mode !== 'route') {
      sel.dataset.lastBuiltIn = isBuiltInPresetModel(sel.value) ? '1' : '0';
      sel.dataset.lastModelVal = sel.value;
      syncModelAuxControls(sel);
    }
  });
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (uiToken) headers['x-sidecar-token'] = uiToken;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const fetchFn = window.sidecar?.fetch || fetch;
  const res = await fetchFn(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 409 && data?.error === 'hash_conflict') {
      $('conflict-banner')?.classList.remove('hidden');
    }
    const err = new Error(data.message || data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function sendToActiveController(message) {
  const ctrlId = state.snap?.parsed?.controller?.currentControllerId;
  if (!ctrlId) {
    throw new Error('当前台账未登记现役总控 conversationId');
  }
  if (window.sidecar?.agent?.sendMessage) {
    return await window.sidecar.agent.sendMessage(message, ctrlId);
  }
  return await api('/_sidecar/send-message', {
    method: 'POST',
    body: { workspace: state.workspace, conversationId: ctrlId, message },
  });
}

function applyMotionSetting(snap) {
  const motion = snap?.settings?.plugin?.uiMotion || 'standard';
  document.documentElement.dataset.motion = motion;
}

function renderWorkspaces(snap) {
  const sel = $('ws-select');
  const items = Array.isArray(snap.recentWorkspaces) ? snap.recentWorkspaces : [];
  const list = snap.workspace && !items.includes(snap.workspace) ? [snap.workspace, ...items] : items;
  const labelMap = disambiguateWorkspaceLabels(list);
  const enabledSet = new Set(
    (snap.multiWorkspace?.workspaces || [])
      .filter((w) => w.registryExists || w.roadmapExists)
      .map((w) => w.workspace)
  );
  if (snap.workspace && (snap.registryExists || snap.roadmap?.exists)) {
    enabledSet.add(snap.workspace);
  }

  sel.title = shortenHomePath(snap.workspace) || '当前未绑定项目目录';
  let nextHtml = '';
  if (list.length === 0) {
    nextHtml = '<option value="">尚未打开项目目录</option>';
  } else {
    const parts = [];
    if (!snap.workspace) {
      parts.push('<option value="" selected>选择项目文件夹...</option>');
    }
    const enabledList = list.filter((ws) => enabledSet.has(ws));
    const otherList = list.filter((ws) => !enabledSet.has(ws));
    const renderOpt = (ws) =>
      `<option value="${esc(ws)}" ${ws === snap.workspace ? 'selected' : ''}>${esc(
        labelMap.get(ws) || formatWorkspaceLabel(ws).display
      )}</option>`;

    if (enabledList.length > 0 && otherList.length > 0) {
      parts.push(`<optgroup label="已启用总控的项目">${enabledList.map(renderOpt).join('')}</optgroup>`);
      parts.push(`<optgroup label="其他项目目录">${otherList.map(renderOpt).join('')}</optgroup>`);
    } else {
      parts.push(...list.map(renderOpt));
    }
    nextHtml = parts.join('');
  }
  if (setHtmlIfChanged(sel, nextHtml)) {
    sel.value = snap.workspace || '';
  } else if (sel.value !== (snap.workspace || '')) {
    sel.value = snap.workspace || '';
  }

  const unboundBox = $('unbound-ws-list');
  if (unboundBox) {
    if (!snap.workspace && list.length > 0) {
      setHtmlIfChanged(
        unboundBox,
        list
          .slice(0, 5)
          .map((ws) => {
            const display = labelMap.get(ws) || formatWorkspaceLabel(ws).display;
            return `
              <div class="item-box">
                <div class="card-head">
                  <strong>${esc(display)}</strong>
                  <button type="button" class="btn btn-primary btn-xs switch-ws-card-btn" data-ws="${esc(ws)}">切入</button>
                </div>
                <div class="item-meta">${esc(shortenHomePath(ws))}</div>
              </div>
            `;
          })
          .join('')
      );
    } else {
      setHtmlIfChanged(unboundBox, '');
    }
  }

  const relBadge = $('reg-rel-badge');
  if (snap.registryExists && snap.registryRelPath) {
    relBadge.textContent = snap.registryIsManaged
      ? '托管'
      : snap.registryRelPath === '.agents/SESSION-REGISTRY.md'
        ? '.agents'
        : snap.registryRelPath;
    relBadge.className = `badge ${snap.registryIsManaged ? '' : 'badge-muted'}`;
    relBadge.title = snap.registryPath || snap.registryRelPath;
    relBadge.classList.remove('hidden');
  } else {
    relBadge.classList.add('hidden');
  }
}

function resetTransientForms() {
  state.rawDirty = false;
  state.rawBaseHash = '';
  state.rawFullCache = null;
  state.rawLoadingHash = '';
  state.rmL1Dirty = false;
  state.rmL1BaseHash = '';
  state.globalDocDirty = false;
  state.wsDocDirty = false;
  state.settingsDirty = { plugin: false, global: false, workspace: false };
  state.lastProbe = null;
  invalidateDiagnosticsCache(state);
  state.boostDiscoverSeq += 1;
  state.boostDiscoverInFlightWs = '';
  state.boostDiscovery = null;
  state.boostDiscoveryWs = '';
  const boostRadar = $('boost-radar-list');
  if (boostRadar) setHtmlIfChanged(boostRadar, '');
  const boostBadge = $('boost-radar-badge');
  if (boostBadge) {
    boostBadge.textContent = '0';
    boostBadge.className = 'badge badge-muted';
  }
  const archFold = $('archived-fold');
  if (archFold) delete archFold.dataset.lastArchTotal;
  closeSlashDraftModal({ flush: false });
  $('df-workstreamId').value = '';
  $('df-workstream-note').classList.add('hidden');
  delete $('df-model').dataset.userEdited;
  if ($('df-dispatch-mode')) delete $('df-dispatch-mode').dataset.userEdited;
  delete $('qf-route').dataset.userEdited;
  $('rnf-originalId').value = '';
  $('qf-originalId').value = '';
  $('af-convId').value = '';
  $('probe-result').classList.add('hidden');
  [
    'lease-form',
    'ctrl-form',
    'session-form',
    'archive-form',
    'rm-node-form',
    'rm-ms-form',
    'queue-form',
    'dispatch-form',
    'dispatch-policy-hint',
    'rm-l1-wrap',
  ].forEach((id) => {
    const el = $(id);
    if (!el) return;
    if (typeof el.reset === 'function') el.reset();
    el.classList.add('hidden');
  });
  syncDispatchModeUi(ctx, '');
}

function updateChromeAndTabCounts(snap) {
  const surfSummary = summarizeExecutionSurfaces(snap?.executionSurfaces);
  const rmCounts = snap?.roadmap?.exists
    ? snap.roadmap.graph?.counts || { done: 0, total: 0 }
    : { done: 0, total: 0 };
  const chrome = computePaneChromeState({
    tab: state.tab,
    hasSnapshot: Boolean(snap),
    hasWorkspace: Boolean(snap?.workspace),
    hasReg: Boolean(snap?.registryExists),
    unreadTotal: Number(snap?.inbox?.unreadCounts?.total || 0),
    activeSurfacesCount: snap?.executionSurfaces
      ? surfSummary.totalActive
      : snap?.parsed?.activeSessions?.length || 0,
    roadmapDone: Number(rmCounts.done || 0),
    roadmapTotal: Number(rmCounts.total || 0),
    queueCount: Number(snap?.parsed?.queue?.length || 0),
  });

  $('boot-skeleton')?.classList.toggle('hidden', !chrome.showSkeleton);
  $('unbound-state')?.classList.toggle('hidden', !chrome.showUnbound);

  document.querySelectorAll('.tab').forEach((btn) => {
    const t = btn.dataset.tab;
    btn.classList.toggle('needs-init', chrome.needsInitTabs.includes(t));
  });

  const hintEl = $('empty-tab-hint');
  if (hintEl) {
    hintEl.textContent = chrome.emptyTabHint;
    hintEl.classList.toggle('hidden', !chrome.emptyTabHint);
  }

  Object.entries(chrome.tabCounts).forEach(([name, text]) => {
    const el = $(`tab-count-${name}`);
    if (el && el.textContent !== text) el.textContent = text;
  });
  syncTabInkBar();
}

function flushTabRender(tab, snap) {
  if (!snap) return;
  state.dirtyTabs.delete(tab);
  const hasReg = Boolean(snap.registryExists);
  if (tab === 'settings') {
    renderSettings(ctx, snap);
  } else if (tab === 'roadmap') {
    renderRoadmap(ctx, snap);
  } else if (hasReg) {
    if (tab === 'overview') renderOverview(ctx, snap);
    else if (tab === 'sessions') renderSessions(ctx, snap);
    else if (tab === 'queue') renderQueue(ctx, snap);
    else if (tab === 'raw') renderRaw(ctx, snap);
  }
}

function switchTab(tab) {
  const prevTab = state.tab;
  const tabChanged = prevTab !== tab;
  state.tab = tab;
  if (tabChanged) {
    invalidateDiagnosticsCache(state);
  }
  document.querySelectorAll('.tab').forEach((btn) => {
    const isAct = btn.dataset.tab === tab;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
  });
  if (state.snap && state.dirtyTabs.has(tab)) {
    flushTabRender(tab, state.snap);
  } else if (
    tab === 'raw' &&
    state.snap?.contentOmitted &&
    state.rawFullCache?.hash !== state.snap?.hash
  ) {
    renderRaw(ctx, state.snap);
  }
  const vis = computeTabVisibility({
    tab,
    hasReg: Boolean(state.snap?.registryExists),
    hasWorkspace: Boolean(state.snap?.workspace),
  });
  $('empty-state').classList.toggle('hidden', !vis.showEmpty);
  Object.entries(vis.visibleTabs).forEach(([name, visible]) => {
    $(`tab-${name}`).classList.toggle('hidden', !visible);
  });
  updateChromeAndTabCounts(state.snap);
  if (tab === 'settings' && state.settingsScope === 'plugin') {
    const hasFreshDiag = Boolean(
      getFreshDiagnosticReport(state, {
        workspace: state.workspace || '',
        stateSig: state.snap?.stateSig || '',
      })
    );
    if (tabChanged || !hasFreshDiag) {
      loadDiagnostics(ctx, { silent: true });
    }
  } else if (tab === 'sessions' && state.workspace && state.boostDiscoveryWs !== state.workspace) {
    loadBoostDiscovery(ctx, { silent: true });
  }
}

function switchSettingsScope(scope) {
  const prevScope = state.settingsScope;
  const scopeChanged = prevScope !== scope;
  state.settingsScope = scope;
  if (scopeChanged) {
    invalidateDiagnosticsCache(state);
  }
  const scopes = ['plugin', 'global', 'workspace'];
  const segEl = document.querySelector('.segmented');
  if (segEl) {
    segEl.dataset.activeIdx = String(Math.max(0, scopes.indexOf(scope)));
  }
  document.querySelectorAll('.seg-btn').forEach((btn) => {
    const isAct = btn.dataset.scope === scope;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
  });
  scopes.forEach((name) => {
    $(`settings-scope-${name}`).classList.toggle('hidden', name !== scope);
  });
  if (scope === 'plugin' && state.tab === 'settings') {
    loadDiagnostics(ctx, { silent: true });
  }
}

function shouldDeferSilentRefresh() {
  if (document.querySelector('.btn-confirm-armed')) return true;
  if ($('slash-draft-modal') && !$('slash-draft-modal').classList.contains('hidden')) return true;
  const active = document.activeElement;
  if (!active || active === document.body) return false;
  const tag = active.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return false;
}

function flushPendingSilentRefresh() {
  if (!state.pendingSilentRefresh || state.pollPausedByUser || state.pollInFlight) return;
  if (document.visibilityState !== 'visible' || shouldDeferSilentRefresh()) return;
  state.pendingSilentRefresh = false;
  refresh(undefined, { silent: true });
}

function connectSseStream(wsTarget = state.workspace) {
  if (typeof EventSource !== 'function' || !location.protocol.startsWith('http')) return;
  if (state.pollPausedByUser || state.snap?.settings?.plugin?.livePollEnabled === false) {
    if (state.sse) {
      state.sse.close();
      state.sse = null;
      state.sseConnected = false;
    }
    return;
  }
  if (state.sseWorkspace !== wsTarget) {
    state.sseFailCount = 0;
  }
  if (state.sse && state.sseWorkspace === wsTarget) return;
  if (state.sseFailCount >= 3) return;

  if (state.sse) {
    state.sse.close();
    state.sse = null;
    state.sseConnected = false;
  }

  const sp = new URLSearchParams();
  if (uiToken) sp.set('token', uiToken);
  if (wsTarget) sp.set('workspace', wsTarget);
  const qs = sp.toString();
  let es;
  try {
    es = new EventSource(`/api/events${qs ? `?${qs}` : ''}`);
  } catch {
    return;
  }
  let opened = false;
  state.sse = es;
  state.sseWorkspace = wsTarget;

  es.onopen = () => {
    opened = true;
    state.sseFailCount = 0;
  };

  es.addEventListener('connected', () => {
    opened = true;
    state.sseFailCount = 0;
    state.sseConnected = true;
    if (state.snap) updateLivePollControls(state.snap);
  });

  es.addEventListener('workspace_changed', () => {
    invalidateDiagnosticsCache(state);
    if (state.pollPausedByUser || document.visibilityState !== 'visible') return;
    if (state.sseRefreshTimer) clearTimeout(state.sseRefreshTimer);
    state.sseRefreshTimer = setTimeout(() => {
      state.sseRefreshTimer = null;
      if (state.pollInFlight || shouldDeferSilentRefresh()) {
        state.pendingSilentRefresh = true;
        return;
      }
      refresh(undefined, { silent: true });
    }, 90);
  });

  es.addEventListener('diagnostics_changed', () => {
    invalidateDiagnosticsCache(state);
    if (state.pollPausedByUser || document.visibilityState !== 'visible') return;
    if (state.tab !== 'settings' || state.settingsScope !== 'plugin') return;
    if (state.sseDiagTimer) clearTimeout(state.sseDiagTimer);
    state.sseDiagTimer = setTimeout(() => {
      state.sseDiagTimer = null;
      if (state.tab !== 'settings' || state.settingsScope !== 'plugin') return;
      loadDiagnostics(ctx, { silent: true });
    }, 150);
  });

  es.onerror = () => {
    if (!opened) {
      state.sseFailCount += 1;
      if (state.sseFailCount >= 3) {
        es.close();
        if (state.sse === es) state.sse = null;
        state.sseConnected = false;
        if (state.snap) updateLivePollControls(state.snap);
        return;
      }
    }
    if (state.sseConnected) {
      state.sseConnected = false;
      if (state.snap) updateLivePollControls(state.snap);
    }
  };
}

window.addEventListener('beforeunload', () => {
  if (state.sseDiagTimer) {
    clearTimeout(state.sseDiagTimer);
    state.sseDiagTimer = null;
  }
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
});

function updateLivePollControls(snap) {
  connectSseStream(snap?.workspace || state.workspace);
  const hiddenActive =
    (snap?.executionSurfaces?.subagents?.length || 0) +
    (snap?.executionSurfaces?.workflows?.length || 0);
  const plan = computeLivePollPlan({
    pluginPollEnabled: snap?.settings?.plugin?.livePollEnabled !== false,
    pausedByUser: state.pollPausedByUser,
    intervalSec: Number(snap?.settings?.plugin?.livePollIntervalSec || 4),
    activeSessionCount: (snap?.parsed?.activeSessions || []).length + hiddenActive,
    swarmActive: Boolean(snap?.nativeSwarm?.active),
    sseConnected: state.sseConnected,
  });
  $('live-dot').classList.toggle('live', plan.dotLive);
  const btn = $('poll-toggle-btn');
  btn.classList.toggle('active', plan.isLive);
  btn.textContent = plan.buttonText;

  clearInterval(state.pollTimer);
  state.pollTimer = null;
  if (plan.shouldSchedule) {
    state.pollTimer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (state.pollInFlight || shouldDeferSilentRefresh()) {
        state.pendingSilentRefresh = true;
        return;
      }
      refresh(undefined, { silent: true });
    }, plan.intervalMs);
  }
}

function render(snap) {
  if (!snap) return;
  if (snap.workspace && state.workspace && snap.workspace !== state.workspace) {
    return;
  }
  const prevWs = state.workspace || '';
  const prevSig = state.snap?.stateSig || '';
  const nextWs = snap.workspace || prevWs;
  const nextSig = snap.stateSig || '';
  if (prevWs !== nextWs || prevSig !== nextSig) {
    invalidateDiagnosticsCache(state);
  }
  state.refreshSeq += 1;
  if (snap.workspace) {
    state.workspace = snap.workspace;
  }
  state.snap = snap;
  $('version-badge').textContent = `v${snap.plugin?.version || '1.12.0'}`;
  const mergedExtras = [
    ...new Set([
      ...(snap.settings?.global?.customAllowedModels || []),
      ...(snap.settings?.effective?.customAllowedModels || []),
    ]),
  ];
  syncModelPickerSelects(
    mergedExtras,
    snap.settings?.effective?.modelGuardPolicy || snap.settings?.global?.modelGuardPolicy || 'compatible'
  );
  applyMotionSetting(snap);
  renderWorkspaces(snap);
  renderGlobalWorkspacesDrawer(ctx, snap);
  renderAttentionBanner(ctx, snap);

  const hasReg = Boolean(snap.registryExists);
  const wsPill = $('empty-ws-path');
  if (wsPill) {
    wsPill.textContent = shortenHomePath(snap.workspace || '');
    wsPill.title = snap.workspace || '';
    wsPill.classList.toggle('hidden', !snap.workspace);
  }
  const wsKey = `${snap.workspace || '__unbound__'}:${hasReg ? '1' : '0'}`;
  const isFirstForWs = state.renderedWorkspace !== wsKey;
  if (isFirstForWs) {
    state.renderedWorkspace = wsKey;
    state.dirtyTabs.clear();
    renderSettings(ctx, snap);
    renderRoadmap(ctx, snap);
    if (hasReg) {
      renderOverview(ctx, snap);
      renderSessions(ctx, snap);
      renderQueue(ctx, snap);
      renderRaw(ctx, snap);
    }
  } else {
    ['overview', 'sessions', 'roadmap', 'queue', 'raw', 'settings'].forEach((t) => state.dirtyTabs.add(t));
    flushTabRender(state.tab, snap);
  }
  switchTab(state.tab);
  updateLivePollControls(snap);
}

async function refresh(wsOverride, { recordSelection = false, silent = false, unbound = false } = {}) {
  const targetWs = wsOverride !== undefined ? wsOverride : state.workspace;
  if (wsOverride !== undefined && wsOverride !== state.workspace) {
    resetTransientForms();
    state.workspace = wsOverride;
    state.renderedWorkspace = null;
    state.dirtyTabs.clear();
  }
  const seq = ++state.refreshSeq;
  state.activePollSeq = seq;
  state.pollInFlight = true;
  try {
    let snap;
    if (recordSelection && targetWs) {
      const res = await api('/api/workspace/select', {
        method: 'POST',
        body: { workspace: targetWs },
      });
      snap = res.snapshot;
    } else {
      const sp = new URLSearchParams();
      if (targetWs) sp.set('workspace', targetWs);
      else if (unbound) sp.set('unbound', '1');
      if (silent && state.snap?.stateSig && (state.snap.workspace || '') === (targetWs || '')) {
        sp.set('sinceSig', state.snap.stateSig);
      }
      const qs = sp.toString();
      snap = await api(`/api/snapshot${qs ? `?${qs}` : ''}`);
      if (snap?.unchanged) {
        if (
          state.tab === 'settings' &&
          state.settingsScope === 'plugin' &&
          !getFreshDiagnosticReport(state, {
            workspace: state.workspace || '',
            stateSig: state.snap?.stateSig || '',
          })
        ) {
          loadDiagnostics(ctx, { silent: true });
        }
        return;
      }
    }
    if (seq !== state.refreshSeq) return;
    if (silent && shouldDeferSilentRefresh()) {
      state.pendingSilentRefresh = true;
      return;
    }
    state.pendingSilentRefresh = false;
    state.workspace = snap.workspace || '';
    if (!silent) {
      state.rawDirty = false;
      state.rmL1Dirty = false;
      state.globalDocDirty = false;
      state.wsDocDirty = false;
      state.settingsDirty = { plugin: false, global: false, workspace: false };
      $('conflict-banner').classList.add('hidden');
    }
    render(snap);
  } catch (err) {
    if (!silent && seq === state.activePollSeq) showToast(err.message, true);
  } finally {
    if (seq === state.activePollSeq) {
      state.pollInFlight = false;
      if (state.pendingSilentRefresh) {
        setTimeout(flushPendingSilentRefresh, 60);
      }
    }
  }
}

const ctx = {
  $,
  state,
  api,
  render,
  refresh,
  showToast,
  withBusyButton,
  confirmInline,
  copyText,
  openSlashDraftModal,
  sendToActiveController,
  switchTab,
  switchSettingsScope,
  openBoostDispatchForm: (opts) => openBoostDispatchForm(ctx, opts),
  loadBoostDiscovery: (opts) => loadBoostDiscovery(ctx, opts),
  getModelField,
  setModelField,
  setHtmlIfChanged,
};

syncModelPickerSelects([], 'compatible');
document.addEventListener('change', (e) => {
  if (e.target?.id === 'gs-modelGuardPolicy' || e.target?.id === 'ws-ov-modelGuardPolicy') {
    const nextGuard =
      e.target.id === 'ws-ov-modelGuardPolicy'
        ? e.target.value || state.snap?.settings?.global?.modelGuardPolicy || 'compatible'
        : e.target.value || 'compatible';
    syncModelPickerSelects(state.extraModels || [], nextGuard);
    return;
  }
  const subModSel = e.target.closest?.('.orch-submodel-select');
  if (subModSel) {
    const subThSel = $(`${subModSel.id}-thinking`);
    if (subThSel) {
      const prevTh = subThSel.value;
      subThSel.innerHTML = buildThinkingSelectOptionsHtml(subModSel.value);
      subThSel.value = clampThinkingForModel(subModSel.value, prevTh);
    }
    if (subModSel.id.startsWith('df-model-')) $('df-model').dataset.userEdited = '1';
    return;
  }
  const subTh = e.target.closest?.('.orch-subthinking-select');
  if (subTh) {
    if (subTh.id.startsWith('df-model-')) $('df-model').dataset.userEdited = '1';
    return;
  }
  const thSel = e.target.closest?.('.thinking-select');
  if (thSel) {
    if (thSel.id === 'df-model-thinking') $('df-model').dataset.userEdited = '1';
    return;
  }
  const sel = e.target.closest?.('.model-select');
  if (!sel) return;
  const cust = $(`${sel.id}-custom`);
  const isCustom = sel.value === '__custom__';
  if (cust) {
    cust.classList.toggle('hidden', !isCustom);
    cust.required = isCustom;
    if (isCustom) cust.focus();
  }
  const mode = sel.dataset.modelPicker || 'standard';
  if (mode !== 'route') {
    const prevBuiltIn = sel.dataset.lastBuiltIn === '1';
    const prevModelVal = sel.dataset.lastModelVal || '';
    const nowBuiltIn = isBuiltInPresetModel(sel.value);
    const prevTh =
      prevModelVal === 'Orchestrator'
        ? $(`${sel.id}-orch-planner-thinking`)?.value || 'xhigh'
        : $(`${sel.id}-thinking`)?.value || '';
    const nextDesired = !sel.value ? '' : !nowBuiltIn && prevBuiltIn ? 'auto' : prevTh;
    sel.dataset.lastBuiltIn = nowBuiltIn ? '1' : '0';
    sel.dataset.lastModelVal = sel.value;
    syncModelAuxControls(sel, { desiredThinking: nextDesired });
  }
  if (sel.id === 'df-model') sel.dataset.userEdited = '1';
  if (sel.id === 'qf-route') sel.dataset.userEdited = '1';
});
document.addEventListener('input', (e) => {
  const cust = e.target.closest?.('.model-custom-input');
  if (!cust) return;
  if (cust.id === 'df-model-custom') $('df-model').dataset.userEdited = '1';
  if (cust.id === 'qf-route-custom') $('qf-route').dataset.userEdited = '1';
});

function bindArrowTabNav(selector, activateBtn, roleAttr = 'tab') {
  const container = document.querySelector(selector);
  if (!container) return;
  container.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const btns = [...container.querySelectorAll(`button[role="${roleAttr}"]`)];
    const idx = btns.indexOf(document.activeElement);
    if (idx < 0) return;
    e.preventDefault();
    const nextIdx = e.key === 'ArrowRight' ? (idx + 1) % btns.length : (idx - 1 + btns.length) % btns.length;
    btns[nextIdx].focus();
    activateBtn(btns[nextIdx]);
  });
}

// Navigation & Topbar
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});
document.querySelectorAll('.seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchSettingsScope(btn.dataset.scope));
});
bindArrowTabNav('.tabs', (btn) => switchTab(btn.dataset.tab));
bindArrowTabNav('.segmented', (btn) => switchSettingsScope(btn.dataset.scope));
$('poll-toggle-btn').addEventListener('click', () => {
  state.pollPausedByUser = !state.pollPausedByUser;
  if (!state.pollPausedByUser) state.sseFailCount = 0;
  if (state.snap) updateLivePollControls(state.snap);
});
$('refresh-btn').addEventListener('click', () => {
  const btn = $('refresh-btn');
  btn.classList.remove('is-spinning');
  void btn.offsetWidth;
  btn.classList.add('is-spinning');
  refresh();
});
$('refresh-btn').addEventListener('animationend', () => {
  $('refresh-btn').classList.remove('is-spinning');
});
$('ws-select').addEventListener('change', (e) => {
  if (e.target.value) refresh(e.target.value, { recordSelection: true });
});
$('global-ws-btn').addEventListener('click', () => {
  const dr = $('global-ws-drawer');
  dr.classList.toggle('hidden');
  if (!dr.classList.contains('hidden') && state.snap) {
    renderGlobalWorkspacesDrawer(ctx, state.snap, { forceList: true });
  }
});
$('close-global-ws-btn').addEventListener('click', () => {
  $('global-ws-drawer').classList.add('hidden');
});

window.addEventListener(
  'scroll',
  () => {
    document.querySelector('.topbar')?.classList.toggle('is-scrolled', window.scrollY > 4);
  },
  { passive: true }
);
if (typeof ResizeObserver === 'function') {
  const tabsNav = document.querySelector('.tabs');
  if (tabsNav) new ResizeObserver(() => syncTabInkBar()).observe(tabsNav);
}
requestAnimationFrame(syncTabInkBar);

// Empty-state & Unbound-state controls
function syncInitModeCards(relPath) {
  document.querySelectorAll('.mode-card').forEach((card) => {
    const active = card.dataset.relpath === relPath;
    card.classList.toggle('active', active);
    card.setAttribute('aria-checked', active ? 'true' : 'false');
  });
  $('init-custom-wrap')?.classList.toggle('hidden', relPath !== '__custom__');
}
document.querySelectorAll('.mode-card').forEach((card) => {
  card.addEventListener('click', () => {
    const rel = card.dataset.relpath;
    if (!rel) return;
    $('init-relpath').value = rel;
    syncInitModeCards(rel);
  });
});
$('init-relpath').addEventListener('change', (e) => {
  syncInitModeCards(e.target.value);
});
bindArrowTabNav('.mode-cards', (btn) => btn.click(), 'radio');
$('init-custom-relpath')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('init-registry-btn')?.click();
  }
});
document.addEventListener('focusout', () => {
  setTimeout(flushPendingSilentRefresh, 60);
});
$('unbound-open-settings-btn')?.addEventListener('click', () => switchTab('settings'));
$('init-registry-btn').addEventListener('click', async () => {
  if (!state.workspace) return;
  let relPath = $('init-relpath').value;
  if (relPath === '__custom__') {
    relPath = $('init-custom-relpath').value.trim();
    if (!relPath) return showToast('请输入自定义相对路径', true);
  }
  const exclusiveLeaseEnabled = $('init-lease-enabled')
    ? Boolean($('init-lease-enabled').checked)
    : true;
  try {
    const res = await api('/api/registry/init', {
      method: 'POST',
      body: { workspace: state.workspace, relPath, exclusiveLeaseEnabled },
    });
    render(res.snapshot);
    showToast('已启用项目任务总控');
  } catch (err) {
    showToast(err.message, true);
  }
});
$('copy-bootstrap-empty-btn').addEventListener('click', async () => {
  const ok = await copyText(state.snap?.templates?.bootstrapPrompt || '');
  showToast(ok ? '已复制总控开场词' : '复制失败', !ok);
});
$('open-settings-empty-btn').addEventListener('click', () => switchTab('settings'));

// Bind modular view listeners
bindOverviewEvents(ctx);
bindSessionsAndQueueEvents(ctx);
bindRoadmapEvents(ctx);
bindSettingsEvents(ctx);

// Delegated interactive actions across dynamic cards
document.body.addEventListener('click', async (e) => {
  const inbDeliver = e.target.closest('.inbox-deliver-btn');
  if (inbDeliver?.dataset.id && state.workspace) {
    await withBusyButton(inbDeliver, async () => {
      try {
        if (state.snap?.capabilities?.agentapiAvailable === false) {
          const item = (state.snap?.inbox?.items || []).find((x) => x.id === inbDeliver.dataset.id);
          const msg = item
            ? `[CT_INBOX_DELIVER] [${item.priority}] ${item.title}: ${item.summary}`
            : '[CT_INBOX_DELIVER] 请核查后台收件箱待办事件';
          const ok = await copyText(msg);
          showToast(
            ok ? '未检测到 agentapi，已复制该条通知内容，请粘贴给现役总控处理' : '复制失败',
            !ok
          );
          return;
        }
        const res = await api('/api/inbox/deliver', {
          method: 'POST',
          body: { workspace: state.workspace, id: inbDeliver.dataset.id },
        });
        render(res.snapshot);
        showToast('已将事件投递给现役总控');
      } catch (err) {
        showToast(err.message, true);
      }
    });
    return;
  }

  const inbAck = e.target.closest('.inbox-ack-btn');
  if (inbAck?.dataset.id && state.workspace) {
    try {
      const res = await api('/api/inbox/ack', {
        method: 'POST',
        body: { workspace: state.workspace, id: inbAck.dataset.id },
      });
      render(res.snapshot);
    } catch (err) {
      showToast(err.message, true);
    }
    return;
  }

  const rmDraftBoost = e.target.closest('.rm-draft-boost-btn');
  const rmDispatchBoost = rmDraftBoost ? null : e.target.closest('.rm-dispatch-boost-btn');
  const rmBoostBtn = rmDraftBoost || rmDispatchBoost;
  if (rmBoostBtn?.dataset.id && state.workspace && !rmBoostBtn.disabled) {
    const nodeId = rmBoostBtn.dataset.id;
    const forceDraft = Boolean(rmDraftBoost);
    await withBusyButton(rmBoostBtn, async () => {
      try {
        const agentapiOk = state.snap?.capabilities?.agentapiAvailable !== false;
        const lsOk = Boolean(state.snap?.capabilities?.lsRpcAvailable);
        const ctrlId = String(state.snap?.parsed?.controller?.currentControllerId || '').trim();
        const hasCtrl = /^[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f-]{0,28})$/i.test(ctrlId);
        const targetMode = !forceDraft && hasCtrl && agentapiOk ? 'controller_boost' : 'draft_window';

        if (targetMode === 'draft_window' && !lsOk) {
          const cRes = await api('/api/roadmap/node/contract', {
            method: 'POST',
            body: { workspace: state.workspace, id: nodeId },
          });
          const purePrompt = stripLeadingSlashPrefix(cRes.contractPrompt || '', '/boost');
          const ok = await copyText(purePrompt);
          openSlashDraftModal({
            slashPrefix: '/boost',
            clipboardPrompt: purePrompt,
            draftCreated: false,
            copied: ok,
            lsError: 'Language Server RPC 暂不可用',
          });
          showToast(
            ok
              ? `已复制 ${nodeId} 纯净任务正文：请新建窗口输入 / 点选 boost 芯片后粘贴发送`
              : '复制失败',
            !ok
          );
          return;
        }

        const res = await api('/api/roadmap/node/dispatch-boost', {
          method: 'POST',
          body: {
            workspace: state.workspace,
            id: nodeId,
            dispatchMode: targetMode,
            expectedL2Hash: state.snap?.roadmap?.l2Hash || '',
            sourceConversationId: window.sidecar?.conversationId || '',
          },
        });
        state.boostDiscoveryWs = '';
        render(res.snapshot);
        if (res.dispatchMode === 'draft_window') {
          const purePrompt = String(res.clipboardPrompt || '');
          const copied = purePrompt ? await copyText(purePrompt) : false;
          if (res.draftCreated && res.conversationId) {
            window.sidecar?.ui?.toggleConversation?.(res.conversationId);
          }
          openSlashDraftModal({
            slashPrefix: '/boost',
            conversationId: res.conversationId || '',
            clipboardPrompt: purePrompt,
            draftCreated: Boolean(res.draftCreated),
            copied,
            lsError: res.lsError || '',
            notice: copied ? res.slashNotice || '' : '',
          });
          showToast(
            res.draftCreated
              ? copied
                ? `已为 ${nodeId} 打开空白窗口并复制正文：请输入 / 点选 boost 芯片后粘贴发送`
                : `已为 ${nodeId} 打开空白窗口，自动复制受限：请在弹窗点击「重新复制正文」`
              : copied
                ? `LS 暂不可用，已复制 ${nodeId} 纯净正文：请手动新建窗口输入 / 点选 boost 芯片`
                : '自动复制受限，请从弹窗点击「重新复制正文」或手动复制',
            !copied
          );
          return;
        }
        showToast(
          res.slashNotice || `已将 ${nodeId} 的 [CT_BOOST_DISPATCH] 投递给现役总控无人值守执行`
        );
      } catch (err) {
        showToast(err.message, true);
      }
    });
    return;
  }

  const boostRelayBtn = e.target.closest('.boost-relay-btn');
  if (boostRelayBtn?.dataset.id && state.workspace) {
    const cid = boostRelayBtn.dataset.id;
    const title = boostRelayBtn.dataset.title || '';
    await withBusyButton(boostRelayBtn, async () => {
      try {
        const res = await api('/api/boost/relay', {
          method: 'POST',
          body: {
            workspace: state.workspace,
            conversationId: cid,
            title,
            deliverNow: true,
          },
        });
        render(res.snapshot);
        loadBoostDiscovery(ctx, { silent: true });
        showToast(
          res.deliveredDirect
            ? `已将 ${cid.slice(0, 8)} 攻坚结论汇回现役总控`
            : res.deferredByFocusGate
              ? `现役总控正在前台对话免打扰期，已将 ${cid.slice(0, 8)} 结论暂存总控收件箱`
              : res.deliverError
                ? `直发总控受阻（${res.deliverError}），已将 ${cid.slice(0, 8)} 结论存入总控收件箱`
                : `已将 ${cid.slice(0, 8)} 攻坚结论存入总控收件箱`
        );
      } catch (err) {
        showToast(err.message, true);
      }
    });
    return;
  }

  const boostEnrollBtn = e.target.closest('.boost-enroll-btn');
  if (boostEnrollBtn?.dataset.id && state.workspace) {
    const cid = boostEnrollBtn.dataset.id;
    const title = boostEnrollBtn.dataset.title || '';
    await withBusyButton(boostEnrollBtn, async () => {
      try {
        const res = await api('/api/boost/relay', {
          method: 'POST',
          body: {
            workspace: state.workspace,
            conversationId: cid,
            title,
            enroll: true,
            deliverNow: false,
          },
        });
        render(res.snapshot);
        loadBoostDiscovery(ctx, { silent: true });
        showToast(`已将 /boost 会话 ${cid.slice(0, 8)} 纳入台账并记录摘要`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
    return;
  }

  const rmDispatchHidden = e.target.closest('.rm-dispatch-hidden-btn');
  if (rmDispatchHidden?.dataset.id && state.workspace && !rmDispatchHidden.disabled) {
    await withBusyButton(rmDispatchHidden, async () => {
      try {
        if (state.snap?.capabilities?.agentapiAvailable === false) {
          const cRes = await api('/api/roadmap/node/contract', {
            method: 'POST',
            body: { workspace: state.workspace, id: rmDispatchHidden.dataset.id },
          });
          const node = cRes.node || {};
          const msg =
            `[CT_ROADMAP_DISPATCH] 请按「后台优先」原则（优先原生 swarm 或后台子代理，隔离档位 workspace="${node.isolation || 'share'}"，建议模型 ${node.recommendedModel || 'Gemini 4 Neon (High)'}）推进以下路线图分支：\n\n` +
            `${cRes.contractPrompt || ''}`;
          const ok = await copyText(msg);
          showToast(
            ok ? `未检测到 agentapi，已复制 ${rmDispatchHidden.dataset.id} 派单指令，请粘贴到现役总控发送` : '复制失败',
            !ok
          );
          return;
        }
        const res = await api('/api/roadmap/node/dispatch-hidden', {
          method: 'POST',
          body: {
            workspace: state.workspace,
            id: rmDispatchHidden.dataset.id,
            expectedL2Hash: state.snap?.roadmap?.l2Hash || '',
          },
        });
        render(res.snapshot);
        showToast(`已将任务 ${rmDispatchHidden.dataset.id} 发给总控后台执行`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
    return;
  }

  const rmFill = e.target.closest('.rm-fill-dispatch-btn');
  if (rmFill?.dataset.id && state.workspace) {
    try {
      const res = await api('/api/roadmap/node/contract', {
        method: 'POST',
        body: { workspace: state.workspace, id: rmFill.dataset.id },
      });
      const node = res.node || {};
      switchTab('sessions');
      $('dispatch-form').classList.remove('hidden');
      $('dispatch-policy-hint')?.classList.remove('hidden');
      const agentapiOk = state.snap?.capabilities?.agentapiAvailable !== false;
      $('df-agentapi-note')?.classList.toggle('hidden', agentapiOk);
      syncDispatchModeUi(ctx, '');
      $('df-workstreamId').value = node.id || rmFill.dataset.id;
      $('df-workstream-text').textContent = `已关联路线图分支: ${node.id || rmFill.dataset.id} (${node.title || ''})，拉起后自动回链`;
      $('df-workstream-note').classList.remove('hidden');
      $('df-topic').value = `${node.id} ${node.title || ''}`.trim();
      if (node.recommendedModel) {
        setModelField('df-model', node.recommendedModel);
        $('df-model').dataset.userEdited = '1';
      }
      $('df-prompt').value = res.contractPrompt || '';
      showToast(`已填入独立窗口派单表单并关联 ${node.id}`);
    } catch (err) {
      showToast(err.message, true);
    }
    return;
  }

  const rmCopy = e.target.closest('.rm-copy-contract-btn');
  if (rmCopy?.dataset.id && state.workspace) {
    try {
      const res = await api('/api/roadmap/node/contract', {
        method: 'POST',
        body: { workspace: state.workspace, id: rmCopy.dataset.id },
      });
      const ok = await copyText(res.contractPrompt || '');
      showToast(ok ? `已复制 ${rmCopy.dataset.id} 任务派单提示词` : '复制失败', !ok);
    } catch (err) {
      showToast(err.message, true);
    }
    return;
  }

  const rmDone = e.target.closest('.rm-mark-done-btn');
  if (rmDone?.dataset.id && state.workspace) {
    try {
      const res = await api('/api/roadmap/node/status', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          id: rmDone.dataset.id,
          status: 'done',
          expectedL2Hash: state.snap?.roadmap?.l2Hash || '',
        },
      });
      render(res.snapshot);
      const unlocked = Array.isArray(res.newlyUnlocked) ? res.newlyUnlocked : [];
      showToast(
        unlocked.length > 0
          ? `${rmDone.dataset.id} 已完成，新解锁可并行分支: ${unlocked.map((u) => u.id).join(', ')}`
          : `${rmDone.dataset.id} 已标记完成`
      );
    } catch (err) {
      showToast(err.message, true);
    }
    return;
  }

  const rmEdit = e.target.closest('.rm-edit-node-btn');
  if (rmEdit?.dataset.id) {
    const node = (state.snap?.roadmap?.graph?.nodes || []).find((n) => n.id === rmEdit.dataset.id);
    if (node) {
      $('rnf-originalId').value = node.id;
      $('rnf-id').value = node.id;
      $('rnf-milestoneId').value = node.milestoneId || 'M1';
      $('rnf-title').value = node.title || '';
      $('rnf-epic').value = node.epic || 'Core';
      $('rnf-status').value = node.status || 'planned';
      $('rnf-isolation').value = node.isolation || 'share';
      $('rnf-collaboration').value = node.collaboration || 'swarm_channel';
      $('rnf-dependsOn').value = (node.dependsOn || []).join(', ');
      $('rnf-ownership').value = (node.ownership || []).join(', ');
      setModelField('rnf-model', node.recommendedModel || 'Orchestrator (Neon Extra High)');
      $('rnf-acceptance').value = node.acceptance || '';
      const formEl = $('rm-node-form');
      formEl.classList.remove('hidden');
      formEl.scrollIntoView?.({ block: 'nearest' });
      $('rnf-title')?.focus();
    }
    return;
  }

  const rmDel = e.target.closest('.rm-del-node-btn');
  if (rmDel?.dataset.id && state.workspace) {
    const nodeId = rmDel.dataset.id;
    await confirmInline(rmDel, '确认删除?', async () => {
      try {
        const res = await api('/api/roadmap/node/delete', {
          method: 'POST',
          body: {
            workspace: state.workspace,
            id: nodeId,
            expectedL2Hash: state.snap?.roadmap?.l2Hash || '',
          },
        });
        if ($('rnf-originalId').value === nodeId) {
          $('rm-node-form').reset();
          $('rnf-originalId').value = '';
          $('rm-node-form').classList.add('hidden');
        }
        render(res.snapshot);
        showToast(`已删除分支节点 ${nodeId}`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
    return;
  }

  const switchWsCard = e.target.closest('.switch-ws-card-btn');
  if (switchWsCard?.dataset.ws) {
    $('global-ws-drawer').classList.add('hidden');
    await refresh(switchWsCard.dataset.ws, { recordSelection: true });
    return;
  }

  const gotoWs = e.target.closest('.goto-ws-settings-btn');
  if (gotoWs) {
    switchTab('settings');
    switchSettingsScope('workspace');
    return;
  }

  const clearOv = e.target.closest('.ws-clear-ov');
  if (clearOv?.dataset.key && state.workspace) {
    const key = clearOv.dataset.key;
    try {
      const res = await api('/api/settings/workspace', {
        method: 'POST',
        body: { workspace: state.workspace, overrides: { [key]: null } },
      });
      const ovEl = $(`ws-ov-${key}`);
      if (ovEl?.classList.contains('model-select')) {
        const gVal = formatModelDisplay(res.snapshot?.settings?.global?.[key] || '-');
        setModelField(`ws-ov-${key}`, '', { inheritLabel: `继承全局 (${gVal})` });
      } else if (ovEl) {
        ovEl.value = '';
      }
      const tagEl = $(`ov-tag-${key}`);
      if (tagEl) {
        tagEl.textContent = '继承全局';
        tagEl.className = 'badge badge-muted';
      }
      invalidateDiagnosticsCache(state);
      render(res.snapshot);
      showToast('已恢复继承全局设置');
    } catch (err) {
      showToast(err.message, true);
    }
    return;
  }

  const spawnHandover = e.target.closest('.spawn-handover-btn');
  if (spawnHandover) {
    await withBusyButton(spawnHandover, () =>
      spawnHandoverController(ctx, spawnHandover.dataset.id || '')
    );
    return;
  }

  const dismissAtt = e.target.closest('.dismiss-att-btn');
  if (dismissAtt) {
    try {
      const res = await api('/api/attention/dismiss', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          kind: dismissAtt.dataset.kind || undefined,
          controllerId: dismissAtt.dataset.ctrl || undefined,
          id: dismissAtt.dataset.id || undefined,
        },
      });
      render(res.snapshot);
    } catch (err) {
      showToast(err.message, true);
    }
    return;
  }

  const enrollBtn = e.target.closest('.enroll-probe-btn');
  if (enrollBtn && state.lastProbe?.status === 'ok') {
    const p = state.lastProbe;
    const info = p.info || {};
    const leaseOff = state.snap?.settings?.effective?.exclusiveLeaseEnabled === false;
    try {
      const res = await api('/api/sessions/upsert', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          relPath: state.snap.registryRelPath,
          expectedHash: state.snap.hash,
          conversationId: p.conversationId,
          topic: info.goal || '专职会话',
          modelTool: info.lastModel || '-',
          lockStatus: leaseOff ? '无独占资源限制' : '纯离线无锁',
          status: info.lastStatus === 'DONE' ? 'DONE' : 'ACTIVE',
          paths: '-',
        },
      });
      render(res.snapshot);
      showToast(`已登记会话 ${p.conversationId.slice(0, 8)}`);
    } catch (err) {
      showToast(err.message, true);
    }
    return;
  }

  const notifyBtn = e.target.closest('.notify-ctrl-btn');
  if (notifyBtn?.dataset.id) {
    await withBusyButton(notifyBtn, async () => {
      try {
        if (state.snap?.capabilities?.agentapiAvailable === false) {
          const ok = await copyText(notifyBtn.dataset.id);
          showToast(
            ok ? '未检测到 agentapi，已复制会话 ID，请直接粘贴发送给现役总控' : '复制失败',
            !ok
          );
          return;
        }
        await sendToActiveController(notifyBtn.dataset.id);
        showToast(`已向现役总控投递 ${notifyBtn.dataset.id.slice(0, 8)}`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
    return;
  }

  const learnBtn = e.target.closest('.send-learn-btn');
  if (learnBtn?.dataset.id) {
    await withBusyButton(learnBtn, async () => {
      const learnPrompt = buildLearnRequestPrompt({ target: 'session' });
      try {
        if (state.snap?.capabilities?.agentapiAvailable === false) {
          const ok = await copyText(learnPrompt);
          showToast(
            ok
              ? '未检测到 agentapi，已复制 [CT_LEARN_REQUEST] 结构化复盘指令，请切到目标会话粘贴发送'
              : '复制失败',
            !ok
          );
          return;
        }
        await api('/_sidecar/send-message', {
          method: 'POST',
          body: {
            workspace: state.workspace,
            conversationId: learnBtn.dataset.id,
            title: '[CT学习沉淀]',
            message: learnPrompt,
          },
        });
        showToast(`已向会话 ${learnBtn.dataset.id.slice(0, 8)} 发送结构化经验复盘指令`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
    return;
  }

  const archiveBtn = e.target.closest('.archive-conv-btn');
  if (archiveBtn?.dataset.id) {
    openInlineArchiveForm(ctx, archiveBtn.dataset.id, archiveBtn.dataset.topic || '');
    return;
  }

  const jump = e.target.closest('.jump-conv-btn');
  if (jump?.dataset.id) {
    if (typeof window.sidecar?.ui?.toggleConversation === 'function') {
      window.sidecar.ui.toggleConversation(jump.dataset.id);
    } else {
      const ok = await copyText(jump.dataset.id);
      showToast(ok ? '当前环境不支持直接跳转，已复制会话 ID' : '复制失败', !ok);
    }
    return;
  }

  const copy = e.target.closest('.copy-conv-btn');
  if (copy?.dataset.id) {
    const ok = await copyText(copy.dataset.id);
    showToast(ok ? '已复制会话 ID' : '复制失败', !ok);
    return;
  }

  const qEdit = e.target.closest('.q-edit-btn');
  if (qEdit?.dataset.id) {
    const row = (state.snap?.parsed?.queue || []).find((x) => x.id === qEdit.dataset.id);
    if (row) {
      $('qf-originalId').value = row.id;
      $('qf-id').value = row.id;
      $('qf-summary').value = row.summary;
      const validQStatuses = new Set(['QUEUED', 'RUNNING', 'BLOCKED', 'DONE']);
      const normQStatus = String(row.status || 'QUEUED').trim().toUpperCase();
      $('qf-status').value = validQStatuses.has(normQStatus) ? normQStatus : 'QUEUED';
      setModelField('qf-route', row.route);
      const qForm = $('queue-form');
      qForm?.classList.remove('hidden');
      qForm?.scrollIntoView?.({ block: 'nearest' });
      $('qf-summary')?.focus();
    }
    return;
  }

  const qDel = e.target.closest('.q-del-btn');
  if (qDel?.dataset.id) {
    const taskId = qDel.dataset.id;
    await confirmInline(qDel, '确认删除?', async () => {
      try {
        const res = await api('/api/queue/delete', {
          method: 'POST',
          body: {
            workspace: state.workspace,
            relPath: state.snap.registryRelPath,
            expectedHash: state.snap.hash,
            id: taskId,
          },
        });
        if ($('qf-originalId').value === taskId) {
          $('queue-form')?.reset();
          $('qf-originalId').value = '';
          $('queue-form')?.classList.add('hidden');
        }
        render(res.snapshot);
        showToast(`已删除任务 ${taskId}`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
    return;
  }

  const copyTpl = e.target.closest('.copy-tpl');
  if (copyTpl?.dataset.tpl) {
    const ok = await copyText(state.snap?.templates?.[copyTpl.dataset.tpl] || '');
    showToast(ok ? '已复制模板到剪贴板' : '复制失败', !ok);
  }
});

window.__CT_BOOTED__ = true;
$('boot-fallback')?.classList.add('hidden');

async function bootstrapSidecar() {
  let bootstrappedWs = null;
  let hostTimedOut = false;
  if (typeof window.sidecar?.getWorkspaceUris === 'function') {
    try {
      const urisPromise = Promise.resolve(window.sidecar.getWorkspaceUris());
      const uris = await Promise.race([
        urisPromise,
        new Promise((r) =>
          setTimeout(() => {
            hostTimedOut = true;
            r(null);
          }, 1500)
        ),
      ]);
      if (Array.isArray(uris) && uris.length > 0 && uris[0]) {
        bootstrappedWs = uris[0];
      } else if (hostTimedOut) {
        urisPromise
          .then((lateUris) => {
            if (Array.isArray(lateUris) && lateUris[0] && !state.workspace) {
              refresh(lateUris[0], { recordSelection: true });
            }
          })
          .catch(() => {});
      }
    } catch {
      bootstrappedWs = null;
    }
  }

  if (typeof window.sidecar?.onWorkspaceChange === 'function') {
    window.sidecar.onWorkspaceChange((uris) => {
      const nextWs = Array.isArray(uris) && uris.length > 0 ? uris[0] || '' : '';
      if (nextWs && nextWs === state.workspace && state.snap) return;
      if (nextWs) {
        refresh(nextWs, { recordSelection: true });
      } else {
        refresh('', { unbound: true });
      }
    });
  }

  if (bootstrappedWs) {
    await refresh(bootstrappedWs, { recordSelection: true });
  } else {
    await refresh('', { unbound: true });
  }
}

bootstrapSidecar();
