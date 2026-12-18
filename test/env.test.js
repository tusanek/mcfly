import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import './helpers.js'; // файл подтверждений mcfly trust — во временной папке
import { parseDotenv, loadEnv, skippedKeys } from '../src/env.js';

test('parseDotenv: комментарии, кавычки, export', () => {
  assert.deepEqual(parseDotenv('# c\nA=1\nexport B="два"\nC=\'3\'\n\nD = x y\n'), { A: '1', B: 'два', C: '3', D: 'x y' });
});
test('loadEnv не перекрывает уже заданные переменные', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcfly-env-'));
  fs.mkdirSync(path.join(dir, 'mcfly')); fs.writeFileSync(path.join(dir, 'mcfly', '.env'), 'TRACKER_TOKEN=file\nTRACKER_ORG_ID=file\n');
  const env = { TRACKER_TOKEN: 'shell' };
  loadEnv(dir, env);
  assert.deepEqual(env, { TRACKER_TOKEN: 'shell', TRACKER_ORG_ID: 'file' });
});
test('loadEnv: пустой токен прогонов в файле (строка из шаблона) не затирает токен окружения', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcfly-env-'));
  fs.mkdirSync(path.join(dir, 'mcfly')); fs.writeFileSync(path.join(dir, 'mcfly', '.env'), 'CLAUDE_CODE_OAUTH_TOKEN=\n');
  const env = { CLAUDE_CODE_OAUTH_TOKEN: 'shell' };
  loadEnv(dir, env);
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'shell');
});
test('loadEnv: токен прогонов из файла перекрывает окружение', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcfly-env-'));
  fs.mkdirSync(path.join(dir, 'mcfly')); fs.writeFileSync(path.join(dir, 'mcfly', '.env'), 'CLAUDE_CODE_OAUTH_TOKEN=file\n');
  const env = { CLAUDE_CODE_OAUTH_TOKEN: 'shell' };
  loadEnv(dir, env);
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'file');
});
test('0.29.2: из mcfly/.env берутся только токены и путь к Android SDK; прочие — только из env.allow после mcfly trust', async () => {
  const { trustCommands } = await import('../src/trust.js');
  const { parseConfig } = await import('../src/config.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcfly-env-'));
  fs.mkdirSync(path.join(dir, 'mcfly'));
  const bad = ['DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS', 'PATH', 'GIT_SSH_COMMAND', 'CLAUDE_CODE_PLUGIN_DIRS', 'HTTPS_PROXY', 'MCFLY_TRUST_FILE', 'JAVA_HOME', 'MY_VAR'];
  fs.writeFileSync(path.join(dir, 'mcfly', '.env'), [...bad.map((k) => `${k}=/tmp/x`), 'MCFLY_TELEGRAM_TOKEN=t', 'CLAUDE_CODE_OAUTH_TOKEN=o', 'TRACKER_TOKEN=r', 'ANDROID_HOME=/sdk'].join('\n'));
  let env = {};
  loadEnv(dir, env);
  assert.deepEqual(env, { MCFLY_TELEGRAM_TOKEN: 't', CLAUDE_CODE_OAUTH_TOKEN: 'o', TRACKER_TOKEN: 'r', ANDROID_HOME: '/sdk' });
  assert.deepEqual(skippedKeys(dir).sort(), [...bad].sort(), 'doctor назовёт не взятые');
  // своё имя токена Telegram — только через env.allow после mcfly trust
  const yaml = 'project: x\ntelegram:\n  token_env: BOT_TOKEN\nenv:\n  allow: [JAVA_HOME]\n';
  fs.writeFileSync(path.join(dir, 'mcfly', 'config.yaml'), yaml);
  fs.appendFileSync(path.join(dir, 'mcfly', '.env'), '\nBOT_TOKEN=b\n');
  env = {}; loadEnv(dir, env);
  assert.equal(env.BOT_TOKEN, undefined, 'своё имя токена Telegram — только через env.allow');
  assert.equal(env.JAVA_HOME, undefined, 'env.allow без mcfly trust не действует');
  const yaml2 = yaml.replace('[JAVA_HOME]', '[JAVA_HOME, BOT_TOKEN]'); fs.writeFileSync(path.join(dir, 'mcfly', 'config.yaml'), yaml2);
  trustCommands(dir, parseConfig(yaml2));
  env = {}; loadEnv(dir, env);
  assert.equal(env.JAVA_HOME, '/tmp/x', 'после mcfly trust — берётся');
  assert.equal(env.BOT_TOKEN, 'b');
  assert.equal(env.NODE_OPTIONS, undefined);
});
