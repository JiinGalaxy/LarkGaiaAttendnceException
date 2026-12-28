#!/usr/bin/env python3
"""Enroll one unpacked AEOMS folder and serve verified updates over browser Native Messaging."""

import argparse
from contextlib import contextmanager
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import stat
import struct
import sys
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from aeoms_update_package import (
    MAX_ARTIFACT_BYTES, MAX_EXPANDED_BYTES, MAX_FILE_BYTES, MAX_FILES,
    REQUIRED_FILES, VERSION, write_verified_release,
)
from package_release import ASSET_EXTENSIONS, PROJECT, REPOSITORY, RUNTIME_EXTENSIONS


HOST_NAME = 'com.aeoms.local_update'
EXTENSION_NAME = 'AEOMS 飞书盖亚考勤异常处理工具'
CHANNELS = {'stable': '', 'beta': ' Beta', 'dev': ' Dev', 'canary': ' Canary'}
WINDOWS_BROWSERS = {'Edge': r'Microsoft\Edge', 'Chrome': r'Google\Chrome'}
EXTENSION_ID = re.compile(r'[a-p]{32}')
HEX_TO_ID = str.maketrans('0123456789abcdef', 'abcdefghijklmnop')
MAX_MESSAGE_BYTES = 4096
MESSAGE_LENGTH = struct.Struct('=I')
DOWNLOAD_TIMEOUT = 30
RENAME_SWAP = 0x00000002


class UpdateError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def version_key(version):
    if not isinstance(version, str) or not VERSION.fullmatch(version):
        raise UpdateError('INVALID_VERSION', '更新版本号无效。')
    parts = tuple(map(int, version.split('.')))
    if not any(parts) or max(parts) > 65535:
        raise UpdateError('INVALID_VERSION', '更新版本号无效。')
    return parts + (0,) * (4 - len(parts))


def path_id(directory, *, platform=None):
    """Match Chromium's path-based extension ID for a keyless unpacked folder."""
    if (platform or sys.platform) == 'win32':
        path = str(directory)
        if re.match(r'^[a-z]:', path):
            path = path[0].upper() + path[1:]
        value = path.encode('utf-16le', errors='surrogatepass')
    else:
        value = os.fsencode(directory)
    return hashlib.sha256(value).hexdigest()[:32].translate(HEX_TO_ID)


def mac_app_folder(home=None):
    return (home or Path.home()).resolve() / 'Applications/AEOMS'


def extension_files(directory):
    if (not directory.is_dir() or directory.is_symlink() or
            getattr(directory.lstat(), 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise UpdateError('INVALID_TARGET', '原插件目录不可用。请重新绑定浏览器正在使用的目录。')
    files = set()
    total = 0
    for path in directory.rglob('*'):
        relative = path.relative_to(directory)
        parts = relative.parts
        mode = path.lstat()
        if getattr(mode, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise UpdateError('INVALID_TARGET', '所选目录含链接或未下载的云端文件。请选择本地安装目录。')
        if stat.S_ISDIR(mode.st_mode) and parts[0] in {'assets', 'icons'}:
            continue
        if stat.S_ISREG(mode.st_mode) and path.name == '.DS_Store':
            continue
        allowed = (parts == ('manifest.json',) or
                   len(parts) == 1 and path.suffix in RUNTIME_EXTENSIONS or
                   len(parts) > 1 and parts[0] in {'assets', 'icons'} and path.suffix in ASSET_EXTENSIONS)
        if not stat.S_ISREG(mode.st_mode) or not allowed or mode.st_size > MAX_FILE_BYTES:
            raise UpdateError('INVALID_TARGET', '所选目录含非插件文件或链接。请选择专用的解压安装目录。')
        total += mode.st_size
        files.add(relative)
        if total > MAX_EXPANDED_BYTES or len(files) > MAX_FILES:
            raise UpdateError('INVALID_TARGET', '所选目录超出插件文件范围。')
    if not REQUIRED_FILES.issubset({path.as_posix() for path in files}):
        raise UpdateError('INVALID_TARGET', '所选目录缺少 AEOMS 插件文件。')
    return files


def installed_version(directory):
    extension_files(directory)
    manifest_file = directory / 'manifest.json'
    try:
        manifest = json.loads(manifest_file.read_bytes())
    except (ValueError, RecursionError) as error:
        raise UpdateError('INVALID_TARGET', '无法读取原插件的版本清单。') from error
    if (not isinstance(manifest, dict) or manifest.get('manifest_version') != 3 or
            manifest.get('name') != EXTENSION_NAME or 'update_url' in manifest or 'key' in manifest):
        raise UpdateError('INVALID_TARGET', '请选择 AEOMS 的普通解压安装目录。')
    version = manifest.get('version')
    version_key(version)
    return version


class ReleaseRedirect(HTTPRedirectHandler):
    max_redirections = 3

    def redirect_request(self, request, fp, code, message, headers, new_url):
        target = urlsplit(new_url)
        if (target.scheme != 'https' or target.hostname != 'release-assets.githubusercontent.com' or
                target.port not in {None, 443} or target.username is not None or target.password is not None):
            raise UpdateError('DOWNLOAD_FAILED', '发布包的下载地址校验失败。')
        return super().redirect_request(request, fp, code, message, headers, new_url)


def download_release(version):
    version_key(version)
    url = f'https://github.com/{REPOSITORY}/releases/download/v{version}/{PROJECT}.crx'
    request = Request(url, headers={'Accept': 'application/octet-stream', 'User-Agent': 'AEOMS local updater'})
    deadline = time.monotonic() + DOWNLOAD_TIMEOUT
    contents = bytearray()
    try:
        with build_opener(ReleaseRedirect()).open(request, timeout=8) as result:
            while time.monotonic() < deadline:
                part = result.read1(65536)
                if not part:
                    if contents:
                        return bytes(contents)
                    break
                contents.extend(part)
                if len(contents) > MAX_ARTIFACT_BYTES:
                    raise UpdateError('DOWNLOAD_FAILED', '发布包文件超出大小限制。')
    except (OSError, ValueError) as error:
        raise UpdateError('DOWNLOAD_FAILED', '暂时无法下载 AEOMS 发布包。') from error
    raise UpdateError('DOWNLOAD_FAILED', 'AEOMS 发布包下载未完成。')


def windows_swap_journal(installed):
    return installed.parent / f'.aeoms-update-{path_id(installed)}.json'


def recover_interrupted_windows_swap(installed):
    journal = windows_swap_journal(installed)
    if not journal.exists():
        return
    try:
        if journal.is_symlink() or journal.stat().st_size > MAX_MESSAGE_BYTES:
            raise ValueError('Invalid journal.')
        name = json.loads(journal.read_bytes())['backup']
        pattern = rf'\.aeoms-update-{path_id(installed)}-[a-z0-9_]+-original'
        if not isinstance(name, str) or not re.fullmatch(pattern, name):
            raise ValueError('Invalid backup.')
        backup = installed.parent / name
        if not installed.is_dir():
            installed_version(backup)
            backup.rename(installed)
        journal.unlink()
    except (OSError, ValueError, KeyError, TypeError, UpdateError) as error:
        raise UpdateError('RECOVERY_FAILED', '无法恢复原插件目录。原文件备份已保留。') from error


def swap_windows_directories(installed, staged):
    backup = staged.with_name(staged.name + '-original')
    journal = windows_swap_journal(installed)
    if installed.parent != staged.parent or journal.exists() or backup.exists():
        raise OSError('Invalid directory replacement state.')
    write_config(journal, {'backup': backup.name})
    try:
        installed.rename(backup)
    except OSError:
        journal.unlink()
        raise
    try:
        staged.rename(installed)
    except OSError:
        # Restore the installed path. If a second sharing error blocks that, the journal
        # and backup remain available for recovery the next time the helper runs.
        backup.rename(installed)
        journal.unlink()
        raise
    try:
        journal.unlink()
    except OSError:
        pass


def swap_directories(installed, staged):
    if sys.platform == 'win32':
        swap_windows_directories(installed, staged)
        return
    if sys.platform != 'darwin' or installed.parent != staged.parent:
        raise OSError('Directory replacement requires Windows or macOS and same-parent staging.')
    rename = ctypes.CDLL(None, use_errno=True).renameatx_np
    rename.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
    rename.restype = ctypes.c_int
    parent = os.open(installed.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        if rename(parent, os.fsencode(installed.name), parent, os.fsencode(staged.name), RENAME_SWAP) != 0:
            error = ctypes.get_errno()
            raise OSError(error, os.strerror(error))
    finally:
        os.close(parent)


def matches_release(installed, staged):
    files = extension_files(installed)
    return files == extension_files(staged) and all(
        (installed / path).read_bytes() == (staged / path).read_bytes() for path in files
    )


def install_update(directory, current, requested, *, download=download_release, unpack=write_verified_release):
    if version_key(requested) <= version_key(current):
        raise UpdateError('INVALID_VERSION', '只能安装比当前版本新的发布包。')
    previous = installed_version(directory)
    if previous not in {current, requested}:
        raise UpdateError('STALE_VERSION', '原插件目录的版本已变化。请重新打开工作台后重试。')
    artifact = download(requested)
    staged = Path(tempfile.mkdtemp(prefix=f'.aeoms-update-{path_id(directory)}-', dir=directory.parent))
    replaced = False
    try:
        try:
            unpack(artifact, requested, staged)
            if installed_version(staged) != requested:
                raise ValueError('Staged manifest version did not match the request.')
        except (UpdateError, ValueError) as error:
            raise UpdateError('VERIFY_FAILED', '发布包签名或文件校验失败，当前版本保持不变。') from error
        if installed_version(directory) != previous:
            raise UpdateError('STALE_VERSION', '安装过程中原插件目录版本已变化。请重新打开工作台。')
        if previous == requested:
            if not matches_release(directory, staged):
                raise UpdateError('STALE_VERSION', '原目录文件与已验证的发布包不一致。')
        else:
            swap_directories(directory, staged)
            replaced = True
        return requested
    finally:
        if not replaced:
            shutil.rmtree(staged, ignore_errors=True)


def handle_message(config, origin, message, *, install=install_update):
    try:
        directory = Path(config['extensionDirectory'])
        extension_id = config['extensionId']
        if (not isinstance(extension_id, str) or not EXTENSION_ID.fullmatch(extension_id) or
                origin not in {f'chrome-extension://{extension_id}', f'chrome-extension://{extension_id}/'} or
                not directory.is_absolute() or directory.resolve() != directory or path_id(directory) != extension_id):
            raise UpdateError('BINDING_MISMATCH', '本机更新助手未绑定当前浏览器插件。')
        if sys.platform == 'darwin' and message == {'operation': 'macLocation'}:
            # Never disclose the account name or accept a path from the extension.
            target = mac_app_folder() / 'Extension'
            location = 'bundle' if config.get('bundle') is True else 'legacy'
            return {'ok': True, 'version': installed_version(directory),
                    'location': 'applications' if directory == target else location}
        if message == {'operation': 'status'}:
            if sys.platform == 'win32':
                recover_interrupted_windows_swap(directory)
            return {'ok': True, 'version': installed_version(directory)}
        if (not isinstance(message, dict) or message.keys() != {'operation', 'currentVersion', 'version'} or
                message['operation'] != 'install'):
            raise UpdateError('INVALID_REQUEST', '无法识别本机更新请求。')
        if sys.platform == 'win32':
            recover_interrupted_windows_swap(directory)
        version = install(directory, message['currentVersion'], message['version'])
        return {'ok': True, 'version': version}
    except UpdateError as error:
        return {'ok': False, 'code': error.code, 'message': str(error)}
    except (OSError, AttributeError, KeyError, TypeError, RuntimeError):
        return {'ok': False, 'code': 'WRITE_FAILED', 'message': '无法读取或更换插件文件。'}


def read_message(stream):
    size = stream.read(MESSAGE_LENGTH.size)
    if len(size) != MESSAGE_LENGTH.size:
        raise UpdateError('INVALID_REQUEST', '本机更新请求不完整。')
    length, = MESSAGE_LENGTH.unpack(size)
    if not 0 < length <= MAX_MESSAGE_BYTES:
        raise UpdateError('INVALID_REQUEST', '本机更新请求超出大小限制。')
    payload = stream.read(length)
    try:
        if len(payload) != length:
            raise ValueError('truncated native message')
        return json.loads(payload.decode('utf-8'))
    except (ValueError, RecursionError) as error:
        raise UpdateError('INVALID_REQUEST', '本机更新请求格式无效。') from error


def write_message(stream, response):
    payload = json.dumps(response, ensure_ascii=False).encode('utf-8')
    stream.write(MESSAGE_LENGTH.pack(len(payload)) + payload)
    stream.flush()


@contextmanager
def host_lock(directory):
    with (directory / 'install.lock').open('a+b') as lock:
        try:
            if sys.platform == 'win32':
                import msvcrt
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            if error.errno in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
                raise UpdateError('BUSY', '另一个工作台正在更新 AEOMS，请稍后重试。') from error
            raise
        yield


def serve(origin, home):
    if sys.platform == 'win32':
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    try:
        config = json.loads((home / 'local-update.json').read_bytes())
        message = read_message(sys.stdin.buffer)
        with host_lock(home):
            response = handle_message(config, origin, message)
    except UpdateError as error:
        response = {'ok': False, 'code': error.code, 'message': str(error)}
    except (OSError, ValueError, RecursionError):
        response = {'ok': False, 'code': 'NOT_CONFIGURED', 'message': '请重新安装 AEOMS 本机更新助手。'}
    write_message(sys.stdout.buffer, response)


def write_config(path, value):
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as output:
        temp_path = Path(output.name)
        json.dump(value, output, ensure_ascii=False, indent=2)
        output.write('\n')
        output.flush()
        os.fsync(output.fileno())
    try:
        temp_path.replace(path)
    finally:
        temp_path.unlink(missing_ok=True)


def windows_launcher(program):
    command = program.replace('%', '%%')
    return ('@echo off\r\n@chcp 65001 >nul\r\n@setlocal DisableDelayedExpansion\r\n'
            f'@"{command}" -B -E -s "%~dp0aeoms_local_update.py" serve "%~1"\r\n')


def register_windows_host(registration, browsers=tuple(WINDOWS_BROWSERS)):
    import winreg
    if not browsers or not set(browsers).issubset(WINDOWS_BROWSERS):
        raise ValueError('请选择 Edge 或 Chrome。')
    for browser in dict.fromkeys(browsers):
        name = rf'SOFTWARE\{WINDOWS_BROWSERS[browser]}\NativeMessagingHosts\{HOST_NAME}'
        with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, name, 0, winreg.KEY_SET_VALUE) as key:
            winreg.SetValueEx(key, '', 0, winreg.REG_SZ, str(registration))


def bundled_host(directory, extension_id):
    # Extension is atomically replaced on update. The native host must survive that swap.
    updater = directory.parent / 'Updater'
    host = updater / extension_id
    if directory.name != 'Extension' or directory.resolve() != directory or host.resolve() != host:
        raise UpdateError('INVALID_TARGET', '请保留原有的 Extension 和 Updater 文件夹，不能使用链接。')
    for path in (updater, host):
        if path.is_symlink() or (path.exists() and not path.is_dir()):
            raise UpdateError('INVALID_TARGET', '更新助手目录不可用。')
    if host.exists():
        for entry in host.iterdir():
            if (not entry.is_file() or entry.is_symlink() or entry.stat().st_nlink > 1 or
                    getattr(entry.lstat(), 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
                raise UpdateError('INVALID_TARGET', '更新助手目录中存在链接或非普通文件。')
    return host


def install_host(directory, extension_id, channel, *, home=None, bundled=False, windows_browsers=tuple(WINDOWS_BROWSERS)):
    if sys.platform not in {'darwin', 'win32'}:
        raise UpdateError('UNSUPPORTED', '本机更新助手支持 Windows 和 macOS 上的 Edge 与 Chrome。')
    if sys.version_info < (3, 9):
        raise UpdateError('UNSUPPORTED', '安装本机更新助手需要 Python 3.9 或更新版本。')
    if bundled and directory.resolve() != directory:
        raise UpdateError('INVALID_TARGET', '插件目录不能是链接。')
    directory = directory.expanduser().resolve()
    if not EXTENSION_ID.fullmatch(extension_id) or path_id(directory) != extension_id:
        raise UpdateError('BINDING_MISMATCH', '目录与浏览器显示的扩展 ID 不一致，请核对后重试。')
    if sys.platform == 'win32':
        if not re.fullmatch(r'[A-Za-z]:', directory.drive):
            raise UpdateError('INVALID_TARGET', '请选择 Windows 本地磁盘上的插件目录。')
        default_local = (home or Path.home()) / 'AppData' / 'Local'
        local = Path(os.environ.get('LOCALAPPDATA', default_local)).resolve()
        host_directory = local / 'AEOMS' / 'EdgeLocalUpdate' / extension_id
    else:
        library = (home or Path.home()) / 'Library' / 'Application Support'
        edge_directory = library / ('Microsoft Edge' + CHANNELS[channel])
        host_directory = library / 'AEOMS' / 'EdgeLocalUpdate' / extension_id
        registrations = [edge_directory / 'NativeMessagingHosts' / (HOST_NAME + '.json')]
        if channel == 'stable':
            registrations.append(library / 'Google/Chrome/NativeMessagingHosts' / (HOST_NAME + '.json'))
    if bundled:
        host_directory = bundled_host(directory, extension_id)
    if sys.platform == 'win32':
        registrations = [host_directory / (HOST_NAME + '.json')]
    if any(path.resolve().is_relative_to(directory) for path in [host_directory, *registrations]):
        raise UpdateError('INVALID_TARGET', '本机更新助手必须与插件安装目录分开。')
    if sys.platform != 'win32' or not windows_swap_journal(directory).exists():
        installed_version(directory)
    host_directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    for path in registrations:
        path.parent.mkdir(parents=True, exist_ok=True)
    with host_lock(host_directory):
        if sys.platform == 'win32':
            recover_interrupted_windows_swap(directory)
        installed_version(directory)
        modules = ('aeoms_local_update.py', 'aeoms_update_package.py', 'package_release.py')
        for name in modules:
            source = Path(__file__).with_name(name)
            target = host_directory / name
            if source.resolve() != target.resolve():
                shutil.copyfile(source, target)
                target.chmod(0o600)
        config = {'extensionDirectory': str(directory), 'extensionId': extension_id}
        if bundled:
            config['bundle'] = True
        write_config(host_directory / 'local-update.json', config)
        if sys.platform == 'win32':
            launcher = host_directory / 'launch.cmd'
            python = Path(sys.executable)
            if python.name.lower() == 'pythonw.exe':
                python = python.with_name('python.exe')
            launcher.write_bytes(windows_launcher(str(python)).encode('utf-8'))
        else:
            launcher = host_directory / 'launch'
            program = shlex.quote(sys.executable)
            script = shlex.quote(str(host_directory / modules[0]))
            launcher.write_text(f'#!/bin/sh\nexec {program} -B -E -s {script} serve "$@"\n', encoding='utf-8')
        launcher.chmod(0o700)
        manifest = {
            'name': HOST_NAME, 'description': 'AEOMS local updates', 'path': str(launcher),
            'type': 'stdio', 'allowed_origins': [f'chrome-extension://{extension_id}/'],
        }
        for path in registrations:
            write_config(path, manifest)
        if sys.platform == 'win32':
            register_windows_host(registrations[0], windows_browsers)
    return registrations[0]


def enable_bundle(*, home=None):
    updater = Path(__file__).resolve().parents[1]
    if updater.name != 'Updater' or Path(__file__).parent.name != 'tools':
        raise UpdateError('INVALID_TARGET', '请完整解压一体化 ZIP 后，从 AEOMS 文件夹中启用一键更新。')
    directory = updater.parent / 'Extension'
    install_host(directory, path_id(directory), 'stable', home=home, bundled=True)
    return directory


def main(arguments):
    if arguments and arguments[0] == 'serve':
        serve(arguments[1] if len(arguments) == 2 else '', Path(__file__).resolve().parent)
        return
    parser = argparse.ArgumentParser(description='为解压版 AEOMS 安装 Edge 和 Chrome 本机更新助手。')
    commands = parser.add_subparsers(dest='operation', required=True)
    commands.add_parser('enable', help='启用一体化 ZIP 中的更新助手')
    install = commands.add_parser('install', help='绑定已有的插件安装目录')
    install.add_argument('--extension-directory', type=Path, required=True)
    install.add_argument('--extension-id', required=True)
    install.add_argument('--channel', choices=CHANNELS, default='stable')
    options = parser.parse_args(arguments)
    try:
        if options.operation == 'enable':
            directory = enable_bundle()
            print('已为当前用户的 Edge 和 Chrome 启用更新助手。请在浏览器中加载以下文件夹：')
            print(directory)
            print('首次点击工作台版本号时，请按浏览器提示授权。')
            return
        install_host(options.extension_directory, options.extension_id, options.channel)
    except (OSError, UpdateError) as error:
        parser.exit(1, str(error) + '\n')
    print('AEOMS 本机更新助手已安装。请在工作台的「连接设置」检查助手连接。')


if __name__ == '__main__':
    main(sys.argv[1:])
