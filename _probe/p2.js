const https=require('https'),http=require('http');
function get(ip,port,path,host,ms=8000){
  return new Promise(res=>{
    const mod = port===443?https:http;
    const req=mod.request({host:ip,port,path,method:'GET',rejectUnauthorized:false,timeout:ms,
      headers:{Host:host||ip,'User-Agent':'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36','Accept':'text/html,*/*'}},
      r=>{let b='';r.setEncoding('utf8');r.on('data',d=>b+=d);
        r.on('end',()=>res({code:r.statusCode,len:b.length,ctype:r.headers['content-type']||'',srv:r.headers.server||'',loc:r.headers.location||'',body:b}));});
    req.on('timeout',()=>{req.destroy();res({err:'timeout'})});
    req.on('error',e=>res({err:e.code||e.message}));
    req.end();
  });
}
const T=[
 ['202.196.208.197',80,'/login/index.html',''],
 ['202.196.208.28',8080,'/',''],
 ['202.196.208.240',443,'/login',''],
 ['202.196.208.12',80,'/xxyxyManager',''],
];
(async()=>{
 for(const [ip,port,path,host] of T){
   const r=await get(ip,port,path,host);
   const m=r.body?(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(r.body)):null;
   console.log(`\n### ${ip}:${port}${path} -> ${r.err?('ERR '+r.err):(r.code+' len='+r.len+' srv='+r.srv+' loc='+r.loc)}`);
   if(m) console.log('title='+m[1].trim().slice(0,120));
   if(r.body) console.log('----', r.body.replace(/<script[\s\S]*?<\/script>/gi,'').replace(/<style[\s\S]*?<\/style>/gi,'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim().slice(0,600));
 }
})();
