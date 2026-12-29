import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { countTasks, isPaused, samplePlaces, inPlaces } from './approvals.js';

/** stdout git или null, если команда не удалась (не репозиторий, нет ветки и т. п.). */
function git(dir, args) {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); // тысячи файлов вне .gitignore не должны давать «чисто»
  return r.status === 0 ? r.stdout : null;
}

/** Пути с незакоммиченными изменениями (git status), кроме exclude — файлов или каталогов; не git — пустой список. */
export function dirtyFiles(dir, { exclude = [] } = {}) {
  const out = git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (!out) return [];
  const entries = out.split('\0'); const files = [];
  for (let i = 0; i < entries.length; i++) {
    if (!entries[i]) continue;
    files.push(entries[i].slice(3).replace(/\/$/, ''));
    if (/[RC]/.test(entries[i].slice(0, 2))) i++; // у переименования и копии следом идёт исходный путь
  }
  const bases = exclude.map((x) => x.replace(/\/$/, ''));
  return files.filter((f) => !bases.some((b) => f === b || f.startsWith(`${b}/`)));
}

/** Отслеживаемые файлы, изменённые относительно HEAD (в индексе или в рабочем дереве); новые и удалённые не входят. */
export function changedTrackedFiles(dir) {
  const out = git(dir, ['diff', 'HEAD', '--name-only', '--diff-filter=M', '-z']);
  return out ? out.split('\0').filter(Boolean) : [];
}

/**
 * Коммитит только указанные отслеживаемые пути (git commit --only): чужие изменения в индексе остаются как были.
 * Изменений в путях нет — { ok: true, committed: false }; неотслеживаемый путь или не git — { ok: false, error }.
 */
export function commitPaths(dir, paths, message) {
  const same = spawnSync('git', ['diff', '--quiet', 'HEAD', '--', ...paths], { cwd: dir, encoding: 'utf8' });
  const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '--', ...paths], { cwd: dir, encoding: 'utf8' });
  if (same.status === 0 && tracked.status === 0) return { ok: true, committed: false };
  const r = spawnSync('git', ['commit', '-q', '--only', '-m', message, '--', ...paths], { cwd: dir, encoding: 'utf8' });
  return r.status === 0 ? { ok: true, committed: true } : { ok: false, error: String(r.stderr || r.stdout || '').trim().slice(0, 200) };
}

/** Ветки, на которых работает команда: изменения OpenSpec и worktree субагентов-разработчиков. */
const TEAM_BRANCH = /^(change\/|worktree-agent-)/;

/** Worktree репозитория, кроме projectDir: путь, ветка, принадлежит ли команде, число незакоммиченных файлов. */
export function teamWorktrees(projectDir) {
  const out = git(projectDir, ['worktree', 'list', '--porcelain']);
  if (!out) return [];
  const self = fs.realpathSync(projectDir);
  const list = [];
  for (const block of out.split('\n\n')) {
    const listed = /^worktree (.+)$/m.exec(block)?.[1];
    if (!listed || !fs.existsSync(listed)) continue;
    const wt = fs.realpathSync(listed);
    if (wt === self) continue;
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] || '(detached)';
    list.push({ path: wt, branch, team: TEAM_BRANCH.test(branch), dirty: dirtyFiles(wt).length });
  }
  return list;
}

/** Текст tasks.md изменения на ветке change/<имя> или null, если ветки нет. */
export function branchTasks(projectDir, name) { return git(projectDir, ['show', `change/${name}:openspec/changes/${name}/tasks.md`]); }
/** Задачи изменения в невлитой ветке change/<имя> ({done, open}) или null, если ветки нет. */
export function branchProgress(projectDir, name) {
  const tasks = branchTasks(projectDir, name);
  return tasks === null ? null : countTasks(tasks);
}

/**
 * 0.31.7: одобренные изменения, влитые в main, но не заархивированные: прогон оборвался между слиянием и архивацией, и полный
 * набор на main мог не закончиться. Задачи в main закрыты все, невлитой ветки change/<имя> нет.
 */
export function mergedOpen(projectDir, changes, now = new Date()) {
  if (git(projectDir, ['rev-parse', '--verify', '-q', 'HEAD']) === null) return [];
  return changes.filter((c) => c.mcfly.approval === 'approved' && c.tasksDone > 0 && c.tasksOpen === 0 && !isPaused(c, now)
    && (branchSha(projectDir, `refs/heads/change/${c.name}`) === null || git(projectDir, ['merge-base', '--is-ancestor', `refs/heads/change/${c.name}`, 'HEAD']) !== null));
}

/** Дневная работа: ветки shift/<изменение>-…, коммиты сверх change/<изменение> и незакоммиченное в их worktree. */
export function shiftBranches(projectDir) {
  const out = git(projectDir, ['branch', '--list', 'shift/*', '--format=%(refname:short)']);
  if (!out) return [];
  const wts = teamWorktrees(projectDir);
  return out.split('\n').filter(Boolean).map((branch) => {
    const change = /^shift\/(.+)-\d{8}-\d{4}$/.exec(branch)?.[1] || '';
    const ahead = Number((git(projectDir, ['rev-list', '--count', `change/${change}..${branch}`]) || '0').trim());
    const wt = wts.find((w) => w.branch === branch);
    return { branch, change, ahead, dirty: wt ? wt.dirty : 0 };
  });
}
/** Короткий sha ветки или null. */
export function branchSha(projectDir, branch) { return git(projectDir, ['rev-parse', '--short=7', branch])?.trim() || null; }

/**
 * 0.28.9 (F83): не код продукта — openspec/, mcfly/ и образцы плана: design/samples/telegram-chat.html (mcfly samples template),
 * design/samples/<изменение>/NN.html и картинки PNG/JPG (mcfly samples shoot). Прочее в design/samples/ (скрипты и т. п.) — код:
 * иначе через эту папку код попадал бы в main мимо владельца и ревью.
 * 0.28.10 (F85, F87): образец самодостаточен и грузит файлы своей папки — стили (.css), шрифты (.ttf, .otf, .woff, .woff2)
 * и картинки (.gif, .webp, .svg) рядом с NN.html тоже не код. Скрипты (.js) — код, кроме подключённых страницей (sampleScript).
 */
const SAMPLE_FILE = /^design\/samples\/(telegram-chat\.html|[^/]+\/(\d+\.html|[^/]+\.(png|jpe?g|gif|webp|svg|css|ttf|otf|woff2?)))$/i;
export const notProductFile = (f) => /^(openspec|mcfly)\//.test(f) || SAMPLE_FILE.test(f);

/**
 * 0.31.5 (F101): скрипт design/samples/<изменение>/<имя>.js — часть образца, если его подключает страница той же папки
 * (<script src="…">). Остальные скрипты — код: иначе через папку образцов код попадал бы в main мимо владельца и ревью.
 */
export function sampleScript(f, name, pages) {
  const at = `design/samples/${name}/`; if (!f.startsWith(at) || !/^[^/]+\.js$/i.test(f.slice(at.length))) return false;
  return pages.some((html) => [...html.replace(/<!--[\s\S]*?(-->|$)/g, '').matchAll(/<script\b[^>]*?\ssrc\s*=\s*["']?(?:\.\/)?([^"'?#\s>]+)/gi)].some((s) => s[1] === f.slice(at.length)));
}
export const SAMPLE_PAGE = /^design\/samples\/[^/]+\/\d+\.html$/i;
/**
 * Страницы образцов изменения из последнего коммита, по папкам, — не с диска: незакоммиченная правка скрипт не оправдывает.
 * 0.31.6: и в папках с другим именем, на которые ссылается план.
 */
function committedPages(projectDir, name) {
  const places = samplePlaces([git(projectDir, ['show', `HEAD:openspec/changes/${name}/proposal.md`]) || ''], name);
  return new Map([...places.keys()].map((dir) => {
    const list = git(projectDir, ['ls-tree', '--name-only', '-z', 'HEAD', '--', `design/samples/${dir}/`]) || '';
    return [dir, list.split('\0').filter((f) => SAMPLE_PAGE.test(f) && inPlaces(places, f)).map((f) => git(projectDir, ['show', `HEAD:${f}`]) || '')];
  }));
}
/**
 * 0.28.5 (F19): файлы вне openspec/ и mcfly/ в коммитах плана — коммитах, которые трогали openspec/changes/<имя>.
 * Такой код попадает в main с планом, до разработчика и ревью: план ждёт владельца, ревьюер проверяет и эти файлы.
 */
export function planCodeFiles(projectDir, name) {
  // 0.28.9: null — git не ответил; тогда прежняя пометка остаётся (пустой список её снял бы)
  const log = git(projectDir, ['log', '--format=%H', '--', `openspec/changes/${name}`]);
  if (log === null) return null;
  const out = new Set(); const pages = committedPages(projectDir, name);
  for (const sha of log.split('\n').filter(Boolean)) {
    const files = git(projectDir, ['show', '--name-only', '--format=', sha]);
    if (files === null) return null;
    for (const f of files.split('\n').filter(Boolean)) if (!notProductFile(f) && ![...pages].some(([dir, html]) => sampleScript(f, dir, html))) out.add(f);
  }
  return [...out].sort();
}

/**
 * 0.28.8 (F82): файлы продукта (не notProductFile), которые меняли коммиты текущей ветки (по первому родителю, слияния — целиком)
 * с датой в [since, until]. null — git не ответил (не репозиторий и т. п.): тогда о работе прогона судить нельзя.
 */
export function productFilesBetween(projectDir, since, until) {
  const out = git(projectDir, ['log', 'HEAD', '--first-parent', '--diff-merges=first-parent', '--name-only', '--format=',
    `--since=${new Date(since).toISOString()}`, `--until=${new Date(until).toISOString()}`]);
  if (out === null) return null;
  return [...new Set(out.split('\n').filter((f) => f && !notProductFile(f)))].sort();
}
