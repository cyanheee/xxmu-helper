"""先验证所有版本声明，再逐文件替换；写入失败时恢复原文件。"""
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile

ROOT = Path(__file__).resolve().parents[1]
FIELDS = [
    ('web/src/version.js', r'''(?<=APP_VERSION = ')[\d.]+(?=')'''),
    ('web/src/version.js', r'(?<=APP_CODE = )\d+(?=;)'),
    ('package.json', r'(?<="version": ")[\d.]+(?=")'),
    ('android/AndroidManifest.xml', r'(?<=android:versionName=")[\d.]+(?=")'),
    ('android/AndroidManifest.xml', r'(?<=android:versionCode=")\d+(?=")'),
]


def read_versions(root):
    originals, versions = {}, []
    for name, pattern in FIELDS:
        path = root / name
        originals[path] = path.read_bytes().decode('utf8')
        hits = re.findall(pattern, originals[path])
        if len(hits) != 1:
            raise ValueError(f'{name} 版本声明缺失或重复')
        versions.append(hits[0])
    names = (versions[0], versions[2], versions[3])
    codes = (versions[1], versions[4])
    if len(set(names)) != 1 or len(set(codes)) != 1:
        raise ValueError('三处版本声明不一致')
    return originals, names[0], int(codes[0])


def replace(path, text):
    with NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        temp = Path(tmp.name)
        tmp.write(text.encode('utf8'))
    try:
        temp.chmod(path.stat().st_mode)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def bump(version, code, root=ROOT):
    original, _, old = read_versions(root)
    if not re.fullmatch(r'\d+\.\d+\.\d+', version) or not old < code <= 2100000000:
        raise ValueError('请检查版本名并递增版本号')
    updated = original.copy()
    for (name, pattern), value in zip(FIELDS, [version, str(code), version, version, str(code)]):
        path = root / name
        updated[path] = re.sub(pattern, value, updated[path])
    written = []
    try:
        for path, text in updated.items():
            replace(path, text)
            written.append(path)
    except BaseException:
        for path in reversed(written):
            replace(path, original[path])
        raise


if __name__ == '__main__':
    bump(sys.argv[1], int(sys.argv[2]))
