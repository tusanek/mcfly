// 0.29.0 (F84): эмулятор Android командой mcfly — фальшивый SDK вместо настоящего эмулятора
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
if (a.includes('getprop') && fs.existsSync(path.join(sdk, 'booting'))) { console.log(''); process.exit(0); }
if (a.includes('getprop')) { if (!alive()) { console.error("adb: device 'emulator-" + port + "' not found"); process.exit(1); } console.log('1'); }
if (a.includes('emu') && a.includes('kill')) { try { process.kill(Number(fs.readFileSync(path.join(sdk, 'emu-' + port + '.pid'), 'utf8')), 'SIGTERM'); } catch {} }
`;
// Фальшивый SDK — не во временной папке: SDK из /tmp mcfly не запускает (туда пишут агенты)
const SDK_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '.fake-sdk');
test.after(() => fs.rmSync(SDK_ROOT, { recursive: true, force: true }));
export function fakeSdk() {
  fs.mkdirSync(SDK_ROOT, { recursive: true }); fs.writeFileSync(path.join(SDK_ROOT, 'package.json'), '{"type":"commonjs"}'); const sdk = fs.mkdtempSync(path.join(SDK_ROOT, 'sdk-'));
  for (const [d, f, body] of [['emulator', 'emulator', EMU], ['platform-tools', 'adb', ADB]]) {
    fs.mkdirSync(path.join(sdk, d)); fs.writeFileSync(path.join(sdk, d, f), body, { mode: 0o755 });
  }
  return sdk;
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitDead = async (pid) => { for (let i = 0; i < 40 && alive(pid); i += 1) await new Promise((r) => setTimeout(r, 100)); return !alive(pid); };
const cfgWith = (emulator) => ({ ...DEFAULT_CONFIG, emulator: { avd: 'test_avd', ready_seconds: 20, ...emulator } });
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50)));

test('findSdk: ANDROID_HOME, ANDROID_SDK_ROOT, затем ~/Library/Android/sdk; неполный SDK — пропуск', async () => {
  const { findSdk } = await import('../src/emulator.js');
  const sdk = fakeSdk(); const sdk2 = fakeSdk(); const main = tmp('mcfly-main-'); const home = tmp('mcfly-home-');
  assert.equal(findSdk({ env: { ANDROID_HOME: sdk }, mainDir: main, home }), sdk);
  const half = fakeSdk(); fs.rmSync(path.join(half, 'platform-tools'), { recursive: true });
  assert.equal(findSdk({ env: { ANDROID_HOME: half, ANDROID_SDK_ROOT: sdk2 }, mainDir: main, home }), sdk2, 'неполный SDK пропускается');
  assert.equal(findSdk({ env: {}, mainDir: main, home }), null);
  fs.mkdirSync(path.join(home, 'Library', 'Android'), { recursive: true }); fs.symlinkSync(sdk, path.join(home, 'Library', 'Android', 'sdk'));
  assert.equal(findSdk({ env: {}, mainDir: main, home }), path.join(home, 'Library', 'Android', 'sdk'));
});

test('findSdk: SDK из local.properties проекта, внутри проекта или во временной папке — не запускаем (туда пишут агенты)', async () => {
  const { findSdk } = await import('../src/emulator.js');
  const main = tmp('mcfly-main-'); const home = tmp('mcfly-home-');
  const inside = path.join(main, 'sdk'); fs.cpSync(fakeSdk(), inside, { recursive: true });
  fs.mkdirSync(path.join(main, 'android')); fs.writeFileSync(path.join(main, 'android', 'local.properties'), `sdk.dir=${fakeSdk()}\n`);
  assert.equal(findSdk({ env: {}, mainDir: main, home }), null, 'local.properties не источник');
  assert.equal(findSdk({ env: { ANDROID_HOME: inside }, mainDir: main, home }), null, 'SDK внутри проекта');
  const inTmp = tmp('mcfly-tmp-sdk-'); fs.cpSync(fakeSdk(), inTmp, { recursive: true });
  assert.equal(findSdk({ env: { ANDROID_HOME: inTmp }, mainDir: main, home }), null, 'SDK во временной папке');
  fs.mkdirSync(path.join(home, 'Library', 'Android'), { recursive: true }); fs.symlinkSync(inTmp, path.join(home, 'Library', 'Android', 'sdk'));
  assert.equal(findSdk({ env: {}, mainDir: main, home }), null, 'ссылка во временную папку');
});

test('запись на процесс, который не эмулятор (или порт вне 5554–5584), — stop и stopAll его не трогают', async () => {
  const { emulatorStop, emulatorStopAll } = await import('../src/emulator.js');
  const { spawn } = await import('node:child_process'); const { procInfo } = await import('../src/stand.js');
  const logsDir = tmp('mcfly-elogs-'); const dir = tmp('mcfly-edir-');
  const victim = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); victim.unref();
  await new Promise((r) => setTimeout(r, 200));
  const crypto = await import('node:crypto'); const key = crypto.createHash('sha1').update(path.resolve(dir)).digest('hex').slice(0, 8);
  const write = (port) => fs.writeFileSync(path.join(logsDir, `emulator-${key}.pid`), JSON.stringify({ pid: victim.pid, started: procInfo(victim.pid).started, port, dir, avd: 'x' }));
  write(5554); assert.equal(emulatorStop({ logsDir, dir }).stopped, false);
  write(5554); assert.equal(emulatorStopAll({ logsDir }), 0);
  assert.ok(alive(victim.pid), 'чужой процесс жив');
  process.kill(-victim.pid, 'SIGTERM');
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

// Задача 2: настройка, команда, doctor, разрешения
test('config: умолчание emulator { avd: "", ready_seconds: 180 }; имя с пробелом или «;» и ready_seconds 0 — ошибки', async () => {
  const { parseConfig } = await import('../src/config.js');
  assert.deepEqual(DEFAULT_CONFIG.emulator, { avd: '', ready_seconds: 180 });
  assert.equal(parseConfig('project: x\nemulator:\n  avd: pixel_api37\n').emulator.avd, 'pixel_api37');
  assert.throws(() => parseConfig('project: x\nemulator:\n  avd: "bad name;rm"\n'), /emulator\.avd/);
  assert.throws(() => parseConfig('project: x\nemulator:\n  ready_seconds: 0\n'), /emulator\.ready_seconds/);
});

const quiet = async (argv, env) => {
  const { main } = await import('../src/cli.js');
  const o = console.log, e = console.error, saved = { ...process.env }; const out = []; const cwd = process.cwd();
  console.log = (...a) => out.push(a.join(' ')); console.error = (...a) => out.push(a.join(' ')); Object.assign(process.env, env);
  if (env.CWD) process.chdir(env.CWD);
  try { return { code: await main(argv), out: out.join('\n') }; } finally { process.chdir(cwd); console.log = o; console.error = e; for (const k of Object.keys(env)) if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; }
};

test('mcfly emulator start/stop из worktree: запись в mcfly/logs основного каталога, ответ с ANDROID_SERIAL; без emulator.avd — отказ', async () => {
  const { bareProject, gitRepo, git, tmpDir } = await import('./helpers.js');
  const { paths } = await import('../src/state.js');
  const dir = gitRepo(bareProject()); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'p');
  const wt = path.join(tmpDir('wt-'), 'agent-1'); git(dir, 'worktree', 'add', '-q', '-b', 'worktree-agent-1', wt);
  const sdk = fakeSdk(); const env = { ANDROID_HOME: sdk, MCFLY_PROJECT_DIR: '', CWD: wt };
  const no = await quiet(['emulator', 'start', '--project', wt], env);
  assert.equal(no.code, 1); assert.match(no.out, /эмулятор не настроен.*владелец/);
  fs.writeFileSync(path.join(dir, 'mcfly', 'config.yaml'), 'project: demo\nemulator:\n  avd: test_avd\n  ready_seconds: 20\n');
  const r = await quiet(['emulator', 'start', '--project', wt], env);
  assert.equal(r.code, 0, r.out); assert.match(r.out, /ANDROID_SERIAL=emulator-\d+/); assert.match(r.out, /mcfly emulator stop/);
  assert.ok(fs.readdirSync(paths(dir).logs).some((n) => /^emulator-[0-9a-f]{8}\.pid$/.test(n)), 'запись — в logs основного каталога');
  const s = await quiet(['emulator', 'stop', '--project', wt], env);
  assert.equal(s.code, 0, s.out); assert.match(s.out, /остановлен/);
  const other = gitRepo(bareProject());
  const bad = await quiet(['emulator', 'start', '--project', other], { ...env, MCFLY_PROJECT_DIR: dir });
  assert.equal(bad.code, 1); assert.match(bad.out, /другого репозитория/);
});

test('doctor: emulator.avd задан — нет SDK → ✗; AVD нет в -list-avds → ✗; есть → ✓', async () => {
  const { doctor } = await import('../src/doctor.js');
  const { bareProject } = await import('./helpers.js');
  const dir = bareProject(); const sdk = fakeSdk(); const home = tmp('mcfly-home-');
  const run = (avd, env) => { fs.writeFileSync(path.join(dir, 'mcfly', 'config.yaml'), `project: demo\nemulator:\n  avd: ${avd}\n`); return doctor({ projectDir: dir, log: () => {}, env, home }).filter((c) => /эмулятор/i.test(c.label)); };
  assert.ok(run('test_avd', {}).some((c) => !c.ok && /Android SDK/.test(c.label)));
  assert.ok(run('other_avd', { ANDROID_HOME: sdk }).some((c) => !c.ok && /other_avd/.test(c.label)));
  assert.ok(run('test_avd', { ANDROID_HOME: sdk }).every((c) => c.ok));
  fs.writeFileSync(path.join(dir, 'mcfly', 'config.yaml'), 'project: demo\n');
  assert.deepEqual(doctor({ projectDir: dir, log: () => {}, env: {}, home }).filter((c) => /эмулятор/i.test(c.label)), [], 'без настройки — не проверяем');
});

test('templates/settings.json разрешает mcfly emulator start/stop и с --project', () => {
  const allow = JSON.parse(fs.readFileSync(new URL('../templates/settings.json', import.meta.url), 'utf8')).permissions.allow;
  for (const r of ['Bash(mcfly emulator start)', 'Bash(mcfly emulator start --project *)', 'Bash(mcfly emulator stop)', 'Bash(mcfly emulator stop --project *)']) assert.ok(allow.includes(r), r);
});

test('ссылки на месте журнала и записи эмулятора в mcfly/logs не ведут mcfly к чужим файлам', async () => {
  const { emulatorStart, emulatorStop } = await import('../src/emulator.js');
  const crypto = await import('node:crypto');
  const sdk = fakeSdk(); const logsDir = tmp('mcfly-elogs-'); const dir = tmp('mcfly-edir-'); const outside = tmp('mcfly-victim-');
  const key = crypto.createHash('sha1').update(path.resolve(dir)).digest('hex').slice(0, 8);
  // журнал — символическая ссылка, запись — жёсткая (та же файловая система): обе ведут к чужому файлу
  fs.writeFileSync(path.join(outside, 'log'), 'keep'); fs.symlinkSync(path.join(outside, 'log'), path.join(logsDir, `emulator-${key}.log`));
  fs.writeFileSync(path.join(logsDir, 'victim'), 'keep'); fs.linkSync(path.join(logsDir, 'victim'), path.join(logsDir, `emulator-${key}.pid`));
  fs.copyFileSync(path.join(logsDir, 'victim'), path.join(outside, 'pid')); fs.rmSync(path.join(outside, 'pid')); fs.symlinkSync(path.join(logsDir, 'victim'), path.join(outside, 'pid'));
  const r = await emulatorStart({ cfg: cfgWith(), dir, mainDir: dir, logsDir, env: { ...process.env, ANDROID_HOME: sdk }, sleep });
  assert.ok(!r.error, r.error);
  for (const ext of ['log', 'pid']) assert.equal(fs.readFileSync(path.join(outside, ext), 'utf8'), 'keep', `чужой файл ${ext} не тронут`);
  emulatorStop({ logsDir, dir, sdk }); await waitDead(r.pid);
});

// Задача 3: контекст лида и правила ролей
test('контекст лида: при emulator.avd — строка про mcfly emulator start; без настройки — нет', async () => {
  const { buildContext } = await import('../src/context.js');
  const { paths } = await import('../src/state.js');
  const { parseConfig } = await import('../src/config.js');
  const { bareProject } = await import('./helpers.js');
  const dir = bareProject();
  assert.match(buildContext(paths(dir), parseConfig('project: demo\nemulator:\n  avd: test_avd\n')), /Эмулятор Android \(emulator\.avd: test_avd\): [^\n]*`mcfly emulator start`[^\n]*ANDROID_SERIAL/);
  assert.doesNotMatch(buildContext(paths(dir), parseConfig('project: demo\n')), /Эмулятор Android/);
});

test('роли devops, tester, developer, user, dweller и скилл процесса: эмулятор только через mcfly emulator start, ANDROID_SERIAL', () => {
  for (const f of ['agents/devops.md', 'agents/tester.md', 'agents/developer.md', 'agents/user.md', 'agents/dweller.md', 'skills/mcfly-process/SKILL.md']) {
    const t = fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.match(t, /`mcfly emulator start`/, f); assert.match(t, /ANDROID_SERIAL/, f); assert.match(t, /`mcfly emulator stop`/, f);
  }
});

// итоговая проверка: агент обрывает команду через 2 минуты — повторный start должен ждать загрузки, а не отвечать «готово» сразу
test('повторный start при ещё не загруженном эмуляторе ждёт загрузки; не дождался — ошибка и эмулятор погашен', async () => {
  const { emulatorStart, emulatorList } = await import('../src/emulator.js');
  const sdk = fakeSdk(); const logsDir = tmp('mcfly-elogs-'); const dir = tmp('mcfly-edir-'); const env = { ...process.env, ANDROID_HOME: sdk };
  const r = await emulatorStart({ cfg: cfgWith(), dir, mainDir: dir, logsDir, env, sleep });
  fs.writeFileSync(path.join(sdk, 'booting'), '');
  const again = await emulatorStart({ cfg: cfgWith({ ready_seconds: 4 }), dir, mainDir: dir, logsDir, env, sleep });
  assert.match(again.error || '', /не загрузился за 4 с/);
  assert.ok(await waitDead(r.pid)); assert.deepEqual(emulatorList({ logsDir }), []);
});

test('запись, чей процесс жив, но не узнан как эмулятор, остаётся: эмулятор не теряет хозяина', async () => {
  const { emulatorStop } = await import('../src/emulator.js');
  const { spawn } = await import('node:child_process'); const { procInfo } = await import('../src/stand.js');
  const crypto = await import('node:crypto');
  const logsDir = tmp('mcfly-elogs-'); const dir = tmp('mcfly-edir-');
  const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); p.unref();
  await new Promise((r) => setTimeout(r, 200));
  const f = path.join(logsDir, `emulator-${crypto.createHash('sha1').update(path.resolve(dir)).digest('hex').slice(0, 8)}.pid`);
  fs.writeFileSync(f, JSON.stringify({ pid: p.pid, started: procInfo(p.pid).started, port: 5554, dir, avd: 'x' }));
  assert.equal(emulatorStop({ logsDir, dir }).stopped, false);
  assert.ok(fs.existsSync(f), 'запись осталась'); process.kill(-p.pid, 'SIGTERM');
});

test('тексты для владельца не советуют sdk.dir в local.properties (его mcfly не читает)', () => {
  for (const f of ['src/emulator.js', 'src/doctor.js', 'templates/config.yaml']) assert.doesNotMatch(fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), /sdk\.dir/, f);
});

test('правила ролей: mcfly emulator start — с увеличенным сроком команды (агент обрывает команду через 2 минуты)', () => {
  for (const f of ['agents/devops.md', 'agents/tester.md', 'agents/developer.md', 'agents/user.md', 'agents/dweller.md', 'skills/mcfly-process/SKILL.md']) assert.match(fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), /mcfly emulator start[^\n]*timeout[^\n]*600000/, f);
});

// 0.29.5 (F88): русский текст на эмулятор — через буфер обмена эмулятора (канал управления gRPC) и клавишу «Вставить»
test('emulatorType: текст в буфер по каналу управления с ключом из файла запуска, затем «Вставить» через adb -s', async () => {
  const http2 = await import('node:http2');
  const { emulatorStart, emulatorStop, emulatorType } = await import('../src/emulator.js');
  const sdk = fakeSdk(); const logsDir = tmp('mcfly-elogs-'); const dir = tmp('mcfly-edir-'); const env = { ...process.env, ANDROID_HOME: sdk };
  assert.match((await emulatorType({ logsDir, dir, text: 'а', sdk, dirs: [] })).error, /не запущен/);
  const r = await emulatorStart({ cfg: cfgWith(), dir, mainDir: dir, logsDir, env, sleep });
  assert.ok(!r.error, r.error);
  const grpc = r.port + 3000;
  assert.match(fs.readFileSync(path.join(sdk, 'emulator.args'), 'utf8'), new RegExp(`-read-only -grpc ${grpc} -grpc-use-token`));
  const running = tmp('mcfly-running-');
  assert.match((await emulatorType({ logsDir, dir, text: 'а', sdk, dirs: [running] })).error, /ключ/);
  // файл запуска другого эмулятора (другой порт) ключ не даёт
  fs.writeFileSync(path.join(running, 'pid_1.ini'), `port.serial=${r.port + 2}\ngrpc.port=${grpc + 2}\ngrpc.token=other\n`);
  fs.writeFileSync(path.join(running, 'pid_2.ini'), `avd.name=test_avd\nport.serial=${r.port}\nport.adb=${r.port + 1}\ngrpc.token=secret-key\ngrpc.port=${grpc}\n`);
  const got = [];
  const server = http2.createServer(); server.on('stream', (s, h) => {
    const chunks = []; s.on('data', (d) => chunks.push(d));
    s.on('end', () => { got.push({ path: h[':path'], auth: h.authorization, body: Buffer.concat(chunks) }); s.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true }); s.on('wantTrailers', () => s.sendTrailers({ 'grpc-status': '0' })); s.end(Buffer.from([0, 0, 0, 0, 0])); });
  });
  await new Promise((res) => server.listen(grpc, '127.0.0.1', res));
  try {
    const text = 'Привет, ёлка! «Тест» ' + 'я'.repeat(80); // длиннее 127 байт — длина в protobuf из двух байт
    const t = await emulatorType({ logsDir, dir, text, sdk, dirs: [running] });
    assert.ok(!t.error, t.error); assert.equal(t.serial, r.serial); assert.equal(t.chars, [...text].length);
    assert.equal(got.length, 1); assert.equal(got[0].path, '/android.emulation.control.EmulatorController/setClipboard');
    assert.equal(got[0].auth, 'Bearer secret-key');
    const b = got[0].body; assert.equal(b[0], 0); assert.equal(b.readUInt32BE(1), b.length - 5);
    const msg = b.subarray(5); const len = (msg[1] & 127) | (msg[2] << 7);
    assert.equal(msg[0], 0x0a); assert.equal(msg.subarray(3).toString('utf8'), text); assert.equal(len, Buffer.byteLength(text));
    assert.match(fs.readFileSync(path.join(sdk, 'adb.args'), 'utf8'), new RegExp(`-s ${r.serial} shell input keyevent 279`));
  } finally { await new Promise((res) => server.close(res)); emulatorStop({ logsDir, dir, sdk }); }
});

test('emulatorType: эмулятор запущен до 0.29.5 (нет канала в записи) — просьба перезапустить; канал отказал — ошибка без «Вставить»', async () => {
  const { emulatorStart, emulatorStop, emulatorType } = await import('../src/emulator.js');
  const sdk = fakeSdk(); const logsDir = tmp('mcfly-elogs-'); const dir = tmp('mcfly-edir-'); const env = { ...process.env, ANDROID_HOME: sdk };
  const r = await emulatorStart({ cfg: cfgWith(), dir, mainDir: dir, logsDir, env, sleep });
  const f = path.join(logsDir, fs.readdirSync(logsDir).find((n) => /^emulator-[0-9a-f]{8}\.pid$/.test(n)));
  const rec = JSON.parse(fs.readFileSync(f, 'utf8'));
  try {
    const running = tmp('mcfly-running-');
    fs.writeFileSync(path.join(running, 'pid_9.ini'), `port.serial=${r.port}\ngrpc.port=${rec.grpc}\ngrpc.token=k\n`);
    // никто не слушает порт канала — ошибка, клавиша не нажата
    const t = await emulatorType({ logsDir, dir, text: 'ё', sdk, dirs: [running] });
    assert.match(t.error, /не принял текст/);
    assert.doesNotMatch(fs.readFileSync(path.join(sdk, 'adb.args'), 'utf8'), /keyevent/);
    delete rec.grpc; fs.writeFileSync(f, JSON.stringify(rec));
    assert.match((await emulatorType({ logsDir, dir, text: 'ё', sdk, dirs: [running] })).error, /emulator stop, затем mcfly emulator start/);
  } finally { rec.grpc = r.port + 3000; fs.writeFileSync(f, JSON.stringify(rec)); emulatorStop({ logsDir, dir, sdk }); }
});
