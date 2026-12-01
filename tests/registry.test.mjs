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

  // v1.12.0: Multi-slot Section 1 lease parsing & isolated per-slot update/release
  const multiSlotMd = `# 双槽位测试台账

## 一、当前独占资源租约

### 1.1 电视真机独占锁

| 字段 | 当前值 |
| --- | --- |
| **锁状态** | \`LOCKED\` |
| **持锁会话** | \`worker-tv-1\` |
| **独占对象与任务** | 电视硬件设备 |
| **租约起始时间** | \`04:03\` |
| **允许操作范围与保护现场** | 保持静音息屏 |
| **交还解锁判据** | 还原音量 |

### 1.2 影音库与烘焙栈应用锁

| 字段 | 当前值 |
| --- | --- |
| **锁状态** | \`UNLOCKED\` |
| **持锁会话** | \`-\` |
| **独占对象与任务** | 媒体服务容器栈 |
| **租约起始时间** | \`-\` |
| **允许操作范围与保护现场** | 禁止触碰备份盘 |
| **交还解锁判据** | 服务稳态 |

## 二、常驻主交流总控会话
- **当前现役总控会话**：\`ctrl-1\`（状态：\`ONLINE\`）
`;
  const parsedMulti = parseRegistry(multiSlotMd);
  assert.equal(parsedMulti.leases.length, 2);
  assert.ok(parsedMulti.lease.lockStatus.includes('LOCKED'), 'Held first slot must not be overwritten by later UNLOCKED slot');
  assert.equal(parsedMulti.lease.holder, 'worker-tv-1');

  const updatedSlot0 = updateLeaseSection(multiSlotMd, {
    slotIndex: 0,
    lockStatus: 'UNLOCKED',
    holder: '-',
    since: '-',
    resource: '电视硬件设备(已测完)',
  });
  const reParsed = parseRegistry(updatedSlot0);
  assert.equal(reParsed.leases[0].lockStatus, 'UNLOCKED');
  assert.equal(reParsed.leases[0].resource, '电视硬件设备(已测完)');
  assert.equal(reParsed.leases[1].resource, '媒体服务容器栈', 'Slot 1 resource must stay intact when editing Slot 0');
});

test('plain-Chinese headings work across parse and all mutators, updateControllerSection preserves defaultModel with appendHistory, and boostTemplate is extracted', () => {
  const templatesPath = join(process.cwd(), 'plugin', 'skills', 'control-tower', 'references', 'templates.md');
  const templates = extractTemplates(templatesPath);
  assert.ok(templates.boostTemplate.includes('深度攻坚'), 'extractTemplates must extract 4.6 boostTemplate body');
  assert.equal(
    /^\/boost(?=$|\s)/i.test(templates.boostTemplate.trim()),
    false,
    '4.6 boostTemplate must NOT start with pseudo plain-text /boost prefix'
  );
  assert.ok(templates.boostTemplate.includes('Model="inherit"'), '4.6 boostTemplate must mandate explicit Model="inherit"');
  assert.ok(templates.boostTemplate.includes('<controllerId>'));

  const ctrlId = makeConvId('c', '2', '4', '8', 'a');
  const workerId = makeConvId('b', '3', '4', '8', 'f');
  let md = `# 精简中文标题台账

## 一、独占锁

| 字段 | 当前值 |
| --- | --- |
| **锁状态** | \`IDLE\` |
| **持锁会话** | \`-\` |
| **独占对象与任务** | \`-\` |
| **租约起始时间** | \`-\` |
| **允许操作范围与保护现场** | \`-\` |
| **交还解锁判据** | \`-\` |

## 二、当前总控会话

- **当前总控会话**：\`<尚未登记>\`（状态：\`STANDBY\`）

### 换届历史

| 任期 | conversationId | 状态 | 交接摘要 |
| --- | --- | --- | --- |

## 三、已登记独立会话

| conversationId | 主题与目标 | 模型 / 工具 | 独占锁状态 | 当前状态 | 改动目录 / 产出 |
| --- | --- | --- | --- | --- | --- |

## 四、历史记录

| conversationId | 里程碑 | 关键结论与交付摘要 |
| --- | --- | --- |

## 五、待办

| 编号 | 任务简述 | 当前状态 | 建议路线 |
| --- | --- | --- | --- |
`;

  md = updateLeaseSection(md, { lockStatus: 'LOCKED', holder: workerId, resource: '真机 A' });
  md = updateControllerSection(md, {
    controllerId: ctrlId,
    status: 'ONLINE',
    defaultModel: 'Gemini 4 Neon (XHigh)',
    appendHistory: true,
    summary: '首任接班并写入默认模型',
  });
  let parsed = parseRegistry(md);
  assert.equal(parsed.lease.lockStatus, 'LOCKED');
  assert.equal(parsed.controller.currentControllerId, ctrlId);
  assert.equal(
    parsed.controller.defaultModel,
    'Gemini 4 Neon (XHigh)',
    'updateControllerSection must insert missing model line even when appendHistory is true'
  );
  assert.equal(parsed.controller.handoverHistory.length, 1);

  md = upsertActiveSessionRow(md, {
    conversationId: workerId,
    topic: '通俗标题兼容测试',
    modelTool: 'Gemini 4 Carbon (High)',
    lockStatus: '纯离线无锁',
    status: 'ACTIVE',
    paths: 'plugin/',
  });
  assert.equal(parseRegistry(md).activeSessions.length, 1);

  md = archiveActiveSession(md, {
    conversationId: workerId,
    milestone: 'M1',
    summary: '归档成功',
  });
  parsed = parseRegistry(md);
  assert.equal(parsed.activeSessions.length, 0);
  assert.equal(parsed.archivedSessions.length, 1);

  for (let i = 2; i <= 7; i += 1) {
    const wid = makeConvId('b', String(i), '4', '8', 'f');
    md = upsertActiveSessionRow(md, {
      conversationId: wid,
      topic: `额外归档 ${i}`,
      modelTool: 'Gemini 4 Neon (High)',
      lockStatus: '纯离线无锁',
      status: 'ACTIVE',
      paths: '-',
    });
    md = archiveActiveSession(md, { conversationId: wid, milestone: `M${i}`, summary: `完成 ${i}` });
  }
  const rolled = rolloverArchivedSessions(md, '', { keepCount: 5 });
  assert.equal(rolled.rolledCount, 2);
  assert.equal(parseRegistry(rolled.nextRegistryMd).archivedSessions.length, 5);

  md = upsertQueueRow(md, { id: 'Q1', summary: '待办写入测试', status: 'QUEUED', route: '常规开发' });
  assert.equal(parseRegistry(md).queue.length, 1);
  md = deleteQueueRow(md, 'Q1');
  assert.equal(parseRegistry(md).queue.length, 0);
});
