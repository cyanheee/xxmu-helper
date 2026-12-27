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
  const pure = ['OriginPolicy', 'Http', 'ReminderDiffEngine', 'LoginJudge', 'WidgetOps', 'WidgetClock', 'WidgetDue', 'PickupSmsParser'];
  run('javac', [...flags, '-d', dir, ...pure.map(n => `android/src/com/xxmu/helper/${n}.java`), ...files('tools/jvm-tests')]);
});
for (const group of ['origin', 'login', 'reminders', 'widget', 'sms', 'redirect', 'timeout', 'download', 'single', 'encoding']) {
  test(group, () => run('java', ['-ea', '-cp', dir, 'com.xxmu.helper.NativeTest', group, dir]));
}
