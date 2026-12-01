import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import {
  atomicWriteText,
  isInsideDir,
  readJsonSafe,
  resolveAppDataDirs,
  sha256,
  withFileLockSync,
} from './paths.mjs';

const HEAD_BYTES = 32 * 1024;
const TAIL_BYTES = 64 * 1024;
const SWARM_BOARD_TAIL_BYTES = 32 * 1024;
const CHUNK_BYTES = 64 * 1024;
const CONTROLLERS_MAX_ENTRIES = 48;
const WORKERS_MAX_ENTRIES = 96;
const TRANSCRIPT_CACHE_MAX_ENTRIES = 200;
const MAX_PINNED_TRANSCRIPTS = 16;
const LARGE_TRANSCRIPT_PIN_BYTES = 2 * 1024 * 1024;
const WORKER_STALE_TTL_MS = 14 * 24 * 3600 * 1000;
const PENDING_DONE_TTL_MS = 24 * 3600 * 1000;
const ATTENTION_MAX_ENTRIES = 20;
const COMPACTION_ACC_VERSION = 2;
const BOOST_DETECT_VERSION = 3;
const FULL_TRANSCRIPT_MAX_SCAN_BYTES = 16 * 1024 * 1024;
const FULL_TRANSCRIPT_HEAD_BYTES = 4 * 1024 * 1024;
const FULL_TRANSCRIPT_MAX_LINE_BYTES = 512 * 1024;
const FULL_TRANSCRIPT_OVERLAP_CHARS = 256;

export const HEX_CONV_ID_RE =
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f-]{0,28})$/i;

const FULL_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HEX_CANDIDATE_GLOBAL_RE =
  /(?<![A-Za-z0-9_-])([0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|-[0-9a-f-]{1,27}|[0-9a-f]{0,24}))(?![A-Za-z0-9_-])/gi;

export function isValidConvIdOrPrefix(token) {
  if (typeof token !== 'string') return false;
  const trimmed = token.trim();
  if (!HEX_CONV_ID_RE.test(trimmed)) return false;
  const hexOnly = trimmed.replace(/-/g, '');
  return hexOnly.length >= 8 && hexOnly.length <= 32;
}

function matchesKnownId(cand, knownList) {
  if (!Array.isArray(knownList) || knownList.length === 0) return false;
  const cLower = cand.toLowerCase();
  for (const k of knownList) {
    if (k === cLower) return true;
    if (cLower.length >= 8 && k.length >= 8 && (k.startsWith(cLower) || cLower.startsWith(k))) {
      return true;
    }
  }
  return false;
}

export function stripSystemMessageEnvelope(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.trim();
  const sysMatch = text.match(/<SYSTEM_MESSAGE>([\s\S]*?)<\/SYSTEM_MESSAGE>/i);
  if (sysMatch) {
    text = sysMatch[1].trim();
  }
  text = text.replace(/^\[Message\]\s+timestamp=\S+\s+sender=\S+\s+priority=\S+\s+content=/i, '');
  return text.trim();
}

/**
 * Extract conversation IDs or 8+ hex prefixes from bare ID, short command, or structured report prompts.
 * In long inputs (> 400 chars), filters out incidental commit SHAs by requiring a full UUID or known registry ID prefix.
 */
export function extractPromptSessionIds(
  rawInput,
  { maxCandidates = 6, maxInputLength = 2000, knownIds = [] } = {}
) {
  if (typeof rawInput !== 'string') {
    return { isSingleBareId: false, ids: [] };
  }
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { isSingleBareId: false, ids: [] };
  }
  if (isValidConvIdOrPrefix(trimmed)) {
    return { isSingleBareId: true, ids: [trimmed] };
  }
  if (trimmed.length > Math.max((Number(maxInputLength) || 2000) * 4, 65536)) {
    return { isSingleBareId: false, ids: [] };
  }

  const stripped = trimmed
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .trim();

  if (!stripped || stripped.length > maxInputLength) {
    return { isSingleBareId: false, ids: [] };
  }

  const isLongText = stripped.length > 400;
  const normalizedKnown = Array.isArray(knownIds)
    ? knownIds.map((x) => String(x || '').trim().toLowerCase()).filter((x) => x.length >= 8)
    : [];

  const ids = [];
  const seen = new Set();
  for (const m of stripped.matchAll(HEX_CANDIDATE_GLOBAL_RE)) {
    const cand = m[1];
    if (!isValidConvIdOrPrefix(cand)) continue;
    if (isLongText && !FULL_UUID_RE.test(cand) && !matchesKnownId(cand, normalizedKnown)) {
      continue;
    }
    const key = cand.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(cand);
    if (ids.length >= maxCandidates) break;
  }

  return { isSingleBareId: false, ids };
}

const BRAIN_ENTRIES_TTL_MS = 2000;
const brainEntriesCache = new Map();

function listBrainDirEntriesCached(brainReal) {
  const now = Date.now();
  const hit = brainEntriesCache.get(brainReal);
  if (hit && now < hit.expiresAt) {
    return hit.entries;
  }
  const entries = readdirSync(brainReal, { withFileTypes: true });
  if (brainEntriesCache.size > 16) {
    brainEntriesCache.clear();
  }
  brainEntriesCache.set(brainReal, { expiresAt: now + BRAIN_ENTRIES_TTL_MS, entries });
  return entries;
}

export function resolveBrainTranscript(idOrPrefix, { env = process.env, hintPath = '' } = {}) {
  const cand = typeof idOrPrefix === 'string' ? idOrPrefix.trim() : '';
  if (!isValidConvIdOrPrefix(cand)) {
    return { status: 'invalid', conversationId: '', path: null, matches: [] };
  }
  const candLower = cand.toLowerCase();
  const appDirs = resolveAppDataDirs({ env, hintPath });

  const prefixHits = new Map();

  for (const appDir of appDirs) {
    const brainDir = join(appDir, 'brain');
    if (!existsSync(brainDir)) continue;
    let brainReal;
    try {
      brainReal = realpathSync(brainDir);
    } catch {
      continue;
    }

    const exactPath = join(brainReal, cand, '.system_generated', 'logs', 'transcript.jsonl');
    if (existsSync(exactPath)) {
      try {
        const exactReal = realpathSync(exactPath);
        if (isInsideDir(brainReal, exactReal) && statSync(exactReal).isFile()) {
          return {
            status: 'ok',
            conversationId: cand,
            path: exactReal,
            matches: [cand],
          };
        }
      } catch {
        // ignore unreadable
      }
    }

    let entries = [];
    try {
      entries = listBrainDirEntriesCached(brainReal);
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (!ent.name.toLowerCase().startsWith(candLower)) continue;
      const tp = join(brainReal, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (!existsSync(tp)) continue;
      try {
        const tpReal = realpathSync(tp);
        if (isInsideDir(brainReal, tpReal) && statSync(tpReal).isFile()) {
          if (!prefixHits.has(ent.name)) {
            prefixHits.set(ent.name, tpReal);
          }
        }
      } catch {
        // ignore unreadable
      }
    }
  }

  const hits = [...prefixHits.entries()]
    .map(([conversationId, path]) => ({ conversationId, path }))
    .sort((a, b) => a.conversationId.localeCompare(b.conversationId));

  if (hits.length === 1) {
    return {
      status: 'ok',
      conversationId: hits[0].conversationId,
      path: hits[0].path,
      matches: [hits[0].conversationId],
    };
  }
  if (hits.length > 1) {
    return {
      status: 'ambiguous',
      conversationId: '',
      path: null,
      matches: hits.map((h) => h.conversationId),
    };
  }
  return { status: 'missing', conversationId: '', path: null, matches: [] };
}

export function cleanGoal(raw) {
  if (typeof raw !== 'string') return '';
  const m = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  const text = (m ? m[1] : raw).replace(/\s+/g, ' ').trim();
  return text.length > 100 ? `${text.slice(0, 97)}...` : text;
}

function readRangeSync(fd, offset, length) {
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const n = readSync(fd, buf, total, length - total, offset + total);
    if (n <= 0) break;
    total += n;
  }
  return total === length ? buf : buf.subarray(0, total);
}

function resetCompactionWatermarks(acc, kind, modelKey, usedTokens) {
  acc.prevUsedByModel =
    kind === 'token_drop' && modelKey && usedTokens > 0 ? { [modelKey]: usedTokens } : {};
}

function recordCompactionEvent(acc, kind, { modelKey = '', usedTokens = 0 } = {}) {
  const line = acc.lineCount;
  // Deduplicate an explicit compaction event immediately followed within 2 lines by a token drop (or vice versa)
  if (
    acc.lastCompactionLine > 0 &&
    line - acc.lastCompactionLine <= 2 &&
    acc.lastCompactionKind !== kind
  ) {
    acc.lastCompactionLine = line;
    acc.lastCompactionKind = kind;
    resetCompactionWatermarks(acc, kind, modelKey, usedTokens);
    return;
  }
  acc.compactions += 1;
  acc.lastCompactionLine = line;
  acc.lastCompactionKind = kind;
  resetCompactionWatermarks(acc, kind, modelKey, usedTokens);
}

function processStepForCompactions(step, acc) {
  acc.lineCount += 1;
  const stype = String(step.type || '').toUpperCase();
  if (stype) {
    acc.lastStepType = stype;
  }
  if (Number.isInteger(step.step_index) && step.step_index > acc.maxStepIndex) {
    acc.maxStepIndex = step.step_index;
  }
  if (typeof step.model === 'string' && step.model.trim()) {
    acc.lastModel = step.model.trim();
  }
  if (typeof step.created_at === 'string' && step.created_at.trim()) {
    acc.lastUpdatedAt = step.created_at.trim();
  }
  const stepStatus = typeof step.status === 'string' ? step.status.trim() : '';
  if (stepStatus) {
    acc.lastStatus = stepStatus;
  }
  const hasStepError = typeof step.error === 'string' && Boolean(step.error.trim());
  if (!hasStepError && stepStatus.toUpperCase() !== 'ERROR') {
    acc.lastError = '';
    acc.lastErrorStep = 0;
  }
  if (hasStepError) {
    acc.lastError = step.error.trim().slice(0, 120);
    acc.lastErrorStep = Number.isInteger(step.step_index) ? step.step_index : acc.lineCount;
  }
  if (stype === 'USER_INPUT') {
    if (!acc.boostActivated && hasBoostSlashExpansion(step.content)) {
      acc.boostActivated = true;
    }
    if (!acc.rawBoostIntended && hasBoostLeadingCommand(step.content)) {
      acc.rawBoostIntended = true;
    }
    if (!acc.hasTruncatedUserInput && hasTruncatedMarker(step.content)) {
      acc.hasTruncatedUserInput = true;
    }
  } else if (!acc.boostActivated && Array.isArray(step.tool_calls)) {
    for (const tc of step.tool_calls) {
      const tname = String(tc?.name || tc?.function?.name || '').trim();
      if (tname === 'invoke_subagent') {
        let tcArgs = tc?.args && typeof tc.args === 'object' ? tc.args : null;
        if (!tcArgs && typeof tc?.function?.arguments === 'string') {
          try {
            tcArgs = JSON.parse(tc.function.arguments);
          } catch {
            tcArgs = null;
          }
        }
        const tn = tcArgs?.TypeName || tcArgs?.typeName || tcArgs?.type_name || '';
        if (isBoostSubagentType(tn)) {
          acc.boostActivated = true;
          break;
        }
      }
    }
  }
  if (
    stype.includes('CHECKPOINT') ||
    stype.includes('COMPACTION') ||
    stype.includes('CONVERSATION_SUMMARY') ||
    step.is_checkpoint
  ) {
    recordCompactionEvent(acc, 'explicit');
  }
  if (stype === 'PLANNER_RESPONSE' || 'input_tokens' in step || 'cache_read_tokens' in step) {
    const inTok = Number(step.input_tokens || 0);
    const cacheTok = Number(step.cache_read_tokens || 0);
    if (Number.isFinite(inTok) && Number.isFinite(cacheTok)) {
      const used = inTok + cacheTok;
      if (used > 0) {
        const mkey = (typeof step.model === 'string' && step.model.trim()) || '_default';
        const prevUsed = acc.prevUsedByModel[mkey] || 0;
        if (prevUsed > 0 && used < prevUsed * 0.72 && prevUsed - used > 30000) {
          recordCompactionEvent(acc, 'token_drop', { modelKey: mkey, usedTokens: used });
        }
        acc.prevUsedByModel[mkey] = used;
      }
    }
  }
}

function scanCompactionsRange(fd, startOffset, endOffset, seedAcc) {
  const buf = Buffer.allocUnsafe(CHUNK_BYTES);
  let pos = startOffset;
  let leftoverBuf = Buffer.alloc(0);
  let lastCompleteOffset = startOffset;

  while (pos < endOffset) {
    const toRead = Math.min(CHUNK_BYTES, endOffset - pos);
    const n = readSync(fd, buf, 0, toRead, pos);
    if (n <= 0) break;

    const combined =
      leftoverBuf.length > 0
        ? Buffer.concat([leftoverBuf, buf.subarray(0, n)])
        : Buffer.from(buf.subarray(0, n));
    const lastNl = combined.lastIndexOf(0x0a);

    if (lastNl >= 0) {
      const completeSlice = combined.subarray(0, lastNl);
      leftoverBuf = combined.subarray(lastNl + 1);
      lastCompleteOffset = pos + n - leftoverBuf.length;

      const text = completeSlice.toString('utf8');
      for (const rawLine of text.split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          const step = JSON.parse(line);
          if (step && typeof step === 'object') {
            processStepForCompactions(step, seedAcc);
          }
        } catch {
          // skip malformed json line
        }
      }
    } else {
      leftoverBuf = combined;
    }
    pos += n;
  }

  // Evaluate trailing JSON line lacking a final newline on a cloned accumulator so cached offset never double-counts
  let viewAcc = seedAcc;
  if (leftoverBuf.length > 0) {
    const tailStr = leftoverBuf.toString('utf8').trim();
    if (tailStr) {
      try {
        const step = JSON.parse(tailStr);
        if (step && typeof step === 'object') {
          viewAcc = {
            ...seedAcc,
            prevUsedByModel: { ...(seedAcc.prevUsedByModel || {}) },
          };
          processStepForCompactions(step, viewAcc);
        }
      } catch {
        // incomplete trailing JSON line
      }
    }
  }

  return { lastCompleteOffset, viewAcc };
}

const BOOST_SUBAGENT_TYPE_RE = /^(?:DeepInvestigator|DeepCoder|DeepResearcher|Boost|CodingWorker|ImprovementWorker|ResearchWorker|InvestigationWorker)/i;
const BOOST_SLASH_EXPANSION_RE = /\/boost\s+is\s+a\s+\[Slash Command\]|<command-name>\s*\/boost\s*<\/command-name>/i;
const TRUNCATED_MARKER_RE = /<truncated\s+\d+\s+bytes>/i;
const BOOST_LEADING_MENTION_PAT = '(?:@\\[[^\\]\\r\\n]{1,200}\\]\\s*|@[^\\s@\\[\\]<>]+\\s+)';
const BOOST_LEADING_CMD_RE = new RegExp(
  `^(?:\\*{0,2}task\\*{0,2}\\s*[:：]\\s*)?(?:${BOOST_LEADING_MENTION_PAT})*(?:\\*{0,2}task\\*{0,2}\\s*[:：]\\s*)?\\/boost(?=$|[\\s:：,，;；!！?？\\])）】])`,
  'i'
);

export function isBoostSubagentType(typeName) {
  return BOOST_SUBAGENT_TYPE_RE.test(String(typeName || '').trim());
}

export function hasBoostSlashExpansion(text) {
  const raw = String(text || '');
  if (!raw) return false;
  return BOOST_SLASH_EXPANSION_RE.test(raw);
}

export function hasBoostLeadingCommand(text) {
  const raw = String(text || '').trim();
  if (!raw) return false;
  const unwrapped = stripSystemMessageEnvelope(raw);
  const reqMatch = unwrapped.match(/^<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const body = (reqMatch ? reqMatch[1] : unwrapped.replace(/^<USER_REQUEST>\s*/i, '')).trim();
  return BOOST_LEADING_CMD_RE.test(body.slice(0, 2048));
}

export function hasTruncatedMarker(text) {
  const raw = String(text || '');
  if (!raw) return false;
  return TRUNCATED_MARKER_RE.test(raw);
}

export function hasBoostCommandText(text) {
  return hasBoostSlashExpansion(text) || hasBoostLeadingCommand(text);
}

function statSiblingFullTranscript(tp) {
  if (!tp || basename(tp) !== 'transcript.jsonl') {
    return { exists: false, path: '', size: 0, mtimeMs: 0 };
  }
  try {
    const tpReal = realpathSync(tp);
    const logDirReal = dirname(tpReal);
    const fullCand = join(logDirReal, 'transcript_full.jsonl');
    if (!existsSync(fullCand)) {
      return { exists: false, path: '', size: 0, mtimeMs: 0 };
    }
    const fullReal = realpathSync(fullCand);
    if (!isInsideDir(logDirReal, fullReal)) {
      return { exists: false, path: '', size: 0, mtimeMs: 0 };
    }
    const st = statSync(fullReal);
    if (!st.isFile()) {
      return { exists: false, path: '', size: 0, mtimeMs: 0 };
    }
    return {
      exists: true,
      path: fullReal,
      size: st.size,
      mtimeMs: Math.trunc(st.mtimeMs || 0),
    };
  } catch {
    return { exists: false, path: '', size: 0, mtimeMs: 0 };
  }
}

function testEscapedSlashExpansion(rawChunk) {
  if (!rawChunk) return false;
  const decoded = rawChunk
    .replace(/\\\//g, '/')
    .replace(/\\u003c/gi, '<')
    .replace(/\\u003e/gi, '>')
    .replace(/\\u002f/gi, '/')
    .replace(/\\u005b/gi, '[')
    .replace(/\\u005d/gi, ']')
    .replace(/\\(?:n|r|t)/g, ' ');
  return BOOST_SLASH_EXPANSION_RE.test(decoded);
}

/**
 * Streaming byte-level scanner that extracts only the top-level JSON `"type"` string value,
 * ignoring nested objects/arrays and escaped quotes inside string values (UTF-8 safe).
 */
function createTopLevelTypeScanner() {
  let phase = 'before_root';
  let braceDepth = 0;
  let bracketDepth = 0;
  let inString = false;
  let escaped = false;
  let keyStr = '';
  let keyOverflow = false;
  let valStr = '';
  let valOverflow = false;
  let topType = '';
  let done = false;

  const isWs = (b) => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;

  return {
    get type() {
      return topType;
    },
    get resolved() {
      return done;
    },
    feed(seg) {
      if (done || !seg || seg.length === 0) return topType;
      for (let i = 0; i < seg.length; i += 1) {
        const b = seg[i];
        if (phase === 'before_root') {
          if (isWs(b)) continue;
          if (b === 0x7b) {
            braceDepth = 1;
            phase = 'seek_key';
          } else {
            topType = '__invalid__';
            done = true;
            break;
          }
        } else if (phase === 'seek_key') {
          if (isWs(b) || b === 0x2c) continue;
          if (b === 0x22) {
            keyStr = '';
            keyOverflow = false;
            escaped = false;
            phase = 'read_key';
          } else {
            topType = '__invalid__';
            done = true;
            break;
          }
        } else if (phase === 'read_key') {
          if (escaped) {
            escaped = false;
            keyOverflow = true;
          } else if (b === 0x5c) {
            escaped = true;
            keyOverflow = true;
          } else if (b === 0x22) {
            phase = !keyOverflow && keyStr === 'type' ? 'seek_colon' : 'skip_val';
            inString = false;
            escaped = false;
          } else if (!keyOverflow) {
            if (keyStr.length < 16 && b >= 0x20 && b < 0x7f) {
              keyStr += String.fromCharCode(b);
            } else {
              keyOverflow = true;
            }
          }
        } else if (phase === 'seek_colon') {
          if (isWs(b)) continue;
          if (b === 0x3a) {
            phase = 'seek_val';
          } else {
            topType = '__invalid__';
            done = true;
            break;
          }
        } else if (phase === 'seek_val') {
          if (isWs(b)) continue;
          if (b === 0x22) {
            valStr = '';
            valOverflow = false;
            escaped = false;
            phase = 'read_val';
          } else {
            topType = '__non_string__';
            done = true;
            break;
          }
        } else if (phase === 'read_val') {
          if (escaped) {
            escaped = false;
            valOverflow = true;
          } else if (b === 0x5c) {
            escaped = true;
            valOverflow = true;
          } else if (b === 0x22) {
            topType = valOverflow ? '__long__' : valStr;
            done = true;
            break;
          } else if (!valOverflow) {
            if (valStr.length < 32 && b >= 0x20 && b < 0x7f) {
              valStr += String.fromCharCode(b);
            } else {
              valOverflow = true;
            }
          }
        } else if (phase === 'skip_val') {
          if (inString) {
            if (escaped) {
              escaped = false;
            } else if (b === 0x5c) {
              escaped = true;
            } else if (b === 0x22) {
              inString = false;
            }
          } else if (b === 0x22) {
            inString = true;
            escaped = false;
          } else if (b === 0x7b) {
            braceDepth += 1;
          } else if (b === 0x7d) {
            braceDepth -= 1;
            if (braceDepth <= 0) {
              topType = '__missing__';
              done = true;
              break;
            }
          } else if (b === 0x5b) {
            bracketDepth += 1;
          } else if (b === 0x5d) {
            if (bracketDepth > 0) bracketDepth -= 1;
          } else if (b === 0x2c && braceDepth === 1 && bracketDepth === 0) {
            phase = 'seek_key';
          }
        }
      }
      return topType;
    },
  };
}

function scanFullTranscriptRangeForBoost(
  fd,
  startOffset,
  endOffset,
  { skipFirstPartial = false, isEofRange = false, maxLineBytes = FULL_TRANSCRIPT_MAX_LINE_BYTES } = {}
) {
  const buf = Buffer.allocUnsafe(CHUNK_BYTES);
  let pos = startOffset;
  let skippingFirst = skipFirstPartial;
  // 'unknown' | 'user_input' | 'stream_user_input' | 'stream_unknown' | 'skip'
  let lineMode = 'unknown';
  let lineBufs = [];
  let lineBytes = 0;
  let tailOverlap = '';
  let pendingExpansionHit = false;
  let typeScanner = null;

  const resetLine = () => {
    lineMode = 'unknown';
    lineBufs = [];
    lineBytes = 0;
    tailOverlap = '';
    pendingExpansionHit = false;
    typeScanner = null;
  };

  const inspectCompleteBufferedLine = (extraSeg) => {
    const fullBuf =
      lineBufs.length === 0
        ? extraSeg
        : extraSeg && extraSeg.length > 0
          ? Buffer.concat([...lineBufs, extraSeg])
          : Buffer.concat(lineBufs);
    if (!fullBuf || fullBuf.length === 0) return false;
    if (!fullBuf.includes('USER_INPUT') && !fullBuf.includes('user_input')) {
      return false;
    }
    const lineStr = fullBuf.toString('utf8').trim();
    if (!lineStr) return false;
    try {
      const step = JSON.parse(lineStr);
      if (step && typeof step === 'object' && String(step.type || '').toUpperCase() === 'USER_INPUT') {
        return hasBoostSlashExpansion(step.content);
      }
    } catch {
      // skip malformed line
    }
    return false;
  };

  const updateTypeMode = (seg) => {
    if (!typeScanner) {
      typeScanner = createTopLevelTypeScanner();
      for (const prev of lineBufs) {
        typeScanner.feed(prev);
        if (typeScanner.resolved) break;
      }
    }
    if (!typeScanner.resolved && seg && seg.length > 0) {
      typeScanner.feed(seg);
    }
    if (typeScanner.resolved) {
      if (typeScanner.type.toUpperCase() === 'USER_INPUT') {
        if (lineMode === 'stream_unknown') {
          lineMode = 'stream_user_input';
          if (pendingExpansionHit) return true;
        } else {
          lineMode = 'user_input';
        }
      } else {
        lineMode = 'skip';
        lineBufs = [];
        tailOverlap = '';
        pendingExpansionHit = false;
      }
    }
    return false;
  };

  const feedPartialSegment = (seg) => {
    if (!seg || seg.length === 0) return false;
    if (lineMode === 'skip') return false;
    if (lineMode === 'stream_user_input') {
      const combined = tailOverlap + seg.toString('utf8');
      if (testEscapedSlashExpansion(combined)) return true;
      tailOverlap = combined.slice(-FULL_TRANSCRIPT_OVERLAP_CHARS);
      return false;
    }
    if (lineMode === 'stream_unknown') {
      if (updateTypeMode(seg)) return true;
      if (lineMode === 'skip') return false;
      if (!pendingExpansionHit) {
        const combined = tailOverlap + seg.toString('utf8');
        if (testEscapedSlashExpansion(combined)) {
          if (lineMode === 'stream_user_input') return true;
          pendingExpansionHit = true;
          tailOverlap = '';
        } else {
          tailOverlap = combined.slice(-FULL_TRANSCRIPT_OVERLAP_CHARS);
        }
      }
      return false;
    }

    if (lineMode === 'unknown') {
      updateTypeMode(seg);
      if (lineMode === 'skip') return false;
    }

    lineBufs.push(Buffer.from(seg));
    lineBytes += seg.length;

    if (lineBytes > maxLineBytes) {
      const text = Buffer.concat(lineBufs).toString('utf8');
      lineBufs = [];
      const hit = testEscapedSlashExpansion(text);
      if (lineMode === 'user_input') {
        if (hit) return true;
        tailOverlap = text.slice(-FULL_TRANSCRIPT_OVERLAP_CHARS);
        lineMode = 'stream_user_input';
      } else {
        pendingExpansionHit = hit;
        tailOverlap = hit ? '' : text.slice(-FULL_TRANSCRIPT_OVERLAP_CHARS);
        lineMode = 'stream_unknown';
      }
    }
    return false;
  };

  const finishLineWithSegment = (seg) => {
    let hit = false;
    if (lineMode === 'stream_user_input') {
      const combined = tailOverlap + (seg && seg.length > 0 ? seg.toString('utf8') : '');
      hit = pendingExpansionHit || testEscapedSlashExpansion(combined);
    } else if (lineMode === 'stream_unknown') {
      if (seg && seg.length > 0) {
        hit = feedPartialSegment(seg);
      } else if (typeScanner?.resolved && typeScanner.type.toUpperCase() === 'USER_INPUT') {
        hit = pendingExpansionHit;
      }
    } else if (lineMode !== 'skip') {
      const total = lineBytes + (seg ? seg.length : 0);
      if (total <= maxLineBytes) {
        hit = inspectCompleteBufferedLine(seg);
      } else {
        hit = feedPartialSegment(seg);
      }
    }
    resetLine();
    return hit;
  };

  while (pos < endOffset) {
    const toRead = Math.min(CHUNK_BYTES, endOffset - pos);
    const n = readSync(fd, buf, 0, toRead, pos);
    if (n <= 0) break;
    pos += n;

    let cursor = 0;
    if (skippingFirst) {
      const firstNl = buf.subarray(0, n).indexOf(0x0a);
      if (firstNl < 0) continue;
      cursor = firstNl + 1;
      skippingFirst = false;
    }

    while (cursor < n) {
      const nlRel = buf.subarray(cursor, n).indexOf(0x0a);
      if (nlRel >= 0) {
        const seg = buf.subarray(cursor, cursor + nlRel);
        if (finishLineWithSegment(seg)) return true;
        cursor += nlRel + 1;
      } else {
        const seg = buf.subarray(cursor, n);
        if (feedPartialSegment(seg)) return true;
        cursor = n;
      }
    }
  }

  if (isEofRange && (lineBytes > 0 || lineMode === 'stream_user_input' || lineMode === 'stream_unknown')) {
    if (finishLineWithSegment(Buffer.alloc(0))) return true;
  } else if (!isEofRange && lineMode === 'user_input' && lineBufs.length > 0) {
    // Check already-buffered prefix of a confirmed USER_INPUT line that straddles headEnd
    if (testEscapedSlashExpansion(Buffer.concat(lineBufs).toString('utf8'))) return true;
  }
  return false;
}

/**
 * Bounded streaming verification against sibling transcript_full.jsonl for USER_INPUT lines
 * containing standard /boost [Slash Command] expansion markers when transcript.jsonl was truncated.
 */
export function inspectFullTranscriptForBoostActivation(
  tp,
  {
    maxScanBytes = FULL_TRANSCRIPT_MAX_SCAN_BYTES,
    headBytes = FULL_TRANSCRIPT_HEAD_BYTES,
    maxLineBytes = FULL_TRANSCRIPT_MAX_LINE_BYTES,
    siblingStat = null,
  } = {}
) {
  const meta = siblingStat || statSiblingFullTranscript(tp);
  if (!meta.exists || !meta.path || meta.size <= 0) {
    return { checked: true, exists: Boolean(meta.exists), size: meta.size || 0, mtimeMs: meta.mtimeMs || 0, activated: false };
  }
  const budget = Math.max(CHUNK_BYTES, Number(maxScanBytes) || FULL_TRANSCRIPT_MAX_SCAN_BYTES);
  const ranges = [];
  if (meta.size <= budget) {
    ranges.push({ start: 0, end: meta.size, skipFirstPartial: false, isEofRange: true });
  } else {
    const headEnd = Math.min(Math.max(CHUNK_BYTES, Number(headBytes) || FULL_TRANSCRIPT_HEAD_BYTES), Math.floor(budget / 2));
    const tailBudget = Math.max(0, budget - headEnd);
    const tailStart = Math.max(headEnd, meta.size - tailBudget);
    ranges.push({ start: 0, end: headEnd, skipFirstPartial: false, isEofRange: false });
    if (tailStart < meta.size) {
      ranges.push({ start: tailStart, end: meta.size, skipFirstPartial: true, isEofRange: true });
    }
  }

  let fd;
  try {
    fd = openSync(meta.path, 'r');
    for (const r of ranges) {
      if (scanFullTranscriptRangeForBoost(fd, r.start, r.end, { ...r, maxLineBytes })) {
        return { checked: true, exists: true, size: meta.size, mtimeMs: meta.mtimeMs, activated: true };
      }
    }
    return { checked: true, exists: true, size: meta.size, mtimeMs: meta.mtimeMs, activated: false };
  } catch {
    return { checked: false, exists: true, size: meta.size, mtimeMs: meta.mtimeMs, activated: false };
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function cleanSummarySnippet(text, maxLen = 280) {
  const s = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, Math.max(16, maxLen - 3))}...` : s;
}

function pickNewerIso(a, b) {
  const ta = a ? Date.parse(a) : NaN;
  const tb = b ? Date.parse(b) : NaN;
  const va = Number.isFinite(ta) ? ta : 0;
  const vb = Number.isFinite(tb) ? tb : 0;
  if (vb > va) return b;
  if (va > 0) return a;
  return b || a || '';
}

/**
 * Inspect transcript.jsonl using head (32KB), tail (64KB), and byte-offset incremental compaction scan.
 */
export function inspectTranscript(tp, { cacheEntry = null } = {}) {
    const emptyInfo = {
      exists: false,
      lineCount: 0,
      maxStepIndex: 0,
      goal: '',
      lastModel: '',
      lastUpdatedAt: '',
      lastStatus: '',
      lastStepType: '',
      lastError: '',
      lastErrorStep: 0,
      compactions: 0,
      isBoost: false,
      boostActivated: false,
      boostIntended: false,
      hasTruncatedUserInput: false,
      lastPlannerSummary: '',
    };
  if (!tp || !existsSync(tp)) {
    return { info: emptyInfo, nextCacheEntry: null };
  }

  let st;
  try {
    st = statSync(tp);
  } catch {
    return { info: emptyInfo, nextCacheEntry: null };
  }
  const fileSize = st.size;
  const mtimeMs = Math.trunc(st.mtimeMs);

  if (
    cacheEntry &&
    cacheEntry.accVersion === COMPACTION_ACC_VERSION &&
    cacheEntry.boostVer === BOOST_DETECT_VERSION &&
    cacheEntry.size === fileSize &&
    cacheEntry.mtimeMs === mtimeMs &&
    cacheEntry.info
  ) {
    if (cacheEntry.info.hasTruncatedUserInput && !cacheEntry.info.boostActivated) {
      const sib = statSiblingFullTranscript(tp);
      const sameFull =
        cacheEntry.fullTranscriptChecked &&
        Boolean(cacheEntry.fullTranscriptExists) === sib.exists &&
        Number(cacheEntry.fullTranscriptSize || 0) === sib.size &&
        Number(cacheEntry.fullTranscriptMtimeMs || 0) === sib.mtimeMs;
      if (!sameFull) {
        const fullRes = inspectFullTranscriptForBoostActivation(tp, { siblingStat: sib });
        const nextActivated = Boolean(fullRes.activated);
        const rawIntended = Boolean(cacheEntry.acc?.rawBoostIntended || cacheEntry.info.boostIntended);
        const nextInfo = {
          ...cacheEntry.info,
          exists: true,
          isBoost: nextActivated,
          boostActivated: nextActivated,
          boostIntended: !nextActivated && rawIntended,
        };
        const nextCache = {
          ...cacheEntry,
          fullTranscriptChecked: fullRes.checked,
          fullTranscriptExists: fullRes.exists,
          fullTranscriptSize: fullRes.size,
          fullTranscriptMtimeMs: fullRes.mtimeMs,
          info: nextInfo,
          updatedAt: Date.now(),
        };
        return { info: nextInfo, nextCacheEntry: nextCache };
      }
    }
    return {
      info: { ...cacheEntry.info, exists: true },
      nextCacheEntry: cacheEntry,
    };
  }

  let fd;
  try {
    fd = openSync(tp, 'r');
    if (fileSize === 0) {
      return {
        info: { ...emptyInfo, exists: true },
        nextCacheEntry: null,
      };
    }

    // 1) Probe first 512 bytes for headHash and skip full 32KB head scan on valid incremental cache hit
    const probeLen = Math.min(512, fileSize);
    const probeBuf = readRangeSync(fd, 0, probeLen);
    const headHash = sha256(probeBuf);

    const canResumeHead =
      cacheEntry &&
      cacheEntry.accVersion === COMPACTION_ACC_VERSION &&
      cacheEntry.boostVer === BOOST_DETECT_VERSION &&
      cacheEntry.headHash === headHash &&
      Number.isInteger(cacheEntry.offset) &&
      cacheEntry.offset >= 0 &&
      cacheEntry.offset <= fileSize &&
      cacheEntry.acc;

    let goal = canResumeHead && typeof cacheEntry.info?.goal === 'string' ? cacheEntry.info.goal : '';
    let headTailBoostActivated = Boolean(canResumeHead && cacheEntry.info?.boostActivated);
    let headTailBoostIntended = Boolean(
      canResumeHead && (cacheEntry.acc?.rawBoostIntended || cacheEntry.info?.boostIntended)
    );
    let headTailTruncated = Boolean(canResumeHead && cacheEntry.info?.hasTruncatedUserInput);
    if (!canResumeHead || (!goal && !cacheEntry.headScanned)) {
      const headLen = Math.min(HEAD_BYTES, fileSize);
      const headBuf =
        headLen <= probeLen
          ? probeBuf
          : Buffer.concat([probeBuf, readRangeSync(fd, probeLen, headLen - probeLen)]);
      const headText = headBuf.toString('utf8');
      const headLines = fileSize > headLen ? headText.split('\n').slice(0, -1) : headText.split('\n');
      for (const rawLine of headLines) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          const step = JSON.parse(line);
          if (step && typeof step === 'object') {
            const stype = String(step.type || '').toUpperCase();
            if (stype === 'USER_INPUT') {
              const rawContent = String(step.content || '');
              if (hasBoostSlashExpansion(rawContent)) headTailBoostActivated = true;
              if (hasBoostLeadingCommand(rawContent)) headTailBoostIntended = true;
              if (hasTruncatedMarker(rawContent)) headTailTruncated = true;
              if (!goal) goal = cleanGoal(rawContent);
              if (goal && headTailBoostActivated) break;
            }
          }
        } catch {
          // skip
        }
      }
    }

    // 2) Read tail up to 64KB for latest status, model, timestamp, error
    const tailOffset = Math.max(0, fileSize - TAIL_BYTES);
    const tailBuf = readRangeSync(fd, tailOffset, fileSize - tailOffset);
    const tailText = tailBuf.toString('utf8');
    const tailLines = tailOffset > 0 ? tailText.split('\n').slice(1) : tailText.split('\n');

    let lastModel = '';
    let lastUpdatedAt = '';
    let lastStatus = '';
    let lastStepType = '';
    let lastError = '';
    let lastErrorStep = 0;
    let maxStepIndex = 0;
    let sawTailStep = false;
    let lastPlannerSummary = '';

    for (const rawLine of tailLines) {
      const line = rawLine.trim();
      if (!line) continue;
      try {
        const step = JSON.parse(line);
        if (!step || typeof step !== 'object') continue;
        sawTailStep = true;
        const stype = String(step.type || '').trim().toUpperCase();
        if (stype) lastStepType = stype;
        if (stype === 'USER_INPUT') {
          if (hasBoostSlashExpansion(step.content)) headTailBoostActivated = true;
          if (hasBoostLeadingCommand(step.content)) headTailBoostIntended = true;
          if (hasTruncatedMarker(step.content)) headTailTruncated = true;
        }
        if (stype === 'PLANNER_RESPONSE') {
          const plannerText =
            (typeof step.content === 'string' && step.content) ||
            (typeof step.response === 'string' && step.response) ||
            (typeof step.text === 'string' && step.text) ||
            '';
          if (plannerText.trim()) {
            const snip = cleanSummarySnippet(plannerText, 280);
            if (snip) lastPlannerSummary = snip;
          }
        }
        if (Array.isArray(step.tool_calls)) {
          for (const tc of step.tool_calls) {
            const tname = String(tc?.name || tc?.function?.name || '').trim();
            if (tname === 'invoke_subagent') {
              let tcArgs = tc?.args && typeof tc.args === 'object' ? tc.args : null;
              if (!tcArgs && typeof tc?.function?.arguments === 'string') {
                try {
                  tcArgs = JSON.parse(tc.function.arguments);
                } catch {
                  tcArgs = null;
                }
              }
              const tn = tcArgs?.TypeName || tcArgs?.typeName || tcArgs?.type_name || '';
              if (isBoostSubagentType(tn)) headTailBoostActivated = true;
            }
          }
        }
        if (Number.isInteger(step.step_index) && step.step_index > maxStepIndex) {
          maxStepIndex = step.step_index;
        }
        if (typeof step.model === 'string' && step.model.trim()) {
          lastModel = step.model.trim();
        }
        if (typeof step.created_at === 'string' && step.created_at.trim()) {
          lastUpdatedAt = step.created_at.trim();
        }
        const stepStatus = typeof step.status === 'string' ? step.status.trim() : '';
        if (stepStatus) {
          lastStatus = stepStatus;
        }
        const hasStepError = typeof step.error === 'string' && Boolean(step.error.trim());
        if (!hasStepError && stepStatus.toUpperCase() !== 'ERROR') {
          lastError = '';
          lastErrorStep = 0;
        }
        if (hasStepError) {
          lastError = step.error.trim().slice(0, 120);
          lastErrorStep = Number.isInteger(step.step_index) ? step.step_index : maxStepIndex;
        }
      } catch {
        // skip partial tail line
      }
    }

    // 3) Incremental compaction scan from cached byte offset (or 0)
    const canResume = Boolean(canResumeHead);

    const acc = canResume
      ? {
          lineCount: cacheEntry.acc.lineCount || 0,
          maxStepIndex: Math.max(cacheEntry.acc.maxStepIndex || 0, maxStepIndex),
          compactions: cacheEntry.acc.compactions || 0,
          lastCompactionLine: cacheEntry.acc.lastCompactionLine || 0,
          lastCompactionKind: cacheEntry.acc.lastCompactionKind || '',
          lastModel: cacheEntry.acc.lastModel || cacheEntry.info?.lastModel || '',
          lastUpdatedAt: cacheEntry.acc.lastUpdatedAt || cacheEntry.info?.lastUpdatedAt || '',
          lastStatus: cacheEntry.acc.lastStatus || cacheEntry.info?.lastStatus || '',
          lastStepType: cacheEntry.acc.lastStepType || cacheEntry.info?.lastStepType || '',
          lastError: cacheEntry.acc.lastError ?? cacheEntry.info?.lastError ?? '',
          lastErrorStep: cacheEntry.acc.lastErrorStep || cacheEntry.info?.lastErrorStep || 0,
          boostActivated: Boolean(cacheEntry.acc.boostActivated || cacheEntry.info?.boostActivated),
          rawBoostIntended: Boolean(cacheEntry.acc.rawBoostIntended || cacheEntry.info?.boostIntended),
          hasTruncatedUserInput: Boolean(
            cacheEntry.acc.hasTruncatedUserInput || cacheEntry.info?.hasTruncatedUserInput
          ),
          prevUsedByModel: { ...(cacheEntry.acc.prevUsedByModel || {}) },
        }
      : {
          lineCount: 0,
          maxStepIndex,
          compactions: 0,
          lastCompactionLine: 0,
          lastCompactionKind: '',
          lastModel: '',
          lastUpdatedAt: '',
          lastStatus: '',
          lastStepType: '',
          lastError: '',
          lastErrorStep: 0,
          boostActivated: false,
          rawBoostIntended: false,
          hasTruncatedUserInput: false,
          prevUsedByModel: {},
        };

    const startOffset = canResume ? cacheEntry.offset : 0;
    const { lastCompleteOffset: nextOffset, viewAcc } = scanCompactionsRange(fd, startOffset, fileSize, acc);

    const resolvedError = sawTailStep ? lastError : viewAcc.lastError || '';
    const resolvedErrorStep = sawTailStep ? lastErrorStep : viewAcc.lastErrorStep || 0;

    let boostActivated = Boolean(
      headTailBoostActivated || viewAcc.boostActivated || (canResume && cacheEntry.info?.boostActivated)
    );
    const rawBoostIntended = Boolean(
      headTailBoostIntended ||
        viewAcc.rawBoostIntended ||
        (canResume && (cacheEntry.acc?.rawBoostIntended || cacheEntry.info?.boostIntended))
    );
    const hasTruncatedUserInput = Boolean(
      headTailTruncated ||
        viewAcc.hasTruncatedUserInput ||
        (canResume && cacheEntry.info?.hasTruncatedUserInput)
    );

    let fullTranscriptChecked = Boolean(canResume && cacheEntry.fullTranscriptChecked);
    let fullTranscriptExists = Boolean(canResume && cacheEntry.fullTranscriptExists);
    let fullTranscriptSize = canResume ? Number(cacheEntry.fullTranscriptSize || 0) : 0;
    let fullTranscriptMtimeMs = canResume ? Number(cacheEntry.fullTranscriptMtimeMs || 0) : 0;

    if (!boostActivated && hasTruncatedUserInput) {
      const sib = statSiblingFullTranscript(tp);
      const canReuseFullCheck =
        fullTranscriptChecked &&
        fullTranscriptExists === sib.exists &&
        fullTranscriptSize === sib.size &&
        fullTranscriptMtimeMs === sib.mtimeMs;
      if (!canReuseFullCheck) {
        const fullRes = inspectFullTranscriptForBoostActivation(tp, { siblingStat: sib });
        fullTranscriptChecked = fullRes.checked;
        fullTranscriptExists = fullRes.exists;
        fullTranscriptSize = fullRes.size;
        fullTranscriptMtimeMs = fullRes.mtimeMs;
        if (fullRes.activated) {
          boostActivated = true;
        }
      }
    }

    const boostIntended = !boostActivated && rawBoostIntended;

    const info = {
      exists: true,
      lineCount: viewAcc.lineCount,
      maxStepIndex: Math.max(viewAcc.maxStepIndex, maxStepIndex),
      goal: goal || (canResume ? cacheEntry.info?.goal || '' : ''),
      lastModel: lastModel || viewAcc.lastModel || '',
      lastUpdatedAt: lastUpdatedAt || viewAcc.lastUpdatedAt || '',
      lastStatus: lastStatus || viewAcc.lastStatus || '',
      lastStepType: lastStepType || viewAcc.lastStepType || '',
      lastError: resolvedError,
      lastErrorStep: resolvedError ? resolvedErrorStep : 0,
      compactions: viewAcc.compactions,
      isBoost: boostActivated,
      boostActivated,
      boostIntended,
      hasTruncatedUserInput,
      lastPlannerSummary:
        lastPlannerSummary || (canResume ? cacheEntry.info?.lastPlannerSummary || '' : ''),
    };

    const nextCacheEntry = {
      accVersion: COMPACTION_ACC_VERSION,
      boostVer: BOOST_DETECT_VERSION,
      size: fileSize,
      mtimeMs,
      headHash,
      headScanned: true,
      fullTranscriptChecked,
      fullTranscriptExists,
      fullTranscriptSize,
      fullTranscriptMtimeMs,
      offset: nextOffset,
      acc,
      info,
      updatedAt: Date.now(),
    };
    return { info, nextCacheEntry };
  } catch {
    return { info: emptyInfo, nextCacheEntry: null };
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

export function inspectById(convId, { env = process.env, hintPath = '', cacheMap = null } = {}) {
  if (!convId || !isValidConvIdOrPrefix(convId)) return null;
  const res = resolveBrainTranscript(convId, { env, hintPath });
  if (res.status !== 'ok') {
    return { exists: false, conversationId: convId, status: res.status };
  }
  const prevCache = cacheMap ? cacheMap[res.path] || null : null;
  const { info, nextCacheEntry } = inspectTranscript(res.path, { cacheEntry: prevCache });
  if (cacheMap && nextCacheEntry) {
    cacheMap[res.path] = nextCacheEntry;
  }
  return { conversationId: res.conversationId, ...info };
}

function readTailText(filePath, maxBytes) {
  if (!filePath || !existsSync(filePath)) return '';
  let fd;
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size === 0) return '';
    const offset = Math.max(0, st.size - maxBytes);
    fd = openSync(filePath, 'r');
    const buf = readRangeSync(fd, offset, st.size - offset);
    const raw = buf.toString('utf8');
    if (offset > 0) {
      const nl = raw.indexOf('\n');
      return nl >= 0 ? raw.slice(nl + 1) : '';
    }
    return raw;
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

export function extractTailInlineReport(tp) {
  if (!tp || !existsSync(tp)) return null;
  const tailText = readTailText(tp, TAIL_BYTES);
  if (!tailText) return null;
  const lines = tailText.split('\n').filter((l) => l.trim());
  let lastTurnStart = 0;
  const steps = [];
  for (const line of lines) {
    try {
      const step = JSON.parse(line);
      if (step && typeof step === 'object') {
        if (String(step.type || '').toUpperCase() === 'USER_INPUT') {
          lastTurnStart = steps.length;
        }
        steps.push(step);
      }
    } catch {
      // ignore partial line
    }
  }
  let lastReply = '';
  for (let i = lastTurnStart; i < steps.length; i += 1) {
    const step = steps[i];
    const stype = String(step.type || '').toUpperCase();
    if (stype === 'USER_INPUT' || stype === 'TOOL_RESULT' || stype === 'SYSTEM_MESSAGE') continue;
    const raw =
      typeof step.response === 'string'
        ? step.response
        : typeof step.content === 'string'
          ? step.content
          : typeof step.text === 'string'
            ? step.text
            : '';
    if (raw.trim()) {
      lastReply = raw.trim();
    }
  }
  if (!lastReply) return null;
  for (const rawLine of lastReply.split(/\r?\n/).slice(0, 6)) {
    const clean = rawLine
      .trim()
      .replace(/^[`>*_\-\s]+/, '')
      .replace(/[`*]+$/, '')
      .trim();
    if (clean.startsWith('[CT_REPORT:DECISION]')) {
      return { kind: 'decision', rawLine: clean.slice(0, 280) };
    }
    if (clean.startsWith('[CT_REPORT:DONE]')) {
      return { kind: 'done', rawLine: clean.slice(0, 280) };
    }
  }
  return null;
}

export function hasOutboundAgentApiReport(tp, recipientId) {
  if (!tp || !recipientId || !existsSync(tp)) return false;
  const tailText = readTailText(tp, TAIL_BYTES);
  if (!tailText) return false;
  const lines = tailText.split('\n').filter((l) => l.trim());
  let lastTurnStart = 0;
  const steps = [];
  for (const line of lines) {
    try {
      const step = JSON.parse(line);
      if (step && typeof step === 'object') {
        if (String(step.type || '').toUpperCase() === 'USER_INPUT') {
          lastTurnStart = steps.length;
        }
        steps.push(step);
      }
    } catch {
      // ignore partial line
    }
  }
  const targetFull = String(recipientId).trim().toLowerCase();
  const targetPrefix = targetFull.slice(0, 8);
  for (let i = lastTurnStart; i < steps.length; i += 1) {
    const step = steps[i];
    const stype = String(step.type || '').toUpperCase();
    if (stype === 'USER_INPUT') continue;
    const tcs = Array.isArray(step.tool_calls) ? step.tool_calls : [];
    for (const tc of tcs) {
      const tcName = String(tc?.name || tc?.function?.name || '').trim();
      const tcNameLower = tcName.toLowerCase();
      const isCmdTool =
        tcNameLower === 'run_command' ||
        tcNameLower === 'bash' ||
        tcNameLower === 'execute_command' ||
        tcNameLower === 'shell';
      if (tcName !== 'send_message' && !isCmdTool) continue;
      const tcBlob = JSON.stringify(tc?.args ?? tc?.function?.arguments ?? '').toLowerCase();
      const hasRecipient =
        tcBlob.includes(targetFull) || (targetPrefix.length >= 8 && tcBlob.includes(targetPrefix));
      if (!hasRecipient) continue;
      if (tcName !== 'send_message' && !tcBlob.includes('send-message')) continue;

      const tcId = String(tc?.id || tc?.tool_call_id || '').trim();
      let callFailed = false;
      for (let j = i + 1; j < steps.length; j += 1) {
        const nextStep = steps[j];
        const nextType = String(nextStep?.type || '').toUpperCase();
        if (nextType === 'USER_INPUT') break;
        const matchesId =
          tcId &&
          (nextStep?.tool_call_id === tcId ||
            (Array.isArray(nextStep?.tool_results) &&
              nextStep.tool_results.some((tr) => tr?.tool_call_id === tcId && (tr?.status === 'ERROR' || tr?.error))));
        const isImmediateErr =
          !tcId &&
          j === i + 1 &&
          (String(nextStep?.status || '').toUpperCase() === 'ERROR' || Boolean(nextStep?.error));
        if (
          matchesId &&
          (String(nextStep?.status || '').toUpperCase() === 'ERROR' ||
            Boolean(nextStep?.error) ||
            (typeof nextStep?.content === 'string' &&
              (nextStep.content.includes('Command failed:') || nextStep.content.includes('ENOENT'))))
        ) {
          callFailed = true;
          break;
        }
        if (isImmediateErr) {
          callFailed = true;
          break;
        }
      }
      if (!callFailed) return true;
    }
  }
  return false;
}

export function inspectNativeSwarm(
  controllerConvId,
  { env = process.env, hintPath = '', cacheMap = null } = {}
) {
  const empty = { active: false, title: '', members: [], recentPosts: [] };
  if (!controllerConvId || !isValidConvIdOrPrefix(controllerConvId)) return empty;
  const appDirs = resolveAppDataDirs({ env, hintPath });
  const targetLower = controllerConvId.trim().toLowerCase();

  let swarmDir = '';
  for (const appDir of appDirs) {
    const brainDir = join(appDir, 'brain');
    if (!existsSync(brainDir)) continue;
    const exactSwarm = join(brainDir, controllerConvId.trim(), '.system_generated', 'swarm');
    if (existsSync(join(exactSwarm, 'members.json'))) {
      swarmDir = exactSwarm;
      break;
    }
    try {
      const brainReal = realpathSync(brainDir);
      for (const ent of listBrainDirEntriesCached(brainReal)) {
        if (!ent.isDirectory()) continue;
        if (!ent.name.toLowerCase().startsWith(targetLower)) continue;
        const cand = join(brainReal, ent.name, '.system_generated', 'swarm');
        if (existsSync(join(cand, 'members.json'))) {
          swarmDir = cand;
          break;
        }
      }
    } catch {
      // ignore unreadable brain dir
    }
    if (swarmDir) break;
  }

  if (!swarmDir) return empty;
  const membersData = readJsonSafe(join(swarmDir, 'members.json'), null);
  if (!membersData || typeof membersData !== 'object') return empty;

  const rawMembers = membersData.members && typeof membersData.members === 'object' ? membersData.members : {};
  const members = Object.entries(rawMembers).map(([name, meta]) => {
    const m = meta && typeof meta === 'object' ? meta : {};
    const cid = String(m.conversation_id || m.conversationId || '').trim();
    const isKilled = Boolean(m.killed);
    // Skip disk I/O on killed Swarm members to prevent O(N) PreInvocation slowness
    const tel = !isKilled && cid ? inspectById(cid, { env, hintPath, cacheMap }) : null;
    let role = String(m.role || '').trim().toLowerCase();
    if (!role) {
      if (/^narrator(-\d+)?$/i.test(name)) role = 'narrator';
      else if (/^monitor(-\d+)?$/i.test(name)) role = 'monitor';
      else if (/^coordinator$/i.test(name)) role = 'coordinator';
      else role = 'worker';
    }
    let state = 'waiting';
    if (isKilled) state = 'killed';
    else if (
      tel?.exists &&
      tel.lastStatus &&
      !['DONE', 'IDLE', 'WAITING', 'OK', 'COMPLETED'].includes(tel.lastStatus.toUpperCase())
    ) {
      state = 'working';
    }
    return {
      name,
      role,
      conversationId: cid,
      model: String(m.model || tel?.lastModel || '-'),
      workspace: String(m.workspace || 'inherit'),
      state,
      compactions: tel?.compactions || 0,
      steps: tel?.maxStepIndex || tel?.lineCount || 0,
      lastUpdatedAt: tel?.lastUpdatedAt || '',
      lastError: tel?.lastError || '',
    };
  });

  const boardTail = readTailText(join(swarmDir, 'board.jsonl'), SWARM_BOARD_TAIL_BYTES);
  const recentPosts = [];
  if (boardTail) {
    for (const rawLine of boardTail.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      try {
        const post = JSON.parse(line);
        if (post && typeof post === 'object') {
          recentPosts.push({
            seq: Number(post.seq || 0),
            agent: String(post.agent || '-'),
            text: String(post.text || '').replace(/\s+/g, ' ').trim().slice(0, 140),
            time: String(post.time || ''),
          });
        }
      } catch {
        // ignore partial line
      }
    }
  }

  const hasLiveMembers = members.length === 0 || members.some((m) => m.state !== 'killed');
  return {
    active: hasLiveMembers,
    title: String(membersData.title || 'Native Swarm'),
    members,
    recentPosts: recentPosts.slice(-5),
  };
}

const SUBAGENT_ID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * Inspect hidden execution surfaces (invoke_subagent & run_workflow) launched from
 * the active controller's recent transcript tail (bounded 64KB read, zero sidebar clutter).
 */
export function inspectHiddenSurfaces(
  controllerConvId,
  {
    env = process.env,
    hintPath = '',
    cacheMap = null,
    maxDepth = 2,
    maxChildrenPerNode = 8,
    parentIsBoost = false,
    _depth = 1,
    _visited = null,
  } = {}
) {
  const empty = { subagents: [], workflows: [] };
  if (!controllerConvId || !isValidConvIdOrPrefix(controllerConvId)) return empty;
  const resolved = resolveBrainTranscript(controllerConvId, { env, hintPath });
  if (resolved.status !== 'ok' || !resolved.path) return empty;

  const ctrlFullLower = String(resolved.conversationId || controllerConvId).toLowerCase();
  const visited = _visited instanceof Set ? _visited : new Set();
  if (visited.has(ctrlFullLower)) return empty;
  visited.add(ctrlFullLower);

  const tailText = readTailText(resolved.path, TAIL_BYTES);
  if (!tailText) return empty;

  const steps = [];
  for (const rawLine of tailText.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object') steps.push(obj);
    } catch {
      // skip partial tail line
    }
  }

  const subagents = [];
  const workflows = [];
  const seenSub = new Set();

  const ctrlInputLower = String(controllerConvId).toLowerCase();

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const toolCalls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
    const claimedResultIndices = new Set();
    for (const tc of toolCalls) {
      const name = String(tc?.name || tc?.function?.name || '').trim();
      let args = {};
      if (tc?.args && typeof tc.args === 'object') {
        args = tc.args;
      } else if (typeof tc?.function?.arguments === 'string') {
        try {
          args = JSON.parse(tc.function.arguments) || {};
        } catch {
          args = {};
        }
      }
      const tcId = String(tc?.id || tc?.tool_call_id || '').trim();

      if (name === 'invoke_subagent') {
        let childId = '';
        let resultStatus = 'RUNNING';
        for (let j = i + 1; j < Math.min(steps.length, i + 1 + toolCalls.length + 6); j += 1) {
          const next = steps[j];
          if (String(next.type || '').toUpperCase() === 'PLANNER_RESPONSE') break;
          if (claimedResultIndices.has(j)) continue;
          const nextTcId = String(next.tool_call_id || '').trim();
          if (tcId && nextTcId && tcId !== nextTcId) continue;
          const rawCandidate =
            typeof next.content === 'string' && next.content
              ? next.content
              : typeof next.output === 'string' && next.output
                ? next.output
                : typeof next.result === 'string' && next.result
                  ? next.result
                  : Array.isArray(next.tool_results)
                    ? JSON.stringify(next.tool_results).slice(0, 4096)
                    : '';
          const m = rawCandidate.match(SUBAGENT_ID_RE);
          if (m) {
            const hitLower = m[0].toLowerCase();
            if (hitLower !== ctrlFullLower && !hitLower.startsWith(ctrlInputLower)) {
              childId = m[0];
              resultStatus = String(next.status || 'DONE').toUpperCase();
              claimedResultIndices.add(j);
              break;
            }
          }
        }
        const argRole = args.Role || args.role || '';
        const argTypeName = args.TypeName || args.typeName || args.type_name || '';
        const argModel = args.Model || args.model || '';
        const argWorkspace = args.Workspace || args.workspace || '';
        const dedup =
          childId || `${argRole || argTypeName || 'sub'}-${step.step_index || i}-${subagents.length}`;
        if (seenSub.has(dedup)) continue;
        seenSub.add(dedup);

        const tel = childId ? inspectById(childId, { env, hintPath, cacheMap }) : null;
        const typeName = String(argTypeName || 'self');
        const isBoost =
          isBoostSubagentType(typeName) ||
          Boolean(tel?.boostActivated) ||
          (Boolean(parentIsBoost) && _depth === 1);
        let nestedChildren = [];
        let effectiveLastUpdatedAt = tel?.lastUpdatedAt || String(step.created_at || '');
        if (childId && isBoost && _depth < maxDepth) {
          const nested = inspectHiddenSurfaces(childId, {
            env,
            hintPath,
            cacheMap,
            maxDepth,
            maxChildrenPerNode,
            parentIsBoost: isBoost,
            _depth: _depth + 1,
            _visited: visited,
          });
          nestedChildren = nested.subagents.slice(0, maxChildrenPerNode).map((nc) => ({
            role: nc.role,
            typeName: nc.typeName,
            conversationId: nc.conversationId,
            status: nc.status,
            steps: nc.steps,
            lastUpdatedAt: nc.effectiveLastUpdatedAt || nc.lastUpdatedAt || '',
            lastError: nc.lastError || '',
          }));
          for (const nc of nestedChildren) {
            effectiveLastUpdatedAt = pickNewerIso(effectiveLastUpdatedAt, nc.lastUpdatedAt);
          }
        }
        const selfStatus = tel?.exists ? tel.lastStatus || resultStatus : resultStatus;
        const hasRunningNested = nestedChildren.some(
          (nc) => String(nc.status || '').toUpperCase() === 'RUNNING'
        );
        const enrichedTel = tel
          ? {
              ...tel,
              effectiveLastUpdatedAt: pickNewerIso(tel.lastUpdatedAt, effectiveLastUpdatedAt),
              boostPipeline: isBoost
                ? {
                    active: String(selfStatus || '').toUpperCase() === 'RUNNING' || hasRunningNested,
                    totalWorkers: nestedChildren.length,
                    runningWorkers: nestedChildren.filter(
                      (nc) => String(nc.status || '').toUpperCase() === 'RUNNING'
                    ).length,
                    completedWorkers: nestedChildren.filter(
                      (nc) => String(nc.status || '').toUpperCase() === 'DONE'
                    ).length,
                    effectiveLastUpdatedAt,
                  }
                : undefined,
            }
          : null;
        subagents.push({
          role: String(argRole || argTypeName || 'Subagent').slice(0, 60),
          typeName,
          isBoost,
          model: String(argModel || tel?.lastModel || 'inherit'),
          workspace: String(argWorkspace || 'inherit'),
          conversationId: childId,
          status: hasRunningNested ? 'RUNNING' : selfStatus,
          steps: tel?.maxStepIndex || tel?.lineCount || 0,
          compactions: tel?.compactions || 0,
          lastUpdatedAt: tel?.lastUpdatedAt || String(step.created_at || ''),
          effectiveLastUpdatedAt,
          lastError: tel?.lastError || '',
          nestedChildren,
          telemetry: enrichedTel,
        });
      } else if (name === 'run_workflow') {
        let wfStatus = String(step.status || 'DONE').toUpperCase();
        if (i + 1 < steps.length && String(steps[i + 1].type || '').toUpperCase() === 'GENERIC') {
          wfStatus = String(steps[i + 1].status || wfStatus).toUpperCase();
        }
        workflows.push({
          description: String(args.Description || 'Dynamic Workflow').slice(0, 100),
          scriptPath: String(args.ScriptPath || '').split('/').pop() || 'inline',
          status: wfStatus,
          stepIndex: Number(step.step_index || i),
          createdAt: String(step.created_at || ''),
        });
      }
    }
  }

  return {
    subagents: subagents.slice(-maxChildrenPerNode).reverse(),
    workflows: workflows.slice(-6).reverse(),
  };
}

/**
 * Summarize nested Boost pipeline stages (e.g. DeepInvestigator -> L0 -> ImprovementWorker)
 * for a top-level session so UI shows live progress and Sentinel avoids stuck false alarms.
 */
export function inspectBoostPipeline(convId, { env = process.env, hintPath = '', cacheMap = null } = {}) {
  if (!convId || !isValidConvIdOrPrefix(convId)) return null;
  const parentTel = inspectById(convId, { env, hintPath, cacheMap });
  const hidden = inspectHiddenSurfaces(convId, {
    env,
    hintPath,
    cacheMap,
    maxDepth: 2,
    maxChildrenPerNode: 8,
    parentIsBoost: Boolean(parentTel?.boostActivated),
  });
  const boostSubs = hidden.subagents.filter((s) => s.isBoost);
  if (boostSubs.length === 0) return null;

  let totalWorkers = 0;
  let runningWorkers = 0;
  let completedWorkers = 0;
  let totalSteps = 0;
  let effectiveLastUpdatedAt = '';
  const stages = [];

  for (const sub of boostSubs) {
    totalWorkers += 1;
    totalSteps += Number(sub.steps || 0);
    const stUpper = String(sub.status || '').toUpperCase();
    if (stUpper === 'RUNNING') runningWorkers += 1;
    else if (stUpper === 'DONE') completedWorkers += 1;
    effectiveLastUpdatedAt = pickNewerIso(
      effectiveLastUpdatedAt,
      sub.effectiveLastUpdatedAt || sub.lastUpdatedAt
    );

    const nested = Array.isArray(sub.nestedChildren) ? sub.nestedChildren : [];
    for (const nc of nested) {
      totalWorkers += 1;
      totalSteps += Number(nc.steps || 0);
      const nSt = String(nc.status || '').toUpperCase();
      if (nSt === 'RUNNING') runningWorkers += 1;
      else if (nSt === 'DONE') completedWorkers += 1;
      effectiveLastUpdatedAt = pickNewerIso(effectiveLastUpdatedAt, nc.lastUpdatedAt);
    }

    stages.push({
      role: sub.role,
      typeName: sub.typeName,
      conversationId: sub.conversationId,
      status: sub.status,
      steps: sub.steps,
      lastUpdatedAt: sub.effectiveLastUpdatedAt || sub.lastUpdatedAt || '',
      nestedCount: nested.length,
      nestedStages: nested.map((nc) => ({
        role: nc.role,
        typeName: nc.typeName,
        conversationId: nc.conversationId || '',
        status: nc.status,
        steps: nc.steps,
      })),
    });
  }

  return {
    active: runningWorkers > 0,
    topCount: boostSubs.length,
    totalWorkers,
    runningWorkers,
    completedWorkers,
    totalSteps,
    effectiveLastUpdatedAt,
    stages,
  };
}

export function extractFirstUserPromptRaw(tp, maxChars = 4000) {
  if (!tp || !existsSync(tp)) return '';
  let fd;
  try {
    const st = statSync(tp);
    if (!st.isFile() || st.size === 0) return '';
    fd = openSync(tp, 'r');
    const maxScan = Math.min(st.size, 256 * 1024);
    let pos = 0;
    let leftoverBuf = Buffer.alloc(0);
    const buf = Buffer.allocUnsafe(CHUNK_BYTES);

    while (pos < maxScan) {
      const toRead = Math.min(CHUNK_BYTES, maxScan - pos);
      const n = readSync(fd, buf, 0, toRead, pos);
      if (n <= 0) break;
      const combined =
        leftoverBuf.length > 0
          ? Buffer.concat([leftoverBuf, buf.subarray(0, n)])
          : Buffer.from(buf.subarray(0, n));
      const lastNl = combined.lastIndexOf(0x0a);
      const sliceToParse =
        lastNl >= 0 ? combined.subarray(0, lastNl) : pos + n >= st.size ? combined : null;
      leftoverBuf = lastNl >= 0 ? combined.subarray(lastNl + 1) : combined;
      pos += n;

      if (!sliceToParse) continue;
      for (const rawLine of sliceToParse.toString('utf8').split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          const step = JSON.parse(line);
          if (step && typeof step === 'object' && String(step.type || '').toUpperCase() === 'USER_INPUT') {
            const content = String(step.content || '').trim();
            if (content) return content.slice(0, maxChars);
          }
        } catch {
          // skip malformed line
        }
      }
    }
    return '';
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function pruneMapLru(obj, maxEntries = CONTROLLERS_MAX_ENTRIES) {
  if (!obj || typeof obj !== 'object') return {};
  const entries = Object.entries(obj);
  if (entries.length <= maxEntries) return obj;
  entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
  return Object.fromEntries(entries.slice(0, maxEntries));
}

function pruneWorkersLru(obj, nowMs = Date.now(), maxEntries = WORKERS_MAX_ENTRIES) {
  if (!obj || typeof obj !== 'object') return {};
  const kept = [];
  for (const [k, v] of Object.entries(obj)) {
    if (!v || typeof v !== 'object') continue;
    const upd = Number(v.updatedAt || 0) || 0;
    if (upd > 0 && nowMs - upd > WORKER_STALE_TTL_MS) continue;
    const nextVal =
      v.pendingSilentDone && upd > 0 && nowMs - upd > PENDING_DONE_TTL_MS
        ? { ...v, pendingSilentDone: false }
        : v;
    kept.push([k, nextVal]);
  }
  if (kept.length > maxEntries) {
    kept.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
    return Object.fromEntries(kept.slice(0, maxEntries));
  }
  return Object.fromEntries(kept);
}

function pruneTranscriptCacheWithPins(
  cacheObj,
  controllersObj,
  maxEntries = TRANSCRIPT_CACHE_MAX_ENTRIES
) {
  if (!cacheObj || typeof cacheObj !== 'object') return {};
  const entries = Object.entries(cacheObj);
  if (entries.length <= maxEntries) return cacheObj;

  const recentCtrlIds = Object.entries(controllersObj && typeof controllersObj === 'object' ? controllersObj : {})
    .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
    .slice(0, MAX_PINNED_TRANSCRIPTS)
    .map(([id]) => String(id || '').toLowerCase())
    .filter((id) => id.length >= 8);

  const pinned = [];
  const regular = [];
  for (const [pathKey, val] of entries) {
    const lowerKey = pathKey.toLowerCase();
    const isCtrlMatch = recentCtrlIds.some(
      (cid) => lowerKey.includes(`/brain/${cid}`) || lowerKey.includes(`\\brain\\${cid}`)
    );
    const isLarge = Number(val?.size || 0) >= LARGE_TRANSCRIPT_PIN_BYTES;
    if ((isCtrlMatch || isLarge) && pinned.length < MAX_PINNED_TRANSCRIPTS) {
      pinned.push([pathKey, val]);
    } else {
      regular.push([pathKey, val]);
    }
  }
  regular.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
  const remainBudget = Math.max(0, maxEntries - pinned.length);
  return Object.fromEntries([...pinned, ...regular.slice(0, remainBudget)]);
}

function pruneAttentionList(list, maxEntries = ATTENTION_MAX_ENTRIES) {
  if (!Array.isArray(list)) return [];
  const filtered = list.filter((x) => x && typeof x === 'object' && x.id);
  if (filtered.length <= maxEntries) return filtered;
  return filtered.slice(-maxEntries);
}

function prunePendingSuccessors(obj, nowMs = Date.now(), ttlMs = 2 * 3600 * 1000) {
  if (!obj || typeof obj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!v || typeof v !== 'object' || !v.convId) continue;
    const age = Math.max(0, nowMs - (Number(v.createdAt || 0) || 0));
    if (age <= ttlMs) {
      const item = { convId: String(v.convId), createdAt: Number(v.createdAt || nowMs) };
      if (v.activatedAt) {
        if (nowMs - Number(v.activatedAt) > 60 * 1000) continue;
        item.activatedAt = Number(v.activatedAt);
      }
      out[k] = item;
    }
  }
  return out;
}

export function loadPluginState(dataDir) {
  const filePath = join(dataDir, 'state.json');
  const raw = readJsonSafe(filePath, null);
  if (!raw || typeof raw !== 'object') {
    return {
      controllers: {},
      workers: {},
      pendingAttention: [],
      pendingSuccessors: {},
      workspaceProjects: {},
      transcriptCache: {},
    };
  }
  return {
    controllers: raw.controllers && typeof raw.controllers === 'object' ? raw.controllers : {},
    workers: raw.workers && typeof raw.workers === 'object' ? raw.workers : {},
    pendingAttention: pruneAttentionList(raw.pendingAttention),
    pendingSuccessors: prunePendingSuccessors(raw.pendingSuccessors),
    workspaceProjects:
      raw.workspaceProjects && typeof raw.workspaceProjects === 'object'
        ? raw.workspaceProjects
        : {},
    transcriptCache:
      raw.transcriptCache && typeof raw.transcriptCache === 'object' ? raw.transcriptCache : {},
  };
}

function pruneWorkspaceProjects(obj, maxEntries = 64) {
  if (!obj || typeof obj !== 'object') return {};
  const entries = Object.entries(obj).filter(
    ([k, v]) => typeof k === 'string' && k && typeof v === 'string' && v.trim()
  );
  const sliced = entries.length > maxEntries ? entries.slice(-maxEntries) : entries;
  return Object.fromEntries(sliced.map(([k, v]) => [k, v.trim()]));
}

export function savePluginState(dataDir, state) {
  const nowMs = Date.now();
  const prunedAtt = pruneAttentionList(state?.pendingAttention, ATTENTION_MAX_ENTRIES).filter((x) => {
    const age = Math.max(0, nowMs - (Number(x.updatedAt || 0) || 0));
    return age <= 24 * 3600 * 1000;
  });
  const prunedControllers = pruneMapLru(state?.controllers, CONTROLLERS_MAX_ENTRIES);
  const normalized = {
    controllers: prunedControllers,
    workers: pruneWorkersLru(state?.workers, nowMs, WORKERS_MAX_ENTRIES),
    pendingAttention: prunedAtt,
    pendingSuccessors: prunePendingSuccessors(state?.pendingSuccessors, nowMs),
    workspaceProjects: pruneWorkspaceProjects(state?.workspaceProjects),
    transcriptCache: pruneTranscriptCacheWithPins(
      state?.transcriptCache,
      prunedControllers,
      TRANSCRIPT_CACHE_MAX_ENTRIES
    ),
  };
  atomicWriteText(join(dataDir, 'state.json'), `${JSON.stringify(normalized)}\n`);
  return normalized;
}

export function updatePluginState(dataDir, mutator) {
  if (!dataDir) {
    const dummy = loadPluginState('');
    mutator(dummy);
    return dummy;
  }
  return withFileLockSync(join(dataDir, '.state.lock'), () => {
    const latest = loadPluginState(dataDir);
    const shouldSave = mutator(latest);
    if (shouldSave === false) return latest;
    return savePluginState(dataDir, latest);
  });
}
