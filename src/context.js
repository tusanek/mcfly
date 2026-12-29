import path from 'node:path';
import { readText, fmtShort, exists, truncate } from './util.js';
import { loadQuestions, openQuestions } from './questions.js';
import { listChanges, pendingApprovals, approvedWithWork, pausedChanges, priorityOf, dependencyOrder, isSnoozed as planSnoozed } from './approvals.js';
import { branchProgress, mergedOpen, teamWorktrees } from './git.js';
import { autoDefault } from './config.js';
import { activeDayHandoff, validateHandoff, pruneHandoff } from './shift-files.js';
import { listActions } from './action-config.js';
import { oversizeSpecs, loadDeclinedCondense } from './specs.js';
import { cardOrder, isSnoozed, loadIdeas, takenInOrder, syncDoneIdeas, openIdeas, isPaused, pausedTopics } from './ideas.js';
import { loadFindings, newFindings } from './findings.js';
import { readVerdicts, verdictLine } from './verdicts.js';

export function isMcflyProject(p) { return exists(p.config); }

const PRODUCT_MAX = 15000; const GOALS_MAX = 3000;
const ownerDoc = (file) => readText(file, '').replace(/<!--[\s\S]*?-->/g, '').trim();
/** Описание продукта (mcfly/product.md, 0.10.0) без комментариев-подсказок; пустая строка — файла нет или в нём только шаблон. */
export const productText = (p) => ownerDoc(path.join(p.root, 'product.md'));
/** Есть описание продукта — включаются шаги удобства: образцы до одобрения и проход «пользователя». */
export const hasProduct = (p) => productText(p).length > 0;

export function buildContext(p, cfg, { progressLines = 15, handoff = false, now = new Date(), limit = cfg.limits.max_changes_per_run } = {}) {
  const L = [];
  const H_LIMIT = 6000;
  const h = handoff ? activeDayHandoff(p) : null;
  if (!handoff) { /* хук SessionStart дневной сессии: передача адресована ночи */ } else if (h) {
    const missing = validateHandoff(h.text);
    L.push(`## Передача смены (mcfly/shifts/${h.file}) — действуй по ней в рамках одобренного: неодобренное не трогай, при расхождении правы одобрения и спецификации${missing.length ? `; формат нарушен: нет разделов ${missing.join(', ')}` : ''}`);
    // 0.17.3: изменений, которых уже нет в openspec/changes, в передаче не показываем — иначе лид ставит их первыми в работу
    const { text, gone } = pruneHandoff(h.text, listChanges(p.openspecChanges).map((c) => c.name));
    if (gone.length) L.push(`Убрано из передачи — этих изменений уже нет в openspec/changes (завершены, удалены или переименованы), не бери их: ${gone.join(', ')}.`);
    L.push(text.length > H_LIMIT ? `${text.slice(0, H_LIMIT)}\n…передача обрезана, полный текст — в файле` : text.trim(), '');
  } else L.push('## Передача смены: нет — работай по приоритетам одобрений', '');
  L.push(`Проект: ${cfg.project}. Каталог: ${p.projectDir}.`);
  L.push(`Лимиты: прогон ${cfg.run.max_minutes} мин, не больше ${limit} изменений за прогон, не больше ${cfg.limits.max_tasks_per_change} задач на изменение.`);
  // 0.10.0: для кого делаем и что нельзя нарушать — раньше агенты этого не знали и удобство не проверял никто
  const cap = (t, n) => (t.length > n ? `${t.slice(0, n)}\n…обрезано, полный текст — в файле` : t);
  const product = productText(p);
  if (product) L.push('', '## Описание продукта (mcfly/product.md) — для кого делаем и правила, которые нельзя нарушать; файл ведёт владелец, не менять', cap(product, PRODUCT_MAX), '');
  const goals = ownerDoc(path.join(p.root, 'goals.md'));
  if (goals) L.push('', '## Цели проекта (mcfly/goals.md) — файл ведёт владелец, не менять (галочку у сделанного пункта бэклога mcfly ставит сам в конце прогона)', cap(goals, GOALS_MAX), '');
  const shared = cfg.worktree?.shared || [];
  if (shared.length) L.push(`Общие папки (worktree.shared): ${shared.join(', ')} — стоят в основном каталоге; разработчик первым шагом в своём worktree запускает \`mcfly worktree link\`. Нет папки в основном каталоге — поставить зависимости там до раздачи задач.`);
  // 0.29.0 (F84): эмулятор Android — mcfly поднимает его сам, фоновый запуск агентам отклоняют
  if (cfg.emulator?.avd) L.push(`Эмулятор Android (emulator.avd: ${cfg.emulator.avd}): участник поднимает его командой \`mcfly emulator start\` из своего каталога работы и указывает в adb и сборке ANDROID_SERIAL из ответа; закончил — \`mcfly emulator stop\`. Обход двумя субагентами не нужен.`);
  const skills = cfg.design?.skills || [];
  if (skills.length) L.push(`Навыки дизайна (design.skills): ${skills.join(', ')} — в задачах с интерфейсом дизайнер и разработчик вызывают их инструментом Skill до начала работы; навык недоступен — сказать лиду, это попадёт в отчёт.`);
  L.push(`Категории эскалации: ${Object.entries(cfg.escalation.categories).map(([k, v]) => `${k} (${v.label}${v.auto_default === false ? ', без ответа по умолчанию' : ''})`).join('; ')}.`);
  const changes = listChanges(p.openspecChanges);
  const work = approvedWithWork(changes);
  // 0.21.0 (F30, F35): порядок — по приоритету с учётом строк «после <изменение>» в планах
  const ordered = dependencyOrder(work, changes);
  L.push('', `Одобренные изменения с открытыми задачами (${work.length}):`);
  const verdicts = readVerdicts(p);
  for (const { change: c, after, blockedBy, mutual } of ordered) {
    const checked = verdictLine(p, c.name, verdicts);
    const onBranch = branchProgress(p.projectDir, c.name);
    const deps = [after.length ? `после ${after.join(', ')}` : '', mutual.length ? `не параллельно с ${mutual.join(', ')} (планы ссылаются друг на друга, порядок по приоритету)` : '', blockedBy.length ? `НЕ БРАТЬ: план требует ещё не одобренного ${blockedBy.join(', ')}` : ''].filter(Boolean).join('; ');
    L.push(`- ${c.name} (приоритет ${priorityOf(c)}): ${c.tasksDone} сделано / ${c.tasksOpen} открыто${onBranch ? `; на ветке change/${c.name}: ${onBranch.done} сделано / ${onBranch.open} открыто` : ''}${checked ? `; ${checked}` : ''}${deps ? ` — ${deps}` : ''}${c.mcfly.plan_code?.length ? ` — код в коммите плана уже в main (${c.mcfly.plan_code.join(', ')}): передай ревьюеру, он проверяет и его` : ''}`);
  }
  // 0.31.7: прогон оборвался после слияния — без этой строки изменение выглядит просто одобренным, без открытых задач
  const merged = mergedOpen(p.projectDir, changes, now);
  if (merged.length) L.push('', `Влиты в main, но не закрыты — первым делом (шаг 0) прогони полный набор на main и заархивируй (${merged.length}):`, ...merged.map((c) => `- ${c.name}`));
  const pend = pendingApprovals(changes);
  // 0.28.1 (F15): возвращённые владельцу планы и сжатия требований в запас планов по взятым пунктам не идут
  const stock = pend.filter((c) => !c.mcfly.held && !c.mcfly.condense).length;
  L.push('', `Ожидают одобрения (${pend.length}${stock !== pend.length ? `; в запасе планов ${stock} — возвращённые владельцу и сжатия требований не в счёт` : ''}):`);
  for (const c of pend) L.push(`- ${c.name} (запрошено ${c.mcfly.requested_at ? fmtShort(new Date(c.mcfly.requested_at)) : '?'})${c.mcfly.remark ? ` — ЗАМЕЧАНИЕ ВЛАДЕЛЬЦА: «${truncate(String(c.mcfly.remark).replace(/\s+/g, ' '), 1000)}» — поправь план и образцы по нему и запроси одобрение снова (mcfly approval request)` : ''}${c.mcfly.held ? ' — возвращено владельцу командой, ждёт его решения: не реализовывать' : c.mcfly.condense ? ' — сжатие требования, ждёт владельца' : ''}`);
  const paused = pausedChanges(changes);
  if (paused.length) {
    L.push('', `Отложены владельцем до даты — не брать, не планировать заново (${paused.length}):`);
    for (const c of paused) L.push(`- ${c.name}: до ${c.mcfly.paused_until}${c.mcfly.pause_note ? ` — ${truncate(String(c.mcfly.pause_note).replace(/\s+/g, ' '), 160)}` : ''}`);
  }
  // 0.30.0: план, отложенный владельцем до даты, — не в очереди и не в запасе планов
  const snoozed = changes.filter((c) => planSnoozed(c, now));
  if (snoozed.length) L.push('', `Планы отложены владельцем до даты — не реализовывать, не планировать заново (${snoozed.length}): ${snoozed.map((c) => `${c.name} — до ${c.mcfly.snooze_until}`).join('; ')}`);
  // 0.17.0: закрытые владельцем без работы — команда убирает их папки, чтобы прогоны на них не натыкались
  const closed = changes.filter((c) => c.mcfly.closed && c.mcfly.approval === 'rejected');
  if (closed.length) L.push('', `Закрыты владельцем без работы — в шаге 0 удали папку изменения (openspec/changes/<имя>) и его ветку change/<имя>, закоммить, работу по ним не веди (${closed.length}): ${closed.map((c) => c.name).join(', ')}`);
  const other = changes.filter((c) => !work.includes(c) && !merged.includes(c) && !pend.includes(c) && !paused.includes(c) && !closed.includes(c) && !snoozed.includes(c));
  if (other.length) { L.push('', 'Прочие изменения:'); for (const c of other) L.push(`- ${c.name}: одобрение=${c.mcfly.approval || 'не запрошено'}, задач открыто ${c.tasksOpen}`); }
  const worktrees = teamWorktrees(p.projectDir);
  const team = worktrees.filter((w) => w.team); const others = worktrees.filter((w) => !w.team);
  L.push('', `Worktree команды (${team.length}):`);
  for (const w of team) L.push(`- ${w.path}: ветка ${w.branch}, незакоммиченных файлов ${w.dirty}`);
  if (others.length) L.push(`Прочие worktree (не команды — не трогать): ${others.map((w) => `${w.path} (${w.branch})`).join(', ')}`);
  const acts = listActions(cfg);
  if (acts.length) {
    // 0.6.0: владелец делает это кнопкой в боте — в «Нужно от человека» ссылайтесь на кнопку, а не на скрипт или команду терминала
    L.push('', `Действия владельца в боте (кнопки в Telegram, задаёт только владелец; вам не запускать): ${acts.map((a) => { const b = acts.find((x) => x.id === a.after); return `«${a.title}» (${a.id})${b ? ` — только после «${b.title}»` : ''}${a.describe ? ` — ${a.describe}` : ''}`; }).join('; ')}. В «Нужно от человека» пишите «кнопка «<название>» в боте».`);
  }
  if (cfg.ideas?.enabled) {
    // 0.7.0: новые изменения — только по взятым владельцем пунктам; отложенные и отклонённые решает владелец в сессии
    // 0.24.4 (F65): архив сверяется и здесь — только в памяти, файл пишет команда ideas или конец прогона
    const d = loadIdeas(p); if (!d.error) syncDoneIdeas(d, p.openspecChanges, now, { archivedOnly: true });
    const by = (s) => d.ideas.filter((x) => s.includes(x.status));
    // Названия пишут владелец и команда (в том числе по страницам из интернета): в контекст — одной строкой и коротко.
    const short = (s) => truncate(String(s || '').replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim(), 120);
    const long = (s) => truncate(String(s || '').replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim(), 1000);
    const named = (list) => (list.length ? list.map((x) => `${x.id} «${short(x.title)}»`).join(', ') : 'нет');
    L.push('', 'Предложения (mcfly/ideas.yaml):');
    if (d.error) L.push(`⚠️ ${d.error} — список не прочитан, mcfly ideas add не сработает; сообщи в отчёте`);
    else {
      const proposed = openIdeas(d, cfg); const own = proposed.filter((x) => x.source === 'owner-backlog' || x.source === 'owner-note').length;
      // 0.10.0: жалобы владельца «неудобно: …» — раньше остальных взятых
      // 0.16.0: поднятые владельцем «⬆ Вперёд» — раньше всех; размер нужен для быстрого пути (ideas.fast_sizes)
      const taken = takenInOrder(d); const remarked = taken.filter((x) => x.remark).map((x) => `${x.id} — «${long(x.remark)}»`);
      const ux = taken.filter((x) => x.ux).map((x) => x.id); const first = taken.filter((x) => x.first_at).map((x) => x.id); const reverts = taken.filter((x) => x.revert_of).map((x) => `${x.id} — откат слияния изменения ${x.revert_of}`);
      const sized = cfg.ideas.fast_sizes?.length ? (list) => (list.length ? list.map((x) => `${x.id} [${x.size}] «${short(x.title)}»`).join(', ') : 'нет') : named;
      const marks = [first.length ? `${first.join(', ')} — владелец поднял «вперёд», планируй и делай их раньше всех` : '', ux.length ? `${ux.join(', ')} — жалобы «неудобно», планируй и делай их первыми` : '', reverts.length ? `возврат по кнопке владельца: ${reverts.join('; ')}` : ''].filter(Boolean);
      L.push(`Взятые владельцем — спланируй по порядку: ${sized(taken)}${marks.length ? ` (${marks.join('; ')})` : ''}`);
      if (remarked.length) L.push(`Замечания владельца ко взятым — учти в плане: ${remarked.join('; ')}`);
      if (taken.length) L.push('Взятый пункт, план по которому не нужен или невозможен (проблемы нет, правит отложенное изменение, дубль), не пропускай молча: mcfly ideas hold <Iн> --note "<почему>"');
      // 0.24.0 (F56, F11, F60): возвращённые владельцу — не работа; решение кнопкой в сводке
      const held = d.ideas.filter((x) => x.status === 'taken' && x.held_at);
      if (held.length) L.push(`Возвращены владельцу — не планировать, ждут его кнопки: ${held.map((x) => `${x.id} «${short(x.title)}» — ${short(x.held_note)}`).join('; ')}`);
      L.push(`Спланированы: ${by(['planned']).map((x) => `${x.id} → ${x.change}${x.parts?.length > 1 ? ` (часть ${x.parts.length})` : ''}`).join(', ') || 'нет'}`);
      // 0.18.8: пункт, который делается частями, после части снова взят — следующая часть или закрытие
      // 0.26.2 (F68): отказ владельца от следующей части — возврат владельцу (hold), а не «сделано» решением команды
      const inParts = taken.filter((x) => x.parts?.length);
      if (inParts.length) L.push(`Делаются частями: ${inParts.map((x) => `${x.id} — готово ${x.parts.length} (${x.parts.join(', ')})`).join('; ')}. Следующую часть планируй с --part; всё сделано — mcfly ideas done <Iн> --change <последняя часть>; владелец ответом отказался от следующей части или просил подождать — не планируй и не закрывай сам: mcfly ideas hold <Iн> --note "<что ответил владелец>"`);
      L.push(`В списке: ${proposed.length} (ваших ${own}, команды ${proposed.length - own})`);
      // 0.30.0: карточки для владельца — сначала то, о чём он просил сам, потом старые пункты без карточки, с верхних
      const order = cardOrder(d, cfg, now);
      const asked = order.filter((x) => x.remark_new); const mock = order.filter((x) => x.mockup_at && !x.remark_new);
      if (asked.length) L.push(`Карточки с замечанием владельца — перепиши по нему (mcfly ideas edit и card): ${asked.map((x) => `${x.id} — «${long(x.remark)}»`).join('; ')}`);
      if (mock.length) L.push(`Владелец просит макет — mcfly:designer, потом mcfly ideas card <Iн> --image <путь>: ${named(mock)}`);
      const bare = order.filter((x) => !x.card); const batch = bare.slice(0, cfg.ideas.cards_per_run ?? 0);
      if (batch.length) L.push(`Без карточки ${bare.length}, подготовь в этом прогоне (mcfly ideas card): ${batch.map((x) => x.id).join(', ')}`);
      // 0.31.4 (F98): молчание роль принимала за пропуск и открывала все пункты по одному
      if (order.length && !bare.length) L.push('Карточки есть у всех пунктов «в списке» — искать без карточки не нужно');
      const later = d.ideas.filter((x) => isSnoozed(x, now)).length;
      if (later) L.push(`Отложены владельцем до даты: ${later} — не дублируй, карточки не готовь`);
      // 0.28.0: темы на паузе — пункты не показываются владельцу и не планируются; новые по теме не заводятся (шаг 5a)
      const topics = Object.entries(pausedTopics(cfg));
      if (topics.length) { const n = d.ideas.filter((x) => isPaused(x, cfg)).length; L.push(`Темы на паузе (ideas.paused, решение владельца): ${topics.map(([k, v]) => `${k} — ${short(v)}`).join('; ')}${n ? `; пунктов на паузе: ${n} — не планировать, не дублировать` : ''}`); }
      L.push(`Не трогать, решение в сессии: ${named(by(['discuss', 'rejected']))}`);
      // 0.27.0 (F77): давно решённые — в архиве; ideas add и ideas list --like проверяют повторы и по нему
      if (d.archived?.length) L.push(`В архиве решённых (mcfly/ideas-archive.yaml): ${d.archived.length} — не читай файлы списка целиком, повтор проверяет mcfly ideas list --like, пункт — mcfly ideas show <Iн>`);
    }
    L.push(`Бэклог владельца: ${cfg.ideas.backlog || 'не задан'}`);
  }
  if (cfg.findings?.enabled !== false) {
    // 0.11.0: проблемы самого mcfly команда не чинит, а регистрирует — владелец решает, передавать ли их в доработку
    const wait = newFindings(loadFindings(p));
    L.push('', `Находки для доработки самого mcfly (mcfly finding add): ждут решения владельца ${wait.length}${wait.length ? ` — не дублируй: ${wait.map((x) => `${x.id} «${truncate(x.text, 80)}»`).join(', ')}` : ''}`);
  }
  const q = openQuestions(loadQuestions(p));
  // 0.25.0 (F66): разросшиеся требования — не дописывать в них новые случаи
  const big = oversizeSpecs(p.projectDir, cfg);
  if (big.reqs.length || big.files.length) {
    const reqs = big.reqs.slice(0, 5).map((r) => `${r.area} / «${truncate(r.name, 80)}» — ${r.chars} знаков`);
    const line = `Разросшиеся требования (предел ${cfg.specs.requirement_max} знаков, файл ${cfg.specs.file_max_kb} КБ): ${[...reqs, ...(big.reqs.length > 5 ? [`ещё ${big.reqs.length - 5}`] : []), ...(big.files.length ? [`файлы ${big.files.map((f) => `${f.area} ${f.kb} КБ`).join(', ')}`] : [])].join('; ')}. Не дописывай в них новые случаи: в требовании — общее правило, перечни форм — в таблицу примеров в тестах; правило разрослось — пересмотр отдельным пунктом.`;
    L.push('', line);
    // 0.26.0 (F66): сжатие — по одному: пока прошлое ждёт одобрения или в работе, новое не начинать
    if (cfg.specs.condense && big.reqs.length) {
      const all = listChanges(p.openspecChanges).filter((c) => c.mcfly.condense);
      const open = all.filter((c) => c.mcfly.approval !== 'rejected');
      // 0.26.15 (F73): отклонённое владельцем сжатие не предлагается снова — ни пока папка изменения есть, ни после её удаления
      const declined = [...all.filter((c) => c.mcfly.approval === 'rejected').map((c) => c.mcfly.condense), ...loadDeclinedCondense(p)];
      const next = big.reqs.find((r) => ![...open.map((c) => c.mcfly.condense), ...declined].some((x) => x.area === r.area && x.name === r.name));
      if (open.length) L.push(`Сжатие требований: ${open.map((c) => `${c.name} — «${truncate(c.mcfly.condense.name, 80)}» (${c.mcfly.approval === 'approved' ? 'одобрено, сделай в обычном порядке' : 'ждёт одобрения владельца'})`).join('; ')}. Новое сжатие не начинай.`);
      else if (next) L.push(`Сжатие требований: если после работы по плану остаётся время, спланируй сжатие одного требования — «${truncate(next.name, 80)}» (${next.area}, ${next.chars} знаков); как — раздел «Сжатие требования» скилла mcfly-openspec. Запрос: mcfly approval request <имя> --condense "${next.area}/${next.name}". Одно за раз, одобряет владелец.`);
    }
  }
  L.push('', `Открытые вопросы к человеку (${q.length}):`);
  for (const x of q) L.push(`- ${x.id} [${x.category}] ${x.text} — ${autoDefault(cfg, x.category) ? `по умолчанию: ${x.default || '(нет)'} — срок ${fmtShort(new Date(x.deadline_at))}` : 'без ответа по умолчанию: не выполнять, ждать решения человека'}`);
  const answers = readText(p.answers, '').trim();
  const entries = answers ? answers.split(/\n(?=## )/) : [];
  const recent = entries.slice(-5);
  // Заметки владельца за 3 дня — отдельно (0.7.2): одобрения и запуски не должны вытеснять их из пяти последних записей;
  // окно короткое — старые заметки обычно уже выполнены и сбивали бы приоритеты
  const since = now.getTime() - 3 * 24 * 3600_000;
  const notes = entries.slice(0, -5).filter((e) => {
    const m = /^## (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) — заметка( человека)?(\s|$)/.exec(e.trim()); // из Telegram — «— заметка», руками — «— заметка человека»
    return m && new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() >= since;
  });
  if (notes.length) L.push('', 'Заметки владельца за 3 дня (новее — важнее):', notes.map((e) => e.trim()).join('\n'));
  L.push('', 'Последние ответы и заметки человека:', recent.join('\n') || '(нет)');
  const progress = readText(p.progress, '').trim().split('\n').slice(-progressLines).join('\n');
  L.push('', `Журнал (последние ${progressLines} строк):`, progress || '(пусто)');
  return L.join('\n');
}
