// 0.30.0: карточки по одной вместо списка — порядок, полный текст, кнопки, отмена, картинки, запасной показ
import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { paths } from '../src/state.js';
import { loadIdeas, saveIdeas, addIdea, setCard, holdIdea, transitionIdea, cardOrder, openIdeas } from '../src/ideas.js';
import { listChanges, pendingApprovals, approvalDeadline, isAutoApprovable, expireApprovals, requestApproval, fastTrackBlock } from '../src/approvals.js';
import { loadFindings, saveFindings, addFinding } from '../src/findings.js';
import { cardFeed, applyCard, renderCard, showCard, openCards, changeKey, cardKeyOf } from '../src/cards.js';
import { createTelegram, extractMessages } from '../src/telegram.js';
import { pullAnswers } from '../src/pull.js';
import { buildContext } from '../src/context.js';
import { summaryKeyboard, htmlToPlain } from '../src/summary.js';
import { cfg as base, bareProject, addChange, tmpDir } from './helpers.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'mcfly');
process.env.MCFLY_TEST_TG = 'T';
const cfg = { ...base, telegram: { chat_id: '42', token_env: 'MCFLY_TEST_TG' }, findings: { enabled: true, inbox: '~/не-пишем-сюда/x.txt' } };
const NOW = new Date(2026, 11, 24, 12, 0);
const idea = (d, title, o = {}) => addIdea(d, { title, benefit: `польза: ${title}`, source: 'team', size: 'S', now: NOW, ...o });
const CARD = { title: 'Название можно поменять', now: 'Сейчас никак.', after: 'Нажали «⋯» — «Название».', why: 'Не заводить заново.' };
function project(list = []) {
  const dir = bareProject(); const p = paths(dir); const d = loadIdeas(p);
  for (const [title, card, o] of list) { const x = idea(d, title, o); if (card) assert.equal(setCard(d, x.id, { ...CARD, title, ...card }, NOW).error, undefined); }
  saveIdeas(p, d); return { dir, p };
}
const plan = (dir, name, mcfly = {}, proposal = '## Простыми словами\nБудет удобнее.\n') => addChange(dir, name, { proposal, meta: { mcfly: { approval: 'pending', category: 'spec', requested_at: NOW.toISOString(), ...mcfly } } });
const keys = (p, now = NOW) => cardFeed(p, cfg, now).map((x) => x.key);
const press = (p, act, key, now = NOW) => applyCard(p, cfg, { act, key }, now);
const get = (p, id) => loadIdeas(p).ideas.find((x) => x.id === id);
const datas = (rows) => rows.flat().map((b) => b.callback_data);
/** Подставной Telegram: refuse(method, payload) → текст отказа или ''. */
function fakeTg(refuse = () => '') {
  const tg = { calls: [], answers: [], updates: [], id: 100 };
  const act = (method, x) => { const no = refuse(method, x); tg.calls.push({ method, ...x, ...(no ? { refused: true } : {}) }); if (no) throw no instanceof Error ? no : new Error(`Telegram ${method}: ${no}`); };
  Object.assign(tg, {
    async sendCard(chat, html, o = {}) { act('card', { html, ...o }); return { message_id: o.messageId || ++tg.id }; },
    async editText(chat, id, text, o = {}) { act('edit', { text, messageId: id, ...o }); return { message_id: id }; },
    async sendMessage(chat, text, o = {}) { act('send', { text, ...o }); return [{ message_id: ++tg.id }]; },
    async sendPhotos(chat, files, o = {}) { act('photos', { files, ...o }); return []; },
    async answerCallbackQuery(id, text) { tg.answers.push(text); },
    async getUpdates(offset) { return tg.updates.filter((u) => u.update_id >= offset); },
  });
  return tg;
}

test('порядок: планы → возвращённое → предложения по важности и заметности → находки; без оценки — перед «когда-нибудь»', () => {
  const { dir, p } = project([['когда-нибудь', { priority: 4, effect: 'daily' }], ['без карточки', null], ['полезно невидимое', { priority: 3, effect: 'none' }], ['полезно заметное', { priority: 3, effect: 'daily' }],
    ['поломка', { priority: 1, effect: 'none' }], ['к вехе', { priority: 2, effect: 'sometimes' }], ['возвращён', null]]);
  const d = loadIdeas(p); transitionIdea(d, 'I7', 'taken', { actor: 'bot' }); holdIdea(d, 'I7', 'проблемы нет'); saveIdeas(p, d);
  plan(dir, 'add-b'); plan(dir, 'add-a', { held: true, note: 'дубль' });
  const f = loadFindings(p); addFinding(f, { text: 'бот молчит' }); saveFindings(p, f);
  assert.deepEqual(keys(p), ['add-b', 'add-a', 'I7', 'I5', 'I6', 'I4', 'I3', 'I2', 'I1', 'F1']);
  assert.deepEqual(summaryKeyboard(p, cfg)[0], [{ text: '🗂 Прочитать и решить по одному (3)', callback_data: 'cd:o:-' }]);
});

test('карточка предложения: сейчас, будет, почему важно; кнопки; «Нужен макет» только без картинки и у видимого', () => {
  const { dir, p } = project([['А <b>', { priority: 1, effect: 'daily' }, { needsOwner: 'посмотреть вид', how: 'поле в `Edit.kt`' }], ['Б', { priority: 2, effect: 'none' }], ['В', { priority: 3, effect: 'daily' }]]);
  const c = renderCard(p, cfg, { key: 'I1' }, NOW);
  assert.match(c.rich, /<h4>💡 А &lt;b&gt;<\/h4><p><i>1 из 3 · I1 · 🔴 поломка · 👁 заметно каждый день · небольшая работа<\/i><\/p><p><b>Сейчас\.<\/b> Сейчас никак\.<\/p><p><b>Будет\.<\/b>[^]*<b>Почему важно\.<\/b>[^]*От вас понадобится:<\/b> посмотреть вид/);
  assert.deepEqual(datas(c.keyboard), ['cd:t:I1', 'cd:f:I1', 'cd:s:I1', 'cd:x:I1', 'cd:p:I1', 'cd:i:I1', 'cd:n:I1']);
  assert.ok(!datas(renderCard(p, cfg, { key: 'I2' }, NOW).keyboard).includes('cd:p:I2'), 'снаружи не видно — макет не нужен');
  assert.match(renderCard(p, cfg, { key: 'I1', mode: 'details' }, NOW).rich, /польза: А &lt;b&gt;[^]*поле в <code>Edit\.kt<\/code>/);
  assert.deepEqual(datas(renderCard(p, cfg, { key: 'I1', mode: 'snooze' }, NOW).keyboard).slice(0, 4), ['cd:w:I1', 'cd:m:I1', 'cd:d:I1', 'cd:b:I1']);
  fs.writeFileSync(path.join(dir, 'a.png'), 'x'); const d = loadIdeas(p); setCard(d, 'I3', { images: ['a.png', 'net.png'] }, NOW); saveIdeas(p, d);
  const v = renderCard(p, cfg, { key: 'I3' }, NOW);
  assert.match(v.rich, /<img src="tg:\/\/photo\?id=p0"\/>/); assert.match(v.rich, /Картинка не найдена: net\.png/); assert.equal(v.images.length, 1);
  assert.ok(!datas(v.keyboard).includes('cd:p:I3')); assert.ok(datas(v.keyboard).includes('cd:v:I3') && !datas(v.keyboard).includes('cd:n:I3'), 'последняя — без «Дальше»');
});

test('решения: взять, первым, отложить, отклонить, макет — и отмена каждого', () => {
  const { p } = project([['А', { priority: 1, effect: 'daily' }], ['Б', { priority: 2, effect: 'daily' }], ['В', { priority: 3, effect: 'daily' }]]);
  const start = loadIdeas(p).ideas;
  for (const [act, check] of [['t', (x) => x.status === 'taken'], ['f', (x) => x.status === 'taken' && x.first_at], ['x', (x) => x.status === 'rejected'], ['d', (x) => x.status === 'discuss'], ['w', (x) => x.snooze_until === '2026-12-31'], ['m', (x) => x.snooze_until === '2027-01-23'], ['p', (x) => x.mockup_at]]) {
    const r = press(p, act, 'I1');
    assert.ok(check(get(p, 'I1')), act); assert.equal(r.key, act === 'p' ? 'I2' : 'I2', `${act}: на месте решённого — следующая`); assert.equal(r.undoKey, 'I1');
    assert.ok(datas(renderCard(p, cfg, r, NOW).keyboard).includes('cd:u:I1'));
    const u = press(p, 'u', 'I1'); assert.equal(u.key, 'I1'); assert.match(u.notice, /отменено/);
    assert.deepEqual(loadIdeas(p).ideas, start, `${act}: отмена вернула как было`);
  }
  assert.match(fs.readFileSync(p.answers, 'utf8'), /владелец отменил своё решение по I1/);
  assert.equal(press(p, 'u', 'I1').toast, 'Отменить уже нельзя');
});

test('повторное нажатие и кнопка по решённому пункту ничего не меняют; отменить пошедшее в работу нельзя', () => {
  const { p } = project([['А', { priority: 1, effect: 'daily' }], ['Б', { priority: 2, effect: 'daily' }], ['В', { priority: 3, effect: 'daily' }]]);
  press(p, 'x', 'I2'); const log = fs.readFileSync(p.answers, 'utf8');
  const again = press(p, 't', 'I2');
  assert.equal(again.toast, 'По этому пункту уже решено'); assert.equal(again.key, 'I3', 'осталась та же следующая'); assert.equal(again.undoKey, 'I2');
  assert.equal(get(p, 'I2').status, 'rejected'); assert.equal(fs.readFileSync(p.answers, 'utf8'), log);
  press(p, 't', 'I1'); const d = loadIdeas(p); transitionIdea(d, 'I1', 'planned', { actor: 'team', change: 'add-a' }); saveIdeas(p, d);
  assert.match(press(p, 'u', 'I1').toast, /уже изменился/); assert.equal(get(p, 'I1').status, 'planned');
  assert.equal(press(p, 'g', 'I3').toast, ''); assert.equal(get(p, 'I3').status, 'proposed', 'чужое действие для этого вида карточки');
});

test('отложенный пункт скрыт из счёта и вернётся сам; замечание и макет — в конец до ответа команды', () => {
  const { p } = project([['А', { priority: 1, effect: 'daily' }], ['Б', { priority: 4, effect: 'none' }]]);
  press(p, 'w', 'I1'); assert.deepEqual(keys(p), ['I2']); assert.equal(openIdeas(loadIdeas(p), cfg, NOW).length, 1);
  assert.deepEqual(keys(p, new Date(2026, 11, 31, 0, 1)), ['I1', 'I2']);
  press(p, 'u', 'I1'); press(p, 'p', 'I1'); assert.deepEqual(keys(p), ['I2', 'I1']);
  assert.match(renderCard(p, cfg, { key: 'I1' }, NOW).rich, /Макет заказан/);
  const empty = project(); assert.match(renderCard(empty.p, cfg, { key: null }, NOW).plain, /Предложений пока нет/);
});

test('план: весь текст, образцы с картинками, одобрение и отмена; «Не нужно» закрывает план с пунктом', () => {
  const long = Array.from({ length: 90 }, (_, i) => `Строка ${i} — подробность плана.`).join('\n');
  const { dir, p } = project([['А', { priority: 1, effect: 'daily' }]]);
  let d = loadIdeas(p); transitionIdea(d, 'I1', 'taken', { actor: 'bot' }); transitionIdea(d, 'I1', 'planned', { actor: 'team', change: 'add-a' }); saveIdeas(p, d);
  fs.writeFileSync(path.join(dir, 's.png'), 'x');
  plan(dir, 'add-a', { idea: 'I1' }, `## Простыми словами\n${long}\n\n## Как это будет выглядеть\n### Меню\n\`\`\`\nтекст меню\n\`\`\`\nКартинка: s.png\n### Ответ\n\`\`\`\nГотово <ок>\n[Да] [Нет]\n\`\`\`\n`);
  const c = renderCard(p, cfg, { key: 'add-a' }, NOW);
  assert.match(c.rich, /📋 План: А/); assert.match(c.rich, /Строка 0 [^]*Строка 89 /); assert.match(c.rich, /<figcaption>1\. Меню<\/figcaption>/); assert.match(c.rich, /2\. Ответ[^]*<blockquote>Готово &lt;ок&gt;<br>\[Да\] \[Нет\]<\/blockquote>/);
  const r = press(p, 'a', 'add-a'); assert.equal(r.approved, true); assert.equal(listChanges(p.openspecChanges)[0].mcfly.approval, 'approved');
  press(p, 'u', 'add-a'); assert.equal(listChanges(p.openspecChanges)[0].mcfly.approval, 'pending');
  press(p, 'a', 'add-a'); const tasks = path.join(dir, 'openspec/changes/add-a/tasks.md'); const was = fs.readFileSync(tasks, 'utf8');
  fs.writeFileSync(tasks, was.replace('- [ ]', '- [x]')); assert.match(press(p, 'u', 'add-a').toast, /уже изменился/, 'прогон сделал шаг — одобрение не отменить');
  fs.writeFileSync(tasks, was); press(p, 'u', 'add-a');
  press(p, 'x', 'add-a'); assert.equal(listChanges(p.openspecChanges)[0].mcfly.closed, true); assert.equal(get(p, 'I1').status, 'rejected');
  press(p, 'u', 'add-a'); assert.equal(listChanges(p.openspecChanges)[0].mcfly.closed, undefined); assert.equal(get(p, 'I1').status, 'planned');
});

test('отложенный план: не в очереди одобрений, молчанием не одобряется сразу после возврата; запрос заново снимает пометки', () => {
  const { dir, p } = project(); plan(dir, 'add-a');
  press(p, 'w', 'add-a'); const c = () => listChanges(p.openspecChanges)[0];
  assert.equal(pendingApprovals([c()], NOW).length, 0);
  const back = new Date(2026, 11, 31, 0, 5);
  assert.equal(pendingApprovals([c()], back).length, 1); assert.ok(approvalDeadline(c(), cfg) > back); assert.equal(expireApprovals([c()], cfg, back).length, 0);
  assert.match(buildContext(p, cfg, { now: NOW }) || '', /Планы отложены владельцем до даты[^\n]*add-a — до 2026-12-31/);
  requestApproval(c(), { now: NOW }); assert.equal(c().mcfly.snooze_until, undefined);
});

test('текст плана: код и жирный не пересекаются, строки файла собраны в абзац, название — не подпись', () => {
  const { dir, p } = project();
  plan(dir, 'add-a', {}, '## Простыми словами\n**Как будет.** Задание само готовит файл `a**b` каждую ночь, а утром присылает вам короткий\nитог **с `кодом` внутри**.\n- раз\n- два\n');
  const { rich } = renderCard(p, cfg, { key: 'add-a' }, NOW);
  assert.match(rich, /<h4>📋 План: Задание само готовит файл ab /); assert.match(rich, /<b>Как будет\.<\/b>[^]*<code>a\*\*b<\/code>[^]*короткий итог <b>с <code>кодом<\/code> внутри<\/b>\.<br>• раз<br>• два/);
});

test('длинное имя изменения: короткий ключ, кнопка в пределах 64 байт и работает; память хранит имя', async () => {
  const name = `add-${'very-long-name-'.repeat(5)}x`; const { dir, p } = project(); plan(dir, name);
  const key = changeKey(name); assert.match(key, /^#[0-9a-f]{12}$/); assert.deepEqual(keys(p), [key]);
  for (const x of datas(renderCard(p, cfg, { key }, NOW).keyboard)) assert.ok(Buffer.byteLength(x) <= 64, x);
  await showCard(fakeTg(), '42', p, cfg, { key }, { messageId: 7, now: NOW }); assert.equal(cardKeyOf(p, 7), name);
  press(p, 'a', key); assert.equal(listChanges(p.openspecChanges)[0].mcfly.approval, 'approved');
});

const cq = (id, data, mid = 7) => ({ update_id: id, callback_query: { id: `c${id}`, data, from: { id: 42 }, message: { message_id: mid, chat: { id: 42 }, date: 1700000000 } } });
const reply = (id, text, mid) => ({ update_id: id, message: { message_id: 900 + id, chat: { id: 42 }, text, date: 1700000000, reply_to_message: { message_id: mid } } });
const pull = (dir, p, tg) => pullAnswers({ projectDir: dir, cfg, p, telegram: tg, now: NOW, log: () => {}, startRun: () => {}, quietEmpty: true });

test('бот: «предложения» открывает карточку, кнопка листает на месте, ответ текстом — замечание команде', async () => {
  const { dir, p } = project([['А', { priority: 1, effect: 'daily' }], ['Б', { priority: 2, effect: 'daily' }]]);
  const tg = fakeTg(); tg.updates = [{ update_id: 1, message: { message_id: 1, chat: { id: 42 }, text: '💡 Предложения', date: 1700000000 } }];
  await pull(dir, p, tg); assert.equal(tg.calls.length, 1); assert.match(tg.calls[0].html, /💡 А/); const mid = tg.id;
  tg.updates.push(cq(2, 'cd:t:I1', mid)); await pull(dir, p, tg);
  assert.equal(tg.calls.length, 2, 'без отдельного сообщения «взято»'); assert.equal(tg.calls[1].messageId, mid); assert.match(tg.calls[1].html, /✅ I1 взято[^]*💡 Б/); assert.match(tg.answers[0], /I1 взято/);
  tg.updates.push(reply(3, 'не «Название», а «Переименовать»', mid)); await pull(dir, p, tg);
  assert.match(tg.calls.at(-1).text, /✏️ I2: записал/); assert.equal(get(p, 'I2').remark, 'не «Название», а «Переименовать»'); assert.equal(get(p, 'I2').remark_new, true);
  assert.match(buildContext(p, cfg, { now: NOW }), /Карточки с замечанием владельца[^\n]*I2 — «не «Название», а «Переименовать»»/);
  const d = loadIdeas(p); setCard(d, 'I2', { after: 'Нажали «Переименовать».' }, NOW); assert.equal(d.ideas[1].remark_new, undefined);
  tg.updates.push(reply(4, 'статус', mid)); await pull(dir, p, tg); assert.equal(get(p, 'I2').remark, 'не «Название», а «Переименовать»', 'команда ответом остаётся командой');
});

test('бот: прежние кнопки работают; обрыв связи после решения не повторяет его', async () => {
  const { dir, p } = project([['А', null], ['Б', null], ['В', null]]);
  const tg = fakeTg(); tg.updates = [cq(1, 'ib:I1'), cq(2, 'ix:I2'), cq(3, 'il:2')]; await pull(dir, p, tg);
  assert.equal(get(p, 'I1').status, 'taken'); assert.equal(get(p, 'I2').status, 'discuss'); assert.match(tg.calls.at(-1).html, /💡 В/);
  const down = fakeTg(() => Object.assign(new Error('fetch failed'), { unclear: true })); down.updates = [cq(4, 'cd:x:I3')];
  await pull(dir, p, down); await pull(dir, p, down);
  assert.equal(get(p, 'I3').status, 'rejected'); assert.equal(fs.readFileSync(p.answers, 'utf8').match(/не нужно I3/g).length, 1); assert.equal(down.calls.length, 1, 'сбой связи — не повод слать другой вид');
});

test('план с замечанием: молчанием и быстрым путём не одобряется, команда видит замечание', async () => {
  const { dir, p } = project(); plan(dir, 'add-a'); const tg = fakeTg(); await openCards(tg, '42', p, cfg, { now: NOW });
  tg.updates = [reply(1, 'без лишней кнопки', tg.id)]; await pull(dir, p, tg);
  const c = listChanges(p.openspecChanges)[0]; assert.equal(isAutoApprovable(c, cfg), false);
  assert.match(fastTrackBlock({ ...c, tasksOpen: 1 }, [{ id: 'I1', size: 'S' }], { ...cfg, ideas: { ...cfg.ideas, fast_sizes: ['S'] } }), /замечание/);
  assert.match(buildContext(p, cfg, { now: NOW }), /add-a[^\n]*ЗАМЕЧАНИЕ ВЛАДЕЛЬЦА: «без лишней кнопки»/);
});

test('план исправлен по замечанию: новый запрос не одобряет его в обход владельца; решение владельца снимает пометку', () => {
  const { dir, p } = project([['А', { priority: 1, effect: 'daily' }]]); const d = loadIdeas(p); transitionIdea(d, 'I1', 'taken', { actor: 'bot' }); saveIdeas(p, d);
  const quiet = '## Простыми словами\nТихая правка.\n\n## Как это будет выглядеть\nВидимых изменений нет.\n';
  fs.writeFileSync(path.join(dir, 'mcfly/config.yaml'), 'project: demo\nideas:\n  fast_sizes: [S]\n');
  const c = () => listChanges(p.openspecChanges)[0]; const ask = (...a) => spawnSync('node', [BIN, 'approval', 'request', 'add-a', ...a, '--project', dir], { encoding: 'utf8' });
  plan(dir, 'add-a', { idea: 'I1', remark: 'короче' }, quiet);
  const r = ask('--idea', 'I1'); assert.equal(r.status, 0, r.stderr); assert.equal(c().mcfly.remark, undefined); assert.equal(c().mcfly.approval, 'pending', r.stdout); assert.equal(c().mcfly.owner_review, true);
  ask('--idea', 'I1'); assert.equal(c().mcfly.approval, 'pending', 'и повторный запрос не обходит');
  press(p, 'a', 'add-a'); assert.equal(c().mcfly.approval, 'approved'); assert.equal(c().mcfly.owner_review, undefined);
  plan(dir, 'add-a', { remark: 'короче' }, quiet); requestApproval(c(), { now: NOW }); assert.equal(isAutoApprovable(c(), cfg), false, 'молчанием — тоже нет');
});

test('контроль: такой же план без замечания быстрым путём одобряется', () => {
  const { dir, p } = project([['А', { priority: 1, effect: 'daily' }]]); const d = loadIdeas(p); transitionIdea(d, 'I1', 'taken', { actor: 'bot' }); saveIdeas(p, d);
  fs.writeFileSync(path.join(dir, 'mcfly/config.yaml'), 'project: demo\nideas:\n  fast_sizes: [S]\n');
  plan(dir, 'add-a', { idea: 'I1' }, '## Простыми словами\nТихая правка.\n\n## Как это будет выглядеть\nВидимых изменений нет.\n');
  const r = spawnSync('node', [BIN, 'approval', 'request', 'add-a', '--idea', 'I1', '--project', dir], { encoding: 'utf8' });
  assert.equal(listChanges(p.openspecChanges)[0].mcfly.approval, 'approved', r.stdout + r.stderr);
});

test('Telegram отказал: без картинок внутри, затем обычным сообщением — текст целиком, кнопки под последним', async () => {
  const { dir, p } = project([['А', { priority: 1, effect: 'daily', after: `Начало. ${'слово '.repeat(1500)}Конец.` }]]);
  fs.writeFileSync(path.join(dir, 'a.png'), 'x'); const d = loadIdeas(p); setCard(d, 'I1', { images: ['a.png'] }, NOW); saveIdeas(p, d);
  const noPics = fakeTg((m, x) => (m === 'card' && x.files?.length ? 'Bad Request: PHOTO_INVALID_DIMENSIONS' : ''));
  await showCard(noPics, '42', p, cfg, { key: 'I1' }, { messageId: 7, now: NOW });
  assert.deepEqual(noPics.calls.map((c) => c.method), ['card', 'photos', 'card']); assert.equal(noPics.calls[2].messageId, null, 'карточка — под картинками'); assert.doesNotMatch(noPics.calls[2].html, /<img/);
  const old = fakeTg((m) => (m === 'card' ? 'Bad Request: rich messages are not allowed' : ''));
  await showCard(old, '42', p, cfg, { key: 'I1' }, { messageId: 7, now: NOW });
  const sent = old.calls.filter((c) => c.method === 'send'); assert.ok(sent.length > 1); for (const s of sent) assert.ok(s.text.length <= 4000);
  assert.equal((sent.map((s) => htmlToPlain(s.text)).join(' ').match(/слово/g) || []).length, 1500); assert.match(sent.map((s) => s.text).join(''), /Конец\./);
  assert.deepEqual(sent.map((s) => !!s.keyboard), sent.map((_, i) => i === sent.length - 1));
  const same = fakeTg(() => 'Bad Request: message is not modified'); await showCard(same, '42', p, cfg, { key: 'I1' }, { messageId: 7, now: NOW }); assert.equal(same.calls.length, 1);
  const gone = fakeTg((m, x) => (x.messageId ? "Bad Request: message can't be edited" : '')); await showCard(gone, '42', p, cfg, { key: 'I1' }, { messageId: 7, now: NOW });
  assert.deepEqual(gone.calls.map((c) => c.messageId), [7, null]);
});

test('клиент: карточка с картинками — multipart с media, на месте — editMessageText; разбор кнопки cd:', async () => {
  const f = path.join(tmpDir(), 'a.png'); fs.writeFileSync(f, 'x'); const got = [];
  const tg = createTelegram({ token: 'T', fetchImpl: async (url, o) => { got.push([url.split('/').at(-1), o.body]); return { status: 200, json: async () => ({ ok: true, result: { message_id: 5 } }) }; } });
  await tg.sendCard('42', '<p>x</p>', { files: [f], keyboard: [[{ text: 'a', callback_data: 'cd:n:I1' }]] }); await tg.sendCard('42', '<p>y</p>', { messageId: 5 });
  assert.equal(got[0][0], 'sendRichMessage'); assert.deepEqual(JSON.parse(got[0][1].get('rich_message')).media, [{ id: 'p0', media: { type: 'photo', media: 'attach://p0' } }]); assert.ok(got[0][1].get('p0')); assert.match(got[0][1].get('reply_markup'), /cd:n:I1/);
  assert.equal(got[1][0], 'editMessageText'); assert.deepEqual(JSON.parse(got[1][1]), { chat_id: '42', message_id: 5, rich_message: { html: '<p>y</p>' } });
  assert.deepEqual(extractMessages([cq(1, 'cd:x:add-a')], '42').messages[0].card, { act: 'x', key: 'add-a' });
});

test('mcfly ideas card: проверка полей и картинки, работает в прогоне; контекст называет пункты без карточки', () => {
  const { dir, p } = project([['А', null], ['Б', null]]);
  const run = (...a) => spawnSync('node', [BIN, 'ideas', ...a, '--project', dir], { encoding: 'utf8', env: { ...process.env, MCFLY_RUN_ID: '20261224-0200' } });
  assert.match(run('card', 'I1', '--title', 'Т').stderr, /не хватает: --now, --after, --why, --priority, --effect/);
  const full = ['card', 'I1', '--title', 'Т', '--now', 'н', '--after', 'б', '--why', 'п', '--priority', '2', '--effect', 'daily'];
  assert.match(run(...full, '--image', 'net.png').stderr, /Картинка не найдена: net\.png/); assert.match(run(...full.slice(0, -1), 'often').stderr, /--effect: daily/);
  const ok = run(...full); assert.equal(ok.status, 0, ok.stderr); assert.equal(get(p, 'I1').priority, 2); assert.equal(get(p, 'I1').title, 'А', 'само предложение прежнее');
  assert.match(buildContext(p, cfg, { now: NOW }), /Без карточки 1, подготовь в этом прогоне \(mcfly ideas card\): I2/);
  assert.equal(cardOrder(loadIdeas(p), cfg, NOW)[0].id, 'I1');
});

test('0.31.4 (F98): ideas list --no-card — только «в списке» без карточки; нет таких — так и сказано, и в контексте тоже', () => {
  const dir = bareProject(); const p = paths(dir);
  const d = loadIdeas(p); for (const t of ['Первый', 'Второй', 'Третий']) addIdea(d, { title: t, benefit: 'польза', source: 'team', size: 'S' });
  assert.equal(setCard(d, 'I1', { ...CARD, title: 'Первый', priority: 3, effect: 'daily' }, NOW).error, undefined); transitionIdea(d, 'I3', 'taken', { actor: 'session' }); saveIdeas(p, d);
  const list = () => spawnSync(process.execPath, [path.resolve('bin/mcfly'), 'ideas', 'list', '--no-card', '--project', dir], { encoding: 'utf8' });
  const r = list(); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /^I2 /m); assert.doesNotMatch(r.stdout, /^I[13] /m);
  assert.doesNotMatch(buildContext(p, cfg, { now: NOW }), /Карточки есть у всех/);
  const e = loadIdeas(p); setCard(e, 'I2', { ...CARD, title: 'Второй', priority: 3, effect: 'daily' }, NOW); saveIdeas(p, e);
  assert.match(list().stdout, /Без карточки пунктов нет/);
  assert.match(buildContext(p, cfg, { now: NOW }), /Карточки есть у всех пунктов «в списке»/);
});
