"""离线发布回归：临时文件、Git 对象均限制在 build 下。"""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import bump_ver
import publish_apk as pub
import push_via_api as api
import release_all as release
import scan_secrets
import verify_apk as verify

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'core'))
import paths
import parse_kb


class Pipeline(unittest.TestCase):
    def setUp(self):
        (ROOT/'build').mkdir(exist_ok=True)
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory(dir=ROOT/'build')))

    def test_cert_requires_success_and_single_expected_signer(self):
        for code, sha in [(1, verify.EXPECT_CERT_SHA256), (0, 'f'*64)]:
            result = subprocess.CompletedProcess([], code, f'Signer #1 certificate SHA-256 digest: {sha}')
            with patch.object(subprocess, 'run', return_value=result), self.assertRaises(ValueError):
                verify.verify_cert('fake.apk')

    def test_assets_exact_and_empty(self):
        dist = self.tmp/'dist'
        dist.mkdir()
        with zipfile.ZipFile(self.tmp/'fake.apk', 'w') as z:
            for name, text in [('index.html','ok'), ('bundle.js','{user:"",cells:[]}')]:
                (dist/name).write_text(text)
                z.writestr('assets/'+name, text)
            verify.check_assets(z, dist)
            z.writestr('assets/old.js', '{works:[1]}')
            with self.assertRaises(ValueError):
                verify.check_assets(z, dist)
            (dist/'old.js').write_text('{works:[1]}')
            with self.assertRaises(ValueError):
                verify.check_assets(z, dist)

    def test_full_download_and_nonzero_range(self):
        local = b'abcdefgh'
        sha = hashlib.sha256(local).hexdigest()
        latest = dict(sha256=sha, size=8, url='https://example.invalid/apk')
        headers = {'X-Apk-Sha256':sha, 'Content-Range':'bytes 4-7/8'}
        for full, part in [(b'12345678', b'efgh'), (local, b'abcd'), (local, b'efgh')]:
            responses = [(200, {}, json.dumps(dict(latest=latest))), (200, {}, full), (206, headers, part)]
            with patch.object(pub,'request',side_effect=responses) as req, patch.object(pub,'verify_cert') as cert:
                if full == local and part == local[4:]:
                    self.assertEqual(pub.check_online(sha, local), latest)
                    self.assertEqual(req.call_args.kwargs['headers']['Range'], 'bytes=4-7')
                    cert.assert_called_once()
                else:
                    with self.assertRaises(ValueError):
                        pub.check_online(sha, local)
                    cert.assert_not_called()

    def test_rollback_without_archive(self):
        sha = 'b'*64
        with patch.object(pub,'admin',side_effect=[{'prevReleases':[{'sha256':sha}]}, {}]) as admin, \
                patch.object(pub,'check_online') as check:
            pub.rollback()
            admin.assert_called_with('rollback', {'sha256':sha})
            check.assert_called_once_with(sha)

    def test_push_failure_propagates(self):
        apk = self.tmp/'test.apk'
        apk.write_bytes(b'fake')
        failure = subprocess.CalledProcessError(7, 'git')
        with patch.object(sys,'argv',['release_all','--apk',str(apk)]), patch.dict(os.environ, GH_TOKEN='fixture'), \
                patch.object(release,'preflight'), patch.object(release,'verify',return_value=('1.0.0',1)), \
                patch.object(release,'git',side_effect=['a'*40,'',failure]), patch.object(release,'publish') as publish, \
                patch.object(release,'github') as github:
            with self.assertRaises(subprocess.CalledProcessError) as caught:
                release.main()
            self.assertEqual(caught.exception.returncode, 7)
            github.assert_not_called()
            publish.assert_not_called()

    def test_commit_only_tree_dry_run_and_divergence(self):
        with patch.object(api,'ROOT',self.tmp), patch.object(api,'call') as remote:
            api.git('init','-q')
            f = self.tmp/'tracked'
            f.write_bytes(b'old')
            api.git('add','tracked')
            api.git('-c','user.name=test','-c','user.email=test@localhost','commit','-qm','fixture')
            f.write_bytes(b'dirty')
            item, = api.tree('HEAD')
            self.assertEqual(api.git('cat-file','blob',item['sha']), b'old')
            api.push('HEAD',True)
            remote.assert_not_called()
            remote.return_value = {'object':{'sha':'e'*40}}
            with self.assertRaises(ValueError):
                api.push('HEAD',False)
            remote.assert_called_once_with('GET','ref/heads/main')

    def test_bump_rolls_back(self):
        for name, _ in bump_ver.FIELDS:
            p = self.tmp/name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes((ROOT/name).read_bytes())
        originals, _, code = bump_ver.read_versions(self.tmp)
        replace = bump_ver.replace

        def fail_second(path, text):
            if path.name == 'package.json':
                raise OSError('fixture')
            replace(path, text)

        with patch.object(bump_ver,'replace',fail_second), self.assertRaises(OSError):
            bump_ver.bump('3.0.0',code+1,self.tmp)
        with self.assertRaises(ValueError):
            bump_ver.bump('3.0.0',code,self.tmp)
        self.assertEqual(bump_ver.read_versions(self.tmp)[0], originals)

    def test_seed_and_credential_scan(self):
        p = self.tmp/'sample'
        for rel, data, blocked in [('a.py','KS_PASS'+' = "x"',True), ('a.py','pass'+':x',True),
                                   ('a.md','2026'+'1440105',True), ('a.md','2099000'+'1234',False),
                                   ('data/schedule.json','{"cells":[1]}',True), ('web/data/schedule.json','{"user":""}',False),
                                   ('a.p12','',True), ('_edgeprof_fx/a','',True)]:
            p.write_text(data)
            self.assertEqual(any(level=='BLOCK' for level, *_ in scan_secrets.scan(rel,p)), blocked, rel)

    def test_private_default(self):
        with patch.object(paths,'PRIVATE',self.tmp/'private'), patch.object(paths,'ROOT',self.tmp):
            for kind in ['schedule','homework']:
                paths.store(kind, {'user':'fixture'})
                self.assertEqual(json.loads((paths.PRIVATE/(kind+'.json')).read_bytes())['user'],'fixture')
                with self.assertRaises(ValueError):
                    paths.store(kind, {'user':'fixture'},True)
            self.assertEqual(list(self.tmp.iterdir()), [paths.PRIVATE])

    def test_period_width(self):
        html = "<div class='div1' id='{}'><div style='padding-bottom:5px;clear:both;'>" \
               "<font style='font-weight: bolder'>A</font><br>B<br>C<br>D</div></div></td>"
        rows = parse_kb.parse(''.join(html.format(k) for k in ('k11','k110','k1-11')))
        self.assertEqual([r['period'] for r in rows],[1,10,11])


if __name__ == '__main__':
    unittest.main()
