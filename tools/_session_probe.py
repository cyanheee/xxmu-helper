"""已归档。仅统计本地脱敏样本，禁止真实账号或联网。"""
import argparse
import re
from pathlib import Path

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--i-understand-insecure', required=True, action='store_true')
    parser.add_argument('sample', type=Path)
    t = parser.parse_args().sample.read_text(encoding='utf8')
    for kw in ['PDDAccessToken','pdd_user_id','pdd_user_uin','add_cookie','\\u9876\\u53f7','\\u4e92\\u65a5','\\u662f\\u5426\\u767b\\u5f55','isLogin','session_id']:
        ms=list(re.finditer(re.escape(kw),t))
        print(f'{kw}: {len(ms)}')
