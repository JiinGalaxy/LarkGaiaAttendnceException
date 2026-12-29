"""Validate a release build, then optionally prepare both update feeds for a single commit."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from xml.etree import ElementTree
from zipfile import ZipFile

from aeoms_local_update import HEX_TO_ID, version_key
from aeoms_update_package import PUBLISHER_KEY_SHA256, write_verified_release
from package_release import PROJECT, REPOSITORY, extension_files, validate_release_readme
from sign_installers import ASSETS, digest

ROOT = Path(__file__).resolve().parents[1]
RELEASES = f'https://github.com/{REPOSITORY}/releases'
FEEDS = ('version.json', 'update.xml')
FILES = (*ASSETS, 'SHA256SUMS.txt', *FEEDS)
NS = '{http://www.google.com/update2/response}'
APP_ID = PUBLISHER_KEY_SHA256[:32].translate(HEX_TO_ID)


def check_build(root, stage):
    if stage.resolve().name == 'unsigned-test':
        raise ValueError('Local unsigned-test builds cannot be published.')
    for name in FILES:
        path = stage / name
        if not path.is_file() or path.is_symlink():
            raise ValueError(f'Missing or unsafe release file: {name}')
    manifest = json.loads((root / 'manifest.json').read_bytes())
    version = manifest['version']
    version_key(version)
    if json.loads((stage / 'version.json').read_bytes()) != {
            'version': version, 'version_name': manifest['version_name']}:
        raise ValueError('Version feed does not match manifest.json.')
    xml = ElementTree.parse(stage / 'update.xml').getroot()
    codebase = f'{RELEASES}/download/v{version}/{PROJECT}.crx'
    if (xml.tag != NS + 'gupdate' or xml.get('protocol') != '2.0' or len(xml) != 1 or
            xml[0].tag != NS + 'app' or xml[0].get('appid') != APP_ID or len(xml[0]) != 1 or
            xml[0][0].tag != NS + 'updatecheck' or xml[0][0].attrib != {'version': version, 'codebase': codebase}):
        raise ValueError('Unexpected update.xml version, application ID or CRX URL.')
    expected = [f'{digest(stage / name)}  {name}' for name in ASSETS]
    if (stage / 'SHA256SUMS.txt').read_text().splitlines() != expected:
        raise ValueError('Release files do not match SHA256SUMS.txt.')

    validate_release_readme(root, manifest)
    readme = (root / 'README.md').read_text(encoding='utf-8')
    for name in (*ASSETS, 'SHA256SUMS.txt'):
        if not name.endswith('.crx') and f'{RELEASES}/download/v{version}/{name}' not in readme:
            raise ValueError(f'Update the README download link for {name}.')
    with TemporaryDirectory() as temp:
        verified = Path(temp)
        write_verified_release((stage / (PROJECT + '.crx')).read_bytes(), version, verified)
        expected_files = {p.relative_to(root).as_posix(): p.read_bytes() for p in extension_files(root)}
        manifest.pop('update_url', None)
        manifest.pop('key', None)
        expected_files['manifest.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()
        contents = {p.relative_to(verified).as_posix(): p.read_bytes() for p in verified.rglob('*') if p.is_file()}
        if expected_files != contents:
            raise ValueError('The signed extension does not match the source revision.')
        with ZipFile(stage / (PROJECT + '.zip')) as bundle:
            prefix = 'AEOMS/Extension/'
            entries = [name[len(prefix):] for name in bundle.namelist() if name.startswith(prefix)]
            if sorted(entries) != sorted(contents) or any(bundle.read(prefix + k) != v for k, v in contents.items()):
                raise ValueError('The bundled extension differs from the signed CRX.')
    return version


def fetch(*args):
    return subprocess.check_output(['curl', '-fsSL', '--proto', '=https', '--connect-timeout', '12',
                                    '--max-time', '180', '--retry', '2', *args])


def latest_release():
    route = f'repos/{REPOSITORY}/releases/latest'
    # Only gh talks to the authenticated API. Public downloads never carry a token.
    info = (subprocess.check_output(['gh', 'api', route]) if os.environ.get('GH_TOKEN')
            else fetch('https://api.github.com/' + route))
    redirect = fetch('-o', os.devnull, '-w', '%{url_effective}', RELEASES + '/latest')
    return json.loads(info), redirect.decode()


def download(url):
    return fetch(url)


def sync(root, stage, version):
    target = root / 'releases'
    current = json.loads((target / 'version.json').read_bytes())['version']
    managed = ElementTree.parse(target / 'update.xml').find(f'{NS}app/{NS}updatecheck').get('version')
    if max(version_key(current), version_key(managed)) > version_key(version):
        raise ValueError('Refusing to roll back an existing feed.')

    def check_latest():
        info, redirect = latest_release()
        tag = 'v' + version
        if (info.get('tag_name') != tag or redirect != f'{RELEASES}/tag/{tag}' or
                info.get('draft') is not False or info.get('prerelease') is not False):
            raise ValueError(f'{tag} is not the public Latest release.')
        assets = info['assets']
        if sorted(a['name'] for a in assets) != sorted(FILES):
            raise ValueError('The release does not have the nine required assets.')
        for item in assets:
            if item['state'] != 'uploaded' or item['browser_download_url'] != f"{RELEASES}/download/{tag}/{item['name']}":
                raise ValueError(f"Unexpected release asset: {item['name']}")

    def compare(name):
        if download(f'{RELEASES}/download/v{version}/{name}') != (stage / name).read_bytes():
            raise ValueError(f'Release download differs from the approved build: {name}')

    check_latest()
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(compare, FILES))
    check_latest()
    # Only these two local files enter the release commit, never any downloaded code.
    for name in FEEDS:
        (target / name).write_bytes((stage / name).read_bytes())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', type=Path)
    parser.add_argument('--sync', action='store_true', help='Compare all public assets before updating releases/')
    args = parser.parse_args()
    version = check_build(ROOT, args.stage)
    if args.sync:
        sync(ROOT, args.stage, version)
    print(version)
