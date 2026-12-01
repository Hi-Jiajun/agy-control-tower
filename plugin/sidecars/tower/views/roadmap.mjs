import {
  escHtml as esc,
  formatCollabLabel,
  formatIsolationLabel,
  formatModelDisplay,
  formatRoadmapStatusBadge,
} from '../ui-logic.mjs';

export function renderRoadmap(ctx, snap) {
  const { $, state, setHtmlIfChanged } = ctx;
  const rm = snap.roadmap || { exists: false };
  $('rm-empty').classList.toggle('hidden', Boolean(rm.exists));
  $('rm-body').classList.toggle('hidden', !rm.exists);
  if (!rm.exists) return;

  $('rm-storage-badge').textContent = rm.isManaged ? '插件目录托管' : '保存在项目目录';
  if (!state.rmL1Dirty && document.activeElement !== $('rm-l1-editor')) {
    $('rm-l1-editor').value = rm.l1Content || '';
    state.rmL1BaseHash = rm.l1Hash || '';
  }

  const graph = rm.graph || {
    milestoneStats: [],
    overlaps: [],
    nodes: [],
    counts: { total: 0, done: 0, ready: 0 },
  };
  const msBox = $('rm-milestones-list');
  if (graph.milestoneStats.length === 0) {
    setHtmlIfChanged(msBox, '<p class="empty-inline">暂无里程碑记录</p>');
  } else {
    setHtmlIfChanged(
      msBox,
      graph.milestoneStats
        .map((m) => {
          const pct = Math.min(100, Math.max(0, Number(m.pct) || 0));
          return `
          <div class="item-box">
            <div class="card-head">
              <strong>${esc(m.id)} | ${esc(m.title)}</strong>
              <span class="badge ${pct === 100 ? 'badge-ok' : 'badge-muted'}">${esc(m.done)}/${esc(m.total)} (${esc(pct)}%)</span>
            </div>
            <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
            <div class="item-meta">完成标准: ${esc(m.dod || '-')} | 就绪 ${esc(m.ready)} / 进行中 ${esc(m.active)} / 等待前置 ${esc(m.blocked)}</div>
          </div>
        `;
        })
        .join('')
    );
  }

  const overlaps = graph.overlaps || [];
  const bannerAlerts = [];
  if (graph.hasCycle) {
    bannerAlerts.push(`检测到依赖环路 (${(graph.cycleNodes || []).join(' -> ')})`);
  }
  if (overlaps.length > 0) {
    bannerAlerts.push(
      `目录冲突提醒 (${overlaps.length} 组): ${overlaps
        .map((o) => `${o.nodeA}/${o.nodeB} [${o.paths.join(', ')}]`)
        .join('；')}`
    );
  }
  $('rm-overlap-banner').classList.toggle('hidden', bannerAlerts.length === 0);
  if (bannerAlerts.length > 0) {
    $('rm-overlap-text').textContent = bannerAlerts.join(' | ');
  }

  $('rm-nodes-badge').textContent =
    snap.roadmap.l2Exists === false && graph.counts.total === 0
      ? '仅总目标 (待拆子任务)'
      : `${graph.counts.done}/${graph.counts.total} | 就绪 ${graph.counts.ready}`;
  const nodesBox = $('rm-nodes-list');
  if (graph.nodes.length === 0) {
    setHtmlIfChanged(nodesBox, '<p class="empty-inline">暂无子任务，点击右上角「+ 新增子任务」开始拆分。</p>');
    return;
  }
  const nodesHtml = graph.nodes
    .map((n) => {
      const st = formatRoadmapStatusBadge(n.effectiveStatus);
      const depsLine =
        n.missingDeps?.length > 0
          ? `缺失前置: ${n.missingDeps.join(', ')}`
          : n.unmetDeps?.length > 0
            ? `阻塞前置: ${n.unmetDeps.join(', ')}`
            : n.dependsOn?.length > 0
              ? `前置已满足: ${n.dependsOn.join(', ')}`
              : '无前置依赖';
      const ownLine = n.ownership?.length > 0 ? n.ownership.join(', ') : '未限定';
      const isDone = n.status === 'done' || n.status === 'verified';
      const isBlocked = n.effectiveStatus === 'blocked';
      const hf = n.handoff || { exists: false };
      const handoffBlock = hf.exists
        ? `
          <details class="handoff-details">
            <summary>交接单已生成: ${esc(hf.relPath)} (${esc(hf.bytes)}B)</summary>
            <pre class="handoff-preview">${esc(hf.preview)}</pre>
          </details>
        `
        : '';
      return `
        <div class="item-box" data-node-status="${esc(n.effectiveStatus || 'planned')}">
          <div class="card-head">
            <strong>${esc(n.id)} | ${esc(n.title)}</strong>
            <span class="badge ${st.badgeClass}">${esc(st.text)}</span>
          </div>
          <div class="item-meta">${esc(n.milestoneId)} / ${esc(n.epic)} | ${esc(formatIsolationLabel(n.isolation))} | ${esc(formatCollabLabel(n.collaboration))}</div>
          <div class="item-meta">负责目录: ${esc(ownLine)} | ${esc(depsLine)}</div>
          <div class="item-meta">验收: ${esc(n.acceptance || '-')} | 模型: ${esc(formatModelDisplay(n.recommendedModel))}</div>
          ${handoffBlock}
          <div class="actions">
            ${!isDone ? `<button type="button" class="btn btn-primary btn-sm rm-dispatch-hidden-btn" data-id="${esc(n.id)}" ${isBlocked ? 'disabled title="前置依赖尚未完成，暂不可直接启动"' : ''}>交总控后台执行</button>` : ''}
            ${!isDone ? `<button type="button" class="btn btn-ghost btn-sm rm-dispatch-boost-btn" data-id="${esc(n.id)}" ${isBlocked ? 'disabled title="前置依赖尚未完成，暂不可直接攻坚"' : 'title="默认投递 [CT_BOOST_DISPATCH] 给现役总控无人值守执行；无总控时自动预建空白窗口"'}>/boost 深度攻坚</button>` : ''}
            ${!isDone ? `<button type="button" class="btn btn-ghost btn-sm rm-draft-boost-btn" data-id="${esc(n.id)}" ${isBlocked ? 'disabled title="前置依赖尚未完成，暂不可直接攻坚"' : 'title="调用官方 CreateConversation 预建空白窗口并复制纯净正文，打开后输入 / 手选 boost 芯片"'}>空白 /boost 窗</button>` : ''}
            ${!isDone ? `<button type="button" class="btn btn-ghost btn-sm rm-fill-dispatch-btn" data-id="${esc(n.id)}">新建独立窗口</button>` : ''}
            <button type="button" class="btn btn-ghost btn-sm rm-copy-contract-btn" data-id="${esc(n.id)}">复制任务说明</button>
            ${!isDone ? `<button type="button" class="btn btn-ghost btn-sm rm-mark-done-btn" data-id="${esc(n.id)}">标为完成</button>` : ''}
            ${n.linkedConvId ? `<button type="button" class="btn btn-ghost btn-sm jump-conv-btn" data-id="${esc(n.linkedConvId)}">打开会话</button>` : ''}
            <button type="button" class="btn btn-ghost btn-sm rm-edit-node-btn" data-id="${esc(n.id)}">编辑</button>
            <button type="button" class="btn btn-danger btn-sm rm-del-node-btn" data-id="${esc(n.id)}">删除</button>
          </div>
        </div>
      `;
    })
    .join('');
  setHtmlIfChanged(nodesBox, nodesHtml);
}

export function bindRoadmapEvents(ctx) {
  const { $, state, api, render, showToast, setModelField, getModelField } = ctx;

  $('rm-init-ws-btn').addEventListener('click', async () => {
    if (!state.workspace) return;
    try {
      const res = await api('/api/roadmap/init', {
        method: 'POST',
        body: { workspace: state.workspace, storageMode: 'workspace' },
      });
      render(res.snapshot);
      showToast('已在项目目录创建路线图');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('rm-init-managed-btn').addEventListener('click', async () => {
    if (!state.workspace) return;
    try {
      const res = await api('/api/roadmap/init', {
        method: 'POST',
        body: { workspace: state.workspace, storageMode: 'plugin_data' },
      });
      render(res.snapshot);
      showToast('已创建插件独立托管路线图');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('rm-l1-editor').addEventListener('input', () => {
    state.rmL1Dirty = true;
  });
  $('rm-toggle-l1-btn').addEventListener('click', () => $('rm-l1-wrap').classList.toggle('hidden'));
  $('rm-toggle-ms-form-btn').addEventListener('click', () => $('rm-ms-form').classList.toggle('hidden'));
  $('rm-ms-cancel-btn').addEventListener('click', () => $('rm-ms-form').classList.add('hidden'));
  $('rm-toggle-node-form-btn').addEventListener('click', () => {
    const formEl = $('rm-node-form');
    const wasHidden = formEl.classList.contains('hidden');
    const wasEditing = Boolean($('rnf-originalId').value);
    if (wasHidden || wasEditing) {
      formEl.reset();
      $('rnf-originalId').value = '';
      setModelField('rnf-model', state.snap?.settings?.effective?.l2StandardModel || 'Orchestrator (Neon Extra High)');
      formEl.classList.remove('hidden');
    } else {
      formEl.classList.add('hidden');
    }
  });
  $('rm-node-cancel-btn').addEventListener('click', () => {
    $('rm-node-form').reset();
    $('rnf-originalId').value = '';
    setModelField('rnf-model', state.snap?.settings?.effective?.l2StandardModel || 'Orchestrator (Neon Extra High)');
    $('rm-node-form').classList.add('hidden');
  });

  $('rm-l1-save-btn').addEventListener('click', async () => {
    const reqWs = state.workspace;
    if (!reqWs) return;
    try {
      const res = await api('/api/roadmap/l1/save', {
        method: 'POST',
        body: {
          workspace: reqWs,
          content: $('rm-l1-editor').value,
          expectedL1Hash: state.rmL1BaseHash || state.snap?.roadmap?.l1Hash || '',
        },
      });
      if (state.workspace === reqWs) {
        state.rmL1Dirty = false;
        state.rmL1BaseHash = res.snapshot?.roadmap?.l1Hash || '';
        render(res.snapshot);
      }
      showToast('已保存项目总目标文档');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('rm-ms-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.workspace) return;
    try {
      const res = await api('/api/roadmap/milestone/upsert', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          expectedL2Hash: state.snap?.roadmap?.l2Hash || '',
          id: $('rms-id').value.trim(),
          title: $('rms-title').value.trim(),
          dod: $('rms-dod').value.trim(),
          status: $('rms-status').value,
        },
      });
      $('rm-ms-form').reset();
      $('rm-ms-form').classList.add('hidden');
      render(res.snapshot);
      showToast('已保存阶段里程碑');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('rm-node-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.workspace) return;
    try {
      const origId = $('rnf-originalId').value;
      const res = await api('/api/roadmap/node/upsert', {
        method: 'POST',
        body: {
          workspace: state.workspace,
          expectedL2Hash: state.snap?.roadmap?.l2Hash || '',
          originalId: origId || undefined,
          requireNew: !origId,
          id: $('rnf-id').value.trim(),
          milestoneId: $('rnf-milestoneId').value.trim() || 'M1',
          title: $('rnf-title').value.trim(),
          epic: $('rnf-epic').value.trim() || 'Core',
          status: $('rnf-status').value,
          isolation: $('rnf-isolation').value,
          collaboration: $('rnf-collaboration').value,
          dependsOn: $('rnf-dependsOn').value.trim(),
          ownership: $('rnf-ownership').value.trim(),
          recommendedModel: getModelField('rnf-model'),
          acceptance: $('rnf-acceptance').value.trim(),
        },
      });
      $('rm-node-form').reset();
      $('rnf-originalId').value = '';
      setModelField('rnf-model', res.snapshot?.settings?.effective?.l2StandardModel || 'Orchestrator (Neon Extra High)');
      $('rm-node-form').classList.add('hidden');
      render(res.snapshot);
      showToast('已保存路线图分支节点');
    } catch (err) {
      showToast(err.message, true);
    }
  });
}
