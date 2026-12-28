import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { readText, writeText, exists, localDateKey, dayOf } from './util.js';

/**
 * Список предложений (0.7.0): кандидаты владельца и идеи команды в mcfly/ideas.yaml.
 * Пункт без «Берём» сам ничего не запускает; отказывает только владелец — в сессии или кнопкой «Не нужно» (0.30.0).
 */
export const IDEA_SOURCES = ['owner-backlog', 'owner-note', 'team', 'research'];
export const IDEA_SIZES = ['S', 'M', 'L'];
export const IDEA_STATUS_RU = { proposed: 'в списке', taken: 'взято', planned: 'спланировано', done: 'сделано', discuss: 'на обсуждении в сессии', rejected: 'отклонено' };
/**
 * 0.23.15 (F12): состояние для ключа --status — код (proposed), подпись из вывода списка («в списке», без учёта регистра),
 * её начало длиной от 4 букв («на обсуждении») или new — новые предложения. Не распознано — null.
 */
export function ideaStatusOf(word) {
  const w = String(word || '').trim().toLowerCase().replace(/ё/g, 'е');
  if (!w) return null;
  if (IDEA_STATUS_RU[w]) return w;
  if (w === 'new' || w === 'list' || w === 'listed') return 'proposed'; // 0.26.3: «list» — по подписи «в списке»
  const ru = Object.entries(IDEA_STATUS_RU).map(([k, v]) => [k, v.replace(/ё/g, 'е')]);
  return (ru.find(([, v]) => v === w) || (w.length >= 4 ? ru.find(([, v]) => v.startsWith(w)) : null))?.[0] || null;
}
/** Допустимые значения --status для ошибки: «proposed (в списке), taken (взято), …». */
export const ideaStatusHint = () => `${Object.entries(IDEA_STATUS_RU).map(([k, v]) => `${k} (${v})`).join(', ')}, held (возвращено владельцу)`;
/** 0.26.3: «held» в --status — взятые пункты, которые команда вернула владельцу (held_at); отдельного состояния у них нет. */
export const isHeldWord = (word) => ['held', 'возвращено', 'возвращен', 'возвращено владельцу'].includes(String(word || '').trim().toLowerCase().replace(/ё/g, 'е'));
/** Кто какие переходы делает: бот — взять или отложить на обсуждение; команда — спланировать и закрыть; сессия — вернуть, взять, отказать. */
const ALLOWED = {
  bot: { proposed: ['taken', 'discuss', 'rejected'], // 0.30.0: «❌ Не нужно» — отказ насовсем из бота, решение владельца
    taken: ['discuss'], planned: ['discuss'] },
  team: { taken: ['planned'], planned: ['done'] },
  followup: { proposed: ['planned'] }, // 0.31.3: только доделкой, см. followupIdeaBlock
  // владелец в сессии может и отметить пункт сделанным (0.15.5): работа бывает сделана без привязки к изменению
  session: Object.fromEntries(Object.keys(IDEA_STATUS_RU).map((s) => [s, ['proposed', 'taken', 'rejected', 'done']])),
};
const IDEAS_FILE = 'mcfly/ideas.yaml';

const ARCHIVE_FILE = 'mcfly/ideas-archive.yaml';

/** Пункты одного файла: { ideas } или { ideas: [], error }; нет файла — пустой список. */
function readList(file, label) {
  if (!file || !exists(file)) return { ideas: [] };
  try {
    const doc = YAML.parse(readText(file, '')) || {};
    const ideas = Array.isArray(doc.ideas) ? doc.ideas : [];
    // Кривой элемент после ручной правки — ошибка файла (как у YAML), а не падение бота и прогона на x.status
    const bad = ideas.findIndex((x) => !x || typeof x !== 'object' || !/^I\d+$/.test(String(x.id)));
    if (bad >= 0) return { ideas: [], error: `${label}: элемент ${bad + 1} без номера вида I1 (пустой или испорчен)` };
    return { ideas };
  } catch (e) {
    return { ideas: [], error: `${label}: ${String(e.message || e).split('\n')[0]}` };
  }
}
/**
 * { ideas, archived } из файлов; нет файла — пустой список; ошибка YAML — пустые списки и error (файлы не трогаем).
 * 0.27.0 (F77): archived — решённые пункты из mcfly/ideas-archive.yaml, только для чтения: по ним считаются номера, повторы
 * и названия в сводках. Испорченный архив — тоже ошибка: без него номер нового пункта мог бы совпасть с архивным.
 */
export function loadIdeas(p) {
  const main = readList(p.ideas, IDEAS_FILE);
  if (main.error) return { ideas: [], archived: [], error: main.error };
  const arch = readList(p.ideasArchive, ARCHIVE_FILE);
  if (arch.error) return { ideas: [], archived: [], error: arch.error };
  return { ideas: main.ideas, archived: arch.ideas };
}
export function saveIdeas(p, data) {
  if (data.error) throw new Error(`${IDEAS_FILE} испорчен, не перезаписываю: ${data.error}`);
  writeText(p.ideas, YAML.stringify({ ideas: data.ideas }));
}
/** Основной список и архив вместе — для номеров, повторов и названий (0.27.0). */
export const allIdeas = (data) => [...(data.ideas || []), ...(data.archived || [])];
export function nextIdeaId(data) {
  const max = allIdeas(data).reduce((m, x) => Math.max(m, Number(String(x.id).replace(/^I/i, '')) || 0), 0);
  return `I${max + 1}`;
}
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
const sameId = (id) => (x) => String(x.id).toUpperCase() === String(id).toUpperCase();
/** Пункт основного списка — его можно менять; архивный решения не меняют. */
export const findIdea = (data, id) => data.ideas.find(sameId(id)) || null;
/** Пункт основного списка или архива — для показа и названий (0.27.0). */
export const findAnyIdea = (data, id) => findIdea(data, id) || (data.archived || []).find(sameId(id)) || null;
export const isArchivedIdea = (data, id) => !findIdea(data, id) && !!(data.archived || []).find(sameId(id));

/**
 * 0.28.0: темы на паузе — ideas.paused в config.yaml: { ключ: причина словами владельца }. Пункт «в списке» с пометкой
 * paused: <ключ> не показывается, не считается и не планируется, пока ключ есть в настройке; убрали ключ — пункт снова в списке.
 */
export const pausedTopics = (cfg) => (cfg?.ideas?.paused && typeof cfg.ideas.paused === 'object' && !Array.isArray(cfg.ideas.paused) ? cfg.ideas.paused : {});
export const isPaused = (x, cfg) => x.status === 'proposed' && !!x.paused && Object.hasOwn(pausedTopics(cfg), x.paused);
/** 0.30.0: «⏰ Отложить» — пункт «в списке» скрыт до даты snooze_until и потом возвращается сам. */
export const isSnoozed = (x, now = new Date()) => x.status === 'proposed' && !!dayOf(x.snooze_until) && now < dayOf(x.snooze_until);
/** Пункт «в списке», которого владелец сейчас не видит: тема на паузе или отложен до даты. */
export const isHidden = (x, cfg, now = new Date()) => isPaused(x, cfg) || isSnoozed(x, now);
/** Пункты «в списке», которые видит владелец: без тем на паузе и отложенных до даты. */
export const openIdeas = (data, cfg, now = new Date()) => data.ideas.filter((x) => x.status === 'proposed' && !isHidden(x, cfg, now));
/** Поставить пункты «в списке» на паузу темы topic (ключ из ideas.paused): { done: [пункт], error }; ошибка в одном — не меняется ничего. */
export function pauseIdeas(data, cfg, topic, ids) {
  if (!Object.hasOwn(pausedTopics(cfg), topic)) return { done: [], error: `темы «${topic}» нет в ideas.paused (mcfly/config.yaml)${Object.keys(pausedTopics(cfg)).length ? `; есть: ${Object.keys(pausedTopics(cfg)).join(', ')}` : ''}` };
  if (!ids.length) return { done: [], error: 'нужны номера пунктов: I1,I2' };
  for (const id of ids) {
    const x = findIdea(data, id);
    if (!x) return { done: [], error: `${id}: такого предложения нет${isArchivedIdea(data, id) ? ' (в архиве)' : ''}` };
    if (x.status !== 'proposed') return { done: [], error: `${id}: на паузу ставится пункт «в списке» (сейчас: ${IDEA_STATUS_RU[x.status] || x.status})` };
  }
  const done = ids.map((id) => findIdea(data, id));
  for (const x of done) x.paused = topic;
  return { done, error: null };
}
/** Снять пометку паузы: по номерам или со всех пунктов темы. Возвращает пункты, с которых снято. */
export function unpauseIdeas(data, { topic = '', ids = [] }) {
  const done = data.ideas.filter((x) => x.paused && (ids.length ? ids.some((id) => sameId(id)(x)) : x.paused === topic));
  for (const x of done) delete x.paused;
  return done;
}
/** Решённые пункты, которые архив принимает: сделанные и отклонённые. */
const FINAL = new Set(['done', 'rejected']);
/**
 * 0.27.0 (F77): что уходит в архив — сделанные и отклонённые пункты, решённые (decided_at, без него — created_at)
 * раньше, чем days дней назад. days = 0 — ничего. Списки не меняет: [пункт, …].
 */
export function archivable(data, days, now = new Date()) {
  if (!(days > 0)) return [];
  const edge = now.getTime() - days * 86_400_000;
  return data.ideas.filter((x) => FINAL.has(x.status) && new Date(x.decided_at || x.created_at).getTime() < edge);
}
/**
 * Перенести решённые пункты старше days дней в mcfly/ideas-archive.yaml. Сначала дописывается архив, потом основной список:
 * при обрыве между записями пункт окажется в обоих файлах (findIdea берёт основной), но не пропадёт. Возвращает перенесённые.
 */
export function archiveIdeas(p, data, days, now = new Date()) {
  if (data.error) throw new Error(`${IDEAS_FILE} испорчен, архив не трогаю: ${data.error}`);
  const moved = archivable(data, days, now);
  if (!moved.length) return [];
  const ids = new Set(moved.map((x) => String(x.id)));
  const archived = [...(data.archived || []).filter((x) => !ids.has(String(x.id))), ...moved];
  writeText(p.ideasArchive, YAML.stringify({ ideas: archived }));
  data.archived = archived; data.ideas = data.ideas.filter((x) => !ids.has(String(x.id)));
  saveIdeas(p, data);
  return moved;
}

/**
 * 0.23.5 (F45): похожие предложения. Точное совпадение названия ловит только повтор слово в слово, а команда пересказывает
 * тот же пункт другими словами и заводит его заново, хотя он уже взят или сделан. Сравниваем основы значимых слов названия
 * (первые 5 букв: «отвечает» и «отвечать» — одно), без чисел и служебных слов; похоже — общих основ не меньше 3
 * и доля общих (2·общие / сумма) не меньше 0,6. Порог подобран на живом списке из 340 предложений: ловит пересказ
 * сделанного пункта и пары «то же на сегодня / на завтра», почти не задевает просто соседние темы.
 */
const STOP = new Set(['что', 'как', 'для', 'при', 'без', 'это', 'или', 'так', 'там', 'тут', 'его', 'она', 'они', 'оно', 'все', 'всё', 'уже', 'ещё', 'еще', 'нет', 'над', 'под', 'про', 'чем', 'где', 'когда', 'если', 'только', 'тоже', 'также', 'после', 'перед', 'вместо', 'один', 'одним', 'одна', 'the', 'and', 'for', 'with']);
// 0.26.17: слово через дефис — одно слово: «мини-приложение» давало две основы («мини», «прило»), и пункты, где общее только
// это слово, считались близкими (два общих) и обходили фильтр --like 0.26.13 — хвост из старых пунктов по возрастанию номера
const joinHyphens = (s) => String(s || '').replace(/(\p{L})[-‐‑](?=\p{L})/gu, '$1');
// 0.26.21 (F75): у слова из 5 букв основа — без последней буквы: «сфера» и «сферы» давали разные основы («сфера», «сферы»)
// и не находили друг друга; слова из 3–4 букв — целиком («сфер», «день»), длиннее — первые 5 букв, как раньше
const stem = (w) => (w.length >= 5 ? w.slice(0, Math.min(5, w.length - 1)) : w);
const stems = (s) => new Set(norm(joinHyphens(s)).split(' ').filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOP.has(w)).map(stem));
export function titleSimilar(a, b) {
  const x = stems(a); const y = stems(b);
  const common = [...x].filter((w) => y.has(w)).length;
  return common >= 3 && (2 * common) / (x.size + y.size) >= 0.6;
}
/**
 * 0.23.13 (F53, F57, F61): поиск для `ideas list --like`. Сравнение titleSimilar рассчитано на два полных названия и не находит
 * ни короткий запрос («сон» — одно слово), ни часть длинного названия. Здесь пункт подходит, если в его названии есть хоть одна
 * основа запроса, запрос входит в название как есть или названия похожи по titleSimilar.
 * 0.26.5 (F13, F70): раньше нужна была половина основ запроса — длинный запрос молча терял пункты с одним-двумя общими словами,
 * и дубль пропускали. Теперь хватает одного общего слова; порядок — по числу общих, длину вывода ограничивает ideas list.
 * Возвращает число общих основ (0 — не подходит) для сортировки: больше общих — выше.
 */
export function titleMatch(query, title) {
  const q = stems(query); const t = stems(title);
  const common = [...q].filter((w) => t.has(w)).length;
  const nq = norm(query);
  if (common) return common;
  if ((nq && norm(title).includes(nq)) || titleSimilar(query, title)) return Math.max(common, 1);
  return 0;
}
/** Сколько пунктов --like показывать: остальные — строкой «ещё N» (0.26.5). */
export const LIKE_SHOW = 20;
/** Пункты, подходящие под запрос --like: больше общих слов — раньше, при равенстве — новые выше (0.26.21: старые сделанные пункты забивали выдачу). */
// 0.26.6 (F72): запрос — номер пункта («I489», «i489»), тогда сам этот пункт
export const ideasLike = (ideas, query) => likeScored(ideas, query).map(([x]) => x);
/** То же с числом общих слов: [[пункт, n], …]; поиск по номеру — n = Infinity. */
export const likeScored = (ideas, query) => /^\s*I\d+\s*$/i.test(query) ? ideas.filter((x) => String(x.id).toUpperCase() === String(query).trim().toUpperCase()).map((x) => [x, Infinity]) : ideas.map((x) => [x, titleMatch(query, x.title)]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || idNum(b[0]) - idNum(a[0]));
/** Сколько пунктов с двумя и более общими словами достаточно, чтобы не показывать пункты с одним общим словом (0.26.13). */
export const LIKE_STRONG = 5;
/** Сколько пунктов с одним общим словом показывать, когда близких меньше LIKE_STRONG (0.26.21). */
export const LIKE_WEAK = 5;
const idNum = (x) => Number(String(x.id).replace(/^I/i, '')) || 0;
/**
 * 0.26.13: что показать по --like. Длинный запрос находит по одному общему слову десятки пунктов, и хвост до LIKE_SHOW добивали
 * одни и те же старые пункты с одним случайным общим словом. Если близких (два общих слова и больше) не меньше LIKE_STRONG,
 * пункты с одним общим словом не показываются; иначе — все близкие и не больше LIKE_WEAK с одним общим словом (0.26.21). Возвращает { shown, hidden }.
 */
export function likeShown(scored, query = '') {
  const strong = scored.filter(([, n]) => n >= 2);
  // 0.26.21 (F75): запрос из нескольких слов и близких меньше LIKE_STRONG — к ним не больше LIKE_WEAK пунктов с одним общим словом,
  // а не добивка до LIKE_SHOW; у запроса из одного слова все совпадения — по одному слову, их показываем как раньше
  const multi = stems(query).size >= 2;
  const pool = strong.length >= LIKE_STRONG ? strong : multi ? [...strong, ...scored.filter(([, n]) => n < 2).slice(0, LIKE_WEAK)] : scored;
  const shown = pool.slice(0, LIKE_SHOW).map(([x]) => x);
  return { shown, hidden: scored.length - shown.length };
}
const SHOW_LABELS = { card: 'Карточка', priority: 'Важность', effect: 'Заметность', images: 'Картинки', remark: 'Замечание владельца', mockup_at: 'Владелец просит макет', snooze_until: 'Отложено до', paused: 'На паузе (тема)', benefit: 'Что даст', how: 'Как', source: 'Источник', ref: 'Ссылка', size: 'Размер', needs_owner: 'От владельца', change: 'Изменение', reject_note: 'Причина отказа', discuss_note: 'На обсуждении', new_arguments: 'Новые доводы', differs: 'Чем отличается', created_at: 'Заведено', decided_at: 'Решение', run_id: 'Прогон' };
/** 0.26.6 (F72): все поля одного пункта для `ideas show` — роли читали ideas.yaml руками. Пустые поля не выводятся. */
export function formatIdea(x) {
  const st = x.status === 'taken' && x.held_at ? 'взято, возвращено владельцу' : IDEA_STATUS_RU[x.status] || x.status;
  const lines = [`${x.id} [${st}] ${x.title}`];
  for (const [k, v] of Object.entries(x)) {
    if (['id', 'title', 'status'].includes(k) || v === '' || v == null || (Array.isArray(v) && !v.length)) continue;
    lines.push(`  ${SHOW_LABELS[k] || k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
  }
  return lines.join('\n');
}
/** Похожие пункты (кроме отклонённых): в списке, взятые, спланированные, сделанные, на обсуждении. */
export const similarIdeas = (data, title) => allIdeas(data).filter((x) => x.status !== 'rejected' && titleSimilar(x.title, title));
const AUTO_SOURCES = new Set(['team', 'research']);

export function addIdea(data, { title, benefit, how = '', source, ref = '', size, needsOwner = '', newArguments = '', differs = '', now = new Date(), runId = '' }) {
  if (!String(title || '').trim()) throw new Error('Нужно название предложения (--title)');
  if (!String(benefit || '').trim()) throw new Error('Нужно «что даст» (--benefit)');
  if (!IDEA_SOURCES.includes(source)) throw new Error(`Неизвестный источник "${source}". Допустимо: ${IDEA_SOURCES.join(', ')}`);
  if (!IDEA_SIZES.includes(size)) throw new Error(`Неизвестный размер "${size}". Допустимо: ${IDEA_SIZES.join(', ')}`);
  if (source === 'research' && !/^https?:\/\/\S+$/.test(String(ref))) throw new Error('Для research нужна ссылка на источник (--ref http(s)://…)');
  // 0.27.0 (F77): повтор ищется и в архиве — сделанный месяц назад пункт заводить заново так же нельзя
  const twin = allIdeas(data).find((x) => norm(x.title) === norm(title) && !(x.status === 'rejected' && String(newArguments).trim()));
  if (twin) throw new Error(`Такое предложение уже есть: ${twin.id} (${IDEA_STATUS_RU[twin.status] || twin.status}${twin.paused && twin.status === 'proposed' ? ', на паузе' : ''}${isArchivedIdea(data, twin.id) ? ', в архиве' : ''})`);
  // Похожее заводит только команда пересказом — слова владельца (бэклог, заметка, кнопки бота) не останавливаем
  if (AUTO_SOURCES.has(source) && !String(differs).trim()) {
    const like = similarIdeas(data, title).slice(0, 3);
    if (like.length) throw new Error(`Похоже на уже заведённое: ${like.map((x) => `${x.id} «${x.title}» (${IDEA_STATUS_RU[x.status] || x.status}${x.paused && x.status === 'proposed' ? ', на паузе' : ''})`).join('; ')}. Не заводи его заново. Если это другое — повтори с --differs "чем отличается от ${like[0].id}".`);
  }
  const idea = {
    id: nextIdeaId(data), title: String(title).trim(), benefit: String(benefit).trim(), how, source, ref, size,
    needs_owner: needsOwner, status: 'proposed', created_at: now.toISOString(), run_id: runId,
    ...(String(newArguments).trim() ? { new_arguments: String(newArguments).trim() } : {}),
    ...(String(differs).trim() ? { differs: String(differs).trim() } : {}),
  };
  data.ideas.push(idea);
  return idea;
}

/**
 * 0.28.4 (F16, F81): правка текста пункта. В прогоне (runId) — только пункт «в списке», заведённый в этом же прогоне:
 * неточность в --how или --benefit иначе оставалась до решения владельца. Вне прогона — любой нерешённый пункт.
 * fields: { title, benefit, how, size, needsOwner } — только заданные. { idea, changed: [поля] } или { error }.
 */
export function editIdea(data, id, fields, { runId = '', now = new Date() } = {}) {
  const idea = findIdea(data, id);
  if (!idea) return { error: isArchivedIdea(data, id) ? 'пункт в архиве — решённое не правится' : 'такого предложения нет' };
  // 0.30.0: и пункт с замечанием владельца — он сам просил переписать
  if (runId && ((idea.run_id !== runId && !idea.remark_new) || idea.status !== 'proposed')) return { error: 'в прогоне правится только пункт «в списке», заведённый в этом же прогоне; неточность в другом пункте — в отчёт' };
  if (['done', 'rejected'].includes(idea.status)) return { error: `пункт решён («${IDEA_STATUS_RU[idea.status]}») — решённое не правится` };
  const map = { title: 'title', benefit: 'benefit', how: 'how', size: 'size', needsOwner: 'needs_owner' };
  const changed = [];
  for (const [k, field] of Object.entries(map)) {
    if (fields[k] == null) continue;
    const v = String(fields[k]).trim();
    if ((k === 'title' || k === 'benefit') && !v) return { error: `пустое ${k === 'title' ? 'название (--title)' : '«что даст» (--benefit)'} не годится` };
    if (k === 'size' && !IDEA_SIZES.includes(v)) return { error: `Неизвестный размер "${v}". Допустимо: ${IDEA_SIZES.join(', ')}` };
    if (k === 'title') { const twin = allIdeas(data).find((x) => x !== idea && norm(x.title) === norm(v)); if (twin) return { error: `Такое предложение уже есть: ${twin.id}` }; }
    if (idea[field] !== v) { idea[field] = v; changed.push(k === 'needsOwner' ? 'needs-owner' : k); }
  }
  if (!changed.length) return { error: 'нечего менять: укажите --title, --benefit, --how, --size или --needs-owner с новым текстом' };
  idea.edited_at = now.toISOString();
  return { idea, changed };
}

/** Переход статуса от имени actor (bot | team | session): { idea, error }; запрещённый или повторный переход ничего не меняет. */
export function transitionIdea(data, id, to, { actor, note = '', change = '', now = new Date() }) {
  const idea = findIdea(data, id);
  if (!idea) return { idea: null, error: 'такого предложения нет' };
  if (idea.status === to) return { idea, error: `уже ${IDEA_STATUS_RU[to] || to}` };
  if (!(ALLOWED[actor]?.[idea.status] || []).includes(to)) return { idea, error: `нельзя: ${IDEA_STATUS_RU[idea.status] || idea.status} → ${IDEA_STATUS_RU[to] || to}` };
  if (to === 'planned' && !/^[a-z0-9][a-z0-9-]*$/.test(String(change))) return { idea, error: 'нужно имя изменения (латиница, цифры, дефис)' };
  Object.assign(idea, { status: to, decided_at: now.toISOString() }); clearHold(idea);
  delete idea.paused; delete idea.snooze_until; delete idea.mockup_at; // 0.28.0: решённый пункт уже не на паузе; 0.30.0: и не отложен
  // 0.31.3: пункт взяла доделка, а не владелец; пометку снимает только его решение
  if (actor === 'followup') idea.by_followup = true; else if (actor !== 'team') delete idea.by_followup;
  if (to === 'planned') idea.change = change;
  if (to === 'discuss' && note) idea.discuss_note = note;
  if (to === 'rejected' && note) idea.reject_note = note;
  return { idea, error: null };
}

const OWNER = new Set(['owner-backlog', 'owner-note']);
const rank = (x) => [OWNER.has(x.source) ? 0 : 1, x.needs_owner ? 1 : 0, IDEA_SIZES.indexOf(x.size), Number(String(x.id).slice(1)) || 0];
/** 0.30.0: важность пункта (1 — выше всех) и насколько он заметен пользователю; ставит команда в `mcfly ideas card`. */
export const PRIORITY_RU = { 1: '🔴 поломка', 2: '🟠 важно: ведёт к ближайшей вехе', 3: '🟡 полезно', 4: '⚪ когда-нибудь' };
export const EFFECT_RU = { daily: '👁 заметно каждый день', sometimes: '👁 заметно иногда', none: '🔧 снаружи не видно' };
const EFFECTS = Object.keys(EFFECT_RU);
/** Ждёт команду: владелец оставил замечание или попросил макет — такие карточки в конце предложений, пока команда не ответит. */
export const waitsTeam = (x) => !!(x.remark_new || x.mockup_at);
// Без оценки — между «полезно» и «когда-нибудь», по заметности — как «иногда»
const cardRank = (x) => [waitsTeam(x) ? 1 : 0, PRIORITY_RU[x.priority] ? x.priority : 3.5, EFFECT_RU[x.effect] ? EFFECTS.indexOf(x.effect) : 1, ...rank(x)];
const compare = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
/** Предложения в порядке показа владельцу (0.30.0): по важности, при равной — по заметности, дальше как раньше (сначала ваши, потом мелкие). */
export const cardOrder = (data, cfg, now = new Date()) => openIdeas(data, cfg, now).sort((a, b) => compare(cardRank(a), cardRank(b)));
const CARD_TEXT = { title: 'title', now: 'now', after: 'after', why: 'why' };
/**
 * Карточка пункта для владельца (0.30.0, `mcfly ideas card`): заголовок простыми словами, «сейчас», «будет», «почему важно», важность,
 * заметность и картинки. Готовит команда для любого пункта «в списке»; само предложение (title, benefit, how) не меняется.
 * Первый раз нужны все поля, потом — только изменённые. Новый текст снимает замечание владельца, новые картинки — просьбу о макете.
 */
export function setCard(data, id, fields, now = new Date()) {
  const idea = findIdea(data, id);
  if (!idea) return { error: isArchivedIdea(data, id) ? 'пункт в архиве — карточка не нужна' : 'такого предложения нет' };
  if (idea.status !== 'proposed') return { error: `карточка нужна пункту «в списке» (сейчас: ${IDEA_STATUS_RU[idea.status] || idea.status})` };
  const card = { ...idea.card }; let text = false;
  for (const k of Object.keys(CARD_TEXT)) {
    if (fields[k] == null) continue;
    const v = String(fields[k]).trim(); if (!v) return { error: `пустое поле --${k}` };
    card[k] = v; text = true;
  }
  const missing = Object.keys(CARD_TEXT).filter((k) => !card[k]).map((k) => `--${k}`);
  const priority = fields.priority == null ? idea.priority : Number(fields.priority);
  const effect = fields.effect == null ? idea.effect : String(fields.effect);
  if (priority == null) missing.push('--priority'); else if (!PRIORITY_RU[priority]) return { error: '--priority: 1 — поломка, 2 — нужно для ближайшей вехи, 3 — полезно, 4 — когда-нибудь' };
  if (effect == null) missing.push('--effect'); else if (!EFFECT_RU[effect]) return { error: '--effect: daily — заметно каждый день, sometimes — иногда, none — снаружи не видно' };
  if (missing.length) return { error: `карточке не хватает: ${missing.join(', ')}` };
  Object.assign(idea, { card, priority, effect, card_at: now.toISOString() });
  if (text) delete idea.remark_new;
  if (fields.images?.length) { idea.images = fields.images; delete idea.mockup_at; }
  return { idea };
}
/** «⏰ Отложить» (0.30.0): пункт «в списке» скрыт на days дней и вернётся сам. */
export function snoozeIdea(data, id, days, now = new Date()) {
  const idea = findIdea(data, id);
  if (!idea) return { idea: null, error: 'такого предложения нет' };
  if (idea.status !== 'proposed') return { idea, error: `отложить можно пункт «в списке» (сейчас: ${IDEA_STATUS_RU[idea.status] || idea.status})` };
  idea.snooze_until = localDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
  return { idea, error: null };
}
/** «🎨 Нужен макет» (0.30.0): ближайший прогон нарисует картинку к карточке. */
export function askMockup(data, id, now = new Date()) {
  const idea = findIdea(data, id);
  if (!idea) return { idea: null, error: 'такого предложения нет' };
  if (idea.status !== 'proposed') return { idea, error: `макет рисуют пункту «в списке» (сейчас: ${IDEA_STATUS_RU[idea.status] || idea.status})` };
  if (idea.mockup_at) return { idea, error: 'макет уже заказан — нарисует ближайший прогон' };
  idea.mockup_at = now.toISOString();
  return { idea, error: null };
}
/** Замечание владельца ответом на карточку (0.30.0): команда перепишет пункт (`mcfly ideas card`) и карточка вернётся. */
export function remarkIdea(data, id, text) {
  const idea = findIdea(data, id);
  if (!idea) return { idea: null, error: 'такого предложения нет' };
  idea.remark = [idea.remark_new && idea.remark, String(text).trim()].filter(Boolean).join('\n');
  if (idea.status === 'proposed') idea.remark_new = true;
  return { idea, error: null };
}
/**
 * Взятые пункты в порядке планирования (0.16.0): сначала поднятые владельцем «⬆ Вперёд» (позже поднятый — раньше),
 * затем жалобы «неудобно», затем остальные по порядку в списке.
 */
export function takenInOrder(data) {
  const taken = data.ideas.filter((x) => x.status === 'taken' && !x.held_at); // 0.24.0: возвращённый владельцу не планируется
  const first = taken.filter((x) => x.first_at).sort((a, b) => String(b.first_at).localeCompare(String(a.first_at)));
  const rest = taken.filter((x) => !x.first_at);
  return [...first, ...rest.filter((x) => x.ux), ...rest.filter((x) => !x.ux)];
}
/** «⬆ Вперёд» по взятому пункту (0.16.0): { idea, error }; спланированный пункт поднимают через его изменение (idea.change). */
export function markFirst(data, id, now = new Date()) {
  const idea = findIdea(data, id);
  if (!idea) return { idea: null, error: 'такого предложения нет' };
  if (idea.status !== 'taken') return { idea, error: `поднять можно взятый пункт (сейчас: ${IDEA_STATUS_RU[idea.status] || idea.status})` };
  idea.first_at = now.toISOString();
  return { idea, error: null };
}
/** Папка изменения в архиве (`<имя>` или `<дата>-<имя>`) или null. */
function archivedDir(changesDir, name) {
  let dirs = []; try { dirs = fs.readdirSync(path.join(changesDir, 'archive'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { /* архива нет */ }
  const hit = dirs.filter((d) => d === name || d.replace(/^\d{4}-\d{2}-\d{2}-/, '') === name).sort().at(-1);
  return hit ? path.join(changesDir, 'archive', hit) : null;
}
/** Изменение в архиве — доделка (mcfly.by: followup), и пункт записан в нём или назван в его proposal.md. */
function followupNames(changesDir, name, id) {
  const dir = archivedDir(changesDir, name); if (!dir) return false;
  let m = {}; try { m = YAML.parse(readText(path.join(dir, '.openspec.yaml'), ''))?.mcfly || {}; } catch { return false; }
  return m.by === 'followup' && ([m.idea, ...(m.ideas || [])].includes(id) || new RegExp(`(?<![\\wа-яё])${id}(?![\\wа-яё])`, 'i').test(readText(path.join(dir, 'proposal.md'), '')));
}
/** 0.24.4 (F65): план заархивированного изменения называет себя не последней частью («часть 1 из 2») — { k, n } или null. */
function partOf(changesDir, name) {
  const dir = archivedDir(changesDir, name); if (!dir) return null;
  let text = ''; try { text = fs.readFileSync(path.join(dir, 'proposal.md'), 'utf8'); } catch { return null; }
  const m = /(?<![а-яё])част[ьи]\s+(\d+)\s+из\s+(\d+)(?![а-яё\d])/i.exec(text);
  return m && Number(m[1]) < Number(m[2]) ? { k: Number(m[1]), n: Number(m[2]) } : null;
}
/**
 * Спланированные пункты, чьё изменение ушло из openspec/changes (заархивировано), — сделаны.
 * 0.18.8: пункт, который делается частями (parts), после части не закрывается, а снова становится взятым — команда
 * планирует следующую часть (`approval request --idea <Iн> --part`) или закрывает его после последней (`mcfly ideas done`).
 */
export function syncDoneIdeas(data, changesDir, now = new Date(), { archivedOnly = false } = {}) {
  const done = [];
  for (const x of data.ideas) {
    if (x.status !== 'planned' || !x.change) continue;
    let alive = false; try { alive = fs.statSync(path.join(changesDir, x.change)).isDirectory(); } catch {}
    if (alive) continue;
    // 0.24.4: сверка по ходу прогона (команды ideas, контекст) закрывает только по изменению в архиве — не по пропавшей папке
    if (archivedOnly && !archivedDir(changesDir, x.change)) continue;
    // 0.31.3: взятый доделкой пункт без готового изменения или сделанный частично — снова «в списке»: владелец его не брал
    if (x.by_followup && (!archivedDir(changesDir, x.change) || partOf(changesDir, x.change))) { x.status = 'proposed'; delete x.change; delete x.by_followup; delete x.decided_at; continue; }
    if (x.parts?.length) { Object.assign(x, { status: 'taken', decided_at: now.toISOString() }); continue; }
    // 0.24.4 (F65): план части («часть 1 из 2»), запрошенный без --part, — не закрывает пункт: он снова взят, часть записана
    const part = partOf(changesDir, x.change);
    if (part) { Object.assign(x, { status: 'taken', parts: [x.change], decided_at: now.toISOString() }); continue; }
    if (!transitionIdea(data, x.id, 'done', { actor: 'team', now }).error) done.push(x);
  }
  return done;
}
/**
 * План одной части большого пункта (0.18.8, `approval request --idea <Iн> --part`): взятый или уже спланированный пункт
 * становится спланированным по этой части, а изменения всех частей копятся в idea.parts. Такой пункт не закрывается
 * сам при архивации части — только командой `mcfly ideas done <Iн> --change <последняя часть>`. Возвращает { idea, error }.
 */
export function planIdeaPart(data, id, change, now = new Date()) {
  const idea = findIdea(data, id);
  if (!idea) return { idea: null, error: 'такого предложения нет' };
  if (idea.by_followup || !['taken', 'planned'].includes(idea.status)) return { idea, error: `пункт не взят владельцем (статус: ${IDEA_STATUS_RU[idea.status] || idea.status})` };
  if (!/^[a-z0-9][a-z0-9-]*$/.test(String(change))) return { idea, error: 'нужно имя изменения (латиница, цифры, дефис)' };
  const parts = [...new Set([...(idea.parts || []), ...(idea.change && !idea.parts ? [idea.change] : []), change])];
  Object.assign(idea, { status: 'planned', change, parts, decided_at: now.toISOString() }); clearHold(idea);
  return { idea, error: null };
}
/**
 * 0.24.0 (F56, F11, F60): команда возвращает владельцу взятый пункт без плана — проблемы нет, пункт упёрся в отложенное изменение,
 * оказался дублем. Пункт остаётся взятым с пометкой held_at и пояснением held_note (повторный возврат заменяет пояснение);
 * в контексте прогона он не в очереди на план, владелец решает кнопками: «всё равно делать» (unholdIdea) или «закрыть без работы».
 */
export function holdIdea(data, id, note, { now = new Date(), runId = '' } = {}) {
  const idea = findIdea(data, id);
  if (!idea) return { idea: null, error: 'такого предложения нет' };
  if (idea.status !== 'taken') return { idea, error: `вернуть владельцу можно взятый пункт без плана (сейчас: ${IDEA_STATUS_RU[idea.status] || idea.status})${idea.status === 'planned' ? '; план возвращают командой mcfly approval hold' : ''}` };
  if (!String(note || '').trim()) return { idea, error: 'нужно пояснение: --note "<почему пункт не делается>"' };
  Object.assign(idea, { held_at: now.toISOString(), held_note: String(note).trim().replace(/\s+/g, ' '), ...(runId ? { held_run: runId } : {}) });
  return { idea, error: null };
}
/** Пометка возврата снимается при любом решении по пункту: иначе пункт, снова взятый позже, сразу оказался бы возвращённым. */
const clearHold = (idea) => { delete idea.held_at; delete idea.held_note; delete idea.held_run; };
/** «Всё равно делать» (0.24.0): снять пометку возврата — пункт снова в очереди на план. */
export function unholdIdea(data, id) {
  const idea = findIdea(data, id);
  if (!idea || idea.status !== 'taken' || !idea.held_at) return { idea, error: 'пункт не возвращён владельцу' };
  clearHold(idea);
  return { idea, error: null };
}
/** Кратко для «Статуса» и сводки: { taken: [id], proposed, owner } или null (список выключен или файл испорчен). */
export function ideasBrief(p, cfg) {
  if (!cfg.ideas?.enabled) return null;
  const data = loadIdeas(p); if (data.error) return null;
  const proposed = openIdeas(data, cfg); // 0.28.0: без тем на паузе; 0.30.0: и без отложенных до даты
  // 0.24.0: возвращённые владельцу (held) — не работа команды: следующий прогон ради них не запускается
  const taken = data.ideas.filter((x) => x.status === 'taken');
  return { taken: taken.filter((x) => !x.held_at).map((x) => x.id), held: taken.filter((x) => x.held_at).map((x) => x.id), proposed: proposed.length, owner: proposed.filter((x) => OWNER.has(x.source)).length };
}

/** Лежит ли изменение в архиве (папка `<имя>` или `<дата>-<имя>`). */
export function isArchived(changesDir, name) {
  let archived = []; try { archived = fs.readdirSync(path.join(changesDir, 'archive'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { /* архива нет */ }
  return archived.some((d) => d === name || d.replace(/^\d{4}-\d{2}-\d{2}-/, '') === name);
}
/**
 * 0.31.3 (F102): пункт «в списке», который завела сама команда, можно сделать доделкой (`approval request --followup … --idea <Iн>`).
 * Почему нельзя; пустая строка — можно. Пункты владельца и те, по которым он уже высказался, решает только он.
 */
export function followupIdeaBlock(data, id, cfg, now = new Date()) {
  const x = findIdea(data, id);
  if (!x) return 'такого предложения нет';
  if (['taken', 'planned'].includes(x.status)) return 'пункт уже взят владельцем — запросите одобрение с --idea без --followup';
  if (x.status !== 'proposed') return `пункт не в списке (сейчас: ${IDEA_STATUS_RU[x.status] || x.status})`;
  if (OWNER.has(x.source)) return 'пункт завёл владелец — берёт его тоже он';
  if (isHidden(x, cfg, now) || waitsTeam(x)) return 'по пункту уже высказался владелец — ждите его «Берём»';
  return '';
}
/**
 * «Закрыть без работы» (0.17.0): владелец в боте окончательно закрывает взятый, спланированный или отложенный пункт —
 * например, когда команда выяснила, что работа не нужна. Это решение владельца, а не команды. Возвращает { idea, error }.
 */
export function closeIdea(data, id, note = '', now = new Date()) {
  const idea = findIdea(data, id);
  if (!idea) return { idea: null, error: 'такого предложения нет' };
  if (!['taken', 'planned', 'discuss'].includes(idea.status)) return { idea, error: `закрыть можно взятый, спланированный или отложенный пункт (сейчас: ${IDEA_STATUS_RU[idea.status] || idea.status})` };
  // 0.26.2 (F68): у пункта, сделанного частями, сделанное остаётся: «Закрыть» — пункт сделан последней готовой частью, остальные не нужны
  if (idea.status === 'taken' && idea.parts?.length) Object.assign(idea, { status: 'done', change: idea.parts.at(-1), decided_at: now.toISOString(), done_note: note || `владелец закрыл после части ${idea.parts.length}: следующие не нужны` });
  else Object.assign(idea, { status: 'rejected', decided_at: now.toISOString(), reject_note: note || 'закрыто владельцем без работы' });
  clearHold(idea); delete idea.by_followup;
  return { idea, error: null };
}
/**
 * Закрыть пункт по завершённому изменению (0.15.5): взятый или спланированный пункт становится сделанным, если названное
 * изменение лежит в архиве (папка `<имя>` или `<дата>-<имя>`). Так команда закрывает пункт, сделанный в рамках чужого плана,
 * не трогая решений владельца: без изменения в архиве — отказ. Возвращает { idea, error }.
 */
export function closeIdeaByChange(data, id, change, changesDir, now = new Date(), cfg = {}) {
  const idea = findIdea(data, id);
  if (!idea) return { idea: null, error: 'такого предложения нет' };
  if (idea.status === 'done') return { idea, error: 'уже сделано' };
  const name = String(change || '');
  // 0.31.3 (F102): пункт, который владелец не брал, закрывает только доделка из архива, чей план называет этот пункт
  const own = ['taken', 'planned'].includes(idea.status) && !idea.by_followup;
  const byFollowup = !own && ((idea.by_followup && idea.status === 'planned') || !followupIdeaBlock(data, id, cfg, now)) && followupNames(changesDir, name, idea.id) && !partOf(changesDir, name);
  if (!own && !byFollowup) return { idea, error: `пункт не взят владельцем (статус: ${IDEA_STATUS_RU[idea.status] || idea.status})` };
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) return { idea, error: 'нужно имя изменения (латиница, цифры, дефис)' };
  if (!isArchived(changesDir, name)) return { idea, error: `изменения ${name} нет в архиве: закрыть пункт можно только по завершённому изменению` };
  Object.assign(idea, { status: 'done', change: name, decided_at: now.toISOString() }); clearHold(idea);
  return { idea, error: null };
}
