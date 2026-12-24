// SPDX-License-Identifier: GPL-3.0-only
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isIPv4 } from "node:net";
import {
  checkPortal,
  parsePortalUrl,
  pageRedirect,
} from "./services/detect.js";
import {
  all,
  byId,
  detectAdapter,
} from "./services/portal-adapters/registry.js";
import { request, networkScope } from "./services/net.js";
import { recordDiagnostic, recordPortalPage } from "./diagnostics.mjs";

const run = promisify(execFile);
async function command(file, args) {
  try {
    return (await run(file, args, { timeout: 1800, maxBuffer: 32768 })).stdout;
  } catch (_) {
    return "";
  }
}

export async function currentNetwork() {
  const raw = await command("wpa_cli", ["-i", "wlan0", "status"]);
  const fields = Object.fromEntries(
    raw
      .trim()
      .split(/\r?\n/)
      .map((line) => {
        const equals = line.indexOf("=");
        return [line.slice(0, equals), line.slice(equals + 1)];
      }),
  );
  const ssid = (fields.ssid || "").replace(/(?:\\x[0-9a-f]{2})+/gi, (match) =>
    Buffer.from(match.replace(/\\x/g, ""), "hex").toString("utf8"),
  );
  const connected = fields.wpa_state === "COMPLETED" && !!fields.ip_address;
  return {
    ssid,
    connected,
    ip: fields.ip_address || "",
    mac: fields.address || "",
    key: connected
      ? crypto
        .createHash("sha256")
        .update([ssid, fields.bssid, fields.ip_address].join("\n"))
        .digest("hex")
      : "",
  };
}

function safeUrl(value) {
  let text = String(value || "").trim();
  if (!text) throw new Error("请输入认证门户地址。");
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(text) && !/^https?:\/\//i.test(text))
    throw new Error("认证门户地址仅支持 HTTP 或 HTTPS 协议。");
  if (!/^https?:\/\//i.test(text)) text = "http://" + text;
  const parsed = new URL(text);
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password
  )
    throw new Error("请输入有效的 HTTP 或 HTTPS 认证门户地址。");
  parsed.hash = "";
  return parsed.href;
}

async function openPortal(initialUrl, network, adapter, ensureNetwork) {
  let url = new URL(initialUrl);
  let ipFallback = false;
  const visited = new Set();
  const params = new Map();
  for (let hop = 0; hop < 6; hop++) {
    if (visited.has(url.href))
      throw new Error("认证门户发生循环跳转。请重新检测。");
    visited.add(url.href);
    for (const [key, value] of url.searchParams) params.set(key, value);
    const response = await request({
      url: url.href,
      timeout: 5,
      diagnosticStage: "portal-page",
      headers: {
        Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9",
      },
    });
    if (!response.ok)
      throw new Error(response.error || "无法打开认证门户。请重新检测。");
    const redirect =
      response.statusCode >= 300 && response.statusCode < 400
        ? response.headers.location
        : response.statusCode === 200 && pageRedirect(response.text);
    if (redirect) {
      const next = new URL(redirect.replace(/&amp;/gi, "&"), url);
      if (
        !["http:", "https:"].includes(next.protocol) ||
        next.username ||
        next.password
      )
        throw new Error("认证门户重定向地址无效。请重新检测。");
      next.hash = "";
      if (next.origin !== url.origin) {
        if (ipFallback)
          throw new Error("认证门户跳转至其他站点。请核对门户地址。");
        params.clear();
      }
      url = next;
      continue;
    }
    // 部分 iMC 门户需要当前 WiFi 的 IP 地址才能返回登录页。
    if (
      !ipFallback &&
      adapter !== "panabit" &&
      response.statusCode === 200 &&
      !response.text.trim() &&
      /\/portal\/?$/i.test(url.pathname) &&
      isIPv4(network.ip) &&
      !["userip", "userIp", "wlanuserip", "paip"].some((key) =>
        url.searchParams.get(key),
      )
    ) {
      await ensureNetwork();
      ipFallback = true;
      url.searchParams.set("userip", network.ip);
      recordDiagnostic("portal_ip_retry", {
        url: url.href,
        ipFallback,
        stage: "portal-page",
      });
      continue;
    }
    return {
      portalUrl: url.href,
      response,
      params: Object.fromEntries(params),
      ipFallback,
    };
  }
  throw new Error("认证门户重定向次数过多。请核对门户地址。");
}

export class PortalService {
  constructor(store, options = {}) {
    this.store = store;
    this.network = options.network || currentNetwork;
    this.probe = options.probe || checkPortal;
    this.session = null;
    this.detection = null;
    this.busy = false;
    this.lastMessage = "请选择「重新检测」以查找认证门户。";
    this.lastStatus = "unknown";
    this.lastNetworkKey = "";
    this.heartbeatBusy = false;
  }

  async status() {
    const network = await this.network();
    if (network.key !== this.lastNetworkKey) {
      recordDiagnostic("network_changed", { connected: network.connected });
      this.session = null;
      this.detection?.abort();
      this.lastNetworkKey = network.key;
      this.lastStatus = "unknown";
      this.lastMessage = network.connected
        ? "请选择「重新检测」以查找认证门户。"
        : "请选择并连接 WiFi。";
    }
    return {
      network,
      status: this.lastStatus,
      message: this.lastMessage,
      account: this.store.summary(network.ssid),
      adapters: all().map((a) => ({ id: a.id, name: a.name })),
      adapter: this.session?.adapter.id || "",
      portalUrl: this.session?.portalUrl || "",
      devicesSupported: !!this.session?.adapter.listDevices,
      busy: this.busy,
    };
  }

  async assertNetwork(expectedKey) {
    const network = await this.network();
    if (!network.connected || !expectedKey || network.key !== expectedKey)
      throw new Error("WiFi 连接已变更。请重新检测。");
    return network;
  }

  async probeNetwork(key, stage, controller, cookies = new Map()) {
    const signal = controller.signal;
    const result = await networkScope.run({ signal, cookies, stage }, () =>
      this.probe({ signal }),
    );
    recordDiagnostic("probe_result", {
      stage,
      outcome: result.status,
      probe: result.probe,
      confirm: result.confirm,
      freeCount: result.freeCount,
    });
    await this.assertNetwork(key);
    if (signal.aborted) throw new Error("检测已取消");
    return result;
  }

  async check() {
    const initial = await this.status();
    if (!initial.network.connected) {
      recordDiagnostic("probe_result", {
        connected: false,
        outcome: "offline",
      });
      return initial;
    }
    this.detection?.abort();
    const controller = new AbortController();
    this.detection = controller;
    const cookies = new Map();
    let result = await this.probeNetwork(
      initial.network.key,
      "connectivity",
      controller,
      cookies,
    );
    if (result.status === "offline" && !result.freeCount) {
      await delay(450);
      await this.assertNetwork(initial.network.key);
      result = await this.probeNetwork(
        initial.network.key,
        "connectivity",
        controller,
        cookies,
      );
    }
    this.lastStatus = result.status;
    if (result.status === "free") this.lastMessage = "当前 WiFi 已联网";
    else if (result.status === "portal") {
      this.lastMessage = "此 WiFi 需要网页认证";
      if (result.portalPage) {
        const portalUrl = new URL(
          result.portalPage,
          "http://connect.rom.miui.com/",
        ).href;
        const prepared = await this.prepare(
          { networkKey: initial.network.key, portalUrl, adapter: "auto" },
          result,
          cookies,
        );
        return {
          ...prepared,
          detection: { status: result.status, probe: result.probe },
        };
      }
      this.session = null;
      this.lastMessage = "请填写认证门户地址并选择认证类型。";
    } else this.lastMessage = "联网检测未通过。请稍后重新检测。";
    return this.status();
  }

  async prepare(options, detected = {}, cookies = new Map()) {
    const network = await this.assertNetwork(options.networkKey);
    const initialPortalUrl = safeUrl(options.portalUrl);
    this.session = null;
    const { portalUrl, response, params, ipFallback } = await networkScope.run(
      { cookies },
      () =>
        openPortal(initialPortalUrl, network, options.adapter, () =>
          this.assertNetwork(network.key),
        ),
    );
    await this.assertNetwork(network.key);
    const parsed = parsePortalUrl(portalUrl);
    recordPortalPage(portalUrl, response.text);
    const context = {
      ...detected,
      portalPage: portalUrl,
      serverBase: parsed.base,
      params,
      snippet: response.text || "",
      headers: response.headers || {},
    };
    const manual = !!options.adapter && options.adapter !== "auto";
    const match = manual ? null : detectAdapter(context);
    const selected = manual ? byId(options.adapter) : match?.adapter;
    recordDiagnostic("portal_selection", {
      url: portalUrl,
      source: manual ? "manual" : "auto",
      adapter: selected?.id || "unknown",
      score: match?.score,
      ipFallback,
      hasUserIp: !!(params.userip || params.userIp || params.wlanuserip),
      hasUserUrl: !!(params.userurl || params.userUrl),
      hasClientMac: !!(params.clientmac || params.usermac),
    });
    if (!selected) {
      this.session = null;
      this.lastMessage = response.text.trim()
        ? "无法识别认证门户。请核对地址或手动选择认证类型。"
        : "认证门户返回空白页面。请重新检测或核对地址。";
      this.lastStatus = "unsupported";
      return { ...(await this.status()), portalUrl };
    }
    if (selected.id === "panabit") {
      params.wlanuserip = network.ip;
      params.clientmac = network.mac;
    } else {
      delete params.userIp;
      params.userip = network.ip;
    }
    this.session = {
      key: network.key,
      ssid: network.ssid,
      adapter: selected,
      portalUrl,
      serverBase: parsed.base,
      params,
      state: { portalUrl, ipFallback, probeUrl: detected.probeUrl },
      cookies,
      authenticated: false,
      lastHeartbeat: 0,
    };
    this.lastStatus = "ready";
    this.lastMessage = selected.name + "。请输入账号和密码。";
    return this.status();
  }

  async login(options) {
    const network = await this.assertNetwork(options.networkKey);
    const requestedUrl = safeUrl(options.portalUrl);
    if (
      !this.session ||
      this.session.key !== network.key ||
      requestedUrl !== this.session.portalUrl ||
      (options.adapter &&
        options.adapter !== "auto" &&
        options.adapter !== this.session.adapter.id)
    ) {
      if (options.challengeId) throw new Error("认证页面已更新。请重新登录。");
      await this.prepare(options);
    }
    const session = this.session;
    if (!session || session.key !== network.key)
      throw new Error(this.lastMessage);
    if (new URL(requestedUrl).origin !== session.serverBase)
      throw new Error("认证门户地址已变更。请重新检测并核对地址。");
    const username = String(options.username || "").trim();
    let password = String(options.password || "");
    if (options.useStoredPassword) {
      const saved = this.store.summary(network.ssid);
      if (
        saved.username !== username ||
        !saved.portalUrl ||
        new URL(saved.portalUrl).origin !== new URL(session.portalUrl).origin
      )
        throw new Error("账号或门户地址已变更。请重新输入密码。");
      password = this.store.password(network.ssid);
    }
    if (!username || !password) throw new Error("请填写账号和密码");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    let output;
    try {
      output = await networkScope.run(
        { cookies: session.cookies, stage: "login", signal: controller.signal },
        () =>
          session.adapter.login(session.serverBase, {
            params: session.params,
            username,
            password,
            remember: !!options.remember,
            state: session.state,
            challengeId: options.challengeId,
            verificationCode: options.verificationCode,
            ensureNetwork: () => this.assertNetwork(network.key),
          }),
      );
    } finally {
      clearTimeout(timeout);
    }
    await this.assertNetwork(network.key);
    if (output.challenge) {
      recordDiagnostic("auth_result", {
        adapter: session.adapter.id,
        outcome: "challenge",
      });
      return {
        challenge: output.challenge,
        portalUrl: session.portalUrl,
        adapter: session.adapter.id,
      };
    }
    if (output.verifyConnectivity) {
      recordDiagnostic("auth_result", {
        adapter: session.adapter.id,
        outcome: "unconfirmed",
      });
      password = "";
      // 登录响应为空时，仅复查联网状态。
      const probe = await this.verifyAccess(network.key, true);
      if (probe.status !== "free") {
        const reason =
          probe.status === "portal" ? "网络仍需认证" : "联网复查未通过";
        throw new Error(output.msg + "，" + reason + "，请重新检测");
      }
      this.lastStatus = "free";
      this.lastMessage = "网络已连通。门户未返回登录结果。";
      return this.status();
    }
    recordDiagnostic("auth_result", {
      adapter: session.adapter.id,
      outcome: output.ok ? "accepted" : "error",
      code: Number(output.code),
    });
    if (!output.ok) throw new Error(output.msg || "认证服务器拒绝登录请求。");
    session.authenticated = true;
    let saved = true;
    try {
      this.store.save(network.ssid, {
        username,
        password,
        remember: !!options.remember,
        adapter: session.adapter.id,
        portalUrl: session.portalUrl,
      });
    } catch (_) {
      saved = false;
    }
    password = "";
    const probe = await this.verifyAccess(network.key, false);
    this.lastStatus = probe.status === "free" ? "free" : "accepted";
    this.lastMessage =
      probe.status === "free"
        ? "认证成功。网络已连通。"
        : "认证服务器已接受登录。联网检测尚未通过。";
    if (!saved) this.lastMessage += " 账号保存失败。";
    return this.status();
  }

  async verifyAccess(networkKey, waitForGateway) {
    if (waitForGateway) await delay(750);
    const controller = new AbortController();
    const first = await this.probeNetwork(networkKey, "verify", controller);
    if (first.status === "free") return first;
    await delay(1200);
    await this.assertNetwork(networkKey);
    return this.probeNetwork(networkKey, "verify", controller);
  }

  async devices(options) {
    await this.assertNetwork(options.networkKey);
    const session = this.session;
    if (!session?.adapter.listDevices || session.key !== options.networkKey)
      throw new Error("当前认证类型无法查询在线设备。请重新检测。");
    const output = await networkScope.run({ cookies: session.cookies }, () =>
      session.adapter.listDevices(session.serverBase, {
        params: session.params,
      }),
    );
    await this.assertNetwork(session.key);
    if (!output.ok) throw new Error(output.msg || "无法获取在线设备");
    return {
      list: output.list.map((item) => ({
        name: String(item.name || "未知设备"),
        ip: String(item.ipstr || ""),
        mac: String(item.clntmac || ""),
        birth: String(item.birth || ""),
      })),
    };
  }

  async disconnect(options) {
    await this.assertNetwork(options.networkKey);
    const session = this.session;
    if (!session || session.key !== options.networkKey)
      throw new Error("请重新检测认证门户。");
    let output;
    if (options.all === true && session.adapter.offAll)
      output = await networkScope.run({ cookies: session.cookies }, () =>
        session.adapter.offAll(session.serverBase, { params: session.params }),
      );
    else if (
      session.adapter.offOne &&
      /^([0-9.]+|[0-9a-f:]+)$/i.test(options.ip || "")
    )
      output = await networkScope.run({ cookies: session.cookies }, () =>
        session.adapter.offOne(session.serverBase, { addr: options.ip }),
      );
    else throw new Error("当前认证类型不支持此操作");
    if (!output.ok) throw new Error(output.msg || "下线失败");
    return { message: "已提交设备下线请求" };
  }

  async heartbeat() {
    const session = this.session;
    if (
      this.busy ||
      this.heartbeatBusy ||
      !session?.authenticated ||
      !session.adapter.keepAlive
    )
      return;
    const interval = Math.max(
      3000,
      Math.min(30000, (session.state.hb?.heartBeatCyc || 30000) * 0.6),
    );
    if (Date.now() - session.lastHeartbeat < interval) return;
    this.heartbeatBusy = true;
    try {
      await this.assertNetwork(session.key);
      session.lastHeartbeat = Date.now();
      await networkScope.run(
        { cookies: session.cookies, stage: "heartbeat" },
        () =>
          session.adapter.queryStat(session.serverBase, {
            params: session.params,
            state: session.state,
          }),
      );
      if (!session.state.hb) {
        session.authenticated = false;
        this.lastMessage = "认证会话已中断。请重新登录。";
      }
    } catch (_) {
      session.authenticated = false;
    } finally {
      this.heartbeatBusy = false;
    }
  }
}
