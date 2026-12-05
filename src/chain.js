import { spawnSync } from 'node:child_process';
import { listChanges, approvedWithWork, expireApprovals } from './approvals.js';
import { readMetrics } from './metrics.js';
import { appendText, fmtLocal, pad2 } from './util.js';
import { ideasBrief } from './ideas.js';

const pct = (x) => `${Math.round((x || 0) * 100)} %`;

/** Последние известные доли лимитов подписки ({ five_hour, seven_day } от 0 до 1) из записей прогонов; null — данных нет. */
export function lastUsage(p) {
  const runs = readMetrics(p).filter((r) => r.type === 'run' && r.usage && r.usage.seven_day != null);
  return runs.length ? runs.at(-1).usage : null;
}

/** Коммиты команды за прогон (на всех ветках), кроме служебных коммитов runner'а: признак, что прогон продвинул работу. */
export function teamCommitsSince(projectDir, since) {
  const r = spawnSync('git', ['log', '--all', `--since=${since.toISOString()}`, '--format=%s'], { cwd: projectDir, encoding: 'utf8' });
  return String(r.stdout || '').split('\n').filter((s) => s.trim() && !/^chore\(mcfly\):/.test(s)).length;
}

/** Сколько прогонов цепочки было за последние 24 часа. */
export function chainedRunsLastDay(p, now = new Date()) {
  return readMetrics(p).filter((r) => r.type === 'run' && r.chained && now - new Date(r.started_at) < 24 * 3600_000).length;
}

/** С какой доли лимита на 5 часов и на неделю «запусти» сначала предупреждает (0.26.14). */
export const RUN_WARN_FIVE_HOUR = 0.8;
export const RUN_WARN_WEEKLY = 0.9;
/**
 * 0.26.14: предупреждение перед ручным запуском («запусти» в Telegram), если по последнему замеру лимит подписки почти исчерпан
 * и окно ещё не обнулилось. Два дневных прогона, запущенные сразу после тяжёлого (замер 79 % и 86 % на 5 часов), упёрлись в лимит
 * на середине: роль упала, отчёт не написан. Замер — из последней записи прогона; окно считается живым до resetsAt,
 * а без него — 5 часов (неделю) от замера. Возвращает текст ответа или null.
 */
export function runQuotaWarning(p, now = new Date()) {
  const r = readMetrics(p).filter((x) => x.type === 'run' && x.usage && x.usage.seven_day != null).at(-1);
  if (!r) return null;
  const at = new Date(r.ended_at || r.started_at); const u = r.usage;
  const alive = (resets, spanMs) => (resets ? now < new Date(resets) : now - at < spanMs);
  const hhmm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const tight = [];
  if (u.five_hour != null && u.five_hour >= RUN_WARN_FIVE_HOUR && alive(u.five_hour_resets_at, 5 * 3600_000))
    tight.push(`на ближайшие 5 часов занято ${pct(u.five_hour)}${u.five_hour_resets_at ? `, обнулится около ${hhmm(new Date(u.five_hour_resets_at))}` : ''}`);
  if (u.seven_day >= RUN_WARN_WEEKLY && alive(u.seven_day_resets_at, 7 * 24 * 3600_000))
    tight.push(`на неделю занято ${pct(u.seven_day)}${u.seven_day_resets_at ? `, обнулится ${fmtLocal(new Date(u.seven_day_resets_at))}` : ''}`);
  if (!tight.length) return null;
  return `⏸ Прогон не запущен: лимит подписки почти исчерпан — ${tight.join('; ')} (замер ${hhmm(at)}, после прошлого прогона). Прогон, скорее всего, остановится на середине. «запусти всё равно» — запустить сейчас.`;
}

/** Хватает ли лимитов подписки для следующего прогона: { ok, reason }. */
export function quotaAllows(cfg, usage) {
  if (!(cfg.run.chain_max_weekly > 0)) return { ok: false, reason: 'цепочка выключена (run.chain_max_weekly: 0)' };
  if (!usage) return { ok: false, reason: 'нет данных о лимите подписки' };
  if (usage.seven_day >= cfg.run.chain_max_weekly) return { ok: false, reason: `занято ${pct(usage.seven_day)} недельного лимита подписки` };
  if (usage.five_hour != null && usage.five_hour >= cfg.run.chain_max_five_hour) return { ok: false, reason: `занято ${pct(usage.five_hour)} лимита подписки на ближайшие 5 часов` };
  return { ok: true, reason: `неделя ${pct(usage.seven_day)}` };
}

/**
 * Цепочка прогонов: после прогона запускать следующий, если осталась одобренная работа (или взятые пункты при быстром пути), лимиты позволяют,
 * прогон продвинул работу (иначе следующий упрётся в то же) и цепочка за сутки не длиннее run.chain_max_runs.
 * Возвращает { chain, reason } — причина пишется в итог прогона.
 */
export function chainDecision({ cfg, p, record, projectDir, started, now = new Date() }) {
  if (!(cfg.run.chain_max_weekly > 0)) return { chain: false, reason: '' };
  if (record.status !== 'ok') return { chain: false, reason: 'этот прогон не прошёл успешно' };
  // 0.16.0: при быстром пути (ideas.fast_sizes) взятые пункты — тоже работа: следующий прогон спланирует и сделает их
  const taken = cfg.ideas?.fast_sizes?.length ? ideasBrief(p, cfg)?.taken.length : 0;
  if (!approvedWithWork(listChanges(p.openspecChanges)).length && !taken) return { chain: false, reason: '' };
  const q = quotaAllows(cfg, record.usage);
  if (!q.ok) return { chain: false, reason: q.reason };
  if (teamCommitsSince(projectDir, started) === 0) return { chain: false, reason: 'прогон не продвинул работу — нужен взгляд человека' };
  if (chainedRunsLastDay(p, now) >= cfg.run.chain_max_runs) return { chain: false, reason: `за сутки уже ${cfg.run.chain_max_runs} прогонов подряд` };
  return { chain: true, reason: q.reason };
}

/**
 * Для задания answers (раз в цикл): авто-одобрить изменения с истёкшим сроком (мелкие — через small_approval_deadline_hours)
 * и, если прогон не идёт и лимиты позволяют, запустить прогон. Возвращает строки для Telegram (пусто — ничего не произошло).
 */
export function autoApproveAndStart({ cfg, p, now = new Date(), isRunning, startRun }) {
  if (isRunning()) return [];
  const approved = expireApprovals(listChanges(p.openspecChanges), cfg, now);
  if (!approved.length) return [];
  for (const c of approved) appendText(p.answers, `\n## ${fmtLocal(now)} — ${c.name} одобрено автоматически (срок истёк)\n`);
  const lines = approved.map((c) => `⏱ Одобрено автоматически (срок истёк): ${c.name}`);
  const q = quotaAllows(cfg, lastUsage(p));
  if (q.ok && cfg.run.telegram_start !== false) { startRun(); lines.push(`▶️ Запускаю прогон (${q.reason})`); }
  else lines.push(`Прогон не запущен: ${q.reason}. Возьмёт ближайший прогон по расписанию или «запусти».`);
  return lines;
}
