import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from aeoms_setup import choose_target, mac_shortcut, setup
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
        mac_shortcut(self.home, 'a'*32)
        self.assertFalse(list(app.iterdir()))

    def test_windows_folder_overrides_previous_binding(self):
        previous = self.bind('旧目录')
        with patch('aeoms_setup.write_verified_release',
                   side_effect=lambda _, v, folder: create_extension(folder, v)), patch('aeoms_setup.install_host') as host:
            target = setup(self.root, self.crx, '0.5.16', selected_root=True)
            self.assertEqual(target, self.root / 'Extension')
            self.assertEqual((previous / 'dashboard.mjs').read_text(), '0.5.15')
            host.assert_called_once_with(target, path_id(target), 'stable', home=None)
            self.assertEqual(setup(self.root, self.crx, '0.5.16', selected_root=True), target)
