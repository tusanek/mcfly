import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { readOwn, writeOwn, truncate } from './util.js';

/**
 * 0.30.2 (F103): вердикты проверки вместе с коммитом, к которому относятся, — mcfly/verdicts.jsonl. Раньше они жили только
 * в разговоре лида: прогон обрывался, и следующий проверял тот же коммит заново.
 * Команда `mcfly verdict add` только проверяет и печатает вердикт; в файл его пишет прогон (verdictWatch), сверив роль участника:
 * роль в команде участник называет сам, и разработчик мог бы одобрить себя за ревьюера.
 */
export const VERDICT_ROLES = {
  tester: { label: 'тестировщик', ok: 'принято' },
  reviewer: { label: 'ревьюер', ok: 'одобрено' },
  user: { label: 'пользователь', ok: 'удобно' },
};

const git = (dir, args) => { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; };
const tipOf = (dir, change) => git(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/change/${change}`]);

export function readVerdicts(p) {
  return readOwn(p.verdicts).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

/** Проверяет вердикт роли на коммит ветки change/<имя>: { rec } или { error }. */
export function checkVerdict(p, { change, role, verdict, commit, note = '', runId = '' }, now = new Date()) {
  if (!change) return { error: 'Нужен --change <имя изменения>' };
  if (!Object.hasOwn(VERDICT_ROLES, role || '')) return { error: `--role — ${Object.keys(VERDICT_ROLES).join(', ')}` };
  if (!['ok', 'return'].includes(verdict)) return { error: '--verdict — ok или return; проверка не доведена до конца — вердикт не записывай' };
  if (!tipOf(p.projectDir, change)) return { error: `нет ветки change/${change}` };
  // только sha: ключ git или имя ветки вместо коммита не принимаем — вердикт относится к тому, что проверено, а не к «последнему»
  const sha = /^[0-9a-f]{7,40}$/i.test(commit || '') ? git(p.projectDir, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`]) : null;
  if (!sha || git(p.projectDir, ['merge-base', '--is-ancestor', sha, `refs/heads/change/${change}`]) === null)
    return { error: `--commit — sha проверенного коммита (git rev-parse HEAD в своём worktree); «${commit || ''}» нет в ветке change/${change}` };
  const rec = { at: now.toISOString(), run_id: runId, change, role, verdict, commit: sha, ...(note ? { note: truncate(String(note).replace(/\s+/g, ' ').trim(), 300) } : {}) };
  return { rec };
}
/** Проверяет и записывает; зовёт только прогон — он один и пишет, поэтому файл переписываем целиком и не по ссылке (writeOwn). */
export function addVerdict(p, input, now) {
  const r = checkVerdict(p, input, now);
  if (r.rec) writeOwn(p.verdicts, readOwn(p.verdicts) + JSON.stringify(r.rec) + '\n');
  return r;
}

const PRINT = 'вердикт принят: ';
export const printVerdict = (rec) => PRINT + JSON.stringify(rec);
const resultText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x?.text || '').join('\n') : '');
/** Одна команда `mcfly verdict add` без `;`, `&`, `|` и перенаправлений: иначе в ответе может быть чужой текст. Знаки в кавычках не в счёт. */
const single = (cmd) => /^\s*mcfly verdict add\s/.test(cmd) && !/[;&|<>`\n]/.test(cmd.trim().replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, '""'));
/** Запись из ответа: все поля — строки, имя изменения — как у OpenSpec; иначе null. */
function parsePrinted(line) {
  let v; try { v = JSON.parse(line.slice(PRINT.length)); } catch { return null; }
  if (!v || !['change', 'role', 'verdict', 'commit'].every((k) => typeof v[k] === 'string')) return null;
  return Object.hasOwn(VERDICT_ROLES, v.role) && /^[a-z0-9][a-z0-9._-]*$/i.test(v.change) ? { ...v, note: typeof v.note === 'string' ? v.note : '' } : null;
}
/**
 * Сторож потока claude -p. line(строка): ответ на `mcfly verdict add` → запись, если роль участника (её называет Claude Code) та же;
 * иначе — warn. finish(): строки, появившиеся в файле мимо прогона, убирает — файл доступен командам участников.
 */
export function verdictWatch(p, { runId, warn = () => {} }) {
  const calls = new Map(); let known = readOwn(p.verdicts);
  const take = (ev, c) => {
    const alone = calls.get(c.tool_use_id); calls.delete(c.tool_use_id);
    const said = resultText(c.content).split('\n').filter((l) => l.startsWith(PRINT));
    if (c.is_error || !said.length) return;
    if (!alone || said.length > 1) { warn('вердикт не записан: `mcfly verdict add` запускают отдельной командой'); return; }
    const v = parsePrinted(said[0]);
    if (!v) { warn('вердикт не записан: ответ команды не разобран'); return; }
    if (ev.subagent_type !== `mcfly:${v.role}`) { warn(`вердикт за роль ${v.role} от ${ev.subagent_type || 'лида'} не записан`); return; }
    const r = addVerdict(p, { ...v, runId });
    if (r.error) warn(`вердикт ${v.role} не записан: ${r.error}`); else known += JSON.stringify(r.rec) + '\n';
  };
  return {
    line(line) {
      if (!line.includes('mcfly verdict add') && !line.includes(PRINT)) return;
      try {
        const ev = JSON.parse(line);
        for (const c of Array.isArray(ev?.message?.content) ? ev.message.content : []) {
          if (c?.type === 'tool_use' && c.name === 'Bash' && String(c.input?.command || '').includes('mcfly verdict add')) calls.set(c.id, single(String(c.input.command)));
          else if (c?.type === 'tool_result' && calls.has(c.tool_use_id)) take(ev, c);
        }
      } catch (e) { warn(`вердикт не разобран: ${e.message}`); } // поток не должен ронять прогон
    },
    finish() {
      try {
        const st = fs.lstatSync(p.verdicts, { throwIfNoEntry: false }); // ссылка читается как пустой файл — вид проверяем отдельно
        if (st ? st.isFile() && st.nlink === 1 && readOwn(p.verdicts) === known : known === '') return;
        writeOwn(p.verdicts, known);
        warn('mcfly/verdicts.jsonl меняли мимо прогона — оставлены только вердикты, принятые прогоном');
      } catch (e) { warn(`mcfly/verdicts.jsonl не восстановлен: ${e.message}`); } // учёт прогона важнее
    },
  };
}

const DONE_MARK = /^(\s*[-*+] )\[[xX]\]/;
/**
 * 0.30.6 (F92): между проверенным коммитом и концом ветки поставлены только отметки «[x]» в tasks.md этого изменения.
 * Последнюю задачу («полный набор зелёный») отмечают после проверки, и из-за одной галочки ревью шло заново.
 * Любая другая разница — код, текст задачи, снятая отметка — вердикт снимает.
 */
function onlyMarks(dir, change, from, tip) {
  const file = `openspec/changes/${change}/tasks.md`;
  if (git(dir, ['merge-base', '--is-ancestor', from, tip]) === null) return false;
  if (git(dir, ['diff-tree', '-r', '--name-only', '--no-renames', '--ignore-submodules=none', from, tip]) !== file) return false;
  const [a, b] = [from, tip].map((c) => git(dir, ['show', `${c}:${file}`])?.split('\n'));
  return Boolean(a && b) && a.length === b.length && b.every((l, i) => l === a[i] || (DONE_MARK.test(l) && l.replace(DONE_MARK, '$1[ ]') === a[i]));
}

/** Строка для контекста лида: последние вердикты ролей, действующие на последнем коммите ветки; нет их — пустая строка. */
export function verdictLine(p, change, all = readVerdicts(p)) {
  const mine = all.filter((v) => v.change === change);
  const tip = mine.length ? tipOf(p.projectDir, change) : null;
  if (!tip) return '';
  const last = new Map(mine.filter((v) => Object.hasOwn(VERDICT_ROLES, v.role)).map((v) => [v.role, v]));
  let marks = false;
  for (const [role, v] of last) {
    if (v.commit === tip) continue;
    if (/^[0-9a-f]{40,64}$/.test(v.commit) && onlyMarks(p.projectDir, change, v.commit, tip)) marks = true; else last.delete(role);
  }
  const said = Object.entries(VERDICT_ROLES).filter(([role]) => last.has(role))
    .map(([role, r]) => { const v = last.get(role); return `${r.label} — ${v.verdict === 'ok' ? r.ok : `возврат${v.note ? ` (${v.note})` : ''}`}`; });
  return said.length ? `вердикты на последнем коммите ${tip.slice(0, 7)}${marks ? ' (после проверки менялись только отметки в tasks.md)' : ''}: ${said.join(', ')} — эти роли на нём повторно не проверяй` : '';
}
