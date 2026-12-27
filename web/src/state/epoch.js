/** 代次守卫：切账号、改学期、退出登录时 bump()，所有在途请求回写前必须核对 */
export function createEpochGuard() {
  let epoch = 1;
  let ctx = { account: '', term: '', region: '' };
  return {
    current() { return { epoch, ...ctx }; },
    bump(patch = {}) {
      epoch++;
      ctx = { ...ctx, ...patch };
      return this.current();
    },
    setContext(patch) { ctx = { ...ctx, ...patch }; },
    isCurrent(c) {
      return !!c && c.epoch === epoch &&
        (c.account === undefined || c.account === ctx.account) &&
        (c.term === undefined || c.term === ctx.term) &&
        (c.region === undefined || c.region === ctx.region);
    },
  };
}
