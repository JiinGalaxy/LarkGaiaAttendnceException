"""Authenticate and unpack an AEOMS release for the local Edge updater."""

import hashlib
import hmac
import io
import json
from pathlib import Path, PurePosixPath
import re
import stat
import struct
import zipfile
import zlib

from package_release import ASSET_EXTENSIONS, RUNTIME_EXTENSIONS, UPDATE_URL, bytes_field


PUBLISHER_KEY_SHA256 = "310226c7e9a20d245a2a06c7fa64c8e396e7d1a17b18ee6034398ce2e0669741"
PUBLISHER_RSA_MODULUS = int(
    "DF9BBCCB2CAC81C170C4EC3D2DE4348B7D51433026D40B1374D7D2620C9F61C8"
    "E3D2494FF7B6158B6143DF46D7390C9BC4370E17CB229A57E557149763C21199"
    "F56EC14E0C72F8F08A3F773AF9A156817B3FE51FB798A6E9932C7594605E9712"
    "96E011FB2EE06C8D05C3D55AD7EA479EF49B627F21C5BCFD24358C41ED681622"
    "C3EFB35192798AEA25EB6889EA9DEFAD926FAE8B2A53AB6452061D71E1257CD5"
    "03D1DDCD93B8D12B5624AD996D591E22D6619BFE95D410778400103C001E3BBF"
    "2463C0AB823B6DA7BAA433DA1EE2024417FDE556BCC39DDF911CE54193D908AE"
    "C3F6AD9FA4B6B93C147091FC57681CC081CA97221F6892CD2BD3544AB5B7C7FD",
    16,
)
PUBLISHER_RSA_EXPONENT = 65537
SHA256_DIGEST_INFO = bytes.fromhex("3031300d060960864801650304020105000420")
MAX_ARTIFACT_BYTES = 16 * 1024 * 1024
MAX_EXPANDED_BYTES = 32 * 1024 * 1024
MAX_FILE_BYTES = 8 * 1024 * 1024
MAX_FILES = 256
VERSION = re.compile(r"(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){0,3}")
PATH_PART = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*")
WINDOWS_DEVICES = re.compile(r"CON|PRN|AUX|NUL|(?:COM|LPT)[0-9]", re.IGNORECASE)
REQUIRED_FILES = {"manifest.json", "background.mjs", "dashboard.html", "dashboard.mjs"}


def _read_varint(data, offset):
    number = 0
    for shift in range(0, 35, 7):
        if offset == len(data):
            break
        byte = data[offset]
        number |= (byte & 127) << shift
        offset += 1
        if byte < 128:
            return number, offset
    raise ValueError("Invalid CRX header field.")


def _read_fields(data, expected):
    fields = {}
    offset = 0
    while offset < len(data):
        tag, offset = _read_varint(data, offset)
        size, offset = _read_varint(data, offset)
        field = tag >> 3
        if tag & 7 != 2 or field not in expected or field in fields or not 0 < size <= len(data) - offset:
            raise ValueError("Unexpected CRX header field.")
        fields[field] = data[offset:offset + size]
        offset += size
    if fields.keys() != expected:
        raise ValueError("Missing CRX signature fields.")
    return fields


def _verify_rsa_signature(signature, digest):
    width = (PUBLISHER_RSA_MODULUS.bit_length() + 7) // 8
    representative = int.from_bytes(signature, "big")
    if len(signature) != width or representative >= PUBLISHER_RSA_MODULUS:
        raise ValueError("The CRX signature is invalid.")

    # RFC 8017 RSASSA-PKCS1-v1_5: compare the complete EMSA block, including its
    # padding and fixed DER DigestInfo, using the pinned publisher RSA numbers.
    encoded = pow(representative, PUBLISHER_RSA_EXPONENT, PUBLISHER_RSA_MODULUS).to_bytes(width, "big")
    digest_info = SHA256_DIGEST_INFO + digest
    padding = width - len(digest_info) - 3
    if padding < 8 or not hmac.compare_digest(encoded, b"\x00\x01" + b"\xff" * padding + b"\x00" + digest_info):
        raise ValueError("The CRX signature is invalid.")


def _verify_publisher(artifact):
    if not 12 < len(artifact) <= MAX_ARTIFACT_BYTES:
        raise ValueError("Unexpected CRX file size.")
    magic, format_version, header_size = struct.unpack_from("<4sII", artifact)
    end = 12 + header_size
    if magic != b"Cr24" or format_version != 3 or not 0 < header_size <= 16384 or end >= len(artifact):
        raise ValueError("Invalid CRX3 file.")
    header = _read_fields(artifact[12:end], {2, 10000})
    proof = _read_fields(header[2], {1, 2})
    public_key, signature = proof[1], proof[2]
    fingerprint = hashlib.sha256(public_key).digest()
    if fingerprint.hex() != PUBLISHER_KEY_SHA256:
        raise ValueError("The CRX publisher does not match AEOMS.")
    signed_header = header[10000]
    if signed_header != bytes_field(1, fingerprint[:16]):
        raise ValueError("The CRX extension ID does not match the publisher.")

    archive = artifact[end:]
    signed_digest = hashlib.sha256(b"CRX3 SignedData\x00" + struct.pack("<I", len(signed_header)) + signed_header)
    signed_digest.update(archive)
    _verify_rsa_signature(signature, signed_digest.digest())
    return archive


def _approved_members(archive):
    members = archive.infolist()
    if len(members) > MAX_FILES or sum(member.file_size for member in members) > MAX_EXPANDED_BYTES:
        raise ValueError("The ZIP exceeds its extraction limits.")
    paths = {}
    files = {}
    for member in members:
        parts = member.orig_filename.split("/")
        path = PurePosixPath(*parts)
        allowed = (member.orig_filename == "manifest.json" or
                   len(parts) == 1 and path.suffix in RUNTIME_EXTENSIONS or
                   len(parts) > 1 and parts[0] in {"assets", "icons"} and path.suffix in ASSET_EXTENSIONS)
        safe_parts = all(PATH_PART.fullmatch(part) and not part.endswith(".") and
                         not WINDOWS_DEVICES.fullmatch(part.split(".", 1)[0]) for part in parts)
        mode = stat.S_IFMT(member.external_attr >> 16)
        if (not allowed or not safe_parts or
                mode not in {0, stat.S_IFREG} or member.flag_bits & 1 or member.is_dir() or
                member.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED} or
                member.file_size > MAX_FILE_BYTES):
            raise ValueError("The ZIP contains a file outside the AEOMS release layout.")

        for depth in range(1, len(parts) + 1):
            prefix = "/".join(parts[:depth])
            directory = depth < len(parts)
            key = prefix.casefold()
            previous = paths.setdefault(key, (prefix, directory))
            if previous != (prefix, directory) or not directory and prefix in files:
                raise ValueError("The ZIP contains conflicting paths.")
        files[member.filename] = member
    if not REQUIRED_FILES.issubset(files):
        raise ValueError("The AEOMS release is missing required files.")
    return files


def write_verified_release(artifact: bytes, version: str, target: Path):
    """Verify the release and write its unpacked files into an empty staging directory."""
    if not isinstance(version, str) or not VERSION.fullmatch(version):
        raise ValueError("Invalid AEOMS release version.")
    parts = [int(number) for number in version.split(".")]
    if not any(parts) or max(parts) > 65535:
        raise ValueError("Invalid AEOMS release version.")
    if target.is_symlink() or not target.is_dir() or any(target.iterdir()):
        raise ValueError("AEOMS release staging requires an empty directory.")

    verified = _verify_publisher(artifact)
    try:
        with zipfile.ZipFile(io.BytesIO(verified)) as archive:
            members = _approved_members(archive)
            manifest = json.loads(archive.read(members["manifest.json"]))
            if (not isinstance(manifest, dict) or manifest.get("manifest_version") != 3 or
                    manifest.get("version") != version or manifest.get("update_url") != UPDATE_URL or
                    manifest.get("name") != "AEOMS 飞书盖亚考勤异常处理工具"):
                raise ValueError("The extension manifest does not match the requested AEOMS release.")
            manifest.pop("update_url")
            manifest.pop("key", None)
            contents = {name: archive.read(member) for name, member in members.items() if name != "manifest.json"}
    except (zipfile.BadZipFile, zlib.error) as error:
        raise ValueError("The signed CRX contains an unreadable ZIP.") from error

    contents["manifest.json"] = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    for name, data in contents.items():
        path = target / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as output:
            output.write(data)
