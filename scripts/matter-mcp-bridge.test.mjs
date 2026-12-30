import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

const bridge = resolve('scripts/matter-mcp-bridge.mjs');
let server;
let base;
let auth;
let dir;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'matter-mcp-bridge-'));
  server = createServer((request, response) => {
    auth = request.headers.authorization;
    request.resume();
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } }));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((done) => server.close(done));
  rmSync(dir, { recursive: true, force: true });
});

test('forwards a JSON-RPC request with the per-bot token file', async () => {
  const tokenFile = join(dir, 'bot.token');
  writeFileSync(tokenFile, 'bot-secret\n', { mode: 0o600 });
  const child = spawn(process.execPath, [bridge], {
    env: { ...process.env, MATTER_URL: base, MATTER_BOT_TOKEN_FILE: tokenFile },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
  const line = await new Promise((done, fail) => {
    child.stdout.once('data', (chunk) => done(chunk.toString()));
    child.once('error', fail);
  });
  child.kill();
  assert.equal(auth, 'Bearer bot-secret');
  assert.equal(JSON.parse(line).id, 1);
});

test('fails closed without a token or token file', async () => {
  const child = spawn(process.execPath, [bridge], {
    env: { ...process.env, MATTER_URL: base, MATTER_BOT_TOKEN: '', MATTER_BOT_TOKEN_FILE: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  const code = await new Promise((done) => child.once('exit', done));
  assert.notEqual(code, 0);
  assert.match(stderr, /matter-bridge\.token|MATTER_BOT_TOKEN|MATTER_BOT_TOKEN_FILE/);
});

test('derives the per-bot token file from the installed script location', async () => {
  const missing = spawn(process.execPath, [bridge], {
    env: { ...process.env, MATTER_BOT_TOKEN: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  missing.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  const code = await new Promise((done) => missing.once('exit', done));
  assert.notEqual(code, 0);
  assert.match(stderr, /matter-bridge\.token/);
});
