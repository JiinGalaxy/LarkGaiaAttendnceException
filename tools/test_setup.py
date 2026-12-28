import json
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from aeoms_setup import (CRX_ID, finish_mac_install, setup,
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
        self.folder = self.home / 'Applications/AEOMS'
        self.target = self.folder / 'Extension'
        self.app = self.crx.parent / 'AEOMS.app'
        self.launcher = self.folder / 'AEOMS.app'
        contents = self.app / 'Contents'
        (contents / 'MacOS').mkdir(parents=True)
        binary = contents / 'MacOS/AEOMS'
        binary.write_bytes(b'launcher')
        binary.chmod(0o755)
        (contents / '_CodeSignature').mkdir()
        (contents / '_CodeSignature/CodeResources').touch()
        (contents / 'Info.plist').write_bytes(plistlib.dumps({
            'CFBundleIdentifier': 'com.aeoms.workbench', 'CFBundleExecutable': 'AEOMS',
            'CFBundleVersion': '0.5.16',
        }))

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
            host.assert_called_once_with(target, path_id(target), 'stable', bundled=True, home=self.home)
            self.assertEqual(setup(self.root, self.crx, '0.5.16', home=self.home), target)
            (target / 'dashboard.mjs').write_text('changed')
            with self.assertRaises(UpdateError):
                setup(self.root, self.crx, '0.5.16', home=self.home)
            self.assertEqual((target / 'dashboard.mjs').read_text(), 'changed')

    def install_mac(self):
        with patch('aeoms_setup.write_verified_release',
                   side_effect=lambda _, v, folder: create_extension(folder, v)):
            return setup(self.root, self.crx, '0.5.16', home=self.home)

    def assert_physical_install(self):
        for path in (self.target, self.launcher):
            self.assertEqual(path.resolve(strict=True), path)
            self.assertFalse(any(item.is_symlink() for item in path.rglob('*')))
        self.assertEqual((self.target / 'dashboard.mjs').read_text(), '0.5.16')
        self.assertEqual((self.launcher / 'Contents/MacOS/AEOMS').read_bytes(), b'launcher')
        self.assertFalse((self.home / 'Desktop/AEOMS.app').is_symlink())

    def legacy_links(self):
        (self.home / 'Downloads').mkdir()
        original = self.bind('Downloads/原目录')
        self.folder.mkdir(parents=True)
        self.target.symlink_to(original, target_is_directory=True)
        self.launcher.symlink_to(self.root / 'Setup/0.5.15/AEOMS.app', target_is_directory=True)
        return original

    def test_mac_replaces_known_links_without_writing_through_to_downloads(self):
        original = self.legacy_links()
        with patch('aeoms_setup.install_host') as host:
            self.assertEqual(self.install_mac(), self.target)
            host.assert_called_once_with(self.target, path_id(self.target), 'stable', bundled=True, home=self.home)
            self.assertEqual((original / 'dashboard.mjs').read_text(), '0.5.15')
            shutil.rmtree(original)
            self.assert_physical_install()
            self.assertEqual(self.install_mac(), self.target)
            self.assert_physical_install()

    def test_mac_migrates_broken_links_after_downloads_cleanup(self):
        original = self.legacy_links()
        shutil.rmtree(original)
        with patch('aeoms_setup.install_host'):
            self.install_mac()
        self.assert_physical_install()

    def test_mac_uses_fixed_location_even_with_multiple_old_bindings(self):
        old = self.bind('旧目录')
        self.bind('other')
        with patch('aeoms_setup.install_host') as host:
            self.assertEqual(self.install_mac(), self.target)
            host.assert_called_once_with(self.target, path_id(self.target), 'stable', bundled=True, home=self.home)
        self.assertEqual((old / 'dashboard.mjs').read_text(), '0.5.15')
        self.assert_physical_install()

    def test_mac_rejects_redirected_applications_folder(self):
        (self.home / 'Applications').symlink_to(self.home, target_is_directory=True)
        with patch('aeoms_setup.install_host') as host, self.assertRaisesRegex(UpdateError, '符号链接'):
            self.install_mac()
        host.assert_not_called()
        self.assertFalse((self.root / 'Extension').exists())

    def test_mac_leaves_unrecognized_symlinks_untouched(self):
        self.folder.mkdir(parents=True)
        for item in (self.target, self.launcher):
            with self.subTest(item=item):
                item.symlink_to(self.home)
                with self.assertRaises(UpdateError):
                    self.install_mac()
                self.assertEqual(item.readlink(), self.home)
                item.unlink()

    def test_host_not_registered_for_invalid_package(self):
        old = self.legacy_links()
        with patch('aeoms_setup.install_host') as host, self.assertRaises(ValueError):
            setup(self.root, self.crx, '0.5.16', home=self.home)
        host.assert_not_called()
        self.assertEqual(self.target.readlink(), old)
        self.assertTrue(self.launcher.is_symlink())

    def test_mac_restores_both_entries_if_host_registration_fails(self):
        original = self.legacy_links()
        old_app = self.launcher.readlink()
        with patch('aeoms_setup.install_host', side_effect=OSError), self.assertRaises(OSError):
            self.install_mac()
        self.assertEqual(self.target.readlink(), original)
        self.assertEqual(self.launcher.readlink(), old_app)

    def test_mac_rejects_foreign_app_and_preserves_user_data(self):
        self.launcher.mkdir(parents=True)
        (self.launcher / 'private').write_text('keep me')
        with patch('aeoms_setup.install_host') as host, self.assertRaises(UpdateError):
            self.install_mac()
        self.assertEqual((self.launcher / 'private').read_text(), 'keep me')
        host.assert_not_called()
        self.assertFalse(self.target.exists())

    def test_no_downgrade_or_unrelated_overwrite(self):
        self.folder.mkdir(parents=True)
        create_extension(self.target, '0.5.17')
        with self.assertRaisesRegex(UpdateError, '版本更高'):
            self.install_mac()
        self.assertEqual((self.target / 'dashboard.mjs').read_text(), '0.5.17')
        create_extension(self.target, '0.5.15')
        (self.target / 'unrelated.txt').touch()
        with self.assertRaises(UpdateError):
            self.install_mac()
        self.assertTrue((self.target / 'unrelated.txt').exists())

    def test_mac_upgrade_reuses_local_id_and_opens_visible_app(self):
        self.folder.mkdir(parents=True)
        create_extension(self.target, '0.5.15')
        with patch('aeoms_setup.install_host') as host, patch('aeoms_setup.subprocess.run') as run:
            finish_mac_install(self.install_mac())
            host.assert_called_once_with(self.target, path_id(self.target), 'stable', bundled=True, home=self.home)
        self.assert_physical_install()
        self.assertEqual(run.call_args_list[0].args[0], ['/usr/bin/open', '-R', str(self.target)])
        self.assertEqual(run.call_args_list[1].args[0], ['/usr/bin/open', '-n', str(self.launcher), '--args', '--setup'])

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
            host.assert_called_once_with(target, path_id(target), 'stable', bundled=True, home=None)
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
