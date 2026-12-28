import fs from 'node:fs'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ownerParts, planFiles, readChange, holdApproval, isFastApproved } from './approvals.js';
import { notProductFile } from './git.js';

/**
 * 0.31.0 (F95, F99, F100): план, одобренный владельцем, изменился для него — возвращается к нему на одобрение.
 * Сверяется то, что владелец одобрял: «Простыми словами», образцы и требования. Технические правки (design.md, tasks.md,
 * остальное в proposal.md) не в счёт — решение владельца 28.12.2026.
 */
const LABELS = { words: 'описание для вас', samples: 'образцы', specs: 'как приложение себя ведёт' };

const git = (dir, args, encoding = 'utf8') => { const r = spawnSync('git', args, { cwd: dir, encoding, maxBuffer: 64 * 1024 * 1024 }); return r.status === 0 ? r.stdout : null; };
/** Обычные файлы коммита в каталоге: путь → номер содержимого. Ссылки не берём: они увели бы запись за пределы проекта. */
function tree(dir, commit, at) {
  const out = git(dir, ['ls-tree', '-r', '-z', commit, '--', at]) || '';
  return new Map(out.split('\0').filter((l) => /^100/.test(l)).map((l) => { const [meta, file] = l.split('\t'); return [file, meta.split(' ')[2]]; }));
}
/** Файлы, которые ветка change/<имя> сама изменила после ответвления: путь → номер содержимого (null — удалён). */
function branchChanges(dir, name) {
  const branch = `refs/heads/change/${name}`; const base = git(dir, ['merge-base', 'HEAD', branch])?.trim();
  const out = new Map(); if (!base) return out;
  for (const at of [`openspec/changes/${name}`, `design/samples/${name}`]) {
    const was = tree(dir, base, at); const is = tree(dir, branch, at);
    for (const f of new Set([...was.keys(), ...is.keys()])) if (was.get(f) !== is.get(f)) out.set(f, is.get(f) ?? null);
  }
  return out;
}

/** Что изменилось для владельца после его одобрения: { changed: [подписи], known, moves } — moves: правки ветки, которых нет в main. */
export function planChange(projectDir, change) {
  const saved = change.mcfly.owner_plan;
  if (change.mcfly.approval !== 'approved' || isFastApproved(change) || !saved) return { changed: [], known: Boolean(saved), moves: new Map() };
  const at = `openspec/changes/${change.name}/`; const files = planFiles(change); const moves = new Map();
  for (const [f, blob] of branchChanges(projectDir, change.name)) {
    const rel = f.startsWith(at) ? f.slice(at.length) : null;
    if (rel === null ? !notProductFile(f) : rel !== 'proposal.md' && !/^specs\/.+\/spec\.md$/.test(rel)) continue;
    const data = blob && git(projectDir, ['cat-file', 'blob', blob], 'buffer'); if (blob && !data) continue;
    const abs = path.join(projectDir, f); const here = fs.existsSync(abs) ? fs.readFileSync(abs) : null;
    if (data ? here?.equals(data) : !here) continue;
    moves.set(f, data);
    if (rel !== null) { if (data) files.set(rel, data.toString('utf8')); else files.delete(rel); }
  }
  const now = ownerParts(files);
  return { changed: Object.keys(LABELS).filter((k) => now[k] !== saved[k]).map((k) => LABELS[k]), known: true, moves };
}

/**
 * Возвращает план владельцу: переносит его текст и образцы из ветки в main (карточка показывает план из main) и ставит «ждёт одобрения».
 * { change, files } — files надо закоммитить; { error } — перенос затёр бы незакоммиченные правки, ничего не сделано.
 */
export function returnPlan(projectDir, change, { changed, moves }, note = '', now = new Date()) {
  const files = [...moves.keys()];
  const dirty = files.length ? git(projectDir, ['status', '--porcelain', '--untracked-files=all', '--', ...files]) : '';
  if (dirty === null || dirty.trim()) return { error: `план изменился после одобрения владельца, но в main незакоммиченные правки этих файлов: ${files.join(', ')}. Закоммитьте их и повторите; до этого изменение не сливайте.` };
  for (const [f, data] of moves) {
    const abs = path.join(projectDir, f);
    if (data) { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, data); } else fs.rmSync(abs, { force: true });
  }
  const fresh = readChange(change.dir);
  holdApproval(fresh, `План дополнен после вашего одобрения. ${note ? `${note} (изменилось: ${changed.join(', ')})` : `Изменилось: ${changed.join(', ')}.`}`, now);
  return { change: fresh, files };
}
