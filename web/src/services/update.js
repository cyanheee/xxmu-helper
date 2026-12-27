function older(current,target){
  if(!current||!target) return false;
  const parts=s=>String(s).split('.').map(x=>parseInt(x,10)||0);
  const a=parts(current),b=parts(target);
  for(let i=0;i<Math.max(a.length,b.length);i++){
    const delta=(a[i]||0)-(b[i]||0);
    if(delta) return delta<0;
  }
  return false;
}
export function needUpgrade(cfg,curCode,curVer){
  const below=v=>v && ((curCode>0 && curCode<v.code)||older(curVer,v.version));
  if(below(cfg?.min)) return cfg.enforceVer===false?'soft':'force';
  return below(cfg?.latest)?'soft':'ok';
}
