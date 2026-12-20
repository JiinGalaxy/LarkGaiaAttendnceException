"""Install the signed extension and its bundled native host for the current user."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from aeoms_local_update import (UpdateError, host_lock, install_host, installed_version,
                                install_update, path_id, version_key)
from aeoms_update_package import write_verified_release
from package_release import PROJECT


def choose_target(root):
    # Reuse a single verified binding so the user's existing Edge ID and settings survive.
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
    return next(iter(targets), root / 'Extension')


def setup(root, package, version, *, home=None, selected_root=False):
    version_key(version)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with host_lock(root):
        # A Windows directory selection must take precedence over a previous binding.
        target = root / 'Extension' if selected_root else choose_target(root)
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
            with tempfile.TemporaryDirectory(dir=root) as temp:
                stage = Path(temp) / 'Extension'
                stage.mkdir()
                write_verified_release(artifact, version, stage)
                stage.rename(target)
        install_host(target, path_id(target), 'stable', home=home)
        return target


def mac_shortcut(desktop, extension_id):
    shortcut = desktop / 'AEOMS.app'
    if not desktop.is_dir() or shortcut.exists():
        return
    with tempfile.TemporaryDirectory(dir=desktop) as temp:
        app = Path(temp) / 'AEOMS.app'
        exe = app / 'Contents/MacOS/AEOMS'
        exe.parent.mkdir(parents=True)
        import plistlib
        (app / 'Contents/Info.plist').write_bytes(plistlib.dumps({
            'CFBundleIdentifier': 'com.aeoms.workbench', 'CFBundleExecutable': 'AEOMS',
            'CFBundleName': 'AEOMS', 'CFBundlePackageType': 'APPL', 'LSUIElement': True,
        }))
        exe.write_text('#!/bin/sh\nexec /usr/bin/open -a "Microsoft Edge" '
                       f'"chrome-extension://{extension_id}/dashboard.html"\n', encoding='utf-8')
        exe.chmod(0o700)
        app.rename(shortcut)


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
    target = setup(root, bundle / (PROJECT + '.crx'), version, selected_root=windows)
    if windows:
        (bundle / 'binding.ini').write_text(f'[AEOMS]\nID={path_id(target)}\nPath={target}\n', encoding='utf-16')
    else:
        try:
            mac_shortcut(Path.home() / 'Desktop', path_id(target))
        except OSError:
            print('未能创建桌面快捷方式，可通过 Edge 扩展菜单打开 AEOMS。', file=sys.stderr)
        subprocess.run(['/usr/bin/open', '-R', str(target)], check=False)
        subprocess.run(['/usr/bin/open', '-a', 'Microsoft Edge', 'edge://extensions/'], check=False)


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
