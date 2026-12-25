from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from package_release import PROJECT
from sign_installers import MacSigning, digest, sign_windows


class SigningTests(unittest.TestCase):
    TEAM = 'TEST123456'
    IDENTITIES = ('1) 123 "Developer ID Application: Example (TEST123456)"\n'
                  '2) 456 "Developer ID Installer: Example (TEST123456)"\n')

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dist = Path(temp.name)
        self.exe = self.dist / 'AEOMS-Setup.exe'
        self.exe.write_bytes(b'example')
        self.pkg = self.dist / 'AEOMS-Setup.pkg'
        self.args = (self.dist, 'B' * 40, digest(self.exe), 'https://timestamp.example.com')
        for name in (self.pkg.name, 'AEOMS-Migrate.pkg', PROJECT + '.crx', PROJECT + '.zip', 'AEOMS-local-updater.zip'):
            (self.dist / name).touch()

    def signer(self):
        with patch('subprocess.check_output', return_value=self.IDENTITIES):
            return MacSigning(self.TEAM, 'release')

    def test_missing_or_ambiguous_developer_id_stops_release(self):
        for output in ('', '1) A "Apple Development: Example (TEST123456)"',
                       self.IDENTITIES.splitlines()[0], self.IDENTITIES * 2):
            with patch('subprocess.check_output', return_value=output), self.assertRaises(ValueError):
                MacSigning(self.TEAM, 'release')
        with self.assertRaises(ValueError):
            MacSigning(self.TEAM, '')

    def test_signs_nested_libraries_before_interpreter_and_skips_symlinks(self):
        lib = self.dist / 'lib'
        lib.mkdir()
        (lib / 'a.so').touch()
        (lib / 'b.dylib').touch()
        (lib / 'c.py').touch()
        (lib / 'link.so').symlink_to(lib / 'a.so')
        signer = self.signer()
        with patch('subprocess.run') as run:
            signer.sign_runtime(self.dist)
        signed = [item.args[0] for item in run.call_args_list if '--sign' in item.args[0]]
        self.assertEqual([Path(cmd[-1]).name for cmd in signed], ['a.so', 'b.dylib', 'python3.13'])
        self.assertTrue(all('--timestamp' in cmd and 'runtime' in cmd and signer.application in cmd
                            for cmd in signed))

    def test_apple_accepted_must_staple_then_validate_and_assess(self):
        signer = self.signer()
        with patch('subprocess.check_output', return_value='{"status":"Accepted"}') as submit, \
                patch('subprocess.run') as run:
            signer.notarize(self.pkg)
        self.assertIn('--wait', submit.call_args.args[0])
        self.assertEqual([item.args[0][:3] for item in run.call_args_list], [
            ['pkgutil', '--check-signature', str(self.pkg)], ['xcrun', 'stapler', 'staple'],
            ['xcrun', 'stapler', 'validate'], ['spctl', '--assess', '--type']])

    def test_invalid_notarization_cannot_staple(self):
        signer = self.signer()
        with patch('subprocess.check_output', return_value='{"status":"Invalid"}'), \
                patch('subprocess.run') as run, self.assertRaises(ValueError):
            signer.notarize(self.pkg)
        run.assert_called_once_with(['pkgutil', '--check-signature', str(self.pkg)], check=True)

    def test_unauthorized_digest_never_reaches_signtool(self):
        self.exe.write_bytes(b'changed')
        with patch('subprocess.run') as run, self.assertRaises(ValueError):
            sign_windows(*self.args)
        run.assert_not_called()

    def test_already_signed_or_incomplete_set_stops_before_signing(self):
        with patch('subprocess.run') as run:
            sums = self.dist / 'SHA256SUMS.txt'
            sums.touch()
            with self.assertRaises(ValueError):
                sign_windows(*self.args)
            sums.unlink()
            self.pkg.unlink()
            with self.assertRaises(ValueError):
                sign_windows(*self.args)
        run.assert_not_called()

    def test_timestamp_or_trust_error_preserves_original(self):
        def fail_verify(cmd, **kwargs):
            if 'verify' in cmd:
                raise subprocess.CalledProcessError(2, cmd)
            Path(cmd[-1]).write_bytes(b'not trusted')
        with patch('subprocess.run', side_effect=fail_verify), self.assertRaises(subprocess.CalledProcessError):
            sign_windows(*self.args)
        self.assertEqual(self.exe.read_bytes(), b'example')
        self.assertFalse((self.dist / 'SHA256SUMS.txt').exists())

    def test_windows_signs_and_hashes_only_after_verification(self):
        def sign(cmd, **kwargs):
            self.assertTrue(kwargs['check'])
            if 'sign' in cmd:
                self.assertEqual(cmd.count('SHA256'), 2)
                self.assertIn('/tr', cmd)
                self.assertIn(self.args[1], cmd)
                Path(cmd[-1]).write_bytes(b'signed')
            else:
                self.assertIn('/pa', cmd)
                self.assertIn('/tw', cmd)
                self.assertIn('/all', cmd)
        with patch('subprocess.run', side_effect=sign):
            sign_windows(*self.args)
        self.assertEqual(self.exe.read_bytes(), b'signed')
        self.assertIn(digest(self.exe), (self.dist / 'SHA256SUMS.txt').read_text())
