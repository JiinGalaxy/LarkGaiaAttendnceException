"""Build offline, per-user Edge installers from the verified AEOMS CRX on macOS."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.request import urlopen
from zipfile import ZipFile

from aeoms_update_package import write_verified_release
from package_release import PROJECT

TOOLS = Path(__file__).resolve().parent
TEMPLATES = TOOLS / 'setup'
PYTHON = '3.13.12'
WIN_HASH = '76f238f606250c87c6beac75dccd35ee99070a13490555936abb6cb64ecce3d0'
MODULES = ('aeoms_local_update.py', 'aeoms_update_package.py', 'package_release.py')


def render(name, destination, version):
    destination.write_text((TEMPLATES / name).read_text(encoding='utf-8').replace('@VERSION@', version),
                           encoding='utf-8')


def windows(work, payload, cache, dist, version):
    archive = cache / 'win.zip'
    if not archive.exists():
        with urlopen(f'https://www.python.org/ftp/python/{PYTHON}/python-{PYTHON}-embed-amd64.zip',
                     timeout=60) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != WIN_HASH:
            raise ValueError('Unexpected Windows runtime download')
        archive.write_bytes(data)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != WIN_HASH:
        raise ValueError('Unexpected Windows runtime archive')
    runtime = payload / 'runtime'
    with ZipFile(archive) as package:
        package.extractall(runtime)
    (runtime / 'python313._pth').write_text('python313.zip\n.\n../tools\n', encoding='ascii')
    subprocess.run(['makensis', '-V2', '-INPUTCHARSET', 'UTF8', f'-DVERSION={version}',
                    f'-DOUTPUT={dist / "AEOMS-Setup.exe"}', f'-DPAYLOAD={payload}',
                    str(TEMPLATES / 'windows.nsi')], cwd=work, check=True)
    shutil.rmtree(runtime)


def macos(work, payload, cache, dist, version):
    for cpu in ('aarch64', 'x86_64'):
        build = f'cpython-{PYTHON}-macos-{cpu}-none'
        subprocess.run(['uv', 'python', 'install', '--install-dir', str(cache / 'rt'),
                        '--no-bin', build], check=True)
        source = cache / 'rt' / build
        dest = payload / cpu
        (dest / 'bin').mkdir(parents=True)
        shutil.copy2(source / 'bin/python3.13', dest / 'bin/python3.13')
        shutil.copytree(source / 'lib', dest / 'lib', symlinks=True,
                        ignore=shutil.ignore_patterns('site-packages', '__pycache__', '*.pyc'))
    scripts = work / 'scripts'
    scripts.mkdir()
    render('postinstall', scripts / 'postinstall', version)
    (scripts / 'postinstall').chmod(0o755)
    render('distribution.xml', work / 'distribution.xml', version)
    subprocess.run(['pkgbuild', '--root', str(payload), '--identifier', 'com.aeoms.setup',
                    '--version', version, '--ownership', 'recommended', '--scripts', str(scripts),
                    '--install-location', f'/Library/Application Support/AEOMS/Setup/{version}',
                    'AEOMS.pkg'], cwd=work, check=True)
    subprocess.run(['productbuild', '--distribution', 'distribution.xml', '--package-path', '.',
                    '--resources', str(TEMPLATES), str(dist / 'AEOMS-Setup.pkg')], cwd=work, check=True)


def build(dist, cache):
    cache.mkdir(exist_ok=True, parents=True)
    version = json.loads((dist / 'version.json').read_bytes())['version']
    if version != json.loads((TOOLS.parent / 'manifest.json').read_bytes())['version']:
        raise ValueError('Rebuild the signed extension before packaging')
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        payload = work / 'payload'
        (payload / 'tools').mkdir(parents=True)
        crx = dist / (PROJECT + '.crx')
        with tempfile.TemporaryDirectory() as verified:
            write_verified_release(crx.read_bytes(), version, Path(verified))
        for file in (crx, dist / 'version.json'):
            shutil.copy2(file, payload)
        for module in (*MODULES, 'aeoms_setup.py'):
            shutil.copy2(TOOLS / module, payload / 'tools')
        with ZipFile(dist / 'AEOMS-local-updater.zip', 'w', compression=8) as archive:
            for module in MODULES:
                archive.write(TOOLS / module, 'tools/' + module)
        windows(work, payload, cache, dist, version)
        macos(work, payload, cache, dist, version)
        names = ['AEOMS-Setup.exe', 'AEOMS-Setup.pkg', 'AEOMS-local-updater.zip', PROJECT+'.crx', PROJECT+'.zip']
        (dist / 'SHA256SUMS.txt').write_text(''.join(
            f'{hashlib.sha256((dist / name).read_bytes()).hexdigest()}  {name}\n' for name in names),
            encoding='ascii')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--dist', type=Path, default=TOOLS.parent / 'dist')
    parser.add_argument('--cache', type=Path, default=Path.home() / 'Library/Caches/AEOMS-build')
    args = parser.parse_args()
    build(args.dist.resolve(), args.cache.resolve())
