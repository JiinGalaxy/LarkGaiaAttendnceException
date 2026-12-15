import hashlib
import io
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from xml.etree import ElementTree
import zipfile

import package_release


SCRIPT = Path(__file__).with_name("package_release.py")
PROJECT = "LarkGaiaAttendnceException"
FEED = f"https://raw.githubusercontent.com/JiinGalaxy/{PROJECT}/main/releases/update.xml"


def read_varint(data, start):
    number = 0
    for shift in range(0, 35, 7):
        value = data[start]
        start += 1
        number |= (value & 127) << shift
        if value < 128:
            return number, start
    raise ValueError("Invalid protobuf varint")


def read_bytes_fields(data):
    fields = {}
    offset = 0
    while offset < len(data):
        tag, offset = read_varint(data, offset)
        if tag & 7 != 2:
            raise ValueError("Unexpected protobuf field type")
        size, offset = read_varint(data, offset)
        fields[tag >> 3] = data[offset:offset + size]
        offset += size
    return fields


class PackageReleaseTest(unittest.TestCase):
    def test_repository_readme_documents_the_current_version(self):
        source = SCRIPT.parent.parent
        manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
        package_release.validate_release_readme(source, manifest)

    def test_incomplete_readme_stops_packaging_before_signing(self):
        heading = "## 本次更新（beta 0.5.10）"
        notes = "\n\n- 滚动表格时保留舰桥背景。\n"
        cases = {
            "missing": None,
            "old release": "## 本次更新（beta 0.5.1）" + notes,
            "unrelated version mention": "使用 beta 0.5.10 或更新版本。" + notes,
            "empty section": heading + "\n\n## 安装与连接" + notes,
            "unrelated subsection": heading + "\n\n### 其他说明" + notes,
            "comment only": heading + "\n\n- <!-- 待填写 -->\n",
            "example only": "```markdown\n" + heading + notes + "```\n",
            "duplicate section": heading + notes + "## 本次更新（beta 0.5.9）" + notes,
        }
        key_dir = tempfile.TemporaryDirectory()
        self.addCleanup(key_dir.cleanup)
        signing_key = Path(key_dir.name) / "test-key.pem"
        subprocess.run(["openssl", "genrsa", "-out", str(signing_key), "2048"], check=True, capture_output=True)
        for label, text in cases.items():
            with self.subTest(label=label), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                source = root / "source"
                source.mkdir()
                manifest = {"version": "0.5.10", "version_name": "beta 0.5.10"}
                (source / "manifest.json").write_text(json.dumps(manifest))
                if text is not None:
                    (source / "README.md").write_text(text, encoding="utf-8")
                with self.assertRaisesRegex(ValueError, r"README\.md.*0\.5\.10"):
                    package_release.package(source, signing_key, root / "dist", None)
                self.assertFalse((root / "dist").exists())

    def test_old_display_version_cannot_approve_an_old_readme(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory)
            (source / "README.md").write_text("## 本次更新（beta 0.5.1）\n\n- 修复显示问题。\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "version_name"):
                package_release.validate_release_readme(source, {"version": "0.5.10", "version_name": "beta 0.5.1"})

    def test_packages_unpacked_and_signed_extensions_with_matching_feeds(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            extension = root / "source"
            extension.mkdir()
            (extension / "manifest.json").write_text(json.dumps({
                "name": PROJECT,
                "manifest_version": 3,
                "version": "0.5.1",
                "version_name": "beta 0.5.1",
                "background": {"service_worker": "background.mjs", "type": "module"},
            }))
            (extension / "background.mjs").write_text("export {};\n")
            (extension / "README.md").write_text("## 本次更新（beta 0.5.1）\n\n- 支持批量请假。\n", encoding="utf-8")
            (extension / "local-session.json").write_text("{}")
            signing_key = root / "test-key.pem"
            subprocess.run(
                ["openssl", "genrsa", "-out", str(signing_key), "2048"],
                check=True, capture_output=True,
            )
            destination = root / "release"
            process = subprocess.run([
                sys.executable, str(SCRIPT), "--source", str(extension),
                "--signing-key", str(signing_key), "--output-dir", str(destination),
                "--tag", "v0.5.1",
            ], capture_output=True, text=True)
            self.assertEqual(process.returncode, 0, process.stderr)

            with zipfile.ZipFile(destination / f"{PROJECT}.zip") as archive:
                self.assertEqual(set(archive.namelist()), {"manifest.json", "background.mjs"})
                self.assertNotIn("update_url", json.loads(archive.read("manifest.json")))

            crx = (destination / f"{PROJECT}.crx").read_bytes()
            magic, crx_version, header_size = struct.unpack("<4sII", crx[:12])
            self.assertEqual((magic, crx_version), (b"Cr24", 3))
            header = read_bytes_fields(crx[12:12 + header_size])
            proof = read_bytes_fields(header[2])
            zip_bytes = crx[12 + header_size:]
            with zipfile.ZipFile(io.BytesIO(zip_bytes)) as archive:
                self.assertEqual(json.loads(archive.read("manifest.json"))["update_url"], FEED)
            signed_header = header[10000]
            digest = hashlib.sha256(proof[1]).digest()[:16]
            self.assertEqual(read_bytes_fields(signed_header)[1], digest)
            public_key = root / "test-public.der"
            signature = root / "signature.bin"
            public_key.write_bytes(proof[1])
            signature.write_bytes(proof[2])
            subprocess.run([
                "openssl", "dgst", "-sha256", "-verify", str(public_key),
                "-keyform", "DER", "-signature", str(signature),
            ], input=b"CRX3 SignedData\x00" + struct.pack("<I", len(signed_header))
                + signed_header + zip_bytes, check=True, capture_output=True)

            feed = ElementTree.parse(destination / "update.xml").getroot()
            ns = {"up": "http://www.google.com/update2/response"}
            app = feed.find("up:app", ns)
            expected_id = digest.hex().translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
            self.assertEqual(app.attrib["appid"], expected_id)
            self.assertEqual(app.find("up:updatecheck", ns).attrib, {
                "version": "0.5.1",
                "codebase": f"https://github.com/JiinGalaxy/{PROJECT}/releases/download/v0.5.1/{PROJECT}.crx",
            })
            self.assertEqual(json.loads((destination / "version.json").read_text()), {
                "version": "0.5.1",
                "version_name": "beta 0.5.1",
            })


if __name__ == "__main__":
    unittest.main()
