"""Build the published source and install ZIPs using the Python standard library."""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile
import zipfile


ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / 'dist'
PLUGIN_ID = 'penmods-wifi-login'
YDP038_NODE_RELEASE = 'node-v16.20.2-linux-arm64'
YDP038_NODE_ARCHIVE_SHA256 = 'b6945fcc9ad220386bb814bfae7137189fd17297f2959a744105e1bee006035a'
PLUGIN_FILES = (
    'Main.qml', 'PortalButton.qml', 'PortalField.qml', 'PortalInputArea.qml',
    'PortalKeyboard.qml', 'README.txt', 'control.sh', 'diagnostics.mjs',
    'metadata.json', 'package.json', 'server.mjs', 'service.mjs', 'store.mjs',
    'upstream.json', 'services/aes.js', 'services/detect.js', 'services/logger.js',
    'services/net.js', 'services/portal-html.js', 'services/portal-adapters/LICENSE',
    'services/portal-adapters/adapter-api.js', 'services/portal-adapters/h3c-imc.js',
    'services/portal-adapters/panabit.js', 'services/portal-adapters/registry.js',
)
PROJECT_FILES = (
    '.gitattributes', '.gitignore', 'README.md', 'INSTALL.md', 'LICENSE', 'NOTICE.md',
    'scripts/build.py', 'scripts/install-penmods-wifi-login.sh',
    'scripts/penmods-wifi-login.ps1', 'tests/wifi-login.mjs',
)


def read_text_file(name):
    """Keep payloads and shell line endings stable across platforms."""
    return (ROOT / name).read_text(encoding='utf-8').encode('utf-8')


def checksum(data):
    return hashlib.sha256(data).hexdigest()


def write_plugin_archive(destination, payload):
    with destination.open('wb') as output:
        with gzip.GzipFile(filename='', mode='wb', mtime=0, fileobj=output) as compressed:
            with tarfile.open(fileobj=compressed, mode='w', format=tarfile.USTAR_FORMAT) as archive:
                for name, data in sorted(payload.items()):
                    entry = tarfile.TarInfo(f'{PLUGIN_ID}/{name}')
                    entry.size = len(data)
                    entry.mode = 0o755 if name == 'control.sh' else 0o644
                    archive.addfile(entry, io.BytesIO(data))
    with tarfile.open(destination, 'r:gz') as archive:
        expected = {f'{PLUGIN_ID}/{name}': data for name, data in payload.items()}
        actual = {entry.name: archive.extractfile(entry).read() for entry in archive if entry.isfile()}
    if expected != actual:
        raise RuntimeError('The plugin archive failed integrity checks.')


def write_zip(destination, folder, files):
    with zipfile.ZipFile(destination, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for name, data in sorted(files.items()):
            entry = zipfile.ZipInfo(f'{folder}/{name}')
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data)
    with zipfile.ZipFile(destination) as archive:
        if archive.testzip() is not None:
            raise RuntimeError(f'{destination.name} failed integrity checks.')


def release_manifest(files):
    return ''.join(
        f'{checksum(data)}  {name}\n' for name, data in sorted(files.items())
    ).encode('ascii')


def offline_runtime(archive_path):
    if checksum(archive_path.read_bytes()) != YDP038_NODE_ARCHIVE_SHA256:
        raise ValueError(f'Expected the official {YDP038_NODE_RELEASE}.tar.gz archive.')
    with tarfile.open(archive_path, 'r:gz') as archive:
        return {
            'node-runtime': archive.extractfile(f'{YDP038_NODE_RELEASE}/bin/node').read(),
            'LICENSE-node': archive.extractfile(f'{YDP038_NODE_RELEASE}/LICENSE').read(),
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node-archive', type=Path, help=f'Build the YDP038 offline ZIP from {YDP038_NODE_RELEASE}.tar.gz')
    args = parser.parse_args()
    bundled_runtime = offline_runtime(args.node_archive) if args.node_archive else None

    project = {name: read_text_file(name) for name in PROJECT_FILES}
    plugin = {name: read_text_file(f'plugin/{name}') for name in PLUGIN_FILES}
    metadata = json.loads(plugin['metadata.json'])
    version = metadata['version']
    if metadata['id'] != PLUGIN_ID or not re.fullmatch(r'\d+\.\d+\.\d+', version):
        raise ValueError('Invalid plugin ID or version.')
    if json.loads(plugin['package.json'])['version'] != version:
        raise ValueError('Plugin metadata and package versions must match.')
    release_name = f'{PLUGIN_ID}-v{version}'
    DIST.mkdir(exist_ok=True)

    payload = {**plugin, 'LICENSE': project['LICENSE'], 'NOTICE.md': project['NOTICE.md']}
    payload['SHA256SUMS'] = ''.join(
        f'{checksum(data)}  {name}\n' for name, data in sorted(payload.items())
    ).encode('ascii')
    tar_path = DIST / f'{PLUGIN_ID}.tar.gz'
    write_plugin_archive(tar_path, payload)
    tar_bytes = tar_path.read_bytes()

    installer = 'install-penmods-wifi-login.sh'
    windows = 'penmods-wifi-login.ps1'
    template = project[f'scripts/{installer}']
    if template.count(b'@PACKAGE_SHA256@') != 1:
        raise ValueError('Missing or duplicate installer checksum placeholder.')
    install_files = {
        installer: template.replace(b'@PACKAGE_SHA256@', checksum(tar_bytes).encode('ascii')),
        windows: project[f'scripts/{windows}'],
        tar_path.name: tar_bytes,
        **{name: project[name] for name in ('INSTALL.md', 'LICENSE', 'NOTICE.md')},
    }
    install_files['SHA256SUMS'] = release_manifest(install_files)
    for name, data in install_files.items():
        (DIST / name).write_bytes(data)
    write_zip(DIST / f'{release_name}-install.zip', f'{release_name}-install', install_files)
    if bundled_runtime:
        offline_name = f'{release_name}-ydp038-offline-install'
        offline_files = {**install_files, **bundled_runtime}
        del offline_files['SHA256SUMS']
        offline_files['SHA256SUMS'] = release_manifest(offline_files)
        write_zip(DIST / f'{offline_name}.zip', offline_name, offline_files)
    source_files = {**project, **{f'plugin/{name}': data for name, data in plugin.items()}}
    write_zip(DIST / f'{release_name}-source.zip', release_name, source_files)
    print(f'Built and verified {release_name} in {DIST}')


if __name__ == '__main__':
    main()
