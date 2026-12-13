// 0.28.4 (F16, F81): mcfly ideas edit — правка текста пункта; в прогоне только своего, заведённого в этом же прогоне
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { paths } from '../src/state.js';
import { loadIdeas, saveIdeas } from '../src/ideas.js';
import { bareProject } from './helpers.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'mcfly');
const cli = (args, cwd, env = {}) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: { ...process.env, MCFLY_PROJECT_DIR: '', MCFLY_RUN_ID: '', ...env } });

function project() {
  const dir = bareProject(); const p = paths(dir);
  fs.writeFileSync(path.join(dir, 'mcfly', 'config.yaml'), 'project: demo\n');
  const at = new Date().toISOString();
  saveIdeas(p, { ideas: [
    { id: 'I1', title: 'Свой пункт этого прогона', benefit: 'неточно', how: 'старое', source: 'team', size: 'S', status: 'proposed', created_at: at, run_id: 'r2' },
    { id: 'I2', title: 'Пункт прошлого прогона', benefit: 'x', source: 'team', size: 'S', status: 'proposed', created_at: at, run_id: 'r1' },
    { id: 'I3', title: 'Взятый пункт', benefit: 'x', source: 'team', size: 'S', status: 'taken', created_at: at, run_id: 'r2' },
    { id: 'I4', title: 'Сделанный пункт', benefit: 'x', source: 'team', size: 'S', status: 'done', created_at: at, run_id: '' },
  ] });
  return { dir, p };
}

test('ideas edit в прогоне: свой пункт этого прогона правится, чужой, взятый и сделанный — нет', () => {
  const { dir, p } = project(); const inRun = { MCFLY_RUN_ID: 'r2' };
  const ok = cli(['ideas', 'edit', 'I1', '--how', 'новое', '--benefit', 'точнее', '--size', 'M'], dir, inRun);
  assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /I1: поправлено — benefit, how, size/);
  const i1 = loadIdeas(p).ideas.find((x) => x.id === 'I1');
  assert.deepEqual([i1.how, i1.benefit, i1.size, i1.status], ['новое', 'точнее', 'M', 'proposed']); assert.ok(i1.edited_at);
  for (const id of ['I2', 'I3']) assert.match(cli(['ideas', 'edit', id, '--how', 'y'], dir, inRun).stderr, /в прогоне правится только пункт «в списке», заведённый в этом же прогоне/);
  assert.match(cli(['ideas', 'edit', 'I1', '--size', 'XL'], dir, inRun).stderr, /Неизвестный размер "XL"/);
  assert.match(cli(['ideas', 'edit', 'I1', '--title', 'Пункт прошлого прогона'], dir, inRun).stderr, /Такое предложение уже есть: I2/);
  assert.match(cli(['ideas', 'edit', 'I1', '--how', 'новое'], dir, inRun).stderr, /нечего менять/);
});

test('ideas edit вне прогона: владелец правит и взятый пункт, решённый — нет', () => {
  const { dir, p } = project();
  assert.equal(cli(['ideas', 'edit', 'I3', '--title', 'Взятый пункт, точнее'], dir).status, 0);
  assert.equal(loadIdeas(p).ideas.find((x) => x.id === 'I3').title, 'Взятый пункт, точнее');
  assert.match(cli(['ideas', 'edit', 'I4', '--how', 'y'], dir).stderr, /пункт решён \(«[^»]+»\) — решённое не правится/);
  assert.match(cli(['ideas', 'edit', 'I9', '--how', 'y'], dir).stderr, /такого предложения нет/);
});
