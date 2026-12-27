import { createThemeController } from './theme-controller.js';
import { createSkinController } from './skin-controller.js';

export { createThemeController, createSkinController };
export { createNovaOrgansView } from './nova-organs-view.js';
export { createNovaEasterView } from './nova-easter-view.js';
export { createNovaFxView } from './nova-fx-view.js';

export function initThemePage(ctx) {
  const theme = ctx.theme ?? createThemeController(ctx);
  const skin = ctx.skin ?? createSkinController({ ...ctx, theme });
  function dispose() { skin.dispose(); theme.dispose(); }
  function mount() { theme.mount(); skin.mount(); return dispose; }
  return { theme, skin, mount, dispose, refresh: skin.refresh, handleBack: skin.handleBack };
}
