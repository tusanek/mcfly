import crypto from 'node:crypto';
import path from 'node:path';
import { readJson, writeJson, appendText, fmtLocal, fmtShort, truncate } from './util.js';
import { listChanges, pendingApprovals, proposalSamples, sampleImage, condenseNote, planCodeNote, isAutoApprovable, approvalDeadline, restoreMeta } from './approvals.js';
import { loadIdeas, saveIdeas, allIdeas, cardOrder, PRIORITY_RU, EFFECT_RU } from './ideas.js';
import { loadFindings, saveFindings, newFindings, findingsEmpty } from './findings.js';
import { applyMessages } from './answers.js';
import { escHtml, splitHtml, isLinkError } from './summary.js';
import { isUnclearSend } from './telegram.js';
import { currentRun } from './runner.js';

/**
 * Карточки по одной (0.30.0): всё, что ждёт решения владельца, — лентой в одном сообщении бота. Один пункт целиком, с картинками
 * и кнопками; решение применяется теми же командами, что и текст («берём I7»), и на месте карточки появляется следующая.
 * Кнопки — cd:<действие>:<ключ>; ключ — номер пункта (I7, F3) или имя изменения. Память карточек — mcfly/logs/cards.json (вне git):
 * shown — какой пункт или изменение показаны в сообщении (ответ на него текстом — замечание), undo — снимки «до» и «после» для «↩ Отменить».
 */
const KEEP = 50;
const DATA_MAX = 64; // предел callback_data в Telegram, байт
const TEXT_MAX = 32_000; const BLOCKS_MAX = 450; const PICS_MAX = 50; // пределы расширенного сообщения: 32768 знаков, 500 блоков, 50 вложений
const RICH_RETRY_MS = 24 * 3600_000; // Telegram отказал в расширенных сообщениях — столько шлём обычные
const file = (p) => path.join(p.logs, 'cards.json');
const memory = (p) => ({ shown: {}, undo: {}, ...readJson(file(p), {}) });
const last = (o) => Object.fromEntries(Object.entries(o).slice(-KEEP));
const remember = (p, m) => writeJson(file(p), { ...m, shown: last(m.shown), undo: last(m.undo) });
/** Пункт, показанный в сообщении messageId, или null: ответ на карточку текстом — замечание к нему. */
export const cardKeyOf = (p, messageId) => memory(p).shown[messageId] || null;

/** Ключ изменения для кнопки: имя, а не влезающее в 64 байта — короткий отпечаток имени. */
export const changeKey = (name) => (Buffer.byteLength(`cd:x:${name}`) <= DATA_MAX ? name : `#${crypto.createHash('sha256').update(name).digest('hex').slice(0, 12)}`);

/**
 * Лента: [{ key, kind: plan | heldPlan | heldIdea | idea | finding, … }]. Порядок: готовые планы и возвращённое командой (без владельца
 * стоят), предложения по важности и заметности, находки для mcfly.
 */
export function cardFeed(p, cfg, now = new Date()) {
  const pend = pendingApprovals(listChanges(p.openspecChanges), now);
  const plan = (c) => ({ key: changeKey(c.name), kind: c.mcfly.held ? 'heldPlan' : 'plan', change: c });
  const data = cfg.ideas?.enabled ? loadIdeas(p) : { ideas: [] };
  const found = cfg.findings?.enabled === false ? [] : newFindings(loadFindings(p));
  return [...pend.filter((c) => !c.mcfly.held).map(plan), ...pend.filter((c) => c.mcfly.held).map(plan),
    ...data.ideas.filter((x) => x.status === 'taken' && x.held_at).map((x) => ({ key: x.id, kind: 'heldIdea', idea: x })),
    ...cardOrder(data, cfg, now).map((x) => ({ key: x.id, kind: 'idea', idea: x })),
    ...found.map((x) => ({ key: x.id, kind: 'finding', finding: x }))];
}

const SIZE_RU = { S: 'небольшая работа', M: 'средняя работа', L: 'большая работа' };
const SOURCE_RU = { run: 'заметила команда в прогоне', session: 'заметила сессия Claude Code', owner: 'ваше сообщение' };
const OWNER = new Set(['owner-backlog', 'owner-note']);
/** Переносы внутри абзаца (файл разбит по ширине) — пробелами; список, заголовок, таблица и пустая строка начинают новую строку. */
const unwrap = (t) => String(t || '').trim().split('\n').reduce((out, line) => {
  const prev = out.at(-1); const starts = /^\s*([-*•|>#]|\d+[.)]\s|$)/.test(line) && !/^\s*\*\*/.test(line);
  if (out.length && prev.trim() && !starts && !/^\s*[#|]/.test(prev) && prev.length > 60) out[out.length - 1] = `${prev.trimEnd()} ${line.trim()}`; else out.push(line);
  return out;
}, []).join('\n');
/** Текст роли → HTML: `код`, **жирный**, списки точками; остальное экранировано. Код — отдельными кусками: ** внутри него не разметка. */
const md = (t) => {
  const code = [];
  return escHtml(unwrap(t).replace(/\u0000/g, '')).replace(/`([^`\n]+)`/g, (_, x) => `\u0000${code.push(x) - 1}\u0000`)
    .replace(/^#{3,6}\s+(.+)$/gm, (_, x) => `<b>${x.replace(/\*\*/g, '')}</b>`).replace(/\*\*([^*\n<>]+)\*\*/g, '<b>$1</b>').replace(/^(\s*)[-*]\s+/gm, '$1• ')
    .replace(/\u0000(\d+)\u0000/g, (_, n) => `<code>${code[n]}</code>`);
};
const text = (html) => ({ t: 'p', html });
const part = (label, body) => (String(body || '').trim() ? [text(`<b>${label}</b> ${md(body)}`)] : []);
const picture = (abs, caption = '') => ({ t: 'img', file: abs, caption });
/** Картинки по путям от корня проекта; ненайденные — строкой, а не молча. */
function pictures(p, rels, caption = '') {
  const found = rels.map((rel) => [rel, sampleImage(p.projectDir, rel)]);
  const lost = found.filter(([, f]) => !f).map(([rel]) => rel);
  return { pics: found.filter(([, f]) => f).map(([, f]) => picture(f, caption)), lost: lost.length ? [text(`<i>Картинка не найдена: ${lost.map(escHtml).join(', ')}</i>`)] : [] };
}

/** Разделы proposal.md: [{ title, body }] — для карточки плана. */
function sections(md_) {
  const out = []; let cur = null; let fence = false;
  for (const line of String(md_ || '').split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence;
    const h = !fence && /^##\s+(.+?)\s*$/.exec(line);
    if (h) { cur = { title: h[1], lines: [] }; out.push(cur); } else if (cur) cur.lines.push(line);
    else if (!/^#\s/.test(line) && line.trim()) { cur = { title: '', lines: [line] }; out.push(cur); }
  }
  return out.map((s) => ({ title: s.title, body: s.lines.join('\n').trim() })).filter((s) => s.body);
}
function planBlocks(p, cfg, c, held) {
  const secs = sections(c.proposal); const plain = secs.find((s) => /^простыми словами$/i.test(s.title));
  const shown = plain ? [{ title: '', body: plain.body }] : secs.filter((s) => !/^как это будет выглядеть$/i.test(s.title));
  const B = [];
  if (held) B.push(...part('↩ Команда вернула план вам:', c.mcfly.note || 'без пояснения'));
  for (const s of shown) B.push(text(`${s.title ? `<b>${escHtml(s.title)}</b>\n` : ''}${md(s.body)}`));
  for (const note of [condenseNote(c), planCodeNote(c)]) if (note) B.push(text(escHtml(note.replace(/^ — /, ''))));
  const samples = proposalSamples(c);
  if (samples.length) B.push(text('<b>👀 Как это будет выглядеть</b>'));
  for (const [i, x] of samples.entries()) {
    const name = `${i + 1}. ${x.title || 'Образец'}`; const { pics, lost } = pictures(p, x.images, name);
    if (pics.length) { B.push(...pics, ...lost); continue; } // картинка показывает то же, что текст образца
    B.push(text(`<i>${escHtml(name)}</i>`), ...lost);
    const body = [escHtml(x.text), ...x.buttons.map((row) => row.map((b) => `[${escHtml(b)}]`).join(' '))].filter(Boolean).join('\n');
    if (body) B.push({ t: 'quote', html: body });
  }
  if (c.mcfly.remark) B.push(...part('✏️ Ваше замечание (команда поправит план):', c.mcfly.remark));
  if (c.mcfly.owner_review) B.unshift(text('<i>✏️ Команда поправила план по вашему замечанию</i>'));
  if (isAutoApprovable(c, cfg)) B.push(text(`<i>Без вашего ответа одобрится само ${fmtShort(approvalDeadline(c, cfg))}</i>`));
  return B;
}
function ideaBlocks(p, x) {
  const c = x.card;
  const { pics, lost } = pictures(p, x.images || []);
  return [
    ...(c ? [...part('Сейчас.', c.now), ...part('Будет.', c.after), ...pics, ...lost, ...part('Почему важно.', c.why)] : [...part('Что даст.', x.benefit), ...pics, ...lost]),
    ...part('🙋 От вас понадобится:', x.needs_owner),
    ...(x.remark_new ? part('✏️ Ваше замечание (команда перепишет пункт):', x.remark) : []),
    ...(x.mockup_at ? [text('<i>🎨 Макет заказан — нарисует ближайший прогон</i>')] : []),
  ];
}
/** «🔍 Подробнее»: пункт словами команды — исходное название и польза, как делать, откуда. */
const detailBlocks = (x) => [text(`<b>${escHtml(x.title)}</b>`), ...part('Что даст:', x.benefit), ...part('Как команда собирается делать:', x.how || 'пока не расписано — подробности будут в плане'),
  ...part('Чем отличается от похожих:', x.differs), ...part('Новые доводы:', x.new_arguments), ...part('Откуда:', x.ref)];

/** Содержимое карточки: { title, meta, blocks }. */
function cardContent(p, cfg, item, mode, pos) {
  const meta = [pos];
  if (item.change) {
    const c = item.change; const ids = c.mcfly.ideas || (c.mcfly.idea ? [c.mcfly.idea] : []);
    const x = ids.length ? allIdeas(loadIdeas(p)).find((i) => String(i.id) === String(ids[0])) : null;
    // Без пункта списка название — первая содержательная фраза: «Как будет работать.» — подпись, а не название
    const said = (sections(c.proposal)[0]?.body || c.name).replace(/[`*#]/g, '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/);
    const lead = truncate((said[0].length < 25 && said[1] ? said[1] : said[0]).replace(/^[-•]\s+/, ''), 160); // целиком эта фраза — в тексте ниже
    const steps = c.tasksDone + c.tasksOpen;
    return { title: `📋 План: ${x ? x.card?.title || x.title : lead}`, meta: [...meta, ...ids, steps ? `шагов ${steps}` : ''], blocks: planBlocks(p, cfg, c, item.kind === 'heldPlan') };
  }
  if (item.finding) {
    const f = item.finding;
    return { title: `📮 Находка для mcfly ${f.id}`, meta: [...meta, SOURCE_RU[f.source] || ''], blocks: [text(md(f.text)), ...part('Что видели:', f.evidence), text('<i>Это проблема самого mcfly, а не вашего проекта. «Передать» — запишу в общий ящик его доработки.</i>')] };
  }
  const x = item.idea;
  const about = [...meta, x.id, PRIORITY_RU[x.priority] || '', EFFECT_RU[x.effect] || '', SIZE_RU[x.size] || '', OWNER.has(x.source) ? 'ваш' : ''];
  const title = `${item.kind === 'heldIdea' ? '↩' : '💡'} ${x.card?.title || x.title}`;
  if (mode === 'details') return { title, meta: about, blocks: detailBlocks(x) };
  const held = item.kind === 'heldIdea' ? part('Команда вернула пункт вам:', `${x.held_note || 'без пояснения'}${x.parts?.length ? ` (готово частей: ${x.parts.length})` : ''}`) : [];
  return { title, meta: about, blocks: [...held, ...ideaBlocks(p, x)] };
}

const btn = (label, act, key) => ({ text: label, callback_data: `cd:${act}:${key}` });
function cardKeyboard(item, mode, feed, index) {
  const k = item.key; const b = (label, act) => btn(label, act, k);
  if (mode === 'snooze') {
    return [[b('На неделю', 'w'), b('На месяц', 'm')], ...(item.idea ? [[b('🗣 До обсуждения в сессии', 'd')]] : []), [b('◂ К карточке', 'b')]];
  }
  const rows = {
    plan: () => [[b('✅ Одобрить', 'a')], [b('⏰ Отложить', 's'), b('❌ Не нужно', 'x')]],
    heldPlan: () => [[b('✅ Всё равно делать', 'a'), b('🗑 Закрыть без работы', 'x')]],
    heldIdea: () => [item.idea.parts?.length ? [b('✅ Следующая часть', 't'), b('☑️ Хватит сделанного', 'x')] : [b('✅ Всё равно делать', 't'), b('🗑 Закрыть без работы', 'x')]],
    finding: () => [[b('📮 Передать', 'g'), b('🚫 Не надо', 'z')]],
    idea: () => [[b('✅ Берём', 't'), b('⬆ Берём первым', 'f')], [b('⏰ Отложить', 's'), b('❌ Не нужно', 'x')],
      [...(!item.idea.images?.length && !item.idea.mockup_at && item.idea.effect !== 'none' ? [b('🎨 Нужен макет', 'p')] : []), mode === 'details' ? b('◂ К карточке', 'b') : b('🔍 Подробнее', 'i')]],
  }[item.kind]();
  const nav = [...(index > 0 ? [b('◂ Назад', 'v')] : []), ...(index < feed.length - 1 ? [b('Дальше ▸', 'n')] : [])];
  return nav.length ? [...rows, nav] : rows;
}

/** Снимок всего, что меняет решение по пункту: сам пункт, план с его пунктами или находка; done — сделанные шаги: начатый план не отменить. */
function snapshot(p, ref) {
  const data = loadIdeas(p); const c = ref.change ? listChanges(p.openspecChanges).find((x) => x.name === ref.change) : null;
  const snap = { ...ref, meta: c?.mcfly || null, done: c?.tasksDone ?? null, items: ref.ideas.map((id) => data.ideas.find((x) => x.id === id) || null), found: ref.finding ? loadFindings(p).findings.find((x) => x.id === ref.finding) || null : null };
  return JSON.parse(JSON.stringify(snap));
}
const refOf = (item) => ({ change: item.change?.name || '', ideas: item.change ? item.change.mcfly.ideas || (item.change.mcfly.idea ? [item.change.mcfly.idea] : []) : item.idea ? [item.idea.id] : [], finding: item.finding?.id || '' });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Решение кнопкой → те же команды, что владелец пишет текстом. */
const COMMANDS = {
  t: (n) => [`берём ${n}`], f: (n) => [`берём ${n}`, `вперёд ${n}`], w: (n) => [`отложить ${n} на неделю`], m: (n) => [`отложить ${n} на месяц`],
  d: (n) => [`не сейчас ${n}`], p: (n) => [`макет ${n}`], a: (n) => [`одобряю ${n}`], g: (n) => [`передать ${n}`], z: (n) => [`не надо ${n}`],
  x: (n, item) => [item.kind === 'idea' ? `не нужно ${n}` : `закрыть ${n}`],
};
const ACTS = { plan: 'awmx', heldPlan: 'ax', heldIdea: 'tx', finding: 'gz', idea: 'tfwmdxp' };

function undo(p, key, now) {
  const m = memory(p); const u = m.undo[key];
  if (!u) return 'Отменить уже нельзя';
  const ref = { change: u.before.change, ideas: u.before.ideas, finding: u.before.finding };
  if (!same(snapshot(p, ref), u.after)) return 'Отменить нельзя: пункт уже изменился после решения';
  if (u.after.meta?.approval === 'approved' && currentRun(p)) return 'Отменить нельзя: идёт прогон, команда могла взять план в работу';
  if (ref.change) restoreMeta(listChanges(p.openspecChanges).find((x) => x.name === ref.change), u.before.meta);
  if (ref.ideas.length) { const d = loadIdeas(p); d.ideas = d.ideas.map((x) => u.before.items.find((o) => o?.id === x.id) || x); saveIdeas(p, d); }
  if (ref.finding) { const d = loadFindings(p); d.findings = d.findings.map((x) => (x.id === ref.finding ? u.before.found : x)); saveFindings(p, d); }
  else appendText(p.answers, `\n## ${fmtLocal(now)} — владелец отменил своё решение по ${ref.change || key}\nПредыдущая запись о нём не действует.\n`);
  delete m.undo[key]; remember(p, m);
  return '';
}

/**
 * Нажатие кнопки карточки: применяет решение и говорит, что показать. Возвращает { toast, notice, key, mode, undoKey, approved }:
 * toast — ответ на нажатие, notice — строка над следующей карточкой, key — какую карточку показать (null — лента пуста).
 * Повторное нажатие по решённому пункту ничего не меняет.
 */
export function applyCard(p, cfg, { act, key }, now = new Date()) {
  const feed = cardFeed(p, cfg, now); const i = feed.findIndex((x) => x.key === key);
  const at = (list, n) => list[Math.min(Math.max(n, 0), list.length - 1)]?.key ?? null;
  if (act === 'o') return { toast: '', key: key === 'find' ? feed.find((x) => x.kind === 'finding')?.key ?? null : i >= 0 ? key : at(feed, 0) };
  if (act === 'u') {
    const was = memory(p).undo[key]?.at_index ?? 0; const error = undo(p, key, now);
    return error ? { toast: error, key: at(feed, was) } : { toast: 'Решение отменено', notice: `↩ ${escHtml(key)}: решение отменено`, key };
  }
  if (i < 0) { const u = memory(p).undo[key]; return { toast: 'По этому пункту уже решено', key: at(feed, u?.at_index ?? 0), undoKey: u ? key : null }; }
  if (act === 'n' || act === 'v') return { toast: '', key: at(feed, i + (act === 'n' ? 1 : -1)) };
  if (act === 'i' || act === 's') return { toast: '', key, mode: act === 'i' ? 'details' : 'snooze' };
  const item = feed[i];
  if (!COMMANDS[act] || !ACTS[item.kind].includes(act)) return { toast: '', key };
  const ref = refOf(item); const before = snapshot(p, ref);
  const acks = applyMessages(p, COMMANDS[act](item.change?.name || key, item).map((t) => ({ text: t })), { now, cfg });
  const after = snapshot(p, ref); const changed = !same(before, after);
  const undoable = changed && act !== 'g'; // «Передать» уже дописало текст в общий ящик
  if (undoable) { const m = memory(p); delete m.undo[key]; m.undo[key] = { before, after, at_index: i }; remember(p, m); }
  return { toast: acks.at(-1) || '', notice: escHtml(acks.join('\n')), key: at(cardFeed(p, cfg, now), i), undoKey: undoable ? key : null, approved: act === 'a' && changed };
}

/** Текст, когда показывать нечего. */
function emptyHtml(p, cfg, only) {
  if (only === 'findings') return findingsEmpty(p, cfg);
  if (!cfg.ideas?.enabled) return `💡 <b>Предложения · ${escHtml(cfg.project)}</b>\n\nСписок предложений выключен в настройках проекта`;
  const d = loadIdeas(p);
  if (d.error) return `⚠️ ${escHtml(d.error)} — список предложений не прочитан, исправьте файл`;
  const discuss = d.ideas.filter((x) => x.status === 'discuss').length; const later = d.ideas.filter((x) => x.status === 'proposed' && x.snooze_until && !cardOrder(d, cfg).includes(x)).length;
  return ['✅ <b>Всё разобрано</b>', '', 'Предложений пока нет: команда добавит их в следующем прогоне, или напишите «идея: …»', ...(later ? [`⏰ Отложено до даты: ${later}`] : []), ...(discuss ? [`🗣 Обсудить в сессии: ${discuss}`] : [])].join('\n');
}

/** Карточка: { key, rich, plain, images, keyboard } — расширенным сообщением и запасным видом (обычный HTML и картинки отдельно). */
export function renderCard(p, cfg, { key, mode = '', notice = '', undoKey = null, extraRow = null, only = '' }, now = new Date()) {
  const feed = cardFeed(p, cfg, now); const index = feed.findIndex((x) => x.key === key); const item = feed[index];
  const tail = [...(undoKey ? [[btn(`↩ Отменить решение по ${undoKey.startsWith('#') || undoKey.length > 24 ? 'плану' : undoKey}`, 'u', undoKey)]] : []), ...(extraRow?.length ? [extraRow] : [])];
  // Испорченный файл предложений не прячем за карточками планов и находок
  const broken = item && cfg.ideas?.enabled ? loadIdeas(p).error : '';
  const top = [notice, broken ? `⚠️ ${escHtml(broken)} — список предложений не прочитан` : ''].filter(Boolean).join('\n');
  if (!item) { const html = [top, emptyHtml(p, cfg, only)].filter(Boolean).join('\n\n'); return { key: null, rich: `<p>${html.replace(/\n/g, '<br>')}</p>`, plain: html, images: [], keyboard: tail }; }
  const c = cardContent(p, cfg, item, mode, `${index + 1} из ${feed.length}`);
  const meta = c.meta.filter(Boolean).map(escHtml).join(' · ');
  const hint = item.kind === 'finding' ? '' : '<i>Хотите иначе — ответьте на это сообщение текстом, команда поправит</i>';
  const images = c.blocks.filter((b) => b.t === 'img'); let n = 0;
  const br = (h) => h.replace(/\n/g, '<br>');
  const richBlock = (b) => (b.t === 'img' ? `<figure><img src="tg://photo?id=p${n++}"/>${b.caption ? `<figcaption>${escHtml(b.caption)}</figcaption>` : ''}</figure>` : b.t === 'quote' ? `<blockquote>${br(b.html)}</blockquote>` : `<p>${br(b.html)}</p>`);
  const rich = [top ? `<p>${br(top)}</p><hr/>` : '', `<h4>${escHtml(c.title)}</h4>`, `<p><i>${meta}</i></p>`, ...c.blocks.map(richBlock), hint ? `<p>${hint}</p>` : ''].join('');
  const plain = [top, `<b>${escHtml(c.title)}</b>\n<i>${meta}</i>`, ...c.blocks.filter((b) => b.t !== 'img').map((b) => (b.t === 'quote' ? `<blockquote>${b.html}</blockquote>` : b.html)), hint].filter(Boolean).join('\n\n');
  return { key: item.key, ref: item.change?.name || item.key, rich, plain, images, fits: rich.length <= TEXT_MAX && c.blocks.length <= BLOCKS_MAX && images.length <= PICS_MAX, keyboard: [...cardKeyboard(item, mode, feed, index), ...tail] };
}

/** Telegram прямо отказал (4xx), а не сбой связи и не «слишком часто»: другой вид сообщения имеет смысл. */
const refused = (e) => !isUnclearSend(e) && !isLinkError(e) && !/Too Many Requests/i.test(String(e?.message));
/**
 * Показать карточку: на месте messageId или новым сообщением. Отказал Telegram — по ступеням: без картинок внутри (они альбомом выше),
 * затем обычным сообщением, длинное — несколькими подряд. Текст не режется ни на одной ступени. Сбой связи — исключение.
 */
export async function showCard(tg, chatId, p, cfg, view, { messageId = null, now = new Date(), log = () => {} } = {}) {
  const card = renderCard(p, cfg, view, now); const { keyboard } = card; let place = messageId;
  const done = (id) => { if (id == null) return id; const m = memory(p); delete m.shown[id]; if (card.key) m.shown[id] = card.ref; remember(p, m); return id; };
  const attempt = async (send) => {
    try { return { id: (await send(place))?.message_id ?? place }; } catch (e) {
      if (/message is not modified/i.test(String(e?.message))) return { id: place };
      if (!refused(e)) throw e;
      // Старое сообщение не правится (удалено, слишком давнее) — тот же вид новым сообщением
      if (place && /can't be edited|to edit not found|MESSAGE_ID_INVALID/i.test(String(e.message))) { place = null; return attempt(send); }
      return { error: e };
    }
  };
  const m = memory(p); const richOff = m.rich_off && now - new Date(m.rich_off) < RICH_RETRY_MS;
  const files = card.images.map((x) => x.file);
  let picsRefused = false;
  if (card.fits !== false && !richOff) {
    const r = await attempt((id) => tg.sendCard(chatId, card.rich, { files, keyboard, messageId: id }));
    if (!r.error) return done(r.id);
    log(`Карточка ${card.key || ''} расширенным сообщением не принята: ${r.error.message}`);
    if (files.length) picsRefused = true; else { const mm = memory(p); mm.rich_off = now.toISOString(); remember(p, mm); }
  }
  let lost = '';
  if (card.images.length) {
    place = null; // картинки уходят выше, карточка — под ними
    // Альбом — до 10 картинок с одной подписью: у каждого образца свой, иначе названия остальных потерялись бы
    const packs = [];
    for (const x of card.images) { const l = packs.at(-1); if (l && l.length < 10 && l[0].caption === x.caption) l.push(x); else packs.push([x]); }
    for (const pack of packs) {
      try { await tg.sendPhotos(chatId, pack.map((x) => x.file), { caption: pack[0].caption.slice(0, 1000) }); } catch (e) {
        if (!refused(e)) throw e;
        log(`Картинки карточки ${card.key} не приняты: ${e.message}`); lost = '\n\n<i>⚠️ Telegram не принял картинки этого пункта</i>';
      }
    }
  }
  if (picsRefused && !lost) {
    const r = await attempt((id) => tg.sendCard(chatId, card.rich.replace(/<figure>.*?<\/figure>/g, ''), { keyboard, messageId: id }));
    if (!r.error) return done(r.id);
  }
  const parts = splitHtml(card.plain + lost, 4000);
  if (parts.length === 1 && place) { const r = await attempt((id) => (id ? tg.editText(chatId, id, parts[0], { html: true, keyboard }) : tg.sendMessage(chatId, parts[0], { html: true, keyboard }).then((x) => x?.[0]))); if (!r.error) return done(r.id); }
  let id = null;
  for (const [i, x] of parts.entries()) { const s = await tg.sendMessage(chatId, x, { html: true, keyboard: i === parts.length - 1 ? keyboard : null }); id = s?.[0]?.message_id ?? id; }
  return done(id);
}
/** Открыть ленту новым сообщением: с начала или с первой находки (only: 'findings'). */
export function openCards(tg, chatId, p, cfg, { only = '', now = new Date(), log } = {}) {
  const { key } = applyCard(p, cfg, { act: 'o', key: only === 'findings' ? 'find' : '-' }, now);
  return showCard(tg, chatId, p, cfg, { key, only }, { now, log });
}
