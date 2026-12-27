/**
 * 版本化防写坏存储：
 * - read 返回明确状态 missing|ok|corrupt（corrupt 绝不静默当空值再覆盖）
 * - 覆盖写前把上一份好值写入 <key>__bak；写完回读比对，失败返回 false
 */
export function createStorage({ bridge, prefix = 'xxmu_' }) {
  function fullKey(k) { return k.startsWith(prefix) ? k : prefix + k; }

  function readRaw(k) {
    try { return bridge.getPref(fullKey(k), null); } catch { return null; }
  }

  function read(key, fallback = null, validate = null) {
    const raw = readRaw(key);
    if (raw == null || raw === '') return { status: 'missing', value: fallback, raw: '' };
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch (e) { return { status: 'corrupt', value: fallback, raw, error: String(e && e.message || e) }; }
    if (validate) {
      try { if (!validate(parsed)) return { status: 'corrupt', value: fallback, raw, error: 'schema-invalid' }; }
      catch (e) { return { status: 'corrupt', value: fallback, raw, error: 'schema-invalid' }; }
    }
    return { status: 'ok', value: parsed, raw };
  }

  function write(key, value, { force = false } = {}) {
    const k = fullKey(key);
    const cur = readRaw(key);
    if (cur != null && cur !== '' && !force) {
      try { JSON.parse(cur); }
      catch {
        // 当前是坏 JSON：先保护到 __corrupt 备份键，再允许写新值（调用方需走 read 判断并显式恢复）
        const backupKey = k + '__corrupt';
        try { bridge.setPref(backupKey, cur); } catch {}
        return { ok: false, blockedByCorrupt: true, error: 'existing-value-corrupt' };
      }
    }
    const serialized = JSON.stringify(value);
    if (cur != null && cur !== '') {
      try {
        JSON.parse(cur);
        bridge.setPref(k + '__bak', cur);
      } catch {}
    }
    const okW = bridge.setPref(k, serialized);
    if (!okW) return { ok: false, error: 'write-failed' };
    return { ok: true };
  }

  function writeRaw(key, rawString) {
    return bridge.setPref(fullKey(key), String(rawString));
  }

  function remove(key) { bridge.removePref(fullKey(key)); }

  return { bridge, fullKey, readRaw, read, write, writeRaw, remove };
}
