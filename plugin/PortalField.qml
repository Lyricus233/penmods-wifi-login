import QtQuick 2.12

Rectangle {
    id: field
    property string label: ""
    property string value: ""
    signal clicked()
    height: 48
    radius: 8
    color: hit.pressed ? "#36373D" : "#1A1B1F"
    Text {
        x: 12; y: 5
        width: parent.width - 24
        text: field.label
        color: "#909199"
        font.family: fontManager.fontFamily
        font.pixelSize: 15
    }
    Text {
        x: 12; y: 23
        width: parent.width - 24
        text: field.value || "输入内容"
        textFormat: Text.PlainText
        color: field.value ? "#FFFFFF" : "#909199"
        font.family: fontManager.fontFamily
        font.pixelSize: 19
        elide: Text.ElideMiddle
    }
    MouseArea { id: hit; anchors.fill: parent; onClicked: field.clicked() }
}
