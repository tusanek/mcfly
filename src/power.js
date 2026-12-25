import { spawnSync } from 'node:child_process';

// 0.11.3: launchd не будит спящий Mac. Если он засыпает от сети при погасшем экране, работает от аккумулятора
// или закрыт, ночные прогоны, опрос кнопок бота и «запусти» с телефона молча не срабатывают.

/** `pmset -g custom` → через сколько минут Mac засыпает от сети и от аккумулятора (0 — никогда, null — неизвестно). */
export function parsePmsetCustom(text) {
  const out = { acSleep: null, battSleep: null };
  let section = null;
  for (const line of String(text || '').split('\n')) {
    const head = line.match(/^(\S.*):\s*$/);
    if (head) { section = head[1] === 'AC Power' ? 'acSleep' : head[1] === 'Battery Power' ? 'battSleep' : null; continue; }
    const m = line.match(/^\s+sleep\s+(\d+)/); // «Sleep On Power Button» — другая настройка
    if (m && section) out[section] = Number(m[1]);
  }
  return out;
}

/** `pmset -g batt` → true, если сейчас питание от аккумулятора; null — не удалось понять. */
export function parseOnBattery(text) {
  const m = String(text || '').match(/Now drawing from '([^']+)'/);
  return m ? m[1] === 'Battery Power' : null;
}

/** `ioreg -r -k AppleClamshellState -d 1` → true, если крышка закрыта; null — крышки нет или не удалось понять. */
export function parseLidClosed(text) {
  const m = String(text || '').match(/"AppleClamshellState"\s*=\s*(Yes|No)/);
  return m ? m[1] === 'Yes' : null;
}

function runCmd(bin, args) {
  try { const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 20_000, maxBuffer: 256 * 1024 * 1024 }); return r.status === 0 ? r.stdout : null; } catch { return null; }
}

const SLEEP_LOG_RE = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d) (?:(Sleep)\s+Entering Sleep|(?:DarkWake|Wake)\s+(?:DarkWake|Wake) from)/;
/**
 * 0.29.15 (F97): `pmset -g log` → сколько миллисекунд Mac спал между from и to. Короткие пробуждения (DarkWake) сон прерывают:
 * считается только время от «Entering Sleep» до следующего пробуждения. Строки «Wake Requests» — не пробуждение.
 */
export function parseSleepLog(text, from, to) {
  let total = 0; let since = null;
  const add = (end) => { total += Math.max(0, Math.min(end, to) - Math.max(since, from)); };
  for (const line of String(text || '').split('\n')) {
    const m = line.match(SLEEP_LOG_RE);
    if (!m) continue;
    const at = Date.parse(`${m[1]}T${m[2]}${m[3]}:${m[4]}`);
    if (m[5]) since ??= at;
    else if (since != null) { add(at); since = null; }
  }
  return total; // сон без записи о пробуждении не считаем: журнал читает уже проснувшийся Mac
}

/** Сколько миллисекунд Mac спал между from и to (мс) по системному журналу; журнал не прочитан — 0. */
export function sleptBetween(from, to, { run = runCmd } = {}) { return parseSleepLog(run('pmset', ['-g', 'log']), from, to); }

/** Состояние питания Mac. Команда не сработала — соответствующее поле null. */
export function readPower({ run = runCmd } = {}) {
  return {
    ...parsePmsetCustom(run('pmset', ['-g', 'custom'])),
    onBattery: parseOnBattery(run('pmset', ['-g', 'batt'])),
    lidClosed: parseLidClosed(run('ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '1'])),
  };
}

/** 0.30.1 (F102): ноутбук на аккумуляторе с закрытой крышкой спит, `caffeinate` его не держит. Чего узнать не удалось — не помеха. */
export const willSleep = ({ onBattery, lidClosed }) => onBattery === true && lidClosed === true;

const SLEEP_GAP_MS = 3 * 60_000;
/**
 * 0.30.1 (F102): сторож сна на время прогона. tick() зовут раз в полминуты; разрыв между вызовами от трёх минут — Mac спал
 * (короче бывает от нагрузки). Набралось limitMs — причина остановки, если Mac не на зарядке с открытой крышкой: тогда он уже
 * не уснёт, и прогон продолжается. Питание читаем только после нового сна.
 */
export function sleepWatch({ limitMs = 30 * 60_000, clock = Date.now, readPower: power = readPower } = {}) {
  let last = clock(); let total = 0; let reason = null;
  return {
    tick() {
      const now = clock(); const gap = now - last; last = now;
      if (reason || gap < SLEEP_GAP_MS) return reason;
      total += gap;
      if (total < limitMs) return null;
      const { onBattery, lidClosed } = power();
      if (onBattery === false && lidClosed !== true) return null;
      reason = [`Mac спит: проспал ${Math.round(total / 60_000)} мин за прогон`, onBattery ? 'питание от аккумулятора' : '', lidClosed ? 'крышка закрыта' : ''].filter(Boolean).join(', ');
      return reason;
    },
  };
}

/** Проверки для `mcfly doctor`: [{ ok, label, hint }]. О том, чего узнать не удалось, молчим. */
export function powerChecks({ acSleep, battSleep, onBattery, lidClosed }) {
  const checks = [];
  const stops = 'ночные прогоны, кнопки бота и «запусти» с телефона молча не сработают';
  if (acSleep === 0) checks.push({ ok: true, label: 'Mac не засыпает от сети (pmset: sleep 0)', hint: '' });
  else if (acSleep > 0) checks.push({ ok: false, label: `Mac засыпает от сети через ${acSleep} мин без действий — ${stops}`, hint: 'выполните: sudo pmset -c sleep 0 (или включите в «Системные настройки → Аккумулятор → Параметры» запрет сна от сети при выключенном дисплее)' });
  if (onBattery) checks.push({ ok: false, label: `ноутбук сейчас работает от аккумулятора${battSleep > 0 ? ` и заснёт через ${battSleep} мин без действий` : ''} — ${stops}`, hint: 'подключите зарядку' });
  if (lidClosed) checks.push({ ok: false, label: `крышка ноутбука закрыта: без зарядки и внешнего экрана Mac спит — ${stops}`, hint: 'откройте крышку или держите подключёнными зарядку и внешний экран' });
  return checks;
}
