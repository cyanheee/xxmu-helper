import { TOPICS } from '../core/bus.js';
import { systemClock } from '../core/clock.js';
import { localDateStr } from '../core/util.js';
import { strictDate, validIndex } from './calendar.js';

const defaults={mode:'pomo',focusMin:25,restMin:5};
const validSettings=s=>validIndex(s.focusMin,180) && validIndex(s.restMin,60) && ['timer','countup','pomo'].includes(s.mode);
const object=x=>x && typeof x==='object' && !Array.isArray(x);
function validState(s) {
  if (!object(s) || !object(s.log) || !Object.keys(s.log).every(k=>strictDate(k) && Number.isFinite(s.log[k]) && s.log[k]>=0)) return false;
  if (s.settings!=null && (!object(s.settings) || !validSettings({...defaults,...s.settings}))) return false;
  const r=s.run;
  if (r==null) return true;
  return ['running','paused'].includes(r.status) && ['focus','rest','countup'].includes(r.phase)
    && ['startedAtMs','elapsedMs','endAtMs','remainingMs','durationMs'].every(k=>Number.isFinite(r[k]) && r[k]>=0);
}

// 按结束发生的本地日期记账：倒计时取预定终点，正计时取主动结束时刻。
// 日志与运行态同键提交，恢复时不能重复记账。下一阶段等待用户开始。
function credit(state,ms,end) {
  const key=localDateStr(new Date(end));
  const minutes=Math.round(ms/60000);
  if (minutes>0) state.log[key]=(state.log[key] || 0)+minutes;
  for (const k of Object.keys(state.log).sort().slice(0,-90)) delete state.log[k];
}

import {personalStorage} from './personal-storage.js';
export function createFocusController({storage,bus,clock=systemClock,account,owner}) {
  storage=personalStorage(storage,account,owner);
  function view(s,now) {
    const r=s.run;
    const phase=r?.phase || (s.settings.mode==='countup' ? 'countup' : s.phase || 'focus');
    const running=r?.status==='running';
    const remainingMs=phase==='countup' ? 0 : running ? Math.max(0,r.endAtMs-now)
      : r?.remainingMs ?? s.settings[phase+'Min']*60000;
    const elapsedMs=(r?.elapsedMs || 0)+(running ? Math.max(0,now-r.startedAtMs) : 0);
    return {...s,ok:true,status:r?.status || 'idle',phase,remainingMs,elapsedMs,endAtMs:r?.endAtMs || 0};
  }
  function dispatch(action,payload) {
    const read=storage.read('focus',{log:{}},validState);
    if (read.status==='corrupt') return {ok:false,status:'corrupt',blockedByCorrupt:true,raw:read.raw};
    const s=read.value;
    s.settings={...defaults,...s.settings};
    if (s.settings.mode==='timer') s.settings.mode='countup';
    const now=clock.nowMs();
    const r=s.run;
    let discarded=false;
    if (r?.status==='running' && r.phase!=='countup' && now>=r.endAtMs) {
      if (r.phase==='focus') credit(s,r.durationMs,r.endAtMs);
      s.run=null;
      s.phase=r.phase==='focus' ? 'rest' : 'focus';
      if (action!=='settings' && action!=='mode' && action!=='reset') action='settle';
    }
    const v=view(s,now);
    switch (action) {
      case 'tick': return v;
      case 'settings': {
        const {focusMin=s.settings.focusMin,restMin=s.settings.restMin,noise=s.settings.noise}=payload;
        s.settings={...s.settings,focusMin,restMin,noise};
        if (!validSettings(s.settings)) return {ok:false,error:'专注可设 1–180 分钟，休息可设 1–60 分钟'};
        break;
      }
      case 'start':
        if (v.status==='running') return v;
        s.run={phase:v.phase,status:'running',startedAtMs:now,elapsedMs:v.elapsedMs,remainingMs:v.remainingMs,
          durationMs:r?.durationMs ?? v.remainingMs,endAtMs:v.phase==='countup' ? 0 : now+v.remainingMs};
        break;
      case 'pause':
        if (v.status!=='running') return v;
        s.run={...r,status:'paused',elapsedMs:v.elapsedMs,remainingMs:v.remainingMs,endAtMs:0};
        break;
      case 'finish':
        if (r?.phase!=='countup') return {ok:false,error:'当前没有正计时'};
        credit(s,v.elapsedMs,now);
        s.run=null;
        break;
      case 'mode': case 'reset':
        if (action==='mode') {
          if (!['countup','pomo'].includes(payload)) return {ok:false,error:'未知计时模式'};
          s.settings.mode=payload;
        }
        discarded=!!s.run;
        s.phase='focus';
        s.run=null;
        break;
    }
    const w=storage.write('focus',s);
    if (!w.ok) return w;
    const result={...view(s,now),discarded};
    bus.emit(TOPICS.FOCUS_CHANGED,result);
    return result;
  }
  const tick=()=>dispatch('tick');
  const start=()=>dispatch('start');
  return {start,resume:start,tick,getState:tick,recoverFromStorage:tick,pause:()=>dispatch('pause'),reset:()=>dispatch('reset'),
    setMode:m=>dispatch('mode',m),finishCountUp:()=>dispatch('finish'),saveSettings:s=>dispatch('settings',s),
    subscribe:fn=>bus.on(TOPICS.FOCUS_CHANGED,fn)};
}
