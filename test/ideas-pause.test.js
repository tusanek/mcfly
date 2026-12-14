// 0.28.0: темы на паузе — ideas.paused в config.yaml и пометка paused у пунктов «в списке»
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { paths } from '../src/state.js';
import { loadIdeas, saveIdeas, addIdea, visibleIdeas, ideasBrief, isPaused, pauseIdeas, unpauseIdeas, transitionIdea, openIdeas } from '../src/ideas.js';
import { parseConfig } from '../src/config.js';
import { buildContext } from '../src/context.js';
import { buildLeadPrompt } from '../src/prompt.js';
import { ideasView } from '../src/overview.js';
import { cfg as baseCfg, bareProject } from './helpers.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'mcfly');
const cli = (args, cwd, env = {}) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: { ...process.env, MCFLY_PROJECT_DIR: '', MCFLY_RUN_ID: '', ...env } });
const REASON = 'понимание фраз — после мини-приложения';
const withPause = (paused = { phrases: REASON }) => ({ ...baseCfg, ideas: { ...baseCfg.ideas, enabled: true, paused } });

/** Список: I1 и I2 в списке, I3 взят, I4 в списке. */
function project(config = `project: demo\nideas:\n  paused:\n    phrases: "${REASON}"\n`) {
  const dir = bareProject(); const p = paths(dir);
  fs.writeFileSync(path.join(dir, 'mcfly', 'config.yaml'), config);
  const at = new Date().toISOString();
  saveIdeas(p, { ideas: [
    { id: 'I1', title: 'Записать замер фразой целиком', benefit: 'x', source: 'team', size: 'M', status: 'proposed', created_at: at },
    { id: 'I2', title: 'Кнопка выбора дня в карточке', benefit: 'x', source: 'team', size: 'S', status: 'proposed', created_at: at },
    { id: 'I3', title: 'Экран недели', benefit: 'x', source: 'team', size: 'S', status: 'taken', created_at: at },
    { id: 'I4', title: 'Спросить вес фразой', benefit: 'x', source: 'team', size: 'S', status: 'proposed', created_at: at },
  ] });
  return { dir, p };
}

test('config: ideas.paused — ключ латиницей и причина строкой; пусто — тем нет', () => {
  assert.deepEqual(parseConfig('project: demo\n').ideas.paused, {});
  assert.deepEqual(parseConfig('project: demo\nideas:\n  paused:\n').ideas.paused, {});
  assert.equal(parseConfig(`project: demo\nideas:\n  paused:\n    phrases: "${REASON}"\n`).ideas.paused.phrases, REASON);
  assert.throws(() => parseConfig('project: demo\nideas:\n  paused: [phrases]\n'), /ideas\.paused/);
  assert.throws(() => parseConfig('project: demo\nideas:\n  paused:\n    Фразы: "x"\n'), /ideas\.paused/);
  assert.throws(() => parseConfig('project: demo\nideas:\n  paused:\n    phrases: ""\n'), /ideas\.paused/);
});

test('pauseIdeas: только пункты «в списке» и только тема из настройки; ошибка в одном — не меняется ничего', () => {
  const { p } = project(); const cfg = withPause(); const d = loadIdeas(p);
  assert.match(pauseIdeas(d, cfg, 'voice', ['I1']).error, /темы «voice» нет в ideas\.paused.*есть: phrases/);
  assert.match(pauseIdeas(d, cfg, 'phrases', ['I1', 'I3']).error, /I3: на паузу ставится пункт «в списке» \(сейчас: взято\)/);
  assert.equal(d.ideas[0].paused, undefined, 'I1 не помечен: ошибка в I3');
  assert.match(pauseIdeas(d, cfg, 'phrases', ['I9']).error, /I9: такого предложения нет/);
  const r = pauseIdeas(d, cfg, 'phrases', ['I1', 'i4']);
  assert.equal(r.error, null); assert.deepEqual(r.done.map((x) => x.id), ['I1', 'I4']);
  assert.ok(isPaused(d.ideas[0], cfg));
  assert.ok(!isPaused(d.ideas[0], withPause({})), 'тему убрали из настройки — пункт снова в списке');
});

test('пункты на паузе: не на экране, не в счёте, не в сводке; убрали тему — вернулись как были', () => {
  const { p } = project(); const cfg = withPause(); const d = loadIdeas(p);
  pauseIdeas(d, cfg, 'phrases', ['I1', 'I4']); saveIdeas(p, d);
  assert.deepEqual(visibleIdeas(d, 10, cfg).proposed.map((x) => x.id), ['I2']);
  assert.equal(ideasBrief(p, cfg).proposed, 1);
  const screen = ideasView(p, cfg).join('\n');
  assert.ok(!screen.includes('Записать замер фразой') && !screen.includes('Спросить вес'), 'пунктов на паузе на экране нет');
  assert.ok(!/пауз/i.test(screen), 'и строки о паузе нет — решение владельца');
  const free = withPause({});
  assert.deepEqual(visibleIdeas(d, 10, free).proposed.map((x) => x.id).sort(), ['I1', 'I2', 'I4']);
  assert.equal(ideasBrief(p, free).proposed, 3);
});

test('пометка снимается по номерам, по теме и при решении по пункту', () => {
  const { p } = project(); const cfg = withPause(); const d = loadIdeas(p);
  pauseIdeas(d, cfg, 'phrases', ['I1', 'I4']);
  assert.deepEqual(unpauseIdeas(d, { ids: ['I4'] }).map((x) => x.id), ['I4']);
  assert.deepEqual(unpauseIdeas(d, { topic: 'phrases' }).map((x) => x.id), ['I1']);
  pauseIdeas(d, cfg, 'phrases', ['I2']);
  transitionIdea(d, 'I2', 'taken', { actor: 'session' });
  assert.equal(d.ideas[1].paused, undefined, 'взятый пункт без пометки: вернётся в список — не на паузе');
});

test('повтор пункта на паузе: ideas add откажет и назовёт паузу', () => {
  const { p } = project(); const cfg = withPause(); const d = loadIdeas(p);
  pauseIdeas(d, cfg, 'phrases', ['I4']);
  assert.throws(() => addIdea(d, { title: 'спросить вес фразой', benefit: 'y', source: 'owner-note', size: 'S' }), /I4 \(в списке, на паузе\)/);
  assert.throws(() => addIdea(d, { title: 'Спросить вес фразой в чате', benefit: 'y', source: 'team', size: 'S' }), /I4 «Спросить вес фразой» \(в списке, на паузе\)/);
});

test('прогон: контекст называет темы и число пунктов, шаг 5a — правило; без тем — ни слова', () => {
  const { p } = project(); const cfg = withPause(); const d = loadIdeas(p);
  pauseIdeas(d, cfg, 'phrases', ['I1', 'I4']); saveIdeas(p, d);
  const ctx = buildContext(p, cfg);
  assert.match(ctx, /В списке: 1 \(/);
  assert.match(ctx, new RegExp(`Темы на паузе \\(ideas\\.paused, решение владельца\\): phrases — ${REASON}; пунктов на паузе: 2`));
  const text = buildLeadPrompt({ cfg, p, runId: 'r', mode: 'day', deadline: new Date(), context: '' });
  assert.ok(text.includes(`Владелец поставил на паузу: «${REASON}» — новых пунктов по этим темам не заводи`));
  assert.ok(text.includes('поломку того, что уже работает, чинить можно — пунктом о поломке, подтверждённой запуском'));
  const free = withPause({});
  assert.ok(!buildContext(p, free).includes('Темы на паузе'));
  assert.ok(!buildLeadPrompt({ cfg: free, p, runId: 'r', mode: 'day', deadline: new Date(), context: '' }).includes('поставил на паузу'));
});

test('CLI: ideas pause, list (--paused, --like), unpause; в прогоне — запрещено', () => {
  const { dir, p } = project();
  assert.equal(cli(['ideas', 'pause', 'phrases', 'I1,I4'], dir, { MCFLY_RUN_ID: 'r1' }).status, 1, 'в прогоне нельзя');
  const r = cli(['ideas', 'pause', 'phrases', 'I1,I4'], dir);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /На паузе «phrases»: I1, I4/);
  assert.equal(cli(['ideas', 'pause', 'voice', 'I2'], dir).status, 1);
  const list = cli(['ideas', 'list', '--short'], dir).stdout;
  assert.ok(!list.includes('I1 ') && !list.includes('I4 ') && list.includes('I2 '), list);
  assert.match(list, /На паузе по темам владельца \(ideas\.paused\): 2 — mcfly ideas list --paused/);
  const paused = cli(['ideas', 'list', '--paused', '--short'], dir).stdout;
  assert.match(paused, /I1 \[в списке, на паузе: phrases\]/); assert.ok(!paused.includes('I2 '));
  assert.match(cli(['ideas', 'list', '--like', 'спросить вес фразой', '--short'], dir).stdout, /I4 \[в списке, на паузе: phrases\]/);
  const un = cli(['ideas', 'unpause', '--topic', 'phrases'], dir);
  assert.equal(un.status, 0, un.stderr); assert.match(un.stdout, /Пауза снята: I1, I4/);
  assert.ok(loadIdeas(p).ideas.every((x) => !x.paused));
  assert.ok(openIdeas(loadIdeas(p), withPause()).length === 3);
});

test('0.28.7: шаг жителя передаёт ему темы на паузе; без тем — ни слова', async () => {
  const { dwellerStep } = await import('../src/dweller.js');
  const due = { why: 'schedule', runs: 6 };
  const step = dwellerStep(due, 'mcfly/runs/X', [REASON]);
  assert.ok(step.includes(`темы, которые владелец поставил на паузу: «${REASON}» — новых пунктов и пересмотров по ним он не заводит`), step);
  assert.ok(step.includes('пунктом о поломке, подтверждённой запуском'));
  assert.ok(!dwellerStep(due, 'mcfly/runs/X').includes('на паузу'));
  assert.ok(!step.includes('{{PAUSE}}') && !dwellerStep(due, 'mcfly/runs/X').includes('{{PAUSE}}'));
});
