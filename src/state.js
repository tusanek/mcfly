import path from 'node:path';
import { readJson, writeJson } from './util.js';

export function paths(projectDir) {
  const root = path.join(projectDir, 'mcfly');
  return {
    projectDir, root,
    config: path.join(root, 'config.yaml'),
    env: path.join(root, '.env'),
    progress: path.join(root, 'progress.md'),
    questions: path.join(root, 'questions.yaml'),
    answers: path.join(root, 'answers.md'),
    ideas: path.join(root, 'ideas.yaml'),
    ideasArchive: path.join(root, 'ideas-archive.yaml'), // 0.27.0 (F77): решённые пункты старше ideas.archive_days
    findings: path.join(root, 'findings.yaml'),
    metrics: path.join(root, 'metrics.jsonl'),
    verdicts: path.join(root, 'verdicts.jsonl'), // 0.30.2 (F103)
    state: path.join(root, 'state.json'),
    lock: path.join(root, '.lock'),
    runs: path.join(root, 'runs'),
    logs: path.join(root, 'logs'),
    shifts: path.join(root, 'shifts'),
    openspecChanges: path.join(projectDir, 'openspec', 'changes'),
    condenseDeclined: path.join(root, 'condense-declined.yaml'),
  };
}
export function loadState(p) { return readJson(p.state, {}) || {}; }
export function saveState(p, state) { writeJson(p.state, state); }
