"""旧 android/assets 同步已废弃；正式包直接使用 build/web-dist。"""
import argparse
import subprocess
from verify_apk import ROOT, DIST

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    if not parser.parse_args().check:
        subprocess.run(['node', 'tools/build_web.mjs'], cwd=ROOT, check=True)
    for name in ('bundle.js', 'index.html'):
        if not (DIST/name).is_file() or not (DIST/name).stat().st_size:
            raise SystemExit('缺少前端产物：' + name)
