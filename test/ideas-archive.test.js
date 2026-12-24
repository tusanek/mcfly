// 0.27.0 (F77): архив решённых пунктов списка предложений — mcfly/ideas-archive.yaml
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { paths } from '../src/state.js';
import { loadIdeas, saveIdeas, addIdea, archiveIdeas, archivable, nextIdeaId, findIdea, findAnyIdea, transitionIdea } from '../src/ideas.js';
import { finishIdeas } from '../src/runner.js';
import { parseConfig } from '../src/config.js';
import { bareProject } from './helpers.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'mcfly');
const cli = (args, cwd) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: { ...process.env, MCFLY_PROJECT_DIR: '', MCFLY_RUN_ID: '' } });
const NOW = new Date('2026-12-10T12:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

/** Проект со списком: I1 сделан 30 дней назад, I2 отклонён 20 дней назад, I3 сделан вчера, I4 в списке. */
function project() {
  const dir = bareProject(); const p = paths(dir);
  const ideas = [
    { id: 'I1', title: 'Утренний план одним сообщением', benefit: 'x', source: 'team', size: 'S', status: 'done', created_at: daysAgo(40), decided_at: daysAgo(30), change: 'morning-plan' },
    { id: 'I2', title: 'Вечерний разговор голосом', benefit: 'x', source: 'team', size: 'M', status: 'rejected', created_at: daysAgo(25), decided_at: daysAgo(20), reject_note: 'не нужно' },
    { id: 'I3', title: 'Перенос дела на завтра', benefit: 'x', source: 'team', size: 'S', status: 'done', created_at: daysAgo(5), decided_at: daysAgo(1) },
    { id: 'I4', title: 'Сводка недели роликом', benefit: 'x', source: 'team', size: 'L', status: 'proposed', created_at: daysAgo(50) },
  ];
  saveIdeas(p, { ideas });
  return { dir, p };
}

test('archivable: сделанные и отклонённые, решённые раньше порога; 0 дней — ничего', () => {
  const { p } = project(); const d = loadIdeas(p);
  assert.deepEqual(archivable(d, 14, NOW).map((x) => x.id), ['I1', 'I2']);
  assert.deepEqual(archivable(d, 0, NOW), []);
  assert.deepEqual(archivable(d, 60, NOW), [], 'старый, но не решённый пункт (I4) не уходит');
});

test('archiveIdeas: пункты переезжают в архив, номера, повторы и показ видят архив, решения — нет', () => {
  const { p } = project(); const d = loadIdeas(p);
  assert.deepEqual(archiveIdeas(p, d, 14, NOW).map((x) => x.id), ['I1', 'I2']);
  const again = loadIdeas(p);
  assert.deepEqual(again.ideas.map((x) => x.id), ['I3', 'I4']);
  assert.deepEqual(again.archived.map((x) => x.id), ['I1', 'I2']);
  assert.ok(fs.existsSync(p.ideasArchive));
  assert.equal(archiveIdeas(p, again, 14, NOW).length, 0, 'повтор ничего не переносит');
  // номер нового пункта — после архивного максимума
  const dd = { ideas: [], archived: [{ id: 'I9', title: 't', status: 'done' }] };
  assert.equal(nextIdeaId(dd), 'I10');
  // повтор слово в слово и пересказ сделанного — и по архиву
  assert.throws(() => addIdea(again, { title: 'утренний план одним сообщением', benefit: 'y', source: 'owner-note', size: 'S' }), /уже есть: I1 \(сделано, в архиве\)/);
  assert.throws(() => addIdea(again, { title: 'План утренний одним сообщением сразу', benefit: 'y', source: 'team', size: 'S' }), /Похоже на уже заведённое: I1/);
  // пункт архива показывается, но решения его не меняют
  assert.equal(findIdea(again, 'I1'), null);
  assert.equal(findAnyIdea(again, 'i1').id, 'I1');
  assert.equal(transitionIdea(again, 'I2', 'proposed', { actor: 'session' }).error, 'такого предложения нет');
});

test('испорченный архив — ошибка списка: номера без него могли бы совпасть', () => {
  const { p } = project();
  fs.writeFileSync(p.ideasArchive, 'ideas: [oops\n');
  const d = loadIdeas(p);
  assert.match(d.error, /mcfly\/ideas-archive\.yaml/);
  assert.throws(() => archiveIdeas(p, d, 14, NOW), /не трогаю/);
});

test('ideas.archive_days: по умолчанию 14, 0 — выключено, отрицательное — ошибка настроек', () => {
  assert.equal(parseConfig('project: x\n').ideas.archive_days, 14);
  assert.doesNotThrow(() => parseConfig('project: x\nideas:\n  archive_days: 0\n'));
  assert.throws(() => parseConfig('project: x\nideas:\n  archive_days: -1\n'), /archive_days/);
});

test('конец прогона переносит решённые старше ideas.archive_days; 0 — не трогает', () => {
  const cfg = parseConfig('project: x\n');
  const { p } = project(); const info = {};
  // decided_at пунктов — относительно 10.12.2026; конец прогона считает от текущего времени, оба старше 14 дней
  finishIdeas(p, cfg, info);
  assert.ok(info.archived >= 2, `перенесено ${info.archived}`);
  assert.ok(loadIdeas(p).archived.some((x) => x.id === 'I1'));
  const off = project(); const info2 = {};
  finishIdeas(off.p, parseConfig('project: x\nideas:\n  archive_days: 0\n'), info2);
  assert.equal(info2.archived, 0); assert.ok(!fs.existsSync(off.p.ideasArchive));
});

test('mcfly ideas archive, list --like/--archived и show находят архивные пункты', () => {
  const { dir } = project();
  const dry = cli(['ideas', 'archive', '--days', '14', '--dry-run'], dir);
  assert.equal(dry.status, 0, dry.stderr); assert.match(dry.stdout, /Ушло бы в архив: \d+ .*I1, I2/);
  const r = cli(['ideas', 'archive', '--days', '14'], dir);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /В архив \(mcfly\/ideas-archive\.yaml\): \d+/);
  assert.equal(cli(['ideas', 'archive', '--days', '0'], dir).status, 1);
  const list = cli(['ideas', 'list', '--short'], dir).stdout;
  assert.doesNotMatch(list, /^I1 /m); assert.match(list, /В архиве ещё \d+ решённы[йх] пункт(а|ов)?: mcfly ideas list --archived/);
  assert.doesNotMatch(cli(['ideas', 'list', '--status', 'proposed'], dir).stdout, /В архиве/, 'подсказка — только когда ищут решённые');
  assert.match(cli(['ideas', 'list', '--like', 'утренний план', '--short'], dir).stdout, /^I1 \[сделано, в архиве\] Утренний план/m);
  assert.match(cli(['ideas', 'list', '--archived', '--status', 'rejected', '--short'], dir).stdout, /^I2 \[отклонено, в архиве\]/m);
  const show = cli(['ideas', 'show', 'I2'], dir);
  assert.equal(show.status, 0, show.stderr); assert.match(show.stdout, /Причина отказа: не нужно[\s\S]*В архиве: mcfly\/ideas-archive\.yaml/);
});
