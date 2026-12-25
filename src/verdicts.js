import { spawnSync } from 'node:child_process';
import { appendText, readText, truncate } from './util.js';

/**
 * 0.30.2 (F103): вердикты проверки вместе с коммитом, к которому относятся, — mcfly/verdicts.jsonl. Раньше они жили только
 * в разговоре лида: прогон обрывался, и следующий проверял тот же коммит заново.
 */
export const VERDICT_ROLES = {
  tester: { label: 'тестировщик', ok: 'принято' },
  reviewer: { label: 'ревьюер', ok: 'одобрено' },
  user: { label: 'пользователь', ok: 'удобно' },
};

const git = (dir, args) => { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; };
const tipOf = (dir, change) => git(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/change/${change}`]);

export function readVerdicts(p) {
  return readText(p.verdicts, '').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

/** Записывает вердикт роли на коммит ветки change/<имя>: { rec } или { error }. */
export function addVerdict(p, { change, role, verdict, commit, note = '', runId = '' }, now = new Date()) {
  if (!change) return { error: 'Нужен --change <имя изменения>' };
  if (!Object.hasOwn(VERDICT_ROLES, role || '')) return { error: `--role — ${Object.keys(VERDICT_ROLES).join(', ')}` };
  if (!['ok', 'return'].includes(verdict)) return { error: '--verdict — ok или return; проверка не доведена до конца — вердикт не записывай' };
  if (!tipOf(p.projectDir, change)) return { error: `нет ветки change/${change}` };
  // только sha: ключ git или имя ветки вместо коммита не принимаем — вердикт относится к тому, что проверено, а не к «последнему»
  const sha = /^[0-9a-f]{7,40}$/i.test(commit || '') ? git(p.projectDir, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`]) : null;
  if (!sha || git(p.projectDir, ['merge-base', '--is-ancestor', sha, `refs/heads/change/${change}`]) === null)
    return { error: `--commit — sha проверенного коммита (git rev-parse HEAD в своём worktree); «${commit || ''}» нет в ветке change/${change}` };
  const rec = { at: now.toISOString(), run_id: runId, change, role, verdict, commit: sha, ...(note ? { note: truncate(String(note).replace(/\s+/g, ' ').trim(), 300) } : {}) };
  appendText(p.verdicts, JSON.stringify(rec) + '\n');
  return { rec };
}

/** Строка для контекста лида: последние вердикты ролей на последнем коммите ветки; нет их — пустая строка. */
export function verdictLine(p, change, all = readVerdicts(p)) {
  const mine = all.filter((v) => v.change === change);
  const tip = mine.length ? tipOf(p.projectDir, change) : null;
  if (!tip) return '';
  const last = new Map(mine.filter((v) => v.commit === tip && Object.hasOwn(VERDICT_ROLES, v.role)).map((v) => [v.role, v]));
  const said = Object.entries(VERDICT_ROLES).filter(([role]) => last.has(role))
    .map(([role, r]) => { const v = last.get(role); return `${r.label} — ${v.verdict === 'ok' ? r.ok : `возврат${v.note ? ` (${v.note})` : ''}`}`; });
  return said.length ? `вердикты на последнем коммите ${tip.slice(0, 7)}: ${said.join(', ')} — эти роли на нём повторно не проверяй` : '';
}
