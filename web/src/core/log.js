/** 有界环形日志，只收脱敏后的结构化字段 */
export function createRingLog(max = 100) {
  const arr = [];
  return {
    push(entry) {
      arr.push({ t: Date.now(), ...entry });
      while (arr.length > max) arr.shift();
    },
    list() { return arr.slice(); },
    clear() { arr.length = 0; },
  };
}
