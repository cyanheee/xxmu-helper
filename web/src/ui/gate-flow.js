import { TOPICS } from '../core/bus.js';
import { systemClock } from '../core/clock.js';
import { PRIVACY_POLICY_VERSION } from './privacy-policy.js';
import { makeStoreAdapter, callBridgeMethod } from './auth-flow.js';

/**
 * 首用门控流程队列与可选权限引导（纯逻辑，无 DOM 依赖）。
 *
 * 严格串行优先级（同一时刻只暴露一个当前步骤，杜绝多层弹窗叠罗汉）：
 *   ① policy   非官方声明 + 隐私政策确认（版本化记录 {policyVersion, acceptedAt}）
 *   ② tutorial 新手教程标记
 *   ③ auth     学号登记/授权门
 *   ④ main     进入主界面
 *
 * 硬约束：关闭声明、完成教程、进入主界面，绝不自动申请 READ_SMS。
 * READ_SMS 只能由用户主动进入快递功能触发 requestOptionalPermission('sms')，
 * 先展示 buildPermissionRationale('sms')（单独记录 rationaleSeen），
 * UI 弹窗二次确认（consent）后才调用 requestNativePermission。
 */

export const GATE_STORAGE_KEY = 'gate_flow_v3';

export const GATE_STEPS = Object.freeze({
  POLICY: 'policy',
  TUTORIAL: 'tutorial',
  AUTH: 'auth',
  MAIN: 'main',
});

export const OPTIONAL_PERMISSION_RATIONALE = Object.freeze({
  sms: [
    '【快递短信识别权限说明（READ_SMS）】',
    '1. 用途：只在你使用快递助手时，识别取件通知短信里的取件码、快递公司和站点信息，省去手动查找。',
    '2. 读取范围与原文：只查询短信收件箱（inbox）中的近期取件短信，不读通讯录、彩信或已发送短信；识别在本机完成，不存短信原文，只保留提取出的取件码、单号、站点与必要时间。',
    '3. 存哪里、存多久：提取结果只保存在本机，不上传到本软件服务端；取件完成或到期自动清理，也可在快递页随时一键清空。',
    '4. 第三方共享：快递手机号默认不外发；只有当你单独开启手机号查件并确认后，才会把手机号与运单号发给快递查询服务方「快递100」。',
    '5. 拒绝后影响与替代：拒绝授权不影响课表、成绩、作业等任何功能；你仍然可以在快递页「手动粘贴单号/取件码」查询。关闭授权声明或跳过本说明也不会弹系统权限框。',
    '请确认你已看过以上说明：点「同意授权」才会向系统请求短信权限；点「暂不开启」将保留手动查询方式。',
  ].join('\n'),
});

export const PERMISSION_FALLBACK_HINTS = Object.freeze({
  sms: {
    canUseSchedule: true,
    manualEntryAvailable: true,
    manualEntryLabel: '手动粘贴单号/取件码',
    msg: '未开启短信权限，课表与其它功能照常可用。你可以在快递页使用「手动粘贴单号/取件码」查询，也可稍后在系统设置中开启。',
  },
});

export function buildPermissionRationale(kind) {
  const key = String(kind || '').trim();
  if (OPTIONAL_PERMISSION_RATIONALE[key]) return OPTIONAL_PERMISSION_RATIONALE[key];
  return '';
}

function defaultPermissionRecord() {
  return {
    rationaleSeen: false,      // 「已看过/已展示说明」记录
    rationaleSeenAt: 0,
    consent: null,             // 「同意授权」单独记录：null 未表态 | true 同意 | false 拒绝
    decidedAt: 0,
    granted: false,
    nativeRequested: false,
    nativeRequestCount: 0,
    lastError: '',
  };
}

function defaultGateState(policyVersion) {
  return {
    policyAccepted: null, // { policyVersion, acceptedAt, onlineTermsDeclined? }
    policyReconfirmRequired: false,
    previousPolicyVersion: '',
    pureLocalMode: false,
    tutorialDone: false,
    tutorialDoneAt: 0,
    localModeEntered: false,
    permissions: {
      sms: defaultPermissionRecord(),
    },
    policyVersion,
  };
}

export function createGateFlow(options = {}) {
  const {
    storage = null,
    bus = { on() {}, off() {}, emit() {} },
    authFlow = null,
    privacyVersion = PRIVACY_POLICY_VERSION,
    clock = systemClock,
    requestNativePermission = null,
    bridge = null,
  } = options;

  const store = makeStoreAdapter(storage);
  const now = () => (typeof clock === 'function' ? clock() : clock.nowMs());
  let activePolicyVersion = String(privacyVersion || PRIVACY_POLICY_VERSION);
  let nativeRequester = typeof requestNativePermission === 'function' ? requestNativePermission : null;

  const saved = store.readVal(GATE_STORAGE_KEY, null) || {};
  const base = defaultGateState(activePolicyVersion);
  let state = {
    ...base,
    ...saved,
    policyAccepted: saved.policyAccepted && typeof saved.policyAccepted === 'object' ? saved.policyAccepted : null,
    permissions: {
      ...base.permissions,
      ...(saved.permissions || {}),
      sms: { ...defaultPermissionRecord(), ...((saved.permissions && saved.permissions.sms) || {}) },
    },
  };

  const changeListeners = new Set();
  const inFlightNative = { current: null };
  let lastStep = computeStep();

  const saveError=()=>({ok:false,reason:'storage',msg:'设置保存失败，请检查存储后重试'});
  function persist(patch = {}) {
    const next={ ...state, ...patch, policyVersion: activePolicyVersion };
    if (!store.writeVal(GATE_STORAGE_KEY,next) || JSON.stringify(store.readVal(GATE_STORAGE_KEY))!==JSON.stringify(next)) return false;
    state=next;
    return true;
  }

  function persistPermission(kind, permState) {
    const permissions = { ...state.permissions, [kind]: { ...permState } };
    return persist({ permissions });
  }

  function authStatus() {
    if (!authFlow) return '';
    try {
      if (typeof authFlow.getStatus === 'function') return authFlow.getStatus();
      if (typeof authFlow.getState === 'function') return authFlow.getState().status;
    } catch { /* ignore */ }
    return '';
  }

  function authSatisfied() {
    if (state.localModeEntered && state.pureLocalMode) return true;
    const st = authStatus();
    if (!authFlow) return true; // 未注入 authFlow 时不拦截纯流程测试
    return st === 'verified' || st === 'offline_local';
  }

  function computeStep() {
    if (!hasSeenPolicy()) return GATE_STEPS.POLICY;
    if (!state.tutorialDone) return GATE_STEPS.TUTORIAL;
    if (!authSatisfied()) return GATE_STEPS.AUTH;
    return GATE_STEPS.MAIN;
  }

  function emitChange(reason = '') {
    const step = computeStep();
    const prev = lastStep;
    lastStep = step;
    const payload = {
      step,
      previousStep: prev,
      reason,
      policyVersion: activePolicyVersion,
      pureLocalMode: state.pureLocalMode,
    };
    if (bus && typeof bus.emit === 'function') {
      bus.emit('gate:changed', payload);
      bus.emit('gate:step-changed', payload);
    }
    for (const fn of Array.from(changeListeners)) {
      try { fn(payload); } catch { /* UI 回调异常隔离 */ }
    }
    return payload;
  }

  function hasSeenPolicy() {
    if (state.policyReconfirmRequired) return false;
    const pa = state.policyAccepted;
    return !!(pa && pa.policyVersion === activePolicyVersion && Number(pa.acceptedAt) > 0);
  }

  function getPolicyRecord() {
    return state.policyAccepted ? { ...state.policyAccepted } : null;
  }

  function currentStep() {
    return computeStep();
  }

  function onChange(fn) {
    if (typeof fn !== 'function') return () => {};
    changeListeners.add(fn);
    return () => changeListeners.delete(fn);
  }

  function pureLocalFeatureMatrix() {
    return {
      pureLocalMode: state.pureLocalMode,
      unavailableOnlineFeatures: [
        '服务端在线激活与设备名额绑定/解绑同步',
        '联网复核授权票据与黑名单状态检查',
        '服务端名单自动补报与在线身份对齐',
        '校园留言板发布与图片社区在线审核同步',
        '自动拉取服务端公告与在线更新检查（仍可在官网手动下载新版本）',
      ],
      availableLocalFeatures: [
        '手动录入/导入课表并在本机离线查看',
        '本机待办事项、专注计时与本地提醒',
        '已缓存课表的离线查看',
      ],
    };
  }

  /**
   * 接受声明与隐私政策：只记录 {policyVersion, acceptedAt} 并推进队列。
   * 绝不触碰原生权限（不申请 READ_SMS）。
   */
  function acceptPolicy(opts = {}) {
    const acceptedAt = now();
    if (!persist({
      policyAccepted: {
        policyVersion: activePolicyVersion,
        acceptedAt,
        summaryVersion: activePolicyVersion,
      },
      policyReconfirmRequired: false,
      pureLocalMode: false,
      localModeEntered: false,
    })) return saveError();
    emitChange('policy-accepted');
    return {
      ok: true,
      hasSeenPolicy: true,
      policyVersion: activePolicyVersion,
      acceptedAt,
      step: currentStep(),
      msg: '已记录隐私政策确认。短信等可选权限不会在此时自动申请。',
    };
  }

  /**
   * 拒绝非必要联网条款：进入纯本地模式并明确列出不可用的联网功能。
   * 同样绝不触发任何原生权限申请。
   */
  function declinePolicy() {
    const acceptedAt = now();
    if (!persist({
      policyAccepted: {
        policyVersion: activePolicyVersion,
        acceptedAt,
        onlineTermsDeclined: true,
      },
      policyReconfirmRequired: false,
      pureLocalMode: true,
      localModeEntered: false,
    })) return saveError();
    emitChange('policy-declined-pure-local');
    return {
      ok: true,
      hasSeenPolicy: true,
      declinedOnlineTerms: true,
      pureLocalMode: true,
      policyVersion: activePolicyVersion,
      step: currentStep(),
      ...pureLocalFeatureMatrix(),
      msg: '已选择纯本地模式：可离线使用本机手动录入的课表、本地待办与专注；依赖服务端的联网功能已关闭。',
    };
  }

  /** 手动切换纯本地模式（例如用户在设置里退出在线授权但保留个人创作） */
  function setPureLocalMode(on = true) {
    if (!persist({ pureLocalMode: !!on, localModeEntered: false })) return saveError();
    emitChange('pure-local-mode-toggle');
    return { ok: true, ...pureLocalFeatureMatrix(), step: currentStep() };
  }

  /**
   * 政策升级/涉及权限变化时重置政策确认：当前步骤回到 policy，重新确认政策摘要；
   * 教程标记与学号状态保留，不强迫老用户重走教程。
   */
  function resetForPolicyUpdate(nextVersion) {
    const prevVersion = state.policyAccepted ? state.policyAccepted.policyVersion : activePolicyVersion;
    if (nextVersion) activePolicyVersion = String(nextVersion);
    if (!persist({
      policyReconfirmRequired: true,
      previousPolicyVersion: prevVersion,
      pureLocalMode: false,
      localModeEntered: false,
      policyVersion: activePolicyVersion,
    })) return saveError();
    emitChange('policy-update-reset');
    return {
      ok: true,
      hasSeenPolicy: false,
      step: currentStep(),
      policyVersion: activePolicyVersion,
      previousPolicyVersion: prevVersion,
      needsPolicyReconfirm: true,
    };
  }

  /**
   * 完成当前队列步骤（串行推进，不允许跨步跳层）：
   * policy → acceptPolicy；tutorial → 记录教程完成；auth → 已授权或纯本地确认后进入 main。
   */
  function completeCurrentStep(opts = {}) {
    const step = currentStep();
    if (step === GATE_STEPS.POLICY) {
      if (opts.decline) return declinePolicy();
      return acceptPolicy();
    }
    if (step === GATE_STEPS.TUTORIAL) {
      if (!persist({ tutorialDone: true, tutorialDoneAt: now() })) return saveError();
      emitChange('tutorial-done');
      return { ok: true, step: currentStep(), tutorialDone: true };
    }
    if (step === GATE_STEPS.AUTH) {
      if (authSatisfied()) {
        emitChange('auth-satisfied');
        return { ok: true, step: currentStep() };
      }
      if (state.pureLocalMode && opts.allowPureLocal !== false) {
        if (!persist({ localModeEntered: true })) return saveError();
        emitChange('pure-local-entered');
        return { ok: true, step: currentStep(), pureLocalMode: true, ...pureLocalFeatureMatrix() };
      }
      return {
        ok: false,
        reason: 'auth_required',
        step: GATE_STEPS.AUTH,
        authStatus: authStatus(),
        msg: '请先完成学号登记/联网校验，或明确选择纯本地模式后再进入主界面。',
      };
    }
    return { ok: true, step: GATE_STEPS.MAIN };
  }

  function markTutorialDone() {
    if (!persist({ tutorialDone: true, tutorialDoneAt: now() })) return saveError();
    emitChange('tutorial-done');
    return { ok: true, step: currentStep() };
  }

  // ---------------- 可选权限（READ_SMS）两步流程 ----------------

  function getPermissionState(kind = 'sms') {
    const p = (state.permissions && state.permissions[kind]) || defaultPermissionRecord();
    return { ...p };
  }

  function setPermissionRequester(fn) {
    nativeRequester = typeof fn === 'function' ? fn : null;
  }

  /**
   * 用户主动触发可选权限：
   * 第一步（无 confirmed）：只记录 rationaleSeen 并返回说明文案，不调用原生权限请求；
   * 第二步（{confirmed:true} 且已看过说明）：记录 consent=true，执行一次 requestNativePermission；
   * 拒绝（{confirmed:false} 或 declineOptionalPermission）：记录 consent=false，不调原生请求，
   * 返回手动粘贴单号入口提示，不影响课表，也不改变门控当前正常步骤。
   */
  function requestOptionalPermission(kind, opts = {}) {
    const key = String(kind || '').trim();
    if (!OPTIONAL_PERMISSION_RATIONALE[key]) {
      return { ok: false, reason: 'unsupported_permission', msg: '该权限不属于可选权限引导范围：' + key };
    }

    const perm = getPermissionState(key);
    const stepBefore = currentStep();
    const wantsDecline = opts.confirmed === false || opts.decline === true || opts.agree === false;
    const wantsConfirm = opts.confirmed === true || opts.rationaleConfirmed === true || opts.agree === true;

    if (wantsDecline) {
      const next = {
        ...perm,
        consent: false,
        decidedAt: now(),
        granted: false,
        lastError: '',
      };
      if (!persistPermission(key, next)) return Promise.resolve(saveError());
      // 门控当前步骤不受影响，只通知状态订阅者刷新权限文案
      emitChange('permission-declined');
      const fallback = PERMISSION_FALLBACK_HINTS[key] || { canUseSchedule: true, manualEntryAvailable: false, msg: '已保持关闭，核心功能照常可用。' };
      return {
        ok: false,
        granted: false,
        declined: true,
        consent: false,
        stage: 'done',
        permission: key,
        step: stepBefore,
        currentStep: currentStep(),
        rationaleSeen: next.rationaleSeen,
        ...fallback,
      };
    }

    // 硬性两步顺序：未展示过说明时，即便误传 confirmed:true 也只返回说明，绝不直接弹系统授权
    if (!perm.rationaleSeen || (!wantsConfirm && !opts.forceNative)) {
      const firstSeenAt = perm.rationaleSeen ? perm.rationaleSeenAt : now();
      const next = {
        ...perm,
        rationaleSeen: true,
        rationaleSeenAt: firstSeenAt,
      };
      if (!persistPermission(key, next)) return Promise.resolve(saveError());
      emitChange('permission-rationale-shown');
      return {
        ok: false,
        stage: 'rationale',
        needConfirm: true,
        needsConfirmation: true,
        permission: key,
        rationale: buildPermissionRationale(key),
        rationaleText: buildPermissionRationale(key),
        rationaleSeen: true,
        consent: perm.consent,
        step: stepBefore,
        msg: '请先阅读并展示权限用途说明，用户在说明弹窗点击同意后再确认授权。',
      };
    }

    // wantsConfirm === true 且 perm.rationaleSeen === true → 第二步：执行原生授权请求（单飞去重）
    if (inFlightNative.current) return inFlightNative.current;

    if (perm.granted && perm.consent === true && opts.force !== true) {
      return Promise.resolve({
        ok: true, granted: true, alreadyGranted: true, stage: 'done',
        permission: key, step: stepBefore, currentStep: currentStep(),
      });
    }

    const run = (async () => {
      const beforeCall = getPermissionState(key);
      if (!persistPermission(key, { ...beforeCall, consent: true, decidedAt: now() })) return saveError();
      try {
        let rawResult;
        if (nativeRequester) {
          rawResult = await nativeRequester(key, key === 'sms' ? 'android.permission.READ_SMS' : undefined);
        } else {
          const bridgeName = key === 'sms' ? 'requestSmsPermission' : 'requestOptionalPermission';
          let br=key==='sms'?callBridgeMethod(bridge,'readPickupSms'):null;
          if (!br?.called) br=callBridgeMethod(bridge, bridgeName, key);
          if (!br.called) {
            persistPermission(key, { ...getPermissionState(key), granted: false, lastError: 'no-native-requester' });
            return {
              ok: false, granted: false, stage: 'done', reason: 'no-native-requester',
              permission: key, consent: true,
              msg: '未配置原生权限请求回调，本次未向系统发起权限申请；可稍后在设置中开启或使用手动粘贴单号。',
            };
          }
          if (!br.ok) throw new Error('短信权限请求失败');
          rawResult = br.value;
          if (rawResult && typeof rawResult.then === 'function') rawResult = await rawResult;
        }
        if (typeof rawResult==='string' && rawResult.trim().startsWith('{')) rawResult=JSON.parse(rawResult);
        if (rawResult?.error) throw new Error(rawResult.error);
        const waiting=rawResult?.needPerm===true;
        const granted = rawResult === true || rawResult?.pending===true
          || rawResult === 'granted'
          || !!(rawResult && typeof rawResult === 'object' && rawResult.granted === true);
        const after = getPermissionState(key);
        const next = {
          ...after,
          consent: true,
          granted,
          nativeRequested: true,
          nativeRequestCount: (after.nativeRequestCount || 0) + 1,
          lastError: granted || waiting ? '' : 'user-denied-or-system-denied',
        };
        if (!persistPermission(key, next)) return saveError();
        emitChange('permission-native-result');
        if (waiting) return {ok:false,needPerm:true,requested:true,granted:false,stage:'pending',permission:key,msg:'已请求短信权限，请在系统中授权后重试'};
        const fallback = PERMISSION_FALLBACK_HINTS[key];
        return {
          ok: granted,
          granted,
          consent: true,
          declined: !granted,
          stage: 'done',
          permission: key,
          step: currentStep(),
          currentStep: currentStep(),
          ...(granted ? { msg: '短信权限已开启。' } : (fallback || { msg: '权限未开启，核心功能照常可用。' })),
        };
      } catch (e) {
        const after = getPermissionState(key);
        persistPermission(key, { ...after, consent: true, granted: false, lastError: String((e && e.message) || e) });
        return {
          ok: false,
          granted: false,
          stage: 'done',
          permission: key,
          reason: 'native-error',
          msg: (fallbackMsgForError(key)) + '（' + String((e && e.message) || e) + '）',
        };
      }
    })().finally(()=>{ if (inFlightNative.current===run) inFlightNative.current=null; });

    inFlightNative.current = run;
    return run;
  }

  function fallbackMsgForError(key) {
    const fb = PERMISSION_FALLBACK_HINTS[key];
    return fb ? fb.msg : '权限请求异常，核心功能照常可用。';
  }

  /** UI 两个按钮的显式封装：「同意授权」与「暂不开启」 */
  function confirmOptionalPermission(kind, { agreed = false, confirm = undefined } = {}) {
    const decision = confirm !== undefined ? !!confirm : !!agreed;
    return requestOptionalPermission(kind, { confirmed: decision });
  }

  function declineOptionalPermission(kind) {
    return requestOptionalPermission(kind, { confirmed: false });
  }

  /** 课表可用性与短信权限解耦 */
  function canUseSchedule() { return true; }

  // 外部认证/账号状态变化时通知门控刷新步骤（不主动弹任何权限）
  let unsubAuth = null;
  let unsubAccount = null;
  if (bus && typeof bus.on === 'function') {
    const onAuthEvt = () => {
      if (computeStep() !== lastStep) emitChange('auth-state-sync');
    };
    unsubAuth = bus.on(TOPICS.AUTH_CHANGED, onAuthEvt);
    unsubAccount = bus.on(TOPICS.ACCOUNT_CHANGED, onAuthEvt);
  }

  function dispose() {
    if (typeof unsubAuth === 'function') { try { unsubAuth(); } catch { /* ignore */ } }
    if (typeof unsubAccount === 'function') { try { unsubAccount(); } catch { /* ignore */ } }
    changeListeners.clear();
  }

  return {
    // 门控队列
    currentStep,
    completeCurrentStep,
    hasSeenPolicy,
    getPolicyRecord,
    acceptPolicy,
    declinePolicy,
    setPureLocalMode,
    resetForPolicyUpdate,
    markTutorialDone,
    pureLocalFeatureMatrix,
    getState: () => JSON.parse(JSON.stringify({ ...state, policyVersion: activePolicyVersion })),
    onChange,
    // 可选权限（两步确认）
    requestOptionalPermission,
    confirmOptionalPermission,
    declineOptionalPermission,
    buildPermissionRationale,
    getPermissionState,
    setPermissionRequester,
    canUseSchedule,
    dispose,
  };
}
