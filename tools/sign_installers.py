"""Distribution signing. Private keys stay in the platform's signing provider."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from package_release import PROJECT


ASSETS = ('AEOMS-Setup.exe', 'AEOMS-Setup.pkg', 'AEOMS-Migrate.pkg', 'AEOMS-local-updater.zip',
          PROJECT + '.crx', PROJECT + '.zip')


def checksums(dist):
    content = ''.join(f'{digest(dist / name)}  {name}\n' for name in ASSETS)
    (dist / 'SHA256SUMS.txt').write_bytes(content.encode('ascii'))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def identity(team, kind):
    output = subprocess.check_output(['security', 'find-identity', '-v', '-p', 'basic'], text=True)
    names = re.findall(r'"(Developer ID ' + kind + r': [^"\n]+ \(' + team + r'\))"', output)
    if len(names) != 1:
        raise ValueError(f'需要团队 {team} 唯一有效的 Developer ID {kind} 证书和对应私钥。')
    return names[0]


class MacSigning:
    def __init__(self, team, profile):
        if not re.fullmatch('[A-Z0-9]{10}', team or '') or not (profile or '').strip():
            raise ValueError('需要 Apple Team ID 和 notarytool 钥匙串配置名。')
        self.application = identity(team, 'Application')
        self.installer = identity(team, 'Installer')
        self.profile = profile

    def sign(self, path):
        subprocess.run(['codesign', '--force', '--options', 'runtime', '--timestamp',
                        '--sign', self.application, str(path)], check=True)
        subprocess.run(['codesign', '--verify', '--strict', '--all-architectures', str(path)], check=True)

    def sign_runtime(self, directory):
        for path in sorted((directory / 'lib').rglob('*')):
            if not path.is_symlink() and path.suffix in {'.so', '.dylib'} and path.is_file():
                self.sign(path)
        self.sign(directory / 'bin/python3.13')

    def notarize(self, pkg):
        subprocess.run(['pkgutil', '--check-signature', str(pkg)], check=True)
        output = subprocess.check_output(['xcrun', 'notarytool', 'submit', str(pkg), '--keychain-profile',
                                          self.profile, '--wait', '--output-format', 'json'], text=True)
        result = json.loads(output)
        if result.get('status') != 'Accepted':
            raise ValueError(f"Apple 公证未通过。提交 ID {result.get('id', '未知')}。")
        for operation in ('staple', 'validate'):
            subprocess.run(['xcrun', 'stapler', operation, str(pkg)], check=True)
        subprocess.run(['spctl', '--assess', '--type', 'install', '--verbose=2', str(pkg)], check=True)


def sign_windows(dist, thumbprint, expected_sha256, timestamp):
    # Check the operator-reviewed digest before authorizing the provider to sign.
    if dist.name == 'unsigned-test' or any(not (dist / name).is_file() for name in ASSETS):
        raise ValueError('需要完整的待签名发行目录，不能使用本地测试包。')
    if not re.fullmatch('[0-9a-fA-F]{40}', thumbprint):
        raise ValueError('请输入 Windows 证书的 40 位指纹。')
    if not re.fullmatch(r'https?://[^\s]+', timestamp):
        raise ValueError('需要时间戳服务地址。')
    exe = dist / 'AEOMS-Setup.exe'
    if (dist / 'SHA256SUMS.txt').exists():
        raise ValueError('目录中已有最终校验清单。请使用全新的待签名目录，避免重复签名。')
    with tempfile.TemporaryDirectory(dir=dist) as temp:
        staged = Path(temp) / exe.name
        shutil.copyfile(exe, staged)
        if digest(staged) != expected_sha256.lower():
            raise ValueError('Windows 安装包与复核过的 SHA-256 不一致，已停止签名。')
        subprocess.run(['signtool.exe', 'sign', '/s', 'My', '/sha1', thumbprint, '/fd', 'SHA256',
                        '/tr', timestamp, '/td', 'SHA256', '/d', 'AEOMS', str(staged)], check=True)
        subprocess.run(['signtool.exe', 'verify', '/pa', '/all', '/tw', '/v', str(staged)], check=True)
        if digest(staged) == expected_sha256.lower():
            raise ValueError('签名后文件未变化。')
        staged.replace(exe)
    checksums(dist)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Sign the Windows installer with the current user’s code signing certificate.')
    parser.add_argument('--dist', type=Path, default=Path(__file__).resolve().parents[1] / 'dist/for-signing')
    parser.add_argument('--thumbprint', required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--timestamp', required=True)
    args = parser.parse_args()
    sign_windows(args.dist.resolve(), args.thumbprint, args.sha256, args.timestamp)
