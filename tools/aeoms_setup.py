"""Install the signed extension and its bundled native host for the current user."""
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile

from aeoms_local_update import (HEX_TO_ID, WINDOWS_BROWSERS, UpdateError, host_lock, install_host,
                                installed_version, install_update, path_id, version_key)
from aeoms_update_package import PUBLISHER_KEY_SHA256, write_verified_release
from package_release import PROJECT, UPDATE_URL


CRX_ID = PUBLISHER_KEY_SHA256[:32].translate(HEX_TO_ID)


def mac_app_folder(home):
    return (home or Path.home()).resolve() / 'Applications/AEOMS'


def choose_target(root, *, home=None):
    # Reuse a single verified binding so the user's existing browser ID and settings survive.
    targets = set()
    for config in (root / 'EdgeLocalUpdate').glob('*/local-update.json'):
        try:
            data = json.loads(config.read_bytes())
            path = Path(data['extensionDirectory'])
            if (not path.is_absolute() or path != path.resolve() or
                    path_id(path) != config.parent.name or data['extensionId'] != config.parent.name):
                continue
            if path.exists():
                installed_version(path)
                targets.add(path)
        except (ValueError, TypeError, KeyError):
            continue
    if len(targets) > 1:
        raise UpdateError('MULTIPLE', '检测到多个已绑定目录，请在原工作台点击版本号更新。')
    if targets:
        return next(iter(targets))
    return mac_app_folder(home) / 'Extension'


def setup(root, package, version, *, home=None, selected_root=False, windows_browsers=None):
    version_key(version)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with host_lock(root):
        # A Windows directory selection must take precedence over a previous binding.
        target = root / 'Extension' if selected_root else choose_target(root, home=home)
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
                from aeoms_local_update import matches_release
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


def legacy_shortcut(app, extension_id):
    # Migrate only the exact shell bundle generated by earlier installers.
    contents = app / 'Contents'
    macos = contents / 'MacOS'
    info = contents / 'Info.plist'
    exe = macos / 'AEOMS'
    paths = {contents, macos, info, exe}
    if any(path.is_symlink() for path in paths) or set(app.rglob('*')) != paths:
        return False
    expected = plistlib.dumps({
        'CFBundleIdentifier': 'com.aeoms.workbench', 'CFBundleExecutable': 'AEOMS',
        'CFBundleName': 'AEOMS', 'CFBundlePackageType': 'APPL', 'LSUIElement': True,
    })
    script = ('#!/bin/sh\nexec /usr/bin/open -a "Microsoft Edge" '
              f'"chrome-extension://{extension_id}/dashboard.html"\n')
    return info.read_bytes() == expected and exe.read_bytes() == script.encode()


def mac_shortcut(folder, extension_id, app):
    # A link keeps the packaged app and its signature intact across installations.
    shortcut = folder / 'AEOMS.app'
    if not folder.is_dir():
        return
    if shortcut.is_symlink():
        previous = shortcut.readlink()
        if previous == app:
            return
        if previous.name != app.name or previous.parent.parent != app.parent.parent:
            return
    elif shortcut.exists() and not legacy_shortcut(shortcut, extension_id):
        return
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        link = Path(temp) / 'AEOMS.app'
        link.symlink_to(app, target_is_directory=True)
        if not shortcut.is_symlink() and shortcut.exists():
            backup = Path(temp) / 'legacy.app'
            shortcut.rename(backup)
            try:
                link.rename(shortcut)
            except OSError:
                backup.rename(shortcut)
                raise
        else:
            link.replace(shortcut)


def mac_app_entries(home, target, app):
    folder = mac_app_folder(home)
    # Never place shortcuts inside a bound extension or follow a redirected parent.
    if folder.resolve() != folder or folder == target or target in folder.parents:
        return
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    mac_shortcut(folder, path_id(target), app)
    # A legacy installation keeps its path-based browser ID and updater registration.
    entry = folder / 'Extension'
    if entry != target and not entry.is_symlink() and not entry.exists():
        entry.symlink_to(target, target_is_directory=True)


def finish_mac_install(target, app, *, home=None):
    home = home or Path.home()
    try:
        mac_app_entries(home, target, app)
    except OSError:
        print('未能创建个人应用程序入口，请使用访达选中的扩展目录。', file=sys.stderr)
    try:
        mac_shortcut(home / 'Desktop', path_id(target), app)
    except OSError:
        print('未能创建桌面快捷方式，可通过 Edge 或 Chrome 的扩展菜单打开 AEOMS。', file=sys.stderr)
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
        finish_mac_install(target, bundle / 'AEOMS.app')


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
