import {ERR,err} from '../core/result.js';

export function createWiki({storage,api,Photos=api,Feedback=api,bus,clock={nowMs:Date.now}}) {
  let visible=false;
  function channel(name,api) {
    const key='wiki_'+name;
    let rows=storage.read(key,[],Array.isArray).value, timer, flight, failures=0, next=0, error='';
    const state=()=>({rows,error,next,loading:!!flight,canRetry:!!error});
    function schedule(){
      clearTimeout(timer);
      if(visible && failures) timer=setTimeout(()=>load(),Math.max(0,next-clock.nowMs()));
    }
    function load(force=false){
      if(flight) return flight;
      if(!force && clock.nowMs()<next){schedule();return Promise.resolve(state());}
      clearTimeout(timer);
      const loader=api?.list??api?.[name==='photos'?'getPhotos':'getFeedbackList'];
      if(typeof loader!=='function'){error='暂未连接此内容服务';return Promise.resolve(state());}
      flight=Promise.resolve().then(()=>loader.call(api)).then(r=>{
        const data=r.rows??r.list;
        if(!r.ok||!Array.isArray(data)) throw Error();
        rows=data; failures=0; error=''; next=clock.nowMs()+60000;
        storage.write(key,rows);
      }).catch(()=>{
        error='暂时没能更新，可以点这里重试。';
        next=clock.nowMs()+[30000,120000,600000][Math.min(2,failures++)];
      }).then(()=>{
        flight=null; schedule(); bus?.emit('wiki:changed',name); return state();
      });
      return flight;
    }
    return {state,load,schedule};
  }
  const photos=channel('photos',Photos), feedback=channel('feedback',Feedback);
  const init=()=>Promise.all([photos.load(),feedback.load()]);
  const mine=()=>storage.read('wiki_mine',[],Array.isArray);
  return {init,photos,feedback,mine,onPageEnter(){visible=true;return init();},
    onPageLeave(){visible=false;photos.schedule();feedback.schedule();},
    saveMine:rows=>mine().status==='corrupt'||!Array.isArray(rows)?err(ERR.CORRUPT,'本机补充记录需要修复'):storage.write('wiki_mine',rows)};
}
