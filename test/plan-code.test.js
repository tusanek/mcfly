// 0.28.5 (F19): код вне openspec в коммите плана — план ждёт владельца, ревьюер проверяет и этот код
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { paths } from '../src/state.js';
import { parseConfig } from '../src/config.js';
import { listChanges, isAutoApprovable } from '../src/approvals.js';
import { loadIdeas, saveIdeas, addIdea, transitionIdea } from '../src/ideas.js';
import { planCodeFiles } from '../src/git.js';
import { buildContext } from '../src/context.js';
import { summaryData } from '../src/summary.js';
import { bareProject, addChange, gitRepo, git } from './helpers.js';

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'mcfly');
const cli = (args, dir) => spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, MCFLY_PROJECT_DIR: '', MCFLY_RUN_ID: '20261213-1200' } });
const QUIET = '# Proposal\n\n## Простыми словами\nЧиним внутреннее.\n\n## Как это будет выглядеть\nСнаружи ничего не меняется\n';
const CONFIG = 'project: demo\nlimits:\n  followups_per_run: 2\nideas:\n  fast_sizes: [S, M]\n  fast_edits: true\n';

function project() {
  const dir = bareProject(); const p = paths(dir); fs.writeFileSync(p.config, CONFIG);
  gitRepo(dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'проект');
  const data = loadIdeas(p); const it = addIdea(data, { title: 'Пункт', benefit: 'польза', source: 'team', size: 'S' }); transitionIdea(data, it.id, 'taken', { actor: 'session' }); saveIdeas(p, data);
  return { dir, p };
}
const commitPlan = (dir, name, code) => {
  addChange(dir, name, { proposal: QUIET });
  if (code) { fs.mkdirSync(path.join(dir, 'src'), { recursive: true }); fs.writeFileSync(path.join(dir, 'src', 'RuleTest.java'), 'class RuleTest {}'); }
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', `план ${name}`);
};

test('planCodeFiles: файлы вне openspec и mcfly из коммитов плана', () => {
  const { dir } = project();
  commitPlan(dir, 'clean', false); commitPlan(dir, 'with-code', true);
  assert.deepEqual(planCodeFiles(dir, 'clean'), []);
  assert.deepEqual(planCodeFiles(dir, 'with-code'), ['src/RuleTest.java']);
});

test('approval request: план по пункту S с кодом в коммите плана — не быстрым путём, ждёт владельца, видно в сводке и контексте', () => {
  const { dir, p } = project(); commitPlan(dir, 'with-code', true);
  const r = cli(['approval', 'request', 'with-code', '--idea', 'I1'], dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Одобрение запрошено: with-code\..*В коммите плана правка кода \(src\/RuleTest\.java\) — она уже в main/);
  const c = listChanges(p.openspecChanges).find((x) => x.name === 'with-code');
  assert.equal(c.mcfly.approval, 'pending'); assert.deepEqual(c.mcfly.plan_code, ['src/RuleTest.java']);
  const conf = parseConfig(fs.readFileSync(p.config, 'utf8'));
  assert.ok(summaryData(p, conf).need.some((x) => /в коммите плана уже правка кода в main: src\/RuleTest\.java/.test(x)));
  c.mcfly.approval = 'approved';
  fs.writeFileSync(path.join(c.dir, '.openspec.yaml'), fs.readFileSync(path.join(c.dir, '.openspec.yaml'), 'utf8').replace('approval: pending', 'approval: approved'));
  assert.match(buildContext(p, conf), /- with-code \(приоритет \d+\): .* — код в коммите плана уже в main \(src\/RuleTest\.java\): передай ревьюеру/);
});

test('approval request --followup с кодом в коммите плана — не одобряется сразу и не молчанием, ждёт владельца', () => {
  const { dir, p } = project();
  const parent = addChange(dir, 'parent'); const to = path.join(dir, 'openspec', 'changes', 'archive', '2026-12-12-parent');
  fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(parent, to);
  commitPlan(dir, 'tail', true);
  const r = cli(['approval', 'request', 'tail', '--followup', 'parent'], dir);
  assert.equal(r.status, 0, r.stderr); assert.doesNotMatch(r.stdout, /Одобрено сразу/); assert.match(r.stdout, /доделка к parent\)\. В коммите плана правка кода/);
  const c = listChanges(p.openspecChanges).find((x) => x.name === 'tail');
  assert.equal(c.mcfly.approval, 'pending');
  assert.equal(isAutoApprovable(c, parseConfig(fs.readFileSync(p.config, 'utf8'))), false);
});

// 0.28.9 (F83): образцы плана в design/samples — не код; прежняя пометка снимается повторным запросом
test('planCodeFiles: картинки и страницы образцов design/samples — не код плана', () => {
  const { dir } = project();
  addChange(dir, 'with-samples', { proposal: QUIET });
  const at = path.join(dir, 'design', 'samples', 'with-samples'); fs.mkdirSync(at, { recursive: true });
  for (const f of ['01.html', '01-light.png', '01-dark.png']) fs.writeFileSync(path.join(at, f), 'x');
  fs.writeFileSync(path.join(dir, 'design', 'samples', 'telegram-chat.html'), 'x');
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'план with-samples');
  assert.deepEqual(planCodeFiles(dir, 'with-samples'), []);
  // прочее в design/samples — код: иначе через папку образцов код уходил бы в main мимо владельца
  fs.writeFileSync(path.join(at, 'helper.js'), 'x'); fs.writeFileSync(path.join(at, '01.md'), 'x');
  fs.appendFileSync(path.join(dir, 'openspec', 'changes', 'with-samples', 'tasks.md'), '- [ ] ещё\n');
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'ещё план with-samples');
  assert.deepEqual(planCodeFiles(dir, 'with-samples'), ['design/samples/with-samples/01.md', 'design/samples/with-samples/helper.js']);
});

// 0.28.10 (F85, F87): стили, шрифты и картинки рядом с образцом — не код; скрипты — код
test('0.31.5 (F101): скрипт, который подключает страница образца, — не код; без страницы — код', () => {
  const { dir } = project(); addChange(dir, 'chart', { proposal: QUIET });
  const at = path.join(dir, 'design', 'samples', 'chart'); fs.mkdirSync(path.join(at, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(at, '01.html'), '<script src="chart.js"></script><script defer src=\'./data.js?v=2\'></script><script src="../../../src/app.js"></script>\n<!-- <script src="other.js"></script> -->');
  for (const f of ['chart.js', 'data.js', 'other.js', 'lib/chart.js']) fs.writeFileSync(path.join(at, f), 'x');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true }); fs.writeFileSync(path.join(dir, 'src', 'app.js'), 'x');
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'план chart');
  assert.deepEqual(planCodeFiles(dir, 'chart'), ['design/samples/chart/lib/chart.js', 'design/samples/chart/other.js', 'src/app.js']);
});

test('0.31.5 (F101): страница читается из коммита, а не с диска; скрипт чужого изменения — код', () => {
  const { dir } = project(); addChange(dir, 'chart', { proposal: QUIET });
  const put = (n, f, text) => { const at = path.join(dir, 'design', 'samples', n); fs.mkdirSync(at, { recursive: true }); fs.writeFileSync(path.join(at, f), text); };
  put('chart', '01.html', '<p>без скрипта</p>'); put('chart', 'a.js', 'x'); put('alien', '01.html', '<script src="b.js"></script>'); put('alien', 'b.js', 'x');
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'план chart'); put('chart', '01.html', '<script src="a.js"></script>');
  assert.deepEqual(planCodeFiles(dir, 'chart'), ['design/samples/alien/b.js', 'design/samples/chart/a.js']);
});

test('planCodeFiles: шрифты, стили и картинки образца design/samples — не код плана, скрипт — код', () => {
  const { dir } = project();
  addChange(dir, 'with-assets', { proposal: QUIET });
  const at = path.join(dir, 'design', 'samples', 'with-assets'); fs.mkdirSync(at, { recursive: true });
  for (const f of ['01.html', '01-light.png', 'today.css', 'manrope.ttf', 'oswald.TTF', 'inter.otf', 'inter.woff', 'inter.woff2', 'icon.svg', 'bg.webp', 'spin.gif', 'common.js']) fs.writeFileSync(path.join(at, f), 'x');
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'план with-assets');
  assert.deepEqual(planCodeFiles(dir, 'with-assets'), ['design/samples/with-assets/common.js']);
});

test('approval request: прежняя пометка plan_code без кода в коммитах плана снимается', () => {
  const { dir, p } = project();
  addChange(dir, 'stale', { proposal: QUIET, meta: { schema: 'spec-driven', mcfly: { plan_code: ['design/samples/stale/01-light.png'] } } });
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'план stale');
  const r = cli(['approval', 'request', 'stale', '--idea', 'I1'], dir);
  assert.equal(r.status, 0, r.stderr); assert.doesNotMatch(r.stdout, /правка кода/);
  assert.equal(listChanges(p.openspecChanges).find((x) => x.name === 'stale').mcfly.plan_code, undefined);
});

test('git не ответил — planCodeFiles null, прежняя пометка plan_code при запросе остаётся', () => {
  const dir = bareProject(); const p = paths(dir); fs.writeFileSync(p.config, CONFIG); // не git-репозиторий
  addChange(dir, 'kept', { proposal: QUIET, meta: { schema: 'spec-driven', mcfly: { plan_code: ['src/Real.java'] } } });
  assert.equal(planCodeFiles(dir, 'kept'), null);
  const r = cli(['approval', 'request', 'kept'], dir);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /В коммите плана правка кода \(src\/Real\.java\)/);
  assert.deepEqual(listChanges(p.openspecChanges).find((x) => x.name === 'kept').mcfly.plan_code, ['src/Real.java']);
});
test('0.31.6: скрипт страницы образца из папки с другим именем — не код, если план на эту страницу ссылается', () => {
  const { dir } = project(); const at = path.join(dir, 'design/samples/i7'); fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, '01.html'), '<script src="a.js"></script>'); fs.writeFileSync(path.join(at, '02.html'), '<script src="b.js"></script>');
  for (const f of ['a.js', 'b.js']) fs.writeFileSync(path.join(at, f), '1');
  addChange(dir, 'demo', { proposal: '# P\n\n## Как это будет выглядеть\n### Экран\nКартинка: design/samples/i7/01-light.png\n' });
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'план');
  assert.deepEqual(planCodeFiles(dir, 'demo'), ['design/samples/i7/b.js']);
});
