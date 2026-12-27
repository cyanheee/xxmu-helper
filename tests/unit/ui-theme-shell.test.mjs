import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {build} from 'esbuild';
import {createThemeController} from '../../web/src/ui/theme/index.js';
import {homeworkSummary} from '../../web/src/ui/theme/skin-controller.js';
import {createEventBus, TOPICS} from '../../web/src/core/bus.js';

const read = path => fs.readFileSync(path,'utf8');
const old = read('web/index.html'), shell = read('web/src/shell.html');
test('静态节点按原顺序保留，只有一个外部入口', () => {
  const ids = html => [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids(old).length,336);
  assert.deepEqual(ids(shell),ids(old));
  assert.deepEqual(shell.match(/<script\b[^>]*>[\s\S]*?<\/script>/g),['<script src="bundle.js" defer></script>']);
  assert.deepEqual(shell.match(/<link\b[^>]*>/g),['<link rel="stylesheet" href="bundle.css">']);
  assert.match(shell,/script-src 'self' file:;/);
  assert.doesNotMatch(shell,/\son\w+=|六页/);
});

test('16 张样式表按原顺序打包，核对默认构建和带原文注释的体积', async t => {
  const files = [...old.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(m => m[1]);
  assert.equal(files.length,16);
  const imports = files.map(name => `@import "../../${name}";`).join('\n');
  assert.equal(read('web/src/styles/index.css').trim().replaceAll('\r',''),imports+'\n@import "./fixes.css";');
  const total = files.reduce((n,f) => n + fs.statSync('web/'+f).size,0);
  fs.mkdirSync('build',{recursive:true});
  const dir = fs.mkdtempSync('build/theme-css-');
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const outfile = dir+'/bundle.css';
  const opts = {bundle:true,outfile,entryPoints:['web/src/styles/index.css']};
  await build(opts);
  const css = read(outfile);
  for (const f of files) assert.ok(css.includes(`web/${f} */`),f);
  for (const s of ['.card','.nv-belt','.nv-dial','.eg-sprite','--n-ink','prefers-reduced-motion']) assert.ok(css.includes(s),s);
  const base = await build({bundle:true,write:false,stdin:{loader:'css',contents:imports,resolveDir:'web/src/styles'}});
  const bytes = Buffer.byteLength(css);
  assert.ok(Math.abs(bytes/base.outputFiles[0].contents.length-1)<.05);
  // 默认构建会丢弃普通注释。额外保留源注释，按同一口径与磁盘原件比较。
  await build({...opts,legalComments:'inline',plugins:[{name:'retain-comments',setup(b){
    b.onLoad({filter:/\.css$/},args => ({loader:'css',contents:read(args.path).replace(/\/\*(?!!)/g,'/*!')}));
  }}]});
  const annotated = fs.statSync(outfile).size;
  t.diagnostic(JSON.stringify({total,bytes,annotated}));
  assert.ok(annotated>350*1024 && Math.abs(annotated/total-1)<.05);
});

test('自动跟随、手动覆盖、原生同步、挂载幂等与注销', () => {
  const bus = createEventBus(), saved = {}, events = [], calls = [];
  let listener, color;
  const media = {matches:false,addEventListener(_,fn){listener=fn;},removeEventListener(_,fn){assert.equal(listener,fn);listener=null;}};
  const doc = {documentElement:{dataset:{}},getElementById:()=>null,querySelector:()=>({setAttribute:(_,c)=>color=c})};
  const storage = {readRaw:k=>saved[k],writeRaw:(k,v)=>saved[k]=v};
  const bridge = {call(k,v){if(k==='setAppTheme') calls.push(v);}};
  const theme = createThemeController({bus,doc,storage,bridge,win:{matchMedia:()=>media}});
  bus.on(TOPICS.THEME_CHANGED,e=>events.push(e.mode));
  theme.mount(); theme.mount(); media.matches=true; listener();
  assert.equal(color,'#241E1A');
  theme.setMode('light'); listener();
  assert.equal(saved.xxmu_theme,'light');
  assert.deepEqual(events,['auto','auto','light']);
  assert.deepEqual(calls,[false,true,false]);
  theme.dispose(); assert.equal(listener,null);
});

test('磁带按结构字段计数，忽略标题中的考试字样', () => {
  const items = [{title:'考试复习',type:'work',statusKind:'pending'}, {type:'exam',statusKind:'pending'}, {type:'exam',statusKind:'done'}];
  const s = homeworkSummary({hwStore:{getAggregated:()=>({items})}});
  assert.deepEqual([s.workCount,s.examCount],[1,1]);
});
