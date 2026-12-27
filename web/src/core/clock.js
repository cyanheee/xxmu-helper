export const systemClock = {
  nowMs() { return Date.now(); },
  monotonicMs() { return (globalThis.performance && performance.now) ? performance.now() : Date.now(); },
};

/** 测试用可控时钟：支持手动推进 */
export function createManualClock(startMs = 1700000000000) {
  let wall = startMs;
  let mono = 0;
  return {
    nowMs: () => wall,
    monotonicMs: () => mono,
    advance(ms) { wall += ms; mono += ms; },
    set(ms) { wall = ms; },
  };
}
