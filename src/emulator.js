// Эмулятор Android (0.29.0, F84): в прогоне фоновые процессы запрещены (nohup … & отклоняет проверка разрешений),
// а эмулятор должен жить, пока на него ставят сборку. mcfly поднимает его сам — без оболочки, отдельной группой процессов,
// ждёт полной загрузки и отдаёт имя устройства: с ним adb и gradle не заденут подключённый телефон владельца.
// Эмулятор свой у каждого каталога работы (как стенд с 0.23.4): свой порт, свои файлы emulator-<метка каталога>.pid/.log.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http2 from 'node:http2';
import { spawn, spawnSync } from 'node:child_process';
import { ensureDir, openOwn, writeOwn, readOwn } from './util.js';
import { procInfo, readRec, ours, portOpen } from './stand.js';

/** Имя эмулятора (AVD): из него mcfly собирает команду сам, поэтому только безопасные знаки. */
export const AVD_NAME = /^[A-Za-z0-9._-]+$/;
const FIRST_PORT = 5554; const LAST_PORT = 5584; // консоль на чётном порту, adb — на следующем
// 0.29.5 (F88): канал управления эмулятором (gRPC) — на порту консоли + 3000, только с ключом, который эмулятор пишет себе в файл запуска
const GRPC_OFFSET = 3000; const KEYCODE_PASTE = '279';
const RESERVE_MS = 120_000; const CHECK_MS = 2000;
const key = (dir) => crypto.createHash('sha1').update(path.resolve(dir)).digest('hex').slice(0, 8);
const files = (logsDir, dir) => ({ pid: path.join(logsDir, `emulator-${key(dir)}.pid`), log: path.join(logsDir, `emulator-${key(dir)}.log`) });
const tools = (sdk) => ({ emulator: path.join(sdk, 'emulator', 'emulator'), adb: path.join(sdk, 'platform-tools', 'adb') });
const serialOf = (port) => `emulator-${port}`;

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
  for (let p = FIRST_PORT; p <= LAST_PORT; p += 2) if (!taken.has(p) && !(await portOpen(p)) && !(await portOpen(p + 1)) && !(await portOpen(p + GRPC_OFFSET))) { port = p; break; }
  if (!port) return { error: `нет свободного порта для эмулятора: ${FIRST_PORT}–${LAST_PORT + 1} заняты` };
  const serial = serialOf(port);
  writeOwn(f.pid, JSON.stringify({ pid: 0, port, dir, avd, reserved_at: t }));
  const out = openOwn(f.log);
  const grpc = port + GRPC_OFFSET;
  const args = ['-avd', avd, '-port', String(port), '-no-window', '-no-audio', '-no-snapshot', '-no-boot-anim', '-read-only', '-grpc', String(grpc), '-grpc-use-token'];
  const child = spawn(tools(sdk).emulator, args, { cwd: dir, detached: true, stdio: ['ignore', out, out], env });
  fs.closeSync(out);
  let exited = false; child.on('exit', () => { exited = true; }); child.on('error', () => { exited = true; });
  child.unref();
  writeOwn(f.pid, JSON.stringify({ pid: child.pid, started: procInfo(child.pid)?.started || '', port, grpc, dir, avd }));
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
  const tail = readOwn(log).trim().split('\n').slice(-5).join('\n');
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

/** Каталоги, где запущенный эмулятор оставляет файл pid_<номер>.ini с портами и ключом канала управления (grpc.token). */
export function runningDirs({ env = process.env, home = os.homedir() } = {}) {
  return [path.join(home, 'Library', 'Caches', 'TemporaryItems', 'avd', 'running'), env.XDG_RUNTIME_DIR && path.join(env.XDG_RUNTIME_DIR, 'avd', 'running'),
    path.join(home, '.android', 'avd', 'running')].filter(Boolean);
}
/** Ключ канала управления эмулятора с этими портами консоли и gRPC — из его файла запуска. */
export function grpcToken({ port, grpc, dirs }) {
  for (const d of dirs) {
    let names = []; try { names = fs.readdirSync(d).filter((n) => /^pid_\d+\.ini$/.test(n)); } catch {}
    for (const n of names) {
      const kv = {}; for (const line of readOwn(path.join(d, n)).split('\n')) { const m = /^([\w.]+)=(.*)$/.exec(line.trim()); if (m) kv[m[1]] = m[2]; }
      if (kv['port.serial'] === String(port) && kv['grpc.port'] === String(grpc) && kv['grpc.token']) return kv['grpc.token'];
    }
  }
  return '';
}
/** Один вызов gRPC без библиотек: HTTP/2 к 127.0.0.1, сообщение в рамке из 5 байт. Ответ — { status, message } из трейлеров. */
export function grpcCall({ port, method, body = Buffer.alloc(0), token, timeoutMs = 10_000 }) {
  return new Promise((resolve) => {
    const frame = Buffer.alloc(5 + body.length); frame.writeUInt32BE(body.length, 1); body.copy(frame, 5);
    const c = http2.connect(`http://127.0.0.1:${port}`); let done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); c.close(); resolve(r); };
    const timer = setTimeout(() => { c.destroy(); finish({ status: -1, message: `нет ответа за ${timeoutMs / 1000} с` }); }, timeoutMs);
    c.on('error', (e) => finish({ status: -1, message: e.message }));
    const r = c.request({ ':method': 'POST', ':path': `/android.emulation.control.EmulatorController/${method}`, 'content-type': 'application/grpc', te: 'trailers', authorization: `Bearer ${token}` });
    let head = null;
    r.on('response', (h) => { head = h; });
    r.on('trailers', (t) => finish({ status: Number(t['grpc-status']), message: decodeURIComponent(t['grpc-message'] || '') }));
    r.on('data', () => {});
    r.on('end', () => finish(head && head['grpc-status'] !== undefined ? { status: Number(head['grpc-status']), message: decodeURIComponent(head['grpc-message'] || '') } : { status: -1, message: 'ответ без статуса' }));
    r.on('error', (e) => finish({ status: -1, message: e.message }));
    r.end(frame);
  });
}
const varint = (n) => { const b = []; while (n > 127) { b.push((n & 127) | 128); n >>>= 7; } b.push(n); return Buffer.from(b); };
/** ClipData { string text = 1 } в protobuf. */
export const clipData = (text) => { const s = Buffer.from(text, 'utf8'); return Buffer.concat([Buffer.from([0x0a]), varint(s.length), s]); };

/**
 * 0.29.5 (F88): ввод любого текста (кириллица, ё, знаки) в поле, где стоит курсор. adb shell input text печатает только латиницу,
 * а клавиатуру-помощник ставить в эмулятор не нужно: текст кладётся в буфер обмена эмулятора по каналу управления
 * и вставляется клавишей «Вставить» — как при вставке пальцем, в позицию курсора.
 */
export async function emulatorType({ logsDir, dir, text, sdk, dirs = runningDirs() }) {
  const rec = readRec(files(logsDir, dir).pid);
  if (!mine(rec)) return { error: 'эмулятор этого каталога не запущен: сначала mcfly emulator start' };
  if (!rec.grpc) return { error: 'эмулятор запущен прежним mcfly, без канала ввода текста: mcfly emulator stop, затем mcfly emulator start' };
  if (!sdk) return { error: 'не найден Android SDK с platform-tools/adb' };
  const token = grpcToken({ port: rec.port, grpc: rec.grpc, dirs });
  if (!token) return { error: 'не найден ключ канала управления эмулятора (файл pid_*.ini в каталоге avd/running)' };
  const r = await grpcCall({ port: rec.grpc, method: 'setClipboard', body: clipData(text), token });
  if (r.status !== 0) return { error: `эмулятор не принял текст в буфер обмена: ${r.message || `код ${r.status}`}` };
  const serial = serialOf(rec.port);
  const k = spawnSync(tools(sdk).adb, ['-s', serial, 'shell', 'input', 'keyevent', KEYCODE_PASTE], { encoding: 'utf8', timeout: 15_000 });
  if (k.status !== 0) return { error: `текст в буфере обмена эмулятора, но клавиша «Вставить» не нажалась: ${String(k.stderr || '').trim() || `код ${k.status}`}` };
  return { serial, chars: [...text].length };
}
