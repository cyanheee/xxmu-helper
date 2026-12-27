import argparse
from pathlib import Path
from publish_apk import admin, preflight

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('file', type=Path)
    notes = parser.parse_args().file.read_text('utf8').strip()
    preflight()
    result = admin('config', {'latest': {'notes': notes}})
    if result['cfg']['latest']['notes'] != notes:
        raise SystemExit('更新说明保存失败')
