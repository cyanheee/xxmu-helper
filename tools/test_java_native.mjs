import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const dir = join(root, 'build', `jvm-test-${process.pid}`);
const jar = process.env.ANDROID_JAR || String.raw`D:\android-sdk\platforms\android-33\android.jar`;
const aapt = process.env.AAPT2 || resolve(jar, '../../../build-tools/33.0.2/aapt2.exe');
const flags = ['-encoding', 'UTF-8', '-source', '8', '-target', '8'];
const files = folder => readdirSync(resolve(root, folder), { recursive: true })
  .filter(f => f.endsWith('.java')).map(f => join(folder, f));

function run(bin, args) {
  const result = spawnSync(bin, args, { cwd: root, windowsHide: true, timeout: 60000, stdio: 'inherit' });
  if (result.error) throw result.error;
  console.log(`${bin} exit=${result.status}`);
  assert.equal(result.status, 0);
}

mkdirSync(join(root, 'build'), { recursive: true });
mkdirSync(dir);
after(() => rmSync(dir, { recursive: true, force: true }));

test('aapt2 生成 R.java，Android 全量编译', () => {
  const zip = join(dir, 'res.zip'), gen = join(dir, 'gen');
  mkdirSync(gen);
  run(aapt, ['compile', '--dir', 'android/res', '-o', zip]);
  run(aapt, ['link', '-o', join(dir, 'res.apk'), '-I', jar, '--manifest', 'android/AndroidManifest.xml',
    '--java', gen, '--min-sdk-version', '24', '--target-sdk-version', '33', zip]);
  run('javac', [...flags, '-Xlint:unchecked', '-bootclasspath', jar, '-classpath', 'android/libs/zxing-core-3.5.3.jar',
    '-d', join(dir, 'full'), ...files('android/src'), ...files(gen)]);
});

test('纯 Java 编译', () => {
  const pure = ['NativeEventQueue','SchedulePolicy','OriginPolicy', 'Http', 'ReminderDiffEngine', 'LoginJudge', 'WidgetOps', 'WidgetClock', 'WidgetDue', 'PickupSmsParser'];
  run('javac', [...flags, '-d', dir, ...pure.map(n => `android/src/com/xxmu/helper/${n}.java`), ...files('tools/jvm-tests')]);
});
test('共享改课案例、真实持久化和 Rule M',()=>{
  const path=join(dir,'ops.json');
  run(process.execPath,['--input-type=module','-e',`
    import {env,cal,course,assert} from './tests/shared-fixtures/domain-env.mjs';
    import {createLessonStore,applyOps} from './web/src/domain/lesson-cmd.js';
    import {writeFileSync} from 'node:fs';
    const cases=[];
    for(const name of ['假 2026-08-31','停 甲 | 第2周','调 甲 | 第2周 | 周一 | 1节 -> 第2周 | 周三 | 4节']){
      const context=env(), store=createLessonStore(context), inputCourses=[course];
      const p=store.preview(name,inputCourses,cal);
      assert.ok(store.commit(name,inputCourses,cal,p.previewToken).ok,p.error);
      const ops=context.prefs.get('xxmu_kb_ops');
      const r=applyOps(inputCourses,JSON.parse(ops).ops,cal);assert.ok(r.ok);
      cases.push({name,inputCourses,ops,expectedInstancesSummary:r.instances.map(x=>[x.name,x.week,x.day,x.periodStart+'-'+x.periodEnd].join(':'))});
    }
    const inputCourses=[{...course,courseId:'ref'}], stop={op:'stop',courseRef:'ref',weeks:[1]};
    const move={op:'move',id:'ref',from:{weeks:[2,1],periods:[2,1]},to:{weeks:[3],periods:[4]}};
    cases.push({inputCourses,ops:[move],expectedInstancesSummary:['甲:1:1:2-2','甲:2:1:1-2','甲:3:1:4-4']},
      {inputCourses,ops:[{...move,periods:[1],from:{weeks:[1],periods:[1]},to:{weeks:[2],periods:[1,2,3]}}],expectedInstancesSummary:['甲:1:1:2-2','甲:2:1:1-2']},
      {inputCourses,ops:[{type:'holiday',dates:['2026-08-31','2026-09-07']}],expectedInstancesSummary:[]});
    for(const bad of [{weeks:[99]},{day:-1},{periods:[1,15]},{weeks:['1-']},{op:'holiday',date:'2026-02-30'}])
      cases.push({inputCourses,ops:[stop,{...stop,...bad}],rejected:true,expectedInstancesSummary:['甲:1:1:1-2','甲:2:1:1-2']});
    writeFileSync(process.argv[1],JSON.stringify({calendar:cal,cases}));`,path]);
  run('java',['-ea','-cp',dir,'com.xxmu.helper.LessonTest',path]);
});
for (const group of ['events','schedule','large','origin', 'login', 'reminders', 'widget', 'sms', 'redirect', 'timeout', 'download', 'single', 'encoding']) {
  test(group, () => run('java', ['-ea', '-cp', dir, 'com.xxmu.helper.NativeTest', group, dir]));
}
