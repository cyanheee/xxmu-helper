const net=require('net'),tls=require('tls');
const PORTS=[80,443,8080];
function conn(host,port,ms){return new Promise(res=>{
  const s=net.connect({host,port});let done=false;
  const fin=(v)=>{if(done)return;done=true;try{s.destroy()}catch(e){};res(v)};
  s.setTimeout(ms);s.on('connect',()=>fin(true));s.on('timeout',()=>fin(false));s.on('error',()=>fin(false));
});}
(async()=>{
  const hits=[];
  const hosts=[];for(let i=1;i<=254;i++)hosts.push('202.196.208.'+i);
  const q=[];
  for(const h of hosts)for(const p of PORTS)q.push([h,p]);
  const CONC=80;let idx=0;
  async function worker(){while(idx<q.length){const [h,p]=q[idx++];if(await conn(h,p,700))hits.push(h+':'+p);}}
  await Promise.all(Array.from({length:CONC},worker));
  console.log('OPEN='+hits.length);
  console.log(hits.sort().join('\n'));
})();
