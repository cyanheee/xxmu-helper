const keys=['mytodo','grades','focus','gpa_target','gpa_remain'];
const scoped=(key,owner)=>`${key}:owner:${owner}`;

// 旧键只允许认领一次。保留原文供恢复，后续写入始终使用独立账号键。
export function personalStorage(storage,account,owner) {
  const current=()=>String((owner ?? account?.get().user ?? storage.readRaw('owner') ?? storage.readRaw('user')) || 'local');
  function lookup(key) {
    const id=current(), dest=scoped(key,id);
    if (storage.readRaw(dest)!=null || storage.readRaw(key)==null) return dest;
    const marker=storage.read('personal_owner_review',null);
    if (marker.status==='corrupt') return dest;
    const claim=key+'__owner';
    const bound=storage.readRaw(claim) || (marker.value ? marker.value.previousId : id);
    if (bound!==id) return dest;
    if (storage.read(key,null).status==='corrupt' && !key.startsWith('gpa_')) return key;
    if (!storage.readRaw(claim) && !storage.writeRaw(claim,id)) return dest;
    return key;
  }
  return {
    read:(key,...args)=>storage.read(lookup(key),...args),
    readRaw:key=>storage.readRaw(lookup(key)),
    write(key,value,...args) {
      const id=current();
      // 未登记的本机专注设置仍可供旧版设置页直接读取，禁止覆盖其他人的旧键。
      if (key==='focus' && id==='local' && (storage.readRaw(key)==null || lookup(key)===key)
          && storage.readRaw(scoped(key,id))==null && storage.writeRaw(key+'__owner',id)) {
        return storage.write(key,{...value,owner:id},...args);
      }
      return storage.write(scoped(key,id),value,...args);
    },
    writeRaw:(key,value)=>storage.writeRaw(key.endsWith('__corrupt') && lookup(key.slice(0,-9))===key.slice(0,-9)?key:scoped(key,current()),value),
  };
}

export function bindPersonalData(storage,id) {
  if (!storage?.readRaw || !id) return true;
  for (const key of keys) if (storage.readRaw(key)!=null && !storage.readRaw(key+'__owner') && !storage.writeRaw(key+'__owner',id)) return false;
  return true;
}

export function adoptPersonalData(storage,{previousId,nextId}) {
  if (!storage?.readRaw) return true;
  if (!previousId || !nextId) return false;
  const source=personalStorage(storage,null,previousId);
  const copies=keys.map(k=>[scoped(k,nextId),source.readRaw(k)]).filter(([,raw])=>raw!=null);
  if (copies.some(([k,v])=>storage.readRaw(k)!=null && storage.readRaw(k)!==v)) return false;
  return copies.every(([k,v])=>storage.writeRaw(k,v) && storage.readRaw(k)===v);
}
