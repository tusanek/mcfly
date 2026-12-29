// 0.31.0 (F95, F99, F100): план, одобренный владельцем, изменился для него — возвращается к нему на одобрение.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { paths } from '../src/state.js';
import { listChanges, setApproval, isAutoApprovable } from '../src/approvals.js';
import { cfg, bareProject, addChange, gitRepo, git } from './helpers.js';

const bin = path.resolve('bin/mcfly');
const PLAN = (words, sample = 'Готово', why = 'Нужно.') => `# План\n\n## Why\n${why}\n\n## Простыми словами\n${words}\n\n## Как это будет выглядеть\n### Ответ\n\`\`\`\n${sample}\n\`\`\`\n`;
const SPEC = (then) => `## ADDED Requirements\n### Requirement: Ответ\nСистема SHALL отвечать.\n\n#### Scenario: Ответ\n- **WHEN** нажата кнопка\n- **THEN** ${then}\n`;
const DIR = 'openspec/changes/demo';
/** Проект с одобренным владельцем планом demo и веткой change/demo. */
function project({ approve = true } = {}) {
  const dir = gitRepo(bareProject()); const p = paths(dir);
  addChange(dir, 'demo', { proposal: PLAN('Кнопка отвечает.') });
  fs.mkdirSync(path.join(dir, DIR, 'specs/bot'), { recursive: true }); fs.writeFileSync(path.join(dir, DIR, 'specs/bot/spec.md'), SPEC('ответ «Готово»'));
  const c = () => listChanges(p.openspecChanges)[0];
  if (approve) setApproval(c(), 'approved', 'telegram');
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'план'); git(dir, 'branch', 'change/demo');
  const cli = (...args) => spawnSync(process.execPath, [bin, 'approval', ...args, '--project', dir], { encoding: 'utf8', env: { ...process.env, MCFLY_PROJECT_DIR: '', MCFLY_RUN_ID: 'r' } });
  const commit = (branch, files) => {
    git(dir, 'checkout', '-q', branch);
    for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
    git(dir, 'add', ...Object.keys(files)); git(dir, 'commit', '-q', '-m', 'правка');
    if (branch !== 'main') git(dir, 'checkout', '-q', 'main');
  };
  return { dir, p, c, cli, commit, read: (f) => fs.readFileSync(path.join(dir, f), 'utf8') };
}

test('0.31.0: план не менялся — check проходит, hold отвечает, что возвращать нечего', () => {
  const { cli, c } = project();
  const r = cli('check', 'demo'); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /одобрено владельцем, план не менялся/);
  assert.equal(cli('hold', 'demo', '--note', 'x').status, 1); assert.equal(c().mcfly.approval, 'approved');
});
test('0.31.0: в ветке изменилось требование — check возвращает план владельцу и переносит его текст в main', () => {
  const { cli, c, commit, read } = project();
  commit('change/demo', { [`${DIR}/specs/bot/spec.md`]: SPEC('ответ «Готово» и звук') });
  const r = cli('check', 'demo');
  assert.equal(r.status, 1); assert.match(r.stderr, /изменился после одобрения владельца/); assert.match(r.stderr, /закоммить/i);
  assert.equal(c().mcfly.approval, 'pending'); assert.equal(c().mcfly.held, true); assert.equal(isAutoApprovable(c(), cfg), false, 'молчанием не одобряется');
  assert.match(c().mcfly.note, /как приложение себя ведёт/);
  assert.match(read(`${DIR}/specs/bot/spec.md`), /и звук/);
});
test('0.31.0: новый образец в ветке — hold с пояснением показывает владельцу новый план вместе с картинкой', () => {
  const { cli, c, commit, dir } = project();
  commit('change/demo', { [`${DIR}/proposal.md`]: PLAN('Кнопка отвечает.', 'Готово\n[Отменить]'), 'design/samples/demo/02.html': '<p>02</p>' });
  const r = cli('hold', 'demo', '--note', 'Добавлена кнопка «Отменить»'); assert.equal(r.status, 0, r.stderr);
  assert.match(c().mcfly.note, /Добавлена кнопка «Отменить»/); assert.match(c().proposal, /\[Отменить\]/);
  assert.equal(fs.readFileSync(path.join(dir, 'design/samples/demo/02.html'), 'utf8'), '<p>02</p>');
});
test('0.31.0: владелец одобрил изменённый план — check проходит, ветка не мешает', () => {
  const { cli, c, commit, dir } = project();
  commit('change/demo', { [`${DIR}/proposal.md`]: PLAN('Кнопка отвечает и звенит.') });
  assert.equal(cli('check', 'demo').status, 1);
  setApproval(c(), 'approved', 'telegram'); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'одобрено');
  const r = cli('check', 'demo'); assert.equal(r.status, 0, r.stderr);
});
test('0.31.0: план изменили прямо в main — request возвращает его владельцу', () => {
  const { cli, c, commit } = project();
  commit('main', { [`${DIR}/proposal.md`]: PLAN('Кнопка отвечает дважды.') });
  const r = cli('request', 'demo'); assert.equal(r.status, 0, r.stderr);
  assert.equal(c().mcfly.approval, 'pending'); assert.equal(c().mcfly.held, true);
});
test('0.31.0: техническая правка плана владельца не беспокоит', () => {
  const { cli, commit } = project();
  commit('change/demo', { [`${DIR}/proposal.md`]: PLAN('Кнопка отвечает.', 'Готово', 'Нужно, и вот почему.'), [`${DIR}/design.md`]: 'как устроено', [`${DIR}/tasks.md`]: '- [x] первая\n- [x] нулевая\n- [ ] третья\n' });
  const r = cli('check', 'demo'); assert.equal(r.status, 0, r.stderr);
});
test('0.31.0: в main незакоммиченная правка плана — возврат её не затирает', () => {
  const { cli, commit, dir, read } = project();
  commit('change/demo', { [`${DIR}/proposal.md`]: PLAN('Из ветки.') });
  fs.writeFileSync(path.join(dir, DIR, 'proposal.md'), PLAN('Правка владельца.'));
  const r = cli('check', 'demo'); assert.equal(r.status, 1); assert.match(r.stderr, /незакоммиченн/);
  assert.match(read(`${DIR}/proposal.md`), /Правка владельца/);
});
test('0.31.0: план одобрен до 0.31.0 — отпечатка нет, check проходит и говорит об этом', () => {
  const { cli, dir } = project({ approve: false });
  fs.writeFileSync(path.join(dir, DIR, '.openspec.yaml'), 'schema: spec-driven\nmcfly:\n  approval: approved\n  by: telegram\n');
  const r = cli('check', 'demo'); assert.equal(r.status, 0); assert.match(r.stdout, /менялся ли план, неизвестно/);
});
const S = 'design/samples/demo';
/** Проект, где одобрен план с образцом design/samples/demo/01.html и картинкой. */
function sampled() {
  const x = project({ approve: false });
  x.commit('main', { [`${S}/01.html`]: '<p>да</p>', [`${S}/01-light.png`]: 'png1', [`${S}/photo.png`]: 'фото' });
  setApproval(x.c(), 'approved', 'telegram');
  git(x.dir, 'add', '.'); git(x.dir, 'commit', '-q', '-m', 'одобрено'); git(x.dir, 'branch', '-f', 'change/demo');
  return x;
}
test('0.31.0: образец подменили без правки proposal.md — план возвращается владельцу', () => {
  for (const files of [{ [`${S}/01.html`]: '<p>другое</p>' }, { [`${S}/photo.png`]: 'другое фото' }]) {
    const { cli, commit, c } = sampled(); commit('change/demo', files);
    assert.equal(cli('check', 'demo').status, 1); assert.match(c().mcfly.note, /образцы/);
  }
});
test('0.31.0: образец, который был при одобрении, удалён — план возвращается', () => {
  const { cli, dir } = sampled();
  git(dir, 'rm', '-q', `${S}/01.html`); git(dir, 'commit', '-q', '-m', 'удалён');
  assert.equal(cli('check', 'demo').status, 1);
});
test('0.31.0: пересняли картинку того же образца или добавили новую — владельца не беспокоим', () => {
  const { cli, commit } = sampled(); commit('change/demo', { [`${S}/01-light.png`]: 'png2', [`${S}/02-light.png`]: 'png' });
  const r = cli('check', 'demo'); assert.equal(r.status, 0, r.stderr);
});
test('0.31.0: ссылка вместо файла плана в ветке — check отказывает, в main ничего не пишет', () => {
  const { cli, dir, c } = project();
  git(dir, 'checkout', '-q', 'change/demo'); fs.rmSync(path.join(dir, DIR, 'proposal.md')); fs.symlinkSync('/etc/hosts', path.join(dir, DIR, 'proposal.md'));
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'ссылка'); git(dir, 'checkout', '-q', 'main');
  const r = cli('check', 'demo'); assert.equal(r.status, 1); assert.match(r.stderr, /ссылка/); assert.equal(c().mcfly.approval, 'approved');
});
test('0.31.0: ветка без общей истории с main — сверить нельзя, check отказывает', () => {
  const { cli, dir } = project();
  git(dir, 'branch', '-D', 'change/demo'); const id = git(dir, 'commit-tree', '-m', 'x', 'HEAD^{tree}'); const sha = String(id?.stdout ?? id).trim();
  git(dir, 'branch', 'change/demo', sha);
  const r = cli('check', 'demo'); assert.equal(r.status, 1); assert.match(r.stderr, /сверить/);
});
test('0.31.0: каталог образцов в main — ссылка наружу: возврат туда не пишет', () => {
  const { cli, dir, commit, c } = project(); const out = fs.mkdtempSync(path.join(path.dirname(dir), 'out-'));
  commit('change/demo', { [`${DIR}/proposal.md`]: PLAN('Иначе.'), [`${S}/02.html`]: '<p>02</p>' });
  fs.mkdirSync(path.join(dir, 'design/samples'), { recursive: true }); fs.symlinkSync(out, path.join(dir, S));
  const r = cli('check', 'demo'); assert.equal(r.status, 1); assert.match(r.stderr, /ссылк/); assert.deepEqual(fs.readdirSync(out), []); assert.equal(c().mcfly.approval, 'approved');
});
test('0.31.0: стиль образца или чужая картинка вместо снимка страницы — план возвращается', () => {
  const css = sampled(); css.commit('main', { [`${S}/look.css`]: 'a' }); setApproval(css.c(), 'approved', 'telegram');
  git(css.dir, 'add', '.'); git(css.dir, 'commit', '-q', '-m', 'ещё раз'); git(css.dir, 'branch', '-f', 'change/demo');
  css.commit('change/demo', { [`${S}/look.css`]: 'b' }); assert.equal(css.cli('check', 'demo').status, 1);
  const pic = sampled(); pic.commit('change/demo', { [`${DIR}/proposal.md`]: PLAN('Кнопка отвечает.').replace(/```\n$/, `\`\`\`\nКартинка: ${S}/other.png\n`), [`${S}/other.png`]: 'другое' });
  assert.equal(pic.cli('check', 'demo').status, 1); assert.match(pic.c().mcfly.note, /образцы/);
});
test('0.31.0: страница, которая не образец (не NN.html), сверке не мешает ни до, ни после', () => {
  const x = sampled(); x.commit('main', { [`${S}/note.html`]: 'a' }); setApproval(x.c(), 'approved', 'telegram');
  assert.equal(x.c().mcfly.owner_plan.files[`${S}/note.html`], undefined);
});
test('0.31.5: скрипт образца изменили в ветке — план возвращается; неподключённый скрипт в main не переносится', () => {
  const x = sampled(); x.commit('main', { [`${S}/01.html`]: '<script src="chart.js"></script>', [`${S}/chart.js`]: '1' }); setApproval(x.c(), 'approved', 'telegram');
  git(x.dir, 'add', '.'); git(x.dir, 'commit', '-q', '-m', 'ещё раз'); git(x.dir, 'branch', '-f', 'change/demo');
  x.commit('change/demo', { [`${S}/chart.js`]: '2', [`${S}/stray.js`]: 'x' });
  assert.equal(x.cli('check', 'demo').status, 1); assert.equal(x.read(`${S}/chart.js`), '2'); assert.equal(fs.existsSync(path.join(x.dir, S, 'stray.js')), false);
});
const F = 'design/samples/i7';
/** Проект, где план одобрен с образцом из папки, названной не по изменению. */
function numbered(files = {}) {
  const x = project({ approve: false });
  x.commit('main', { [`${DIR}/proposal.md`]: PLAN('Кнопка отвечает.').replace(/```\n$/, `\`\`\`\nКартинка: ${F}/01-light.png\n`), [`${F}/01.html`]: '<p>да</p>', [`${F}/01-light.png`]: 'png1', [`${F}/look.css`]: 'a', [`${F}/09.html`]: 'чужой', ...files });
  setApproval(x.c(), 'approved', 'telegram');
  git(x.dir, 'add', '.'); git(x.dir, 'commit', '-q', '-m', 'одобрено'); git(x.dir, 'branch', '-f', 'change/demo');
  return x;
}
test('0.31.6: образец лежит в папке с другим именем — подмена страницы или стиля возвращает план и переносится в main', () => {
  for (const f of [`${F}/01.html`, `${F}/look.css`]) {
    const { cli, commit, c, read } = numbered(); commit('change/demo', { [f]: 'другое' });
    assert.equal(cli('check', 'demo').status, 1, f); assert.match(c().mcfly.note, /образцы/); assert.equal(read(f), 'другое');
  }
});
test('0.31.6: образец из папки с другим именем подменили прямо в main или удалили — план возвращается', () => {
  const a = numbered(); a.commit('main', { [`${F}/01.html`]: 'другое' }); assert.equal(a.cli('check', 'demo').status, 1);
  const b = numbered(); git(b.dir, 'rm', '-q', `${F}/01.html`); git(b.dir, 'commit', '-q', '-m', 'удалён'); assert.equal(b.cli('check', 'demo').status, 1);
});
test('0.31.6: чужая страница той же папки и пересъёмка картинки план не возвращают', () => {
  const { cli, commit } = numbered(); commit('change/demo', { [`${F}/09.html`]: 'правка', [`${F}/01-light.png`]: 'png2' });
  const r = cli('check', 'demo'); assert.equal(r.status, 0, r.stderr);
});
test('0.31.6: картинка плана добавлена в ветке из новой папки — в main переносится и она', () => {
  const { cli, commit, read, dir } = numbered();
  commit('change/demo', { [`${DIR}/proposal.md`]: PLAN('Кнопка отвечает.').replace(/```\n$/, '```\nКартинка: design/samples/i8/01-light.png\n'), 'design/samples/i8/01-light.png': 'новая', 'design/samples/i9/01-light.png': 'лишняя' });
  assert.equal(cli('check', 'demo').status, 1); assert.equal(read('design/samples/i8/01-light.png'), 'новая');
  assert.equal(fs.existsSync(path.join(dir, 'design/samples/i9')), false);
});
test('0.31.6: путь картинки с «..» за пределы папки образцов не выводит', () => {
  const { c, dir } = numbered();
  fs.writeFileSync(path.join(dir, DIR, 'proposal.md'), PLAN('x').replace(/```\n$/, '```\nКартинка: design/samples/../../src/01-light.png\n'));
  setApproval(c(), 'approved', 'telegram'); assert.deepEqual(c().mcfly.owner_plan.files, {});
});
