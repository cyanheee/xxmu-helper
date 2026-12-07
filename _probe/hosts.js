const https=require('https'),http=require('http');
const targets=[
 ['202.196.208.12',80],['202.196.208.146',80],['202.196.208.146',443],['202.196.208.146',8080],
 ['202.196.208.197',80],['202.196.208.197',443],['202.196.208.226',80],['202.196.208.226',8080],
 ['202.196.208.227',80],['202.196.208.227',443],['202.196.208.240',80],['202.196.208.240',443],
 ['202.196.208.243',443],['202.196.208.28',8080]
];
function get(ip,port,path,host,ms=6000){
  return new Promise(res=>{
    const mod = port===443?https:http;
    const req=mod.request({host:ip,port,path,method:'GET',rejectUnauthorized:false,timeout:ms,
      headers:{Host:host||ip,'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36','Accept':'text/html,*/*'}},
      r=>{let b='';r.setEncoding('utf8');r.on('data',d=>b+=d);
        r.on('end',()=>res({code:r.statusCode,len:b.length,ctype:r.headers['content-type']||'',srv:r.headers.server||'',loc:r.headers.location||'',body:b.slice(0,300)}));});
    req.on('timeout',()=>{req.destroy();res({err:'timeout'})});
    req.on('error',e=>res({err:e.code||e.message}));
    req.end();
  });
}
(async()=>{
 for(const [ip,port] of targets){
   const r=await get(ip,port,'/','');
   let t='';
   if(r.body){const m=/<title[^>]*>([\s\S]*?)<\/title>/i.exec(r.body); t=m?m[1].trim():'';}
   console.log(`${ip}:${port} -> ${r.err?('ERR '+r.err):(r.code+' len='+r.len+' srv='+r.srv+' title='+JSON.stringify(t)+(r.loc?(' loc='+r.loc):''))}`);
 }
})();
