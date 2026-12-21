import { spawn } from 'node:child_process';

export function buildClaudeArgs({ prompt, cfg, pluginDir, allow = cfg.run.allow || [] }) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', cfg.run.permission_mode];
  if (pluginDir) args.push('--plugin-dir', pluginDir);
  if (cfg.run.lead_agent) args.push('--agent', cfg.run.lead_agent);
  if (cfg.run.model) args.push('--model', cfg.run.model);
  if (cfg.run.max_budget_usd > 0) args.push('--max-budget-usd', String(cfg.run.max_budget_usd));
  // 0.22.0 (F20): разрешённые команды проекта — по одному правилу через «=», чтобы список не съел промпт
  for (const r of allow) args.push(`--allowedTools=${r}`);
  args.push(...(cfg.run.extra_args || []));
  args.push(prompt);
  return args;
}

/**
 * Запуск дочернего процесса без оболочки (массив аргументов), с таймаутом.
 * watchdog — { check, intervalMs }: check() раз в intervalMs; вернул причину — процесс прерывается, причина в aborted.
 */
export function runProcess({ bin, args, cwd, env, timeoutMs, onStdout, onStderr, watchdog = null }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '', stderr = '', timedOut = false, aborted = null;
    const child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const stop = () => { child.kill('SIGTERM'); setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 30_000).unref(); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    const watch = watchdog ? setInterval(() => {
      if (aborted || timedOut) return;
      const reason = watchdog.check();
      if (reason) { aborted = reason; stop(); }
    }, watchdog.intervalMs ?? 30_000) : null;
    // Декодер потока склеивает многобайтовые символы, разрезанные границей куска (кириллица в выводе claude).
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (s) => { stdout += s; onStdout?.(s); });
    child.stderr.on('data', (s) => { stderr += s; onStderr?.(s); });
    const done = (exitCode, extra = '') => { clearTimeout(timer); if (watch) clearInterval(watch); resolve({ exitCode, stdout, stderr: stderr + extra, timedOut, aborted, durationMs: Date.now() - started, pid: child.pid }); };
    child.on('error', (err) => done(-1, String(err)));
    child.on('close', (code) => done(code));
  });
}

/** Убирает переменные, которые Claude Code подставляет во вложенные процессы своей сессии: с ними отдельный claude -p не проходит авторизацию. */
const KEEP = new Set(['CLAUDE_CODE_PLUGIN_DIRS', 'CLAUDE_CODE_OAUTH_TOKEN']);
export function cleanEnv(env) {
  const nested = env.CLAUDECODE === '1' || env.CLAUDE_CODE_CHILD_SESSION === '1';
  const ownToken = !!env.CLAUDE_CODE_OAUTH_TOKEN;
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (k === 'CLAUDECODE' || k === 'CLAUDE_PID' || k === 'CLAUDE_EFFORT' || k === 'CLAUDE_AGENT_SDK_VERSION' || k === 'CLAUDE_PREVIEW_CLASSIFIER_FLOOR') continue;
    if (k.startsWith('CLAUDE_CODE_') && !KEEP.has(k)) continue;
    // Внутри сессии Claude Code или при собственном токене прогонов — только стандартный эндпоинт и токен из .env.
    if ((nested || ownToken) && (k === 'ANTHROPIC_BASE_URL' || k === 'ANTHROPIC_AUTH_TOKEN' || k === 'ANTHROPIC_API_KEY')) continue;
    out[k] = v;
  }
  return out;
}

// Нет доступа к API: 403 «Request not allowed» Anthropic отдаёт запросам из неподдерживаемого региона (упал VPN), остальное — сеть.
// 0.21.0 (F25): «spawn claude ENOENT» — claude на миг пропал (Claude Code обновлял себя ночью): повтор, как при обрыве сети.
const NETWORK_RE = /spawn \S+ ENOENT|Request not allowed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|getaddrinfo|Unable to connect to API|fetch failed/i;
const LIMIT_RE = /usage limit|session limit|weekly limit|rate limit|limit reached|hit your [^.]*limit|too many requests|\b429\b|quota/i;

/** Маскирует токены Anthropic, ботов Telegram, OAuth Яндекса и ключи вида sk-… (LiteLLM): журнал событий, result.json и progress.md коммитятся. */
export const maskSecrets = (text) => String(text || '').replace(/sk-ant-[\w-]+/g, 'sk-ant-***').replace(/\d{6,12}:[\w-]{30,}/g, '***')
  .replace(/\by\d_[\w-]{20,}/g, 'y0_***').replace(/\bsk-[\w-]{16,}/g, 'sk-***');

const isResultEvent = (obj) => obj && typeof obj === 'object' && (obj.type === 'result' || 'result' in obj || 'is_error' in obj);

/** Статистика субагентов из события result: сколько запущено, сколько стартовало фоном, упало и убито. */
function subagentsOf(stats) {
  if (!stats || typeof stats !== 'object') return null;
  const killed = Object.values(stats.killed || {}).reduce((sum, n) => sum + Number(n || 0), 0);
  return { spawned: stats.spawned ?? 0, background: stats.started_in_background ?? 0, failed: stats.failed ?? 0, killed };
}

/**
 * Сторож зависания на повторах API. Без доступа к API (VPN упал, Mac уснул посреди запроса) claude -p сам повторяет запрос —
 * события system/api_retry — и может висеть до лимита прогона: ночи 07–17.10 так теряли по 3–4 часа и занимали слот 06:00.
 * check() возвращает причину, если идёт серия api_retry без ответа модели и вывода нет stallMs или серия длится spanMs.
 * Любое событие модели (assistant, user, result) серию сбрасывает: обычные повторы при перегрузке API заканчиваются ответом.
 */
export function apiRetryWatch({ stallMs = 10 * 60_000, spanMs = 20 * 60_000, clock = Date.now } = {}) {
  let streakAt = null; let retries = 0; let lastAt = clock();
  const min = (ms) => Math.round(ms / 60_000);
  return {
    line(line) {
      lastAt = clock();
      let ev; try { ev = JSON.parse(line); } catch { return; }
      if (ev?.type === 'system' && ev.subtype === 'api_retry') { if (streakAt === null) streakAt = lastAt; retries += 1; }
      else if (['assistant', 'user', 'result'].includes(ev?.type)) { streakAt = null; retries = 0; }
    },
    check() {
      if (streakAt === null) return null;
      const now = clock();
      if (now - lastAt >= stallMs) return `нет доступа к API: ${retries} повтор(ов) api_retry без ответа, потом тишина ${min(now - lastAt)} мин (сон Mac или обрыв сети)`;
      if (now - streakAt >= spanMs) return `нет доступа к API: ${retries} повтор(ов) api_retry без ответа за ${min(now - streakAt)} мин`;
      return null;
    },
  };
}

/** Доли лимитов подписки из события rate_limit_event потока stream-json: { five_hour, seven_day } от 0 до 1 (и время обнуления окон, если есть) или null. */
export function rateLimitInfo(line) {
  let ev; try { ev = JSON.parse(line); } catch { return null; }
  const w = ev?.type === 'rate_limit_event' ? ev.rate_limit_info?.unifiedWindows : null;
  if (!w || w.seven_day?.utilization == null) return null;
  // 0.26.14: когда окно обнулится (resetsAt, секунды) — для предупреждения перед ручным запуском; нет в событии — поля нет
  const at = (x) => (Number(x?.resetsAt) > 0 ? { resets_at: new Date(Number(x.resetsAt) * 1000).toISOString() } : null);
  const r5 = at(w.five_hour); const r7 = at(w.seven_day);
  return { five_hour: w.five_hour?.utilization ?? null, seven_day: w.seven_day.utilization, ...(r5 ? { five_hour_resets_at: r5.resets_at } : {}), ...(r7 ? { seven_day_resets_at: r7.resets_at } : {}) };
}

export function parseResult({ exitCode, stdout, stderr, timedOut, aborted = null }) {
  // stream-json: по объекту на строку; событий result столько, сколько ходов сделал лид (CLI будит его по готовности фоновых задач),
  // статус и стоимость — по последнему, ходы — сумма. json: один объект (возможно многострочный).
  const results = [];
  for (const line of String(stdout || '').split('\n')) {
    if (!line.trim()) continue;
    try { const obj = JSON.parse(line); if (isResultEvent(obj)) results.push(obj); } catch {}
  }
  let json = results.at(-1) ?? null;
  if (!json) { try { const whole = JSON.parse(String(stdout || '').trim()); if (whole && typeof whole === 'object') { json = whole; results.push(whole); } } catch {} }
  const turnCounts = results.map((r) => r.num_turns).filter((n) => typeof n === 'number');
  const text = `${json?.result || ''}\n${stderr || ''}`;
  const failed = exitCode !== 0 || json?.is_error === true;
  let status = 'ok';
  if (timedOut) status = 'timeout';
  else if (aborted) status = 'network'; // прервал сторож зависания: работа не шла, повторяем как при обрыве сети
  else if (failed && LIMIT_RE.test(text)) status = 'quota';
  else if (failed && NETWORK_RE.test(text)) status = 'network';
  else if (failed) status = 'error';
  return {
    status, json, costUsd: json?.total_cost_usd ?? null, turns: turnCounts.length ? turnCounts.reduce((a, b) => a + b, 0) : null,
    subagents: subagentsOf(json?.subagent_stats), sessionId: json?.session_id ?? null, resultText: json?.result ?? '',
    errorText: status === 'ok' ? '' : maskSecrets(aborted || json?.result || stderr || `exit ${exitCode}`).slice(0, 2000),
  };
}

/**
 * 0.29.11 (F93): Claude Code пишет «API Error: Your computer went to sleep mid-response», когда Mac уснул посреди ответа.
 * caffeinate -i не держит Mac на аккумуляторе: прогон шёл урывками и вставал по лимиту времени, а итог говорил «не уложился».
 */
export function sleptMidRun(line) {
  if (!/went to sleep/i.test(line)) return false;
  let ev; try { ev = JSON.parse(line); } catch { return false; }
  if (ev.type !== 'assistant') return false;
  return (ev.message?.content || []).some((c) => c.type === 'text' && /computer went to sleep/i.test(c.text || ''));
}

const DENIAL_RE = /permission[^\n]{0,200}(denied|отклон)|denied by the claude code|auto mode classifier/i;
/** Текст отказа разрешения из результата инструмента (tool_result с is_error) или null. */
export function permissionDenial(line) {
  let ev; try { ev = JSON.parse(line); } catch { return null; }
  if (ev.type !== 'user') return null;
  for (const c of ev.message?.content || []) {
    if (c.type !== 'tool_result' || c.is_error !== true) continue;
    const text = typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join(' ');
    if (DENIAL_RE.test(text)) return maskSecrets(text).replace(/\s+/g, ' ').trim().slice(0, 200);
  }
  return null;
}

/**
 * 0.28.2: отказы разрешений с ролью и командой. Субагент мог промолчать об отказе в ответе лиду, а в журнале
 * claude -p он есть: событие permission_denied (номер вызова, номер субагента, причина), сам вызов — tool_use
 * с тем же номером, роль — task_started субагента. Возвращает { line(строка), list() }.
 */
export function denialTracker() {
  const calls = new Map(); const roles = new Map(); const seen = new Set(); const out = [];
  const short = (t) => maskSecrets(String(t || '')).replace(/\s+/g, ' ').trim().slice(0, 160);
  const callText = (c) => (c.name === 'Bash' ? c.input?.command : `${c.name}${c.input?.file_path ? ` ${c.input.file_path}` : ''}`);
  return {
    line(line) {
      if (!line.includes('"tool_use"') && !line.includes('"system"')) return;
      let ev; try { ev = JSON.parse(line); } catch { return; }
      if (ev.type === 'assistant') { for (const c of ev.message?.content || []) if (c.type === 'tool_use' && c.id) calls.set(c.id, short(callText(c))); return; }
      if (ev.type !== 'system') return;
      if (ev.subtype === 'task_started' && ev.task_id) { roles.set(ev.task_id, ev.subagent_type || 'субагент'); return; }
      if (ev.subtype !== 'permission_denied' || seen.has(ev.tool_use_id)) return;
      seen.add(ev.tool_use_id);
      out.push({ role: ev.agent_id ? roles.get(ev.agent_id) || 'субагент' : 'лид', command: calls.get(ev.tool_use_id) || ev.tool_name || '?', reason: short(ev.decision_reason || '').replace(/^\[|\]$/g, '') });
    },
    list: () => out.slice(),
  };
}

/** 0.29.13 (F95): причины отказов проверки разрешений Claude Code — по-русски; незнакомая остаётся как есть с пометкой. */
const DENIAL_REASON_RU = {
  'destructive or unwanted actions': 'разрушительное или нежеланное действие',
  'sensitive information leakage': 'риск утечки секретов или личных данных',
  'classifier unavailable': 'проверка разрешений не ответила (сбой на стороне Claude, команда не выполнена)',
  'unsanctioned communication': 'отправка данных наружу без разрешения',
};
export const denialReasonRu = (reason) => {
  const r = String(reason || '').trim();
  if (!r) return '';
  return DENIAL_REASON_RU[r.toLowerCase()] || (/[а-яё]/i.test(r) ? r : `${r} (причина Claude Code, без перевода)`);
};

/** 0.28.2: раздел отчёта прогона об отказах разрешений — пишет mcfly, а не команда. */
export const denialsSection = (list) => (list.length ? `\n## Отказы разрешений (записал mcfly по журналу прогона)\n${list.map((d) => `- ${d.role}: \`${d.command.replace(/`/g, "'")}\`${d.reason ? ` — ${denialReasonRu(d.reason)}` : ''}`).join('\n')}\n` : '');

/** Краткая человекочитаемая строка по событию stream-json (или null, если событие неинтересно). */
export function summarizeEvent(line) {
  const denial = permissionDenial(line);
  if (denial) return `⛔ отказ разрешения: ${denial}`;
  let ev; try { ev = JSON.parse(line); } catch { return null; }
  const short = (t) => maskSecrets(t).replace(/\s+/g, ' ').trim().slice(0, 160); // маска — до обрезки строки
  if (ev.type === 'assistant') {
    const parts = ev.message?.content || [];
    const out = [];
    for (const c of parts) {
      if (c.type === 'tool_use') {
        const inp = c.input || {};
        const arg = inp.command || inp.description || inp.file_path || inp.prompt || inp.pattern || '';
        out.push(`→ ${c.name}${arg ? ': ' + short(arg) : ''}`);
      } else if (c.type === 'text' && c.text?.trim()) out.push(`💬 ${short(c.text)}`);
    }
    return out.length ? out.join('\n') : null;
  }
  if (ev.type === 'result') return `■ результат: ${ev.is_error ? 'ошибка' : 'ок'}, ходов ${ev.num_turns ?? '?'}, ~$${ev.total_cost_usd == null ? '?' : Number(ev.total_cost_usd).toFixed(2)}`;
  return null;
}
