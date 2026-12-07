import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir, addChange, git, gitRepo, changeBranch } from './helpers.js';
import { MCFLY_ROOT } from '../src/prompt.js';

const bin = path.join(MCFLY_ROOT, 'bin', 'mcfly');
const cli = (args, cwd) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, MCFLY_PROJECT_DIR: '', MCFLY_RUN_ID: '' } });

test('status показывает прогресс невлитого изменения по ветке change/<имя>', () => {
  const dir = tmpDir();
  cli(['init', '--name', 'demo'], dir);
  addChange(dir, 'ddm', { tasks: '- [ ] a\n- [ ] b\n- [ ] c\n' });
  cli(['approval', 'set', 'ddm', 'approved'], dir);
  gitRepo(dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'проект');
  changeBranch(dir, 'ddm', '- [x] a\n- [x] b\n- [ ] c\n');
  assert.match(cli(['status'], dir).stdout, /- ddm: одобрение=approved, задач 0\/3 \(на ветке change\/ddm: 2\/3\)/);
});

test('одобрение: агент в прогоне не ставит approval set, неизвестная категория запроса отклоняется', () => {
  const dir = tmpDir();
  cli(['init', '--name', 'demo'], dir);
  addChange(dir, 'deploy-x');
  const inRun = spawnSync(process.execPath, [bin, 'approval', 'set', 'deploy-x', 'approved'], { cwd: dir, encoding: 'utf8', env: { ...process.env, MCFLY_PROJECT_DIR: '', MCFLY_RUN_ID: '20260930-0000' } });
  assert.equal(inRun.status, 1); assert.match(inRun.stderr, /только человек/);
  assert.match(cli(['approval', 'list'], dir).stdout, /deploy-x: не запрошено/);
  const bad = cli(['approval', 'request', 'deploy-x', '--category', 'production'], dir);
  assert.equal(bad.status, 1); assert.match(bad.stderr, /категория/);
});
test('help, init, status, question, approval, metric, context, doctor, dry-run, summary', () => {
  const dir = tmpDir();
  assert.match(cli(['--help'], dir).stdout, /Команды:/);
  assert.equal(cli(['status'], dir).status, 1);
  assert.match(cli(['init', '--name', 'demo'], dir).stdout, /инициализирован/);
  assert.match(cli(['status'], dir).stdout, /Проект demo/);
  assert.match(cli(['question', 'add', '--category', 'spec', '--text', 'Формат?', '--default', 'YAML'], dir).stdout, /Q1 зарегистрирован/);
  assert.match(cli(['question', 'list'], dir).stdout, /Q1 \[spec\] open: Формат\?/);
  assert.match(cli(['metric', 'add', '--key', 'tasks_done', '--value', '2'], dir).stdout, /записана/);
  assert.match(cli(['context'], dir).stdout, /Q1 \[spec\]/);
  assert.match(cli(['doctor'], dir).stdout, /конфигурация валидна/);
  assert.match(cli(['run', '--mode', 'day', '--dry-run'], dir).stdout, /dry-run/);
  assert.match(cli(['summary'], dir).stdout, /🌙 Прогоны/);
  assert.equal(cli(['approval', 'request', 'nope'], dir).status, 1);
});

test('approval set человеком сразу коммитит метаданные одобрения', () => {
  const dir = tmpDir();
  cli(['init', '--name', 'demo'], dir);
  addChange(dir, 'ddm', { tasks: '- [ ] a\n' });
  gitRepo(dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'проект');
  const r = cli(['approval', 'set', 'ddm', 'approved', '--priority', '3'], dir);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Закоммичено/);
  assert.equal(git(dir, 'log', '-1', '--format=%s'), 'chore(ddm): одобрение человека — approved');
  assert.equal(git(dir, 'status', '--porcelain', '--', 'openspec'), '');
});

test('approval set во время прогона (есть mcfly/.lock) не коммитит: метаданные закоммитит прогон', () => {
  const dir = tmpDir();
  cli(['init', '--name', 'demo'], dir);
  addChange(dir, 'ddm', { tasks: '- [ ] a\n' });
  gitRepo(dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'проект');
  fs.writeFileSync(path.join(dir, 'mcfly', '.lock'), JSON.stringify({ pid: process.pid }));
  const r = cli(['approval', 'set', 'ddm', 'approved'], dir);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /идёт прогон/);
  assert.equal(git(dir, 'log', '-1', '--format=%s'), 'проект');
});

test('status говорит, идёт ли прогон', () => {
  const dir = tmpDir(); gitRepo(dir);
  cli(['init', '--name', 'demo'], dir);
  assert.match(cli(['status'], dir).stdout, /^Прогон сейчас не идёт\./m);
  const runDir = path.join(dir, 'mcfly', 'runs', '20261001-0926'); fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'events.log'), '2026-10-01 09:55 → Bash: mvn test\n');
  // Лок живой, только если его держит процесс «mcfly … run».
  const runner = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', 'mcfly', 'run'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'mcfly', '.lock'), JSON.stringify({ pid: runner.pid, at: new Date(2026, 9, 1, 9, 26).toISOString(), id: '20261001-0926' }));
  let out; try { out = cli(['status'], dir).stdout; } finally { runner.kill(); }
  assert.match(out, /^Идёт прогон 20261001-0926 с 09:26; последнее: 2026-10-01 09:55 → Bash: mvn test/m);
});

test('answers --once во время прогона старой версии ничего не забирает: тот читает без блокировки опроса', () => {
  const dir = tmpDir(); gitRepo(dir);
  cli(['init', '--name', 'demo'], dir);
  const runner = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', 'mcfly', 'run'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'mcfly', '.lock'), JSON.stringify({ pid: runner.pid, at: new Date().toISOString(), id: '20261001-0926' }));
  let out, outNew; try {
    out = cli(['answers', '--once'], dir);
    fs.writeFileSync(path.join(dir, 'mcfly', '.lock'), JSON.stringify({ pid: runner.pid, at: new Date().toISOString(), id: '20261001-0926', pull_lock: true }));
    outNew = cli(['answers', '--once'], dir);
  } finally { runner.kill(); }
  assert.equal(out.status, 0); assert.match(out.stdout, /идёт прогон старой версии/);
  assert.match(outNew.stdout, /Telegram не настроен/, 'прогон 0.5.4 берёт блокировку опроса — читать можно');
});
test('0.5.4: answers без --once — цикл опроса; без Telegram сразу выходит', () => {
  const dir = tmpDir(); gitRepo(dir);
  cli(['init', '--name', 'demo'], dir);
  const t0 = Date.now(); const out = cli(['answers'], dir);
  assert.equal(out.status, 0); assert.match(out.stdout, /Telegram не настроен/); assert.ok(Date.now() - t0 < 10_000);
});

test('shift: start → merge → write из worktree сессии', () => {
  const dir = tmpDir(); gitRepo(dir);
  cli(['init', '--name', 'demo'], dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'init');
  changeBranch(dir, 'ddm', '- [ ] 1.1 a\n');
  const sess = path.join(tmpDir(), 'sess'); git(dir, 'worktree', 'add', '-q', '-b', 'claude/s', sess, 'main');
  assert.match(cli(['shift', 'start', 'ddm'], sess).stdout, /shift\/ddm-\d{8}-\d{4}/);
  fs.writeFileSync(path.join(sess, 'a.txt'), 'a'); git(sess, 'add', '.'); git(sess, 'commit', '-q', '-m', 'feat(ddm): a');
  assert.match(cli(['shift', 'merge'], sess).stdout, /влито в change\/ddm: коммитов 1/);
  const file = path.join(tmpDir(), 'h.md');
  fs.writeFileSync(file, '# Смена: день → ночь, x (источник: человек)\n## Изменения\n### ddm — x\n## Порядок\n1. ddm\n## Нужны решения человека\n- нет\n## Заметки\n- нет\n');
  const w = cli(['shift', 'write', '--file', file], sess);
  assert.equal(w.status, 0, w.stderr); assert.match(w.stdout, /mcfly\/shifts\/\d{8}-\d{4}-day\.md/);
  assert.match(w.stdout, /ddm: не одобрено или не найдено/);
  assert.match(cli(['shift', 'auto'], dir).stdout, /^# Смена: день → ночь, .* \(источник: авто\)/m);
  const bad = cli(['shift', 'merge'], dir);
  assert.equal(bad.status, 1); assert.match(bad.stderr, /основном рабочем дереве/);
});

test('0.5.1: shift write --file на несуществующий файл — «файл не найден»', () => {
  const dir = tmpDir(); gitRepo(dir); cli(['init', '--name', 'demo'], dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'init');
  const sess = path.join(tmpDir(), 'sess'); git(dir, 'worktree', 'add', '-q', '-b', 'claude/s', sess, 'main');
  const r = cli(['shift', 'write', '--file', path.join(tmpDir(), 'нет.md')], sess);
  assert.equal(r.status, 1); assert.match(r.stderr, /файл не найден/);
});

import { paths as paths7 } from '../src/state.js';
import { loadIdeas as li7, saveIdeas as si7, addIdea as ai7, transitionIdea as ti7 } from '../src/ideas.js';
import { listChanges as lc7 } from '../src/approvals.js';
test('0.7.0: approval request --idea — только для взятого пункта; пункт становится спланированным', () => {
  const dir = tmpDir(); cli(['init', '--name', 'demo'], dir);
  const p = paths7(dir); const d = li7(p);
  ai7(d, { title: 'Взятый', benefit: 'y', source: 'team', size: 'S' }); ai7(d, { title: 'Не взятый', benefit: 'y', source: 'team', size: 'S' });
  ti7(d, 'I1', 'taken', { actor: 'bot' }); si7(p, d);
  addChange(dir, 'by-idea'); addChange(dir, 'other');
  const bad = cli(['approval', 'request', 'other', '--idea', 'I2'], dir);
  assert.equal(bad.status, 1); assert.match(bad.stderr, /I2 не взят владельцем \(статус: в списке\)/);
  const ok = cli(['approval', 'request', 'by-idea', '--idea', 'i1'], dir);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(lc7(p.openspecChanges).find((c) => c.name === 'by-idea').mcfly.idea, 'I1');
  const after = li7(p).ideas[0];
  assert.deepEqual([after.status, after.change], ['planned', 'by-idea']);
});

test('0.7.0: mcfly ideas add/list — добавление, ошибки и вывод', () => {
  const dir = tmpDir(); cli(['init', '--name', 'demo'], dir);
  const ok = cli(['ideas', 'add', '--title', 'Автозапуск релизов', '--benefit', 'Документация не отстаёт', '--source', 'owner-backlog', '--size', 'M', '--ref', 'SHARED-UNDERSTANDING §4.1 п. 7'], dir);
  assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /I1 добавлено в предложения/);
  const dup = cli(['ideas', 'add', '--title', 'автозапуск релизов', '--benefit', 'x', '--source', 'team', '--size', 'S'], dir);
  assert.equal(dup.status, 1); assert.match(dup.stderr, /уже есть: I1/);
  cli(['ideas', 'add', '--title', 'Как у других', '--benefit', 'удобнее', '--source', 'research', '--size', 'S', '--ref', 'https://example.com', '--needs-owner', 'доступ'], dir);
  const list = cli(['ideas', 'list'], dir).stdout;
  assert.match(list, /I1 \[в списке\] ваш · M — Автозапуск релизов/);
  assert.match(list, /I2 \[в списке\] команда · S — Как у других/);
  assert.doesNotMatch(cli(['ideas', 'list', '--status', 'taken'], dir).stdout, /I1/);
});

test('0.7.0: mcfly ideas set — в прогоне команды запрещено, в сессии — отказ и возврат', () => {
  const dir = tmpDir(); cli(['init', '--name', 'demo'], dir);
  cli(['ideas', 'add', '--title', 'Одна', '--benefit', 'польза', '--source', 'team', '--size', 'S'], dir);
  const inRun = spawnSync(process.execPath, [bin, 'ideas', 'set', 'I1', 'rejected'], { cwd: dir, encoding: 'utf8', env: { ...process.env, MCFLY_PROJECT_DIR: '', MCFLY_RUN_ID: '20261025-1200' } });
  assert.equal(inRun.status, 1); assert.match(inRun.stderr, /в прогоне команды ideas set запрещён/);
  const rej = cli(['ideas', 'set', 'I1', 'rejected', '--note', 'не нужно'], dir);
  assert.equal(rej.status, 0, rej.stderr); assert.match(cli(['ideas', 'list'], dir).stdout, /I1 \[отклонено\].*— причина: не нужно/);
  assert.equal(cli(['ideas', 'set', 'I1', 'proposed'], dir).status, 0);
  const bad = cli(['ideas', 'set', 'I1', 'planned'], dir); // «спланировано» ставит только запрос одобрения плана
  assert.equal(bad.status, 1); assert.match(bad.stderr, /proposed \| taken \| rejected \| done/);
});

test('0.7.6: approval pause/resume — только человек, дата в будущем, только одобренное; коммит метаданных', () => {
  const dir = tmpDir();
  cli(['init', '--name', 'demo'], dir);
  addChange(dir, 'zen', { tasks: '- [ ] 1.1\n' }); addChange(dir, 'raw', { tasks: '- [ ] 1.1\n' });
  gitRepo(dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'проект');
  assert.equal(cli(['approval', 'set', 'zen', 'approved'], dir).status, 0);
  const inRun = spawnSync(process.execPath, [bin, 'approval', 'pause', 'zen', '--until', '2099-02-01'], { cwd: dir, encoding: 'utf8', env: { ...process.env, MCFLY_PROJECT_DIR: '', MCFLY_RUN_ID: '20260930-0000' } });
  assert.equal(inRun.status, 1); assert.match(inRun.stderr, /Откладывает только человек/);
  for (const [args, re] of [[['approval', 'pause', 'zen'], /--until ГГГГ-ММ-ДД/], [['approval', 'pause', 'zen', '--until', '01.02.2099'], /--until ГГГГ-ММ-ДД/], [['approval', 'pause', 'zen', '--until', '2020-01-01'], /уже прошла/], [['approval', 'pause', 'raw', '--until', '2099-02-01'], /не одобрено/]]) {
    const r = cli(args, dir); assert.equal(r.status, 1, args.join(' ')); assert.match(r.stderr, re);
  }
  const r = cli(['approval', 'pause', 'zen', '--until', '2099-02-01', '--note', 'ждём версию с весами'], dir);
  assert.equal(r.status, 0); assert.match(r.stdout, /zen: отложено до 01\.02\.2099/);
  assert.equal(git(dir, 'log', '-1', '--format=%s'), 'chore(zen): отложено до 2099-02-01');
  const meta = fs.readFileSync(path.join(dir, 'openspec', 'changes', 'zen', '.openspec.yaml'), 'utf8');
  assert.match(meta, /paused_until: 2099-02-01/); assert.match(meta, /pause_note: ждём версию с весами/); assert.match(meta, /approval: approved/);
  const back = cli(['approval', 'resume', 'zen'], dir);
  assert.equal(back.status, 0); assert.match(back.stdout, /zen: снова в работе/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'openspec', 'changes', 'zen', '.openspec.yaml'), 'utf8'), /paused_until|pause_note|paused_at/);
  assert.equal(git(dir, 'log', '-1', '--format=%s'), 'chore(zen): возвращено в работу');
});
test('0.7.6: metric add — ключ «tasks_done 7» и нечисловое значение отклоняются с подсказкой', () => {
  const dir = tmpDir();
  cli(['init', '--name', 'demo'], dir);
  const bad = cli(['metric', 'add', '--key', 'tasks_done 7'], dir);
  assert.equal(bad.status, 1); assert.match(bad.stderr, /mcfly metric add --key tasks_done --value <n>/);
  const nan = cli(['metric', 'add', '--key', 'tasks_done', '--value', 'семь'], dir);
  assert.equal(nan.status, 1); assert.match(nan.stderr, /--value — число/);
  assert.equal(cli(['metric', 'add', '--key', 'tasks_done', '--value', '7'], dir).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'mcfly', 'metrics.jsonl'), 'utf8').trim().split('\n').length, 1);
});

import { bareProject as bp13 } from './helpers.js';
function pws13() {
  const dir = bp13(); gitRepo(dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'проект');
  const sess = path.join(tmpDir(), 'sess');
  git(dir, 'worktree', 'add', '-q', '-b', 'claude/sess', sess, 'main');
  return { dir, sess };
}
test('0.7.12: из worktree сессии команды работают с основным деревом проекта — там состояние mcfly и подтверждение кнопок', () => {
  const { dir, sess } = pws13();
  const read = (d) => { try { return fs.readFileSync(path.join(d, 'mcfly', 'metrics.jsonl'), 'utf8'); } catch { return ''; } };
  for (const [args, cwd] of [[['metric', 'add', '--key', 'from_cwd'], sess], [['metric', 'add', '--key', 'from_flag', '--project', sess], dir]]) {
    const r = cli(args, cwd); assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /worktree сессии/);
  }
  assert.match(read(dir), /from_cwd/); assert.match(read(dir), /from_flag/);
  assert.equal(read(sess), '');
  // в основном дереве — без подсказки
  const r = cli(['metric', 'add', '--key', 'from_main'], dir); assert.equal(r.status, 0); assert.doesNotMatch(r.stderr, /worktree сессии/);
});

test('0.15.0 video build: неизвестное значение --director — ошибка и код 1, ничего не собирается', () => {
  const dir = tmpDir();
  cli(['init', '--name', 'demo'], dir);
  const r = cli(['video', 'build', '--director', 'always'], dir);
  assert.equal(r.status, 1); assert.match(r.stderr, /--director: off/);
});

test('0.18.2: прогон, пропущенный из-за идущего (locked), для launchd не сбой — код 0', async () => {
  const { runExitCode } = await import('../src/cli.js');
  for (const s of ['ok', 'dry-run', 'missed', 'locked']) assert.equal(runExitCode(s), 0, s);
  for (const s of ['error', 'quota', 'network', 'timeout']) assert.equal(runExitCode(s), 1, s);
});

test('0.19.0: samples template — кладёт шаблон чата в проект, повтор не перезаписывает', () => {
  const dir = tmpDir(); cli(['init', '--name', 'demo'], dir);
  const r = cli(['samples', 'template'], dir);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /Шаблон: design\/samples\/telegram-chat\.html/);
  const file = path.join(dir, 'design', 'samples', 'telegram-chat.html');
  const html = fs.readFileSync(file, 'utf8');
  assert.match(html, /theme=dark|theme === 'dark'|"dark"/); assert.match(html, /390px/);
  assert.match(html, /<!-- ТЕКСТ -->/); assert.match(html, /<!-- КНОПКИ -->/);
  fs.writeFileSync(file, 'моя правка');
  const again = cli(['samples', 'template'], dir);
  assert.equal(again.status, 0); assert.match(again.stdout, /Уже есть: design\/samples\/telegram-chat\.html/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'моя правка');
});

test('F51: ideas list — несколько состояний через запятую, краткий вид, поиск похожих; неизвестное состояние — отказ', () => {
  const dir = tmpDir(); cli(['init', '--name', 'demo'], dir);
  const add = (title) => cli(['ideas', 'add', '--title', title, '--benefit', 'польза', '--source', 'owner-backlog', '--size', 'S'], dir);
  add('Автозапуск релизов ночью по расписанию'); add('Тёмная тема экрана'); add('Отчёт о прогоне в чат');
  cli(['ideas', 'set', 'I2', 'taken'], dir); cli(['ideas', 'set', 'I3', 'rejected', '--note', 'не нужно'], dir);
  const two = cli(['ideas', 'list', '--status', 'taken,rejected'], dir).stdout;
  assert.match(two, /I2 \[взято\]/); assert.match(two, /I3 \[отклонено\]/); assert.doesNotMatch(two, /I1 /);
  const short = cli(['ideas', 'list', '--short'], dir).stdout;
  assert.match(short, /^I1 \[в списке\] Автозапуск релизов ночью по расписанию$/m);
  assert.doesNotMatch(short, /причина|·/);
  const like = cli(['ideas', 'list', '--like', 'Ночной автозапуск релизов по расписанию'], dir).stdout;
  assert.match(like, /I1 /); assert.doesNotMatch(like, /I2 |I3 /);
  const bad = cli(['ideas', 'list', '--status', 'какое-то'], dir);
  assert.equal(bad.status, 1); assert.match(bad.stderr, /proposed \(в списке\), taken \(взято\), planned/);
});

test('F12: ideas list --status понимает подписи из списка («в списке», «взято») и new', () => {
  const dir = tmpDir(); cli(['init', '--name', 'demo'], dir);
  const add = (title) => cli(['ideas', 'add', '--title', title, '--benefit', 'польза', '--source', 'owner-backlog', '--size', 'S'], dir);
  add('Автозапуск релизов'); add('Тёмная тема экрана'); add('Отчёт в чат');
  cli(['ideas', 'set', 'I2', 'taken'], dir); cli(['ideas', 'set', 'I3', 'rejected', '--note', 'не нужно'], dir);
  const list = (st) => cli(['ideas', 'list', '--status', st, '--short'], dir);
  for (const st of ['new', 'в списке', 'В списке']) { const r = list(st); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /^I1 \[в списке\]/m); assert.doesNotMatch(r.stdout, /I2 |I3 /); }
  const two = list('взято, отклон').stdout;
  assert.match(two, /I2 \[взято\]/); assert.match(two, /I3 \[отклонено\]/); assert.doesNotMatch(two, /I1 /);
});

test('0.26.3: ideas list --status понимает held (возвращённые владельцу) и list; в списке такой пункт помечен', () => {
  const dir = tmpDir(); cli(['init', '--name', 'demo'], dir);
  const add = (title) => cli(['ideas', 'add', '--title', title, '--benefit', 'польза', '--source', 'owner-backlog', '--size', 'S'], dir);
  add('Автозапуск релизов'); add('Тёмная тема экрана'); add('Отчёт в чат');
  cli(['ideas', 'set', 'I2', 'taken'], dir); cli(['ideas', 'set', 'I3', 'taken'], dir);
  assert.equal(cli(['ideas', 'hold', 'I3', '--note', 'проблемы нет'], dir).status, 0);
  const list = (st) => cli(['ideas', 'list', '--status', st, '--short'], dir);
  const held = list('held'); assert.equal(held.status, 0, held.stderr);
  assert.match(held.stdout, /^I3 \[взято, возвращено владельцу\]/m); assert.doesNotMatch(held.stdout, /I1 |I2 /);
  const mix = list('taken,planned,done,held,new').stdout;
  assert.match(mix, /^I1 \[в списке\]/m); assert.match(mix, /^I2 \[взято\]/m); assert.match(mix, /^I3 \[взято, возвращено владельцу\]/m);
  for (const st of ['list', 'listed']) assert.match(list(st).stdout, /^I1 \[в списке\]/m);
  const bad = list('nope'); assert.equal(bad.status, 1); assert.match(bad.stderr, /held \(возвращено владельцу\)/);
});

test('F53, F57, F61: ideas list --like ищет по словам запроса — короткий запрос, часть названия, точное название', () => {
  const dir = tmpDir(); cli(['init', '--name', 'demo'], dir);
  const add = (title) => cli(['ideas', 'add', '--title', title, '--benefit', 'польза', '--source', 'owner-backlog', '--size', 'S'], dir);
  add('Пауза повторов на отпуск или болезнь, чтобы серия не сбрасывалась'); add('Средний сон за неделю на экране замеров');
  add('Сон с 23 до 7: часы без минут'); add('Тёмная тема экрана');
  const like = (q) => cli(['ideas', 'list', '--like', q, '--short'], dir).stdout;
  const sleep = like('сон');
  assert.match(sleep, /I2 /); assert.match(sleep, /I3 /); assert.doesNotMatch(sleep, /I1 |I4 /);
  assert.match(like('Пауза повторов на отпуск или болезнь'), /^I1 /m);
  assert.match(like('сон 23-7 часы без минут'), /^I3 /, 'больше общих слов — выше');
  assert.match(like('средний сон неделя'), /I2 /);
  assert.equal(like('совсем другое про погоду'), 'По названиям ничего похожего на «совсем другое про погоду» — поиск идёт только по названиям пунктов\n');
});

test('0.26.5 (F13, F70): ideas list --like длинным запросом показывает и пункты с одним общим словом; вывод ограничен', () => {
  const dir = tmpDir(); cli(['init', '--name', 'demo'], dir);
  const add = (title) => cli(['ideas', 'add', '--title', title, '--benefit', 'польза', '--source', 'owner-backlog', '--size', 'S'], dir);
  add('Сжатие разросшихся требований'); add('Короткое правило вместо длинного'); add('Журнал задач: прошлый статус подписью под строкой'); add('Тёмная тема экрана');
  const like = (q) => cli(['ideas', 'list', '--like', q, '--short'], dir).stdout;
  const long = like('сжать сжатие короткое правило');
  assert.match(long, /I1 /); assert.match(long, /^I2 /m); assert.doesNotMatch(long, /I3 |I4 /);
  assert.match(like('журнал задач прошлый статус подпись под строкой'), /^I3 /);
  for (let i = 0; i < 25; i++) add(`Экран номер ${i + 1} отдельный пункт`);
  const many = like('экран');
  assert.equal(many.split('\n').filter((l) => /^I\d+ /.test(l)).length, 20);
  assert.match(many, /…и ещё 6 с меньшим числом общих слов — уточните запрос/);
});

test('0.26.13: ideas list --like не добивает вывод пунктами с одним общим словом, если близких пять и больше', () => {
  const dir = tmpDir(); cli(['init', '--name', 'demo'], dir);
  const add = (title) => cli(['ideas', 'add', '--title', title, '--benefit', 'польза', '--source', 'owner-backlog', '--size', 'S'], dir);
  for (let i = 0; i < 4; i++) add(`Окно номер ${i + 1}: случайное слово перенос`);
  add('Перенос дела на завтра с часом'); add('Перенос дела на пятницу без часа'); add('Перенос дела на вечер');
  const like = (q) => cli(['ideas', 'list', '--like', q, '--short'], dir).stdout;
  const ids = (out) => out.split('\n').filter((l) => /^I\d+ /.test(l)).map((l) => l.split(' ')[0]);
  // близких (два общих слова и больше) только три — одиночные показываются, как в 0.26.5
  assert.deepEqual(ids(like('перенос дела')).slice(0, 3).sort(), ['I5', 'I6', 'I7']);
  assert.equal(ids(like('перенос дела')).length, 7);
  add('Перенос дела на утро'); add('Перенос дела на выходные');
  const out = like('перенос дела');
  assert.deepEqual(ids(out).sort(), ['I5', 'I6', 'I7', 'I8', 'I9'], 'пять близких — пункты с одним общим словом не показаны');
  assert.match(out, /…и ещё 4 с меньшим числом общих слов — уточните запрос/);
  assert.deepEqual(ids(like('окно')).length, 4, 'однословный запрос — все совпадения');
  assert.deepEqual(ids(like('I3')), ['I3'], 'поиск по номеру не меняется');
});

test('0.26.17: слово через дефис — одно общее слово, а не два: фильтр --like не обходится', () => {
  const dir = tmpDir(); cli(['init', '--name', 'demo'], dir);
  const add = (title) => cli(['ideas', 'add', '--title', title, '--benefit', 'польза', '--source', 'owner-backlog', '--size', 'S'], dir);
  for (const t of ['Тёмная тема мини-приложения', 'Шрифт мини-приложения крупнее', 'Мини-приложение открывается быстрее', 'Иконка мини-приложения', 'Подсказки в мини-приложении', 'Звук в мини-приложении'])
    add(t);
  for (let i = 0; i < 5; i++) add(`Голосовое сообщение надиктовать вариант ${i + 1}`);
  const ids = (out) => out.split('\n').filter((l) => /^I\d+ /.test(l)).map((l) => l.split(' ')[0]);
  const out = cli(['ideas', 'list', '--like', 'голосовое надиктовать мини-приложение', '--short'], dir).stdout;
  assert.deepEqual(ids(out).sort(), ['I10', 'I11', 'I7', 'I8', 'I9'], 'пункты только с «мини-приложением» — одно общее слово, скрыты');
  assert.match(out, /…и ещё 6 с меньшим числом общих слов/);
  assert.equal(ids(cli(['ideas', 'list', '--like', 'мини-приложение', '--short'], dir).stdout).length, 6);
});

test('0.26.21 (F75): --like — «сфера» находит «сферы», при нуле строка, к немногим близким не больше 5 с одним словом, новые выше', () => {
  const dir = tmpDir(); cli(['init', '--name', 'demo'], dir);
  const add = (title) => cli(['ideas', 'add', '--title', title, '--benefit', 'польза', '--source', 'owner-backlog', '--size', 'S'], dir);
  add('Цветные метки сферы у входов'); add('Карта сфер на главной');
  for (let i = 0; i < 9; i++) add(`Команда вариант ${i + 1} про погоду`);
  add('Ночная команда пересобирает ролики');
  const like = (q) => cli(['ideas', 'list', '--like', q, '--short'], dir).stdout;
  const ids = (out) => out.split('\n').filter((l) => /^I\d+ /.test(l)).map((l) => l.split(' ')[0]);
  assert.deepEqual(ids(like('сфера')).sort(), ['I1', 'I2'], 'у слова из 5 букв окончание не мешает; «сфер» из 4 букв — целиком');
  assert.match(like('совсем иное'), /^По названиям ничего похожего на «совсем иное» — поиск идёт только по названиям пунктов$/m);
  const out = like('ролики пересборка команда');
  assert.equal(ids(out)[0], 'I12', 'близкий — первым');
  assert.deepEqual(ids(out).slice(1), ['I11', 'I10', 'I9', 'I8', 'I7'], 'одно общее слово — не больше пяти, новые выше');
  assert.match(out, /…и ещё 4 с меньшим числом общих слов/);
  assert.equal(ids(like('команда')).length, 10, 'однословный запрос — все совпадения');
});

test('0.26.6 (F72): ideas show Iн — все поля пункта; --like по номеру; неизвестный номер — отказ', () => {
  const dir = tmpDir(); cli(['init', '--name', 'demo'], dir);
  cli(['ideas', 'add', '--title', 'Тёмная тема экрана', '--benefit', 'глаза не устают', '--how', 'переключатель в настройках', '--source', 'owner-backlog', '--size', 'S'], dir);
  cli(['ideas', 'add', '--title', 'Отчёт в чат', '--benefit', 'польза', '--source', 'owner-backlog', '--size', 'M'], dir);
  cli(['ideas', 'set', 'I2', 'rejected', '--note', 'не нужно'], dir);
  const one = cli(['ideas', 'show', 'i1'], dir); assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /^I1 \[в списке\] Тёмная тема экрана$/m); assert.match(one.stdout, /Что даст: глаза не устают/); assert.match(one.stdout, /Как: переключатель в настройках/);
  assert.doesNotMatch(one.stdout, /I2 /);
  const two = cli(['ideas', 'show', 'I1,I2'], dir).stdout; assert.match(two, /Причина отказа: не нужно/);
  const bad = cli(['ideas', 'show', 'I9'], dir); assert.equal(bad.status, 1); assert.match(bad.stderr, /I9: такого предложения нет/);
  assert.match(cli(['ideas', 'list', '--like', 'I2', '--short'], dir).stdout, /^I2 \[отклонено\] Отчёт в чат$/m);
  assert.match(cli(['ideas', 'nosuch'], dir).stderr, /ideas list \| show \|/);
});

test('F52: --help у команды и подкоманды — только её строки справки', () => {
  const dir = tmpDir();
  const sub = cli(['ideas', 'add', '--help'], dir).stdout;
  assert.match(sub, /ideas add --title <t> --benefit <t>/); assert.match(sub, /--differs/);
  assert.doesNotMatch(sub, /ideas set|approval request|Команды:/);
  const cmd = cli(['ideas', '--help'], dir).stdout;
  assert.match(cmd, /ideas list/); assert.match(cmd, /ideas first/); assert.doesNotMatch(cmd, /approval request/);
  assert.match(cli(['nosuch', '--help'], dir).stdout, /Команды:/, 'неизвестная команда — общий список');
  assert.match(cli(['--help'], dir).stdout, /Команды:/);
});
