import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { createServer as createHttp2Server } from 'node:http2';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { loadWorkspaceInbox, recordControllerFocus, setDeferredReceipt } from '../plugin/lib/inbox.mjs';
import { appendFlightEvent } from '../plugin/lib/logger.mjs';
import { MANAGED_REGISTRY_VIRTUAL_REL, sha256 } from '../plugin/lib/paths.mjs';
import { updatePluginState } from '../plugin/lib/transcript.mjs';
import {
  buildDispatchPayload,
  buildDraftConversationTitle,
  hasModelToolBoostTag,
} from '../plugin/sidecars/tower/lib/agentapi.mjs';
import {
  callConversationServiceRpc,
  createConversationViaLs,
} from '../plugin/sidecars/tower/lib/ls-rpc.mjs';
import { ControlTowerServer } from '../plugin/sidecars/tower/main.mjs';
import {
  clearBoostDiscoveryCache,
  isBoostTitle,
  listRecentConversationsFromLs,
  normalizeLsBaseUrl,
} from '../plugin/sidecars/tower/routes/boost.mjs';
import { makeConvId, makeSandbox, makeTranscriptPath } from './helpers.mjs';

test('Sidecar enforces token auth, zero-write GET, CRUD, 3-tier settings, managed registry, and controlled dispatch', async () => {
  const sb = makeSandbox();
  const prevEnv = { ...process.env };
  let server;
  try {
    const ws = join(sb.dir, 'ws');
    const wsClean = join(sb.dir, 'ws_clean');
    const appDir = join(sb.dir, 'app');
    const dataDir = join(sb.dir, 'plugin_data');
    const cfgDir = join(sb.dir, 'agy_config');
    mkdirSync(ws, { recursive: true });
    mkdirSync(wsClean, { recursive: true });
    mkdirSync(join(appDir, 'brain'), { recursive: true });
    mkdirSync(join(cfgDir, 'projects'), { recursive: true });

    const sidecarDummyProjId = makeConvId('0', 'e', '4', 'a', '1');
    const realWsProjId = makeConvId('7', '5', '4', 'b', '2');
    const cleanWsProjId = makeConvId('1', 'e', '4', '9', '3');
    const umbrellaProjId = makeConvId('b', '1', '4', '8', '4');
    writeFileSync(
      join(cfgDir, 'projects', `${sidecarDummyProjId}.json`),
      JSON.stringify({
        id: sidecarDummyProjId,
        name: 'control-tower/tower',
        projectResources: {},
        sidecar: { sidecarId: 'control-tower/tower' },
      }),
      'utf8'
    );
    writeFileSync(
      join(cfgDir, 'projects', `${umbrellaProjId}.json`),
      JSON.stringify({
        id: umbrellaProjId,
        name: 'UmbrellaMultiRoot',
        projectResources: {
          resources: [
            { folderUri: pathToFileURL(sb.dir).href },
            { folderUri: pathToFileURL(ws).href },
            { folderUri: pathToFileURL(wsClean).href },
          ],
        },
      }),
      'utf8'
    );
    writeFileSync(
      join(cfgDir, 'projects', `${realWsProjId}.json`),
      JSON.stringify({
        id: realWsProjId,
        name: 'ws',
        projectResources: {
          resources: [{ gitFolder: { folderUri: pathToFileURL(ws).href, defaultBranch: 'main' } }],
        },
      }),
      'utf8'
    );
    writeFileSync(
      join(cfgDir, 'projects', `${cleanWsProjId}.json`),
      JSON.stringify({
        id: cleanWsProjId,
        name: 'ws_clean',
        projectResources: {
          resources: [{ folderUri: pathToFileURL(wsClean).href }],
        },
      }),
      'utf8'
    );

    const ctrlId = makeConvId('c', '1', '4', '8', 'a');
    const workerId = makeConvId('a', '9', '4', '8', 'f');
    const dispatchedId = makeConvId('f', '8', '4', '8', 'd');
    const tp = makeTranscriptPath(appDir, workerId);
    writeFileSync(
      tp,
      `${JSON.stringify({
        step_index: 5,
        type: 'USER_INPUT',
        content: '<USER_REQUEST>\nSidecar探针目标\n</USER_REQUEST>',
        model: 'gemini-4-hydrogen-high',
      })}\n`,
      'utf8'
    );

    // Native swarm fixture for active controller
    const swarmDir = join(appDir, 'brain', ctrlId, '.system_generated', 'swarm');
    mkdirSync(swarmDir, { recursive: true });
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Sidecar Swarm',
        members: {
          coder: { conversation_id: workerId, model: 'gemini-4-hydrogen-high', role: 'worker' },
        },
      }),
      'utf8'
    );
    writeFileSync(
      join(swarmDir, 'board.jsonl'),
      `${JSON.stringify({ seq: 1, agent: 'coordinator', text: '@coder go', time: '2026-11-22T00:00:00Z' })}\n`,
      'utf8'
    );

    // Mock agentapi executable supporting get-conversation-metadata, send-message, and new-conversation
    const mockExe = join(sb.dir, 'mock-agentapi.mjs');
    const mockLog = join(sb.dir, 'agentapi-calls.json');
    writeFileSync(
      mockExe,
      `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
writeFileSync(
  ${JSON.stringify(mockLog)},
  JSON.stringify({ args, envProjectId: process.env.ANTIGRAVITY_PROJECT_ID || '', cwd: process.cwd() }),
  'utf8'
);
if (args[0] === 'get-conversation-metadata') {
  const cid = args[1] || '';
  if (cid === ${JSON.stringify(ctrlId)}) {
    process.stdout.write(JSON.stringify({
      response: {
        conversationMetadata: {
          metadata: {
            projectId: ${JSON.stringify(realWsProjId)},
            workspaceUris: [${JSON.stringify(pathToFileURL(ws).href)}],
          },
        },
      },
    }));
  } else {
    process.stdout.write(JSON.stringify({ response: {} }));
  }
} else if (args.includes('new-conversation')) {
  process.stdout.write(JSON.stringify({
    ok: true,
    conversationId: ${JSON.stringify(dispatchedId)},
    envProjectId: process.env.ANTIGRAVITY_PROJECT_ID || '',
    forwarded: args,
  }));
} else {
  process.stdout.write(JSON.stringify({ ok: true, forwarded: args }));
}
`,
      'utf8'
    );
    chmodSync(mockExe, 0o755);

    const token = 'test-sidecar-token';
    process.env.AGY_CONFIG_DIR = cfgDir;
    process.env.AGY_CONTROL_TOWER_DATA_DIR = dataDir;
    process.env.ANTIGRAVITY_APP_DATA_DIR = appDir;
    process.env.ANTIGRAVITY_AGENTAPI_EXE = mockExe;
    process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '19876';
    process.env.ANTIGRAVITY_PROJECT_ID = sidecarDummyProjId;
    delete process.env.ANTIGRAVITY_LS_ADDRESS;
    delete process.env.ANTIGRAVITY_CSRF_TOKEN;

    server = new ControlTowerServer({ port: 0, token });
    const { port } = await server.start();
    const base = `http://127.0.0.1:${port}`;

    async function req(method, path, body = undefined, useToken = true) {
      const headers = {};
      if (useToken) headers['x-sidecar-token'] = token;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${base}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let data = text;
      try {
        data = JSON.parse(text);
      } catch {
        // plain asset
      }
      return { status: res.status, data };
    }

    // 1) Static assets accessible without token + include defense-in-depth security headers
    const rootAssetRes = await fetch(`${base}/`);
    assert.equal(rootAssetRes.status, 200);
    assert.equal(rootAssetRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(rootAssetRes.headers.get('referrer-policy'), 'no-referrer');
    await rootAssetRes.text();
    assert.equal((await req('GET', '/styles.css', undefined, false)).status, 200);
    assert.equal((await req('GET', '/app.js', undefined, false)).status, 200);
    assert.equal((await req('GET', '/preload.js', undefined, false)).status, 200);

    // 2) Both GET and POST /api/* + /_sidecar/* require valid token -> 401 without token
    assert.equal((await req('GET', `/api/snapshot?workspace=${encodeURIComponent(ws)}`, undefined, false)).status, 401);
    assert.equal((await req('GET', `/api/settings?workspace=${encodeURIComponent(ws)}`, undefined, false)).status, 401);
    assert.equal((await req('GET', `/api/session/inspect?id=${workerId.slice(0, 8)}`, undefined, false)).status, 401);
    assert.equal((await req('POST', '/api/registry/init', { workspace: ws }, false)).status, 401);
    assert.equal((await req('POST', '/_sidecar/send-message', { conversationId: ctrlId, message: 'hi' }, false)).status, 401);

    // 2b) Strict Origin, Sec-Fetch-Site, and DNS-rebinding Host guards block subdomain/rebind attacks
    async function rawHttpStatus(path, { method = 'GET', headers = {}, body = '' } = {}) {
      return await new Promise((resolveStatus, rejectErr) => {
        const r = httpRequest(
          { hostname: '127.0.0.1', port, path, method, headers },
          (resp) => {
            resp.resume();
            resp.on('end', () => resolveStatus(resp.statusCode));
          }
        );
        r.on('error', rejectErr);
        if (body) r.write(body);
        r.end();
      });
    }
    assert.equal(
      await rawHttpStatus('/api/registry/init', {
        method: 'POST',
        headers: {
          'x-sidecar-token': token,
          Origin: 'http://127.0.0.1.evil.example',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ workspace: ws }),
      }),
      403
    );
    assert.equal(
      await rawHttpStatus('/api/registry/init', {
        method: 'POST',
        headers: {
          'x-sidecar-token': token,
          Origin: 'http://localhost.evil.example:8080',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ workspace: ws }),
      }),
      403
    );
    assert.equal(
      await rawHttpStatus(`/api/snapshot?workspace=${encodeURIComponent(ws)}`, {
        method: 'GET',
        headers: { 'x-sidecar-token': token, 'Sec-Fetch-Site': 'cross-site' },
      }),
      403
    );
    assert.equal(
      await rawHttpStatus(`/api/snapshot?workspace=${encodeURIComponent(ws)}`, {
        method: 'GET',
        headers: { Host: 'rebind.evil.example', 'x-sidecar-token': token },
      }),
      403
    );
    assert.equal(
      await rawHttpStatus(`/api/snapshot?workspace=${encodeURIComponent(ws)}`, {
        method: 'GET',
        headers: { 'x-sidecar-token': token, Origin: 'vscode-webview://aux-pane' },
      }),
      200
    );

    // 3) GET /api/snapshot & GET /api/settings are strictly read-only (zero disk writes)
    const snapBefore = await req('GET', `/api/snapshot?workspace=${encodeURIComponent(ws)}`);
    assert.equal(snapBefore.status, 200);
    assert.equal(snapBefore.data.registryExists, false);
    assert.equal(snapBefore.data.settings.effective.controllerCompactionThreshold, 5);
    assert.equal(existsSync(dataDir), false);

    const setRead = await req('GET', `/api/settings?workspace=${encodeURIComponent(ws)}`);
    assert.equal(setRead.status, 200);
    assert.equal(existsSync(dataDir), false);

    // 4) Explicit workspace select writes recent-workspaces.json
    const selRes = await req('POST', '/api/workspace/select', { workspace: ws });
    assert.equal(selRes.status, 200);
    assert.equal(existsSync(join(dataDir, 'recent-workspaces.json')), true);

    // 5) Init registry & reject duplicate 409
    const init1 = await req('POST', '/api/registry/init', { workspace: ws, relPath: '.agents/SESSION-REGISTRY.md' });
    assert.equal(init1.status, 200);
    assert.equal(init1.data.snapshot.registryExists, true);
    assert.equal((await req('POST', '/api/registry/init', { workspace: ws, relPath: '.agents/SESSION-REGISTRY.md' })).status, 409);

    let h = init1.data.snapshot.hash;

    // 6) Section 2 Controller update + nativeSwarm aggregation
    const cUpd = await req('POST', '/api/controller/update', {
      workspace: ws,
      expectedHash: h,
      controllerId: ctrlId,
      status: 'ONLINE',
      defaultModel: 'Orchestrator (Neon)',
      appendHistory: true,
      summary: 'Sidecar 登记总控',
    });
    assert.equal(cUpd.status, 200);
    assert.equal(cUpd.data.snapshot.parsed.controller.currentControllerId, ctrlId);
    assert.equal(cUpd.data.snapshot.nativeSwarm.active, true);
    assert.equal(cUpd.data.snapshot.nativeSwarm.title, 'Sidecar Swarm');
    h = cUpd.data.snapshot.hash;

    // 7) Section 1 Lease lock + stale hash 409 + release
    const lUpd = await req('POST', '/api/lease/update', {
      workspace: ws,
      expectedHash: h,
      lockStatus: 'LOCKED',
      holder: workerId,
      since: '2026-11-21',
    });
    assert.equal(lUpd.status, 200);
    assert.equal(lUpd.data.snapshot.parsed.lease.lockStatus, 'LOCKED');
    assert.equal((await req('POST', '/api/lease/update', { workspace: ws, expectedHash: h, action: 'release' })).status, 409);

    const lRel = await req('POST', '/api/lease/update', {
      workspace: ws,
      expectedHash: lUpd.data.snapshot.hash,
      action: 'release',
    });
    assert.equal(lRel.status, 200);
    assert.ok(lRel.data.snapshot.parsed.lease.lockStatus.includes('IDLE'));
    h = lRel.data.snapshot.hash;

    // 8) Section 3 Upsert active session -> Section 4 Archive session
    const sUpd = await req('POST', '/api/sessions/upsert', {
      workspace: ws,
      expectedHash: h,
      conversationId: workerId,
      topic: '看板测试任务',
      modelTool: 'Orchestrator (Neon)',
      status: 'ACTIVE',
    });
    assert.equal(sUpd.status, 200);
    assert.equal(sUpd.data.snapshot.parsed.activeSessions.length, 1);

    const sArc = await req('POST', '/api/sessions/archive', {
      workspace: ws,
      expectedHash: sUpd.data.snapshot.hash,
      conversationId: workerId,
      milestone: '看板归档里程碑',
      summary: '端到端验证通过',
    });
    assert.equal(sArc.status, 200);
    assert.equal(sArc.data.snapshot.parsed.activeSessions.length, 0);
    assert.equal(sArc.data.snapshot.parsed.archivedSessions.length, 1);
    h = sArc.data.snapshot.hash;

    // 9) Section 5 Queue upsert/delete + traversal 403
    const qUpd = await req('POST', '/api/queue/upsert', {
      workspace: ws,
      expectedHash: h,
      id: 'T9',
      summary: '测试队列任务',
      status: 'RUNNING',
      route: 'L2 Orchestrator (Neon)',
    });
    assert.equal(qUpd.status, 200);
    const qDel = await req('POST', '/api/queue/delete', {
      workspace: ws,
      expectedHash: qUpd.data.snapshot.hash,
      id: 'T9',
    });
    assert.equal(qDel.status, 200);
    assert.equal(
      (await req('POST', '/api/registry/save', { workspace: ws, relPath: '../etc/passwd', content: 'x' })).status,
      403
    );

    // 10) Controlled /_sidecar/new-conversation + /api/dispatch/create auto-enrollment
    assert.equal((await req('POST', '/_sidecar/new-conversation', { message: 'hello' })).status, 403);
    assert.equal((await req('POST', '/_sidecar/new-conversation', { model: 'flash', message: 'hello' })).status, 403);
    assert.equal((await req('POST', '/_sidecar/new-conversation', { model: 'Gemini 4 Argon (High)', message: 'hello' })).status, 403);

    const allowedBridge = await req('POST', '/_sidecar/new-conversation', {
      workspace: ws,
      handoverForWorkspace: true,
      targetControllerId: ctrlId,
      model: 'Orchestrator (Neon)',
      title: 'ws 总控（第 2 任）',
      message: '执行桥接测试',
    });
    assert.equal(allowedBridge.status, 200);
    assert.equal(allowedBridge.data.cliModel, 'gemini-pro-orchestrator-neon');
    assert.equal(
      allowedBridge.data.projectId,
      realWsProjId,
      'Handover must bind to target workspace projectId, never sidecar dummy projectId'
    );
    const bridgeCall = JSON.parse(readFileSync(mockLog, 'utf8'));
    assert.equal(bridgeCall.envProjectId, realWsProjId);
    assert.equal(bridgeCall.cwd, realpathSync(ws));

    // Fresh workspace without prior controller resolves dedicated single-folder project over multi-root umbrella & sidecar dummy
    const freshWsBridge = await req('POST', '/_sidecar/new-conversation', {
      workspace: wsClean,
      sourceConversationId: ctrlId, // belongs to ws, NOT wsClean — must NOT cross-contaminate!
      model: 'Gemini 4 Neon (Extra High)',
      title: 'ws_clean 总控（第 1 任）',
      message: '新工作区首任总控测试',
    });
    assert.equal(freshWsBridge.status, 200);
    assert.equal(
      freshWsBridge.data.projectId,
      cleanWsProjId,
      'Fresh workspace must resolve its own project from projects/*.json without cross-workspace contamination'
    );

    const disp = await req('POST', '/api/dispatch/create', {
      workspace: ws,
      expectedHash: qDel.data.snapshot.hash,
      topic: '直派自动入账测试',
      model: 'Orchestrator (Carbon)',
      slashPrefix: '/plan',
      prompt: '完成核心解析验证',
    });
    assert.equal(disp.status, 200);
    assert.equal(disp.data.cliModel, 'gemini-pro-orchestrator');
    assert.equal(disp.data.projectId, realWsProjId);
    assert.equal(disp.data.conversationId, dispatchedId);
    assert.equal(disp.data.enrolled, true);
    assert.ok(disp.data.snapshot.parsed.activeSessions.some((s) => s.conversationId === dispatchedId));

    // 11) 3-tier settings API + doc override + dismiss handover + cache clear + managed registry
    const psSet = await req('POST', '/api/settings/plugin', {
      workspace: ws,
      livePollIntervalSec: 8,
      registryWriteGuard: 'deny',
    });
    assert.equal(psSet.status, 200);
    assert.equal(psSet.data.snapshot.settings.plugin.livePollIntervalSec, 8);

    const gsSet = await req('POST', '/api/settings/global', {
      workspace: ws,
      controllerCompactionThreshold: 6,
      decisionAutonomy: 'autonomous',
    });
    assert.equal(gsSet.status, 200);
    assert.equal(gsSet.data.snapshot.settings.effective.controllerCompactionThreshold, 6);

    const wsSet = await req('POST', '/api/settings/workspace', {
      workspace: ws,
      exclusiveLeaseEnabled: false,
      overrides: { controllerCompactionThreshold: 3 },
    });
    assert.equal(wsSet.status, 200);
    assert.equal(wsSet.data.snapshot.settings.effective.exclusiveLeaseEnabled, false);
    assert.equal(wsSet.data.snapshot.settings.effective.controllerCompactionThreshold, 3);

    const ovDoc = await req('POST', '/api/settings/override', {
      workspace: ws,
      scope: 'workspace',
      docName: 'model-routing.md',
      content: '# Custom Workspace Routing\n',
    });
    assert.equal(ovDoc.status, 200);
    assert.equal(ovDoc.data.snapshot.settings.docs['model-routing.md'].source, 'workspace');

    const dis = await req('POST', '/api/attention/dismiss', {
      workspace: ws,
      kind: 'handover',
      controllerId: ctrlId,
    });
    assert.equal(dis.status, 200);
    assert.equal(dis.data.snapshot.attention.handoverIgnored, true);

    const cc = await req('POST', '/api/cache/clear', { workspace: ws });
    assert.equal(cc.status, 200);

    // Managed @plugin_data/SESSION-REGISTRY.md on clean workspace leaves zero files inside wsClean
    const initManaged = await req('POST', '/api/registry/init', {
      workspace: wsClean,
      relPath: MANAGED_REGISTRY_VIRTUAL_REL,
    });
    assert.equal(initManaged.status, 200);
    assert.equal(initManaged.data.snapshot.registryIsManaged, true);
    assert.equal(existsSync(join(wsClean, 'SESSION-REGISTRY.md')), false);
    assert.equal(existsSync(join(wsClean, '.agents')), false);

    // 12) Bare ID probe + agentapi send-message
    const ins = await req('GET', `/api/session/inspect?id=${workerId.slice(0, 8)}`);
    assert.equal(ins.status, 200);
    assert.equal(ins.data.status, 'ok');
    assert.equal(ins.data.info.goal, 'Sidecar探针目标');

    const msgRes = await req('POST', '/_sidecar/send-message', {
      workspace: ws,
      conversationId: ctrlId,
      message: workerId,
    });
    assert.equal(msgRes.status, 200);
    assert.deepEqual(msgRes.data.forwarded, ['agentapi', 'send-message', ctrlId, workerId]);
    const msgCall = JSON.parse(readFileSync(mockLog, 'utf8'));
    assert.equal(msgCall.envProjectId, realWsProjId, '/_sidecar/send-message must pass target workspace projectId');
    assert.equal(msgCall.cwd, realpathSync(ws), '/_sidecar/send-message must pass target workspace cwd');

    // 13) Flight diagnostics API + static ui-logic.mjs asset
    const uiLogicRes = await fetch(`${base}/ui-logic.mjs`);
    assert.equal(uiLogicRes.status, 200);
    assert.ok((await uiLogicRes.text()).includes('computeTabVisibility'));

    const diagUnauth = await fetch(`${base}/api/diagnostics`);
    assert.equal(diagUnauth.status, 401);

    const diag = await req('GET', '/api/diagnostics?limit=20');
    assert.equal(diag.status, 200);
    assert.equal(diag.data.ok, true);
    assert.ok(diag.data.events.some((ev) => ev.event === 'auth_rejected'));

    const diagClear = await req('POST', '/api/diagnostics/clear', {});
    assert.equal(diagClear.status, 200);
    assert.equal(diagClear.data.events.length, 0);

    // 14) Phase 2: Execution surfaces + Inbox + Zero-token sentinel sweep APIs
    const snapSurf = await req('GET', `/api/snapshot?workspace=${encodeURIComponent(ws)}`);
    assert.equal(snapSurf.status, 200);
    assert.ok(snapSurf.data.executionSurfaces);
    assert.ok(snapSurf.data.inbox);

    const sweepRes = await req('POST', '/api/sentinel/sweep', { workspace: ws });
    assert.equal(sweepRes.status, 200);
    assert.equal(sweepRes.data.ok, true);

    const inboxGet = await req('GET', `/api/inbox?workspace=${encodeURIComponent(ws)}`);
    assert.equal(inboxGet.status, 200);
    assert.equal(inboxGet.data.ok, true);

    const inboxAck = await req('POST', '/api/inbox/ack', { workspace: ws, ackAll: true });
    assert.equal(inboxAck.status, 200);

    // 15) Phase 3: Roadmap APIs (init, node upsert, cycle 400 guard, contract prompt, status unlock, delete)
    const rmInit = await req('POST', '/api/roadmap/init', { workspace: ws, storageMode: 'workspace', projectName: 'SidecarProj' });
    assert.equal(rmInit.status, 200);
    assert.equal(rmInit.data.snapshot.roadmap.exists, true);

    const rmN1 = await req('POST', '/api/roadmap/node/upsert', {
      workspace: ws,
      id: 'W1',
      title: '基础节点',
      status: 'active',
      isolation: 'share',
      collaboration: 'swarm_channel',
      ownership: 'src/a/',
      acceptance: 'npm test',
    });
    assert.equal(rmN1.status, 200);

    const rmN2 = await req('POST', '/api/roadmap/node/upsert', {
      workspace: ws,
      id: 'W2',
      title: '下游节点',
      status: 'planned',
      dependsOn: 'W1',
      isolation: 'share',
      collaboration: 'handoff_file',
      ownership: 'src/b/',
      acceptance: 'npm test',
    });
    assert.equal(rmN2.status, 200);

    const rmCycle = await req('POST', '/api/roadmap/node/upsert', {
      workspace: ws,
      id: 'W1',
      title: '循环测试',
      dependsOn: 'W2',
    });
    assert.equal(rmCycle.status, 400);

    const rmContract = await req('POST', '/api/roadmap/node/contract', { workspace: ws, id: 'W2' });
    assert.equal(rmContract.status, 200);
    assert.ok(rmContract.data.contractPrompt.includes('workspace: "share"'));

    const rmDone = await req('POST', '/api/roadmap/node/status', { workspace: ws, id: 'W1', status: 'done' });
    assert.equal(rmDone.status, 200);
    assert.equal(rmDone.data.newlyUnlocked.length, 1);
    assert.equal(rmDone.data.newlyUnlocked[0].id, 'W2');

    const rmDel = await req('POST', '/api/roadmap/node/delete', { workspace: ws, id: 'W2' });
    assert.equal(rmDel.status, 200);
    assert.equal(rmDel.data.snapshot.roadmap.graph.counts.total, 1);

    // 16) Phase 4 (v1.6.x): Modular view assets, DAG-gated hidden dispatch, malformed URL survival, exclusive lease mutex, metadata cache
    const badUrlRes = await fetch(`${base}//bad:port/api/snapshot`, {
      headers: { 'x-sidecar-token': token },
    });
    assert.ok(badUrlRes.status === 200 || badUrlRes.status === 400 || badUrlRes.status === 404);

    for (const viewPath of ['/views/overview.mjs', '/views/sessions.mjs', '/views/roadmap.mjs', '/views/settings.mjs']) {
      const vr = await fetch(`${base}${viewPath}`);
      assert.equal(vr.status, 200, `Expected 200 for ${viewPath}`);
    }

    // Done node W1 is rejected unless forced; blocked node W4 is rejected; ready node W3 succeeds
    const rmHiddenDone = await req('POST', '/api/roadmap/node/dispatch-hidden', { workspace: ws, id: 'W1' });
    assert.equal(rmHiddenDone.status, 409);

    await req('POST', '/api/roadmap/node/upsert', { workspace: ws, id: 'W3', title: '就绪分支', status: 'planned' });
    await req('POST', '/api/roadmap/node/upsert', { workspace: ws, id: 'W4', title: '阻塞分支', status: 'planned', dependsOn: 'W3' });

    const rmHiddenBlocked = await req('POST', '/api/roadmap/node/dispatch-hidden', { workspace: ws, id: 'W4' });
    assert.equal(rmHiddenBlocked.status, 409);

    const rmHiddenReady = await req('POST', '/api/roadmap/node/dispatch-hidden', { workspace: ws, id: 'W3' });
    assert.equal(rmHiddenReady.status, 200);
    assert.equal(rmHiddenReady.data.nodeId, 'W3');
    const hiddenCall = JSON.parse(readFileSync(mockLog, 'utf8'));
    assert.equal(hiddenCall.envProjectId, realWsProjId);
    assert.equal(hiddenCall.cwd, realpathSync(ws));

    const meta1 = await req('POST', '/_sidecar/get-conversation-metadata', { conversationId: ctrlId });
    assert.equal(meta1.status, 200);
    const meta2 = await req('POST', '/_sidecar/get-conversation-metadata', { conversationId: ctrlId });
    assert.equal(meta2.status, 200);
    assert.equal(meta2.data._cached, true);

    const swarmClean = await req('POST', '/api/swarm/cleanup-request', { workspace: ws });
    assert.equal(swarmClean.status, 200);
    assert.equal(swarmClean.data.ok, true);

    // 17) Phase 5 (v1.7.0): SSE /api/events real-time push & Multi-workspace global overview
    const sseUnauth = await fetch(`${base}/api/events`);
    assert.equal(sseUnauth.status, 401);

    const sseAbort = new AbortController();
    let sseBuf = '';
    const sseRes = await fetch(`${base}/api/events?token=${token}&workspace=${encodeURIComponent(ws)}`, {
      signal: sseAbort.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.ok((sseRes.headers.get('content-type') || '').includes('text/event-stream'));

    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    const readUntil = async (needle, timeoutMs = 2500) => {
      const deadline = Date.now() + timeoutMs;
      while (!sseBuf.includes(needle)) {
        const rem = Math.max(50, deadline - Date.now());
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for SSE frame "${needle}", got: ${sseBuf}`);
        }
        const chunk = await Promise.race([
          reader.read(),
          new Promise((_, rej) => setTimeout(() => rej(new Error(`SSE read timeout (${rem}ms) for ${needle}`)), rem)),
        ]);
        if (chunk.done) break;
        sseBuf += decoder.decode(chunk.value, { stream: true });
      }
    };

    try {
      await readUntil('event: connected');
      sseBuf = '';
      const qSse = await req('POST', '/api/queue/upsert', {
        workspace: ws,
        id: 'T99',
        summary: 'SSE 实时推送验证',
        status: 'QUEUED',
        suggestedRoute: 'Gemini 4 Neon (High)',
      });
      assert.equal(qSse.status, 200);
      await readUntil('event: workspace_changed');
    } finally {
      sseAbort.abort();
      try {
        await reader.cancel();
      } catch {
        // ignore abort error
      }
    }

    const mwRes = await req('GET', `/api/workspaces/overview?workspace=${encodeURIComponent(ws)}`);
    assert.equal(mwRes.status, 200);
    assert.equal(mwRes.data.ok, true);
    const mw = mwRes.data.multiWorkspace;
    assert.ok(mw.workspaceCount >= 2);
    const mwPaths = mw.workspaces.map((it) => it.workspace);
    assert.ok(mwPaths.includes(ws));
    assert.ok(mwPaths.includes(wsClean));
    const currentItem = mw.workspaces.find((it) => it.workspace === ws);
    assert.equal(currentItem.isCurrent, true);
    assert.equal(currentItem.roadmapExists, true);

    // 18) v1.7.1: Global drawer hides switched-away plain non-registry workspaces & Sidecar relays deferred Stop receipts
    const wsPlain = join(sb.dir, 'ws_plain');
    mkdirSync(wsPlain, { recursive: true });
    await req('POST', '/api/workspace/select', { workspace: wsPlain });
    await req('POST', '/api/workspace/select', { workspace: ws });
    const mwFiltered = await req('GET', `/api/workspaces/overview?workspace=${encodeURIComponent(ws)}`);
    assert.equal(
      mwFiltered.data.multiWorkspace.workspaces.some((it) => it.workspace === wsPlain),
      false,
      'Non-registry plain workspace should be filtered out once switched away'
    );

    recordControllerFocus(dataDir, ws, { inFlight: false, lastUserInputAt: 0, lastTurnEndAt: 0 });
    setDeferredReceipt(dataDir, ws, {
      controllerId: ctrlId,
      message: '[CT_AUTO_RECEIPT] Sidecar代发测试回执',
      completedIds: [workerId],
    });
    assert.ok(loadWorkspaceInbox(dataDir, ws).deferredReceipt);
    const relaySweep = await req('POST', '/api/sentinel/sweep', { workspace: ws });
    assert.equal(relaySweep.status, 200);
    assert.equal(loadWorkspaceInbox(dataDir, ws).deferredReceipt, null, 'Sidecar sweep must relay and clear deferredReceipt');

    // 19) v1.8.1: Classic non-module bundle, no-store cache headers, cache-busting HTML stamps, and HEAD support
    const homeRes = await fetch(`${base}/`);
    assert.equal(homeRes.status, 200);
    assert.ok((homeRes.headers.get('cache-control') || '').includes('no-store'));
    const homeHtml = await homeRes.text();
    assert.ok(homeHtml.includes('/app.bundle.js?v='));
    assert.ok(homeHtml.includes('/boot-guard.js?v='));
    assert.ok(homeHtml.includes('/styles.css?v='));
    assert.equal(homeHtml.includes('type="module"'), false);

    const guardRes = await fetch(`${base}/boot-guard.js`);
    assert.equal(guardRes.status, 200);
    assert.ok((guardRes.headers.get('cache-control') || '').includes('no-store'));

    const bundleRes = await fetch(`${base}/app.bundle.js`);
    assert.equal(bundleRes.status, 200);
    assert.ok((bundleRes.headers.get('cache-control') || '').includes('no-store'));
    const bundleText = await bundleRes.text();
    new vm.Script(bundleText);
    assert.ok(bundleText.includes('__CT_BOOTED__'));
    assert.equal(/^[ \t]*(?:import|export)(?:\s+|\s*[{*])/m.test(bundleText), false);

    const headHome = await fetch(`${base}/`, { method: 'HEAD' });
    assert.equal(headHome.status, 200);
    assert.equal(await headHome.text(), '');
    const headBundle = await fetch(`${base}/app.bundle.js`, { method: 'HEAD' });
    assert.equal(headBundle.status, 200);
    assert.equal(await headBundle.text(), '');

    // 20) Backend model guard enforcement on settings & controller updates
    assert.equal(
      (await req('POST', '/api/settings/global', { workspace: ws, l2StandardModel: 'Gemini 4 Argon (High)' })).status,
      400
    );
    assert.equal(
      (await req('POST', '/api/settings/global', { workspace: ws, l0ControllerModel: 'gemini-3.8-flash' })).status,
      400
    );
    assert.equal(
      (await req('POST', '/api/settings/workspace', { workspace: ws, overrides: { l2StandardModel: 'flash' } })).status,
      400
    );
    assert.equal(
      (
        await req('POST', '/api/controller/update', {
          workspace: ws,
          controllerId: ctrlId,
          defaultModel: 'Gemini 4 Argon',
        })
      ).status,
      400
    );
    const allowCustomGlobal = await req('POST', '/api/settings/global', {
      workspace: ws,
      modelGuardPolicy: 'custom_allowlist',
      customAllowedModels: ['custom-corp-v4'],
      l2StandardModel: 'custom-corp-v4',
    });
    assert.equal(allowCustomGlobal.status, 200);
    assert.equal(allowCustomGlobal.data.snapshot.settings.effective.l2StandardModel, 'custom-corp-v4');

    // 21) Snapshot stateSig short-circuit, ?unbound=1 empty-window guard, and 415 Content-Type CSRF defense
    const textPlainPost = await fetch(`${base}/api/queue/upsert`, {
      method: 'POST',
      headers: { 'x-sidecar-token': token, 'Content-Type': 'text/plain' },
      body: JSON.stringify({ workspace: ws, id: 'CSRF1', summary: 'blocked' }),
    });
    assert.equal(textPlainPost.status, 415);

    const unboundSnap = await req('GET', '/api/snapshot?unbound=1');
    assert.equal(unboundSnap.status, 200);
    assert.ok(!unboundSnap.data.workspace);
    assert.ok(Array.isArray(unboundSnap.data.recentWorkspaces) && unboundSnap.data.recentWorkspaces.length >= 1);

    const fullSnap = await req('GET', `/api/snapshot?workspace=${encodeURIComponent(ws)}`);
    assert.equal(fullSnap.status, 200);
    assert.ok(typeof fullSnap.data.stateSig === 'string' && fullSnap.data.stateSig.length === 16);
    const shortRes = await fetch(
      `${base}/api/snapshot?workspace=${encodeURIComponent(ws)}&sinceSig=${encodeURIComponent(fullSnap.data.stateSig)}`,
      { headers: { 'x-sidecar-token': token } }
    );
    const shortRawText = await shortRes.text();
    const shortData = JSON.parse(shortRawText);
    assert.equal(shortRes.status, 200);
    assert.equal(shortData.unchanged, true);
    assert.equal(shortData.stateSig, fullSnap.data.stateSig);
    assert.ok(shortRawText.length < 240, `Expected tiny unchanged payload (<240B), got ${shortRawText.length}B`);

    // 22) v1.11.0: GET /api/registry/raw & POST /api/registry/rollover-archive
    const rawFetch = await req('GET', `/api/registry/raw?workspace=${encodeURIComponent(ws)}`);
    assert.equal(rawFetch.status, 200);
    assert.equal(rawFetch.data.hash, fullSnap.data.hash);
    assert.ok(rawFetch.data.content.includes('SESSION-REGISTRY'));

    const rollNoop = await req('POST', '/api/registry/rollover-archive', {
      workspace: ws,
      keepCount: 50,
    });
    assert.equal(rollNoop.status, 200);
    assert.equal(rollNoop.data.rolledCount, 0);

    // 23) v1.12.0: GET /api/diagnostics/report returns sanitized collapsible feedback bundle
    const diagReport = await req('GET', `/api/diagnostics/report?workspace=${encodeURIComponent(ws)}`);
    assert.equal(diagReport.status, 200);
    assert.equal(diagReport.data.ok, true);
    assert.ok(diagReport.data.markdown.includes('<details>'));
    assert.ok(diagReport.data.markdown.includes('Control Tower 诊断反馈包'));
    assert.equal(diagReport.data.markdown.includes(ctrlId), false, 'Full 36-char UUID must be masked in feedback report');

    // 24) v1.12.0 Boost integration: boostModel setting, external /boost discover + relay, and roadmap /boost dispatch
    const boostSettingRes = await req('POST', '/api/settings/global', {
      workspace: ws,
      boostModel: 'Gemini 4 Neon (XHigh)',
    });
    assert.equal(boostSettingRes.status, 200);
    assert.equal(boostSettingRes.data.snapshot.settings.effective.boostModel, 'Gemini 4 Neon (XHigh)');

    const extBoostId = makeConvId('b', '9', '4', '8', 'e');
    const extSubId = makeConvId('b', '8', '4', '8', 'f');
    writeFileSync(
      makeTranscriptPath(appDir, extSubId),
      [
        JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: 'DeepInvestigatorWorkerL0 audit' }),
        JSON.stringify({
          step_index: 9,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-neon-xhigh',
          status: 'DONE',
          created_at: new Date().toISOString(),
          content: '复核完成',
        }),
      ].join('\n') + '\n',
      'utf8'
    );
    writeFileSync(
      makeTranscriptPath(appDir, extBoostId),
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\n/boost 深度排查渲染与音频同步边界\n</USER_REQUEST>' }),
        JSON.stringify({
          step_index: 3,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-neon-xhigh',
          status: 'DONE',
          created_at: new Date().toISOString(),
          content: '核心结论：已推翻前序 3 项限制假设并给出可直接落地的修复方案。',
          tool_calls: [{ id: 'b1', name: 'invoke_subagent', args: { TypeName: 'DeepInvestigator', Role: 'Render Sync Investigator' } }],
        }),
        JSON.stringify({ step_index: 4, type: 'TOOL_RESPONSE', tool_call_id: 'b1', status: 'DONE', content: `conversationId: ${extSubId}` }),
      ].join('\n') + '\n',
      'utf8'
    );

    const disc = await req('GET', `/api/boost/discover?workspace=${encodeURIComponent(ws)}`);
    assert.equal(disc.status, 200);
    assert.equal(disc.data.ok, true);
    const foundExt = disc.data.sessions.find((s) => s.id === extBoostId);
    assert.ok(foundExt, 'GET /api/boost/discover should locate external /boost transcript');
    assert.ok(foundExt.summary.includes('推翻前序 3 项限制假设'));
    assert.equal(foundExt.boostPipeline?.topCount, 1);

    const relayRes = await req('POST', '/api/boost/relay', {
      workspace: ws,
      conversationId: extBoostId,
      enroll: true,
      deliverNow: true,
      forceDeliver: true,
    });
    assert.equal(relayRes.status, 200);
    assert.equal(relayRes.data.ok, true);
    assert.equal(relayRes.data.enrolled, true);
    assert.equal(relayRes.data.deliveredDirect, true);
    assert.ok(
      relayRes.data.snapshot.inbox.items.some((it) => it.kind === 'boost_finding' && it.convId === extBoostId)
    );

    const rmNodeAdd = await req('POST', '/api/roadmap/node/upsert', {
      workspace: ws,
      id: 'WB1',
      milestoneId: 'M1',
      epic: 'Boost',
      title: '底层协议逆向攻坚',
      acceptance: '输出实证报告',
      recommendedModel: 'Gemini 4 Neon (XHigh)',
    });
    assert.equal(rmNodeAdd.status, 200);
    const rmBoostRes = await req('POST', '/api/roadmap/node/dispatch-boost', {
      workspace: ws,
      id: 'WB1',
    });
    assert.equal(rmBoostRes.status, 200);
    assert.equal(rmBoostRes.data.ok, true);
    assert.equal(rmBoostRes.data.projectId, realWsProjId);
    assert.equal(rmBoostRes.data.cliModel, 'gemini-4-neon-xhigh');
    assert.equal(rmBoostRes.data.enrolled, true);
    const rmBoostCall = JSON.parse(readFileSync(mockLog, 'utf8'));
    assert.equal(rmBoostCall.envProjectId, realWsProjId);
    assert.ok(rmBoostCall.args.some((a) => String(a).includes('/boost')));
  } finally {
    if (server) await server.close();
    for (const k of Object.keys(process.env)) {
      if (!(k in prevEnv)) delete process.env[k];
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v !== undefined) process.env[k] = v;
    }
    sb.cleanup();
  }
});

test('Sidecar Boost relay respects Focus Gate, survives agentapi failure, copies roadmap ownership, and invalidates stateSig on nested progress', async () => {
  const sb = makeSandbox('ct-boost-edge-sidecar-');
  const prevEnv = { ...process.env };
  let server;
  try {
    const ws = join(sb.dir, 'ws');
    const appDir = join(sb.dir, 'app');
    const dataDir = join(sb.dir, 'plugin_data');
    mkdirSync(join(ws, '.agents'), { recursive: true });
    mkdirSync(join(appDir, 'brain'), { recursive: true });

    const ctrlId = makeConvId('a', '1', '4', '8', '0');
    const boostA = makeConvId('b', '2', '4', '8', '1');
    const boostChild = makeConvId('b', '3', '4', '8', '2');
    const normalSqlId = makeConvId('d', '4', '4', '8', '3');
    const failFlag = join(sb.dir, 'fail_send.flag');
    const newBoostConvId = makeConvId('e', '5', '4', '8', '4');

    const mockApi = join(sb.dir, 'mock-agentapi.mjs');
    writeFileSync(
      mockApi,
      `#!/usr/bin/env node
import { existsSync } from 'node:fs';
const args = process.argv.slice(2);
const cmd = args[0] === 'agentapi' ? args[1] : args[0];
if (cmd === 'send-message' && existsSync(${JSON.stringify(failFlag)})) {
  process.stderr.write('simulated agentapi transport failure\\n');
  process.exit(1);
}
if (cmd === 'new-conversation') {
  console.log(JSON.stringify({ conversationId: ${JSON.stringify(newBoostConvId)} }));
  process.exit(0);
}
console.log(JSON.stringify({ ok: true }));
`,
      'utf8'
    );
    chmodSync(mockApi, 0o755);

    process.env.ANTIGRAVITY_APP_DATA_DIR = appDir;
    process.env.AGY_CONTROL_TOWER_DATA_DIR = dataDir;
    process.env.ANTIGRAVITY_AGENTAPI_EXE = mockApi;
    delete process.env.ANTIGRAVITY_LS_ADDRESS;
    delete process.env.ANTIGRAVITY_CSRF_TOKEN;

    writeFileSync(
      makeTranscriptPath(appDir, boostChild),
      `${JSON.stringify({ step_index: 5, type: 'PLANNER_RESPONSE', status: 'RUNNING', created_at: new Date().toISOString(), content: 'working' })}\n`,
      'utf8'
    );
    writeFileSync(
      makeTranscriptPath(appDir, boostA),
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '/boost 深挖内存泄露根因' }),
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          status: 'RUNNING',
          created_at: new Date(Date.now() - 60000).toISOString(),
          content: '已定位对象池引用环。',
          tool_calls: [{ id: 'c1', name: 'invoke_subagent', args: { TypeName: 'DeepInvestigator', Role: 'Heap Auditor' } }],
        }),
        JSON.stringify({ step_index: 3, type: 'TOOL_RESPONSE', tool_call_id: 'c1', status: 'RUNNING', content: `conversationId: ${boostChild}` }),
      ].join('\n') + '\n',
      'utf8'
    );
    writeFileSync(
      makeTranscriptPath(appDir, normalSqlId),
      `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'Boost SQL query speed in report service' })}\n`,
      'utf8'
    );

    server = new ControlTowerServer({ host: '127.0.0.1', port: 0, token: 'boost-edge-token' });
    const { port } = await server.start();
    const req = (method, path, body = null) =>
      new Promise((resolveReq, rejectReq) => {
        const data = body ? JSON.stringify(body) : null;
        const r = httpRequest(
          {
            hostname: '127.0.0.1',
            port,
            path,
            method,
            headers: {
              'x-sidecar-token': 'boost-edge-token',
              ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
            },
          },
          (res) => {
            let raw = '';
            res.on('data', (c) => {
              raw += c;
            });
            res.on('end', () => {
              resolveReq({ status: res.statusCode, data: raw ? JSON.parse(raw) : {} });
            });
          }
        );
        r.on('error', rejectReq);
        if (data) r.write(data);
        r.end();
      });

    await req('POST', '/api/registry/init', { workspace: ws, relPath: '.agents/SESSION-REGISTRY.md' });
    const snap0 = await req('GET', `/api/snapshot?workspace=${encodeURIComponent(ws)}`);
    await req('POST', '/api/controller/update', {
      workspace: ws,
      relPath: '.agents/SESSION-REGISTRY.md',
      expectedHash: snap0.data.hash,
      controllerId: ctrlId,
      status: 'ONLINE',
      defaultModel: 'Gemini 4 Neon (XHigh)',
    });

    // 1) Normal English prompt containing "Boost" must NOT be false-detected as /boost
    const disc = await req('GET', `/api/boost/discover?workspace=${encodeURIComponent(ws)}`);
    assert.equal(disc.status, 200);
    assert.ok(disc.data.sessions.some((s) => s.id === boostA));
    assert.equal(disc.data.sessions.some((s) => s.id === normalSqlId), false);

    // 2) Focus Gate active -> relay defers direct delivery and leaves inbox item unread
    recordControllerFocus(dataDir, ws, { controllerId: ctrlId, inFlight: true, lastUserInputAt: Date.now() });
    const deferredRelay = await req('POST', '/api/boost/relay', {
      workspace: ws,
      conversationId: boostA,
      enroll: true,
      deliverNow: true,
    });
    assert.equal(deferredRelay.status, 200);
    assert.equal(deferredRelay.data.deferredByFocusGate, true);
    assert.equal(deferredRelay.data.deliveredDirect, false);
    assert.equal(deferredRelay.data.enrolled, true);
    const enrolledRow = deferredRelay.data.snapshot.parsed.activeSessions.find((s) => s.conversationId === boostA);
    assert.equal(enrolledRow?.status, 'ACTIVE');
    assert.equal(
      deferredRelay.data.snapshot.inbox.items.find((x) => x.convId === boostA)?.acked,
      false
    );

    // 3) Agentapi send failure during forceDeliver must still return 200 with deliverError (not 500)
    writeFileSync(failFlag, '1', 'utf8');
    const failedRelay = await req('POST', '/api/boost/relay', {
      workspace: ws,
      conversationId: boostA,
      deliverNow: true,
      forceDeliver: true,
    });
    assert.equal(failedRelay.status, 200);
    assert.equal(failedRelay.data.ok, true);
    assert.equal(failedRelay.data.deliveredDirect, false);
    assert.ok(String(failedRelay.data.deliverError || '').includes('simulated agentapi transport failure'));

    // 4) Clear failure flag -> direct delivery succeeds and auto-acks inbox item while keeping it in history
    writeFileSync(failFlag, '', 'utf8');
    const { unlinkSync } = await import('node:fs');
    unlinkSync(failFlag);
    const okRelay = await req('POST', '/api/boost/relay', {
      workspace: ws,
      conversationId: boostA,
      deliverNow: true,
      forceDeliver: true,
    });
    assert.equal(okRelay.status, 200);
    assert.equal(okRelay.data.deliveredDirect, true);
    assert.equal(okRelay.data.snapshot.inbox.items.find((x) => x.convId === boostA)?.acked, true);

    // 5) stateSig must change when nested Boost worker advances steps while parent maxStepIndex stays unchanged
    const beforeSig = okRelay.data.snapshot.stateSig;
    writeFileSync(
      makeTranscriptPath(appDir, boostChild),
      [
        JSON.stringify({ step_index: 5, type: 'PLANNER_RESPONSE', status: 'RUNNING', created_at: new Date().toISOString(), content: 'working' }),
        JSON.stringify({ step_index: 19, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date(Date.now() + 2000).toISOString(), content: 'done' }),
      ].join('\n') + '\n',
      'utf8'
    );
    const afterStepSnap = await req(
      'GET',
      `/api/snapshot?workspace=${encodeURIComponent(ws)}&sinceSig=${encodeURIComponent(beforeSig)}`
    );
    assert.equal(afterStepSnap.status, 200);
    assert.notEqual(afterStepSnap.data.unchanged, true, 'stateSig must invalidate when nested Boost child advances');
    assert.notEqual(afterStepSnap.data.stateSig, beforeSig);

    // 6) Roadmap dispatch-boost copies node.ownership into registry paths column
    await req('POST', '/api/roadmap/init', { workspace: ws });
    await req('POST', '/api/roadmap/node/upsert', {
      workspace: ws,
      id: 'WOWN',
      milestoneId: 'M1',
      epic: 'Core',
      title: '所有权回填验证',
      ownership: ['src/core/', 'tests/core/'],
      acceptance: '验证通过',
    });
    const rmBoost = await req('POST', '/api/roadmap/node/dispatch-boost', {
      workspace: ws,
      id: 'WOWN',
    });
    assert.equal(rmBoost.status, 200);
    const boostRow = rmBoost.data.snapshot.parsed.activeSessions.find((s) => s.conversationId === newBoostConvId);
    assert.equal(boostRow?.paths, 'src/core, tests/core');

    // 7) Workspace settings override validates new model against incoming override policy & allowlist
    const wsOvRes = await req('POST', '/api/settings/workspace', {
      workspace: ws,
      overrides: {
        modelGuardPolicy: 'custom_allowlist',
        customAllowedModels: ['my-custom-boost'],
        boostModel: 'my-custom-boost',
      },
    });
    assert.equal(wsOvRes.status, 200);
    assert.equal(wsOvRes.data.snapshot.settings.effective.boostModel, 'my-custom-boost');

    // 8) Relay rejects relaying active controller's own conversationId back to itself
    const selfRelay = await req('POST', '/api/boost/relay', {
      workspace: ws,
      conversationId: ctrlId,
      deliverNow: true,
    });
    assert.equal(selfRelay.status, 400);
  } finally {
    if (server) await server.close();
    for (const k of Object.keys(process.env)) {
      if (!(k in prevEnv)) delete process.env[k];
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v !== undefined) process.env[k] = v;
    }
    sb.cleanup();
  }
});

test('Sidecar /api/boost/discover integrates with Language Server RPC cleanly, isolates projects, avoids synthetic sidecar fallback, and handles LS 500', async () => {
  const sb = makeSandbox('ct-boost-ls-rpc-');
  const prevEnv = { ...process.env };
  let server;
  let lsServer;
  try {
    const wsProj = join(sb.dir, 'ws-proj');
    const wsEmpty = join(sb.dir, 'ws-empty');
    const wsUnboundProj = join(sb.dir, 'ws-unbound-proj');
    const appDir = join(sb.dir, 'app');
    const dataDir = join(sb.dir, 'plugin_data');
    const cfgDir = join(sb.dir, 'agy_config');
    mkdirSync(wsProj, { recursive: true });
    mkdirSync(wsEmpty, { recursive: true });
    mkdirSync(wsUnboundProj, { recursive: true });
    mkdirSync(join(appDir, 'brain'), { recursive: true });
    mkdirSync(join(cfgDir, 'projects'), { recursive: true });

    const sidecarProjId = makeConvId('0', 'e', '4', 'a', '1');
    const realProjA = makeConvId('6', '1', '4', '8', 'a');
    const realProjEmpty = makeConvId('6', '2', '4', '8', 'b');
    const otherProjId = makeConvId('6', '3', '4', '8', '9');
    const lsBoostConv = makeConvId('b', '5', '4', '8', 'c');
    const lsProseConv = makeConvId('d', '6', '4', '8', 'd');
    const lsSummaryConv = makeConvId('d', '7', '4', '8', 'e');
    const otherProjBrainBoost = makeConvId('c', '8', '4', '8', 'f');
    const noProjBoostConv = makeConvId('f', '9', '4', '8', '1');
    const enrolledOutsideLsConv = makeConvId('e', 'a', '4', '8', '2');

    writeFileSync(
      join(cfgDir, 'projects', `${realProjA}.json`),
      JSON.stringify({
        id: realProjA,
        name: 'ws-proj',
        projectResources: { resources: [{ folderUri: pathToFileURL(realpathSync(wsProj)).href }] },
      }),
      'utf8'
    );
    writeFileSync(
      join(cfgDir, 'projects', `${realProjEmpty}.json`),
      JSON.stringify({
        id: realProjEmpty,
        name: 'ws-empty',
        projectResources: { resources: [{ folderUri: pathToFileURL(realpathSync(wsEmpty)).href }] },
      }),
      'utf8'
    );

    // Seed transcripts: lsBoostConv belongs to realProjA; otherProjBrainBoost belongs to otherProjId;
    // noProjBoostConv has no projectId; enrolledOutsideLsConv is registered in wsProj registry but outside LS top-30.
    writeFileSync(
      makeTranscriptPath(appDir, lsBoostConv),
      `${JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: '<USER_REQUEST>\n@[Quote] /boost 渲染排查\n</USER_REQUEST>' })}\n${JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', status: 'DONE', content: '已完成排查' })}\n`,
      'utf8'
    );
    writeFileSync(
      makeTranscriptPath(appDir, lsSummaryConv),
      `${JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: '修复普通登录页面' })}\n`,
      'utf8'
    );
    writeFileSync(
      makeTranscriptPath(appDir, otherProjBrainBoost),
      `${JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: '/boost 其他项目的攻坚' })}\n`,
      'utf8'
    );
    writeFileSync(
      makeTranscriptPath(appDir, noProjBoostConv),
      `${JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: '/boost 无项目绑定的独立排查' })}\n`,
      'utf8'
    );
    writeFileSync(
      makeTranscriptPath(appDir, enrolledOutsideLsConv),
      `${JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: '/boost 历史已登记但不在最近30条中的攻坚' })}\n${JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', status: 'DONE', content: '历史攻坚完成' })}\n`,
      'utf8'
    );

    let failLs = false;
    let emptyLs = false;
    const lsCalls = [];
    lsServer = createServer((req, res) => {
      let bodyStr = '';
      req.on('data', (chunk) => {
        bodyStr += chunk;
      });
      req.on('end', () => {
        let parsedBody = {};
        if (bodyStr) {
          try {
            parsedBody = JSON.parse(bodyStr);
          } catch {
            res.writeHead(415, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ code: 'invalid_argument', message: 'expected JSON body' }));
            return;
          }
        }
        lsCalls.push({
          url: req.url,
          csrf: req.headers['x-antigravity-csrf-token'] || '',
          body: parsedBody,
        });
        if (failLs) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'simulated ls crash' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (emptyLs) {
          res.end(JSON.stringify({ conversations: [] }));
          return;
        }
        // Simulate real Antigravity LS returning mixed recent non-archived conversations across projects
        res.end(
          JSON.stringify({
            conversations: [
              {
                id: lsBoostConv,
                metadata: { projectId: realProjA, rootConversationId: lsBoostConv },
                annotations: { title: '@[Quote] /boost 渲染排查' },
                state: { summary: '渲染排查完成', runState: 'DONE' },
              },
              {
                id: lsProseConv,
                metadata: { projectId: realProjA, rootConversationId: lsProseConv },
                annotations: { title: 'Improve Boost SQL query' },
                state: { summary: 'SQL query optimization', runState: 'DONE' },
              },
              {
                id: lsSummaryConv,
                metadata: { projectId: realProjA, rootConversationId: lsSummaryConv },
                annotations: { title: '登录页样式修复' },
                state: { summary: '顺便讨论了 /boost 按钮颜色', runState: 'DONE' },
              },
              {
                id: otherProjBrainBoost,
                metadata: { projectId: otherProjId, rootConversationId: otherProjBrainBoost },
                annotations: { title: '/boost 其他项目的攻坚' },
                state: { summary: '其他项目结论', runState: 'DONE' },
              },
              {
                id: noProjBoostConv,
                metadata: { rootConversationId: noProjBoostConv },
                annotations: { title: '/boost 无项目绑定的独立排查' },
                state: { summary: '独立排查结论', runState: 'DONE' },
              },
            ],
          })
        );
      });
    });
    await new Promise((r) => lsServer.listen(0, '127.0.0.1', r));
    const lsPort = lsServer.address().port;

    process.env.ANTIGRAVITY_APP_DATA_DIR = appDir;
    process.env.AGY_CONTROL_TOWER_DATA_DIR = dataDir;
    process.env.AGY_CONFIG_DIR = cfgDir;
    process.env.ANTIGRAVITY_PROJECT_ID = sidecarProjId;
    process.env.ANTIGRAVITY_LS_ADDRESS = `127.0.0.1:${lsPort}`;
    process.env.ANTIGRAVITY_CSRF_TOKEN = 'test-ls-csrf';
    delete process.env.ANTIGRAVITY_AGENTAPI_EXE;
    process.env.PATH = join(sb.dir, 'no-bin');
    clearBoostDiscoveryCache();

    server = new ControlTowerServer({ host: '127.0.0.1', port: 0, token: 'ls-rpc-token' });
    const { port } = await server.start();
    const req = (method, path, bodyObj = null) =>
      new Promise((resolveReq, rejectReq) => {
        const data = bodyObj ? JSON.stringify(bodyObj) : null;
        const r = httpRequest(
          {
            hostname: '127.0.0.1',
            port,
            path,
            method,
            headers: {
              'x-sidecar-token': 'ls-rpc-token',
              ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
            },
          },
          (res) => {
            let raw = '';
            res.on('data', (c) => {
              raw += c;
            });
            res.on('end', () => resolveReq({ status: res.statusCode, data: raw ? JSON.parse(raw) : {} }));
          }
        );
        r.on('error', rejectReq);
        if (data) r.write(data);
        r.end();
      });

    // 1) Project A: LS RPC omits server-side projectId, filters locally by metadata.projectId, and rejects prose/other-project sessions
    const discA = await req('GET', `/api/boost/discover?workspace=${encodeURIComponent(wsProj)}`);
    assert.equal(discA.status, 200);
    assert.equal(discA.data.source, 'ls');
    assert.equal(discA.data.sessions.length, 1);
    assert.equal(discA.data.sessions[0].id, lsBoostConv);
    assert.equal(lsCalls.length, 1);
    assert.equal(lsCalls[0].url, '/product.v1.ConversationService/ListConversations');
    assert.equal(lsCalls[0].csrf, 'test-ls-csrf');
    assert.equal('projectId' in lsCalls[0].body, false, 'LS request body must NOT send server-side projectId');
    assert.equal(lsCalls[0].body.includeArchived, false);
    assert.equal(lsCalls[0].body.pageSize, 30);

    // 2) Empty valid project reuses 15s in-memory LS cache (0 extra RPCs) and stays source='ls' with 0 sessions
    const discEmpty = await req('GET', `/api/boost/discover?workspace=${encodeURIComponent(wsEmpty)}`);
    assert.equal(discEmpty.status, 200);
    assert.equal(discEmpty.data.source, 'ls');
    assert.equal(discEmpty.data.sessions.length, 0);
    assert.equal(lsCalls.length, 1, 'Cross-project switch within TTL must reuse cached LS list');

    // 3) Workspace without projectId reuses cache, filters out conversations belonging to other projects, keeps only !metadata.projectId
    const discUnbound = await req('GET', `/api/boost/discover?workspace=${encodeURIComponent(wsUnboundProj)}`);
    assert.equal(discUnbound.status, 200);
    assert.equal(discUnbound.data.source, 'ls');
    assert.deepEqual(
      discUnbound.data.sessions.map((s) => s.id),
      [noProjBoostConv],
      'projectId="" must keep only conversations without metadata.projectId (never other projects)'
    );
    assert.equal(lsCalls.length, 1);
    assert.equal(
      lsCalls.some((c) => c.body.projectId === sidecarProjId),
      false,
      'Must never send synthetic sidecar projectId to LS ListConversations'
    );
    const diagRes = await req('GET', '/api/diagnostics?limit=50');
    assert.equal(
      diagRes.data.events.some((e) => e.event === 'project_id_fallback_sidecar'),
      false,
      'Read-only /api/boost/discover must not emit spurious project_id_fallback_sidecar warnings'
    );

    // 3b) Merge Section 3 enrolled /boost sessions so older enrolled sessions outside LS top-30 are never lost
    const initProjRes = await req('POST', '/api/registry/init', {
      workspace: wsProj,
      relPath: '.agents/SESSION-REGISTRY.md',
    });
    assert.equal(initProjRes.status, 200);
    const upsertRes = await req('POST', '/api/sessions/upsert', {
      workspace: wsProj,
      expectedHash: initProjRes.data.snapshot.hash,
      conversationId: enrolledOutsideLsConv.slice(0, 8),
      topic: '历史 /boost 深度攻坚',
      modelTool: 'Gemini 4 Neon (XHigh) + /boost',
      lockStatus: '纯离线无锁',
      status: 'ACTIVE',
      paths: '-',
    });
    assert.equal(upsertRes.status, 200);
    const discWithEnrolled = await req('GET', `/api/boost/discover?workspace=${encodeURIComponent(wsProj)}`);
    assert.equal(discWithEnrolled.status, 200);
    assert.equal(discWithEnrolled.data.source, 'ls');
    assert.ok(discWithEnrolled.data.sessions.some((s) => s.id === lsBoostConv));
    assert.ok(
      discWithEnrolled.data.sessions.some((s) => s.id === enrolledOutsideLsConv && s.enrolled === true),
      'Enrolled Section 3 /boost session outside LS top-30 must be merged and resolved to full UUID'
    );

    // 3c) Explicit refresh=1 bypasses cache; empty LS response with projectId="" still stays source='ls' (never brain_fallback)
    emptyLs = true;
    const discEmptyUnbound = await req(
      'GET',
      `/api/boost/discover?workspace=${encodeURIComponent(wsUnboundProj)}&refresh=1`
    );
    assert.equal(discEmptyUnbound.status, 200);
    assert.equal(discEmptyUnbound.data.source, 'ls', 'lsRes.ok with empty list and projectId="" must NOT fall back to brain_fallback');
    assert.equal(discEmptyUnbound.data.sessions.length, 0);
    assert.equal(lsCalls.length, 2);
    emptyLs = false;

    // 4) LS HTTP 500 (after clearing cache): gracefully degrades to brain_fallback
    failLs = true;
    await req('POST', '/api/cache/clear', { workspace: wsProj });
    const discFallback = await req('GET', `/api/boost/discover?workspace=${encodeURIComponent(wsProj)}`);
    assert.equal(discFallback.status, 200);
    assert.equal(discFallback.data.source, 'brain_fallback');
    assert.ok(discFallback.data.sessions.some((s) => s.id === lsBoostConv));

    // 5) Real Antigravity LS cleartext HTTP/2 (h2c) server via localhost:<port>: connects directly via h2c, omits projectId, filters locally & filters out child subagents
    const childSubConv = makeConvId('b', '4', '4', '8', '0');
    const h2Calls = [];
    const h2Server = createHttp2Server((h2Req, h2Res) => {
      let bodyStr = '';
      h2Req.on('data', (c) => {
        bodyStr += c;
      });
      h2Req.on('end', () => {
        const parsed = bodyStr ? JSON.parse(bodyStr) : {};
        h2Calls.push({
          path: h2Req.url,
          csrf: h2Req.headers['x-antigravity-csrf-token'] || '',
          hasProjectId: Object.prototype.hasOwnProperty.call(parsed, 'projectId'),
          pageSize: parsed.pageSize,
          includeArchived: parsed.includeArchived,
        });
        h2Res.writeHead(200, { 'content-type': 'application/json' });
        h2Res.end(
          JSON.stringify({
            conversations: [
              {
                id: lsBoostConv,
                metadata: { projectId: realProjA, rootConversationId: lsBoostConv },
                annotations: { title: '@[Quote] /boost h2c 真实协议排查' },
                state: { summary: 'h2c 排查完成', runState: 'RUN_STATE_IDLE' },
              },
              {
                id: childSubConv,
                metadata: { projectId: realProjA, rootConversationId: lsBoostConv },
                annotations: { title: '/boost 子代理不应单独暴露' },
                state: { summary: 'child worker', runState: 'RUN_STATE_RUNNING' },
              },
              {
                id: otherProjBrainBoost,
                metadata: { projectId: otherProjId, rootConversationId: otherProjBrainBoost },
                annotations: { title: '/boost 跨项目会话不得串入' },
                state: { summary: 'other project', runState: 'RUN_STATE_IDLE' },
              },
            ],
          })
        );
      });
    });
    await new Promise((r) => h2Server.listen(0, '127.0.0.1', r));
    const h2Port = h2Server.address().port;
    try {
      process.env.ANTIGRAVITY_LS_ADDRESS = `localhost:${h2Port}`;
      clearBoostDiscoveryCache();
      const discH2 = await req('GET', `/api/boost/discover?workspace=${encodeURIComponent(wsProj)}`);
      assert.equal(discH2.status, 200);
      assert.equal(discH2.data.source, 'ls');
      assert.equal(
        discH2.data.sessions.some((s) => s.id === childSubConv),
        false,
        'Child subagent with rootConversationId !== id must be filtered'
      );
      assert.equal(
        discH2.data.sessions.some((s) => s.id === otherProjBrainBoost),
        false,
        'Other project conversation must be filtered out locally'
      );
      assert.ok(discH2.data.sessions.some((s) => s.id === lsBoostConv));
      assert.equal(h2Calls.length, 1);
      assert.equal(h2Calls[0].path, '/product.v1.ConversationService/ListConversations');
      assert.equal(h2Calls[0].csrf, 'test-ls-csrf');
      assert.equal(h2Calls[0].hasProjectId, false);
      assert.equal(h2Calls[0].includeArchived, false);
    } finally {
      await new Promise((r) => h2Server.close(r));
    }
  } finally {
    clearBoostDiscoveryCache();
    if (server) await server.close();
    if (lsServer) await new Promise((r) => lsServer.close(r));
    for (const k of Object.keys(process.env)) {
      if (!(k in prevEnv)) delete process.env[k];
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v !== undefined) process.env[k] = v;
    }
    sb.cleanup();
  }
});

test('listRecentConversationsFromLs normalizes localhost, deduplicates concurrent calls, never retries h2c timeout over HTTP/1.1, and enforces byte limit', async () => {
  // 1) Loopback URL normalization & security guard
  assert.equal(normalizeLsBaseUrl('localhost:44339'), 'http://127.0.0.1:44339');
  assert.equal(normalizeLsBaseUrl('http://localhost:44339/extra'), 'http://127.0.0.1:44339');
  assert.equal(normalizeLsBaseUrl('https://localhost:44339'), 'https://localhost:44339');
  assert.equal(normalizeLsBaseUrl('127.0.0.1:44339'), 'http://127.0.0.1:44339');
  assert.equal(normalizeLsBaseUrl('http://[::1]:44339'), 'http://[::1]:44339');
  assert.equal(normalizeLsBaseUrl('http://203.0.113.10:44339'), '');
  assert.equal(normalizeLsBaseUrl('https://example.com:44339'), '');
  assert.equal(normalizeLsBaseUrl('ftp://127.0.0.1:21'), '');

  // 2) Slow h2c timeout must NOT trigger a second HTTP/1.1 retry request
  clearBoostDiscoveryCache();
  let slowHits = 0;
  const slowTimers = [];
  const slowH2 = createHttp2Server((req, res) => {
    slowHits += 1;
    req.resume();
    const t = setTimeout(() => {
      if (!res.destroyed && !res.writableEnded) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ conversations: [] }));
      }
    }, 600);
    if (typeof t.unref === 'function') t.unref();
    slowTimers.push(t);
  });
  await new Promise((r) => slowH2.listen(0, '127.0.0.1', r));
  const slowPort = slowH2.address().port;
  try {
    const t0 = Date.now();
    const res = await listRecentConversationsFromLs({
      env: { ANTIGRAVITY_LS_ADDRESS: `localhost:${slowPort}`, ANTIGRAVITY_CSRF_TOKEN: 'csrf-slow' },
      timeoutMs: 120,
    });
    const elapsed = Date.now() - t0;
    assert.equal(res.ok, false);
    assert.equal(res.timedOut, true);
    assert.equal(slowHits, 1, 'Timed-out h2c call must NOT retry via HTTP/1.1');
    assert.ok(elapsed < 450, `Expected fast single-timeout abort (<450ms), got ${elapsed}ms`);
  } finally {
    for (const t of slowTimers) clearTimeout(t);
    await new Promise((r) => slowH2.close(r));
  }

  // 3) Single-flight concurrent deduplication + cache reuse + byte limit guard
  clearBoostDiscoveryCache();
  let mode = 'normal';
  let h2Hits = 0;
  let lastReqBody = null;
  const h2Serv = createHttp2Server((req, res) => {
    h2Hits += 1;
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        lastReqBody = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        lastReqBody = null;
      }
      if (mode === 'oversize') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ conversations: [{ id: 'x'.repeat(2048) }] }));
        return;
      }
      if (mode === 'bad_json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"conversations":[');
        return;
      }
      setTimeout(() => {
        if (!res.destroyed && !res.writableEnded) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ conversations: [{ id: makeConvId('c', 'a', '4', '8', '0') }] }));
        }
      }, 60);
    });
  });
  await new Promise((r) => h2Serv.listen(0, '127.0.0.1', r));
  const h2Port = h2Serv.address().port;
  try {
    const env = { ANTIGRAVITY_LS_ADDRESS: `localhost:${h2Port}`, ANTIGRAVITY_CSRF_TOKEN: 'csrf-dedup' };
    const [r1, r2] = await Promise.all([
      listRecentConversationsFromLs({ env, timeoutMs: 2000 }),
      listRecentConversationsFromLs({ env, timeoutMs: 2000 }),
    ]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(r1.conversations.length, 1);
    assert.equal(r2.conversations.length, 1);
    assert.equal(h2Hits, 1, 'Concurrent calls must share one in-flight LS RPC');

    // Subsequent call within TTL hits memory cache
    const r3 = await listRecentConversationsFromLs({ env, timeoutMs: 2000 });
    assert.equal(r3.ok, true);
    assert.equal(r3.cached, true);
    assert.equal(h2Hits, 1);

    // Oversized h2c response aborts cleanly and does NOT retry via HTTP/1.1
    mode = 'oversize';
    clearBoostDiscoveryCache();
    const rBig = await listRecentConversationsFromLs({ env, timeoutMs: 2000, maxResponseBytes: 512 });
    assert.equal(rBig.ok, false);
    assert.equal(rBig.tooLarge, true);
    assert.equal(h2Hits, 2, 'Oversized h2c response must NOT retry via HTTP/1.1');

    // Malformed JSON over h2c must fail (never cache empty ok:true or retry HTTP/1.1)
    mode = 'bad_json';
    clearBoostDiscoveryCache();
    const rBad = await listRecentConversationsFromLs({ env, timeoutMs: 2000 });
    assert.equal(rBad.ok, false);
    assert.equal(rBad.invalidJson, true);
    assert.equal(h2Hits, 3, 'Malformed JSON over h2c must NOT retry via HTTP/1.1');
    // Subsequent call after bad_json must not hit a poisoned cache
    mode = 'normal';
    const rAfterBad = await listRecentConversationsFromLs({ env, timeoutMs: 2000 });
    assert.equal(rAfterBad.ok, true);
    assert.equal(rAfterBad.cached, false);
    assert.equal(h2Hits, 4);

    // pageSize clamps to documented ConversationService/ListConversations max (100)
    const rClamped = await listRecentConversationsFromLs({ env, pageSize: 500, timeoutMs: 2000 });
    assert.equal(rClamped.ok, true);
    assert.equal(lastReqBody?.pageSize, 100, 'pageSize must clamp to official max 100');
    assert.equal(h2Hits, 5);
  } finally {
    clearBoostDiscoveryCache();
    await new Promise((r) => h2Serv.close(r));
  }
});

test('Adversarial hardening: isBoostTitle, LS cache race/GOAWAY/HTTP1 limits, projectId priority, brain_fallback child dedup, and live diagnostics SSE/stateSig', async () => {
  // 1) isBoostTitle precision: accepts valid command/workstream/tag titles, rejects ordinary English prose
  assert.equal(isBoostTitle('/boost 深度排查'), true);
  assert.equal(isBoostTitle('@[Quote] /boost 渲染排查'), true);
  assert.equal(isBoostTitle('@[Quote]/boost 渲染排查'), true);
  assert.equal(isBoostTitle('W1 /boost 架构攻坚'), true);
  assert.equal(isBoostTitle('WOWN /boost 所有权回填'), true);
  assert.equal(isBoostTitle('[/boost] 深度排查'), true);
  assert.equal(isBoostTitle('架构重构 (/boost)'), true);
  assert.equal(isBoostTitle('Fix /boost button'), false, 'Ordinary English title starting with Fix must NOT match');
  assert.equal(isBoostTitle('Debug /boost discovery timeout'), false, 'Ordinary English title must NOT match');
  assert.equal(isBoostTitle('Review /boost PR'), false);
  assert.equal(isBoostTitle('Improve Boost SQL query'), false);
  assert.equal(isBoostTitle('关于 (/boost 按钮样式) 的讨论'), false, 'Prose inside parentheses mentioning /boost must NOT match');

  // 2) Concurrent cache race: slower earlier call must NOT clobber newer bypassCache refresh or post-clear cache
  clearBoostDiscoveryCache();
  let seqHit = 0;
  const raceH2 = createHttp2Server((req, res) => {
    seqHit += 1;
    const hitNum = seqHit;
    req.resume();
    if (hitNum === 1) {
      // Slow stale response finishes AFTER hit #2
      setTimeout(() => {
        if (!res.destroyed && !res.writableEnded) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ conversations: [{ id: makeConvId('1', '0', '4', '8', '0') }] }));
        }
      }, 180);
      return;
    }
    setTimeout(() => {
      if (!res.destroyed && !res.writableEnded) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ conversations: [{ id: makeConvId('2', '0', '4', '8', '0') }] }));
      }
    }, 30);
  });
  await new Promise((r) => raceH2.listen(0, '127.0.0.1', r));
  const racePort = raceH2.address().port;
  try {
    const env = { ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${racePort}`, ANTIGRAVITY_CSRF_TOKEN: 'csrf-race' };
    const pSlow = listRecentConversationsFromLs({ env, timeoutMs: 2000 });
    await new Promise((r) => setTimeout(r, 20));
    const freshRes = await listRecentConversationsFromLs({ env, timeoutMs: 2000, bypassCache: true });
    assert.equal(freshRes.ok, true);
    assert.equal(freshRes.conversations[0].id, makeConvId('2', '0', '4', '8', '0'));
    await pSlow;
    const cachedAfterRace = await listRecentConversationsFromLs({ env, timeoutMs: 2000 });
    assert.equal(cachedAfterRace.cached, true);
    assert.equal(
      cachedAfterRace.conversations[0].id,
      makeConvId('2', '0', '4', '8', '0'),
      'Slower earlier LS RPC must NOT overwrite fresher bypassCache entry'
    );

    // Clear cache while slow RPC is in flight must NOT re-populate cache
    seqHit = 0;
    clearBoostDiscoveryCache();
    const pPreClear = listRecentConversationsFromLs({ env, timeoutMs: 2000 });
    await new Promise((r) => setTimeout(r, 25));
    clearBoostDiscoveryCache();
    await pPreClear;
    const postClear = await listRecentConversationsFromLs({ env, timeoutMs: 2000 });
    assert.equal(postClear.cached, false, 'In-flight call started before clearBoostDiscoveryCache must NOT repopulate cache');
  } finally {
    clearBoostDiscoveryCache();
    await new Promise((r) => raceH2.close(r));
  }

  // 3) HTTP/2 GOAWAY(INTERNAL_ERROR) rejects stream cleanly without falling back to HTTP/1.1 or waiting full timeout
  clearBoostDiscoveryCache();
  let goawayConns = 0;
  const goawayH2 = createHttp2Server();
  goawayH2.on('session', (session) => {
    goawayConns += 1;
    session.on('stream', () => {
      session.goaway(2);
    });
  });
  await new Promise((r) => goawayH2.listen(0, '127.0.0.1', r));
  const goawayPort = goawayH2.address().port;
  try {
    const t0 = Date.now();
    const res = await listRecentConversationsFromLs({
      env: { ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${goawayPort}`, ANTIGRAVITY_CSRF_TOKEN: 'csrf-ga' },
      timeoutMs: 1200,
    });
    assert.equal(res.ok, false);
    assert.equal(goawayConns, 1, 'h2c server that sent GOAWAY must NOT receive a second HTTP/1.1 fallback connection');
    assert.ok(Date.now() - t0 < 500, 'GOAWAY must abort promptly instead of waiting full timeout');
  } finally {
    await new Promise((r) => goawayH2.close(r));
  }

  // 3b) Plain http://localhost falls back cleanly to IPv6 [::1] only when 127.0.0.1 returns ECONNREFUSED
  clearBoostDiscoveryCache();
  let v6Server = null;
  let v6Port = 0;
  try {
    v6Server = createHttp2Server((req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ conversations: [{ id: makeConvId('6', 'f', '4', '8', '0') }] }));
    });
    await new Promise((resolveV6, rejectV6) => {
      v6Server.once('error', rejectV6);
      v6Server.listen({ port: 0, host: '::1', ipv6Only: true }, () => {
        v6Server.removeListener('error', rejectV6);
        resolveV6();
      });
    });
    v6Port = v6Server.address().port;
  } catch {
    v6Server = null;
  }
  if (v6Server && v6Port) {
    try {
      const v6Res = await listRecentConversationsFromLs({
        env: { ANTIGRAVITY_LS_ADDRESS: `localhost:${v6Port}`, ANTIGRAVITY_CSRF_TOKEN: 'csrf-v6' },
        timeoutMs: 1500,
      });
      assert.equal(v6Res.ok, true, 'localhost should fall back to [::1] when 127.0.0.1 gets ECONNREFUSED');
      assert.equal(v6Res.conversations[0]?.id, makeConvId('6', 'f', '4', '8', '0'));
    } finally {
      clearBoostDiscoveryCache();
      await new Promise((r) => v6Server.close(r));
    }
  }

  // 4) Pure HTTP/1.1 chunked oversized body and malformed JSON handling
  clearBoostDiscoveryCache();
  let h1Mode = 'oversize';
  const h1Server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' });
    if (h1Mode === 'oversize') {
      res.write('{"conversations":[{"id":"');
      res.write('a'.repeat(1024));
      res.end('"}]}');
      return;
    }
    res.end('not-valid-json{{{');
  });
  await new Promise((r) => h1Server.listen(0, '127.0.0.1', r));
  const h1Port = h1Server.address().port;
  try {
    const env = { ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${h1Port}`, ANTIGRAVITY_CSRF_TOKEN: 'csrf-h1' };
    const bigRes = await listRecentConversationsFromLs({ env, timeoutMs: 2000, maxResponseBytes: 256 });
    assert.equal(bigRes.ok, false);
    assert.equal(bigRes.tooLarge, true, 'Chunked HTTP/1.1 response exceeding maxResponseBytes must abort as tooLarge');

    h1Mode = 'bad_json';
    const badRes = await listRecentConversationsFromLs({ env, timeoutMs: 2000 });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.invalidJson, true, 'Malformed HTTP/1.1 JSON must return ok:false, invalidJson:true');
  } finally {
    clearBoostDiscoveryCache();
    await new Promise((r) => h1Server.close(r));
  }

  // 5) Sidecar integration: live projects/*.json beats stale workspaceProjects, brain_fallback deduplicates child subagents,
  //    ?unbound=1 stays unbound, and flight event invalidates snapshot stateSig + emits SSE diagnostics_changed
  const sb = makeSandbox('ct-adv-sidecar-');
  const prevEnv = { ...process.env };
  let server;
  try {
    const ws = join(sb.dir, 'ws-live');
    const appDir = join(sb.dir, 'app');
    const dataDir = join(sb.dir, 'plugin_data');
    const cfgDir = join(sb.dir, 'agy_config');
    mkdirSync(ws, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(join(appDir, 'brain'), { recursive: true });
    mkdirSync(join(cfgDir, 'projects'), { recursive: true });

    const staleProjId = makeConvId('1', '1', '4', '8', '0');
    const liveProjId = makeConvId('7', '5', '4', '8', '0');
    const parentBoostId = makeConvId('b', '0', '4', '8', 'a');
    const childDiId = makeConvId('b', '1', '4', '8', 'b');
    const nestedL0Id = makeConvId('b', '2', '4', '8', 'c');

    const wsReal = realpathSync(ws);
    const wsHash = sha256(wsReal).slice(0, 16);
    updatePluginState(dataDir, (st) => {
      st.workspaceProjects[wsHash] = staleProjId;
    });
    writeFileSync(
      join(cfgDir, 'projects', `${liveProjId}.json`),
      JSON.stringify({
        id: liveProjId,
        name: 'ws-live',
        projectResources: { resources: [{ folderUri: pathToFileURL(wsReal).href }] },
      }),
      'utf8'
    );

    // Seed parent + 2-level child subagent transcripts in brain/ for brain_fallback dedup check
    writeFileSync(
      makeTranscriptPath(appDir, nestedL0Id),
      `${JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: '**Task**: /boost nested worker' })}\n${JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'l0 done' })}\n`,
      'utf8'
    );
    writeFileSync(
      makeTranscriptPath(appDir, childDiId),
      [
        JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: '**Task**: /boost investigator child' }),
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          tool_calls: [{ id: 'n1', name: 'invoke_subagent', args: { TypeName: 'DeepInvestigatorWorkerL0', Role: 'L0' } }],
        }),
        JSON.stringify({ step_index: 3, type: 'TOOL_RESPONSE', tool_call_id: 'n1', status: 'DONE', content: `conversationId: ${nestedL0Id}` }),
      ].join('\n') + '\n',
      'utf8'
    );
    writeFileSync(
      makeTranscriptPath(appDir, parentBoostId),
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\n@[Quote]/boost 顶层深度攻坚\n</USER_REQUEST>' }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          content: '顶层结论已生成',
          tool_calls: [{ id: 'p1', name: 'invoke_subagent', args: { TypeName: 'DeepInvestigator', Role: 'Root Investigator' } }],
        }),
        JSON.stringify({ step_index: 2, type: 'TOOL_RESPONSE', tool_call_id: 'p1', status: 'DONE', content: `conversationId: ${childDiId}` }),
      ].join('\n') + '\n',
      'utf8'
    );

    process.env.ANTIGRAVITY_APP_DATA_DIR = appDir;
    process.env.AGY_CONTROL_TOWER_DATA_DIR = dataDir;
    process.env.AGY_CONFIG_DIR = cfgDir;
    delete process.env.ANTIGRAVITY_LS_ADDRESS;
    delete process.env.ANTIGRAVITY_CSRF_TOKEN;
    delete process.env.ANTIGRAVITY_AGENTAPI_EXE;
    process.env.PATH = join(sb.dir, 'no-bin');
    clearBoostDiscoveryCache();

    server = new ControlTowerServer({ port: 0, token: 'adv-tok' });
    const { port } = await server.start();

    const apiReq = async (path, opts = {}) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: opts.method || 'GET',
        headers: {
          'x-sidecar-token': 'adv-tok',
          ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
      return { status: r.status, data: await r.json() };
    };

    // Live projects/*.json projectId beats stale state.workspaceProjects AND brain_fallback deduplicates child subagents
    const disc = await apiReq(`/api/boost/discover?workspace=${encodeURIComponent(wsReal)}`);
    assert.equal(disc.status, 200);
    assert.equal(disc.data.source, 'brain_fallback');
    assert.equal(
      disc.data.projectId,
      liveProjId,
      'Live projects/*.json binding must take precedence over stale state.workspaceProjects entry'
    );
    assert.deepEqual(
      disc.data.sessions.map((s) => s.id),
      [parentBoostId],
      'brain_fallback must deduplicate child DeepInvestigator & nested L0 subagent transcripts'
    );

    // Select workspace so recent-workspaces.json is populated, then verify ?unbound=1 report stays unbound
    await apiReq('/api/workspace/select', { method: 'POST', body: { workspace: wsReal } });
    const unboundRep = await apiReq('/api/diagnostics/report?unbound=1');
    assert.equal(unboundRep.status, 200);
    assert.equal(unboundRep.data.workspace?.bound, false, '?unbound=1 report must not leak recent workspace');

    // Subscribe to SSE, append a flight event, verify both diagnostics_changed SSE event and snapshot stateSig invalidation
    const snapBefore = await apiReq(`/api/snapshot?workspace=${encodeURIComponent(wsReal)}`);
    assert.equal(snapBefore.status, 200);
    const sigBefore = snapBefore.data.stateSig;

    // Seed logs dir via an initial event before opening SSE so fs.watch attaches immediately, then listen for next event
    appendFlightEvent(dataDir, { level: 'info', source: 'hook', event: 'version_sync_notified', message: 'seed' });
    const snapSeeded = await apiReq(`/api/snapshot?workspace=${encodeURIComponent(wsReal)}`);
    assert.notEqual(snapSeeded.data.stateSig, sigBefore, 'Appending flight event must advance snapshot stateSig');

    const sseGotDiagChanged = await new Promise((resolveSse) => {
      let buf = '';
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          sseReq.destroy();
          resolveSse(false);
        }
      }, 2000);
      const sseReq = httpRequest(
        {
          hostname: '127.0.0.1',
          port,
          path: `/api/events?token=adv-tok&workspace=${encodeURIComponent(wsReal)}`,
          method: 'GET',
        },
        (res) => {
          res.on('data', (chunk) => {
            buf += chunk.toString('utf8');
            if (buf.includes('event: connected') && !sseReq.__triggered) {
              sseReq.__triggered = true;
              appendFlightEvent(dataDir, {
                level: 'warn',
                source: 'hook',
                event: 'write_guard_triggered',
                message: 'Live SSE flight event',
              });
            }
            if (buf.includes('event: diagnostics_changed') && !done) {
              done = true;
              clearTimeout(timer);
              sseReq.destroy();
              resolveSse(true);
            }
          });
        }
      );
      sseReq.on('error', () => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolveSse(false);
        }
      });
      sseReq.end();
    });
    assert.equal(sseGotDiagChanged, true, 'Appending flight event must emit SSE diagnostics_changed event');

    const snapAfter = await apiReq(
      `/api/snapshot?workspace=${encodeURIComponent(wsReal)}&sinceSig=${encodeURIComponent(snapSeeded.data.stateSig)}`
    );
    assert.equal(snapAfter.status, 200);
    assert.notEqual(snapAfter.data.unchanged, true, 'Polling with old sinceSig must detect new flight event');
  } finally {
    clearBoostDiscoveryCache();
    if (server) await server.close();
    for (const k of Object.keys(process.env)) {
      if (!(k in prevEnv)) delete process.env[k];
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v !== undefined) process.env[k] = v;
    }
    sb.cleanup();
  }
});

test('ls-rpc whitelist, Connect error parsing, dual-mode controller_boost / draft_window / plain honesty, dual-state discover, and /api/boost/discover RPC slow threshold', async () => {
  // 1) Strict official /product.v1.ConversationService/* whitelist blocks undocumented methods
  const rejectedRpc = await callConversationServiceRpc('SendRawInternalStep', {}, {
    env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:1', ANTIGRAVITY_CSRF_TOKEN: 'tok' },
  });
  assert.equal(rejectedRpc.ok, false);
  assert.equal(rejectedRpc.errorCode, 'invalid_argument');

  const sb = makeSandbox('ct-dual-mode-boost-');
  const prevEnv = { ...process.env };
  let server;
  let h2Ls;
  let h1ErrServer;
  try {
    const ws = join(sb.dir, 'ws-dual');
    const appDir = join(sb.dir, 'app');
    const dataDir = join(sb.dir, 'plugin_data');
    const cfgDir = join(sb.dir, 'agy_config');
    mkdirSync(join(ws, '.agents'), { recursive: true });
    mkdirSync(join(appDir, 'brain'), { recursive: true });
    mkdirSync(join(cfgDir, 'projects'), { recursive: true });

    const wsReal = realpathSync(ws);
    const projId = makeConvId('6', '8', '4', '9', 'a');
    const ctrlId = makeConvId('c', '1', '4', '9', '0');
    const draftId1 = makeConvId('d', '1', '4', '9', '1');
    const draftId2 = makeConvId('d', '2', '4', '9', '2');
    const plainId = makeConvId('e', '1', '4', '9', '3');
    const truncActiveId = makeConvId('b', '1', '4', '9', '4');
    const plainIntendedId = makeConvId('b', '2', '4', '9', '5');
    const mockCallsFile = join(sb.dir, 'agentapi-calls.jsonl');

    writeFileSync(
      join(cfgDir, 'projects', `${projId}.json`),
      JSON.stringify({
        id: projId,
        name: 'ws-dual',
        projectResources: { resources: [{ folderUri: pathToFileURL(wsReal).href }] },
      }),
      'utf8'
    );

    const mockApi = join(sb.dir, 'mock-agentapi.mjs');
    writeFileSync(
      mockApi,
      `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const cmd = args[0] === 'agentapi' ? args[1] : args[0];
appendFileSync(${JSON.stringify(mockCallsFile)}, JSON.stringify({
  cmd,
  args,
  cwd: process.cwd(),
  envProjectId: process.env.ANTIGRAVITY_PROJECT_ID || '',
}) + '\\n', 'utf8');
if (cmd === 'new-conversation') {
  console.log(JSON.stringify({ conversationId: ${JSON.stringify(plainId)} }));
} else {
  console.log(JSON.stringify({ ok: true }));
}
`,
      'utf8'
    );
    chmodSync(mockApi, 0o755);

    const ctrlTp = makeTranscriptPath(appDir, ctrlId);
    writeFileSync(
      ctrlTp,
      `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '普通总控启动' })}\n`,
      'utf8'
    );

    const truncTp = makeTranscriptPath(appDir, truncActiveId);
    writeFileSync(
      truncTp,
      `${JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        content: '<USER_REQUEST>\n/boost 长任务 <truncated 8870 bytes> 末尾\n</USER_REQUEST>',
      })}\n${JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', content: '已深挖完成' })}\n`,
      'utf8'
    );
    writeFileSync(
      join(dirname(truncTp), 'transcript_full.jsonl'),
      `${JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        content: '<USER_REQUEST>\n/boost 长任务\n/boost is a [Slash Command]\n末尾\n</USER_REQUEST>',
      })}\n`,
      'utf8'
    );

    const intendedTp = makeTranscriptPath(appDir, plainIntendedId);
    writeFileSync(
      intendedTp,
      `${JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        content: '<USER_REQUEST>\n/boost 纯文本未点亮芯片任务\n</USER_REQUEST>',
      })}\n`,
      'utf8'
    );

    h1ErrServer = createServer((req, res) => {
      req.resume();
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 'invalid_argument', message: 'bad h1 model field' }));
    });
    await new Promise((r) => h1ErrServer.listen(0, '127.0.0.1', r));
    const h1ErrRes = await createConversationViaLs({
      model: 'bad',
      env: { ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${h1ErrServer.address().port}`, ANTIGRAVITY_CSRF_TOKEN: 'c1' },
    });
    assert.equal(h1ErrRes.ok, false);
    assert.equal(h1ErrRes.status, 400);
    assert.equal(h1ErrRes.errorCode, 'invalid_argument');
    assert.equal(h1ErrRes.errorMessage, 'bad h1 model field');

    let createMode = 'ok';
    let listDelayMs = 0;
    let draftSeq = 0;
    const createCalls = [];
    const h2Timers = [];
    h2Ls = createHttp2Server((req, res) => {
      let raw = '';
      req.on('data', (c) => {
        raw += c;
      });
      req.on('end', () => {
        const parsed = raw ? JSON.parse(raw) : {};
        if (req.url === '/product.v1.ConversationService/CreateConversation') {
          createCalls.push({ path: req.url, body: parsed, csrf: req.headers['x-antigravity-csrf-token'] });
          if (createMode === 'error') {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ code: 'failed_precondition', message: 'simulated create error' }));
            return;
          }
          if (createMode === 'slow') {
            const t = setTimeout(() => {
              if (!res.destroyed && !res.writableEnded) {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ conversation: { id: draftId1 } }));
              }
            }, 400);
            if (typeof t.unref === 'function') t.unref();
            h2Timers.push(t);
            return;
          }
          draftSeq += 1;
          const id = draftSeq === 1 ? draftId1 : draftId2;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              conversation: {
                id,
                metadata: { projectId: parsed.projectId || '', tags: parsed.tags || [] },
                annotations: { title: parsed.title || '' },
                state: { runState: 'RUN_STATE_IDLE' },
              },
            })
          );
          return;
        }
        if (req.url === '/product.v1.ConversationService/ListConversations') {
          const reply = () => {
            if (res.destroyed || res.writableEnded) return;
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                conversations: [
                  {
                    id: truncActiveId,
                    metadata: { projectId: projId, rootConversationId: truncActiveId },
                    annotations: { title: '/boost 长截断真实激活' },
                    state: { summary: '已深挖完成', runState: 'RUN_STATE_IDLE' },
                  },
                  {
                    id: plainIntendedId,
                    metadata: { projectId: projId, rootConversationId: plainIntendedId },
                    annotations: { title: '/boost 纯文本未激活' },
                    state: { summary: '普通回复', runState: 'RUN_STATE_IDLE' },
                  },
                ],
              })
            );
          };
          if (listDelayMs > 0) {
            const t = setTimeout(reply, listDelayMs);
            if (typeof t.unref === 'function') t.unref();
            h2Timers.push(t);
          } else {
            reply();
          }
          return;
        }
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 'unimplemented', message: 'unknown method' }));
      });
    });
    await new Promise((r) => h2Ls.listen(0, '127.0.0.1', r));
    const lsPort = h2Ls.address().port;

    createMode = 'slow';
    const slowCreate = await createConversationViaLs({
      title: 'no-retry',
      model: 'gemini-4-neon-xhigh',
      env: { ANTIGRAVITY_LS_ADDRESS: `localhost:${lsPort}`, ANTIGRAVITY_CSRF_TOKEN: 'csrf-dual' },
      timeoutMs: 100,
    });
    assert.equal(slowCreate.ok, false);
    assert.equal(slowCreate.timedOut, true);
    assert.equal(createCalls.length, 1, 'Timed-out h2c CreateConversation must NEVER retry over HTTP/1.1');
    createCalls.length = 0;
    createMode = 'ok';

    process.env.ANTIGRAVITY_APP_DATA_DIR = appDir;
    process.env.AGY_CONTROL_TOWER_DATA_DIR = dataDir;
    process.env.AGY_CONFIG_DIR = cfgDir;
    process.env.ANTIGRAVITY_AGENTAPI_EXE = mockApi;
    process.env.ANTIGRAVITY_LS_ADDRESS = `127.0.0.1:${lsPort}`;
    process.env.ANTIGRAVITY_CSRF_TOKEN = 'csrf-dual';
    clearBoostDiscoveryCache();

    server = new ControlTowerServer({ host: '127.0.0.1', port: 0, token: 'dual-tok' });
    const { port } = await server.start();
    const apiReq = async (path, bodyObj = null) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: bodyObj ? 'POST' : 'GET',
        headers: {
          'x-sidecar-token': 'dual-tok',
          ...(bodyObj ? { 'Content-Type': 'application/json' } : {}),
        },
        body: bodyObj ? JSON.stringify(bodyObj) : undefined,
      });
      return { status: r.status, data: await r.json() };
    };

    const initRes = await apiReq('/api/registry/init', { workspace: wsReal });
    assert.equal(initRes.status, 200);
    assert.equal(initRes.data.snapshot.capabilities.lsRpcAvailable, true);

    const noCtrlRes = await apiReq('/api/dispatch/create', {
      workspace: wsReal,
      topic: '无总控拒绝',
      model: 'Gemini 4 Neon (XHigh)',
      slashPrefix: '/boost',
      dispatchMode: 'controller_boost',
      prompt: '深挖问题',
    });
    assert.equal(noCtrlRes.status, 400);

    const badModeRes = await apiReq('/api/dispatch/create', {
      workspace: wsReal,
      topic: '非法模式',
      model: 'Gemini 4 Neon (XHigh)',
      slashPrefix: '/boost',
      dispatchMode: 'magic_hack',
      prompt: '深挖问题',
    });
    assert.equal(badModeRes.status, 400);

    const ctrlUpd = await apiReq('/api/controller/update', {
      workspace: wsReal,
      relPath: '.agents/SESSION-REGISTRY.md',
      expectedHash: initRes.data.snapshot.hash,
      controllerId: ctrlId,
      status: 'ONLINE',
      defaultModel: 'Gemini 4 Neon (XHigh)',
    });
    assert.equal(ctrlUpd.status, 200);
    assert.equal(ctrlUpd.data.snapshot.parsed.controller.boostActivated, false);

    // 2) draft_window via POST /api/dispatch/create: omits prompt, binds real projectId, strips pseudo /boost from clipboardPrompt
    const draftDisp = await apiReq('/api/dispatch/create', {
      workspace: wsReal,
      topic: '空白预建排查',
      model: 'Gemini 4 Neon (XHigh)',
      slashPrefix: '/boost',
      dispatchMode: 'draft_window',
      prompt: '/boost 请深挖渲染管线竞态',
    });
    assert.equal(draftDisp.status, 200);
    assert.equal(draftDisp.data.dispatchMode, 'draft_window');
    assert.equal(draftDisp.data.draftCreated, true);
    assert.equal(draftDisp.data.fallbackCopyOnly, false);
    assert.equal(draftDisp.data.slashChipActivated, false);
    assert.equal(draftDisp.data.conversationId, draftId1);
    assert.equal(draftDisp.data.projectId, projId);
    assert.equal(draftDisp.data.enrolled, true);
    assert.equal(/^\/boost(?=$|\s)/i.test(draftDisp.data.clipboardPrompt), false, 'clipboardPrompt must NOT start with pseudo /boost');
    assert.ok(draftDisp.data.clipboardPrompt.includes('请深挖渲染管线竞态'));
    assert.equal(createCalls.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(createCalls[0].body, 'prompt'), false, 'CreateConversation MUST omit prompt for empty idle draft window');
    assert.equal(createCalls[0].body.projectId, projId);
    assert.equal(createCalls[0].body.model, 'gemini-4-neon-xhigh');
    const draftRow = draftDisp.data.snapshot.parsed.activeSessions.find((s) => s.conversationId === draftId1);
    assert.equal(draftRow?.boostActivated, false, 'Empty draft window must NOT show fake-green boostActivated');
    assert.equal(draftRow?.boostIntended, true, 'Empty draft window should be marked boostIntended until chip is sent');

    // 3) controller_boost when controller is NOT boost-activated -> delivers [CT_BOOST_DISPATCH] with projectId+cwd, reports slashChipActivated: false
    const cbUnact = await apiReq('/api/dispatch/create', {
      workspace: wsReal,
      topic: '总控直派未点亮态',
      model: 'Gemini 4 Neon (XHigh)',
      slashPrefix: '/boost',
      dispatchMode: 'controller_boost',
      prompt: '/boost 核查缓存一致性',
    });
    assert.equal(cbUnact.status, 200);
    assert.equal(cbUnact.data.dispatchMode, 'controller_boost');
    assert.equal(cbUnact.data.deliveredToController, true);
    assert.equal(cbUnact.data.controllerBoostActivated, false);
    assert.equal(cbUnact.data.slashChipActivated, false);

    // Promote controller transcript to real activated Boost -> reports slashChipActivated: true
    writeFileSync(
      ctrlTp,
      `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '/boost is a [Slash Command] activated' })}\n`,
      'utf8'
    );
    await apiReq('/api/roadmap/init', { workspace: wsReal });
    await apiReq('/api/roadmap/node/upsert', {
      workspace: wsReal,
      id: 'WD1',
      milestoneId: 'M1',
      epic: 'Core',
      title: '无人值守路线图攻坚',
      ownership: ['plugin/lib/'],
      acceptance: 'npm test',
    });
    const rmCtrlBoost = await apiReq('/api/roadmap/node/dispatch-boost', {
      workspace: wsReal,
      id: 'WD1',
      dispatchMode: 'controller_boost',
    });
    assert.equal(rmCtrlBoost.status, 200);
    assert.equal(rmCtrlBoost.data.dispatchMode, 'controller_boost');
    assert.equal(rmCtrlBoost.data.deliveredToController, true);
    assert.equal(rmCtrlBoost.data.controllerBoostActivated, true);
    assert.equal(rmCtrlBoost.data.slashChipActivated, true);
    assert.equal(rmCtrlBoost.data.projectId, projId);

    const calls = readFileSync(mockCallsFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const lastCall = calls[calls.length - 1];
    assert.equal(lastCall.cmd, 'send-message');
    assert.equal(lastCall.envProjectId, projId);
    assert.equal(realpathSync(lastCall.cwd), wsReal);
    const sentMsg = lastCall.args[lastCall.args.length - 1];
    assert.ok(sentMsg.startsWith('[CT_BOOST_DISPATCH]'));
    assert.ok(sentMsg.includes('Model="inherit"'));
    assert.ok(sentMsg.includes('SKILL.md'));

    // 4) Roadmap draft_window succeeds -> omits prompt, strips prefix, copies node.ownership to paths
    const rmDraft = await apiReq('/api/roadmap/node/dispatch-boost', {
      workspace: wsReal,
      id: 'WD1',
      dispatchMode: 'draft_window',
    });
    assert.equal(rmDraft.status, 200);
    assert.equal(rmDraft.data.draftCreated, true);
    assert.equal(rmDraft.data.conversationId, draftId2);
    assert.equal(rmDraft.data.slashChipActivated, false);
    assert.equal(/^\/boost(?=$|\s)/i.test(rmDraft.data.clipboardPrompt), false);
    const rmDraftRow = rmDraft.data.snapshot.parsed.activeSessions.find((s) => s.conversationId === draftId2);
    assert.equal(rmDraftRow?.paths, 'plugin/lib');

    // 5) draft_window gracefully degrades to fallbackCopyOnly when LS returns Connect error
    createMode = 'error';
    const draftFallback = await apiReq('/api/dispatch/create', {
      workspace: wsReal,
      topic: 'LS失败降级',
      model: 'Gemini 4 Neon (XHigh)',
      slashPrefix: '/plan',
      dispatchMode: 'draft_window',
      prompt: '/plan 制定重构方案',
    });
    assert.equal(draftFallback.status, 200);
    assert.equal(draftFallback.data.draftCreated, false);
    assert.equal(draftFallback.data.fallbackCopyOnly, true);
    assert.equal(draftFallback.data.conversationId, '');
    assert.equal(draftFallback.data.enrolled, false);
    assert.equal(draftFallback.data.slashChipActivated, false);
    assert.equal(draftFallback.data.lsError, 'simulated create error');
    assert.equal(/^\/plan(?=$|\s)/i.test(draftFallback.data.clipboardPrompt), false);
    createMode = 'ok';

    // 6) Plain compatibility path with non-empty slashPrefix MUST honestly report slashChipActivated: false + slashNotice
    const plainSlash = await apiReq('/api/dispatch/create', {
      workspace: wsReal,
      topic: '兼容纯文本路径',
      model: 'Gemini 4 Neon (XHigh)',
      slashPrefix: '/teamwork',
      dispatchMode: 'plain',
      prompt: '验证诚实响应',
    });
    assert.equal(plainSlash.status, 200);
    assert.equal(plainSlash.data.dispatchMode, 'plain');
    assert.equal(plainSlash.data.slashChipActivated, false);
    assert.ok(String(plainSlash.data.slashNotice || '').includes('/teamwork'));

    // 1b) HTTP/1.1 literal JSON null must fail with invalidJson (consistent with h2c), and IPv6-only localhost Connect errors must NOT be swallowed by primary ECONNREFUSED
    const h1NullServer = createServer((req, res) => {
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('null');
    });
    await new Promise((r) => h1NullServer.listen(0, '127.0.0.1', r));
    try {
      const nullRes = await callConversationServiceRpc('ListConversations', {}, {
        env: { ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${h1NullServer.address().port}`, ANTIGRAVITY_CSRF_TOKEN: 'c-null' },
      });
      assert.equal(nullRes.ok, false);
      assert.equal(nullRes.invalidJson, true);
      assert.equal(nullRes.errorCode, 'invalid_response');
    } finally {
      await new Promise((r) => h1NullServer.close(r));
    }

    let v6ErrServer = null;
    try {
      v6ErrServer = createHttp2Server((req, res) => {
        req.resume();
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 'invalid_argument', message: 'bad model on ipv6' }));
      });
      await new Promise((ok, bad) => {
        v6ErrServer.once('error', bad);
        v6ErrServer.listen({ port: 0, host: '::1', ipv6Only: true }, () => {
          v6ErrServer.removeListener('error', bad);
          ok();
        });
      });
      const v6ErrRes = await createConversationViaLs({
        model: 'bad-model',
        env: { ANTIGRAVITY_LS_ADDRESS: `localhost:${v6ErrServer.address().port}`, ANTIGRAVITY_CSRF_TOKEN: 'c-v6e' },
      });
      assert.equal(v6ErrRes.ok, false);
      assert.equal(v6ErrRes.status, 400);
      assert.equal(v6ErrRes.errorCode, 'invalid_argument');
      assert.equal(v6ErrRes.errorMessage, 'bad model on ipv6');
      assert.notEqual(v6ErrRes.connRefused, true, 'Real Connect error from [::1] must not be masked as ECONNREFUSED');
    } catch (err) {
      if (err?.code !== 'EADDRNOTAVAIL' && err?.code !== 'EAFNOSUPPORT') throw err;
    } finally {
      if (v6ErrServer) await new Promise((r) => v6ErrServer.close(r));
    }

    // 1c) buildDraftConversationTitle preserves (/boost) on >75 char titles and English prose; buildDispatchPayload respects case & word boundaries; hasModelToolBoostTag ignores file paths
    const longDraftTitle = buildDraftConversationTitle(`W9 ${'超长任务标题描述'.repeat(12)}`, '/boost');
    assert.ok(longDraftTitle.length <= 80, `draft title length must be <=80, got ${longDraftTitle.length}`);
    assert.ok(longDraftTitle.endsWith('(/boost)'), 'long draft title must preserve trailing (/boost) tag');
    assert.equal(isBoostTitle(longDraftTitle), true);
    const proseDraftTitle = buildDraftConversationTitle('Fix /boost button', '/boost');
    assert.ok(proseDraftTitle.endsWith('(/boost)'), 'English prose title must still append (/boost) tag');
    assert.equal(isBoostTitle(proseDraftTitle), true);
    assert.equal(buildDispatchPayload({ prompt: '/BOOST fix', slashPrefix: '/boost', includeSlashPrefix: true }), '/BOOST fix');
    assert.equal(buildDispatchPayload({ prompt: '/boosted fix', slashPrefix: '/boost', includeSlashPrefix: true }), '/boost /boosted fix');
    assert.equal(hasModelToolBoostTag('Gemini 4 Neon (XHigh) + /boost (待手选芯片)'), true);
    assert.equal(hasModelToolBoostTag('src/boost/tool.mjs'), false);

    // 7) GET /api/boost/discover dual-state (including empty idle draft_window status=IDLE) + RPC_API_ROUTES thresholds (200ms silent, 650ms slow_rpc not slow_api)
    const onlySlashErr = await apiReq('/api/dispatch/create', {
      workspace: wsReal,
      topic: '/boost',
      model: 'Gemini 4 Neon (XHigh)',
      slashPrefix: '/boost',
      dispatchMode: 'draft_window',
      prompt: '/boost /plan',
    });
    assert.equal(onlySlashErr.status, 400, 'Slash-only prompt + slash-only topic must be rejected as empty body');

    const titleFallbackDraft = await apiReq('/api/dispatch/create', {
      workspace: wsReal,
      topic: '仅标题正文回退',
      model: 'Gemini 4 Neon (XHigh)',
      slashPrefix: '/boost',
      dispatchMode: 'draft_window',
      prompt: '/boost',
      enroll: false,
    });
    assert.equal(titleFallbackDraft.status, 200);
    assert.ok(titleFallbackDraft.data.clipboardPrompt.includes('仅标题正文回退'));
    assert.equal(/^\/boost(?=$|\s)/i.test(titleFallbackDraft.data.clipboardPrompt.trim()), false);

    // Snapshot activeSessions detects isBoostTitle(topic) even without /boost in modelTool, and ignores path-like modelTool
    const topicBoostId = makeConvId('f', '1', '4', '9', '6');
    const pathToolId = makeConvId('f', '2', '4', '9', '7');
    const snapBeforeEnroll = await apiReq(`/api/snapshot?workspace=${encodeURIComponent(wsReal)}`);
    const e1 = await apiReq('/api/sessions/upsert', {
      workspace: wsReal,
      expectedHash: snapBeforeEnroll.data.hash,
      conversationId: topicBoostId,
      topic: '/boost 仅标题登记会话',
      modelTool: 'Gemini 4 Neon (XHigh)',
      lockStatus: '纯离线无锁',
      status: 'ACTIVE',
      paths: '-',
    });
    const e2 = await apiReq('/api/sessions/upsert', {
      workspace: wsReal,
      expectedHash: e1.data.snapshot.hash,
      conversationId: pathToolId,
      topic: '普通目录排查',
      modelTool: 'src/boost/helper',
      lockStatus: '纯离线无锁',
      status: 'ACTIVE',
      paths: '-',
    });
    const topicBoostRow = e2.data.snapshot.parsed.activeSessions.find((s) => s.conversationId === topicBoostId);
    const pathToolRow = e2.data.snapshot.parsed.activeSessions.find((s) => s.conversationId === pathToolId);
    assert.equal(topicBoostRow?.boostIntended, true, 'activeSessions must detect boostIntended from isBoostTitle(topic)');
    assert.equal(pathToolRow?.boostIntended, false, 'Path-like modelTool src/boost/helper must NOT trigger boostIntended');

    // Relaying unactivated boostIntended session includes truthful unactivated disclaimer
    const relayUnact = await apiReq('/api/boost/relay', {
      workspace: wsReal,
      conversationId: plainIntendedId,
      deliverNow: true,
      forceDeliver: true,
    });
    assert.equal(relayUnact.status, 200);
    assert.equal(relayUnact.data.boostActivated, false);
    assert.equal(relayUnact.data.boostIntended, true);
    const relayCalls = readFileSync(mockCallsFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const lastRelayMsg = String(relayCalls[relayCalls.length - 1]?.args?.slice(-1)[0] || '');
    assert.ok(lastRelayMsg.includes('未检测到 /boost 芯片激活'), 'Relaying unactivated session must note chip was not activated');

    await apiReq('/api/diagnostics/clear', {});
    listDelayMs = 200;
    clearBoostDiscoveryCache();
    const discMid = await apiReq(`/api/boost/discover?workspace=${encodeURIComponent(wsReal)}&refresh=1`);
    assert.equal(discMid.status, 200);
    const diagMid = await apiReq('/api/diagnostics?limit=50');
    assert.equal(
      diagMid.data.events.some(
        (e) => (e.event === 'slow_api' || e.event === 'slow_rpc') && String(e.message || '').includes('/api/boost/discover')
      ),
      false,
      '/api/boost/discover at ~200ms (between 100ms SLOW_OP and 500ms SLOW_RPC) must log neither slow_api nor slow_rpc'
    );

    listDelayMs = 650;
    clearBoostDiscoveryCache();
    const disc = await apiReq(`/api/boost/discover?workspace=${encodeURIComponent(wsReal)}&refresh=1`);
    assert.equal(disc.status, 200);
    assert.equal(disc.data.source, 'ls');
    const actItem = disc.data.sessions.find((s) => s.id === truncActiveId);
    const intItem = disc.data.sessions.find((s) => s.id === plainIntendedId);
    const idleDraftItem = disc.data.sessions.find((s) => s.id === draftId1);
    assert.ok(actItem, 'Truncated real Boost session must be discovered');
    assert.equal(actItem.boostActivated, true, 'Truncated real Boost must resolve to boostActivated=true via transcript_full.jsonl');
    assert.equal(actItem.boostIntended, false);
    assert.ok(intItem, 'Unactivated plain-text /boost session must still be shown in radar');
    assert.equal(intItem.boostActivated, false, 'Plain-text /boost must NOT claim boostActivated=true');
    assert.equal(intItem.boostIntended, true);
    assert.equal(intItem.status, 'DONE');
    assert.equal(intItem.boostPipeline, null);
    assert.ok(idleDraftItem, 'Enrolled empty draft_window must appear in Boost radar');
    assert.equal(idleDraftItem.status, 'IDLE', 'Empty 0-step draft_window must report status=IDLE instead of DONE');

    const diag = await apiReq('/api/diagnostics?limit=50');
    assert.equal(
      diag.data.events.some((e) => e.event === 'slow_api' && String(e.message || '').includes('/api/boost/discover')),
      false,
      '/api/boost/discover must NOT log slow_api even above SLOW_RPC_THRESHOLD_MS'
    );
    assert.equal(
      diag.data.events.some((e) => e.event === 'slow_rpc' && String(e.message || '').includes('/api/boost/discover')),
      true,
      '/api/boost/discover above SLOW_RPC_THRESHOLD_MS (500ms) must be classified as slow_rpc'
    );

    for (const t of h2Timers) clearTimeout(t);
  } finally {
    clearBoostDiscoveryCache();
    if (server) await server.close();
    if (h2Ls) await new Promise((r) => h2Ls.close(r));
    if (h1ErrServer) await new Promise((r) => h1ErrServer.close(r));
    for (const k of Object.keys(process.env)) {
      if (!(k in prevEnv)) delete process.env[k];
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v !== undefined) process.env[k] = v;
    }
    sb.cleanup();
  }
});
