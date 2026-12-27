"""扫描 Git 跟踪文件及未忽略的新文件。BLOCK 退出 1，WARN 仅 --strict 退出 2。"""
import argparse
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
BLOCK_PATHS = [
    (r'\.jks$', '签名密钥库'),
    (r'\.keystore$', '签名密钥库'),
    (r'DEPLOY-OUT\.txt$', '部署输出（含 ADMIN_KEY）'),
    (r'_ghtoken|^ghtoken\.txt$', 'GitHub Token 文件'),
    (r'^build_scan/', '学习通页面全量快照（含真实学号与课程）'),
    (r'^build_html', '学习通页面分片（含真实作业状态）'),
    (r'^data/session\.json$', '教务会话 cookie'),
    (r'^data/captcha\.jpg$', '验证码图'),
    (r'^data/.*\.pkl$', 'Python 会话 pickle'),
    (r'^data/.*\.db$', 'cookie 数据库'),
    (r'secrets\.json$', '学号密码'),
]

# 「体积大 / 是产物」而不是「泄密」的，不归 BLOCK：
# 历史安装包一共 50 多个、16 MB，公开仓库里既没必要也拖慢 clone，
# 但它们本身不含任何秘密（签名在前，内容是公开的 APK）。
# 和密钥库混在 BLOCK 里只会让真正的问题（1 个 .jks）被 50 行包名淹没。
# 下面定义完 BUILD_PATHS 之后再补进去。

# ---------------- IGNORE：构建产物，确认 .gitignore 覆盖即可 ----------------
BUILD_PATHS = [
    (r'^android/build/', '打包中间产物'),
    (r'^android/assets/', 'web/ 的构建副本（build_apk.py 生成）'),
    (r'^build_/', '打包中间产物'),
    (r'^\.wrangler/', 'wrangler 本地状态'),
    # 历史安装包一共 50 多个、16 MB，公开仓库里既没必要也拖慢 clone，
    # 但它们本身不含任何秘密（签名在前，内容是公开的 APK）。
    # 和密钥库混在 BLOCK 里只会让真正的问题（1 个 .jks）被 50 行包名淹没。
    (r'^apk/.*\.apk$', '历史安装包（走 Releases，不进仓库）'),
    (r'^apk/.*\.notes\.txt$', '发版说明（随 Release 一起放）'),
]

# ---------------- 内容里的密钥形态 ----------------
SECRET_PATTERNS = [
    (r'cfut_[A-Za-z0-9_\-]{20,}', 'Cloudflare API Token', '立刻吊销并换新'),
    (r'\bsk-[A-Za-z0-9]{20,}', 'OpenAI 风格密钥', '换新'),
    (r'\bAKIA[0-9A-Z]{16}\b', 'AWS Access Key', '换新'),
    (r'(?i)(admin[_-]?key|api[_-]?key|secret[_-]?key)\s*[=:]\s*["\']?[A-Za-z0-9_\-]{16,}',
     '疑似硬编码密钥', '改成从环境变量读'),
]

# ---------------- 个人信息 ----------------
PII_PATTERNS = [
    (r'\b1[3-9]\d{9}\b', '疑似手机号'),
    (r'\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b', '邮箱'),
]
ALLOW_VALUES = {
    '202500000999',     # 测试用例
    '1097668324',       # QQ 群号（公开）
    '572833261',        # 作者 QQ（旧，历史存档仍在用）
    '572833261@qq.com',  # 作者邮箱（旧，历史存档仍在用）
    '692962849',        # 作者 QQ（自本版起对外公开）
    '692962849@qq.com',  # 作者邮箱（公开）
    '13800000000',      # 测试手机号
    '03733029485',      # 学校招生办（公开信息）
    '3527049930',       # 学校官方 QQ（公开信息）
    'ADMIN_KEY_HERE',   # 测试里的占位
}
SKIP_EXT = {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.apk', '.jar',
            '.jks', '.keystore', '.zip', '.pyc', '.so', '.dex', '.ttf',
             '.woff', '.class', '.idsig'}

BLOCK_PATHS.extend([(r'\.p12$', '签名密钥库'), (r'_edgeprof_', '浏览器配置')])
HIGH = [
    (r'''(?i)\b(?:ks_pass|key_pass)["']?\s*[:=]\s*["'][^"'\r\n]+["']''', '签名口令'),
    (r'''(?i)\bpass:[^\s"'${}]+''', '固定口令'),
    (r'-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----', '私钥'),
    (r'(?<!\d)(?!2099000)20\d{9}(?!\d)', '疑似真实学号'),
]


def scan(rel, path):
    for pat, reason in BLOCK_PATHS + BUILD_PATHS:
        if re.search(pat, rel, re.I):
            yield 'BLOCK', reason, 0
            return
    if path.suffix.lower() in SKIP_EXT:
        return
    if re.search(r'(?:^|/)data/(schedule|homework)\.json$', rel):
        try:
            data = json.loads(path.read_bytes())
            if not isinstance(data, dict) or any(data.get(k) for k in ('user','cells','works','courses','exams')):
                yield 'BLOCK', '个人种子', 0
        except ValueError:
            yield 'BLOCK', '种子损坏', 0
    with path.open(encoding='utf8', errors='replace') as stream:
        for n, line in enumerate(stream, 1):
            for pattern, name, *_ in HIGH + SECRET_PATTERNS:
                if re.search(pattern, line):
                    yield 'BLOCK', name, n
            for pattern, name in PII_PATTERNS:
                if any(m[0] not in ALLOW_VALUES for m in re.finditer(pattern, line)):
                    yield 'WARN', name, n


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--path', type=Path, action='append')
    parser.add_argument('--strict', action='store_true')
    parser.add_argument('--quiet', action='store_true')
    args = parser.parse_args()
    if args.path:
        files = (p.absolute() for base in args.path for p in
                 (base.rglob('*') if base.is_dir() else [base]) if not p.is_dir())
    else:
        names = subprocess.check_output(['git','ls-files','-z','--cached','--others','--exclude-standard'], cwd=ROOT)
        files = (ROOT/name.decode() for name in names.split(b'\0') if name)
    counts = {'BLOCK': 0, 'WARN': 0}
    for path in files:
        rel = path.relative_to(ROOT).as_posix() if path.is_relative_to(ROOT) else path.as_posix()
        if path.is_symlink() or not path.exists():
            continue
        for level, name, n in scan(rel, path):
            counts[level] += 1
            if not args.quiet and counts[level] <= 40:
                print(level, name, re.sub(r'\d{11,}', '***', rel), n)
    print(counts)
    return 1 if counts['BLOCK'] else 2 if args.strict and counts['WARN'] else 0


if __name__ == '__main__':
    raise SystemExit(main())
