import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { bareProject, gitRepo, git, addChange, changeBranch } from './helpers.js';
import { paths } from '../src/state.js';
import { loadConfig } from '../src/config.js';
import { buildContext } from '../src/context.js';
import { commitRunState } from '../src/runner.js';

const BIN = path.resolve('bin/mcfly');
const cli = (dir, ...args) => spawnSync(process.execPath, [BIN, ...args, '--project', dir], { encoding: 'utf8', env: { ...process.env, MCFLY_RUN_ID: '20261225-0203' } });
/** Проект с одобренным изменением demo и готовой веткой change/demo. */
function project() {
  const dir = gitRepo(bareProject());
  addChange(dir, 'demo', { meta: { schema: 'spec-driven', mcfly: { approval: 'approved' } } });
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'план');
  changeBranch(dir, 'demo', '- [x] первая\n- [x] нулевая\n');
  const p = paths(dir);
  return { dir, p, tip: git(dir, 'rev-parse', 'change/demo'), line: () => buildContext(p, loadConfig(p.config)).split('\n').find((l) => l.startsWith('- demo (')) };
}
const add = (dir, role, verdict, commit, ...more) => cli(dir, 'verdict', 'add', '--change', 'demo', '--role', role, '--verdict', verdict, '--commit', commit, ...more);

test('0.30.2 (F103): вердикты на последнем коммите ветки видит следующий прогон', () => {
  const { dir, tip, line } = project();
  assert.doesNotMatch(line(), /вердикт/i);
  assert.equal(add(dir, 'tester', 'ok', tip).status, 0); assert.equal(add(dir, 'reviewer', 'ok', tip.slice(0, 9)).status, 0);
  assert.match(line(), new RegExp(`вердикты на последнем коммите ${tip.slice(0, 7)}: тестировщик — принято, ревьюер — одобрено`));
  assert.match(line(), /повторно не проверяй/);
});
test('0.30.2 (F103): новый коммит в ветке — прежние вердикты не действуют', () => {
  const { dir, tip, line } = project();
  add(dir, 'tester', 'ok', tip);
  git(dir, 'checkout', '-q', 'change/demo'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'правка'); git(dir, 'checkout', '-q', 'main');
  assert.doesNotMatch(line(), /принято|повторно не проверяй/);
});
test('0.30.2 (F103): последний вердикт роли главный, у возврата видна причина', () => {
  const { dir, tip, line } = project();
  add(dir, 'reviewer', 'ok', tip); add(dir, 'reviewer', 'return', tip, '--note', 'нет проверки пустого списка');
  assert.match(line(), /ревьюер — возврат \(нет проверки пустого списка\)/); assert.doesNotMatch(line(), /одобрено/);
});
test('0.30.2 (F103): вердикт с чужим коммитом, ролью или без ветки не записывается', () => {
  const { dir, p, tip } = project();
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'только в main'); const alien = git(dir, 'rev-parse', 'HEAD');
  for (const [args, re] of [[['tester', 'ok', alien], /нет в ветке change\/demo/], [['tester', 'ok', 'deadbeef'], /нет в ветке/], [['lead', 'ok', tip], /--role/], [['tester', 'maybe', tip], /--verdict/]]) {
    const r = add(dir, ...args); assert.equal(r.status, 1, args.join(' ')); assert.match(r.stderr, re);
  }
  assert.equal(add(dir, 'tester', 'ok', '--all').status, 1, 'ключ git вместо коммита');
  assert.match(cli(dir, 'verdict', 'add', '--change', 'net', '--role', 'tester', '--verdict', 'ok', '--commit', tip).stderr, /нет ветки change\/net/);
  assert.equal(fs.existsSync(p.verdicts), false);
});
test('0.30.2 (F103): запись коммитит runner, даже если прогон оборвался', () => {
  const { dir, tip } = project();
  add(dir, 'user', 'ok', tip);
  assert.equal(commitRunState(dir, 'r1', () => {}), true);
  assert.match(git(dir, 'show', 'HEAD:mcfly/verdicts.jsonl'), /"run_id":"20261225-0203".*"role":"user"/);
});
test('0.30.2 (F103): роли и лид знают команду, разрешение — в шаблоне', () => {
  for (const role of ['tester', 'reviewer', 'user']) assert.match(fs.readFileSync(`agents/${role}.md`, 'utf8'), new RegExp(`mcfly verdict add --change <имя> --role ${role} --verdict ok\\|return --commit`));
  assert.match(fs.readFileSync('prompts/run.md', 'utf8'), /вердикты на последнем коммите/);
  assert.ok(JSON.parse(fs.readFileSync('templates/settings.json', 'utf8')).permissions.allow.includes('Bash(mcfly verdict add *)'));
});
