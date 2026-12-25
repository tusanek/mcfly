import fs from 'node:fs';
import path from 'node:path';

export function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); return p; }
export function exists(p) { try { fs.accessSync(p); return true; } catch { return false; } }
export function readText(p, fallback = '') { try { return fs.readFileSync(p, 'utf8'); } catch { return fallback; } }
export function writeText(p, s) { ensureDir(path.dirname(p)); fs.writeFileSync(p, s); }
export function appendText(p, s) { ensureDir(path.dirname(p)); fs.appendFileSync(p, s); }
/**
 * Новый файл там, куда пишут агенты (mcfly/logs): ссылка (символическая или жёсткая) на этом месте вела бы к чужому файлу.
 * Что лежит на месте — удаляем, файл создаём заново и только если места никто не занял (O_EXCL), по ссылке не переходим.
 * 0.29.0 — у эмулятора, с 0.29.1 общий: и у стенда.
 */
export function openOwn(file) {
  fs.rmSync(file, { force: true });
  const c = fs.constants;
  return fs.openSync(file, c.O_WRONLY | c.O_CREAT | c.O_EXCL | c.O_NOFOLLOW, 0o644);
}
export function writeOwn(file, data) { const fd = openOwn(file); try { fs.writeSync(fd, data); } finally { fs.closeSync(fd); } }
/** Текст своего файла оттуда же: не по ссылке и не файл со вторым именем (жёсткая ссылка на чужой) — иначе ''. O_NONBLOCK: канал (FIFO) на этом месте не подвешивает чтение. Хвост журнала уходит агенту в ответе. */
export function readOwn(file) {
  let fd; try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return ''; }
  try { const st = fs.fstatSync(fd); return st.isFile() && st.nlink === 1 ? fs.readFileSync(fd, 'utf8') : ''; } catch { return ''; } finally { fs.closeSync(fd); }
}
export function readJson(p, fallback = null) {
  const t = readText(p, '');
  if (!t.trim()) return fallback;
  try { return JSON.parse(t); } catch { return fallback; }
}
export function writeJson(p, obj) { writeText(p, JSON.stringify(obj, null, 2) + '\n'); }
/** Текст команды без эмодзи кнопки в начале, «@имя_бота» после /команды, регистра, «ё» и знаков в конце: «📍 Статус?» → «статус». */
export const commandText = (text) => String(text || '').trim().replace(/^[^\p{L}\p{N}/]+/u, '').replace(/^(\/\w+)@\w+/, '$1')
  .toLowerCase().replace(/ё/g, 'е').replace(/[\s?!.]+$/u, '').replace(/\s+/g, ' ');
export function pad2(n) { return String(n).padStart(2, '0'); }
export function fmtLocal(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }
/** «01.02.2027» — дата без времени. */
export function fmtDay(d) { return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`; }
export function fmtShort(d) { return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }
export function runId(d) { return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`; }
export function fmtDuration(ms) { const m = Math.round(ms / 60000); return m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч ${pad2(m % 60)} мин`; }
export function truncate(s, n) { return s.length <= n ? s : s.slice(0, n - 1) + '…'; }
/** Дата ГГГГ-ММ-ДД → полночь этого дня; null — даты нет или она кривая. */
export function dayOf(s) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null; }
export function localDateKey(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
/**
 * Короткая блокировка файла lock на время fn (чтение-изменение-запись файла состояния несколькими процессами).
 * Блокировка старше 5 с считается брошенной (держатель упал посреди записи) и снимается; ждёт до ~2 с, потом бросает.
 */
export function withFileLock(lock, fn) {
  ensureDir(path.dirname(lock));
  for (let i = 0; ; i++) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 5_000) { fs.unlinkSync(lock); continue; } } catch { continue; }
      if (i > 400) throw new Error(`${path.basename(lock)} занят`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lock); } catch {} }
}
