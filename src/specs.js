// 0.25.0 (F66): размер требований OpenSpec. Каждое исправление переписывало требование целиком и дописывало свой случай,
// убрать сценарий правкой (MODIFIED) нельзя — требования росли до десятков тысяч знаков, которые человек не прочитает.
// Здесь только замер: предупреждение в approval request и строка в контексте прогона; пересмотр — отдельным планом.
import fs from 'node:fs';
import path from 'node:path';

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
