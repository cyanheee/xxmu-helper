// 临时启动入口（Wave 2 UI 集成时替换为完整启动器）
import { createEventBus, TOPICS } from './core/bus.js';
window.__XXMU_BUS = createEventBus();
window.__XXMU_BOOT_READY = true;
