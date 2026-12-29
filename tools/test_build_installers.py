import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import build_installers as builders
from package_release import PROJECT
from sign_installers import ASSETS, digest


class InstallerBuildTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dist = Path(temp.name)
        self.cache = self.dist / 'cache'
        self.manifest = (builders.TOOLS.parent / 'manifest.json').read_bytes()
        self.version = json.loads(self.manifest)['version']
        (self.dist / 'version.json').write_text(json.dumps({'version': self.version}))
        (self.dist / 'update.xml').write_bytes(b'<gupdate/>')
        (self.dist / (PROJECT + '.crx')).write_bytes(b'signed fixture')
        self.archive = self.dist / (PROJECT + '.zip')
        with ZipFile(self.archive, 'w') as archive:
            archive.writestr('manifest.json', self.manifest)

    def extract(self, artifact, version, target):
        self.assertEqual(artifact, b'signed fixture')
        self.assertEqual(version, self.version)
        (target / 'manifest.json').write_bytes(self.manifest)

    @unittest.skipUnless(sys.platform == 'darwin' and os.geteuid() != 0, 'Mac user-domain installer')
    def test_migration_reuses_bundled_runtime_only_and_does_not_follow_links(self):
        home = self.dist.resolve() / 'Mac 用户'
        base = home / 'Library/Application Support/AEOMS'
        script = self.dist / 'postinstall'
        builders.render('postinstall', script, VERSION=self.version, MODE='Migrate')
        def run():
            return subprocess.run(['/bin/sh', str(script)], capture_output=True, text=True,
                                  env={'HOME': str(home), 'PATH': '/bin:/usr/bin'})
        self.assertNotEqual(run().returncode, 0)
        arch = 'aarch64' if os.uname().machine == 'arm64' else 'x86_64'
        runtime = base / 'Setup/0.5.17' / arch / 'bin/python3.13'
        runtime.parent.mkdir(parents=True)
        runtime.symlink_to('/usr/bin/false')
        self.assertIn('完整安装包', run().stderr)
        runtime.unlink()
        runtime.write_text('#!/bin/sh\necho "$@"\n')
        runtime.chmod(0o700)
        result = run()
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout.strip(), f'-B -E -s {base}/Migrate/{self.version}/tools/aeoms_setup.py')

    def test_unsigned_release_rebuilds_without_publishing_or_overwriting_test_files(self):
        test = self.dist / 'unsigned-test'
        test.mkdir()
        (test / 'AEOMS-Setup.exe').write_bytes(b'test-only')
        release = self.dist / 'unsigned-release'

        def windows(work, payload, cache, staged, version):
            (staged / 'AEOMS-Setup.exe').write_bytes(b'windows')
            (work / 'win-runtime').mkdir()
            (work / 'win-runtime/python.exe').write_bytes(b'python')

        def macos(work, payload, cache, staged, version, signing):
            self.assertIsNone(signing)
            for cpu in ('x86_64', 'aarch64'):
                runtime = payload / cpu / 'bin/python3.13'
                runtime.parent.mkdir(parents=True)
                runtime.write_bytes(b'python')
                runtime.chmod(0o755)
            (staged / 'AEOMS-Setup.pkg').write_bytes(b'macos')
            (staged / 'AEOMS-Migrate.pkg').write_bytes(b'mac migration')

        with patch.object(builders, 'write_verified_release', self.extract), \
                patch.object(builders, 'windows', windows), patch.object(builders, 'macos', macos):
            builders.build(self.dist, self.cache, None, unsigned_release=True)
            with self.assertRaisesRegex(ValueError, 'unsigned-release'):
                builders.build(self.dist, self.cache, None, unsigned_release=True)
        self.assertEqual((test / 'AEOMS-Setup.exe').read_bytes(), b'test-only')
        self.assertEqual((release / 'AEOMS-Setup.exe').read_bytes(), b'windows')
        self.assertIn('AEOMS-Migrate.pkg', ASSETS)
        for name in ('version.json', 'update.xml'):
            self.assertEqual((release / name).read_bytes(), (self.dist / name).read_bytes())
        self.assertEqual((release / 'SHA256SUMS.txt').read_text().splitlines(),
                         [f'{digest(release / name)}  {name}' for name in ASSETS])
        with ZipFile(release / (PROJECT + '.zip')) as archive:
            self.assertEqual(archive.read('AEOMS/Extension/manifest.json'), self.manifest)
            self.assertEqual([f for f in archive.namelist() if f.startswith('AEOMS/Extension/')],
                             ['AEOMS/Extension/manifest.json'])
            for module in builders.MODULES:
                self.assertEqual(archive.read('AEOMS/Updater/tools/' + module), (builders.TOOLS / module).read_bytes())
            self.assertIn(b'\r\n', archive.read('AEOMS/启用一键更新-Windows.cmd'))
            self.assertIn(b'%~dp0Updater\\runtime\\python.exe', archive.read('AEOMS/启用一键更新-Windows.cmd'))
            self.assertIn('AEOMS/Updater/runtime/python.exe', archive.namelist())
            for name in ('启用一键更新-macOS.command', 'Updater/x86_64/bin/python3.13', 'Updater/aarch64/bin/python3.13'):
                self.assertTrue(archive.getinfo('AEOMS/' + name).external_attr >> 16 & 0o100)
        with ZipFile(release / 'AEOMS-local-updater.zip') as archive:
            self.assertEqual(archive.namelist(), ['tools/' + name for name in builders.MODULES])

    def test_mismatch_or_failed_signature_stops_before_installers(self):
        with patch.object(builders, 'windows') as windows:
            with self.assertRaises(ValueError):
                builders.build(self.dist, self.cache, None, unsigned_release=True)
            with ZipFile(self.archive, 'w') as archive:
                archive.writestr('manifest.json', b'{}')
            with patch.object(builders, 'write_verified_release', self.extract), self.assertRaisesRegex(ValueError, 'ZIP'):
                builders.build(self.dist, self.cache, None, unsigned_release=True)
            windows.assert_not_called()
        self.assertFalse((self.dist / 'unsigned-release').exists())
