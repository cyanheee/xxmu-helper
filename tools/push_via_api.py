"""仅同步直接后继提交，保留原始提交 SHA；分叉或合并提交由人工处理。"""
import argparse
import base64
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
API = 'https://api.github.com/repos/cyanheee/xxmu-helper/git/'


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT)


def call(method, path, data=None):
    headers = {'Authorization': 'Bearer '+os.environ['GH_TOKEN'], 'Content-Type': 'application/json'}
    req = Request(API+path, json.dumps(data).encode() if data else None, headers, method=method)
    with urlopen(req, timeout=120) as response:
        return json.load(response)


def tree(commit):
    entries = []
    for record in git('ls-tree','-rz',commit).split(b'\0'):
        if record:
            meta, path = record.decode().split('\t',1)
            mode, kind, sha = meta.split()
            if kind != 'blob':
                raise ValueError('不支持子模块')
            entries.append(dict(mode=mode, type=kind, sha=sha, path=path))
    return entries


def push(ref, dry_run):
    commit = git('rev-parse','--verify','--end-of-options',ref+'^{commit}').decode().strip()
    entries = tree(commit)
    if dry_run:
        print(commit, len(entries))
        return
    remote = call('GET','ref/heads/main')['object']['sha']
    if remote == commit:
        return
    if git('show','-s','--format=%P',commit).decode().split() != [remote]:
        raise ValueError('远端不是本次提交的唯一父提交，请人工处理')
    existing = {e['sha'] for e in tree(remote)}
    for item in entries:
        sha = item['sha']
        if sha not in existing:
            data = base64.b64encode(git('cat-file','blob',sha)).decode()
            if call('POST','blobs',dict(content=data,encoding='base64'))['sha'] != sha:
                raise ValueError('远端文件哈希不一致')
            existing.add(sha)
    result = call('POST','trees',{'tree':entries})
    if result['sha'] != git('rev-parse',commit+'^{tree}').decode().strip():
        raise ValueError('远端目录树不一致')
    fields = git('show','-s','--format=%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI',commit).decode().strip().split('\0')
    message = git('cat-file','commit',commit).split(b'\n\n',1)[1].decode()
    data = dict(message=message, tree=result['sha'], parents=[remote],
                author=dict(zip(('name','email','date'),fields[:3])),
                committer=dict(zip(('name','email','date'),fields[3:])))
    if call('POST','commits',data)['sha'] != commit:
        raise ValueError('提交无法原样重建，未移动远端引用')
    call('PATCH','refs/heads/main',{'sha':commit,'force':False})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--commit',default='HEAD')
    parser.add_argument('--dry-run',action='store_true')
    args = parser.parse_args()
    push(args.commit,args.dry_run)


if __name__ == '__main__':
    main()
