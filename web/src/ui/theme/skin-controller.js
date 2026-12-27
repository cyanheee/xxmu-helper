import { TOPICS } from '../../core/bus.js';
import { options, preference } from './theme-controller.js';
import { createNovaOrgansView } from './nova-organs-view.js';
import { createNovaEasterView } from './nova-easter-view.js';
import { createNovaFxView } from './nova-fx-view.js';

const skins = { classic: '经典', nova: '万象舱', cyber: '赛博蓝', ink: '水墨青', ghibli: '苔藓绿' };
const variant = id => ['cyber', 'ink', 'ghibli'].includes(id);

export function homeworkSummary(ctx) {
  const { items = [], readError } = ctx.hwStore?.getAggregated() || {};
  const pending = items.filter(x => x.statusKind === 'pending');
  const cx = ctx.hub?.status().find(s => ['cx', 'chaoxing'].includes(s.id));
  return {
    items, readError, loggedIn: ctx.account?.get().status === 'verified',
    cxLoggedIn: cx?.loggedIn, syncedAt: cx?.synced_at,
    workCount: pending.filter(x => x.type !== 'exam').length,
    examCount: pending.filter(x => x.type === 'exam').length,
  };
}

export function createSkinController(ctx) {
  const { doc, win = doc.defaultView, bus, theme } = ctx;
  const root = doc.documentElement;
  const pref = preference(ctx, 'xxmu_skin');
  const palette = preference(ctx, 'xxmu_skin_variant');
  const stored = pref.read(), color = palette.read();
  let current = stored === 'nova' ? (variant(color) ? color : 'nova') : 'classic';
  let mounted = false, paused = false, controls, organs, easter;
  const fx = createNovaFxView(ctx);
  const motion = win?.matchMedia?.('(prefers-reduced-motion: reduce)');
  const subscriptions = [];
  function sync() {
    if (!organs) return;
    if (paused || doc.hidden || doc.visibilityState !== 'visible') {
      fx.dispose(); easter.dispose();
      return;
    }
    if (motion?.matches || root.dataset.motion === 'reduced') fx.dispose();
    else fx.mount();
    easter.mount();
    organs.refresh();
  }
  function clear() {
    fx.dispose();
    easter?.dispose(); easter = null;
    organs?.dispose(); organs = null;
  }
  function apply() {
    const nova = current !== 'classic';
    root.dataset.skin = nova ? 'nova' : 'classic';
    if (variant(current)) root.dataset.variant = current;
    else delete root.dataset.variant;
    theme.syncMeta();
    controls?.paint(current);
    if (nova && mounted && !organs) {
      organs = createNovaOrgansView({ ...ctx, getSummary: ctx.getSummary ?? (() => homeworkSummary(ctx)) });
      easter = createNovaEasterView(ctx);
      organs.mount();
      sync();
    }
  }
  function setSkin(id) {
    const prev = current;
    const next = variant(id) || id === 'nova' ? id : 'classic';
    if (prev === next) return;
    clear();
    current = next;
    palette.write(variant(next) ? next : '');
    pref.write(next === 'classic' ? '' : 'nova');
    apply();
    bus.emit(TOPICS.SKIN_CHANGED, { skin: current, prev });
  }
  function mount() {
    if (mounted) return dispose;
    mounted = true;
    controls = options(doc, 'skin', skins, setSkin, '万象舱和三种配色都可以搭配上面的深浅模式。');
    doc.addEventListener('visibilitychange', sync);
    motion?.addEventListener?.('change', sync);
    subscriptions.push(
      bus.on(TOPICS.APP_PAUSE, () => { paused = true; sync(); }),
      bus.on(TOPICS.APP_RESUME, () => { paused = false; sync(); }),
      bus.on(TOPICS.PAGE_CHANGED, () => easter?.refresh()),
      bus.on(TOPICS.THEME_CHANGED, () => easter?.refresh()),
    );
    apply();
    return dispose;
  }
  function dispose() {
    if (!mounted) return;
    mounted = paused = false;
    clear();
    controls?.dispose(); controls = null;
    doc.removeEventListener('visibilitychange', sync);
    motion?.removeEventListener?.('change', sync);
    subscriptions.splice(0).forEach(off => off());
    root.dataset.skin = 'classic'; delete root.dataset.variant;
    theme.syncMeta();
  }
  return { mount, dispose, setSkin, mode: () => current, refresh: sync,
    handleBack: () => organs?.handleBack() ?? false, get easter() { return easter; } };
}
