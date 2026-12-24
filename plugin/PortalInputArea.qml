// SPDX-License-Identifier: GPL-3.0-only
// Adapted from Haikure/PenMods YDP03X.
import QtQuick 2.12

import "qrc:/qml/i18n"
import "qrc:/qml/common"

Item {
    id: id_title_area_root
    anchors.left: parent.left
    anchors.right: parent.right
    height: Math.max(110, editor.contentHeight + 20)

    property bool secret: false
    property string codeImage: ""
    property bool allowEmpty: false
    readonly property var editor: secret ? id_password_input : id_input_core
    readonly property bool acceptabled: allowEmpty || (editor.length > 0 && (!codeImage || challengeImage.status === Image.Ready))
    readonly property string text: editor.text
    property alias placeHolderText: id_placeholder_text.text

    signal backed()
    signal accepted()
    signal textEdited()

    function delChar() {
        editor.remove(Math.max(0, editor.cursorPosition - 1),
                      editor.cursorPosition)
        if (!editor.activeFocus) {
            editor.forceActiveFocus()
        }
    }

    function delToStart() {
        if (editor.cursorPosition > 0) {
            editor.remove(editor.cursorPosition, 0)
        }
    }

    function enterSpacing() {
        editor.insert(editor.cursorPosition, " ")
        if (!editor.activeFocus) {
            editor.forceActiveFocus()
        }
    }

    function enterChar(text) {
        editor.insert(editor.cursorPosition, text)
        if (!editor.activeFocus) {
            editor.forceActiveFocus()
        }
    }

    function clear() {
        editor.clear()
    }

    function setInitialText(newText) {
        editor.text = newText
        editor.cursorPosition = newText.length
        if (!editor.activeFocus) {
            editor.forceActiveFocus()
        }
    }

    function appendScanText(content) {
        if (content.length === 0) {
            return
        }
        editor.insert(editor.text.length, content)
        editor.cursorPosition = editor.text.length
        if (!editor.activeFocus) {
            editor.forceActiveFocus()
        }
    }

    Image {
        id: challengeImage
        anchors.right: id_buttons_column.left
        anchors.rightMargin: 18
        anchors.verticalCenter: parent.verticalCenter
        width: 208; height: 78
        visible: !!codeImage
        source: codeImage
        sourceSize: Qt.size(416, 156)
        cache: false
        fillMode: Image.PreserveAspectFit
        Text {
            visible: challengeImage.status === Image.Error
            anchors.centerIn: parent
            text: "验证码加载失败"
            font.pixelSize: 18; color: "#FFFFFF"
        }
    }

    TextEdit {
        id: id_input_core
        visible: !id_title_area_root.secret
        textFormat: TextEdit.PlainText
        anchors.left: parent.left
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        anchors.right: id_buttons_column.left
        anchors.rightMargin: challengeImage.visible ? challengeImage.width + 32 : 8
        font.family: fontManager.fontFamily
        font.pixelSize: 26
        color: YColors.white
        cursorDelegate: id_cursor_delegate
        wrapMode: TextEdit.WrapAnywhere
        selectByMouse: false
        onTextChanged: {
            id_title_area_root.textEdited()
        }

        YTextBase {
            id: id_placeholder_text
            anchors.fill: parent
            verticalAlignment: YText.AlignTop
            opacity: !id_input_core.length && !id_input_core.inputMethodComposing ? 1 : 0
            color: YColors.grayText
            font: id_input_core.font
            wrapMode: YText.Wrap
            text: YBaseTranslateText.inputTip
            Behavior on opacity { NumberAnimation { duration: 120 } }
        }
    }

    TextInput {
        id: id_password_input
        visible: id_title_area_root.secret
        anchors.left: parent.left
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        anchors.right: id_buttons_column.left
        anchors.rightMargin: 8
        font: id_input_core.font
        color: YColors.white
        cursorDelegate: id_cursor_delegate
        echoMode: TextInput.Password
        inputMethodHints: Qt.ImhHiddenText | Qt.ImhNoPredictiveText
        selectByMouse: false
        onTextChanged: id_title_area_root.textEdited()

        YTextBase {
            anchors.fill: parent
            verticalAlignment: YText.AlignTop
            opacity: !id_password_input.length && !id_password_input.inputMethodComposing ? 1 : 0
            color: YColors.grayText
            font: id_input_core.font
            wrapMode: YText.Wrap
            text: id_placeholder_text.text
            Behavior on opacity { NumberAnimation { duration: 120 } }
        }
    }

    Column {
        id: id_buttons_column
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        anchors.right: parent.right
        width: 56
        spacing: 4

        YIconButton {
            id: id_back_button_bg
            width: 44
            height: 44
            anchors.horizontalCenter: parent.horizontalCenter
            radius: 22
            icon: "ic_back"
            iconSourceSize: Qt.size(32, 32)

            YBackButtonBase {
                anchors.fill: parent
                anchors.margins: -14
                onTriggered: {
                    backed()
                }
            }
        }

        Item {
            width: 44
            height: 44
            anchors.horizontalCenter: parent.horizontalCenter

            YIconButton {
                id: id_accepted_button_background
                anchors.fill: parent
                radius: 22
                color: YColors.grayNormal
                enabled: id_title_area_root.acceptabled
                imageName: "input/ic_selected"
                sourceSize: Qt.size(32, 32)
                onClicked: {
                    accepted()
                }
            }
        }
    }

    Connections {
        target: keyBoard
        ignoreUnknownSignals: true
        function onScanFinished(content) {
            if (id_title_area_root.visible) id_title_area_root.appendScanText(content)
        }
    }

    Component {
        id: id_cursor_delegate
        YCursorDelegateItem {
            implicitHeight: 30
            color: YColors.red
            running: !id_title_area_root.editor.readOnly && id_title_area_root.editor.activeFocus
        }
    }
}

