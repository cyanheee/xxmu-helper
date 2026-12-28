import test from 'node:test';
import assert from 'node:assert/strict';
import {waterLabel} from '../../web/src/ui/campus/water-view.js';
import {roomName} from '../../web/src/ui/campus/elec-view.js';
import {recognize} from '../../web/src/ui/campus/kd-view.js';
import {roomStatus,periodAt} from '../../web/src/ui/campus/free-view.js';
import {filterWiki} from '../../web/src/ui/campus/wiki-view.js';
import {diagnostic} from '../../web/src/ui/campus/about-view.js';
import {downloadError} from '../../web/src/ui/campus/update-view.js';
import {verdict} from '../../web/src/ui/campus/admin-release.js';
import {createCampusApi,batches,sourceLabel,orphanConfirmation} from '../../web/src/ui/campus/admin-view.js';

test('仅允许确认停止的结束态显示放水结束',()=>{
  assert.match(waterLabel({phase:'unconfirmed',status:2}),/停水尚未确认/);
  assert.doesNotMatch(waterLabel({phase:'done'}),/放水结束/);
  assert.match(waterLabel({phase:'done',confirmed:true}),/已确认设备停止/);
});
test('电费房间优先显示名称',()=>{
  assert.equal(roomName({label:'测试房间',rv:'1'}),'测试房间');assert.match(roomName(),/未绑定/);
});
test('手动取件只保留识别字段',()=>{
  assert.deepEqual(recognize('【测试】已到甲站，取件码：3-01-20。备注',1),{station:'甲站',platform:'测试',code:'3-01-20',timeMs:1});
  assert.equal(recognize('验证码：1111'),null);
});
test('空教室缺行、占用、当前节次',()=>{
  const r={g:{1:[false,true]}};
  assert.equal(roomStatus(r,1,[1,2]),'unknown');assert.equal(roomStatus(r,2,[1,2]),'occupied');assert.equal(roomStatus(r,1,[1]),'free');
  assert.equal(periodAt(['','10:00~10:50'],new Date(2026,1,1,10,30)),2);
});
test('百科分类叠加关键词',()=>{
  const row={cat:'本机',t:'测试',b:['AB']};assert.deepEqual(filterWiki([row],' ab ','本机'),[row]);assert.deepEqual(filterWiki([row],'','其他'),[]);
});
test('诊断仅输出已知字段，时间戳兼容秒',()=>{
  const text=diagnostic('2.1','20990000001',[{at:1700000000,results:[{id:'jw',kind:'<html>Cookie?token=123'}]}]);
  assert.match(text,/2023/);assert.doesNotMatch(text,/20990000001|html|Cookie|token|1970/);assert.match(diagnostic('2.1',''),/还没有记录/);
});
test('更新要求可信指纹和 HTTPS',()=>{
  const url='https://example.org/a',sha256='a'.repeat(64);
  assert.match(downloadError({url}),/指纹/);assert.ok(downloadError({url:'http://a',sha256}));assert.equal(downloadError({url,sha256}),'');
});
test('管理预演覆盖不足时屏蔽误导性结论',()=>{
  for(const extra of [{coverageComplete:false},{raw:{truncated:true}}])assert.doesNotMatch(verdict({...extra,checked:2,total:2,message:'安全'}),/安全/);
  assert.equal(sourceLabel('unknown'),'自报待核对');
});
test('管理登录申请发布范围；每批请求携带独立操作号与临时令牌',async()=>{
  const ops=[];
  const api=createCampusApi({baseUrls:['https://example.org'],fetchImpl:async(url,opts)=>{
    const body=JSON.parse(opts.body);
    if(url.endsWith('/login'))return Response.json({ok:true,token:'mock',scope:body.scope,exp:Date.now()+60000});
    ops.push([body.opId,opts.headers.Authorization,body.batchProtocol,body.batchId]);return Response.json({ok:true,hasMore:ops.length<2,batchId:'batch-test'});
  }});
  assert.equal((await api.adminLogin('test','release')).scope,'release');
  await batches(api.adminPost,'rebind-all',()=>{});
  assert.equal(ops.length,2);assert.ok(ops[0][0]);assert.notEqual(ops[0][0],ops[1][0]);assert.equal(ops[1][1],'Bearer mock');
  assert.equal(ops[0][2],'v2');assert.equal(ops[1][2],'v2');assert.equal(ops[1][3],'batch-test');
});

test('图库确认携带预览令牌，缺失令牌或索引预警时不下发删除',()=>{
  assert.deepEqual(orphanConfirmation({preview:true,token:'fixture-preview'}),{act:'orphan',confirm:true,token:'fixture-preview'});
  assert.throws(()=>orphanConfirmation({preview:true}),/重新扫描/);
  assert.throws(()=>orphanConfirmation({preview:true,token:'fixture-preview',warning:'索引为空'}),/停止清理/);
});
