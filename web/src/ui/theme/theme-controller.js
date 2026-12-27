import { TOPICS } from '../../core/bus.js';

const modes = { auto: '跟随系统', light: '浅色', dark: '深色' };

export function preference({ storage, bridge, pop }, key) {
  return {
    read: () => storage ? storage.readRaw(key) : bridge?.getPref(key),
    write(value) {
      const saved = storage ? storage.writeRaw(key, value) : bridge?.setPref(key, value);
      if (saved === false) pop?.toast('本次切换已生效，但未能保存。请检查设备存储空间。');
    },
  };
}

export function options(doc, kind, labels, select, hint) {
  const host = doc.getElementById(`${kind}Inline`);
  if (!host) return;
  const skin = kind === 'skin';
  const wrap = doc.createElement('div');
  wrap.className = skin ? 'skin-wrap' : 'th-wrap';
  const buttons = Object.entries(labels).map(([key, label]) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = skin ? 'skin-opt' : 'btn ghost th-opt';
    button.dataset[skin ? 'skinMode' : 'mode'] = key;
    button.onclick = () => select(key);
    const tick = doc.createElement('span');
    tick.className = skin ? 'tick' : 'th-tick';
    tick.setAttribute('aria-hidden', 'true');
    button.append(label, tick);
    wrap.append(button);
    return { key, button, tick };
  });
  const help = doc.createElement('div');
  help.className = skin ? 'hint tight' : 'hint left th-hint';
  help.textContent = hint;
  host.append(wrap, help);
  return {
    paint(value) {
      for (const { key, button, tick } of buttons) {
        button.classList.toggle('on', key === value);
        button.setAttribute('aria-pressed', String(key === value));
        tick.textContent = key === value ? '✓' : '';
      }
      for (const state of doc.querySelectorAll(`#${kind}State, [data-${kind}-state]`)) {
        state.textContent = labels[value] + ' ›';
      }
    },
    dispose() { wrap.remove(); help.remove(); },
  };
}

export function createThemeController(ctx) {
  const { doc, win = doc.defaultView, bridge, bus } = ctx;
  const pref = preference(ctx, 'xxmu_theme');
  const media = win?.matchMedia?.('(prefers-color-scheme: dark)');
  const normalize = m => m === 'dark' || m === 'light' ? m : 'auto';
  let mode = normalize(pref.read()), dark, controls, off;
  function resolve() {
    if (mode !== 'auto') return mode === 'dark';
    const result = bridge?.call('isSystemDark');
    return result?.ok ? !!result.value : !!media?.matches;
  }
  function syncMeta() {
    const nova = doc.documentElement.dataset.skin === 'nova';
    const color = nova ? (dark ? '#1A1430' : '#E8EEF0') : (dark ? '#241E1A' : '#EFE2C8');
    doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  }
  function apply() {
    dark = resolve();
    doc.documentElement.dataset.theme = dark ? 'dark' : 'light';
    syncMeta();
    controls?.paint(mode);
    bridge?.call('setAppTheme', dark);
    bus.emit(TOPICS.THEME_CHANGED, { mode, dark });
  }
  function setMode(value) {
    mode = normalize(value);
    pref.write(mode === 'auto' ? '' : mode);
    apply();
  }
  function systemChanged() { if (mode === 'auto' && dark !== resolve()) apply(); }
  function mount() {
    if (off) return dispose;
    controls = options(doc, 'theme', modes, setMode, '跟随系统时，界面会随手机的深浅模式切换。');
    off = bus.on(TOPICS.APP_RESUME, systemChanged);
    if (media?.addEventListener) media.addEventListener('change', systemChanged);
    else media?.addListener?.(systemChanged);
    apply();
    return dispose;
  }
  function dispose() {
    if (!off) return;
    off(); off = null;
    controls?.dispose(); controls = null;
    if (media?.removeEventListener) media.removeEventListener('change', systemChanged);
    else media?.removeListener?.(systemChanged);
  }
  return { mount, dispose, apply, syncMeta, setMode, mode: () => mode, isDark: () => dark ?? resolve() };
}
