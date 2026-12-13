// 0.25.0 (F66): разросшиеся требования — замер, предупреждение в approval request, строка в контексте, правила записи.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { paths } from '../src/state.js';
import { requirementsOf, oversizeSpecs, oversizeInChange } from '../src/specs.js';
import { listChanges } from '../src/approvals.js';
import { buildContext } from '../src/context.js';
import { parseConfig } from '../src/config.js';
import { MCFLY_ROOT } from '../src/prompt.js';
import { bareProject, addChange, cfg } from './helpers.js';

const req = (name, n) => `### Requirement: ${name}\nБот SHALL ${'понимать форму фразы. '.repeat(n)}\n\n#### Scenario: пример\n- WHEN x\n- THEN y\n`;
const writeSpec = (dir, area, body) => { const d = path.join(dir, 'openspec', 'specs', area); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'spec.md'), `# ${area}\n\n## Purpose\nx\n\n## Requirements\n${body}`); };
const small = { ...cfg, specs: { requirement_max: 1000, file_max_kb: 2 } };
const cli = (args, dir) => spawnSync(process.execPath, [path.join(MCFLY_ROOT, 'bin', 'mcfly'), ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, MCFLY_PROJECT_DIR: '', MCFLY_RUN_ID: '' } });

test('requirementsOf: требование — от заголовка до следующего требования или раздела', () => {
  const r = requirementsOf(`## ADDED Requirements\n${req('Короткое', 2)}${req('Длинное', 100)}## REMOVED Requirements\n### Requirement: Старое\nx\n`);
  assert.deepEqual(r.map((x) => x.name), ['Короткое', 'Длинное', 'Старое']);
  assert.ok(r[1].chars > 2000 && r[0].chars < 200);
});

test('oversizeSpecs: требования длиннее предела и файлы больше предела, от большего к меньшему; 0 — не проверять', () => {
  const dir = bareProject();
  writeSpec(dir, 'measures', req('Прошедший день', 120) + req('Вес', 2));
  writeSpec(dir, 'tasks', req('Дата', 60));
  const r = oversizeSpecs(dir, small);
  assert.deepEqual(r.reqs.map((x) => [x.area, x.name]), [['measures', 'Прошедший день'], ['tasks', 'Дата']]);
  assert.deepEqual(r.files.map((x) => x.area), ['measures']);
  assert.deepEqual(oversizeSpecs(dir, { ...cfg, specs: { requirement_max: 0, file_max_kb: 0 } }), { reqs: [], files: [] });
});

test('approval request: план удлиняет разросшееся требование — предупреждение, план принят; REMOVED не считается', () => {
  const dir = bareProject();
  fs.writeFileSync(path.join(dir, 'mcfly', 'config.yaml'), 'project: demo\nspecs:\n  requirement_max: 1000\n  file_max_kb: 2\n');
  writeSpec(dir, 'measures', req('Прошедший день', 120));
  const cdir = addChange(dir, 'one-more-form', { proposal: '## Простыми словами\nЕщё одна форма.\n' });
  fs.mkdirSync(path.join(cdir, 'specs', 'measures'), { recursive: true });
  fs.writeFileSync(path.join(cdir, 'specs', 'measures', 'spec.md'), `## MODIFIED Requirements\n${req('Прошедший день', 130)}\n## REMOVED Requirements\n${req('Старое длинное', 200)}`);
  const c = listChanges(paths(dir).openspecChanges).find((x) => x.name === 'one-more-form');
  assert.deepEqual(oversizeInChange(c, dir, small).reqs.map((x) => x.name), ['Прошедший день']);
  const r = cli(['approval', 'request', 'one-more-form'], dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /⚠ Требование «Прошедший день» \(measures\) после плана — \d+ знаков, предел 1000\. Не дописывайте ещё один случай/);
  assert.match(r.stdout, /⚠ Файл требований measures уже \d+ КБ, предел 2/);
  assert.doesNotMatch(r.stdout, /Старое длинное/);
});

test('контекст прогона: «Разросшиеся требования» — пять самых длинных и остаток; без разросшихся строки нет', () => {
  const dir = bareProject(); const p = paths(dir);
  assert.doesNotMatch(buildContext(p, small), /Разросшиеся требования/);
  writeSpec(dir, 'measures', ['А', 'Б', 'В', 'Г', 'Д', 'Е'].map((n, i) => req(n, 60 + i * 10)).join(''));
  const line = buildContext(p, small).split('\n').find((l) => l.startsWith('Разросшиеся требования'));
  assert.match(line, /^Разросшиеся требования \(предел 1000 знаков, файл 2 КБ\): measures \/ «Е» — \d+ знаков;/);
  assert.match(line, /; ещё 1; файлы measures \d+ КБ\. Не дописывай в них новые случаи/);
});

test('настройки specs: по умолчанию 6000 знаков и 100 КБ; не число — ошибка', () => {
  assert.equal(parseConfig('project: demo\n').specs.requirement_max, 6000); assert.equal(parseConfig('project: demo\n').specs.file_max_kb, 100);
  assert.throws(() => parseConfig('project: demo\nspecs:\n  requirement_max: много\n'), /specs\.requirement_max/);
});

test('правила: требование — общее правило, перечни — в таблицу тестов; варианты одного правила — один пункт пересмотра', () => {
  const read = (f) => fs.readFileSync(path.join(MCFLY_ROOT, f), 'utf8');
  assert.match(read('skills/mcfly-openspec/SKILL.md'), /Требование — короткое общее правило \(0\.25\.0\)[\s\S]*таблице примеров в тестах/);
  assert.match(read('agents/planner.md'), /Требование из «Разросшиеся требования» контекста не удлиняй/);
  assert.match(read('skills/mcfly-process/SKILL.md'), /Варианты одного правила \(0\.25\.0\)[\s\S]*«Пересмотреть правило <какое> целиком»/);
  assert.match(read('agents/analyst.md'), /не новый пункт S, а один пункт «Пересмотреть правило целиком»/);
});

// --- 0.26.0: сжатие требования ---
import { condenseCheck } from '../src/specs.js';
import { loadIdeas, saveIdeas, addIdea, transitionIdea } from '../src/ideas.js';
import { expireApprovals, isAutoApprovable } from '../src/approvals.js';
import { summaryData } from '../src/summary.js';

const condenseProject = () => {
  const dir = bareProject();
  fs.writeFileSync(path.join(dir, 'mcfly', 'config.yaml'), 'project: demo\nspecs:\n  requirement_max: 1000\n  file_max_kb: 0\n');
  writeSpec(dir, 'measures', req('Прошедший день', 120) + req('Вес', 2));
  return dir;
};
const CASES = '\n## Куда ушли случаи\n- «пример» → сценарий «пример» нового правила\n';
const condenseChange = (dir, name, delta, cases = CASES) => {
  const cdir = addChange(dir, name, { proposal: `## Простыми словами\nСжать правило.\n\n## Как это будет выглядеть\nСнаружи ничего не меняется.\n${cases}` });
  fs.mkdirSync(path.join(cdir, 'specs', 'measures'), { recursive: true });
  fs.writeFileSync(path.join(cdir, 'specs', 'measures', 'spec.md'), delta);
  return listChanges(paths(dir).openspecChanges).find((x) => x.name === name);
};
const GOOD = `## REMOVED Requirements\n### Requirement: Прошедший день\n**Reason**: разрослось\n**Migration**: «День во фразе», таблица в тестах\n\n## ADDED Requirements\n${req('День во фразе', 3)}`;

test('condenseCheck: старое убрано (REMOVED), новое короче; иначе понятный отказ', () => {
  const dir = condenseProject();
  const ok = condenseCheck(condenseChange(dir, 'ok', GOOD), dir, small, 'measures/Прошедший день');
  assert.equal(ok.error, undefined); assert.ok(ok.after < ok.before); assert.deepEqual(ok.warnings, []);
  assert.match(condenseCheck(condenseChange(dir, 'mod', `## MODIFIED Requirements\n${req('Прошедший день', 3)}`), dir, small, 'measures/Прошедший день').error, /дельта не убирает «Прошедший день»/);
  assert.match(condenseCheck(condenseChange(dir, 'long', GOOD.replace(req('День во фразе', 3), req('День во фразе', 200))), dir, small, 'measures/Прошедший день').error, /новое не короче старого/);
  assert.match(condenseCheck(condenseChange(dir, 'x', GOOD), dir, small, 'measures/Нет такого').error, /нет требования «Нет такого»/);
  assert.match(condenseCheck(condenseChange(dir, 'y', GOOD), dir, small, 'без-области').error, /--condense "<область>\/<имя требования>"/);
});

test('condenseCheck (0.28.3, F17): без перечня «Куда ушли случаи» или с пропущенным прежним сценарием — отказ', () => {
  const dir = condenseProject();
  writeSpec(dir, 'measures', req('Прошедший день', 120).replace('#### Scenario: пример', '#### Scenario: вчера\n- WHEN a\n- THEN b\n\n#### Scenario: позавчера') + req('Вес', 2));
  assert.match(condenseCheck(condenseChange(dir, 'none', GOOD, ''), dir, small, 'measures/Прошедший день').error, /нет раздела «## Куда ушли случаи»: по строке на каждый прежний сценарий \(2\)/);
  assert.match(condenseCheck(condenseChange(dir, 'part', GOOD, '\n## Куда ушли случаи\n- «вчера» → строка таблицы test/day.test.js\n'), dir, small, 'measures/Прошедший день').error, /не названы прежние сценарии \(1 из 2\): «позавчера»/);
  const all = condenseCheck(condenseChange(dir, 'all', GOOD, '\n## Куда ушли случаи\n- «вчера» → строка таблицы\n- «позавчера» → сценарий нового правила\n'), dir, small, 'measures/Прошедший день');
  assert.equal(all.error, undefined);
});

// 0.26.1 (F67): прежнее имя сохраняется — RENAMED во временное, REMOVED временное, ADDED под прежним; смена имени при ссылках — предупреждение
const KEEP = `## RENAMED Requirements\n- FROM: \`### Requirement: Прошедший день\`\n- TO: \`### Requirement: Прошедший день (до сжатия)\`\n\n## REMOVED Requirements\n### Requirement: Прошедший день (до сжатия)\n**Reason**: разрослось\n**Migration**: правило — «Прошедший день», таблица в тестах\n\n## ADDED Requirements\n${req('Прошедший день', 3)}`;

test('condenseCheck: прежнее имя через RENAMED принимается; новое имя при ссылках на старое — предупреждение', () => {
  const dir = condenseProject();
  writeSpec(dir, 'measures', req('Прошедший день', 120) + '### Requirement: Вес\nДень — как в требовании «Прошедший день».\n\n#### Scenario: s\n- **WHEN** a\n- **THEN** b\n\n');
  writeSpec(dir, 'today', '### Requirement: Экран\nДень замера — по «Прошедший день» (measures).\n\n#### Scenario: s\n- **WHEN** a\n- **THEN** b\n\n');
  const keep = condenseCheck(condenseChange(dir, 'keep', KEEP), dir, small, 'measures/Прошедший день');
  assert.equal(keep.error, undefined); assert.deepEqual(keep.warnings, []); assert.ok(keep.after < keep.before);
  const renamed = condenseCheck(condenseChange(dir, 'renamed', GOOD), dir, small, 'measures/Прошедший день');
  assert.equal(renamed.error, undefined);
  assert.ok(renamed.warnings.some((w) => /на старое имя «Прошедший день» ссылаются другие требования: «Вес», «Экран» \(today\)\. Оставьте прежнее имя/.test(w)), renamed.warnings.join('\n'));
  // переименование не того требования — не засчитывается
  const other = KEEP.replace('FROM: `### Requirement: Прошедший день`', 'FROM: `### Requirement: Вес`');
  assert.match(condenseCheck(condenseChange(dir, 'other', other), dir, small, 'measures/Прошедший день').error, /дельта не убирает «Прошедший день»: прежнее имя сохраняется так/);
});

test('сжатие с прежним именем: openspec validate и archive принимают дельту', { skip: spawnSync('openspec', ['--version']).status !== 0 && 'нет openspec' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcfly-os-'));
  const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
  const sc = (n) => `#### Scenario: ${n}\n- **WHEN** x\n- **THEN** y\n\n`;
  w('openspec/specs/measures/spec.md', `# measures Specification\n\n## Purpose\nArea for checking the condense delta shape.\n\n## Requirements\n### Requirement: Прошедший день\nThe system SHALL do the long thing.\n\n${sc('one')}${sc('two')}### Requirement: Вес\nThe system SHALL follow «Прошедший день».\n\n${sc('w')}`);
  w('openspec/changes/c/proposal.md', '## Why\nShrink the long rule into a short general rule for readability.\n\n## What Changes\n- Long rule shortened\n');
  w('openspec/changes/c/tasks.md', '- [x] 1.1 done\n');
  w('openspec/changes/c/specs/measures/spec.md', KEEP.replace(req('Прошедший день', 3), `### Requirement: Прошедший день\nThe system SHALL do the short thing.\n\n${sc('general')}`));
  const v = spawnSync('openspec', ['validate', 'c', '--strict'], { cwd: dir, encoding: 'utf8' });
  assert.equal(v.status, 0, v.stdout + v.stderr);
  const a = spawnSync('openspec', ['archive', 'c', '-y'], { cwd: dir, encoding: 'utf8' });
  assert.equal(a.status, 0, a.stdout + a.stderr);
  const spec = fs.readFileSync(path.join(dir, 'openspec/specs/measures/spec.md'), 'utf8');
  assert.match(spec, /### Requirement: Прошедший день\nThe system SHALL do the short thing/);
  assert.doesNotMatch(spec, /до сжатия|Scenario: one/);
});

test('approval request --condense: запрос владельцу с «было/станет», без одобрения молчанием; карточка в сводке', () => {
  const dir = condenseProject(); const p = paths(dir); condenseChange(dir, 'condense-day', GOOD);
  const r = cli(['approval', 'request', 'condense-day', '--condense', 'measures/Прошедший день'], dir);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /сжатие требования «Прошедший день» \(measures\): было \d+ знаков, станет \d+\. Одобряет только владелец/);
  const c = listChanges(p.openspecChanges).find((x) => x.name === 'condense-day');
  assert.equal(c.mcfly.approval, 'pending'); assert.equal(c.mcfly.condense.name, 'Прошедший день');
  const cfgDir = parseConfig(fs.readFileSync(p.config, 'utf8'));
  assert.equal(isAutoApprovable(c, cfgDir), false);
  assert.deepEqual(expireApprovals([c], cfgDir, new Date(Date.now() + 30 * 86400_000)), []);
  assert.ok(summaryData(p, cfgDir).need.some((x) => /сжатие требования «Прошедший день» \(measures\): было \d+ знаков, станет \d+, поведение не меняется/.test(x)));
  assert.equal(cli(['approval', 'request', 'condense-day', '--condense', 'measures/Прошедший день', '--idea', 'I1'], dir).status, 1);
});

test('approval request --condense --idea --part (0.28.6, F18): сжатие по взятому пункту — пункт спланирован частью, одобряет владелец', () => {
  const dir = condenseProject(); const p = paths(dir); condenseChange(dir, 'condense-day', GOOD);
  const data = loadIdeas(p); const it = addIdea(data, { title: 'Сжать разросшиеся требования', benefit: 'короче', source: 'team', size: 'L' }); transitionIdea(data, it.id, 'taken', { actor: 'session' }); saveIdeas(p, data);
  const r = cli(['approval', 'request', 'condense-day', '--condense', 'measures/Прошедший день', '--idea', it.id, '--part'], dir);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, new RegExp(`condense-day \\(${it.id}\\) — сжатие требования «Прошедший день» \\(measures\\)`));
  const c = listChanges(p.openspecChanges).find((x) => x.name === 'condense-day');
  assert.equal(c.mcfly.approval, 'pending'); assert.equal(c.mcfly.idea, it.id); assert.equal(c.mcfly.condense.name, 'Прошедший день');
  const after = loadIdeas(p).ideas.find((x) => x.id === it.id);
  assert.equal(after.status, 'planned'); assert.ok((after.parts || [after.change]).includes('condense-day'));
});

test('контекст: предлагает сжать самое длинное, пока нет открытого сжатия; condense: false — не предлагает', () => {
  const dir = condenseProject(); const p = paths(dir); const conf = parseConfig(fs.readFileSync(p.config, 'utf8'));
  assert.match(buildContext(p, conf), /Сжатие требований: если после работы по плану остаётся время, спланируй сжатие одного требования — «Прошедший день» \(measures, \d+ знаков\)[\s\S]*--condense "measures\/Прошедший день"/);
  assert.doesNotMatch(buildContext(p, { ...conf, specs: { ...conf.specs, condense: false } }), /Сжатие требований/);
  condenseChange(dir, 'condense-day', GOOD);
  assert.equal(cli(['approval', 'request', 'condense-day', '--condense', 'measures/Прошедший день'], dir).status, 0);
  const ctx = buildContext(p, conf);
  assert.match(ctx, /Сжатие требований: condense-day — «Прошедший день» \(ждёт одобрения владельца\)\. Новое сжатие не начинай/);
  assert.doesNotMatch(ctx, /спланируй сжатие одного/);
});

test('контекст: отклонённое сжатие не предлагается снова — и после удаления папки изменения (0.26.15, F73)', async () => {
  const { rememberDeclinedCondense, loadDeclinedCondense } = await import('../src/specs.js');
  const { setApproval } = await import('../src/approvals.js');
  const dir = condenseProject(); const p = paths(dir); const conf = parseConfig(fs.readFileSync(p.config, 'utf8'));
  writeSpec(dir, 'measures', req('Прошедший день', 120) + req('Вес', 60));
  condenseChange(dir, 'condense-day', GOOD);
  assert.equal(cli(['approval', 'request', 'condense-day', '--condense', 'measures/Прошедший день'], dir).status, 0);
  setApproval(listChanges(p.openspecChanges).find((x) => x.name === 'condense-day'), 'rejected', 'human', 'сжатия пока не берём');
  const offer = (ctx) => /спланируй сжатие одного требования — «([^»]+)»/.exec(ctx)?.[1];
  assert.equal(offer(buildContext(p, conf)), 'Вес');
  rememberDeclinedCondense(p, listChanges(p.openspecChanges));
  assert.deepEqual(loadDeclinedCondense(p).map((x) => [x.area, x.name, x.note]), [['measures', 'Прошедший день', 'сжатия пока не берём']]);
  rememberDeclinedCondense(p, listChanges(p.openspecChanges));
  assert.equal(loadDeclinedCondense(p).length, 1);
  fs.rmSync(path.join(p.openspecChanges, 'condense-day'), { recursive: true });
  assert.equal(offer(buildContext(p, conf)), 'Вес');
  writeSpec(dir, 'measures', req('Прошедший день', 120));
  assert.doesNotMatch(buildContext(p, conf), /спланируй сжатие/);
});

test('правила сжатия: скилл, планировщик, тестировщик, ревьюер', () => {
  const read = (f) => fs.readFileSync(path.join(MCFLY_ROOT, f), 'utf8');
  assert.match(read('skills/mcfly-openspec/SKILL.md'), /## Сжатие требования \(0\.26\.0\)[\s\S]*Ни один случай не теряется[\s\S]*--condense/);
  assert.match(read('skills/mcfly-openspec/SKILL.md'), /сохраняет прежнее имя требования \(0\.26\.1\)[\s\S]*## RENAMED Requirements[\s\S]*\(до сжатия\)[\s\S]*Ссылки других требований не правь/);
  assert.match(read('agents/planner.md'), /Сжатие требования, если его предлагает контекст/);
  assert.match(read('agents/tester.md'), /Сжатие требования \(в `\.openspec\.yaml` есть `condense`/);
  assert.match(read('agents/reviewer.md'), /4a\. Сжатие требования/);
  assert.deepEqual(parseConfig('project: demo\n').specs, { requirement_max: 6000, file_max_kb: 100, condense: true });
});
