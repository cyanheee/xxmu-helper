# 河医大助手 v3 架构契约（refactor/quality-v3）

## 最高优先级
**质量第一 > 用户体验第一 > UI 艺术美感第二 > 开发成本。** 所有现有功能（课表、作业/考试多源、成绩绩点、空教室、饮水机与看护、空调电费、快递短信与身份码、校园百科、待办、专注、提醒、日历导出、备份恢复、桌面小组件、NOVA 全部主题与彩蛋）**全部保留并把逻辑与体验修扎实**，不砍成纯官方跳转链接。

## 技术栈与运行时
- 原生 Java WebView 壳（纯 `javac` + `d8` + `aapt2` 手动构建，Java 8 源码，无 AndroidX/Gradle）。
- 前端源码在 `web/src/`：**标准 ES Modules**（`web/src/package.json` 含 `{"type":"module"}`），由 `node tools/build_web.mjs` 用 esbuild 打包为 `build/web-dist/bundle.js`（`format:iife`, `target:chrome61`）与 `bundle.css`。WebView 运行时零框架。
- `jsQR.js` 作为独立懒加载资产放在 `build/web-dist/jsQR.js`，首屏不解析，扫码兜底时动态 `<script>` 加载。
- `server/`：Worker 模块化源码在 `server/src/`，按部署方式打包成单文件（见 `server-release` 任务）。

## 共享核心（foundation 已提供，接口勿破坏）
- `web/src/core/result.js`：`ERR` 枚举（network/timeout/auth/challenge/rate_limit/structure/empty/degraded/cancelled/corrupt/rejected/stale）、`ok(value, meta)`、`err(kind, msg, meta)`、`classifyHttp(status, text)`。
- `web/src/core/bus.js`：`createEventBus()` -> `{on, once, off, emit, listenerCount, onError, clear}`；`TOPICS` 常量（`SCHEDULE_CHANGED`, `HOMEWORK_CHANGED`, `TODO_CHANGED`, `FOCUS_CHANGED`, `GRADES_CHANGED`, `REMINDERS_CHANGED`, `AUTH_CHANGED`, `ACCOUNT_CHANGED`, `THEME_CHANGED`, `SKIN_CHANGED`, `PAGE_CHANGED`, `SHEET_CHANGED`, `APP_RESUME`, `APP_PAUSE`, `NETWORK_ONLINE`, `NETWORK_OFFLINE`）。跨模块通信用 EventBus，禁止给 `window.__onResume` 直接赋值覆盖。
- `web/src/core/clock.js`：`systemClock`、`createManualClock`（`nowMs`/`monotonicMs`/`advance`）。
- `web/src/core/util.js`：`clamp/pad2/esc/el/localDateStr/parseLocalDate/stableHash/redactStudentId`。
- `web/src/platform/host.js`：`createHostBridge(hostObj)` -> `{raw, has(name), call(name,...args), getPref(key,fallback), setPref(key,val) (写后回读 boolean), removePref(key)}`。**注意 Java `getPref(String)` 只收 1 个参数！**
- `web/src/platform/storage.js`：`createStorage({bridge, prefix='xxmu_'})` -> `{bridge, fullKey, readRaw, read, write, writeRaw, remove}`。`read` 返回 `{status:'missing'|'ok'|'corrupt', value, raw, error}`；`write` 默认在现有值为坏 JSON 时**拒写**（返回 `blockedByCorrupt:true`），覆盖前自动备份 `<key>__bak`，写后回读验证。用户创作数据（待办/成绩/专注/改课指令等）必须用这个保护，禁止用 `force:true` 静默覆盖坏数据（快照提交经过 `SnapshotStore` 管理除外）。
- `web/src/state/epoch.js`：`createEpochGuard()` -> `current()/bump(patch)/setContext(patch)/isCurrent(c)`。
- `web/src/state/snapshot.js`：`createSnapshotStore({storage, clock})` -> `{getRecord, commitSuccess, recordFailure, clearDomain}`。**失败只写 `lastAttempt`，永不覆盖 `lastGood`。**
- `web/src/state/account.js`：`createAccountModel({storage, bus})` -> `{get, setUser, markStatus, epoch}`。

## 原生桥新旧契约（Java 与 JS 两侧共同遵守）
新增 Host 接口（保留旧接口作兼容薄委托）：
- `bridgeVersion()` -> int（新版本返回 3）与 `capabilities()` -> JSON 字符串数组（支持的桥方法名）。
- `applyReminderPlan(String planJson)` -> String JSON `{ok, scheduled, skipped, failed, errors}`。`planJson` 形如 `{revision, items:[{id, at, title, body, type, tab, mode, sound}]}`，`id` 为稳定事件 ID（JS `stableHash`）。Java 差量重挂，不做全量先清后挂，用 `Intent.setData` + 稳定 requestCode 防 PendingIntent 互相覆盖。
- `saveScheduleAtomic(String json)` -> boolean（同目录临时文件写 + 回读长度/内容验证 + `renameTo` 原子替换）。JS 调用前传参名注意 Java 方法 arity 与签名一致。
- `cancelHttp(String key)` -> boolean（取消对应 key 的在途下载连接）。
- `clearCookieForDomain(String domain)` -> boolean（按目标域及父域 .domain 多 path 精确清除并回读验证，不动其他平台 Cookie）。`signOutSession()` -> String JSON（只清激活票据/会话，保留个人创作）；`wipeAllLocalData(String optsJson)` -> String JSON（显式清空全部本机数据，取消闹钟/通知/组件、清 localStorage，删除外部文件需 `opts.includeExternal===true`）。
- 快递查件：旧 `queryExpress` 安全化为默认不带手机号；新增 `queryExpressJson(String optsJson)`（`{waybill, phone, allowPhone}`，仅 `allowPhone===true` 且 `phone` 长度校验通过才拼 phone）。
- 提醒广播 PendingIntent 用 `setData(Uri.parse("xxmu://remind/" + eventId))` 区分；通知 ID 用 `eventId` 稳定哈希，不用 `currentTimeMillis()%10000`。

## 课表改课指令 v2 JSON（JS 与 Java WidgetOps 共同语义）
- 存储键兼容读取 `xxmu_kb_ops`（旧 v1 数组元素 `{op:'stop'|'move'|'add'|'holiday', ...}`）；v2 写入 `{v:2, ops:[...]}` 或数组项带 `v:2`，两端都要能读。
- v2 实例语义：`stop`/`move` 携带 `{weeks:[...], day, periods:[...], match?:{name, room?, teacher?}}`（或 `courseRef`），**只影响周次交集与节次交集展开的实例**，其余周次/节次拆出保留；`holiday` 按具体日期或周次区间精确扣除；超学期总周数（如第 99 周）整条指令拒收并给明确错误。JS 与 Java 共用测试用例文件 `tests/shared-fixtures/lesson-ops-cases.json`（由 core-store 维护，java-native 编写同格式用例测试 WidgetOps）。

## 文件所有权矩阵（严禁越界修改他人目录）
1. `refactor/core-store`（worktree `D:\xxmu-dev\core-store`）：只写 `web/src/domain/**`、`tests/unit/domain-*.test.mjs`、`tests/shared-fixtures/**`。不改 `web/src/core|platform|state`（有 bug 写进汇报说明，由 Lead 修）。
2. `refactor/adapters`（worktree `D:\xxmu-dev\adapters`）：只写 `web/src/services/**`、`web/src/adapters/**`、`tests/unit/services-*.test.mjs`、`tests/unit/adapters-*.test.mjs`。**禁止 import `web/src/domain/*`**（避免与并行分支耦合）；只 import `web/src/core/*`、`platform/*`、`state/*`。旧 `web/*.js` 只读参考，不改。
3. `refactor/java-native`（worktree `D:\xxmu-dev\java-native`）：只写 `android/**`、`tools/jvm-tests/**`、`tools/test_java_native.mjs`。不改 `web/`、`server/`、`tools/build_apk.py`。
4. `refactor/server-release`（worktree `D:\xxmu-dev\server-release`）：只写 `server/**`、`core/sync.py`、`core/sync_hw.py`、`core/parse_kb.py`、`core/normalize.py`、`tools/` 下指定的构建发布脚本（不含 `tools/build_web.mjs` 和 `tools/test_java_native.mjs`）、`tests/unit/worker-*.test.mjs`、`tests/unit/release-*.test.mjs`、`.github/workflows/quality.yml`。不改 `web/src/`、`android/`。

## 测试与提交纪律
- 新测试一律行为测试（Node 内置 `node --test` 断言模块行为 / Java `javac`+`java` 跑真实纯类），禁止用 `源码字符串 includes` 冒充行为验证。
- 纯 Node 测试不需要 `npm install` 即可运行（Node 26 原生支持 ESM）；只有运行 `tools/build_web.mjs` 需 esbuild（在各自 worktree 根执行 `npm install --registry=https://registry.npmmirror.com --no-audit --no-fund` 即可，已配置 `package.json` devDeps）。
- Windows 会话环境 PATH 可能不含 node/git：在 shell 命令开头加 `set PATH=C:\Program Files\nodejs;C:\Program Files\Git\cmd;C:\Users\Administrator\AppData\Local\Programs\Python\Python311;%PATH%`（或用绝对路径 `C:\Program Files\nodejs\node.exe`）。
- 只在自己 worktree 内工作；完成后在**自己分支** `git add <明确文件>` + `git commit`（不要 `git add -A` 把临时垃圾提交），**严禁 git push、严禁部署 Worker/Pages、严禁运行发布脚本、严禁改 keystore 密码**。
