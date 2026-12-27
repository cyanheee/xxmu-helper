"""兼容旧入口，统一走验包和不可变发布流程。"""
import argparse
from pathlib import Path
from publish_apk import BASE, preflight, publish

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('apk', type=Path)
    parser.add_argument('--url', default=BASE+'/v1/apk')
    args = parser.parse_args()
    url = args.url.split('?')[0]
    if not url.endswith('/v1/apk'):
        parser.error('下载地址必须以 /v1/apk 结尾')
    preflight()
    print(publish(args.apk, base=url.removesuffix('/v1/apk')))
