import { createTelegram, extractMessages } from './telegram.js';
import { applyMessages, parseMessage } from './answers.js';
import { sendView, ensureBotMenu, sendSamples } from './overview.js';
import { applyCard, showCard, openCards, cardKeyOf } from './cards.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { loadState, saveState } from './state.js';
import { currentRun } from './runner.js';
import { MCFLY_ROOT } from './prompt.js';
import { ensureDir, readJson, pad2, truncate } from './util.js';
import { listChanges, approvedWithWork, pendingApprovals } from './approvals.js';
import { mergedOpen } from './git.js';
import { summaryKeyboard, summaryRetryDue } from './summary.js';
import { enqueueNotice, flushNotices } from './notices.js';
import { autoApproveAndStart, runQuotaWarning } from './chain.js';
import { ACTION_TYPES, handleActionMessage, spawnAction, ownerId } from './actions.js';
import { ideasBrief } from './ideas.js';
import { MAX_RUN_CHANGES } from './config.js';
import { deliverDueReminders, remindersView } from './reminders.js';

/** Дневной прогон отдельным процессом: опрос ответов не ждёт его конца. */
/** 0.18.3: досылка утренней сводки отдельным процессом — сборка ролика не держит опрос бота. */
export function spawnSummary(projectDir) {
  spawn(process.execPath, [path.join(MCFLY_ROOT, 'bin', 'mcfly'), 'summary', '--send', '--retry', '--project', projectDir], { cwd: projectDir, detached: true, stdio: 'ignore' }).unref();
}

export function spawnDayRun(projectDir, { chained = false, changes = null } = {}) {
  const env = { ...process.env }; if (chained) env.MCFLY_CHAINED = '1'; else delete env.MCFLY_CHAINED;
  spawn(process.execPath, [path.join(MCFLY_ROOT, 'bin', 'mcfly'), 'run', '--mode', 'day', '--project', projectDir, ...(changes ? ['--changes', String(changes)] : [])], { cwd: projectDir, detached: true, stdio: 'ignore', env }).unref();
}

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Блокировка опроса Telegram (mcfly/logs/.pull.lock — logs/ в .gitignore любого проекта mcfly, агенты не закоммитят её через git add -A).
 * Держится на getUpdates → применение → сохранение offset: два чтения одного offset дали бы двойное применение.
 * Берут её задание answers (цикл) и прогон в начале. Брошенная: процесса нет или ей больше PULL_LOCK_STALE_MS
 * (держатель за это время давно бы её снял — опрос длится секунды; pid после перезагрузки мог достаться другому).
 */
export const PULL_LOCK_STALE_MS = 10 * 60_000;
export const pullLockPath = (p) => path.join(p.logs, '.pull.lock');
function pullLockStale(lock) {
  if (!lock?.pid || Date.now() - new Date(lock.at || 0).getTime() > PULL_LOCK_STALE_MS) return true;
  try { process.kill(lock.pid, 0); return false; } catch (e) { return e.code !== 'EPERM'; }
}
/** Токен блокировки или null, если её держит другой (в том числе другой вызов в этом же процессе). */
export function acquirePullLock(p) {
  const file = pullLockPath(p); ensureDir(p.logs);
  const token = crypto.randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(file, 'wx');
      try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), token })); } finally { fs.closeSync(fd); }
      return token;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const raw = (() => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } })();
      if (raw === null) continue; // сняли между open и read — пробуем снова
      let lock = null; try { lock = JSON.parse(raw); } catch {}
      // пустой файл — держатель только что создал его и ещё пишет; брошенным считаем по возрасту файла
      if (!lock) { try { if (Date.now() - fs.statSync(file).mtimeMs < 5_000) return null; } catch { continue; } }
      else if (!pullLockStale(lock)) return null;
      // брошена: снимаем, только если это всё ещё она (иначе снесли бы свежую чужую)
      try { if (fs.readFileSync(file, 'utf8') === raw) fs.unlinkSync(file); } catch {}
    }
  }
  return null;
}
export function ownsPullLock(p, token) { return !!token && readJson(pullLockPath(p), null)?.token === token; }
export function releasePullLock(p, token) { if (ownsPullLock(p, token)) { try { fs.unlinkSync(pullLockPath(p)); } catch {} } }

const FORCE_RE = /вс[её]\s+равно|\bforce\b/i;

/**
 * Кнопки «сколько изменений взять» (0.16.0, limits.run_choices): rn:N — «запусти N»; прошлый выбор помечен точкой;
 * force — «запусти всё равно N» (rn:N!). Пустой список — вопроса нет.
 */
export function runChoiceRow(cfg, last = null, { force = false } = {}) {
  return (cfg.limits?.run_choices || []).map((n) => ({ text: `▶️ ${n}${n === last ? ' •' : ''}`, callback_data: `rn:${n}${force ? '!' : ''}` }));
}

/** Сетевая ошибка одной строкой, без стека: «fetch failed (ECONNRESET)». */
export function errorLine(e) {
  const code = e?.cause?.code || e?.cause?.name || '';
  return `${String(e?.message || e).split('\n')[0]}${code && !String(e?.message).includes(code) ? ` (${code})` : ''}`.slice(0, 300);
}

/**
 * Один опрос Telegram: getUpdates → применение → offset под блокировкой опроса, потом ответы на кнопки и подтверждения.
 * timeoutSec — длинный опрос (сервер держит запрос, пока не придёт сообщение); lockWaitMs — сколько ждать чужую блокировку.
 * session — общее для итераций одного задания (не стартовать второй прогон, пока первый поднимается).
 * Возвращает { applied, messages } и busy: true (блокировка занята) или disabled: true (Telegram не настроен).
 */
export async function pullAnswers({ projectDir, cfg, p, log = console.log, telegram = null, now = new Date(), startRun = spawnDayRun,
  startAction = (kind, id, ticket) => spawnAction(projectDir, kind, id, ticket),
  timeoutSec = 0, lockWaitMs = 0, sleep = realSleep, quietEmpty = false, session = {}, flush = false, startSummary = spawnSummary }) {
  const token = process.env[cfg.telegram.token_env];
  if (!token || !cfg.telegram.chat_id) { log('Telegram не настроен (нет токена или chat_id), опрос пропущен.'); return { applied: 0, messages: [], disabled: true }; }
  const tg = telegram || createTelegram({ token });
  let lock = acquirePullLock(p);
  for (let waited = 0; !lock && waited < lockWaitMs; waited += 250) { await sleep(250); lock = acquirePullLock(p); }
  if (!lock) { if (!quietEmpty) log('Ответы из Telegram сейчас забирает другой процесс (mcfly/logs/.pull.lock).'); return { applied: 0, messages: [], busy: true }; }
  let messages, acks; const pressed = new Map(); // 0.30.0: сообщение с карточкой → что в нём показать
  let wantKeyboard = false; let started = false; let choiceRow = null; let lastChoice = null;
  try {
    const state = loadState(p);
    const updates = await tg.getUpdates(state.telegram_offset || 0, timeoutSec);
    // Блокировку сочли брошенной и забрали (Mac спал посреди запроса) — эти обновления применит новый держатель.
    if (!ownsPullLock(p, lock)) { log('Блокировка опроса перехвачена — обновления применит другой процесс.'); return { applied: 0, messages: [], busy: true }; }
    const extracted = extractMessages(updates, cfg.telegram.chat_id);
    messages = extracted.messages;
    const { nextOffset } = extracted;
    lastChoice = state.run_changes || null;
    // «запусти» из Telegram: прогон, если сейчас ничего не идёт (run.telegram_start: false — только запись, как раньше).
    const onRun = cfg.run.telegram_start === false ? null : (text = '', count = null) => {
      const cur = currentRun(p);
      if (cur) return `⏳ Идёт прогон ${cur.id || ''} с ${pad2(cur.since.getHours())}:${pad2(cur.since.getMinutes())} — итог придёт сообщением`;
      // прогон стартовал в этом задании меньше минуты назад и ещё не взял лок
      if (session.runStartedAt && Date.now() - session.runStartedAt < 60_000) return '⏳ Прогон уже запускается';
      // Работы нет, а изменение ждёт одобрения: прогон лишь повторит «одобрите X» и потратит квоту (18.10 — два таких прогона).
      // «запусти всё равно» — запустить, например чтобы команда прочла заметку.
      const changes = listChanges(p.openspecChanges); const pend = pendingApprovals(changes);
      // Взятый пункт списка (0.7.0) — работа для прогона: он спланирует его, даже если другое изменение ждёт одобрения.
      if (!FORCE_RE.test(text) && !approvedWithWork(changes).length && !mergedOpen(projectDir, changes).length && pend.length && !ideasBrief(p, cfg)?.taken.length) {
        wantKeyboard = true;
        return `⏸ Прогон не запущен: работы нет, ждёт одобрения ${pend.map((c) => c.name).join(', ')}. Одобрите кнопкой ниже — запустить можно сразу; «запусти всё равно» — запуск без одобрения.`;
      }
      // 0.26.14: лимит подписки почти исчерпан по последнему замеру — сначала предупредить; «запусти всё равно» — запустить
      const quota = FORCE_RE.test(text) ? null : runQuotaWarning(p, now);
      if (quota) return quota;
      // 0.16.0: число не названо, а в настройках есть варианты — спросить кнопками; выбор запоминается и помечается в следующий раз
      if (!count && cfg.limits.run_choices.length) { choiceRow = runChoiceRow(cfg, lastChoice, { force: FORCE_RE.test(text) }); return 'Сколько изменений взять за этот прогон?'; }
      const n = count ? Math.min(count, MAX_RUN_CHANGES) : null;
      session.runStartedAt = Date.now(); if (n) startRun(projectDir, { changes: n }); else startRun(projectDir); started = true;
      if (n) { lastChoice = n; saveState(p, { ...loadState(p), run_changes: n }); }
      return `▶️ Запускаю прогон${n ? ` — изменений не больше ${n}` : ''} — итог придёт сообщением`;
    };
    // Сбой применения (не сеть) не должен оставлять offset на месте: иначе цикл применял бы ту же пачку каждые 12 с
    // (дубли в answers.md, повторные одобрения и «запусти»). Пачка пропускается, человек получает предупреждение.
    for (const m of messages) if (m.replyId) { const key = cardKeyOf(p, m.replyId); if (key) m.cardKey = key; }
    try { acks = applyMessages(p, messages.filter((m) => !m.card), { now, onRun, cfg }); }
    catch (e) { log(`Сообщения из Telegram не применены: ${errorLine(e)}`); acks = [`⚠️ Не удалось применить сообщения (${messages.length}): ${errorLine(e)}. Повторите их позже.`]; }
    for (const m of messages.filter((x) => x.card)) {
      try { const r = applyCard(p, cfg, m.card, now); m.toast = r.toast; pressed.set(m.id, r); }
      catch (e) { log(`Кнопка карточки не применена: ${errorLine(e)}`); m.toast = `⚠️ Не получилось: ${errorLine(e)}`; }
    }
    if (nextOffset) saveState(p, { ...loadState(p), telegram_offset: nextOffset });
  } finally { releasePullLock(p, lock); }
  // Нажатие кнопки ждёт ответа, иначе Telegram крутит на ней индикатор; устаревшее нажатие API отклоняет — не страшно.
  for (const m of messages.filter((x) => x.callbackId)) { try { await tg.answerCallbackQuery(m.callbackId, m.card ? truncate(m.toast || '', 200) : 'Принято'); } catch {} }
  // Кнопки под ответом: после одобрения — «Запустить», если прогон не идёт и не запущен этим же сообщением; после отказа в запуске — одобрения.
  const approved = acks.some((a) => a.startsWith('✅ одобрено'));
  // 0.16.0: с вариантами числа изменений «Запустить» после одобрения — сразу ряд «▶️ 1 / 3 / 5», без лишнего вопроса
  const afterApprove = () => { const row = runChoiceRow(cfg, lastChoice); return row.length ? [row] : [[{ text: '▶️ Запустить прогон', callback_data: 'rn:day' }]]; };
  const keyboard = wantKeyboard ? summaryKeyboard(p, cfg) : choiceRow && !started ? [choiceRow]
    : approved && !started && !currentRun(p) && cfg.run.telegram_start !== false ? afterApprove() : [];
  if (acks.length) {
    // Сообщения уже применены: не дошёл ответ — в очередь, а не «недоступен» с потерей подтверждения.
    try { await tg.sendMessage(cfg.telegram.chat_id, acks.join('\n'), { keyboard }); }
    catch (e) { log(`Ответ в Telegram не отправлен: ${errorLine(e)}; поставлен в очередь.`); enqueueNotice(p, { text: acks.join('\n'), keyboard }, now); }
  }
  // Карточки (0.30.0): на месте нажатой — следующая; после одобрения плана — ещё и «Запустить»
  for (const [id, r] of pressed) {
    const extraRow = r.approved && !started && !currentRun(p) && cfg.run.telegram_start !== false ? afterApprove()[0] : null;
    try { await showCard(tg, cfg.telegram.chat_id, p, cfg, { ...r, extraRow }, { messageId: id, now, log }); }
    catch (e) { log(`Карточка не показана: ${errorLine(e)}`); }
  }
  // Связь есть — дошлём то, что не ушло раньше (итоги прогонов, тревоги). Только задание answers: один отправитель очереди.
  // Команды обзора («статус», «цели», …) — после применения остальных сообщений, чтобы ответ уже видел, например, свежее одобрение.
  for (const m of messages) {
    const parsed = parseMessage(m.text); if (parsed.type !== 'view') continue;
    const view = parsed.view;
    if (view === 'ideas' || view === 'findings') {
      try { await openCards(tg, cfg.telegram.chat_id, p, cfg, { only: view === 'findings' ? view : '', now, log }); }
      catch (e) { log(`Карточки не открыты: ${errorLine(e)}`); }
      continue;
    }
    // проверки offer (команды из раздела actions) — только на «статус» владельца
    try { await sendView(tg, cfg.telegram.chat_id, view, p, cfg, { now, offers: String(m.fromId) === ownerId(cfg), }); }
    catch (e) { log(`Ответ на «${view}» не отправлен: ${errorLine(e)}`); }
  }
  // «👀 Как будет выглядеть» (0.10.0): образцы из плана — после применения остальных сообщений
  for (const m of messages) {
    const parsed = parseMessage(m.text); if (parsed.type !== 'sample') continue;
    try { await sendSamples(tg, cfg.telegram.chat_id, p, cfg, parsed.change); }
    catch (e) { log(`Образцы «${parsed.change}» не отправлены: ${errorLine(e)}`); }
  }
  // «напоминания» и /reminders (0.8.0): список с кнопками отмены — простым текстом, у одного сообщения одна клавиатура
  for (const m of messages) {
    if (parseMessage(m.text).type !== 'reminders') continue;
    try { const v = remindersView(p, now); await tg.sendMessage(cfg.telegram.chat_id, v.text, { keyboard: v.keyboard }); }
    catch (e) { log(`Список напоминаний не отправлен: ${errorLine(e)}`); }
  }
  // Действия владельца (0.6.0): список, подтверждение с одноразовым кодом, запуск отдельным процессом — после записи offset.
  const owner = ownerId(cfg); // только от владельца, см. ownerId
  for (const m of messages) {
    const parsed = parseMessage(m.text);
    if (!ACTION_TYPES.has(parsed.type)) continue;
    const send = (text, keyboard) => tg.sendMessage(cfg.telegram.chat_id, text, { html: true, keyboard });
    try {
      if (!owner || String(m.fromId) !== owner) { await send(owner ? '⛔ Действия принимаются только от владельца' : '⛔ Действия выключены: в групповом чате задайте telegram.owner_id в mcfly/config.yaml', []); continue; }
      await handleActionMessage({ parsed, p, cfg, now, spawn: startAction, send });
    } catch (e) { log(`Ответ на действие не отправлен: ${errorLine(e)}`); }
  }
  if (flush) {
    await flushNotices(p, (text, kb, o = {}) => tg.sendMessage(cfg.telegram.chat_id, text, { keyboard: kb, html: !!o.html }), { now, log });
    retrySummary(p, projectDir, { now, log, startSummary });
  }
  if (messages.length || !quietEmpty) log(`Telegram: сообщений ${messages.length}, применено ${acks.length}.`);
  return { applied: acks.length, messages };
}

/** 0.18.3: связь есть, а утренняя сводка не ушла — дослать (в тот же день до 18:00), позже — снять пометку. */
export function retrySummary(p, projectDir, { now = new Date(), log = () => {}, startSummary = spawnSummary } = {}) {
  const state = loadState(p); const due = summaryRetryDue(state, now);
  if (due === 'drop') { delete state.summary_pending; saveState(p, state); log('Утреннюю сводку дослать не удалось — следующая охватит и этот день.'); }
  else if (due === 'start') { state.summary_pending.retry_at = now.toISOString(); saveState(p, state); startSummary(projectDir); log('Связь есть — досылаю утреннюю сводку.'); }
  return due;
}

/**
 * Задание answers: длинный опрос Telegram в течение durationMs (answers_every_minutes; задание launchd постоянное — после выхода сразу новый цикл),
 * чтобы «запусти» и кнопки получали ответ за секунды, а не к следующему запуску.
 * - каждое сообщение применяется сразу (pullAnswers под блокировкой опроса);
 * - сетевая ошибка — строка в журнал, пауза errorPauseMs и следующая попытка;
 * - прогон нового кода (лок с pull_lock) берёт ту же блокировку — читаем и во время него: «запусти» сразу получит «⏳ Идёт прогон»;
 * - прогон старого кода (лок без pull_lock) читает обновления без блокировки — не читаем, пока он идёт.
 * clock и sleep подставляются в тестах.
 */
export async function pollAnswers({ projectDir, cfg, p, log = console.log, telegram = null, durationMs, pollTimeoutSec = 25,
  errorPauseMs = 12_000, idleMs = 1_000, busyPauseMs = 2_000, oldRunPauseMs = 30_000, clock = Date.now, sleep = realSleep, startRun = spawnDayRun,
  startAction = (kind, id, ticket) => spawnAction(projectDir, kind, id, ticket) }) {
  const deadline = clock() + durationMs;
  const left = () => deadline - clock();
  const pause = (ms) => sleep(Math.max(0, Math.min(ms, left())));
  const session = {}; const stats = { polls: 0, messages: 0, errors: 0 };
  let oldRunNoted = false;
  const token = process.env[cfg.telegram.token_env];
  const tg = telegram || (token && cfg.telegram.chat_id ? createTelegram({ token }) : null);
  // Новая ревизия меню бота: команды «/» и клавиатура внизу чата — один раз; сбой (нет сети) повторится в следующем цикле.
  if (tg) { try { if (await ensureBotMenu(p, cfg, tg)) log('Меню команд бота обновлено.'); } catch (e) { log(`Меню команд бота не обновлено: ${errorLine(e)}`); } }
  // Раз в цикл: авто-одобрение по сроку (мелкие изменения — через small_approval_deadline_hours) и, если лимиты позволяют, прогон.
  try {
    const lines = autoApproveAndStart({ cfg, p, now: new Date(clock()), isRunning: () => !!currentRun(p), startRun: () => startRun(projectDir) });
    if (lines.length) {
      log(lines.join(' | '));
      if (tg) { try { await tg.sendMessage(cfg.telegram.chat_id, lines.join('\n')); } catch (e) { enqueueNotice(p, { text: lines.join('\n') }); } }
    }
  } catch (e) { log(`Авто-одобрение не выполнено: ${errorLine(e)}`); }
  while (left() >= 1_000) {
    // Напоминания (0.8.0): срок проверяется на каждом круге (длинный опрос — до 25 с); Mac проснулся — просроченные уходят сразу.
    if (tg) {
      try { await deliverDueReminders({ p, cfg, now: new Date(clock()), log, send: (text, keyboard) => tg.sendMessage(cfg.telegram.chat_id, text, { keyboard }) }); }
      catch (e) { log(`Напоминания не проверены: ${errorLine(e)}`); }
    }
    const cur = currentRun(p);
    if (cur && !cur.pullLock) {
      if (!oldRunNoted) { log(`Идёт прогон ${cur.id || ''} старой версии mcfly — ответы из Telegram заберу после него.`); oldRunNoted = true; }
      await pause(oldRunPauseMs); continue;
    }
    let r;
    try {
      stats.polls += 1;
      r = await pullAnswers({ projectDir, cfg, p, log, telegram, now: new Date(clock()), startRun, startAction, session, quietEmpty: true, flush: true,
        timeoutSec: Math.max(1, Math.min(pollTimeoutSec, Math.floor(left() / 1000))) });
    } catch (e) {
      stats.errors += 1;
      log(`Telegram недоступен: ${errorLine(e)}; повтор через ${Math.round(errorPauseMs / 1000)} с.`);
      await pause(errorPauseMs); continue;
    }
    if (r.disabled) return stats;
    stats.messages += r.messages.length;
    // Пауза между опросами — окно, в котором прогон в начале успевает взять блокировку; сообщения за это время не теряются.
    await pause(r.busy ? busyPauseMs : idleMs);
  }
  log(`Опрос Telegram завершён: запросов ${stats.polls}, сообщений ${stats.messages}, ошибок ${stats.errors}.`);
  return stats;
}
