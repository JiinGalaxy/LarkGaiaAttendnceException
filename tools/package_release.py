#!/usr/bin/env python3
"""Build an unpacked ZIP, a signed CRX3 and their public update manifests."""

import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import struct
import subprocess
from xml.etree import ElementTree
import zipfile


PROJECT = "LarkGaiaAttendnceException"
REPOSITORY = f"JiinGalaxy/{PROJECT}"
UPDATE_URL = f"https://raw.githubusercontent.com/{REPOSITORY}/main/releases/update.xml"
RUNTIME_EXTENSIONS = {".css", ".html", ".mjs"}
ASSET_EXTENSIONS = {".png", ".webp", ".woff2", ".txt"}


def encode_varint(value):
    result = bytearray()
    while value >= 128:
        result.append(value & 127 | 128)
        value >>= 7
    result.append(value)
    return bytes(result)


def bytes_field(number, value):
    return encode_varint(number << 3 | 2) + encode_varint(len(value)) + value


def openssl(*args, data=None):
    result = subprocess.run(
        ["openssl", *args], input=data, capture_output=True, check=True,
    )
    return result.stdout


def extension_files(source):
    files = [
        path for path in source.glob("*")
        if not path.name.startswith(".") and path.suffix in RUNTIME_EXTENSIONS
    ]
    for asset_directory in ("assets", "icons"):
        base = source / asset_directory
        if base.is_symlink():
            raise ValueError(f"Asset directory must not be a symlink: {base}")
        files.extend(
            path for path in base.rglob("*")
            if path.suffix in ASSET_EXTENSIONS
            and all(not part.startswith(".") for part in path.relative_to(base).parts)
        )
    for path in sorted(files):
        if path.is_symlink():
            raise ValueError(f"Extension file must not be a symlink: {path}")
        if path.is_file():
            yield path


def extension_zip(source, files, manifest):
    contents = io.BytesIO()
    with zipfile.ZipFile(contents, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
        for path in files:
            archive.write(path, path.relative_to(source).as_posix())
    return contents.getvalue()


def signed_crx(archive, signing_key):
    # Chromium derives the extension ID from the DER SubjectPublicKeyInfo.
    public_key = openssl("rsa", "-in", str(signing_key), "-passin", "pass:", "-pubout", "-outform", "DER")
    crx_id = hashlib.sha256(public_key).digest()[:16]
    extension_id = crx_id.hex().translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
    signed_header = bytes_field(1, crx_id)
    signed_data = b"CRX3 SignedData\x00" + struct.pack("<I", len(signed_header)) + signed_header
    signature = openssl(
        "dgst", "-sha256", "-sign", str(signing_key), "-passin", "pass:",
        "-sigopt", "rsa_padding_mode:pkcs1", data=signed_data + archive,
    )
    proof = bytes_field(1, public_key) + bytes_field(2, signature)
    header = bytes_field(2, proof) + bytes_field(10000, signed_header)
    return struct.pack("<4sII", b"Cr24", 3, len(header)) + header + archive, extension_id


def validate_release_readme(source, manifest):
    """Require a visible release note for this build, outside comments and examples."""
    version = manifest["version"]
    name = manifest.get("version_name", version)
    if not isinstance(name, str) or not re.search(rf"(?<![\d.]){re.escape(version)}(?![\d.])", name):
        raise ValueError(f"manifest.json 的 version_name 必须包含当前版本号 {version}。")

    path = source / "README.md"
    heading = f"## 本次更新（{name}）"
    instructions = f"请在 README.md 中保留一个「{heading}」标题，并在下面用「- 」列出本次改动。"
    if not path.is_file():
        raise ValueError(instructions)
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"(?ms)^ {0,3}(`{3,}|~{3,})[^\n]*\n.*?^ {0,3}\1[ \t]*$", "", text)
    text = re.sub(r"<!--.*?-->", "", text, flags=re.DOTALL)
    sections = re.split(r"(?m)^(?=#{1,6}[ \t])", text)
    updates = [part for part in sections if part.startswith("## 本次更新")]
    if len(updates) != 1:
        raise ValueError(instructions)
    title, _, body = updates[0].partition("\n")
    if title.strip() != heading or not re.search(r"(?m)^- [ \t]*\S", body):
        raise ValueError(instructions)


def package(source, signing_key, output_directory, tag):
    repository_root = next(
        (parent for parent in (source, *source.parents) if (parent / ".git").exists()),
        source,
    )
    if signing_key.is_relative_to(repository_root):
        raise ValueError("Keep the signing key outside the source repository.")

    manifest_file = source / "manifest.json"
    if manifest_file.is_symlink():
        raise ValueError("The extension manifest must not be a symlink.")
    manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
    version = manifest["version"]
    if not re.fullmatch(r"(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){0,3}", version):
        raise ValueError("manifest.version must be a Chromium extension version.")
    components = tuple(map(int, version.split(".")))
    if not any(components) or max(components) > 65535:
        raise ValueError("manifest.version must have a nonzero component and no component above 65535.")
    tag = tag or f"v{version}"
    if tag != f"v{version}":
        raise ValueError(f"Release tag must match the extension version: v{version}.")
    validate_release_readme(source, manifest)

    # The ZIP supports developer-mode unpacked installation. The CRX uses the
    # browser's updater when installed in an eligible managed environment.
    manifest.pop("update_url", None)
    manifest.pop("key", None)
    files = tuple(extension_files(source))
    unpacked_zip = extension_zip(source, files, manifest)
    crx_zip = extension_zip(source, files, {**manifest, "update_url": UPDATE_URL})
    crx, extension_id = signed_crx(crx_zip, signing_key)

    xml = ElementTree.Element("gupdate", xmlns="http://www.google.com/update2/response", protocol="2.0")
    app = ElementTree.SubElement(xml, "app", appid=extension_id)
    codebase = f"https://github.com/{REPOSITORY}/releases/download/{tag}/{PROJECT}.crx"
    ElementTree.SubElement(app, "updatecheck", codebase=codebase, version=version)
    ElementTree.indent(xml)
    version_info = {"version": version, "version_name": manifest.get("version_name", version)}

    output_directory.mkdir(parents=True, exist_ok=True)
    (output_directory / f"{PROJECT}.zip").write_bytes(unpacked_zip)
    (output_directory / f"{PROJECT}.crx").write_bytes(crx)
    (output_directory / "version.json").write_text(json.dumps(version_info, indent=2) + "\n", encoding="utf-8")
    (output_directory / "update.xml").write_bytes(
        ElementTree.tostring(xml, encoding="utf-8", xml_declaration=True) + b"\n"
    )
    return extension_id


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--signing-key", type=Path, required=True, help="RSA PEM key outside the repository")
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--tag", help="GitHub release tag, defaults to v<manifest.version>")
    args = parser.parse_args()
    try:
        extension_id = package(
            args.source.resolve(), args.signing_key.resolve(), args.output_dir.resolve(), args.tag,
        )
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f"{error}\n")
    except subprocess.CalledProcessError as error:
        parser.exit(1, f"OpenSSL signing failed: {error.stderr.decode(errors='replace').strip()}\n")
    print(f"Packaged extension {extension_id} in {args.output_dir}")


if __name__ == "__main__":
    main()
