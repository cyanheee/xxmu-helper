"""独立 staging 构建，验签和资源检查通过后才归档交付。"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

from verify_apk import ROOT, DIST, BT, AAPT, SDK, SIGNER, verify

ANDROID = ROOT / 'android'
LIB = Path(os.environ.get('ANDROID_JAR') or SDK / 'platforms/android-33/android.jar')
KEYSTORE = ANDROID / 'xxmu.jks'


def run(*args, **kwargs):
    subprocess.run(args, cwd=ROOT, check=True, **kwargs)


def signing_env():
    env = os.environ.copy()
    secret = Path.home() / '.xxmu/build-secret.json'
    for name in ('KS_PASS', 'KEY_PASS'):
        key = 'XXMU_' + name
        if not env.get(key) and secret.exists():
            env[key] = json.loads(secret.read_text('utf-8-sig')).get(name.lower())
        if not env.get(key):
            raise SystemExit('缺少签名环境变量 ' + key)
    return env


def assemble(stage, out=None):
    gen, classes, dex = [stage / name for name in ('gen', 'classes', 'dex')]
    for folder in (gen, classes, dex):
        folder.mkdir()
    assets = stage / 'assets'
    shutil.copytree(DIST, assets)
    unsigned, aligned, signed = [stage / (n + '.apk') for n in ('unsigned','aligned','signed')]
    run(AAPT, 'compile', '--dir', ANDROID/'res', '-o', stage/'res.zip')
    run(AAPT, 'link', '-o', unsigned, '-I', LIB, '--manifest', ANDROID/'AndroidManifest.xml',
        '-R', stage/'res.zip', '--java', gen, '--min-sdk-version', '24', '--target-sdk-version',
        '33', '-A', assets, '--auto-add-overlay')
    sources = stage / 'sources.txt'
    sources.write_text(''.join(f'"{p.as_posix()}"\n' for d in (ANDROID/'src', gen)
                               for p in sorted(d.rglob('*.java'))), encoding='utf8')
    jars = sorted((ANDROID/'libs').glob('*.jar'))
    cp = ['-classpath', os.pathsep.join(map(str, jars))] if jars else []
    run('javac', '-source', '8', '-target', '8', '-encoding', 'UTF-8', '-bootclasspath', LIB,
        '-d', classes, *cp, '@'+str(sources))
    with zipfile.ZipFile(stage/'classes.jar', 'w') as jar:
        for path in sorted(classes.rglob('*.class')):
            jar.write(path, path.relative_to(classes))
    run('java', '-cp', BT/'lib/d8.jar', 'com.android.tools.r8.D8', '--min-api', '24',
        '--lib', LIB, '--output', dex, stage/'classes.jar', *jars)
    if not (dex/'classes.dex').is_file():
        raise ValueError('未生成主 dex')
    with zipfile.ZipFile(unsigned, 'a', zipfile.ZIP_DEFLATED) as apk:
        for path in sorted(dex.glob('classes*.dex')):
            apk.write(path, path.name)
    run(BT/('zipalign.exe' if os.name=='nt' else 'zipalign'), '-f', '4', unsigned, aligned)
    run('java', '-jar', SIGNER, 'sign', '--ks', KEYSTORE, '--ks-key-alias', 'xxmu',
        '--ks-pass', 'env:XXMU_KS_PASS', '--key-pass', 'env:XXMU_KEY_PASS', '--out', signed,
        aligned, env=signing_env())
    version, _ = verify(signed, DIST)
    archive = out or ROOT / 'apk' / f'xxmu-helper-v{version}.apk'
    archive.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(signed, archive)
    return archive


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--install', action='store_true', help='验证成功后用 adb 安装')
    parser.add_argument('--out', type=Path, help='仅写指定 APK 文件，不归档、不交付桌面')
    parser.add_argument('--no-deliver', action='store_true', help='跳过桌面和状态更新，默认仍归档到 apk/')
    args = parser.parse_args()
    if not KEYSTORE.is_file():
        raise SystemExit(f'缺少签名库：{KEYSTORE}')
    node = shutil.which('node') or shutil.which(r'C:\Program Files\nodejs\node.exe')
    if not node:
        raise SystemExit('找不到 Node.js，请检查 PATH')
    run(node, 'tools/check_web.js')
    run(node, 'tools/build_web.mjs')
    base = ROOT/'build/apk-staging'
    base.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=base) as tmp:
        apk = assemble(Path(tmp), args.out)
    print('APK:', apk.resolve())
    if not args.out and not args.no_deliver:
        run(sys.executable, 'tools/deliver.py', '--apk', apk, '--no-state')
        run(sys.executable, 'tools/state.py', '--apk', apk)
        run(sys.executable, 'tools/deliver.py', '--no-apk')
    if args.install:
        run('adb', 'install', '-r', apk)


if __name__ == '__main__':
    main()
