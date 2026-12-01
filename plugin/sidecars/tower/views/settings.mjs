import {
  escHtml as esc,
  formatFlightEventRow,
  formatModelDisplay,
  formatWorkspaceLabel,
  getFreshDiagnosticReport,
  summarizeDiagnosticsBadge,
} from '../ui-logic.mjs';

export function invalidateDiagnosticsCache(state) {
  if (!state) return;
  state.diagSeq = (state.diagSeq || 0) + 1;
  state.diagInFlightKey = '';
  state.lastDiagReport = null;
  state.lastDiagReportWs = '';
  state.lastDiagReportSig = '';
  state.lastDiagReportAt = 0;
}

function setOvTag($, key, isWsOverride) {
  const el = $(`ov-tag-${key}`);
  if (!el) return;
  el.textContent = isWsOverride ? '工作区覆盖' : '继承全局';
  el.className = `badge ${isWsOverride ? 'badge-warn' : 'badge-muted'}`;
}

export function syncGlobalDocEditor(ctx, snap) {
  const { $, state } = ctx;
  const docName = $('global-doc-select').value;
  const docs = snap.settings?.docs || {};
  const d = docs[docName] || {};
  const hasGlobal = Boolean(d.hasGlobalOverride);
  $('global-doc-badge').textContent = hasGlobal ? '已自定义' : '默认模板';
  $('global-doc-badge').className = `badge ${hasGlobal ? 'badge-warn' : 'badge-muted'}`;
  if (!state.globalDocDirty && document.activeElement !== $('global-doc-editor')) {
    $('global-doc-editor').value =
      d.source === 'global' ? d.content || '' : d.builtinContent || d.content || '';
  }
}

export function syncWsDocEditor(ctx, snap) {
  const { $, state } = ctx;
  const docName = $('ws-doc-select').value;
  const docs = snap.settings?.docs || {};
  const d = docs[docName] || {};
  const hasWs = Boolean(d.hasWorkspaceOverride);
  $('ws-doc-badge').textContent = hasWs
    ? '本项目已自定义'
    : d.source === 'global'
      ? '沿用全局自定义'
      : '沿用默认模板';
  $('ws-doc-badge').className = `badge ${hasWs ? 'badge-warn' : 'badge-muted'}`;
  if (!state.wsDocDirty && document.activeElement !== $('ws-doc-editor')) {
    $('ws-doc-editor').value = d.content || '';
  }
}

export function renderSettings(ctx, snap) {
  const { $, state, setModelField } = ctx;
  const s = snap.settings || {};
  const p = s.plugin || {};
  const g = s.global || {};
  const w = s.workspace || {};
  const eff = s.effective || {};
  const ov = w.overrides || {};
  const hp = s.hostPermission || {};

  // Layer 1: Plugin
  if (!state.settingsDirty.plugin) {
    $('ps-livePollEnabled').checked = p.livePollEnabled !== false;
    $('ps-livePollIntervalSec').value = String(p.livePollIntervalSec ?? 4);
    $('ps-uiMotion').value = p.uiMotion || 'standard';
    $('ps-attentionBannerEnabled').checked = p.attentionBannerEnabled !== false;
    $('ps-dualRoleHookEnabled').checked = p.dualRoleHookEnabled !== false;
    $('ps-stopHookReportEnabled').checked = p.stopHookReportEnabled !== false;
    $('ps-registryWriteGuard').value = p.registryWriteGuard || 'ask';
    $('ps-maxLookupInputLength').value = String(p.maxLookupInputLength ?? 2000);
    $('ps-maxLookupCandidates').value = String(p.maxLookupCandidates ?? 6);
    $('ps-sentinelEnabled').checked = p.sentinelEnabled !== false;
    $('ps-sentinelIntervalSec').value = String(p.sentinelIntervalSec ?? 15);
    $('ps-focusCooldownSec').value = String(p.focusCooldownSec ?? 180);
    $('ps-stuckThresholdMin').value = String(p.stuckThresholdMin ?? 15);
    if ($('ps-logVerbose')) $('ps-logVerbose').checked = Boolean(p.logVerbose);
  }

  // Layer 2: Global
  const autoMap = { autonomous: '高自主模式', balanced: '均衡模式', strict: '严格请示模式' };
  const mappedLabel = autoMap[eff.effectiveAutonomy] || eff.effectiveAutonomy || '均衡模式';
  const hostDesc = hp.available
    ? `已识别当前宿主会话权限，自动跟随为「${mappedLabel}」`
    : `未读取到宿主权限配置，跟随模式下默认采用「均衡模式」`;
  $('host-perm-summary').textContent = hostDesc;
  if (!state.settingsDirty.global) {
    setModelField('gs-l0ControllerModel', g.l0ControllerModel || 'Gemini 4 Neon (XHigh)');
    setModelField('gs-l1LightModel', g.l1LightModel || 'Gemini 4 Hydrogen (XHigh)');
    setModelField('gs-l2StandardModel', g.l2StandardModel || 'Orchestrator (Neon Extra High)');
    setModelField('gs-l3DeepModel', g.l3DeepModel || 'Gemini 4 Carbon (High)');
    setModelField('gs-boostModel', g.boostModel || 'Gemini 4 Neon (XHigh)');
    setModelField('gs-l4IntegrationModel', g.l4IntegrationModel || 'Orchestrator (Neon Extra High)');
    $('gs-modelGuardPolicy').value = g.modelGuardPolicy || 'compatible';
    $('gs-customAllowedModels').value = Array.isArray(g.customAllowedModels)
      ? g.customAllowedModels.join(', ')
      : '';
    $('gs-decisionAutonomy').value = g.decisionAutonomy || 'inherit';
    $('gs-askBeforeDispatch').checked = g.askBeforeDispatch !== false;
    $('gs-notifyOnSingleTaskDone').checked = Boolean(g.notifyOnSingleTaskDone);
    $('gs-controllerCompactionThreshold').value = String(g.controllerCompactionThreshold ?? 5);
    $('gs-workerCompactionThreshold').value = String(g.workerCompactionThreshold ?? 2);
    $('gs-dispatchSurfacePolicy').value = g.dispatchSurfacePolicy || 'hidden_first';
    $('gs-autoLearnMode').value = g.autoLearnMode || 'smart_proposal';
  }
  syncGlobalDocEditor(ctx, snap);

  // Layer 3: Workspace
  const hasWs = Boolean(snap.workspace);
  $('ws-settings-empty').classList.toggle('hidden', hasWs);
  $('ws-settings-body').classList.toggle('hidden', !hasWs);
  if (hasWs) {
    $('ws-settings-badge').textContent = formatWorkspaceLabel(snap.workspace).name;
    if (!state.settingsDirty.workspace) {
      $('ws-exclusiveLeaseEnabled').checked = w.exclusiveLeaseEnabled !== false;
      $('ws-registryMode').value = w.registryMode || 'workspace_auto';
      $('ws-customRegistryRelPath').value = w.customRegistryRelPath || '';
      $('ws-custom-rel-wrap').classList.toggle('hidden', $('ws-registryMode').value !== 'workspace_custom');

      ['l0ControllerModel', 'l2StandardModel', 'l3DeepModel', 'boostModel'].forEach((k) => {
        const hasOv = Object.prototype.hasOwnProperty.call(ov, k);
        setModelField(`ws-ov-${k}`, hasOv ? ov[k] : '', {
          inheritLabel: `继承全局 (${formatModelDisplay(g[k] || '-')})`,
        });
        setOvTag($, k, hasOv);
      });

      const hasAutoOv = Object.prototype.hasOwnProperty.call(ov, 'decisionAutonomy');
      $('ws-ov-decisionAutonomy').value = hasAutoOv ? ov.decisionAutonomy : '';
      setOvTag($, 'decisionAutonomy', hasAutoOv);

      const hasAskOv = Object.prototype.hasOwnProperty.call(ov, 'askBeforeDispatch');
      $('ws-ov-askBeforeDispatch').value = hasAskOv ? String(ov.askBeforeDispatch) : '';
      setOvTag($, 'askBeforeDispatch', hasAskOv);

      const hasNotifyOv = Object.prototype.hasOwnProperty.call(ov, 'notifyOnSingleTaskDone');
      $('ws-ov-notifyOnSingleTaskDone').value = hasNotifyOv ? String(ov.notifyOnSingleTaskDone) : '';
      setOvTag($, 'notifyOnSingleTaskDone', hasNotifyOv);

      const hasThreshOv = Object.prototype.hasOwnProperty.call(ov, 'controllerCompactionThreshold');
      $('ws-ov-controllerCompactionThreshold').value = hasThreshOv
        ? String(ov.controllerCompactionThreshold)
        : '';
      $('ws-ov-controllerCompactionThreshold').placeholder = `继承全局 (${g.controllerCompactionThreshold ?? 5})`;
      setOvTag($, 'controllerCompactionThreshold', hasThreshOv);

      const hasLearnOv = Object.prototype.hasOwnProperty.call(ov, 'autoLearnMode');
      $('ws-ov-autoLearnMode').value = hasLearnOv ? ov.autoLearnMode : '';
      setOvTag($, 'autoLearnMode', hasLearnOv);
    }

    syncWsDocEditor(ctx, snap);
  }
}

export function renderDiagnostics(ctx, payload) {
  const { $, setHtmlIfChanged } = ctx;
  const summary = payload?.summary || null;
  const events = Array.isArray(payload?.events) ? payload.events : [];
  const badge = summarizeDiagnosticsBadge(summary);
  const badgeEl = $('diag-health-badge');
  badgeEl.textContent = badge.text;
  badgeEl.className = `badge ${badge.badgeClass}`;

  if (summary) {
    $('diag-stats').textContent =
      `近 ${summary.windowHours || 24} 小时: 共 ${summary.total || 0} 条 | ` +
      `耗时偏高 ${summary.slowCount || 0} | 拦截越权改台账 ${summary.guardBlockedCount || 0} | ` +
      `免打扰暂缓 ${summary.wakeSkippedCount || 0}`;
  }

  const listEl = $('diag-events-list');
  if (events.length === 0) {
    setHtmlIfChanged(listEl, '<p class="empty-inline">暂无符合筛选条件的运行日志。</p>');
    return;
  }
  setHtmlIfChanged(
    listEl,
    events
      .map((ev) => {
        const row = formatFlightEventRow(ev);
        const detailHtml = row.detailText
          ? `<details class="diag-detail"><summary>查看详细参数 (${esc(row.eventCode)})</summary><pre>${esc(row.detailText)}</pre></details>`
          : '';
        return `
          <div class="diag-row">
            <div class="diag-head">
              <span class="diag-title">${esc(row.timeLabel)} | ${esc(row.title)}</span>
              <span class="badge ${row.levelClass}">${esc(row.levelText || row.level)}</span>
            </div>
            ${row.message ? `<div class="diag-msg">${esc(row.message)}</div>` : ''}
            ${detailHtml}
          </div>
        `;
      })
      .join('')
  );
}

export async function loadDiagnostics(ctx, { silent = false } = {}) {
  const { $, state, api, showToast } = ctx;
  const reqWs = state.workspace || '';
  const reqSig = state.snap?.stateSig || '';
  const level = $('diag-level-filter')?.value || '';
  const source = $('diag-source-filter')?.value || '';
  const inFlightKey = `${reqWs}::${reqSig}::${level}::${source}`;
  if (silent && state.diagInFlightKey === inFlightKey) {
    return;
  }
  const seq = ++state.diagSeq;
  state.diagInFlightKey = inFlightKey;
  if (!silent) {
    state.lastDiagReport = null;
    state.lastDiagReportWs = '';
    state.lastDiagReportSig = '';
    state.lastDiagReportAt = 0;
  }
  try {
    const sp = new URLSearchParams({ limit: '60' });
    if (level) sp.set('level', level);
    if (source) sp.set('source', source);
    const reportSp = new URLSearchParams();
    if (reqWs) reportSp.set('workspace', reqWs);
    else reportSp.set('unbound', '1');
    const [data, report] = await Promise.all([
      api(`/api/diagnostics?${sp.toString()}`),
      api(`/api/diagnostics/report?${reportSp.toString()}`).catch(() => null),
    ]);
    if (seq !== state.diagSeq || (state.workspace || '') !== reqWs) return;
    state.diagLoaded = true;
    const sameSig = (state.snap?.stateSig || '') === reqSig;
    if (sameSig && report?.ok && typeof report.markdown === 'string' && report.markdown.trim()) {
      state.lastDiagReport = report;
      state.lastDiagReportWs = reqWs;
      state.lastDiagReportSig = reqSig;
      state.lastDiagReportAt = Date.now();
    } else {
      state.lastDiagReport = null;
      state.lastDiagReportWs = '';
      state.lastDiagReportSig = '';
      state.lastDiagReportAt = 0;
    }
    renderDiagnostics(ctx, data);
  } catch (err) {
    if (seq === state.diagSeq) {
      state.lastDiagReport = null;
      state.lastDiagReportWs = '';
      state.lastDiagReportSig = '';
      state.lastDiagReportAt = 0;
      if (!silent) showToast(err.message, true);
    }
  } finally {
    if (seq === state.diagSeq && state.diagInFlightKey === inFlightKey) {
      state.diagInFlightKey = '';
    }
  }
}

export function bindSettingsEvents(ctx) {
  const { $, state, api, render, showToast, confirmInline, copyText, getModelField } = ctx;

  $('plugin-settings-form').addEventListener('input', () => {
    state.settingsDirty.plugin = true;
  });
  $('plugin-settings-form').addEventListener('change', () => {
    state.settingsDirty.plugin = true;
  });
  $('global-settings-form').addEventListener('input', () => {
    state.settingsDirty.global = true;
  });
  $('global-settings-form').addEventListener('change', () => {
    state.settingsDirty.global = true;
  });
  $('ws-settings-form').addEventListener('input', () => {
    state.settingsDirty.workspace = true;
  });
  $('ws-settings-form').addEventListener('change', () => {
    state.settingsDirty.workspace = true;
  });
  $('global-doc-editor').addEventListener('input', () => {
    state.globalDocDirty = true;
  });
  $('ws-doc-editor').addEventListener('input', () => {
    state.wsDocDirty = true;
  });

  $('plugin-settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/settings/plugin', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          livePollEnabled: $('ps-livePollEnabled').checked,
          livePollIntervalSec: Number($('ps-livePollIntervalSec').value),
          uiMotion: $('ps-uiMotion').value,
          attentionBannerEnabled: $('ps-attentionBannerEnabled').checked,
          dualRoleHookEnabled: $('ps-dualRoleHookEnabled').checked,
          stopHookReportEnabled: $('ps-stopHookReportEnabled').checked,
          registryWriteGuard: $('ps-registryWriteGuard').value,
          maxLookupInputLength: Number($('ps-maxLookupInputLength').value),
          maxLookupCandidates: Number($('ps-maxLookupCandidates').value),
          sentinelEnabled: $('ps-sentinelEnabled').checked,
          sentinelIntervalSec: Number($('ps-sentinelIntervalSec').value),
          focusCooldownSec: Number($('ps-focusCooldownSec').value),
          stuckThresholdMin: Number($('ps-stuckThresholdMin').value),
          logVerbose: Boolean($('ps-logVerbose')?.checked),
        },
      });
      state.settingsDirty.plugin = false;
      invalidateDiagnosticsCache(state);
      render(res.snapshot);
      loadDiagnostics(ctx, { silent: true });
      showToast('已保存插件设置');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('ps-reset-btn').addEventListener('click', () => {
    confirmInline($('ps-reset-btn'), '确认重置?', async () => {
      try {
        const res = await api('/api/settings/plugin', {
          method: 'POST',
          body: { workspace: state.workspace, action: 'reset' },
        });
        state.settingsDirty.plugin = false;
        invalidateDiagnosticsCache(state);
        render(res.snapshot);
        loadDiagnostics(ctx, { silent: true });
        showToast('已恢复插件默认设置');
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  $('clear-cache-btn').addEventListener('click', async () => {
    try {
      const res = await api('/api/cache/clear', {
        method: 'POST',
        body: { workspace: state.workspace },
      });
      invalidateDiagnosticsCache(state);
      render(res.snapshot);
      loadDiagnostics(ctx, { silent: true });
      showToast('已清理运行缓存');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('diag-level-filter').addEventListener('change', () => loadDiagnostics(ctx));
  $('diag-source-filter')?.addEventListener('change', () => loadDiagnostics(ctx));
  $('diag-refresh-btn').addEventListener('click', () => loadDiagnostics(ctx));
  $('diag-copy-report-btn')?.addEventListener('click', async () => {
    const curWs = state.workspace || '';
    const curSig = state.snap?.stateSig || '';
    const freshCached = getFreshDiagnosticReport(state, { workspace: curWs, stateSig: curSig });
    if (freshCached?.markdown) {
      // Keep execCommand('copy') synchronous on the click gesture stack for restricted WebViews.
      const ok = await copyText(freshCached.markdown);
      showToast(ok ? '已复制脱敏反馈诊断包，可直接粘贴反馈' : '复制失败', !ok);
      loadDiagnostics(ctx, { silent: true });
      return;
    }
    const reqSeq = state.diagSeq;
    try {
      const sp = new URLSearchParams();
      if (curWs) sp.set('workspace', curWs);
      else sp.set('unbound', '1');
      const rep = await api(`/api/diagnostics/report?${sp.toString()}`);
      if ((state.workspace || '') !== curWs) {
        showToast('工作区已切换，请重新点击复制当前项目诊断包', true);
        return;
      }
      const md =
        rep?.ok && typeof rep.markdown === 'string' && rep.markdown.trim() ? rep.markdown : '';
      if (!md) {
        showToast('获取最新诊断包失败，请重试', true);
        return;
      }
      const stillFresh = reqSeq === state.diagSeq && (state.snap?.stateSig || '') === curSig;
      if (stillFresh) {
        state.lastDiagReport = rep;
        state.lastDiagReportWs = curWs;
        state.lastDiagReportSig = curSig;
        state.lastDiagReportAt = Date.now();
      }
      const ok = await copyText(md);
      showToast(
        ok
          ? '已复制脱敏反馈诊断包，可直接粘贴反馈'
          : stillFresh
            ? '已拉取最新诊断包，因当前面板权限限制未能自动写入剪贴板，请再次点击立即复制'
            : '诊断状态已更新，请再次点击获取并复制最新诊断包',
        !ok
      );
    } catch (err) {
      showToast(err.message, true);
    }
  });
  $('diag-export-btn')?.addEventListener('click', async () => {
    try {
      const curWs = state.workspace || '';
      const curSig = state.snap?.stateSig || '';
      const reqSeq = state.diagSeq;
      const sp = new URLSearchParams();
      if (curWs) sp.set('workspace', curWs);
      else sp.set('unbound', '1');
      let rep = null;
      try {
        rep = await api(`/api/diagnostics/report?${sp.toString()}`);
        if ((state.workspace || '') !== curWs) {
          showToast('工作区已切换，请重新导出当前项目诊断日志', true);
          return;
        }
        if (
          reqSeq === state.diagSeq &&
          (state.snap?.stateSig || '') === curSig &&
          rep?.ok &&
          typeof rep.markdown === 'string' &&
          rep.markdown.trim()
        ) {
          state.lastDiagReport = rep;
          state.lastDiagReportWs = curWs;
          state.lastDiagReportSig = curSig;
          state.lastDiagReportAt = Date.now();
        }
      } catch (fetchErr) {
        const freshCached = getFreshDiagnosticReport(state, { workspace: curWs, stateSig: curSig });
        if (freshCached) {
          rep = freshCached;
        } else {
          throw fetchErr;
        }
      }
      const blob = new Blob([JSON.stringify(rep, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `control-tower-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('已导出脱敏诊断日志文件');
    } catch (err) {
      showToast(err.message, true);
    }
  });
  $('diag-clear-btn').addEventListener('click', () => {
    confirmInline($('diag-clear-btn'), '确认清空?', async () => {
      try {
        const data = await api('/api/diagnostics/clear', { method: 'POST', body: {} });
        invalidateDiagnosticsCache(state);
        renderDiagnostics(ctx, data);
        loadDiagnostics(ctx, { silent: true });
        showToast('已清空运行诊断日志');
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  $('global-settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const customRaw = $('gs-customAllowedModels').value
        .split(/[,;，；、\n]/)
        .map((x) => x.trim())
        .filter(Boolean);
      const res = await api('/api/settings/global', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          l0ControllerModel: getModelField('gs-l0ControllerModel'),
          l1LightModel: getModelField('gs-l1LightModel'),
          l2StandardModel: getModelField('gs-l2StandardModel'),
          l3DeepModel: getModelField('gs-l3DeepModel'),
          boostModel: getModelField('gs-boostModel'),
          l4IntegrationModel: getModelField('gs-l4IntegrationModel'),
          modelGuardPolicy: $('gs-modelGuardPolicy').value,
          customAllowedModels: customRaw,
          decisionAutonomy: $('gs-decisionAutonomy').value,
          askBeforeDispatch: $('gs-askBeforeDispatch').checked,
          notifyOnSingleTaskDone: $('gs-notifyOnSingleTaskDone').checked,
          controllerCompactionThreshold: Number($('gs-controllerCompactionThreshold').value),
          workerCompactionThreshold: Number($('gs-workerCompactionThreshold').value),
          dispatchSurfacePolicy: $('gs-dispatchSurfacePolicy').value,
          autoLearnMode: $('gs-autoLearnMode').value,
        },
      });
      state.settingsDirty.global = false;
      invalidateDiagnosticsCache(state);
      render(res.snapshot);
      showToast('已保存全局设置');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('gs-reset-btn').addEventListener('click', () => {
    confirmInline($('gs-reset-btn'), '确认重置?', async () => {
      try {
        const res = await api('/api/settings/global', {
          method: 'POST',
          body: { workspace: state.workspace, action: 'reset' },
        });
        state.settingsDirty.global = false;
        invalidateDiagnosticsCache(state);
        render(res.snapshot);
        showToast('已重置全局设置为内置默认');
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  $('global-doc-select').addEventListener('change', () => {
    state.globalDocDirty = false;
    if (state.snap) {
      $('global-doc-editor').blur();
      syncGlobalDocEditor(ctx, state.snap);
    }
  });

  $('global-doc-load-builtin-btn').addEventListener('click', () => {
    const docName = $('global-doc-select').value;
    const d = state.snap?.settings?.docs?.[docName];
    if (d) {
      $('global-doc-editor').value = d.builtinContent || d.content || '';
      state.globalDocDirty = true;
    }
  });

  $('global-doc-save-btn').addEventListener('click', async () => {
    try {
      const res = await api('/api/settings/override', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          scope: 'global',
          docName: $('global-doc-select').value,
          content: $('global-doc-editor').value,
        },
      });
      state.globalDocDirty = false;
      invalidateDiagnosticsCache(state);
      render(res.snapshot);
      showToast('已保存全局文档覆盖');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('global-doc-reset-btn').addEventListener('click', () => {
    confirmInline($('global-doc-reset-btn'), '确认清除?', async () => {
      try {
        const res = await api('/api/settings/override', {
          method: 'POST',
          body: {
            workspace: state.workspace,
            scope: 'global',
            docName: $('global-doc-select').value,
            action: 'reset',
          },
        });
        state.globalDocDirty = false;
        invalidateDiagnosticsCache(state);
        render(res.snapshot);
        showToast('已清除全局文档覆盖');
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  $('ws-registryMode').addEventListener('change', () => {
    $('ws-custom-rel-wrap').classList.toggle('hidden', $('ws-registryMode').value !== 'workspace_custom');
  });

  $('ws-settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.workspace) return;
    const overrides = {};
    ['l0ControllerModel', 'l2StandardModel', 'l3DeepModel', 'boostModel'].forEach((k) => {
      const v = getModelField(`ws-ov-${k}`);
      overrides[k] = v || null;
    });
    overrides.decisionAutonomy = $('ws-ov-decisionAutonomy').value || null;
    const askVal = $('ws-ov-askBeforeDispatch').value;
    overrides.askBeforeDispatch = askVal === '' ? null : askVal === 'true';
    const notifyVal = $('ws-ov-notifyOnSingleTaskDone').value;
    overrides.notifyOnSingleTaskDone = notifyVal === '' ? null : notifyVal === 'true';
    const threshVal = $('ws-ov-controllerCompactionThreshold').value.trim();
    overrides.controllerCompactionThreshold = threshVal ? Number(threshVal) : null;
    overrides.autoLearnMode = $('ws-ov-autoLearnMode').value || null;

    try {
      const res = await api('/api/settings/workspace', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          exclusiveLeaseEnabled: $('ws-exclusiveLeaseEnabled').checked,
          registryMode: $('ws-registryMode').value,
          customRegistryRelPath: $('ws-customRegistryRelPath').value.trim(),
          overrides,
        },
      });
      state.settingsDirty.workspace = false;
      invalidateDiagnosticsCache(state);
      render(res.snapshot);
      showToast('已保存当前工作区设置');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('ws-reset-btn').addEventListener('click', () => {
    if (!state.workspace) return;
    confirmInline($('ws-reset-btn'), '确认重置?', async () => {
      try {
        const res = await api('/api/settings/workspace', {
          method: 'POST',
          body: { workspace: state.workspace, action: 'reset' },
        });
        state.settingsDirty.workspace = false;
        invalidateDiagnosticsCache(state);
        render(res.snapshot);
        showToast('已重置当前工作区全部设置');
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  $('ws-doc-select').addEventListener('change', () => {
    state.wsDocDirty = false;
    if (state.snap) {
      $('ws-doc-editor').blur();
      syncWsDocEditor(ctx, state.snap);
    }
  });

  $('ws-doc-load-effective-btn').addEventListener('click', () => {
    const docName = $('ws-doc-select').value;
    const d = state.snap?.settings?.docs?.[docName];
    if (d) {
      $('ws-doc-editor').value = d.content || '';
      state.wsDocDirty = true;
    }
  });

  $('ws-doc-save-btn').addEventListener('click', async () => {
    if (!state.workspace) return;
    try {
      const res = await api('/api/settings/override', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          scope: 'workspace',
          docName: $('ws-doc-select').value,
          content: $('ws-doc-editor').value,
        },
      });
      state.wsDocDirty = false;
      invalidateDiagnosticsCache(state);
      render(res.snapshot);
      showToast('已保存工作区文档覆盖');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('ws-doc-reset-btn').addEventListener('click', () => {
    if (!state.workspace) return;
    confirmInline($('ws-doc-reset-btn'), '确认清除?', async () => {
      try {
        const res = await api('/api/settings/override', {
          method: 'POST',
          body: {
            workspace: state.workspace,
            scope: 'workspace',
            docName: $('ws-doc-select').value,
            action: 'reset',
          },
        });
        state.wsDocDirty = false;
        invalidateDiagnosticsCache(state);
        render(res.snapshot);
        showToast('已清除工作区文档覆盖');
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}
