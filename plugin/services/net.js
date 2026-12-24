// SPDX-License-Identifier: GPL-3.0-only
import http from 'node:http';
import https from 'node:https';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { TextDecoder } from 'node:util';
import { AsyncLocalStorage } from 'node:async_hooks';
import { networkErrorKind, recordDiagnostic, responseKinds } from '../diagnostics.mjs';

export const networkScope = new AsyncLocalStorage();

const decoders = new Map([['gzip', gunzipSync], ['deflate', inflateSync], ['br', brotliDecompressSync]]);

function readResponse(chunks, headers, limit) {
  const encoding = (headers['content-encoding'] || 'identity').toLowerCase().trim();
  const decode = decoders.get(encoding);
  let body = Buffer.concat(chunks);
  if (body.length && decode) body = decode(body, { maxOutputLength: limit });
  const chinese = /charset\s*=\s*["']?(?:gbk|gb2312|gb18030)\b/i.test(headers['content-type'] || '');
  if (chinese) {
    try { return { body, text: new TextDecoder('gb18030').decode(body) }; }
    catch (_) { }
  }
  return { body, text: body.toString('utf8') };
}

export function describeErr(error) {
  const code = String(error?.code || '');
  if (/TIME|ABORT/.test(code)) return '请求超时或已取消';
  if (/CERT|TLS|SSL/.test(code)) return '认证服务器的 HTTPS 证书验证失败';
  if (/ENOTFOUND|EAI_/.test(code)) return '域名解析失败';
  if (/ECONN|EHOST|ENET/.test(code)) return '无法连接认证服务器';
  return '网络请求失败';
}

export async function request(options) {
  const scope = networkScope.getStore() || {};
  const started = Date.now();
  const method = options.method || 'GET';
  const stage = options.diagnosticStage || scope.stage;
  let url;
  try {
    url = new URL(options.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
      throw new Error('Invalid URL');
  } catch (_) {
    recordDiagnostic('http_result', { method, stage, outcome: 'transport-error', networkError: 'INVALID_URL' });
    return { ok: false, statusCode: 0, headers: {}, text: '', body: [], error: '服务器地址无效' };
  }
  const timeout = Math.max(500, Math.min(15000, (options.timeout || 8) * 1000));
  const limit = Math.min(options.maxBytes || 512 * 1024, 512 * 1024);
  return new Promise(resolve => {
    let finished = false;
    let timer;
    let outgoing;
    const finish = (result, diagnostics) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      scope.signal?.removeEventListener('abort', abort);
      recordDiagnostic('http_result', {
        url: url.href, method, stage, durationMs: Date.now() - started,
        ...diagnostics
      });
      resolve(result);
    };
    const fail = error => finish({ ok: false, statusCode: 0, headers: {}, text: '', body: [], error: describeErr(error) },
      { outcome: 'transport-error', networkError: networkErrorKind(error) });
    const abort = () => {
      const error = Object.assign(new Error('Aborted'), { code: 'ABORT_ERR' });
      fail(error);
      outgoing?.destroy();
    };
    if (scope.signal?.aborted) { abort(); return; }
    const headers = { 'User-Agent': 'PenMods-WiFi/1.1', 'Accept-Encoding': 'identity', ...options.headers };
    const jar = scope.cookies;
    const cookies = jar?.get(url.origin);
    if (cookies?.size) {
      // 请求头有同名 Cookie 时，采用服务器最近设置的值。
      const extra = (headers.Cookie || '').split(/;\s*/).filter(pair =>
        pair && !cookies.has(pair.split('=', 1)[0]));
      headers.Cookie = [...Array.from(cookies, ([name, value]) => name + '=' + value), ...extra].join('; ');
    }
    if (options.body != null) {
      headers['Content-Type'] ||= 'application/x-www-form-urlencoded';
      headers['Content-Length'] = Buffer.byteLength(String(options.body));
    }
    outgoing = (url.protocol === 'https:' ? https : http).request(url, {
      method, headers
    }, response => {
      const chunks = [];
      let size = 0;
      if (jar) {
        const updated = new Map(cookies || []);
        for (const cookie of response.headers['set-cookie'] || []) {
          const pair = cookie.split(';', 1)[0];
          const equals = pair.indexOf('=');
          if (equals <= 0 || (url.protocol === 'http:' && /;\s*secure(?:;|$)/i.test(cookie))) continue;
          const name = pair.slice(0, equals);
          if (/;\s*max-age\s*=\s*(?:0|-\d+)(?:;|$)/i.test(cookie)) updated.delete(name);
          else updated.set(name, pair.slice(equals + 1));
        }
        jar.set(url.origin, updated);
      }
      const complete = (truncated = false) => {
        if (finished) return;
        let decoded;
        try { decoded = readResponse(chunks, response.headers, limit); }
        catch (_) {
          finish({
            ok: false, statusCode: response.statusCode, headers: {}, text: '', body: [],
            error: '认证门户响应的压缩数据无效或超出大小限制。请重新检测。'
          }, {
            status: response.statusCode, outcome: 'transport-error', networkError: 'HTTP_PARSE', truncated
          });
          return;
        }
        const { body, text: responseText } = decoded;
        const status = response.statusCode;
        const location = response.headers.location;
        let sameOrigin;
        if (location) {
          try { sameOrigin = new URL(location, url).origin === url.origin; } catch (_) { }
        }
        const headerLines = [];
        for (let i = 0; i < response.rawHeaders.length; i += 2)
          headerLines.push(response.rawHeaders[i] + ': ' + response.rawHeaders[i + 1]);
        const declaredLength = response.headers['content-length'];
        finish({
          ok: true, statusCode: response.statusCode, headers: response.headers,
          headerLines, body, text: responseText, url: url.href
        }, {
          status, location, redirectPresent: !!location, sameOrigin, truncated, bytes: body.length,
          httpVersion: response.httpVersion,
          declaredBytes: declaredLength === undefined ? undefined : Number(declaredLength),
          chunked: /\bchunked\b/i.test(response.headers['transfer-encoding'] || ''),
          setCookies: (response.headers['set-cookie'] || []).length,
          cookieSent: !!headers.Cookie,
          sessionCookieSent: /(?:^|;\s*)(?:jsessionid|phpsessid|aspsessionid\w*|sessionid|sid)=/i.test(headers.Cookie || ''),
          originSent: !!headers.Origin, refererSent: !!headers.Referer, xhrHeaderSent: !!headers['X-Requested-With'],
          outcome: status >= 300 && status < 400 ? 'redirect' : status >= 400 ? 'http-error' : 'ok',
          ...responseKinds(responseText, response.headers)
        });
      };
      response.on('data', chunk => {
        const portion = chunk.subarray(0, limit - size);
        size += portion.length;
        chunks.push(portion);
        if (size >= limit) { complete(true); response.destroy(); }
      });
      response.on('end', () => complete());
      response.on('error', fail);
    });
    outgoing.on('error', fail);
    timer = setTimeout(abort, timeout);
    scope.signal?.addEventListener('abort', abort, { once: true });
    outgoing.end(options.body == null ? undefined : String(options.body));
  });
}
