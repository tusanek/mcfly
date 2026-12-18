import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DEFAULT_CONFIG } from '../src/config.js';
import { standStart, standStop, standStopAll, standList, procInfo } from '../src/stand.js';
import { readOwn } from '../src/util.js';
import './helpers.js'; // личные записи стендов — во временной папке, не в ~/.config/mcfly

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const key = (dir) => crypto.createHash('sha1').update(path.resolve(dir)).digest('hex').slice(0, 8);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const server = (port) => ({ ...DEFAULT_CONFIG, stand: { ...DEFAULT_CONFIG.stand, command: `exec node -e "require('http').createServer((q,s)=>s.end('ok')).listen(process.env.PORT)"`, port, ready_seconds: 10 } });
const freePort = () => 20000 + Math.floor(Math.random() * 20000);

test('0.29.1: ссылки на месте журнала и записи стенда в mcfly/logs не ведут mcfly к чужим файлам', async () => {
  const logsDir = tmp('mcfly-slogs-'); const dir = tmp('mcfly-sdir-'); const outside = tmp('mcfly-victim-'); const k = key(dir);
  // журнал — символическая ссылка, запись — жёсткая (та же файловая система): обе ведут к чужому файлу
  fs.writeFileSync(path.join(outside, 'log'), 'keep'); fs.symlinkSync(path.join(outside, 'log'), path.join(logsDir, `stand-${k}.log`));
  fs.writeFileSync(path.join(logsDir, 'victim'), 'keep'); fs.linkSync(path.join(logsDir, 'victim'), path.join(logsDir, `stand-${k}.pid`));
  const r = await standStart({ cfg: server(freePort()), dir, logsDir });
  assert.ok(r.url, r.error);
  assert.equal(fs.readFileSync(path.join(outside, 'log'), 'utf8'), 'keep', 'чужой файл по символической ссылке не тронут');
  assert.equal(fs.readFileSync(path.join(logsDir, 'victim'), 'utf8'), 'keep', 'чужой файл по жёсткой ссылке не тронут');
  assert.equal(standStop({ logsDir, dir }).stopped, true, 'свой стенд по-прежнему гасится');
});

test('0.29.1: поддельная запись с номером чужого процесса не гасит его', async () => {
  const logsDir = tmp('mcfly-slogs-'); const dir = tmp('mcfly-sdir-'); const k = key(dir);
  // чужой процесс — лидер своей группы, как стенд; его номер и время запуска агент видит в ps
  const victim = spawn('/bin/sh', ['-c', 'exec sleep 30'], { detached: true, stdio: 'ignore' }); victim.unref();
  try {
    await new Promise((r) => setTimeout(r, 300));
    const rec = { pid: victim.pid, started: procInfo(victim.pid).started, port: 1, dir };
    fs.writeFileSync(path.join(logsDir, `stand-${k}.pid`), JSON.stringify(rec));
    // журнал — тот, в который пишет чужой процесс (как журнал задания launchd в mcfly/logs, переименованный агентом)
    const vlog = path.join(logsDir, 'job.log'); const vfd = fs.openSync(vlog, 'w');
    const job = spawn('/bin/sh', ['-c', 'exec sleep 30'], { detached: true, stdio: ['ignore', vfd, vfd] }); job.unref(); fs.closeSync(vfd);
    await new Promise((r) => setTimeout(r, 300));
    fs.renameSync(vlog, path.join(logsDir, `stand-${k}.log`));
    const jobRec = { pid: job.pid, started: procInfo(job.pid).started, port: 1, dir };
    fs.writeFileSync(path.join(logsDir, `stand-${k}.pid`), JSON.stringify(jobRec));
    assert.equal(standStop({ logsDir, dir }).stopped, false, 'процесс, пишущий в подложенный журнал, — тоже не стенд');
    assert.ok(alive(job.pid)); process.kill(-job.pid, 'SIGKILL');
    fs.writeFileSync(path.join(logsDir, `stand-${k}.pid`), JSON.stringify(rec));
    assert.deepEqual(standList({ logsDir }), [], 'чужой процесс — не стенд');
    assert.equal(standStop({ logsDir, dir }).stopped, false);
    fs.writeFileSync(path.join(logsDir, `stand-${k}.pid`), JSON.stringify(rec));
    assert.equal(standStopAll({ logsDir }), 0);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(alive(victim.pid), 'чужой процесс жив');
  } finally { try { process.kill(-victim.pid, 'SIGKILL'); } catch {} }
});

test('0.29.1: readOwn не читает по ссылке и файл со вторым именем — хвост журнала уходит агенту', () => {
  const d = tmp('mcfly-own-');
  fs.writeFileSync(path.join(d, 'secret'), 'секрет');
  fs.symlinkSync(path.join(d, 'secret'), path.join(d, 'sym.log'));
  fs.linkSync(path.join(d, 'secret'), path.join(d, 'hard.log'));
  fs.writeFileSync(path.join(d, 'own.log'), 'журнал');
  assert.equal(readOwn(path.join(d, 'sym.log')), '');
  assert.equal(readOwn(path.join(d, 'hard.log')), '');
  assert.equal(readOwn(path.join(d, 'own.log')), 'журнал');
  assert.equal(readOwn(path.join(d, 'нет.log')), '');
});
