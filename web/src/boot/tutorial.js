/**
 * 新手教程（boot 版）：复用 shell #tut 容器与既有样式类（tut-view / tut-strip / tut-pg）。
 * 同时给 about 页提供 ctx.tutorial.pages 计数，并给「使用帮助」二级页填充静态内容。
 */
export const TUTORIAL_PAGES = Object.freeze([
  {
    icon: '河',
    title: '课表 · 作业 · 成绩，一屏收好',
    body: [
      '在「课表」页填学号并登录一次教务，课表就会同步到本机；之后断网也能看。',
      '「学习」页汇总学习通、雨课堂、知到、喜鹊儿的作业和考试，按截止时间排序。',
    ],
    tip: '重要考试和截止时间请以学校、老师的官方通知为准。',
  },
  {
    icon: '◷',
    title: '本机数据只存在这台手机',
    body: [
      '待办、专注、成绩、改课指令、备份都保存在本机；登录态也只在本机。',
      '「我的 → 设置」里可以随时导出备份，换机时再恢复。',
    ],
    tip: '涉及充值和绑卡请走官方渠道，本应用不代收代付。',
  },
  {
    icon: '✦',
    title: '外观与周次随心切',
    body: [
      '设置里可切换跟随系统 / 浅色 / 深色，以及经典与万象舱等皮肤。',
      'NOVA 皮肤下可直接拖周次传送带或点胶囊跳到任意一周。',
    ],
    tip: '点「完成」后即可开始使用。',
  },
]);

function el(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
}

/**
 * 在容器里渲染教程（多页横排），返回 { destroy }。
 * @param {object} opts { doc, host, pages, start, onDone, skipLabel, doneLabel }
 */
export function renderTutorial({ doc, host, pages = TUTORIAL_PAGES, start = 0, onDone, skipLabel = '跳过', doneLabel = '完成，开始使用' }) {
  const list = Array.isArray(pages) && pages.length ? pages : TUTORIAL_PAGES;
  let index = Math.max(0, Math.min(list.length - 1, Number(start) || 0));
  let finished = false;
  host.replaceChildren();

  const view = el(doc, 'div', 'tut-view');
  const strip = el(doc, 'div', 'tut-strip');
  for (const p of list) {
    const pg = el(doc, 'div', 'tut-pg');
    if (p.icon) pg.append(el(doc, 'div', 'tut-icon', p.icon));
    pg.append(el(doc, 'div', 'tut-ttl', p.title || ''));
    for (const line of p.body || []) pg.append(el(doc, 'p', 'tut-p', line));
    if (p.tip) pg.append(el(doc, 'div', 'tut-tip', p.tip));
    strip.append(pg);
  }
  view.append(strip);
  const dots = el(doc, 'div', 'tut-dots');
  const dotsArr = list.map(() => { const d = el(doc, 'i'); dots.append(d); return d; });
  const acts = el(doc, 'div', 'tut-acts');
  const skip = el(doc, 'button', 'tut-skip', skipLabel);
  skip.type = 'button';
  skip.setAttribute('data-tut', 'skip');
  const next = el(doc, 'button', 'btn', list.length > 1 ? '下一步' : doneLabel);
  next.type = 'button';
  next.setAttribute('data-tut', 'next');
  acts.append(skip, next);
  host.append(view, dots, acts);

  function paint() {
    strip.style.transform = `translateX(-${index * 100}%)`;
    dotsArr.forEach((d, i) => d.classList.toggle('on', i === index));
    next.textContent = index >= list.length - 1 ? doneLabel : '下一步';
  }
  function finish() {
    if (finished) return;
    finished = true;
    try { onDone?.(); } catch { /* 忽略回调异常 */ }
  }
  next.onclick = () => {
    if (index < list.length - 1) { index++; paint(); }
    else finish();
  };
  skip.onclick = finish;
  paint();
  return { destroy() { host.replaceChildren(); }, next: () => next.click() };
}

/** 把教程要点渲染到「使用帮助」二级页（静态只读） */
export function renderGuide(doc, host) {
  if (!doc || !host) return;
  host.replaceChildren();
  for (const p of TUTORIAL_PAGES) {
    const card = el(doc, 'div', 'card');
    card.append(el(doc, 'div', 'card-title', p.title || ''));
    for (const line of p.body || []) card.append(el(doc, 'p', 'tut-p', line));
    if (p.tip) card.append(el(doc, 'div', 'tut-tip', p.tip));
    host.append(card);
  }
}
