import {
  buildOfflineControllerBoostPrompt,
  escHtml as esc,
  formatBoostPipelineSummary,
  formatBoostStatusBadge,
  formatIsolationLabel,
  stripLeadingSlashPrefix,
  summarizeExecutionSurfaces,
} from '../ui-logic.mjs';

function renderBoostStagesHtml(pipeline) {
  if (!pipeline || !Array.isArray(pipeline.stages) || pipeline.stages.length === 0) return '';
  return `<div class="boost-pipeline-tree">${pipeline.stages
    .slice(0, 6)
    .map((st) => {
      const nestedHtml = (st.nestedStages || [])
        .slice(0, 6)
        .map(
          (nc) =>
            `<div class="boost-nested-row"><span>${esc(nc.role)} (${esc(nc.typeName)})</span><span>${esc(nc.status)} | ${esc(nc.steps)} 步</span></div>`
        )
        .join('');
      return `
        <div class="boost-stage-row">
          <strong>${esc(st.role)}</strong>
          <span>${esc(st.status)} | ${esc(st.steps)} 步</span>
        </div>
        ${nestedHtml}
      `;
    })
    .join('')}</div>`;
}

function hasValidActiveController(snap) {
  const id = String(snap?.parsed?.controller?.currentControllerId || '').trim();
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f-]{0,28})$/i.test(id);
}

function updateDispatchSlashUi(ctx, { resetModeDefault = false } = {}) {
  const { $, state } = ctx;
  const slashVal = String($('df-slash')?.value || '').trim();
  const hasSlash = Boolean(slashVal);
  const modeWrap = $('df-slash-mode-wrap');
  const modeSel = $('df-dispatch-mode');
  const banner = $('df-boost-banner');
  const bannerText = $('df-boost-banner-text');
  const submitBtn = $('df-submit-btn');
  const agentapiOk = state.snap?.capabilities?.agentapiAvailable !== false;
  const lsOk = Boolean(state.snap?.capabilities?.lsRpcAvailable);
  const hasCtrl = hasValidActiveController(state.snap);
  const ctrlBoostActive = Boolean(
    state.snap?.parsed?.controller?.boostActivated ??
      state.snap?.parsed?.controller?.telemetry?.boostActivated
  );

  modeWrap?.classList.toggle('hidden', !hasSlash);
  banner?.classList.toggle('hidden', !hasSlash);

  if (hasSlash && modeSel && (resetModeDefault || !modeSel.dataset.userEdited)) {
    modeSel.value = hasCtrl && agentapiOk ? 'controller_boost' : 'draft_window';
  }
  const activeMode = hasSlash ? modeSel?.value || 'draft_window' : 'plain';
  const chipName = slashVal.replace(/^\//, '');

  if (hasSlash && bannerText) {
    if (activeMode === 'controller_boost') {
      if (!hasCtrl) {
        bannerText.textContent =
          '当前尚未登记现役总控，请先登记总控或切换为「独立窗口空白预建」。公开 API 不支持纯文本自动点亮 / 芯片。';
      } else if (slashVal === '/boost' && ctrlBoostActive) {
        bannerText.textContent =
          '无人值守推荐：当前总控已点亮 BOOST 芯片，将投递 [CT_BOOST_DISPATCH] 由总控直接通过 invoke_subagent (Model="inherit") / swarm / run_workflow 真实执行。';
      } else if (slashVal === '/boost') {
        bannerText.textContent =
          '将投递 [CT_BOOST_DISPATCH] 给现役总控无人值守执行（当前总控暂未检测到 BOOST 芯片激活，将按双轮复核协议执行并显式传 Model="inherit"；常规工具、MCP 与 read_file 加载 SKILL.md 100% 可用）。';
      } else {
        bannerText.textContent = `公开 API 不支持纯文本自动点亮 ${slashVal} 芯片；将投递 [CT_BOOST_DISPATCH] 给现役总控在会话内直接按 ${slashVal} 模式编排（常规工具、MCP 与 SKILL.md 正常可用）。`;
      }
    } else {
      bannerText.textContent = lsOk
        ? `独立窗口空白预建：将调用官方 CreateConversation 创建空闲空白会话（省略 prompt）并复制不含 ${slashVal} 前缀的纯净正文；打开后请在输入框输入 / 点选 ${chipName} 芯片再粘贴发送。`
        : `未检测到 Language Server RPC，提交时将直接复制不含 ${slashVal} 前缀的纯净正文；请手动新建空白窗口，输入 / 点选 ${chipName} 芯片后粘贴发送（公开 API 不支持纯文本自动点亮 / 芯片）。`;
    }
  }

  if (submitBtn) {
    if (!hasSlash) {
      submitBtn.textContent = agentapiOk ? '创建并登记' : '复制完整开场指令';
    } else if (activeMode === 'controller_boost') {
      submitBtn.textContent = agentapiOk ? '投递总控后台执行' : '复制总控执行指令';
    } else {
      submitBtn.textContent = lsOk ? '预建空白窗口并复制正文' : '复制纯净任务正文';
    }
  }
}

export function syncDispatchModeUi(ctx, slashVal, { autoSwitchModel = false } = {}) {
  const { $, state, setModelField } = ctx;
  const val = String(slashVal || '').trim();
  const sel = $('df-slash');
  if (sel && sel.value !== val) sel.value = val;
  document.querySelectorAll('#df-mode-pills .mode-pill').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.slash || '') === val);
  });
  if (autoSwitchModel && !$('df-model')?.dataset.userEdited) {
    const eff = state.snap?.settings?.effective || {};
    if (val === '/boost') {
      setModelField('df-model', eff.boostModel || 'Gemini 4 Neon (XHigh)');
    } else if (val === '') {
      setModelField('df-model', eff.l2StandardModel || 'Orchestrator (Neon Extra High)');
    }
  }
  updateDispatchSlashUi(ctx, { resetModeDefault: !val });
}

export function openBoostDispatchForm(ctx, { topic = '', prompt = '', workstreamId = '' } = {}) {
  const { $, state, switchTab } = ctx;
  if (typeof switchTab === 'function') switchTab('sessions');
  $('dispatch-form')?.classList.remove('hidden');
  $('dispatch-policy-hint')?.classList.remove('hidden');
  const agentapiOk = state.snap?.capabilities?.agentapiAvailable !== false;
  $('df-agentapi-note')?.classList.toggle('hidden', agentapiOk);
  delete $('df-model').dataset.userEdited;
  if ($('df-dispatch-mode')) delete $('df-dispatch-mode').dataset.userEdited;
  syncDispatchModeUi(ctx, '/boost', { autoSwitchModel: true });
  if (workstreamId) {
    $('df-workstreamId').value = workstreamId;
  }
  if (topic) $('df-topic').value = topic;
  if (prompt) $('df-prompt').value = prompt;
  $('df-topic')?.focus();
}

export function renderBoostRadar(ctx, data) {
  const { $, setHtmlIfChanged } = ctx;
  const listEl = $('boost-radar-list');
  const badgeEl = $('boost-radar-badge');
  if (!listEl) return;
  const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
  if (badgeEl) {
    badgeEl.textContent = String(sessions.length);
    const hasActiveBoost = sessions.some((s) => Boolean(s.boostActivated) && s.status === 'RUNNING');
    const hasUnactivated = sessions.some((s) => !s.boostActivated && Boolean(s.boostIntended));
    badgeEl.className = `badge ${
      hasActiveBoost ? 'badge-boost' : hasUnactivated ? 'badge-warn' : 'badge-muted'
    }`;
  }
  if (sessions.length === 0) {
    setHtmlIfChanged(
      listEl,
      '<p class="empty-inline">暂未在本项目发现其他 /boost 深度攻坚会话，可在下方粘贴会话 ID 手动汇回。</p>'
    );
    return;
  }
  const html = sessions
    .map((s) => {
      const isActivated = Boolean(s.boostActivated || s.boostPipeline);
      const isIntended = !isActivated && Boolean(s.boostIntended);
      const pipeSum = isActivated ? formatBoostPipelineSummary(s.boostPipeline) : null;
      const boostBadge = isActivated
        ? '<span class="badge badge-boost">BOOST 已激活</span>'
        : isIntended
          ? '<span class="badge badge-warn">未激活(纯文本)</span>'
          : '';
      const statusBadge =
        s.status === 'RUNNING'
          ? `<span class="badge ${isActivated ? 'badge-boost' : 'badge-muted'}">${isActivated ? '攻坚中' : '运行中'}</span>`
          : s.status === 'IDLE'
            ? '<span class="badge badge-muted">待发送</span>'
            : s.alreadySynced
              ? '<span class="badge badge-ok">已汇回总控</span>'
              : '<span class="badge badge-muted">已完成</span>';
      const enrollTag = s.enrolled ? '<span class="badge badge-muted">已登记</span>' : '';
      const warnHint = isIntended
        ? '<div class="boost-warn-hint">仅检测到纯文本 /boost（芯片未激活）：请点击「打开会话」，在输入框输入 <code>/</code> 手选 <strong>boost</strong> 芯片后再发送。</div>'
        : '';
      return `
        <div class="item-box" data-boost-state="${isActivated ? 'activated' : 'intended'}">
          <div class="card-head">
            <strong>${esc(s.title)}</strong>
            <div class="actions">
              ${enrollTag}
              ${boostBadge}
              ${statusBadge}
            </div>
          </div>
          <div class="item-meta">ID: ${esc(s.id.slice(0, 8))} | 模型: ${esc(s.model || '-')} | 步数: ${esc(s.steps)}${pipeSum ? ` | ${esc(pipeSum.summaryLine)}` : ''}</div>
          ${s.summary ? `<div class="boost-summary-text">${esc(s.summary)}</div>` : ''}
          ${warnHint}
          ${isActivated ? renderBoostStagesHtml(s.boostPipeline) : ''}
          <div class="actions">
            <button type="button" class="btn btn-primary btn-sm boost-relay-btn" data-id="${esc(s.id)}" data-title="${esc(s.title)}">${s.alreadySynced ? '重新汇回总控' : '结论汇回总控'}</button>
            ${!s.enrolled ? `<button type="button" class="btn btn-ghost btn-sm boost-enroll-btn" data-id="${esc(s.id)}" data-title="${esc(s.title)}">纳入台账</button>` : ''}
            <button type="button" class="btn btn-ghost btn-sm jump-conv-btn" data-id="${esc(s.id)}">打开会话</button>
          </div>
        </div>
      `;
    })
    .join('');
  setHtmlIfChanged(listEl, html);
}

export async function loadBoostDiscovery(ctx, { silent = false, forceRefresh = false } = {}) {
  const { state, api, showToast } = ctx;
  const reqWs = state.workspace;
  if (!reqWs) {
    renderBoostRadar(ctx, { sessions: [] });
    return;
  }
  if (silent && !forceRefresh && state.boostDiscoverInFlightWs === reqWs) {
    return;
  }
  const seq = ++state.boostDiscoverSeq;
  state.boostDiscoverInFlightWs = reqWs;
  try {
    const sp = new URLSearchParams({ workspace: reqWs });
    if (forceRefresh) sp.set('refresh', '1');
    const data = await api(`/api/boost/discover?${sp.toString()}`);
    if (seq !== state.boostDiscoverSeq || state.workspace !== reqWs) return;
    state.boostDiscovery = data;
    state.boostDiscoveryWs = reqWs;
    renderBoostRadar(ctx, data);
  } catch (err) {
    if (!silent && seq === state.boostDiscoverSeq) showToast(err.message, true);
  } finally {
    if (state.boostDiscoverInFlightWs === reqWs && seq === state.boostDiscoverSeq) {
      state.boostDiscoverInFlightWs = '';
    }
  }
}

export function renderSessions(ctx, snap) {
  const { $, setModelField, setHtmlIfChanged } = ctx;
  const eff = snap.settings?.effective || {};
  const leaseEnabled = eff.exclusiveLeaseEnabled !== false;
  $('df-lock-wrap').classList.toggle('hidden', !leaseEnabled);
  const agentapiOk = snap.capabilities?.agentapiAvailable !== false;
  if (!$('dispatch-form').classList.contains('hidden')) {
    $('df-agentapi-note')?.classList.toggle('hidden', agentapiOk);
  } else {
    $('df-agentapi-note')?.classList.add('hidden');
  }
  if (!$('df-model').dataset.userEdited) {
    const isBoostMode = $('df-slash')?.value === '/boost';
    setModelField(
      'df-model',
      isBoostMode
        ? eff.boostModel || 'Gemini 4 Neon (XHigh)'
        : eff.l2StandardModel || 'Orchestrator (Neon Extra High)'
    );
  }
  updateDispatchSlashUi(ctx);

  // 4-Surface Unified Task Navigator
  const surfaces = snap.executionSurfaces || {
    swarm: snap.nativeSwarm,
    subagents: [],
    workflows: [],
    topLevel: snap.parsed?.activeSessions || [],
  };
  const surfSum = summarizeExecutionSurfaces(surfaces);
  const policyLabel =
    eff.dispatchSurfacePolicy === 'slot_reuse'
      ? '复用窗口'
      : eff.dispatchSurfacePolicy === 'allow_toplevel'
        ? '允许独立窗口'
        : '后台优先';
  $('surfaces-summary-badge').textContent = `${policyLabel} | 后台 ${surfSum.hiddenTotal}`;
  setHtmlIfChanged(
    $('surfaces-grid'),
    [
      ['Swarm 协作组', surfSum.swarm, surfSum.swarm > 0 ? 'badge-ok' : 'badge-muted'],
      ['后台子代理', surfSum.subagents, surfSum.subagents > 0 ? 'badge-ok' : 'badge-muted'],
      ['自动化工作流', surfSum.workflows, surfSum.workflows > 0 ? 'badge-ok' : 'badge-muted'],
      ['独立聊天窗口', surfSum.topLevel, surfSum.sidebarWarning ? 'badge-warn' : 'badge-muted'],
    ]
      .map(
        ([label, count, cls]) =>
          `<div class="surface-pill" data-active="${count > 0 ? 'true' : 'false'}"><span>${esc(label)}</span><span class="badge ${cls}"><strong>${esc(count)}</strong></span></div>`
      )
      .join('')
  );
  $('sidebar-hint').classList.toggle('hidden', !surfSum.sidebarWarning);

  // Native Swarm panel with workspace isolation badge + cleanup waiting members button
  const swarm = snap.nativeSwarm || { active: false, members: [], recentPosts: [] };
  const swarmCard = $('swarm-card');
  swarmCard.classList.toggle('hidden', !swarm.active);
  if (swarm.active) {
    const waitingCount = (swarm.members || []).filter((m) => m.state === 'waiting').length;
    $('swarm-cleanup-btn').classList.toggle('hidden', waitingCount === 0);
    $('swarm-cleanup-btn').textContent = `清理已完成成员 (${waitingCount})`;
    $('swarm-title-badge').textContent = `${swarm.title} | ${swarm.members.length} 成员`;
    setHtmlIfChanged(
      $('swarm-members-list'),
      swarm.members
        .map((m) => {
          const stCls =
            m.state === 'working'
              ? 'badge-ok'
              : m.state === 'killed'
                ? 'badge-danger'
                : 'badge-muted';
          return `
          <div class="item-box">
            <div class="card-head">
              <strong>${esc(m.name)} (${esc(m.role)})</strong>
              <div class="actions">
                <span class="badge badge-muted">${esc(formatIsolationLabel(m.workspace || 'inherit'))}</span>
                <span class="badge ${stCls}">${esc(m.state)}</span>
              </div>
            </div>
            <div class="item-meta">模型: ${esc(m.model)} | 步数: ${esc(m.steps)} | 压缩: ${esc(m.compactions)} 次</div>
            ${m.lastError ? `<div class="item-meta">报错: ${esc(m.lastError)}</div>` : ''}
            ${
              m.conversationId
                ? `<div class="actions">
                    <button class="btn btn-ghost btn-sm jump-conv-btn" data-id="${esc(m.conversationId)}">跳转成员会话</button>
                    <button class="btn btn-ghost btn-sm copy-conv-btn" data-id="${esc(m.conversationId)}">复制 ID</button>
                  </div>`
                : ''
            }
          </div>
        `;
        })
        .join('')
    );
    setHtmlIfChanged(
      $('swarm-posts-list'),
      swarm.recentPosts.length === 0
        ? ''
        : `<div class="divider-label">最近协作消息</div>` +
            swarm.recentPosts
              .map((p) => `<div class="item-meta">#${esc(p.seq)} [${esc(p.agent)}]: ${esc(p.text)}</div>`)
              .join('')
    );
  }

  // Hidden Subagents & Workflows card
  const subs = Array.isArray(surfaces.subagents) ? surfaces.subagents : [];
  const wfs = Array.isArray(surfaces.workflows) ? surfaces.workflows : [];
  const hasHiddenOther = subs.length > 0 || wfs.length > 0;
  $('hidden-surfaces-card').classList.toggle('hidden', !hasHiddenOther);
  if (hasHiddenOther) {
    $('hidden-surfaces-badge').textContent = `子代理 ${subs.length} | 工作流 ${wfs.length}`;
    setHtmlIfChanged(
      $('subagents-list'),
      subs
        .map((sub) => {
          const nestedHtml =
            Array.isArray(sub.nestedChildren) && sub.nestedChildren.length > 0
              ? `<div class="boost-pipeline-tree">${sub.nestedChildren
                  .map(
                    (nc) =>
                      `<div class="boost-nested-row"><span>${esc(nc.role)} (${esc(nc.typeName)})</span><span>${esc(nc.status)} | ${esc(nc.steps)} 步</span></div>`
                  )
                  .join('')}</div>`
              : '';
          return `
        <div class="item-box">
          <div class="card-head">
            <strong>${sub.isBoost ? 'Boost 管线' : '子代理'}: ${esc(sub.role)} (${esc(sub.typeName)})</strong>
            <div class="actions">
              ${sub.isBoost ? '<span class="badge badge-boost">BOOST</span>' : ''}
              <span class="badge badge-muted">${esc(sub.status)}</span>
            </div>
          </div>
          <div class="item-meta">模型: ${esc(sub.model)} | 隔离: ${esc(sub.workspace)} | 步数: ${esc(sub.steps)}</div>
          ${nestedHtml}
          ${
            sub.conversationId
              ? `<div class="actions">
                  <button class="btn btn-ghost btn-sm jump-conv-btn" data-id="${esc(sub.conversationId)}">跳转子代理</button>
                  <button class="btn btn-ghost btn-sm copy-conv-btn" data-id="${esc(sub.conversationId)}">复制 ID</button>
                </div>`
              : ''
          }
        </div>
      `;
        })
        .join('')
    );
    setHtmlIfChanged(
      $('workflows-list'),
      wfs
        .map(
          (wf) => `
        <div class="item-box">
          <div class="card-head">
            <strong>工作流: ${esc(wf.description)}</strong>
            <span class="badge badge-muted">${esc(wf.status)}</span>
          </div>
          <div class="item-meta">脚本: ${esc(wf.scriptPath)} | 步序: #${esc(wf.stepIndex)}</div>
        </div>
      `
        )
        .join('')
    );
  }

  const active = snap.parsed?.activeSessions || [];
  const workerThresh = Number(eff.workerCompactionThreshold || 2);
  $('active-count-badge').textContent = String(active.length);
  const activeBox = $('active-sessions-list');
  if (active.length === 0) {
    setHtmlIfChanged(activeBox, '<p class="empty-inline">当前没有进行中的独立子任务会话</p>');
  } else {
    setHtmlIfChanged(
      activeBox,
      active
        .map((s) => {
          const t = s.telemetry || {};
          const compWarn = (t.compactions || 0) >= workerThresh ? 'badge-danger' : 'badge-muted';
          const isActivated = Boolean(s.boostActivated || t.boostActivated || t.boostPipeline);
          const isIntended = !isActivated && Boolean(s.boostIntended || t.boostIntended);
          const boostBadge = formatBoostStatusBadge({
            boostActivated: isActivated,
            boostIntended: isIntended,
            boostPipeline: isActivated ? t.boostPipeline : null,
          });
          const pipeSum = isActivated ? formatBoostPipelineSummary(t.boostPipeline) : null;
          const telLine = t.exists
            ? `步数 ${t.maxStepIndex || t.lineCount} | 模型 ${t.lastModel || '-'} | 压缩 ${t.compactions} 次${pipeSum ? ` | ${pipeSum.summaryLine}` : ''}`
            : '无本地日志';
          const warnHint =
            boostBadge?.state === 'intended'
              ? '<div class="boost-warn-hint">纯文本 /boost 未点亮芯片：请点击「打开会话」，在输入框输入 <code>/</code> 手选 <strong>boost</strong> 芯片后再发送。</div>'
              : '';
          return `
            <div class="item-box" ${boostBadge ? `data-boost-state="${esc(boostBadge.state)}"` : ''}>
              <div class="card-head">
                <strong>${esc(s.topic || '未命名任务')}</strong>
                <div class="actions">
                  ${boostBadge ? `<span class="badge ${boostBadge.badgeClass}" title="${esc(boostBadge.hint || '已检测到真实 Boost 激活证据')}">${esc(boostBadge.badgeText)}</span>` : ''}
                  <span class="badge ${compWarn}">${esc(s.status || '-')}</span>
                </div>
              </div>
              <div class="item-meta">ID: ${esc(s.conversationId || '-')} | 锁: ${esc(s.lockStatus || '-')}</div>
              <div class="item-meta">${esc(telLine)}</div>
              ${warnHint}
              ${isActivated ? renderBoostStagesHtml(t.boostPipeline) : ''}
              <div class="actions">
                <button class="btn btn-ghost btn-sm jump-conv-btn" data-id="${esc(s.conversationId)}">打开会话</button>
                <button class="btn btn-ghost btn-sm copy-conv-btn" data-id="${esc(s.conversationId)}">复制 ID</button>
                <button class="btn btn-ghost btn-sm notify-ctrl-btn" data-id="${esc(s.conversationId)}">发给总控</button>
                <button class="btn btn-ghost btn-sm send-learn-btn" data-id="${esc(s.conversationId)}">总结经验</button>
                <button class="btn btn-warn btn-sm archive-conv-btn" data-id="${esc(s.conversationId)}" data-topic="${esc(s.topic)}">移入历史</button>
              </div>
            </div>
          `;
        })
        .join('')
    );
  }

  const archived = snap.parsed?.archivedSessions || [];
  const archivedTotal = Number(snap.parsed?.archivedTotal ?? archived.length);
  $('archived-count-badge').textContent =
    archivedTotal > archived.length ? `${archived.length}/${archivedTotal}` : String(archivedTotal);
  const archFold = $('archived-fold');
  if (archFold) {
    const prevTotal = archFold.dataset.lastArchTotal;
    if (prevTotal !== String(archivedTotal)) {
      archFold.open = archivedTotal > 0 && archivedTotal <= 10;
      archFold.dataset.lastArchTotal = String(archivedTotal);
    }
  }
  const needRollover = archivedTotal > 50;
  $('archive-rollover-bar')?.classList.toggle('hidden', !needRollover);
  $('rollover-archive-raw-btn')?.classList.toggle('hidden', !needRollover);
  if (needRollover && $('archive-rollover-text')) {
    const kb = Math.max(1, Math.round(Number(snap.contentBytes || 0) / 1024));
    $('archive-rollover-text').textContent = `已累计 ${archivedTotal} 条归档（台账 ${kb}KB），可保留最近 50 条并将旧记录迁入 SESSION-ARCHIVE.md`;
  }
  const archBox = $('archived-sessions-list');
  setHtmlIfChanged(
    archBox,
    archived.length === 0
      ? '<p class="empty-inline">暂无归档记录</p>'
      : archived
          .map(
            (a) => `
            <div class="item-box">
              <strong>${esc(a.milestone || a.conversationId || '-')}</strong>
              <div class="item-meta">${esc(a.summary || '-')}</div>
            </div>
          `
          )
          .join('')
  );
}

export function renderQueue(ctx, snap) {
  const { $, setModelField, setHtmlIfChanged } = ctx;
  const queue = snap.parsed?.queue || [];
  if (!$('qf-originalId').value && !$('qf-route').dataset.userEdited) {
    setModelField('qf-route', '常规开发');
  }
  $('queue-count-badge').textContent = String(queue.length);
  const box = $('queue-list');
  if (queue.length === 0) {
    setHtmlIfChanged(box, '<p class="empty-inline">暂无待办任务</p>');
    return;
  }
  setHtmlIfChanged(
    box,
    queue
      .map(
        (q) => `
        <div class="item-box">
          <div class="card-head">
            <strong>${esc(q.id)}</strong>
            <span class="badge">${esc(q.status)}</span>
          </div>
          <div class="item-meta">${esc(q.summary)}</div>
          <div class="item-meta">类型: ${esc(q.route)}</div>
          <div class="actions">
            <button class="btn btn-ghost btn-sm q-edit-btn" data-id="${esc(q.id)}">编辑</button>
            <button class="btn btn-danger btn-sm q-del-btn" data-id="${esc(q.id)}">删除</button>
          </div>
        </div>
      `
      )
      .join('')
  );
}

export function renderRaw(ctx, snap) {
  const { $, state, api, showToast } = ctx;
  $('raw-hash-badge').textContent = snap.hash ? snap.hash.slice(0, 10) : '-';
  const tplSrc = snap.settings?.docs?.['templates.md']?.source || 'builtin';
  $('tpl-source-badge').textContent =
    tplSrc === 'workspace' ? '本项目自定义' : tplSrc === 'global' ? '全局自定义' : '默认模板';
  const needRollover = Number(snap.parsed?.archivedTotal ?? snap.parsed?.archivedSessions?.length ?? 0) > 50;
  $('rollover-archive-raw-btn')?.classList.toggle('hidden', !needRollover);

  if (!state.rawDirty) {
    if (snap.contentOmitted && state.workspace) {
      if (
        state.rawFullCache &&
        state.rawFullCache.workspace === state.workspace &&
        state.rawFullCache.hash === snap.hash
      ) {
        $('raw-editor').value = state.rawFullCache.content;
        state.rawBaseHash = snap.hash || '';
      } else if (state.tab === 'raw' && state.rawLoadingHash !== snap.hash) {
        const targetWs = state.workspace;
        const targetHash = snap.hash;
        state.rawLoadingHash = targetHash;
        $('raw-editor').placeholder = '正在加载完整台账内容...';
        api(`/api/registry/raw?workspace=${encodeURIComponent(targetWs)}`)
          .then((res) => {
            state.rawFullCache = {
              workspace: targetWs,
              hash: res.hash || targetHash,
              content: res.content || '',
            };
            if (state.workspace === targetWs && !state.rawDirty) {
              $('raw-editor').value = res.content || '';
              state.rawBaseHash = res.hash || targetHash;
            }
          })
          .catch((err) => {
            if (state.workspace === targetWs) showToast(err.message, true);
          })
          .finally(() => {
            if (state.rawLoadingHash === targetHash) state.rawLoadingHash = '';
          });
      }
    } else {
      $('raw-editor').value = snap.content || '';
      state.rawBaseHash = snap.hash || '';
    }
  } else if (snap.hash && state.rawBaseHash && snap.hash !== state.rawBaseHash) {
    $('conflict-banner')?.classList.remove('hidden');
  }
}

export function openInlineArchiveForm(ctx, convId, topic) {
  const { $ } = ctx;
  $('af-convId').value = convId;
  $('af-title').textContent = `将会话 ${convId.slice(0, 8)} 移入已完成历史记录`;
  $('af-milestone').value = topic || '已完成里程碑';
  $('af-summary').value = '已完成验证并收口';
  $('archive-form').classList.remove('hidden');
  $('af-summary').focus();
}

export function bindSessionsAndQueueEvents(ctx) {
  const {
    $,
    state,
    api,
    render,
    refresh,
    showToast,
    withBusyButton,
    copyText,
    openSlashDraftModal,
    setModelField,
    getModelField,
  } = ctx;

  $('toggle-dispatch-btn').addEventListener('click', () => {
    const willShow = $('dispatch-form').classList.contains('hidden');
    if (willShow && !$('df-model').dataset.userEdited) {
      const eff = state.snap?.settings?.effective || {};
      const isBoostMode = $('df-slash')?.value === '/boost';
      setModelField(
        'df-model',
        isBoostMode
          ? eff.boostModel || 'Gemini 4 Neon (XHigh)'
          : eff.l2StandardModel || 'Orchestrator (Neon Extra High)'
      );
    }
    $('dispatch-form').classList.toggle('hidden', !willShow);
    $('dispatch-policy-hint')?.classList.toggle('hidden', !willShow);
    const agentapiOk = state.snap?.capabilities?.agentapiAvailable !== false;
    $('df-agentapi-note')?.classList.toggle('hidden', !willShow || agentapiOk);
  });
  $('quick-boost-dispatch-btn')?.addEventListener('click', () => {
    openBoostDispatchForm(ctx);
  });
  $('df-mode-pills')?.addEventListener('click', (e) => {
    const pill = e.target.closest?.('.mode-pill');
    if (!pill) return;
    syncDispatchModeUi(ctx, pill.dataset.slash || '', { autoSwitchModel: true });
  });
  $('df-slash')?.addEventListener('change', () => {
    syncDispatchModeUi(ctx, $('df-slash').value, { autoSwitchModel: true });
  });
  $('df-dispatch-mode')?.addEventListener('change', () => {
    $('df-dispatch-mode').dataset.userEdited = '1';
    updateDispatchSlashUi(ctx);
  });
  $('boost-discover-btn')?.addEventListener('click', () =>
    withBusyButton($('boost-discover-btn'), () => loadBoostDiscovery(ctx, { forceRefresh: true }))
  );
  $('boost-manual-relay-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.workspace) return;
    const convId = $('boost-manual-id')?.value.trim() || '';
    if (!convId || convId.length < 8) {
      showToast('请输入至少 8 位的 /boost 会话 ID', true);
      return;
    }
    await withBusyButton($('boost-manual-relay-btn'), async () => {
      try {
        const res = await api('/api/boost/relay', {
          method: 'POST',
          body: { workspace: state.workspace, conversationId: convId, deliverNow: true },
        });
        $('boost-manual-id').value = '';
        render(res.snapshot);
        loadBoostDiscovery(ctx, { silent: true });
        showToast(
          res.deliveredDirect
            ? `已将 ${convId.slice(0, 8)} 结论汇回总控并直达通知`
            : res.deferredByFocusGate
              ? `现役总控处于对话免打扰期，已将 ${convId.slice(0, 8)} 结论暂存总控收件箱`
              : res.deliverError
                ? `直发总控受阻（${res.deliverError}），已将 ${convId.slice(0, 8)} 结论存入总控收件箱`
                : `已将 ${convId.slice(0, 8)} 结论存入总控收件箱（待下次交互汇总）`
        );
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
  $('df-clear-ws-btn').addEventListener('click', () => {
    $('df-workstreamId').value = '';
    $('df-workstream-note').classList.add('hidden');
    delete $('df-model').dataset.userEdited;
    setModelField('df-model', state.snap?.settings?.effective?.l2StandardModel || 'Orchestrator (Neon Extra High)');
  });

  const buildFilledOfflinePrompt = ({ modeOverride = '' } = {}) => {
    const slashVal = $('df-slash').value.trim();
    const dispatchMode = slashVal
      ? modeOverride || $('df-dispatch-mode')?.value || 'draft_window'
      : 'plain';
    const topic = $('df-topic').value.trim() || '<唯一目标>';
    const rawPrompt = $('df-prompt').value.trim() || '<验证要求>';
    const cleanTopic = slashVal ? stripLeadingSlashPrefix(topic, slashVal) : topic;
    const cleanPrompt = slashVal
      ? stripLeadingSlashPrefix(rawPrompt, slashVal) || cleanTopic || '<验证要求>'
      : rawPrompt;
    const wsId = $('df-workstreamId').value.trim();
    const ctrlId = state.snap?.parsed?.controller?.currentControllerId || '<controllerId>';
    const leaseOff = state.snap?.settings?.effective?.exclusiveLeaseEnabled === false;
    const lockText = leaseOff ? '本项目无独占锁限制' : $('df-lock')?.value || '纯离线无锁';
    const regRel = state.snap?.registryRelPath || '.agents/SESSION-REGISTRY.md';

    if (slashVal && dispatchMode === 'controller_boost') {
      return buildOfflineControllerBoostPrompt({
        topic,
        prompt: cleanPrompt,
        slashPrefix: slashVal,
        model: getModelField('df-model'),
        lockText,
        workstreamId: wsId,
        registryRelPath: regRel,
        controllerBoostActivated: Boolean(
          state.snap?.parsed?.controller?.boostActivated ??
            state.snap?.parsed?.controller?.telemetry?.boostActivated
        ),
      });
    }

    if (slashVal === '/boost' && state.snap?.templates?.boostTemplate) {
      let body = stripLeadingSlashPrefix(state.snap.templates.boostTemplate, '/boost')
        .replaceAll('<controllerId>', ctrlId)
        .replace('<清晰描述待突破的边界、报错现象或待评估的多子系统方案>', topic)
        .replace('<列出上一轮得出的初步判断或“不可行”假设>', cleanPrompt)
        .replaceAll('<编号>', wsId || 'TASK');
      if (leaseOff) {
        body = body.replace('纯离线 NO_LOCK', '本项目无独占锁限制');
      } else if (lockText && lockText !== '纯离线无锁') {
        body = body.replace('纯离线 NO_LOCK', lockText);
      }
      return body;
    }

    const tpl = state.snap?.templates?.dispatchOfflineTemplate || '';
    let rendered = tpl
      .replace('<编号> - <唯一目标>', topic)
      .replace('<编号> — <唯一目标>', topic)
      .replace(
        '<【纯离线开发，禁止操作独占设备/测试环境】 或 【已获授权持有独占锁，可按步骤实测】 或 【本项目无独占锁限制】>',
        lockText
      )
      .replace('<说明独占边界 / 无独占资源>', lockText)
      .replaceAll('<controllerId>', ctrlId);
    if (wsId) {
      rendered = rendered.replaceAll('<编号>', wsId);
    }
    return stripLeadingSlashPrefix(`${rendered}\n\n补充需求说明：${cleanPrompt}`, slashVal);
  };

  const resetDispatchFormAfterSuccess = (nextSnap) => {
    $('df-topic').value = '';
    $('df-prompt').value = '';
    $('df-workstreamId').value = '';
    $('df-slash').value = '';
    if ($('df-dispatch-mode')) delete $('df-dispatch-mode').dataset.userEdited;
    syncDispatchModeUi(ctx, '');
    $('df-lock').selectedIndex = 0;
    delete $('df-model').dataset.userEdited;
    setModelField(
      'df-model',
      nextSnap?.settings?.effective?.l2StandardModel || 'Orchestrator (Neon Extra High)'
    );
    $('df-workstream-note').classList.add('hidden');
  };

  $('dispatch-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const slashVal = $('df-slash').value.trim();
    const activeMode = slashVal ? $('df-dispatch-mode')?.value || 'draft_window' : 'plain';
    const agentapiOk = state.snap?.capabilities?.agentapiAvailable !== false;
    const lsOk = Boolean(state.snap?.capabilities?.lsRpcAvailable);

    if (slashVal && activeMode === 'draft_window' && !lsOk) {
      const purePrompt = buildFilledOfflinePrompt({ modeOverride: 'draft_window' });
      const copied = await copyText(purePrompt);
      const chipName = slashVal.replace(/^\//, '');
      openSlashDraftModal?.({
        slashPrefix: slashVal,
        clipboardPrompt: purePrompt,
        draftCreated: false,
        fallbackCopyOnly: true,
        copied,
        lsError: 'Language Server RPC 暂不可用',
      });
      showToast(
        copied
          ? `已复制纯净任务正文：请新建窗口输入 / 点选 ${chipName} 芯片后粘贴发送`
          : '复制失败，请手动复制弹窗正文',
        !copied
      );
      return;
    }

    if ((!slashVal || activeMode === 'controller_boost') && !agentapiOk) {
      const text = buildFilledOfflinePrompt({ modeOverride: activeMode });
      const ok = await copyText(text);
      showToast(
        ok
          ? slashVal
            ? '未检测到 agentapi，已复制 [CT_BOOST_DISPATCH] 指令，请粘贴给现役总控执行'
            : '已复制完整开场指令，请新建会话粘贴发送'
          : '复制失败，请手动复制',
        !ok
      );
      return;
    }

    const submitBtn = $('dispatch-form').querySelector('button[type="submit"]');
    await withBusyButton(submitBtn, async () => {
      try {
        const wsId = $('df-workstreamId').value.trim();
        const res = await api('/api/dispatch/create', {
          method: 'POST',
          body: {
            workspace: state.workspace,
            expectedHash: state.snap?.hash,
            sourceConversationId: window.sidecar?.conversationId || '',
            topic: $('df-topic').value.trim(),
            title: $('df-topic').value.trim(),
            model: getModelField('df-model'),
            slashPrefix: slashVal,
            dispatchMode: activeMode,
            lockStatus: $('df-lock').value,
            prompt: $('df-prompt').value.trim(),
            workstreamId: wsId || undefined,
          },
        });
        const wasBoostDispatch = slashVal === '/boost';
        if (res.dispatchMode === 'draft_window') {
          const purePrompt = String(res.clipboardPrompt || '');
          const copied = purePrompt ? await copyText(purePrompt) : false;
          if (res.draftCreated && res.conversationId) {
            window.sidecar?.ui?.toggleConversation?.(res.conversationId);
            resetDispatchFormAfterSuccess(res.snapshot);
          }
          render(res.snapshot);
          if (wasBoostDispatch && res.draftCreated) {
            loadBoostDiscovery(ctx, { silent: true });
          }
          openSlashDraftModal?.({
            slashPrefix: slashVal,
            conversationId: res.conversationId || '',
            clipboardPrompt: purePrompt,
            draftCreated: Boolean(res.draftCreated),
            fallbackCopyOnly: Boolean(res.fallbackCopyOnly),
            copied,
            lsError: res.lsError || '',
            notice: copied ? res.slashNotice || '' : '',
          });
          const chipName = slashVal.replace(/^\//, '');
          showToast(
            res.draftCreated
              ? copied
                ? `已打开空白窗口并复制正文：请输入 / 点选 ${chipName} 芯片后粘贴发送`
                : '已打开空白窗口，自动复制受限：请在弹窗点击「重新复制正文」后粘贴发送'
              : copied
                ? `LS 暂不可用，已复制纯净正文：请手动新建窗口输入 / 点选 ${chipName} 芯片`
                : '自动复制受限，请从弹窗点击「重新复制正文」或手动复制',
            !copied
          );
          return;
        }

        resetDispatchFormAfterSuccess(res.snapshot);
        render(res.snapshot);
        if (wasBoostDispatch) {
          loadBoostDiscovery(ctx, { silent: true });
        }
        if (res.dispatchMode === 'controller_boost') {
          showToast(res.slashNotice || '已投递 [CT_BOOST_DISPATCH] 给现役总控执行');
          return;
        }
        showToast(
          res.conversationId
            ? `已创建子任务会话 ${res.conversationId.slice(0, 8)}${res.enrolled ? ' 并自动登记' : ''}`
            : '已创建子任务会话'
        );
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  $('df-copy-btn').addEventListener('click', async () => {
    const slashVal = $('df-slash').value.trim();
    const activeMode = slashVal ? $('df-dispatch-mode')?.value || 'draft_window' : 'plain';
    const ok = await copyText(buildFilledOfflinePrompt({ modeOverride: activeMode }));
    const chipName = slashVal.replace(/^\//, '');
    showToast(
      ok
        ? slashVal && activeMode === 'draft_window'
          ? `已复制纯净任务正文（不含 ${slashVal} 前缀），请在新窗口输入 / 点选 ${chipName} 芯片后粘贴`
          : slashVal && activeMode === 'controller_boost'
            ? '已复制 [CT_BOOST_DISPATCH] 总控执行指令'
            : '已复制子任务开场提示词'
        : '复制失败',
      !ok
    );
  });

  $('swarm-cleanup-btn').addEventListener('click', () =>
    withBusyButton($('swarm-cleanup-btn'), async () => {
      if (!state.workspace) return;
      try {
        if (state.snap?.capabilities?.agentapiAvailable === false) {
          const waiting = (state.snap?.nativeSwarm?.members || [])
            .filter((m) => m.state === 'waiting')
            .map((m) => m.name);
          if (waiting.length === 0) {
            showToast('当前无休眠 Swarm 成员');
            return;
          }
          const msg =
            `[CT_SWARM_CLEANUP] 请核查以下处于 waiting 休眠态的 Swarm 成员是否已完成成果合流：${waiting.join(', ')}。` +
            `确认无未落地改动后调用 swarm(action="kill", name="...") 回收以释放临时工作树。`;
          const ok = await copyText(msg);
          showToast(
            ok ? '未检测到 agentapi，已复制休眠成员回收提醒，请粘贴给现役总控执行' : '复制失败',
            !ok
          );
          return;
        }
        const res = await api('/api/swarm/cleanup-request', {
          method: 'POST',
          body: { workspace: state.workspace },
        });
        render(res.snapshot);
        showToast(
          res.requested?.length > 0
            ? `已通知总控核查并回收 ${res.requested.length} 个休眠成员`
            : '当前无休眠 Swarm 成员'
        );
      } catch (err) {
        showToast(err.message, true);
      }
    })
  );

  $('toggle-session-form-btn').addEventListener('click', () => {
    const willOpen = $('session-form').classList.contains('hidden');
    if (willOpen) {
      setModelField('sf-modelTool', state.snap?.settings?.effective?.l2StandardModel || 'Orchestrator (Neon Extra High)');
    }
    $('session-form').classList.toggle('hidden', !willOpen);
  });
  $('cancel-session-form-btn').addEventListener('click', () => $('session-form').classList.add('hidden'));

  $('session-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/sessions/upsert', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          relPath: state.snap.registryRelPath,
          expectedHash: state.snap.hash,
          conversationId: $('sf-id').value.trim(),
          topic: $('sf-topic').value.trim(),
          modelTool: getModelField('sf-modelTool'),
          lockStatus: $('sf-lockStatus').value.trim(),
          status: $('sf-status').value,
          paths: $('sf-paths').value.trim(),
        },
      });
      $('session-form').classList.add('hidden');
      $('session-form').reset();
      setModelField('sf-modelTool', res.snapshot?.settings?.effective?.l2StandardModel || 'Orchestrator (Neon Extra High)');
      render(res.snapshot);
      showToast('已登记独立子任务会话');
    } catch (err) {
      if (err.status === 409 && err.data?.error === 'hash_conflict') {
        $('conflict-banner').classList.remove('hidden');
      }
      showToast(err.message, true);
    }
  });

  // Native inline archive form (replaces WebView-blocked window.prompt)
  $('cancel-archive-form-btn').addEventListener('click', () => {
    $('archive-form').classList.add('hidden');
  });

  $('archive-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const convId = $('af-convId').value.trim();
    if (!convId) return;
    try {
      const res = await api('/api/sessions/archive', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          relPath: state.snap.registryRelPath,
          expectedHash: state.snap.hash,
          conversationId: convId,
          milestone: $('af-milestone').value.trim() || '已完成里程碑',
          summary: $('af-summary').value.trim() || '已完成验证并收口',
        },
      });
      $('archive-form').classList.add('hidden');
      render(res.snapshot);
      showToast(`已归档会话 ${convId.slice(0, 8)}`);
    } catch (err) {
      if (err.status === 409 && err.data?.error === 'hash_conflict') {
        $('conflict-banner').classList.remove('hidden');
      }
      showToast(err.message, true);
    }
  });

  const runProbe = async () => {
    const id = $('probe-id-input').value.trim();
    if (!id) return;
    const seq = ++state.probeSeq;
    const box = $('probe-result');
    box.classList.remove('hidden');
    try {
      const data = await api(`/api/session/inspect?id=${encodeURIComponent(id)}`);
      if (seq !== state.probeSeq) return;
      state.lastProbe = data.status === 'ok' ? data : null;
      if (data.status !== 'ok') {
        box.innerHTML = `<div class="item-meta">状态: ${esc(data.status)} ${data.matches?.length ? `| 匹配: ${esc(data.matches.join(', '))}` : ''}</div>`;
        return;
      }
      const info = data.info || {};
      box.innerHTML = `
        <div><strong>${esc(data.conversationId)}</strong></div>
        <div class="item-meta">目标: ${esc(info.goal || '-')}</div>
        <div class="item-meta">步数: ${esc(info.maxStepIndex || info.lineCount)} | 模型: ${esc(info.lastModel || '-')} | 压缩: ${esc(info.compactions)} 次</div>
        <div class="item-meta">更新: ${esc(info.lastUpdatedAt || '-')} | 状态: ${esc(info.lastStatus || '-')}</div>
        <div class="actions">
          <button type="button" class="btn btn-primary btn-sm enroll-probe-btn">登记到进行中任务</button>
          <button type="button" class="btn btn-ghost btn-sm notify-ctrl-btn" data-id="${esc(data.conversationId)}">发给当前总控</button>
          <button type="button" class="btn btn-ghost btn-sm jump-conv-btn" data-id="${esc(data.conversationId)}">跳转会话</button>
        </div>
      `;
    } catch (err) {
      if (seq === state.probeSeq) {
        box.innerHTML = `<div class="item-meta">${esc(err.message)}</div>`;
      }
    }
  };
  $('probe-btn').addEventListener('click', runProbe);
  $('probe-id-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runProbe();
    }
  });

  $('toggle-queue-form-btn')?.addEventListener('click', () => {
    const formEl = $('queue-form');
    const wasHidden = formEl.classList.contains('hidden');
    const wasEditing = Boolean($('qf-originalId').value);
    if (wasHidden || wasEditing) {
      formEl.reset();
      $('qf-originalId').value = '';
      delete $('qf-route').dataset.userEdited;
      setModelField('qf-route', '常规开发');
      formEl.classList.remove('hidden');
    } else {
      formEl.classList.add('hidden');
    }
  });

  $('queue-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const origVal = $('qf-originalId').value.trim();
      const res = await api('/api/queue/upsert', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          relPath: state.snap.registryRelPath,
          expectedHash: state.snap.hash,
          originalId: origVal || undefined,
          requireNew: !origVal,
          id: $('qf-id').value.trim(),
          summary: $('qf-summary').value.trim(),
          status: $('qf-status').value,
          route: getModelField('qf-route'),
        },
      });
      $('queue-form').reset();
      $('qf-originalId').value = '';
      delete $('qf-route').dataset.userEdited;
      setModelField('qf-route', '常规开发');
      $('queue-form').classList.add('hidden');
      render(res.snapshot);
      showToast('已保存待办任务');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('qf-reset-btn').addEventListener('click', () => {
    $('queue-form').reset();
    $('qf-originalId').value = '';
    delete $('qf-route').dataset.userEdited;
    setModelField('qf-route', '常规开发');
    $('queue-form').classList.add('hidden');
  });

  $('raw-editor').addEventListener('input', () => {
    state.rawDirty = true;
  });

  $('save-raw-btn').addEventListener('click', async () => {
    const reqWs = state.workspace;
    if (!reqWs) return;
    try {
      const res = await api('/api/registry/save', {
        method: 'POST',
        body: {
          workspace: reqWs,
          relPath: state.snap.registryRelPath,
          expectedHash: state.rawBaseHash || state.snap.hash,
          content: $('raw-editor').value,
        },
      });
      if (state.workspace === reqWs) {
        state.rawDirty = false;
        state.rawBaseHash = res.snapshot?.hash || '';
        $('conflict-banner').classList.add('hidden');
        render(res.snapshot);
      }
      showToast('台账已保存');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('reset-raw-btn').addEventListener('click', () => {
    state.rawDirty = false;
    state.rawBaseHash = state.snap?.hash || '';
    if (
      state.snap?.contentOmitted &&
      state.rawFullCache?.workspace === state.workspace &&
      state.rawFullCache?.hash === state.snap?.hash
    ) {
      $('raw-editor').value = state.rawFullCache.content;
    } else {
      $('raw-editor').value = state.snap?.content || '';
      if (state.snap?.contentOmitted) renderRaw(ctx, state.snap);
    }
    $('conflict-banner').classList.add('hidden');
  });

  const handleRollover = (btn) => {
    if (!btn || !state.workspace || !state.snap?.registryExists) return;
    ctx.confirmInline(btn, '确认拆分旧记录?', async () => {
      try {
        const res = await api('/api/registry/rollover-archive', {
          method: 'POST',
          body: {
            workspace: state.workspace,
            relPath: state.snap.registryRelPath,
            expectedHash: state.snap.hash,
            keepCount: 50,
          },
        });
        state.rawFullCache = null;
        render(res.snapshot);
        showToast(
          res.rolledCount > 0
            ? `已将 ${res.rolledCount} 条旧归档迁入 ${res.archiveRelPath}（保留最近 ${res.keptCount} 条）`
            : '当前归档未超过 50 条，无需滚动'
        );
      } catch (err) {
        showToast(err.message, true);
      }
    });
  };
  $('rollover-archive-btn')?.addEventListener('click', () => handleRollover($('rollover-archive-btn')));
  $('rollover-archive-raw-btn')?.addEventListener('click', () => handleRollover($('rollover-archive-raw-btn')));

  $('reload-latest-btn').addEventListener('click', () => {
    const reloadBtn = $('reload-latest-btn');
    const hasUnsavedDraft = state.rawDirty || state.rmL1Dirty;
    const doReload = async () => {
      ['lease-form', 'ctrl-form', 'session-form', 'archive-form', 'rm-node-form', 'rm-ms-form', 'queue-form'].forEach(
        (id) => $(id)?.classList.add('hidden')
      );
      await refresh();
      showToast('已重载外部最新台账与路线图');
    };
    if (hasUnsavedDraft && typeof ctx.confirmInline === 'function') {
      ctx.confirmInline(reloadBtn, '丢弃草稿重载?', doReload);
    } else {
      doReload();
    }
  });
}
