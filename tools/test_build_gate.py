"""隔离的 Web 构建与 APK 纯资产回归，不需要 SDK、签名库或历史包。"""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
import zipfile

from verify_apk import ROOT, check_assets


class BuildGate(unittest.TestCase):
    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding='utf8')

    def setUp(self):
        (ROOT/'build').mkdir(exist_ok=True)
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=ROOT/'build')))
        (self.root/'tools').mkdir()
        for file in ['tools/check_web.js', 'tools/build_web.mjs', 'package.json']:
            shutil.copyfile(ROOT/file, self.root/file)
        self.write('android/AndroidManifest.xml', '<manifest xmlns:android="http://schemas.android.com/apk/res/android" '
                   'android:versionName="2.24.0" android:versionCode="22400"/>')
        self.write('android/res/xml/network_security_config.xml', '<network-security-config/>')
        self.write('web/src/version.js', "export const APP_VERSION = '2.24.0';\nexport const APP_CODE = 22400;")
        self.write('web/src/boot.js', 'window.seed = {user:"",cells:[],works:[]};')
        self.write('web/src/styles/index.css', 'body{color:red}')
        self.write('web/src/shell.html', '<link rel="stylesheet" href="bundle.css"><script src="bundle.js" defer></script>')
        self.write('web/jsQR.js', 'window.jsQR = function(){};')

    def node(self, *args, expected=0):
        result = subprocess.run(['node', *args], cwd=self.root, capture_output=True)
        self.assertEqual(result.returncode, expected, result.stderr.decode('utf8', 'replace'))

    def test_source_and_release(self):
        self.node('tools/check_web.js')
        self.assertFalse((self.root/'build').exists())
        self.write('notes.txt', '已更新。更新群：123')
        self.node('tools/check_web.js', '--release', '--notes', 'notes.txt')
        self.write('notes.txt', '管理员后台。更新群：123')
        self.node('tools/check_web.js', '--release', '--notes', 'notes.txt', expected=1)
        self.write('web/src/version.js', "export const APP_VERSION='2.24.0';\nexport const APP_CODE=22310;")
        self.node('tools/check_web.js', expected=1)

    def test_source_rejections(self):
        for file, text in [('web/src/sub/bad.js', 'export const = ;'),
                           ('android/res/xml/network_security_config.xml', '<domain includeSubdomains="true">edu.cn</domain>'),
                           ('web/src/shell.html', '<button onclick="run()">'),
                           ('web/src/shell.html', '<script src="old.js"></script>')]:
            path = self.root/file
            saved = path.read_bytes() if path.exists() else None
            self.write(file, (saved or b'').decode() + text)
            self.node('tools/check_web.js', expected=1)
            if saved is None:
                path.unlink()
            else:
                path.write_bytes(saved)

    def test_manifest(self):
        self.node('tools/build_web.mjs')
        folder = self.root/'build/web-dist'
        meta = self.root/'build/web-manifest.json'
        files = {p.relative_to(folder).as_posix(): dict(bytes=p.stat().st_size,
                 sha256=hashlib.sha256(p.read_bytes()).hexdigest()) for p in folder.rglob('*') if p.is_file()}
        self.assertEqual(set(files), {'bundle.css', 'bundle.js', 'index.html', 'jsQR.js'})
        self.assertEqual(json.loads(meta.read_bytes()), dict(version='2.24.0', code=22400, files=files))
        self.write('web/src/styles/index.css', ' ')
        self.node('tools/build_web.mjs', expected=1)
        self.assertFalse(meta.exists())
        (self.root/'web/src/styles/index.css').unlink()
        self.node('tools/build_web.mjs', expected=1)

    def test_zip_assets(self):
        dist = self.root/'dist'
        apk = self.root/'fixture.apk'
        for case in ['valid', 'extra', 'missing', 'modified', 'user', 'duplicate', 'outside', 'snapshot']:
            with self.subTest(case=case):
                script = r'const pattern=/20\d{9}/;const seed={user:"",cells:[],works:[]};'
                if case == 'user':
                    script = 'const seed={user:"20990000001"};'
                if case == 'snapshot':
                    script = 'const seed={works:[{"name":"fixture"}]};'
                with zipfile.ZipFile(apk, 'w') as z:
                    for file, text in [('index.html','ok'), ('bundle.js',script), ('bundle.css','body{}')]:
                        self.write('dist/'+file, text)
                        if case == 'missing' and file == 'bundle.css':
                            continue
                        z.writestr('assets/'+file, 'changed' if case == 'modified' else (dist/file).read_bytes())
                    if case == 'extra':
                        z.writestr('assets/old.js', '')
                    if case == 'duplicate':
                        with self.assertWarns(UserWarning):
                            z.writestr('assets/index.html', 'ok')
                    if case == 'outside':
                        z.writestr('res/raw/example.json', '{"user": "20990000001"}')
                with zipfile.ZipFile(apk) as z:
                    if case == 'valid':
                        check_assets(z, dist)
                    else:
                        with self.assertRaises(ValueError):
                            check_assets(z, dist)


if __name__ == '__main__':
    unittest.main()
