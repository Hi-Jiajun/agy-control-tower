import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  appendFlightEvent,
  buildDiagnosticReport,
  clearFlightLogs,
  FLIGHT_EVENT_LABELS,
  getFlightLogPath,
  readFlightEvents,
  sanitizeLogString,
  sanitizeLogValue,
  summarizeFlightEvents,
} from '../plugin/lib/logger.mjs';
import { formatMinerMarkdown, mineTelemetryAndLogs, parseArgs } from '../scripts/ct-miner.mjs';
import { makeConvId, makeSandbox, makeTranscriptPath } from './helpers.mjs';

test('Flight recorder logger sanitizes secrets/paths, rotates files, and summarizes health', () => {
  const sb = makeSandbox('ct-logger-');
  try {
    const dataDir = join(sb.dir, 'plugin_data');
    const fakeHomeSample = '/' + 'home' + '/alice/secret/project';
    const fakeWinHomeSample = 'C:\\' + 'Us' + 'ers\\bob\\AppData\\Local\\secret';
    const fakeIpSample = '192.' + '168.10.25';

    const clean = sanitizeLogString(
      `Failed at ${fakeHomeSample} and ${fakeWinHomeSample} via http://${fakeIpSample}:8080/?token=abc12345 Bearer supersecretkey999`
    );
    assert.equal(clean.includes('alice'), false);
    assert.equal(clean.includes('bob'), false);
    assert.equal(clean.includes(fakeIpSample), false);
    assert.equal(clean.includes('abc12345'), false);
    assert.equal(clean.includes('supersecretkey999'), false);
    assert.ok(clean.includes('<HOME>'));
    assert.ok(clean.includes('<PRIVATE_IP>'));
    assert.ok(clean.includes('<REDACTED>'));

    const sanitizedObj = sanitizeLogValue({ apiToken: 'xyz', nested: { password: 'p1', ok: true } });
    assert.equal(sanitizedObj.apiToken, '[REDACTED]');
    assert.equal(sanitizedObj.nested.password, '[REDACTED]');
    assert.equal(sanitizedObj.nested.ok, true);

    // Rotation test with small maxBytes
    for (let i = 0; i < 8; i += 1) {
      appendFlightEvent(
        dataDir,
        {
          level: i === 7 ? 'error' : i % 2 === 0 ? 'warn' : 'info',
          source: 'hook',
          event: i === 2 ? 'write_guard_triggered' : i === 4 ? 'slow_hook' : 'sample_event',
          durationMs: i === 4 ? 150 : 10,
          conv: makeConvId('a', '1', '4', '8', 'f'),
          message: `msg-${i}-${'x'.repeat(60)}`,
        },
        { maxBytes: 300, maxFiles: 3 }
      );
    }

    const logPath = getFlightLogPath(dataDir);
    assert.equal(existsSync(logPath), true);
    assert.equal(existsSync(`${logPath}.1`), true);

    const events = readFlightEvents(dataDir, { limit: 20 });
    assert.ok(events.length >= 2);
    assert.equal(events[0].level, 'error');
    assert.equal(events[0].conv.length, 8);

    const summary = summarizeFlightEvents(dataDir);
    assert.equal(summary.byLevel.error, 1);
    assert.ok(summary.total >= 2);

    clearFlightLogs(dataDir);
    assert.equal(readFlightEvents(dataDir).length, 0);
  } finally {
    sb.cleanup();
  }
});

test('Ring 2 telemetry miner clusters sandbox cache drops, edit mismatches, and flight errors into proposals', () => {
  const sb = makeSandbox('ct-miner-');
  try {
    const appData = join(sb.dir, 'app_data');
    const dataDir = join(sb.dir, 'plugin_data');
    const convA = makeConvId('a', '1', '4', '8', '1');
    const tp = makeTranscriptPath(appData, convA);

    const rows = [
      { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 10000, cache_read_tokens: 90000, output_tokens: 500 },
      { step_index: 2, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 5000, cache_read_tokens: 95000, output_tokens: 400 },
      { step_index: 3, type: 'PLANNER_RESPONSE', model: 'gemini-4-carbon-high', input_tokens: 80000, cache_read_tokens: 20000, output_tokens: 600 },
      { step_index: 4, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 75000, cache_read_tokens: 25000, output_tokens: 400 },
      { step_index: 5, type: 'PLANNER_RESPONSE', model: 'gemini-4-carbon-high', input_tokens: 85000, cache_read_tokens: 15000, output_tokens: 400 },
      { step_index: 6, type: 'GENERIC', status: 'ERROR', content: 'target content not found' },
      { step_index: 7, type: 'GENERIC', status: 'ERROR', content: 'target content not found' },
      { step_index: 8, type: 'GENERIC', status: 'ERROR', content: 'target content not found' },
    ];
    writeFileSync(tp, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');

    const convOrch = makeConvId('b', '2', '4', '8', '2');
    const tpOrch = makeTranscriptPath(appData, convOrch);
    writeFileSync(
      tpOrch,
      [
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-neon-xhigh',
          input_tokens: 15000,
          cache_read_tokens: 120000,
          output_tokens: 400,
          tool_calls: [{ name: 'exit_plan_mode' }],
        }),
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-4-hydrogen-xhigh',
          input_tokens: 80000,
          cache_read_tokens: 40000,
          output_tokens: 500,
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    const convOrchDirect = makeConvId('c', '3', '4', '8', '3');
    writeFileSync(
      makeTranscriptPath(appData, convOrchDirect),
      `${JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        model: 'gemini-pro-orchestrator-neon',
        input_tokens: 12000,
        cache_read_tokens: 90000,
        output_tokens: 300,
      })}\n`,
      'utf8'
    );

    const convLegacy = makeConvId('d', '4', '4', '8', '4');
    writeFileSync(
      makeTranscriptPath(appData, convLegacy),
      `${JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        model: 'gemini-flash-worker-agy',
        input_tokens: 20000,
        cache_read_tokens: 40000,
        output_tokens: 200,
      })}\n`,
      'utf8'
    );

    const parsedSpace = parseArgs(['--days', '3', '--max', '50', '--out', '/tmp/r.md', '--json']);
    assert.equal(parsedSpace.days, 3);
    assert.equal(parsedSpace.maxConversations, 50);
    assert.equal(parsedSpace.out, '/tmp/r.md');
    assert.equal(parsedSpace.json, true);

    const parsedEq = parseArgs(['--days=5', '--max=30']);
    assert.equal(parsedEq.days, 5);
    assert.equal(parsedEq.maxConversations, 30);

    appendFlightEvent(dataDir, {
      level: 'error',
      source: 'sidecar',
      event: 'api_internal_error',
      message: 'Simulated error for miner',
    });

    const report = mineTelemetryAndLogs({ days: 7, appDataDir: appData, dataDir });
    assert.equal(report.scannedConversations, 4);
    assert.equal(report.totalPlannerSteps, 9);
    assert.equal(report.editMismatchCount, 3);
    assert.equal(report.orchestratorComparison.customOrchestrator.sessions, 1);
    assert.equal(report.orchestratorComparison.customOrchestratorDirect.sessions, 1);
    assert.equal(report.orchestratorComparison.legacyOrchestrator.sessions, 1);
    const ids = report.proposals.map((p) => p.id);
    assert.ok(ids.includes('PROP-CACHE-SWITCH'), `Expected PROP-CACHE-SWITCH in ${ids.join(',')}`);
    assert.ok(ids.includes('PROP-EDIT-MISMATCH'), `Expected PROP-EDIT-MISMATCH in ${ids.join(',')}`);
    assert.ok(ids.includes('PROP-FLIGHT-ERRORS'), `Expected PROP-FLIGHT-ERRORS in ${ids.join(',')}`);

    const md = formatMinerMarkdown(report);
    assert.ok(md.includes('Control Tower 遥测复盘与改进提案报告'));
    assert.ok(md.includes('新版 Orchestrator vs 纯单模型实测对比'));
    assert.ok(md.includes('新版 Orchestrator (纯规划/直答)'));
    assert.ok(md.includes('PROP-CACHE-SWITCH'));
  } finally {
    sb.cleanup();
  }
});

test('buildDiagnosticReport preserves Markdown blank lines, masks UUIDs in detail, includes boostModel, and redacts header/key secrets', () => {
  const sb = makeSandbox('ct-diag-report-');
  try {
    const dataDir = join(sb.dir, 'plugin_data');
    const fakeKey = 'sk-' + 'proj-' + 'abcdefghijklmnopqrstuvwxyz1234';
    const fakeGKey = 'AI' + 'zaSyD1234567890abcdefghijklmno';
    const cleanHeaders = sanitizeLogString(
      `x-sidecar-token: topsecret123 x-antigravity-csrf-token=csrf999 ANTIGRAVITY_CSRF_TOKEN=envcsrf777 Authorization: Basic dXNlcjpzZWNyZXQ= key=${fakeKey} alt=${fakeGKey}`
    );
    assert.equal(cleanHeaders.includes('topsecret123'), false);
    assert.equal(cleanHeaders.includes('csrf999'), false);
    assert.equal(cleanHeaders.includes('envcsrf777'), false);
    assert.equal(cleanHeaders.includes('dXNlcjpzZWNyZXQ='), false);
    assert.equal(cleanHeaders.includes(fakeKey), false);
    assert.equal(cleanHeaders.includes(fakeGKey), false);

    const rawUuid = makeConvId('a', 'b', '4', '9', 'c');
    const errUuid = makeConvId('e', 'f', '4', '8', 'd');
    appendFlightEvent(dataDir, {
      level: 'warn',
      source: 'sidecar',
      event: 'boost_relay_deliver_failed',
      conv: rawUuid,
      message: `Relay failed for ${rawUuid}`,
      detail: { nested: { targetConv: rawUuid }, note: `ref ${rawUuid}` },
    });
    appendFlightEvent(dataDir, {
      level: 'error',
      source: 'sidecar',
      event: 'api_internal_error',
      conv: errUuid,
      message: `Fatal dispatch failure for ${errUuid}`,
      detail: { failedConv: errUuid },
    });

    const report = buildDiagnosticReport({
      dataDir,
      pluginMeta: { version: '1.12.0' },
      agentApiAvailable: false,
      workspaceSummary: {
        bound: true,
        registryExists: true,
        registryMode: '.agents/SESSION-REGISTRY.md',
        contentBytes: 4096,
        leaseSlots: 1,
        activeSessions: 2,
        archivedTotal: 3,
        unreadCounts: { P0: 0, P1: 1, P2: 0, total: 1 },
      },
      effectiveSettings: {
        modelGuardPolicy: 'compatible',
        l0ControllerModel: 'Gemini 4 Neon (XHigh)',
        l2StandardModel: 'Orchestrator (Neon Extra High)',
        boostModel: 'Gemini 4 Carbon (High)',
        dispatchSurfacePolicy: 'hidden_first',
        exclusiveLeaseEnabled: true,
        registryWriteGuard: 'ask',
        logVerbose: true,
      },
    });

    assert.equal(report.settings.boostModel, 'Gemini 4 Carbon (High)');
    assert.ok(report.markdown.includes('</summary>\n\n### 1. 运行环境与组件自检'));
    assert.ok(report.markdown.includes('\n\n### 2. 生效配置摘要'));
    assert.ok(report.markdown.includes('Gemini 4 Carbon (High)'));
    assert.equal(report.markdown.includes(rawUuid), false, 'Markdown must mask full UUIDs');
    assert.equal(report.markdown.includes(errUuid), false, 'Markdown must mask full error UUIDs');
    const fullReportSerialized = JSON.stringify(report);
    assert.equal(fullReportSerialized.includes(rawUuid), false, 'Entire JSON report must mask full UUIDs');
    assert.equal(
      fullReportSerialized.includes(errUuid),
      false,
      'report.summary.recentErrors must mask full UUIDs'
    );
    const warnEv = report.events.find((e) => e.event === 'boost_relay_deliver_failed');
    assert.ok(warnEv?.detail?.nested?.targetConv?.startsWith(`#${rawUuid.slice(0, 8)}`));
    assert.ok(report.summary.recentErrors[0]?.message?.includes(`#${errUuid.slice(0, 8)}`));
    assert.ok(FLIGHT_EVENT_LABELS.boost_relay_deliver_failed);
    assert.ok(FLIGHT_EVENT_LABELS.stop_wake_deferred_focus_gate);
    assert.ok(FLIGHT_EVENT_LABELS.deferred_receipt_injected);
    assert.ok(FLIGHT_EVENT_LABELS.api_internal_error);
  } finally {
    sb.cleanup();
  }
});
