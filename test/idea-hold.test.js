// 0.24.0 (F56, F11, F60, F55): команда возвращает владельцу взятый пункт без плана — `mcfly ideas hold`, кнопки в сводке.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { paths } from '../src/state.js';
import { loadIdeas, saveIdeas, addIdea, transitionIdea, holdIdea, unholdIdea, closeIdea, takenInOrder, ideasBrief } from '../src/ideas.js';
import { buildContext } from '../src/context.js';
import { summaryData, summaryKeyboard } from '../src/summary.js';
import { statusView } from '../src/overview.js';
import { renderCard } from '../src/cards.js';
import { applyMessages } from '../src/answers.js';
import { callbackText } from '../src/telegram.js';
import { MCFLY_ROOT } from '../src/prompt.js';
import { bareProject, cfg } from './helpers.js';

const withTaken = () => {
  const dir = bareProject(); const p = paths(dir); const d = loadIdeas(p);
  addIdea(d, { title: 'Подсказка после «Вернуть» после полуночи', benefit: 'польза', source: 'team', size: 'S' });
  addIdea(d, { title: 'Тёмная тема экрана', benefit: 'польза', source: 'owner-note', size: 'M' });
  transitionIdea(d, 'I1', 'taken', { actor: 'bot' }); transitionIdea(d, 'I2', 'taken', { actor: 'bot' });
  saveIdeas(p, d);
  return { dir, p };
};
const cli = (args, dir, env = {}) => spawnSync(process.execPath, [path.join(MCFLY_ROOT, 'bin', 'mcfly'), ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, MCFLY_PROJECT_DIR: '', MCFLY_RUN_ID: '', ...env } });

test('holdIdea: только взятый пункт и только с пояснением; повтор заменяет пояснение; любое решение снимает пометку', () => {
  const { p } = withTaken(); const d = loadIdeas(p);
  assert.match(holdIdea(d, 'I1', '').error, /нужно пояснение/);
  assert.match(holdIdea(d, 'I9', 'x').error, /такого предложения нет/);
  assert.equal(holdIdea(d, 'I1', 'проверка: проблемы нет', { runId: 'R1' }).error, null);
  assert.equal(holdIdea(d, 'I1', 'проблемы нет — возврат после полуночи не принимается', { runId: 'R2' }).error, null);
  assert.equal(d.ideas[0].held_note, 'проблемы нет — возврат после полуночи не принимается'); assert.equal(d.ideas[0].held_run, 'R2');
  assert.deepEqual(takenInOrder(d).map((x) => x.id), ['I2'], 'возвращённый не в очереди на план');
  assert.equal(unholdIdea(d, 'I1').error, null); assert.equal(d.ideas[0].held_at, undefined);
  assert.deepEqual(takenInOrder(d).map((x) => x.id), ['I1', 'I2']);
  holdIdea(d, 'I1', 'дубль'); closeIdea(d, 'I1');
  assert.equal(d.ideas[0].status, 'rejected'); assert.equal(d.ideas[0].held_at, undefined);
  assert.match(holdIdea(d, 'I1', 'x').error, /вернуть владельцу можно взятый пункт/);
});

test('ideas hold работает в прогоне; контекст — отдельная строка, не «спланируй»; ideasBrief не считает его работой', () => {
  const { dir, p } = withTaken();
  const r = cli(['ideas', 'hold', 'I1', '--note', 'проблемы нет: возврат после полуночи система не принимает'], dir, { MCFLY_RUN_ID: '20261129-0300' });
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /I1: возвращён владельцу/);
  assert.equal(cli(['ideas', 'hold', 'I2'], dir).status, 1, 'без --note — отказ');
  assert.equal(loadIdeas(p).ideas[0].held_run, '20261129-0300');
  const ctx = buildContext(p, cfg);
  assert.match(ctx, /Взятые владельцем — спланируй по порядку: I2 /);
  assert.match(ctx, /Возвращены владельцу — не планировать, ждут его кнопки: I1 «Подсказка после «Вернуть» после полуночи» — проблемы нет/);
  assert.deepEqual(ideasBrief(p, cfg), { ...ideasBrief(p, cfg), taken: ['I2'], held: ['I1'] });
});

test('сводка, «Статус» и «Предложения»: пункт с пояснением и кнопки «всё равно делать» / «закрыть без работы»', () => {
  const { p } = withTaken(); const d = loadIdeas(p); holdIdea(d, 'I1', 'проблемы нет'); saveIdeas(p, d);
  const s = summaryData(p, cfg);
  assert.ok(s.need.some((x) => /Команда вернула вам пункт <b>I1<\/b> «Подсказка после «Вернуть» после полуночи»: проблемы нет/.test(x)));
  const rows = summaryKeyboard(p, cfg);
  assert.deepEqual(rows.find((r) => r[0].callback_data === 'ib:I1'), [{ text: '✅ Всё равно делать I1', callback_data: 'ib:I1' }, { text: '🗑 Закрыть I1 без работы', callback_data: 'cl:I1' }]);
  assert.match(statusView(p, cfg).join('\n'), /↩ Команда вернула вам пункты \(1\)[\s\S]*<b>I1<\/b>.*проблемы нет/);
  const card = renderCard(p, cfg, { key: 'I1' }); assert.match(card.plain, /Команда вернула пункт вам:<\/b> проблемы нет/);
  assert.deepEqual(card.keyboard[0].map((b) => b.callback_data), ['cd:t:I1', 'cd:x:I1']);
});

test('кнопки: «всё равно делать» снимает возврат, «закрыть» закрывает пункт', () => {
  const { p } = withTaken(); const d = loadIdeas(p); holdIdea(d, 'I1', 'проблемы нет'); holdIdea(d, 'I2', 'правит отложенное'); saveIdeas(p, d);
  const acks = applyMessages(p, [{ text: callbackText('ib:I1') }, { text: callbackText('cl:I2') }], { cfg });
  assert.match(acks[0], /I1 снова в работе/); assert.match(acks[1], /I2: закрыто без работы/);
  const after = loadIdeas(p).ideas;
  assert.equal(after[0].status, 'taken'); assert.equal(after[0].held_at, undefined);
  assert.equal(after[1].status, 'rejected');
  assert.match(fs.readFileSync(p.answers, 'utf8'), /всё равно делать I1/);
  assert.match(applyMessages(p, [{ text: 'берём I1' }], { cfg })[0], /уже|взято/, 'повторное «берём» — не «снова в работе»');
});

test('правила: возврат пункта и проверка поломки запуском — в процессе и ролях', () => {
  const read = (f) => fs.readFileSync(path.join(MCFLY_ROOT, f), 'utf8');
  assert.match(read('skills/mcfly-process/SKILL.md'), /mcfly ideas hold <Iн> --note[\s\S]*Пункт о поломке \(0\.24\.0\): заводите, только воспроизведя её запуском/);
  assert.match(read('agents/planner.md'), /--status taken,planned,done --short[\s\S]*mcfly ideas hold <Iн>/);
  assert.match(read('agents/analyst.md'), /Пункт о поломке заводи, только воспроизведя её запуском/);
});

test('F54: одно правило «Снаружи ничего не меняется» у процесса, планировщика и ревьюера — существующий ответ в новом случае, названный в «Простыми словами»', () => {
  const read = (f) => fs.readFileSync(path.join(MCFLY_ROOT, f), 'utf8');
  for (const f of ['skills/mcfly-process/SKILL.md', 'agents/planner.md']) {
    assert.match(read(f), /Видимая часть \(0\.24\.1\) — новый или изменённый текст, кнопка, экран, уведомление[\s\S]*уже существующий ответ[\s\S]*«Простыми словами» назов/, f);
  }
  const rev = read('agents/reviewer.md');
  assert.match(rev, /дифф даёт уже существующий ответ \(тот же текст, кнопку, экран\) в новом случае, а «Простыми словами» этот случай не называет/);
  assert.match(rev, /уже существующий ответ в новом случае, названном в «Простыми словами», — не блокер/);
  assert.doesNotMatch(rev, /плашка вместо экрана ошибки/);
});

test('F68: пункт, сделанный частями, — отказ владельца от следующей части возвращает пункт владельцу; «Закрыть» оставляет сделанное', () => {
  const { dir, p } = withTaken(); const d = loadIdeas(p);
  Object.assign(d.ideas[0], { parts: ['frame-1'], change: 'frame-1' }); saveIdeas(p, d);
  assert.match(buildContext(p, cfg), /Делаются частями: I1 — готово 1 \(frame-1\)\.[^\n]*владелец ответом отказался от следующей части или просил подождать — не планируй и не закрывай сам: mcfly ideas hold <Iн>/);
  assert.equal(cli(['ideas', 'hold', 'I1', '--note', 'владелец: вторую часть не планировать, пока не решит'], dir, { MCFLY_RUN_ID: 'r' }).status, 0);
  const ctx = buildContext(p, cfg);
  assert.doesNotMatch(ctx, /Делаются частями: I1/); assert.match(ctx, /Возвращены владельцу — не планировать, ждут его кнопки: I1 /);
  assert.ok(summaryData(p, cfg).need.some((x) => /Команда вернула вам пункт <b>I1<\/b>.*вторую часть не планировать.*\(готово частей: 1\) — кнопки ниже: делать следующую часть или закрыть пункт, оставив сделанное/.test(x)));
  assert.deepEqual(summaryKeyboard(p, cfg).find((r) => r[0].callback_data === 'ib:I1'), [{ text: '✅ Следующая часть I1', callback_data: 'ib:I1' }, { text: '☑️ Закрыть I1: хватит сделанного', callback_data: 'cl:I1' }]);
  const acks = applyMessages(p, [{ text: callbackText('cl:I1') }], { cfg });
  assert.match(acks.join('\n'), /☑️ I1: закрыто — сделанные части остаются, следующие не нужны/); assert.doesNotMatch(acks.join('\n'), /без работы/);
  const it = loadIdeas(p).ideas[0];
  assert.equal(it.status, 'done'); assert.equal(it.change, 'frame-1'); assert.equal(it.held_at, undefined);
  assert.match(fs.readFileSync(path.join(MCFLY_ROOT, 'skills/mcfly-process/SKILL.md'), 'utf8'), /владелец ответом отказался от следующей части или просил подождать \(0\.26\.2\)[\s\S]*не повод закрыть пункт сделанным/);
  assert.match(fs.readFileSync(path.join(MCFLY_ROOT, 'agents/planner.md'), 'utf8'), /Перед следующей частью проверь ответы владельца[\s\S]*mcfly ideas hold <Iн>/);
});
