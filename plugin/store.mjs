// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export class AccountStore {
  constructor(directory) {
    this.directory = directory;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.chmodSync(directory, 0o700);
    this.file = path.join(directory, "accounts.json");
    const keyFile = path.join(directory, "key");
    try {
      fs.writeFileSync(keyFile, crypto.randomBytes(32), {
        flag: "wx",
        mode: 0o600,
      });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    this.key = fs.readFileSync(keyFile);
    if (this.key.length !== 32)
      throw new Error("Local credential key is invalid");
    try {
      this.accounts = JSON.parse(fs.readFileSync(this.file, "utf8")).accounts;
    } catch (error) {
      if (error.code !== "ENOENT")
        throw new Error("Saved account file is unreadable");
      this.accounts = {};
    }
    if (
      !this.accounts ||
      typeof this.accounts !== "object" ||
      Array.isArray(this.accounts)
    )
      throw new Error("Saved account file is invalid");
  }

  slot(ssid) {
    return this.accounts[Buffer.from(ssid).toString("hex")] || null;
  }

  summary(ssid) {
    const slot = this.slot(ssid);
    return slot
      ? {
        username: slot.username,
        remember: true,
        hasPassword: !!slot.password,
        adapter: slot.adapter,
        portalUrl: slot.portalUrl,
      }
      : {
        username: "",
        remember: false,
        hasPassword: false,
        adapter: "",
        portalUrl: "",
      };
  }

  password(ssid) {
    const slot = this.slot(ssid);
    if (!slot?.password) return "";
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      this.key,
      Buffer.from(slot.iv, "hex"),
    );
    decipher.setAAD(Buffer.from(ssid));
    decipher.setAuthTag(Buffer.from(slot.tag, "hex"));
    return Buffer.concat([
      decipher.update(Buffer.from(slot.password, "hex")),
      decipher.final(),
    ]).toString("utf8");
  }

  save(ssid, account) {
    if (!ssid) throw new Error("无法获取 WiFi 名称。账号保存失败。");
    const key = Buffer.from(ssid).toString("hex");
    const next = { ...this.accounts };
    if (!account.remember) delete next[key];
    else {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", this.key, iv);
      cipher.setAAD(Buffer.from(ssid));
      const encrypted = Buffer.concat([
        cipher.update(account.password, "utf8"),
        cipher.final(),
      ]);
      next[key] = {
        username: account.username,
        adapter: account.adapter,
        portalUrl: account.portalUrl,
        iv: iv.toString("hex"),
        password: encrypted.toString("hex"),
        tag: cipher.getAuthTag().toString("hex"),
      };
    }
    const text = JSON.stringify({ version: 1, accounts: next });
    const staging = this.file + ".tmp";
    fs.writeFileSync(staging, text, { mode: 0o600 });
    fs.renameSync(staging, this.file);
    this.accounts = next;
  }

  forget(ssid) {
    this.save(ssid, { remember: false });
  }
}
