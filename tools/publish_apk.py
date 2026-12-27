"""通过 Worker 管理接口上传候选并单独切换版本。凭据：XXMU_ADMIN_KEY。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler

from verify_apk import ROOT, verify, verify_cert

BASE = 'https://xxmu-auth.pages.dev'


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def request(url, data=None, headers=None):
    req = Request(url, data=data, headers=headers or {})
    with build_opener(NoRedirect).open(req, timeout=180) as response:
        return response.status, response.headers, response.read()


def admin(action, body=None):
    headers = {'X-Admin-Key': os.environ['XXMU_ADMIN_KEY']}
    if isinstance(body, bytes):
        headers['Content-Type'] = 'application/octet-stream'
    elif body is not None:
        headers['Content-Type'] = 'application/json'
        body = json.dumps(body).encode()
    result = json.loads(request(BASE+'/v1/admin/'+action, body, headers)[2])
    if result.get('ok') is not True:
        raise ValueError('管理操作失败')
    return result


def preflight():
    subprocess.run([sys.executable, 'tools/scan_secrets.py'], cwd=ROOT, check=True)


def check_online(expected, local=None):
    # 只重试只读请求；绝不重放切换指针操作。
    for delay in (0, 2, 5, 15, 40):
        time.sleep(delay)
        cfg = json.loads(request(BASE+'/v1/config?t='+str(time.time_ns()))[2])
        latest = cfg['latest']
        if latest['sha256'] == expected:
            break
    else:
        raise ValueError('线上配置未切换至目标 SHA')
    url = latest['url']
    if urlsplit(url).scheme != 'https':
        raise ValueError('下载链接必须使用 HTTPS')
    status, _, blob = request(url)
    if status != 200 or hashlib.sha256(blob).hexdigest() != expected or len(blob) != latest['size']:
        raise ValueError('整包校验失败')
    start = len(blob)//2
    end = min(start+1023, len(blob)-1)
    status, headers, part = request(url, headers={'Range': f'bytes={start}-{end}'})
    if (not start or status != 206 or headers.get('X-Apk-Sha256') != expected or
            headers.get('Content-Range') != f'bytes {start}-{end}/{len(blob)}' or
            part != (blob if local is None else local)[start:end+1]):
        raise ValueError('分段下载校验失败')
    (ROOT/'build').mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT/'build') as tmp:
        apk = Path(tmp)/'online.apk'
        apk.write_bytes(blob)
        verify_cert(apk)
    return latest


def rollback(sha=None):
    history = admin('releases')['prevReleases']
    if not history or (sha and not any(r['sha256'] == sha for r in history)):
        raise ValueError('找不到指定历史版本')
    target = sha or history[0]['sha256']
    admin('rollback', {'sha256': target})
    return check_online(target)


def publish(apk, notes=None, candidate=False, base=BASE):
    blob = apk.read_bytes()
    version, code = verify(apk)
    if blob != apk.read_bytes():
        raise ValueError('验包期间文件发生变化')
    sha = hashlib.sha256(blob).hexdigest()
    query = urlencode(dict(ver=version, code=code, name=apk.name, publish=0, base=base))
    meta = admin('upload?'+query, blob)['apk']
    if meta['sha256'] != sha or meta['size'] != len(blob):
        raise ValueError('上传候选校验失败')
    if candidate:
        return meta
    body = {'sha256': sha}
    if notes is not None:
        body['notes'] = notes
    admin('publish', body)
    return check_online(sha, blob)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--apk', type=Path)
    group.add_argument('--rollback', nargs='?', const='')
    parser.add_argument('--notes')
    parser.add_argument('--notes-file', type=Path)
    parser.add_argument('--no-publish', action='store_true')
    args = parser.parse_args()
    preflight()
    if args.rollback is not None:
        print(rollback(args.rollback))
    else:
        notes = args.notes_file.read_text('utf8').strip() if args.notes_file else args.notes
        print(publish(args.apk, notes, args.no_publish))


if __name__ == '__main__':
    main()
