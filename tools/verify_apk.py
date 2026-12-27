"""验签、核对版本、逐项验证 Web 资产及包内数据；默认只查当前版本。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / 'build/web-dist'
SDK = Path(os.getenv('ANDROID_HOME') or 'D:/android-sdk')
BT = SDK / 'build-tools/33.0.2'
SIGNER = BT / 'lib/apksigner.jar'
AAPT = BT / ('aapt2.exe' if os.name == 'nt' else 'aapt2')
EXPECT_CERT_SHA256 = "0e6848450afca6dfba98588c1c684367ee38a9e5752706a80f88ee8a11157799"

# 本版必须能在 dex 里找到的字符串（改的是 Java，改注释不会让符号出现）
# 这几条是 v1.1.2 的抓账号修复，必须一直在，属于回归护栏。
NEW_DEX_SYMBOLS = [
    "PLACEHOLDER_WORDS",
    "isPlaceholderLike",
    "placeholderJsArray",
    # v1.1.4 的分段下载：缺了任何一个都说明 Http.java 没编进去，
    # 前端却已经按「有进度」在显示，用户会看到按钮永远停在「下载中…」。
    "probeLength",
    "fetchRange",
    "downloadSingle",
    "onApkProgress",
    # v1.1.6 校园图片上传：Http.uploadRaw 不塞 X-Admin-Key（学生也是上传者），
    # 缺了它前端点「选照片」会走一条根本不存在的桥。
    "uploadRaw",
    "pickPhotoForUpload",
    "handlePhotoResult",
    "notifyPhotoUploaded",
    # v1.1.6 顺带修的老 bug：WebChromeClient 默认不实现 onJsPrompt，
    # 页面里所有 prompt() 静默返回 null。这个类不存在就等于没修。
    "onJsPrompt",
    # v1.1.7 上传时把设备指纹一起带上：限流键从 IP 改成 fp。
    # 少了它，全校几百人共用一个出口 IP，第 4 张图 / 第 6 条留言就开始 429。
    "xxmu_fp",
    # v1.1.8 审计修复（docs/audit-backend.md + docs/audit-frontend.md）：
    # 服务端那几个符号不在 dex 里（它们是 worker.js 的），放到下面的
    # WORKER_SYMBOLS 检查。dex 这边只盯真正编进包的 Java 侧改动。
    "sha256",
    # v1.1.8 桥的白名单：httpGet 带教务 Cookie，uploadApk 能读文件，
    # 两个都必须先验目标。
    "allowedCookieHost",
    "insideAppDirs",
    # v1.1.8 二维码解码搬到后台线程 + 采样（4 万像素原图在 UI 线程解会 ANR）。
    "decodeQrFromUri",
    "recycleQuietly",
    # v1.1.9：选包回调也搬后台线程 + try-with-resources + 失败删半截文件
    "xxmu-pickapk",
    # v1.1.41 课程提醒三档：Java 侧符号必须真的编进 dex
    "xxmu_class_reminder_silent",
    "openSmsDraft",
    "previewReminder",
    "MODE_SILENT",
    "MODE_SMS",
    # v1.1.39 主题系统：Java 侧符号必须真的编进 dex（只改注释不会出现）
    "isSystemDark",
    "setAppTheme",
    "applyAppTheme",
    "themeDarkNow",
]

# 旧版分文件包按文件合并全部历史检查。新版压缩包逐字节比对构建产物。
LEGACY = [('assets/license.js', ['looksLikeAccount', 'PLACEHOLDER_WORDS', 'clearCheck', '\\d{6,20}']),
 ('assets/app.js',
  ['kbMismatchAck',
   'kbMismatchToastShown',
   'APKDL',
   '__onApkProgress',
   '重试下载',
   'function listNewFirst(a, b)',
   'LIST.slice().sort(listNewFirst)',
   '教务已绑定',
   'admListHidden',
   'adm-kbline',
   '教务网登录学号 · 已验证',
   'function openRebind(all)',
   'AUTH.Admin.rebindAll(',
   'AUTH.Admin.rebindUndo(',
   'function checkUpdateOnFirstPaint()',
   'requestAnimationFrame(() => window.requestAnimationFrame(fire))',
   'AUTH.localizeUrl(rawUrl)',
   'isDoneStatus',
   'status_known',
   'loadRevPhotos',
   'loadRevFb',
   'revPhotoList',
   'function errText',
   'function hintInto',
   'SYNCING',
   'crowded',
   'it.__x = x',
   'revPhotoSrc',
   '尺寸未知',
   '重新上架',
   'function firstTime',
   'function paintKbBar',
   'function kbWeekStats',
   'function kbDiagText',
   'kbBarBound',
   'function showDetail(id)',
   'DETAIL_OPEN',
   "document.getElementById('sheet').classList.add('on')",
   "act === 'zhsmode'",
   "act === 'zhsopen'",
   '登录 / 重新登录知到']),
 ('assets/about.js',
  ['btnClearCheck',
   'btnShowHwRaw',
   'Tut.afterUnlock',
   '已过期，重新登录一次',
   'btnShowKbRaw',
   'version: () => APP_VERSION']),
 ('assets/chaoxing.js',
  ['pickStatus', 'wordIn', 'status_known', 'diagReset', '未批阅', 'LAST_READ_ERR', 'readErr']),
 ('assets/zhihuishu.js',
  ['方案 C 双探针诊断版',
   'function fetchA',
   'function fetchB',
   'function secretStr',
   'getStudentHomework',
   'queryShareCourseInfo',
   '__onZhsFind',
   'MODE_KEY',
   'loginUrl: LOGIN_URL',
   '一律不碰',
   'v1.1.79',
   'OK_SENTINEL',
   'AUTH_KEY',
   'window[CB]',
   '不再自动秒关',
   'v1.1.80',
   'function courseIdOf',
   'result.courseOpenDtos',
   'totalCount',
   'function hwResponseOk',
   'pageNo: p',
   '平台确认当前没有待交作业',
   '本学期没抽到课程',
   'v1.1.83',
   'function isRedirectLoop',
   'Too many follow-up requests',
   '重定向环（不再重试）',
   '全部是重定向环',
   '改读作业页快照']),
 ('assets/sources.js',
  ['function autoSync',
   'AUTO_RUNNING',
   'AUTO_GAP = 600',
   'function statusFingerprint',
   'function fingerprintChanged',
   'function autoDiag',
   'function autoGap',
   's.refresh(function () {})',
   'autoSync, autoDiag, autoGap']),
 ('assets/yuketang.js',
  ['v1.1.81',
   'OK_SENTINEL',
   "var AUTH_KEY = 'xxmu_ykt_auth'",
   'function authed()',
   'window[CB] = function (ok, acct)',
   '当前区域：',
   '两条最可能的原因',
   "state: 'stale'",
   'v1.1.82',
   'function dedupExams(works, exams)',
   'var ded = dedupExams(works, exams);',
   'var emptyDed = dedupExams([], exams);',
   'Math.abs(wt - et) > 60000',
   '去重：删掉 ']),
 ('assets/index.html',
  ['btnShowHwRaw',
   'fbHw',
   'id="tut"',
   'id="rowTut"',
   'id="revPhotoList"',
   'id="revFbList"',
   'src="tut.js"',
   'id="admStatMsg"',
   'id="disc"',
   'id="discOk"',
   'id="discX"',
   'id="rowDisc"',
   'id="discCard"',
   'src="disc.js"',
   'id="kbBar"',
   'id="kbBarT"',
   'id="kbBarS"',
   'id="kbBarSync"',
   'id="kbBarDiag"',
   'id="btnShowKbRaw"',
   'id="sheet"',
   'id="sh-body"',
   'id="sh-name"',
   'id="admListTip"',
   'id="admListHidden"',
   'id="admRebindGo"',
   'id="admRebindUndo"',
   'id="admRebindState"',
   'id="tab-settings"',
   'id="rowSettings"',
   'id="themeInline"',
   'src="theme.js"',
   'THEME.init()',
   'id="admRebindGo"',
   'id="admRebindUndo"',
   'id="admRebindState"']),
 ('assets/disc.js',
  ['xxmu_disc_done', 'function afterUnlock', 'function replay', 'replayMode', 'function gateLocked']),
 ('assets/tut.js',
  ['xxmu_tut_done',
   'afterUnlock',
   'replay',
   'replayMode',
   "className = 'tut-view'",
   'view.appendChild(strip)',
   'TUT_CONTENT_VER',
   'TUT_FEATURES',
   'covers:',
   'since:']),
 ('assets/wiki.js',
  ['photosSection',
   'fbSection',
   'startUpload',
   'composeFeedback',
   '__onPhotoUploaded',
   'PHOTO_ERR',
   'FB_ERR']),
 ('assets/auth.js',
  ['const Photos =',
   'const Feedback =',
   '/v1/photos',
   '/v1/feedback',
   'fp: f',
   'const HARD =',
   'const KEEP =',
   'photoRaw',
   'function localizeUrl(url)',
   'localizeUrl,',
   'reportKb',
   '/v1/kbbind',
   'function kbAccount()',
   'rebindAll(',
   'rebindUndo(']),
 ('assets/sync.js',
  ['showable',
   'bad_weeks',
   'k(\\d)(\\d{1,2})',
   '(?=[^>]*padding-bottom:\\s*5px)(?=[^>]*clear:\\s*both)',
   'function diagReset',
   'function keepSample',
   'LAST.err']),
 ('assets/onboard.js', ['__onLoginSuccess = function (chk)', 'oldKb(chk)']),
 ('assets/free.js',
  ['const KFREE = (() => {',
   '?=<tr',
   'background-color',
   'function parseMatrix',
   "menucode_current', 'SB12"]),
 ('assets/theme.js',
  ['xxmu_theme',
   'function resolve(m, sys)',
   'Host.isSystemDark',
   'Host.setAppTheme(dark)',
   '__onThemeSys',
   'var prev = window.__onResume',
   'function mount(containerId)',
   'dropTransient',
   'data-theme-state',
   'transient: !!transient']),
 ('assets/app.css',
  ['html[data-theme="dark"]{',
   'color-scheme:dark;',
   '--bg:#0e1320',
   '.th-opt{',
   '.th-inline{',
   '.rm-mode{',
   '.rm-mode.on{',
   '.tut-view{',
   '.adm-odd{',
   '.adm-at{',
   '.adm-id-wrap{']),
 ('assets/reminder.js',
  ['xxmu_remind_mode',
   "MODES = ['alarm', 'silent', 'sms']",
   'mode: md',
   'rmPreview',
   'Host.previewReminder',
   'Host.openSmsDraft',
   '连堂只留最早一节',
   'if (at === null || t < at) at = t'])]

def check_launcher(apk):
    """v1.1.43：出包后确认 5 档 launcher 图标真的换成了选定方案。

    为什么不能只比 zip 条目字节：aapt2 会对 PNG 做 crunch（重新压缩），
    包内字节与源 PNG 必然不同，逐字节比会误报。判内容要**逐像素**。
    为什么不能只验「文件存在」：v1.1.15 那次「有包、有版本号，学生永远
    升不完」就是只验存在；这里还要跟磁盘上 design/icons/CURRENT.txt
    声明的方案对上，并且跟上一版 APK 的图标真的不同。
    """
    print("[5] launcher 图标（逐像素）")
    try:
        from PIL import Image, ImageChops
    except ImportError:
        print("    跳过（没装 Pillow）")
        return
    import io
    cur = os.path.join(ROOT, "design", "icons", "CURRENT.txt")
    if not os.path.exists(cur):
        print("    跳过（还没选定图标方案）")
        return
    m = re.search(r"(\d{2}_[^\s]+)", io.open(cur, encoding="utf-8").read())
    if not m:
        fail("CURRENT.txt 里读不出方案目录名")
        return
    # v2.0.0：图标方案搬到 design/icons_v2（slug 形如 07_ink），老方案目录
    # （06_夜空河字）仍在 design/icons 下。两处都找，别只认一处。
    slug = m.group(1)
    folder = os.path.join(ROOT, "design", "icons", slug)
    if not os.path.isdir(folder):
        folder = os.path.join(ROOT, "design", "icons_v2", slug)
    if not os.path.isdir(folder):
        fail("CURRENT.txt 声明了 %s，但 design/icons 与 icons_v2 下都没有这个目录" % slug)
        return
    densities = [("mdpi", 48), ("hdpi", 72), ("xhdpi", 96),
                 ("xxhdpi", 144), ("xxxhdpi", 192)]
    with zipfile.ZipFile(apk) as z:
        names = z.namelist()
        for d, n in densities:
            key = "mipmap-%s-v4/ic_launcher.png" % d
            hit = [x for x in names if x.endswith(key)]
            if not hit:
                fail("APK 里缺 " + key)
                continue
            got = Image.open(io.BytesIO(z.read(hit[0]))).convert("RGBA")
            src_path = os.path.join(folder, "launcher-%d.png" % n)
            if not os.path.exists(src_path):
                fail("方案目录缺 launcher-%d.png" % n)
                continue
            want = Image.open(src_path).convert("RGBA")
            if got.size != want.size:
                fail("%s 尺寸不对（包内 %s / 源 %s）" % (d, got.size, want.size))
                continue
            bbox = ImageChops.difference(got, want).getbbox()
            if bbox is not None:
                fail("%s 像素与选定方案不一致（crunch 之外还改了内容）" % d)
            else:
                print("    OK %-9s %s 与 %s 逐像素一致" % (d, got.size, m.group(1)))


def fail(msg):
    raise ValueError(msg)


if len(dict(LEGACY)) != len(LEGACY):
    fail('旧版资源检查名重复')


def verify_cert(apk):
    result = subprocess.run(['java', '-jar', SIGNER, 'verify', '--print-certs', apk],
                            capture_output=True, text=True, errors='replace')
    if result.returncode:
        fail('签名验证失败')
    hashes = re.findall(r'Signer #\d+ certificate SHA-256 digest: ([a-fA-F0-9]+)', result.stdout)
    if [h.lower() for h in hashes] != [EXPECT_CERT_SHA256]:
        fail('签名证书不符')


def manifest_facts():
    attrs = ET.parse(ROOT/'android/AndroidManifest.xml').getroot().attrib
    ns = '{http://schemas.android.com/apk/res/android}'
    return attrs['package'], attrs[ns+'versionName'], int(attrs[ns+'versionCode'])


def verify_manifest(apk):
    pkg, version, code = manifest_facts()
    output = subprocess.check_output([AAPT, 'dump', 'badging', apk], encoding='utf8')
    match = re.search(r"package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'", output)
    if not match or match.groups() != (pkg, str(code), version):
        fail('包名或版本声明不一致')
    return version, code


def check_assets(z, dist, records=None):
    names = z.namelist()
    if len(set(names)) != len(names):
        fail('存在重复文件')
    assets = {n[7:] for n in names if n.startswith('assets/') and not n.endswith('/')}
    expected = {p.relative_to(dist).as_posix() for p in dist.rglob('*') if p.is_file()}
    if assets != expected or not {'index.html', 'bundle.js'} <= assets:
        fail('包内资源集合不符：' + str(sorted(assets ^ expected)))
    if records is not None and set(records) != assets:
        fail('Web 清单文件集合不一致')
    for name in sorted(assets):
        content = z.read('assets/' + name)
        if content != (dist/name).read_bytes():
            fail('资源内容不一致：' + name)
        if records is not None and records[name] != dict(bytes=len(content), sha256=hashlib.sha256(content).hexdigest()):
            fail('资源摘要不一致：' + name)
    for name in names:
        if not name.lower().endswith(('.js', '.html', '.json')):
            continue
        text = z.read(name).decode('utf8')
        if re.search(r'(?<![a-zA-Z0-9_$])20[0-9]{9}(?![a-zA-Z0-9_$])', text) or re.search(
                r'''["']?\b(?:cells|works|courses)["']?\s*:\s*\[\s*(?:\{|["']|\d)''', text):
            fail('资源可能包含个人记录：' + name)


def check_inside(apk, dist, records=None):
    with zipfile.ZipFile(apk) as z:
        check_assets(z, dist, records)
        if 'AndroidManifest.xml' not in z.namelist() or 'classes.dex' not in z.namelist():
            fail('缺少清单或主 dex')
        dex = b''.join(z.read(n) for n in z.namelist() if re.fullmatch(r'classes\d*\.dex', n))
        missing = [s for s in NEW_DEX_SYMBOLS if s.encode() not in dex]
        if missing:
            fail('缺少 dex 符号：' + str(missing))


def verify(apk, dist=DIST):
    verify_cert(apk)
    facts = verify_manifest(apk)
    meta = json.loads((ROOT/'build/web-manifest.json').read_bytes())
    if (meta['version'], meta['code']) != facts:
        fail('Web 清单与 Android 版本不一致，请重新构建')
    check_inside(apk, dist, meta['files'])
    check_launcher(apk)
    return facts


def apk_arg():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('path', nargs='?', type=Path, help='兼容原位置参数')
    parser.add_argument('--apk', type=Path, help='指定 APK 文件，默认 apk/xxmu-helper-v<当前版本>.apk')
    args = parser.parse_args()
    if args.apk and args.path:
        parser.error('只指定一个 APK 路径')
    return args.apk or args.path or ROOT/'apk'/f'xxmu-helper-v{manifest_facts()[1]}.apk'


if __name__ == '__main__':
    try:
        apk = apk_arg()
        if not apk.is_file():
            fail(f'找不到 APK：{apk}')
        print(verify(apk))
    except (OSError, ValueError, KeyError, zipfile.BadZipFile, subprocess.CalledProcessError) as error:
        raise SystemExit(f'验包失败：{error}')
