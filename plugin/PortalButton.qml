import QtQuick 2.12

Rectangle {
    id: button
    property string text: ""
    property bool primary: false
    property bool selected: false
    signal clicked()
    width: 116
    height: 40
    radius: 8
    opacity: enabled ? 1 : 0.45
    color: hit.pressed ? "#41434D" : (primary || selected ? "#2D73DC" : "#2D2E33")
    Text {
        anchors.centerIn: parent
        text: button.text
        font.family: fontManager.fontFamily
        font.pixelSize: 21
        color: "#FFFFFF"
    }
    MouseArea { id: hit; anchors.fill: parent; onClicked: button.clicked() }
}
