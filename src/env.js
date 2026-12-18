import path from 'node:path';
import { readText } from './util.js';
import { loadConfig, DEFAULT_CONFIG } from './config.js';
import { commandsTrusted } from './trust.js';

export function parseDotenv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
/** Переменные, которые файл mcfly/.env перекрывает всегда: они задаются именно для прогонов команды. */
export const OVERRIDE_KEYS = new Set(['CLAUDE_CODE_OAUTH_TOKEN']);
/**
 * 0.29.2: из mcfly/.env берутся только разрешённые переменные. Файл лежит в проекте, куда пишут агенты, а окружение mcfly уходит
 * в программы, которые mcfly запускает сам, мимо проверки разрешений: claude прогона, стенд, эмулятор, браузер снимков, git.
 * Переменных, которые подгружают в такие программы чужой код или уводят токены (DYLD_INSERT_LIBRARIES, NODE_OPTIONS,
 * GIT_SSH_COMMAND, CLAUDE_CODE_PLUGIN_DIRS, HTTPS_PROXY…), слишком много, чтобы перечислить запретом, — поэтому перечень разрешённых:
 * токены mcfly и Трекера, путь к Android SDK (findSdk не запускает SDK из проекта), токен Telegram из telegram.token_env
 * (если в имени есть TOKEN) и имена из env.allow в mcfly/config.yaml — после подтверждения владельцем (mcfly trust).
 */
export const BASE_ALLOWED = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'TRACKER_TOKEN', 'TRACKER_ORG_ID', 'ANDROID_HOME', 'ANDROID_SDK_ROOT'];
function allowedKeys(projectDir) {
  let cfg = null; try { cfg = loadConfig(path.join(projectDir, 'mcfly', 'config.yaml')); } catch {}
  const keys = new Set(BASE_ALLOWED);
  const tok = cfg?.telegram?.token_env || DEFAULT_CONFIG.telegram.token_env;
  if (/TOKEN/i.test(tok)) keys.add(tok);
  if (cfg && cfg.env.allow.length && commandsTrusted(projectDir, cfg)) for (const k of cfg.env.allow) keys.add(k);
  return keys;
}
const readVars = (projectDir) => parseDotenv(readText(path.join(projectDir, 'mcfly', '.env'), ''));
/** Переменные файла mcfly/.env, которые mcfly не взял, — для mcfly doctor. */
export const skippedKeys = (projectDir) => { const ok = allowedKeys(projectDir); return Object.keys(readVars(projectDir)).filter((k) => !ok.has(k)); };
/** Загружает <project>/mcfly/.env в env: только разрешённые; заданные переменные окружения важнее файла, кроме непустых OVERRIDE_KEYS. */
export function loadEnv(projectDir, env = process.env) {
  const vars = readVars(projectDir); const ok = allowedKeys(projectDir);
  // Пустая строка из шаблона (CLAUDE_CODE_OAUTH_TOKEN=) не должна затирать токен, заданный в окружении.
  for (const [k, v] of Object.entries(vars)) if (ok.has(k) && (env[k] === undefined || (OVERRIDE_KEYS.has(k) && v !== ''))) env[k] = v;
  return vars;
}
