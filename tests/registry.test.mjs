import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  archiveActiveSession,
  deleteQueueRow,
  extractTemplates,
  extractTemplatesFromMarkdown,
  isActiveController,
  normalizeStatusHead,
  parseRegistry,
  rolloverArchivedSessions,
  updateControllerSection,
  updateLeaseSection,
  upsertActiveSessionRow,
  upsertQueueRow,
} from '../plugin/lib/registry.mjs';
import { makeConvId } from './helpers.mjs';

test('registry parses and mutates Sections 1..5 cleanly while sanitizing markdown pipes', () => {
  const templatesPath = join(process.cwd(), 'plugin', 'skills', 'control-tower', 'references', 'templates.md');
  const templates = extractTemplates(templatesPath);
  assert.ok(templates.registrySkeleton.includes('独占资源租约'));
  assert.ok(templates.bootstrapPrompt.includes('control-tower'));
  assert.ok(templates.handoverTemplate.includes('总控换届快照'));

  let md = templates.registrySkeleton;
  const initParsed = parseRegistry(md);
  assert.equal(initParsed.queue.length, 0, 'Skeleton <T1> placeholder must not parse as a real queue item');
  assert.equal(initParsed.controller.defaultModel, 'Gemini 4 Neon (XHigh)');
  assert.equal(initParsed.lease.lockStatus.includes('`'), false, 'Lease lockStatus must not retain stray backticks');

  const ctrlId = makeConvId('c', '1', '4', '8', 'a');
  const workerId = makeConvId('b', '2', '4', '8', 'd');

  // Section 2: Controller update + history append
  md = updateControllerSection(md, {
    controllerId: ctrlId,
    status: 'ONLINE',
    defaultModel: 'Orchestrator (Neon)',
    appendHistory: true,
    summary: '首任测试总控|带管道符',
  });
  let parsed = parseRegistry(md);
  assert.equal(parsed.controller.currentControllerId, ctrlId);
  assert.equal(parsed.controller.currentControllerStatus, 'ONLINE');
  assert.equal(isActiveController(ctrlId, parsed), true);
  assert.equal(isActiveController(ctrlId.slice(0, 8), parsed), true);
  assert.equal(isActiveController(workerId, parsed), false);
  assert.equal(parsed.controller.handoverHistory.length, 1);
  assert.equal(parsed.controller.handoverHistory[0].summary, '首任测试总控/带管道符');

  // Section 1: Lease lock & release
  md = updateLeaseSection(md, {
    lockStatus: 'LOCKED',
    holder: workerId,
    resource: '测试环境 A',
    since: '2026-11-21',
  });
  parsed = parseRegistry(md);
  assert.equal(parsed.lease.lockStatus, 'LOCKED');
  assert.equal(parsed.lease.holder, workerId);

  // Section 3: Upsert active session
  md = upsertActiveSessionRow(md, {
    conversationId: workerId,
    topic: '协议解析重构',
    modelTool: 'Orchestrator (Neon)',
    lockStatus: '持独占锁',
    status: 'ACTIVE',
    paths: 'plugin/lib/',
  });
  parsed = parseRegistry(md);
  assert.equal(parsed.activeSessions.length, 1);
  assert.equal(parsed.activeSessions[0].conversationId, workerId);
  assert.equal(parsed.activeSessions[0].topic, '协议解析重构');

  // Section 3 -> Section 4: Archive session
  md = archiveActiveSession(md, {
    conversationId: workerId,
    milestone: 'M1 解析收敛',
    summary: '已合入并通过单测',
  });
  parsed = parseRegistry(md);
  assert.equal(parsed.activeSessions.length, 0);
  assert.equal(parsed.archivedSessions.length, 1);
  assert.equal(parsed.archivedSessions[0].conversationId, workerId);
  assert.equal(parsed.archivedSessions[0].milestone, 'M1 解析收敛');

  // Section 5: Queue upsert + rename + delete
  md = upsertQueueRow(md, {
    id: 'T9',
    summary: '测试队列任务',
    status: 'RUNNING',
    route: 'L2 Orchestrator (Neon)',
  });
  md = upsertQueueRow(md, {
    id: 'T10',
    summary: '第二个任务',
    status: 'QUEUED',
    route: 'L1 Gemini 4 Hydrogen (XHigh)',
    requireNew: true,
  });
  assert.throws(
    () => upsertQueueRow(md, { id: 'T9', summary: '重复新增拦截', requireNew: true }),
    (err) => err?.status === 409 && err?.extra?.error === 'duplicate_id'
  );
  assert.throws(
    () => upsertQueueRow(md, { originalId: 'T9', id: 'T10', summary: '重命名吞数据拦截' }),
    (err) => err?.status === 409 && err?.extra?.error === 'duplicate_id'
  );
  parsed = parseRegistry(md);
  assert.ok(parsed.queue.some((q) => q.id === 'T9' && q.status === 'RUNNING'));
  assert.ok(parsed.queue.some((q) => q.id === 'T10'));

  md = deleteQueueRow(md, 'T9');
  md = deleteQueueRow(md, 'T10');
  parsed = parseRegistry(md);
  assert.equal(parsed.queue.some((q) => q.id === 'T9'), false);

  // CRLF templates & non-hex short worker ID prefix non-collision
  const rawCrlf = readFileSync(templatesPath, 'utf8').replace(/\r?\n/g, '\r\n');
  const parsedCrlf = extractTemplatesFromMarkdown(rawCrlf);
  assert.equal(parsedCrlf.registrySkeleton, templates.registrySkeleton);
  assert.ok(parsedCrlf.handoverTemplate.length > 80);

  md = upsertActiveSessionRow(md, {
    conversationId: 'worker-1',
    topic: '子任务 1',
    modelTool: 'Neon',
    lockStatus: '纯离线无锁',
    status: 'ACTIVE',
    paths: '-',
  });
  md = upsertActiveSessionRow(md, {
    conversationId: 'worker-10',
    topic: '子任务 10',
    modelTool: 'Neon',
    lockStatus: '纯离线无锁',
    status: 'ACTIVE',
    paths: '-',
  });
  assert.equal(parseRegistry(md).activeSessions.length, 2);

  // v1.11.0: Compound status head normalization & Section 4 archive rollover
  assert.equal(normalizeStatusHead('STANDBY（0 次压缩可续接）'), 'STANDBY');
  assert.equal(normalizeStatusHead('DONE（已完成验收）'), 'DONE');
  assert.equal(normalizeStatusHead('**INSTALLED_ON_W48_AND_RECEIPT_WRITTEN**（0 crash）'), 'DONE');

  for (let i = 1; i <= 60; i += 1) {
    const cid = makeConvId('d', '1', '4', '8', 'a').slice(0, -2) + String(i).padStart(2, '0');
    md = upsertActiveSessionRow(md, {
      conversationId: cid,
      topic: `M-${i}`,
      modelTool: 'Neon',
      lockStatus: 'UNLOCKED',
      status: 'ACTIVE',
      paths: '-',
    });
    md = archiveActiveSession(md, { conversationId: cid, milestone: `里程碑 ${i}`, summary: `产出 ${i}` });
  }
  assert.ok(parseRegistry(md).archivedTotal >= 61);
  const roll1 = rolloverArchivedSessions(md, '', { keepCount: 10 });
  assert.ok(roll1.rolledCount >= 51);
  assert.equal(roll1.keptCount, 10);
  assert.equal(parseRegistry(roll1.nextRegistryMd).archivedTotal, 10);
  assert.ok(roll1.nextArchiveMd.includes('SESSION-ARCHIVE'));
  assert.ok(roll1.nextArchiveMd.includes('里程碑 1'));
  const roll2 = rolloverArchivedSessions(roll1.nextRegistryMd, roll1.nextArchiveMd, { keepCount: 10 });
  assert.equal(roll2.rolledCount, 0);
});
