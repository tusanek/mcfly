import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { doctor } from '../src/doctor.js'; import { GUARD_DENY, WORKTREE_DENY } from '../src/init.js';
import { bareProject, tmpDir, fakeScutil, trustProject } from './helpers.js';

/** Проект, у которого в конфигурации свой claude и свой агент лида. */
function projectWithOwnClaude() {
  const dir = bareProject();
  const script = path.join(tmpDir('doctor-claude-'), 'claude.sh');
  fs.writeFileSync(script, `#!/bin/sh
case "$1" in
  --version) echo "9.9.9 (Fake Claude)" ;;
  auth) echo '{"loggedIn": true}' ;;
  *) echo '{"type":"result","is_error":false,"result":"ок"}' ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'mcfly', 'config.yaml'), `project: demo\nrun:\n  claude_bin: ${script}\n  lead_agent: team:boss\n`);
  trustProject(dir);
  return dir;
}
test('doctor проверяет claude из run.claude_bin и агента из run.lead_agent', () => {
  const checks = doctor({ projectDir: projectWithOwnClaude(), probe: true, log: () => {} });
  const ok = (label) => checks.some((c) => c.ok && c.label.startsWith(label));
  assert.ok(ok('claude 9.9.9 (Fake Claude)'), JSON.stringify(checks.map((c) => c.label)));
  assert.ok(ok('claude CLI авторизован'));
  assert.ok(ok('пробный запуск claude -p с агентом team:boss'));
});

test('doctor проверяет VPN-сервис из run.vpn_service', () => {
  const vpn = fakeScutil({ service: 'Sota Connect' });
  const dir = bareProject();
  fs.writeFileSync(path.join(dir, 'mcfly', 'config.yaml'), `project: demo\nrun:\n  vpn_service: Sota Connect\n  scutil_bin: ${vpn.script}\n`);
  trustProject(dir);
  assert.ok(doctor({ projectDir: dir, log: () => {} }).some((c) => c.ok && /VPN «Sota Connect»: Connected/.test(c.label)));
  fs.writeFileSync(path.join(dir, 'mcfly', 'config.yaml'), `project: demo\nrun:\n  vpn_service: Опечатка\n  scutil_bin: ${vpn.script}\n`);
  trustProject(dir);
  assert.ok(doctor({ projectDir: dir, log: () => {} }).some((c) => !c.ok && /VPN «Опечатка»/.test(c.label)));
});

test('doctor предупреждает об устаревших запретах Write(...) в .claude/settings.json', () => {
  const dir = bareProject();
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  const file = path.join(dir, '.claude', 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ permissions: { deny: ['Edit(./.env)', 'Write(./.env)'] } }));
  assert.ok(doctor({ projectDir: dir, log: () => {} }).some((c) => !c.ok && /Write/.test(c.label) && /mcfly init/.test(c.hint)));
  fs.writeFileSync(file, JSON.stringify({ permissions: { deny: ['Edit(./.env)'] } }));
  assert.ok(!doctor({ projectDir: dir, log: () => {} }).some((c) => !c.ok && /Write/.test(c.label)));
});

test('0.22.0: doctor не запускает неподтверждённый claude_bin и говорит про mcfly trust', () => {
  const dir = bareProject(); const mark = path.join(tmpDir(), 'ran'); const script = path.join(tmpDir(), 'claude.sh');
  fs.writeFileSync(script, `#!/bin/sh\ntouch "${mark}"\necho 1.0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'mcfly', 'config.yaml'), `project: demo\nrun:\n  claude_bin: ${script}\n`);
  const checks = doctor({ projectDir: dir, probe: false, log: () => {} });
  assert.equal(fs.existsSync(mark), false);
  assert.ok(checks.some((c) => !c.ok && /mcfly trust/.test(c.hint)));
});

test('doctor просит mcfly init, если в .claude/settings.json нет запретов //** на .env (0.29.4)', () => {
  const dir = bareProject();
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  const file = path.join(dir, '.claude', 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ permissions: { deny: ['Read(./.env)'] } }));
  assert.ok(doctor({ projectDir: dir, log: () => {} }).some((c) => !c.ok && c.label.includes('Read(//**/.env)') && /mcfly init/.test(c.hint)));
  fs.writeFileSync(file, JSON.stringify({ permissions: { deny: [...GUARD_DENY, ...WORKTREE_DENY] } }));
  assert.ok(!doctor({ projectDir: dir, log: () => {} }).some((c) => !c.ok && c.label.includes('нет запретов')));
});

test('doctor просит mcfly init, если нет запрета git worktree remove --force (0.29.10)', () => {
  const dir = bareProject();
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: GUARD_DENY } }));
  const bad = doctor({ projectDir: dir, log: () => {} }).filter((c) => !c.ok && c.label.includes('нет запретов'));
  assert.equal(bad.length, 1, JSON.stringify(bad));
  assert.ok(bad[0].label.includes('worktree remove') && /незакоммиченной/.test(bad[0].label) && /mcfly init/.test(bad[0].hint));
});
