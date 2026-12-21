import json
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from aeoms_setup import choose_target, finish_mac_install, mac_shortcut, setup
from aeoms_local_update import UpdateError, path_id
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
            self.assertEqual(target, self.root / 'Extension')
            host.assert_called_once_with(target, path_id(target), 'stable', home=self.home)
            self.assertEqual(setup(self.root, self.crx, '0.5.16'), target)
            (target / 'dashboard.mjs').write_text('changed')
            with self.assertRaises(UpdateError):
                setup(self.root, self.crx, '0.5.16')
            self.assertEqual((target / 'dashboard.mjs').read_text(), 'changed')

    def test_reuses_one_binding_and_refuses_multiple(self):
        target = self.bind('原安装 目录')
        self.assertEqual(choose_target(self.root), target)
        self.bind('Other')
        with self.assertRaises(UpdateError):
            choose_target(self.root)

    def test_host_not_registered_for_invalid_package(self):
        with patch('aeoms_setup.install_host') as host, self.assertRaises(ValueError):
            setup(self.root, self.crx, '0.5.16')
        host.assert_not_called()
        self.assertFalse((self.root / 'Extension').exists())

    def test_no_downgrade_or_unrelated_overwrite(self):
        folder = self.bind('newer', '0.5.17')
        with self.assertRaises(UpdateError):
            setup(self.root, self.crx, '0.5.16')
        self.assertEqual((folder / 'dashboard.mjs').read_text(), '0.5.17')
        (folder / 'unrelated.txt').touch()
        with self.assertRaises(UpdateError):
            setup(self.root, self.crx, '0.5.18')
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

    def test_mac_installer_uses_chooser_without_forcing_a_browser(self):
        target = self.bind('原目录')
        with patch('aeoms_setup.mac_shortcut'), patch('aeoms_setup.subprocess.run') as run:
            finish_mac_install(target, self.app)
        self.assertEqual(run.call_args_list[0].args[0], ['/usr/bin/open', '-R', str(target)])
        self.assertEqual(run.call_args_list[1].args[0], ['/usr/bin/open', '-n', str(self.app), '--args', '--setup'])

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
