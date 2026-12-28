/**
 * 首用门控 UI（boot）
 * 顺序：policy（#disc 声明/隐私）→ tutorial（#tut 新手教程）→ auth（#gate 学号登记）→ main（#app）。
 * 只操作 shell.html 既有 DOM 元素与 class（.on / .off / .locked），不新建遮罩。
 */
import { renderTutorial, TUTORIAL_PAGES } from './tutorial.js';

export function createGateUI({ doc, gateFlow, authFlow, account, toast, onEntered }) {
  const $ = (id) => doc.getElementById(id);
  const disc = $('disc');
  const tut = $('tut');
  const gate = $('gate');
  const app = $('app');
  const gateId = $('gateId');
  const gateBtn = $('gateBtn');
  const gateErr = $('gateErr');
  const gateLive = $('gateLive');
  const gateTip = $('gateTip');
  const gateMore = $('gateMoreBtn');
  const gateAdm = $('gateAdm');
  let entered = false;
  let tutHandle = null;
  let tutMode = 'gate';
  let discMode = 'gate';
  let declineBtn = null;

  function setErr(text) { if (gateErr) gateErr.textContent = text || ''; }
  function hideLayers() {
    if (disc) disc.classList.remove('on');
    if (tut) tut.classList.remove('on');
  }

  function ensureDecline() {
    if (declineBtn || !disc) return;
    const box = disc.querySelector('.disc-box');
    if (!box) return;
    declineBtn = doc.createElement('button');
    declineBtn.type = 'button';
    declineBtn.className = 'btn ghost';
    declineBtn.id = 'discDecline';
    declineBtn.textContent = '不联网，仅使用本地功能';
    declineBtn.style.marginTop = '8px';
    declineBtn.addEventListener('click', () => {
      const r = gateFlow.declinePolicy();
      if (!r.ok) { toast && toast(r.msg || '保存失败'); return; }
      if (disc) disc.classList.remove('on');
      sync();
    });
    box.appendChild(declineBtn);
  }

  function openDisc(mode = 'gate') {
    discMode = mode;
    hideLayers();
    if (gate) gate.classList.add('off');
    if (app) app.classList.add('locked');
    if (disc) disc.classList.add('on');
    ensureDecline();
    if (declineBtn) declineBtn.style.display = mode === 'gate' ? '' : 'none';
  }

  function finishTutorial() {
    if (tutMode === 'gate') {
      const r = gateFlow.markTutorialDone();
      if (!r.ok) toast && toast(r.msg || '教程进度未能保存');
      sync();
    } else {
      if (tutHandle && typeof tutHandle.destroy === 'function') tutHandle.destroy();
      if (tut) tut.classList.remove('on');
      sync();
    }
  }

  function openTutorial(mode = 'gate') {
    tutMode = mode;
    hideLayers();
    if (gate) gate.classList.add('off');
    if (app) app.classList.add('locked');
    if (!tut) return;
    const box = tut.querySelector('.tut-box');
    if (!box) return;
    if (tutHandle && typeof tutHandle.destroy === 'function') tutHandle.destroy();
    tutHandle = renderTutorial({ doc, host: box, pages: TUTORIAL_PAGES, onDone: finishTutorial });
    tut.classList.add('on');
  }

  function openPolicyPreview() { openDisc('preview'); }

  function openTutorialPreview() { openTutorial('preview'); }

  function updateLive() {
    if (!gateLive) return;
    const raw = gateId ? String(gateId.value || '').trim() : '';
    if (!raw) { gateLive.classList.remove('show', 'bad', 'good'); gateLive.textContent = ''; return; }
    gateLive.classList.add('show');
    if (!/^\d+$/.test(raw)) {
      gateLive.classList.add('bad'); gateLive.classList.remove('good');
      gateLive.textContent = '学号只需要数字';
    } else if (raw.length < 6) {
      gateLive.classList.add('bad'); gateLive.classList.remove('good');
      gateLive.textContent = `还差 ${6 - raw.length} 位（学号 6–20 位数字）`;
    } else if (raw.length > 20) {
      gateLive.classList.add('bad'); gateLive.classList.remove('good');
      gateLive.textContent = '学号最多 20 位数字';
    } else {
      gateLive.classList.remove('bad'); gateLive.classList.add('good');
      gateLive.textContent = '格式正确，点下方按钮继续';
    }
  }

  function showAuth() {
    hideLayers();
    if (gate) gate.classList.remove('off');
    if (app) app.classList.add('locked');
    const st = gateFlow.getState();
    const pure = !!st.pureLocalMode;
    if (gateTip && !gateTip.dataset.booted) {
      gateTip.dataset.booted = '1';
    }
    if (gateTip) {
      gateTip.innerHTML = pure
        ? '已选择纯本地模式：<br>课表可在本机手动导入，待办和专注离线可用。'
        : '填学号即可进入。<br>进入后请登录一次教务，用来确认这个学号确实是你。';
    }
    if (gateBtn) gateBtn.textContent = pure ? '进入纯本地模式' : '进入并开始用课表';
    const known = (account && account.get().user) || authFlow.getState().id || '';
    if (gateId && !gateId.value && known) gateId.value = known;
    if (gateId && pure) gateId.placeholder = '可留空，直接进入纯本地模式';
    updateLive();
  }

  function showStep() {
    const step = gateFlow.currentStep();
    if (step === 'policy') openDisc('gate');
    else if (step === 'tutorial') openTutorial('gate');
    else if (step === 'auth') showAuth();
    else enterMain();
  }

  function enterMain() {
    if (entered) return;
    entered = true;
    hideLayers();
    if (gate) gate.classList.add('off');
    if (app) app.classList.remove('locked');
    try { onEntered && onEntered(); } catch { /* 忽略 */ }
  }

  function sync() {
    try { showStep(); } catch (e) { toast && toast('启动界面未能刷新：' + String((e && e.message) || e)); }
  }

  async function submitGate() {
    const id = gateId ? String(gateId.value || '').trim() : '';
    const st = gateFlow.getState();
    if (st.pureLocalMode && !id) {
      const r = gateFlow.completeCurrentStep({ allowPureLocal: true });
      if (!r.ok) { setErr(r.msg || '进入纯本地模式失败'); return; }
      setErr('');
      sync();
      return;
    }
    if (!/^\d{6,20}$/.test(id)) {
      setErr('学号应为 6–20 位数字');
      updateLive();
      return;
    }
    setErr('正在核对，请稍候…');
    if (gateBtn) gateBtn.disabled = true;
    let r = null;
    try {
      r = await authFlow.registerLocal(id);
    } catch (e) {
      r = { ok: false, error: String((e && e.message) || e) };
    }
    if (gateBtn) gateBtn.disabled = false;
    const usable = !!(r && (r.ok || r.status === 'verified' || r.status === 'offline_local' || r.offline))
      || authFlow.canUseOffline?.() === true;
    if (usable) {
      setErr(r && r.offline ? '未联网核验，已进入本机离线模式；联网后会自动补登记' : '');
      sync();
      return;
    }
    setErr((r && (r.msg || r.error)) || '核对未通过，请检查网络后重试');
    // 状态可能已变为 pending/denied：仍停在学号门，只刷新按钮状态
    if (gateFlow.currentStep() !== 'auth') sync();
  }

  function bind() {
    ensureDecline();
    const okDisc = $('discOk');
    const xDisc = $('discX');
    const accept = () => {
      if (disc) disc.classList.remove('on');
      const wasPreview = discMode === 'preview';
      discMode = 'gate';
      if (!wasPreview) {
        const r = gateFlow.acceptPolicy();
        if (!r.ok) { toast && toast(r.msg || '保存失败'); return; }
      }
      sync();
    };
    if (okDisc) okDisc.addEventListener('click', accept);
    if (xDisc) xDisc.addEventListener('click', accept);
    if (gateBtn) gateBtn.addEventListener('click', submitGate);
    if (gateId) {
      gateId.addEventListener('input', updateLive);
      gateId.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitGate(); });
    }
    if (gateMore && gateAdm) {
      gateMore.addEventListener('click', () => {
        gateAdm.style.display = gateAdm.style.display === 'none' || !gateAdm.style.display ? 'block' : 'none';
      });
    }
  }

  return { bind, sync, enterMain, openPolicyPreview, openTutorialPreview, isEntered: () => entered };
}
