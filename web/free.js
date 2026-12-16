/* 河医大助手 - 全校空闲教室（教务系统真实数据）
 *
 * 为什么要有这个文件：以前「空教室」只能拿自己课表里出现过的教室去推，别的班的课
 * 看不到，等于猜。教务系统（青果 KINGOSOFT）自己有一张「空闲节次」表，这才是真的。
 *
 * 接口链（本校实测，2026-11-06）：
 *   1. POST /frame/droplist/getDropLists.action
 *        body: comboBoxName=MsSchoolArea&paramValue=            → 校区
 *        body: comboBoxName=MsSchoolArea_LF&paramValue=ssxq=01  → 教学楼
 *        body: comboBoxName=MsSchoolArea_LF_JS&paramValue=ssxq=01&ssjzw_m=0003 → 房间
 *      返回 **UTF-8 JSON**，形如 [{"code":"01","name":"新乡校区"}, ...]
 *   2. POST /kbbp/dykb.fjsickkxzcjc_data.jsp
 *      14 个表单字段，返回 **GBK HTML**，一栋楼一张大表。
 *
 * 三个必须记住的坑（都是实测撞出来的，不是猜的）：
 *
 *   A. 学期编码是 `年,0` = 第一学期（秋），`年,1` = 第二学期（春）。
 *      写成 2026,1 当第一学期，服务端不报参数错，它返回一句
 *      「未设置的周排课天数/天排课节次。请与系统管理员联系！」——看起来像学校没配，
 *      其实是学期传错了。别再靠猜，直接跟 XXMU.currentTerm() 走。
 *
 *   B. 表格是 **大写 `<TABLE>`**，小写 '<table' 一个都匹配不到。所有标签匹配一律加 i。
 *
 *   C. **红色 = 有课（占用）**，不是空闲。表头写的是「空闲节次」，红格却是被占的那格，
 *      非常反直觉。本判据用用户本人第 10 周课表交叉校验过：19 个已知在上课的格子
 *      （3401 周四 7-8 节、3301 周一 1-2 节……）在红格上一一命中，零例外。
 *      反过来（红=空闲）是 0/19。所以这里不能"照表头理解"。
 *
 *   D. 天格里没有任何文字（全 `&ensp;`），只能靠 style 里的 background-color:red 判断。
 *      颜色只有这一种，没有第二色，也没有图例可读。
 *
 *   E. 节次标签会出现 `傍晚1` 这种非数字（排在 11 和 12 之间），直接 parseInt 会 NaN。
 *      这里把它单独存成 bang，晚上时段要连它一起判，否则会把「傍晚有课」的教室
 *      报成整晚空着。
 *
 * 只读：本文件只发上面两个接口的读请求，不发任何写操作、不改教务里的任何东西。
 */

const KFREE = (() => {
  /* v2.18.0：学校已更名为河南医药大学，教务域名从 qgjw.xxmu.edu.cn 换成
   * qgjw.hamu.edu.cn（官方通知：旧域名 2026-12-31 后停止解析）。
   * 2026-12-07 实测旧域 vhost 已被摘、新域应用尚未部署，两条都打不通 ——
   * 但地址必须写新的，等学校把青果挂上来这条路径就能自动通。 */
  const HOST = 'https://qgjw.hamu.edu.cn';
  const P_DROP = '/frame/droplist/getDropLists.action';
  const P_MATRIX = '/kbbp/dykb.fjsickkxzcjc_data.jsp';
  const REFERER = HOST + '/kbbp/dykb.fjsickkxzcjc.html?menucode=SB12';
  const FORM = 'application/x-www-form-urlencoded';

  const K_CAMPUS = 'xxmu_kfree_campus';
  const K_BUILD = 'xxmu_kfree_build';
  const K_LIST = 'xxmu_kfree_list';      // 校区/楼列表缓存
  const MX_TTL = 5 * 60 * 1000;          // 矩阵 5 分钟。教务数据按周变，没必要更勤
  const LIST_TTL = 24 * 60 * 60 * 1000;  // 楼列表一天

  const hasHost = () => typeof Host !== 'undefined' && Host;

  /* ---------------- 编解码 ---------------- */

  /** Java 侧把 GBK 字节按 ISO-8859-1 原样带过来（一 char 一 byte），这里还原成字节 */
  function bytesOf(s) {
    const b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
    return b;
  }

  /** 矩阵页是 GBK，直接按 GBK 解。不能用「先试 UTF-8」那套：
   *  GBK 字节流里有一段能侥幸通过 UTF-8 校验，解出来是乱码但不会抛，反而更糟。 */
  function toGbk(s) {
    try { return new TextDecoder('gbk').decode(bytesOf(s)); }
    catch (e) { return s; }
  }

  function toUtf8(s) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytesOf(s)); }
    catch (e) { return toGbk(s); }
  }

  /* ---------------- 网络 ---------------- */

  function post(path, body, referer) {
    if (!hasHost() || !XXMU.netCk) {
      return Promise.resolve({ code: -1, text: '', err: '不在 App 内' });
    }
    return XXMU.netCk(HOST + path, 'POST', body, FORM, '', HOST, referer || REFERER)
      .then(r => {
        const sp = XXMU.splitResp(r);
        // 字节位还原：splitResp 给的是 ISO-8859-1 串，两种编码都在这一层往下走
        return { code: sp.code, text: sp.body };
      });
  }

  /** droplist：UTF-8 JSON */
  function drop(name, param) {
    const body = 'comboBoxName=' + encodeURIComponent(name) +
                 '&paramValue=' + encodeURIComponent(param || '');
    return post(P_DROP, body, REFERER).then(r => {
      if (r.code !== 200 && r.code !== 0) {
        // v2.18.0：教务整站没部署时给统一说明，不要甩「教务返回 404」
        if (sysDown(r.code, toUtf8(r.text))) return { ok: false, down: true, err: DOWN_HINT };
        return { ok: false, err: '教务返回 ' + r.code };
      }
      const t = toUtf8(r.text).trim();
      if (!t || t.charAt(0) !== '[') {
        return { ok: false, err: looksLikeLogin(t) ? '教务登录已失效，请先去「我的」重新登录' : '教务返回的不是列表' };
      }
      try { return { ok: true, list: JSON.parse(t) }; }
      catch (e) { return { ok: false, err: '列表解析失败' }; }
    });
  }

  function looksLikeLogin(t) {
    if (!t) return false;
    if (t.indexOf('凭证已失效') >= 0 || t.indexOf('请重新登录') >= 0 ||
        t.indexOf('/cas/login') >= 0 || t.indexOf('name="username"') >= 0) return true;
    /* v1.1.97：空教室票据失效时教务回一段 ~515B 的脚本，既没有上面的中文词、
     * 也没有 /cas/login，只有 location.href='/' 跳转 + dosub/randnumber 表单。
     * 判据与 sync.js 的 kbExpired 对齐（实测 2026-11-14），比猜文案稳。 */
    const b = String(t);
    if (b.length < 1500 &&
        (b.indexOf("location.href='/'") >= 0 || b.indexOf('location.href="/"') >= 0)) return true;
    if (b.indexOf('id="dosub"') >= 0 || b.indexOf('name="randnumber"') >= 0) return true;
    return false;
  }

  /* ---------------- 矩阵 ---------------- */

  let ST = {
    campus: '', build: '', buildName: '', week: 0, day: 0, seg: -1, seats: 0,
    busy: false, err: '', rooms: null, at: 0, key: '',
    campuses: null, builds: null,
    authBad: false,   /* v1.1.97：上次失败是不是「教务票据失效」——决定错误区给不给登录入口 */
    /* v2.23.0：三个视图 seg=整段空教室 / grid=按节看全楼 / room=单间一周课表
     * v2.23.1：新增 pick=选教室看当周课表；focusP=从课表页点某一节进来时置顶高亮的那一节 */
    view: 'seg', room: '', focusP: 0
  };

  function termParam() {
    const t = (typeof XXMU !== 'undefined' && XXMU.currentTerm) ? XXMU.currentTerm()
                                                               : { xn: '2026', xq: '0' };
    return { xn: String(t.xn), xq: String(t.xq) };
  }

  /** 字段顺序照抄教务页面（服务端容错，但没理由去试它到底在不在乎） */
  function matrixBody(campus, build, week) {
    const t = termParam();
    const f = [
      ['xnxq', t.xn + ',' + t.xq],
      ['xn', t.xn],
      ['xn1', ''],
      ['_xq', ''],
      ['xq_m', t.xq],
      ['jslx', ''],
      ['selXQ', campus],
      ['selLF', build],
      ['selJSI', ''],           // 留空 = 整栋，而不是某一个房间
      ['selJSLX', ''],
      ['txtZC', String(week)],
      ['rad_jc', '1'],
      ['lyjc', '1'],
      ['menucode_current', 'SB12']
    ];
    return f.map(kv => kv[0] + '=' + encodeURIComponent(kv[1])).join('&');
  }

  /** 解析一栋楼的整周矩阵。
   *  返回 [{ room, type, seats, week, g:{ '1':[7 个 bool], ... }, bang:[7 个 bool] }]
   *  bool = true 表示**被占用**（红格）。 */
  function parseMatrix(html) {
    const out = [];
    if (!html) return out;
    // 大写 TABLE / 大小写混用都见过，一律不区分大小写。
    // 切块用**前瞻**而不是普通 split：普通 split 会把 <tr id=zc_N> 这个开标签吃掉，
    // 于是每间教室的第一行（就是带节次 1 的那行）落在任何 <tr>...</tr> 之外，
    // 被下面的行正则忽略掉 —— 结果就是「第 1 节永远查不到」，一整天错一格。
    const parts = html.split(/(?=<tr\s+id=zc_\d+\s+class=O>)/i);
    const tdRe = /<td[^>]*>[\s\S]*?<\/td>/gi;

    for (let i = 1; i < parts.length; i++) {      const blk = parts[i];
      const head = blk.match(/rowspan=['"]?\d+['"]?\s*>([^<]*)<\/td>/i);
      if (!head) continue;

      // 教室信息：第一行 12 个 td（教室名/类型/容量/周次 + 节次 + 7 天）
      const mg = blk.match(/rowspan=['"]?\d+['"]?\s*>([^<]*)<\/td>\s*<td[^>]*>([^<]*)<\/td>\s*<td[^>]*>(\d+)<\/td>/i);
      const room = (mg ? mg[1] : head[1]).replace(/\s+/g, '').trim();
      if (!room) continue;
      const type = mg ? mg[2].replace(/\s+/g, '').trim() : '';
      const seats = mg ? parseInt(mg[3], 10) || 0 : 0;

      const g = {};
      let bang = null;
      const rows = blk.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
      for (const row of rows) {
        const tds = row.match(tdRe);
        if (!tds) continue;
        let labIdx, cellIdx;
        if (tds.length === 12) { labIdx = 4; cellIdx = 5; }
        else if (tds.length === 8) { labIdx = 0; cellIdx = 1; }
        else continue;

        const label = tds[labIdx].replace(/<[^>]*>/g, '').replace(/&ensp;/g, '').replace(/\s+/g, '');
        const cells = tds.slice(cellIdx, cellIdx + 7);
        if (cells.length < 7) continue;
        const flags = cells.map(c => /background-color\s*:\s*red/i.test(c));

        if (/^\d+$/.test(label)) {
          g[String(parseInt(label, 10))] = flags;
        } else if (label.indexOf('傍晚') === 0) {
          bang = flags;             // 排在 11 和 12 之间的那一节
        }
        // 其余（表头「节次」「教室名称」等）直接忽略
      }

      if (!Object.keys(g).length) continue;
      out.push({ room: room, type: type, seats: seats, g: g, bang: bang || null });
    }
    return out;
  }

  /* 常用字表（按字频取前 650 个），只用来回答一个问题：
   * 这段文字「像不像人话」。
   *
   * 为什么需要它：v1.1.48 有学生看到空闲教室那行灰字是
   * 「妮十⊖鎖悮 チ锌氥噚璇佸凡澧辩胺夯闁喰梒鐧诲祵海綪!」——
   * 那是教务某个失败页本该是 UTF-8，却被我们按 GBK 硬解的结果。
   * 字节一旦被错配转码就不可逆（原文拼不回来），所以不能在界面上
   * 猜编码、也不能把原始字节直接贴出来；只能判断「看得懂吗」，
   * 看不懂就换成一句能看懂的。 */
  const COMMON = '的一是不了在人有我他这个们中来上大为和国地到以说时要就出会可也你对生能而子那得于着下自之年过发后作里用道行所然家种事成方多经么去法学如都同现当没动面起看定天分还进好小部其些主样理心她本前开但因只从想实日军者意无力它与长把机十民第公此已工使情明性知全三又关点正业外将两高间由问很最重并物手应战向头文体政美相见被利什二等产或新己制身果加西斯月话合回特代内信表化老给世位次度门任常先海通教儿原东声提立及比员解水名真论处走义各入几口认条平系气题活尔更别打女变四神总何电数安少报才结反受目太量再感建务做接必场件计管期市直德资命山金指克许统区保至队形社便空决治展马科司五基眼书非则听白却界达光放强即像难且权思王象完设式色路记南品住告类求据程北边死张该交规万取拉格望觉术领共确传师观清今切院让识候带导争运笑飞风步改收根干造言联持组每济车亲极林服快办议往元英士证近失转夫令准布始怎呢存未远叫台单影具罗字爱击流备兵连调深商算质团集百需价花党华城石级整府离况亚请技际约示复病息究线似官火断精满支视消越器容照须九增研写称企八功吗包片史委乎查轻易早曾除农找装广显吧阿李标谈吃图念六引历首医局突专费号尽另周较注语仅考落青随选列武红响虽推势参希古众构房半节土投某案黑维革划敌致陈律足态护七兴派孩验责营星够章音跟志底站严巴例防族供效续施留讲型料终答紧黄绝奇察母京段依批群项故按河米围江织害斗双境客纪采举杀攻父苏密低朝友诉止细愿千值仍男钱破网热助倒育属坐帝限船脸职速刻乐否刚威毛状率甚独球般普怕弹校苦创假久错承印晚兰试股拿脑预谁益喜';

  /** 像不像人话：常用字占比 ≥ 30%，没有替换符（U+FFFD）与私用区字符 */
  function looksReadable(t) {
    const s = String(t == null ? '' : t);
    let cjk = 0;
    let common = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0x4e00 && c <= 0x9fff) {
        cjk++;
        if (COMMON.indexOf(s.charAt(i)) >= 0) common++;
      } else if (c === 0xfffd) {
        return false;                      // 解码器自己都说是坏字节
      } else if (c >= 0xe000 && c <= 0xf8ff) {
        return false;                      // 私用区：GBK 越界映射出来的
      }
    }
    if (!cjk) return false;
    return common / cjk >= 0.3;
  }

  /** 从失败页面里挖出教务自己那句话，比「加载失败」有用得多 */
  function reasonOf(html) {
    if (!html) return '';
    if (looksLikeLogin(html)) return '教务登录已失效，请先去「我的」重新登录';
    const m = html.match(/alert\(\s*['"]?([^'")]{4,80})/);
    if (m) {
      const t = m[1].replace(/\\n/g, ' ').replace(/\s+/g, ' ').trim();
      /* 只放行「像人话」的中文。教务的失败页不一定是 GBK：
       * 维护页、网关错误页常常是 UTF-8，硬按 GBK 解就是那串乱码。
       * 与其把乱码贴给学生，不如给一句他能照着做的。 */
      if (looksReadable(t)) return t;
      return '教务返回的内容看不懂，可能正在维护，稍后再试';
    }
    if (!/<table/i.test(html)) return '教务返回的页面里没有表格';
    return '';
  }

  /* v2.18.0：教务整站不可用时的判定与说明，与 sync.js 的 sysDown 同一套判据。
   * 2026-12-07 实测：旧域 qgjw.xxmu.edu.cn 已被学校摘掉 vhost（TCP 直接断），
   * 新域 qgjw.hamu.edu.cn 的 Tomcat 还在但 webapps 是空的（任何路径 404 + 649B
   * 的「HTTP状态 404 - 未找到」）。这两种情况都不能再显示成「加载失败」。 */
  const DOWN_HINT =
    '学校教务系统正在切换域名：旧域名 qgjw.xxmu.edu.cn 已于 2026 年 12 月停止服务，' +
    '新域名 qgjw.hamu.edu.cn 还未上线。这不是 App 的问题，等学校恢复后重开本页即可。';

  function sysDown(code, text) {
    if (code === 404) {
      const b = String(text || '');
      if (b.indexOf('HTTP状态 404') >= 0 || b.indexOf('Apache Tomcat') >= 0) return true;
    }
    if (code === 502 || code === 503) return true;
    return false;
  }

  function mxCacheKey() { return ST.campus + '|' + ST.build + '|' + ST.week; }

  function loadMatrix(force) {
    const key = mxCacheKey();
    if (!force && ST.rooms && ST.key === key && Date.now() - ST.at < MX_TTL) {
      return Promise.resolve();
    }
    ST.busy = true; ST.err = ''; ST.authBad = false;
    paint();
    return post(P_MATRIX, matrixBody(ST.campus, ST.build, ST.week), REFERER)
      .then(r => {
        const html = r.code === -1 ? '' : toGbk(r.text);
        const rooms = parseMatrix(html);
        if (!rooms.length) {
          if (sysDown(r.code, html)) {
            ST.err = DOWN_HINT;
          } else {
            ST.err = (r.code === -1 ? '网络没通（' + (r.err || '超时') + '）' : '') ||
                     reasonOf(html) || '这栋楼这周没有排课数据';
          }
          ST.rooms = null; ST.at = 0; ST.key = '';
          /* v1.1.97：仅当失败原因是「教务票据失效」才置 authBad，让错误区给出
           * 登录入口；纯「内容看不懂」/网络错误不置位，避免误判成要重登。 */
          ST.authBad = looksLikeLogin(html) || ST.err.indexOf('重新登录') >= 0;
        } else {
          ST.rooms = rooms; ST.at = Date.now(); ST.key = key; ST.err = '';
          ST.authBad = false;
          /* 真的拿到教务数据了 —— 这是「登录成功」的第二个证据，
           * 和课表同步成功一样记一笔。只靠 cookie 长度判不出登录状态：
           * 青果未登录时也会下发一个 43 字符的 JSESSIONID。 */
          if (typeof markLoginOk === 'function') {
            markLoginOk();
            if (typeof refreshLoginUI === 'function') refreshLoginUI();
          }
        }
      })
      .catch(e => { ST.err = '请求失败：' + ((e && e.message) || e); ST.rooms = null; ST.authBad = false; })
      .then(() => { ST.busy = false; paint(); });
  }

  /* v1.1.97：面板内一键重新登录教务，登录成功后自动重查当前栋楼。
   * 复用 sync.js 登录链末端必调的 window.__onLoginSuccess（sync.js:552），
   * 临时包一层把 loadMatrix(true) 接进去——不改第二个文件、不新建登录桥。
   * 若登录被取消（sync.js 走的是 __onLoginDone(!ok) 早退、不触 __onLoginSuccess），
   * 包装会一直留着直到下次成功；为避免悬挂，加一次性兜底超时撤销。 */
  function reloginAndReload() {
    if (!hasHost()) return;
    const prev = window.__onLoginSuccess;
    let done = false;
    const restore = () => {
      if (done) return;
      done = true;
      window.__onLoginSuccess = prev;
      clearTimeout(timer);
    };
    const timer = setTimeout(restore, 5 * 60 * 1000);   /* 5 分钟没登成功就还原，别永久挂着 */
    window.__onLoginSuccess = function (chk) {
      restore();
      try { if (typeof prev === 'function') prev(chk); }
      finally { loadMatrix(true); }
    };
    if (Host.openLogin) Host.openLogin();
    else restore();   /* 没有登录桥就撤销包装，别留悬挂回调 */
  }

  /* ---------------- 列表（校区 / 楼） ---------------- */

  function listCache() {
    try {
      const o = JSON.parse(XXMU.pref(K_LIST) || '{}');
      if (o && o.at && Date.now() - o.at < LIST_TTL) return o;
    } catch (e) {}
    return null;
  }

  function saveList(o) {
    o.at = Date.now();
    try { XXMU.pref(K_LIST, JSON.stringify(o)); } catch (e) {}
  }

  function ensureCampuses() {
    if (ST.campuses) return Promise.resolve();
    const c = listCache();
    if (c && c.campuses && c.campuses.length) { ST.campuses = c.campuses; return Promise.resolve(); }
    return drop('MsSchoolArea', '').then(r => {
      if (r.ok && r.list.length) {
        ST.campuses = r.list;
        const o = listCache() || {};
        o.campuses = r.list; saveList(o);
      } else if (!ST.err) {
        ST.err = r.err || '拿不到校区列表';
      }
    });
  }

  function ensureBuilds() {
    if (!ST.campus) return Promise.resolve();
    const c = listCache();
    const ck = 'b_' + ST.campus;
    /* 缓存命中也要把 ST.build 补上。
     * 原来这里直接 return，漏了「楼号为空就默认选第一栋」这一步：
     * 第二次进同一个校区（缓存已经在了）时 ST.build 还是空的，
     * loadMatrix 便带着空 selLF 去查 —— 后端不报错，直接返回全校 185 间，
     * 界面上楼那一排也一个都没选中。用户看到的是「空 89 / 185 间」，
     * 像是没选楼就给了答案，还会以为自己点错了。 */
    const applyDefault = (list) => {
      if (!ST.build || !list.some(b => b.code === ST.build)) {
        ST.build = list[0].code;
        ST.buildName = list[0].name;
        XXMU.pref(K_BUILD, ST.build);
      }
    };
    if (c && c[ck] && c[ck].length) {
      ST.builds = c[ck];
      applyDefault(c[ck]);
      return Promise.resolve();
    }
    return drop('MsSchoolArea_LF', 'ssxq=' + ST.campus).then(r => {
      if (r.ok && r.list.length) {
        ST.builds = r.list;
        const o = listCache() || {};
        o[ck] = r.list; saveList(o);
        applyDefault(r.list);
      } else if (!ST.err) {
        ST.err = r.err || '拿不到教学楼列表';
      }
    });
  }

  /* ---------------- 时段 ---------------- */

  /** 上午/下午/晚上按**节次号**切，不按钟点：教务的表就是按节次排的 */
  function segs() {
    const maxP = Math.min(typeof PERIODS === 'number' && PERIODS > 0 ? PERIODS : 14, 16);
    const all = [];
    for (let p = 1; p <= maxP; p++) all.push(p);
    const cut = (a, b) => all.filter(p => p >= a && p <= b);
    return [
      { t: '上午 1-6', ps: cut(1, 6), bang: false },
      { t: '下午 7-10', ps: cut(7, 10), bang: false },
      { t: '晚上 11-' + maxP, ps: cut(11, maxP), bang: true },
      { t: '全天', ps: all, bang: true }
    ].filter(s => s.ps.length);
  }

  function defSeg() {
    if (ST.seg >= 0 && ST.seg < segs().length) return ST.seg;
    const h = new Date().getHours();
    if (h < 12) return 0;
    if (h < 18) return 1;
    return 2;
  }

  function defDay() {
    if (ST.day >= 1 && ST.day <= 7) return ST.day;
    return (new Date().getDay() + 6) % 7 + 1;   // 周日 0 → 7
  }

  /* ---------------- 计算 ---------------- */

  /** 某房间在某天某时段是否全空。占用=红格=true */
  function freeAt(room, day, seg) {
    const idx = day - 1;
    for (const p of seg.ps) {
      const row = room.g[String(p)];
      if (!row) continue;                 // 这一节教务没给 → 不当作空，也不当作占
      if (row[idx]) return false;
    }
    if (seg.bang && room.bang && room.bang[idx]) return false;
    return true;
  }

  /** 这一节是不是「教务没给数据」（用来把「未知」和「空」分开） */
  function unknownAt(room, day, seg) {
    const idx = day - 1;
    if (!seg.ps.some(p => room.g[String(p)])) return true;
    return false;
  }

  /** 空的具体节次，压缩成「1-3、7、9-10」这种 */
  function freeList(room, day, seg) {
    const idx = day - 1;
    const free = [];
    for (const p of seg.ps) {
      const row = room.g[String(p)];
      if (row && !row[idx]) free.push(p);
    }
    if (!free.length) return '';
    const runs = [];
    let s = free[0], prev = free[0];
    for (let i = 1; i < free.length; i++) {
      if (free[i] === prev + 1) { prev = free[i]; continue; }
      runs.push(s === prev ? String(s) : s + '-' + prev);
      s = prev = free[i];
    }
    runs.push(s === prev ? String(s) : s + '-' + prev);
    return runs.join('、');
  }

  function pick(day, seg) {
    const all = ST.rooms || [];
    const hit = [], unknown = [];
    for (const r of all) {
      if (ST.seats && r.seats && r.seats < ST.seats) continue;
      if (unknownAt(r, day, seg)) { unknown.push(r); continue; }
      if (freeAt(r, day, seg)) hit.push(r);
    }
    hit.sort((a, b) => (b.seats || 0) - (a.seats || 0));
    return { hit: hit, unknown: unknown, total: all.length };
  }

  /* ================= v2.23.0：按节看全楼 + 单间一周课表 =================
   * 用户原话：「你现在只能看教室的上午或者下午。太不方便了」「喜鹊可以看每一节课
   * 的每个教室的使用情况。或者单独看一个教室的全天课表。」
   *
   * 教务那张矩阵里本来就有「每一间教室 × 每一节 × 每一天」的占用格，
   * 旧界面只把它压成「上午/下午/晚上/全天」四档全空判断，信息丢了一大半。
   * 这里补两个视图，数据全部来自同一份 parseMatrix 产物，不发新请求：
   *
   *   1) 按节看（view='grid'）：选定星期，每节课一行，列出这一节全空的教室、
   *      在上的教室，以及教务没给数据的教室（unknown，不冒充空）。
   *   2) 单间一周课表（view='room'）：点任意教室，看它这一周每天每节的占用/空闲。
   *
   * 两个纯函数（periodBoard / roomWeek）抽出来导出，test_free.js 直接验。
   */

  /** 一栋楼里出现过的所有节次标签（数字 + 傍晚），按教务顺序排好。
   *  数据驱动，不写死 14 节：不同楼/不同学期节次数可能不一样。 */
  function periodList(rooms) {
    const hasBang = (rooms || []).some(r => !!r.bang);
    const nums = new Set();
    (rooms || []).forEach(r => {
      Object.keys(r.g || {}).forEach(k => {
        if (/^\d+$/.test(k)) nums.add(parseInt(k, 10));
      });
    });
    const arr = Array.from(nums).sort((a, b) => a - b).map(p => ({ p: p, bang: false }));
    if (hasBang) {
      /* 傍晚排在 11 和 12 之间（教务原表的顺序），找不到 12 就排末尾 */
      let at = arr.findIndex(x => x.p >= 12);
      if (at < 0) at = arr.length;
      arr.splice(at, 0, { p: 0, bang: true });
    }
    return arr;
  }

  /** 某教室某天某一节的占用状态：'busy' 有课 / 'free' 空 / 'unknown' 教务没给 */
  function cellAt(room, day, p, bang) {
    const idx = day - 1;
    if (bang) {
      if (!room || !room.bang) return 'unknown';
      return room.bang[idx] ? 'busy' : 'free';
    }
    const row = room && room.g ? room.g[String(p)] : null;
    if (!row) return 'unknown';
    return row[idx] ? 'busy' : 'free';
  }

  /** 按节看整栋楼：返回 [{p, bang, label, free:[room...], busy:[room...], unknown:[room...]}]
   *  只算传入的 rooms（已按座位数筛过），不改变原数组顺序。 */
  function periodBoard(rooms, day) {
    const list = rooms || [];
    return periodList(list).map(it => {
      const out = { p: it.p, bang: it.bang, label: it.bang ? '傍晚' : String(it.p),
                    free: [], busy: [], unknown: [] };
      list.forEach(r => {
        const st = cellAt(r, day, it.p, it.bang);
        if (st === 'free') out.free.push(r);
        else if (st === 'busy') out.busy.push(r);
        else out.unknown.push(r);
      });
      return out;
    });
  }

  /** 单间一周课表：返回 {room, days:[{day, cells:[{p,bang,label,state}]}], freeCount}
   *  以「节次 × 星期」展示，每格 state ∈ busy/free/unknown。 */
  function roomWeek(room) {
    const plist = periodList(room ? [room] : []);
    const days = [];
    for (let d = 1; d <= 7; d++) {
      const cells = plist.map(it => ({
        p: it.p, bang: it.bang, label: it.bang ? '傍晚' : String(it.p),
        state: cellAt(room, d, it.p, it.bang)
      }));
      days.push({ day: d, cells: cells });
    }
    let freeCount = 0, busyCount = 0;
    days.forEach(dd => dd.cells.forEach(c => {
      if (c.state === 'free') freeCount++;
      else if (c.state === 'busy') busyCount++;
    }));
    return { room: room, days: days, periods: plist, freeCount: freeCount, busyCount: busyCount };
  }

  /** 某一节是不是「全楼这节全空」——给列表里做个轻标记（可选） */
  function fullFree(rooms, day, p, bang) {
    return (rooms || []).length > 0 &&
      (rooms || []).every(r => cellAt(r, day, p, bang) === 'free');
  }

  /* ---------------- 界面 ---------------- */

  function $(id) { return document.getElementById(id); }

  function chips(items, cur, onPick) {
    const box = el('div', 'chips');
    items.forEach(it => {
      const b = el('button', '', it.t);
      if (it.v === cur) b.classList.add('on');
      b.onclick = () => onPick(it.v);
      box.appendChild(b);
    });
    return box;
  }

  /* ================= v2.23.0 界面：视图切换 / 按节全楼 / 单间一周 ================= */

  function timeOf(it) {
    if (it.bang) return '';
    try {
      if (typeof TIMES !== 'undefined' && TIMES && TIMES[it.p - 1]) {
        return String(TIMES[it.p - 1]).replace('~', '-');
      }
    } catch (e) {}
    return '';
  }

  /** 顶部视图切换：整段空教室 / 按节看全楼 / 选教室（单间一周） */
  function viewBar() {
    const box = el('div', 'seg free-views');
    const items = [
      { k: 'seg', t: '整段空教室' },
      { k: 'grid', t: '按节看全楼' },
      { k: 'pick', t: '选教室看一周' }
    ];
    items.forEach(it => {
      const on = (ST.view === it.k) || (it.k === 'pick' && ST.view === 'room');
      const b = el('button', on ? 'on' : '', it.t);
      b.onclick = () => {
        if (it.k === 'pick') { ST.view = 'pick'; ST.room = ''; ST.focusP = 0; }
        else { ST.view = it.k; ST.room = ''; ST.focusP = 0; }
        paint();
      };
      box.appendChild(b);
    });
    return box;
  }

  /** 选教室看当周课表：列出这栋楼所有教室，点一间看它一周 */
  function paintPicker(body, keepScroll) {
    const all = (ST.rooms || []).slice().sort((a, b) =>
      String(a.room).localeCompare(String(b.room), 'zh', { numeric: true }));
    body.appendChild(el('p', 'hint left', '点一间教室，看它这一周每天的课表（哪节空、哪节有课）。'));
    if (!all.length) { body.appendChild(el('p', 'hint', '这栋楼没有教室数据。')); return; }
    const grid = el('div', 'room-grid');
    all.forEach(r => {
      const c = el('button', 'room-card pick-room');
      c.onclick = () => openRoom(r.room);
      c.appendChild(el('div', 'room-t', r.room));
      const meta = [r.type, r.seats ? r.seats + ' 座' : ''].filter(Boolean).join(' · ');
      if (meta) c.appendChild(el('div', 'room-m', meta));
      c.appendChild(el('div', 'room-f', '看这一周的课表 ›'));
      grid.appendChild(c);
    });
    body.appendChild(grid);
    body.appendChild(actsRow());
    body.scrollTop = keepScroll;
  }

  function seatChips() {
    return chips(
      [{ t: '不限座位', v: 0 }, { t: '≥60', v: 60 }, { t: '≥120', v: 120 }, { t: '≥200', v: 200 }],
      ST.seats,
      v => { ST.seats = v; paint(); }
    );
  }

  function legend() {
    const box = el('div', 'free-legend');
    [['free', '空'], ['busy', '有课'], ['unk', '无数据']].forEach(p => {
      box.appendChild(el('span', 'free-lg ' + p[0], p[1]));
    });
    return box;
  }

  function actsRow() {
    const acts = el('div', 'free-acts');
    const again = el('button', 'btn ghost', '刷新');
    again.onclick = () => loadMatrix(true);
    const local = el('button', 'btn ghost', '用本机课表估算');
    local.onclick = () => { if (typeof openFreeLocal === 'function') openFreeLocal(); };
    acts.appendChild(again);
    acts.appendChild(local);
    return acts;
  }

  function openRoom(name) {
    ST.prevView = (ST.view === 'grid' || ST.view === 'pick') ? ST.view : 'seg';
    ST.room = String(name || '');
    ST.view = 'room';
    paint();
  }

  /** 按节看全楼：每一节一行，列出全楼每一间教室这一节的占用状态 */
  function paintGrid(body, keepScroll) {
    const day = defDay();
    const all = (ST.rooms || []).filter(r => !ST.seats || !r.seats || r.seats >= ST.seats);
    const board = periodBoard(all, day);

    body.appendChild(el('p', 'hint left',
      DAYS[day - 1] + ' 这一天的每节课 · 点任意教室看它的一周课表'));

    const wrap = el('div', 'free-board');
    let focusBox = null;
    board.forEach(row => {
      const isFocus = ST.focusP && !row.bang && row.p === ST.focusP;
      const box = el('div', 'free-prow' + (isFocus ? ' focus' : ''));
      if (isFocus) focusBox = box;
      const head = el('div', 'free-phead');
      head.appendChild(el('b', 'free-pt', row.bang ? '傍晚' : '第 ' + row.p + ' 节'));
      const tm = timeOf(row);
      if (tm) head.appendChild(el('span', 'free-ptime', tm));
      head.appendChild(el('span', 'free-pstat',
        '空 ' + row.free.length + ' · 有课 ' + row.busy.length +
        (row.unknown.length ? ' · 无数据 ' + row.unknown.length : '')));
      box.appendChild(head);

      const cells = el('div', 'free-pcells');
      all.forEach(r => {
        const st = cellAt(r, day, row.p, row.bang);
        const c = el('button', 'free-pcell ' + (st === 'free' ? 'free' : st === 'busy' ? 'busy' : 'unk'), r.room);
        c.onclick = () => openRoom(r.room);
        cells.appendChild(c);
      });
      box.appendChild(cells);
      wrap.appendChild(box);
    });
    body.appendChild(wrap);
    if (focusBox && focusBox.scrollIntoView) {
      try { setTimeout(() => { try { focusBox.scrollIntoView({ block: 'center' }); } catch (e) {} }, 30); } catch (e) {}
    }
    body.appendChild(legend());
    body.appendChild(el('p', 'hint left',
      '数据来自教务系统的空闲节次表，可能有几分钟延迟，以教务页面为准。'));
    body.appendChild(actsRow());
    body.scrollTop = keepScroll;
  }

  /** 单间一周课表：这一间教室 × 一周七天 × 每一节 */
  function paintRoom(body, keepScroll) {
    const room = (ST.rooms || []).filter(r => r.room === ST.room)[0];
    if (!room) { ST.view = 'seg'; ST.room = ''; paint(); return; }

    const back = el('button', 'btn ghost free-back', '‹ 返回教室列表');
    back.onclick = () => { ST.view = ST.prevView || 'seg'; ST.room = ''; paint(); };
    body.appendChild(back);

    const head = el('div', 'free-rhead');
    head.appendChild(el('div', 'free-rname', room.room));
    const meta = [room.type, room.seats ? room.seats + ' 座' : ''].filter(Boolean).join(' · ');
    if (meta) head.appendChild(el('div', 'free-rmeta', meta));
    body.appendChild(head);

    const wk = roomWeek(room);
    const today = defDay();
    const allPs = wk.periods.filter(x => !x.bang).map(x => x.p);
    const todayFree = freeList(room, today, { t: '全天', ps: allPs, bang: true });

    body.appendChild(el('p', 'hint left',
      '本周空 ' + wk.freeCount + ' 节 · 有课 ' + wk.busyCount + ' 节。' +
      DAYS[today - 1] + '全天' + (todayFree ? '空 ' + todayFree + ' 节' : '没有整段空着的时间') + '。'));

    const tbl = el('div', 'free-wk');
    const hr = el('div', 'free-wkrow free-wkhead');
    hr.appendChild(el('span', 'free-wkpt', '节'));
    wk.days.forEach(d => {
      hr.appendChild(el('span', 'free-wkday' + (d.day === today ? ' on' : ''),
        DAYS[d.day - 1].replace('周', '')));
    });
    tbl.appendChild(hr);

    wk.periods.forEach((it, pi) => {
      const r = el('div', 'free-wkrow');
      r.appendChild(el('span', 'free-wkpt', it.bang ? '傍晚' : String(it.p)));
      wk.days.forEach(d => {
        const c = d.cells[pi];
        const lab = c.state === 'busy' ? '有' : c.state === 'free' ? '空' : '—';
        r.appendChild(el('span', 'free-wkcell ' + c.state, lab));
      });
      tbl.appendChild(r);
    });
    body.appendChild(tbl);
    body.appendChild(legend());
    body.appendChild(el('p', 'hint left',
      '数据来自教务系统的空闲节次表，可能有几分钟延迟，以教务页面为准。'));
    body.appendChild(actsRow());
    body.scrollTop = keepScroll;
  }

  function paint() {
    const body = $('sh-body');
    if (!body) return;
    const keepScroll = body.scrollTop;
    body.innerHTML = '';
    $('sh-name').textContent = '空闲教室 · 教务真实数据';

    if (!hasHost()) {
      body.appendChild(el('p', 'hint left', '这个功能要在 App 里用：需要带上教务登录态去查。'));
      return;
    }

    if (ST.busy) body.appendChild(el('p', 'hint', '正在查教务…'));

    /* 校区 */
    if (ST.campuses && ST.campuses.length > 1) {
      body.appendChild(el('div', 'hwsec', '校区'));
      body.appendChild(chips(
        ST.campuses.map(c => ({ t: c.name.replace(/校区$/, ''), v: c.code })),
        ST.campus,
        v => {
          if (v === ST.campus) return;
          ST.campus = v; ST.build = ''; ST.buildName = '';
          ST.rooms = null; ST.at = 0; ST.key = ''; ST.err = '';
          XXMU.pref(K_CAMPUS, v);
          paint();
          ensureBuilds().then(() => loadMatrix(true));
        }
      ));
    }

    /* 教学楼 */
    if (ST.builds && ST.builds.length) {
      body.appendChild(el('div', 'hwsec', '教学楼'));
      body.appendChild(chips(
        ST.builds.map(b => ({ t: b.name.replace(/^[^-]*-/, ''), v: b.code })),
        ST.build,
        v => {
          if (v === ST.build) return;
          ST.build = v;
          const hit = ST.builds.filter(b => b.code === v)[0];
          ST.buildName = hit ? hit.name : '';
          ST.rooms = null; ST.at = 0; ST.key = ''; ST.err = '';
          XXMU.pref(K_BUILD, v);
          paint();
          loadMatrix(true);
        }
      ));
    }

    /* 周次 */
    const wk = el('div', 'chips');
    const prev = el('button', '', '‹');
    const cur = el('button', 'on', '第 ' + ST.week + ' 周');
    const next = el('button', '', '›');
    prev.onclick = () => { if (ST.week > 1) { ST.week--; ST.rooms = null; ST.key = ''; paint(); loadMatrix(true); } };
    next.onclick = () => { if (ST.week < 30) { ST.week++; ST.rooms = null; ST.key = ''; paint(); loadMatrix(true); } };
    cur.onclick = () => { ST.week = curWeek || 1; ST.rooms = null; ST.key = ''; paint(); loadMatrix(true); };
    wk.appendChild(prev); wk.appendChild(cur); wk.appendChild(next);
    body.appendChild(wk);

    /* 星期 */
    const day = defDay();
    body.appendChild(chips(
      DAYS.map((nm, i) => ({ t: nm.replace('周', ''), v: i + 1 })),
      day,
      v => { ST.day = v; ST.focusP = 0; paint(); }
    ));

    /* v2.23.0：视图切换 —— 整段空教室 / 按节看全楼 / 单间一周课表 */
    body.appendChild(viewBar());

    /* 出错 / 还没数据时，任何视图都先走同一套错误与空态 */
    if (ST.err) {
      body.appendChild(el('p', 'hint left', ST.err));
      /* v1.1.97：票据失效时给一个面板内直达的登录入口，登完自动重查，
       * 不用再退出面板→设置→登录→回来（原来 5 步压成面板内 1 步）。 */
      if (ST.authBad) {
        const relogin = el('button', 'btn', '重新登录教务');
        relogin.onclick = reloginAndReload;
        body.appendChild(relogin);
      }
      const retry = el('button', 'btn ghost', ST.authBad ? '重试查询' : '再查一次');
      retry.onclick = () => { if (ST.authBad) reloginAndReload(); else loadMatrix(true); };
      body.appendChild(retry);
      return;
    }

    if (!ST.rooms) {
      if (!ST.busy) {
        body.appendChild(el('p', 'hint', '还没拿到数据。'));
        const go = el('button', 'btn', '查询');
        go.onclick = () => loadMatrix(true);
        body.appendChild(go);
      }
      body.scrollTop = keepScroll;
      return;
    }

    if (ST.view === 'grid') {
      body.appendChild(seatChips());
      paintGrid(body, keepScroll);
      return;
    }
    if (ST.view === 'room' && ST.room) {
      paintRoom(body, keepScroll);
      return;
    }
    if (ST.view === 'pick') {
      paintPicker(body, keepScroll);
      return;
    }
    ST.view = 'seg';

    /* 时段 */
    const ss = segs();
    const si = Math.min(defSeg(), ss.length - 1);
    const seg = ss[si];
    body.appendChild(chips(
      ss.map((s, i) => ({ t: s.t, v: i })),
      si,
      v => { ST.seg = v; paint(); }
    ));

    /* 座位筛选 */
    body.appendChild(seatChips());

    /* 结果 */
    const r = pick(day, seg);
    const sec = el('div', 'hwsec',
      DAYS[day - 1] + ' ' + seg.t + ' · 空 ' + r.hit.length + ' / ' + r.total + ' 间');
    body.appendChild(sec);

    if (!r.hit.length) {
      body.appendChild(el('p', 'hint', '这个时段这栋楼没有全空的教室。换个时段或换栋楼试试。'));
    } else {
      const grid = el('div', 'room-grid');
      r.hit.forEach(x => {
        const c = el('div', 'room-card');
        c.onclick = () => openRoom(x.room);
        const t = el('div', 'room-t', x.room);
        c.appendChild(t);
        const meta = [x.type, x.seats ? x.seats + ' 座' : ''].filter(Boolean).join(' · ');
        if (meta) c.appendChild(el('div', 'room-m', meta));
        c.appendChild(el('div', 'room-f', '空 ' + freeList(x, day, seg) + ' 节'));
        grid.appendChild(c);
      });
      body.appendChild(grid);
    }

    if (r.unknown.length) {
      body.appendChild(el('p', 'hint left',
        '另有 ' + r.unknown.length + ' 间教务没给这周的排课，没算进「空」。'));
    }

    body.appendChild(el('p', 'hint left',
      '数据来自教务系统的空闲节次表，红色格=有课。可能有几分钟延迟，以教务页面为准。'));

    const acts = el('div', 'free-acts');
    const again = el('button', 'btn ghost', '刷新');
    again.onclick = () => loadMatrix(true);
    const local = el('button', 'btn ghost', '用本机课表估算');
    local.onclick = () => { if (typeof openFreeLocal === 'function') openFreeLocal(); };
    acts.appendChild(again);
    acts.appendChild(local);
    body.appendChild(acts);

    body.scrollTop = keepScroll;
  }

  /* ---------------- 入口 ---------------- */

  function open() {
    if (!ST.campus) {
      ST.campus = XXMU.pref(K_CAMPUS) || '01';
      ST.build = XXMU.pref(K_BUILD) || '';
    }
    if (!ST.week) ST.week = (typeof curWeek === 'number' && curWeek) ? curWeek : 1;

    const body = $('sh-body');
    if (body) body.innerHTML = '';
    $('sh-name').textContent = '空闲教室 · 教务真实数据';
    ST.err = '';
    // 先画骨架（有缓存就直接有内容），再补网络
    paint();
    $('sheet').classList.add('on');

    ensureCampuses()
      .then(() => { if (!ST.campus && ST.campuses && ST.campuses.length) ST.campus = ST.campuses[0].code; return ensureBuilds(); })
      .then(() => { paint(); return loadMatrix(false); })
      .catch(e => { ST.err = '出错了：' + ((e && e.message) || e); paint(); });
  }

  /** v2.23.1：从课表页点某一格进来 —— 直接看这一天这一节的空闲教室。
   *  day=1..7（周一=1），p=第几节（1 起）。打开面板并切到「按节看全楼」，
   *  把这一节高亮、滚到它。 */
  function openAt(day, p) {
    const d = (day >= 1 && day <= 7) ? day : ((new Date().getDay() + 6) % 7 + 1);
    const pp = (p >= 1 && p <= 20) ? p : 0;
    ST.day = d;
    ST.week = (typeof curWeek === 'number' && curWeek) ? curWeek : ST.week;
    ST.view = 'grid';
    ST.room = '';
    ST.focusP = pp;
    ST.seg = -1;
    open();
  }

  /** v2.23.1：直接打开「选教室看一周」视图 */
  function openPicker() {
    ST.view = 'pick';
    ST.room = '';
    ST.focusP = 0;
    open();
  }

  /** v2.23.1：从课程详情里直接看某间教室的一周课表（先切视图再 open 加载） */
  function showRoom(name) {
    ST.room = String(name || '');
    ST.view = 'room';
    ST.focusP = 0;
    open();
  }

  return {
    open: open,
    openAt: openAt,
    openPicker: openPicker,
    openRoom: showRoom,
    parseMatrix: parseMatrix,
    freeAt: freeAt,
    freeList: freeList,
    segs: segs,
    matrixBody: matrixBody,
    reasonOf: reasonOf,
    looksReadable: looksReadable,
    sysDown: sysDown,
    DOWN_HINT: DOWN_HINT,
    HOST: HOST,
    periodList: periodList,
    cellAt: cellAt,
    periodBoard: periodBoard,
    roomWeek: roomWeek,
    fullFree: fullFree,
    state: function () { return ST; }
  };
})();
