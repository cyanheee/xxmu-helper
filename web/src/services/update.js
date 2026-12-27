import { decideClientUpdate } from '../api/client.js';

export function needUpgrade(cfg,curCode,curVer){
  const client=typeof curCode==='object'?curCode:{code:curCode,version:curVer};
  const result=decideClientUpdate(cfg,client);
  return {...result,need:result.needUpdate};
}
export const decideUpdate=needUpgrade;
