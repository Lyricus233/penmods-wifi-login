#!/bin/sh
set -eu
folder=/userdisk/PenMods/plugins
dest=$folder/penmods-wifi-login
upload=/userdisk/penmods-wifi-login.tar.gz
backup_record=/userdisk/PenMods/wifi-login-last-backup
runtime=/userdisk/PenMods/wifi-login-runtime
runtime_upload=/userdisk/penmods-wifi-login-node
expected=@PACKAGE_SHA256@

case ${1:-check} in
    logs)
        found=false
        for log in /userdata/PenModsWiFi/diagnostics.jsonl.3 /userdata/PenModsWiFi/diagnostics.jsonl.2 \
            /userdata/PenModsWiFi/diagnostics.jsonl.1 /userdata/PenModsWiFi/diagnostics.jsonl; do
            if [ -f "$log" ]; then
                cat "$log"
                found=true
            fi
        done
        if [ "$found" = false ]; then echo WIFI_DIAGNOSTICS_EMPTY; fi
        exit 0
        ;;
    check|status)
        uname -m
        command -v wpa_cli
        if [ -f "$dest/metadata.json" ]; then
            if [ -f "$dest/.disabled" ]; then echo WIFI_PLUGIN_DISABLED; else echo WIFI_PLUGIN_INSTALLED; fi
            sh "$dest/control.sh" status
            if node=$(sh "$dest/control.sh" node-path 2>/dev/null); then
                "$node" --version
            elif [ "$?" -eq 1 ]; then
                echo WIFI_NODE_UNAVAILABLE
            fi
        else echo WIFI_PLUGIN_NOT_INSTALLED
        fi
        exit 0
        ;;
    rollback)
        [ -f "$dest/metadata.json" ] || { echo 'The WiFi authentication plugin is not installed.' >&2; exit 1; }
        backup=none
        if [ -f "$backup_record" ]; then
            backup=$(cat "$backup_record")
            case "$backup" in
                /userdisk/PenMods/wifi-login-backup.*)
                    [ -d "$backup" ] && [ ! -L "$backup" ] || { echo 'Backup directory is unavailable.' >&2; exit 1; }
                    ;;
                none) ;;
                *) echo 'Backup record has an invalid path.' >&2; exit 1 ;;
            esac
        fi
        sh "$dest/control.sh" stop
        removed=/userdisk/PenMods/wifi-login-removed-$(date +%Y%m%d-%H%M%S)-$$
        mv "$dest" "$removed"
        if [ "$backup" != none ]; then mv "$backup" "$dest"; fi
        echo WIFI_PLUGIN_ROLLED_BACK
        exit 0
        ;;
    disable)
        [ -d "$dest" ] || exit 1
        sh "$dest/control.sh" stop
        touch "$dest/.disabled"
        echo WIFI_PLUGIN_DISABLED
        exit 0
        ;;
    install) ;;
    *) exit 2 ;;
esac

[ -d /userdisk/PenMods ] || { echo 'PenMods must be installed first.' >&2; exit 1; }
command -v wpa_cli >/dev/null
[ ! -L "$dest" ] || { echo 'Plugin path must be a regular directory.' >&2; exit 1; }
digest=$(sha256sum "$upload")
[ "${digest%% *}" = "$expected" ] || { echo 'Plugin archive checksum verification failed.' >&2; exit 1; }
mkdir -p "$folder"
stage=$(mktemp -d "$folder/.wifi-install.XXXXXX")
trap 'rm -rf "$stage"' 0
tar -xzf "$upload" -C "$stage"
candidate=$stage/penmods-wifi-login
(cd "$candidate" && sha256sum -c SHA256SUMS >/dev/null)

install_runtime=false
if ! node=$(sh "$candidate/control.sh" node-path 2>/dev/null); then
    runtime_hash=${2:-}
    case "$runtime_hash" in
        '') sh "$candidate/control.sh" node-path; exit 1 ;;
        *[!0-9a-f]*) echo 'Invalid Node.js checksum.' >&2; exit 1 ;;
    esac
    [ "${#runtime_hash}" -eq 64 ] || { echo 'Invalid Node.js checksum.' >&2; exit 1; }
    [ -f "$runtime_upload" ] && [ ! -L "$runtime_upload" ] ||
        { echo 'The uploaded Node.js executable is missing.' >&2; exit 1; }
    printf '%s  %s\n' "$runtime_hash" "$runtime_upload" | sha256sum -c - >/dev/null ||
        { echo 'Node.js checksum verification failed.' >&2; exit 1; }
    chmod 755 "$runtime_upload"
    sh "$candidate/control.sh" node-version "$runtime_upload" >/dev/null ||
        { echo 'Node.js is incompatible with this device. Verify the executable architecture and libc requirements.' >&2; exit 1; }
    node=$runtime_upload
    install_runtime=true
fi

"$node" --check "$candidate/server.mjs"
"$node" --check "$candidate/service.mjs"
"$node" "$candidate/service.mjs"
if [ "$install_runtime" = true ]; then
    [ ! -L "$runtime" ] || { echo 'Runtime path must be a regular directory.' >&2; exit 1; }
    mkdir -p "$runtime"
    [ ! -d "$runtime/node" ] || { echo 'Runtime executable path must not be a directory.' >&2; exit 1; }
    mv -f "$runtime_upload" "$runtime/node"
    echo WIFI_NODE_INSTALLED
elif [ -n "${2:-}" ]; then
    rm -f "$runtime_upload"
fi
chmod 755 "$candidate/control.sh"
if [ -d "$dest" ]; then
    baseline=
    if cmp -s "$candidate/metadata.json" "$dest/metadata.json" && [ -f "$backup_record" ]; then
        baseline=$(cat "$backup_record")
    fi
    sh "$dest/control.sh" stop
    backup=$(mktemp -d /userdisk/PenMods/wifi-login-backup.XXXXXX)
    rmdir "$backup"
    mv "$dest" "$backup"
else
    backup=none
    baseline=
fi
if ! mv "$candidate" "$dest"; then
    if [ -d "$backup" ] && [ ! -e "$dest" ]; then mv "$backup" "$dest"; fi
    exit 1
fi
printf '%s\n' "${baseline:-$backup}" > "$backup_record.tmp"
mv -f "$backup_record.tmp" "$backup_record"
echo WIFI_PLUGIN_INSTALLED
echo 'Restart the device. Open WiFi Authentication in the PenMods plugin manager.'
