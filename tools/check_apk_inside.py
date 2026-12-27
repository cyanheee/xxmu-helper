"""只检查包内结构、资源及符号；发布前另跑 verify_apk.py。"""
import argparse
from pathlib import Path
from zipfile import BadZipFile
from verify_apk import DIST, check_inside

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument('path', nargs='?', type=Path)
    target.add_argument('--apk', type=Path)
    parser.add_argument('--info', action='store_true', help='仅展示结果，检查失败也返回 0')
    args = parser.parse_args()
    try:
        check_inside(args.apk or args.path, DIST)
        print('包内检查通过')
    except (BadZipFile, ValueError, OSError, KeyError) as error:
        print('包内检查失败：', error)
        raise SystemExit(0 if args.info else 1)
