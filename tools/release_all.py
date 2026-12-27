"""从已提交且干净的 HEAD 发布。--no-push 仅跳过 GitHub；--dry-run 不联网。"""
import argparse
import json
import os
from pathlib import Path
import subprocess
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from publish_apk import ROOT, preflight as scan_preflight, publish, verify

REPO = 'cyanheee/xxmu-helper'


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT, text=True).strip()


def github(path, body, method='POST', upload=False):
    host = 'uploads' if upload else 'api'
    url = f'https://{host}.github.com/repos/{REPO}/releases' + path
    headers = {'Authorization': 'Bearer '+os.environ['GH_TOKEN'],
               'Content-Type': 'application/octet-stream' if upload else 'application/json'}
    req = Request(url, body if upload else json.dumps(body).encode(), headers, method=method)
    with urlopen(req, timeout=600) as response:
        return json.load(response)


def preflight(notes_file):
    if not notes_file:
        raise SystemExit('发布需要 --notes-file 指定本次发版说明')
    scan_preflight()
    subprocess.run(['node', 'tools/check_web.js', '--release', '--notes', notes_file.resolve()],
                   cwd=ROOT, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apk', required=True, type=Path)
    parser.add_argument('--notes-file', type=Path)
    parser.add_argument('--no-push', action='store_true')
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    commit = git('rev-parse', 'HEAD')
    if git('status', '--porcelain'):
        raise SystemExit('请先提交发布内容并清理工作区')
    preflight(args.notes_file)
    blob = args.apk.read_bytes()
    version, _ = verify(args.apk)
    tag = 'v'+version
    notes = args.notes_file.read_text('utf8').strip() if args.notes_file else None
    print(tag, commit)
    if args.dry_run:
        return
    if not args.no_push:
        if not os.getenv('GH_TOKEN'):
            raise SystemExit('缺少 GH_TOKEN')
        # 使用凭据助手；不写 origin、不把密钥放到命令行。
        git('push', f'https://github.com/{REPO}.git', commit+':refs/heads/main')
        draft = github('', dict(tag_name=tag, target_commitish=commit, name=tag, body=notes or '', draft=True))
        path = '/'+str(draft['id'])
        asset = github(path+'/assets?'+urlencode({'name': args.apk.name}), blob, upload=True)
        if asset['size'] != len(blob) or asset['state'] != 'uploaded':
            raise ValueError('附件上传失败')
    if git('rev-parse','HEAD') != commit or git('status','--porcelain') or args.apk.read_bytes() != blob:
        raise ValueError('发布期间工作区发生变化')
    publish(args.apk, notes)
    if not args.no_push:
        github(path, {'draft': False}, 'PATCH')


if __name__ == '__main__':
    main()
