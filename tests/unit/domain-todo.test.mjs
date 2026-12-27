import {assert,test,env} from '../shared-fixtures/domain-env.mjs';
import {safeDue,createTodoStore} from '../../web/src/domain/todo.js';
test('闰年严格回验',()=>{
  assert.equal(safeDue('2024-02-29'),'2024-02-29');
  assert.equal(safeDue('2026-02-29'),'');
  assert.equal(safeDue('2026-2-1'),'');
});
test('迁移同内容旧条目只写一次且可切换',()=>{
  const e=env(),s=createTodoStore(e);
  e.storage.write('mytodo',[{text:'甲'},{text:'甲'}]);
  const [a,b]=s.list().todos;
  assert.notEqual(a.id,b.id);
  const count=e.writes.length;
  assert.equal(createTodoStore(e).list().todos[0].id,a.id);
  assert.equal(e.writes.length,count);
  assert.ok(s.toggle(b.id).todos[1].done);
});
for(const method of ['add','update','toggle','remove','clearDone']) test(`${method} 坏串保护`,()=>{
  const e=env(),s=createTodoStore(e); e.storage.writeRaw('mytodo','{');
  const result=s[method]('甲');
  assert.equal(result.ok,false);
  assert.ok(result.blockedByCorrupt && result.rawAvailable);
  assert.equal(e.writes.length,1);
  assert.equal(s.list().raw,'{');
});
test('错形恢复需确认并备份',()=>{
  const e=env(),s=createTodoStore(e); e.storage.writeRaw('mytodo','{}');
  assert.equal(s.recoverCorrupt().ok,false);
  assert.ok(s.recoverCorrupt(true).ok);
  assert.deepEqual(s.list().todos,[]);
  assert.equal(e.storage.readRaw('mytodo__corrupt'),'{}');
});
test('事件随落盘发出与取消',()=>{
  const s=createTodoStore(env()), seen=[];
  const off=s.subscribe(x=>seen.push(x));
  const id=s.add('甲').todos[0].id;
  s.update(id,{text:'乙'}); s.toggle(id); s.clearDone(); off(); s.add('丙');
  assert.deepEqual(seen.map(x=>x.revision),[1,2,3,4]);
  assert.equal(seen[1].todos[0].text,'乙');
  assert.deepEqual(seen[3].todos,[]);
});
test('写失败不发事件',()=>{
  const e=env(),s=createTodoStore(e); let count=0;
  s.subscribe(()=>count++); e.host.setPref=()=>{};
  assert.equal(s.add('甲').ok,false);
  assert.equal(count,0);
});
