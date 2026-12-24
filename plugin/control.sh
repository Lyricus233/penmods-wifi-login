#!/bin/sh
set -eu
base=/userdisk/PenMods/plugins/penmods-wifi-login
data=/userdata/PenModsWiFi
runtime=/userdisk/PenMods/wifi-login-runtime
pidfile=$data/service.pid

node_version() {
    [ -x "$1" ] || return 1
    version=$("$1" --version 2>/dev/null) || return 1
    case "$version" in v[0-9]*.*) ;; *) return 1 ;; esac
    major=${version#v}
    major=${major%%.*}
    [ "$major" -ge 16 ] 2>/dev/null || return 1
    printf '%s\n' "$version"
}

node_path() {
    system_node=$(command -v node || true)
    for candidate in "$system_node" /usr/local/bin/node /usr/bin/node /bin/node "$runtime/node"; do
        if node_version "$candidate" >/dev/null; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done
    echo 'A compatible Node.js version 16 or later is required. Use the offline installation package or provide a compatible executable.' >&2
    return 1
}

running() {
    [ -f "$pidfile" ] || return 1
    pid=$(cat "$pidfile")
    case "$pid" in ''|*[!0-9]*) return 1 ;; esac
    [ -r "/proc/$pid/cmdline" ] || return 1
    tr '\000' '\n' < "/proc/$pid/cmdline" | grep -Fx "$base/server.mjs" >/dev/null
}

case ${1:-start} in
    node-path)
        node_path
        ;;
    node-version)
        node_version "${2:-}"
        ;;
    start)
        [ ! -f "$base/.disabled" ] || { echo 'Plugin is disabled.' >&2; exit 1; }
        umask 077
        mkdir -p "$data"
        if ! running; then
            node=$(node_path)
            nohup setsid "$node" "$base/server.mjs" </dev/null >"$data/service.log" 2>&1 &
            sleep 1
        fi
        running || { echo 'Failed to start the local authentication service.' >&2; exit 1; }
        [ -s "$data/token" ] || { echo 'Local service token is missing.' >&2; exit 1; }
        echo WIFI_SERVICE_READY
        ;;
    stop)
        if running; then kill "$pid"; fi
        ;;
    status)
        if running; then echo WIFI_SERVICE_RUNNING; else echo WIFI_SERVICE_STOPPED; fi
        ;;
    *) exit 2 ;;
esac
