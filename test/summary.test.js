import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { composeSummary, summaryKeyboard, htmlToPlain, sendSummary, techTail, plainWords, progressWords, changeTitle, reportSections } from '../src/summary.js';
import { paths, loadState } from '../src/state.js';
import { appendMetric } from '../src/metrics.js';
import { loadQuestions, addQuestion, saveQuestions } from '../src/questions.js';
import { listChanges, requestApproval, setApproval } from '../src/approvals.js';
import { cfg, bareProject, addChange, git, gitRepo, changeBranch } from './helpers.js';

const NOW = new Date(2026, 9, 1, 10, 30); const SINCE = new Date(2026, 8, 30, 10, 30);
const run = (p, over) => appendMetric(p, { type: 'run', mode: 'night', duration_ms: 3_300_000, ...over });
const report = (p, id, text) => { fs.mkdirSync(path.join(p.runs, id), { recursive: true }); fs.writeFileSync(path.join(p.runs, id, 'summary.md'), text); };
const compose = (p, c = cfg) => composeSummary(p, c, { now: NOW, since: SINCE });
// 0.9.0: технические данные — только в хвосте для терминала
const tail = (p, c = cfg, since = SINCE) => techTail(p, c, { since });
const noBlocks = (html) => { assert.doesNotMatch(html, /<blockquote|Отчёт \d\d:\d\d|📊|Ещё отчётов|mcfly\/runs/, 'в сводке нет блоков «Отчёт» и метрик'); };

test('сводка: сначала то, что нужно от человека, с номерами', () => {
  const dir = bareProject(); const p = paths(dir);
  const data = loadQuestions(p); addQuestion(data, { category: 'spec', text: 'Кэш в git?', defaultAnswer: 'оставить', now: new Date(2026, 9, 1, 9, 0) }, cfg); saveQuestions(p, data);
  addChange(dir, 'fix-x', { proposal: '# fix-x\n\nМелочи ревью.\n' }); requestApproval(listChanges(p.openspecChanges)[0], { now: new Date(2026, 9, 1, 9, 0) });
  run(p, { id: '20261001-0926', slot: null, mode: 'day', started_at: new Date(2026, 9, 1, 9, 26).toISOString(), status: 'ok', cost_usd: 4.43, turns: 25 });
  report(p, '20261001-0926', '# Прогон\n## Сделано\n- llm-adaptation: 10/10\n## Нужно от человека\n- Запустить eval 1.2.0 и утвердить стиль\n## План\n- …\n');
  const html = compose(p);
  assert.match(html, /^☀️ <b>demo<\/b> · 01\.10/);
  const need = html.indexOf('🙋'); assert.ok(need > 0 && need < html.indexOf('🌙'), 'блок «Нужно от вас» идёт перед прогонами');
  assert.match(html, /<b>🙋 Нужно от вас \(3\)<\/b>/);
  assert.match(html, /1\. Вопрос <b>Q1<\/b>: Кэш в git\? — по умолчанию «оставить», срок 02\.10/);
  assert.match(html, /2\. Одобрить <b>план<\/b>: Мелочи ревью\. \(авто-одобрение 01\.10 13:00\)\n/);
  assert.match(html, /3\. Запустить eval 1\.2\.0 и утвердить стиль/);
  assert.match(html, /⏳ «Мелочи ревью» — ждёт одобрения/);
  assert.doesNotMatch(html, /fix-x/, 'служебного имени изменения в тексте нет');
});
test('сводка: ничего не нужно — одна строка', () => {
  const p = paths(bareProject());
  assert.match(compose(p), /От вас ничего не нужно/);
});
test('сводка: прогоны по строке со значком, причина по-человечески, пропущенный слот', () => {
  const p = paths(bareProject());
  run(p, { id: '20261001-0000', slot: '00:00', started_at: new Date(2026, 9, 1, 0, 0).toISOString(), status: 'network', note: 'Failed to authenticate. API Error: 403 Request not allowed; репортёр не написал отчёт, записана авто-сводка' });
  run(p, { id: '20261001-0926', slot: null, mode: 'day', started_at: new Date(2026, 9, 1, 9, 26).toISOString(), status: 'ok', cost_usd: 4.43, turns: 25 });
  const html = compose(p);
  assert.match(html, /❌ 00:00 — не состоялся: не было связи с Claude \(проверьте VPN и интернет\)\n/);
  assert.match(html, /💤 04:00 — пропущен: Mac спал или был выключен/);
  assert.match(html, /✅ 09:26 — прошёл успешно, 55 мин\n/);
  assert.doesNotMatch(html, /авто-сводка|репортёр не написал|Failed to authenticate|403/);
  assert.doesNotMatch(html, /\$|ходов/, 'стоимость и ходы — не в сводке');
  // стоимость и ходы — в хвосте для терминала
  const t = tail(p);
  assert.match(t, /^20261001-0926: ok, 25 ходов, ~\$4\.43, 55 мин$/m);
  assert.match(t, /^20261001-0000: network, 55 мин$/m);
  assert.match(t, /^За период: нет событий; прогонов 2 \(успешных 1, без связи 1\), ~\$4\.43$/m);
});
test('0.9.0: строка прогона — статус словами без текста ошибки; ошибка и попытки — в techTail', () => {
  const p = paths(bareProject());
  const at = (h) => new Date(2026, 9, 1, h, 0).toISOString();
  run(p, { id: '20261001-0000', slot: '00:00', started_at: at(0), status: 'error', note: 'boom <b>; хвост', attempts: 3 });
  run(p, { id: '20261001-0400', slot: '04:00', started_at: at(4), status: 'quota' });
  run(p, { id: '20261001-0500', slot: null, started_at: at(5), status: 'timeout' });
  run(p, { id: '20261001-0600', slot: null, started_at: at(6), status: 'locked' });
  const html = compose(p);
  assert.match(html, /❌ 00:00 — сорвался из-за сбоя\n⏸ 04:00 — остановлен: кончился лимит подписки\n⏱ 05:00 — остановлен: не уложился в отведённое время\n🔒 06:00 — не запускался: шёл другой прогон\n/);
  assert.doesNotMatch(html, /boom|попыток|55 мин/, 'ни ошибки, ни попыток; длительность — только у успешного');
  const t = tail(p);
  assert.match(t, /^20261001-0000: error: boom <b>, 55 мин, попыток 3$/m);
  assert.match(t, /^За период: нет событий; прогонов 4 \(остановлено по лимиту подписки 1, не уложилось во время 1, сорвалось 1, не запускалось 1\), ~\$0$/m);
});
test('0.9.0: runsByStatus — частые статусы первыми', () => {
  const p = paths(bareProject());
  ['quota', 'ok', 'quota'].forEach((status, i) => run(p, { id: `20261001-0${i}00`, started_at: new Date(2026, 9, 1, i, 0).toISOString(), status }));
  assert.match(tail(p), /прогонов 3 \(остановлено по лимиту подписки 2, успешных 1\)/);
});
test('сводка: изменения с прогрессом по ветке и строка о следующем прогоне', () => {
  const dir = bareProject(); const p = paths(dir);
  addChange(dir, 'ddm', { tasks: '- [ ] a\n- [ ] b\n- [ ] c\n', proposal: '# ddm\n\nСправочник данных для отчётов. Вторая фраза.\n' });
  const [c] = listChanges(p.openspecChanges); requestApproval(c); setApproval(c, 'approved', 'human');
  gitRepo(dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'проект');
  changeBranch(dir, 'ddm', '- [x] a\n- [x] b\n- [ ] c\n');
  const html = compose(p);
  assert.match(html, /<b>📦 Изменения<\/b>\n🔧 «Справочник данных для отчётов» — сделано 2 из 3 шагов\n/);
  assert.match(html, /<b>🗓 Следующий прогон:<\/b> команда продолжит «Справочник данных для отчётов» \(сделано 2 из 3 шагов\)/);
  assert.doesNotMatch(html, /ddm|2\/3/, 'ни служебного имени, ни «2/3»');
});
test('сводка: работы нет — подсказка одобрить изменение', () => {
  const p = paths(bareProject());
  assert.match(compose(p), /<b>🗓 Следующий прогон:<\/b> работы нет — одобрите изменение/);
});
test('сводка: отчёты команды и метрики — только в techTail, авто-сводки не вставляются, HTML экранирован', () => {
  const p = paths(bareProject());
  run(p, { id: '20261001-0926', slot: null, mode: 'day', started_at: new Date(2026, 9, 1, 9, 26).toISOString(), status: 'ok' });
  run(p, { id: '20261001-0200', slot: '02:00', started_at: new Date(2026, 9, 1, 2, 0).toISOString(), status: 'error', note: 'boom' });
  run(p, { id: '20261001-0700', slot: null, mode: 'day', started_at: new Date(2026, 9, 1, 7, 0).toISOString(), status: 'ok' });
  report(p, '20261001-0926', '# Прогон 20261001-0926\n## Сделано\n- eval: отчёт <reports/eval.md> & кэш\n## В работе\n- нет\n## Нужно от человека\n- проверить <отчёт> & кэш\n');
  report(p, '20261001-0200', '# Прогон 20261001-0200 — авто-сводка (репортёр не отработал)\n## Коммиты за прогон\n(нет коммитов)\n');
  report(p, '20261001-0700', '# Прогон 20261001-0700\n## Сделано\n- первое\n## В работе\n- второе в пути\n');
  const html = compose(p);
  noBlocks(html);
  assert.doesNotMatch(html, /Коммиты за прогон|Сделано|reports\/eval|boom|В работе|первое/);
  assert.match(html, /1\. проверить &lt;отчёт&gt; &amp; кэш/, 'HTML экранирован');
  // то, что раньше было в свёрнутых блоках, — в хвосте для терминала простым текстом
  const t = tail(p);
  assert.match(t, /^Отчёт 09:26 \(mcfly\/runs\/20261001-0926\/summary\.md\):\n  • eval: отчёт <reports\/eval\.md> & кэш$/m);
  assert.match(t, /^Отчёт 07:00 \(mcfly\/runs\/20261001-0700\/summary\.md\):\n  • первое\n  В работе:\n  • второе в пути$/m);
  assert.equal((t.match(/В работе:/g) || []).length, 1, '«В работе: нет» не печатается');
  assert.doesNotMatch(t, /Коммиты за прогон|Отчёт 02:00/, 'авто-сводка не вставляется');
  assert.match(t, /^20261001-0200: error: boom, 55 мин$/m);
  assert.match(t, /^За период: нет событий; прогонов 3 \(успешных 2, сорвалось 1\), ~\$0\nВсего: нет событий; прогонов 3 \(успешных 2, сорвалось 1\), ~\$0$/m);
  assert.doesNotMatch(t, /<b>|&lt;|&amp;/, 'хвост — простой текст');
});
// 0.9.0: блоков «Отчёт» в сводке нет — урезать нечего; длинная сводка (пересказы трёх прогонов) делится на сообщения
const PLAIN_LONG = (i) => `## Простыми словами\nЧто сделано: прогон ${i} ${'переделал страницу проверки '.repeat(17)}\nЗачем: ${'чтобы проверяющие не путались '.repeat(15)}\nЧто дальше: ${'команда продолжит работу '.repeat(18)}\n`;
test('сводка: длинные отчёты не попадают в сводку, длинная сводка делится splitHtml на куски ≤ 4000', () => {
  const p = paths(bareProject());
  for (let i = 0; i < 6; i++) {
    const id = `20261001-0${i}00`;
    run(p, { id, slot: `0${i}:00`, started_at: new Date(2026, 9, 1, i, 0).toISOString(), status: 'ok' });
    report(p, id, PLAIN_LONG(i) + '## Сделано\n' + Array.from({ length: 40 }, (_, k) => `- пункт ${k} ${'x'.repeat(60)}`).join('\n'));
  }
  const html = compose(p);
  noBlocks(html);
  assert.doesNotMatch(html, /пункт \d|xxxx/, 'раздел «Сделано» в сводку не идёт');
  assert.ok(html.length > 4000, `длина ${html.length}`);
  const parts = splitHtml(html);
  assert.ok(parts.length > 1, `кусков ${parts.length}`);
  for (const part of parts) assert.ok(part.length <= 4000, `кусок ${part.length}`);
  assert.equal(parts.join('\n'), html, 'ничего не теряется');
  // «Сделано» всех шести прогонов целиком — в хвосте для терминала
  const t = tail(p);
  for (let i = 0; i < 6; i++) assert.match(t, new RegExp(`^Отчёт 0${i}:00 \\(mcfly/runs/20261001-0${i}00/summary\\.md\\):\\n  • пункт 0 x+\\n`, 'm'));
  assert.equal((t.match(/  • пункт 39 x{60}$/gm) || []).length, 6, 'пункты не урезаются');
});
test('summaryKeyboard: кнопки одобрения и ответа по умолчанию; prod-вопрос без кнопки', () => {
  const dir = bareProject(); const p = paths(dir);
  const data = loadQuestions(p);
  addQuestion(data, { category: 'spec', text: 'a?', defaultAnswer: 'да' }, cfg);
  addQuestion(data, { category: 'prod', text: 'на сервер?' }, cfg); saveQuestions(p, data);
  addChange(dir, 'fix-x'); requestApproval(listChanges(p.openspecChanges)[0]);
  assert.deepEqual(summaryKeyboard(p, cfg), [
    [{ text: '✅ Q1: по умолчанию', callback_data: 'qd:Q1' }],
    [{ text: '🗂 Прочитать и решить по одному (1)', callback_data: 'cd:o:-' }],
    [{ text: '✅ Одобрить план', callback_data: 'ap:fix-x' }, { text: '❌ Отклонить', callback_data: 'rj:fix-x' }],
  ]);
});
test('htmlToPlain: для консоли без тегов и сущностей', () => {
  assert.equal(htmlToPlain('<b>а</b> &lt;b&gt; &amp; <blockquote expandable>в</blockquote>'), 'а <b> & в');
});
test('sendSummary без Telegram печатает текст без тегов и не меняет state', async () => {
  const p = paths(bareProject()); const lines = [];
  const r = await sendSummary(p, { ...cfg, telegram: { chat_id: '', token_env: 'NOPE' } }, { log: (s) => lines.push(s), now: NOW });
  assert.equal(r.sent, false); assert.doesNotMatch(lines.join('\n'), /<b>/);
  assert.equal(loadState(p).last_summary_at, undefined);
});
test('sendSummary через Telegram: HTML и кнопки, обновляет last_summary_at', async () => {
  const dir = bareProject(); const p = paths(dir);
  addChange(dir, 'fix-x'); requestApproval(listChanges(p.openspecChanges)[0]);
  const sent = [];
  const tg = { sendMessage: async (_c, t, opts) => { sent.push({ t, opts }); } };
  process.env.TOK = 'x';
  const r = await sendSummary(p, { ...cfg, telegram: { chat_id: '1', token_env: 'TOK' } }, { telegram: tg, now: NOW, log: () => {} });
  assert.equal(r.sent, true); assert.equal(sent.length, 1);
  assert.equal(sent[0].opts.html, true);
  assert.equal(sent[0].opts.keyboard[1][0].callback_data, 'ap:fix-x');
  assert.ok(loadState(p).last_summary_at);
});

test('сводка: старый отчёт без раздела «Нужно от человека» — строки «От вас: …»', () => {
  const p = paths(bareProject());
  run(p, { id: '20261001-0926', slot: null, mode: 'day', started_at: new Date(2026, 9, 1, 9, 26).toISOString(), status: 'ok' });
  report(p, '20261001-0926', '# Прогон\n## Сделано\n- x\n## Блокеры и вопросы\n- От вас: реальный `eval 1.2.0`, чтобы утвердить стиль.\n');
  assert.match(compose(p), /1\. реальный <code>eval 1\.2\.0<\/code>, чтобы утвердить стиль\./);
});

import { writeShift } from '../src/shift-files.js';
test('сводка: предложение на день из ночной передачи и пометка об авто-передаче', () => {
  const p = paths(bareProject());
  writeShift(p, 'day', '# Смена: день → ночь, x (источник: авто)\n## Изменения\n## Порядок\n## Нужны решения человека\n## Заметки\n', new Date(2026, 9, 1, 0, 0));
  writeShift(p, 'night', '# Смена: ночь → день, x (источник: команда)\n## Изменения\n## Предложение на день\n1. ddm — доделать 2.3 вместе\n2. eval после правок\n## Нужны решения человека\n- нет\n## Заметки\n- нет\n', new Date(2026, 9, 1, 6, 40));
  const html = compose(p);
  assert.match(html, /<b>🌅 Предложение на день<\/b>\n1\. ddm — доделать 2\.3 вместе\n2\. eval после правок/);
  assert.match(html, /⚠️ смену не сдали — ночь шла по авто-передаче/);
});

// 0.5.3: сводка 02.10 не влезла в Telegram (6647 символов) — пункты «Нужно от человека» из всех прогонов, сырой markdown в одобрениях.
import { splitHtml } from '../src/summary.js';
import { saveState } from '../src/state.js';
const LONG_DONE = '## Сделано\n' + Array.from({ length: 30 }, (_, k) => `- пункт ${k}: ${'сделано подробно '.repeat(5)}`).join('\n') + '\n';
const WHY = '# Proposal: заголовок\n\n## Why\n\n' + 'Импорт прошлой документации создал вторую страницу, и классификатор выбирает между ними наугад. '.repeat(5) + '\n\n## What Changes\n\n- x\n';
function noisyNight(dir, p) {
  for (const name of ['release-page-fixes', 'merge-report-upd', 'tracker-client-hardening']) addChange(dir, name, { proposal: WHY });
  for (const c of listChanges(p.openspecChanges)) requestApproval(c, { now: new Date(2026, 9, 1, 2, 30) });
  const runs = [
    ['20260930-1353', null, new Date(2026, 8, 30, 13, 53), ['запустить eval 1.2.0 с ключом LiteLLM и утвердить стиль', 'решить про HTTPS для доступа вне корпоративной сети', 'Push в origin не делался: запушить main, когда удобно']],
    ['20260930-1530', null, new Date(2026, 8, 30, 15, 30), ['перезапустить `eval 1.2.0 --limit 10` на новых промптах', 'создать бота у BotFather и запустить бота']],
    ['20260930-1753', null, new Date(2026, 8, 30, 17, 53), ['запустить eval 1.2.0 с ключом LiteLLM и утвердить стиль (ждёт с прошлых прогонов)']],
    ['20260930-2040', null, new Date(2026, 8, 30, 20, 40), ['перезапустить `eval 1.2.0 --limit 10` и утвердить стиль', 'настроить бота и выкатить на сервер (остаётся с прошлых прогонов)']],
    ['20261001-0200', '02:00', new Date(2026, 9, 1, 2, 0), ['одобрить `release-page-fixes` и `merge-report-upd`', 'перезапустить serve и bot локально (на сервере — деплой), чтобы в боте появились кнопки версий', 'запустить eval 1.2.0 и утвердить результат (по-прежнему за владельцем)']],
    ['20261001-0600', '06:00', new Date(2026, 9, 1, 6, 0), [
      'одобрить `release-page-fixes`, `merge-report-upd` и `tracker-client-hardening`; порядок реализации: `release-page-fixes` → `merge-report-upd`',
      'перезапустить serve и bot локально (на сервере — деплой), чтобы в боте появились кнопки версий',
      'Перезапустить serve и bot локально (на сервере — деплой) чтобы в боте появились кнопки версий.',
      'запустить eval 1.2.0 и утвердить результат',
      'после слияния `release-page-fixes` на сервере: `docker compose up -d --force-recreate docs-site` и пересборка']],
  ];
  for (const [id, slot, at, need] of runs) {
    run(p, { id, slot, mode: slot ? 'night' : 'day', started_at: at.toISOString(), status: 'ok', cost_usd: 3 });
    report(p, id, `# Прогон ${id}\n${LONG_DONE}## Нужно от человека\n${need.map((x) => `- ${x}`).join('\n')}\n## Блокеры и вопросы\n- нет\n`);
  }
  writeShift(p, 'night', '# Смена: ночь → день, x (источник: команда)\n## Изменения\n## Предложение на день\n1. release-page-fixes\n## Нужны решения человека\n- одобрения трёх изменений (в Telegram)\n- Запустить eval 1.2.0 и утвердить результат (по-прежнему за владельцем)\n- решить, нужны ли заглушки страниц из карты\n## Заметки\n- нет\n', new Date(2026, 9, 1, 6, 15));
}
const needBlock = (html) => html.slice(html.indexOf('🙋'), html.indexOf('🌙'));
test('0.5.3: «Нужно от вас» — из свежего отчёта и ночной передачи, без повторов и одобрений, уже стоящих сверху', () => {
  const dir = bareProject(); const p = paths(dir); noisyNight(dir, p);
  const html = compose(p); const need = needBlock(html);
  assert.match(need, /^🙋 Нужно от вас \(7\)<\/b>/, need);
  assert.equal((need.match(/eval 1\.2\.0/g) || []).length, 1, 'eval — один раз');
  assert.match(need, /запустить eval 1\.2\.0 и утвердить результат \(по-прежнему за владельцем\)/i, 'из повторов остаётся более полный');
  assert.equal((need.match(/serve и bot/gi) || []).length, 1, 'serve и bot — один раз');
  assert.match(need, /docker compose up -d --force-recreate docs-site/);
  assert.match(need, /решить, нужны ли заглушки страниц из карты/, 'пункт ночной передачи');
  assert.doesNotMatch(need, /HTTPS|BotFather|Push в origin|настроить бота/, 'пункты старых прогонов не попадают');
  assert.doesNotMatch(need, /\d\. [Оо]добр(?!ить <b>план \d<\/b>: )/, 'одобрения уже стоят в списке сверху');
  assert.deepEqual((need.match(/\d\. Одобрить <b>план \d<\/b>: /g) || []).map((x) => x.slice(3)), ['Одобрить <b>план 1</b>: ', 'Одобрить <b>план 2</b>: ', 'Одобрить <b>план 3</b>: '], '0.9.0: несколько планов без пункта списка пронумерованы');
  assert.deepEqual(summaryKeyboard(p, cfg).map((row) => row[0].text).filter((t) => t.startsWith('✅ Одобрить')), ['✅ Одобрить план 1', '✅ Одобрить план 2', '✅ Одобрить план 3'], 'те же номера на кнопках');
  assert.equal((compose(p).match(/^⏳ План \d: /gm) || []).length, 3, 'и в разделе «Изменения»');
});
test('0.5.3: регрессия 02.10 — шесть отчётов с повторами: сводка влезает в Telegram, без «## Why», выдержка ≤ 160', () => {
  const dir = bareProject(); const p = paths(dir); noisyNight(dir, p);
  const html = compose(p);
  assert.ok(html.length <= 4096, `длина ${html.length}`);
  assert.doesNotMatch(html, /## Why|## What/);
  const approve = [...html.matchAll(/^\d\. Одобрить <b>план \d<\/b>: (.*?)(?: \(авто-одобрение [^)]*\))?$/gm)];
  assert.equal(approve.length, 3);
  for (const m of approve) {
    assert.ok(m[1].length <= 160, `выдержка ${m[1].length}`);
    assert.match(m[1], /^Импорт прошлой документации/);
    assert.doesNotMatch(m[0], /release-page-fixes|merge-report-upd|tracker-client-hardening/, 'служебного имени в пункте одобрения нет');
  }
  noBlocks(html);
  assert.doesNotMatch(html, /\$|сделано подробно/, 'стоимость и «Сделано» — не в сводке');
  // метрики и отчёты остаются — в хвосте для терминала
  const t = tail(p);
  assert.match(t, /^За период: нет событий; прогонов 6 \(успешных 6\), ~\$18$/m);
  assert.equal((t.match(/^Отчёт \d\d:\d\d \(mcfly\/runs\/\d{8}-\d{4}\/summary\.md\):$/gm) || []).length, 6);
});
test('0.5.3: не влезает — сводка без блоков «Отчёт» делится splitHtml, пункты «Нужно от вас» целы; отчёты и метрики — в techTail', () => {
  const dir = bareProject(); const p = paths(dir);
  for (let i = 0; i < 6; i++) {
    const id = `20261001-0${i}00`;
    run(p, { id, slot: `0${i}:00`, started_at: new Date(2026, 9, 1, i, 0).toISOString(), status: 'ok' });
    report(p, id, PLAIN_LONG(i) + LONG_DONE + (i === 5 ? '## Нужно от человека\n' + Array.from({ length: 12 }, (_, k) => `- задача ${k}: ${'нужно сделать вручную '.repeat(8)}`).join('\n') + '\n' : ''));
  }
  const html = compose(p);
  noBlocks(html);
  assert.doesNotMatch(html, /сделано подробно/);
  assert.ok(html.length > 4000, `длина ${html.length}`);
  const parts = splitHtml(html);
  assert.ok(parts.length > 1, `кусков ${parts.length}`);
  for (const part of parts) {
    assert.ok(part.length <= 4000, `кусок ${part.length}`);
    assert.equal((part.match(/<b>/g) || []).length, (part.match(/<\/b>/g) || []).length, 'теги не разорваны');
  }
  assert.equal(parts.join('\n'), html, 'ничего не теряется');
  for (let k = 0; k < 12; k++) assert.match(html, new RegExp(`^${k + 1}\\. задача ${k}: `, 'm'));
  // пересказ — трёх последних прогонов; остальные отчёты — в хвосте
  assert.deepEqual([...html.matchAll(/🗣 Прогон (\d\d:\d\d) простыми словами/g)].map((m) => m[1]), ['03:00', '04:00', '05:00']);
  const t = tail(p);
  for (let i = 0; i < 6; i++) assert.match(t, new RegExp(`^Отчёт 0${i}:00 \\(mcfly/runs/20261001-0${i}00/summary\\.md\\):\\n  • пункт 0: сделано подробно`, 'm'));
  assert.equal((t.match(/^  • пункт 29: /gm) || []).length, 6, 'отчёты в хвосте не урезаются');
  assert.match(t, /^За период: нет событий; прогонов 6 \(успешных 6\), ~\$0$/m);
});
test('0.5.3: splitHtml режет по строкам и не разрывает blockquote', () => {
  const html = ['<b>заголовок</b>', ...Array.from({ length: 8 }, (_, i) => `${i + 1}. строка ${'x'.repeat(20)}`), '<blockquote expandable><b>Отчёт</b>', 'a'.repeat(30), 'b'.repeat(30), 'c</blockquote>', 'хвост'].join('\n');
  const parts = splitHtml(html, 120);
  assert.ok(parts.length > 1);
  for (const part of parts) {
    assert.ok(part.length <= 120, `кусок ${part.length}`);
    assert.equal((part.match(/<blockquote/g) || []).length, (part.match(/<\/blockquote>/g) || []).length, part);
  }
  assert.equal(parts.join('\n'), html, 'ничего не теряется');
  assert.deepEqual(splitHtml('коротко', 4000), ['коротко']);
});
test('0.5.3: длинная сводка уходит несколькими сообщениями, клавиатура под первым', async () => {
  const dir = bareProject(); const p = paths(dir);
  const data = loadQuestions(p);
  for (let i = 0; i < 30; i++) addQuestion(data, { category: 'spec', text: `Вопрос номер ${i}: ${'длинная формулировка вопроса '.repeat(6)}`, defaultAnswer: 'да', now: new Date(2026, 9, 1, 9, 0) }, cfg);
  saveQuestions(p, data);
  const sent = [];
  const tg = { sendMessage: async (_c, t, opts) => { sent.push({ t, opts }); } };
  process.env.TOK = 'x';
  await sendSummary(p, { ...cfg, telegram: { chat_id: '1', token_env: 'TOK' } }, { telegram: tg, now: NOW, log: () => {} });
  assert.ok(sent.length > 1, `сообщений ${sent.length}`);
  for (const s of sent) { assert.ok(s.t.length <= 4000, `длина ${s.t.length}`); assert.equal(s.opts.html, true); }
  assert.ok(sent[0].opts.keyboard?.length, 'клавиатура под первым');
  assert.ok(sent.slice(1).every((s) => !s.opts.keyboard), 'под остальными — нет');
  assert.ok(loadState(p).last_summary_at);
});
test('0.5.3: Telegram отверг сводку — короткая тревога без HTML, ошибка дальше, last_summary_at не двигается', async () => {
  const dir = bareProject(); const p = paths(dir);
  saveState(p, { last_summary_at: '2026-10-01T07:30:00.109Z' });
  const sent = [];
  const tg = { sendMessage: async (_c, t, opts = {}) => { sent.push({ t, opts }); if (opts.html) throw new Error('Telegram sendMessage: Bad Request: message is too long'); } };
  process.env.TOK = 'x';
  await assert.rejects(sendSummary(p, { ...cfg, telegram: { chat_id: '1', token_env: 'TOK' } }, { telegram: tg, now: NOW, log: () => {} }), /message is too long/);
  const alarm = sent.at(-1);
  assert.equal(alarm.opts.html ?? false, false);
  assert.equal(alarm.t, '⚠️ mcfly demo: сводка не отправлена (Telegram sendMessage: Bad Request: message is too long), смотрите `mcfly summary`');
  assert.equal(loadState(p).last_summary_at, '2026-10-01T07:30:00.109Z');
});
test('0.5.3: «одобрить X» для уже решённого изменения и без имён — лишний; для изменения без запроса одобрения — остаётся', () => {
  const dir = bareProject(); const p = paths(dir);
  addChange(dir, 'done-x'); addChange(dir, 'new-y');
  setApproval(listChanges(p.openspecChanges).find((c) => c.name === 'done-x'), 'approved', 'human');
  run(p, { id: '20261001-0600', slot: '06:00', started_at: new Date(2026, 9, 1, 6, 0).toISOString(), status: 'ok' });
  report(p, '20261001-0600', '## Сделано\n- x\n## Нужно от человека\n- одобрить `done-x`\n- одобрения трёх изменений (в Telegram)\n- одобрить `new-y`, когда будет время\n');
  const need = needBlock(compose(p));
  assert.match(need, /Нужно от вас \(1\)/, need);
  assert.match(need, /1\. одобрить <code>new-y<\/code>, когда будет время/);
});
test('0.5.3: выдержка одобрения — `код` моноширинным', () => {
  const dir = bareProject(); const p = paths(dir);
  addChange(dir, 'fix-x', { proposal: '## Зачем\n\nЗаметка в `mcfly/answers.md` & <тег>.\n' }); requestApproval(listChanges(p.openspecChanges)[0]);
  const html = compose(p);
  assert.match(html, /1\. Одобрить <b>план<\/b>: Заметка в <code>mcfly\/answers\.md<\/code> &amp; &lt;тег&gt;\. \(авто-одобрение [^)\n]*\)\n/);
  assert.match(html, /⏳ «Заметка в mcfly\/answers\.md &amp; &lt;тег&gt;» — ждёт одобрения/, 'название изменения — первая фраза описания, экранирована');
  assert.doesNotMatch(html, /fix-x/);
});
test('0.5.6: пункт «одобрить …» без имени изменения остаётся, если он не про изменения (выкат, доступ)', () => {
  const dir = bareProject(); const p = paths(dir);
  run(p, { id: '20261001-0600', slot: '06:00', started_at: new Date(2026, 9, 1, 6, 0).toISOString(), status: 'ok' });
  report(p, '20261001-0600', '## Сделано\n- x\n## Нужно от человека\n- Одобрить выкат 1.2.0 на прод\n- одобрения трёх изменений (в Telegram)\n');
  const need = needBlock(compose(p));
  assert.match(need, /Нужно от вас \(1\)/, need);
  assert.match(need, /Одобрить выкат 1\.2\.0 на прод/);
});
test('0.5.6: повторы — «релиз 1.2» и «релиз 1.2.1» разные пункты', () => {
  const dir = bareProject(); const p = paths(dir);
  run(p, { id: '20261001-0600', slot: '06:00', started_at: new Date(2026, 9, 1, 6, 0).toISOString(), status: 'ok' });
  report(p, '20261001-0600', '## Сделано\n- x\n## Нужно от человека\n- проверить демо-сайт на релизе 1.2\n- проверить демо-сайт на релизе 1.2.1\n');
  const need = needBlock(compose(p));
  assert.match(need, /Нужно от вас \(2\)/, need);
});

test('0.5.10: «Простыми словами» — блок на прогон, до трёх последних отчётов (0.9.0), перед прогонами, HTML экранирован, «нет» и пустое не выводятся', () => {
  const p = paths(bareProject());
  const ids = ['20261001-0010', '20261001-0200', '20261001-0400', '20261001-0600', '20261001-0926'];
  ids.forEach((id, i) => {
    run(p, { id, slot: null, mode: 'day', started_at: new Date(2026, 9, 1, [0, 2, 4, 6, 9][i], [10, 0, 0, 0, 26][i]).toISOString(), status: 'ok' });
    report(p, id, `# Прогон ${id}\n## Простыми словами\nПрогон ${i}: старые скриншоты теперь <сохраняются> & видны в \`истории\`.\n## Сделано\n- x\n`);
  });
  run(p, { id: '20261001-1000', slot: null, mode: 'day', started_at: new Date(2026, 9, 1, 10, 0).toISOString(), status: 'ok' });
  report(p, '20261001-1000', '# Прогон\n## Простыми словами\nнет\n## Сделано\n- y\n');
  const html = compose(p);
  // старый отчёт (один абзац) показывается как есть
  assert.match(html, /\n\n<b>🗣 Прогон 04:00 простыми словами<\/b>\nПрогон 2: старые скриншоты теперь &lt;сохраняются&gt; &amp; видны в истории\.\n\n<b>🗣 Прогон 06:00 простыми словами<\/b>\nПрогон 3: [^\n]+\n\n<b>🗣 Прогон 09:26 простыми словами<\/b>\nПрогон 4: [^\n]+\n\n<b>🌙 Прогоны<\/b>/);
  assert.doesNotMatch(html, /Прогон [01]:|Прогон 0[02]:\d\d простыми/, 'не больше трёх');
  assert.equal((html.match(/простыми словами<\/b>/g) || []).length, 3);
  assert.doesNotMatch(html, /Прогон 10:00 простыми/, '«нет» не выводится');
  assert.ok(html.indexOf('🙋') < html.indexOf('🗣') && html.lastIndexOf('🗣') < html.indexOf('🌙 Прогоны'));
  const bare = paths(bareProject());
  run(bare, { id: '20261001-0200', slot: '02:00', started_at: new Date(2026, 9, 1, 2, 0).toISOString(), status: 'ok' });
  report(bare, '20261001-0200', '# Прогон\n## Сделано\n- z\n');
  assert.doesNotMatch(compose(bare), /простыми словами|🗣/i, 'старый отчёт без раздела — секции нет');
});
test('0.9.0: пересказ не урезается до 450 — до 1500 символов на прогон', () => {
  const p = paths(bareProject());
  run(p, { id: '20261001-0200', slot: '02:00', started_at: new Date(2026, 9, 1, 2, 0).toISOString(), status: 'ok' });
  report(p, '20261001-0200', `# Прогон\n## Простыми словами\nЧто сделано: ${'слово '.repeat(200)}конец первого.\nЗачем: ${'цель '.repeat(200)}\n`);
  const html = compose(p);
  assert.match(html, /<b>Что сделано:<\/b> (слово ){200}конец первого\.\n<b>Зачем:<\/b> цель /, 'первый абзац (1200 символов) целиком');
  const body = html.slice(html.indexOf('<b>Что сделано:</b>'), html.indexOf('\n\n<b>🌙'));
  assert.equal(htmlToPlain(body).length, 1500);
  assert.match(body, /…$/);
});

import { nextRunText } from '../src/summary.js';
import { loadIdeas as li, saveIdeas as si, addIdea as ai, transitionIdea as ti } from '../src/ideas.js';
test('0.7.0: nextRunText — план по взятым пунктам и подсказка выбрать', () => {
  const pr = () => '1/2';
  assert.equal(nextRunText([], [], pr, (x) => x, { taken: ['I2', 'I3'], proposed: 4, owner: 1 }), 'план по I2, I3');
  assert.equal(nextRunText([], [], pr, (x) => x, { taken: [], proposed: 4, owner: 1 }), 'работы нет — 💡 предложений 4 (ваших 1): выберите в «Предложениях»');
  assert.equal(nextRunText([], [], pr, (x) => x, null), 'работы нет — одобрите изменение или напишите команде заметку');
  assert.equal(nextRunText([], [], pr, (x) => x, { taken: [], proposed: 0, owner: 0 }), 'работы нет — одобрите изменение или напишите команде заметку');
});
test('0.7.0: summaryKeyboard — «Не сейчас» для плана по пункту, кнопка «Предложения» без работы', () => {
  const dir = bareProject(); const p = paths(dir);
  addChange(dir, 'by-idea', { meta: { schema: 'spec-driven', mcfly: { approval: 'pending', category: 'spec', requested_at: new Date().toISOString(), idea: 'I1' } } });
  assert.deepEqual(summaryKeyboard(p, cfg), [[{ text: '🗂 Прочитать и решить по одному (1)', callback_data: 'cd:o:-' }], [{ text: '✅ Одобрить I1', callback_data: 'ap:by-idea' }, { text: '⏸ Не сейчас', callback_data: 'rj:by-idea' }]]);
  const p2 = paths(bareProject()); const d = li(p2); ai(d, { title: 'X', benefit: 'y', source: 'team', size: 'S' }); si(p2, d);
  assert.deepEqual(summaryKeyboard(p2, cfg), [[{ text: '💡 Предложения', callback_data: 'il:1' }]]);
});
test('0.7.6: сводка — новые предложения за период: поимённо только ждущие решения и взятые, решённые — числом', () => {
  const p = paths(bareProject()); const d = li(p);
  ai(d, { title: 'Старая', benefit: 'y', source: 'team', size: 'S', now: new Date(2026, 9, 1) });
  ai(d, { title: 'Новая', benefit: 'y', source: 'team', size: 'S', now: new Date(2026, 9, 25, 9) });
  ai(d, { title: 'Ещё новая', benefit: 'y', source: 'research', ref: 'https://x.y', size: 'S', now: new Date(2026, 9, 25, 9) });
  ai(d, { title: 'Взятая', benefit: 'y', source: 'team', size: 'S', now: new Date(2026, 9, 25, 9) });
  ai(d, { title: 'Сделанная', benefit: 'y', source: 'team', size: 'S', now: new Date(2026, 9, 25, 9) });
  d.ideas[3].status = 'taken'; d.ideas[4].status = 'done';
  si(p, d);
  const html = composeSummary(p, cfg, { now: new Date(2026, 9, 25, 10), since: new Date(2026, 9, 24, 10) });
  assert.match(html, /💡 Новых предложений: 4 — ждут решения: I2, I3; взяты, команда спланирует: I4\n/);
  assert.doesNotMatch(html.slice(html.indexOf('📦')), /I1\b|I5/);
  // 0.7.8: в «Нужно от вас» — все ждущие решения, и старые тоже
  assert.match(needBlock(html), /Решить по предложениям: I1, I2, I3 — кнопка «💡 Предложения»/);
});
test('0.7.0: номера пунктов из файла экранируются в HTML', () => {
  const esc = (s) => String(s).replace(/</g, '&lt;');
  assert.equal(nextRunText([], [], () => '', esc, { taken: ['I1<b>'], proposed: 0, owner: 0 }), 'план по I1&lt;b>');
  const p = paths(bareProject());
  fs.writeFileSync(p.ideas, 'ideas:\n  - id: "I9<i>"\n    title: x\n    status: proposed\n    source: team\n    created_at: "2026-10-25T06:00:00.000Z"\n');
  const html = composeSummary(p, cfg, { now: new Date(2026, 9, 25, 10), since: new Date(2026, 9, 24, 10) });
  assert.doesNotMatch(html, /I9<i>/, 'кривой номер не попадает в HTML: файл с ним не читается');
});

test('0.7.4: сводка — изменения с номером пункта', () => {
  const dir = bareProject(); const p = paths(dir);
  const d = li(p); ai(d, { title: 'Убрать «Прочее»', benefit: 'y', source: 'owner-note', size: 'S' }); si(p, d);
  addChange(dir, 'review-page-no-other', { meta: { mcfly: { approval: 'approved', idea: 'I1' } } });
  const html = composeSummary(p, cfg, { now: new Date(2026, 9, 27, 10), since: new Date(2026, 9, 26, 10) });
  assert.match(html, /🔧 I1 «Убрать «Прочее»» — сделано 1 из 2 шагов\n/);
  assert.match(html, /команда продолжит I1 \(сделано 1 из 2 шагов\)/);
  assert.doesNotMatch(html, /review-page-no-other|1\/2/);
});

import { nextTask } from '../src/summary.js';
test('0.7.4: следующая задача — только суть: до первой точки или скобки, не длиннее 90 знаков', () => {
  const dir = bareProject(); const p = paths(dir);
  addChange(dir, 'x', { tasks: '- [x] 1.1 Готово\n- [ ] 1.2 Замок и атомарная запись файла состояния. Файлы: `scripts/docker-pull.sh`, `Test.java`. По design.md\n' });
  addChange(dir, 'y', { tasks: '- [ ] 2.1 Две части страницы «На проверку» (D3, D4; требование docs-render)\n' });
  addChange(dir, 'z', { tasks: `- [ ] 3.1 ${'длинно '.repeat(30)}\n` });
  const [cx, cy, cz] = listChanges(p.openspecChanges);
  assert.equal(nextTask(p.projectDir, cx), '1.2 Замок и атомарная запись файла состояния');
  assert.equal(nextTask(p.projectDir, cy), '2.1 Две части страницы «На проверку»');
  assert.ok(nextTask(p.projectDir, cz).length <= 90);
});

test('0.7.5: следующая задача — номер «1.2.» не обрезается, «* [ ]» тоже задача', () => {
  const dir = bareProject(); const p = paths(dir);
  addChange(dir, 'a1', { tasks: '- [ ] 1.2. Поправить тест текста. Файлы: x.js\n' });
  addChange(dir, 'a2', { tasks: '* [ ] 2.1 Две части страницы (D3)\n' });
  const [a, b] = listChanges(p.openspecChanges);
  assert.equal(nextTask(p.projectDir, a), '1.2. Поправить тест текста');
  assert.equal(nextTask(p.projectDir, b), '2.1 Две части страницы');
});
test('0.7.5: одобрение плана по пункту — номер и название пункта в сводке и на кнопке', () => {
  const dir = bareProject(); const p = paths(dir);
  const d = li(p); ai(d, { title: 'Убрать «Прочее»', benefit: 'y', source: 'owner-note', size: 'S' }); si(p, d);
  addChange(dir, 'review-page-no-other', { meta: { mcfly: { approval: 'pending', idea: 'I1', requested_at: new Date().toISOString() } } });
  const html = composeSummary(p, cfg, { now: new Date(2026, 9, 27, 10) });
  assert.match(html, /1\. Одобрить <b>I1 «Убрать «Прочее»»<\/b>: Зачем: тест\.\n/);
  assert.match(html, /⏳ I1 «Убрать «Прочее»» — ждёт одобрения/);
  assert.doesNotMatch(html, /review-page-no-other/, 'служебное имя — только в callback_data кнопки');
  assert.deepEqual(summaryKeyboard(p, cfg)[1][0], { text: '✅ Одобрить I1', callback_data: 'ap:review-page-no-other' });
});

// 0.7.6: сводка 28.10 10:30 — 10 пунктов «Нужно от вас», верны 2: пункты ночной передачи при отчёте новее, сделанное после отчёта.
import { pausedChanges, setPause } from '../src/approvals.js';
const DAY = new Date(2026, 9, 28, 10, 30); const DAY_SINCE = new Date(2026, 9, 27, 10, 30);
const NIGHT_SHIFT = '# Смена: ночь → день, 2026-10-28 06:10 (источник: команда)\nПрогоны: runs/20261028-0200, runs/20261028-0600\n## Изменения\n- нет\n## Предложение на день\n- Вместе с Claude: после кнопки I53 сделать «🚀 Выкатить».\n## Нужны решения человека\n- Одобрить или отклонить I53 кнопкой\n- Решить по I54, I55\n## Заметки\n- нет\n';
const cfgActs = { ...cfg, actions: { deploy: { title: '🚀 Выкатить', run: 'true' }, 'tmp-clean': { title: '🧹 Чистка $TMPDIR', run: 'true' } } };
function day28(dir, { deployAt = null, deployStatus = 'ok' } = {}) {
  const p = paths(dir);
  for (const [id, slot, at] of [['20261028-0600', '06:00', new Date(2026, 9, 28, 6, 0)], ['20261028-0758', null, new Date(2026, 9, 28, 7, 59)]]) {
    run(p, { id, slot, mode: slot ? 'night' : 'day', started_at: at.toISOString(), ended_at: new Date(at.getTime() + 60 * 60_000).toISOString(), status: 'ok' });
  }
  report(p, '20261028-0600', '# Прогон\n## Сделано\n- ничего\n## Нужно от человека\n- Одобрить или отклонить I53 кнопкой\n');
  report(p, '20261028-0758', '# Прогон\n## Сделано\n- I55: сжатие\n## Нужно от человека\n- Нажать кнопку одобрения docs-site-restart (I58).\n- Решить по I60 и I61: брать I61 до выката или выкатывать как есть.\n- Нажать кнопку «🚀 Выкатить» в боте: выйдут I53 и I57.\n- Раздать «На проверку» 28–29.10.\n- По желанию нажать кнопку «🧹 Чистка $TMPDIR» в боте.\n');
  writeShift(p, 'night', NIGHT_SHIFT, new Date(2026, 9, 28, 6, 0));
  const d = li(p);
  for (const t of ['I1', 'I2', 'I3']) ai(d, { title: `пункт ${t}`, benefit: 'y', source: 'team', size: 'S', now: new Date(2026, 9, 20) });
  d.ideas = []; // номера нужны как в отчёте: I53–I61
  for (const [n, status, change] of [[53, 'done'], [54, 'done'], [55, 'done'], [58, 'planned', 'docs-site-restart'], [60, 'taken'], [61, 'taken']]) {
    d.ideas.push({ id: `I${n}`, title: `пункт I${n}`, benefit: 'y', source: 'team', size: 'S', status, created_at: new Date(2026, 9, 27, 20).toISOString(), ...(change ? { change } : {}) });
  }
  si(p, d);
  addChange(dir, 'docs-site-restart', { meta: { schema: 'spec-driven', mcfly: { approval: 'approved', category: 'spec', idea: 'I58', requested_at: new Date(2026, 9, 28, 7).toISOString() } } });
  if (deployAt) appendMetric(p, { type: 'action', id: 'deploy', status: deployStatus, exit_code: deployStatus === 'ok' ? 0 : 1, started_at: deployAt.toISOString(), ended_at: deployAt.toISOString(), duration_ms: 1 });
  return p;
}

test('0.7.6: пункты и план дня из ночной передачи не показываются, когда после неё был отчёт', () => {
  const p = day28(bareProject());
  const html = composeSummary(p, cfgActs, { now: DAY, since: DAY_SINCE });
  assert.doesNotMatch(html, /Одобрить или отклонить I53|Решить по I54/);
  assert.doesNotMatch(html, /🌅 Предложение на день/);
});
test('0.7.6: передача смены новее всех отчётов — её пункты и план дня в сводке', () => {
  const dir = bareProject(); const p = paths(dir);
  run(p, { id: '20261028-0600', slot: '06:00', started_at: new Date(2026, 9, 28, 6, 0).toISOString(), status: 'ok' });
  report(p, '20261028-0600', '# Прогон\n## Сделано\n- ничего\n## Нужно от человека\n- Раздать «На проверку»\n');
  writeShift(p, 'night', NIGHT_SHIFT.replace('Решить по I54, I55', 'Решить по I99'), new Date(2026, 9, 28, 6, 0));
  const html = composeSummary(p, cfg, { now: DAY, since: DAY_SINCE });
  assert.match(needBlock(html), /Решить по I99/);
  assert.match(html, /<b>🌅 Предложение на день<\/b>/);
});
test('0.7.6: одобренное, решённое по пунктам и нажатое после отчёта — не в «Нужно от вас»', () => {
  const p = day28(bareProject(), { deployAt: new Date(2026, 9, 28, 9, 47) });
  const need = needBlock(composeSummary(p, cfgActs, { now: DAY, since: DAY_SINCE }));
  assert.match(need, /Нужно от вас \(2\)/);
  assert.match(need, /1\. Раздать «На проверку» 28–29\.10\./);
  assert.match(need, /2\. По желанию нажать кнопку «🧹 Чистка \$TMPDIR» в боте\./);
});
test('0.7.6: кнопка не нажата, нажата до конца отчёта или упала — пункт остаётся; нерешённый пункт списка — тоже', () => {
  for (const opt of [{}, { deployAt: new Date(2026, 9, 28, 8, 30) }, { deployAt: new Date(2026, 9, 28, 9, 47), deployStatus: 'error' }]) {
    const need = needBlock(composeSummary(day28(bareProject(), opt), cfgActs, { now: DAY, since: DAY_SINCE }));
    assert.match(need, /Нажать кнопку «🚀 Выкатить» в боте/, JSON.stringify(opt));
  }
  const dir = bareProject(); const p = day28(dir);
  const d = li(p); d.ideas.find((x) => x.id === 'I61').status = 'proposed'; si(p, d);
  // 0.7.8: нерешённый пункт списка — строкой из состояния, текст отчёта о нём не печатается
  const need = needBlock(composeSummary(p, cfgActs, { now: DAY, since: DAY_SINCE }));
  assert.match(need, /Решить по предложениям: I61 — кнопка/);
  assert.doesNotMatch(need, /Решить по I60 и I61/);
});
test('0.7.6: план по пункту ждёт одобрения — пункт «Одобрить I58» сверху, «Нажать кнопку одобрения X» его не повторяет', () => {
  const dir = bareProject(); const p = day28(dir);
  const [c] = listChanges(p.openspecChanges); requestApproval(c, { idea: 'I58' });
  const need = needBlock(composeSummary(p, cfgActs, { now: DAY, since: DAY_SINCE }));
  assert.match(need, /1\. Одобрить <b>I58 «пункт I58»<\/b>: Зачем: тест\.\n/);
  assert.doesNotMatch(need, /Нажать кнопку одобрения|docs-site-restart/);
  assert.equal(summaryKeyboard(p, cfgActs)[1][0].text, '✅ Одобрить I58');
});
test('0.7.6: отложенное до даты изменение — «⏸ … отложено до», не в следующем прогоне', () => {
  const dir = bareProject(); const p = paths(dir);
  addChange(dir, 'zensical-migration', { tasks: '- [ ] 1.1\n- [ ] 2.1\n', meta: { schema: 'spec-driven', mcfly: { approval: 'approved', idea: 'I52' } } });
  const [c] = listChanges(p.openspecChanges); setPause(c, '2027-02-01', 'ждём Zensical с весами поиска', DAY);
  assert.equal(pausedChanges(listChanges(p.openspecChanges), DAY).length, 1);
  const html = composeSummary(p, cfg, { now: DAY, since: DAY_SINCE });
  assert.match(html, /⏸ I52 — отложено до 01\.02\.2027/);
  assert.doesNotMatch(html, /🔧 I52|продолжит I52/);
  assert.match(html, /<b>🗓 Следующий прогон:<\/b> работы нет/);
  // после даты — снова в работе
  const later = composeSummary(p, cfg, { now: new Date(2027, 1, 1, 10), since: new Date(2027, 0, 31, 10) });
  assert.match(later, /🔧 I52 — сделано 0 из 2 шагов\n/);
  assert.match(later, /команда продолжит I52 \(сделано 0 из 2 шагов\)/);
  assert.doesNotMatch(html + later, /zensical-migration/);
});
test('0.7.6: субагенты — по записям прогонов; события субагентов и ходов от агентов и битые ключи не печатаются', () => {
  const p = paths(bareProject());
  run(p, { id: '20261028-0758', started_at: new Date(2026, 9, 28, 7, 59).toISOString(), status: 'ok', cost_usd: 1, subagents: { spawned: 28, background: 0, failed: 0, killed: 0 } });
  run(p, { id: '20261028-0717', started_at: new Date(2026, 9, 28, 7, 17).toISOString(), status: 'ok', cost_usd: 1, subagents: { spawned: 9 } });
  const ev = (key, value) => appendMetric(p, { type: 'event', at: new Date(2026, 9, 28, 8).toISOString(), run_id: '20261028-0758', key, value });
  ev('subagents', 5); ev('turns', 6); ev('tasks_done', 18); ev('tasks_done 7', null); ev('ideas_added', 2);
  // 0.9.0: метрики — в хвосте для терминала, в сводке их нет
  const t = techTail(p, cfg, { since: DAY_SINCE });
  // 0.7.8: «предложений добавлено» — по списку предложений (здесь пустому), событие агента не считается
  assert.match(t, /^За период: 25 задач закрыто; прогонов 2 \(успешных 2\), субагентов 37, ~\$2$/m);
  assert.match(t, /^Всего: 25 задач закрыто; прогонов 2 \(успешных 2\), субагентов 37, ~\$2$/m);
  assert.match(t, /^20261028-0758: ok, ~\$1\.00, субагентов 28, 55 мин$/m);
  assert.match(t, /^20261028-0717: ok, ~\$1\.00, субагентов 9, 55 мин$/m);
  assert.doesNotMatch(t, /subagents|turns|tasks_done|предложений добавлено/);
  const html = composeSummary(p, cfg, { now: DAY, since: DAY_SINCE });
  assert.doesNotMatch(html, /subagents|turns|tasks_done|субагент|\$|📊/);
  assert.match(html, /🏁 За период завершено: задач 25/);
});
import { approvalCovered } from '../src/summary.js';
test('0.7.6: approvalCovered — «Нажать кнопку одобрения X» покрыт, «Выкатить после одобрения X» — нет', () => {
  const changes = [{ name: 'docs-site-restart', mcfly: { approval: 'approved' } }];
  assert.equal(approvalCovered('Нажать кнопку одобрения docs-site-restart (I58).', changes), true);
  assert.equal(approvalCovered('Нажать «🚀 Выкатить» после одобрения docs-site-restart', changes), false);
  assert.equal(approvalCovered('Нажать кнопку одобрения docs-site-restart', [{ name: 'docs-site-restart', mcfly: {} }]), false);
});

// 0.7.7: сводка 29.10 10:43 — «Кнопки одобрения: …» из передачи после одобрения, один пункт двумя словами, идущий прогон не виден.
const D29 = new Date(2026, 9, 29, 10, 43); const D29_SINCE = new Date(2026, 9, 28, 10, 30);
const SHIFT29 = '# Смена: ночь → день, 2026-10-29 06:10 (источник: команда)\nПрогоны: runs/20261029-0600\n## Изменения\n- нет\n## Предложение на день\n- нет\n## Нужны решения человека\n- Кнопки одобрения: team-digest-chat, I71, I72\n- Реальный прогон describe-from-code (~0,3 млн токенов LiteLLM): да или нет\n- Предложения I75, I76\n## Заметки\n- нет\n';
function day29(dir) {
  const p = paths(dir);
  run(p, { id: '20261029-0600', slot: '06:00', mode: 'night', started_at: new Date(2026, 9, 29, 6, 0).toISOString(), ended_at: new Date(2026, 9, 29, 6, 11).toISOString(), status: 'ok' });
  report(p, '20261029-0600', '# Прогон\n## Сделано\n- планы\n## Нужно от человека\n- Нажать кнопки одобрения: `team-digest-chat`, `review-live-decided-marks`\n- Решить, запускать ли реальный прогон describe-from-code (около 0,3 млн токенов LiteLLM)\n- Решить по предложениям I75, I76\n- Раздать «На проверку» после выката\n');
  writeShift(p, 'night', SHIFT29, new Date(2026, 9, 29, 6, 10));
  const d = li(p); d.ideas = [];
  for (const [n, status, change] of [[69, 'planned', 'team-digest-chat'], [71, 'done'], [72, 'planned', 'review-live-decided-marks'], [75, 'proposed'], [76, 'proposed']]) {
    d.ideas.push({ id: `I${n}`, title: `пункт I${n}`, benefit: 'y', source: 'team', size: 'S', status, created_at: new Date(2026, 9, 28, 20).toISOString(), ...(change ? { change } : {}) });
  }
  si(p, d);
  for (const [name, idea] of [['team-digest-chat', 'I69'], ['review-live-decided-marks', 'I72']]) {
    addChange(dir, name, { tasks: '- [ ] 1.1\n', meta: { schema: 'spec-driven', mcfly: { approval: 'approved', category: 'spec', idea } } });
  }
  return p;
}
test('0.7.7: «Кнопки одобрения: X, I71, I72» — лишний, когда изменения одобрены, а пункты сделаны или их планы одобрены', () => {
  const p = day29(bareProject());
  const need = needBlock(composeSummary(p, cfg, { now: D29, since: D29_SINCE }));
  assert.doesNotMatch(need, /одобрения/i);
  const changes = listChanges(p.openspecChanges); const ideas = li(p).ideas;
  assert.equal(approvalCovered('Кнопки одобрения: team-digest-chat, I71, I72', changes, ideas), true);
  // план пункта ещё ждёт одобрения или пункт не спланирован — остаётся
  assert.equal(approvalCovered('Кнопки одобрения: I75', changes, ideas), false);
  assert.equal(approvalCovered('Кнопки одобрения: I99', changes, ideas), false);
  assert.equal(approvalCovered('Кнопки одобрения: team-digest-chat, I75', changes, ideas), false);
});
test('0.7.7: один пункт из отчёта и из передачи разными словами — один раз, полный', () => {
  const need = needBlock(composeSummary(day29(bareProject()), cfg, { now: D29, since: D29_SINCE }));
  assert.match(need, /Нужно от вас \(3\)/);
  assert.equal((need.match(/describe-from-code/g) || []).length, 1);
  assert.match(need, /Решить, запускать ли реальный прогон describe-from-code/);
  assert.equal((need.match(/I75/g) || []).length, 1);
  assert.match(need, /Раздать «На проверку» после выката/);
});
test('0.7.7: dedupe не склеивает разные просьбы с общими словами', () => {
  const p = paths(bareProject());
  run(p, { id: '20261029-0600', slot: '06:00', started_at: new Date(2026, 9, 29, 6, 0).toISOString(), status: 'ok' });
  report(p, '20261029-0600', '# Прогон\n## Сделано\n- x\n## Нужно от человека\n- Вечером нажать «🚀 Выкатить» (I74, I66)\n- После выката перезапустить бота продукта на Mac\n- После слияния I69: бот в общий чат, перезапуск бота\n- Решить по предложениям I75, I76\n- Решить по предложениям I77, I78\n');
  assert.match(needBlock(composeSummary(p, cfg, { now: D29, since: D29_SINCE })), /Нужно от вас \(5\)/);
});
test('0.7.13: разные просьбы с общей частью («на сервере» и «на стенде», «локально») — не пересказ', () => {
  const p = paths(bareProject());
  run(p, { id: '20261029-0600', slot: '06:00', started_at: new Date(2026, 9, 29, 6, 0).toISOString(), status: 'ok' });
  report(p, '20261029-0600', '# Прогон\n## Сделано\n- x\n## Нужно от человека\n- Запустить скрипт на сервере\n- Запустить скрипт на стенде\n- Запустить eval классификатора на сервере\n- Запустить eval классификатора локально\n');
  assert.match(needBlock(composeSummary(p, cfg, { now: D29, since: D29_SINCE })), /Нужно от вас \(4\)/);
});
test('0.7.7: идущий прогон без записи в метриках — строка «▶️ … идёт» в «Прогонах»', () => {
  const dir = bareProject(); const p = day29(dir);
  fs.mkdirSync(path.join(p.runs, '20261029-0742'), { recursive: true });
  fs.writeFileSync(p.lock, JSON.stringify({ pid: process.pid, at: new Date(2026, 9, 29, 7, 42).toISOString(), id: '20261029-0742', pull_lock: true }));
  const html = composeSummary(p, cfg, { now: D29, since: D29_SINCE });
  assert.match(html, /✅ 06:00 — прошёл успешно, 55 мин\n▶️ 07:42 — идёт сейчас, 3 ч 01 мин\n/);
  assert.doesNotMatch(html, /20261029-0742/, 'номера прогона в сводке нет');
  fs.unlinkSync(p.lock);
  assert.doesNotMatch(composeSummary(p, cfg, { now: D29, since: D29_SINCE }), /▶️/);
});

// 0.7.8: «Нужно от вас» — из состояния, текст агентов — только то, чего в состоянии нет, и с подписью источника.
test('0.7.8: предложения, ждущие решения, — одной строкой из списка; пункты текста о них не печатаются', () => {
  const p = day29(bareProject());
  const need = needBlock(composeSummary(p, cfg, { now: D29, since: D29_SINCE }));
  assert.match(need, /1\. Решить по предложениям: I75, I76 — кнопка «💡 Предложения»/);
  assert.equal((need.match(/I75/g) || []).length, 1, need);
  // решённые — строки нет
  const d = li(p); for (const x of d.ideas) if (x.status === 'proposed') x.status = 'taken'; si(p, d);
  assert.doesNotMatch(needBlock(composeSummary(p, cfg, { now: D29, since: D29_SINCE })), /предложени/i);
});
test('0.7.8: под строками из состояния — пункты отчёта с подписью «По отчёту 06:00»', () => {
  const need = needBlock(composeSummary(day29(bareProject()), cfg, { now: D29, since: D29_SINCE }));
  assert.match(need, /Нужно от вас \(3\)<\/b>\n1\. Решить по предложениям: I75, I76[^\n]*\n<i>По отчёту 06:00:<\/i>\n2\. Решить, запускать ли реальный прогон describe-from-code[^\n]*\n3\. Раздать «На проверку» после выката/);
});
test('0.7.8: передача смены устарела, если после неё был любой прогон — даже без отчёта', () => {
  const dir = bareProject(); const p = paths(dir);
  run(p, { id: '20261029-0600', slot: '06:00', started_at: new Date(2026, 9, 29, 6, 0).toISOString(), status: 'ok' });
  report(p, '20261029-0600', '# Прогон\n## Сделано\n- x\n## Нужно от человека\n- нет\n');
  writeShift(p, 'night', SHIFT29.replace('## Предложение на день\n- нет', '## Предложение на день\n1. После одобрений: I71'), new Date(2026, 9, 29, 6, 10));
  assert.match(composeSummary(p, cfg, { now: D29, since: D29_SINCE }), /🌅 Предложение на день/);
  run(p, { id: '20261029-0742', started_at: new Date(2026, 9, 29, 7, 42).toISOString(), status: 'timeout' });
  const html = composeSummary(p, cfg, { now: D29, since: D29_SINCE });
  assert.doesNotMatch(html, /🌅 Предложение на день|Реальный прогон describe-from-code/);
});
test('0.7.8: «предложений добавлено» — по списку предложений, а не по записям агентов', () => {
  const p = day29(bareProject());
  appendMetric(p, { type: 'event', at: new Date(2026, 9, 29, 6, 5).toISOString(), run_id: '20261029-0600', key: 'ideas_added', value: 2 });
  const html = composeSummary(p, cfg, { now: D29, since: D29_SINCE });
  assert.match(html, /💡 Новых предложений: 5/);
  assert.doesNotMatch(html, /📊|предложений добавлено/, 'метрики — не в сводке');
  // 0.9.0: счётчик — в хвосте для терминала
  const t = techTail(p, cfg, { since: D29_SINCE });
  assert.match(t, /^За период: 5 предложений добавлено; прогонов 1 \(успешных 1\), ~\$0$/m);
  assert.match(t, /^Всего: 5 предложений добавлено; /m);
});

// 0.9.0: бот говорит простыми словами — техника только в techTail (терминал)
test('0.9.0: в сводке нет техники', () => {
  const dir = bareProject(); const p = paths(dir);
  addChange(dir, 'review-page-split', { proposal: '# Proposal\n\nСтраница проверки делится на две части. Подробности ниже.\n', meta: { schema: 'spec-driven', mcfly: { approval: 'approved', category: 'spec' } } });
  addChange(dir, 'tracker-retry', { proposal: '# Proposal\n\nПовторять запросы к трекеру при сбое связи.\n' }); requestApproval(listChanges(p.openspecChanges).find((c) => c.name === 'tracker-retry'), { now: new Date(2026, 9, 1, 9, 0) });
  run(p, { id: '20261001-0200', slot: '02:00', started_at: new Date(2026, 9, 1, 2, 0).toISOString(), status: 'ok', cost_usd: 4.43, turns: 25, subagents: { spawned: 7, failed: 1 }, attempts: 2 });
  report(p, '20261001-0200', '# Прогон 20261001-0200\n## Простыми словами\nЧто сделано: страница проверки теперь из двух частей.\nЗачем: проверяющим проще найти своё.\nЧто дальше: команда доделает вторую часть.\n## Сделано\n- review-page-split: 1.1, 1.2\n## Нужно от человека\n- Посмотреть новую страницу\n## Метрики прогона\n- 25 ходов\n');
  const html = compose(p);
  assert.doesNotMatch(html, /\$/);
  assert.doesNotMatch(html, /ходов|субагент|попыток/);
  assert.doesNotMatch(html, /mcfly\/runs|20261001-0200/);
  assert.doesNotMatch(html, /review-page-split|tracker-retry/, 'служебных имён изменений нет');
  assert.doesNotMatch(html, /Сделано|Метрики|<blockquote/);
  assert.match(html, /<b>🗣 Прогон 02:00 простыми словами<\/b>\n<b>Что сделано:<\/b> страница проверки теперь из двух частей\.\n<b>Зачем:<\/b> проверяющим проще найти своё\.\n<b>Что дальше:<\/b> команда доделает вторую часть\.\n/);
  assert.match(html, /✅ 02:00 — прошёл успешно, 55 мин\n/);
  assert.match(html, /1\. Одобрить <b>план<\/b>: Повторять запросы к трекеру при сбое связи\./);
  assert.match(html, /🔧 «Страница проверки делится на две части» — сделано 1 из 2 шагов\n⏳ «Повторять запросы к трекеру при сбое связи» — ждёт одобрения/);
  assert.match(html, /2\. Посмотреть новую страницу/);
  // служебного имени нет и на кнопке: подпись та же, что в тексте
  assert.deepEqual(summaryKeyboard(p, cfg), [[{ text: '🗂 Прочитать и решить по одному (1)', callback_data: 'cd:o:-' }], [{ text: '✅ Одобрить план', callback_data: 'ap:tracker-retry' }, { text: '❌ Отклонить', callback_data: 'rj:tracker-retry' }], [{ text: '📋 Очередь (2)', callback_data: 'qu:1' }]]);
  // техника не теряется: она в хвосте для терминала
  const t = tail(p);
  assert.match(t, /^— Технические подробности \(только в терминале\) —\n/);
  assert.match(t, /^20261001-0200: ok, 25 ходов, ~\$4\.43, субагентов 7 \(упало 1\), 55 мин, попыток 2$/m);
  assert.match(t, /^За период: нет событий; прогонов 1 \(успешных 1\), субагентов 7, ~\$4\.43$/m);
  assert.match(t, /^Отчёт 02:00 \(mcfly\/runs\/20261001-0200\/summary\.md\):\n  • review-page-split: 1\.1, 1\.2$/m);
});
test('0.9.0: plainWords — новый формат тремя строками, старый абзац одной строкой, «нет» — пусто', () => {
  const sec = (body) => reportSections(`# Прогон\n## Простыми словами\n${body}\n## Сделано\n- x\n`);
  assert.equal(plainWords(sec('Что сделано: первое\nпродолжение `кода`.\n\nЗачем: второе.\nЧто дальше: третье.')), 'Что сделано: первое продолжение кода.\nЗачем: второе.\nЧто дальше: третье.');
  assert.equal(plainWords(sec('Старые скриншоты теперь сохраняются.\nИх видно в истории.\n- и в списке.')), 'Старые скриншоты теперь сохраняются. Их видно в истории. и в списке.');
  assert.equal(plainWords(sec('нет')), '');
  assert.equal(plainWords(sec('Нет.')), '');
  assert.equal(plainWords(reportSections('# Прогон\n## Сделано\n- x\n')), '');
  assert.equal(plainWords(null), '');
  const long = plainWords(sec(`Что сделано: ${'а'.repeat(2000)}`));
  assert.equal(long.length, 1500); assert.ok(long.endsWith('…'));
  assert.equal(plainWords(sec('Что сделано: раз.\nЗачем: два.'), 20), 'Что сделано: раз.\nЗ…');
});
test('0.9.0: progressWords — «сделано N из M шагов» вместо «N/M»', () => {
  const dir = bareProject();
  const c = (done, open) => ({ name: 'x', tasksDone: done, tasksOpen: open });
  assert.equal(progressWords(dir, c(1, 1)), 'сделано 1 из 2 шагов');
  assert.equal(progressWords(dir, c(0, 1)), 'сделано 0 из 1 шага');
  assert.equal(progressWords(dir, c(3, 8)), 'сделано 3 из 11 шагов');
  assert.equal(progressWords(dir, c(20, 1)), 'сделано 20 из 21 шага');
  assert.equal(progressWords(dir, c(5, 0)), 'сделано 5 из 5 шагов');
  // по настоящему изменению — как в сводке
  const p = paths(dir); addChange(dir, 'real');
  assert.equal(progressWords(p.projectDir, listChanges(p.openspecChanges)[0]), 'сделано 1 из 2 шагов');
});
test('0.9.0: changeTitle без пункта списка — первая фраза описания в кавычках; описания нет — служебное имя', () => {
  const dir = bareProject(); const p = paths(dir);
  addChange(dir, 'a-with', { proposal: '# Proposal: заголовок\n\n## Why\n\nКнопки в `боте` <живут> дольше. Вторая фраза не нужна.\n\n## What\n- x\n' });
  addChange(dir, 'b-empty', { proposal: '' });
  addChange(dir, 'c-heads', { proposal: '# Только заголовок\n\n## Why\n' });
  addChange(dir, 'd-long', { proposal: `${'длинное описание '.repeat(10)}без точки\n` });
  const [a, b, c, d] = listChanges(p.openspecChanges);
  assert.equal(changeTitle(p, a), '«Кнопки в боте <живут> дольше»');
  assert.equal(changeTitle(p, a, (t) => t.replace(/</g, '&lt;')), '«Кнопки в боте &lt;живут> дольше»');
  assert.equal(changeTitle(p, b), 'b-empty');
  assert.equal(changeTitle(p, b, undefined, { short: true }), 'b-empty');
  assert.equal(changeTitle(p, c), 'c-heads', 'одни заголовки — описания нет');
  assert.equal(changeTitle(p, d).length, 82, '80 символов и кавычки'); assert.match(changeTitle(p, d), /^«длинное описание .*…»$/);
  assert.equal(changeTitle(p, d, undefined, { short: true }).length, 52);
});
test('0.18.3: отказ Telegram (не связь) — без пометки досылки и без «дошлю» в тревоге', async () => {
  const dir = bareProject(); const p = paths(dir);
  saveState(p, { last_summary_at: '2026-10-01T07:30:00.109Z' });
  const sent = [];
  const tg = { sendMessage: async (_c, t, opts = {}) => { sent.push(t); if (opts.html) throw new Error('Telegram sendMessage: Bad Request: message is too long'); } };
  process.env.TOK = 'x';
  await assert.rejects(sendSummary(p, { ...cfg, telegram: { chat_id: '1', token_env: 'TOK' } }, { telegram: tg, now: NOW, log: () => {} }));
  assert.equal(loadState(p).summary_pending, undefined);
  assert.doesNotMatch(sent.at(-1), /дошлю/);
});

// 0.28.8 (F82): прогон, где код продукта не менялся, — одна строка вместо пересказа
import { spawnSync as spawnF82 } from 'node:child_process';
test('0.28.8 (F82): пересказ прогона без изменений в продукте сжат до строки; прогон с кодом, задачами или без git — целиком', () => {
  const dir = gitRepo(bareProject()); const p = paths(dir);
  const commitAt = (file, at) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), String(at));
    git(dir, 'add', '-f', file);
    const r = spawnF82('git', ['commit', '-q', '-m', file], { cwd: dir, env: { ...process.env, GIT_AUTHOR_DATE: at.toISOString(), GIT_COMMITTER_DATE: at.toISOString() } });
    assert.equal(r.status, 0, String(r.stderr));
  };
  const at = (h, m = 0) => new Date(2026, 9, 1, h, m);
  const PLAIN = (i) => `## Простыми словами\nЧто сделано: прогон ${i} подробно.\nЗачем: польза ${i}.\nЧто дальше: шаг ${i}.\n`;
  for (const [i, h] of [[1, 1], [2, 3], [3, 5]]) { run(p, { id: `20261001-0${h}00`, slot: `0${h}:00`, status: 'ok', started_at: at(h).toISOString(), ended_at: at(h, 30).toISOString() }); report(p, `20261001-0${h}00`, PLAIN(i)); }
  commitAt('src/app.js', at(1, 10)); // 01:00 — код продукта
  commitAt('mcfly/progress.md', at(3, 35)); commitAt('openspec/changes/x/proposal.md', at(3, 20)); commitAt('design/samples/x/01-light.png', at(3, 22)); // 03:00 — только служебное, план и его образцы (0.28.9, F83)
  commitAt('src/late.js', at(4, 50)); // после окна прогона 03:00 (конец + 10 минут) — не его
  appendMetric(p, { type: 'event', at: at(3, 20).toISOString(), run_id: '20261001-0300', key: 'changes_proposed', value: 1, change: 'x' });
  appendMetric(p, { type: 'event', at: at(5, 20).toISOString(), run_id: '20261001-0500', key: 'tasks_done', value: 2, change: '' }); // 05:00 — задачи закрыты
  const d = li(p); ai(d, { title: 'Идея ночи', benefit: 'y', source: 'team', size: 'S', now: at(3, 15) }); si(p, d);
  const html = compose(p);
  assert.match(html, /<b>🗣 Прогон 01:00 простыми словами<\/b>\n<b>Что сделано:<\/b> прогон 1 подробно\./);
  assert.match(html, /\n\n<b>🗣 Прогон 03:00:<\/b> в продукте ничего не менялось; планов на одобрение: 1; новые предложения: I1\n\n/);
  assert.doesNotMatch(html, /прогон 2 подробно/);
  assert.match(html, /<b>🗣 Прогон 05:00 простыми словами<\/b>\n<b>Что сделано:<\/b> прогон 3 подробно\./);
  // без git о работе судить нельзя — пересказ целиком
  const bare = paths(bareProject());
  run(bare, { id: '20261001-0300', slot: '03:00', status: 'ok', started_at: at(3).toISOString(), ended_at: at(3, 30).toISOString() }); report(bare, '20261001-0300', PLAIN(2));
  assert.match(compose(bare), /<b>🗣 Прогон 03:00 простыми словами<\/b>\n<b>Что сделано:<\/b> прогон 2 подробно\./);
});
