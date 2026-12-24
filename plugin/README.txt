PenMods WiFi 认证 1.1.1

使用

在「PenMods → 插件管理 → WiFi 认证」打开插件。连接目标 WiFi 后，点击「重新检测」。插件支持 Panabit 和 H3C iMC。也可手动选择认证类型并填写门户地址。

核对门户后输入账号、密码及所需的验证码。支持部分 H3C 静态图片验证码。登录接口返回空响应时，插件会复查联网状态。

运行环境

插件需要 Node.js 16 或更高版本，可复用系统 Node.js，或使用 /userdisk/PenMods/wifi-login-runtime/node。认证服务在打开插件时启动，仅监听 127.0.0.1:18942。

凭据与日志

凭据按 WiFi 分开保存。选中「记住此 WiFi 的账号和密码」后，只有收到门户确认的登录结果才会保存凭据。凭据使用设备本地密钥加密。

诊断日志位于 /userdata/PenModsWiFi/diagnostics.jsonl，最多轮转保留四份，每份约 512 KiB。可通过安装脚本的 Logs 命令导出。日志记录门户跳转、字段名、HTTP 状态和联网结果，并省略凭据、验证码、Cookie 值和查询参数值。

来源与许可

项目移植自 xiroic-x/wifi-login，键盘组件改编自 Haikure/PenMods YDP03X。来源及许可见 NOTICE.md、LICENSE 和 services/portal-adapters/LICENSE。
