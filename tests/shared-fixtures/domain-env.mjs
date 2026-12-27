import {createHostBridge} from '../../web/src/platform/host.js';
import {createStorage} from '../../web/src/platform/storage.js';
import {createSnapshotStore} from '../../web/src/state/snapshot.js';
import {createAccountModel} from '../../web/src/state/account.js';
import {createEventBus} from '../../web/src/core/bus.js';
export {default as assert} from 'node:assert/strict';
export {test} from 'node:test';
export const course={name:'甲',weeks:[1,2],periods:[1,2],day:1};
export const cal={termId:'2026-2027-1',owner:'A',totalWeeks:21,startDate:'2026-08-31'};
export function env() {
  const prefs=new Map(), writes=[];
  let now=+new Date(2026,7,31,12), cached='';
  const clock={nowMs:()=>now};
  const host={getPref:k=>prefs.get(k) ?? '',setPref(k,v){writes.push(k);prefs.set(k,v);},removePref:k=>prefs.delete(k),
    cachedSchedule:()=>cached,saveCachedSchedule(json){cached=json;return true;},externalSchedule:()=>''};
  const bridge=createHostBridge(host), storage=createStorage({bridge}), bus=createEventBus();
  const account=createAccountModel({storage,bus});
  account.setUser('A');
  account.epoch.bump({term:cal.termId});
  return {host,prefs,writes,storage,bridge,bus,account,clock,advance:ms=>now+=ms,
    snaps:createSnapshotStore({storage,clock}),ctx:account.epoch.current()};
}
