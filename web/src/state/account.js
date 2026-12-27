import { createEpochGuard } from './epoch.js';

/**
 * 账号与代次模型：
 * - 个人创作（待办/专注/成绩等）绝不因退出会话被误删；换人后按 owner 隔离/锁定显示
 * - 登录取消、未验证会话不进入 verified
 */
export function createAccountModel({ storage, bus }) {
  const epochGuard = createEpochGuard();
  let state = {
    user: (storage.readRaw('user') || '').trim(),
    status: 'anonymous', // anonymous | pending | verified | rejected
    epoch: epochGuard.current().epoch,
  };
  epochGuard.setContext({ account: state.user });

  function get() { return { ...state, epoch: epochGuard.current().epoch }; }

  function setUser(user, status = 'pending') {
    const u = String(user || '');
    const changed = u !== state.user;
    state.user = u;
    state.status = status;
    if (changed || status === 'anonymous') epochGuard.bump({ account: u });
    else epochGuard.setContext({ account: u });
    state.epoch = epochGuard.current().epoch;
    bus.emit('account:changed', get());
    return get();
  }

  return {
    get,
    setUser,
    markStatus(status) { state.status = status; bus.emit('auth:changed', get()); return get(); },
    epoch: epochGuard,
  };
}
