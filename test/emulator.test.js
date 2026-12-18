// 0.29.0 (F84): эмулятор Android командой mcfly — фальшивый SDK вместо настоящего эмулятора
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { DEFAULT_CONFIG } from '../src/config.js';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const EMU = `#!/usr/bin/env node
const fs = require('fs'); const path = require('path'); const sdk = path.resolve(__dirname, '..');
const a = process.argv.slice(2); fs.appendFileSync(path.join(sdk, 'emulator.args'), a.join(' ') + '\\n');
if (a.includes('-list-avds')) { console.log('test_avd'); process.exit(0); }
if (process.env.FAKE_EMU_FAIL) { console.log('ERROR | AVD test_avd is already in use'); process.exit(1); }
fs.writeFileSync(path.join(sdk, 'emu-' + a[a.indexOf('-port') + 1] + '.pid'), String(process.pid));
console.log('emulator started'); setInterval(() => {}, 1000);
`;
const ADB = `#!/usr/bin/env node
const fs = require('fs'); const path = require('path'); const sdk = path.resolve(__dirname, '..');
const a = process.argv.slice(2); fs.appendFileSync(path.join(sdk, 'adb.args'), a.join(' ') + '\\n');
const port = (a[a.indexOf('-s') + 1] || '').replace('emulator-', '');
const alive = () => { try { process.kill(Number(fs.readFileSync(path.join(sdk, 'emu-' + port + '.pid'), 'utf8')), 0); return true; } catch { return false; } };
if (a.includes('getprop')) { if (!alive()) { console.error("adb: device 'emulator-" + port + "' not found"); process.exit(1); } console.log('1'); }
if (a.includes('emu') && a.includes('kill')) { try { process.kill(Number(fs.readFileSync(path.join(sdk, 'emu-' + port + '.pid'), 'utf8')), 'SIGTERM'); } catch {} }
`;
export function fakeSdk() {
  const sdk = tmp('mcfly-sdk-');
  for (const [d, f, body] of [['emulator', 'emulator', EMU], ['platform-tools', 'adb', ADB]]) {
    fs.mkdirSync(path.join(sdk, d)); fs.writeFileSync(path.join(sdk, d, f), body, { mode: 0o755 });
  }
  return sdk;
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitDead = async (pid) => { for (let i = 0; i < 40 && alive(pid); i += 1) await new Promise((r) => setTimeout(r, 100)); return !alive(pid); };
const cfgWith = (emulator) => ({ ...DEFAULT_CONFIG, emulator: { avd: 'test_avd', ready_seconds: 20, ...emulator } });
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50)));

test('findSdk: ANDROID_HOME, затем local.properties, затем ~/Library/Android/sdk; без emulator или adb — пропуск', async () => {
  const { findSdk } = await import('../src/emulator.js');
  const sdk = fakeSdk(); const main = tmp('mcfly-main-'); const home = tmp('mcfly-home-');
  assert.equal(findSdk({ env: { ANDROID_HOME: sdk }, mainDir: main, home }), sdk);
  const half = tmp('mcfly-half-'); fs.mkdirSync(path.join(half, 'emulator')); fs.writeFileSync(path.join(half, 'emulator', 'emulator'), '');
  fs.mkdirSync(path.join(main, 'android')); fs.writeFileSync(path.join(main, 'android', 'local.properties'), `# машина\nsdk.dir=${sdk}\n`);
  assert.equal(findSdk({ env: { ANDROID_HOME: half }, mainDir: main, home }), sdk, 'неполный SDK пропускается');
  fs.rmSync(path.join(main, 'android'), { recursive: true });
  assert.equal(findSdk({ env: {}, mainDir: main, home }), null);
  fs.mkdirSync(path.join(home, 'Library', 'Android'), { recursive: true }); fs.symlinkSync(sdk, path.join(home, 'Library', 'Android', 'sdk'));
  assert.equal(findSdk({ env: {}, mainDir: main, home }), path.join(home, 'Library', 'Android', 'sdk'));
});

test('emulatorStart без emulator.avd или без SDK — отказ «эмулятор не настроен»', async () => {
  const { emulatorStart } = await import('../src/emulator.js');
  const logsDir = tmp('mcfly-elogs-'); const dir = tmp('mcfly-edir-');
  assert.match((await emulatorStart({ cfg: DEFAULT_CONFIG, dir, mainDir: dir, logsDir, env: { ANDROID_HOME: fakeSdk() } })).error, /emulator\.avd/);
  assert.match((await emulatorStart({ cfg: cfgWith({ avd: 'bad name;rm' }), dir, mainDir: dir, logsDir, env: { ANDROID_HOME: fakeSdk() } })).error, /emulator\.avd/);
  assert.match((await emulatorStart({ cfg: cfgWith(), dir, mainDir: dir, logsDir, env: {}, home: tmp('mcfly-home-') })).error, /Android SDK/);
});

test('emulatorStart: запуск, имя устройства, повтор отдаёт тот же, stop гасит; adb только с -s emulator-', async () => {
  const { emulatorStart, emulatorStop } = await import('../src/emulator.js');
  const sdk = fakeSdk(); const logsDir = tmp('mcfly-elogs-'); const dir = tmp('mcfly-edir-'); const env = { ...process.env, ANDROID_HOME: sdk };
  const r = await emulatorStart({ cfg: cfgWith(), dir, mainDir: dir, logsDir, env, sleep });
  assert.ok(!r.error, r.error);
  assert.equal(r.port % 2, 0); assert.ok(r.port >= 5554 && r.port <= 5584); assert.equal(r.serial, `emulator-${r.port}`);
  assert.match(fs.readFileSync(path.join(sdk, 'emulator.args'), 'utf8'), new RegExp(`-avd test_avd -port ${r.port} -no-window -no-audio -no-snapshot -no-boot-anim -read-only`));
  const again = await emulatorStart({ cfg: cfgWith(), dir, mainDir: dir, logsDir, env, sleep });
  assert.equal(again.already, true); assert.equal(again.pid, r.pid); assert.equal(again.serial, r.serial);
  const s = emulatorStop({ logsDir, dir, sdk });
  assert.equal(s.stopped, true); assert.equal(s.serial, r.serial);
  assert.ok(await waitDead(r.pid), 'процесс эмулятора погашен');
  assert.equal(emulatorStop({ logsDir, dir, sdk }).stopped, false);
  for (const line of fs.readFileSync(path.join(sdk, 'adb.args'), 'utf8').trim().split('\n')) assert.match(line, /^-s emulator-\d+ /, 'подключённый телефон не задет');
});

test('два каталога — разные порты, stop одного не трогает другой; stopAll гасит все свои', async () => {
  const { emulatorStart, emulatorStop, emulatorStopAll, emulatorList } = await import('../src/emulator.js');
  const sdk = fakeSdk(); const logsDir = tmp('mcfly-elogs-'); const a = tmp('mcfly-ea-'); const b = tmp('mcfly-eb-'); const env = { ...process.env, ANDROID_HOME: sdk };
  const ra = await emulatorStart({ cfg: cfgWith(), dir: a, mainDir: a, logsDir, env, sleep });
  const rb = await emulatorStart({ cfg: cfgWith(), dir: b, mainDir: a, logsDir, env, sleep });
  assert.notEqual(ra.port, rb.port);
  assert.deepEqual(emulatorList({ logsDir }).map((x) => x.dir).sort(), [a, b].sort());
  const s = emulatorStop({ logsDir, dir: a, sdk });
  assert.ok(await waitDead(ra.pid)); assert.ok(alive(rb.pid), 'эмулятор другого каталога жив');
  assert.deepEqual(s.others.map((x) => x.serial), [rb.serial]);
  await emulatorStart({ cfg: cfgWith(), dir: a, mainDir: a, logsDir, env, sleep });
  assert.equal(emulatorStopAll({ logsDir, sdk }), 2);
  assert.ok(await waitDead(rb.pid));
});

test('эмулятор упал при загрузке — ошибка с журналом сразу, без ожидания ready_seconds', async () => {
  const { emulatorStart, emulatorList } = await import('../src/emulator.js');
  const logsDir = tmp('mcfly-elogs-'); const dir = tmp('mcfly-edir-');
  const t = Date.now();
  const r = await emulatorStart({ cfg: cfgWith({ ready_seconds: 60 }), dir, mainDir: dir, logsDir, env: { ...process.env, ANDROID_HOME: fakeSdk(), FAKE_EMU_FAIL: '1' } });
  assert.ok(Date.now() - t < 10000); assert.match(r.error, /already in use/);
  assert.deepEqual(emulatorList({ logsDir }), []);
});

test('запись с чужим временем запуска — stop и stopAll процесс не убивают', async () => {
  const { emulatorStart, emulatorStop, emulatorStopAll } = await import('../src/emulator.js');
  const sdk = fakeSdk(); const logsDir = tmp('mcfly-elogs-'); const dir = tmp('mcfly-edir-');
  const r = await emulatorStart({ cfg: cfgWith(), dir, mainDir: dir, logsDir, env: { ...process.env, ANDROID_HOME: sdk }, sleep });
  const f = fs.readdirSync(logsDir).find((n) => /^emulator-[0-9a-f]{8}\.pid$/.test(n));
  const rec = JSON.parse(fs.readFileSync(path.join(logsDir, f), 'utf8')); rec.started = 'Mon Jan  1 00:00:00 2001';
  fs.writeFileSync(path.join(logsDir, f), JSON.stringify(rec));
  assert.equal(emulatorStop({ logsDir, dir, sdk }).stopped, false);
  fs.writeFileSync(path.join(logsDir, f), JSON.stringify(rec));
  assert.equal(emulatorStopAll({ logsDir, sdk }), 0);
  assert.ok(alive(r.pid), 'чужой процесс не тронут');
  process.kill(-r.pid, 'SIGTERM');
});
