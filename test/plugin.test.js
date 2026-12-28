import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { MCFLY_ROOT } from '../src/prompt.js';

const ROLES = ['lead', 'analyst', 'architect', 'planner', 'developer', 'tester', 'reviewer', 'devops', 'designer', 'user', 'reporter'];
test('манифест, агенты, скиллы и хук на месте', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(MCFLY_ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(manifest.name, 'mcfly');
  for (const r of ROLES) {
    const text = fs.readFileSync(path.join(MCFLY_ROOT, 'agents', `${r}.md`), 'utf8');
    assert.match(text, new RegExp(`^---\\nname: ${r}\\ndescription: .+\\n`), r);
  }
  for (const s of ['mcfly-process', 'mcfly-openspec']) assert.match(fs.readFileSync(path.join(MCFLY_ROOT, 'skills', s, 'SKILL.md'), 'utf8'), new RegExp(`^---\\nname: ${s}\\n`));
  const hooks = JSON.parse(fs.readFileSync(path.join(MCFLY_ROOT, 'hooks', 'hooks.json'), 'utf8'));
  assert.ok(hooks.hooks.SessionStart);
  for (const c of ['run', 'status']) assert.match(fs.readFileSync(path.join(MCFLY_ROOT, 'commands', `${c}.md`), 'utf8'), /^---\ndescription: /);
});

test('навыки передачи смены: take-shift и hand-shift с name и description', () => {
  for (const name of ['take-shift', 'hand-shift']) {
    const text = fs.readFileSync(path.join(MCFLY_ROOT, 'skills', name, 'SKILL.md'), 'utf8');
    assert.match(text, new RegExp(`^---\\nname: ${name}\\ndescription: .+\\n---\\n`));
    assert.match(text, /mcfly shift/);
  }
  assert.match(fs.readFileSync(path.join(MCFLY_ROOT, 'skills', 'mcfly-process', 'SKILL.md'), 'utf8'), /## Передача смены/);
});

test('hand-shift: [x] в tasks.md отмечается до shift merge — после merge сессия в detached HEAD', () => {
  const text = fs.readFileSync(path.join(MCFLY_ROOT, 'skills', 'hand-shift', 'SKILL.md'), 'utf8');
  assert.ok(text.indexOf('[x]') < text.indexOf('mcfly shift merge'), 'отметка задач раньше слияния');
  assert.match(text, /после merge .*не коммить/i);
});

const read = (...p) => fs.readFileSync(path.join(MCFLY_ROOT, ...p), 'utf8');
/** Тексты, которые читают агенты прогона: роли, навыки, промпт прогона, слэш-команды. */
function pluginTexts() {
  const files = [];
  for (const f of fs.readdirSync(path.join(MCFLY_ROOT, 'agents'))) files.push(['agents', f]);
  for (const d of fs.readdirSync(path.join(MCFLY_ROOT, 'skills'))) files.push(['skills', d, 'SKILL.md']);
  for (const f of fs.readdirSync(path.join(MCFLY_ROOT, 'prompts'))) files.push(['prompts', f]);
  for (const f of fs.readdirSync(path.join(MCFLY_ROOT, 'commands'))) files.push(['commands', f]);
  return files.filter((f) => f.at(-1).endsWith('.md')).map((f) => ({ name: f.join('/'), text: read(...f) }));
}

test('переключение и сброс веток упоминаются только как запрет — классификатор их отклоняет', () => {
  for (const { name, text } of pluginTexts()) {
    for (const line of text.split('\n')) {
      if (/git (checkout|switch|reset)\b/.test(line)) {
        assert.match(line, /запрещ|отклоня|не поручай/i, `${name}: ${line.slice(0, 120)}`);
      }
    }
  }
});

test('схема веток: worktree разработчику создаёт Claude Code, он сливает change/<имя>, лид забирает fetch', () => {
  const dev = read('agents', 'developer.md');
  assert.match(dev, /^isolation: worktree$/m);
  assert.match(dev, /git merge --ff-only change\/<имя>/);
  assert.match(dev, /git merge --no-edit change\/<имя>/);
  for (const f of [['skills', 'mcfly-process', 'SKILL.md'], ['prompts', 'run.md'], ['agents', 'lead.md']]) {
    assert.match(read(...f), /git fetch \. worktree-agent-<id>:change\/<имя>/, f.join('/'));
  }
  assert.match(read('skills', 'mcfly-process', 'SKILL.md'), /## Рабочие копии и ветки/);
});

test('репортёр без Write и Edit возвращает тексты, файлы отчёта пишет лид', () => {
  const rep = read('agents', 'reporter.md');
  const tools = /^tools: (.+)$/m.exec(rep)?.[1] || '';
  assert.ok(tools, 'у репортёра явный список инструментов');
  assert.ok(!/\b(Write|Edit)\b/.test(tools), tools);
  assert.match(rep, /^Файл: <путь>/m);
  assert.match(rep, /# Прогон <id>\n## Простыми словами\nЧто сделано: [^\n]+\nЗачем: [^\n]+\nЧто дальше: [^\n]+\n## Сделано/, '«Простыми словами» — первый раздел отчёта, три абзаца (0.9.0)');
  assert.match(rep, /не больше 1500 символов/);
  assert.match(rep, /Без имён классов, файлов, веток, коммитов/);
  assert.match(read('skills', 'mcfly-process', 'SKILL.md'), /## Отчёт прогона/);
  assert.match(read('prompts', 'run.md'), /файлы записываешь и коммитишь ты/);
});

test('0.7.2: репортёр не переносит прежние хвосты без проверки', () => {
  const text = fs.readFileSync(path.join(MCFLY_ROOT, 'agents', 'reporter.md'), 'utf8');
  assert.match(text, /не переноси пункт из прошлого отчёта, не проверив/);
  assert.match(text, /«прежние хвосты»/);
});

test('0.26.10: репортёр не пишет возвраты с ревью и падения тестов — их пишут ревьюер и тестировщик', () => {
  const text = fs.readFileSync(path.join(MCFLY_ROOT, 'agents', 'reporter.md'), 'utf8');
  assert.match(text, /`review_rejections` и `tests_failed` не записывай никогда/);
  assert.doesNotMatch(text, /если их ещё не записали/);
  assert.match(fs.readFileSync(path.join(MCFLY_ROOT, 'agents', 'reviewer.md'), 'utf8'), /metric add --key review_rejections/);
  assert.match(fs.readFileSync(path.join(MCFLY_ROOT, 'agents', 'tester.md'), 'utf8'), /metric add --key tests_failed/);
});

test('0.26.11: тестировщик не прячет найденный дефект изменения за xfail', () => {
  const text = fs.readFileSync(path.join(MCFLY_ROOT, 'agents', 'tester.md'), 'utf8');
  assert.match(text, /Дефект, который нашёл твой тест в поведении этого изменения, тоже не помечай skip или xfail/);
  assert.match(text, /«Принято с замечанием» при таком дефекте не бывает/);
});

test('0.26.20: правило записи файлов — утвердительное, без перечня команд-обходов; есть у четырёх ролей', () => {
  for (const r of ['developer', 'tester', 'planner', 'designer']) {
    const text = fs.readFileSync(path.join(MCFLY_ROOT, 'agents', `${r}.md`), 'utf8');
    assert.match(text, /Файлы — только Write и Edit \(0\.26\.12, 0\.26\.20\)/, r);
    assert.match(text, /Оболочка только читает, ищет и запускает/, r);
    // перечень дословных обходов (0.26.19) подталкивал роли писать именно эти команды
    assert.doesNotMatch(text, /sed -i|python3 - <<|cat >>|`tee`/, r);
  }
  const skill = fs.readFileSync(path.join(MCFLY_ROOT, 'skills', 'mcfly-process', 'SKILL.md'), 'utf8');
  assert.match(skill, /Файлы создавай и правь только инструментами Write и Edit \(0\.26\.20\)/);
  assert.doesNotMatch(skill, /sed -i|python3 - <<|cat >>/);
});

test('0.26.22: лид не ждёт по часам через sleep; при сбое проверки разрешений — сначала промежуточный отчёт', () => {
  const run = fs.readFileSync(path.join(MCFLY_ROOT, 'prompts', 'run.md'), 'utf8');
  assert.match(run, /По часам не жди \(0\.26\.22\)/);
  assert.match(run, /Пауза `sleep` — только чтобы переждать сбой, не дольше 5 минут за раз/);
  assert.match(run, /сначала запиши промежуточный \{\{RUN_DIR\}\}\/summary\.md/);
});

test('0.26.18: лид сливает только проверенное — правка после вердикта означает новый круг', () => {
  const run = fs.readFileSync(path.join(MCFLY_ROOT, 'prompts', 'run.md'), 'utf8');
  assert.match(run, /«принято» тестировщика и «одобрено» ревьюера относятся к последнему коммиту ветки/);
  assert.match(run, /Правку после последнего круга не сливай на слове разработчика: ветка ждёт/);
  assert.match(run, /5\. Интеграция\. Сливается изменение, чей последний коммит принят тестировщиком и одобрен ревьюером/);
  assert.match(fs.readFileSync(path.join(MCFLY_ROOT, 'skills', 'mcfly-process', 'SKILL.md'), 'utf8'), /сливается только то, что тестировщик и ревьюер проверили на последнем коммите ветки/);
});

test('каждый агент знает правило машины владельца: поиск без «/» и «~», docker только по задаче', () => {
  const rule = /Машина владельца/;
  for (const f of fs.readdirSync(path.join(MCFLY_ROOT, 'agents'))) {
    const text = fs.readFileSync(path.join(MCFLY_ROOT, 'agents', f), 'utf8');
    assert.match(text, rule, `agents/${f}`);
    assert.match(text, /`find \/`/, `agents/${f}`);
    assert.match(text, /[Dd]ocker/, `agents/${f}`);
  }
  assert.match(fs.readFileSync(path.join(MCFLY_ROOT, 'skills', 'mcfly-process', 'SKILL.md'), 'utf8'), /## Машина владельца/);
});

test('0.7.11: полный набор тестов проекта — только тестировщик и devops; разработчик и ревьюер гоняют свои тесты', () => {
  const read = (...p) => fs.readFileSync(path.join(MCFLY_ROOT, ...p), 'utf8');
  assert.match(read('skills', 'mcfly-process', 'SKILL.md'), /## Ворота качества[\s\S]*Полный набор тестов проекта запускают только тестировщик/);
  assert.doesNotMatch(read('agents', 'developer.md'), /весь набор тестов проекта проходят/);
  assert.match(read('agents', 'developer.md'), /полный набор не запускай/i);
  assert.match(read('agents', 'reviewer.md'), /полный набор не запускай/);
  assert.match(read('agents', 'tester.md'), /один раз за круг/);
});

test('0.15.6: правки владельца в основном каталоге команда не трогает; отказ на finding add — через лида', () => {
  const read = (...p) => fs.readFileSync(path.join(MCFLY_ROOT, ...p), 'utf8');
  const skill = read('skills', 'mcfly-process', 'SKILL.md');
  assert.match(skill, /Незакоммиченные правки владельца в основном checkout команда не трогает/);
  assert.match(skill, /не копирует, не откладывает \(`git stash`\), не сбрасывает и не коммитит/);
  assert.match(skill, /передай находку лиду текстом/);
  assert.match(read('agents', 'devops.md'), /правки владельца[\s\S]*не трогай/);
  assert.match(read('agents', 'lead.md'), /кроме незакоммиченных правок владельца/);
  assert.match(read('prompts', 'run.md'), /кроме незакоммиченных правок владельца/);
});

test('0.17.1: команды по одной на вызов — составные с git отклоняет проверка разрешений', () => {
  const read = (...p) => fs.readFileSync(path.join(MCFLY_ROOT, ...p), 'utf8');
  assert.match(read('skills', 'mcfly-process', 'SKILL.md'), /Команды пиши по одной на вызов, особенно git/);
  for (const r of ['developer', 'tester', 'reviewer']) assert.match(read('agents', `${r}.md`), /по одной на вызов|отдельным вызовом/, r);
});

test('0.26.7 (F69): пункт 5 ревьюера (skip_specs) знает исключение пункта 4 — существующий ответ в новом случае из «Простыми словами»', () => {
  const read = (...p) => fs.readFileSync(path.join(MCFLY_ROOT, ...p), 'utf8');
  const p5 = read('agents', 'reviewer.md').split('\n').find((l) => l.startsWith('5. Без дельт спецификаций'));
  assert.match(p5, /Исключение то же, что в пункте 4/); assert.match(p5, /случай, которого нет в «Простыми словами», — по-прежнему блокер/);
  assert.match(read('skills', 'mcfly-openspec', 'SKILL.md'), /Одно исключение \(0\.24\.1, 0\.26\.7\)/);
});

test('0.26.8 (F71): отклонённая штатная команда проекта — по шагам и строка для run.allow с mcfly trust владельцу', () => {
  const read = (...p) => fs.readFileSync(path.join(MCFLY_ROOT, ...p), 'utf8');
  const skill = read('skills', 'mcfly-process', 'SKILL.md');
  assert.match(skill, /## Машина владельца[\s\S]*Штатную команду проекта[^\n]*run\.allow[^\n]*mcfly trust/);
  assert.match(read('agents', 'developer.md'), /сообщи лиду отклонённую команду дословно/);
});

test('0.29.16 (F98): при параллельной работе отметки в tasks.md ставит лид — правило в роли, промпте и скилле', () => {
  for (const f of [['agents', 'developer.md'], ['prompts', 'run.md'], ['skills', 'mcfly-process', 'SKILL.md']]) assert.match(read(...f), /отметку (в tasks\.md )?ставит лид/, f.join('/'));
});

test('0.29.17 (F99): mcfly worktree link — отдельный шаг разработчика и строка задания от лида', () => {
  const dev = read('agents', 'developer.md');
  assert.match(dev, /^0а\. [^\n]*`mcfly worktree link`/m);
  assert.doesNotMatch(dev, /Без настройки `worktree\.shared` она ничего не делает/, 'local.properties подключается и без настройки (0.28.11)');
  assert.match(read('prompts', 'run.md'), /до сборки — `mcfly worktree link`/);
});

test('0.30.4 (F94): роль ссылается на скилл mcfly — инструмент Skill ей доступен', () => {
  for (const f of fs.readdirSync(path.join(MCFLY_ROOT, 'agents')).filter((x) => x.endsWith('.md'))) {
    const text = fs.readFileSync(path.join(MCFLY_ROOT, 'agents', f), 'utf8');
    const tools = /^tools: (.+)$/m.exec(text)?.[1]; // без строки tools роль получает все инструменты
    if (!tools || !/mcfly-(process|openspec)/.test(text)) continue;
    assert.ok(tools.split(',').map((t) => t.trim()).includes('Skill'), `${f}: в тексте есть скилл, а Skill в tools нет`);
  }
});

test('0.30.5 (F92): тяжёлая проверка — по одной ветке: проверил, слил, следующая; ревью можно параллельно', () => {
  const run = read('prompts', 'run.md'); const skill = read('skills', 'mcfly-process', 'SKILL.md');
  for (const [name, text] of [['run.md', run], ['SKILL.md', skill], ['lead.md', read('agents', 'lead.md')]]) {
    assert.match(text, /Полный набор тестов одновременно идёт только один/, name);
    assert.match(text, /проверил, слил, следующая/, name);
  }
  assert.match(run, /Ревьюеров разных веток можно запускать одновременно/);
  assert.match(run, /Есть готовая ветка — сначала проверь и слей её, потом начинай разработку следующего изменения/);
});
test('0.30.5 (F92): проверку, которая не успеет до дедлайна, лид не начинает — остановить её он не сможет', () => {
  const run = read('prompts', 'run.md');
  assert.match(run, /Перед запуском тестировщика сверь время/);
  assert.match(run, /пока субагент работает, ты ждёшь и прервать его не можешь/);
  assert.match(run, /не успевает только слияние — проверку проведи/);
});
test('0.30.5 (F92): оборванный по времени полный набор тестировщик вслепую не повторяет', () => {
  const t = read('agents', 'tester.md');
  assert.match(t, /оборвался по времени \(код 143, «Command timed out»\)/);
  assert.match(t, /вердикт не записывай/);
});
test('0.31.1 (F97): общие фоновые процессы сборки роль не останавливает', () => {
  const skill = read('skills', 'mcfly-process', 'SKILL.md');
  assert.match(skill, /Общие фоновые процессы сборки не останавливай/);
  assert.match(skill, /даже если правила проекта велят/);
  for (const f of ['tester', 'reviewer', 'developer', 'devops']) assert.match(read('agents', `${f}.md`), /общие фоновые процессы сборки не останавливай/i, f);
});
test('0.31.2 (F96): поломку воспроизводят путём пользователя, а не вызовом внутренней функции', () => {
  for (const text of [read('agents', 'analyst.md'), read('skills', 'mcfly-process', 'SKILL.md')]) {
    assert.match(text, /тем путём, которым к ней приходит пользователь/);
    assert.match(text, /внутренней функции/);
  }
});
