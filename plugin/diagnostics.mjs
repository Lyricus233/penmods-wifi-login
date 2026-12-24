// SPDX-License-Identifier: GPL-3.0-only
import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { portalElements } from "./services/portal-html.js";

const context = new AsyncLocalStorage();
const events = new Set([
  "service_started",
  "service_error",
  "operation_started",
  "operation_finished",
  "network_changed",
  "probe_result",
  "portal_selection",
  "portal_page_shape",
  "portal_target",
  "http_result",
  "imc_submit",
  "imc_reply",
  "auth_result",
  "portal_ip_retry",
  "imc_form",
]);
const publicProbes = new Set([
  "connect.rom.miui.com",
  "wifi.vivo.com.cn",
  "connectivitycheck.platform.hicloud.com",
  "www.baidu.com",
  "www.qq.com",
]);
const portalSegments = new Set([
  "portal",
  "webauth",
  "eportal",
  "login",
  "auth",
  "api",
  "pws",
  "page",
  "index_default.jsp",
  "index.html",
  "login.html",
  "portal.html",
  "loginSucc.jsp",
  "doHeartBeat.jsp",
  "online_heartBeat.jsp",
  "generate_204",
  "robots.txt",
  "portal.do",
]);
const fieldValues = {
  adapter: ["auto", "panabit", "h3c-imc", "unknown"],
  source: ["auto", "manual"],
  operation: [
    "status",
    "check",
    "prepare",
    "login",
    "devices",
    "disconnect",
    "forget",
    "heartbeat",
  ],
  stage: [
    "connectivity",
    "portal-page",
    "login",
    "heartbeat",
    "logout",
    "panabit-api",
    "captcha",
    "verify",
  ],
  outcome: [
    "ok",
    "error",
    "busy",
    "aborted",
    "free",
    "portal",
    "offline",
    "unknown",
    "unsupported",
    "ready",
    "accepted",
    "transport-error",
    "redirect",
    "http-error",
    "decoded",
    "unexpected",
    "challenge",
    "unconfirmed",
  ],
  mediaType: [
    "html",
    "json",
    "plain",
    "javascript",
    "binary",
    "other",
    "missing",
  ],
  coding: ["identity", "gzip", "deflate", "br", "other"],
  bodyKind: ["empty", "markup", "json", "encoded", "text"],
  method: ["GET", "POST", "HEAD"],
  targetKind: ["form", "script", "inline-script"],
  httpVersion: ["1.0", "1.1", "2.0"],
  probe: ["小米", "vivo", "华为", "百度", "腾讯"],
  confirm: ["百度", "腾讯"],
  networkError: [
    "ABORT_ERR",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EAI_AGAIN",
    "ECONNREFUSED",
    "ECONNRESET",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "EADDRINUSE",
    "HTTP_PARSE",
    "TLS",
    "INVALID_URL",
    "OTHER",
  ],
};
const booleanFields = [
  "connected",
  "redirectPresent",
  "sameOrigin",
  "truncated",
  "retry",
  "hasUserIp",
  "hasUserUrl",
  "hasClientMac",
  "remember",
  "cookieSent",
  "sessionCookieSent",
  "originSent",
  "refererSent",
  "xhrHeaderSent",
  "chunked",
  "captchaRequired",
  "captchaAvailable",
  "ajax",
  "ipFallback",
  "hasFormIp",
  "hasCsrf",
];
const numericFields = [
  "status",
  "durationMs",
  "bytes",
  "score",
  "code",
  "businessCode",
  "freeCount",
  "forms",
  "scripts",
  "passwordInputs",
  "hiddenInputs",
  "declaredBytes",
  "setCookies",
];
const portalFieldNames = [
  "username",
  "userpwd",
  "password",
  "userip",
  "userurl",
  "wlanuserip",
  "wlanacname",
  "basip",
  "usermac",
  "clientmac",
  "wlannasid",
  "wlanssid",
  "servicetype",
  "entrance",
  "loginverifycode",
  "custompageid",
  "pwdmode",
  "portalproxyip",
  "portalproxyport",
  "dcpwdneedencrypt",
  "assigniptype",
  "approoturl",
  "csrf",
  "_csrf",
  "csrftoken",
  "captcha",
];
const nonCredentialFields = portalFieldNames.filter(
  (key) => !/user(name|pwd)|password|csrf|verify|captcha/.test(key),
);
const pageMarkers = {
  h3c: /\bh3c\b|\biMC\b|portalProxyIP/i,
  panabit: /\bpanabit\b/i,
  pws: /\bpws\b/i,
  ajax: /\bXMLHttpRequest\b|\.ajax\s*\(|\bfetch\s*\(/i,
  captcha: /\bcaptcha\b|loginVerifyCode|验证码/i,
  csrf: /\bcsrf\b|csrfToken|xsrf/i,
};
const arrayFields = {
  fieldNames: portalFieldNames,
  queryNames: portalFieldNames,
  populatedFields: nonCredentialFields,
  markers: Object.keys(pageMarkers),
};

function summarizeEndpoint(value, base, identifyHost) {
  try {
    const url = new URL(value, base);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return undefined;
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const ip = net.isIP(hostname);
    const publicHost = publicProbes.has(hostname);
    const segments = url.pathname
      .split("/")
      .slice(0, 18)
      .map((segment) => {
        if (!segment || portalSegments.has(segment)) return segment;
        const extension = segment.match(/\.(jsp|html|php|do|js)$/i);
        return extension ? "*." + extension[1].toLowerCase() : "*";
      });
    return {
      scheme: url.protocol.slice(0, -1),
      host: publicHost ? hostname : identifyHost(url.origin),
      hostType: ip ? "ipv" + ip : "dns",
      port: Number(url.port) || (url.protocol === "https:" ? 443 : 80),
      path: segments.join("/"),
      pathId: identifyHost(url.origin + url.pathname),
      hasQuery: !!url.search,
      ...(segments[segments.length - 1] === "pws"
        ? {
          loginAction: url.searchParams.get("t") === "li",
          hasUserIp: url.searchParams.has("userip"),
          hasUserUrl: url.searchParams.has("userurl"),
        }
        : {}),
    };
  } catch (_) {
    return undefined;
  }
}

export function createDiagnostics(directory, options = {}) {
  const maxBytes = options.maxBytes ?? 512 * 1024;
  const generations = options.generations ?? 4;
  const file = path.join(directory, "diagnostics.jsonl");
  const hostKey = crypto.randomBytes(32);
  let reportedError = false;
  const identifyHost = (origin) =>
    crypto
      .createHmac("sha256", hostKey)
      .update(origin)
      .digest("hex")
      .slice(0, 10);
  const logFile = (index) => (index === 0 ? file : file + "." + index);

  function write(event, fields, operation, attempt) {
    if (!events.has(event)) return;
    const row = { at: new Date().toISOString(), event };
    if (fieldValues.operation.includes(operation)) row.operation = operation;
    if (attempt) row.attempt = attempt;
    if (event === "service_started" && /^\d+\.\d+\.\d+$/.test(fields.version))
      row.version = fields.version;
    for (const [name, allowed] of Object.entries(fieldValues)) {
      if (allowed.includes(fields[name])) row[name] = fields[name];
    }
    for (const name of booleanFields) {
      if (typeof fields[name] === "boolean") row[name] = fields[name];
    }
    for (const name of numericFields) {
      if (Number.isSafeInteger(fields[name])) row[name] = fields[name];
    }
    for (const [name, allowed] of Object.entries(arrayFields)) {
      if (!Array.isArray(fields[name])) continue;
      const observed = new Set(
        fields[name].map((value) => String(value).toLowerCase()),
      );
      row[name] = allowed.filter((value) => observed.has(value));
    }
    if (fields.url)
      row.endpoint = summarizeEndpoint(fields.url, undefined, identifyHost);
    if (fields.location)
      row.redirect = summarizeEndpoint(
        fields.location,
        fields.url,
        identifyHost,
      );
    const line = JSON.stringify(row) + "\n";
    try {
      const size = fs.statSync(file, { throwIfNoEntry: false })?.size || 0;
      if (size && size + Buffer.byteLength(line) > maxBytes) {
        for (let index = generations - 1; index > 0; index--) {
          const older = logFile(index - 1);
          if (fs.existsSync(older)) fs.renameSync(older, logFile(index));
        }
      }
      fs.appendFileSync(file, line, { mode: 0o600 });
    } catch (_) {
      if (!reportedError) console.error("WiFi diagnostic journal unavailable");
      reportedError = true;
    }
  }

  return {
    event: (event, fields = {}) => write(event, fields),
    run(operation, task) {
      const attempt = crypto.randomBytes(6).toString("hex");
      return context.run(
        {
          operation,
          write: (event, fields) => write(event, fields, operation, attempt),
        },
        task,
      );
    },
  };
}

export function recordDiagnostic(event, fields = {}) {
  context.getStore()?.write(event, fields);
}

export function recordPortalPage(url, text) {
  if (!text || !context.getStore()) return;
  const page = new URL(url);
  const targets = new Map();
  const fieldNames = [];
  let forms = 0,
    scripts = 0,
    passwordInputs = 0,
    hiddenInputs = 0;

  function addTarget(kind, value, method) {
    if (!value || targets.size >= 12) return;
    try {
      const target = new URL(value.replace(/&amp;/gi, "&"), page);
      if (
        !["http:", "https:"].includes(target.protocol) ||
        target.username ||
        target.password
      )
        return;
      const key = kind + ":" + target.origin + target.pathname;
      targets.set(key, {
        targetKind: kind,
        url: target.href,
        method,
        sameOrigin: target.origin === page.origin,
      });
    } catch (_) { }
  }

  for (const { name, attrs } of portalElements(text)) {
    switch (name) {
      case "form":
        forms++;
        addTarget(
          "form",
          attrs.action || page.href,
          attrs.method?.toLowerCase() === "post" ? "POST" : "GET",
        );
        break;
      case "script":
        scripts++;
        addTarget("script", attrs.src, "GET");
        break;
      case "input":
        if (attrs.name) fieldNames.push(attrs.name);
        if (attrs.type?.toLowerCase() === "password") passwordInputs++;
        if (attrs.type?.toLowerCase() === "hidden") hiddenInputs++;
        break;
    }
  }
  for (const [, , value] of text.matchAll(
    /(?:\burl\s*:\s*|\bfetch\s*\(\s*|\.post\s*\(\s*)(["'])([^"'\r\n]{1,300})\1/gi,
  ))
    addTarget("inline-script", value);

  recordDiagnostic("portal_page_shape", {
    stage: "portal-page",
    url,
    forms,
    scripts,
    passwordInputs,
    hiddenInputs,
    fieldNames,
    queryNames: [...page.searchParams.keys()],
    markers: Object.keys(pageMarkers).filter((key) =>
      pageMarkers[key].test(text),
    ),
  });
  for (const target of targets.values())
    recordDiagnostic("portal_target", { stage: "portal-page", ...target });
}

export function networkErrorKind(error) {
  const code = String(error?.code || "");
  if (fieldValues.networkError.includes(code)) return code;
  if (/CERT|TLS|SSL/.test(code)) return "TLS";
  if (code.startsWith("HPE_")) return "HTTP_PARSE";
  return "OTHER";
}

export function responseKinds(text, headers = {}) {
  const type = String(headers["content-type"] || "")
    .split(";", 1)[0]
    .trim()
    .toLowerCase();
  const encoding = String(headers["content-encoding"] || "identity")
    .trim()
    .toLowerCase();
  const body = String(text || "").trimStart();
  let mediaType = type ? "other" : "missing";
  if (type === "text/html" || type === "application/xhtml+xml")
    mediaType = "html";
  else if (type === "application/json" || type.endsWith("+json"))
    mediaType = "json";
  else if (type === "text/plain") mediaType = "plain";
  else if (/^(?:text|application)\/(?:x-)?javascript$/.test(type))
    mediaType = "javascript";
  else if (type === "application/octet-stream") mediaType = "binary";
  let bodyKind = "empty";
  if (body) {
    if (body[0] === "<") bodyKind = "markup";
    else if ('{["'.includes(body[0])) bodyKind = "json";
    else if (/^%[0-9a-f]{2}|^[A-Za-z0-9+/_-]{16,}={0,2}\s*$/i.test(body))
      bodyKind = "encoded";
    else bodyKind = "text";
  }
  return {
    mediaType,
    bodyKind,
    coding: fieldValues.coding.includes(encoding) ? encoding : "other",
  };
}
