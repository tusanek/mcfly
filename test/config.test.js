import test from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig, DEFAULT_CONFIG, autoDefault } from '../src/config.js';
import { paths } from '../src/state.js';

test('пустой конфиг даёт дефолты', () => {
  const cfg = parseConfig('');
  assert.deepEqual(cfg.schedule.slots, ['00:00', '04:00']);
  assert.equal(cfg.run.permission_mode, 'auto');
  assert.equal(cfg.escalation.categories.prod.auto_default, false);
});
test('частичный конфиг сливается с дефолтами', () => {
  const cfg = parseConfig('project: demo\nschedule:\n  slots: ["01:00"]\nrun:\n  max_minutes: 60\n');
  assert.equal(cfg.project, 'demo');
  assert.deepEqual(cfg.schedule.slots, ['01:00']);
  assert.equal(cfg.schedule.tolerance_minutes, DEFAULT_CONFIG.schedule.tolerance_minutes);
  assert.equal(cfg.run.max_minutes, 60);
});
test('валидация ловит ошибки', () => {
  assert.throws(() => parseConfig('schedule:\n  slots: ["1:00"]\n'), /слот/);
  assert.throws(() => parseConfig('run:\n  permission_mode: yolo\n'), /permission_mode/);
});
test('paths строит пути состояния', () => {
  const p = paths('/tmp/proj');
  assert.equal(p.config, '/tmp/proj/mcfly/config.yaml');
  assert.equal(p.openspecChanges, '/tmp/proj/openspec/changes');
});
test('autoDefault: неизвестная категория и унаследованные ключи объекта сами не решают', () => {
  const cfg = parseConfig('');
  assert.equal(autoDefault(cfg, 'spec'), true); assert.equal(autoDefault(cfg, 'prod'), false);
  assert.equal(autoDefault(cfg, 'production'), false); assert.equal(autoDefault(cfg, 'toString'), false);
});
test('ideas: значения по умолчанию и проверки', () => {
  assert.deepEqual(parseConfig('project: x\n').ideas, { enabled: true, backlog: '', per_run: 2, per_idle_run: 4, show: 7, research: true, plan_ahead: 1, fast_sizes: [], fast_edits: false, archive_days: 14, paused: {}, cards_per_run: 10 });
  assert.throws(() => parseConfig('ideas:\n  cards_per_run: -1\n'), /ideas\.cards_per_run/);
  assert.throws(() => parseConfig('ideas:\n  show: 0\n'), /ideas\.show/);
  assert.throws(() => parseConfig('ideas:\n  per_run: -1\n'), /ideas\.per_run/);
  assert.throws(() => parseConfig('ideas:\n  enabled: "да"\n'), /ideas\.enabled/);
});

test('0.8.3: ideas.plan_ahead — по умолчанию 1, целое от 1', () => {
  assert.equal(parseConfig('project: x\n').ideas.plan_ahead, 1);
  assert.equal(parseConfig('project: x\nideas:\n  plan_ahead: 3\n').ideas.plan_ahead, 3);
  assert.throws(() => parseConfig('project: x\nideas:\n  plan_ahead: 0\n'), /ideas\.plan_ahead/);
});
