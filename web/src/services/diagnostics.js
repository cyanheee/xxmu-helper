import {ERR} from '../core/result.js';

// 不透传错误原文、URL、账号或第三方响应。
export function buildDiagnostics({sources=[],lastPlanResult={},nowMs=Date.now()}) {
  const number=x=>Number.isFinite(x)?x:0;
  return {at:number(nowMs),sources:sources.map(s=>({
    id:/^[a-z_-]{1,24}$/i.test(s.id)?s.id:'unknown',lastGoodAt:number(s.lastGoodAt),
    kind:Object.values(ERR).includes(s.lastErrorKind)?s.lastErrorKind:null,
    stale:!!s.stale,count:number(s.count)
  })),reminders:{scheduled:number(lastPlanResult.scheduled),failed:number(lastPlanResult.failed),capped:number(lastPlanResult.capped)}};
}
