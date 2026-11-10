# 河医大助手 · 当前状态（STATE）

> 自动生成，**别手改**。重新生成：`python tools/state.py`。
> 生成时间：2026-11-09 11:13
> 接手一个会话时只读这一页；架构与踩坑细节见 [HANDOFF.md](HANDOFF.md)，
> 历史每一版改了什么见 [docs/handoff/changelog.md](docs/handoff/changelog.md)，
> 待办见 [docs/handoff/todo.md](docs/handoff/todo.md)。

## 1. 代码版本（读自磁盘）

| 位置 | 值 |
|---|---|
| AndroidManifest versionName | **1.1.59** |
| AndroidManifest versionCode | **1159** |
| web/about.js APP_VERSION | 1.1.59 |
| web/index.html #aboutVer | 1.1.59 |

## 2. 本地最新的包

| 项 | 值 |
|---|---|
| 文件 | `apk/xxmu-helper-v1.1.59.apk` |
| 大小 | 847471 字节 |
| SHA-256 | `8e2c0c5def55c8cf15a94d09f3ea1cdee5c4a6173b9edef00ed40bf51d4e8247` |
| 出包时间 | 2026-11-09 11:04 |
| 包内版本（aapt2） | 1.1.59 / 1159 |

注意：**多个版本常常字节数相同**（v1.1.16 与 v1.1.17 都是 558650），
只能靠 SHA-256 和包内符号区分，别用大小认版本。

## 3. 线上现在发的是哪一版

探测入口：`https://xxmu-auth.pages.dev`（另一个是 `https://www.xxmuhelper.top`）

| 字段 | 值 |
|---|---|
| latest.version | **1.1.59** |
| latest.code | 1159 |
| latest.size | 847471 |
| latest.sha256 | `8e2c0c5def55c8cf` |
| latest.url | https://www.xxmuhelper.top/v1/apk?v=8e2c0c5def55 |
| apk.name（blob 里实际的包） | xxmu-helper-v1.1.59.apk |
| min.code（强制淘汰线） | 0 |
| enforceVer | False |
| updPolicy | nag |
| qq | 1097668324 |
| maxDev | 3 |

> 线上 latest 与本地最新的包**字节一致**：发过了，不用再发。

## 4. 仓库位置

| 项 | 值 |
|---|---|
| 分支 | main @ `57f4031` |
| 远程 main（API 实读） | `d7716d8` |
| 与远程内容 | **不一致**（逐文件比 225 个 blob sha：不一致 27 / 远程多出 42；STATE.md 自指，不计入） |
| 未提交改动 | 440 个文件 |

最近提交：

```
57f4031 chore: prune debug screenshots and third-party reference images
8878d15 perf(site): inline 3 mockup SVGs, 1-day cache, BUILD-key bust; cut homepage to 2 requests
d7716d8 release: v1.1.54 西部涂鸦主题（雾光紫）+ 官网同步上线
5d098dd Merge remote-tracking branch 'origin/main'
008b48e Merge remote-tracking branch 'origin/main'
da3b8e1 wip(v1.1.49): 空闲教室乱码改写 looksReadable + 更新提示走 keep-alive 复用与冷启动预热
```

未提交：

```
M STATE.md
 M android/AndroidManifest.xml
 M android/res/values/strings.xml
 M android/src/com/xxmu/helper/MainActivity.java
 M core/kingo.py
 M design/sketch/site-style.css
 M docs/handoff/changelog.md
 M docs/handoff/todo.md
 M server/pages/dist/_worker.js
 M server/pages/dist/img/shot-kb.svg
 M server/pages/dist/img/shot-learn.svg
 M server/pages/dist/img/shot-water.svg
```

## 5. 常用命令（复制即用）

```powershell
$env:Path += ';C:\Program Files\Git\cmd;C:\Program Files\nodejs'   # git / node 都不在默认 PATH

node tools/check_web.js                 # 静态体检（版本三处一致 / assets 同步 / 各版锚点）
node tools/test_mytodo.js               # 以及 tools/test_*.js 全套离线测试
python tools/build_apk.py               # 出包（自动同步 assets + 自动送到桌面 xxmuhelper\）
python tools/deliver.py                 # 单独把最新包和本文件送到 桌面\xxmuhelper\（逐字节校验）
python tools/verify_apk.py              # 出包后五件套校验
python tools/bump_ver.py 1.1.22 1122    # 版本号三处同改
python tools/publish_apk.py --no-publish  # 只上传不通知（默认就该用这个）
python tools/publish_apk.py             # 真发布：切 cfg.latest，学生一开就弹更新
python tools/state.py                   # 重新生成本文件
```

**交付落点只有一处**：`C:\Users\Administrator\Desktop\xxmuhelper`。
注：`D:\dsh\DSH Desktop` 是 DSH 的工作目录，名字带 Desktop 但它**不是桌面**；
资源管理器里的桌面是 `C:\Users\<用户>\Desktop`。以前两个「桌面」都放过，
用户的原话是「我咋没看见出包在哪」—— 所以现在只有一处，由 `deliver.py` 送并校验。

工具清单与每套测试覆盖什么，见 HANDOFF.md 第 7 节与「离线测试一览」。

## 6. 未完待办


### 一、等用户的
- [ ] **备份签名密钥** `android/xxmu.jks`（pass `<REDACTED>`）到网盘/邮箱。

### 二、等真机（没有设备，一律不能声称已验证）
- [ ] **v1.1.55 糖梨借鉴四项真机抽查（新）**…
- [ ] **v1.1.49 两条（新）**…
- [ ] **青果登录页 `input#username` 在真机 WebView 的 `onPageFinished` 时序下能否稳定读到**。
- [ ] **学号不一致时拦课表同步的提示是否清楚**（v1.1.2 那次判据错把人永久锁死过）。
- [ ] **v1.1.16 饮水机四条（最要紧）**…
- [ ] **v1.1.15 三条**：明文白名单下教务/学习通/胖乖生活三个内嵌页是否都正常…
- [ ] **v1.1.22「我的待办」在真机上的手感**：勾选圈点得准不准、日期选择器在…
- [ ] **v1.1.35 课程提醒真的会弹吗（优先级最高，v1.1.27~v1.1.34 一直是死的）**…
- [ ] **v1.1.26 专注计时在真机上的三件事**：①切后台/锁屏 10 分钟后回来…
- [ ] **v1.1.28 停车场机制的手感**：学习页头部三个小按钮（待办 / 番茄钟 / 刷新）…
- [ ] **v1.1.30~v1.1.37 宿舍空调八条**：①自己的学号能否查到绑定房间…
- [ ] **v1.1.38 教务登录页缩放在真机上的观感**：手机点「登录教务」，表单是否完整可见…
- [ ] **v1.1.39 深色模式五条（优先级最高，本机无设备一律不能声称已验证）**…
- [ ] **v1.1.40 独立设置页四条（真机）**：①「我的」点设置能否进二级页…
- [ ] **v1.1.41 课程提醒三档五条（真机）**：①学习页 → 课程提醒 → 设置…
- [ ] **v1.1.42 教程排版四条（真机）**：①重看「我的 → 使用教程」，逐页翻到第 5 页…
- [ ] **v1.1.45 管理名单三条（真机）**：①名单是否按收录时间从新到老…
- [ ] **v1.1.48 管理台时间显示（真机）**：①装 v1.1.48 进管理控制台 → 名单 →…
- [ ] **v1.1.47 下载入口归一（真机，优先级最高）**：①在一台校园网 DNS…
- [ ] **v1.1.46 检查更新提速（真机）**：①从点图标到更新弹窗出现…
- [ ] **等用户点头才做**：收紧学号准入（只收 11 位、20xx 年份开头）。

### 三、可以做（纯本地，不需要任何外部条件）
- [ ] **各版本 UI 在矮视口下的复查**：用 492×700 这类尺寸逐页过一遍…
- [ ] **`app.js` 已 4700+ 行**。若要长期维护可以按页面拆，但**保持无构建链**更稳…
