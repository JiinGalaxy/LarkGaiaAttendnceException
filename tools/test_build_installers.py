import json
from pathlib import Path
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
        (self.dist / (PROJECT + '.crx')).write_bytes(b'signed fixture')
        self.archive = self.dist / (PROJECT + '.zip')
        with ZipFile(self.archive, 'w') as archive:
            archive.writestr('manifest.json', self.manifest)

    def extract(self, artifact, version, target):
        self.assertEqual(artifact, b'signed fixture')
        self.assertEqual(version, self.version)
        (target / 'manifest.json').write_bytes(self.manifest)

    def test_unsigned_release_rebuilds_without_publishing_or_overwriting_test_files(self):
        test = self.dist / 'unsigned-test'
        test.mkdir()
        (test / 'AEOMS-Setup.exe').write_bytes(b'test-only')
        release = self.dist / 'unsigned-release'

        def windows(work, payload, cache, staged, version):
            (staged / 'AEOMS-Setup.exe').write_bytes(b'windows')

        def macos(work, payload, cache, staged, version, signing):
            self.assertIsNone(signing)
            (staged / 'AEOMS-Setup.pkg').write_bytes(b'macos')

        with patch.object(builders, 'write_verified_release', self.extract), \
                patch.object(builders, 'windows', windows), patch.object(builders, 'macos', macos):
            builders.build(self.dist, self.cache, None, unsigned_release=True)
            with self.assertRaisesRegex(ValueError, 'unsigned-release'):
                builders.build(self.dist, self.cache, None, unsigned_release=True)
        self.assertEqual((test / 'AEOMS-Setup.exe').read_bytes(), b'test-only')
        self.assertEqual((release / 'AEOMS-Setup.exe').read_bytes(), b'windows')
        self.assertEqual((release / 'SHA256SUMS.txt').read_text().splitlines(),
                         [f'{digest(release / name)}  {name}' for name in ASSETS])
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
