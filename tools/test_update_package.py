import hashlib
import io
import json
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import aeoms_update_package as updater
from package_release import UPDATE_URL, signed_crx


VERSION = "0.5.7"
MANIFEST = {
    "name": "AEOMS 飞书盖亚考勤异常处理工具",
    "manifest_version": 3,
    "version": VERSION,
    "update_url": UPDATE_URL,
    "key": "key-removed-when-unpacked",
    "background": {"service_worker": "background.mjs", "type": "module"},
}


class UpdatePackageTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temporary = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        cls.signing_key = Path(temporary.name) / "release-key.pem"
        subprocess.run(["openssl", "genrsa", "-out", str(cls.signing_key), "2048"],
                       check=True, capture_output=True)
        public_key = subprocess.check_output([
            "openssl", "pkey", "-in", str(cls.signing_key), "-pubout", "-outform", "DER",
        ])
        cls.publisher_pin = hashlib.sha256(public_key).hexdigest()
        modulus = subprocess.check_output([
            "openssl", "rsa", "-pubin", "-inform", "DER", "-modulus", "-noout",
        ], input=public_key)
        cls.publisher_modulus = int(modulus.split(b"=", 1)[1], 16)

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.target = Path(temporary.name) / "stage"
        self.target.mkdir()

    def release(self, *additional, manifest=MANIFEST):
        contents = io.BytesIO()
        with zipfile.ZipFile(contents, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("manifest.json", json.dumps(manifest))
            archive.writestr("background.mjs", "export {};")
            archive.writestr("dashboard.html", "<!doctype html>")
            archive.writestr("dashboard.mjs", "export {};")
            archive.writestr("icons/calendar.png", b"png bytes")
            for name, value in additional:
                archive.writestr(name, value)
        return signed_crx(contents.getvalue(), self.signing_key)[0]

    def signed_extract(self, data, version=VERSION):
        with patch.multiple(updater, PUBLISHER_KEY_SHA256=self.publisher_pin,
                            PUBLISHER_RSA_MODULUS=self.publisher_modulus):
            updater.write_verified_release(data, version, self.target)

    def test_extracts_a_signed_release_as_an_unpacked_extension(self):
        self.signed_extract(self.release(("assets/nested/font.woff2", b"font")))
        manifest = json.loads((self.target / "manifest.json").read_text())
        self.assertEqual(manifest, {key: value for key, value in MANIFEST.items()
                                   if key not in {"update_url", "key"}})
        self.assertEqual((self.target / "icons/calendar.png").read_bytes(), b"png bytes")
        self.assertEqual((self.target / "assets/nested/font.woff2").read_bytes(), b"font")

    def test_rejects_untrusted_signatures_and_modified_archives_before_writing(self):
        release = self.release()
        with self.assertRaises(ValueError):
            updater.write_verified_release(release, VERSION, self.target)
        with self.assertRaises(ValueError):
            self.signed_extract(release[:-1] + bytes([release[-1] ^ 1]))
        self.assertFalse(list(self.target.iterdir()))

    def test_verifies_the_signature_without_an_external_program(self):
        release = self.release()
        with patch("subprocess.run", side_effect=AssertionError("The verifier must not invoke OpenSSL")):
            self.signed_extract(release)
        self.assertTrue((self.target / "manifest.json").is_file())

    def test_rejects_a_release_for_a_different_version_before_writing(self):
        with self.assertRaises(ValueError):
            self.signed_extract(self.release(), "0.5.8")
        self.assertFalse(list(self.target.iterdir()))

    def test_rejects_unsafe_files_from_a_signed_archive_before_writing(self):
        symlink = zipfile.ZipInfo("assets/link.png")
        symlink.create_system = 3
        symlink.external_attr = (stat.S_IFLNK | 0o777) << 16
        for path in ("../escape.mjs", "assets/../../escape.png", "/manifest.json",
                     "tools/install.mjs", "assets/run.py", "icons/Calendar.png", symlink):
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.signed_extract(self.release((path, b"test")))
            self.assertFalse(list(self.target.iterdir()))
        self.assertFalse((self.target.parent / "escape.mjs").exists())

    def test_rejects_windows_device_names_even_when_the_archive_is_signed(self):
        for path in ("NUL.mjs", "icons/CON.png", "assets/AUX.txt", "assets/COM1.txt", "assets/LpT1/font.woff2"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.signed_extract(self.release((path, b"test")))
            self.assertFalse(list(self.target.iterdir()))

    def test_rejects_a_member_that_expands_past_the_byte_budget(self):
        with patch.object(updater, "MAX_EXPANDED_BYTES", 4096), self.assertRaises(ValueError):
            self.signed_extract(self.release(("assets/large.txt", b"z" * 5000)))
        self.assertFalse(list(self.target.iterdir()))

    def test_preserves_a_nonempty_staging_directory(self):
        existing = self.target / "manifest.json"
        existing.write_bytes(b"existing data")
        with self.assertRaises(ValueError):
            self.signed_extract(self.release())
        self.assertEqual(existing.read_bytes(), b"existing data")
