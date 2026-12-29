import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import crypto from 'node:crypto';
import { readText, writeText, exists, truncate, dayOf } from './util.js';
import { autoDefault } from './config.js';
import { notProductFile } from './git.js';

export const priorityOf = (change) => Number(change.mcfly?.priority ?? 100);
/** Число отмеченных и открытых задач в тексте tasks.md. */
export function countTasks(text) {
  return { done: (text.match(/^\s*- \[x\]/gim) || []).length, open: (text.match(/^\s*- \[ \]/gim) || []).length };
}
export function readChange(dir) {
  const meta = YAML.parse(readText(path.join(dir, '.openspec.yaml'), '')) || {};
  const { done: tasksDone, open: tasksOpen } = countTasks(readText(path.join(dir, 'tasks.md'), ''));
  return { name: path.basename(dir), dir, meta, mcfly: meta.mcfly || {}, tasksDone, tasksOpen, proposal: readText(path.join(dir, 'proposal.md'), '') };
}
/** Изменения, ушедшие в архив после момента since (по времени папки): их образцы показывает ролик-сводка (0.12.0). */
export function archivedSince(changesDir, since) {
  const dir = path.join(changesDir, 'archive');
  if (!exists(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => ({ d, at: fs.statSync(path.join(dir, d.name)).mtime })).filter((x) => !since || x.at > since).sort((a, b) => a.at - b.at)
    .map((x) => readChange(path.join(dir, x.d.name)));
}
export function listChanges(changesDir) {
  if (!exists(changesDir)) return [];
  return fs.readdirSync(changesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== 'archive' && !d.name.startsWith('.'))
    .map((d) => readChange(path.join(changesDir, d.name)))
    .sort((a, b) => (priorityOf(a) - priorityOf(b)) || a.name.localeCompare(b.name));
}
/** 0.30.0: пометки «отложен» и «замечание владельца» относятся к ждущему плану — любое решение их снимает. */
const settled = ({ snooze_until: _s, remark: _r, owner_review: _o, ...rest }) => rest;
/** Новый запрос после замечания: текст замечания снят, но owner_review остаётся до решения владельца — такой план сам не одобряется. */
const reRequested = (m) => ({ ...settled(m), ...(m.remark || m.owner_review ? { owner_review: true } : {}) });
/** План с замечанием владельца, ещё не исправленный или уже исправленный: решает только владелец. */
const ownerReviews = (m) => !!(m.remark || m.owner_review);
/** Вернуть метаданные одобрения как были — «↩ Отменить» в карточках (0.30.0). */
export const restoreMeta = (change, mcfly) => writeMeta(change, mcfly);
/** «⏰ Отложить» план, ждущий одобрения (0.30.0): до даты ГГГГ-ММ-ДД он не показывается и молчанием не одобряется. */
export function snoozeChange(change, until) { return writeMeta(change, { ...change.mcfly, snooze_until: until }); }
export function isSnoozed(change, now = new Date()) { const d = dayOf(change.mcfly?.snooze_until); return change.mcfly?.approval === 'pending' && !!d && now < d; }
/** Замечание владельца к плану (0.30.0): команда поправит план и запросит одобрение снова; молчанием такой план не одобряется. */
export function remarkChange(change, text) { return writeMeta(change, { ...change.mcfly, remark: [change.mcfly.remark, String(text).trim()].filter(Boolean).join('\n') }); }
function writeMeta(change, mcfly) {
  const meta = { ...change.meta, mcfly };
  writeText(path.join(change.dir, '.openspec.yaml'), YAML.stringify(meta));
  change.meta = meta; change.mcfly = mcfly;
  return change;
}
export function requestApproval(change, { category = 'spec', priority, now = new Date(), idea, ideas = [], condense = null } = {}) {
  return writeMeta(change, { ...reRequested(change.mcfly), approval: 'pending', category, ...(condense ? { condense } : {}), ...(priority != null ? { priority: Number(priority) } : {}), ...(idea ? { idea } : {}), ...(ideas.length > 1 ? { ideas } : {}), requested_at: now.toISOString(), decided_at: '', by: '', note: '' });
}
/** Категория эскалации изменения — для плана, одобряемого без запроса (доделка, 0.17.0). */
export function writeCategory(change, category) { return writeMeta(change, { ...change.mcfly, category }); }
export function setApproval(change, status, by, note = '', now = new Date(), { priority } = {}) {
  const { owner_plan: _, ...rest } = settled(change.mcfly);
  return writeMeta(change, { ...rest, ...(status === 'approved' ? { owner_plan: { ...ownerParts(planFiles(change)), files: Object.fromEntries(sampleMarks(path.resolve(change.dir, '../../..'), samplePlaces([change.proposal], change.name))) } } : {}), approval: status, ...(priority != null ? { priority: Number(priority) } : {}), decided_at: now.toISOString(), by, note });
}
/** Мелкое изменение: задач не больше escalation.small_change_max_tasks (0 — мелких нет). */
export function isSmallChange(change, cfg) {
  const max = Number(cfg.escalation.small_change_max_tasks || 0);
  return max > 0 && change.tasksDone + change.tasksOpen <= max;
}
/** Срок авто-одобрения: у мелких изменений — escalation.small_approval_deadline_hours, у остальных — approval_deadline_hours. */
export function approvalDeadline(change, cfg) {
  const hours = isSmallChange(change, cfg) ? cfg.escalation.small_approval_deadline_hours : cfg.escalation.approval_deadline_hours;
  // 0.30.0: у отложенного срок идёт от даты возврата — иначе план одобрился бы в ту же минуту, как вернулся
  const from = Math.max(new Date(change.mcfly.requested_at || 0).getTime(), dayOf(change.mcfly.snooze_until)?.getTime() || 0);
  return new Date(from + hours * 3600_000);
}
/** План по пункту списка предложений (mcfly.idea, 0.7.0) молчанием не одобряется — только кнопкой владельца. */
// 0.17.0: план, который команда вернула владельцу (mcfly.held), молчанием тоже не одобряется
// 0.26.0 (F66): сжатие требования одобряет только владелец — требования его договор с командой, молчание тут не согласие
export function isAutoApprovable(change, cfg) { return !change.mcfly.idea && !change.mcfly.held && !ownerReviews(change.mcfly) && !change.mcfly.condense && !change.mcfly.plan_code?.length && autoDefault(cfg, change.mcfly.category || 'spec'); }
/** Строка о сжатии требования для карточки одобрения (0.26.0): « — сжатие требования «X»: было N знаков, станет M» или ''. */
/** 0.28.5 (F19): код вне openspec в коммитах плана — пометка в метаданных и строка для владельца. */
// 0.28.9: пометка пересчитывается при каждом запросе — пустой список снимает прежнюю (ложную или уже убранную) пометку
export function markPlanCode(change, files) {
  if (files.length) return writeMeta(change, { ...change.mcfly, plan_code: files });
  if (!('plan_code' in change.mcfly)) return change;
  const { plan_code: _, ...rest } = change.mcfly; return writeMeta(change, rest);
}
export const planCodeNote = (change) => { const f = change.mcfly.plan_code || []; return f.length ? ` — ⚠️ в коммите плана уже правка кода в main: ${f.slice(0, 3).join(', ')}${f.length > 3 ? ` и ещё ${f.length - 3}` : ''}` : ''; };
export const condenseNote = (change) => { const k = change.mcfly.condense; return k?.name ? ` — сжатие требования «${k.name}» (${k.area}): было ${k.before} знаков, станет ${k.after}, поведение не меняется` : ''; };
/** Авто-одобряет просроченные pending-изменения (кроме категорий без auto_default). */
export function expireApprovals(changes, cfg, now = new Date()) {
  const auto = [];
  for (const c of changes) {
    if (c.mcfly.approval !== 'pending' || !isAutoApprovable(c, cfg)) continue;
    if (approvalDeadline(c, cfg) <= now) { setApproval(c, 'approved', 'default', 'авто-одобрение по истечении срока', now); auto.push(c); }
  }
  return auto;
}
/** Наименьший приоритет среди изменений в очереди (ждут одобрения или одобрены), кроме except; null — очередь пуста. */
function topPriority(changes, except = null) {
  const queue = changes.filter((c) => c.name !== except?.name && ['pending', 'approved'].includes(c.mcfly.approval));
  return queue.length ? Math.min(...queue.map(priorityOf)) : null;
}
/** Приоритет «раньше всех в очереди» (0.16.0): на единицу меньше наименьшего; очередь пуста — null (приоритет не нужен). */
export function firstPriority(changes, except = null) { const top = topPriority(changes, except); return top == null ? null : top - 1; }
/**
 * «⬆ Вперёд» (0.16.0): изменение, которое ждёт одобрения или одобрено, становится первым в очереди — решение владельца.
 * Возвращает { change, error }; уже первое — без изменений.
 */
export function moveFirst(changes, name) {
  const c = changes.find((x) => x.name === name);
  if (!c) return { change: null, error: 'такого изменения нет' };
  if (!['pending', 'approved'].includes(c.mcfly.approval)) return { change: c, error: 'поднять можно изменение, которое ждёт одобрения или одобрено' };
  const top = topPriority(changes, c);
  if (top == null || priorityOf(c) < top) return { change: c, error: null };
  writeMeta(c, { ...c.mcfly, priority: top - 1 });
  return { change: c, error: null };
}
const SAMPLES_HEAD = /^##\s+Как это будет выглядеть\s*$/im;
/** Текст раздела «Как это будет выглядеть» плана (до следующего заголовка второго уровня); раздела нет — пустая строка. */
function samplesSection(change) {
  const out = []; let on = false;
  for (const line of String(change.proposal || '').split('\n')) {
    if (/^##\s/.test(line)) { if (on) break; on = SAMPLES_HEAD.test(line); continue; }
    if (on) out.push(line);
  }
  return out.join('\n');
}
/** Пометка планировщика «Правка существующего: <что и где>» в разделе образцов (0.17.0). */
const EDIT_MARK = /^\s*Правка существующего\s*[:：]\s*\S/im;
/**
 * Что в плане с видимым (0.17.0): '' — годится для одобрения без владельца, иначе причина отказа. Годится, если в разделе
 * «Как это будет выглядеть» нет образцов («Снаружи ничего не меняется») либо, при ideas.fast_edits, это правка существующего:
 * строка «Правка существующего: …», а задач не больше escalation.small_change_max_tasks.
 */
function visibleBlock(change, cfg) {
  if (!SAMPLES_HEAD.test(change.proposal || '')) return 'в плане нет раздела «Как это будет выглядеть»';
  if (!proposalSamples(change).length) return '';
  if (!cfg.ideas?.fast_edits || !EDIT_MARK.test(samplesSection(change))) return 'изменение меняет то, что человек видит или нажимает';
  const tasks = change.tasksDone + change.tasksOpen; const max = Number(cfg.escalation.small_change_max_tasks || 0);
  if (tasks > max) return `правка видимого на ${tasks} задач — больше escalation.small_change_max_tasks`;
  return '';
}
/** Вид плана, одобренного без владельца: edit — правка существующего видимого, quiet — снаружи ничего не меняется. */
export const fastKind = (change) => (proposalSamples(change).length ? 'edit' : 'quiet');
/**
 * Быстрый путь (0.16.0): почему план по взятым пунктам НЕ одобряется сразу; пустая строка — одобряется.
 * Условия проверяет код, а не команда: все пункты — размера из ideas.fast_sizes; категория с ответом по умолчанию (не prod);
 * план не возвращали на одобрение (mcfly.held); задач не больше limits.max_tasks_per_change; с видимым — см. visibleBlock
 * (правка существующего — только для пунктов S). Пункт «вернуть изменение» (revert_of, 0.17.0) проверку видимого не проходит:
 * владелец уже решил.
 */
export function fastTrackBlock(change, ideaItems, cfg, category = change.mcfly.category || 'spec') {
  const sizes = cfg.ideas?.fast_sizes || [];
  if (!sizes.length) return 'быстрый путь выключен (ideas.fast_sizes)';
  if (!ideaItems.length) return 'план не по взятому пункту';
  const big = ideaItems.find((x) => !sizes.includes(x.size));
  if (big) return `пункт ${big.id} размера ${big.size} — такие владелец одобряет сам`;
  if (!autoDefault(cfg, category)) return `категория ${category} — только решение владельца`;
  if (change.mcfly.held) return 'план уже возвращали на одобрение';
  if (ownerReviews(change.mcfly)) return 'владелец оставил замечание к плану — исправленный план он смотрит сам';
  const tasks = change.tasksDone + change.tasksOpen;
  if (!tasks) return 'в плане нет задач';
  if (tasks > cfg.limits.max_tasks_per_change) return `задач ${tasks} — больше limits.max_tasks_per_change`;
  if (ideaItems.every((x) => x.revert_of)) return '';
  const visible = visibleBlock(change, cfg);
  if (visible) return visible;
  const notSmall = fastKind(change) === 'edit' && ideaItems.find((x) => x.size !== 'S');
  if (notSmall) return `правка видимого без одобрения — только для небольших пунктов, а ${notSmall.id} размера ${notSmall.size}`;
  return '';
}
/**
 * Доделка без одобрения (0.17.0, `approval request --followup <родитель>`): почему НЕ одобряется; пустая строка — одобряется.
 * Доделка — небольшая работа к уже завершённому изменению: родитель в архиве, задач не больше
 * escalation.small_change_max_tasks, категория с ответом по умолчанию, за прогон — не больше limits.followups_per_run
 * (used — сколько уже одобрено в этом прогоне), с видимым — см. visibleBlock.
 */
export function followupBlock(change, cfg, { parentArchived, used = 0, category = change.mcfly.category || 'spec' }) {
  if (ownerReviews(change.mcfly)) return 'владелец оставил замечание к плану — исправленный план он смотрит сам';
  const max = Number(cfg.limits.followups_per_run || 0);
  if (!max) return 'доделки без одобрения выключены (limits.followups_per_run)';
  if (!parentArchived) return 'родительского изменения нет в архиве — доделка возможна только к завершённой работе';
  if (used >= max) return `за этот прогон уже ${used} доделок — предел limits.followups_per_run`;
  if (!autoDefault(cfg, category)) return `категория ${category} — только решение владельца`;
  if (change.mcfly.held) return 'план уже возвращали на одобрение';
  const tasks = change.tasksDone + change.tasksOpen; const small = Number(cfg.escalation.small_change_max_tasks || 0);
  if (!tasks) return 'в плане нет задач';
  if (tasks > small) return `задач ${tasks} — для доделки много (escalation.small_change_max_tasks)`;
  return visibleBlock(change, cfg);
}
/**
 * Отпечаток плана (0.16.1): proposal.md и список задач без отметок «сделано». Быстрое одобрение относится к этому тексту:
 * изменился — одобрение больше не действует (иначе после «Одобрено сразу» в план можно было бы дописать что угодно).
 */
const unmark = (text) => text.replace(/^(\s*[-*+] )\[[ xX]\]/gm, '$1[ ]');
const sha = (text, n = 32) => crypto.createHash('sha256').update(text).digest('hex').slice(0, n);
function planText(change) {
  // 0.19.0: строки «Картинка:» в отпечаток не входят — картинки к образцам можно дорисовать после одобрения
  // Вырезаются только настоящие строки картинок: в разделе образцов, вне блока, с путём к PNG/JPG — иначе так можно было бы
  // дописать в одобренный план что угодно, не вернув его владельцу.
  const lines = readText(path.join(change.dir, 'proposal.md'), '').split('\n'); const skip = picturesInSamples(lines);
  return { proposal: lines.filter((_, i) => !skip.has(i)).join('\n'), tasks: readText(path.join(change.dir, 'tasks.md'), '') };
}
export function planHash(change) {
  const { proposal, tasks } = planText(change);
  return sha(`${proposal}\n---\n${unmark(tasks)}`);
}
/**
 * 0.26.16: построчный отпечаток плана — для сверки, которая прощает пояснение исполнителя у сделанной задачи
 * («- [x] 2.1 (правка не понадобилась: …) …» или «… (так и было)» в конце): это не план, а из-за такой приписки быстро
 * одобренный план считался изменённым, и прогон подряд не запускался. Остальное — как у planHash: любая другая правка возвращает план.
 */
export function planLines(change) {
  const { proposal, tasks } = planText(change);
  return { proposal: sha(proposal, 16), tasks: tasks.split('\n').map((l) => sha(unmark(l), 12)) };
}
const DONE = /^\s*[-*+] \[[xX]\]/;
const noteVariants = (line) => {
  const head = line.replace(/^(\s*[-*+] \[[xX]\] (?:\d+(?:\.\d+)*\.? )?)\([^()]*\) /, '$1'); const tail = (l) => l.replace(/ \([^()]*\)\s*$/, '');
  return [head, tail(line), tail(head)];
};
function linesIntact(change, saved) {
  if (!saved || !Array.isArray(saved.tasks)) return false;
  const { proposal, tasks } = planText(change); const lines = tasks.split('\n');
  if (sha(proposal, 16) !== saved.proposal || lines.length !== saved.tasks.length) return false;
  return lines.every((l, i) => sha(unmark(l), 12) === saved.tasks[i] || (DONE.test(l) && noteVariants(l).some((v) => sha(unmark(v), 12) === saved.tasks[i])));
}
/** Файлы плана, по которым владелец решает: proposal.md и требования specs/<область>/spec.md; путь от папки изменения → текст. */
export function planFiles(change) {
  const out = new Map([['proposal.md', readText(path.join(change.dir, 'proposal.md'), '')]]); const specs = path.join(change.dir, 'specs');
  if (exists(specs)) for (const f of fs.readdirSync(specs, { recursive: true }).map((x) => String(x).split(path.sep).join('/'))) if (/(^|\/)spec\.md$/.test(f)) out.set(`specs/${f}`, readText(path.join(specs, f), ''));
  return out;
}
export const sampleMark = (data) => sha(data, 16);
/**
 * 0.31.6: где лежат образцы плана: папка design/samples/<папка> → номера его страниц (null — вся папка). Своя папка изменения —
 * целиком; папка с другим именем (по номеру пункта, от прежнего изменения) — только страницы из строк «Картинка:» плана и общие
 * файлы без номера (стили, шрифты, фото): остальные страницы там чужие.
 */
export function samplePlaces(proposals, name) {
  const out = new Map([[name, null]]);
  for (const rel of proposals.flatMap((proposal) => proposalSamples({ proposal }).flatMap((x) => x.images))) {
    const m = /^design\/samples\/([^/]+)\/([^/]+)$/.exec(path.posix.normalize(rel)); if (!m || m[1] === name) continue;
    if (!out.has(m[1])) out.set(m[1], new Set());
    const page = numberedPage(m[2]); if (page) out.get(m[1]).add(page);
  }
  return out;
}
const numberedPage = (file) => /^(\d+)(?:-(?:light|dark)\.png|\.html)$/i.exec(file)?.[1];
/** Файл — часть образцов плана (places — samplePlaces). */
export function inPlaces(places, f) {
  const m = /^design\/samples\/([^/]+)\/([^/]+)$/.exec(f); if (!m || !places.has(m[1])) return false;
  const pages = places.get(m[1]); const page = numberedPage(m[2]);
  return !pages || !page || pages.has(page);
}
/**
 * Отпечатки образцов плана (places — samplePlaces): страницы, стили, шрифты, картинки. Снимок страницы (01-light.png и 01-dark.png
 * у 01.html) не в счёт: при пересъёмке он чуть меняется, а образец тот же.
 */
export function sampleMarks(projectDir, places) {
  return new Map([...places.keys()].flatMap((name) => [...folderMarks(projectDir, name)]).filter(([f]) => inPlaces(places, f)));
}
function folderMarks(projectDir, name) {
  const at = path.join(projectDir, 'design', 'samples', name); const out = new Map(); if (!exists(at)) return out;
  const names = fs.readdirSync(at, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name).sort();
  for (const x of names) {
    const page = /^(\d+)-(light|dark)\.png$/.exec(x)?.[1]; const f = `design/samples/${name}/${x}`;
    // 0.31.5: и скрипты образца — страница показывает то, что они рисуют
    if ((notProductFile(f) || /\.js$/i.test(x)) && !(page && names.includes(`${page}.html`))) out.set(f, sampleMark(fs.readFileSync(path.join(at, x))));
  }
  return out;
}
/**
 * 0.31.0 (F99): отпечатки того, что владелец одобряет: words — «Простыми словами» (нет раздела — весь план: его карточка и
 * показывает), samples — образцы вместе со строками «Картинка:», specs — требования. Пробелы в конце строк и пустые строки не в счёт.
 */
export function ownerParts(files) {
  const proposal = files.get('proposal.md') || '';
  const section = (head) => { const out = []; let on = false; let fence = false; for (const l of proposal.split('\n')) { if (/^\s*```/.test(l)) fence = !fence; if (!fence && /^##\s/.test(l)) { on = head.test(l); continue; } if (on) out.push(l); } return out.join('\n'); };
  const mark = (text) => sha(text.split('\n').map((l) => l.trimEnd()).filter(Boolean).join('\n'), 16);
  return {
    words: mark(section(/^##\s+Простыми словами\s*$/i) || proposal), samples: mark(section(SAMPLES_HEAD)),
    specs: mark([...files].filter(([f]) => f !== 'proposal.md').sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, text]) => `${f}\n${text}`).join('\n')),
  };
}
/** Одобрить быстрым путём: решение кода по признакам плана; отпечаток плана сохраняется в метаданных. */
export function approveFast(change, note = '', now = new Date(), { by = 'fast', followupOf = '' } = {}) {
  return writeMeta(change, { ...settled(change.mcfly), approval: 'approved', decided_at: now.toISOString(), by, note, fast_hash: planHash(change), fast_lines: planLines(change), fast_kind: fastKind(change), ...(followupOf ? { followup_of: followupOf } : {}) });
}
/** План быстро одобренного изменения тот же, что был при одобрении (нет отпечатка — не тот же). */
export const fastPlanIntact = (change) => Boolean(change.mcfly.fast_hash) && (change.mcfly.fast_hash === planHash(change) || linesIntact(change, change.mcfly.fast_lines));
/**
 * Перепроверка быстрых одобрений (0.16.1): если proposal.md или список задач изменились после одобрения, изменение
 * возвращается на одобрение владельца. Вызывается в начале и в конце прогона. Возвращает возвращённые изменения.
 */
export function recheckFast(changes, now = new Date()) {
  const held = [];
  for (const c of changes) {
    if (!isFastApproved(c) || fastPlanIntact(c)) continue;
    holdApproval(c, 'план изменился после быстрого одобрения', now); held.push(c);
  }
  return held;
}
/** Есть ли в изменении дельты спецификаций (specs/<область>/spec.md). */
export function hasDeltas(change) {
  const dir = path.join(change.dir, 'specs'); if (!fs.existsSync(dir)) return false;
  return fs.readdirSync(dir, { withFileTypes: true }).some((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'spec.md')));
}
/**
 * Доделка-уборка без дельт (0.18.5), с 0.19.2 и план по взятому пункту со строкой «Снаружи ничего не меняется»: openspec validate --strict требует дельту или skip_specs: true, а роли пропускать дельты
 * без одобрения запрещено. Ставит mcfly, а не роль, и только доделке «снаружи ничего не меняется» без дельт: это решение кода
 * по признакам плана, как и само одобрение доделки. true — пометка поставлена.
 */
export function markNoSpecs(change) {
  // 0.19.2: и план по взятому пункту (mcfly.idea), если в разделе образцов явно сказано «Снаружи ничего не меняется» —
  // тесты, рефакторинг; одобряет его по-прежнему владелец или быстрый путь, ревьюер сверяет дифф с пометкой
  const quietIdea = Boolean(change.mcfly.idea) && /^\s*Снаружи ничего не меняется/im.test(samplesSection(change));
  if ((change.mcfly.by !== 'followup' && !quietIdea) || fastKind(change) !== 'quiet' || hasDeltas(change)) return false;
  const meta = { ...change.meta, skip_specs: true };
  writeText(path.join(change.dir, '.openspec.yaml'), YAML.stringify(meta)); change.meta = meta;
  return true;
}
/**
 * 0.20.2: правка видимого, которую mcfly одобряет без владельца (быстрый путь, доделка), обязана нести дельту спецификаций:
 * иначе после слияния openspec validate --strict и архивация падают, а skip_specs для видимого ставить нельзя — спецификации
 * разошлись бы с продуктом. Текст отказа; пустая строка — дельта есть или правки видимого нет.
 */
export function visibleNoDeltas(change) {
  if (fastKind(change) !== 'edit' || hasDeltas(change)) return '';
  return `${change.name}: план меняет видимое, а дельт спецификаций нет — после слияния openspec validate --strict и архивация не пройдут. Добавьте openspec/changes/${change.name}/specs/<область>/spec.md с разделом «## MODIFIED Requirements» (требование целиком, с новым текстом) и запросите одобрение снова. Если снаружи ничего не меняется — уберите образцы и оставьте в «## Как это будет выглядеть» строку «Снаружи ничего не меняется».`;
}
/** Кем одобрено без владельца: fast — быстрый путь после «Берём», followup — доделка без «Берём» (0.17.0). */
export const FAST_BY = ['fast', 'followup'];
export const isFastApproved = (change) => change.mcfly.approval === 'approved' && FAST_BY.includes(change.mcfly.by);
/**
 * «Закрыть без работы» (0.17.0): владелец закрывает изменение, которое не нужно делать. Пометка closed — команда в начале
 * прогона убирает папку такого изменения.
 */
export function closeChange(change, by, note = '', now = new Date()) {
  return writeMeta(change, { ...settled(change.mcfly), approval: 'rejected', closed: true, decided_at: now.toISOString(), by, note: note || 'закрыто владельцем без работы' });
}
/**
 * Вернуть быстро одобренный план на одобрение владельца (0.16.0, `mcfly approval hold`): страховка — можно и команде
 * в прогоне, потому что только ужесточает. Повторно быстрым путём такой план не одобрится (mcfly.held).
 */
export function holdApproval(change, note = '', now = new Date()) {
  return writeMeta(change, { ...reRequested(change.mcfly), approval: 'pending', held: true, requested_at: now.toISOString(), decided_at: '', by: '', note });
}
/** Ждут решения владельца; отложенные им до даты (0.30.0) — нет. */
export const pendingApprovals = (changes, now = new Date()) => changes.filter((c) => c.mcfly.approval === 'pending' && !isSnoozed(c, now));
/** Дата ГГГГ-ММ-ДД, с которой отложенное изменение снова в работе (0.7.6); null — не отложено или дата кривая. */
export function pausedUntil(change) {
  return dayOf(change.mcfly?.paused_until);
}
export const isPaused = (change, now = new Date()) => { const d = pausedUntil(change); return Boolean(d) && now < d; };
const hasWork = (c) => c.mcfly.approval === 'approved' && c.tasksOpen > 0;
/** Одобренные с открытыми задачами — работа команды; отложенные владельцем до даты (mcfly.paused_until) в неё не входят. */
export const approvedWithWork = (changes, now = new Date()) => changes.filter((c) => hasWork(c) && !isPaused(c, now));
export const pausedChanges = (changes, now = new Date()) => changes.filter((c) => hasWork(c) && isPaused(c, now));
/** Отложить изменение до даты (решение человека): команда его не берёт, сводка показывает «отложено до». */
export function setPause(change, until, note = '', now = new Date()) {
  return writeMeta(change, { ...change.mcfly, paused_until: until, pause_note: note, paused_at: now.toISOString() });
}
export function clearPause(change) {
  const { paused_until: _u, pause_note: _n, paused_at: _a, ...rest } = change.mcfly;
  return writeMeta(change, rest);
}
/** Первый абзац текста proposal: заголовки markdown («# …», «## Why») и пустые строки пропускаются. */
export function proposalExcerpt(change, n = 600) {
  const para = [];
  for (const line of String(change.proposal || '').split('\n')) {
    if (/^\s*#/.test(line) || !line.trim()) { if (para.length) break; continue; }
    para.push(line.trim());
  }
  return truncate(para.join(' '), n);
}

const BUTTON_ROW = /^\s*(\[[^\[\]\n]+\]\s*)+$/;
/**
 * Образцы из раздела «## Как это будет выглядеть» proposal (0.10.0): [{ title, text, buttons }] — подзаголовок «### …» и блок
 * в тройных обратных кавычках; строки вида «[Готово] [Отложить]» внутри блока — ряды кнопок. Раздела или блоков нет — пустой список
 * («Снаружи ничего не меняется» — не образец). Подзаголовок без блока — образец из одного заголовка: на экране ничего не появляется.
 */
/** Строка картинки образца (0.19.0): «Картинка: <путь от корня проекта>». */
const PICTURE = /^\s*Картинка\s*[:：]\s*(\S.*?)\s*$/;
/** Путь картинки, который не входит в отпечаток плана: относительный, без «..», PNG/JPG, без пробелов. */
const PICTURE_PATH = /^(?!\/)(?!.*(^|\/)\.\.(\/|$))[\p{L}\p{N}_.\/-]+\.(png|jpe?g)$/iu;
/** 0.23.14 (F62): путь из «Картинка: <путь> (приписка)» — первое слово, если это PNG/JPG; иначе строка целиком (картинка не найдётся). */
const picturePath = (rest) => { const t = String(rest).trim(); const m = /^(\S+\.(?:png|jpe?g))(?=\s|$)/i.exec(t); return m ? m[1] : t; };
/** Путь картинки образца из строки или null: строка «Картинка:» с допустимым путём. */
const pictureIn = (line) => { const m = PICTURE.exec(line); const rel = m && picturePath(m[1]); return rel && PICTURE_PATH.test(rel) ? rel : null; };
/**
 * Номера строк картинок образцов: в разделе «Как это будет выглядеть», вне блока, с допустимым путём и без приписки.
 * 0.23.14 (F62): показ понимает и приписку, и строку внутри блока, а отпечаток — нет: после пути можно было бы дописать в одобренный
 * план что угодно. Такая строка, добавленная после быстрого одобрения, вернёт план владельцу — это безопасная сторона.
 */
function picturesInSamples(lines) {
  const out = new Set(); let on = false; let fence = false;
  lines.forEach((line, i) => {
    if (!fence && /^##\s/.test(line)) { on = /^##\s+Как это будет выглядеть\s*$/i.test(line.trim()); return; }
    if (!on) return;
    if (/^\s*```/.test(line)) { fence = !fence; return; }
    const m = !fence && PICTURE.exec(line);
    if (m && PICTURE_PATH.test(m[1].trim())) out.add(i);
  });
  return out;
}
/** Файл картинки образца (0.19.0): абсолютный путь, если это PNG/JPG внутри проекта и он есть, иначе null. */
export function sampleImage(projectDir, rel) {
  // Проверка по настоящим путям (realpath): ссылка внутри проекта на файл снаружи — не картинка
  try {
    const root = fs.realpathSync(projectDir); const file = fs.realpathSync(path.resolve(root, String(rel || '')));
    if (!file.startsWith(root + path.sep) || !/\.(png|jpe?g)$/i.test(file)) return null;
    return fs.statSync(file).isFile() ? path.resolve(projectDir, String(rel)) : null;
  } catch { return null; }
}
/** 0.19.1: образец вывода терминала (блок ```console и т. п.) — картинка ему не нужна. */
const TERMINAL_FENCE = /^(console|terminal|shell|shell-session|sh|bash|zsh)$/i;
export function proposalSamples(change) {
  const out = []; let on = false; let fence = false; let title = ''; let cur = null;
  // 0.19.0: картинки перед блоком ждут его (pending, обнуляется на каждом подзаголовке); после блока — к только что закрытому образцу
  let pending = []; let closed = null;
  for (const line of String(change.proposal || '').split('\n')) {
    if (!fence && /^##\s/.test(line)) { on = /^##\s+Как это будет выглядеть\s*$/i.test(line.trim()); continue; }
    if (!on) continue;
    const f = /^\s*```\s*([\w-]*)/.exec(line);
    if (f) {
      fence = !fence;
      if (fence) { cur = { title, lines: [], images: pending, terminal: TERMINAL_FENCE.test(f[1]) }; pending = []; } else { out.push(cur); closed = cur; cur = null; title = ''; }
      continue;
    }
    // 0.23.14 (F62): дизайнер кладёт «Картинка: <путь>» и внутрь блока — с допустимым путём это картинка образца, не его текст
    if (fence) { const rel = pictureIn(line); if (rel) cur.images.push(rel); else cur.lines.push(line); continue; }
    // 0.19.0: «Картинка: <путь>» под подзаголовком — картинка образца (вне блока); относится к последнему образцу этого подзаголовка
    const pic = PICTURE.exec(line);
    if (pic) { (title || !closed ? pending : closed.images).push(picturePath(pic[1])); continue; }
    const h = /^###\s+(.+?)\s*$/.exec(line);
    // 0.11.0: подзаголовок без блока — случай, когда пользователь ничего не видит («Пишет кто-то другой — бот молчит»)
    if (h) { if (title) out.push({ title, lines: [], images: pending }); pending = []; closed = null; title = h[1]; }
  }
  if (title) out.push({ title, lines: [], images: pending });
  return out.map((x) => ({
    title: x.title,
    text: x.lines.filter((l) => !BUTTON_ROW.test(l)).join('\n').trim(),
    buttons: x.lines.filter((l) => BUTTON_ROW.test(l)).map((l) => [...l.matchAll(/\[([^\[\]\n]+)\]/g)].map((m) => m[1].trim())),
    images: x.images || [],
    ...(x.terminal ? { terminal: true } : {}),
  })).filter((x) => x.text || x.buttons.length || x.title || x.images.length);
}

// F50: слово-маркер целиком — «последовательно» и «послезавтра» зависимостью не считаются
const DEP_WORD = '(?:после|поверх|зависит|требует|строится на)';
const DEP_LINE = new RegExp(`(?<![а-яё])${DEP_WORD}(?![а-яё])`, 'i');
// F59: предложение, где план говорит, что с изменением не пересекается, — в нём зависимость только у имени сразу за маркером
const NEGATION = /(?<![а-яё])(не\s+(пересека|завис[ия]т|требует|трогает|трогают|мешает)|независим)/i;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * Имена других изменений из others, на которые план change ссылается как на зависимость: «после», «поверх», «зависит», «требует»,
 * «строится на». 0.23.17 (F59): по предложениям, а не по строкам — «пересобирать после слияния» в конце длинной строки не делает
 * зависимостью имена из её начала; в предложении с «не пересекается», «не зависит» считается только имя сразу за маркером
 * («после `a` и `b`»), а «не зависит от `a`» — не зависимость.
 */
export function dependsOn(change, others) {
  const text = `${change.proposal || ''}\n${readText(path.join(change.dir, 'tasks.md'), '')}`;
  const sentences = text.split(/\n|(?<=[.!?])\s+/).filter((x) => DEP_LINE.test(x));
  if (!sentences.length) return [];
  const named = (x, n) => new RegExp(`(^|[^a-z0-9-])${esc(n)}([^a-z0-9-]|$)`, 'i').test(x);
  const right = (x, n) => new RegExp(`(?<![а-яё])(?<!не\\s)${DEP_WORD}(?![а-яё])\\s+(?:(?:от|на|изменения|изменений)\\s+)?(?:\`?[a-z0-9-]+\`?\\s*(?:,|и)\\s*)*\`?${esc(n)}\`?(?![a-z0-9-])`, 'i').test(x);
  return others.filter((o) => o.name !== change.name && sentences.some((x) => (NEGATION.test(x) ? right(x, o.name) : named(x, o.name)))).map((o) => o.name);
}

/**
 * 0.21.0 (F30, F35): порядок одобренных изменений с учётом зависимостей из их планов. Сначала по приоритету, но изменение, план которого
 * делается «после» другого одобренного, встаёт за ним; зависимость от ещё не одобренного — blockedBy (брать нельзя, пока его не одобрят
 * и не сольют). Цикл — остаток по приоритету, как раньше. 0.23.9 (F50): два плана «после» друг друга — направления нет: связь уходит
 * из after в mutual («не параллельно»), порядок — по приоритету. Возвращает [{ change, after, blockedBy, mutual }].
 */
export function dependencyOrder(work, all) {
  const workNames = new Set(work.map((c) => c.name));
  const info = new Map(work.map((c) => {
    const deps = dependsOn(c, all);
    return [c.name, { change: c, after: deps.filter((d) => workNames.has(d)), blockedBy: deps.filter((d) => !workNames.has(d) && all.find((x) => x.name === d)?.mcfly.approval !== 'approved') }];
  }));
  for (const [name, x] of info) {
    x.mutual = x.after.filter((d) => info.get(d).after.includes(name));
  }
  for (const x of info.values()) x.after = x.after.filter((d) => !x.mutual.includes(d));
  const out = []; const placed = new Set(); const visiting = new Set();
  const place = (name) => {
    if (placed.has(name) || visiting.has(name)) return;
    visiting.add(name);
    for (const d of info.get(name).after) place(d);
    visiting.delete(name); placed.add(name); out.push(info.get(name));
  };
  for (const c of work) place(c.name);
  return out;
}
