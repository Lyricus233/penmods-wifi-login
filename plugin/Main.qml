// SPDX-License-Identifier: GPL-3.0-only
import QtQuick 2.12

Item {
    id: root
    anchors.fill: parent
    property string pluginName: "WiFi 认证"
    property string serviceToken: ""
    property string networkKey: ""
    property string ssid: ""
    property string username: ""
    property string password: ""
    property bool hasSavedPassword: false
    property bool remember: false
    property string portalUrl: ""
    property string adapter: "auto"
    property string message: "正在启动认证服务…"
    property bool busy: false
    property bool devicesSupported: false
    property bool online: false
    property string view: "login"
    property var deviceList: []
    property var activeRequest: null
    property var acceptInput: null
    property var confirmAction: null
    property string confirmation: ""
    property bool alive: true
    signal closed()

    function show() { visible = true; }

    function rpc(route, data, callback) {
        if (busy || !serviceToken) return;
        busy = true;
        var request = new XMLHttpRequest();
        activeRequest = request;
        request.open(data === null ? "GET" : "POST", "http://127.0.0.1:18942" + route);
        request.setRequestHeader("Authorization", "Bearer " + serviceToken);
        request.setRequestHeader("Content-Type", "application/json");
        request.onreadystatechange = function() {
            if (!alive || request.readyState !== XMLHttpRequest.DONE || activeRequest !== request) return;
            activeRequest = null;
            requestTimeout.stop();
            busy = false;
            try {
                var result = JSON.parse(request.responseText);
                if (request.status !== 200 || result.error) {
                    message = result.error || "认证服务响应异常";
                    return;
                }
                callback(result);
            } catch (error) { message = "认证服务响应无效。请重新打开插件。"; }
        };
        requestTimeout.start();
        request.send(data === null ? "" : JSON.stringify(data));
    }

    function applyStatus(result, loadAccount) {
        var network = result.network || {};
        var changed = networkKey !== (network.key || "");
        networkKey = network.key || "";
        ssid = network.ssid || "未连接 WiFi";
        devicesSupported = !!result.devicesSupported;
        online = result.status === "free";
        if (changed || loadAccount) {
            var account = result.account || {};
            username = account.username || "";
            password = "";
            hasSavedPassword = !!account.hasPassword;
            remember = !!account.remember;
            portalUrl = account.portalUrl || "";
            adapter = account.adapter || "auto";
        }
        if (result.portalUrl) portalUrl = result.portalUrl;
        if (result.adapter) adapter = result.adapter;
        else if (result.status === "unsupported") adapter = "auto";
        message = result.message || "";
    }

    function checkNetwork() {
        online = false;
        message = "正在检测当前 WiFi…";
        rpc("/check", {}, function(result) { applyStatus(result, false); });
    }

    function startService() {
        if (typeof shell === "undefined" || !shell || typeof shell.execAsync !== "function") {
            message = "当前 PenMods 版本缺少异步命令接口。";
            return;
        }
        var previousTimeout = shell.timeout;
        try {
            shell.timeout = 6000;
            shell.execAsync("sh /userdisk/PenMods/plugins/penmods-wifi-login/control.sh start", function(result) {
                if (!alive) return;
                if (result.exitCode !== 0) { message = "认证服务启动失败。请在电脑端运行 Status 命令。"; return; }
                serviceToken = shell.exec("cat /userdata/PenModsWiFi/token").trim();
                rpc("/status", null, function(status) {
                    applyStatus(status, true);
                    if (networkKey) checkNetwork();
                });
            });
        } finally { shell.timeout = previousTimeout; }
    }

    function openWifi() {
        subpage.setSource("qrc:/qml/settingpages/YSettingWifi.qml", { "destroyOnBack": false });
    }

    function editField(label, value, secret, accepted, codeImage) {
        acceptInput = accepted;
        subpage.setSource(Qt.resolvedUrl("PortalKeyboard.qml"), {
            "initialText": value, "placeHolderText": label, "secret": secret,
            "allowEmpty": !codeImage, "codeImage": codeImage || "",
            "closeOnAccept": false, "destroyOnBack": false
        });
    }

    function closeSubpage() {
        acceptInput = null;
        subpage.source = "";
        if (typeof keyBoard !== "undefined") keyBoard.inputPageShowing = false;
    }

    function login(challengeId, verificationCode) {
        if (!networkKey) { message = "请先连接 WiFi。"; return; }
        if (!portalUrl) { message = "请检测或输入认证门户地址。"; return; }
        if (!username || (!password && !hasSavedPassword)) { message = "请填写账号和密码"; return; }
        message = "正在认证并检查网络连通性…";
        rpc("/login", { networkKey: networkKey, portalUrl: portalUrl, adapter: adapter,
            username: username, password: password, useStoredPassword: hasSavedPassword && !password,
            challengeId: challengeId || "", verificationCode: verificationCode || "",
            remember: remember }, function(result) {
            if (result.challenge) {
                portalUrl = result.portalUrl;
                adapter = result.adapter;
                message = "请输入图中的验证码。返回后可重新获取。";
                editField("输入验证码后确认", "", false, function(text) {
                    if (text.trim()) login(result.challenge.id, text.trim());
                }, result.challenge.image);
                return;
            }
            applyStatus(result, true);
        });
    }

    function refreshDevices() {
        rpc("/devices", { networkKey: networkKey }, function(result) {
            deviceList = result.list || [];
            view = "devices";
            message = deviceList.length ? "" : "当前账号无在线设备";
        });
    }

    function disconnect(ip, allDevices) {
        confirmation = allDevices ? "将当前账号的全部设备下线？" : "将设备 " + ip + " 下线？";
        confirmAction = function() {
            rpc("/disconnect", { networkKey: networkKey, ip: ip, all: allDevices }, function(result) {
                message = result.message;
                refreshDevices();
            });
        };
    }

    Rectangle { anchors.fill: parent; color: "#000000" }
    MouseArea { anchors.fill: parent }

    Row {
        x: 14; y: 7; spacing: 10
        PortalButton {
            width: 56; text: "‹"
            onClicked: {
                if (view !== "login") view = "login";
                else root.closed();
            }
        }
        Text {
            width: 190; height: 40
            text: view === "devices" ? "在线设备" : "WiFi 认证"
            verticalAlignment: Text.AlignVCenter
            font.family: fontManager.fontFamily
            font.pixelSize: 27; color: "#FFFFFF"
        }
        PortalButton { width: 126; text: "选择 WiFi"; enabled: !busy; onClicked: openWifi() }
        PortalButton { width: 126; text: "重新检测"; enabled: !busy && !!serviceToken; onClicked: { view = "login"; checkNetwork(); } }
        PortalButton { width: 82; text: "设备"; enabled: !busy && devicesSupported; onClicked: refreshDevices() }
        PortalButton { width: 82; text: "关于"; onClicked: view = view === "about" ? "login" : "about" }
    }
    Text {
        x: 24; y: 57; width: parent.width - 48; height: 26
        text: "WiFi  " + (ssid || "未连接")
        textFormat: Text.PlainText
        color: "#FFFFFF"; font.pixelSize: 21; font.family: fontManager.fontFamily
        elide: Text.ElideMiddle
    }
    Text {
        x: 24; y: 86; width: parent.width - 48; height: 24
        text: message; textFormat: Text.PlainText
        color: online ? "#75DFA2" : "#B8BAC5"; font.pixelSize: 18; font.family: fontManager.fontFamily
        elide: Text.ElideRight
    }

    Item {
        visible: view === "login"
        x: 24; y: 116; width: parent.width - 48; height: parent.height - y
        PortalField {
            width: 356; label: "账号"; value: username; enabled: !busy
            onClicked: editField("认证账号", username, false, function(text) {
                if (username !== text && hasSavedPassword) hasSavedPassword = false;
                username = text;
            })
        }
        PortalField {
            y: 54; width: 356; label: "密码"; value: password || hasSavedPassword ? "••••••••" : ""; enabled: !busy
            onClicked: editField("认证密码", password, true, function(text) { password = text; hasSavedPassword = false; })
        }
        Row {
            y: 107; spacing: 8
            Rectangle {
                width: 26; height: 26; radius: 5; color: remember ? "#2D73DC" : "#2D2E33"
                Text { anchors.centerIn: parent; text: remember ? "✓" : ""; color: "white"; font.pixelSize: 21 }
                MouseArea { anchors.fill: parent; enabled: !busy; onClicked: remember = !remember }
            }
            Text { text: "记住此 WiFi 的账号和密码"; color: "#B8BAC5"; font.pixelSize: 17; font.family: fontManager.fontFamily }
        }
        PortalField {
            x: 381; width: parent.width - x; label: "认证门户地址"; value: portalUrl; enabled: !busy
            onClicked: editField("认证门户地址", portalUrl, false, function(text) { portalUrl = text.trim(); })
        }
        Row {
            x: 381; y: 54; spacing: 7
            PortalButton { width: 116; height: 36; text: "自动识别"; selected: adapter === "auto"; enabled: !busy; onClicked: adapter = "auto" }
            PortalButton { width: 116; height: 36; text: "Panabit"; selected: adapter === "panabit"; enabled: !busy; onClicked: adapter = "panabit" }
            PortalButton { width: 116; height: 36; text: "H3C iMC"; selected: adapter === "h3c-imc"; enabled: !busy; onClicked: adapter = "h3c-imc" }
        }
        Row {
            x: 381; y: 99; spacing: 8
            PortalButton {
                width: 232; height: 36; primary: true
                text: busy ? "正在处理…" : online ? "已联网" : "登录认证网络"
                enabled: !busy && !online && !!serviceToken && !!networkKey
                onClicked: login()
            }
            PortalButton {
                width: 122; height: 36; text: "清除账号"; enabled: !busy && !!networkKey
                onClicked: {
                    confirmation = "清除该 WiFi 保存的账号和密码？";
                    confirmAction = function() { rpc("/forget", { networkKey: networkKey }, function(result) {
                        applyStatus(result, true); message = "已清除该 WiFi 保存的凭据。";
                    }); };
                }
            }
        }
    }

    ListView {
        visible: view === "devices"
        x: 24; y: 116; width: parent.width - 170; height: parent.height - y - 12
        clip: true; spacing: 6; model: deviceList
        delegate: Rectangle {
            width: ListView.view.width; height: 55; radius: 8; color: "#1A1B1F"
            Text { x: 10; y: 5; width: parent.width - 110; text: modelData.name; textFormat: Text.PlainText; color: "white"; font.pixelSize: 20; elide: Text.ElideRight }
            Text { x: 10; y: 30; text: modelData.ip + "   " + modelData.mac; textFormat: Text.PlainText; color: "#909199"; font.pixelSize: 16 }
            PortalButton { anchors.right: parent.right; anchors.rightMargin: 8; anchors.verticalCenter: parent.verticalCenter; width: 82; text: "下线"; enabled: !busy; onClicked: disconnect(modelData.ip, false) }
        }
    }
    Column {
        visible: view === "devices"
        anchors.right: parent.right; anchors.rightMargin: 20; y: 116; spacing: 10
        PortalButton { text: "刷新"; enabled: !busy; onClicked: refreshDevices() }
        PortalButton { text: "全部下线"; enabled: !busy; onClicked: disconnect("", true) }
    }
    Text {
        visible: view === "about"
        x: 24; y: 116; width: parent.width - 48; height: parent.height - y
        text: "WiFi 认证 1.1.1\n支持 Panabit 和 H3C iMC。上游项目为 xiroic-x/wifi-login。\n连接 WiFi 并重新检测，核对门户地址后登录。\n项目采用 GPLv3，适配器采用 MIT 许可。"
        font.family: fontManager.fontFamily; font.pixelSize: 20; color: "#FFFFFF"; wrapMode: Text.Wrap
    }

    Rectangle {
        visible: !!confirmAction; z: 10; anchors.fill: parent; color: "#CC000000"
        MouseArea { anchors.fill: parent }
        Column {
            anchors.centerIn: parent; spacing: 22
            Text { text: confirmation; color: "white"; font.family: fontManager.fontFamily; font.pixelSize: 24 }
            Row {
                spacing: 16
                PortalButton { text: "取消"; onClicked: confirmAction = null }
                PortalButton { text: "确认"; primary: true; onClicked: { var action = confirmAction; confirmAction = null; action(); } }
            }
        }
    }

    Loader {
        id: subpage; z: 20; anchors.fill: parent
        onLoaded: {
            item.backButtonClicked.connect(function() {
                var wasWifi = acceptInput === null;
                closeSubpage();
                if (wasWifi) rpc("/status", null, function(result) { applyStatus(result, false); if (networkKey) checkNetwork(); });
            });
            if (acceptInput) item.inputFinished.connect(function(text) { var accepted = acceptInput; closeSubpage(); accepted(text); });
            item.show();
        }
        onStatusChanged: if (status === Loader.Error) { message = "无法打开 WiFi 设置或输入键盘"; closeSubpage(); }
    }
    Timer {
        id: requestTimeout; interval: 85000
        onTriggered: {
            var request = activeRequest; activeRequest = null;
            if (request) request.abort();
            busy = false; message = "认证超时。请重新检测网络。";
        }
    }
    Component.onCompleted: startService()
    Component.onDestruction: {
        alive = false;
        if (activeRequest) activeRequest.abort();
    }
}
