import { BACKUP_SNAPSHOT_KEY } from '../../backup/manager.js';
import { localDateStr } from '../../core/util.js';
import { ui,now } from './ui.js';

export function restoreMessage(r) {
  if (r.rollbackFailed) return '自动回滚失败，部分数据可能已变动。请保留备份，暂停写入并联系帮助。';
  if (r.rolledBack) return '恢复中途写入失败，已自动回滚到恢复前状态';
  if (!r.ok) return r.errors?.join('；')||r.error||'恢复失败，请检查文件内容';
  return r.appliedCount?`已恢复 ${r.appliedCount} 项${r.undoAvailable?'，原数据已自动留存快照':''}`:'没有需要恢复的变动';
}
export function initBackupPanel(ctx) {
  const {node,box,row,btn,label,field,click,open,copy,save,page}=ui(ctx);
  const {backup,bridge}=ctx;
  const io={read:k=>bridge.getPref(k,null),write:(k,v)=>bridge.setPref(k,v),remove:k=>bridge.removePref(k)};
  function show() {
    const h=open('备份与恢复'),identity=field('包含学号','checkbox'),contact=field('包含手机号/房间号','checkbox');
    const output=box(),diff=box(),feedback=box();
    identity.onchange=contact.onchange=()=>output.replaceChildren();
    function build() {
      const r=backup.buildExport(io,{includeIdentity:identity.checked,includeContact:contact.checked});
      if (!r.ok) return output.replaceChildren(r.message||r.error||'无法导出，请检查本机存储');
      const name=`河医大助手备份-${localDateStr(new Date(now(ctx)))}.json`,c=r.counts;
      output.replaceChildren(node('b',`${name} · ${(r.byteLength/1024).toFixed(2)} KB`),
        `待办 ${c.todos} 条 · 专注 ${c.focusDays} 天 · 成绩 ${c.grades} 条 · 改课 ${c.kbOps} 条 · 水卡设备 ${c.water} 个 · 百科 ${c.wiki} 条`,
        ...r.redactedDetails.map(x=>node('small','省略：'+x.label)),...r.skipped.map(x=>node('small','跳过：'+x.why)),...r.notes,
        row(btn('保存到文件',()=>save(name,r.text),true),btn('复制到剪贴板',()=>copy(r.text))));
    }
    const raw=field('粘贴备份文本','textarea'),file=field('选择备份文件','file'),policy=field('合并方式','select');
    file.accept='.json,.txt,application/json,text/plain';
    for (const [value,title] of [['keep_local','保留本机同项（推荐）'],['overwrite','用备份覆盖同项']]) {
      const opt=node('option',title);opt.value=value;policy.append(opt);
    }
    let revision=0;
    raw.oninput=policy.onchange=()=>{revision++;diff.replaceChildren();};
    file.onchange=()=>{
      const f=file.files[0]; if (!f) return;
      raw.value='';raw.oninput();
      const reader=new ctx.doc.defaultView.FileReader(),token=revision;
      reader.onload=()=>{if (token===revision && h.isCurrent()) raw.value=reader.result;};
      reader.onerror=()=>{if (token===revision) diff.replaceChildren('文件读取失败，请重新选择或粘贴文本');};
      reader.readAsText(f);
    };
    function undoButton() {
      const undo=btn('撤销这次恢复',()=>{
        const r=backup.undoLastRestore(io);
        feedback.replaceChildren(r.ok?'已撤销恢复，原数据已还原':r.error);
        if (!r.ok) feedback.append(undo);
        diff.replaceChildren();
      },true);
      feedback.append(undo);
    }
    try { const snap=JSON.parse(io.read(BACKUP_SNAPSHOT_KEY)); if (snap?.values&&!snap.consumed) undoButton(); } catch { /* 无有效快照 */ }
    function review() {
      const text=raw.value,opts={mergePolicy:policy.value},r=backup.previewImport(text,io,opts),d=r.diff;
      diff.replaceChildren(node('b',r.summary),`新增 ${d.added} · 更新 ${d.updated} · 保持 ${d.unchanged} · 跳过 ${d.skippedCount} 项`,
        ...r.fields.map(x=>node('small',`${x.label}：新增 ${x.added}，更新 ${x.updated}，保留 ${x.unchanged}`)),
        ...r.errors,...r.warnings);
      if (r.ignoredKeys.length) diff.append('已忽略敏感或未知字段：'+r.ignoredKeys.join('、'));
      if (r.partial?.droppedItems) diff.append(`另有 ${r.partial.droppedItems} 条无效记录已跳过`);
      if (!r.ok||!r.fields.length) return;
      diff.append(btn('确认恢复',()=>{
        const result=backup.applyImport(text,io,opts);
        diff.replaceChildren();output.replaceChildren();
        const notice=node('strong',restoreMessage(result));
        if (!result.ok) notice.style.color='var(--red)';
        feedback.replaceChildren(notice);
        if (result.undoAvailable) undoButton();
      },true));
    }
    h.setBody(box(node('h3','导出备份'),label(identity),label(contact),node('small','默认省略学号、手机号和房间号。登录凭证不会导出，请妥善保管文件。'),
      btn('预览导出',build),output,node('h3','从备份恢复'),label(file),label(raw),label(policy),btn('预览恢复',review),diff,feedback));
  }
  return {...page(()=>click('rowExport',show)),open:show};
}
