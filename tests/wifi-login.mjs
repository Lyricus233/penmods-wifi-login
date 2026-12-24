import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { gzipSync } from "node:zlib";
import os from "node:os";
import { AccountStore } from "../plugin/store.mjs";
import { PortalService } from "../plugin/service.mjs";
import { createPortalServer } from "../plugin/server.mjs";
import { paAesEncode } from "../plugin/services/aes.js";
import { parsePortalUrl, pageRedirect } from "../plugin/services/detect.js";
import { decodePayload } from "../plugin/services/portal-adapters/h3c-imc.js";
import { createDiagnostics } from "../plugin/diagnostics.mjs";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "penmods-wifi-test-"));
const store = new AccountStore(scratch);
const diagnostics = createDiagnostics(scratch);
const network = {
  ssid: "校园网",
  key: "network-one",
  ip: "10.0.0.9",
  mac: "00:11:22:33:44:55",
  connected: true,
};
let status = { ...network };
let probeStatus = "portal";
let portal;
let rejectPassword = false;
let loginCount = 0;
let heartbeatCount = 0;
let cookieSeen = false;
let receivedPassword = "";
let h3cResponse = "legacy";
let ipLoads = 0;
let activePage = "empty";
let captchaLoads = 0;
let postCount = 0;
let panabitAvailable = true;
const pendingProbes = [];
const probeUrl = "http://wifi.vivo.com.cn/generate_204";
let portalUserIp;
const cameraPassword = "中文密码&+=测试";
const pack = (value) =>
  Buffer.from(encodeURIComponent(JSON.stringify(value))).toString("base64");
const portalServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = new URLSearchParams(Buffer.concat(chunks).toString());
  if (url.pathname === "/api") {
    const action = url.searchParams.get("action");
    if (!panabitAvailable) {
      assert.equal(
        action,
        "load_portal_conf",
        "A missing API must stop before password submission",
      );
      res.writeHead(404);
      return res.end();
    }
    res.setHeader("Content-Type", "application/json");
    if (action === "load_portal_conf") {
      res.setHeader("Set-Cookie", "testsession=ok; Path=/");
      res.end(
        JSON.stringify({
          code: 0,
          data: { policy: { auth1: "panabit", scene_str: "scene" } },
        }),
      );
    } else if (action === "user_login") {
      loginCount++;
      assert.equal(url.searchParams.get("username"), "student&name+");
      assert.equal(url.searchParams.get("ip"), network.ip);
      receivedPassword = url.searchParams.get("password");
      cookieSeen = req.headers.cookie?.includes("testsession=ok");
      res.end(
        JSON.stringify(
          rejectPassword ? { code: 255, msg: "INV_NAMEORPWD" } : { code: 0 },
        ),
      );
    } else if (action === "load_user_list") {
      res.end(
        JSON.stringify({
          code: 0,
          data: [{ name: "测试设备", ipstr: "10.0.0.9", clntmac: network.mac }],
        }),
      );
    } else res.end(JSON.stringify({ code: 0, data: {} }));
  } else if (url.pathname === "/loop") {
    res.writeHead(302, { Location: "/loop" });
    res.end();
  } else if (url.pathname === "/compressed") {
    res.writeHead(200, {
      "Content-Encoding": "gzip",
      "Content-Type": "text/html; charset=gbk",
    });
    res.end(
      gzipSync(
        "<html><title>H3C iMC</title><input type=hidden name=portalProxyIP></html>",
      ),
    );
  } else if (url.pathname === "/portal") {
    res.writeHead(302, { Location: "/portal/" });
    res.end();
  } else if (url.pathname === "/portal/") {
    if (!url.searchParams.has("userip")) return res.end();
    ipLoads++;
    assert.equal(url.searchParams.get("userip"), network.ip);
    res.writeHead(302, {
      Location: "/portal/custom/guest/start.jsp?userip=" + network.ip,
      "Set-Cookie": "JSESSIONID=page-session; Path=/portal/",
    });
    res.end();
  } else if (url.pathname === "/portal/custom/guest/start.jsp") {
    const sessionValue =
      activePage === "changed" ? "challenge-session" : "page-session";
    assert.ok(req.headers.cookie?.includes("JSESSIONID=" + sessionValue));
    const visible = activePage === "captcha";
    if (activePage === "changed") status = { ...network, key: "new-network" };
    res.end(
      '<html><title>iMC</title><script>function done(){location.href="/must-not-follow"}' +
        '$.ajax({url:"/portal/pws?t=li"})</script><form method=post>' +
        "<input name=userName><input type=password name=userPwd>" +
        '<input name=userip type=hidden value=""><input type=hidden name=customPageId value="guest-19">' +
        '<input value="50211" type=hidden name=portalProxyPort><input type=hidden name=portalProxyIP value="192.0.2.5">' +
        '<input name=basip value="192.0.2.7" type=hidden><input type=hidden name=serviceType value="a&amp;b">' +
        '<input type=hidden name=_csrf value="nonce-private-02"><input type=hidden name=pwdMode value="2">' +
        '<input type=hidden name=unrelated value="unknown-value">' +
        (visible
          ? '<input name=loginVerifyCode required><img src="/portal/captcha.png">'
          : '<input name=loginVerifyCode type=hidden><script>var tip="captcha"</script>') +
        "</form></html>",
    );
  } else if (url.pathname === "/portal/captcha.png") {
    captchaLoads++;
    res.writeHead(200, {
      "Content-Type": "image/png",
      "Set-Cookie": "JSESSIONID=challenge-session; Path=/portal/",
    });
    res.end(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+kdHZGAAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
  } else if (url.pathname === "/portal/pws") {
    postCount++;
    assert.equal(req.method, "POST");
    assert.equal(url.search, "?t=li");
    assert.equal(req.headers["x-requested-with"], "XMLHttpRequest");
    assert.equal(body.get("userip"), network.ip);
    assert.equal(body.get("userurl"), probeUrl);
    assert.equal(body.get("customPageId"), "guest-19");
    assert.equal(body.get("portalProxyIP"), "192.0.2.5");
    assert.equal(body.get("portalProxyPort"), "50211");
    assert.equal(body.get("serviceType"), "a&b");
    assert.equal(body.get("pwdMode"), "2");
    assert.equal(body.get("basip"), "192.0.2.7");
    assert.equal(body.get("_csrf"), "nonce-private-02");
    assert.equal(body.has("unrelated"), false);
    if (activePage === "captcha") {
      assert.ok(req.headers.cookie?.includes("JSESSIONID=challenge-session"));
      assert.equal(body.get("loginVerifyCode"), "a9Z3");
      return res.end(pack({ errorNumber: 1 }));
    }
    assert.ok(req.headers.cookie?.includes("JSESSIONID=page-session"));
    assert.equal(body.get("loginVerifyCode"), "");
    if (activePage === "rejected")
      return res.end(
        pack({ errorNumber: 7, portServIncludeFailedCode: 63032 }),
      );
    res.setHeader("Content-Length", "0");
    res.end();
  } else if (url.pathname === "/campus/portal/pws") {
    assert.equal(req.method, "POST");
    assert.equal(
      url.search,
      "?t=li",
      "Credentials belong only in the POST body",
    );
    assert.equal(body.get("userName"), "h3cuser");
    assert.equal(
      body.get("userip"),
      "",
      "iMC adapter leaves login userip empty for NAS source-address identification",
    );
    assert.equal(
      Buffer.from(body.get("userPwd"), "base64").toString(),
      cameraPassword,
    );
    assert.ok(req.headers.cookie?.includes("JSESSIONID=test"));
    assert.equal(
      new URL(req.headers.referer).pathname,
      "/campus/portal/index_default.jsp",
    );
    loginCount++;
    const success = {
      errorNumber: "1",
      userDevPort: "d1",
      serialNo: "s1",
      userStatus: 99,
      heartBeatCyc: 10000,
    };
    if (h3cResponse === "encoded") {
      res.end(JSON.stringify(encodeURIComponent(JSON.stringify(success))));
    } else if (h3cResponse === "redirect") {
      res.writeHead(302, { Location: "/must-not-follow" });
      res.end();
    } else if (h3cResponse === "html" || h3cResponse === "missing") {
      res.writeHead(h3cResponse === "missing" ? 404 : 200, {
        "Content-Type": "text/html",
      });
      res.end("<html><body>" + cameraPassword + "</body></html>");
    } else if (h3cResponse === "unrelated-json") {
      res.end(JSON.stringify({ code: 0, success: true }));
    } else if (h3cResponse === "empty") {
      res.setHeader("Content-Length", "0");
      res.end();
    } else if (h3cResponse === "expired") {
      h3cResponse = "legacy";
      res.end(pack({ errorNumber: "7", portServErrorCode: "3" }));
    } else {
      res.end(pack(success));
    }
  } else if (url.pathname === "/must-not-follow") {
    assert.fail("Login redirects must not forward the request");
  } else if (url.pathname === "/campus/portal/page/doHeartBeat.jsp") {
    heartbeatCount++;
    res.end(pack({ errorNumber: "1" }));
  } else if (url.pathname === "/campus/portal/") {
    res.writeHead(302, { Location: "index_default.jsp" });
    res.end();
  } else if (url.pathname === "/campus/portal/index_default.jsp") {
    portalUserIp = url.searchParams.get("userip");
    res.setHeader("Set-Cookie", "JSESSIONID=test; Path=/campus/portal");
    res.end(`<html><title>H3C iMC</title>
      <form method=post action="pws?t=li&amp;ticket=private-page-value">
        <input name=userName><input name=userPwd type=password>
        <input name=_csrf type=hidden value=private-csrf-value><input name=private-input-name>
      </form>
      <script src="/portal/private-script.js?ticket=private-page-value"></script>
      <script>var portalProxyIP="10.0.0.1"; var portalProxyPort="50200";
        function logIn() { $.ajax({ url: 'pws?t=li' }); }</script>
      </html>`);
  } else if (url.pathname === "/portal/unknown") {
    res.end(
      "<html><title>Guest WiFi</title><body>Welcome to guest WiFi</body></html>",
    );
  } else
    res.end(
      "<html><title>Panabit</title><body>Panabit portal login</body></html>",
    );
});
await new Promise((resolve) => portalServer.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + portalServer.address().port;
portal = origin + "/login.html?wlanuserip=phone-ip&clientmac=phone-mac";
const service = new PortalService(store, {
  network: async () => ({ ...status }),
  probe: async () => ({
    status: pendingProbes.shift() || probeStatus,
    portalPage: portal,
    probeUrl,
    params: {},
    snippet: "Panabit",
  }),
});
const server = createPortalServer(service, "local-test-token", diagnostics);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const endpoint = "http://127.0.0.1:" + server.address().port;
async function api(route, data, auth = true) {
  const response = await fetch(endpoint + route, {
    method: data === undefined ? "GET" : "POST",
    headers: {
      ...(auth ? { Authorization: "Bearer local-test-token" } : {}),
      "Content-Type": "application/json",
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  return { status: response.status, data: await response.json() };
}
try {
  assert.equal((await api("/status", undefined, false)).status, 403);
  assert.equal((await api("/status")).data.network.ssid, network.ssid);
  const detected = await api("/check", {});
  assert.equal(detected.status, 200, JSON.stringify(detected));
  assert.equal(detected.data.adapter, "panabit");
  const login = {
    networkKey: network.key,
    portalUrl: portal,
    adapter: "panabit",
    username: "student&name+",
    password: cameraPassword,
    remember: true,
  };
  probeStatus = "free";
  const success = await api("/login", login);
  assert.equal(success.status, 200, JSON.stringify(success));
  assert.equal(success.data.status, "free");
  assert.equal(loginCount, 1);
  assert.ok(cookieSeen);
  assert.equal(receivedPassword, paAesEncode(cameraPassword));
  const raw = fs.readFileSync(path.join(scratch, "accounts.json"), "utf8");
  assert.ok(!raw.includes(cameraPassword));
  assert.equal(
    new AccountStore(scratch).password(network.ssid),
    cameraPassword,
  );
  assert.equal(store.summary("另一所学校").hasPassword, false);
  assert.ok(!JSON.stringify(success.data).includes(cameraPassword));
  assert.ok(!JSON.stringify(success.data).includes("testsession"));
  assert.equal(
    (await api("/devices", { networkKey: network.key })).data.list[0].ip,
    network.ip,
  );
  assert.equal(
    (await api("/disconnect", { networkKey: network.key, ip: network.ip }))
      .status,
    200,
  );

  rejectPassword = true;
  const failure = await api("/login", login);
  assert.equal(failure.status, 400);
  assert.match(failure.data.error, /账号或密码/);
  assert.equal(loginCount, 2, "Invalid credentials must not be retried");
  rejectPassword = false;

  status = { ...network, key: "network-two", ssid: "另一所学校" };
  assert.equal((await api("/status")).data.account.hasPassword, false);
  assert.equal((await api("/login", login)).status, 400);
  assert.equal(loginCount, 2);
  status = { ...network };
  await api("/status");

  portal =
    origin +
    "/portal/unknown?userip=phone-ip&userurl=http%3A%2F%2Fexample.test%2F";
  const unknown = await api("/prepare", {
    networkKey: network.key,
    portalUrl: portal,
    adapter: "auto",
  });
  assert.equal(
    unknown.data.status,
    "unsupported",
    "Generic captive parameters are insufficient to identify iMC",
  );
  portal =
    origin +
    "/campus/portal/?userip=phone-ip&userurl=http%3A%2F%2Fexample.test%2F";
  const h3c = await api("/prepare", {
    networkKey: network.key,
    portalUrl: portal,
    adapter: "auto",
  });
  assert.equal(h3c.status, 200, JSON.stringify(h3c));
  assert.equal(h3c.data.adapter, "h3c-imc");
  const h3cOptions = {
    networkKey: network.key,
    portalUrl: h3c.data.portalUrl,
    adapter: "h3c-imc",
    username: "h3cuser",
    password: cameraPassword,
    remember: false,
  };
  const h3cLogin = await api("/login", h3cOptions);
  assert.equal(h3cLogin.status, 200, JSON.stringify(h3cLogin));
  assert.equal(h3cLogin.data.status, "free");
  assert.equal(portalUserIp, network.ip);
  assert.equal(store.summary(network.ssid).hasPassword, false);
  await service.heartbeat();
  assert.equal(heartbeatCount, 1);
  await service.heartbeat();
  assert.equal(heartbeatCount, 1, "Heartbeat is throttled");

  for (const [mode, message] of [
    ["redirect", /重定向.*302/],
    ["missing", /HTTP 404/],
    ["html", /返回网页.*200/],
    ["unrelated-json", /缺少登录结果.*200/],
    ["empty", /返回空响应.*200/],
  ]) {
    h3cResponse = mode;
    if (mode === "empty") pendingProbes.push("portal", "portal");
    const before = loginCount;
    const result = await api("/login", h3cOptions);
    assert.equal(result.status, 400);
    assert.match(result.data.error, message);
    assert.ok(!result.data.error.includes(cameraPassword));
    assert.equal(
      loginCount,
      before + 1,
      "An ambiguous reply must not cause a second submission",
    );
  }
  h3cResponse = "encoded";
  assert.equal((await api("/login", h3cOptions)).data.status, "free");
  h3cResponse = "expired";
  const before = loginCount;
  assert.equal((await api("/login", h3cOptions)).data.status, "free");
  assert.equal(
    loginCount,
    before + 2,
    "A confirmed expired session may retry once",
  );
  const payload = { errorNumber: "7", errorDescription: "中文 + 试验" };
  assert.deepEqual(decodePayload(pack(payload)), payload);
  assert.deepEqual(
    decodePayload(
      JSON.stringify(
        Buffer.from(JSON.stringify(payload)).toString("base64url"),
      ),
    ),
    payload,
  );
  assert.equal(decodePayload('<html>{"errorNumber":1}</html>'), null);

  assert.equal(
    parsePortalUrl("https://[2001:db8::1]:8443/portal/?x=a%3Db%3D").base,
    "https://[2001:db8::1]:8443",
  );
  assert.equal(
    parsePortalUrl("https://a.test/portal/?x=a=b=").params.x,
    "a=b=",
  );
  const key = Buffer.from("Panabit@1024_key");
  const padding = Buffer.alloc(
    Math.ceil(Buffer.byteLength(cameraPassword) / 16) * 16,
  );
  Buffer.from(cameraPassword).copy(padding);
  const cipher = crypto.createCipheriv("aes-128-ecb", key, null);
  cipher.setAutoPadding(false);
  assert.equal(
    paAesEncode(cameraPassword),
    Buffer.concat([cipher.update(padding), cipher.final()]).toString("hex"),
  );
  assert.equal(
    pageRedirect('<script>location.replace("./login.jsp?x=1")</script>'),
    "./login.jsp?x=1",
  );
  assert.equal(
    pageRedirect('<form><script>location.href="/other"</script></form>'),
    "",
  );
  const loop = await api("/prepare", {
    networkKey: network.key,
    portalUrl: origin + "/loop",
  });
  assert.match(loop.data.error, /循环跳转/);
  const compressed = await api("/prepare", {
    networkKey: network.key,
    portalUrl: origin + "/compressed",
  });
  assert.equal(compressed.data.adapter, "h3c-imc");
  portal = origin + "/portal";
  pendingProbes.push("offline", "portal");
  const automatic = await api("/check", {});
  assert.equal(automatic.data.adapter, "h3c-imc");
  assert.equal(automatic.data.status, "ready");
  assert.equal(ipLoads, 1);
  assert.equal(postCount, 0);
  const guest = {
    ...h3cOptions,
    adapter: "auto",
    portalUrl: automatic.data.portalUrl,
    remember: true,
  };
  pendingProbes.push("portal", "free");
  const ambiguous = await api("/login", guest);
  assert.equal(ambiguous.data.status, "free");
  assert.match(ambiguous.data.message, /未返回登录结果/);
  assert.equal(store.summary(network.ssid).hasPassword, false);
  assert.equal(postCount, 1);
  assert.equal(captchaLoads, 0);
  activePage = "rejected";
  const rejected = await api("/login", guest);
  assert.match(rejected.data.error, /账号或密码错误/);
  assert.equal(postCount, 2);
  activePage = "captcha";
  const challenge = (await api("/login", guest)).data.challenge;
  assert.match(challenge.image, /^data:image\/png;base64,/);
  assert.equal(postCount, 2);
  assert.equal(captchaLoads, 1);
  const entered = {
    ...guest,
    challengeId: challenge.id,
    verificationCode: "a9Z3",
    remember: false,
  };
  assert.equal((await api("/login", entered)).data.status, "free");
  assert.equal(postCount, 3);
  assert.equal(
    (await api("/login", entered)).status,
    400,
    "A used challenge cannot be submitted again",
  );
  assert.equal(postCount, 3);
  activePage = "changed";
  assert.match((await api("/login", guest)).data.error, /WiFi 连接已变更/);
  assert.equal(postCount, 3);
  status = { ...network };
  panabitAvailable = false;
  assert.match(
    (await api("/login", { ...login, portalUrl: origin + "/portal/" })).data
      .error,
    /Panabit 接口不存在/,
  );
  panabitAvailable = true;
  console.log(
    "PASS pen portal replay, IP recovery, static fields, AJAX, session continuity, delayed connectivity and manual challenges.",
  );
  const journal = fs.readFileSync(
    path.join(scratch, "diagnostics.jsonl"),
    "utf8",
  );
  for (const secret of [
    cameraPassword,
    encodeURIComponent(cameraPassword),
    Buffer.from(cameraPassword).toString("base64"),
    receivedPassword,
    "local-test-token",
    "h3cuser",
    "student&name+",
    "JSESSIONID",
    "testsession",
    "phone-ip",
    "phone-mac",
    "校园网",
    "10.0.0.9",
    "10.0.0.1",
    "/must-not-follow",
    "private-page-value",
    "private-csrf-value",
    "private-input-name",
    "private-script.js",
    "nonce-private-02",
    "a9Z3",
    challenge.id,
    "page-session",
    "challenge-session",
    "guest-19",
    "192.0.2.5",
    "192.0.2.7",
    "unknown-value",
    "data:image",
  ]) {
    assert.equal(
      journal.includes(secret),
      false,
      "Journal must omit credential, network and arbitrary path data",
    );
  }
  const events = journal
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const htmlFailure = events.find(
    (event) =>
      event.event === "imc_reply" &&
      event.bodyKind === "markup" &&
      event.status === 200,
  );
  assert.ok(htmlFailure?.attempt);
  assert.equal(htmlFailure.status, 200);
  const sameAttempt = events.filter(
    (event) => event.attempt === htmlFailure.attempt,
  );
  assert.ok(
    sameAttempt.some(
      (event) =>
        event.event === "http_result" &&
        event.endpoint?.path === "/*/portal/pws",
    ),
  );
  assert.ok(
    sameAttempt.some(
      (event) => event.event === "operation_finished" && event.status === 400,
    ),
  );
  assert.ok(
    events.some(
      (event) =>
        event.event === "http_result" &&
        event.status === 302 &&
        event.sameOrigin,
    ),
  );
  assert.ok(
    events.some(
      (event) =>
        event.event === "portal_selection" && event.adapter === "unknown",
    ),
  );
  const emptyReply = events.find(
    (event) =>
      event.event === "imc_reply" &&
      event.bodyKind === "empty" &&
      event.status === 200,
  );
  assert.ok(emptyReply?.attempt);
  const emptyAttempt = events.filter(
    (event) => event.attempt === emptyReply.attempt,
  );
  const shape = emptyAttempt.find(
    (event) => event.event === "portal_page_shape",
  );
  assert.deepEqual(shape.fieldNames, ["username", "userpwd", "_csrf"]);
  assert.equal(shape.forms, 1);
  assert.equal(shape.scripts, 2);
  assert.equal(shape.passwordInputs, 1);
  assert.equal(shape.hiddenInputs, 1);
  assert.ok(shape.markers.includes("ajax"));
  const post = emptyAttempt.find(
    (event) => event.event === "http_result" && event.method === "POST",
  );
  assert.equal(post.declaredBytes, 0);
  assert.equal(post.bytes, 0);
  assert.equal(post.sessionCookieSent, true);
  assert.equal(post.refererSent, true);
  assert.equal(post.xhrHeaderSent, true);
  assert.ok(
    events.some(
      (event) => event.event === "portal_ip_retry" && event.ipFallback,
    ),
  );
  assert.ok(
    events.some(
      (event) =>
        event.event === "imc_form" && event.hasCsrf && event.captchaRequired,
    ),
  );
  assert.ok(
    emptyAttempt.some(
      (event) => event.event === "http_result" && event.setCookies === 1,
    ),
  );
  assert.ok(
    emptyAttempt.some(
      (event) =>
        event.event === "portal_target" &&
        event.targetKind === "form" &&
        event.endpoint.pathId === post.endpoint.pathId &&
        event.sameOrigin,
    ),
  );
  assert.ok(
    emptyAttempt.some(
      (event) =>
        event.event === "portal_target" && event.targetKind === "inline-script",
    ),
  );
  const submit = emptyAttempt.find((event) => event.event === "imc_submit");
  assert.equal(submit.endpoint.pathId, post.endpoint.pathId);
  assert.ok(submit.endpoint.loginAction);
  assert.ok(
    emptyAttempt.some(
      (event) =>
        event.targetKind === "inline-script" && event.endpoint.loginAction,
    ),
  );
  assert.ok(submit.fieldNames.includes("userpwd"));
  assert.ok(
    !submit.populatedFields.includes("userpwd") &&
      !submit.populatedFields.includes("userip"),
  );

  const rotatedDir = path.join(scratch, "rotation");
  fs.mkdirSync(rotatedDir);
  for (const outcome of ["offline", "unknown", "portal", "free", "accepted"]) {
    const reopened = createDiagnostics(rotatedDir, { maxBytes: 110 });
    reopened.event("probe_result", { outcome });
  }
  const rotated = path.join(rotatedDir, "diagnostics.jsonl");
  assert.deepEqual(
    [".3", ".2", ".1", ""].map(
      (suffix) => JSON.parse(fs.readFileSync(rotated + suffix, "utf8")).outcome,
    ),
    ["unknown", "portal", "free", "accepted"],
  );
  assert.equal(fs.existsSync(rotated + ".4"), false);
  console.log(
    "PASS Panabit and H3C login, nested portal and heartbeat paths, response variants, unknown portal detection, error reporting and retry policy, encrypted account storage and device actions.",
  );
  console.log(
    "PASS persistent redacted diagnostics, correlated HTTP results and bounded rotation across restarts.",
  );
} finally {
  server.closeAllConnections?.();
  portalServer.closeAllConnections?.();
  await Promise.all([
    new Promise((resolve) => server.close(resolve)),
    new Promise((resolve) => portalServer.close(resolve)),
  ]);
}
