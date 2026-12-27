  const BASE = 'https://xqh5.17wanxiao.com/smartWaterAndElectricityService/SWAEServlet';
  const PAY_URL = 'https://xqh5.17wanxiao.com/userwaterelecmini/index.html';  // 官方缴费 H5 入口

  const TTL = 7 * 24 * 3600 * 1000;        // 列表缓存 7 天（校区/楼栋极少变）
  function headers() {
    return 'Origin: ' + 'https://xqh5.17wanxiao.com\n'
      + 'X-Requested-With: com.newcapec.mobile.ncp\n'
      + 'Referer: https://xqh5.17wanxiao.com/userwaterelecmini/index.html';
  }

  function stamp() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate())
      + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '000';
  }
  function rvOf(sel) {
    return sel.z + '-' + sel.b + '--' + sel.f + '-' + sel.r;
  }
  /** 从 roomverify 反解出四级（getbindroom 只回 roomverify，要拆回来） */
  function parseRv(rv) {
    const p = String(rv || '').split('-');
    if (p.length < 5) return null;
    return { z: p[0], b: p[1], f: p[3], r: p[4], rv: String(rv) };
  }
  function airconFloors(list) {
    const arr = Array.isArray(list) ? list : [];
    const ac = arr.filter(x => (x && String(x.name || '')).indexOf('空调') >= 0);
    return ac.length ? ac : arr;
  }
  function airconRooms(rooms) {
    if (!Array.isArray(rooms)) return [];
    return rooms.filter(r => r && String(r.roomfullname || '').indexOf('空调') >= 0);
  }
  function oddOf(room) {
    const dl = room && Array.isArray(room.detaillist) ? room.detaillist : [];
    if (!dl.length) return null;
    const odds = dl.map(x => parseFloat(x && x.odd)).filter(n => Number.isFinite(n));
    if (!odds.length) return null;
    return Math.max.apply(null, odds);
  }

import {ERR,err} from '../core/result.js';
import {failure,read,structure} from './common.js';
export {PAY_URL,rvOf,parseRv,airconRooms,airconFloors,oddOf};

export function parseElectricity(j) {
  if(j?.code_!==0) return err(ERR.REJECTED,j?.message_||'电费查询失败');
  let b=j.body;
  try { if(typeof b==='string') b=JSON.parse(b); } catch { return structure(); }
  if(!b || typeof b!=='object' || Array.isArray(b)) return structure();
  const msg=b.message||b.msg||b.resultmsg||'';
  if(b.result<0 || b.result===false || b.success===false || /失败|未绑定|错误|不存在|异常|fail/i.test(msg))
    return err(ERR.REJECTED,msg||'房间信息未通过校验',{unbound:+b.result===-90004||/未绑定/.test(msg)});
  return {ok:true,value:b};
}

export function createElec({net,storage,account,clock={nowMs:Date.now}}) {
  const key=id=>'elec:'+encodeURIComponent(id);
  const cached=()=>storage.read(key(account.get().user)).value;
  let revision=0;
  async function call(owner,cmd,args={}) {
    if(!owner.user) return err(ERR.AUTH,'请先填写学号');
    const param=encodeURIComponent(JSON.stringify({cmd,account:owner.user,...args}));
    try {
      const raw=await read(net,`${BASE}?param=${param}&customercode=709&method=${cmd}&command=JBSWaterElecService`,{method:'POST',ct:'application/x-www-form-urlencoded',headers:headers()});
      if(owner.epoch!==account.get().epoch||owner.user!==account.get().user) return err(ERR.STALE,'账号已变化');
      return parseElectricity(JSON.parse(raw));
    } catch(e){return failure(e);}
  }
  async function query(sel=cached()?.room, bind=false) {
    if(!sel || [sel.z,sel.b,sel.f,sel.r].some(x=>x==null||x==='')) return err(ERR.EMPTY,'请先选择房间');
    const owner=account.get(), rev=++revision, rv=rvOf(sel);
    const room={...sel,rv};
    if(bind){
      const r=await call(owner,'bindroom',{roomverify:rv,zoneid:sel.z,buildid:sel.b,floorid:sel.f,roomnum:sel.r});
      if(!r.ok) return r;
    }
    const r=await call(owner,'h5_getstuindexpage',{roomverify:rv,timestamp:stamp()});
    if(!r.ok) return r;
    const b=r.value, mod=b.modlist?.[0]||b, raw=mod.odd;
    const odd=typeof raw==='number'?raw:typeof raw==='string'&&/^\d+(?:\.\d+)?$/.test(raw.trim())?Number(raw):NaN;
    const ids={roomverify:rv,roomnum:sel.r,roomNum:sel.r,roomno:sel.r,zoneid:sel.z,buildid:sel.b,floorid:sel.f};
    const fields=[mod,b].flatMap(x=>Object.keys(ids).filter(k=>x[k]!=null).map(k=>[k,x[k]]));
    if(!Number.isFinite(odd)||odd<0||!fields.some(([k])=>k.startsWith('room'))||fields.some(([k,v])=>String(v)!==String(ids[k])))
      return err(ERR.STRUCTURE,'未能核对所选房间的电量，请重新查询');
    if(rev!==revision) return err(ERR.STALE,'房间选择已变化');
    const data={room,odd,weekuselist:b.weekuselist||mod.weekuselist||[],at:clock.nowMs()};
    return {...storage.write(key(owner.user),data),...data};
  }
  async function list(level,id='') {
    const [cmd,field]=[['getzonelist'],['getbuildlist','zoneid'],['getfloorlist','buildid'],['getroomnumlist','floorid']][level];
    const owner=account.get(), k=key(owner.user)+':'+cmd+':'+id, old=storage.read(k).value;
    if(old && clock.nowMs()>=old.at && clock.nowMs()-old.at<TTL) return {ok:true,data:old.data};
    const r=await call(owner,cmd,field?{[field]:id}:{});
    if(!r.ok) return r;
    const data=r.value.data;
    if(!Array.isArray(data)) return structure();
    storage.write(k,{data,at:clock.nowMs()});
    return {ok:true,data};
  }
  async function unbind(rv){
    const owner=account.get();
    revision++;
    const r=await call(owner,'unbindroom',{roomverify:rv});
    if(r.ok&&cached()?.room.rv===rv) storage.remove(key(owner.user));
    return r;
  }
  return {cached,list,query:sel=>query(sel),bind:sel=>query(sel,true),unbind,rooms:()=>call(account.get(),'getbindroom')};
}
