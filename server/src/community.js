function imageKind(bytes) {
  if (!bytes || bytes.length < 12) return '';
  const b = bytes;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';

  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
  return '';
}

function imageSize(bytes, kind) {
  try {
    if (kind === 'png') {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return { w: dv.getUint32(16), h: dv.getUint32(20) };
    }
    if (kind === 'jpeg') {
      let i = 2;
      while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff) { i++; continue; }
        const m = bytes[i + 1];
        const len = (bytes[i + 2] << 8) | bytes[i + 3];

        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
          return { w: (bytes[i + 7] << 8) | bytes[i + 8], h: (bytes[i + 5] << 8) | bytes[i + 6] };
        }
        i += 2 + len;
      }
    }
  } catch (e) {}
  return { w: 0, h: 0 };
}

function shortKey(prefix) {
  const rnd = Math.random().toString(36).slice(2, 8);
  return prefix + Date.now().toString(36) + rnd;
}

function cleanText(s, max) {
  return String(s == null ? '' : s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
    .slice(0, max);
}

const PHOTO_MAX = 1600 * 1024;      // 单张 1.6 MB —— 手机直出压过的照片都在这个量级以下
const PHOTO_CAP = 600;              // 索引里最多存多少张（含待审），防止无上限膨胀
const PHOTO_IDX = 'ph:idx';

async function handlePhotos(req, env) {
  return await edgeCache(req, 120, async () => {
    const idx = await photoRows(env);
    const rows = idx
      .filter(x => x.st === 'a')
      .map(x => ({ k: x.k, cap: x.cap || '', w: x.w || 0, h: x.h || 0, at: x.at || 0, rot: x.rot || 0 }));
    rows.sort((a, b) => b.at - a.at);
    return json({ ok: true, count: rows.length, rows: rows });
  }, { ignoreQuery: true });
}

async function handlePhoto(req, url, env) {
  const k = String(url.searchParams.get('k') || '').trim();

  const valid = /^p[0-9a-z]{6,32}$/.test(k);
  const qk = valid ? ('?k=' + k) : '?k=!invalid';
  if (!valid) {
    return await edgeCache(req, 0, async () => bad('图片编号不对', 404),
      { queryKey: qk, negTtl: 60 });
  }

  return await edgeCache(req, 120, async () => {
    const idx = await photoRows(env);
    const hit = idx.filter(x => x.k === k)[0];
    if (!hit || hit.st !== 'a') return bad('没有这张图片', 404);

    const buf = await env.AUTH.get('ph:' + k, 'arrayBuffer');
    if (!buf) return bad('图片已丢失', 404);
    const kind = imageKind(new Uint8Array(buf, 0, Math.min(16, buf.byteLength)));
    const type = kind === 'png' ? 'image/png' : kind === 'webp' ? 'image/webp' : 'image/jpeg';
    return new Response(buf, {
      headers: {
        'content-type': type,
        'access-control-allow-origin': '*',
      },
    });
  }, { queryKey: qk, negTtl: 60, costLimit: 120 });
}

async function handlePhotoUpload(req, url, env) {

  const fp = String(req.headers.get('x-photo-fp') || url.searchParams.get('fp') || '').trim();
  if (!rlHit(rlKey(req, 'ph', fp), 3, 10 * 60 * 1000)) {
    return bad('上传太频繁了，10 分钟内最多传 3 张，等一会儿再试。', 429);
  }

  const big = tooBig(req, PHOTO_MAX);
  if (big) return bad('图片太大（' + (big / 1048576).toFixed(1) + ' MB），请先压缩到 1.5 MB 以内');

  const buf = await req.arrayBuffer().catch(() => null);
  if (!buf || buf.byteLength < 1024) return bad('图片太小或没读上来');
  if (buf.byteLength > PHOTO_MAX) {
    return bad('图片 ' + (buf.byteLength / 1048576).toFixed(1) + ' MB，超过 1.5 MB 上限');
  }

  const bytes = new Uint8Array(buf);
  const kind = imageKind(bytes);
  if (!kind) return bad('这不像图片文件（只收 JPEG / PNG / WebP）');

  const idx = await photoRows(env);
  const pending = idx.filter(x => x.st === 'p').length;
  if (pending >= 40) return bad('待审核的图片已经排了 40 张，等管理员看完再传吧。');
  if (idx.length >= PHOTO_CAP) return bad('图库满了，等管理员清理一些再传。');

  const id = String(req.headers.get('x-photo-id') || url.searchParams.get('id') || '').trim();
  const cap = cleanText(url.searchParams.get('cap') || '', 60);
  const k = shortKey('p');
  const size = imageSize(bytes, kind);

  // 顺序：实体 → 每图 metadata → 索引缓存；索引由 phmeta 可重建
  await env.AUTH.put('ph:' + k, buf, {metadata:{at:now()}});
  let row;
  try {
    row = await savePhotoMeta(env, {
      k: k, at: now(), id: /^\d{6,20}$/.test(id) ? id : '',
      cap: cap, w: size.w, h: size.h, st: 'p',
    });
    await updatePhotoIdx(env, rows => {
      if (rows.some(x => x.k === k)) return rows;
      return [...rows, row];
    });
  } catch (e) {
    // 写索引失败就撤掉刚写的 entity/meta，避免留下无主实体
    await env.AUTH.delete('phmeta:' + k).catch(()=>{});
    await env.AUTH.delete('ph:' + k).catch(()=>{});
    throw e;
  }
  const back = await photoRows(env);
  if (!back.some(x => x.k === k)) return bad('这张图传上去了但索引没写进去，请重试一次。');

  return json({
    ok: true, k: k, pending: true,
    msg: '已提交，管理员审核通过后会出现在校园图片里。',
  });
}

async function handleAdminPhotos(env) {
  const idx = await photoRows(env);
  const rows = idx.map(x => ({
    k: x.k, cap: x.cap || '', w: x.w || 0, h: x.h || 0,
    at: x.at || 0, st: x.st || 'p', id: x.id || '', rot: x.rot || 0,
  }));
  return json({ ok: true, count: rows.length, pending: rows.filter(r => r.st === 'p').length, rows: rows });
}

async function handleAdminPhotoAct(req, env) {
  const b = await readJson(req, 4096);
  if (!b) return bad('请求体不是合法 JSON');
  const act = String(b.act || '');
  if (['orphan','orphan_preview','orphan_confirm','orphan_restore'].includes(b.act)) return orphan(env,b);

  const k = String(b.k || '').trim();
  if (!/^p[0-9a-z]{6,32}$/.test(k)) return bad('图片编号不对');
  const idx = await photoRows(env);
  const i = idx.findIndex(x => x.k === k);
  if (i < 0) return bad('没有这张图片');

  const replacePhoto = async (row) => {
    const saved = await savePhotoMeta(env, row);
    await updatePhotoIdx(env, rows => {
      const map = new Map(rows.map(r => [r.k, r]));
      map.set(saved.k, saved);
      return [...map.values()];
    });
  };

  if (act === 'ok') {
    idx[i].st = 'a';
    await replacePhoto(idx[i]);
  } else if (act === 'no') {

    idx[i].st = 'x';
    await replacePhoto(idx[i]);
  } else if (act === 'del') {
    await updatePhotoIdx(env, rows => rows.filter(r => r.k !== k));
    await env.AUTH.delete('phmeta:' + k);
    await env.AUTH.delete('ph:' + k);
  } else if (act === 'cap') {
    idx[i].cap = cleanText(b.cap || '', 60);
    await replacePhoto(idx[i]);
  } else if (act === 'rot') {

    const r = Number(b.rot);
    idx[i].rot = (r === 90 || r === 180 || r === 270) ? r : 0;
    await replacePhoto(idx[i]);
  } else {
    return bad('act 只能是 ok / no / del / cap / rot');
  }
  await audit(env, 'photo_' + act, [], k);

  await purgeEdge(req, '/v1/photos');
  await purgeEdge(req, '/v1/photo?k=' + k);
  const pending = (await photoRows(env)).filter(x => x.st === 'p').length;
  return json({ ok: true, pending: pending });
}

async function handleAdminPhotoRaw(req, url, env) {
  const k = String(url.searchParams.get('k') || '').trim();
  if (!/^p[0-9a-z]{6,32}$/.test(k)) return bad('图片编号不对', 404);
  const buf = await env.AUTH.get('ph:' + k, 'arrayBuffer');
  if (!buf) return bad('图片已丢失', 404);
  const kind = imageKind(new Uint8Array(buf, 0, Math.min(16, buf.byteLength)));
  const type = kind === 'png' ? 'image/png' : kind === 'webp' ? 'image/webp' : 'image/jpeg';
  return new Response(buf, {
    headers: {
      'content-type': type,
      'cache-control': 'no-store',

    },
  });
}

const FB_MAX = 800;                 // 索引最多留多少条
const FB_IDX = 'fb:idx';
const FB_LEN = 500;                 // 正文上限

async function handleFeedbackPost(req, env, url) {
  const b = await readJson(req, 8192);
  if (!b) return bad('请求体不是合法 JSON');

  const fpk = String(b.fp || '').trim();
  if (!rlHit(rlKey(req, 'fb60', fpk), 1, 60 * 1000)) {
    return bad('刚发过一条，等一分钟再发。', 429);
  }
  if (!rlHit(rlKey(req, 'fbday', fpk), 5, 24 * 3600 * 1000)) {
    return bad('今天已经发了 5 条了，明天再来吧。', 429);
  }

  const text = cleanText(b.text, FB_LEN);
  if (text.length < 2) return bad('说点什么再发吧（至少 2 个字）');

  const id = String(b.id || '').trim();
  const kind = ['优化建议', 'bug', '内容纠错', '其它'].indexOf(String(b.kind || '')) >= 0
    ? String(b.kind) : '其它';
  const k = env.feedbackKey || shortKey('f');
  const rec = {
    id: /^\d{6,20}$/.test(id) ? id : '',
    kind: kind,
    text: text,
    contact: cleanText(b.contact || '', 40),
    fp: (await digest(fpk)).slice(0,12),
    at: now(),
    reply: '',
    replyAt: 0,
  };


  const idx = await getFbIdx(env);

  requireThat(idx.length<FB_MAX,409,'留言已满，请稍后再试');
  await saveFeedback(env,{k,at:rec.at,kind,read:0,hasReply:0},rec);

  return json({ ok: true, k: k, msg: '收到了。管理员看到会回复，回复后会显示在留言板上。' });
}

async function handleFeedbackList(req, env) {
  return await edgeCache(req, 60, async () => {
    const idx = await getFbIdx(env);

    const replied = idx.filter(x => x.hasReply).slice(0, 30);
    const rows = [];
    for (const it of replied) {
      const raw = await env.AUTH.get('fb:' + it.k);
      if (!raw) continue;
      let r = null;
      try { r = JSON.parse(raw); } catch (e) { continue; }
      rows.push({
        k: it.k, kind: r.kind || '', text: r.text || '',
        reply: r.reply || '', at: r.at || 0, replyAt: r.replyAt || 0,

        from: r.id ? '同学' : '匿名',
      });
    }
    return json({ ok: true, count: rows.length, rows: rows });
  }, { ignoreQuery: true });
}

async function handleAdminFeedback(env, url) {
  const idx = await getFbIdx(env);
  const PAGE = 40;
  const off = Math.max(0, parseInt((url && url.searchParams.get('offset')) || 0, 10) || 0);
  const slice = idx.slice(off, off + PAGE);
  const rows = [];
  for (const it of slice) {
    const raw = await env.AUTH.get('fb:' + it.k);
    if (!raw) { rows.push({ k: it.k, gone: true, at: it.at, kind: it.kind }); continue; }
    let r = null;
    try { r = JSON.parse(raw); } catch (e) { rows.push({ k: it.k, gone: true, at: it.at }); continue; }
    rows.push({
      k: it.k, id: r.id || '', kind: r.kind || '', text: r.text || '',
      contact: r.contact || '', at: r.at || 0, reply: r.reply || '',
      replyAt: r.replyAt || 0, read: it.read ? 1 : 0,
    });
  }
  return json({
    ok: true, count: rows.length, offset: off,
    unread: idx.filter(x => !x.read).length,
    total: idx.length,
    truncated: idx.length > off + rows.length,
    rows: rows,
  });
}

async function handleAdminFeedbackAct(req, env) {
  const b = await readJson(req, 8192);
  if (!b) return bad('请求体不是合法 JSON');
  const k = String(b.k || '').trim();
  if (!/^f[0-9a-z]{6,32}$/.test(k)) return bad('留言编号不对');
  const idx = await getFbIdx(env);
  const i = idx.findIndex(x => x.k === k);
  if (i < 0) return bad('没有这条留言');

  const act = String(b.act || (b.del ? 'del' : '')).trim();

  if (act === 'del') {
    idx.splice(i, 1);

    await env.AUTH.delete('fb:' + k);
    await audit(env, 'fb_del', [], k);

    await purgeEdge(req, '/v1/feedback');
    return json({ ok: true, deleted: true });
  }

  const reply = cleanText(b.reply || '', FB_LEN);
  if (reply) {
    const r=await get(env,'fb:'+k); requireThat(r,409);


    r.reply = reply;
    r.replyAt = now();

    idx[i].hasReply = 1;
    idx[i].read = 1;
    await saveFeedback(env,idx[i],r);
    await audit(env, 'fb_reply', [], k);
    await purgeEdge(req, '/v1/feedback');
    return json({ ok: true, replied: true });
  }

  if (act && act !== 'read') return bad('act 只能是 del / read / reply');

  idx[i].read = 1;
  await saveFeedback(env,idx[i],await get(env,'fb:'+k));
  return json({ ok: true });
}
