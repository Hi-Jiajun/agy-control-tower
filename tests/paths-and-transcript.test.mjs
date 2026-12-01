import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  findExistingRegistry,
  getWorkspaceSettingsDir,
  isEphemeralSubWorktreePath,
  loadKnownWorkspaces,
  MANAGED_REGISTRY_VIRTUAL_REL,
  PathError,
  recordKnownWorkspace,
  resolveAppDataDirs,
  resolvePluginDataDir,
  resolveRegistryTarget,
} from '../plugin/lib/paths.mjs';
import {
  extractPromptSessionIds,
  hasBoostCommandText,
  hasBoostLeadingCommand,
  hasBoostSlashExpansion,
  hasOutboundAgentApiReport,
  inspectBoostPipeline,
  inspectFullTranscriptForBoostActivation,
  inspectHiddenSurfaces,
  inspectNativeSwarm,
  inspectTranscript,
  loadPluginState,
  resolveBrainTranscript,
  savePluginState,
} from '../plugin/lib/transcript.mjs';
import { evaluateSentinelSweep } from '../plugin/lib/inbox.mjs';
import { makeConvId, makeSandbox, makeTranscriptPath } from './helpers.mjs';

test('resolveAppDataDirs & resolvePluginDataDir prioritize overrides and multi-host dirs without side-effects', () => {
  const sb = makeSandbox();
  try {
    const fakeHome = join(sb.dir, 'home');
    const ideBrain = join(fakeHome, '.gemini', 'antigravity-ide', 'brain');
    const cliBrain = join(fakeHome, '.gemini', 'antigravity-cli', 'brain');
    mkdirSync(ideBrain, { recursive: true });
    mkdirSync(cliBrain, { recursive: true });

    const dirs = resolveAppDataDirs({ env: { HOME: fakeHome } });
    assert.equal(dirs[0], join(fakeHome, '.gemini', 'antigravity-ide'));
    assert.ok(dirs.includes(join(fakeHome, '.gemini', 'antigravity-cli')));

    const hinted = join(cliBrain, makeConvId('b', '2'), '.system_generated', 'logs', 'transcript.jsonl');
    const hintedDirs = resolveAppDataDirs({ env: { HOME: fakeHome }, hintPath: hinted });
    assert.equal(hintedDirs[0], join(fakeHome, '.gemini', 'antigravity-cli'));

    const pData = resolvePluginDataDir({ env: { HOME: fakeHome } });
    assert.equal(pData, join(fakeHome, '.gemini', 'antigravity-ide', 'plugin_data', 'control-tower'));

    const pDataOtherPlugin = resolvePluginDataDir({
      env: { HOME: fakeHome, PLUGIN_DATA: join(sb.dir, 'plugin_data', 'other-plugin') },
    });
    assert.equal(pDataOtherPlugin, join(fakeHome, '.gemini', 'antigravity-ide', 'plugin_data', 'control-tower'));

    const pDataOwned = resolvePluginDataDir({
      env: { HOME: fakeHome, PLUGIN_DATA: join(sb.dir, 'plugin_data', 'control-tower') },
    });
    assert.equal(pDataOwned, join(sb.dir, 'plugin_data', 'control-tower'));

    const pDataExplicit = resolvePluginDataDir({
      env: {
        HOME: fakeHome,
        PLUGIN_DATA: join(sb.dir, 'plugin_data', 'other-plugin'),
        AGY_CONTROL_TOWER_DATA_DIR: join(sb.dir, 'custom-data'),
      },
    });
    assert.equal(pDataExplicit, join(sb.dir, 'custom-data'));
  } finally {
    sb.cleanup();
  }
});

test('resolveRegistryTarget blocks traversal and escaping symlinks', () => {
  const sb = makeSandbox();
  try {
    const ws = join(sb.dir, 'ws');
    const outside = join(sb.dir, 'outside');
    mkdirSync(ws, { recursive: true });
    mkdirSync(outside, { recursive: true });
    const secretFile = join(outside, 'secret.md');
    writeFileSync(secretFile, 'top-secret', 'utf8');

    assert.throws(() => resolveRegistryTarget(ws, '../outside/secret.md', { allowMissing: true }), PathError);

    let fileSymlinkOk = true;
    try {
      symlinkSync(secretFile, join(ws, 'SESSION-REGISTRY.md'));
    } catch (err) {
      if (process.platform === 'win32' && err?.code === 'EPERM') fileSymlinkOk = false;
      else throw err;
    }
    if (fileSymlinkOk) {
      assert.throws(() => resolveRegistryTarget(ws, 'SESSION-REGISTRY.md'), PathError);
      assert.throws(() => findExistingRegistry(ws), PathError);
    }
  } finally {
    sb.cleanup();
  }
});

test('extractPromptSessionIds extracts bare and multi-ID prompts while ignoring code blocks and words', () => {
  const id1 = makeConvId('a', '1', '4', '8', 'b');
  const id2 = makeConvId('c', '2', '4', '9', 'd');

  const rSingle = extractPromptSessionIds(id1);
  assert.equal(rSingle.isSingleBareId, true);
  assert.deepEqual(rSingle.ids, [id1]);

  const rMulti = extractPromptSessionIds(`${id1.slice(0, 8)} 已做完，看看状态并把锁转给 ${id2}`);
  assert.equal(rMulti.isSingleBareId, false);
  assert.deepEqual(rMulti.ids, [id1.slice(0, 8), id2]);

  const rCode = extractPromptSessionIds(
    `请忽略代码块里的 \`\`\`\n${id1}\n\`\`\` 和行内 \`${id2}\` 以及普通单词 Orchestrator`
  );
  assert.deepEqual(rCode.ids, []);
});

test('inspectTranscript reads head/tail on large files, incrementally caches compactions, and enforces LRU', () => {
  const sb = makeSandbox();
  try {
    const appDir = join(sb.dir, 'app');
    const convId = makeConvId('d', '4', '4', '8', 'e');
    const tp = makeTranscriptPath(appDir, convId);

    const lines = [
      JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        content: '<USER_REQUEST>\n实现分段增量扫描\n</USER_REQUEST>',
      }),
    ];
    // Generate > 256KB payload with 2 token-drop compactions
    const filler = 'x'.repeat(1800);
    for (let i = 1; i <= 160; i += 1) {
      let inTok = 50000 + i * 500;
      if (i === 60) inTok = 12000; // compaction 1
      if (i === 120) inTok = 15000; // compaction 2
      lines.push(
        JSON.stringify({
          step_index: i,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-neon-high',
          input_tokens: inTok,
          cache_read_tokens: 0,
          created_at: `2026-11-21T21:00:${String(i % 60).padStart(2, '0')}+08:00`,
          status: 'DONE',
          note: filler,
        })
      );
    }
    writeFileSync(tp, `${lines.join('\n')}\n`, 'utf8');

    const res1 = inspectTranscript(tp);
    assert.equal(res1.info.exists, true);
    assert.equal(res1.info.goal, '实现分段增量扫描');
    assert.equal(res1.info.maxStepIndex, 160);
    assert.equal(res1.info.lineCount, 161);
    assert.equal(res1.info.compactions, 2);
    assert.equal(res1.info.lastModel, 'gemini-4-neon-high');

    // Cache hit with no file changes
    const res2 = inspectTranscript(tp, { cacheEntry: res1.nextCacheEntry });
    assert.equal(res2.info.compactions, 2);
    assert.equal(res2.nextCacheEntry, res1.nextCacheEntry);

    // Append compaction 3 and verify incremental resume updates count
    appendFileSync(
      tp,
      `${JSON.stringify({
        step_index: 161,
        type: 'CHECKPOINT',
        model: 'gemini-4-carbon-high',
        status: 'DONE',
      })}\n`,
      'utf8'
    );
    const res3 = inspectTranscript(tp, { cacheEntry: res2.nextCacheEntry });
    assert.equal(res3.info.maxStepIndex, 161);
    assert.equal(res3.info.lineCount, 162);
    assert.equal(res3.info.lastModel, 'gemini-4-carbon-high');
    assert.equal(res3.info.compactions, 3);

    // Append >64KB tail line with multi-byte UTF-8 and verify telemetry does not blank out
    appendFileSync(
      tp,
      `${JSON.stringify({
        step_index: 162,
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-carbon-high',
        status: 'RUNNING',
        created_at: '2026-11-24T01:00:00Z',
        content: '中文超长输出'.repeat(14000),
      })}\n`,
      'utf8'
    );
    const resBigTail = inspectTranscript(tp, { cacheEntry: res3.nextCacheEntry });
    assert.equal(resBigTail.info.maxStepIndex, 162);
    assert.equal(resBigTail.info.lastModel, 'gemini-4-carbon-high');
    assert.equal(resBigTail.info.lastStatus, 'RUNNING');
    assert.equal(resBigTail.info.lastUpdatedAt, '2026-11-24T01:00:00Z');

    // Dual-model Orchestrator dedup: CHECKPOINT + delayed second-model drop must count as 1 compaction, not 2
    const convDual = makeConvId('e', '5', '4', '8', 'f');
    const dualTp = makeTranscriptPath(appDir, convDual);
    const dualRows = [
      { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\n双层编排器防双计校验\n</USER_REQUEST>' },
      { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', input_tokens: 180000, cache_read_tokens: 0 },
      { step_index: 2, type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-xhigh', input_tokens: 180000, cache_read_tokens: 0 },
      { step_index: 3, type: 'CHECKPOINT', status: 'DONE' },
      { step_index: 4, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', input_tokens: 30000, cache_read_tokens: 0 },
      { step_index: 5, type: 'GENERIC', status: 'DONE' },
      { step_index: 6, type: 'GENERIC', status: 'DONE' },
      { step_index: 7, type: 'GENERIC', status: 'DONE' },
      { step_index: 8, type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-xhigh', input_tokens: 35000, cache_read_tokens: 0 },
      { step_index: 9, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', input_tokens: 180000, cache_read_tokens: 0 },
      { step_index: 10, type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-xhigh', input_tokens: 180000, cache_read_tokens: 0 },
      { step_index: 11, type: 'CHECKPOINT', status: 'DONE' },
      { step_index: 12, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', input_tokens: 30000, cache_read_tokens: 0 },
      { step_index: 13, type: 'GENERIC', status: 'DONE' },
      { step_index: 14, type: 'GENERIC', status: 'DONE' },
      { step_index: 15, type: 'GENERIC', status: 'DONE' },
      { step_index: 16, type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-xhigh', input_tokens: 35000, cache_read_tokens: 0 },
    ];
    writeFileSync(dualTp, `${dualRows.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
    const resDual = inspectTranscript(dualTp);
    assert.equal(resDual.info.goal, '双层编排器防双计校验');
    assert.equal(resDual.info.compactions, 2);
    assert.equal(resDual.nextCacheEntry.accVersion, 2);

    // Stale v1 cache (missing accVersion) recomputes cleanly back down to true count
    const staleCache = {
      ...resDual.nextCacheEntry,
      accVersion: undefined,
      info: { ...resDual.info, compactions: 9 },
      acc: { ...resDual.nextCacheEntry.acc, compactions: 9 },
    };
    const resRecomputed = inspectTranscript(dualTp, { cacheEntry: staleCache });
    assert.equal(resRecomputed.info.compactions, 2);
    assert.equal(resRecomputed.nextCacheEntry.accVersion, 2);

    // 512B head-hash incremental resume preserves goal without re-parsing head
    appendFileSync(dualTp, `${JSON.stringify({ step_index: 17, type: 'GENERIC', status: 'DONE' })}\n`, 'utf8');
    const resDualInc = inspectTranscript(dualTp, { cacheEntry: resDual.nextCacheEntry });
    assert.equal(resDualInc.info.goal, '双层编排器防双计校验');
    assert.equal(resDualInc.info.compactions, 2);

    // Verify prefix resolution
    const resolved = resolveBrainTranscript(convId.slice(0, 8), {
      env: { ANTIGRAVITY_APP_DATA_DIR: appDir },
    });
    assert.equal(resolved.status, 'ok');
    assert.equal(resolved.conversationId, convId);

    // Verify LRU pruning to 200 items
    const dataDir = join(sb.dir, 'pdata');
    const bigCache = {};
    for (let i = 0; i < 230; i += 1) {
      bigCache[`/tmp/p-${i}`] = { updatedAt: i };
    }
    savePluginState(dataDir, { controllers: {}, transcriptCache: bigCache });
    const loaded = loadPluginState(dataDir);
    assert.equal(Object.keys(loaded.transcriptCache).length, 200);
    assert.equal('/tmp/p-229' in loaded.transcriptCache, true);
    assert.equal('/tmp/p-0' in loaded.transcriptCache, false);
  } finally {
    sb.cleanup();
  }
});

test('Managed plugin_data registry, long-report ID filtering, outbound report detection, and native swarm inspection work', () => {
  const sb = makeSandbox();
  try {
    const ws = join(sb.dir, 'ws');
    const dataDir = join(sb.dir, 'pdata');
    const appDir = join(sb.dir, 'app');
    mkdirSync(ws, { recursive: true });

    // Managed registry target
    const managedTarget = resolveRegistryTarget(ws, MANAGED_REGISTRY_VIRTUAL_REL, {
      allowMissing: true,
      dataDir,
    });
    mkdirSync(join(managedTarget, '..'), { recursive: true });
    writeFileSync(managedTarget, '# 台账\n', 'utf8');
    const foundManaged = findExistingRegistry(ws, {
      dataDir,
      workspaceSettings: { registryMode: 'plugin_data' },
    });
    assert.equal(foundManaged?.isManaged, true);
    assert.equal(foundManaged?.relPath, MANAGED_REGISTRY_VIRTUAL_REL);

    // Custom relative path traversal rejection
    assert.throws(
      () => resolveRegistryTarget(ws, '../escape.md', { allowMissing: true, allowCustomRel: true }),
      PathError
    );
    assert.throws(
      () => resolveRegistryTarget(ws, 'notes/not-md.txt', { allowMissing: true, allowCustomRel: true }),
      PathError
    );

    // Long prompt filtering skips incidental 8-char commit sha while keeping full UUID and knownIds
    const idFull = makeConvId('a', '7', '4', '9', 'c');
    const idKnown = makeConvId('b', '8', '4', '1', 'd');
    const padding = '长汇报正文'.repeat(120);
    const longPrompt = `${padding} commit deadbeef 已提交，会话 ${idFull} 与已知前缀 ${idKnown.slice(0, 8)} 完成核查`;
    const rLong = extractPromptSessionIds(longPrompt, { knownIds: [idKnown] });
    assert.deepEqual(rLong.ids, [idFull, idKnown.slice(0, 8)]);

    // Outbound agentapi report detection + native swarm inspection
    const ctrlId = makeConvId('c', '1', '4', '8', 'a');
    const workerId = makeConvId('d', '2', '4', '8', 'b');
    const wLog = makeTranscriptPath(appDir, workerId);
    writeFileSync(
      wLog,
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\nSwarm子任务\n</USER_REQUEST>' }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-neon-high',
          status: 'DONE',
          tool_calls: [{ name: 'run_command', args: { CommandLine: `agentapi send-message ${ctrlId} "[CT_REPORT:DONE] ok"` } }],
        }),
      ].join('\n') + '\n',
      'utf8'
    );
    assert.equal(hasOutboundAgentApiReport(wLog, ctrlId), true);
    assert.equal(hasOutboundAgentApiReport(wLog, makeConvId('9', '9', '9', '9', '9')), false);

    const swarmDir = join(appDir, 'brain', ctrlId, '.system_generated', 'swarm');
    mkdirSync(swarmDir, { recursive: true });
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: '重构集群',
        members: {
          parser: { conversation_id: workerId, model: 'gemini-4-neon-high', role: 'worker' },
          narrator: { conversation_id: '', role: 'narrator', killed: false },
        },
      }),
      'utf8'
    );
    writeFileSync(
      join(swarmDir, 'board.jsonl'),
      `${JSON.stringify({ seq: 1, agent: 'coordinator', text: '@parser 开始', time: '2026-11-22T00:00:00Z' })}\n`,
      'utf8'
    );
    const swarmInfo = inspectNativeSwarm(ctrlId, { env: { ANTIGRAVITY_APP_DATA_DIR: appDir } });
    assert.equal(swarmInfo.active, true);
    assert.equal(swarmInfo.title, '重构集群');
    assert.equal(swarmInfo.members.length, 2);
    assert.equal(swarmInfo.members[0].steps, 1);
    assert.equal(swarmInfo.recentPosts.length, 1);
  } finally {
    sb.cleanup();
  }
});

test('loadKnownWorkspaces & recordKnownWorkspace filter child sub-worktrees unless active seed or initialized', () => {
  const sb = makeSandbox();
  try {
    const dataDir = join(sb.dir, 'plugin-data');
    mkdirSync(dataDir, { recursive: true });
    const parentProj = join(sb.dir, 'projects', 'HomeTheater');
    const subWs = join(parentProj, 'workspaces', 'mitv-oled77');
    const linkedWorktree = join(sb.dir, 'projects', 'wt-feature');
    const standaloneProj = join(sb.dir, 'projects', 'control-tower');
    mkdirSync(join(parentProj, '.git'), { recursive: true });
    mkdirSync(subWs, { recursive: true });
    mkdirSync(linkedWorktree, { recursive: true });
    writeFileSync(join(linkedWorktree, '.git'), 'gitdir: /tmp/repo/.git/worktrees/wt-feature\n', 'utf8');
    mkdirSync(standaloneProj, { recursive: true });

    recordKnownWorkspace(dataDir, parentProj);
    recordKnownWorkspace(dataDir, subWs);
    recordKnownWorkspace(dataDir, linkedWorktree);
    recordKnownWorkspace(dataDir, standaloneProj);

    assert.equal(isEphemeralSubWorktreePath(subWs, { dataDir }), true);
    assert.equal(isEphemeralSubWorktreePath(linkedWorktree, { dataDir }), true);
    assert.equal(isEphemeralSubWorktreePath(standaloneProj, { dataDir }), false);

    const discovered = loadKnownWorkspaces(dataDir, { seedWorkspaces: [standaloneProj] });
    assert.deepEqual(discovered, [standaloneProj, parentProj]);

    // If user directly opens subWs as current workspace, seedWorkspaces keeps it selectable
    const seededSub = loadKnownWorkspaces(dataDir, { seedWorkspaces: [subWs] });
    assert.equal(seededSub[0], subWs);

    // Once subWs explicitly initializes its own Control Tower registry, it becomes a first-class project
    mkdirSync(join(subWs, '.agents'), { recursive: true });
    writeFileSync(join(subWs, '.agents', 'SESSION-REGISTRY.md'), '# Control Tower\n', 'utf8');
    recordKnownWorkspace(dataDir, subWs);
    const afterInit = loadKnownWorkspaces(dataDir, { seedWorkspaces: [standaloneProj] });
    assert.ok(afterInit.includes(subWs));
  } finally {
    sb.cleanup();
  }
});

test('inspectBoostPipeline tracks 2-level nested DeepInvestigator tree and prevents sentinel stuck/done false alarms', () => {
  const sb = makeSandbox();
  try {
    const appDir = join(sb.dir, 'app');
    const dataDir = join(sb.dir, 'plugin-data');
    const ws = join(sb.dir, 'ws-boost');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(ws, { recursive: true });

    const parentId = makeConvId('b', '0', '4', '8', '1');
    const diId = makeConvId('b', '1', '4', '8', '2');
    const l0Id = makeConvId('b', '2', '4', '8', '3');
    const impId = makeConvId('b', '3', '4', '8', '4');

    const nowMs = Date.now();
    const staleParentIso = new Date(nowMs - 25 * 60 * 1000).toISOString();
    const freshChildIso = new Date(nowMs - 90 * 1000).toISOString();

    writeFileSync(
      makeTranscriptPath(appDir, l0Id),
      [
        JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: 'Layer 0 initial deep audit' }),
        JSON.stringify({
          step_index: 12,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-neon-xhigh',
          status: 'DONE',
          created_at: staleParentIso,
          content: '初查已完成',
        }),
      ].join('\n') + '\n',
      'utf8'
    );
    writeFileSync(
      makeTranscriptPath(appDir, impId),
      [
        JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: 'Independent improvement & refutation pass' }),
        JSON.stringify({
          step_index: 18,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-neon-xhigh',
          status: 'RUNNING',
          created_at: freshChildIso,
          content: '正在执行独立复核纠偏',
        }),
      ].join('\n') + '\n',
      'utf8'
    );
    writeFileSync(
      makeTranscriptPath(appDir, diId),
      [
        JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: 'DeepInvestigator root' }),
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-neon-xhigh',
          status: 'RUNNING',
          created_at: staleParentIso,
          tool_calls: [
            { id: 'c1', name: 'invoke_subagent', args: { TypeName: 'DeepInvestigatorWorkerL0', Role: 'Layer 0 Auditor' } },
            { id: 'c2', name: 'invoke_subagent', args: { TypeName: 'DeepInvestigatorImprovementWorker', Role: 'Improvement Verifier' } },
          ],
        }),
        JSON.stringify({ step_index: 3, type: 'TOOL_RESPONSE', tool_call_id: 'c1', status: 'DONE', content: `conversationId: ${l0Id}` }),
        JSON.stringify({ step_index: 4, type: 'TOOL_RESPONSE', tool_call_id: 'c2', status: 'RUNNING', content: `conversationId: ${impId}` }),
      ].join('\n') + '\n',
      'utf8'
    );
    const parentTp = makeTranscriptPath(appDir, parentId);
    writeFileSync(
      parentTp,
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\n/boost 深度攻坚底层驱动边界\n</USER_REQUEST>' }),
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-neon-xhigh',
          status: 'DONE',
          created_at: staleParentIso,
          content: '已委派深度调查代理，正在执行多轮独立复核。',
          tool_calls: [{ id: 'p1', name: 'invoke_subagent', args: { TypeName: 'DeepInvestigator', Role: 'Driver Stack Investigator' } }],
        }),
        JSON.stringify({ step_index: 3, type: 'TOOL_RESPONSE', tool_call_id: 'p1', status: 'RUNNING', content: `conversationId: ${diId}` }),
      ].join('\n') + '\n',
      'utf8'
    );

    const parentRes = inspectTranscript(parentTp);
    assert.equal(parentRes.info.isBoost, true);
    assert.ok(parentRes.info.lastPlannerSummary.includes('已委派深度调查代理'));

    const hidden = inspectHiddenSurfaces(parentId, { env: { ANTIGRAVITY_APP_DATA_DIR: appDir } });
    assert.equal(hidden.subagents.length, 1);
    assert.equal(hidden.subagents[0].isBoost, true);
    assert.equal(hidden.subagents[0].nestedChildren.length, 2);
    assert.equal(hidden.subagents[0].effectiveLastUpdatedAt, freshChildIso);

    const pipe = inspectBoostPipeline(parentId, { env: { ANTIGRAVITY_APP_DATA_DIR: appDir } });
    assert.ok(pipe);
    assert.equal(pipe.active, true);
    assert.equal(pipe.topCount, 1);
    assert.equal(pipe.totalWorkers, 3);
    assert.equal(pipe.runningWorkers, 2);
    assert.equal(pipe.effectiveLastUpdatedAt, freshChildIso);
    assert.deepEqual(
      pipe.stages[0].nestedStages.map((nc) => nc.conversationId).sort(),
      [impId, l0Id].sort(),
      'inspectBoostPipeline nestedStages must expose conversationId for child deduplication'
    );

    // Sentinel must NOT flag worker_stuck OR premature worker_done_unarchived while nested Boost workers are actively running
    const sweep = evaluateSentinelSweep({
      dataDir,
      wsReal: ws,
      activeControllerId: makeConvId('c', '0', '4', '8', '0'),
      activeSessions: [
        {
          conversationId: parentId,
          topic: 'Boost 底层驱动攻坚',
          status: 'ACTIVE',
          telemetry: {
            ...parentRes.info,
            boostPipeline: pipe,
            effectiveLastUpdatedAt: pipe.effectiveLastUpdatedAt,
          },
        },
      ],
      stuckThresholdMin: 15,
      nowMs,
    });
    assert.equal(
      sweep.detected.some((d) => d.kind === 'worker_stuck' || d.kind === 'worker_done_unarchived'),
      false,
      'Active nested Boost pipeline must suppress both worker_stuck and premature worker_done_unarchived'
    );
  } finally {
    sb.cleanup();
  }
});

test('loadKnownWorkspaces filters uninitialized git subdirs and reads settings.json; Boost detects mid-file /boost, response summary, and CodingWorker', () => {
  const sb = makeSandbox('ct-ws-boost-edge-');
  try {
    const dataDir = join(sb.dir, 'plugin_data');
    const appDir = join(sb.dir, 'app');
    const repo = join(sb.dir, 'my-repo');
    const uninitSub = join(repo, 'plugin');
    const uninitDeep = join(repo, 'docs', 'guide');
    const initSub = join(repo, 'sub-pkg');
    const settingsOnlyWs = join(sb.dir, 'settings-only-proj');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(uninitSub, { recursive: true });
    mkdirSync(uninitDeep, { recursive: true });
    mkdirSync(join(initSub, '.agents'), { recursive: true });
    mkdirSync(settingsOnlyWs, { recursive: true });
    writeFileSync(join(initSub, '.agents', 'SESSION-REGISTRY.md'), '# reg\n', 'utf8');

    const settingsMetaDir = getWorkspaceSettingsDir(dataDir, settingsOnlyWs);
    mkdirSync(settingsMetaDir, { recursive: true });
    writeFileSync(
      join(settingsMetaDir, 'settings.json'),
      JSON.stringify({ workspacePath: settingsOnlyWs }),
      'utf8'
    );
    recordKnownWorkspace(dataDir, repo);
    recordKnownWorkspace(dataDir, uninitSub);
    recordKnownWorkspace(dataDir, uninitDeep);
    recordKnownWorkspace(dataDir, initSub);

    const known = loadKnownWorkspaces(dataDir);
    assert.ok(known.includes(repo), 'Repo root should be included');
    assert.ok(known.includes(initSub), 'Initialized subdir with registry should be kept');
    assert.ok(known.includes(settingsOnlyWs), 'Workspace stored only in settings.json should be discovered');
    assert.equal(known.includes(uninitSub), false, 'Uninitialized depth-1 subdir of known git repo should be filtered');
    assert.equal(known.includes(uninitDeep), false, 'Uninitialized depth-2 subdir of known git repo should be filtered');

    // Mid-file /boost in >128KB transcript + response field summary + CodingWorker/ImprovementWorker
    const parentId = makeConvId('9', 'a', '4', '8', '1');
    const cwId = makeConvId('9', 'b', '4', '8', '2');
    const iwId = makeConvId('9', 'c', '4', '8', '3');
    const filler = 'z'.repeat(1600);
    const parentLines = [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '先看下仓库背景' }),
    ];
    for (let i = 1; i <= 30; i += 1) {
      parentLines.push(JSON.stringify({ step_index: i, type: 'PLANNER_RESPONSE', content: filler }));
    }
    parentLines.push(JSON.stringify({ step_index: 31, type: 'USER_INPUT', content: '/boost 深度审计底层驱动' }));
    for (let i = 32; i <= 85; i += 1) {
      parentLines.push(JSON.stringify({ step_index: i, type: 'PLANNER_RESPONSE', content: filler }));
    }
    parentLines.push(
      JSON.stringify({
        step_index: 86,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        response: '核心修复方案已验证并收口。',
        tool_calls: [
          { id: 't1', name: 'invoke_subagent', args: { type_name: 'CodingWorker', role: 'Patch Writer' } },
          { id: 't2', name: 'invoke_subagent', args: { type_name: 'ImprovementWorker', role: 'Refutation Audit' } },
        ],
      }),
      JSON.stringify({ step_index: 87, type: 'TOOL_RESPONSE', tool_call_id: 't1', status: 'DONE', output: `id=${cwId}` }),
      JSON.stringify({ step_index: 88, type: 'TOOL_RESPONSE', tool_call_id: 't2', status: 'RUNNING', output: `id=${iwId}` })
    );
    const parentTp = makeTranscriptPath(appDir, parentId);
    writeFileSync(parentTp, `${parentLines.join('\n')}\n`, 'utf8');
    writeFileSync(
      makeTranscriptPath(appDir, cwId),
      `${JSON.stringify({ step_index: 4, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'patched' })}\n`,
      'utf8'
    );
    writeFileSync(
      makeTranscriptPath(appDir, iwId),
      `${JSON.stringify({ step_index: 6, type: 'PLANNER_RESPONSE', status: 'RUNNING', content: 'auditing' })}\n`,
      'utf8'
    );

    const tel = inspectTranscript(parentTp);
    assert.equal(tel.info.isBoost, true, 'Mid-file /boost beyond 32KB head and before 64KB tail must be detected');
    assert.ok(tel.info.lastPlannerSummary.includes('核心修复方案已验证并收口'));

    const pipe = inspectBoostPipeline(parentId, { env: { ANTIGRAVITY_APP_DATA_DIR: appDir } });
    assert.ok(pipe);
    assert.equal(pipe.topCount, 2);
    assert.equal(pipe.runningWorkers, 1);
    assert.equal(pipe.completedWorkers, 1);
    assert.equal(pipe.active, true);

    // Ordering bug check: parent exists ONLY in settings.json while uninitialized depth-1 & depth-3 subdirs are in recent-workspaces.json
    const settingsOnlyRepo = join(sb.dir, 'settings-parent-repo');
    const deepSub3 = join(settingsOnlyRepo, 'packages', 'core', 'dist');
    const sub1 = join(settingsOnlyRepo, 'scripts');
    mkdirSync(join(settingsOnlyRepo, '.git'), { recursive: true });
    mkdirSync(deepSub3, { recursive: true });
    mkdirSync(sub1, { recursive: true });
    const parentMetaDir = getWorkspaceSettingsDir(dataDir, settingsOnlyRepo);
    mkdirSync(parentMetaDir, { recursive: true });
    writeFileSync(
      join(parentMetaDir, 'settings.json'),
      JSON.stringify({ workspacePath: settingsOnlyRepo }),
      'utf8'
    );
    // Write recent-workspaces.json directly without settingsOnlyRepo so ordering is strictly tested
    writeFileSync(
      join(dataDir, 'recent-workspaces.json'),
      JSON.stringify({ workspaces: [sub1, deepSub3] }),
      'utf8'
    );
    const knownOrdered = loadKnownWorkspaces(dataDir);
    assert.ok(knownOrdered.includes(settingsOnlyRepo), 'Parent from settings.json must be discovered');
    assert.equal(
      knownOrdered.includes(sub1),
      false,
      'Depth-1 subdir must be filtered using settings.json parent even when recent-workspaces.json lacks parent'
    );
    assert.equal(
      knownOrdered.includes(deepSub3),
      false,
      'Depth-3 subdir must be filtered under known git repo'
    );

    // False-positive /boost detection guard: prose mention & [CT_REPORT:BOOST_SYNC] must NOT set isBoost=true
    const proseId = makeConvId('7', '1', '4', '8', 'a');
    const syncCtrlId = makeConvId('7', '2', '4', '8', 'b');
    const taskBoostId = makeConvId('7', '3', '4', '8', 'c');
    const slashExpId = makeConvId('7', '4', '4', '8', 'd');

    const proseTp = makeTranscriptPath(appDir, proseId);
    writeFileSync(
      proseTp,
      `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\n帮我检查一下看板里的 /boost 按钮文案和样式\n</USER_REQUEST>' })}\n`,
      'utf8'
    );
    assert.equal(inspectTranscript(proseTp).info.isBoost, false, 'Mid-sentence /boost mention must not mark session as isBoost');

    const syncCtrlTp = makeTranscriptPath(appDir, syncCtrlId);
    writeFileSync(
      syncCtrlTp,
      `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<SYSTEM_MESSAGE>[CT_REPORT:BOOST_SYNC] 外部 /boost 会话 abcdef12 结论回流</SYSTEM_MESSAGE>' })}\n`,
      'utf8'
    );
    assert.equal(inspectTranscript(syncCtrlTp).info.isBoost, false, 'BOOST_SYNC message must not mark controller as isBoost');

    const taskBoostTp = makeTranscriptPath(appDir, taskBoostId);
    writeFileSync(
      taskBoostTp,
      `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\n**Task**: /boost 请深度排查架构缺陷\n</USER_REQUEST>' })}\n`,
      'utf8'
    );
    const taskBoostInfo = inspectTranscript(taskBoostTp).info;
    assert.equal(taskBoostInfo.boostActivated, false, 'Plain-text **Task**: /boost without slash expansion must NOT claim boostActivated');
    assert.equal(taskBoostInfo.isBoost, false, 'Plain-text **Task**: /boost must NOT fake-green isBoost');
    assert.equal(taskBoostInfo.boostIntended, true, 'Plain-text **Task**: /boost prefix must set boostIntended=true');

    const slashExpTp = makeTranscriptPath(appDir, slashExpId);
    writeFileSync(
      slashExpTp,
      `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '/boost is a [Slash Command] expanding deep investigation workflow' })}\n`,
      'utf8'
    );
    const slashExpInfo = inspectTranscript(slashExpTp).info;
    assert.equal(slashExpInfo.boostActivated, true, 'Slash Command expansion must set boostActivated=true');
    assert.equal(slashExpInfo.isBoost, true, 'Slash Command expansion must set isBoost=true');
    assert.equal(slashExpInfo.boostIntended, false, 'Activated session must keep boostIntended=false');

    // Leading @[Quote] / @mention before /boost (including truncated transcript without closing </USER_REQUEST>)
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n@[Quote] /boost 继续攻坚，解决这个问题\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n@[Quote] is a [Text Bl'),
      true,
      '@[Quote] /boost must be recognized even when ADDITIONAL_METADATA is truncated'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n@[Quote] @[src/app.mjs] /boost 深度排查\n</USER_REQUEST>'),
      true,
      'Multiple leading @[...] mentions before /boost must be recognized'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n@src/lib/boost.mjs /boost 审查协议\n</USER_REQUEST>'),
      true,
      'Leading @mention before /boost must be recognized'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n@[Quote]\n/boost 换行后跟命令'),
      true,
      'Truncated unclosed <USER_REQUEST> with newline after @[Quote] before /boost must be recognized'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n**Task**: @[Quote] /boost 继续攻坚\n</USER_REQUEST>'),
      true,
      '**Task**: @[Quote] /boost must be recognized'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n@[Quote] **Task**: /boost 继续攻坚\n</USER_REQUEST>'),
      true,
      '@[Quote] **Task**: /boost must be recognized'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n@[Quote]/boost 继续攻坚\n</USER_REQUEST>'),
      true,
      'Zero-space closed @[Quote]/boost must be recognized'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n@[Quote]@[src/a.mjs]/boost 继续攻坚\n</USER_REQUEST>'),
      true,
      'Chained zero-space @[...]/boost must be recognized'
    );

    // False-positive guards for leading mentions followed by prose mentioning /boost
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n@[Quote] 请帮我分析一下这里的 /boost 提示词为什么没有生效\n</USER_REQUEST>'),
      false,
      '@[Quote] followed by prose mentioning /boost must NOT match'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n@file/boost 讨论\n</USER_REQUEST>'),
      false,
      'Bare @mention without whitespace before /boost must NOT match'
    );
    assert.equal(
      hasBoostCommandText('帮我修复解析 <USER_REQUEST>/boost foo</USER_REQUEST> 的正则表达式'),
      false,
      'Mid-sentence prose quoting <USER_REQUEST>/boost</USER_REQUEST> must NOT match'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n@file.ts 帮我把里面的 /boost 文案改一下\n</USER_REQUEST>'),
      false,
      '@mention followed by prose mentioning /boost must NOT match'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\nuser@example.com /boost 讨论\n</USER_REQUEST>'),
      false,
      'Email prefix before /boost must NOT match'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n@[Quote] /boosted 按钮样式\n</USER_REQUEST>'),
      false,
      '/boosted word prefix must NOT match'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n@[unclosed /boost 讨论\n</USER_REQUEST>'),
      false,
      'Unclosed @[ mention must NOT match'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n@ /boost 讨论\n</USER_REQUEST>'),
      false,
      'Bare @ followed by space must NOT match'
    );
    assert.equal(
      hasBoostCommandText('<USER_REQUEST>\n这是关于 @[Quote] /boost 的讨论\n</USER_REQUEST>'),
      false,
      'Mid-sentence @[Quote] /boost must NOT match'
    );

    // File-level transcript check + automatic rescan of legacy cached entry lacking boostVer
    const quoteBoostId = makeConvId('7', '5', '4', '8', 'e');
    const quoteBoostTp = makeTranscriptPath(appDir, quoteBoostId);
    writeFileSync(
      quoteBoostTp,
      `${JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        content: '<USER_REQUEST>\n@[Quote] /boost 继续攻坚，解决这个问题\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n@[Quote] is a [Text Bl',
      })}\n`,
      'utf8'
    );
    const quoteFirst = inspectTranscript(quoteBoostTp);
    assert.equal(quoteFirst.info.boostActivated, false, 'Plain @[Quote] /boost without expansion must NOT set boostActivated');
    assert.equal(quoteFirst.info.isBoost, false, 'Plain @[Quote] /boost without expansion must NOT set isBoost');
    assert.equal(quoteFirst.info.boostIntended, true, 'Transcript with @[Quote] /boost must set boostIntended=true');
    assert.equal(quoteFirst.nextCacheEntry.accVersion, 2);
    assert.equal(quoteFirst.nextCacheEntry.boostVer, 3);
    const legacyStaleCache = {
      ...quoteFirst.nextCacheEntry,
      boostVer: 2,
      info: { ...quoteFirst.info, isBoost: true, boostActivated: true, boostIntended: false },
    };
    const quoteRescanned = inspectTranscript(quoteBoostTp, { cacheEntry: legacyStaleCache });
    assert.equal(
      quoteRescanned.info.boostActivated,
      false,
      'Stale boostVer=2 cached entry must rescan and demote plain-text /boost from fake-green to boostIntended'
    );
    assert.equal(
      quoteRescanned.info.boostIntended,
      true,
      'Stale cached entry must rescan and detect @[Quote] /boost as boostIntended'
    );
  } finally {
    sb.cleanup();
  }
});

test('transcript splits boostActivated vs boostIntended and performs bounded transcript_full.jsonl verification on <truncated N bytes>', () => {
  const sb = makeSandbox('ct-boost-trunc-full-');
  try {
    const appDir = join(sb.dir, 'app');

    // 1) Long USER_INPUT with middle <truncated 8870 bytes> in transcript.jsonl, real expansion in sibling transcript_full.jsonl
    const realTruncId = makeConvId('a', '1', '4', '9', '1');
    const realTruncTp = makeTranscriptPath(appDir, realTruncId);
    const realTruncFull = join(dirname(realTruncTp), 'transcript_full.jsonl');
    writeFileSync(
      realTruncTp,
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          content: '<USER_REQUEST>\n/boost 纯文本首轮未激活任务\n</USER_REQUEST>',
        }),
        JSON.stringify({
          step_index: 3,
          type: 'USER_INPUT',
          content:
            '<USER_REQUEST>\n/boost  长提示词真实点选芯片...<truncated 8870 bytes>...结尾约束\n</USER_REQUEST>',
        }),
      ].join('\n') + '\n',
      'utf8'
    );
    // Before transcript_full.jsonl exists -> demoted to boostIntended (never fake-green)
    const beforeFull = inspectTranscript(realTruncTp);
    assert.equal(beforeFull.info.hasTruncatedUserInput, true);
    assert.equal(beforeFull.info.boostActivated, false);
    assert.equal(beforeFull.info.isBoost, false);
    assert.equal(beforeFull.info.boostIntended, true);

    // After transcript_full.jsonl lands (without changing transcript.jsonl size/mtime) -> cache fast-path detects sibling change
    writeFileSync(
      realTruncFull,
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          content: '<USER_REQUEST>\n/boost 纯文本首轮未激活任务\n</USER_REQUEST>',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          content: 'normal reply ' + 'x'.repeat(2048),
        }),
        JSON.stringify({
          step_index: 3,
          type: 'USER_INPUT',
          content:
            '<USER_REQUEST>\n/boost  长提示词真实点选芯片\n' +
            'a'.repeat(4200) +
            '\n/boost is a [Slash Command] expanding deep workflow\n' +
            'b'.repeat(4200),
        }),
      ].join('\n') + '\n',
      'utf8'
    );
    const afterFull = inspectTranscript(realTruncTp, { cacheEntry: beforeFull.nextCacheEntry });
    assert.equal(afterFull.info.boostActivated, true, 'Must promote to boostActivated via sibling transcript_full.jsonl');
    assert.equal(afterFull.info.isBoost, true);
    assert.equal(afterFull.info.boostIntended, false);
    assert.equal(hasBoostSlashExpansion('/boost is a [Slash Command]'), true);
    assert.equal(hasBoostLeadingCommand('<USER_REQUEST>\n/boost test\n</USER_REQUEST>'), true);

    // 2) False-positive guard: TOOL_RESPONSE / PLANNER_RESPONSE containing literal "/boost is a [Slash Command]" must NOT trigger boostActivated
    const sourceTalkId = makeConvId('a', '2', '4', '9', '2');
    const sourceTalkTp = makeTranscriptPath(appDir, sourceTalkId);
    const sourceTalkFull = join(dirname(sourceTalkTp), 'transcript_full.jsonl');
    writeFileSync(
      sourceTalkTp,
      `${JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        content: '<USER_REQUEST>\n/boost 仅纯文本输入 <truncated 4096 bytes> 尾部\n</USER_REQUEST>',
      })}\n`,
      'utf8'
    );
    writeFileSync(
      sourceTalkFull,
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          content: '<USER_REQUEST>\n/boost 仅纯文本输入 ' + 'p'.repeat(4096) + ' 尾部\n</USER_REQUEST>',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'TOOL_RESPONSE',
          content: 'const RE = "/boost is a [Slash Command]"; ' + 'q'.repeat(120000),
        }),
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          content: 'We checked <command-name>/boost</command-name> inside transcript.mjs.',
        }),
      ].join('\n') + '\n',
      'utf8'
    );
    const talkRes = inspectTranscript(sourceTalkTp);
    assert.equal(talkRes.info.boostActivated, false, 'TOOL_RESPONSE/PLANNER_RESPONSE mentions must NOT activate boost');
    assert.equal(talkRes.info.boostIntended, true, 'Plain-text leading /boost should remain boostIntended');

    // 3) Oversized USER_INPUT line streaming across maxLineBytes boundary with JSON-escaped \/boost
    const hugeLineId = makeConvId('a', '3', '4', '9', '3');
    const hugeLineTp = makeTranscriptPath(appDir, hugeLineId);
    const hugeLineFull = join(dirname(hugeLineTp), 'transcript_full.jsonl');
    writeFileSync(
      hugeLineTp,
      `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'prefix <truncated 20000 bytes> suffix' })}\n`,
      'utf8'
    );
    const escapedLine = `{"step_index":0,"type":"USER_INPUT","content":"${'m'.repeat(20000)}<command-name>\\/boost<\\/command-name>${'n'.repeat(20000)}"}\n`;
    writeFileSync(hugeLineFull, escapedLine, 'utf8');
    const streamCheck = inspectFullTranscriptForBoostActivation(hugeLineTp, { maxLineBytes: 4096 });
    assert.equal(streamCheck.activated, true, 'Single-chunk USER_INPUT line > maxLineBytes must detect escaped expansion marker');

    // 3b) Multi-chunk (>64KB) USER_INPUT line where expansion marker spans exact 64KB chunk boundary
    const marker = '/boost is a [Slash Command]';
    const prefixHdr = '{"step_index":0,"type":"USER_INPUT","content":"';
    const padBeforeBoundary = 65536 - prefixHdr.length - 10;
    const crossChunkLine = `${prefixHdr}${'k'.repeat(padBeforeBoundary)}${marker}${'r'.repeat(8192)}"}\n`;
    writeFileSync(hugeLineFull, crossChunkLine, 'utf8');
    const crossCheck = inspectFullTranscriptForBoostActivation(hugeLineTp, { maxLineBytes: 4096 });
    assert.equal(crossCheck.activated, true, 'Multi-chunk USER_INPUT line with marker split across 64KB boundary must be detected');

    // 4) Unactivated plain-text /boost session invoking ordinary research subagent must NOT synthesize boostPipeline
    const plainParentId = makeConvId('a', '4', '4', '9', '4');
    const normalChildId = makeConvId('a', '5', '4', '9', '5');
    writeFileSync(
      makeTranscriptPath(appDir, normalChildId),
      `${JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'search ok' })}\n`,
      'utf8'
    );
    writeFileSync(
      makeTranscriptPath(appDir, plainParentId),
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\n/boost 纯文本未激活\n</USER_REQUEST>' }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          tool_calls: [{ id: 'r1', name: 'invoke_subagent', args: { TypeName: 'research', Role: 'Reader' } }],
        }),
        JSON.stringify({ step_index: 2, type: 'TOOL_RESPONSE', tool_call_id: 'r1', status: 'DONE', content: `id=${normalChildId}` }),
      ].join('\n') + '\n',
      'utf8'
    );
    assert.equal(
      inspectBoostPipeline(plainParentId, { env: { ANTIGRAVITY_APP_DATA_DIR: appDir } }),
      null,
      'Unactivated plain-text /boost calling ordinary research subagent must NOT produce a fake boostPipeline'
    );

    // 5) Symlink escape guard on sibling transcript_full.jsonl
    const symId = makeConvId('a', '6', '4', '9', '6');
    const symTp = makeTranscriptPath(appDir, symId);
    const outsideFile = join(sb.dir, 'outside-secret.jsonl');
    writeFileSync(
      outsideFile,
      `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '/boost is a [Slash Command]' })}\n`,
      'utf8'
    );
    writeFileSync(
      symTp,
      `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '/boost <truncated 128 bytes>' })}\n`,
      'utf8'
    );
    symlinkSync(outsideFile, join(dirname(symTp), 'transcript_full.jsonl'));
    const symInfo = inspectTranscript(symTp).info;
    assert.equal(symInfo.boostActivated, false, 'Symlinked transcript_full.jsonl escaping logs dir must be rejected');
    assert.equal(symInfo.boostIntended, true);

    // 6) Oversized USER_INPUT with Go JSON \u003c / \u003e Unicode escapes in stream_user_input mode
    const unicodeLine = `{"step_index":0,"type":"USER_INPUT","content":"${'u'.repeat(6000)}\\u003ccommand-name\\u003e/boost\\u003c/command-name\\u003e"}\n`;
    writeFileSync(hugeLineFull, unicodeLine, 'utf8');
    assert.equal(
      inspectFullTranscriptForBoostActivation(hugeLineTp, { maxLineBytes: 4096 }).activated,
      true,
      'Oversized USER_INPUT line with \\u003c/\\u003e Unicode escapes must be detected'
    );

    // 7) Oversized USER_INPUT where "type":"USER_INPUT" appears AFTER "content" (single-chunk & multi-chunk >64KB)
    writeFileSync(
      hugeLineFull,
      `{"content":"${'p'.repeat(6000)}/boost is a [Slash Command]","type":"USER_INPUT"}\n`,
      'utf8'
    );
    assert.equal(
      inspectFullTranscriptForBoostActivation(hugeLineTp, { maxLineBytes: 4096 }).activated,
      true,
      'Single-chunk oversized USER_INPUT with type after content must be detected'
    );
    writeFileSync(
      hugeLineFull,
      `{"content":"${'p'.repeat(70000)}/boost is a [Slash Command]${'q'.repeat(4000)}","type":"USER_INPUT"}\n`,
      'utf8'
    );
    assert.equal(
      inspectFullTranscriptForBoostActivation(hugeLineTp, { maxLineBytes: 4096 }).activated,
      true,
      'Multi-chunk (>64KB) oversized USER_INPUT with type after content must be detected'
    );

    // 8) Oversized TOOL_RESPONSE with nested {"type":"USER_INPUT"} before top-level "type":"TOOL_RESPONSE" must NOT false-positive
    writeFileSync(
      hugeLineFull,
      `{"meta":{"type":"USER_INPUT"},"type":"TOOL_RESPONSE","content":"${'t'.repeat(6000)}/boost is a [Slash Command]"}\n`,
      'utf8'
    );
    assert.equal(
      inspectFullTranscriptForBoostActivation(hugeLineTp, { maxLineBytes: 4096 }).activated,
      false,
      'Nested {"type":"USER_INPUT"} inside TOOL_RESPONSE must NOT cause false-positive boostActivated'
    );

    // 9) Confirmed USER_INPUT line straddling headEnd boundary with marker before headEnd
    const straddleLine = `{"step_index":0,"type":"USER_INPUT","content":"${'a'.repeat(65300)}/boost is a [Slash Command]${'b'.repeat(12000)}"}\n`;
    writeFileSync(
      hugeLineFull,
      `${straddleLine}{"step_index":1,"type":"TOOL_RESPONSE","content":"${'z'.repeat(180000)}"}\n`,
      'utf8'
    );
    assert.equal(
      inspectFullTranscriptForBoostActivation(hugeLineTp, { maxScanBytes: 131072, headBytes: 65536 }).activated,
      true,
      'Confirmed USER_INPUT line straddling headEnd must check already-read prefix'
    );
  } finally {
    sb.cleanup();
  }
});
