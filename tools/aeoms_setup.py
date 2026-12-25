"""Install the signed extension and its bundled native host for the current user."""
from contextlib import ExitStack
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile

from aeoms_local_update import (HEX_TO_ID, WINDOWS_BROWSERS, UpdateError, host_lock, install_host,
                                installed_version, install_update, matches_release, path_id, version_key)
from aeoms_update_package import PUBLISHER_KEY_SHA256, write_verified_release
from package_release import PROJECT, UPDATE_URL


CRX_ID = PUBLISHER_KEY_SHA256[:32].translate(HEX_TO_ID)


def mac_app_folder(home):
    return (home or Path.home()).resolve() / 'Applications/AEOMS'


def check_mac_link(root, entry):
    """Only migrate links created by the previous installer. Never follow them."""
    old = entry.readlink()
    if entry.name == 'AEOMS.app':
        known = (old.name == entry.name and old.parent.parent == root / 'Setup'
                 and old.parent.name not in ('.', '..'))
    else:
        key = path_id(old)
        config = root / 'EdgeLocalUpdate' / key / 'local-update.json'
        try:
            binding = json.loads(config.read_bytes())
            known = (old.is_absolute() and isinstance(binding, dict) and
                     binding.get('extensionId') == key and binding.get('extensionDirectory') == str(old))
        except (OSError, ValueError):
            known = False
    if not known:
        raise UpdateError('INVALID_TARGET', f'无法确认 {entry} 的符号链接来源，已保留原文件。')


def launcher_version(app):
    """Do not overwrite an unrelated bundle or remove user files on reinstall."""
    contents = app / 'Contents'
    info = contents / 'Info.plist'
    binary = contents / 'MacOS/AEOMS'
    signature = contents / '_CodeSignature'
    expected = {contents, info, binary.parent, binary, signature, signature / 'CodeResources'}
    if (not app.is_symlink() and set(app.rglob('*')) == expected and
            not any(p.is_symlink() for p in expected) and binary.is_file() and os.access(binary, os.X_OK)):
        try:
            data = plistlib.loads(info.read_bytes())
            if (isinstance(data, dict) and data.get('CFBundleIdentifier') == 'com.aeoms.workbench'
                    and data.get('CFBundleExecutable') == 'AEOMS'):
                return version_key(data.get('CFBundleVersion'))
        except (OSError, ValueError, plistlib.InvalidFileException):
            pass
    raise UpdateError('INVALID_TARGET', f'无法确认 {app} 是 AEOMS 启动器，已保留原文件。')


def install_mac(root, package, version, home):
    folder = mac_app_folder(home)
    if folder.resolve() != folder:
        raise UpdateError('INVALID_TARGET', '安装目录不能是符号链接。')
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    target, app = folder / 'Extension', folder / 'AEOMS.app'
    requested = version_key(version)
    current = None
    for entry in (target, app):
        if entry.is_symlink():
            check_mac_link(root, entry)
        elif entry.exists():
            if entry == target:
                current = installed_version(entry)
                installed = version_key(current)
            else:
                installed = launcher_version(entry)
            if installed > requested:
                raise UpdateError('DOWNGRADE', '已安装的版本更高，请使用最新安装包。')

    # Build from the signed package even if the old Downloads folder is gone.
    # Stage on the destination volume and restore both entries if registration fails.
    with tempfile.TemporaryDirectory(dir=folder) as work, ExitStack() as rollback:
        staging = Path(work)
        extension = staging / target.name
        extension.mkdir()
        write_verified_release(package.read_bytes(), version, extension)
        if current == version and not matches_release(target, extension):
            raise UpdateError('CONFLICT', '同版本目录内容不同，已保留原文件。')
        source = package.parent / app.name
        if launcher_version(source) != requested:
            raise UpdateError('INVALID_VERSION', '启动器和扩展版本不一致。')
        shutil.copytree(source, staging / app.name)
        for entry in (target, app):
            if entry == target and current == version:
                continue
            if entry.is_symlink() or entry.exists():
                backup = staging / ('old-' + entry.name)
                entry.rename(backup)
                rollback.callback(backup.rename, entry)
            staged = staging / entry.name
            staged.rename(entry)
            rollback.callback(entry.rename, staged)
        install_host(target, path_id(target), 'stable', home=home)
        rollback.pop_all()
    return target


def setup(root, package, version, *, home=None, selected_root=False, windows_browsers=None):
    version_key(version)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with host_lock(root):
        if not selected_root:
            return install_mac(root, package, version, home)
        # Windows uses the directory chosen in the installer.
        target = root / 'Extension'
        if target.is_symlink() or target.resolve() != target:
            raise UpdateError('INVALID_TARGET', '安装目录不能是符号链接。')
        artifact = package.read_bytes()
        if target.exists():
            current = installed_version(target)
            if version_key(current) > version_key(version):
                raise UpdateError('DOWNGRADE', '已安装的版本更高，请使用最新安装包。')
            if current != version:
                install_update(target, current, version, download=lambda _: artifact)
            else:
                with tempfile.TemporaryDirectory(dir=root) as temp:
                    write_verified_release(artifact, version, Path(temp))
                    if not matches_release(target, Path(temp)):
                        raise UpdateError('CONFLICT', '同版本目录内容不同，已保留原文件。')
        else:
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=target.parent) as temp:
                stage = Path(temp) / 'Extension'
                stage.mkdir()
                write_verified_release(artifact, version, stage)
                stage.rename(target)
        options = {} if windows_browsers is None else {'windows_browsers': windows_browsers}
        install_host(target, path_id(target), 'stable', home=home, **options)
        return target


def windows_browser_mode(browser):
    """Recognize the IT deployment of our signed CRX. Never write browser policies."""
    import winreg
    key = rf'SOFTWARE\Policies\{WINDOWS_BROWSERS[browser]}'
    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(hive, key) as policy:
                value, _ = winreg.QueryValueEx(policy, 'ExtensionSettings')
        except FileNotFoundError:
            continue
        except OSError as error:
            raise UpdateError('POLICY', f'无法核对 {browser} 的扩展策略，请联系 IT。') from error
        try:
            settings = json.loads(value)
            entry = settings.get(CRX_ID, settings.get('*', {}))
            mode = entry.get('installation_mode')
        except (AttributeError, TypeError, ValueError):
            raise UpdateError('POLICY', f'{browser} 的扩展策略无法读取，请联系 IT。') from None
        if mode in ('blocked', 'removed'):
            raise UpdateError('POLICY', f'{browser} 的扩展策略限制了安装，请联系 IT。')
        if mode in ('normal_installed', 'force_installed'):
            if CRX_ID not in settings or entry.get('update_url') != UPDATE_URL:
                raise UpdateError('POLICY', f'{browser} 的 AEOMS 分发地址需要 IT 核对。')
            return 'managed'
        # A machine-level ExtensionSettings value normally takes precedence.
        break
    return 'local'


def setup_windows(root, bundle, version, browsers):
    """Keep the unpacked directory and native helper separate from policy installations."""
    if not browsers or not set(browsers).issubset(WINDOWS_BROWSERS):
        raise UpdateError('BROWSER', '请至少选择一个浏览器。')
    modes = {name: windows_browser_mode(name) for name in browsers}
    local = tuple(name for name, mode in modes.items() if mode == 'local')
    binding = ['[AEOMS]']
    ids = {'managed': CRX_ID}
    if local:
        target = setup(root, bundle / (PROJECT + '.crx'), version, selected_root=True, windows_browsers=local)
        ids['local'] = path_id(target)
        binding.append(f'Path={target}')
    for name, mode in modes.items():
        binding.extend([f'{name}Mode={mode}', f'{name}ID={ids[mode]}'])
    (bundle / 'binding.ini').write_text('\n'.join(binding) + '\n', encoding='utf-16')


def finish_mac_install(target):
    app = target.parent / 'AEOMS.app'
    subprocess.run(['/usr/bin/open', '-R', str(target)], check=False)
    subprocess.run(['/usr/bin/open', '-n', str(app), '--args', '--setup'], check=False)


def main():
    bundle = Path(__file__).resolve().parent.parent
    windows = sys.platform == 'win32'
    if not windows and (sys.platform != 'darwin' or os.geteuid() == 0):
        raise UpdateError('USER', '请以当前用户身份安装。')
    # The Windows payload lives under <chosen directory>/Setup/<version>.
    root = bundle.parent.parent if windows else (Path.home() / 'Library/Application Support').resolve() / 'AEOMS'
    if root.is_symlink() or root.resolve() != root:
        raise UpdateError('INVALID_TARGET', '请检查 AEOMS 安装目录。')
    version = json.loads((bundle / 'version.json').read_bytes())['version']
    if windows:
        setup_windows(root, bundle, version, sys.argv[1:])
    else:
        target = setup(root, bundle / (PROJECT + '.crx'), version)
        finish_mac_install(target)


if __name__ == '__main__':
    try:
        main()
    except (UpdateError, OSError, ValueError) as exc:
        if sys.platform == 'win32':
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, str(exc), 'AEOMS 安装失败', 16)
        else:
            print(exc, file=sys.stderr)
        sys.exit(1)
