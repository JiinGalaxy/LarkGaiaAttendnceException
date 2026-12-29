"""Build per-user Chrome and Edge installers from the verified AEOMS CRX on macOS."""
import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from aeoms_update_package import write_verified_release
from package_release import PROJECT
from sign_installers import MacSigning, checksums, digest

TOOLS = Path(__file__).resolve().parent
TEMPLATES = TOOLS / 'setup'
PYTHON = '3.13.12'
WIN_HASH = '76f238f606250c87c6beac75dccd35ee99070a13490555936abb6cb64ecce3d0'
MODULES = ('aeoms_local_update.py', 'aeoms_update_package.py', 'package_release.py')


def render(name, destination, **values):
    text = (TEMPLATES / name).read_text(encoding='utf-8')
    for key, value in values.items():
        text = text.replace(f'@{key}@', value)
    destination.write_text(text, encoding='utf-8')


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
    runtime.rename(work / 'win-runtime')


def mac_app(work, payload, version, signing):
    app = payload / 'AEOMS.app'
    contents = app / 'Contents'
    (contents / 'MacOS').mkdir(parents=True)
    (contents / 'Info.plist').write_bytes(plistlib.dumps({
        'CFBundleIdentifier': 'com.aeoms.workbench', 'CFBundleExecutable': 'AEOMS',
        'CFBundleName': 'AEOMS', 'CFBundlePackageType': 'APPL', 'LSUIElement': True,
        'CFBundleVersion': version, 'CFBundleShortVersionString': version,
        'LSMinimumSystemVersion': '11.0',
    }))
    binaries = []
    for arch in ('arm64', 'x86_64'):
        binary = str(work / f'launcher-{arch}')
        subprocess.run(['xcrun', 'swiftc', '-O', '-target', f'{arch}-apple-macosx11.0',
                        str(TEMPLATES / 'Browser.swift'), str(TEMPLATES / 'main.swift'),
                        '-o', binary], check=True)
        binaries.append(binary)
    subprocess.run(['xcrun', 'lipo', '-create', *binaries, '-output', str(contents / 'MacOS/AEOMS')],
                   check=True)
    if signing:
        signing.sign(app)
    else:
        # Local execution on Apple silicon. No publisher identity or system trust.
        subprocess.run(['codesign', '--force', '--sign', '-', str(app)], check=True)


def macos(work, payload, cache, dist, version, signing):
    mac_app(work, payload, version, signing)
    # Reuse the previous install's Python for the small migration package.
    # Build it before the two architectures are added to the full installer.
    mac_package(work / 'migration', payload, dist, version, signing, migration=True)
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
        if signing:
            signing.sign_runtime(dest)
    mac_package(work / 'setup', payload, dist, version, signing)


def mac_package(work, payload, dist, version, signing, *, migration=False):
    work.mkdir()
    name = 'Migrate' if migration else 'Setup'
    identifier = 'com.aeoms.' + name.lower()
    scripts = work / 'scripts'
    scripts.mkdir()
    render('postinstall', scripts / 'postinstall', VERSION=version, MODE=name)
    (scripts / 'postinstall').chmod(0o755)
    render('distribution.xml', work / 'distribution.xml', VERSION=version,
           IDENTIFIER=identifier, TITLE='迁移工具' if migration else '考勤助手')
    resources = work / 'resources'
    resources.mkdir()
    shutil.copy2(TEMPLATES / 'finish.html', resources)
    # Never relocate the app into an existing desktop shortcut or a previous version.
    (work / 'components.plist').write_bytes(plistlib.dumps([{
        'RootRelativeBundlePath': 'AEOMS.app', 'BundleIsRelocatable': False,
        'BundleIsVersionChecked': True, 'BundleOverwriteAction': 'upgrade',
    }]))
    subprocess.run(['pkgbuild', '--root', str(payload), '--identifier', identifier,
                    '--component-plist', 'components.plist',
                    '--version', version, '--ownership', 'recommended', '--scripts', str(scripts),
                    '--install-location', f'/Library/Application Support/AEOMS/{name}/{version}',
                    'AEOMS.pkg'], cwd=work, check=True)
    package = work / f'AEOMS-{name}.pkg'
    options = ['--sign', signing.installer, '--timestamp'] if signing else []
    subprocess.run(['productbuild', '--distribution', 'distribution.xml', '--package-path', '.',
                    '--resources', str(resources), *options, str(package)], cwd=work, check=True)
    if signing:
        signing.notarize(package)
    shutil.copy2(package, dist / package.name)


def verify_extension_files(verified, archive):
    """Compare the download ZIP with the unpacked, publisher-verified CRX."""
    expected = {p.relative_to(verified).as_posix(): p for p in verified.rglob('*') if p.is_file()}
    with ZipFile(archive) as package:
        if sorted(package.namelist()) != sorted(expected) or any(
                package.read(name) != path.read_bytes() for name, path in expected.items()):
            raise ValueError('扩展 ZIP 与签名 CRX 的文件不一致，请重新打包。')


def bundle_zip(work, payload, verified, target):
    """Keep native programs outside the browser-loaded, replaceable Extension tree."""
    runtimes = {'runtime': work / 'win-runtime', 'aarch64': payload / 'aarch64', 'x86_64': payload / 'x86_64'}
    for name, path in runtimes.items():
        executable = path / ('python.exe' if name == 'runtime' else 'bin/python3.13')
        if not executable.is_file() or executable.is_symlink():
            raise ValueError('缺少更新助手运行环境 ' + name)

    def add_tree(archive, source, destination):
        for path in sorted(source.rglob('*')):
            if path.is_symlink() or not path.is_file() or path.name == '.DS_Store' or '__pycache__' in path.parts:
                continue
            archive.write(path, destination + '/' + path.relative_to(source).as_posix())

    with ZipFile(target, 'w', compression=ZIP_DEFLATED, compresslevel=8) as archive:
        add_tree(archive, verified, 'AEOMS/Extension')
        for module in MODULES:
            archive.write(payload / 'tools' / module, 'AEOMS/Updater/tools/' + module)
        for name, path in runtimes.items():
            add_tree(archive, path, 'AEOMS/Updater/' + name)
        for filename, label, mode in [('enable.cmd', 'Windows.cmd', 0o644), ('enable.command', 'macOS.command', 0o755)]:
            info = ZipInfo('AEOMS/启用一键更新-' + label)
            info.create_system = 3
            info.external_attr = (0o100000 | mode) << 16
            text = (TEMPLATES / filename).read_text(encoding='utf-8')
            archive.writestr(info, text.replace('\n', '\r\n') if label.endswith('.cmd') else text)


def build(dist, cache, signing, *, unsigned_release=False):
    if signing and unsigned_release:
        raise ValueError('请选择一种安装包签名方式。')
    cache.mkdir(exist_ok=True, parents=True)
    version = json.loads((dist / 'version.json').read_bytes())['version']
    if version != json.loads((TOOLS.parent / 'manifest.json').read_bytes())['version']:
        raise ValueError('Rebuild the signed extension before packaging')
    output = dist / ('for-signing' if signing else 'unsigned-release' if unsigned_release else 'unsigned-test')
    if (signing or unsigned_release) and output.exists():
        raise ValueError(f'请先归档上次的 {output.name} 目录，避免覆盖或混用发行文件。')
    # Finder can add metadata to bundles in synced Documents folders during signing.
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        staged = work / 'installers'
        staged.mkdir()
        payload = work / 'payload'
        (payload / 'tools').mkdir(parents=True)
        crx = dist / (PROJECT + '.crx')
        verified = work / 'verified'
        verified.mkdir()
        write_verified_release(crx.read_bytes(), version, verified)
        verify_extension_files(verified, dist / (PROJECT + '.zip'))
        for file in (crx, dist / 'version.json'):
            shutil.copy2(file, payload)
        for module in (*MODULES, 'aeoms_setup.py'):
            shutil.copy2(TOOLS / module, payload / 'tools')
        shutil.copy2(crx, staged)
        if unsigned_release or signing:
            for name in ('version.json', 'update.xml'):
                shutil.copy2(dist / name, staged)
        with ZipFile(staged / 'AEOMS-local-updater.zip', 'w', compression=8) as archive:
            for module in MODULES:
                archive.write(TOOLS / module, 'tools/' + module)
        windows(work, payload, cache, staged, version)
        macos(work, payload, cache, staged, version, signing)
        bundle_zip(work, payload, verified, staged / (PROJECT + '.zip'))
        if signing:
            print('请在审批记录中留存 Windows 待签名文件 SHA-256', digest(staged / 'AEOMS-Setup.exe'))
        else:
            checksums(staged)
        if signing or unsigned_release:
            shutil.move(str(staged), str(output))
        else:
            output.mkdir(exist_ok=True)
            for path in staged.iterdir():
                shutil.move(str(path), output / path.name)
    if unsigned_release:
        print('未签名发行包。请在发行说明中注明 Windows 未签名、macOS 未签名且未经公证。', output)
    else:
        print('尚未完成 Windows 签名。' if signing else '未签名的本地测试包，请勿发布。', output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--dist', type=Path, default=TOOLS.parent / 'dist')
    parser.add_argument('--cache', type=Path, default=Path.home() / 'Library/Caches/AEOMS-build')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--mac-team', help='Apple Developer ID Team ID')
    mode.add_argument('--unsigned-test', action='store_true', help='Local test only, without distribution signatures')
    mode.add_argument('--unsigned-release', action='store_true', help='Build a separate unsigned distribution for a release')
    parser.add_argument('--notary-profile', help='notarytool Keychain profile')
    args = parser.parse_args()
    if bool(args.mac_team) != bool(args.notary_profile):
        parser.error('--mac-team and --notary-profile must be supplied together')
    signing = MacSigning(args.mac_team, args.notary_profile) if args.mac_team else None
    build(args.dist.resolve(), args.cache.resolve(), signing, unsigned_release=args.unsigned_release)
