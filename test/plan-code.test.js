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
