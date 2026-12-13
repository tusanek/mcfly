import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { renderTemplate, buildLeadPrompt, MCFLY_ROOT } from '../src/prompt.js';
import { paths } from '../src/state.js';
import { cfg, bareProject } from './helpers.js';
import { exists } from '../src/util.js';

test('renderTemplate подставляет и очищает неизвестные', () => {
  assert.equal(renderTemplate('a {{X}} {{Y}}', { X: 1 }), 'a 1 ');
});
test('buildLeadPrompt содержит id, дедлайн и контекст', () => {
  const p = paths(bareProject());
  const text = buildLeadPrompt({ cfg, p, runId: '20260929-0000', mode: 'night', deadline: new Date(2026, 8, 29, 3, 0), context: 'КОНТЕКСТ-МАРКЕР' });
  assert.match(text, /20260929-0000/); assert.match(text, /2026-09-29 03:00/); assert.match(text, /КОНТЕКСТ-МАРКЕР/); assert.match(text, /mcfly\/runs\/20260929-0000/);
  assert.ok(!/\{\{\w+\}\}/.test(text), 'все плейсхолдеры подставлены');
});
test('шаблоны на месте', () => {
  for (const f of ['config.yaml', 'progress.md', 'answers.md', 'ideas.yaml', 'env.example', 'settings.json', 'CLAUDE.snippet.md', 'mcp.tracker.json']) assert.ok(exists(path.join(MCFLY_ROOT, 'templates', f)), f);
});

test('0.7.0: buildLeadPrompt с ideas — шаг «Предложения», план только по взятым', () => {
  const p = paths(bareProject());
  const c = { ...cfg, ideas: { ...cfg.ideas, backlog: 'SHARED-UNDERSTANDING.md §4.1' } };
  const text = buildLeadPrompt({ cfg: c, p, runId: 'r', mode: 'day', deadline: new Date(), context: '' });
  for (const s of ['mcfly ideas add', 'mcfly approval request <имя> --category spec --idea <Iн>', '## Простыми словами', 'новые изменения сами не планируй', 'с `mcfly.idea` не перерабатывай',
    'до 2 новых пунктов', 'до 4 пунктов', '10 %', '25 %', 'меньше 20 минут', 'не меньше 30 минут', 'SHARED-UNDERSTANDING.md §4.1', 'вне потолка']) assert.ok(text.includes(s), s);
  assert.ok(!/\{\{\w+\}\}/.test(text), 'все плейсхолдеры подставлены');
});
test('0.7.0: buildLeadPrompt с ideas.enabled false — прежний шаг 2b, без шага «Предложения»', () => {
  const p = paths(bareProject());
  const text = buildLeadPrompt({ cfg: { ...cfg, ideas: { ...cfg.ideas, enabled: false } }, p, runId: 'r', mode: 'day', deadline: new Date(), context: '' });
  assert.ok(text.includes('b. Нет → планирование: субагент mcfly:planner'));
  assert.ok(!text.includes('mcfly ideas add'));
  assert.ok(!/\{\{\w+\}\}/.test(text));
});
test('0.7.0: шаг 1 промпта не велит перерабатывать отклонённые планы по пунктам', () => {
  const text = buildLeadPrompt({ cfg, p: paths(bareProject()), runId: 'r', mode: 'day', deadline: new Date(), context: '' });
  const step1 = text.split('\n').find((l) => l.startsWith('1. Ответы человека.'));
  assert.match(step1, /кроме изменений с `mcfly\.idea`/);
});

test('0.8.3: запас планов — plan_ahead в шагах 2a и 2b, порядок через --priority', () => {
  const p = paths(bareProject());
  const one = buildLeadPrompt({ cfg, p, runId: 'r', mode: 'day', deadline: new Date(), context: '' });
  assert.ok(one.includes('пока запас планов не станет 1 (запас'), 'по умолчанию 2a — один план, как раньше');
  assert.ok(one.includes(`запас планов не станет ${cfg.limits.max_changes_per_run} (запас`), '2b — не меньше max_changes_per_run, как раньше');
  const three = buildLeadPrompt({ cfg: { ...cfg, ideas: { ...cfg.ideas, plan_ahead: 3 } }, p, runId: 'r', mode: 'day', deadline: new Date(), context: '' });
  assert.ok(three.includes('в него не входят); перед каждым новым планом'));
  assert.ok(three.includes('в него не входят; перед каждым новым планом — не меньше 30') && three.includes('запас планов не станет 3 (запас'));
  for (const s of ['`--priority` больше', 'делается после <имя>', 'не входит в лимит изменений']) assert.ok(three.includes(s), s);
  assert.ok(!three.includes('по одному из них'));
  assert.ok(!/\{\{\w+\}\}/.test(three));
});
