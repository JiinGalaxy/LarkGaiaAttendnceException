import io
import json
from pathlib import Path, PureWindowsPath
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch
from urllib.request import Request

from aeoms_local_update import (
    HOST_NAME, MAX_MESSAGE_BYTES, ReleaseRedirect, UpdateError, download_release, enable_bundle, handle_message,
    install_host, install_update, path_id, read_message, recover_interrupted_windows_swap,
    register_windows_host, swap_windows_directories, windows_launcher, windows_swap_journal, write_message,
)


def create_extension(directory, version):
    directory.mkdir(exist_ok=True)
    files = ('dashboard.html', 'dashboard.mjs', 'background.mjs', 'options.html', 'extension-update.mjs')
    for name in files:
        (directory / name).write_text(version, encoding='utf-8')
    (directory / 'manifest.json').write_text(json.dumps({
        'manifest_version': 3, 'name': 'AEOMS 飞书盖亚考勤异常处理工具', 'version': version,
    }), encoding='utf-8')


class LocalUpdaterTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.parent = Path(temporary.name).resolve()
        self.extension = self.parent / 'Edge AEOMS'
        create_extension(self.extension, '0.5.7')
        self.extension_id = path_id(self.extension)
        self.origin = f'chrome-extension://{self.extension_id}/'
        self.config = {'extensionDirectory': str(self.extension), 'extensionId': self.extension_id}

    @unittest.skipUnless(sys.platform == 'darwin', 'macOS browser registration')
    def test_zip_uses_sibling_host_and_survives_an_update(self):
        folder = self.parent / '测试 路径' / 'AEOMS'
        tools = folder / 'Updater/tools'
        tools.mkdir(parents=True)
        for module in ('aeoms_local_update.py', 'aeoms_update_package.py', 'package_release.py'):
            (tools / module).write_bytes(Path(__file__).with_name(module).read_bytes())
        directory = folder / 'Extension'
        create_extension(directory, '0.5.7')
        home = self.parent / 'home'
        extension_id = path_id(directory)
        host = folder / 'Updater' / extension_id
        with patch('aeoms_local_update.__file__', str(tools / 'aeoms_local_update.py')):
            self.assertEqual(enable_bundle(home=home), directory)
            install_update(directory, '0.5.7', '0.5.8', download=self.fake_download, unpack=self.fake_unpack)
            self.assertEqual(enable_bundle(home=home), directory)
        config = json.loads((host / 'local-update.json').read_bytes())
        result = handle_message(config, f'chrome-extension://{extension_id}/', {'operation': 'macLocation'})
        self.assertEqual(result, {'ok': True, 'version': '0.5.8', 'location': 'bundle'})
        for browser in ('Microsoft Edge', 'Google/Chrome'):
            path = home / 'Library/Application Support' / browser / 'NativeMessagingHosts' / (HOST_NAME + '.json')
            manifest = json.loads(path.read_bytes())
            self.assertEqual(manifest['path'], str(host / 'launch'))
            self.assertEqual(manifest['allowed_origins'], [f'chrome-extension://{extension_id}/'])

    @unittest.skipUnless(sys.platform == 'darwin', 'simulate a Windows drive on a test Mac')
    def test_windows_bundle_binds_only_the_selected_browser_and_uses_local_runtime(self):
        directory = self.parent / 'Extension'
        create_extension(directory, '0.5.7')
        python = str(self.parent / 'Updater/runtime/python.exe')
        with patch('aeoms_local_update.sys.platform', 'win32'), patch('aeoms_local_update.sys.executable', python), \
                patch.object(type(directory), 'drive', 'D:'), patch('aeoms_local_update.host_lock'), \
                patch('aeoms_local_update.register_windows_host') as register:
            extension_id = path_id(directory)
            registration = install_host(directory, extension_id, 'stable', bundled=True, windows_browsers=('Chrome',))
        host = self.parent / 'Updater' / extension_id
        self.assertEqual(registration, host / (HOST_NAME + '.json'))
        register.assert_called_once_with(registration, ('Chrome',))
        self.assertIn(python, (host / 'launch.cmd').read_text())
        self.assertEqual(json.loads(registration.read_bytes())['path'], str(host / 'launch.cmd'))

    @unittest.skipUnless(sys.platform == 'darwin', 'macOS browser registration')
    def test_rejects_redirected_bundle_before_registration(self):
        target = self.parent / 'Extension'
        create_extension(target, '0.5.7')
        directory = self.parent / 'Updater'
        directory.symlink_to(self.extension)
        with self.assertRaises(UpdateError):
            install_host(target, path_id(target), 'stable', bundled=True, home=self.parent)
        directory.unlink()
        host = directory / path_id(target)
        host.mkdir(parents=True)
        (host / 'launch').symlink_to(target / 'dashboard.mjs')
        with self.assertRaises(UpdateError):
            install_host(target, path_id(target), 'stable', bundled=True, home=self.parent)
        self.assertEqual((target / 'dashboard.mjs').read_text(), '0.5.7')

    def backups(self):
        return list(self.parent.glob('.aeoms-update-*'))

    def fake_download(self, version):
        self.assertEqual(version, '0.5.8')
        return b'signed release'

    def fake_unpack(self, artifact, version, destination):
        self.assertEqual(artifact, b'signed release')
        self.assertEqual(version, '0.5.8')
        self.assertEqual(list(destination.iterdir()), [])
        create_extension(destination, version)

    def update(self, current='0.5.7', desired='0.5.8', unpack=None):
        return install_update(self.extension, current, desired,
                              download=self.fake_download, unpack=unpack or self.fake_unpack)

    @unittest.skipUnless(sys.platform == 'darwin', 'macOS atomic directory exchange')
    def test_switches_verified_files_at_the_same_path_and_keeps_original(self):
        self.assertEqual(self.update(), '0.5.8')
        self.assertEqual(path_id(self.extension), self.extension_id)
        self.assertEqual((self.extension / 'dashboard.mjs').read_text(), '0.5.8')
        backup, = self.backups()
        self.assertEqual((backup / 'dashboard.mjs').read_text(), '0.5.7')

    def test_signature_failure_keeps_the_previous_installation(self):
        def reject_release(_artifact, _version, destination):
            (destination / 'partial').write_text('test')
            raise ValueError('bad signature')
        with self.assertRaisesRegex(UpdateError, '签名'):
            self.update(unpack=reject_release)
        self.assertEqual(self.backups(), [])
        self.assertEqual((self.extension / 'dashboard.mjs').read_text(), '0.5.7')

    def test_recovers_after_swap_before_reload_only_if_files_match_a_verified_release(self):
        create_extension(self.extension, '0.5.8')
        self.assertEqual(self.update(), '0.5.8')
        self.assertEqual(self.backups(), [])
        (self.extension / 'dashboard.mjs').write_text('other content')
        with self.assertRaisesRegex(UpdateError, '不一致'):
            self.update()
        self.assertEqual((self.extension / 'dashboard.mjs').read_text(), 'other content')

    def test_refuses_source_checkouts_unrelated_files_and_stale_versions(self):
        documents = self.extension / 'README.md'
        documents.touch()
        self.assertFalse(handle_message(self.config, self.origin, {'operation': 'status'})['ok'])
        documents.unlink()
        (self.extension / 'dashboard.mjs').unlink()
        (self.extension / 'dashboard.mjs').symlink_to(self.extension / 'background.mjs')
        self.assertFalse(handle_message(self.config, self.origin, {'operation': 'status'})['ok'])
        (self.extension / 'dashboard.mjs').unlink()
        create_extension(self.extension, '0.5.7')
        with self.assertRaises(UpdateError):
            self.update(current='0.5.6')
        with self.assertRaises(UpdateError):
            self.update(desired='0.5.6')

    def test_mac_location_checks_only_enrolled_path_and_never_returns_it(self):
        message = {'operation': 'macLocation'}
        with patch('sys.platform', 'darwin'), patch('pathlib.Path.home', return_value=self.parent):
            expected = {'ok': True, 'version': '0.5.7', 'location': 'legacy'}
            self.assertEqual(handle_message(self.config, self.origin, message), expected)
            target = self.parent / 'Applications/AEOMS/Extension'
            target.parent.mkdir(parents=True)
            create_extension(target, '0.5.7')
            config = {'extensionDirectory': str(target), 'extensionId': path_id(target)}
            origin = 'chrome-extension://' + path_id(target) + '/'
            self.assertEqual(handle_message(config, origin, message), {**expected, 'location': 'applications'})
            self.assertFalse(handle_message(config, self.origin, message)['ok'])
            self.assertFalse(handle_message(config, origin, {**message, 'path': str(target)})['ok'])
            target.rename(self.parent / 'moved')
            target.symlink_to(self.extension)
            self.assertFalse(handle_message(config, origin, message)['ok'])
        with patch('sys.platform', 'win32'):
            self.assertFalse(handle_message(self.config, self.origin, message)['ok'])

    def test_status_and_install_accept_only_the_enrolled_origin_and_exact_commands(self):
        status = {'operation': 'status'}
        self.assertEqual(handle_message(self.config, self.origin, status), {'ok': True, 'version': '0.5.7'})
        self.assertFalse(handle_message(self.config, 'chrome-extension://' + 'a' * 32 + '/', status)['ok'])
        self.assertFalse(handle_message(self.config, self.origin, {**status, 'path': '/tmp'})['ok'])
        self.assertFalse(handle_message(self.config, self.origin, {'operation': 'exec'})['ok'])
        self.assertFalse(handle_message({**self.config, 'extensionDirectory': str(self.parent)}, self.origin, status)['ok'])
        install = {'operation': 'install', 'currentVersion': '0.5.7', 'version': '0.5.8'}
        def apply(directory, current, requested):
            self.assertEqual((directory, current, requested), (self.extension, '0.5.7', '0.5.8'))
            return requested
        self.assertEqual(handle_message(self.config, self.origin, install, install=apply),
                         {'ok': True, 'version': '0.5.8'})

    def test_native_protocol_rejects_oversized_or_truncated_messages(self):
        native = io.BytesIO()
        write_message(native, {'operation': 'status'})
        native.seek(0)
        self.assertEqual(read_message(native), {'operation': 'status'})
        for payload in (struct.pack('=I', MAX_MESSAGE_BYTES + 1), struct.pack('=I', 3) + b'{', b'xx'):
            with self.subTest(payload=payload), self.assertRaises(UpdateError):
                read_message(io.BytesIO(payload))

    def test_download_has_fixed_release_path_and_rejects_untrusted_redirects(self):
        request = Request('https://github.com/example')
        handler = ReleaseRedirect()
        trusted = 'https://release-assets.githubusercontent.com/github-production-release-asset/test'
        self.assertEqual(handler.redirect_request(request, None, 302, 'Found', {}, trusted).full_url, trusted)
        for url in ('http://release-assets.githubusercontent.com/a', 'https://example.test/a',
                    'https://x@release-assets.githubusercontent.com/a', 'https://release-assets.githubusercontent.com:80/a'):
            with self.subTest(url=url), self.assertRaises(UpdateError):
                handler.redirect_request(request, None, 302, 'Found', {}, url)
        with self.assertRaises(UpdateError):
            download_release('../v0.5.8')

    def test_windows_ids_hash_the_utf16_path_with_an_uppercase_drive_letter(self):
        expected = 'gneilgllbdkcncdfoafehnffeiegeplg'
        self.assertEqual(path_id(PureWindowsPath(r'c:\Users\测试\AEOMS'), platform='win32'), expected)
        self.assertEqual(path_id(PureWindowsPath(r'C:\Users\测试\AEOMS'), platform='win32'), expected)
        self.assertNotEqual(path_id(PureWindowsPath(r'C:\users\测试\AEOMS'), platform='win32'), expected)

    def test_windows_registers_one_absolute_manifest_in_the_current_user_registry(self):
        winreg = MagicMock()
        manifest = PureWindowsPath(r'C:\Users\测试\AppData\Local\AEOMS\host.json')
        with patch.dict(sys.modules, {'winreg': winreg}):
            register_windows_host(manifest)
        self.assertEqual([call.args for call in winreg.CreateKeyEx.call_args_list], [
            (winreg.HKEY_CURRENT_USER, rf'SOFTWARE\{browser}\NativeMessagingHosts\com.aeoms.local_update',
             0, winreg.KEY_SET_VALUE) for browser in (r'Microsoft\Edge', r'Google\Chrome')
        ])
        self.assertEqual(winreg.SetValueEx.call_count, 2)
        for call in winreg.SetValueEx.call_args_list:
            self.assertEqual(call.args, (winreg.CreateKeyEx.return_value.__enter__.return_value,
                                         '', 0, winreg.REG_SZ, str(manifest)))
        launcher = windows_launcher(r'C:\Users\测试%开发!\python.exe')
        self.assertIn('@chcp 65001 >nul', launcher)
        self.assertIn('DisableDelayedExpansion', launcher)
        self.assertIn(r'"C:\Users\测试%%开发!\python.exe"', launcher)
        self.assertIn('"%~dp0aeoms_local_update.py" serve "%~1"', launcher)

    def test_windows_helper_touches_only_selected_browser_keys(self):
        for name, suffix in [('Edge', r'Microsoft\Edge'), ('Chrome', r'Google\Chrome')]:
            winreg = MagicMock()
            with self.subTest(browser=name), patch.dict(sys.modules, {'winreg': winreg}):
                register_windows_host('host.json', (name,))
                winreg.CreateKeyEx.assert_called_once_with(
                    winreg.HKEY_CURRENT_USER, rf'SOFTWARE\{suffix}\NativeMessagingHosts\{HOST_NAME}',
                    0, winreg.KEY_SET_VALUE)
                for invalid in ((), ('Edge', 'Other')):
                    with self.assertRaises(ValueError):
                        register_windows_host('host.json', invalid)
                self.assertEqual(winreg.SetValueEx.call_count, 1)

    def test_windows_install_rolls_back_if_the_second_move_is_blocked(self):
        stage = self.parent / f'.aeoms-update-{self.extension_id}-fixture'
        create_extension(stage, '0.5.8')
        rename = Path.rename
        def fail_stage_move(path, target):
            if path == stage:
                raise PermissionError('simulated sharing violation')
            return rename(path, target)
        with patch.object(Path, 'rename', fail_stage_move), self.assertRaises(PermissionError):
            swap_windows_directories(self.extension, stage)
        self.assertEqual((self.extension / 'dashboard.mjs').read_text(), '0.5.7')
        self.assertFalse(windows_swap_journal(self.extension).exists())

    def test_windows_install_retains_the_old_folder_after_success(self):
        stage = self.parent / f'.aeoms-update-{self.extension_id}-fixture'
        create_extension(stage, '0.5.8')
        swap_windows_directories(self.extension, stage)
        self.assertEqual((self.extension / 'dashboard.mjs').read_text(), '0.5.8')
        backup = stage.with_name(stage.name + '-original')
        self.assertEqual((backup / 'dashboard.mjs').read_text(), '0.5.7')
        self.assertFalse(windows_swap_journal(self.extension).exists())

    def test_windows_recovery_restores_backup_after_interrupted_move(self):
        stage = self.parent / f'.aeoms-update-{self.extension_id}-fixture'
        create_extension(stage, '0.5.8')
        backup = stage.with_name(stage.name + '-original')
        journal = windows_swap_journal(self.extension)
        journal.write_text(json.dumps({'backup': backup.name}))
        self.extension.rename(backup)
        recover_interrupted_windows_swap(self.extension)
        self.assertEqual((self.extension / 'dashboard.mjs').read_text(), '0.5.7')
        self.assertTrue(stage.is_dir())
        self.assertFalse(journal.exists())

    @unittest.skipUnless(sys.platform == 'darwin', 'macOS Edge host registration')
    def test_enrollment_copies_only_runtime_modules_and_binds_one_id(self):
        home = self.parent / 'home'
        home.mkdir()
        with self.assertRaises(UpdateError):
            install_host(self.extension, 'a' * 32, 'stable', home=home)
        registered = install_host(self.extension, self.extension_id, 'stable', home=home)
        self.assertEqual(registered.relative_to(home).as_posix(),
                         f'Library/Application Support/Microsoft Edge/NativeMessagingHosts/{HOST_NAME}.json')
        manifest = json.loads(registered.read_text())
        self.assertEqual(manifest['allowed_origins'], [self.origin])
        chrome = home / 'Library/Application Support/Google/Chrome/NativeMessagingHosts' / (HOST_NAME + '.json')
        self.assertEqual(json.loads(chrome.read_text()), manifest)
        alternate = home / 'beta-only'
        install_host(self.extension, self.extension_id, 'beta', home=alternate)
        self.assertFalse((alternate / chrome.relative_to(home)).exists())
        launcher = Path(manifest['path'])
        self.assertTrue(launcher.is_file())
        self.assertTrue(launcher.stat().st_mode & 0o100)
        self.assertTrue((launcher.parent / 'aeoms_update_package.py').is_file())
        self.assertTrue((launcher.parent / 'package_release.py').is_file())
        self.assertFalse(launcher.is_relative_to(self.extension))
        request = io.BytesIO()
        write_message(request, {'operation': 'status'})
        response = subprocess.run([str(launcher), self.origin], input=request.getvalue(),
                                  capture_output=True, check=True, timeout=5)
        self.assertEqual(read_message(io.BytesIO(response.stdout)), {'ok': True, 'version': '0.5.7'})


if __name__ == '__main__':
    unittest.main()
