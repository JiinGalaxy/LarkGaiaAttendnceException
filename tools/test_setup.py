import json
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from aeoms_setup import (CRX_ID, choose_target, finish_mac_install, mac_shortcut, setup,
                         setup_windows, windows_browser_mode)
from aeoms_local_update import UpdateError, path_id
from package_release import UPDATE_URL
from test_local_update import create_extension


class SetupTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.root = self.home / 'AEOMS'
        self.crx = self.home / 'signed.crx'
        self.crx.write_bytes(b'fixture')
        self.app = self.root / 'Setup/0.5.17/AEOMS.app'

    def bind(self, name, version='0.5.15'):
        folder = self.home / name
        create_extension(folder, version)
        key = path_id(folder)
        config = self.root / 'EdgeLocalUpdate' / key / 'local-update.json'
        config.parent.mkdir(parents=True)
        config.write_text(json.dumps({'extensionDirectory': str(folder), 'extensionId': key}))
        return folder

    def test_fresh_install_repeat_and_conflict(self):
        with patch('aeoms_setup.write_verified_release',
                   side_effect=lambda _, v, folder: create_extension(folder, v)), patch('aeoms_setup.install_host') as host:
            target = setup(self.root, self.crx, '0.5.16', home=self.home)
            self.assertEqual(target, self.home / 'Applications/AEOMS/Extension')
            self.assertFalse((self.root / 'Extension').exists())
            host.assert_called_once_with(target, path_id(target), 'stable', home=self.home)
            self.assertEqual(setup(self.root, self.crx, '0.5.16', home=self.home), target)
            (target / 'dashboard.mjs').write_text('changed')
            with self.assertRaises(UpdateError):
                setup(self.root, self.crx, '0.5.16', home=self.home)
            self.assertEqual((target / 'dashboard.mjs').read_text(), 'changed')

    def test_mac_preserves_bound_library_install_and_browser_id(self):
        self.root = self.home / 'Library/Application Support/AEOMS'
        self.root.mkdir(parents=True)
        original = self.bind('Library/Application Support/AEOMS/Extension', '0.5.18')
        with patch('aeoms_setup.install_update') as update, patch('aeoms_setup.install_host') as host:
            self.assertEqual(setup(self.root, self.crx, '0.5.19', home=self.home), original)
        self.assertEqual(update.call_args.args, (original, '0.5.18', '0.5.19'))
        host.assert_called_once_with(original, path_id(original), 'stable', home=self.home)
        self.assertFalse((self.home / 'Applications/AEOMS').exists())

    def test_mac_rejects_redirected_applications_folder(self):
        (self.home / 'Applications').symlink_to(self.home, target_is_directory=True)
        with patch('aeoms_setup.install_host') as host, self.assertRaisesRegex(UpdateError, '符号链接'):
            setup(self.root, self.crx, '0.5.19', home=self.home)
        host.assert_not_called()
        self.assertFalse((self.root / 'Extension').exists())

    def test_reuses_one_binding_and_refuses_multiple(self):
        target = self.bind('原安装 目录')
        self.assertEqual(choose_target(self.root), target)
        self.bind('Other')
        with self.assertRaises(UpdateError):
            choose_target(self.root)

    def test_host_not_registered_for_invalid_package(self):
        with patch('aeoms_setup.install_host') as host, self.assertRaises(ValueError):
            setup(self.root, self.crx, '0.5.16', home=self.home)
        host.assert_not_called()
        self.assertFalse((self.home / 'Applications/AEOMS/Extension').exists())

    def test_no_downgrade_or_unrelated_overwrite(self):
        folder = self.bind('newer', '0.5.17')
        with self.assertRaises(UpdateError):
            setup(self.root, self.crx, '0.5.16', home=self.home)
        self.assertEqual((folder / 'dashboard.mjs').read_text(), '0.5.17')
        (folder / 'unrelated.txt').touch()
        with self.assertRaises(UpdateError):
            setup(self.root, self.crx, '0.5.18', home=self.home)
        self.assertTrue((folder / 'unrelated.txt').exists())

    def test_shortcut_does_not_replace_existing_application(self):
        app = self.home / 'AEOMS.app'
        app.mkdir()
        mac_shortcut(self.home, 'a'*32, self.app)
        self.assertFalse(list(app.iterdir()))

    def test_mac_shortcut_migrates_only_exact_legacy_app_and_same_id(self):
        app = self.home / 'AEOMS.app'
        exe = app / 'Contents/MacOS/AEOMS'
        exe.parent.mkdir(parents=True)
        (app / 'Contents/Info.plist').write_bytes(plistlib.dumps({
            'CFBundleIdentifier': 'com.aeoms.workbench', 'CFBundleExecutable': 'AEOMS',
            'CFBundleName': 'AEOMS', 'CFBundlePackageType': 'APPL', 'LSUIElement': True,
        }))
        ext = 'a' * 32
        exe.write_text('#!/bin/sh\nexec /usr/bin/open -a "Microsoft Edge" '
                       f'"chrome-extension://{ext}/dashboard.html"\n')
        mac_shortcut(self.home, 'b' * 32, self.app)
        self.assertFalse(app.is_symlink())
        (app / 'custom.txt').touch()
        mac_shortcut(self.home, ext, self.app)
        self.assertTrue((app / 'custom.txt').exists())
        (app / 'custom.txt').unlink()
        self.app.mkdir(parents=True)
        mac_shortcut(self.home, ext, self.app)
        self.assertEqual(app.readlink(), self.app)
        upgraded = self.root / 'Setup/0.5.18/AEOMS.app'
        mac_shortcut(self.home, ext, upgraded)
        self.assertEqual(app.readlink(), upgraded)

    def test_mac_reinstall_exposes_original_binding_in_personal_applications(self):
        target = self.bind('原目录')
        folder = self.home / 'Applications/AEOMS'
        (self.home / 'Desktop').mkdir()
        self.app.mkdir(parents=True)
        upgraded = self.root / 'Setup/0.5.19/AEOMS.app'
        upgraded.mkdir(parents=True)
        with patch('aeoms_setup.subprocess.run') as run:
            finish_mac_install(target, self.app, home=self.home)
            finish_mac_install(target, upgraded, home=self.home)
        self.assertEqual((folder / 'Extension').readlink(), target)
        self.assertEqual((folder / 'AEOMS.app').readlink(), upgraded)
        self.assertEqual((self.home / 'Desktop/AEOMS.app').readlink(), upgraded)
        self.assertEqual(choose_target(self.root, home=self.home), target)
        self.assertEqual(run.call_args_list[0].args[0], ['/usr/bin/open', '-R', str(target)])
        self.assertEqual(run.call_args_list[1].args[0], ['/usr/bin/open', '-n', str(self.app), '--args', '--setup'])

    def test_mac_fresh_install_keeps_real_extension_next_to_launcher(self):
        folder = self.home / 'Applications/AEOMS'
        folder.mkdir(parents=True)
        target = self.bind('Applications/AEOMS/Extension')
        self.app.mkdir(parents=True)
        with patch('aeoms_setup.subprocess.run'):
            finish_mac_install(target, self.app, home=self.home)
        self.assertFalse(target.is_symlink())
        self.assertTrue((target / 'manifest.json').is_file())
        self.assertEqual((folder / 'AEOMS.app').readlink(), self.app)

    def test_mac_shortcuts_leave_existing_files_and_redirected_folders_alone(self):
        target = self.bind('原目录')
        folder = self.home / 'Applications/AEOMS'
        folder.mkdir(parents=True)
        (folder / 'Extension').write_text('unrelated')
        (folder / 'AEOMS.app').mkdir()
        with patch('aeoms_setup.subprocess.run'):
            finish_mac_install(target, self.app, home=self.home)
            self.assertEqual((folder / 'Extension').read_text(), 'unrelated')
            self.assertFalse((folder / 'AEOMS.app').is_symlink())
            folder.rename(self.home / 'other')
            folder.symlink_to(target, target_is_directory=True)
            finish_mac_install(target, self.app, home=self.home)
        self.assertFalse((target / 'AEOMS.app').is_symlink())
        self.assertFalse((target / 'Extension').is_symlink())

    @unittest.skipUnless(sys.platform == 'darwin', 'macOS browser selection')
    def test_mac_browser_destinations_and_binding(self):
        test = self.home / 'main.swift'
        test.write_text(r'''
import Foundation
let root = URL(fileURLWithPath: CommandLine.arguments[1])
precondition(Browser.installed { _ in false }.isEmpty)
precondition(Browser.installed { _ in true } == [.edge, .chrome])
precondition(Browser.installed { $0 == "com.google.Chrome" } == [.chrome])
precondition(Browser.installed { $0 == "com.microsoft.edgemac" } == [.edge])
precondition(Browser.chrome.extensions == "chrome://extensions/")
precondition(Browser.edge.extensions == "edge://extensions/")
for browser in Browser.allCases {
    precondition(browser.dashboard(in: root)?.absoluteString == CommandLine.arguments[2])
}
precondition(Browser.chrome.dashboard(in: root.appendingPathComponent("invalid")) == nil)
''')
        from aeoms_local_update import HOST_NAME, install_host
        target = self.bind('扩展')
        install_host(target, path_id(target), 'stable', home=self.home)
        support = self.home / 'Library/Application Support'
        invalid = support / 'invalid/Google/Chrome/NativeMessagingHosts'
        invalid.mkdir(parents=True)
        (invalid / (HOST_NAME + '.json')).write_text('{"allowed_origins":["https://example.com/"]}')
        exe = self.home / 'browser-test'
        subprocess.run(['xcrun', 'swiftc', str(Path(__file__).parent / 'setup/Browser.swift'),
                        str(test), '-o', str(exe)], check=True)
        subprocess.run([str(exe), str(support), f'chrome-extension://{path_id(target)}/dashboard.html'], check=True)

    def test_windows_folder_overrides_previous_binding(self):
        previous = self.bind('旧目录')
        with patch('aeoms_setup.write_verified_release',
                   side_effect=lambda _, v, folder: create_extension(folder, v)), patch('aeoms_setup.install_host') as host:
            target = setup(self.root, self.crx, '0.5.16', selected_root=True)
            self.assertEqual(target, self.root / 'Extension')
            self.assertEqual((previous / 'dashboard.mjs').read_text(), '0.5.15')
            host.assert_called_once_with(target, path_id(target), 'stable', home=None)
            self.assertEqual(setup(self.root, self.crx, '0.5.16', selected_root=True), target)

    def test_windows_selection_and_mixed_deployment(self):
        bundle = self.root / 'Setup' / '0.5.17'
        bundle.mkdir(parents=True)
        target = self.root / 'Extension'
        for modes in ({'Edge': 'local'}, {'Chrome': 'local'}, {'Edge': 'local', 'Chrome': 'local'},
                      {'Edge': 'managed', 'Chrome': 'local'}, {'Chrome': 'managed', 'Edge': 'local'},
                      {'Edge': 'managed', 'Chrome': 'managed'}):
            with self.subTest(modes=modes), patch('aeoms_setup.windows_browser_mode', side_effect=modes.get), \
                    patch('aeoms_setup.setup', return_value=target) as install:
                setup_windows(self.root, bundle, '0.5.17', list(modes))
                fields = (bundle / 'binding.ini').read_text(encoding='utf-16').splitlines()
                self.assertEqual(fields[0], '[AEOMS]')
                actual = dict(line.split('=', 1) for line in fields[1:])
                local = tuple(browser for browser, mode in modes.items() if mode == 'local')
                expected = {}
                if local:
                    install.assert_called_once()
                    self.assertEqual(install.call_args.kwargs['windows_browsers'], local)
                    self.assertTrue(install.call_args.kwargs['selected_root'])
                    expected['Path'] = str(target)
                else:
                    install.assert_not_called()
                for name, mode in modes.items():
                    expected[name + 'Mode'] = mode
                    expected[name + 'ID'] = CRX_ID if mode == 'managed' else path_id(target)
                self.assertEqual(actual, expected)

    def test_windows_invalid_selection_does_not_install(self):
        with patch('aeoms_setup.setup') as install:
            for browsers in ([], ['Unknown'], ['Edge', 'Other']):
                with self.assertRaises(UpdateError):
                    setup_windows(self.root, self.root, '0.5.17', browsers)
            install.assert_not_called()
        self.assertFalse(self.root.exists())

    def test_windows_it_template_matches_release_and_is_read_only(self):
        project = Path(__file__).resolve().parents[1]
        policy = (project / 'docs/windows-extension-settings.json').read_text(encoding='utf-8')
        self.assertEqual(json.loads(policy), {CRX_ID: {'installation_mode': 'normal_installed',
                                                       'update_url': UPDATE_URL}})
        self.assertIn(f'appid="{CRX_ID}"', (project / 'releases/update.xml').read_text())
        for browser, vendor in [('Edge', r'Microsoft\Edge'), ('Chrome', r'Google\Chrome')]:
            registry = MagicMock()
            with self.subTest(browser=browser), patch.dict(sys.modules, {'winreg': registry}):
                registry.QueryValueEx.side_effect = [FileNotFoundError(), (policy, 1)]
                self.assertEqual(windows_browser_mode(browser), 'managed')
                registry.OpenKey.assert_called_with(registry.HKEY_CURRENT_USER, rf'SOFTWARE\Policies\{vendor}')
                registry.OpenKey.side_effect = FileNotFoundError()
                self.assertEqual(windows_browser_mode(browser), 'local')
                registry.SetValueEx.assert_not_called()
                registry.CreateKeyEx.assert_not_called()

    def test_windows_blocked_or_invalid_policy_does_not_fall_back_to_local(self):
        registry = MagicMock()
        with patch.dict(sys.modules, {'winreg': registry}), patch('aeoms_setup.setup') as install:
            for value in ('[', '[]', '{"*":{"installation_mode":"blocked"}}',
                          json.dumps({CRX_ID: {'installation_mode': 'removed'}}),
                          json.dumps({CRX_ID: {'installation_mode': 'normal_installed', 'update_url': 'other'}})):
                registry.QueryValueEx.return_value = (value, 1)
                with self.assertRaises(UpdateError):
                    setup_windows(self.root, self.root, '0.5.17', ['Edge'])
            install.assert_not_called()
