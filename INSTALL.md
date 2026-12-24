# 安装指南

## 安装前

- 词典笔须预装 PenMods，并提供 `wpa_cli` 和 `sha256sum`。
- 电脑须安装 Android SDK Platform-Tools。连接词典笔后，运行 `adb devices` 确认连接。若设备要求 Shell 认证，运行 `adb shell auth`。
- 设备已有兼容的 Node.js 16 或更高版本时，使用通用安装包。YDP038 可使用离线安装包，内置已结束维护的 ARM64 Node.js 16.20.2。其他机型可自行提供与设备架构和 libc 兼容的 Linux Node.js 可执行文件。

## Windows

解压安装包，在解压目录打开 PowerShell，执行以下命令。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\penmods-wifi-login.ps1 -Mode Check
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\penmods-wifi-login.ps1 -Mode Install
```

若 `adb` 未加入 `PATH`，使用 `-AdbPath` 指定 `adb.exe` 的路径。连接多台设备时，使用 `-Serial` 指定词典笔的序列号。

使用 YDP038 离线安装包时，安装脚本会在设备缺少兼容 Node.js 时安装包内版本。使用自备 Node.js 时，在安装命令中添加 `-NodeBinary 'C:\path\to\node'`，并填写该文件在电脑上的实际路径。

## macOS 和 Linux

在解压目录运行以下命令。连接多台设备时，在每条命令的 `adb` 后添加 `-s` 和设备序列号。

```sh
adb push penmods-wifi-login.tar.gz /userdisk/penmods-wifi-login.tar.gz
adb push install-penmods-wifi-login.sh /userdisk/install-penmods-wifi-login.sh
adb shell sh /userdisk/install-penmods-wifi-login.sh install
```

设备需要另装 Node.js 时，先执行上述两条 `adb push`，再执行以下命令。使用自备 Node.js 时，将 `./node-runtime` 替换为该文件在电脑上的路径。

```sh
node_file=./node-runtime
node_hash=$(shasum -a 256 "$node_file" | cut -d ' ' -f 1)
adb push "$node_file" /userdisk/penmods-wifi-login-node
adb shell sh /userdisk/install-penmods-wifi-login.sh install "$node_hash"
```

出现 `WIFI_PLUGIN_INSTALLED` 后重启词典笔。在「PenMods → 插件管理 → WiFi 认证」中选择目标 WiFi，点击「重新检测」。核对认证门户后，输入账号、密码及所需的验证码。

## 状态、日志和回退

Windows 使用 `-Mode Status` 查询状态、`-Mode Logs` 读取日志、`-Mode Disable` 停用插件、`-Mode Rollback` 回退。macOS 和 Linux 可运行 `adb shell sh /userdisk/install-penmods-wifi-login.sh status`，或将 `status` 替换为 `logs`、`disable` 或 `rollback`。停用或回退后，重启词典笔以更新插件列表。

升级时自动备份旧版插件。首次安装后执行回退会从活动目录移除插件。凭据和脱敏日志存放在 `/userdata/PenModsWiFi`。
