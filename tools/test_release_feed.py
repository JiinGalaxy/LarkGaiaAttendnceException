import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import release_feed as feed
from sign_installers import ASSETS, checksums


class ReleaseFeedTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.stage = self.root / 'unsigned-release'
        self.stage.mkdir()
        self.public = self.root / 'releases'
        self.public.mkdir()
        self.version = '0.5.25'
        self.tag = 'v' + self.version
        for folder, version in ((self.stage, self.version), (self.public, '0.5.24')):
            info = {'version': version, 'version_name': 'beta ' + version}
            (folder / 'version.json').write_text(json.dumps(info))
            (folder / 'update.xml').write_text(
                '<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">'
                '<app appid="dbaccgmhojkcancefkckagmhpkgemiod">'
                f'<updatecheck codebase="{feed.RELEASES}/download/v{version}/{feed.PROJECT}.crx" '
                f'version="{version}"/></app></gupdate>')
        (self.root / 'manifest.json').write_text((self.stage / 'version.json').read_text())
        for name in ASSETS:
            (self.stage / name).write_bytes(name.encode())
        checksums(self.stage)
        self.previous = self.snapshot()
        self.latest = {'tag_name': self.tag, 'draft': False, 'prerelease': False, 'assets': [
            {'name': name, 'state': 'uploaded', 'browser_download_url': self.url(name)}
            for name in feed.FILES
        ]}
        self.redirect = feed.RELEASES + '/tag/' + self.tag

    def snapshot(self):
        return {p.name: p.read_bytes() for p in self.public.iterdir()}

    def url(self, name):
        return feed.RELEASES + '/download/' + self.tag + '/' + name

    def sync(self, bad=None):
        def download(url):
            if bad and url == self.url(bad):
                return b'wrong content'
            return (self.stage / url.split('/')[-1]).read_bytes()
        with patch.object(feed, 'latest_release', return_value=(self.latest, self.redirect)), \
                patch.object(feed, 'download', side_effect=download):
            feed.sync(self.root, self.stage, self.version)

    def test_sync_requires_all_nine_downloads_and_is_repeatable(self):
        for name in feed.FILES:
            with self.subTest(file=name), self.assertRaisesRegex(ValueError, 'download'):
                self.sync(bad=name)
            self.assertEqual(self.snapshot(), self.previous)
        self.sync()
        self.sync()
        self.assertEqual(self.snapshot(), {n: (self.stage / n).read_bytes() for n in feed.FEEDS})

    def test_wrong_latest_prerelease_draft_missing_or_unpublished_asset_keeps_both_feeds(self):
        for field, value in [('tag_name', 'v0.5.24'), ('draft', True), ('prerelease', True),
                             ('assets', self.latest['assets'][1:])]:
            with patch.dict(self.latest, {field: value}), self.assertRaises(ValueError):
                self.sync()
        for field, value in [('state', 'new'), ('browser_download_url', 'https://example.invalid/other')]:
            with patch.dict(self.latest['assets'][0], {field: value}), self.assertRaises(ValueError):
                self.sync()
        self.redirect = feed.RELEASES + '/tag/v0.5.24'
        with self.assertRaises(ValueError):
            self.sync()
        self.assertEqual(self.snapshot(), self.previous)

    def test_build_rejects_mixed_feeds_bad_target_or_tampered_files(self):
        for name, old, new in [('update.xml', '0.5.25', '0.5.24'), ('update.xml', 'github.com', 'example.org'),
                               ('update.xml', 'dbaccgm', 'wrongid'), ('version.json', '0.5.25', '0.5.24'),
                               ('SHA256SUMS.txt', 'AEOMS-Setup.exe', 'other.exe'),
                               ('AEOMS-Setup.exe', 'AEOMS', 'changed')]:
            file = self.stage / name
            original = file.read_text()
            file.write_text(original.replace(old, new))
            with self.subTest(file=name), self.assertRaisesRegex(ValueError, 'Version feed|Unexpected update.xml|SHA256SUMS'):
                feed.check_build(self.root, self.stage)
            file.write_text(original)

    def test_older_build_cannot_downgrade_the_feed(self):
        (self.public / 'version.json').write_text('{"version":"0.5.26"}')
        before = self.snapshot()
        with self.assertRaises(ValueError):
            self.sync()
        self.assertEqual(self.snapshot(), before)

    def test_test_only_folder_is_never_publishable(self):
        candidate = self.stage.rename(self.root / 'unsigned-test')
        with self.assertRaisesRegex(ValueError, 'unsigned-test'):
            feed.check_build(self.root, candidate)
