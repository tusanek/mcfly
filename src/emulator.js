// Эмулятор Android (0.29.0, F84): в прогоне фоновые процессы запрещены (nohup … & отклоняет проверка разрешений),
// а эмулятор должен жить, пока на него ставят сборку. mcfly поднимает его сам — без оболочки, отдельной группой процессов,
// ждёт полной загрузки и отдаёт имя устройства: с ним adb и gradle не заденут подключённый телефон владельца.
// Эмулятор свой у каждого каталога работы (как стенд с 0.23.4): свой порт, свои файлы emulator-<метка каталога>.pid/.log.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { ensureDir, readText } from './util.js';
import { procInfo, readRec, ours, portOpen } from './stand.js';

/** Имя эмулятора (AVD): из него mcfly собирает команду сам, поэтому только безопасные знаки. */
export const AVD_NAME = /^[A-Za-z0-9._-]+$/;
const FIRST_PORT = 5554; const LAST_PORT = 5584; // консоль на чётном порту, adb — на следующем
const RESERVE_MS = 120_000; const CHECK_MS = 2000;
const key = (dir) => crypto.createHash('sha1').update(path.resolve(dir)).digest('hex').slice(0, 8);
const files = (logsDir, dir) => ({ pid: path.join(logsDir, `emulator-${key(dir)}.pid`), log: path.join(logsDir, `emulator-${key(dir)}.log`) });
const tools = (sdk) => ({ emulator: path.join(sdk, 'emulator', 'emulator'), adb: path.join(sdk, 'platform-tools', 'adb') });
const serialOf = (port) => `emulator-${port}`;
/**
 * Новый файл в mcfly/logs: туда пишут агенты, и ссылка (символическая или жёсткая) на этом месте вела бы к чужому файлу.
 * Что лежит на месте — удаляем, файл создаём заново и только если места никто не занял (O_EXCL), по ссылке не переходим.
 */
function openOwn(file) {
  fs.rmSync(file, { force: true });
  const c = fs.constants;
  return fs.openSync(file, c.O_WRONLY | c.O_CREAT | c.O_EXCL | c.O_NOFOLLOW, 0o644);
}
const writeOwn = (file, data) => { const fd = openOwn(file); try { fs.writeSync(fd, data); } finally { fs.closeSync(fd); } };

const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
const within = (p, dir) => { const d = dir && real(dir); return !!d && (p === d || p.startsWith(d + path.sep)); };
/**
 * Android SDK, где есть и emulator, и adb: ANDROID_HOME, ANDROID_SDK_ROOT, ~/Library/Android/sdk.
 * Программу SDK mcfly запускает мимо проверки разрешений — поэтому не из мест, куда пишут агенты: не по пути из local.properties
 * проекта, не из каталога проекта (и его worktree) и не из временной папки (ссылки раскрываются).
 */
export function findSdk({ env = process.env, mainDir = '', home = os.homedir(), exists = fs.existsSync } = {}) {
  const unsafe = [mainDir, os.tmpdir(), '/tmp'];
  for (const d of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, path.join(home, 'Library', 'Android', 'sdk')]) {
    if (!d || !exists(tools(d).emulator) || !exists(tools(d).adb)) continue;
    const r = real(d);
    if (r && !unsafe.some((u) => within(r, u))) return d;
  }
  return null;
}

/** Запись — наш живой эмулятор: процесс тот же (группа и время запуска, как у стенда), порт из своего ряда и в командной строке —
 * эмулятор, запущенный mcfly с этим портом. Запись лежит в mcfly/logs, куда пишут агенты: без этой сверки поддельная запись
 * погасила бы любой процесс. */
const validPort = (port) => Number.isInteger(port) && port >= FIRST_PORT && port <= LAST_PORT && port % 2 === 0;
function mine(rec) {
  if (!validPort(rec?.port) || !ours(rec)) return false;
  const cmd = String(spawnSync('ps', ['-o', 'command=', '-p', String(rec.pid)], { encoding: 'utf8' }).stdout || '');
  // запускалка emulator может заменить себя виртуальной машиной qemu-system-… с теми же ключами
  return /(^|\/)(emulator|qemu-system-[\w-]+)\s/.test(cmd) && cmd.includes(' -avd ') && new RegExp(` -port ${rec.port}( |$)`).test(cmd.trim());
}

function allRecs(logsDir) {
  let names = [];
  try { names = fs.readdirSync(logsDir).filter((n) => /^emulator-[0-9a-f]{8}\.pid$/.test(n)); } catch {}
  return names.map((n) => ({ file: path.join(logsDir, n), rec: readRec(path.join(logsDir, n)) }));
}

/** Работающие эмуляторы mcfly: [{ dir, serial, pid }]. */
export function emulatorList({ logsDir }) {
  return allRecs(logsDir).filter(({ rec }) => mine(rec)).map(({ rec }) => ({ dir: rec.dir || '', serial: serialOf(rec.port), pid: rec.pid }));
}

export async function emulatorStart({ cfg, dir, mainDir, logsDir, env = process.env, home, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now }) {
  const avd = cfg.emulator?.avd || '';
  if (!avd || !AVD_NAME.test(avd)) return { error: `эмулятор не настроен: ${avd ? `имя «${avd}» в emulator.avd недопустимо (только буквы, цифры, «.», «_», «-»)` : 'нет emulator.avd в mcfly/config.yaml'} — настройку добавляет владелец` };
  const sdk = findSdk({ env, mainDir, ...(home ? { home } : {}) });
  if (!sdk) return { error: 'эмулятор не настроен: не найден Android SDK с emulator и platform-tools/adb (ANDROID_HOME, ANDROID_SDK_ROOT или ~/Library/Android/sdk) — ставит владелец' };
  ensureDir(logsDir); const f = files(logsDir, dir);
  const old = readRec(f.pid);
  // эмулятор этого каталога уже работает — не перезапускаем, но ждём загрузки: прошлый start мог оборваться по сроку команды агента
  if (mine(old)) return waitBoot({ cfg, sdk, env, sleep, logsDir, dir, log: f.log, port: old.port, pid: old.pid, already: true });
  const t = now();
  const taken = new Set(allRecs(logsDir).filter(({ file, rec }) => file !== f.pid && (mine(rec) || (!rec?.pid && Number(rec?.reserved_at) > t - RESERVE_MS))).map(({ rec }) => rec.port));
  let port = 0;
  for (let p = FIRST_PORT; p <= LAST_PORT; p += 2) if (!taken.has(p) && !(await portOpen(p)) && !(await portOpen(p + 1))) { port = p; break; }
  if (!port) return { error: `нет свободного порта для эмулятора: ${FIRST_PORT}–${LAST_PORT + 1} заняты` };
  const serial = serialOf(port);
  writeOwn(f.pid, JSON.stringify({ pid: 0, port, dir, avd, reserved_at: t }));
  const out = openOwn(f.log);
  const args = ['-avd', avd, '-port', String(port), '-no-window', '-no-audio', '-no-snapshot', '-no-boot-anim', '-read-only'];
  const child = spawn(tools(sdk).emulator, args, { cwd: dir, detached: true, stdio: ['ignore', out, out], env });
  fs.closeSync(out);
  let exited = false; child.on('exit', () => { exited = true; }); child.on('error', () => { exited = true; });
  child.unref();
  writeOwn(f.pid, JSON.stringify({ pid: child.pid, started: procInfo(child.pid)?.started || '', port, dir, avd }));
  return waitBoot({ cfg, sdk, env, sleep, logsDir, dir, log: f.log, port, pid: child.pid, exited: () => exited });
}

/** Ждёт sys.boot_completed не дольше emulator.ready_seconds; не дождался или эмулятор умер — гасит его и отвечает ошибкой с журналом. */
async function waitBoot({ cfg, sdk, env, sleep, logsDir, dir, log, port, pid, already = false, exited = () => false }) {
  const serial = serialOf(port); const wait = cfg.emulator.ready_seconds;
  const dead = () => exited() || !procInfo(pid);
  for (let i = 0; i < Math.ceil((wait * 1000) / CHECK_MS); i += 1) {
    if (dead()) break;
    const r = spawnSync(tools(sdk).adb, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], { env, encoding: 'utf8', timeout: 10_000 });
    if (String(r.stdout || '').trim() === '1') return { serial, port, pid, log, ...(already ? { already } : {}) };
    await sleep(CHECK_MS);
  }
  const died = dead();
  emulatorStop({ logsDir, dir, sdk });
  const tail = readText(log).trim().split('\n').slice(-5).join('\n');
  return { error: `${died ? 'эмулятор завершился, не загрузившись' : `эмулятор не загрузился за ${wait} с`}${tail ? `; журнал:\n${tail}` : ''}` };
}

function stopRec(file, rec, sdk) {
  // запись живого, но не узнанного процесса оставляем: удалив её, mcfly потерял бы эмулятор, который потом никто не погасит
  if (!mine(rec)) { if (!ours(rec)) fs.rmSync(file, { force: true }); return false; }
  fs.rmSync(file, { force: true });
  if (sdk) spawnSync(tools(sdk).adb, ['-s', serialOf(rec.port), 'emu', 'kill'], { encoding: 'utf8', timeout: 10_000 });
  try { process.kill(-rec.pid, 'SIGTERM'); } catch {}
  return true;
}

/** Гасит эмулятор своего каталога. stopped — был ли он запущен; others — эмуляторы других каталогов, их не трогаем. */
export function emulatorStop({ logsDir, dir, sdk = null }) {
  const f = files(logsDir, dir); const rec = readRec(f.pid);
  const stopped = stopRec(f.pid, rec, sdk);
  const others = emulatorList({ logsDir }).filter((e) => e.dir !== dir).map(({ dir: d, serial }) => ({ dir: d, serial }));
  return stopped ? { stopped: true, serial: serialOf(rec.port), others } : { stopped: false, others };
}

/** После прогона: гасит все эмуляторы mcfly. Возвращает число остановленных. */
export function emulatorStopAll({ logsDir, sdk = null }) {
  let n = 0;
  for (const { file, rec } of allRecs(logsDir)) if (stopRec(file, rec, sdk)) n += 1;
  return n;
}
