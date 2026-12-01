import {
  buildLearnRequestPrompt,
  buildPrefilledHandoverText,
  computeControllerHealth,
  computeOverviewRestraint,
  escHtml as esc,
  formatBoostStatusBadge,
  formatFocusGateBadge,
  formatGlobalWorkspacesBadge,
  formatInboxPriorityClass,
  formatModelDisplay,
  formatWorkspaceLabel,
  isLeaseIdle,
} from '../ui-logic.mjs';

export function renderGlobalWorkspacesDrawer(ctx, snap, { forceList = false } = {}) {
  const { $, setHtmlIfChanged } = ctx;
  const mw = snap?.multiWorkspace || { workspaceCount: 0, totalP0: 0, totalP1: 0, workspaces: [] };
  const badgeInfo = formatGlobalWorkspacesBadge(mw);
  const badgeEl = $('global-ws-badge');
  if (badgeEl) {
    badgeEl.textContent = badgeInfo.text;
    badgeEl.className = `badge ${badgeInfo.badgeClass}`;
  }

  const drawerEl = $('global-ws-drawer');
  if (!forceList && drawerEl?.classList.contains('hidden')) return;

  const box = $('global-ws-list');
  if (!box) return;
  const list = Array.isArray(mw.workspaces) ? mw.workspaces : [];
  if (list.length === 0) {
    setHtmlIfChanged(box, '<p class="empty-inline">暂无已记录的工作区。</p>');
    return;
  }
  const html = list
    .map((w) => {
      const uc = w.unreadCounts || { P0: 0, P1: 0, P2: 0, total: 0 };
      const inboxCls =
        uc.P0 > 0 ? 'badge-danger' : uc.P1 > 0 ? 'badge-warn' : 'badge-muted';
      const leaseCls = w.registryExists ? (w.leaseIdle ? 'badge-ok' : 'badge-warn') : 'badge-muted';
      const ctrlText = w.controllerId ? w.controllerId.slice(0, 8) : '未登记';
      const rmText = w.roadmapExists ? `${w.roadmapDone}/${w.roadmapTotal} (就绪 ${w.roadmapReady})` : '未建';
      return `
        <div class="item-box">
          <div class="card-head">
            <strong>${esc(w.shortName)}${w.isCurrent ? ' (当前)' : ''}</strong>
            <div class="actions">
              <span class="badge ${leaseCls}">${esc(w.leaseIdle ? '锁空闲' : '占用中')}</span>
              <span class="badge ${inboxCls}">紧急:${esc(uc.P0)} 待办:${esc(uc.P1)}</span>
            </div>
          </div>
          <div class="item-meta">总控: ${esc(ctrlText)} | 子任务: ${esc(w.activeSessionCount)} | 路线图: ${esc(rmText)}</div>
          <div class="actions">
            ${
              !w.isCurrent
                ? `<button type="button" class="btn btn-primary btn-sm switch-ws-card-btn" data-ws="${esc(w.workspace)}">切换到此项目</button>`
                : ''
            }
            ${
              w.controllerId
                ? `<button type="button" class="btn btn-ghost btn-sm jump-conv-btn" data-id="${esc(w.controllerId)}">打开总控</button>`
                : ''
            }
          </div>
        </div>
      `;
    })
    .join('');
  setHtmlIfChanged(box, html);
}

export function renderAttentionBanner(ctx, snap) {
  const { $, setHtmlIfChanged } = ctx;
  const enabled = snap?.settings?.plugin?.attentionBannerEnabled !== false;
  const items = Array.isArray(snap?.attention?.items) ? snap.attention.items : [];
  const banner = $('attention-banner');
  const listEl = $('attention-list');
  if (!enabled || items.length === 0) {
    banner.classList.add('hidden');
    setHtmlIfChanged(listEl, '');
    return;
  }
  banner.classList.remove('hidden');
  setHtmlIfChanged(
    listEl,
    items
      .map((item) => {
        const isHandover = item.kind === 'handover';
        const ctrlId = item.controllerId || snap?.parsed?.controller?.currentControllerId || '';
        const actionBtns = isHandover
          ? `
          <button class="btn btn-primary btn-sm spawn-handover-btn" data-id="${esc(ctrlId)}">新开接班会话</button>
          <button class="btn btn-ghost btn-sm jump-conv-btn" data-id="${esc(ctrlId)}">打开总控</button>
          <button class="btn btn-ghost btn-sm dismiss-att-btn" data-kind="handover" data-id="${esc(item.id)}" data-ctrl="${esc(ctrlId)}">忽略提醒</button>
        `
          : `
          <button class="btn btn-primary btn-sm jump-conv-btn" data-id="${esc(ctrlId)}">去总控处理</button>
          <button class="btn btn-ghost btn-sm dismiss-att-btn" data-id="${esc(item.id)}">标为已读</button>
        `;
        return `
        <div class="attention-item">
          <span>${esc(item.summary || item.title || item.kind)}</span>
          <div class="actions">${actionBtns}</div>
        </div>
      `;
      })
      .join('')
  );
}

const AUTONOMY_LABELS = {
  autonomous: '高自主',
  balanced: '均衡',
  strict: '严格请示',
};

function fillLeaseFormFromSlot($, slot) {
  if (!slot) return;
  $('lf-lockStatus').value = slot.lockStatus || '';
  $('lf-holder').value = slot.holder || '-';
  $('lf-resource').value = slot.resource || '-';
  $('lf-since').value = slot.since || '-';
  $('lf-scope').value = slot.scope || '-';
  $('lf-releaseCriteria').value = slot.releaseCriteria || '-';
}

export function renderOverview(ctx, snap) {
  const { $, setModelField, setHtmlIfChanged } = ctx;
  const eff = snap.settings?.effective || {};
  const leaseEnabled = eff.exclusiveLeaseEnabled !== false;
  const lease = snap.parsed?.lease || {};
  const leases = Array.isArray(snap.parsed?.leases) ? snap.parsed.leases : [];
  const statusText = leaseEnabled ? lease.lockStatus || '-' : '未启用独占锁';
  const inbox = snap.inbox || {
    focus: { mode: 'idle' },
    unreadCounts: { P0: 0, P1: 0, P2: 0, total: 0 },
    items: [],
  };
  const uc = inbox.unreadCounts || { P0: 0, P1: 0, P2: 0, total: 0 };
  const restraint = computeOverviewRestraint({
    leaseEnabled,
    lockStatus: statusText,
    unreadTotal: uc.total || 0,
  });

  const pill = $('lease-status-pill');
  const isIdle = isLeaseIdle(statusText, leaseEnabled);
  pill.textContent = !leaseEnabled ? '未启用' : isIdle ? '空闲' : statusText;
  pill.className = `badge ${isIdle ? 'badge-ok' : 'badge-warn'}`;

  $('release-lease-btn')?.classList.toggle('hidden', !restraint.showReleaseLeaseBtn);
  $('lease-disabled-note').classList.toggle('hidden', leaseEnabled);
  $('lease-active-wrap').classList.toggle('hidden', !leaseEnabled);

  if (leaseEnabled) {
    const isMultiSlot = leases.length > 1;
    $('lease-idle-summary')?.classList.toggle('hidden', restraint.showFullLeaseGrid || isMultiSlot);
    $('lease-slots-list')?.classList.toggle('hidden', !isMultiSlot);
    $('lease-view')?.classList.toggle('hidden', !restraint.showFullLeaseGrid || isMultiSlot);

    if (isMultiSlot) {
      setHtmlIfChanged(
        $('lease-slots-list'),
        leases
          .map((s, idx) => {
            const slotIdle = isLeaseIdle(s.lockStatus, true);
            const title = s.title || s.resource || `锁槽位 ${idx + 1}`;
            return `
              <div class="item-box">
                <div class="card-head">
                  <strong>${esc(title)}</strong>
                  <div class="actions">
                    <span class="badge ${slotIdle ? 'badge-ok' : 'badge-warn'}">${esc(slotIdle ? '空闲' : s.lockStatus || '占用中')}</span>
                    ${!slotIdle ? `<button type="button" class="btn btn-warn btn-xs release-slot-btn" data-slot="${idx}">释放</button>` : ''}
                  </div>
                </div>
                ${!slotIdle ? `<div class="item-meta">占用会话: ${esc(s.holder || '-')} | 起始: ${esc(s.since || '-')}</div>` : ''}
              </div>
            `;
          })
          .join('')
      );
    } else {
      setHtmlIfChanged(
        $('lease-view'),
        [
          ['占用状态', lease.lockStatus || '-'],
          ['占用会话', lease.holder || '-'],
          ['设备 / 环境', lease.resource || '-'],
          ['开始时间', lease.since || '-'],
          ['注意事项', lease.scope || '-'],
          ['释放要求', lease.releaseCriteria || '-'],
        ]
          .map(([k, v]) => `<div class="kv-k">${esc(k)}</div><div class="kv-v">${esc(v)}</div>`)
          .join('')
      );
    }

    const slotWrap = $('lf-slot-wrap');
    const slotSel = $('lf-slotIndex');
    if (slotWrap && slotSel) {
      slotWrap.classList.toggle('hidden', !isMultiSlot);
      if (isMultiSlot) {
        const prevIdx = Number(slotSel.value || 0);
        slotSel.innerHTML = leases
          .map(
            (s, idx) =>
              `<option value="${idx}">${esc(s.title || s.resource || `槽位 ${idx + 1}`)}</option>`
          )
          .join('');
        slotSel.value = String(prevIdx >= 0 && prevIdx < leases.length ? prevIdx : 0);
      } else {
        slotSel.innerHTML = '';
      }
    }

    if ($('lease-form').classList.contains('hidden')) {
      fillLeaseFormFromSlot($, isMultiSlot ? leases[0] : lease);
    }
  }

  const ctrl = snap.parsed?.controller || {};
  const tel = ctrl.telemetry || {};
  const health = computeControllerHealth({
    compactions: Number(tel.compactions || 0),
    threshold: Number(eff.controllerCompactionThreshold || 5),
    ignored: Boolean(snap?.attention?.handoverIgnored),
  });
  const compBadge = $('ctrl-comp-badge');
  compBadge.textContent = health.badgeText;
  compBadge.className = `badge ${health.badgeClass}`;
  $('ctrl-alert').classList.toggle('hidden', !health.showAlert);
  $('ctrl-alert-text').textContent = health.alertText;

  const autoBadge = $('ctrl-autonomy-badge');
  const autoKey = eff.effectiveAutonomy || 'balanced';
  autoBadge.textContent = `自动拍板: ${AUTONOMY_LABELS[autoKey] || autoKey}`;

  const cleanCtrlModel = String(ctrl.defaultModel || eff.l0ControllerModel || '-')
    .replace(/^`+|`+$/g, '')
    .trim();
  const stepStr = tel.exists ? `${tel.maxStepIndex || tel.lineCount} 步` : '未读取到会话记录';
  const ctrlStatusUpper = String(ctrl.currentControllerStatus || '').toUpperCase();
  const statusDotCls =
    ctrlStatusUpper === 'ONLINE' ? 'online' : ctrlStatusUpper === 'HANDOVER' ? 'warn' : '';
  const statusLabel =
    ctrlStatusUpper === 'ONLINE'
      ? '在线'
      : ctrlStatusUpper === 'STANDBY'
        ? '待命'
        : ctrlStatusUpper === 'HANDOVER'
          ? '交接中'
          : ctrl.currentControllerStatus || '-';
  const ctrlBoostBadge = formatBoostStatusBadge({
    boostActivated: Boolean(ctrl.boostActivated ?? tel.boostActivated),
    boostIntended: Boolean(ctrl.boostIntended ?? tel.boostIntended),
  });
  const boostBadgeHtml = ctrlBoostBadge
    ? ` <span class="badge ${ctrlBoostBadge.badgeClass}" title="${esc(ctrlBoostBadge.hint || '当前总控已点亮 /boost 芯片')}">${esc(ctrlBoostBadge.badgeText)}</span>`
    : '';
  const statusHtml = `<span class="status-dot-inline ${statusDotCls}"></span>${esc(statusLabel)}${tel.lastModel ? ` | ${esc(tel.lastModel)}` : ''}${boostBadgeHtml}`;
  setHtmlIfChanged(
    $('ctrl-view'),
    [
      ['会话 ID', esc(ctrl.currentControllerId || '尚未设置')],
      ['使用模型', esc(formatModelDisplay(cleanCtrlModel))],
      ['当前状态', statusHtml],
      ['运行进度', esc(`${stepStr}${tel.lastUpdatedAt ? ` | ${tel.lastUpdatedAt}` : ''}`)],
    ]
      .map(([k, vHtml]) => `<div class="kv-k">${esc(k)}</div><div class="kv-v">${vHtml}</div>`)
      .join('')
  );

  if ($('ctrl-form').classList.contains('hidden')) {
    $('cf-controllerId').value = ctrl.currentControllerId || window.sidecar?.conversationId || '';
    const validCtrlSt = new Set(['ONLINE', 'STANDBY', 'HANDOVER']);
    const normCtrlSt = String(ctrl.currentControllerStatus || 'ONLINE').trim().toUpperCase();
    $('cf-status').value = validCtrlSt.has(normCtrlSt) ? normCtrlSt : 'ONLINE';
    setModelField(
      'cf-defaultModel',
      cleanCtrlModel && cleanCtrlModel !== '-' ? cleanCtrlModel : 'Gemini 4 Neon (XHigh)'
    );
  }

  // Zero-token Sentinel & Priority Inbox
  const focusBadge = formatFocusGateBadge(inbox.focus);
  const fbEl = $('inbox-focus-badge');
  fbEl.textContent = focusBadge.text;
  fbEl.className = `badge ${focusBadge.badgeClass}`;

  const totalUnread = Number(uc.total || 0);
  $('inbox-counts-badge').textContent =
    totalUnread > 0
      ? `未读 ${totalUnread} (P0:${uc.P0 || 0} P1:${uc.P1 || 0} P2:${uc.P2 || 0})`
      : '未读 0';
  $('inbox-counts-badge').className = `badge ${
    (uc.P0 || 0) > 0 ? 'badge-danger' : (uc.P1 || 0) > 0 ? 'badge-warn' : 'badge-muted'
  }`;

  const deliverAllBtn = $('inbox-deliver-all-btn');
  if (deliverAllBtn) {
    deliverAllBtn.disabled = !restraint.canDeliverInbox;
    deliverAllBtn.classList.toggle('btn-primary', restraint.canDeliverInbox);
    deliverAllBtn.classList.toggle('btn-ghost', !restraint.canDeliverInbox);
  }
  $('inbox-ack-all-btn')?.classList.toggle('hidden', !restraint.canAckAllInbox);

  const inboxList = $('inbox-list');
  const items = Array.isArray(inbox.items) ? inbox.items.slice(0, 12) : [];
  if (items.length === 0) {
    setHtmlIfChanged(inboxList, '<p class="empty-inline">后台运行正常，暂无异常报错或待处理提醒。</p>');
  } else {
    setHtmlIfChanged(
      inboxList,
      items
        .map((it) => {
          const pCls = formatInboxPriorityClass(it.priority);
          const pLabel = it.priority === 'P0' ? '紧急' : it.priority === 'P1' ? '重要' : '提醒';
          return `
            <div class="item-box ${it.acked ? 'inbox-row-acked' : ''}">
              <div class="card-head">
                <strong>${esc(it.title || it.kind)}</strong>
                <span class="badge ${pCls}">${esc(pLabel)}${it.acked ? ' 已读' : ''}</span>
              </div>
              <div class="item-meta">${esc(it.summary || '-')}</div>
              ${
                !it.acked
                  ? `<div class="actions">
                      <button class="btn btn-ghost btn-xs inbox-deliver-btn" data-id="${esc(it.id)}">发给总控</button>
                      <button class="btn btn-ghost btn-xs inbox-ack-btn" data-id="${esc(it.id)}">标为已读</button>
                      ${it.convId ? `<button class="btn btn-ghost btn-xs jump-conv-btn" data-id="${esc(it.convId)}">查看会话</button>` : ''}
                    </div>`
                  : ''
              }
            </div>
          `;
        })
        .join('')
    );
  }
}

export async function spawnHandoverController(ctx, oldCtrlId) {
  const { state, api, showToast, copyText } = ctx;
  const eff = state.snap?.settings?.effective || {};
  const model = eff.l0ControllerModel || 'Gemini 4 Neon (Extra High)';
  const ctrl = state.snap?.parsed?.controller || {};
  const effectiveOldCtrlId = String(oldCtrlId || ctrl.currentControllerId || '').trim();
  const nextTerm = (ctrl.handoverHistory?.length || 0) + 1;
  const wsName = formatWorkspaceLabel(state.workspace || '').name;
  const title =
    wsName && wsName !== '未绑定工作区'
      ? `${wsName} 总控（第 ${nextTerm} 任）`
      : `常驻总控（第 ${nextTerm} 任）`;
  const handoverPrompt = buildPrefilledHandoverText(state.snap);
  if (state.snap?.capabilities?.agentapiAvailable === false) {
    const ok = await copyText(handoverPrompt);
    showToast(
      ok ? '已复制换届交接说明，请新建聊天窗口粘贴发送' : '复制失败，请手动点击复制交接单',
      !ok
    );
    return;
  }
  try {
    const res = await api('/_sidecar/new-conversation', {
      method: 'POST',
      body: {
        workspace: state.workspace,
        handoverForWorkspace: true,
        targetControllerId: effectiveOldCtrlId,
        sourceConversationId: window.sidecar?.conversationId || '',
        model,
        title,
        message: handoverPrompt,
      },
    });
    const cid =
      res.conversationId ||
      res.result?.conversationId ||
      res.result?.conversation_id ||
      res.result?.response?.conversationId ||
      '';
    showToast(cid ? `已拉起接班总控 ${cid.slice(0, 8)}（已预授权写保护放行）` : '已发起换届接班会话');
    if (cid) {
      window.sidecar?.ui?.toggleConversation?.(cid);
    } else if (oldCtrlId) {
      await copyText(handoverPrompt);
    }
  } catch (err) {
    showToast(err.message, true);
  }
}

export function bindOverviewEvents(ctx) {
  const { $, state, api, render, showToast, withBusyButton, copyText, setModelField, getModelField } = ctx;

  $('edit-lease-btn').addEventListener('click', () => {
    const wasHidden = $('lease-form').classList.contains('hidden');
    if (wasHidden && state.snap?.parsed) {
      const leases = Array.isArray(state.snap.parsed.leases) ? state.snap.parsed.leases : [];
      if (leases.length > 1) {
        const heldIdx = leases.findIndex((s) => !isLeaseIdle(s.lockStatus, true));
        const pickIdx = heldIdx >= 0 ? heldIdx : 0;
        if ($('lf-slotIndex')) $('lf-slotIndex').value = String(pickIdx);
        fillLeaseFormFromSlot($, leases[pickIdx]);
      } else if (state.snap.parsed.lease) {
        fillLeaseFormFromSlot($, state.snap.parsed.lease);
      }
    }
    $('lease-form').classList.toggle('hidden');
  });
  $('lf-slotIndex')?.addEventListener('change', (e) => {
    const leases = Array.isArray(state.snap?.parsed?.leases) ? state.snap.parsed.leases : [];
    const idx = Number(e.target.value || 0);
    if (leases[idx]) fillLeaseFormFromSlot($, leases[idx]);
  });
  $('cancel-lease-btn').addEventListener('click', () => $('lease-form').classList.add('hidden'));

  $('lease-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const leases = Array.isArray(state.snap?.parsed?.leases) ? state.snap.parsed.leases : [];
      const slotIndex =
        leases.length > 1 && $('lf-slotIndex') ? Number($('lf-slotIndex').value || 0) : undefined;
      const res = await api('/api/lease/update', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          relPath: state.snap.registryRelPath,
          expectedHash: state.snap.hash,
          ...(slotIndex !== undefined ? { slotIndex } : {}),
          lockStatus: $('lf-lockStatus').value,
          holder: $('lf-holder').value,
          resource: $('lf-resource').value,
          since: $('lf-since').value,
          scope: $('lf-scope').value,
          releaseCriteria: $('lf-releaseCriteria').value,
        },
      });
      $('lease-form').classList.add('hidden');
      render(res.snapshot);
      showToast('已更新设备与环境占用锁');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('lease-slots-list')?.addEventListener('click', async (e) => {
    const btn = e.target.closest?.('.release-slot-btn');
    if (!btn) return;
    const slotIndex = Number(btn.dataset.slot);
    if (!Number.isInteger(slotIndex)) return;
    try {
      const res = await api('/api/lease/update', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          relPath: state.snap.registryRelPath,
          expectedHash: state.snap.hash,
          action: 'release',
          slotIndex,
        },
      });
      render(res.snapshot);
      showToast('已释放该槽位占用锁');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('release-lease-btn').addEventListener('click', async () => {
    try {
      const res = await api('/api/lease/update', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          relPath: state.snap.registryRelPath,
          expectedHash: state.snap.hash,
          action: 'release',
        },
      });
      render(res.snapshot);
      showToast('已释放占用锁为空闲');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('edit-ctrl-btn').addEventListener('click', () => {
    const wasHidden = $('ctrl-form').classList.contains('hidden');
    if (wasHidden && state.snap) {
      const ctrl = state.snap.parsed?.controller || {};
      const eff = state.snap.settings?.effective || {};
      const cleanModel = String(ctrl.defaultModel || eff.l0ControllerModel || 'Gemini 4 Neon')
        .replace(/^`+|`+$/g, '')
        .trim();
      $('cf-controllerId').value = ctrl.currentControllerId || window.sidecar?.conversationId || '';
      const validCtrlSt = new Set(['ONLINE', 'STANDBY', 'HANDOVER']);
      const normCtrlSt = String(ctrl.currentControllerStatus || 'ONLINE').trim().toUpperCase();
      $('cf-status').value = validCtrlSt.has(normCtrlSt) ? normCtrlSt : 'ONLINE';
      setModelField('cf-defaultModel', cleanModel && cleanModel !== '-' ? cleanModel : 'Gemini 4 Neon (XHigh)');
    }
    $('ctrl-form').classList.toggle('hidden');
  });

  $('ctrl-learn-btn')?.addEventListener('click', async () => {
    const btn = $('ctrl-learn-btn');
    const id = state.snap?.parsed?.controller?.currentControllerId;
    if (!id) return showToast('未登记现役总控 ID', true);
    const learnPrompt = buildLearnRequestPrompt({ target: 'controller' });
    await withBusyButton(btn, async () => {
      try {
        if (state.snap?.capabilities?.agentapiAvailable === false) {
          const ok = await copyText(learnPrompt);
          showToast(
            ok
              ? '未检测到 agentapi，已复制 [CT_LEARN_REQUEST] 结构化复盘指令，请切到总控会话粘贴发送'
              : '复制失败',
            !ok
          );
          return;
        }
        await api('/_sidecar/send-message', {
          method: 'POST',
          body: {
            workspace: state.workspace,
            conversationId: id,
            title: '[CT学习沉淀]',
            message: learnPrompt,
          },
        });
        showToast('已向现役总控发送结构化经验复盘指令');
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
  $('cancel-ctrl-btn').addEventListener('click', () => {
    $('cf-appendHistory').checked = false;
    $('cf-summary').value = '';
    $('ctrl-form').classList.add('hidden');
  });

  $('ctrl-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/controller/update', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          relPath: state.snap.registryRelPath,
          expectedHash: state.snap.hash,
          controllerId: $('cf-controllerId').value.trim(),
          status: $('cf-status').value,
          defaultModel: getModelField('cf-defaultModel'),
          appendHistory: $('cf-appendHistory').checked,
          summary: $('cf-summary').value.trim(),
        },
      });
      $('cf-appendHistory').checked = false;
      $('cf-summary').value = '';
      $('ctrl-form').classList.add('hidden');
      render(res.snapshot);
      showToast('已更新现役总控配置');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('jump-ctrl-btn').addEventListener('click', async () => {
    const id = state.snap?.parsed?.controller?.currentControllerId;
    if (!id) return showToast('未登记总控 ID', true);
    if (typeof window.sidecar?.ui?.toggleConversation === 'function') {
      window.sidecar.ui.toggleConversation(id);
    } else {
      const ok = await copyText(id);
      showToast(ok ? '当前环境不支持直接跳转，已复制总控 ID' : '复制失败', !ok);
    }
  });

  $('ctrl-quick-boost-btn')?.addEventListener('click', () => {
    if (typeof ctx.openBoostDispatchForm === 'function') {
      ctx.openBoostDispatchForm();
    }
  });

  $('copy-ctrl-id-btn').addEventListener('click', async () => {
    const id = state.snap?.parsed?.controller?.currentControllerId;
    const ok = id ? await copyText(id) : false;
    showToast(ok ? '已复制总控 ID' : '暂无可复制的总控 ID', !ok);
  });

  const handleCopyHandover = async () => {
    const ok = await copyText(buildPrefilledHandoverText(state.snap));
    showToast(ok ? '已复制换届交接说明' : '复制失败', !ok);
  };
  $('copy-handover-btn').addEventListener('click', handleCopyHandover);
  $('copy-handover-raw-btn').addEventListener('click', handleCopyHandover);

  $('ctrl-handover-spawn-btn').addEventListener('click', () =>
    withBusyButton($('ctrl-handover-spawn-btn'), () =>
      spawnHandoverController(ctx, state.snap?.parsed?.controller?.currentControllerId || '')
    )
  );

  $('ctrl-ignore-handover-btn').addEventListener('click', async () => {
    const ctrlId = state.snap?.parsed?.controller?.currentControllerId || '';
    try {
      const res = await api('/api/attention/dismiss', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          kind: 'handover',
          controllerId: ctrlId,
          ignoreForSession: true,
        },
      });
      render(res.snapshot);
      showToast('已标记当前总控会话忽略换届提醒');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('sentinel-sweep-btn').addEventListener('click', () =>
    withBusyButton($('sentinel-sweep-btn'), async () => {
      if (!state.workspace) return;
      try {
        const res = await api('/api/sentinel/sweep', {
          method: 'POST',
          body: { workspace: state.workspace },
        });
        render(res.snapshot);
        showToast(`检查完成，新发现 ${res.detectedCount || 0} 条状态变化`);
      } catch (err) {
        showToast(err.message, true);
      }
    })
  );

  $('inbox-deliver-all-btn').addEventListener('click', () =>
    withBusyButton($('inbox-deliver-all-btn'), async () => {
      if (!state.workspace) return;
      try {
        if (state.snap?.capabilities?.agentapiAvailable === false) {
          const unread = (state.snap?.inbox?.items || []).filter((x) => !x.acked);
          if (unread.length === 0) {
            showToast('暂无未读事件可投递');
            return;
          }
          const lines = unread.map((t) => `[${t.priority}] ${t.title}: ${t.summary}`);
          const msg = `[CT_INBOX_DELIVER] 以下为看板收集的 ${unread.length} 条未读后台事件，请核查处理：\n${lines.join('\n')}`;
          const ok = await copyText(msg);
          showToast(
            ok ? '未检测到 agentapi，已复制全部未读通知，请粘贴给现役总控处理' : '复制失败',
            !ok
          );
          return;
        }
        const res = await api('/api/inbox/deliver', {
          method: 'POST',
          body: { workspace: state.workspace },
        });
        render(res.snapshot);
        showToast(
          res.deliveredCount > 0 ? `已向总控投递 ${res.deliveredCount} 条信箱事件` : '暂无未读事件可投递'
        );
      } catch (err) {
        showToast(err.message, true);
      }
    })
  );

  $('inbox-ack-all-btn').addEventListener('click', async () => {
    if (!state.workspace) return;
    try {
      const res = await api('/api/inbox/ack', {
        method: 'POST',
        body: { workspace: state.workspace, ackAll: true },
      });
      render(res.snapshot);
      showToast('已将全部后台信箱事件标为已读');
    } catch (err) {
      showToast(err.message, true);
    }
  });
}
