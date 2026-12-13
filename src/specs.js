// 0.25.0 (F66): размер требований OpenSpec. Каждое исправление переписывало требование целиком и дописывало свой случай,
// убрать сценарий правкой (MODIFIED) нельзя — требования росли до десятков тысяч знаков, которые человек не прочитает.
// Здесь только замер: предупреждение в approval request и строка в контексте прогона; пересмотр — отдельным планом.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { readText, writeText } from './util.js';

/** Требования из текста spec.md: [{ name, chars }] — от «### Requirement:» до следующего требования или раздела «## ». */
export function requirementsOf(text) {
  const out = []; let cur = null;
  for (const line of String(text || '').split('\n')) {
    const m = /^###\s+Requirement:\s*(.+?)\s*$/.exec(line);
    if (m) { cur = { name: m[1], chars: 0 }; out.push(cur); continue; }
    if (/^##\s/.test(line)) { cur = null; continue; }
    if (cur) cur.chars += line.length + 1;
  }
  return out;
}

const specFiles = (dir) => {
  let areas = []; try { areas = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; }
  return areas.map((area) => ({ area, file: path.join(dir, area, 'spec.md') })).filter((x) => fs.existsSync(x.file));
};
const limits = (cfg) => ({ req: Number(cfg.specs?.requirement_max) || 0, kb: Number(cfg.specs?.file_max_kb) || 0 });

/**
 * Разросшееся в openspec/specs проекта по пределам cfg.specs (0 — проверка выключена):
 * { reqs: [{ area, name, chars }] длиннее requirement_max, от длинного к короткому; files: [{ area, kb }] больше file_max_kb }.
 */
export function oversizeSpecs(projectDir, cfg) {
  const { req, kb } = limits(cfg); const reqs = []; const files = [];
  for (const { area, file } of specFiles(path.join(projectDir, 'openspec', 'specs'))) {
    const text = fs.readFileSync(file, 'utf8');
    const size = Math.round(Buffer.byteLength(text) / 1024);
    if (kb && size > kb) files.push({ area, kb: size });
    if (req) for (const r of requirementsOf(text)) if (r.chars > req) reqs.push({ area, ...r });
  }
  return { reqs: reqs.sort((a, b) => b.chars - a.chars), files: files.sort((a, b) => b.kb - a.kb) };
}

/**
 * Что план дописывает в разросшееся (для approval request): требования из дельт изменения (ADDED, MODIFIED — в дельте требование
 * целиком, как оно станет) длиннее предела и области, чей файл требований уже больше предела. { reqs: [{ area, name, chars }], files: [{ area, kb }] }.
 */
export function oversizeInChange(change, projectDir, cfg) {
  const { req, kb } = limits(cfg); const reqs = []; const files = [];
  for (const { area, file } of specFiles(path.join(change.dir, 'specs'))) {
    const text = fs.readFileSync(file, 'utf8');
    // требования из раздела REMOVED не считаем — их план убирает
    const kept = text.replace(/^##\s+REMOVED Requirements[\s\S]*?(?=^##\s|(?![\s\S]))/gim, '');
    if (req) for (const r of requirementsOf(kept)) if (r.chars > req) reqs.push({ area, ...r });
    const main = path.join(projectDir, 'openspec', 'specs', area, 'spec.md');
    let size = 0; try { size = Math.round(fs.statSync(main).size / 1024); } catch { /* новой области ещё нет */ }
    if (kb && size > kb) files.push({ area, kb: size });
  }
  return { reqs, files };
}

/** Требования spec.md с текстом: [{ name, text }] — текст без строки заголовка. */
const blocksOf = (text) => {
  const out = []; let cur = null;
  for (const line of String(text || '').split('\n')) {
    const m = /^###\s+Requirement:\s*(.+?)\s*$/.exec(line);
    if (m) { cur = { name: m[1], text: '' }; out.push(cur); continue; }
    if (/^##\s/.test(line)) { cur = null; continue; }
    if (cur) cur.text += `${line}\n`;
  }
  return out;
};

/** Переименования из «## RENAMED Requirements» дельты: Map старое имя → новое (строки `- FROM: ### Requirement: …` / `- TO: …`). */
const renamesOf = (section) => {
  const out = new Map(); let from = null;
  for (const line of String(section || '').split('\n')) {
    const m = /^\s*-\s*(FROM|TO):\s*`?\s*###\s+Requirement:\s*(.+?)\s*`?\s*$/i.exec(line);
    if (!m) continue;
    if (m[1].toUpperCase() === 'FROM') from = m[2]; else if (from) { out.set(from, m[2]); from = null; }
  }
  return out;
};

/**
 * 0.26.0 (F66): план «сжать требование» — `approval request <имя> --condense "<область>/<требование>"`. Проверяет, что дельта
 * изменения убирает это требование (REMOVED) и добавляет вместо него более короткое (ADDED). Возвращает
 * { error } или { area, name, before, after, warnings: [] }; before/after — знаки до и после.
 * 0.26.1 (F67): под тем же именем убрать и добавить нельзя (OpenSpec: «в ADDED и REMOVED сразу»), а новое имя рвёт ссылки
 * других требований. Поэтому принимается и прежнее имя: RENAMED старое → временное, REMOVED временное, ADDED под старым именем.
 * Если план всё же меняет имя, а на старое ссылаются другие требования, — предупреждение.
 */
/** 0.28.3 (F17): раздел плана сжатия с перечнем, куда ушёл каждый прежний случай. */
export const CASES_TITLE = 'Куда ушли случаи';

export function condenseCheck(change, projectDir, cfg, target) {
  const t = String(target || ''); const i = t.indexOf('/');
  if (i <= 0 || i === t.length - 1) return { error: 'нужно --condense "<область>/<имя требования>"' };
  const area = t.slice(0, i).trim(); const name = t.slice(i + 1).trim();
  let main = ''; try { main = fs.readFileSync(path.join(projectDir, 'openspec', 'specs', area, 'spec.md'), 'utf8'); } catch { return { error: `нет файла требований области ${area}` }; }
  const old = requirementsOf(main).find((r) => r.name === name);
  if (!old) return { error: `в области ${area} нет требования «${name}»` };
  let delta = ''; try { delta = fs.readFileSync(path.join(change.dir, 'specs', area, 'spec.md'), 'utf8'); } catch { return { error: `в изменении нет дельты specs/${area}/spec.md` }; }
  const section = (h) => (new RegExp(`^##\\s+${h} Requirements\\s*$([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, 'im').exec(delta) || [])[1] || '';
  const temp = renamesOf(section('RENAMED')).get(name); // старое переименовано во временное имя, чтобы прежнее занять коротким
  const removed = requirementsOf(`## x\n${section('REMOVED')}`);
  if (!removed.some((r) => r.name === name || (temp && r.name === temp))) return { error: `дельта не убирает «${name}»: прежнее имя сохраняется так — в «## RENAMED Requirements» старое переименовать во временное, временное — в «## REMOVED Requirements» (с **Reason** и **Migration**), короткое — под прежним именем в «## ADDED Requirements» (скилл mcfly-openspec, «Сжатие требования»)` };
  const added = requirementsOf(`## x\n${section('ADDED')}`);
  if (!added.length) return { error: 'в дельте нет «## ADDED Requirements» с коротким требованием вместо старого' };
  const after = added.reduce((s, r) => s + r.chars, 0);
  if (after >= old.chars) return { error: `новое не короче старого: было ${old.chars} знаков, станет ${after}` };
  // 0.28.3 (F17): перечень «прежний сценарий → куда ушёл» — иначе выпавший случай находило только ревью после выполнения плана
  const scenarios = [...new Set([...(blocksOf(main).find((b) => b.name === name)?.text || '').matchAll(/^####\s+Scenario:\s*(.+?)\s*$/gm)].map((m) => m[1]))];
  const map = ['proposal.md', 'design.md'].map((f) => (new RegExp(`^##\\s+${CASES_TITLE}\\s*$([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, 'im').exec(readText(path.join(change.dir, f), '')) || [])[1] || '').join('\n');
  if (!map.trim()) return { error: `в proposal.md нет раздела «## ${CASES_TITLE}»: по строке на каждый прежний сценарий (${scenarios.length}) и каждую форму фразы — «<прежний сценарий> → <правило или сценарий нового требования> | строка таблицы <файл теста>» (скилл mcfly-openspec, «Сжатие требования»)` };
  const missing = scenarios.filter((x) => !map.includes(x));
  if (missing.length) return { error: `в «${CASES_TITLE}» не названы прежние сценарии (${missing.length} из ${scenarios.length}): ${missing.slice(0, 5).map((x) => `«${x}»`).join(', ')}${missing.length > 5 ? ` и ещё ${missing.length - 5}` : ''} — для каждого строка «<сценарий> → куда ушёл»` };
  const max = Number(cfg.specs?.requirement_max) || 0;
  const warnings = max ? added.filter((r) => r.chars > max).map((r) => `«${r.name}» — ${r.chars} знаков, длиннее предела ${max}`) : [];
  if (section('MODIFIED').trim()) warnings.push('дельта ещё и меняет другие требования (MODIFIED) — сжатие лучше делать отдельно от правок поведения');
  if (!added.some((r) => r.name === name)) {
    const refs = [];
    for (const { area: a, file } of specFiles(path.join(projectDir, 'openspec', 'specs'))) {
      for (const b of blocksOf(fs.readFileSync(file, 'utf8'))) if (!(a === area && b.name === name) && b.text.includes(name)) refs.push(a === area ? `«${b.name}»` : `«${b.name}» (${a})`);
    }
    if (refs.length) warnings.push(`на старое имя «${name}» ссылаются другие требования: ${refs.slice(0, 5).join(', ')}${refs.length > 5 ? ` и ещё ${refs.length - 5}` : ''}. Оставьте прежнее имя: в «## RENAMED Requirements» старое — во временное, временное — в REMOVED, короткое — в ADDED под прежним именем; ссылки тогда не правятся`);
  }
  return { area, name, before: old.chars, after, warnings };
}

/**
 * 0.26.15 (F73): отклонённые владельцем сжатия. Отказ хранится в .openspec.yaml изменения, а папку закрытого изменения лид
 * удаляет в шаге 0 — вместе с ней пропадал бы и отказ, и контекст снова предлагал бы сжать то же требование. В начале прогона
 * отказ переписывается в mcfly/condense-declined.yaml; вернуть требование к сжатию — убрать его строку из файла (в сессии).
 */
export function loadDeclinedCondense(p) {
  const list = YAML.parse(readText(p.condenseDeclined, '')) || [];
  return Array.isArray(list) ? list.filter((x) => x && x.area && x.name) : [];
}
export function rememberDeclinedCondense(p, changes, now = new Date()) {
  const list = loadDeclinedCondense(p);
  const fresh = changes.filter((c) => c.mcfly.condense && c.mcfly.approval === 'rejected')
    .filter((c) => !list.some((x) => x.area === c.mcfly.condense.area && x.name === c.mcfly.condense.name));
  if (!fresh.length) return list;
  const add = fresh.map((c) => ({ area: c.mcfly.condense.area, name: c.mcfly.condense.name, change: c.name, at: c.mcfly.decided_at || now.toISOString(), ...(c.mcfly.note ? { note: c.mcfly.note } : {}) }));
  const out = [...list, ...add];
  writeText(p.condenseDeclined, `# Сжатия требований, отклонённые владельцем: mcfly их больше не предлагает. Вернуть — удалить строку.\n${YAML.stringify(out)}`);
  return out;
}
