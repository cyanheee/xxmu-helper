// revoke 设置 rev 并解绑；unrevoke 只清 rev；ungrant 删除许可、设备和名单，保留独立停用状态。
async function handleAdmins(req, env) {
  const b = await req.json().catch(() => ({}));
  const ids = idList(b);
  const act = String(b.act || 'list');

  if (act === 'list') {
    const s = await adminSet(env);
    return json({ ok: true, ids: [...s] });
  }
  if (!ids.length) return bad('没有合法学号');

  for (const id of ids) {
    if (act === 'add') await env.AUTH.put('adm:' + id, '1');
    else if (act === 'del') await removeAdmin(env, id);
    else return bad('act 只能是 add / del / list');
  }
  await audit(env, 'admin_' + act, ids, '');
  const s = await adminSet(env);
  return json({ ok: true, ids: [...s] });
}

function idList(b) {
  const raw = Array.isArray(b && b.ids) ? b.ids.slice() : [];
  if (typeof (b && b.ids) === 'string') raw.push.apply(raw, b.ids.split(/[\s,，;；、]+/));
  return raw.map(s => String(s).trim()).filter(s => /^\d{6,20}$/.test(s));
}

async function handleGrant(req, env) {
  const b = await req.json().catch(() => ({}));
  const ids = idList(b);
  if (!ids.length) return bad('没有合法学号');
  const out = [];
  for (const id of ids) {
    await env.AUTH.put('lic:' + id, JSON.stringify({ at: now(), note: String(b.note || '') }));
    await env.AUTH.delete('rev:' + id);   // 开卡顺带解封
    out.push({ id: id, code: await codeFor(env.SECRET, id) });
  }

  await idxApply(env, ids.map(id => ({ id: id, note: String(b.note || '') })), []);
  await audit(env, 'grant', ids);
  return json({ ok: true, count: out.length, rows: out });
}

// revoke 写 rev 并解绑；unrevoke 仅删 rev；ungrant 删 lic、设备和名单，保留 rev。
async function handleRevoke(req, env) {
  const b = await req.json().catch(() => ({}));
  const ids = idList(b);
  if (!ids.length) return bad('没有合法学号');
  for (const id of ids) {
    await env.AUTH.put('rev:' + id, '1');
    await clearDevices(env, id);
  }
  await audit(env, 'revoke', ids);
  return json({ ok: true, count: ids.length });
}

async function handleUngrant(req, env) {
  const b = await req.json().catch(() => ({}));
  const ids = idList(b);
  if (!ids.length) return bad('没有合法学号');
  for (const id of ids) {
    await env.AUTH.delete('lic:' + id);
    await clearDevices(env, id);
  }

  await idxApply(env, [], ids);
  await audit(env, 'ungrant', ids);
  return json({ ok: true, count: ids.length });
}

async function handleUnrevoke(req, env) {
  const b = await req.json().catch(() => ({}));
  const ids = idList(b);
  if (!ids.length) return bad('没有合法学号');
  const out = [];
  for (const id of ids) {
    const wasRev = !!(await env.AUTH.get('rev:' + id));
    await env.AUTH.delete('rev:' + id);

    const hasLic = !!(await env.AUTH.get('lic:' + id));
    out.push({ id: id, wasRevoked: wasRev, granted: hasLic });
  }
  await audit(env, 'unrevoke', ids);
  return json({ ok: true, count: ids.length, rows: out });
}

async function handleUnbind(req, env) {
  const b = await req.json().catch(() => ({}));
  const ids = idList(b);
  if (!ids.length) return bad('没有合法学号');
  for (const id of ids) await clearDevices(env, id);
  await audit(env, 'unbind', ids);
  return json({ ok: true, count: ids.length });
}

async function handleDevices(req, env) {
  const b = await req.json().catch(() => ({}));
  const id = String((b && b.id) || '').trim();
  if (!/^\d{6,20}$/.test(id)) return bad('学号格式不对');
  const list = await getDevs(env, id);
  return json({
    ok: true, id: id, count: list.length,
    rows: list.map(d => ({ deviceKey: d.deviceKey, fp: d.deviceKey.slice(0,8), tag: d.tag || '', at: d.at, last: d.last })),
  });
}

async function handleState(req, env) {
  const b = await req.json().catch(() => ({}));
  const ids = idList(b);
  if (!ids.length) return bad('没有合法学号');

  const CAP = 10;
  const use = ids.slice(0, CAP);
  const rows = [];
  for (const id of use) {
    const lic = await env.AUTH.get('lic:' + id);
    const rev = await env.AUTH.get('rev:' + id);
    const devs = await getDevs(env, id);
    let last = null;
    try { last = JSON.parse(await env.AUTH.get('last:' + id) || 'null'); } catch (e) {}

    let licAt = 0;
    if (lic) { try { licAt = JSON.parse(lic).at || 0; } catch (e) { licAt = 0; } }
    rows.push({
      id: id,
      granted: !!lic,
      at: licAt,
      revoked: !!rev,
      devCount: devs.length,
      devices: devs.map(d => ({ deviceKey: d.deviceKey, fp: d.deviceKey.slice(0,8), tag: d.tag || '', at: d.at, last: d.last })),
      last: last && {at:last.at, code:last.code, ver:last.ver, tag:last.tag},
    });
  }
  return json({
    ok: true, rows: rows, maxDev: maxDev(await getCfg(env)),
    truncated: ids.length > use.length, total: ids.length,
  });
}

async function handleCodes(req, env) {
  const b = await req.json().catch(() => ({}));
  const ids = idList(b);
  if (!ids.length) return bad('没有合法学号');
  const rows = [];
  for (const id of ids) rows.push({ id: id, code: await codeFor(env.SECRET, id) });
  return json({ ok: true, count: rows.length, rows: rows });
}
