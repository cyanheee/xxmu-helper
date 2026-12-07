const https=require('https'),http=require('http');
function get(ip,port,path,host,ms=7000){
  return new Promise(res=>{
    const mod = port===443?https:http;
    const req=mod.request({host:ip,port,path,method:'GET',rejectUnauthorized:false,timeout:ms,
      headers:{Host:host,'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36','Accept':'text/html,*/*'}},
      r=>{let b='';r.setEncoding('utf8');r.on('data',d=>b+=d);
        r.on('end',()=>res({code:r.statusCode,len:b.length,srv:r.headers.server||'',loc:r.headers.location||'',body:b}));});
    req.on('timeout',()=>{req.destroy();res({err:'timeout'})});
    req.on('error',e=>res({err:e.code||e.message}));
    req.end();
  });
}
const hosts=['qgjw.hamu.edu.cn','qgjw.xxmu.edu.cn','jw.hamu.edu.cn','jwc.hamu.edu.cn'];
const ips=[['202.196.208.227',80],['202.196.208.14',80],['202.196.208.15',80],['202.196.208.16',80],['202.196.208.17',80],['202.196.208.146',80],['202.196.208.227',443],['202.196.208.14',443],['202.196.208.15',443],['202.196.208.16',443],['202.196.208.17',443]];
(async()=>{
 for(const [ip,port] of ips){
   for(const h of hosts){
     const r=await get(ip,port,'/cas/login.action',h);
     let t=''; if(r.body){const m=/<title[^>]*>([\s\S]*?)<\/title>/i.exec(r.body); t=m?m[1].trim():'';}
     console.log(`${ip}:${port} Host=${h} -> ${r.err?('ERR '+r.err):(r.code+' len='+r.len+' srv='+r.srv+' title='+JSON.stringify(t.slice(0,40))+(r.loc?' loc='+r.loc:''))}`);
   }
 }
})();
