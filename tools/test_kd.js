/* kd.js 离线测试 —— v2.22.0 快递汇总（全平台待取 / 在途 ETA / PDD 跳 App / 淘宝常驻）。
 *
 *   node tools/test_kd.js
 *
 * 覆盖：
 *   [1] 物流公司识别（长名优先、京东不被「京东」误截）
 *   [2] 预计到达时间（今天/明天/具体日期/区间）
 *   [3] 纯文字包裹行 → 结构化 + 状态判定
 *   [4] 结构化对象补 courier/eta/status
 *   [5] 全平台汇总：平台标签 + 物流公司标签 + 待取/在途分段 + 复制按钮
 *   [6] 淘宝常驻卡：有码显码、无码显引导、复制按钮
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const SRC = fs.readFileSync(path.join(root, 'web', 'kd.js'), 'utf8');

let pass = 0, failn = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  [PASS] ' + name); }
  else { failn++; console.log('  [FAIL] ' + name + (extra !== undefined ? '  -> ' + extra : '')); }
}

function make() {
  const prefs = {};
  const Host = {
    getPref: k => (prefs[k] === undefined ? '' : prefs[k]),
    setPref: (k, v) => { prefs[k] = v; },
    toast: () => {},
    openKdFor: () => {},
    openPddApp: () => true,
  };
  const style = { setProperty() {}, textContent: '' };
  const sandbox = {
    console, JSON, Array, Object, String, Number, Math, Date, isNaN, parseInt, RegExp, Error,
    Host,
    localStorage: { getItem: k => prefs[k] || null, setItem: (k, v) => { prefs[k] = v; } },
    document: {
      getElementById: () => null,
      querySelector: () => null,
      createElement: () => ({ id: '', textContent: '', style: {}, setAttribute() {} }),
      addEventListener() {},
      head: { appendChild() {} },
      readyState: 'complete',
    },
    setInterval: () => 0,
    clearInterval() {},
    performance: { now: () => 0 },
    requestAnimationFrame: () => {},
    navigator: { clipboard: { writeText() {} } },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'kd.js' });
  return { s: sandbox, K: sandbox.KD, prefs };
}

console.log('\n[1] 物流公司识别');
{
  const { K } = make();
  ok(K._test.courierOf('中通快递 已揽收') === '中通', '中通快递→中通');
  ok(K._test.courierOf('京东物流 派送中') === '京东物流', '京东物流长名优先');
  ok(K._test.courierOf('顺丰速运') === '顺丰', '顺丰速运→顺丰');
  ok(K._test.courierOf('圆通速递包裹') === '圆通', '圆通速递→圆通');
  ok(K._test.courierOf('ems 已发货') === '邮政EMS', 'ems 大写识别');
  ok(K._test.courierOf('无任何公司名') === '', '无公司名→空');
}

console.log('\n[2] 预计到达时间');
{
  const { K } = make();
  ok(K._test.etaOf('预计明天送达') === '明天', '预计明天送达');
  ok(K._test.etaOf('预计12月15日到达') === '12月15日', '预计具体日期');
  ok(K._test.etaOf('预计今天18:00前送达') === '今天18:00', '预计今天时间点');
  ok(K._test.etaOf('无时效信息') === '', '无时效→空');
}

console.log('\n[3] 纯文字包裹行 → 结构化');
{
  const { K } = make();
  const rows = K._test.normalizeParcels([
    '菜鸟驿站·三号公寓 7-2-3312 中通快递 已到站',
    '丰巢智能柜·东门 8821 圆通速递 今天10:12到站',
    '京东物流 运输中 预计12月16日送达 3-14-02'
  ]);
  ok(rows[0].code === '7-2-3312', '取件码 7-2-3312');
  ok(rows[0].courier === '中通', '行1 中通');
  ok(rows[0].status === 'pickup', '行1 待取');
  ok(rows[1].courier === '圆通', '行2 圆通');
  ok(rows[2].status === 'transit', '行3 在途');
  ok(rows[2].eta === '12月16日', '行3 ETA');
}

console.log('\n[4] 结构化对象补字段');
{
  const { K } = make();
  const rows = K._test.normalizeParcels([
    { place: '丰巢东门', desc: '韵达快递 派送中 预计今天18:00前送达', code: '8821' }
  ]);
  ok(rows[0].courier === '韵达', '结构化补 courier');
  ok(rows[0].eta === '今天18:00', '结构化补 eta');
  ok(rows[0].status === 'transit', '结构化补 status');
}

console.log('\n[5] 全平台汇总渲染');
{
  const { K } = make();
  K._test.setData({
    tb: { parcels: [{ place: '菜鸟驿站北门', desc: '中通快递', code: '7-2-3312' }] },
    pdd: { parcels: [{ place: '丰巢东门', desc: '圆通速递 运输中 预计明天送达', code: '8821', status: 'transit' }] },
    jd: { parcels: [{ place: '京东派图书馆', desc: '京东物流', code: '3-14-02' }] }
  });
  const html = K._test.listHTML('all');
  ok(html.indexOf('菜鸟驿站北门') >= 0, '淘宝包裹在汇总里');
  ok(html.indexOf('丰巢东门') >= 0, '拼多多包裹在汇总里');
  ok(html.indexOf('京东派图书馆') >= 0, '京东包裹在汇总里');
  ok(html.indexOf('kd-tag kd-tb') >= 0 && html.indexOf('kd-tag kd-pdd') >= 0 && html.indexOf('kd-tag kd-jd') >= 0, '三家平台标签都在');
  ok(html.indexOf('kd-tag kd-courier') >= 0 && html.indexOf('>中通<') >= 0 && html.indexOf('>京东物流<') >= 0, '物流公司标签在');
  ok(html.indexOf('在途 · 未送达') >= 0, '在途分段标题在');
  ok(html.indexOf('预计 明天 送达') >= 0, 'ETA 文案在');
  ok((html.match(/data-kd-copy=/g) || []).length === 3, '三个取件码都有复制按钮');
  ok(html.indexOf('data-kd-app-parcels="tb"') >= 0
     && html.indexOf('data-kd-app-parcels="pdd"') >= 0
     && html.indexOf('data-kd-app-parcels="jd"') >= 0, '三家「去 App 看待取快递」按钮都在');
  ok(html.indexOf('取件短信') >= 0 || html.indexOf('App') >= 0, '取件短信/去 App 提示文案在');
  ok(html.indexOf('data-kd-read-sms') >= 0, '读本机取件短信按钮在');
}

console.log('\n[6] 淘宝常驻卡');
{
  const { K } = make();
  let html = K._test.pinHTML();
  ok(html.indexOf('未读取') >= 0 && html.indexOf('kd-pin-code ph') >= 0, '未读取显引导占位');
  K._test.setPin({ code: '884213790261', barcode: 'data:image/png;base64,AA', updated: '09:41' });
  html = K._test.pinHTML();
  ok(html.indexOf('884213790261') >= 0, '有码显码');
  ok(html.indexOf('更新于 09:41') >= 0, '显示更新时间');
  ok(html.indexOf('data:image/png;base64,AA') >= 0, '条码在常驻卡里');
  ok(html.indexOf('data-kd-copy="884213790261"') >= 0, '复制按钮带码');
}

console.log('\n[7] 取件短信聚合进汇总');
{
  const { K } = make();
  K._test.setData({});
  K._test.setSms([
    { plat: 'pdd', courier: '中通', place: '丰巢东门', code: '8821', date: 1 },
    { plat: '', courier: '顺丰', place: '顺丰快递柜', code: '556677', date: 2 },
    { plat: 'tb', courier: '圆通', place: '菜鸟驿站北区', code: '7-2-3312', date: 3 }
  ]);
  const html = K._test.listHTML('all');
  ok(html.indexOf('丰巢东门') >= 0, '拼多多短信包裹在');
  ok(html.indexOf('顺丰快递柜') >= 0, '通用快递公司短信包裹在');
  ok(html.indexOf('菜鸟驿站北区') >= 0, '淘宝短信包裹在');
  ok(html.indexOf('来自取件短信') >= 0, '短信来源标注在');
  ok(html.indexOf('kd-tag kd-courier') >= 0, '物流公司标签在');
  // 去重：官方页与短信同一取件码只应出现一次
  K._test.setData({ tb: { parcels: [{ place: '菜鸟驿站北区', desc: '圆通', code: '7-2-3312' }] } });
  const html2 = K._test.listHTML('all');
  // 同一码在一行里会出现两次(<b>显示 + data-kd-copy 属性)，所以数「含该码的 kd-item 行」
  const rows = html2.split('class="kd-item"').filter(function (seg) { return seg.indexOf('7-2-3312') >= 0; });
  ok(rows.length === 1, '同取件码只列出1行', rows.length);
}

console.log('\n[8] 查物流轨迹（快递100）');
{
  const { K } = make();
  K._test.setData({});
  K._test.setSms([]);
  // 空态：有输入框和查询按钮
  K._test.setTrace({ num: '', items: [], ok: false, why: '', at: 0 });
  let h = K._test.traceHTML();
  ok(h.indexOf('data-kd-query') >= 0, '单号查询按钮在');
  ok(h.indexOf('kdNum') >= 0, '单号输入框在');
  ok(h.indexOf('手机号查快递') >= 0, '区块标题在（手机号查件为主入口）');
  ok(h.indexOf('data-kd-phone-query') >= 0, '手机号查件按钮在');
  ok(h.indexOf('kdPhone2') >= 0, '手机号输入框在');
  // 有轨迹：最新一条高亮
  K._test.setTrace({ num: 'YT4485219087115', courier: 'yuantong', ok: true, at: Date.now(),
    items: [{ time: '2026-12-11 10:00:00', context: '快件已到达【医药大学南四公寓快递点】' },
            { time: '2026-12-10 20:00:00', context: '快件已从【新乡转运中心】发出' }] });
  h = K._test.traceHTML();
  ok(h.indexOf('医药大学南四公寓快递点') >= 0, '最新轨迹在');
  ok(h.indexOf('新乡转运中心') >= 0, '历史轨迹在');
  ok(h.indexOf('kd-trace-new') >= 0, '最新一条高亮');
  ok(h.indexOf('YT4485219087115') >= 0, '单号回填进输入框');
  ok(h.indexOf('data-kd-query-clear') >= 0, '有记录时出现清除按钮');
  // 失败态给人话
  K._test.setTrace({ num: 'YT1', items: [], ok: false, why: '没查到这条单号，确认单号有没有抄错', at: 0 });
  h = K._test.traceHTML();
  ok(h.indexOf('确认单号有没有抄错') >= 0, '失败原因显示出来');
  // v2.22.5 回归：at 是毫秒时间戳，页面上必须是 HH:MM，不能是 179699958976
  const ts = new Date(2026, 11, 11, 16, 20, 0).getTime();
  K._test.setTrace({ num: 'YT1', courier: 'yuantong', ok: true, at: ts,
    items: [{ time: '2026-12-11 16:20:00', context: '已到' }] });
  h = K._test.traceHTML();
  ok(h.indexOf('16:20 更新') >= 0, '时间戳渲染成 HH:MM');
  ok(!/\d{12,}/.test(h.replace(/YT\d+/g, '')), '页面上没有裸露的长数字时间戳');
}

console.log('\n[9] 已取归档 + 历史记录（v2.22.7）');
{
  const { K } = make();
  // 指纹：有码用码，无码用 平台|公司|地点|描述
  ok(K._test.parcelId({ code: '24-2-11001', plat: 'pdd' }) === 'c:24-2-11001', '有码指纹=取件码');
  const id2 = K._test.parcelId({ plat: 'jd', courier: '京东物流', place: '京东派北门', desc: '已到站' });
  ok(id2.indexOf('x:jd|京东物流|京东派北门') === 0, '无码指纹含地点公司');
  // 归档一条
  K._test.setDone([]);
  K._test.markDone({ code: '7-2-3312', plat: 'tb', courier: '中通', place: '菜鸟驿站三号公寓' });
  let done = K._test.getDone();
  ok(done.length === 1 && done[0].code === '7-2-3312', '归档一条');
  ok(done[0].doneAt > 0, '带归档时间');
  // 重复归档不增加
  K._test.markDone({ code: '7-2-3312', plat: 'tb' });
  ok(K._test.getDone().length === 1, '同一取件码不重复归档');
  // 历史卡片渲染
  let h = K._test.doneHTML();
  ok(h.indexOf('已取历史') >= 0, '历史卡片标题在');
  ok(h.indexOf('1/100') >= 0, '显示条数/上限');
  ok(h.indexOf('菜鸟驿站三号公寓') >= 0, '归档地点显示');
  ok(h.indexOf('data-kd-undone') >= 0, '恢复按钮在');
  ok(h.indexOf('data-kd-done-clear') >= 0, '清空按钮在');
  // 100 条上限，超出自动删最老的
  const many = [];
  for (let i = 0; i < 130; i++) many.push({ id: 'c:' + i, code: '' + i, plat: 'tb', doneAt: i });
  K._test.setDone(many.reverse());
  const trimmed = K._test.getDone();
  // markDone 里裁剪，这里直接 setDone 不裁剪——验证 markDone 的裁剪逻辑
  K._test.setDone([]);
  for (let i = 0; i < 130; i++) K._test.markDone({ code: 'K' + i, plat: 'tb' });
  const after = K._test.getDone();
  ok(after.length === 100, '超过100条裁到100条 (got=' + after.length + ')');
  ok(after[0].code === 'K129', '最新一条在最前');
  ok(after[99].code === 'K30', '最老的被删掉');
  // 空历史不渲染卡片
  K._test.setDone([]);
  ok(K._test.doneHTML() === '', '无历史时不显示卡片');
}

console.log('\n结果: ' + pass + ' PASS / ' + failn + ' FAIL');
process.exit(failn ? 1 : 0);
