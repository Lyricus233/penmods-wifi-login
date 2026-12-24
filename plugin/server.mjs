// SPDX-License-Identifier: GPL-3.0-only
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { AccountStore } from "./store.mjs";
import { PortalService } from "./service.mjs";
import {
  createDiagnostics,
  networkErrorKind,
  recordDiagnostic,
} from "./diagnostics.mjs";

export function createPortalServer(service, token, diagnostics) {
  function reply(response, status, value) {
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(JSON.stringify(value));
  }
  const allowed = new Set([
    "/check",
    "/prepare",
    "/login",
    "/devices",
    "/disconnect",
    "/forget",
  ]);
  const expected = Buffer.from(token);
  async function handleOperation(req, res) {
    const started = Date.now();
    recordDiagnostic("operation_started");
    let claimed = false;
    try {
      if (req.method === "GET" && req.url === "/status") {
        reply(res, 200, await service.status());
        return;
      }
      if (req.method !== "POST" || !allowed.has(req.url)) {
        reply(res, 404, { error: "不支持此操作。" });
        return;
      }
      if (service.busy) {
        reply(res, 409, { error: "认证操作正在进行。" });
        return;
      }
      service.busy = true;
      claimed = true;
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 16384) throw new Error("请求内容超出长度限制。");
        chunks.push(chunk);
      }
      const options = JSON.parse(
        Buffer.concat(chunks).toString("utf8") || "{}",
      );
      let result;
      if (req.url === "/forget") {
        const network = await service.assertNetwork(options.networkKey);
        service.store.forget(network.ssid);
        result = await service.status();
      } else {
        const method = req.url.slice(1);
        result = await service[method](options);
      }
      reply(res, 200, result);
    } catch (error) {
      reply(res, 400, {
        error: String(error.message || "操作失败").slice(0, 220),
      });
    } finally {
      if (claimed) service.busy = false;
      recordDiagnostic("operation_finished", {
        status: res.statusCode,
        durationMs: Date.now() - started,
        outcome:
          res.statusCode === 409
            ? "busy"
            : res.statusCode >= 400
              ? "error"
              : "ok",
      });
    }
  }
  return http.createServer((req, res) => {
    const supplied = Buffer.from(
      String(req.headers.authorization || "").replace(/^Bearer /, ""),
    );
    if (
      supplied.length !== expected.length ||
      !crypto.timingSafeEqual(supplied, expected)
    ) {
      reply(res, 403, { error: "插件会话已失效。请重新打开插件。" });
      return;
    }
    if (diagnostics)
      return diagnostics.run(req.url.slice(1), () => handleOperation(req, res));
    return handleOperation(req, res);
  });
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  const data = process.env.PENMODS_WIFI_DATA || "/userdata/PenModsWiFi";
  const store = new AccountStore(data);
  const diagnostics = createDiagnostics(data);
  const { version } = JSON.parse(
    fs.readFileSync(new URL("./metadata.json", import.meta.url), "utf8"),
  );
  const token = crypto.randomBytes(32).toString("hex");
  const service = new PortalService(store);
  const server = createPortalServer(service, token, diagnostics);
  server.requestTimeout = 90000;
  server.headersTimeout = 10000;
  const heartbeat = setInterval(
    () => diagnostics.run("heartbeat", () => service.heartbeat()),
    3000,
  );
  server.on("error", (error) => {
    diagnostics.event("service_error", {
      networkError: networkErrorKind(error),
    });
    clearInterval(heartbeat);
    process.exitCode = 1;
  });
  server.listen(18942, "127.0.0.1", () => {
    fs.writeFileSync(path.join(data, "token"), token, { mode: 0o600 });
    fs.writeFileSync(path.join(data, "service.pid"), String(process.pid), {
      mode: 0o600,
    });
    diagnostics.event("service_started", { version });
  });
  const close = () => {
    clearInterval(heartbeat);
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", close);
  process.on("SIGINT", close);
}
