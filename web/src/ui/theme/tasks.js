export function createTasks(win) {
  const timers = new Set(), frames = new Set();
  return {
    setTimeout(fn, delay) {
      const id = win.setTimeout(() => { timers.delete(id); fn(); }, delay);
      timers.add(id);
      return id;
    },
    clearTimeout(id) { if (timers.delete(id)) win.clearTimeout(id); },
    requestAnimationFrame(fn) {
      const id = win.requestAnimationFrame(time => { frames.delete(id); fn(time); });
      frames.add(id);
      return id;
    },
    clear() {
      for (const id of timers) win.clearTimeout(id);
      for (const id of frames) win.cancelAnimationFrame(id);
      timers.clear(); frames.clear();
    },
  };
}
