import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { run, finishText, sleepNote, acquireLock, releaseLock, commitRunState, recordRun, writeFallbackSummary, currentRun, validateVerdict, validateNote } from '../src/runner.js';
import { spawn, spawnSync } from 'node:child_process';
import { paths } from '../src/state.js';
import { readMetrics } from '../src/metrics.js';
import { ensureGitignore, GITIGNORE_ENTRIES } from '../src/init.js';
import { listChanges, requestApproval } from '../src/approvals.js';
import { bareProject, fakeClaude, fakeClaudeSeq, fakeScutil, tmpDir, git, gitRepo, addChange } from './helpers.js';

const resultEvent = (over = {}) => ({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0.1, session_id: 's', result: 'готово', ...over });
const readRecord = (p, id) => JSON.parse(fs.readFileSync(path.join(p.runs, id, 'result.json'), 'utf8'));

test('ночной прогон вне окна записывается как пропущенный', async () => {
  const dir = bareProject(); const p = paths(dir);
  const r = await run({ projectDir: dir, mode: 'night', now: new Date(2026, 8, 29, 6, 0), log: () => {} });
  assert.equal(r.status, 'missed');
  const rec = readMetrics(p)[0];
  assert.equal(rec.status, 'missed'); assert.match(rec.note, /вне окна/);
  assert.match(fs.readFileSync(p.progress, 'utf8'), /missed/);
});
test('dry-run внутри окна сохраняет промпт и не запускает claude', async () => {
  const dir = bareProject(); const p = paths(dir);
  const r = await run({ projectDir: dir, mode: 'night', dryRun: true, now: new Date(2026, 8, 29, 0, 5), log: () => {} });
  assert.equal(r.status, 'dry-run');
  assert.ok(fs.existsSync(path.join(p.logs, `dry-run-${r.id}.prompt.md`)));
  assert.equal(fs.existsSync(path.join(p.runs, r.id)), false, 'сухой прогон не создаёт каталог в runs');
  assert.equal(fs.existsSync(p.lock), false);
});
test('прогон запускает claude без фоновых задач и без потолка ожидания фона', async () => {
  const dir = bareProject();
  const { envFile } = fakeClaude(dir, { lines: [resultEvent()] });
  await run({ projectDir: dir, mode: 'day', log: () => {} });
  const env = fs.readFileSync(envFile, 'utf8');
  assert.match(env, /^CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1$/m);
  assert.match(env, /^CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0$/m);
});
test('прогон не передаёт агентам токен Telegram', async () => {
  const dir = bareProject();
  const { envFile } = fakeClaude(dir, { lines: [resultEvent()] });
  const prev = process.env.MCFLY_TELEGRAM_TOKEN; process.env.MCFLY_TELEGRAM_TOKEN = 'secret-bot-token';
  try { await run({ projectDir: dir, mode: 'day', log: () => {} }); } finally { if (prev === undefined) delete process.env.MCFLY_TELEGRAM_TOKEN; else process.env.MCFLY_TELEGRAM_TOKEN = prev; }
  assert.doesNotMatch(fs.readFileSync(envFile, 'utf8'), /MCFLY_TELEGRAM_TOKEN/);
});
test('result.json: ходы по всем событиям result и статистика субагентов', async () => {
  const dir = bareProject(); const p = paths(dir);
  const stats = { spawned: 8, requested: { background: 0, foreground: 0, unset: 8 }, started_in_background: 8, completed: 7, failed: 0, killed: { parent: 0, user: 0, system: 1 } };
  fakeClaude(dir, { lines: [resultEvent({ num_turns: 12, result: 'Жду devops.' }), resultEvent({ num_turns: 3, result: 'Жду разработчика 3.2.', subagent_stats: stats })] });
  const r = await run({ projectDir: dir, mode: 'day', log: () => {} });
  const rec = readRecord(p, r.id);
  assert.equal(rec.turns, 15);
  assert.deepEqual(rec.subagents, { spawned: 8, background: 8, failed: 0, killed: 1 });
});
test('stderr claude попадает в events.log', async () => {
  const dir = bareProject(); const p = paths(dir);
  fakeClaude(dir, { lines: [resultEvent()], stderr: 'Background tasks still running after 600s; terminating.' });
  const r = await run({ projectDir: dir, mode: 'day', log: () => {} });
  assert.match(fs.readFileSync(path.join(p.runs, r.id, 'events.log'), 'utf8'), /⚠ Background tasks still running after 600s; terminating\./);
});
/** Проект mcfly в git с .gitignore как после init: всё закоммичено, подставной claude печатает lines. */
function gitProject(lines = [resultEvent()]) {
  const dir = bareProject();
  fakeClaude(dir, { lines }); ensureGitignore(dir, GITIGNORE_ENTRIES);
  gitRepo(dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'проект');
  return { dir, p: paths(dir) };
}
test('незакоммиченные файлы прогона не включают служебные файлы runner', async () => {
  const { dir, p } = gitProject();
  fs.appendFileSync(p.metrics, '{"type":"event","key":"review_rejections","value":1}\n'); // метрика команды за прогон
  fs.writeFileSync(path.join(dir, 'забытый.txt'), 'x');
  const r = await run({ projectDir: dir, mode: 'day', log: () => {} });
  const rec = readRecord(p, r.id);
  assert.equal(rec.dirty_files, 1);
  assert.match(rec.note, /незакоммиченных файлов: 1/);
});
test('незакоммиченная работа в worktree команды попадает в заметку прогона и авто-сводку', async () => {
  const { dir, p } = gitProject([resultEvent({ result: 'Жду разработчика 3.2.' })]);
  const wt = path.join(tmpDir(), 'ddm');
  git(dir, 'worktree', 'add', '-q', '-b', 'change/ddm', wt);
  fs.writeFileSync(path.join(wt, 'SiteBuilder.java'), 'class SiteBuilder {}'); git(wt, 'add', '.');
  const r = await run({ projectDir: dir, mode: 'day', log: () => {} });
  const where = `${fs.realpathSync(wt)} (change/ddm, 1)`;
  assert.ok(readRecord(p, r.id).note.includes(`незакоммиченная работа в worktree: ${where}`), readRecord(p, r.id).note);
  const summary = fs.readFileSync(path.join(p.runs, r.id, 'summary.md'), 'utf8');
  assert.match(summary, /## Worktree с незакоммиченной работой\n- .*ddm \(change\/ddm, 1\)/);
});
test('recordRun: строка журнала со статистикой субагентов, аномалии только ненулевые', () => {
  const p = paths(bareProject());
  recordRun(p, { id: 'r1', mode: 'night', slot: '04:00', started_at: new Date(2026, 8, 29, 4, 0).toISOString(), status: 'ok', turns: 30, cost_usd: 4.1, subagents: { spawned: 8, background: 8, failed: 0, killed: 1 } });
  recordRun(p, { id: 'r2', mode: 'night', slot: '00:00', started_at: new Date(2026, 8, 30, 0, 0).toISOString(), status: 'ok', turns: 5, cost_usd: 1, subagents: { spawned: 3, background: 0, failed: 0, killed: 0 } });
  const text = fs.readFileSync(p.progress, 'utf8');
  assert.match(text, /прогон r1 \(night, слот 04:00\): ok, 30 ходов, ~\$4\.10, субагентов 8 \(фоном 8, убито 1\)\n/);
  assert.match(text, /прогон r2 \(night, слот 00:00\): ok, 5 ходов, ~\$1\.00, субагентов 3\n/);
});
test('commitRunState коммитит только служебные файлы, чужой индекс не трогает', () => {
  const dir = bareProject(); const p = paths(dir);
  gitRepo(dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'проект');
  fs.writeFileSync(path.join(dir, 'Half.java'), 'class Half {}'); git(dir, 'add', 'Half.java'); // работа агента в индексе на момент обрыва
  recordRun(p, { id: 'r1', mode: 'day', slot: null, started_at: new Date().toISOString(), status: 'timeout' });
  assert.equal(commitRunState(dir, 'r1', () => {}), true);
  assert.doesNotMatch(git(dir, 'show', '--name-only', '--format=', 'HEAD'), /Half\.java/);
  assert.match(git(dir, 'status', '--porcelain'), /^A {2}Half\.java$/m);
});
/** Живой процесс-владелец лока: с аргументами «mcfly run» выглядит как прогон mcfly, без них — как посторонний процесс с тем же pid. */
function liveProcess(asRunner) {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)', ...(asRunner ? ['mcfly', 'run'] : [])], { stdio: 'ignore' });
  spawnSync('sleep', ['0.3']); // дать процессу выполнить exec, чтобы ps видел его собственную команду
  return child;
}
const lockBy = (p, pid, ageMs = 0) => fs.writeFileSync(p.lock, JSON.stringify({ pid, at: new Date(Date.now() - ageMs).toISOString() }));
test('лок живого прогона mcfly держится и дольше лимита: Mac мог спать посреди прогона', () => {
  const p = paths(bareProject()); const other = liveProcess(true);
  try { lockBy(p, other.pid, 5 * 3600_000); assert.equal(acquireLock(p, { maxAgeMs: 3.5 * 3600_000 }), false); } finally { other.kill(); }
});
test('лок, чей pid занят посторонним процессом, считается брошенным', () => {
  const p = paths(bareProject()); const other = liveProcess(false);
  try { lockBy(p, other.pid); assert.equal(acquireLock(p), true); releaseLock(p); } finally { other.kill(); }
});
test('releaseLock снимает только свой лок', () => {
  const p = paths(bareProject());
  lockBy(p, 999_999); releaseLock(p);
  assert.ok(fs.existsSync(p.lock));
});
test('прогон, наткнувшийся на чужой лок, записывается как locked и лок не снимает', async () => {
  const dir = bareProject(); const p = paths(dir); const other = liveProcess(true);
  try {
    fakeClaude(dir, { lines: [resultEvent()] }); lockBy(p, other.pid); // идёт другой прогон
    const r = await run({ projectDir: dir, mode: 'day', log: () => {} });
    assert.equal(r.status, 'locked');
    assert.equal(readMetrics(p).at(-1).status, 'locked');
    assert.ok(fs.existsSync(p.lock), 'лок идущего прогона на месте');
  } finally { other.kill(); }
});
test('commitRunState сообщает, если git не смог добавить файлы (остался index.lock)', () => {
  const dir = bareProject(); const p = paths(dir);
  gitRepo(dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'проект');
  recordRun(p, { id: 'r1', mode: 'day', slot: null, started_at: new Date().toISOString(), status: 'timeout' });
  fs.writeFileSync(path.join(dir, '.git', 'index.lock'), ''); // git агента убит по таймауту
  const lines = [];
  assert.equal(commitRunState(dir, 'r1', (s) => lines.push(s)), false);
  assert.match(lines.join('\n'), /Не удалось закоммитить файлы прогона/);
});
test('токен в stderr claude маскируется в events.log, result.json и журнале', async () => {
  const dir = bareProject(); const p = paths(dir);
  fakeClaude(dir, { lines: [], stderr: 'auth failed for sk-ant-oat01-SECRETSECRET', exitCode: 1 });
  const r = await run({ projectDir: dir, mode: 'day', log: () => {} });
  for (const file of [path.join(p.runs, r.id, 'events.log'), path.join(p.runs, r.id, 'result.json'), p.progress, p.metrics]) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /SECRETSECRET/, file);
  }
  assert.match(fs.readFileSync(path.join(p.runs, r.id, 'events.log'), 'utf8'), /sk-ant-\*\*\*/);
});
test('dry-run при чужом локе не оставляет записей', async () => {
  const dir = bareProject(); const p = paths(dir); const other = liveProcess(true);
  try {
    lockBy(p, other.pid);
    const r = await run({ projectDir: dir, mode: 'day', dryRun: true, log: () => {} });
    assert.equal(r.status, 'locked');
    assert.equal(readMetrics(p).length, 0); assert.equal(fs.existsSync(path.join(p.runs, r.id)), false);
  } finally { other.kill(); }
});
test('метаданные одобрения, которые runner правит сам, коммитятся и не считаются незакоммиченными', async () => {
  const { dir, p } = gitProject();
  addChange(dir, 'add-x'); requestApproval(listChanges(p.openspecChanges)[0], { category: 'spec', now: new Date(Date.now() - 48 * 3600_000) });
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'изменение ждёт одобрения');
  const r = await run({ projectDir: dir, mode: 'day', log: () => {} }); // срок истёк — runner авто-одобряет
  assert.match(fs.readFileSync(path.join(dir, 'openspec', 'changes', 'add-x', '.openspec.yaml'), 'utf8'), /approval: approved/);
  assert.equal(readRecord(p, r.id).dirty_files, 0);
  assert.equal(git(dir, 'status', '--porcelain'), '');
});
test('commitRunState не коммитит сырой stdout.log, даже без строки в .gitignore', () => {
  const dir = bareProject(); const p = paths(dir);
  gitRepo(dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'проект');
  fs.mkdirSync(path.join(p.runs, 'r1'), { recursive: true }); fs.writeFileSync(path.join(p.runs, 'r1', 'stdout.log'), 'сырой вывод');
  recordRun(p, { id: 'r1', mode: 'day', slot: null, started_at: new Date().toISOString(), status: 'ok' });
  assert.equal(commitRunState(dir, 'r1', () => {}), true);
  assert.doesNotMatch(git(dir, 'show', '--name-only', '--format=', 'HEAD'), /stdout\.log/);
});
test('лок не даёт второго прогона', () => {
  const p = paths(bareProject());
  assert.equal(acquireLock(p), true); assert.equal(acquireLock(p), false); releaseLock(p); assert.equal(acquireLock(p), true); releaseLock(p);
});
test('commitRunState коммитит служебные файлы прогона', () => {
  const dir = bareProject(); const p = paths(dir);
  spawnSync('git', ['init', '-q'], { cwd: dir }); spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir });
  recordRun(p, { id: 'r1', mode: 'day', slot: null, started_at: new Date().toISOString(), ended_at: new Date().toISOString(), status: 'ok' });
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const prev = process.env; process.env = env;
  try { assert.equal(commitRunState(dir, 'r1', () => {}), true); } finally { process.env = prev; }
  assert.match(spawnSync('git', ['log', '--oneline', '-1'], { cwd: dir, encoding: 'utf8' }).stdout, /результат прогона r1/);
  assert.equal(spawnSync('git', ['status', '--porcelain', 'mcfly/progress.md'], { cwd: dir, encoding: 'utf8' }).stdout.trim(), '');
});
test('writeFallbackSummary пишет авто-сводку, если репортёр не написал отчёт', () => {
  const dir = bareProject(); const p = paths(dir);
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  spawnSync('git', ['init', '-q'], { cwd: dir, env }); spawnSync('git', ['commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir, env });
  const started = new Date(Date.now() - 60_000);
  spawnSync('git', ['commit', '-q', '--allow-empty', '-m', 'feat(x): работа ночью'], { cwd: dir, env });
  const runDir = path.join(p.runs, 'r2'); fs.mkdirSync(runDir, { recursive: true });
  assert.equal(writeFallbackSummary({ projectDir: dir, runDir, id: 'r2', started, resultText: 'Жду разработчика 3.2.' }), true);
  const text = fs.readFileSync(path.join(runDir, 'summary.md'), 'utf8');
  assert.match(text, /авто-сводка/); assert.match(text, /работа ночью/); assert.match(text, /Жду разработчика/);
  assert.equal(writeFallbackSummary({ projectDir: dir, runDir, id: 'r2', started, resultText: '' }), false, 'существующий отчёт не перезаписывается');
});

test('result.json: субагенты — сумма по попыткам, пустой повтор после обрыва сети не обнуляет счёт (0.26.9)', async () => {
  const dir = bareProject(); const p = paths(dir);
  const worked = { lines: [resultEvent({ is_error: true, result: 'API Error: getaddrinfo ENOTFOUND api.anthropic.com', subagent_stats: { spawned: 13, started_in_background: 4, failed: 1, killed: { system: 2 } } })], exitCode: 1 };
  const empty = { lines: [resultEvent({ subagent_stats: { spawned: 0, started_in_background: 0, failed: 0, killed: {} } })] };
  fakeClaudeSeq(dir, [worked, empty]);
  const r = await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async () => {}, notify: async () => {} });
  assert.deepEqual(readRecord(p, r.id).subagents, { spawned: 13, background: 4, failed: 1, killed: 2 });
});

const noAccess = { lines: [resultEvent({ is_error: true, result: 'Failed to authenticate. API Error: 403 Request not allowed', api_error_status: 403 })], exitCode: 1 };
test('нет доступа к API: прогон повторяется через паузу и продолжает, когда доступ появился', async () => {
  const dir = bareProject(); const p = paths(dir);
  const fake = fakeClaudeSeq(dir, [noAccess, { lines: [resultEvent()] }]);
  const waits = []; const notes = [];
  const r = await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async (ms) => { waits.push(ms); }, notify: async (t) => { notes.push(t); } });
  assert.equal(r.status, 'ok');
  assert.equal(fake.calls(), 2);
  assert.deepEqual(waits, [10 * 60_000]);
  const rec = readRecord(p, r.id);
  assert.equal(rec.attempts, 2);
  assert.equal(rec.turns, 2, 'ходы — сумма по попыткам'); assert.equal(rec.cost_usd, 0.2, 'стоимость — сумма по попыткам');
  assert.match(fs.readFileSync(path.join(p.runs, r.id, 'events.log'), 'utf8'), /↻ нет доступа к API.*повтор через 10 мин \(попытка 2 из 7\)/);
  assert.equal(notes.length, 1); assert.match(notes[0], /^✅/, 'доступ появился — итог без тревоги');
});
test('нет доступа к API весь час: статус network и сразу сообщение в Telegram', async () => {
  const dir = bareProject(); const p = paths(dir);
  const fake = fakeClaudeSeq(dir, Array(7).fill(noAccess), { config: '  network_retries: 2\n  network_retry_minutes: 5\n' });
  const waits = []; const notes = [];
  const r = await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async (ms) => { waits.push(ms); }, notify: async (t) => { notes.push(t); } });
  assert.equal(r.status, 'network');
  assert.equal(fake.calls(), 3);
  assert.deepEqual(waits, [5 * 60_000, 5 * 60_000]);
  const rec = readRecord(p, r.id);
  assert.equal(rec.attempts, 3);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /demo/); assert.match(notes[0], /не было связи с Claude/); assert.doesNotMatch(notes[0], /API/); assert.match(notes[0], /VPN/); assert.match(notes[0], /3 попыт/);
});
test('ошибка прогона (не сеть) не повторяется, но сразу сообщается в Telegram', async () => {
  const dir = bareProject();
  const fake = fakeClaudeSeq(dir, [{ lines: [resultEvent({ is_error: true, result: 'Failed to authenticate. API Error: 401 Invalid bearer token' })], exitCode: 1 }]);
  const waits = []; const notes = [];
  const r = await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async (ms) => { waits.push(ms); }, notify: async (t) => { notes.push(t); } });
  assert.equal(r.status, 'error'); assert.equal(fake.calls(), 1); assert.deepEqual(waits, []);
  assert.equal(notes.length, 1); assert.match(notes[0], /⚠️ mcfly demo: прогон \d\d:\d\d сорвался из-за сбоя/); assert.doesNotMatch(notes[0], /401|bearer|events\.log/, '0.9.0: текст ошибки и путь — только в файлах прогона');
});
test('успешный прогон и квота: одно сообщение о завершении, без тревоги', async () => {
  for (const [attempt, re] of [[{ lines: [resultEvent()] }, /✅ mcfly demo: прогон \d\d:\d\d прошёл успешно, \d+ мин\./], [{ lines: [resultEvent({ is_error: true, result: "You've hit your weekly limit" })], exitCode: 1 }, /⏸ mcfly demo: прогон \d\d:\d\d остановлен через \d+ мин: кончился лимит подписки\. Команда продолжит/]]) {
    const dir = bareProject(); fakeClaudeSeq(dir, [attempt]);
    const notes = [];
    await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async () => {}, notify: async (t) => { notes.push(t); } });
    assert.equal(notes.length, 1); assert.match(notes[0], re); assert.doesNotMatch(notes[0], /⚠️/); assert.doesNotMatch(notes[0], /ходов|\$|субагент/, '0.9.0: без ходов и стоимости');
  }
});
test('сообщение о завершении называет прогресс одобренных изменений по веткам', async () => {
  const dir = bareProject();
  addChange(dir, 'add-x', { tasks: '- [x] a\n- [ ] b\n', meta: { schema: 'spec-driven', mcfly: { approval: 'approved' } } });
  fakeClaudeSeq(dir, [{ lines: [resultEvent()] }]);
  const notes = [];
  await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async () => {}, notify: async (t) => { notes.push(t); } });
  assert.match(notes[0], /Дальше: команда продолжит «Зачем: тест» \(сделано 1 из 2 шагов\)/);
});
test('сбой отправки тревоги не роняет прогон', async () => {
  const dir = bareProject();
  fakeClaudeSeq(dir, [{ lines: [], stderr: 'boom', exitCode: 1 }]);
  const logs = [];
  const r = await run({ projectDir: dir, mode: 'day', log: (s) => logs.push(s), sleep: async () => {}, notify: async () => { throw new Error('Telegram недоступен'); } });
  assert.equal(r.status, 'error');
  assert.ok(logs.some((s) => /Telegram недоступен/.test(s)));
});

const vpnConfig = (f) => `  vpn_service: ${f.service}\n  scutil_bin: ${f.script}\n`;
test('VPN отключён перед прогоном: runner переподключает его и пишет об этом', async () => {
  const dir = bareProject(); const p = paths(dir);
  const vpn = fakeScutil({ state: 'Disconnected' });
  fakeClaudeSeq(dir, [{ lines: [resultEvent()] }], { config: vpnConfig(vpn) });
  const r = await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async () => {}, notify: async () => {} });
  assert.equal(r.status, 'ok');
  assert.ok(vpn.calls().includes(`start ${vpn.service}`));
  assert.match(fs.readFileSync(path.join(p.runs, r.id, 'events.log'), 'utf8'), /VPN «Test VPN» был отключён — переподключил/);
  assert.match(readRecord(p, r.id).note, /VPN «Test VPN» был отключён — переподключил/);
});
test('нет доступа к API и VPN упал: переподключение и повтор без паузы', async () => {
  const dir = bareProject();
  const vpn = fakeScutil();
  const fake = fakeClaudeSeq(dir, [noAccess, { lines: [resultEvent()] }], { config: vpnConfig(vpn) });
  const waits = [];
  // VPN падает после проверки перед прогоном — во время первой попытки.
  const r = await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async (ms) => { waits.push(ms); }, notify: async () => {},
    beforeAttempt: (n) => { if (n === 1) vpn.setState('Disconnected'); } });
  assert.equal(r.status, 'ok'); assert.equal(fake.calls(), 2);
  assert.deepEqual(waits, [], 'VPN переподключён — ждать 10 минут незачем');
});
test('нет доступа к API, VPN не поднимается: тревога говорит о VPN', async () => {
  const dir = bareProject();
  const vpn = fakeScutil({ state: 'Disconnected', stuck: true });
  fakeClaudeSeq(dir, Array(3).fill(noAccess), { config: vpnConfig(vpn) + '  network_retries: 2\n' });
  const notes = [];
  const r = await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async () => {}, notify: async (t) => { notes.push(t); } });
  assert.equal(r.status, 'network');
  assert.equal(notes.length, 1); assert.match(notes[0], /VPN «Test VPN» не подключился/);
});

test('currentRun: идущий прогон — id из лока и последнее событие; без лока — null', () => {
  const dir = bareProject(); const p = paths(dir);
  assert.equal(currentRun(p), null);
  assert.ok(acquireLock(p, { id: '20261001-0926' }));
  fs.mkdirSync(path.join(p.runs, '20261001-0926'), { recursive: true });
  fs.writeFileSync(path.join(p.runs, '20261001-0926', 'events.log'), '2026-10-01 09:55 → Bash: mvn test\n2026-10-01 09:56 ↻ повтор через 10 мин\n');
  const cur = currentRun(p);
  assert.equal(cur.id, '20261001-0926');
  assert.match(cur.lastEvent, /09:56 ↻ повтор/);
  releaseLock(p);
  assert.equal(currentRun(p), null);
});

import { listShifts, writeShift } from '../src/shift-files.js';
test('ночной прогон без сданной смены пишет авто-передачу до запуска claude', async () => {
  const dir = bareProject(); const p = paths(dir);
  const { envFile } = fakeClaude(dir, { lines: [resultEvent()] });
  await run({ projectDir: dir, mode: 'night', now: new Date(2026, 8, 29, 0, 5), log: () => {}, sleep: async () => {}, notify: async () => {} });
  const shifts = listShifts(p);
  assert.equal(shifts[0].kind, 'day');
  assert.match(fs.readFileSync(shifts[0].path, 'utf8'), /\(источник: авто\)/);
  assert.match(fs.readFileSync(path.join(p.runs, fs.readdirSync(p.runs)[0], 'prompt.md'), 'utf8'), /## Передача смены \(mcfly\/shifts\/.*-day\.md\)/);
});
test('ночь: прогон не последнего слота ночную передачу не пишет; последний слот без отчёта — авто -night.md', async () => {
  const dir = bareProject(); const p = paths(dir);
  fakeClaude(dir, { lines: [resultEvent()] }); // слоты по умолчанию 00:00 и 04:00
  await run({ projectDir: dir, mode: 'night', now: new Date(2026, 8, 29, 0, 5), log: () => {}, sleep: async () => {}, notify: async () => {} });
  assert.deepEqual(listShifts(p).map((s) => s.kind), ['day']);
  const promptOf = (id) => fs.readFileSync(path.join(p.runs, id, 'prompt.md'), 'utf8');
  assert.match(promptOf('20260929-0005'), /Это не последний прогон ночи \(последний — в 04:00\): файл mcfly\/shifts\/…-night\.md не пиши/); // 0.29.18 (F100)
  await run({ projectDir: dir, mode: 'night', now: new Date(2026, 8, 29, 4, 5), log: () => {}, sleep: async () => {}, notify: async () => {} });
  assert.deepEqual(listShifts(p).map((s) => s.kind), ['day', 'night'], '04:00 видит ту же дневную, после него — ночная');
  assert.match(promptOf('20260929-0405'), /Это последний прогон ночи: репортёр также готовит/); assert.doesNotMatch(promptOf('20260929-0405'), /не последний прогон ночи/);
  assert.match(fs.readFileSync(listShifts(p)[1].path, 'utf8'), /^# Смена: ночь → день, .*\(источник: авто\)\nПрогоны: runs\/20260929-0005, runs\/20260929-0405/);
});
test('дневной прогон авто-передач не пишет', async () => {
  const dir = bareProject(); const p = paths(dir);
  fakeClaude(dir, { lines: [resultEvent()] });
  await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async () => {}, notify: async () => {} });
  assert.deepEqual(listShifts(p), []);
});

test('последний слот ночи пропущен (Mac спал) — авто-ночная передача всё равно пишется', async () => {
  const dir = bareProject(); const p = paths(dir);
  fakeClaude(dir, { lines: [resultEvent()] });
  await run({ projectDir: dir, mode: 'night', now: new Date(2026, 8, 29, 0, 5), log: () => {}, sleep: async () => {}, notify: async () => {} });
  const r = await run({ projectDir: dir, mode: 'night', now: new Date(2026, 8, 29, 7, 40), log: () => {}, sleep: async () => {}, notify: async () => {} });
  assert.equal(r.status, 'missed');
  assert.deepEqual(listShifts(p).map((s) => s.kind), ['day', 'night']);
});
test('пропуск раннего слота до последнего ночную передачу не пишет', async () => {
  const dir = bareProject(); const p = paths(dir);
  fakeClaude(dir, { lines: [resultEvent()] });
  await run({ projectDir: dir, mode: 'night', now: new Date(2026, 8, 29, 2, 30), log: () => {}, sleep: async () => {}, notify: async () => {} });
  assert.deepEqual(listShifts(p), []);
});
test('ссылки ночной авто-передачи — только прогоны после сдачи смены, без прошлой ночи', async () => {
  const dir = bareProject(); const p = paths(dir);
  fakeClaude(dir, { lines: [resultEvent()] });
  const opts = { projectDir: dir, mode: 'night', log: () => {}, sleep: async () => {}, notify: async () => {} };
  await run({ ...opts, now: new Date(2026, 8, 29, 0, 5) }); await run({ ...opts, now: new Date(2026, 8, 29, 4, 5) });
  writeShift(p, 'day', '# Смена: день → ночь, x (источник: человек)\n## Изменения\n## Порядок\n## Нужны решения человека\n## Заметки\n', new Date(2026, 8, 29, 18, 30));
  await run({ ...opts, now: new Date(2026, 8, 30, 0, 5) }); await run({ ...opts, now: new Date(2026, 8, 30, 4, 5) });
  const night = listShifts(p).filter((s) => s.kind === 'night').at(-1);
  assert.match(fs.readFileSync(night.path, 'utf8'), /\nПрогоны: runs\/20260930-0005, runs\/20260930-0405\n/);
});

test('0.28.2: отказ разрешения субагенту — роль, команда и причина в отчёте прогона и заметке', async () => {
  const dir = bareProject(); const p = paths(dir);
  const started = { type: 'system', subtype: 'task_started', task_id: 'a1', tool_use_id: 't0', subagent_type: 'mcfly:developer' };
  const call = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'git merge --no-edit main' } }] } };
  const denied = { type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: 't1', agent_id: 'a1', decision_reason: '[Destructive or Unwanted Actions]' };
  const result = { type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'Permission for this action was denied by the Claude Code auto mode classifier.' }] } };
  fakeClaude(dir, { lines: [started, call, denied, denied, result, resultEvent()] });
  const r = await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async () => {}, notify: async () => {} });
  const rec = readRecord(p, r.id);
  assert.equal(rec.permission_denials, 1);
  assert.match(rec.note, /отказов разрешений: 1 \(mcfly:developer: git merge --no-edit main\)/);
  const summary = fs.readFileSync(path.join(p.runs, r.id, 'summary.md'), 'utf8');
  assert.match(summary, /## Отказы разрешений \(записал mcfly по журналу прогона\)\n- mcfly:developer: `git merge --no-edit main` — разрушительное или нежеланное действие\n/);
});

test('0.5.1: последний слот — по времени, а не по порядку в конфигурации; quota в последнем слоте — авто-ночная', async () => {
  const dir = bareProject(); const p = paths(dir);
  fakeClaude(dir, { lines: [resultEvent({ is_error: true, result: "You've hit your weekly limit" })], exitCode: 1 });
  fs.appendFileSync(path.join(dir, 'mcfly', 'config.yaml'), 'schedule:\n  slots: ["04:00", "00:00"]\n');
  await run({ projectDir: dir, mode: 'night', now: new Date(2026, 8, 29, 4, 5), log: () => {}, sleep: async () => {}, notify: async () => {} });
  assert.deepEqual(listShifts(p).map((s) => s.kind), ['day', 'night']);
});

test('0.5.2: отказы разрешений считаются в result.json и заметке прогона', async () => {
  const dir = bareProject(); const p = paths(dir);
  const denial = { type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'Permission to use Bash with command rm x has been denied.' }] } };
  fakeClaude(dir, { lines: [denial, denial, resultEvent()] });
  const r = await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async () => {}, notify: async () => {} });
  const rec = readRecord(p, r.id);
  assert.equal(rec.permission_denials, 2);
  assert.match(rec.note, /отказов разрешений: 2/);
  assert.match(fs.readFileSync(path.join(p.runs, r.id, 'events.log'), 'utf8'), /⛔ отказ разрешения: Permission to use Bash/);
});

import { finishIdeas } from '../src/runner.js';
import { cfg as cfg6 } from './helpers.js';
import { loadIdeas as li6, saveIdeas as si6, addIdea as ai6, transitionIdea as ti6 } from '../src/ideas.js';
test('0.7.0: ideas.yaml — служебный файл прогона; finishIdeas закрывает пункты заархивированных изменений', () => {
  const dir = bareProject(); const p = paths(dir);
  gitRepo(dir); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'проект');
  const d = li6(p); ai6(d, { title: 'X', benefit: 'y', source: 'team', size: 'S' }); ti6(d, 'I1', 'taken', { actor: 'bot' }); ti6(d, 'I1', 'planned', { actor: 'team', change: 'gone' }); si6(p, d);
  assert.deepEqual(finishIdeas(p, cfg6).map((x) => x.id), ['I1']);
  assert.equal(li6(p).ideas[0].status, 'done');
  recordRun(p, { id: 'r1', mode: 'day', slot: null, started_at: new Date().toISOString(), status: 'ok' }); // в настоящем прогоне mcfly/runs не пуст
  assert.equal(commitRunState(dir, 'r1', () => {}), true);
  assert.match(git(dir, 'show', '--name-only', '--format=', 'HEAD'), /mcfly\/ideas\.yaml/);
});
test('0.7.0: finishIdeas не роняет конец прогона при сбое', () => {
  const p = paths(bareProject());
  fs.writeFileSync(p.ideas, 'ideas:\n  - \n'); // пустой элемент после ручной правки
  assert.deepEqual(finishIdeas(p, cfg6), []);
});

const validateJson = (...items) => JSON.stringify({ items: items.map(([id, valid, type = 'change']) => ({ id, type, valid, issues: [] })) });

test('0.14.1: проверка планов не считает ошибкой отложенное изменение', () => {
  const v = validateVerdict(validateJson(['add-x', true], ['later', false], ['core', true, 'spec']), 1, ['later']);
  assert.equal(v.ok, true); assert.deepEqual(v.failed, []); assert.deepEqual(v.skipped, ['later']);
  assert.equal(validateNote({ available: true, ...v }), '');
});

test('0.14.1: заметка прогона называет, что не прошло проверку; отложенное в неё не попадает', () => {
  const v = validateVerdict(validateJson(['add-x', false], ['later', false], ['core', false, 'spec']), 1, ['later']);
  assert.equal(v.ok, false); assert.deepEqual(v.failed, ['add-x', 'спецификация core']);
  assert.equal(validateNote({ available: true, ...v }), 'openspec validate: ошибки в add-x, спецификация core');
  // спецификация с тем же именем, что отложенное изменение, — всё равно ошибка
  assert.equal(validateVerdict(validateJson(['later', false, 'spec']), 1, ['later']).ok, false);
});

test('0.14.1: вывод проверки не разобрать — решает код выхода, заметка без имён', () => {
  assert.equal(validateVerdict('', 0, []).ok, true);
  const v = validateVerdict('Error: boom', 1, ['later']);
  assert.equal(v.ok, false); assert.deepEqual(v.failed, []);
  assert.equal(validateNote({ available: true, ...v }), 'openspec validate: есть ошибки');
  assert.equal(validateNote({ available: false, ok: null }), '');
});

test('0.17.4: после обрыва повтор не запускается, если до конца лимита прогона останется меньше min_retry_minutes', async () => {
  for (const [pause, calls] of [[95, 1], [85, 2]]) { // max_minutes в заготовке — 120
    const dir = bareProject(); const p = paths(dir);
    const fake = fakeClaudeSeq(dir, [noAccess, { lines: [resultEvent()] }], { config: `  network_retry_minutes: ${pause}\n  min_retry_minutes: 30\n` });
    const waits = [];
    const r = await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async (ms) => { waits.push(ms); }, notify: async () => {} });
    assert.equal(fake.calls(), calls, `пауза ${pause}`);
    const events = fs.readFileSync(path.join(p.runs, r.id, 'events.log'), 'utf8');
    if (calls === 1) {
      assert.equal(r.status, 'network'); assert.deepEqual(waits, []);
      assert.match(events, /↻ повтор не запущен: после паузы до конца лимита прогона осталось бы 25 мин \(меньше 30\)/);
      assert.match(readRecord(p, r.id).note, /повтор не запущен/);
    } else { assert.equal(r.status, 'ok'); assert.deepEqual(waits, [pause * 60_000]); }
  }
});

test('0.29.11 (F93): Mac уснул посреди ответа — счёт в result.json, заметка с питанием, итог называет сон', async () => {
  const dir = bareProject(); const p = paths(dir);
  const sleptLine = { type: 'assistant', message: { content: [{ type: 'text', text: 'API Error: Your computer went to sleep mid-response. The response above may be incomplete.' }] } };
  const quoted = { type: 'user', message: { content: [{ type: 'tool_result', content: 'grep: Your computer went to sleep mid-response' }] } };
  fakeClaude(dir, { lines: [sleptLine, quoted, sleptLine, resultEvent()] });
  const powerRun = (bin) => (bin === 'pmset' ? "Now drawing from 'Battery Power'\n" : null);
  const r = await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async () => {}, notify: async () => {}, powerRun });
  const rec = readRecord(p, r.id);
  assert.equal(rec.slept, 2, 'строка из вывода инструмента не считается');
  if (process.platform === 'darwin') assert.match(rec.note, /Mac засыпал во время прогона \(2 раз, питание от аккумулятора\)/);
  else assert.match(rec.note, /Mac засыпал во время прогона \(2 раз\)/);
  assert.match(finishText({ project: 'demo' }, rec), /прошёл успешно, .*\. Mac засыпал во время прогона — подключите зарядку\.$/);
});

test('0.29.15 (F97): Mac спал между ответами Claude — минуты сна из журнала системы в result.json и в итоге', { skip: process.platform !== 'darwin' }, async () => {
  const dir = bareProject(); const p = paths(dir);
  let from = 0;
  const stamp = (ms) => `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')} +0000`;
  // Сон начался до старта, проснулся «через 10 минут»: внутри секундного прогона — 0; журнал с таким сном заметки не даёт
  const powerRun = (bin, args) => (args[1] === 'log' ? `${stamp(from - 600_000)} Sleep  \tEntering Sleep state\n${stamp(from - 1000)} Wake  \tWake from Deep Idle\n` : "Now drawing from 'Battery Power'\n");
  fakeClaude(dir, { lines: [resultEvent()] }); from = Date.now();
  const r = await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async () => {}, notify: async () => {}, powerRun });
  const rec = readRecord(p, r.id);
  assert.equal(rec.slept_minutes, undefined); assert.doesNotMatch(rec.note, /засыпал/);
  const cfg = { project: 'demo' }; const base = { slot: '05:00', duration_ms: 66 * 60_000, started_at: new Date().toISOString(), slept_minutes: 64, attempts: 1 };
  assert.equal(sleepNote(0, true, 64), 'Mac засыпал во время прогона (проспал 64 мин, питание от аккумулятора)');
  assert.match(finishText(cfg, { ...base, status: 'ok' }), /прошёл успешно, .*\. Mac засыпал во время прогона \(проспал 64 мин\) — подключите зарядку\.$/);
  assert.match(finishText(cfg, { ...base, status: 'timeout', note: sleepNote(0, true, 64) }), /Mac работал от аккумулятора и засыпал/);
  assert.match(finishText(cfg, { ...base, status: 'network' }), /не было связи с Claude.*проспал 64 мин/);
});

test('0.29.11 (F93): итог прогона, вставшего по времени из-за сна Mac', () => {
  const base = { status: 'timeout', slot: '02:00', duration_ms: 3 * 3600_000, started_at: new Date().toISOString() };
  const cfg = { project: 'demo' };
  assert.match(finishText(cfg, base), /не уложился в отведённое время\. Незаконченное/);
  const batt = finishText(cfg, { ...base, slept: 1, note: `exit 143; ${sleepNote(1, true)}` });
  assert.match(batt, /Mac работал от аккумулятора и засыпал во время прогона — работа шла урывками/);
  assert.match(batt, /Подключите зарядку/);
  assert.match(finishText(cfg, { ...base, slept: 3, note: sleepNote(3, null) }), /: Mac засыпал во время прогона/);
});

test('0.29.12 (F94): заглушка Purpose после архивации названа в проверке планов', () => {
  const out = JSON.stringify({ items: [
    { id: 'app-backup', type: 'spec', valid: false, issues: [{ level: 'WARNING', path: 'overview', message: 'Purpose section is still a placeholder rather than a Purpose anyone wrote' }] },
    { id: 'app-core', type: 'spec', valid: false, issues: [{ level: 'ERROR', message: 'Requirement must have at least one scenario' }] },
  ] });
  const v = validateVerdict(out, 1);
  assert.deepEqual(v.failed, ['спецификация app-backup (заглушка Purpose после архивации — заполнить)', 'спецификация app-core']);
  assert.match(validateNote({ available: true, ...v }), /заглушка Purpose после архивации/);
});

const LAPTOP = { battery: "Now drawing from 'Battery Power'\n", ac: "Now drawing from 'AC Power'\n" };
const fakePower = ({ source = 'battery', lid = 'Yes' } = {}) => (bin, args) => (bin === 'ioreg' ? `"AppleClamshellState" = ${lid}\n` : args[1] === 'batt' ? LAPTOP[source] : '');
const onMac = { skip: process.platform !== 'darwin' };

test('0.30.1 (F102): на аккумуляторе с закрытой крышкой прогон не стартует — запись, сообщение, лок снят', onMac, async () => {
  const dir = bareProject(); const p = paths(dir);
  const { envFile } = fakeClaude(dir, { lines: [resultEvent()] }); const sent = [];
  const r = await run({ projectDir: dir, mode: 'day', log: () => {}, notify: async (t) => { sent.push(t); }, powerRun: fakePower() });
  assert.equal(r.status, 'missed'); assert.equal(fs.existsSync(envFile), false, 'claude не запускался');
  assert.match(readMetrics(p).at(-1).note, /аккумулятор.*крышк/);
  assert.equal(sent.length, 1); assert.match(sent[0], /не запущен.*аккумулятора.*крышк.*Подключите зарядку/);
  assert.equal(fs.existsSync(p.lock), false);
});
test('0.30.1 (F102): аккумулятор с открытой крышкой и закрытая крышка на зарядке старту не мешают', onMac, async () => {
  for (const power of [{ lid: 'No' }, { source: 'ac' }]) {
    const dir = bareProject(); fakeClaude(dir, { lines: [resultEvent()] });
    assert.equal((await run({ projectDir: dir, mode: 'day', log: () => {}, notify: async () => {}, powerRun: fakePower(power) })).status, 'ok');
  }
});
test('0.30.1 (F102): Mac проспал полчаса — прогон остановлен, повтора нет, итог просит зарядку', onMac, async () => {
  const dir = bareProject(); const p = paths(dir);
  const { script } = fakeClaude(dir, { lines: [] });
  fs.writeFileSync(script, '#!/bin/sh\nexec sleep 20\n', { mode: 0o755 });
  let shift = 0; const clock = () => Date.now() + (shift += 16 * 60_000); // каждая проверка — после 16 минут сна
  const sent = []; const attempts = [];
  const r = await run({ projectDir: dir, mode: 'day', log: () => {}, sleep: async () => {}, notify: async (t) => { sent.push(t); }, beforeAttempt: (n) => attempts.push(n),
    powerRun: fakePower({ lid: 'No' }), sleepGuard: { clock, intervalMs: 20 } });
  const rec = readRecord(p, r.id);
  assert.equal(rec.status, 'timeout'); assert.equal(rec.stopped_asleep, true); assert.deepEqual(attempts, [1]);
  assert.ok(rec.duration_ms < 15_000, 'не ждёт конца лимита');
  assert.match(rec.note, /Mac спит: проспал \d+ мин/);
  assert.match(sent[0], /остановлен через .*: Mac спал.*Подключите зарядку и откройте крышку/); assert.doesNotMatch(sent[0], /не уложил/);
});

test('0.30.3 (F104): ночной слот ждёт, пока соседний прогон снимет блокировку, и состоится', async () => {
  const dir = bareProject(); const p = paths(dir); const other = liveProcess(true);
  try {
    fakeClaude(dir, { lines: [resultEvent()] }); lockBy(p, other.pid); let waits = 0;
    const r = await run({ projectDir: dir, mode: 'night', now: new Date(2026, 8, 29, 0, 5), log: () => {}, notify: async () => {}, powerRun: () => null,
      sleep: async () => { if (++waits === 3) fs.unlinkSync(p.lock); } });
    assert.equal(r.status, 'ok'); assert.equal(waits, 3);
    assert.equal(readMetrics(p).filter((x) => x.status === 'locked').length, 0);
  } finally { other.kill(); }
});
test('0.30.3 (F104): блокировку не сняли за две минуты — «шёл другой прогон»; дневной запуск не ждёт', async () => {
  const dir = bareProject(); const p = paths(dir); const other = liveProcess(true);
  try {
    fakeClaude(dir, { lines: [resultEvent()] }); lockBy(p, other.pid); let waited = 0;
    const go = (mode, dryRun = false) => run({ projectDir: dir, mode, dryRun, now: new Date(2026, 8, 29, 0, 5), log: () => {}, powerRun: () => null, sleep: async (ms) => { waited += ms; } });
    assert.equal((await go('night')).status, 'locked'); assert.equal(waited, 120_000);
    waited = 0; assert.equal((await go('day')).status, 'locked'); assert.equal((await go('night', true)).status, 'locked'); assert.equal(waited, 0);
    assert.ok(fs.existsSync(p.lock));
  } finally { other.kill(); }
});
test('0.31.8: отклонённое владельцем изменение проверку планов прогона не валит; одобренное с ошибкой — валит', async () => {
  const { uncheckedNames } = await import('../src/runner.js');
  const dir = bareProject(); const p = paths(dir); const meta = (approval, more = {}) => ({ meta: { schema: 'spec-driven', mcfly: { approval, ...more } } });
  addChange(dir, 'no-x', meta('rejected')); addChange(dir, 'yes-y', meta('approved')); addChange(dir, 'wait-z', meta('pending')); addChange(dir, 'later', meta('approved', { paused_until: '2099-01-01' }));
  assert.deepEqual(uncheckedNames(p).sort(), ['later', 'no-x']);
});
