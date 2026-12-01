import { connect as http2Connect } from 'node:http2';

export const DEFAULT_LS_RPC_TIMEOUT_MS = 4000;
export const DEFAULT_MAX_LS_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 16 * 1024;

// Official documented methods on /product.v1.ConversationService/* only.
export const ALLOWED_CONVERSATION_SERVICE_METHODS = new Set([
  'ListConversations',
  'CreateConversation',
  'GetConversation',
  'UpdateConversation',
  'DeleteConversation',
]);

export function normalizeLsBaseUrl(rawAddr) {
  const s = String(rawAddr || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s.includes('://') ? s : `http://${s}`);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    const h = String(u.hostname || '').toLowerCase();
    if (h !== '127.0.0.1' && h !== 'localhost' && h !== '[::1]' && h !== '::1') {
      return '';
    }
    // Prefer IPv4 loopback for plain http://localhost to avoid ::1 ECONNREFUSED retry overhead.
    if (u.protocol === 'http:' && h === 'localhost') {
      u.hostname = '127.0.0.1';
    }
    return u.origin;
  } catch {
    return '';
  }
}

export function hasLsRpcConfig(env = process.env) {
  const baseUrl = normalizeLsBaseUrl(env?.ANTIGRAVITY_LS_ADDRESS || '');
  const csrf = String(env?.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  return Boolean(baseUrl && csrf);
}

function isConnRefusedError(err) {
  if (!err) return false;
  if (err.code === 'ECONNREFUSED' || err.cause?.code === 'ECONNREFUSED') return true;
  if (Array.isArray(err.errors) && err.errors.some((e) => e?.code === 'ECONNREFUSED')) return true;
  return typeof err.message === 'string' && err.message.includes('ECONNREFUSED');
}

export function extractConnectError(data, status = 0, rawText = '') {
  const obj = data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  const errorCode =
    typeof obj?.code === 'string' && obj.code.trim()
      ? obj.code.trim()
      : status >= 400
        ? `http_${status}`
        : '';
  let errorMessage = '';
  if (typeof obj?.message === 'string' && obj.message.trim()) {
    errorMessage = obj.message.trim();
  } else if (typeof obj?.error === 'string' && obj.error.trim()) {
    errorMessage = obj.error.trim();
  } else if (obj?.error && typeof obj.error.message === 'string' && obj.error.message.trim()) {
    errorMessage = obj.error.message.trim();
  } else if (typeof rawText === 'string' && rawText.trim()) {
    errorMessage = rawText.trim().slice(0, 240);
  } else if (status >= 400) {
    errorMessage = `HTTP ${status}`;
  }
  return { errorCode, errorMessage };
}

function postJsonViaH2c(
  baseUrl,
  path,
  headers,
  payload,
  { timeoutMs = DEFAULT_LS_RPC_TIMEOUT_MS, maxResponseBytes = DEFAULT_MAX_LS_RESPONSE_BYTES } = {}
) {
  return new Promise((resolveReq) => {
    let settled = false;
    let client = null;
    let req = null;
    let h2Spoken = false;

    const cleanup = (forceDestroy) => {
      if (req && !req.destroyed) {
        try {
          if (forceDestroy) req.destroy();
          else if (!req.closed) req.close();
        } catch {
          // ignore
        }
      }
      if (client && !client.destroyed) {
        try {
          if (forceDestroy) {
            client.destroy();
          } else {
            client.close();
            if (typeof client.unref === 'function') client.unref();
          }
        } catch {
          try {
            client.destroy();
          } catch {
            // ignore
          }
        }
      }
    };

    const finish = (res, { forceDestroy = false } = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup(forceDestroy || !res.transportOk || Boolean(res.timedOut) || Boolean(res.tooLarge));
      resolveReq(res);
    };

    const timer = setTimeout(() => {
      finish(
        {
          transportOk: false,
          timedOut: true,
          tooLarge: false,
          connRefused: false,
          h2Spoken,
          invalidJson: false,
          status: 0,
          data: null,
          rawText: '',
        },
        { forceDestroy: true }
      );
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    try {
      client = http2Connect(baseUrl);
    } catch (err) {
      finish(
        {
          transportOk: false,
          timedOut: false,
          tooLarge: false,
          connRefused: isConnRefusedError(err),
          h2Spoken: false,
          invalidJson: false,
          status: 0,
          data: null,
          rawText: '',
        },
        { forceDestroy: true }
      );
      return;
    }

    client.on('remoteSettings', () => {
      h2Spoken = true;
    });
    client.on('error', (err) =>
      finish(
        {
          transportOk: false,
          timedOut: false,
          tooLarge: false,
          connRefused: isConnRefusedError(err),
          h2Spoken,
          invalidJson: false,
          status: 0,
          data: null,
          rawText: '',
        },
        { forceDestroy: true }
      )
    );
    client.on('goaway', (errorCode, lastStreamID) => {
      h2Spoken = true;
      const rejectedStream =
        errorCode !== 0 ||
        (req && typeof req.id === 'number' && Number.isFinite(lastStreamID) && lastStreamID < req.id);
      if (rejectedStream) {
        finish(
          {
            transportOk: false,
            timedOut: false,
            tooLarge: false,
            connRefused: false,
            h2Spoken: true,
            invalidJson: false,
            status: 0,
            data: null,
            rawText: '',
          },
          { forceDestroy: true }
        );
      }
    });
    client.on('close', () =>
      finish(
        {
          transportOk: false,
          timedOut: false,
          tooLarge: false,
          connRefused: false,
          h2Spoken,
          invalidJson: false,
          status: 0,
          data: null,
          rawText: '',
        },
        { forceDestroy: true }
      )
    );

    try {
      req = client.request({
        ':method': 'POST',
        ':path': path,
        ...headers,
      });
    } catch (err) {
      finish(
        {
          transportOk: false,
          timedOut: false,
          tooLarge: false,
          connRefused: isConnRefusedError(err),
          h2Spoken,
          invalidJson: false,
          status: 0,
          data: null,
          rawText: '',
        },
        { forceDestroy: true }
      );
      return;
    }

    let status = 0;
    const buffers = [];
    let totalBytes = 0;

    req.on('response', (respHeaders) => {
      h2Spoken = true;
      status = Number(respHeaders[':status'] || 0);
      const declaredLen = Number(respHeaders['content-length'] || 0);
      if (Number.isFinite(declaredLen) && declaredLen > maxResponseBytes) {
        finish(
          {
            transportOk: false,
            timedOut: false,
            tooLarge: true,
            connRefused: false,
            h2Spoken: true,
            invalidJson: false,
            status,
            data: null,
            rawText: '',
          },
          { forceDestroy: true }
        );
      }
    });
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxResponseBytes) {
        finish(
          {
            transportOk: false,
            timedOut: false,
            tooLarge: true,
            connRefused: false,
            h2Spoken: true,
            invalidJson: false,
            status,
            data: null,
            rawText: '',
          },
          { forceDestroy: true }
        );
        return;
      }
      buffers.push(buf);
    });
    req.on('end', () => {
      if (!status) {
        finish({
          transportOk: false,
          timedOut: false,
          tooLarge: false,
          connRefused: false,
          h2Spoken,
          invalidJson: false,
          status: 0,
          data: null,
          rawText: '',
        });
        return;
      }
      let data = null;
      let invalidJson = false;
      let rawText = '';
      if (buffers.length > 0) {
        rawText = Buffer.concat(buffers).toString('utf8').trim();
        if (rawText) {
          try {
            const parsed = JSON.parse(rawText);
            if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
              data = parsed;
            } else {
              invalidJson = true;
            }
          } catch {
            invalidJson = true;
          }
        }
      }
      finish({
        transportOk: true,
        timedOut: false,
        tooLarge: false,
        connRefused: false,
        h2Spoken: true,
        invalidJson,
        status,
        data,
        rawText: status >= 400 ? rawText.slice(0, 512) : '',
      });
    });
    req.on('error', (err) =>
      finish(
        {
          transportOk: false,
          timedOut: false,
          tooLarge: false,
          connRefused: isConnRefusedError(err),
          h2Spoken,
          invalidJson: false,
          status: 0,
          data: null,
          rawText: '',
        },
        { forceDestroy: true }
      )
    );
    req.on('aborted', () =>
      finish(
        {
          transportOk: false,
          timedOut: false,
          tooLarge: false,
          connRefused: false,
          h2Spoken,
          invalidJson: false,
          status: 0,
          data: null,
          rawText: '',
        },
        { forceDestroy: true }
      )
    );
    req.on('close', () =>
      finish(
        {
          transportOk: false,
          timedOut: false,
          tooLarge: false,
          connRefused: false,
          h2Spoken,
          invalidJson: false,
          status: 0,
          data: null,
          rawText: '',
        },
        { forceDestroy: true }
      )
    );
    req.end(JSON.stringify(payload));
  });
}

async function readBoundedResponseText(resp, maxBytes) {
  const declaredLen = Number(resp.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    try {
      await resp.body?.cancel();
    } catch {
      // ignore
    }
    return { tooLarge: true, text: '' };
  }
  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return { tooLarge: true, text: '' };
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return { tooLarge: false, text: Buffer.concat(chunks).toString('utf8') };
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  if (buf.length > maxBytes) {
    return { tooLarge: true, text: '' };
  }
  return { tooLarge: false, text: buf.toString('utf8') };
}

async function postJsonViaHttp1(
  baseUrl,
  path,
  headers,
  payload,
  { timeoutMs = DEFAULT_LS_RPC_TIMEOUT_MS, maxResponseBytes = DEFAULT_MAX_LS_RESPONSE_BYTES } = {}
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const resp = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!resp.ok) {
      let errData = null;
      let errRaw = '';
      try {
        const errBody = await readBoundedResponseText(
          resp,
          Math.min(maxResponseBytes, MAX_ERROR_BODY_BYTES)
        );
        if (!errBody.tooLarge && errBody.text.trim()) {
          errRaw = errBody.text.trim();
          try {
            const parsed = JSON.parse(errRaw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              errData = parsed;
            }
          } catch {
            // keep plain error text
          }
        }
      } catch {
        // ignore unreadable error body
      }
      const { errorCode, errorMessage } = extractConnectError(errData, resp.status, errRaw);
      return {
        ok: false,
        status: resp.status,
        data: errData,
        errorCode,
        errorMessage,
      };
    }

    const bodyRead = await readBoundedResponseText(resp, maxResponseBytes);
    if (bodyRead.tooLarge) {
      return {
        ok: false,
        status: resp.status,
        data: null,
        tooLarge: true,
        errorCode: 'resource_exhausted',
        errorMessage: 'Language Server response exceeded byte limit',
      };
    }
    const trimmedText = bodyRead.text.trim();
    const data = trimmedText ? JSON.parse(trimmedText) : {};
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      return {
        ok: false,
        status: resp.status,
        data: null,
        invalidJson: true,
        errorCode: 'invalid_response',
        errorMessage: 'Language Server returned non-object JSON payload',
      };
    }
    return {
      ok: true,
      status: resp.status,
      data,
    };
  } catch (err) {
    const timedOut = err?.name === 'AbortError' || controller.signal.aborted;
    const connRefused = isConnRefusedError(err);
    const invalidJson = err instanceof SyntaxError;
    return {
      ok: false,
      status: 0,
      data: null,
      timedOut,
      connRefused,
      invalidJson,
      errorCode: timedOut
        ? 'deadline_exceeded'
        : connRefused
          ? 'unavailable'
          : invalidJson
            ? 'invalid_response'
            : 'transport_error',
      errorMessage: timedOut
        ? 'Language Server RPC timed out'
        : invalidJson
          ? 'Language Server returned malformed JSON'
          : String(err?.message || 'Language Server RPC failed'),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Invoke an official documented /product.v1.ConversationService/<Method> Connect HTTP+JSON RPC
 * over loopback h2c (with safe HTTP/1.1 fallback only when h2c handshake has not started, and
 * localhost -> [::1] fallback strictly on TCP ECONNREFUSED).
 */
export async function callConversationServiceRpc(
  method,
  payload = {},
  {
    env = process.env,
    timeoutMs = DEFAULT_LS_RPC_TIMEOUT_MS,
    maxResponseBytes = DEFAULT_MAX_LS_RESPONSE_BYTES,
  } = {}
) {
  const cleanMethod = String(method || '').trim();
  if (!ALLOWED_CONVERSATION_SERVICE_METHODS.has(cleanMethod)) {
    return {
      ok: false,
      status: 0,
      data: null,
      errorCode: 'invalid_argument',
      errorMessage: `Unsupported ConversationService method: ${cleanMethod}`,
    };
  }

  const lsAddr = String(env?.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = String(env?.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  const baseUrl = normalizeLsBaseUrl(lsAddr);
  if (!baseUrl || !csrf) {
    return {
      ok: false,
      unavailable: true,
      status: 0,
      data: null,
      errorCode: 'unavailable',
      errorMessage: 'ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN not configured',
    };
  }

  let wasPlainLocalhost = false;
  try {
    const origUrl = new URL(lsAddr.includes('://') ? lsAddr : `http://${lsAddr}`);
    wasPlainLocalhost =
      origUrl.protocol === 'http:' && String(origUrl.hostname || '').toLowerCase() === 'localhost';
  } catch {
    wasPlainLocalhost = false;
  }

  const rpcPath = `/product.v1.ConversationService/${cleanMethod}`;
  const reqBody = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};

  const callEndpoint = async (targetOrigin) => {
    // Antigravity Language Server serves Connect/gRPC over cleartext HTTP/2 (h2c).
    if (targetOrigin.startsWith('http://')) {
      const h2 = await postJsonViaH2c(
        targetOrigin,
        rpcPath,
        {
          'content-type': 'application/json',
          'connect-protocol-version': '1',
          'x-antigravity-csrf-token': csrf,
        },
        reqBody,
        { timeoutMs, maxResponseBytes }
      );
      if (h2.transportOk) {
        if (h2.status < 200 || h2.status >= 300) {
          const { errorCode, errorMessage } = extractConnectError(h2.data, h2.status, h2.rawText);
          return {
            ok: false,
            status: h2.status,
            data: h2.data,
            invalidJson: Boolean(h2.invalidJson),
            errorCode,
            errorMessage,
          };
        }
        if (h2.invalidJson) {
          return {
            ok: false,
            status: h2.status,
            data: null,
            invalidJson: true,
            errorCode: 'invalid_response',
            errorMessage: 'Language Server returned malformed JSON',
          };
        }
        return {
          ok: true,
          status: h2.status,
          data: h2.data || {},
        };
      }
      // Never retry slow timeouts, oversized payloads, TCP ECONNREFUSED, or post-handshake h2c errors over HTTP/1.1.
      if (h2.timedOut || h2.tooLarge || h2.connRefused || h2.h2Spoken) {
        return {
          ok: false,
          status: h2.status || 0,
          data: null,
          timedOut: Boolean(h2.timedOut),
          tooLarge: Boolean(h2.tooLarge),
          connRefused: Boolean(h2.connRefused),
          h2Spoken: Boolean(h2.h2Spoken),
          errorCode: h2.timedOut
            ? 'deadline_exceeded'
            : h2.tooLarge
              ? 'resource_exhausted'
              : h2.connRefused
                ? 'unavailable'
                : 'h2_error',
          errorMessage: h2.timedOut
            ? 'Language Server RPC timed out'
            : h2.tooLarge
              ? 'Language Server response exceeded byte limit'
              : h2.connRefused
                ? 'Language Server connection refused'
                : 'Language Server HTTP/2 stream aborted',
        };
      }
    }

    // Fallback to HTTP/1.1 (e.g. TLS proxy or HTTP/1.1-only server/test double)
    return await postJsonViaHttp1(
      targetOrigin,
      rpcPath,
      {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      reqBody,
      { timeoutMs, maxResponseBytes }
    );
  };

  const primary = await callEndpoint(baseUrl);
  if (primary.ok) return primary;
  if (primary.connRefused && wasPlainLocalhost && baseUrl.startsWith('http://127.0.0.1')) {
    const ipv6Origin = baseUrl.replace(/^http:\/\/127\.0\.0\.1/, 'http://[::1]');
    const secondary = await callEndpoint(ipv6Origin);
    if (secondary.ok || !secondary.connRefused) return secondary;
  }
  return primary;
}

/**
 * Call official POST /product.v1.ConversationService/CreateConversation.
 * Omit `prompt` (or pass empty array) to create an empty idle draft conversation bound to projectId/model/title.
 */
export async function createConversationViaLs({
  projectId = '',
  environmentId = '',
  title = '',
  tags = [],
  model = '',
  prompt = undefined,
  env = process.env,
  timeoutMs = DEFAULT_LS_RPC_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_LS_RESPONSE_BYTES,
} = {}) {
  const body = {};
  const cleanProjectId = String(projectId || '').trim();
  const cleanEnvId = String(environmentId || '').trim();
  const cleanTitle = String(title || '').trim();
  const cleanModel = String(model || '').trim();
  if (cleanProjectId) {
    body.projectId = cleanProjectId;
    if (cleanEnvId) body.environmentId = cleanEnvId;
  }
  if (cleanTitle) body.title = cleanTitle;
  if (cleanModel) body.model = cleanModel;
  if (Array.isArray(tags)) {
    const cleanTags = tags.map((t) => String(t || '').trim()).filter(Boolean);
    if (cleanTags.length > 0) body.tags = cleanTags;
  }
  if (Array.isArray(prompt) && prompt.length > 0) {
    body.prompt = prompt;
  }

  const rpcRes = await callConversationServiceRpc('CreateConversation', body, {
    env,
    timeoutMs,
    maxResponseBytes,
  });
  if (!rpcRes.ok) {
    return { ...rpcRes, conversationId: '', conversation: null };
  }
  const conversation =
    rpcRes.data?.conversation && typeof rpcRes.data.conversation === 'object'
      ? rpcRes.data.conversation
      : rpcRes.data?.id
        ? rpcRes.data
        : null;
  const conversationId = String(conversation?.id || '').trim();
  if (!conversationId) {
    return {
      ok: false,
      status: rpcRes.status,
      data: rpcRes.data,
      conversationId: '',
      conversation: null,
      errorCode: 'invalid_response',
      errorMessage: 'CreateConversation succeeded without returning conversation.id',
    };
  }
  return {
    ok: true,
    status: rpcRes.status,
    conversationId,
    conversation,
  };
}
