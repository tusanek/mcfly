import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { loadIdeas, saveIdeas, addIdea, findIdea, findAnyIdea, isArchivedIdea, allIdeas, archiveIdeas, archivable, transitionIdea, closeIdeaByChange, followupIdeaBlock, planIdeaPart, markFirst, isArchived, IDEA_STATUS_RU, likeShown, likeScored, formatIdea, ideaStatusOf, ideaStatusHint, isHeldWord, holdIdea, syncDoneIdeas, isPaused, pauseIdeas, unpauseIdeas, editIdea, isSnoozed, setCard, cardOrder } from './ideas.js';
import YAML from 'yaml';
import { paths, loadState, saveState } from './state.js';
import { loadConfig, autoDefault, isCategory, MAX_RUN_CHANGES } from './config.js';
import { loadEnv } from './env.js';
import { run, currentRun } from './runner.js';
import { composeSummary, sendSummary, htmlToPlain, techTail } from './summary.js';
import { pullAnswers, pollAnswers } from './pull.js';
import { buildContext, isMcflyProject, hasProduct } from './context.js';
import { loadQuestions, saveQuestions, addQuestion, expireQuestions, openQuestions } from './questions.js';
import { branchProgress, commitPaths, planCodeFiles } from './git.js';
import { planChange, returnPlan } from './plan-return.js';
import { oversizeInChange, condenseCheck } from './specs.js';
import { listChanges, requestApproval, markPlanCode, setApproval, pendingApprovals, setPause, clearPause, moveFirst, firstPriority, fastTrackBlock, isFastApproved, holdApproval, approveFast, fastPlanIntact, followupBlock, fastKind, writeCategory, priorityOf, markNoSpecs, proposalSamples, visibleNoDeltas, sampleImage } from './approvals.js';
import { checkVerdict, printVerdict } from './verdicts.js';
import { appendMetric, readMetrics, aggregate, formatEvents } from './metrics.js';
import { createTelegram, extractMessages } from './telegram.js';
import * as schedule from './schedule.js';
import { init } from './init.js';
import { doctor } from './doctor.js';
import { MCFLY_ROOT } from './prompt.js';
import { plural } from './speech.js';
import { exists, fmtShort, fmtLocal, readText, writeText, appendText, pad2 } from './util.js';

/**
 * F52: справка по команде или подкоманде — строки HELP, которые начинаются с неё, вместе с продолжениями (строки с отступом больше двух
 * пробелов сразу под ними). Ничего не нашлось — общий список.
 */
export function helpFor(words) {
  const lines = HELP.split('\n');
  for (const n of [words.length, 1]) {
    const head = words.slice(0, n).join(' ');
    if (!head) continue;
    const out = []; let take = false;
    for (const l of lines) {
      if (/^  \S/.test(l)) take = l.slice(2) === head || l.slice(2).startsWith(`${head} `) || l.slice(2).startsWith(`${head}|`);
      else if (!/^   /.test(l)) take = false;
      if (take) out.push(l);
    }
    if (out.length) return [...out, lines.at(-1)].join('\n');
  }
  return HELP;
}

const HELP = `mcfly — комплект ИИ-команды разработки на Claude Code

Команды:
  init [--name <проект>] [--with-tracker]        создать mcfly/ в проекте, настроить .claude и OpenSpec
  doctor [--probe]                                проверить окружение (--probe: реальный пробный запуск claude -p)
  run [--mode night|day] [--changes <n>] [--dry-run]   запустить прогон команды (night проверяет окно слота; --changes — сколько изменений взять)
  summary [--weekly [--list]] [--send]            собрать (и отправить в Telegram) утреннюю сводку; --weekly — недельную (итоги семи дней);
                                                  --weekly --list — только полный список недели (виджет Telegram)
  answers [--once]                                забирать ответы из Telegram сразу по приходу ~answers_every_minutes мин (задание launchd); --once — один раз
  context                                         контекст состояния для агентов
  status                                          состояние проекта
  question add --category <c> --text <t> --default <d> [--hours <n>]   (--default обязателен, кроме prod)
  ideas list [--status <с,…>] [--short] [--like <название>] [--paused] [--no-card]   список предложений (--paused — только пункты тем на паузе; --no-card — только «в списке» без карточки); --status — proposed, taken, planned, done, discuss, rejected или подпись из списка («в списке», «взято»…), new — новые
            (несколько через запятую); --short — только номер, состояние и название; --like — пункты со словами запроса (больше общих — выше, при равенстве новые выше, первые 20; при пяти и больше пунктах с двумя общими словами пункты с одним не показываются, иначе — не больше 5 таких)
  ideas show <Iн,…>                               все поля пункта по номеру (--like Iн тоже находит пункт по номеру)
  ideas add --title <t> --benefit <t> --source <owner-backlog|owner-note|team|research> --size <S|M|L>
            [--how <t>] [--ref <t>] [--needs-owner <t>] [--new-arguments <t>] [--differs <t>]   добавить предложение;
            похожее на заведённое (team, research) — отказ, если это другое: --differs "чем отличается"
  ideas card <Iн> --title <t> --now <t> --after <t> --why <t> --priority <1|2|3|4> --effect <daily|sometimes|none> [--image <путь,…>]
                                                  карточка пункта для владельца: «сейчас», «будет» с примером, «почему важно»; важность (1 — поломка,
                                                  2 — для ближайшей вехи, 3 — полезно, 4 — когда-нибудь) и заметность; готовую можно поправить частично
  ideas edit <Iн> [--title <t>] [--benefit <t>] [--how <t>] [--size <S|M|L>] [--needs-owner <t>]   поправить текст пункта (в прогоне — только «в списке» и заведённого в этом же прогоне)
  ideas set <Iн> proposed|taken|rejected|done [--note <t>]   решение владельца в сессии (в прогоне запрещено)
  ideas done <Iн,…> --change <имя>                закрыть взятый пункт по изменению из архива (можно в прогоне)
  ideas first <Iн>                                взятый пункт — первым в очереди на план (в прогоне запрещено)
  ideas hold <Iн> --note <почему>                 вернуть владельцу взятый пункт без плана: проблемы нет, упёрся в отложенное, дубль (можно в прогоне)
  ideas pause <тема> <Iн,…>                       пункты «в списке» — на паузу темы из ideas.paused: не показываются и не планируются (в прогоне запрещено)
  ideas unpause <Iн,…> | --topic <тема>           снять пометку паузы (убрать тему из ideas.paused — то же для всех её пунктов)
  question list | question expire
  approval request <изменение> [--category <c>] [--priority <n>] [--idea <Iн,…>] [--followup <родитель>] [--part]
                                                  --idea — план по взятым пунктам; --followup — доделка к завершённому изменению (одобряется сразу или отказ);
                                                  вместе — доделка по пункту «в списке», который завела команда: он закроется после архивации
  approval set <изменение> approved|rejected [--note <t>] [--priority <n>]   (меньше = раньше; по умолчанию 100)
  approval pause <изменение> --until <ГГГГ-ММ-ДД> [--note <t>] | approval resume <изменение>
                                                  отложить одобренное изменение до даты (команда не берёт) / вернуть в работу
  approval first <изменение>                      изменение — первым в очереди (в прогоне запрещено)
  approval hold <изменение> [--note <t>]          вернуть на одобрение владельца план, одобренный быстрым путём или изменившийся после его одобрения (можно в прогоне)
  approval check <изменение>                      одобрено ли изменение и не менялся ли план после одобрения, в main и в ветке (перед реализацией и слиянием); изменился — вернёт владельцу
  approval list
  shift start <изменение> | shift merge           дневная работа в ветке shift/<изменение>-… и её слияние в change/<изменение>
  shift write [--file <путь>] | shift auto [--kind day|night]   записать передачу смены / показать авто-передачу
  metric add --key <k> [--value <n>] [--change <имя>] | metric
  verdict add --change <имя> --role tester|reviewer|user --verdict ok|return --commit <sha> [--note <причина возврата>]
                                                  вердикт проверки на коммите ветки: следующий прогон не проверяет его заново
  telegram pair                                   привязать чат (отправьте боту любое сообщение)
  schedule install|remove|status [--dry-run]      задания launchd: ночные прогоны и сводка
  action list | trust | run <id> [--yes]          действия владельца из раздела actions: список, подтверждение раздела
                                                  (только в терминале), запуск из терминала (итог и в Telegram)
  action prepare|exec <id> --ticket <t>           служебные: их запускает бот после нажатия кнопки
  samples template                              шаблон «чат Telegram» для картинок образцов сообщений бота → design/samples/telegram-chat.html
  trust                                         подтвердить run.allow и stand.command (только в терминале владельца)
  dweller request [--text …] | done | status    житель: пройти весь продукт как владелец в ближайший прогон
  stand start [--project <каталог>] | stop     стенд для сверки вида: сервер из stand.command (порт stand.port), остановка
  emulator start|stop [--project <каталог>]    эмулятор Android из emulator.avd: запуск без окна до полной загрузки (ответ — ANDROID_SERIAL), остановка
  emulator type "<текст>" [--project <каталог>]  вставить текст (и русский) в поле с курсором на эмуляторе этого каталога
  samples shoot <изменение> [--light] [--project <каталог>]   снять картинки образцов design/samples/<изменение>/NN.html → NN-light.png, NN-dark.png (--light или samples.dark: false — без тёмной)
  worktree link                                 в своём worktree: ссылки на общие папки основного каталога (worktree.shared, например node_modules)
  finding add --text <t> [--evidence <t>]        находка для доработки самого mcfly (не проекта); владелец решает в боте, передавать ли
  finding list | finding send <Fн> | finding drop <Fн>   список; передать в общий ящик или убрать (только владелец в терминале)
  video setup | video build [--weekly] [--director off|on|review] [--send]   ролик-сводка с голосом (video.enabled): установить сборщик и озвучку (около 2 ГБ);
                                                  собрать ролик из текущей сводки (--send — отправить в Telegram)
  remind list | remind rm <Rн>                    напоминания владельцу (ставятся в боте: «напомни 19:00 текст»)
Общие флаги: --project <dir> (по умолчанию текущий каталог или MCFLY_PROJECT_DIR)`;

/**
 * Код выхода `mcfly run` для launchd. 0.18.2: пропуск из-за идущего прогона (locked) — штатный, как пропущенный слот:
 * иначе `schedule status` показывал у ночного задания «последний выход с кодом 1», хотя ничего не сломалось.
 */
export const runExitCode = (status) => (['ok', 'dry-run', 'missed', 'locked'].includes(status) ? 0 : 1);

export async function main(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, strict: false, options: {
    'no-card': { type: 'boolean' }, now: { type: 'string' }, after: { type: 'string' }, why: { type: 'string' }, effect: { type: 'string' }, image: { type: 'string' },
    project: { type: 'string' }, mode: { type: 'string' }, changes: { type: 'string' }, 'dry-run': { type: 'boolean' }, light: { type: 'boolean' }, send: { type: 'boolean' }, weekly: { type: 'boolean' }, director: { type: 'string' }, list: { type: 'boolean' }, name: { type: 'string' }, 'with-tracker': { type: 'boolean' },
    category: { type: 'string' }, text: { type: 'string' }, default: { type: 'string' }, hours: { type: 'string' }, note: { type: 'string' }, key: { type: 'string' }, value: { type: 'string' },
    role: { type: 'string' }, verdict: { type: 'string' }, commit: { type: 'string' },
    change: { type: 'string' }, file: { type: 'string' }, kind: { type: 'string' }, quiet: { type: 'boolean' }, retry: { type: 'boolean' }, part: { type: 'boolean' }, probe: { type: 'boolean' }, once: { type: 'boolean' }, priority: { type: 'string' }, until: { type: 'string' }, yes: { type: 'boolean' }, idea: { type: 'string' }, title: { type: 'string' }, benefit: { type: 'string' }, how: { type: 'string' }, source: { type: 'string' }, ref: { type: 'string' }, size: { type: 'string' }, 'needs-owner': { type: 'string' }, 'new-arguments': { type: 'string' }, differs: { type: 'string' }, status: { type: 'string' }, evidence: { type: 'string' }, followup: { type: 'string' }, ticket: { type: 'string' }, help: { type: 'boolean', short: 'h' }, short: { type: 'boolean' }, like: { type: 'string' }, condense: { type: 'string' }, archived: { type: 'boolean' }, days: { type: 'string' }, paused: { type: 'boolean' }, topic: { type: 'string' } } });
  const [cmd, sub, ...rest] = positionals;
  const givenDir = path.resolve(values.project || process.env.MCFLY_PROJECT_DIR || process.cwd());
  // init — в указанном каталоге, shift — сам различает сессию и основное дерево; остальные — в основном дереве проекта
  let projectDir = givenDir;
  if (cmd && cmd !== 'init' && cmd !== 'shift') {
    const { projectRoot } = await import('./shift-git.js');
    projectDir = projectRoot(givenDir);
    if (projectDir !== givenDir && cmd !== 'worktree') console.error(`mcfly: ${givenDir} — worktree сессии, работаю с основным деревом проекта ${projectDir}`);
  }
  const p = paths(projectDir);
  const log = (...a) => console.log(...a);
  if (!cmd || values.help) { log(cmd ? helpFor(positionals.filter((x) => !x.startsWith('-')).slice(0, 2)) : HELP); return 0; }
  if (cmd === 'init') { init({ projectDir, name: values.name, withTracker: !!values['with-tracker'], log }); return 0; }
  if (cmd === 'context') {
    if (!isMcflyProject(p)) return 0; loadEnv(projectDir);
    const cfg = loadConfig(p.config); const runLimit = Number(process.env.MCFLY_MAX_CHANGES); // в прогоне — его лимит (F37)
    log(buildContext(p, cfg, Number.isInteger(runLimit) && runLimit > 0 ? { limit: runLimit } : {})); return 0;
  }
  if (cmd === 'doctor') { doctor({ projectDir, probe: !!values.probe, log }); return 0; }
  if (cmd === 'shift') {
    const { shiftStart, shiftMerge, shiftWrite, mainCheckout } = await import('./shift-git.js');
    const { renderAutoHandoff } = await import('./shift-files.js');
    const main = mainCheckout(projectDir); const mp = paths(main);
    if (!isMcflyProject(mp)) { console.error(`Это не проект mcfly: нет ${mp.config}.`); return 1; }
    loadEnv(main); const mcfg = loadConfig(mp.config); const at = new Date();
    const done = (r, text) => { if (!r.ok) { console.error(r.error); return 1; } log(text); for (const w of r.warnings || []) log(`⚠ ${w}`); return 0; };
    if (sub === 'start') { const r = shiftStart({ sessionDir: projectDir, change: rest[0], now: at }); return done(r, r.ok ? `Ветка дневной работы: ${r.branch}` : ''); }
    if (sub === 'merge') { const r = shiftMerge({ sessionDir: projectDir }); return done(r, r.message); }
    if (sub === 'write') {
      if (values.file && !fs.existsSync(values.file)) { console.error(`файл не найден: ${values.file}`); return 1; }
      const text = values.file ? readText(values.file, '') : fs.readFileSync(0, 'utf8');
      const { telegramNotifier } = await import('./runner.js');
      const r = await shiftWrite({ projectDir: main, text, now: at, notify: telegramNotifier(mcfg) });
      return done(r, r.ok ? `Передача записана: ${path.relative(main, r.path)}` : '');
    }
    if (sub === 'auto') { log(renderAutoHandoff(mp, values.kind === 'night' ? 'night' : 'day', at)); return 0; }
    console.error('mcfly shift start <изменение> | merge | write [--file] | auto [--kind]'); return 1;
  }
  if (!isMcflyProject(p)) { console.error(`Это не проект mcfly: нет ${p.config}. Выполните mcfly init.`); return 1; }
  loadEnv(projectDir);
  // 0.22.0: программы из config.yaml (claude_bin, scutil_bin) и роль лида — только подтверждённые владельцем (mcfly trust)
  const { withTrustedBins } = await import('./trust.js');
  const rawCfg = loadConfig(p.config); const cfg = cmd === 'trust' ? rawCfg : withTrustedBins(projectDir, rawCfg);
  const now = new Date();
  const runIdEnv = process.env.MCFLY_RUN_ID || '';
  switch (cmd) {
    case 'run': {
      let changes = null;
      if (values.changes != null) {
        changes = Number(values.changes);
        if (!(Number.isInteger(changes) && changes >= 1 && changes <= MAX_RUN_CHANGES)) { console.error(`--changes: целое число от 1 до ${MAX_RUN_CHANGES}`); return 1; }
      }
      const r = await run({ projectDir, mode: values.mode || 'day', dryRun: !!values['dry-run'], now, log, changes }); return runExitCode(r.status); }
    case 'summary': {
      if (values.weekly && values.list) {
        // Только полный список недели: без --send — файл виджета для просмотра в браузере и его размер, с --send — отправить
        const { weeklyData, sendWeeklyList } = await import('./weekly.js'); const { weeklyWidget, weeklyListHtml, packedSize } = await import('./widget.js');
        const data = weeklyData(p, cfg, { now });
        if (values.send) {
          const token = process.env[cfg.telegram.token_env];
          if (!token || !cfg.telegram.chat_id) { console.error('Telegram не настроен: нет токена или chat_id.'); return 1; }
          const { createTelegram } = await import('./telegram.js');
          return (await sendWeeklyList(cfg, { data, tg: createTelegram({ token }), log })) ? 0 : 1;
        }
        const w = weeklyWidget(data, cfg);
        if (!w) { log(htmlToPlain(weeklyListHtml(data, cfg)) || 'За неделю завершённых изменений нет.'); return 0; }
        // В своей папке владельца, а не в общей временной: там файл с предсказуемым именем могли бы подменить ссылкой
        const dir = path.join(os.homedir(), '.mcfly', 'widget'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const file = path.join(dir, `weekly-${cfg.project.replace(/[^\p{L}\p{N}_-]+/gu, '-') || 'project'}.html`);
        fs.writeFileSync(file, w.html, { mode: 0o600 });
        log(`${w.caption}\nВиджет: ${file} (${Buffer.byteLength(w.html)} байт, после сжатия ${packedSize(w.html)} из 4096)`); return 0;
      }
      if (values.weekly) { const { sendWeekly, composeWeekly } = await import('./weekly.js'); if (values.send) await sendWeekly(p, cfg, { now, log }); else log(htmlToPlain(composeWeekly(p, cfg, { now }))); return 0; }
      if (values.send) await sendSummary(p, cfg, { now, log, retry: !!values.retry }); else { const since = new Date(now.getTime() - 24 * 3600_000); log(htmlToPlain(composeSummary(p, cfg, { now, since }))); log(`\n${techTail(p, cfg, { since })}`); } return 0; }
    case 'answers': {
      // Задание launchd (answers --project …) — длинный опрос почти до следующего запуска: ответ на «запусти» и кнопки за секунды.
      // Чтения одного offset исключает блокировка опроса (pull.js); прогон до 0.5.4 читает без неё — пока он идёт, не читаем.
      const every = cfg.schedule.answers_every_minutes;
      if (!values.once && every > 0) { await pollAnswers({ projectDir, cfg, p, log, durationMs: every * 60 * 1000 }); return 0; }
      const cur = currentRun(p);
      if (cur && !cur.pullLock) { log('Сейчас идёт прогон старой версии mcfly — ответы из Telegram заберу после него.'); return 0; }
      await pullAnswers({ projectDir, cfg, p, log, now, lockWaitMs: 45_000 }); return 0;
    }
    case 'status': {
      const changes = listChanges(p.openspecChanges); const q = openQuestions(loadQuestions(p)); const agg = aggregate(readMetrics(p));
      const cur = currentRun(p);
      log(cur ? `Идёт прогон ${cur.id || '?'} с ${pad2(cur.since.getHours())}:${pad2(cur.since.getMinutes())}${cur.lastEvent ? `; последнее: ${cur.lastEvent}` : ''}` : 'Прогон сейчас не идёт.');
      log(`Проект ${cfg.project}. Изменений: ${changes.length}, ожидают одобрения: ${pendingApprovals(changes).length}, открытых вопросов: ${q.length}.`);
      log(`Прогонов: ${agg.runs} (ок ${agg.ok}, пропущено ${agg.missed}, ошибок ${agg.error}, по времени ${agg.timeout}, квота ${agg.quota}${agg.network ? `, нет сети ${agg.network}` : ''}), ~$${agg.cost_usd}. События: ${formatEvents(agg.events)}.`);
      for (const c of changes) {
        const onBranch = branchProgress(projectDir, c.name);
        log(`- ${c.name}: одобрение=${c.mcfly.approval || 'не запрошено'}, задач ${c.tasksDone}/${c.tasksDone + c.tasksOpen}${onBranch ? ` (на ветке change/${c.name}: ${onBranch.done}/${onBranch.done + onBranch.open})` : ''}`);
      }
      for (const x of q) log(`- ${x.id} [${x.category}] ${x.text} (срок ${fmtShort(new Date(x.deadline_at))})`);
      return 0;
    }
    case 'ideas': {
      const data = loadIdeas(p); if (data.error) { console.error(data.error); return 1; }
      // 0.24.4 (F65): архив сверяется при каждой команде ideas, а не только в конце прогона — сразу после архивации список верный
      { const before = JSON.stringify(data.ideas); syncDoneIdeas(data, p.openspecChanges, now, { archivedOnly: true }); if (JSON.stringify(data.ideas) !== before) saveIdeas(p, data); }
      if (sub === 'list') {
        // 0.31.4 (F98): «в списке» без карточки — одной командой, а не ideas show по каждому
        if (values['no-card']) {
          const bare = cardOrder(data, cfg, now).filter((x) => !x.card);
          for (const x of bare) log(`${x.id} [${IDEA_STATUS_RU.proposed}] ${x.title}`);
          if (!bare.length) log('Без карточки пунктов нет: карточки есть у всех «в списке»');
          return 0;
        }
        // F51: несколько состояний, краткий вид и похожие по названию — полный список в сотни пунктов не помещается в вывод
        // 0.23.15 (F12): и подписи из вывода списка («в списке», «взято»), и new — новые предложения
        const words = values.status ? String(values.status).split(',').map((x) => x.trim()).filter(Boolean) : [];
        const unknown = words.filter((x) => !ideaStatusOf(x) && !isHeldWord(x));
        if (unknown.length) { console.error(`Неизвестное состояние: ${unknown.join(', ')}. Допустимо: ${ideaStatusHint()}; можно подписью из списка или new (новые)`); return 1; }
        // 0.26.3: held — возвращённые владельцу (взятые с held_at); «взято» без held их тоже показывает
        const held = words.some(isHeldWord); const statuses = words.filter((x) => !isHeldWord(x)).map(ideaStatusOf);
        // 0.27.0 (F77): --like и --archived ищут и в архиве решённых пунктов — проверка на повтор видит сделанное давно
        const pool = values.like || values.archived ? allIdeas(data) : data.ideas;
        // 0.28.0: пункты тем на паузе — только с --paused (одни они) и в поиске --like (чтобы не завести повтор)
        const byStatus = pool.filter((i) => (values.paused ? isPaused(i, cfg) : values.like || !isPaused(i, cfg)) && (!words.length || statuses.includes(i.status) || (held && i.status === 'taken' && i.held_at)));
        // 0.23.13 (F53, F57, F61): --like — по словам запроса, а не сравнением двух полных названий
        // 0.26.5 (F13, F70): --like находит пункты и по одному общему слову — длинный запрос даёт много строк, показываем самые близкие;
        // 0.26.13: при пяти и больше близких пункты с одним общим словом не показываются
        const { shown, hidden } = values.like ? likeShown(likeScored(byStatus, values.like), values.like) : { shown: byStatus, hidden: 0 };
        for (const x of shown) {
          const st = (x.status === 'taken' && x.held_at ? 'взято, возвращено владельцу' : IDEA_STATUS_RU[x.status] || x.status) + (isPaused(x, cfg) ? `, на паузе: ${x.paused}` : isSnoozed(x, now) ? `, отложено владельцем до ${x.snooze_until}` : '') + (isArchivedIdea(data, x.id) ? ', в архиве' : '');
          if (values.short) { log(`${x.id} [${st}] ${x.title}`); continue; }
          log(`${x.id} [${st}] ${x.source === 'owner-backlog' || x.source === 'owner-note' ? 'ваш' : 'команда'} · ${x.size} — ${x.title}${x.change ? ` → ${x.change}` : ''}${x.reject_note || x.discuss_note ? ` — причина: ${x.reject_note || x.discuss_note}` : ''}`);
        }
        if (hidden) log(`…и ещё ${hidden} с меньшим числом общих слов — уточните запрос`);
        // 0.26.21 (F75): пустой вывод не отличался от сбоя — роль не знала, прошла ли проверка на повтор
        if (values.like && !shown.length) log(`По названиям ничего похожего на «${values.like}» — поиск идёт только по названиям пунктов`);
        // 0.27.0: без --like решённые пункты старше ideas.archive_days — в архиве; подсказка, если их искали
        const asksFinal = !words.length || statuses.some((s) => s === 'done' || s === 'rejected');
        const pausedN = data.ideas.filter((i) => isPaused(i, cfg)).length;
        if (!values.like && !values.paused && pausedN && (!words.length || statuses.includes('proposed'))) log(`На паузе по темам владельца (ideas.paused): ${pausedN} — mcfly ideas list --paused`);
        if (!values.like && !values.archived && asksFinal && data.archived?.length) log(`В архиве ещё ${data.archived.length} ${plural(data.archived.length, ['решённый пункт', 'решённых пункта', 'решённых пунктов'])}: mcfly ideas list --archived`);
        return 0;
      }
      if (sub === 'show') {
        // 0.26.6 (F72): один или несколько пунктов по номеру — все поля
        const ids = [...new Set(String(rest[0] || '').split(',').map((x) => x.trim()).filter(Boolean))];
        if (!ids.length) { console.error('Нужен номер: mcfly ideas show <Iн,…>'); return 1; }
        const miss = ids.filter((id) => !findAnyIdea(data, id));
        if (miss.length) { console.error(`${miss.join(', ')}: такого предложения нет`); return 1; }
        log(ids.map((id) => formatIdea(findAnyIdea(data, id)) + (isArchivedIdea(data, id) ? '\n  В архиве: mcfly/ideas-archive.yaml' : '')).join('\n\n')); return 0;
      }
      if (sub === 'edit') {
        // 0.28.4 (F16, F81): поправить текст пункта; в прогоне — только своего, заведённого в этом же прогоне
        const r = editIdea(data, rest[0], { title: values.title, benefit: values.benefit, how: values.how, size: values.size, needsOwner: values['needs-owner'] }, { runId: runIdEnv, now });
        if (r.error) { console.error(`${rest[0] || '(номер не указан)'}: ${r.error}`); return 1; }
        saveIdeas(p, data); log(`${r.idea.id}: поправлено — ${r.changed.join(', ')}`); return 0;
      }
      if (sub === 'card') {
        // 0.30.0: карточка пункта для владельца — простой текст, важность, заметность, картинки; можно в прогоне: само предложение не меняется
        const images = String(values.image || '').split(',').map((x) => x.trim()).filter(Boolean);
        const lost = images.filter((rel) => path.isAbsolute(rel) || !sampleImage(projectDir, rel));
        if (lost.length) { console.error(`Картинка не найдена: ${lost.join(', ')} — нужен PNG или JPG, путь от корня проекта ${projectDir}`); return 1; }
        const r = setCard(data, rest[0], { title: values.title, now: values.now, after: values.after, why: values.why, priority: values.priority, effect: values.effect, images }, now);
        if (r.error) { console.error(`${rest[0] || '(номер не указан)'}: ${r.error}`); return 1; }
        saveIdeas(p, data); log(`${r.idea.id}: карточка готова`); return 0;
      }
      if (sub === 'add') {
        try {
          const it = addIdea(data, { title: values.title, benefit: values.benefit, how: values.how || '', source: values.source, ref: values.ref || '', size: values.size, needsOwner: values['needs-owner'] || '', newArguments: values['new-arguments'] || '', differs: values.differs || '', now, runId: runIdEnv });
          saveIdeas(p, data); log(`${it.id} добавлено в предложения`); return 0;
        } catch (e) { console.error(e.message); return 1; }
      }
      if (sub === 'set') {
        // Решение по предложениям — владельца в сессии: в прогоне команды (MCFLY_RUN_ID задаёт runner) запрещено.
        if (runIdEnv) { console.error('Решение по предложениям принимает владелец в сессии: в прогоне команды ideas set запрещён'); return 1; }
        const to = rest[1]; if (!['proposed', 'taken', 'rejected', 'done'].includes(to)) { console.error('Статус: proposed | taken | rejected | done'); return 1; }
        const r = transitionIdea(data, rest[0], to, { actor: 'session', note: values.note || '', now });
        if (!r.idea || r.error) { console.error(`${rest[0] || '(номер не указан)'}: ${r.error}`); return 1; }
        saveIdeas(p, data); log(`${r.idea.id}: ${IDEA_STATUS_RU[to]}`); return 0;
      }
      if (sub === 'done') {
        // 0.15.5: закрыть взятый пункт по изменению из архива — можно и команде в прогоне: доказательство — само изменение
        if (!values.change) { console.error('Нужно завершённое изменение: mcfly ideas done <Iн> --change <имя>'); return 1; }
        // 0.23.8 (F48): несколько пунктов через запятую, как у approval request --idea; ошибка в одном — не сохраняется ничего
        const ids = [...new Set(String(rest[0] || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean))];
        if (!ids.length) { console.error('(номер не указан): такого предложения нет'); return 1; }
        const closed = []; const already = [];
        for (const id of ids) {
          const r = closeIdeaByChange(data, id, values.change, p.openspecChanges, now, cfg);
          // 0.24.4 (F65): пункт уже закрыт тем же изменением (сверка архива) — не ошибка
          if (r.error === 'уже сделано' && r.idea?.change === values.change) { already.push(r.idea); continue; }
          if (!r.idea || r.error) { console.error(`${id}: ${r.error}${ids.length > 1 ? ' — ни один пункт не закрыт' : ''}`); return 1; }
          closed.push(r.idea);
        }
        saveIdeas(p, data); for (const x of closed) log(`${x.id}: сделано (${x.change})`); for (const x of already) log(`${x.id}: уже сделано (${x.change})`); return 0;
      }
      if (sub === 'first') {
        // 0.16.0: порядок очереди — решение владельца, в прогоне команды запрещено
        if (runIdEnv) { console.error('Порядок очереди задаёт владелец: в прогоне команды ideas first запрещён'); return 1; }
        const r = markFirst(data, rest[0], now);
        if (!r.idea || r.error) { console.error(`${rest[0] || '(номер не указан)'}: ${r.error}`); return 1; }
        saveIdeas(p, data); log(`${r.idea.id}: первым в очереди на план`); return 0;
      }
      if (sub === 'hold') {
        // 0.24.0 (F56, F11, F60): вернуть владельцу взятый пункт без плана — можно и команде в прогоне: решение остаётся за владельцем
        const r = holdIdea(data, rest[0], values.note, { now, runId: runIdEnv });
        if (!r.idea || r.error) { console.error(`${rest[0] || '(номер не указан)'}: ${r.error}`); return 1; }
        saveIdeas(p, data); log(`${r.idea.id}: возвращён владельцу — в сводке кнопки «всё равно делать» и «закрыть без работы»; в прогоне не планируйте`); return 0;
      }
      if (sub === 'archive') {
        // 0.27.0 (F77): решённые пункты старше N дней — в mcfly/ideas-archive.yaml; прогон делает это сам по ideas.archive_days
        const days = values.days != null ? Number(values.days) : cfg.ideas.archive_days;
        if (!(Number.isInteger(days) && days >= 1)) { console.error('Нужно число дней от 1: mcfly ideas archive --days 14 (или ideas.archive_days в mcfly/config.yaml)'); return 1; }
        if (values['dry-run']) { const m = archivable(data, days, now); log(m.length ? `Ушло бы в архив: ${m.length} (решены раньше, чем ${days} дн. назад): ${m.map((x) => x.id).join(', ')}` : `Решённых пунктов старше ${days} дн. нет`); return 0; }
        const moved = archiveIdeas(p, data, days, now);
        log(moved.length ? `В архив (mcfly/ideas-archive.yaml): ${moved.length}; в списке осталось ${data.ideas.length}, в архиве ${data.archived.length}` : `Решённых пунктов старше ${days} дн. нет — список не изменён`);
        return 0;
      }
      if (sub === 'pause' || sub === 'unpause') {
        // 0.28.0: пауза темы — решение владельца: в прогоне команды запрещено
        if (runIdEnv) { console.error('Темы на паузу ставит владелец: в прогоне команды ideas pause и unpause запрещены'); return 1; }
        const ids = [...new Set(rest.slice(sub === 'pause' ? 1 : 0).join(',').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean))];
        if (sub === 'pause') {
          const r = pauseIdeas(data, cfg, String(rest[0] || ''), ids);
          if (r.error) { console.error(`${r.error}. Пример: mcfly ideas pause <тема> I12,I15`); return 1; }
          saveIdeas(p, data); log(`На паузе «${rest[0]}»: ${r.done.map((x) => x.id).join(', ')} — не показываются и не планируются, пока тема есть в ideas.paused`); return 0;
        }
        if (!ids.length && !values.topic) { console.error('Что снять: mcfly ideas unpause I12,I15 или mcfly ideas unpause --topic <тема>'); return 1; }
        const done = unpauseIdeas(data, { topic: values.topic || '', ids });
        if (!done.length) { log('Пунктов с такой пометкой нет — список не изменён'); return 0; }
        saveIdeas(p, data); log(`Пауза снята: ${done.map((x) => x.id).join(', ')}`); return 0;
      }
      console.error('mcfly ideas list | show | add | card | set | done | first | hold | archive | pause | unpause'); return 1;
    }
    case 'question': {
      const data = loadQuestions(p);
      if (sub === 'add') {
        const q = addQuestion(data, { category: values.category, text: values.text, defaultAnswer: values.default, hours: values.hours ? Number(values.hours) : undefined, now, runId: runIdEnv }, cfg);
        saveQuestions(p, data); appendMetric(p, { type: 'event', at: now.toISOString(), run_id: runIdEnv, key: 'escalations', value: 1 });
        log(`${q.id} зарегистрирован (категория ${q.category}, срок ${fmtShort(new Date(q.deadline_at))}). ${autoDefault(cfg, q.category) ? 'Продолжайте по ответу по умолчанию.' : `Категория ${q.category} без ответа по умолчанию: остановитесь и ждите решения человека.`}`); return 0;
      }
      if (sub === 'list') { for (const x of data.questions) log(`${x.id} [${x.category}] ${x.status}: ${x.text}${x.answer ? ' → ' + x.answer : ''}`); return 0; }
      if (sub === 'expire') { const d = expireQuestions(data, cfg, now); saveQuestions(p, data); log(`Закрыто по умолчанию: ${d.length}`); return 0; }
      break;
    }
    case 'approval': {
      const changes = listChanges(p.openspecChanges);
      if (sub === 'list') { for (const c of changes) log(`${c.name}: ${c.mcfly.approval || 'не запрошено'} (${c.mcfly.category || '-'})`); return 0; }
      const c = changes.find((x) => x.name === rest[0]);
      if (!c) { console.error(`Изменение не найдено: ${rest[0] || '(имя не указано)'}`); return 1; }
      // 0.31.0 (F95, F99, F100): одобренный владельцем план изменился для него — check, hold и request возвращают его владельцу
      const diff = ['check', 'hold', 'request'].includes(sub) ? planChange(projectDir, c) : { changed: [], known: false };
      if (diff.error) { console.error(`${c.name}: ${diff.error}`); return 1; }
      if (diff.changed.length) {
        const r = returnPlan(projectDir, c, diff, values.note || '', now);
        if (r.error) { console.error(`${c.name}: ${r.error}`); return 1; }
        appendText(p.answers, `\n## ${fmtLocal(now)} — ${c.name} возвращено на одобрение владельца\n${r.change.mcfly.note}\n`);
        const files = [path.relative(projectDir, path.join(c.dir, '.openspec.yaml')), ...r.files];
        const said = `${c.name}: план изменился после одобрения владельца (${diff.changed.join(', ')}) — ждёт его кнопки. Не реализуйте и не сливайте его до одобрения.${r.files.length ? ' Текст плана перенесён из ветки в main: владелец видит план из main.' : ''} Закоммитьте в main: ${files.join(', ')}.${values.note ? '' : ` Напишите владельцу, что именно изменилось: mcfly approval hold ${c.name} --note "<одной фразой, на «вы»>".`}`;
        if (sub === 'check') { console.error(said); return 1; }
        log(said); return 0;
      }
      if (sub === 'request') {
        const category = values.category || 'spec';
        if (!isCategory(cfg, category)) { console.error(`Неизвестная категория "${category}". Допустимо: ${Object.keys(cfg.escalation.categories).join(', ')}`); return 1; }
        // 0.11.0: при описании продукта владелец одобряет план по образцам — без раздела с образцами (или строки «Снаружи ничего
        // не меняется») план не принимается: 15.11 дизайнера не вызвали ни разу, в том числе для ответа бота с кнопкой
        if (hasProduct(p) && !/^##\s+Как это будет выглядеть\s*$/im.test(c.proposal || '')) {
          console.error(`В плане ${c.name} нет раздела «## Как это будет выглядеть». Если изменение меняет то, что человек видит или нажимает (сообщения и кнопки бота — тоже), лид вызывает mcfly:designer, и тот добавляет образцы; если нет — добавьте в proposal.md этот раздел с одной строкой «Снаружи ничего не меняется». Потом запросите одобрение снова.`); return 1;
        }
        // 0.20.0: HTML-образцы без картинок — снимаем сами (только недостающие); сбой — предупреждение, не отказ
        // 0.20.1: без тёмной при samples.dark: false; план уже ссылается на картинки — доснимаем только их
        { const { sampleFiles, keepReferenced } = await import('./shoot.js'); const list = sampleFiles(projectDir, c.name, { dark: cfg.samples.dark });
          const refs = proposalSamples(c).flatMap((x) => x.images).map((img) => path.resolve(projectDir, img));
          const files = list.error ? [] : keepReferenced(list.files, refs);
          if (files.length) {
            const r = await shootSamples(cfg, files, { onlyMissing: true });
            if (r.error) log(`⚠ Картинки не сняты: ${r.error}`);
            else {
              if (r.shot.length) log(`Снято: ${r.shot.map((f) => path.basename(f)).join(', ')} — допишите в proposal.md строки «Картинка: <путь>», если их нет.`);
              for (const f of r.failed) log(`⚠ Картинка не снята (${path.basename(f.file)}): ${f.error}`);
            }
          } }
        // 0.19.0: образцы владелец смотрит картинками — без них покажутся текстом; не отказ, а напоминание дизайнеру
        // 0.19.1: образцам вывода терминала (```console) картинка не нужна — о них не напоминаем
        // 0.25.0 (F66): план дописывает разросшееся требование — предупреждение (не отказ): предложить общее правило вместо ещё одного случая
        { const big = oversizeInChange(c, projectDir, cfg);
          for (const r of big.reqs) log(`⚠ Требование «${r.name}» (${r.area}) после плана — ${r.chars} знаков, предел ${cfg.specs.requirement_max}. Не дописывайте ещё один случай: перечни форм — в таблицу примеров в тестах, в требовании — общее правило; если правило разрослось — предложите пересмотр отдельным пунктом.`);
          for (const f of big.files) log(`⚠ Файл требований ${f.area} уже ${f.kb} КБ, предел ${cfg.specs.file_max_kb}: дописывайте короче, разросшиеся требования — на пересмотр.`); }
        { const samples = proposalSamples(c); if (samples.some((x) => !x.terminal) && !samples.some((x) => x.images.length)) log('⚠ У образцов нет картинок: владелец увидит их текстом. Добавьте под образцами строки «Картинка: <путь>» (сообщения бота — по шаблону mcfly samples template). Образец вывода в терминале — блок ```console, ему картинка не нужна.');
          // 0.23.14 (F62): ненайденная картинка — владелец увидит образец текстом; говорим, какая
          for (const rel of [...new Set(samples.flatMap((x) => x.images))]) if (!sampleImage(projectDir, rel)) log(`⚠ Картинка не найдена: ${rel} — нужен PNG или JPG внутри проекта, строка «Картинка: <путь>» под блоком образца.`); }
        // 0.19.1: openspec archive ищет заголовки «## Why» и «## What Changes» дословно; без них предупреждает на каждом изменении,
        // и настоящие предупреждения теряются в этом шуме
        { const miss = ['Why', 'What Changes'].filter((h) => !new RegExp(`^##\\s+${h}\\s*$`, 'im').test(c.proposal || ''));
          if (miss.length) log(`⚠ В proposal.md нет ${miss.map((h) => `«## ${h}»`).join(' и ')}: openspec archive будет предупреждать. Назовите так разделы «зачем» и «что меняется» (текст в них — по-русски).`); }
        // 0.28.5 (F19): код вне openspec в коммитах плана уже в main — такой план ждёт владельца, ревьюер проверяет и этот код
        // 0.28.9: git не ответил — прежняя пометка остаётся, не снимается
        const planCode = planCodeFiles(projectDir, c.name) ?? (c.mcfly.plan_code || []);
        const planCodeMsg = planCode.length ? ` В коммите плана правка кода (${planCode.join(', ')}) — она уже в main, до разработчика и ревью: план ждёт кнопки владельца, ревьюер проверит и её.` : '';
        // 0.31.3 (F102): доделка по пункту «в списке», который завела команда, — пункт закроется вместе с ней
        let linkIdeas = () => {};
        if (values.followup != null && values.idea) {
          const idata = loadIdeas(p); if (idata.error) { console.error(idata.error); return 1; }
          const ids = [...new Set(String(values.idea).split(',').map((x) => x.trim().toUpperCase()).filter(Boolean))];
          if (!ids.length) { console.error('(номер не указан): такого предложения нет'); return 1; }
          const parent = String(values.followup).trim();
          if (!/^[a-z0-9][a-z0-9-]*$/.test(parent) || !isArchived(p.openspecChanges, parent)) { console.error(`Доделка ${c.name} не принята: изменения ${parent || '(имя не указано)'} нет в архиве.`); return 1; }
          for (const id of ids) { const why = followupIdeaBlock(idata, id, cfg, now); if (why) { console.error(`${id}: ${why}`); return 1; } }
          // пункты — в изменении: «Закрыть без работы» закроет их вместе с планом
          Object.assign(c.mcfly, { idea: ids[0], ideas: ids });
          linkIdeas = () => { for (const id of ids) transitionIdea(idata, id, 'planned', { actor: 'followup', change: c.name, now }); saveIdeas(p, idata); };
        }
        if (planCode.length && values.followup != null) {
          linkIdeas();
          requestApproval(c, { category, priority: values.priority, now }); markPlanCode(c, planCode);
          appendMetric(p, { type: 'event', at: now.toISOString(), run_id: runIdEnv, key: 'changes_proposed', value: 1, change: c.name });
          log(`Одобрение запрошено: ${c.name} (доделка к ${String(values.followup || '').trim()}).${planCodeMsg}`); return 0;
        }
        if (values.followup != null) {
          // 0.17.0: доделка к завершённому изменению — без «Берём»: либо одобряется сразу по признакам плана, либо отказ
          // (тогда это обычное предложение в список). Одобрение молчанием для неё не запрашивается.
          const parent = String(values.followup || '').trim();
          const used = runIdEnv ? readMetrics(p).filter((m) => m.type === 'event' && m.key === 'changes_followup' && m.run_id === runIdEnv).length : 0;
          const block = followupBlock(c, cfg, { parentArchived: /^[a-z0-9][a-z0-9-]*$/.test(parent) && isArchived(p.openspecChanges, parent), used, category });
          if (block) { console.error(`Доделка ${c.name} не принята: ${block}. Удалите черновик изменения и оформите предложением — mcfly ideas add --source team …: владелец решит кнопкой «Берём».`); return 1; }
          { const nd = visibleNoDeltas(c); if (nd) { console.error(nd); return 1; } } // 0.20.2
          writeCategory(c, category);
          approveFast(c, `доделка к ${parent}${fastKind(c) === 'edit' ? ', правка существующего' : ', снаружи ничего не меняется'}`, now, { by: 'followup', followupOf: parent }); linkIdeas();
          const noSpecs = markNoSpecs(c); // 0.18.5: уборка без дельт проходит openspec validate --strict
          appendMetric(p, { type: 'event', at: now.toISOString(), run_id: runIdEnv, key: 'changes_followup', value: 1, change: c.name });
          appendText(p.answers, `\n## ${fmtLocal(now)} — ${c.name} одобрено сразу как доделка к ${parent}\n`);
          log(`Одобрено сразу: ${c.name} (доделка к ${parent}). Реализуйте её в этом же прогоне после задач владельца.${noSpecs ? ' Дельт спецификаций нет — mcfly поставил skip_specs: true; поведение не меняйте.' : ''}`); return 0;
        }
        let condense = null;
        if (values.condense != null) {
          // 0.26.0 (F66): план «сжать требование» — дельта убирает разросшееся требование и добавляет короткое; одобряет только владелец
          // 0.28.6 (F18): сжатие по взятому владельцем пункту — с --idea (и --part для части большого пункта); одобряет по-прежнему владелец
          if (values.followup != null) { console.error('--condense не сочетается с --followup: сжатие одобряет только владелец'); return 1; }
          const k = condenseCheck(c, projectDir, cfg, values.condense);
          if (k.error) { console.error(`${c.name}: ${k.error}`); return 1; }
          condense = { area: k.area, name: k.name, before: k.before, after: k.after, warnings: k.warnings };
        }
        if (condense && !values.idea) {
          const k = condense;
          requestApproval(c, { category, priority: values.priority, now, condense: { area: k.area, name: k.name, before: k.before, after: k.after } });
          markPlanCode(c, planCode);
          appendMetric(p, { type: 'event', at: now.toISOString(), run_id: runIdEnv, key: 'changes_proposed', value: 1, change: c.name });
          for (const w of k.warnings) log(`⚠ ${w}`);
          log(`Одобрение запрошено: ${c.name} — сжатие требования «${k.name}» (${k.area}): было ${k.before} знаков, станет ${k.after}. Одобряет только владелец; до одобрения не реализуйте.${planCodeMsg}`); return 0;
        }
        let idea = null; let ideas = []; let items = [];
        if (values.idea) {
          // План по пунктам списка (0.7.0): только по взятым владельцем пунктам; пункты становятся спланированными.
          // 0.15.5: пунктов может быть несколько (через запятую) — иначе второй пункт общего плана навсегда оставался «взято».
          const idata = loadIdeas(p); if (idata.error) { console.error(idata.error); return 1; }
          const ids = [...new Set(String(values.idea).split(',').map((x) => x.trim().toUpperCase()).filter(Boolean))];
          const found = ids.map((id) => [id, findIdea(idata, id)]);
          // 0.18.8: --part — план одной части большого пункта: годится и уже спланированный (по прошлой части) пункт
          const okStatus = values.part ? ['taken', 'planned'] : ['taken'];
          // 0.19.2: повторный запрос того же плана (например, после правки образцов) — пункт уже спланирован этим же изменением
          const same = (it) => it?.status === 'planned' && (it.change === c.name || (it.parts || []).includes(c.name));
          if (found.length && found.every(([, it]) => same(it))) {
            const st = c.mcfly.approval;
            if (st === 'rejected') { console.error(`${c.name} отклонён владельцем — повторно не запрашивается; решение по нему — в сессии владельца.`); return 1; }
            if (st === 'approved') { log(`${c.name} уже одобрен (${c.mcfly.by || 'владелец'}) — повторный запрос не нужен: образцы и картинки бот берёт из proposal.md в момент показа.`); return 0; }
          }
          const bad = found.find(([, it]) => !it || it.by_followup || !(okStatus.includes(it.status) || same(it)));
          if (!ids.length || bad) {
            const hint = bad?.[1]?.status === 'planned' ? ` — если это следующая часть большого пункта, добавьте --part: mcfly approval request ${c.name} --idea ${bad[0]} --part` : '';
            console.error(`${bad ? bad[0] : '(номер не указан)'} не взят владельцем (статус: ${bad?.[1] ? IDEA_STATUS_RU[bad[1].status] || bad[1].status : 'нет такого'})${hint}`); return 1;
          }
          // 0.20.2: план пройдёт быстрым путём — правка видимого без дельт отклоняется до того, как пункт станет «спланировано»
          { const nd = fastTrackBlock(c, found.map(([, it]) => it), cfg, category) ? '' : visibleNoDeltas(c); if (nd) { console.error(nd); return 1; } }
          for (const [, it] of found) { if (same(it)) continue; if (values.part) planIdeaPart(idata, it.id, c.name, now); else transitionIdea(idata, it.id, 'planned', { actor: 'team', change: c.name, now }); }
          saveIdeas(p, idata); items = found.map(([, it]) => it); ideas = items.map((it) => it.id); idea = ideas[0];
        }
        // 0.16.0: пункт, который владелец поднял «вперёд», — его план первым в очереди, если приоритет не задан явно
        const priority = values.priority ?? (items.some((it) => it.first_at) ? firstPriority(changes, c) : undefined);
        requestApproval(c, { category, priority, now, idea, ideas, ...(condense ? { condense: { area: condense.area, name: condense.name, before: condense.before, after: condense.after } } : {}) }); appendMetric(p, { type: 'event', at: now.toISOString(), run_id: runIdEnv, key: 'changes_proposed', value: 1, change: c.name });
        // 0.16.0, быстрый путь: небольшой взятый пункт без видимых изменений одобряется сразу — по признакам плана, а не по слову команды
        markPlanCode(c, planCode);
        const block = condense ? 'сжатие требования' : planCode.length ? 'в коммите плана правка кода' : items.length ? fastTrackBlock(c, items, cfg, category) : 'план не по взятому пункту';
        const noSpecs = items.length && !condense ? markNoSpecs(c) : false; // 0.19.2: план по пункту «снаружи ничего не меняется» без дельт
        // 0.26.4: «тихий» план по пункту может давать уже существующий ответ в новом случае (F54) — не «поведение не меняйте»
        const noSpecsNote = noSpecs ? ' Дельт спецификаций нет — mcfly поставил skip_specs: true; требований не меняйте, поведение — только то, что названо в «Простыми словами».' : '';
        if (!block) {
          approveFast(c, `быстрый путь: ${ideas.join(', ')} — ${[...new Set(items.map((it) => it.size))].join('/')}, ${items.every((it) => it.revert_of) ? 'возврат по кнопке владельца' : fastKind(c) === 'edit' ? 'правка существующего' : 'снаружи ничего не меняется'}`, now);
          appendMetric(p, { type: 'event', at: now.toISOString(), run_id: runIdEnv, key: 'changes_fast', value: 1, change: c.name });
          appendText(p.answers, `\n## ${fmtLocal(now)} — ${c.name} одобрено сразу после «Берём» (быстрый путь, ${ideas.join(', ')})\n`);
          log(`Одобрено сразу: ${c.name} (быстрый путь). Реализуйте его в этом же прогоне, если лимит изменений не исчерпан.${noSpecsNote}`); return 0;
        }
        if (condense) {
          for (const w of condense.warnings) log(`⚠ ${w}`);
          log(`Одобрение запрошено: ${c.name} (${ideas.join(', ')}) — сжатие требования «${condense.name}» (${condense.area}): было ${condense.before} знаков, станет ${condense.after}. Одобряет только владелец; до одобрения не реализуйте.${planCodeMsg}`); return 0;
        }
        log(`Одобрение запрошено: ${c.name}. Человек увидит его в утренней сводке.${items.length && cfg.ideas.fast_sizes.length && !planCode.length ? ` Ждёт кнопки владельца: ${block}.` : ''}${planCodeMsg}${noSpecsNote}`); return 0; }
      // Решение человека сразу в истории; во время прогона HEAD под агентами не двигаем — метаданные закоммитит прогон.
      const commitMeta = (message) => {
        if (exists(p.lock)) { log('Не закоммичено: идёт прогон, метаданные одобрения закоммитит он.'); return 0; }
        const committed = commitPaths(projectDir, [path.relative(projectDir, path.join(c.dir, '.openspec.yaml'))], message);
        log(!committed.ok ? `Не закоммичено (закоммитит ближайший прогон): ${committed.error}` : committed.committed ? 'Закоммичено.' : 'Изменений нет, коммит не нужен.'); return 0;
      };
      if (sub === 'set') {
        // Одобрение — решение человека: в прогоне команды (MCFLY_RUN_ID задаёт runner) агенты только запрашивают его.
        if (runIdEnv) { console.error('Одобрение ставит только человек: в прогоне команды approval set запрещён, используйте mcfly approval request.'); return 1; }
        const st = rest[1]; if (!['approved', 'rejected'].includes(st)) { console.error('Статус: approved | rejected'); return 1; } setApproval(c, st, 'human-cli', values.note || '', now, { priority: values.priority }); log(`${c.name}: ${st}${values.priority ? ', приоритет ' + values.priority : ''}`);
        return commitMeta(`chore(${c.name}): одобрение человека — ${st}`); }
      if (sub === 'first') {
        // 0.16.0: порядок очереди — решение человека
        if (runIdEnv) { console.error('Порядок очереди задаёт владелец: в прогоне команды approval first запрещён.'); return 1; }
        const r = moveFirst(changes, c.name); if (r.error) { console.error(`${c.name}: ${r.error}`); return 1; }
        log(`${c.name}: первым в очереди (приоритет ${priorityOf(c)})`); return commitMeta(`chore(${c.name}): первым в очереди`);
      }
      if (sub === 'check') {
        // 0.16.2: перед реализацией и перед слиянием — одобрено ли изменение и не менялся ли план после быстрого одобрения
        if (isFastApproved(c) && !fastPlanIntact(c)) {
          holdApproval(c, 'план изменился после быстрого одобрения', now);
          appendText(p.answers, `\n## ${fmtLocal(now)} — ${c.name} возвращено на одобрение владельца\nплан изменился после быстрого одобрения\n`);
          console.error(`${c.name}: план изменился после быстрого одобрения — возвращено на одобрение владельца. Не реализуйте и не сливайте его.`); return 1;
        }
        if (c.mcfly.approval !== 'approved') { console.error(`${c.name}: не одобрено (${c.mcfly.approval || 'не запрошено'}) — не реализуйте и не сливайте его.`); return 1; }
        // 0.24.3 (F63): кем одобрено — по состоянию в main; .openspec.yaml в ветке change/<имя> может остаться старым
        log(`${c.name}: одобрено ${isFastApproved(c) ? `без владельца (${c.mcfly.by === 'followup' ? 'доделка' : 'быстрый путь'})` : 'владельцем'}, ${isFastApproved(c) || diff.known ? 'план не менялся' : 'менялся ли план, неизвестно: одобрен до mcfly 0.31.0'}.`); return 0;
      }
      if (sub === 'hold') {
        // 0.16.0: страховка быстрого пути — команда может только ужесточить: вернуть план на одобрение владельца
        // 0.24.3 (F63): ревьюер читал .openspec.yaml из ветки изменения — там ещё «by: followup», а владелец уже одобрил план в main
        // 0.31.0: план уже ждёт владельца — пояснение можно дописать
        if (c.mcfly.approval === 'pending' && c.mcfly.held && values.note) { holdApproval(c, values.note, now); log(`${c.name}: пояснение для владельца обновлено, план ждёт его одобрения.`); return commitMeta(`chore(${c.name}): пояснение к возврату`); }
        if (!isFastApproved(c)) { console.error(`${c.name}: вернуть на одобрение можно только план, одобренный без владельца (быстрый путь или доделка)${c.mcfly.approval === 'approved' ? `. Этот план одобрил владелец${diff.known ? ', для него в плане ничего не изменилось' : ''} — возвращать не нужно. Кем одобрено, показывает mcfly approval check <имя> (состояние в main); .openspec.yaml в ветке change/<имя> может быть старым` : ''}`); return 1; }
        holdApproval(c, values.note || '', now);
        appendText(p.answers, `\n## ${fmtLocal(now)} — ${c.name} возвращено на одобрение владельца\n${values.note || '(без причины)'}\n`);
        log(`${c.name}: ждёт одобрения владельца. Не реализуйте и не сливайте его до одобрения.`); return commitMeta(`chore(${c.name}): возвращено на одобрение`);
      }
      if (sub === 'pause' || sub === 'resume') {
        // 0.7.6: отложить одобренное изменение до даты — тоже решение человека; агенты пишут о стоп-условии в отчёте.
        if (runIdEnv) { console.error(`Откладывает только человек: в прогоне команды approval ${sub} запрещён — напишите о стоп-условии в отчёте.`); return 1; }
        if (sub === 'resume') { clearPause(c); log(`${c.name}: снова в работе`); return commitMeta(`chore(${c.name}): возвращено в работу`); }
        const until = String(values.until || ''); const d = new Date(`${until}T00:00:00`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(d.getTime())) { console.error('Нужна дата: --until ГГГГ-ММ-ДД'); return 1; }
        if (d <= now) { console.error(`Дата ${until} уже прошла: отложить можно только на будущее`); return 1; }
        if (c.mcfly.approval !== 'approved') { console.error(`${c.name} не одобрено: откладывать нечего`); return 1; }
        setPause(c, until, values.note || '', now); log(`${c.name}: отложено до ${until.split('-').reverse().join('.')}`);
        return commitMeta(`chore(${c.name}): отложено до ${until}`);
      }
      break;
    }
    case 'metric': {
      if (sub === 'add') {
        if (!values.key) { console.error('Нужен --key'); return 1; }
        // 0.7.6: «--key "tasks_done 7"» давал битое событие — ключ только из латиницы и «_», число отдельно в --value
        if (!/^[a-z_]+$/.test(values.key)) { console.error(`Ключ — латиница и «_»; число — в --value: mcfly metric add --key ${String(values.key).split(/\s+/)[0]} --value <n>`); return 1; }
        if (values.value != null && !Number.isFinite(Number(values.value))) { console.error('--value — число'); return 1; }
        appendMetric(p, { type: 'event', at: now.toISOString(), run_id: runIdEnv, key: values.key, value: values.value ? Number(values.value) : 1, change: values.change || '' }); log(`метрика ${values.key} записана`); return 0;
      }
      log(JSON.stringify(aggregate(readMetrics(p)), null, 2)); return 0;
    }
    case 'verdict': {
      if (sub !== 'add') break;
      const r = checkVerdict(p, { change: values.change, role: values.role, verdict: values.verdict, commit: values.commit, note: values.note, runId: runIdEnv }, now);
      if (r.error) { console.error(r.error); return 1; }
      log(printVerdict(r.rec)); return 0; // в файл пишет прогон, увидев этот ответ в потоке (verdicts.js, verdictWatch)
    }
    case 'telegram': {
      if (sub !== 'pair') break;
      const tg = createTelegram({ token: process.env[cfg.telegram.token_env] });
      log('Отправьте боту любое сообщение в Telegram. Жду до 60 секунд…');
      const state = loadState(p);
      const { messages, nextOffset } = extractMessages(await tg.getUpdates(state.telegram_offset || 0, 60), null);
      if (!messages.length) { console.error('Сообщений не получено. Проверьте токен и повторите.'); return 1; }
      const chatId = String(messages[messages.length - 1].chatId);
      const doc = YAML.parseDocument(readText(p.config, '')); doc.setIn(['telegram', 'chat_id'], chatId); writeText(p.config, doc.toString());
      if (nextOffset) { state.telegram_offset = nextOffset; saveState(p, state); }
      await tg.sendMessage(chatId, `mcfly подключён к проекту ${cfg.project}. Сюда будут приходить сводки, вопросы и запросы одобрения.`);
      log(`chat_id ${chatId} сохранён в mcfly/config.yaml`); return 0;
    }
    case 'action': {
      const { listActions, getAction, prepareAction, execAction, isTrusted, trustActions, actionFiles, actionCommandLines } = await import('./actions.js');
      const tty = !!(process.stdin.isTTY && process.stdout.isTTY);
      // Действия — решение владельца (прод, общая квота): в прогоне команды (MCFLY_RUN_ID задаёт runner) запуск запрещён.
      if (runIdEnv) { console.error('Действия запускает только владелец кнопкой в боте или из терминала: в прогоне команды mcfly action запрещён.'); return 1; }
      if (sub === 'list' || !sub) {
        const list = listActions(cfg);
        if (!list.length) log('Действий нет: раздел actions в mcfly/config.yaml.');
        else log(isTrusted(p, cfg) ? 'Раздел actions подтверждён владельцем.' : '⚠ Раздел actions не подтверждён — кнопки выключены. Проверьте команды ниже и выполните: mcfly action trust');
        for (const a of list) log(`${a.id}: ${a.title}${a.describe ? ` — ${a.describe}` : ''}${a.confirm ? '' : ' (без подтверждения)'}\n${actionCommandLines(a, cfg)}`);
        return 0;
      }
      if (sub === 'trust') {
        // Только живой терминал: агент (без TTY) не может подтвердить команды, которые сам же поправил.
        if (!tty) { console.error('mcfly action trust — только в терминале владельца (нужен интерактивный ввод).'); return 1; }
        const list = listActions(cfg);
        if (!list.length) { log('Действий нет: раздел actions в mcfly/config.yaml.'); return 1; }
        log('Команды, которые бот сможет запускать по кнопке (prepare и offer — без подтверждения):');
        for (const a of list) log(`\n${a.id} — ${a.title}${a.confirm ? '' : ' (без подтверждения)'}\n${actionCommandLines(a, cfg)}`);
        const files = actionFiles(cfg, p.projectDir);
        if (files.length) log(`\nПодтверждается и содержимое файлов (правка любого снова выключит кнопки):\n${files.map((f) => `  ${f}`).join('\n')}`);
        const { createInterface } = await import('node:readline/promises');
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        const answer = (await rl.question('\nПодтвердить эти команды? Напишите «да»: ')).trim().toLowerCase(); rl.close();
        if (answer !== 'да') { log('Не подтверждено, кнопки остаются выключенными.'); return 1; }
        trustActions(p, cfg); log('Подтверждено. Любая правка раздела actions снова выключит кнопки до mcfly action trust.'); return 0;
      }
      const a = getAction(cfg, rest[0]);
      if (!a) { console.error(`Действие не найдено: ${rest[0] || '(имя не указано)'}. Список: mcfly action list`); return 1; }
      const token = process.env[cfg.telegram.token_env];
      const tg = token && cfg.telegram.chat_id ? createTelegram({ token }) : null;
      // без Telegram итог печатается: служебные prepare/exec тогда видны хотя бы в журнале launchd
      const send = async (text, keyboard) => { if (tg) await tg.sendMessage(cfg.telegram.chat_id, text, { html: true, keyboard }); else log(htmlToPlain(text)); };
      if (sub === 'prepare') { const r = await prepareAction({ p, cfg, id: a.id, send, ticket: values.ticket }); return r.status === 'ok' ? 0 : 1; }
      if (sub === 'exec') { const r = await execAction({ p, cfg, id: a.id, send, ticket: values.ticket }); return r.status === 'ok' ? 0 : 1; }
      if (sub === 'run') {
        if (!tty) { console.error('mcfly action run — только в терминале владельца; из бота — кнопкой «🛠 Действия».'); return 1; }
        if (a.confirm && !values.yes) { log(`${a.title}${a.describe ? ` — ${a.describe}` : ''}\nКоманда: ${a.run}\nДобавьте --yes, чтобы выполнить.`); return 1; }
        const r = await execAction({ p, cfg, id: a.id, send, interactive: true, echo: (l) => log(l) });
        log(`Итог: ${r.status}${r.code != null ? ` (код ${r.code})` : ''}`);
        return r.status === 'ok' ? 0 : 1;
      }
      break;
    }
    case 'samples': {
      if (sub === 'shoot') {
        // 0.20.0: картинки образцов снимает сам mcfly (Chrome без окна) — в каталоге, где работает агент (его worktree)
        if (!rest[0]) { console.error('mcfly samples shoot <изменение> [--light] [--project <каталог>]'); return 1; }
        const { sampleFiles } = await import('./shoot.js');
        const base = hereDir(values, projectDir);
        // безопасность: --project только этого же репозитория — иначе настройки (samples.browser) пришли бы из чужого каталога
        const mine = gitCommon(process.cwd());
        if (values.project ? (!mine || gitCommon(base) !== mine) : (mine && gitCommon(base) !== mine)) { console.error(`--project ${values.project}: каталог другого репозитория — снимаю только в своём проекте или его worktree`); return 1; }
        // 0.20.1: --light или samples.dark: false — только светлая тема
        const list = sampleFiles(base, rest[0], { dark: cfg.samples.dark && !values.light }); if (list.error) { console.error(list.error); return 1; }
        const r = await shootSamples(cfg, list.files, { onlyMissing: false });
        if (r.error) { console.error(r.error); return 1; }
        if (r.shot.length) log(`Снято: ${r.shot.map((f) => path.basename(f)).join(', ')}. В proposal.md под каждым образцом — строки «Картинка: ${path.relative(base, path.dirname(r.shot[0]))}/<файл>».`);
        for (const f of r.failed) console.error(`Не снято ${path.basename(f.file)}: ${f.error}`);
        return r.failed.length ? 1 : 0;
      }
      // 0.19.0: шаблон «чат Telegram» для картинок образцов: копия в проект, своя правка не перезаписывается
      if (sub !== 'template') { console.error('mcfly samples template | shoot <изменение>'); return 1; }
      const rel = path.join('design', 'samples', 'telegram-chat.html'); const dst = path.join(projectDir, rel);
      if (fs.existsSync(dst)) { log(`Уже есть: ${rel}`); return 0; }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(MCFLY_ROOT, 'templates', 'design', 'telegram-chat.html'), dst);
      log(`Шаблон: ${rel}`);
      log('Скопируй его под образец (design/samples/<изменение>/NN.html), впиши текст у метки ТЕКСТ и кнопки у метки КНОПКИ, сними картинки командой mcfly samples shoot <изменение> (NN-light.png и NN-dark.png), а в proposal.md под образцом добавь строки «Картинка: <путь>».');
      return 0;
    }
    case 'trust': {
      // 0.22.0: подтверждение run.allow и stand.command — только живой терминал владельца, агент без TTY подтвердить не может
      const { trustedCommands, hasCommands, commandsTrusted, trustCommands } = await import('./trust.js');
      const t = trustedCommands(cfg);
      if (!hasCommands(cfg)) { log('Подтверждать нечего: run.allow, stand.command, env.allow и run.extra_args пусты, режим и программы — стандартные.'); return 0; }
      log(`Разрешённые команды прогона (run.allow):${t.allow.length ? `\n${t.allow.map((r) => `  ${r}`).join('\n')}` : ' нет'}\nКоманда стенда (stand.command): ${t.stand || 'нет'}${t.env ? `\nПеременные mcfly/.env сверх стандартных (env.allow): ${t.env.join(', ')} — mcfly передаст их claude прогона, стенду, эмулятору и git` : ''}\nДополнительные флаги claude (run.extra_args): ${t.extra_args.join(' ') || 'нет'}${t.mode ? `\nРежим разрешений без проверок: ${t.mode}` : ''}${Object.keys(t.bins).length ? `\n⚠ Свои программы и роль вместо стандартных — проверьте пути:\n${Object.entries(t.bins).map(([k, v]) => `  run.${k}: ${k === 'lead_agent' ? v : path.resolve(projectDir, v)}${k !== 'lead_agent' && path.resolve(projectDir, v).startsWith(path.resolve(projectDir) + path.sep) ? ' (внутри проекта — агенты могут его поменять)' : ''}`).join('\n')}` : ''}`);
      if (commandsTrusted(projectDir, cfg)) { log('Уже подтверждено.'); return 0; }
      if (!(process.stdin.isTTY && process.stdout.isTTY)) { console.error('mcfly trust — только в терминале владельца (нужен интерактивный ввод).'); return 1; }
      const { createInterface } = await import('node:readline/promises');
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = (await rl.question('\nПодтвердить? Напишите «да»: ')).trim().toLowerCase(); rl.close();
      if (answer !== 'да') { log('Не подтверждено — настройки не действуют.'); return 1; }
      trustCommands(projectDir, cfg, now); log('Подтверждено. Любая правка этих настроек (run.allow, stand.command, env.allow, run.extra_args, режим, программы, роль лида) снова выключит их до mcfly trust.'); return 0;
    }
    case 'dweller': {
      // 0.23.0 (F28): житель — просьба владельца и отметка о сделанном проходе (лид после mcfly:dweller)
      const { dwellerRequest, dwellerDone, dwellerDue } = await import('./dweller.js');
      if (sub === 'request') { dwellerRequest(p, values.text || '', now); log('Ближайший прогон проживёт продукт (mcfly:dweller).'); return 0; }
      if (sub === 'done') { dwellerDone(p, now); log('Проход жителя отмечен.'); return 0; }
      if (sub === 'status' || !sub) { const d = dwellerDue(p, cfg); log(d ? `Житель нужен: ${d.why === 'owner' ? 'просьба владельца' : `${d.runs} удачных прогонов с прошлого прохода`}.` : 'Житель пока не нужен.'); return 0; }
      console.error('mcfly dweller request [--text "что посмотреть"] | done | status'); return 1;
    }
    case 'stand': {
      // 0.22.0 (F40): стенд для сверки вида — сервер из stand.command, запускает mcfly (субагенту фоновый запуск отклоняют)
      const { standStart, standStop } = await import('./stand.js');
      const { mainCheckout } = await import('./shift-git.js');
      const base = hereDir(values, projectDir);
      const mine = gitCommon(process.cwd());
      if (values.project ? (!mine || gitCommon(base) !== mine) : (mine && gitCommon(base) !== mine)) { console.error(`--project ${values.project}: каталог другого репозитория — стенд только из своего проекта или его worktree`); return 1; }
      const main = mainCheckout(base); const logsDir = paths(main).logs;
      // команда стенда — из config.yaml основного каталога и только подтверждённая владельцем (mcfly trust)
      const mcfg = loadConfig(paths(main).config);
      const { commandsTrusted, UNTRUSTED_COMMANDS } = await import('./trust.js');
      if (sub === 'start' && !commandsTrusted(main, mcfg)) { console.error(UNTRUSTED_COMMANDS); return 1; }
      // 0.23.4 (F44): стенд свой у каждого каталога работы — stop гасит только стенд этого каталога, соседей не трогает
      const others = (list) => (list.length ? ` Другие стенды не тронуты: ${list.map((s) => `${s.dir || '?'} (порт ${s.port})`).join(', ')}.` : '');
      if (sub === 'stop') { const r = standStop({ logsDir, dir: base }); log(`${r.stopped ? `Стенд каталога ${base} остановлен (процесс ${r.pid}).` : `Стенд из каталога ${base} не был запущен.`}${others(r.others)}`); return 0; }
      if (sub !== 'start') { console.error('mcfly stand start [--project <каталог>] | stop'); return 1; }
      const r = await standStart({ cfg: mcfg, dir: base, logsDir });
      if (r.error) { console.error(r.error); return 1; }
      log(`${r.already ? 'Стенд этого каталога уже запущен' : 'Стенд'}: ${r.url} (код из ${base}, журнал ${r.log}). Стенд свой у этого каталога: открывай в Playwright именно этот адрес, у других участников свои порты. Закончил — mcfly stand stop из этого же каталога.${(mcfg.stand.path || '/') === '/' ? ' Если экран без параметров входа не грузится — их задаёт владелец в stand.path (mcfly/config.yaml); скажи лиду, адрес из старых журналов не ищи.' : ''}`);
      return 0;
    }
    case 'emulator': {
      // 0.29.0 (F84): эмулятор Android — запускает mcfly (субагенту фоновый запуск отклоняют), свой у каждого каталога работы
      const { emulatorStart, emulatorStop, emulatorType, findSdk } = await import('./emulator.js');
      const { mainCheckout } = await import('./shift-git.js');
      const base = hereDir(values, projectDir);
      const mine = gitCommon(process.cwd());
      if (values.project ? (!mine || gitCommon(base) !== mine) : (mine && gitCommon(base) !== mine)) { console.error(`--project ${values.project}: каталог другого репозитория — эмулятор только из своего проекта или его worktree`); return 1; }
      const main = mainCheckout(base); const logsDir = paths(main).logs;
      const mcfg = loadConfig(paths(main).config);
      const others = (list) => (list.length ? ` Эмуляторы других каталогов не тронуты: ${list.map((e) => `${e.dir || '?'} (${e.serial})`).join(', ')}.` : '');
      if (sub === 'stop') { const r = emulatorStop({ logsDir, dir: base, sdk: findSdk({ mainDir: main }) }); log(`${r.stopped ? `Эмулятор каталога ${base} остановлен (${r.serial}).` : `Эмулятор из каталога ${base} не был запущен.`}${others(r.others)}`); return 0; }
      if (sub === 'type') {
        // 0.29.5 (F88): adb shell input text не печатает кириллицу — текст идёт через буфер обмена эмулятора
        const text = rest.join(' ');
        if (!text) { console.error('mcfly emulator type "<текст>" [--project <каталог>] — текст вставится в поле, где стоит курсор'); return 1; }
        const r = await emulatorType({ logsDir, dir: base, text, sdk: findSdk({ mainDir: main }) });
        if (r.error) { console.error(`${r.error}.`); return 1; }
        log(`Вставлено в поле с курсором на ${r.serial}: ${r.chars} знаков. Проверь экран — вставка идёт в позицию курсора и не заменяет текст поля.`); return 0;
      }
      if (sub !== 'start') { console.error('mcfly emulator start [--project <каталог>] | stop | type "<текст>"'); return 1; }
      const r = await emulatorStart({ cfg: mcfg, dir: base, mainDir: main, logsDir });
      if (r.error) { console.error(`${r.error}. Скажи лиду: это попадёт в отчёт.`); return 1; }
      log(`${r.already ? 'Эмулятор этого каталога уже запущен' : 'Эмулятор загружен'}: ANDROID_SERIAL=${r.serial} (${mcfg.emulator.avd}, журнал ${r.log}). Указывай его в adb (adb -s ${r.serial} …) и в сборке (ANDROID_SERIAL=${r.serial} ./gradlew …), чтобы не задеть подключённый телефон. Эмулятор свой у этого каталога; закончил — mcfly emulator stop из этого же каталога.`);
      return 0;
    }
    case 'worktree': {
      if (sub !== 'link') { console.error('mcfly worktree link'); return 1; }
      const { linkShared, unsharedDeps, pythonTestHint, localFiles } = await import('./worktree.js');
      const shared = cfg.worktree.shared;
      // 0.19.3: папки зависимостей основного каталога, которых нет в worktree.shared, — в worktree их не будет; настройку правит владелец
      const unshared = () => { const u = unsharedDeps(projectDir, shared); if (u.length) log(`⚠ В основном каталоге есть папки зависимостей, которых нет в worktree.shared: ${u.join(', ')} — в worktree их не будет. Нужно от человека: добавить нужные в worktree.shared (mcfly/config.yaml); до этого — передай лиду, какие проверки не запустились.`); };
      // 0.18.1: «где я» — --project или текущий каталог, но не MCFLY_PROJECT_DIR: runner кладёт туда основной каталог,
      // и из worktree агента команда отвечала «это основной каталог». --project с основным каталогом из worktree — тоже текущий.
      const { projectRoot } = await import('./shift-git.js');
      const cwd = fs.realpathSync(process.cwd());
      let top = fs.realpathSync(values.project ? path.resolve(values.project) : cwd);
      let mainDir = fs.realpathSync(projectRoot(top));
      if (top === mainDir && cwd !== mainDir && fs.realpathSync(projectRoot(cwd)) === mainDir) top = cwd;
      if (top === mainDir) { log('Это основной каталог проекта: общие папки здесь свои, ссылки не нужны. В worktree запускай из его каталога или с --project <каталог worktree>.'); return 0; }
      { const hint = pythonTestHint(mainDir, top); if (hint) log(hint); }
      let links = 0;
      // 0.28.11 (F86): файлы настроек машины вне git (android/local.properties) — ссылками всегда, без worktree.shared
      { const files = localFiles(mainDir).filter((f) => !shared.map((x) => x.trim().replace(/^\.\//, '').replace(/\/+$/, '')).includes(f));
        const lr = linkShared({ worktreeDir: top, mainDir, shared: files });
        if (lr.linked.length) log(`Подключены настройки машины (их нет в git): ${lr.linked.join(', ')}`);
        links += lr.linked.length + lr.present.length; }
      // 0.29.8 (F90): агенты считали, что ссылки мешают удалению копии, и удаляли её с --force (стирает и незакоммиченную работу)
      const removeHint = () => { if (links) log(`Копию удаляй обычным git worktree remove ${top}, без --force: ссылки спрятаны от git и удалению не мешают. Отказало — смотри git -C ${top} status --short: в копии осталась работа.`); };
      if (!shared.length) { log('Общих папок нет (worktree.shared пуст) — подключать нечего.'); unshared(); removeHint(); return 0; }
      const r = linkShared({ worktreeDir: top, mainDir, shared });
      if (r.linked.length) log(`Подключено: ${r.linked.join(', ')}`);
      if (r.present.length) log(`Уже есть: ${r.present.join(', ')}`);
      links += r.linked.length + r.present.length;
      unshared(); removeHint();
      if (r.missing.length) { console.error(`Нет в основном каталоге ${mainDir}: ${r.missing.join(', ')} — зависимости ставит лид или devops в основном каталоге; сообщи лиду.`); return 1; }
      return 0;
    }
    case 'finding': {
      // Находки для доработки самого mcfly (0.11.0): регистрируют агенты прогона и сессии, решает владелец
      const { loadFindings, saveFindings, addFinding, decideFinding, inboxPath, FINDING_STATUS_RU } = await import('./findings.js');
      if (cfg.findings.enabled === false) { console.error('Сбор находок выключен: findings.enabled в mcfly/config.yaml'); return 1; }
      const data = loadFindings(p); if (data.error) { console.error(data.error); return 1; }
      if (sub === 'list' || !sub) {
        if (!data.findings.length) log('Находок нет. Добавить: mcfly finding add --text "что не так в самом mcfly"');
        for (const x of data.findings) log(`${x.id} [${FINDING_STATUS_RU[x.status] || x.status}] ${x.text}${x.evidence ? ` — что видели: ${x.evidence}` : ''}`);
        return 0;
      }
      if (sub === 'add') {
        try {
          const it = addFinding(data, { text: values.text, evidence: values.evidence || '', source: runIdEnv ? 'run' : 'session', now, runId: runIdEnv });
          saveFindings(p, data); log(`${it.id} записана. Передавать ли её в доработку mcfly, решит владелец кнопкой в боте («находки»).`); return 0;
        } catch (e) { console.error(e.message); return 1; }
      }
      if (sub === 'send' || sub === 'drop') {
        // Передача — решение владельца: агент (в прогоне или сессии, без живого терминала) сам себе её не одобряет
        if (runIdEnv || !(process.stdin.isTTY && process.stdout.isTTY)) { console.error(`mcfly finding ${sub} — только владелец в терминале; в боте — кнопками в «находки».`); return 1; }
        const r = decideFinding(data, cfg, rest[0], sub, { now });
        if (!r.item || r.error) { console.error(`${rest[0] || '(номер не указан)'}: ${r.error}`); return 1; }
        saveFindings(p, data); log(sub === 'send' ? `${r.item.id} передана в ${inboxPath(cfg)}` : `${r.item.id} убрана`); return 0;
      }
      console.error('mcfly finding add | list | send | drop'); return 1;
    }
    case 'remind': {
      // Ставятся сообщением боту («напомни 19:00 …»); здесь — посмотреть и отменить.
      const { pendingReminders, cancelReminder, whenText } = await import('./reminders.js');
      if (sub === 'list' || !sub) {
        const list = pendingReminders(p);
        if (!list.length) log('Напоминаний нет. Поставить — в боте: «напомни 19:00 текст».');
        for (const r of list) log(`${r.id} — ${whenText(new Date(r.at), now)} (${fmtShort(new Date(r.at))}): ${r.text}`);
        return 0;
      }
      if (sub === 'rm') {
        if (runIdEnv) { console.error('Напоминания владельца отменяет только он: в прогоне команды mcfly remind rm запрещён.'); return 1; }
        const id = String(rest[0] || '').toUpperCase();
        if (!/^R\d+$/.test(id)) { console.error('Укажите номер: mcfly remind rm R3 (список — mcfly remind list)'); return 1; }
        const line = cancelReminder(p, id, now); log(line); return line.startsWith('✖️') ? 0 : 1;
      }
      break;
    }
    case 'video': {
      const { setupVideo, makeSummaryVideo, sendSummaryVideo, SOURCE_RU } = await import('./video.js');
      const { summaryData } = await import('./summary.js');
      if (sub === 'setup') { try { await setupVideo(cfg, { log }); return 0; } catch (e) { console.error(`Установка не удалась: ${e.message}`); return 1; } }
      if (sub === 'build') {
        const weekly = !!values.weekly;
        const mode = values.director ?? cfg.video.director;
        if (!['off', 'on', 'review'].includes(mode)) { console.error('--director: off (сцены из кода), on (режиссёр) или review (режиссёр и зритель)'); return 1; }
        const data = weekly ? (await import('./weekly.js')).weeklyData(p, cfg, { now }) : summaryData(p, cfg, { now, since: new Date(now.getTime() - 24 * 3600_000) });
        if (values.send) {
          const token = process.env[cfg.telegram.token_env];
          if (!token || !cfg.telegram.chat_id) { console.error('Telegram не настроен: нет токена или chat_id.'); return 1; }
          const { createTelegram } = await import('./telegram.js');
          return (await sendSummaryVideo(p, cfg, { data, tg: createTelegram({ token }), now, log, weekly, mode })).sent ? 0 : 1;
        }
        const r0 = await (async () => {
          try { return await makeSummaryVideo(p, cfg, { data, now, weekly, name: weekly ? 'preview-weekly' : 'preview', mode, log }); } catch (e) { console.error(`Ролик не собран: ${e.message}`); return null; }
        })();
        if (!r0) return 1;
        log(`Ролик: ${r0.file} (${r0.seconds} с, ${(r0.bytes / 1048576).toFixed(1)} МБ) · сцены: ${SOURCE_RU[r0.source]}${r0.workDir ? ` · рабочая папка режиссёра: ${r0.workDir}` : ''}`);
        return 0;
      }
      break;
    }
    case 'schedule': {
      const mcflyBin = path.join(MCFLY_ROOT, 'bin', 'mcfly');
      if (sub === 'install') {
        const { failed } = schedule.install(cfg, { projectDir, mcflyBin, logsDir: p.logs, dryRun: !!values['dry-run'], log });
        if (failed.length) console.error(`Не работают задания: ${failed.join(', ')}. Выполните mcfly schedule install ещё раз; проверка — mcfly schedule status.`);
        return failed.length ? 1 : 0;
      }
      if (sub === 'remove') { schedule.remove(cfg, { log }); return 0; }
      if (sub === 'status') { return schedule.status(cfg, { projectDir, mcflyBin, logsDir: p.logs, log }) ? 1 : 0; }
      break;
    }
  }
  console.error(`Неизвестная команда: ${[cmd, sub].filter(Boolean).join(' ')}\n`); log(HELP); return 1;
}

/** 0.20.0: каталог, где работает вызвавший: --project или git-корень текущего каталога (worktree агента), а не MCFLY_PROJECT_DIR. */
function hereDir(values, projectDir) {
  const start = values.project ? path.resolve(values.project) : process.cwd();
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: start, encoding: 'utf8' });
  return r.status === 0 ? fs.realpathSync(r.stdout.trim()) : (values.project ? start : projectDir);
}

function gitCommon(dir) {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: dir, encoding: 'utf8' });
  try { return r.status === 0 ? fs.realpathSync(r.stdout.trim()) : ''; } catch { return ''; }
}

/** 0.20.0: снять образцы браузером из настроек; { error } — браузер не найден. */
async function shootSamples(cfg, files, { onlyMissing }) {
  const { findBrowser, shootFiles } = await import('./shoot.js');
  const browser = findBrowser({ configured: cfg.samples.browser });
  if (!browser) return { error: `браузер не найден${cfg.samples.browser ? ` (samples.browser: ${cfg.samples.browser})` : ' — нужен Google Chrome или Chromium Playwright; путь можно задать в samples.browser'}` };
  return shootFiles(files, { browser, onlyMissing });
}
