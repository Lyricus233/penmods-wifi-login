# PenMods WiFi Login

有道词典笔的 PenMods 插件，支持 Panabit 和 H3C iMC 网页认证。安装后可从「PenMods → 插件管理 → WiFi 认证」打开。

## Features (1.1.1)

- 自动识别认证门户，支持账号密码登录及部分 H3C 图片验证码。
- 处理 H3C 门户空白页。登录接口返回空响应时复查联网状态。
- 按 WiFi 加密保存凭据，支持 Panabit 设备管理和脱敏诊断日志。

## Installation

词典笔须预装 PenMods。安装包通过 ADB 安装，可复用设备上的 Node.js 16 或更高版本。YDP038 可使用内置 Node.js 的离线安装包。[安装指南](INSTALL.md)

已在 YDP038（固件 2.7.3）验证安装和服务启动。

## Build and Test

测试需要 Node.js 22 或更高版本，构建需要 Python 3.9 或更高版本。源码包和安装包输出至 `dist/`。构建 YDP038 离线安装包时，通过 `--node-archive` 指定官方 Node.js ARM64 压缩包。[运行时下载](https://nodejs.org/dist/v16.20.2/node-v16.20.2-linux-arm64.tar.gz)

```sh
node tests/wifi-login.mjs
python scripts/build.py
```

## License

本项目移植自 xiroic-x/wifi-login 1.1.5，采用 GPL-3.0-only 许可。上游认证适配器保留 MIT 许可。[上游源码](https://github.com/xiroic-x/wifi-login/tree/6a5b2ad009c70b710cd726d9f5a05eb051783b0d) · [第三方说明](NOTICE.md) · [许可证](LICENSE)
