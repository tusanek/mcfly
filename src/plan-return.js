import fs from 'node:fs'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ownerParts, planFiles, samplePlaces, inPlaces, sampleMarks, sampleMark, readChange, holdApproval, isFastApproved } from './approvals.js';
import { notProductFile, sampleScript, SAMPLE_PAGE } from './git.js';

/**
 * 0.31.0 (F95, F99, F100): план, одобренный владельцем, изменился для него — возвращается к нему на одобрение.
 * Сверяется то, что владелец одобрял: «Простыми словами», образцы и требования. Технические правки (design.md, tasks.md,
 * остальное в proposal.md) не в счёт — решение владельца 28.12.2026.
 */
const LABELS = { words: 'описание для вас', samples: 'образцы', specs: 'как приложение себя ведёт' };

const run = (dir, args, encoding = 'utf8') => spawnSync('git', args, { cwd: dir, encoding, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } });
const git = (dir, args, encoding) => { const r = run(dir, args, encoding); return r.status === 0 ? r.stdout : null; };
/** Ответ git или ошибка: сверка, которая не состоялась, — не «план не менялся». */
function must(dir, args, encoding) {
  const out = git(dir, args, encoding);
  if (out === null) throw new Error(`план с веткой сверить не удалось (git ${args[0]})`);
  return out;
}
function branchExists(dir, branch) {
  const r = run(dir, ['show-ref', '--verify', '--quiet', branch]);
  if (r.status === 0) return true;
  if (r.status === 1 || /not a git repository/i.test(r.stderr || '')) return false;
  throw new Error('план с веткой сверить не удалось (git show-ref)');
}
/** Всё в каталоге коммита: путь → «режим номер»; режим отличает обычный файл от ссылки. */
function tree(dir, commit, at) {
  return new Map(must(dir, ['ls-tree', '-r', '-z', commit, '--', at]).split('\0').filter(Boolean).map((l) => { const [meta, file] = l.split('\t'); const [mode, , id] = meta.split(' '); return [file, `${mode} ${id}`]; }));
}
/** Файлы каталогов dirs, которые ветка change/<имя> сама изменила после ответвления: путь → «режим номер» (null — удалён). */
function branchChanges(dir, name, dirs) {
  const branch = `refs/heads/change/${name}`; const out = new Map();
  if (!branchExists(dir, branch)) return out;
  const base = must(dir, ['merge-base', 'HEAD', branch]).trim();
  for (const at of dirs) {
    const was = tree(dir, base, at); const is = tree(dir, branch, at);
    for (const f of new Set([...was.keys(), ...is.keys()])) if (was.get(f) !== is.get(f)) out.set(f, is.get(f) ?? null);
  }
  return out;
}

/**
 * Что изменилось для владельца после его одобрения: { changed: [подписи], known, moves } — moves: правки ветки, которых нет в main.
 * { error } — сверить не удалось: такой план не реализуют и не сливают.
 */
export function planChange(projectDir, change) {
  const saved = change.mcfly.owner_plan;
  if (change.mcfly.approval !== 'approved' || isFastApproved(change) || !saved) return { changed: [], known: Boolean(saved), moves: new Map() };
  const at = `openspec/changes/${change.name}/`; const files = planFiles(change); const moves = new Map(); const approved = files.get('proposal.md'); let marks = new Map();
  const collect = (dirs, places) => {
    for (const [f, entry] of branchChanges(projectDir, change.name, dirs)) {
      const rel = f.startsWith(at) ? f.slice(at.length) : null;
      if (rel === null ? !inPlaces(places, f) || (!notProductFile(f) && !/\.js$/i.test(f)) : rel !== 'proposal.md' && !/^specs\/.+\/spec\.md$/.test(rel)) continue;
      const [mode, id] = (entry || '').split(' ');
      if (entry && !mode.startsWith('100')) throw new Error(`в ветке вместо файла плана ссылка: ${f}`);
      const data = entry ? must(projectDir, ['cat-file', 'blob', id], 'buffer') : null;
      const abs = path.join(projectDir, f); const here = fs.existsSync(abs) ? fs.readFileSync(abs) : null;
      if (data ? here?.equals(data) : !here) continue;
      moves.set(f, data);
      if (rel === null) { if (data) marks.set(f, sampleMark(data)); else marks.delete(f); } else if (data) files.set(rel, data.toString('utf8')); else files.delete(rel);
    }
  };
  try {
    collect([`openspec/changes/${change.name}`], null);
    // 0.31.6: образцы — и из папок, на которые ссылается план: и одобренный, и дополненный в ветке
    const places = samplePlaces([approved, files.get('proposal.md') || ''], change.name);
    marks = sampleMarks(projectDir, places);
    collect([...places.keys()].map((d) => `design/samples/${d}`), places);
  } catch (e) { return { changed: [], known: true, moves, error: `${e.message}. Не реализуйте и не сливайте изменение, пока сверка не пройдёт.` }; }
  // Скрипт, который не подключает ни одна страница образца, — код: в main его несёт ветка после ревью, а не возврат плана
  const pages = (dir) => [...marks.keys()].filter((f) => SAMPLE_PAGE.test(f) && path.posix.dirname(f) === dir).map((f) => (moves.get(f) ?? fs.readFileSync(path.join(projectDir, f))).toString('utf8'));
  for (const f of moves.keys()) if (/^design\/.*\.js$/i.test(f) && !sampleScript(f, path.posix.dirname(f).split('/').pop(), pages(path.posix.dirname(f)))) moves.delete(f);
  const now = ownerParts(files);
  // Образец, который был при одобрении, подменён или удалён; новые видны по разделу образцов в proposal.md
  const swapped = Object.entries(saved.files || {}).some(([f, mark]) => marks.get(f) !== mark);
  return { changed: Object.keys(LABELS).filter((k) => now[k] !== saved[k] || (k === 'samples' && swapped)).map((k) => LABELS[k]), known: true, moves };
}

/** Есть ли на пути от проекта к файлу ссылка: запись через неё ушла бы в другое место. */
function throughLink(projectDir, f) {
  let at = projectDir;
  for (const part of f.split('/')) {
    at = path.join(at, part);
    const st = fs.lstatSync(at, { throwIfNoEntry: false }); if (!st) return false;
    if (st.isSymbolicLink()) return true;
  }
  return false;
}
/**
 * Возвращает план владельцу: переносит его текст и образцы из ветки в main (карточка показывает план из main) и ставит «ждёт одобрения».
 * { change, files } — files надо закоммитить; { error } — перенос затёр бы незакоммиченные правки, ничего не сделано.
 */
export function returnPlan(projectDir, change, { changed, moves }, note = '', now = new Date()) {
  const files = [...moves.keys()];
  const link = files.find((f) => throughLink(projectDir, f));
  if (link) return { error: `план изменился после одобрения владельца, но перенести его в main нельзя: на пути ${link} ссылка вместо файла или папки. Изменение не сливайте.` };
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
