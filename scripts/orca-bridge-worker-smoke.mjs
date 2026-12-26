#!/usr/bin/env node
// End-to-end reliability smoke for the Orca bridge worker on a temporary
// loopback matter-server. Uses the real scripts/orca-bridge-worker.mjs with
// real Worker RPC and MCP issue sync; only the `orca` CLI is a local fake so
// failures, slow tasks and duplicate detection are deterministic.
// Writes only a temporary SQLite file, tokens and state under os.tmpdir().

import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.MATTER_BRIDGE_PORT ?? '34873');
const reservedPorts = new Set([3211, 63564, 34871, 34872]);
if (!Number.isInteger(port) || port <= 0 || reservedPorts.has(port)) {
  process.stderr.write(`refusing port ${String(process.env.MATTER_BRIDGE_PORT)}; use a free loopback port other than 3211, 63564, 34871 or 34872\n`);
  process.exit(1);
}
const serverCli = join(repoRoot, 'packages/api/matter-server/src/cli.ts');
const workerScript = join(repoRoot, 'scripts/orca-bridge-worker.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'matter-orca-bridge-'));
const dbFile = join(tmp, 'matter.sqlite');
const serverLogFile = join(tmp, 'server.log');
const stateFile = join(tmp, 'state/bridge-worker.json');
const lockFile = `${stateFile}.lock`;
const businessTokenFile = join(tmp, 'bridge.token');
const workerTokenFile = join(tmp, 'worker.token');
const controlFile = join(tmp, 'fake-orca-control.json');
const fakeDir = join(tmp, 'fake-orca');
const callsFile = join(fakeDir, 'calls.jsonl');
const fakeOrcaPath = join(fakeDir, 'fake-orca.mjs');
const base = `http://127.0.0.1:${String(port)}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const checks = [];
const check = (label, condition, detail = '') => checks.push({ label, ok: Boolean(condition), detail });

function admin(...args) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', serverCli, 'admin', ...args], { cwd: repoRoot, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`admin failed: ${result.stderr || result.stdout}`);
  return result.stdout;
}
function field(text, name) {
  const match = new RegExp(`^${name}: (.*)$`, 'm').exec(text);
  if (match === null) throw new Error(`missing ${name} in admin output`);
  return match[1].trim();
}

let server;
let serverLogText = '';
let serverLogOffset = 0;
async function startServer() {
  server = spawn(process.execPath, ['--import', 'tsx', serverCli, '--host', '127.0.0.1', '--port', String(port), '--db', dbFile, '--workspace', 'WS-1'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
  const append = (chunk) => {
    const text = String(chunk);
    serverLogText += text;
    appendFileSync(serverLogFile, text);
  };
  server.stdout.on('data', append);
  server.stderr.on('data', append);
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`matter-server exited early: ${serverLogText.slice(serverLogOffset)}`);
    try {
      const response = await fetch(`${base}/healthz`);
      if (response.ok) return;
    } catch { /* not ready */ }
    await sleep(100);
  }
  throw new Error(`matter-server did not become ready: ${serverLogText.slice(serverLogOffset)}`);
}
async function stopServer() {
  if (server === undefined) return;
  const child = server;
  server = undefined;
  child.kill('SIGTERM');
  const deadline = Date.now() + 5000;
  while (child.exitCode === null && Date.now() < deadline) await sleep(50);
  if (child.exitCode === null) child.kill('SIGKILL');
  await sleep(150);
}

async function api(pathname, token, body) {
  const response = await fetch(base + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (payload.ok !== true) throw new Error(`${pathname}: ${JSON.stringify(payload)}`);
  return payload.value;
}

async function tool(token, name, args) {
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const payload = await response.json();
  if (payload.error !== undefined) throw new Error(`${name}: ${payload.error.message}`);
  const text = payload.result?.content?.[0]?.text ?? '';
  if (payload.result?.isError === true) throw new Error(`${name} tool error: ${text}`);
  return JSON.parse(text);
}

async function channelDetail(token, channelId) {
  const response = await fetch(`${base}/api/v1/agent-channels/${encodeURIComponent(channelId)}`, { headers: { authorization: `Bearer ${token}` } });
  const payload = await response.json();
  if (payload.ok !== true) throw new Error(`channel read: ${JSON.stringify(payload)}`);
  return payload.result;
}

async function waitFor(fn, timeoutMs, label, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}`);
    await sleep(intervalMs);
  }
}

function readControl() {
  try { return JSON.parse(readFileSync(controlFile, 'utf8')); } catch { return { nextDispatch: 1 }; }
}
function updateControl(patch) {
  const current = { nextDispatch: 1, ...readControl(), ...patch };
  writeFileSync(controlFile, JSON.stringify(current));
}
function workerStarts() {
  if (!existsSync(callsFile)) return [];
  return readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.cmd === 'worker-start');
}
function successfulStarts() {
  return workerStarts().filter((entry) => entry.ok === true);
}

let bridge;
let bridgeLog = '';
let bridgeLogOffset = 0;
function bridgeEnv() {
  return {
    ...process.env,
    MATTER_URL: base,
    MATTER_WORKER_TOKEN_FILE: workerTokenFile,
    MATTER_BUSINESS_TOKEN_FILE: businessTokenFile,
    MATTER_BRIDGE_REPO: 'matter-v3',
    MATTER_BRIDGE_AGENT: 'opencode',
    MATTER_BRIDGE_MODEL: 'minimax-cn-coding-plan/DeepSeek-Flash',
    MATTER_BRIDGE_EFFORT: 'high',
    MATTER_BRIDGE_POLL_MS: '200',
    MATTER_BRIDGE_WORKER_ID: 'orca-bridge-smoke',
    MATTER_BRIDGE_STATE_FILE: stateFile,
    MATTER_BRIDGE_HTTP_TIMEOUT_MS: '1500',
    MATTER_BRIDGE_HTTP_RETRIES: '2',
    MATTER_BRIDGE_MAX_BACKOFF_MS: '3000',
    MATTER_BRIDGE_PROGRESS_POLL_MS: '200',
    MATTER_BRIDGE_SSE: '1',
    MATTER_BRIDGE_SSE_RECONNECT_MAX_MS: '2000',
    ORCA_CLI_COMMAND: fakeOrcaPath,
    FAKE_ORCA_DIR: fakeDir,
    FAKE_ORCA_CONTROL: controlFile,
  };
}
function spawnBridge() {
  bridgeLog += `\n--- bridge start ${new Date().toISOString()} ---\n`;
  bridgeLogOffset = bridgeLog.length;
  bridge = spawn(process.execPath, [workerScript], {
    cwd: repoRoot,
    env: bridgeEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  bridge.stdout.on('data', (chunk) => { bridgeLog += String(chunk); });
  bridge.stderr.on('data', (chunk) => { bridgeLog += String(chunk); });
}
async function stopBridge() {
  if (bridge === undefined) return;
  const child = bridge;
  bridge = undefined;
  child.kill('SIGTERM');
  const deadline = Date.now() + 5000;
  while (child.exitCode === null && Date.now() < deadline) await sleep(50);
  if (child.exitCode === null) child.kill('SIGKILL');
  await sleep(100);
}

function writeFakeOrca() {
  mkdirSync(fakeDir, { recursive: true });
  const source = `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const dir = process.env.FAKE_ORCA_DIR;
const controlFile = process.env.FAKE_ORCA_CONTROL;
const workersDir = path.join(dir, 'workers');
fs.mkdirSync(workersDir, { recursive: true });
const readControl = () => { try { return JSON.parse(fs.readFileSync(controlFile, 'utf8')); } catch { return { nextDispatch: 1 }; } };
const writeControl = (control) => fs.writeFileSync(controlFile, JSON.stringify(control));
const valueOf = (flag) => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : undefined; };
const logCall = (entry) => fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({ ...entry, at: Date.now() }) + '\\n');
const command = args[0] === 'orchestration' || args[0] === 'worktree' ? args[1] : undefined;
if (command === 'create') {
  const name = valueOf('--name') ?? 'unnamed';
  const worktreePath = '/tmp/fake-worktrees/' + name;
  logCall({ cmd: 'worktree-create', name, ok: true, path: worktreePath });
  process.stdout.write(JSON.stringify({ ok: true, result: { worktreeId: 'id:' + name, worktree: { id: 'id:' + name, path: worktreePath } } }));
  process.exit(0);
}
if (command === 'worker-start') {
  const worktree = valueOf('--worktree');
  const name = valueOf('--name') ?? path.basename(worktree ?? 'unnamed').replace(/^path:/, '');
  const model = valueOf('--model') ?? null;
  const effort = valueOf('--effort') ?? null;
  const specFile = valueOf('--spec-file');
  let spec = '';
  try { spec = specFile ? fs.readFileSync(specFile, 'utf8') : ''; } catch {}
  const control = readControl();
  if (control.failStartRemaining > 0) {
    control.failStartRemaining -= 1;
    writeControl(control);
    logCall({ cmd: 'worker-start', name, ok: false, worktree, model, effort });
    process.stderr.write('simulated worker-start failure: orca host temporarily unavailable\\n');
    process.exit(1);
  }
  const number = Number(control.nextDispatch ?? 1);
  control.nextDispatch = number + 1;
  writeControl(control);
  const dispatchId = 'ctx_fake_' + String(number).padStart(3, '0');
  fs.writeFileSync(path.join(workersDir, dispatchId + '.json'), JSON.stringify({
    name, startedAt: Date.now(), durationMs: Number(control.durationMs ?? 0),
    finalState: control.finalState ?? 'succeeded',
    resultText: control.resultText || ('模拟结果 ' + dispatchId), spec,
  }));
  logCall({ cmd: 'worker-start', name, ok: true, dispatchId, worktree, model, effort });
  process.stdout.write(JSON.stringify({ ok: true, result: { dispatchId, workspace: '/tmp/fake-orca/' + name } }));
  process.exit(0);
}
if (command === 'worker-show') {
  const dispatchId = valueOf('--dispatch');
  const file = path.join(workersDir, String(dispatchId) + '.json');
  if (!fs.existsSync(file)) { process.stderr.write('unknown dispatch ' + dispatchId + '\\n'); process.exit(1); }
  const worker = JSON.parse(fs.readFileSync(file, 'utf8'));
  const state = Date.now() - worker.startedAt >= worker.durationMs ? worker.finalState : 'working';
  process.stdout.write(JSON.stringify({ ok: true, result: { worker: { state }, dispatch: { status: state } } }));
  process.exit(0);
}
if (command === 'worker-read') {
  const dispatchId = valueOf('--dispatch');
  const file = path.join(workersDir, String(dispatchId) + '.json');
  if (!fs.existsSync(file)) { process.stderr.write('unknown dispatch ' + dispatchId + '\\n'); process.exit(1); }
  const worker = JSON.parse(fs.readFileSync(file, 'utf8'));
  process.stdout.write(JSON.stringify({ ok: true, result: { transcript: { messages: [{ role: 'assistant', blocks: [{ type: 'text', text: worker.resultText }] }] } } }));
  process.exit(0);
}
process.stderr.write('fake orca: unsupported ' + args.join(' ') + '\\n');
process.exit(1);
`;
  writeFileSync(fakeOrcaPath, source, { mode: 0o755 });
  chmodSync(fakeOrcaPath, 0o755);
}

let ownerToken = '';
let businessToken = '';
let workerToken = '';
let bridgeUserId = '';

try {
  writeFakeOrca();
  updateControl({ nextDispatch: 1, failStartRemaining: 0, durationMs: 0, finalState: 'succeeded' });

  const ownerJson = admin('bootstrap', '--db', dbFile, '--workspace', 'WS-1', '--email', 'owner@example.com', '--name', 'Owner');
  ownerToken = field(ownerJson, 'token');
  bridgeUserId = field(admin('member', 'add', '--db', dbFile, '--workspace', 'WS-1', '--email', 'linmo@example.com', '--name', 'linmo', '--role', 'member', '--kind', 'agent'), 'userId');

  await startServer();
  businessToken = (await api('/api/matterIdentity/createUserToken', ownerToken, {
    args: { request: { requestId: 'smoke-bridge-pat', userId: bridgeUserId, name: 'linmo-bridge-smoke', scopes: ['resource.view', 'issue.write', 'document.write', 'comment.write', 'channel.read', 'channel.post', 'channel.manage'] } },
  })).token;
  workerToken = (await api('/api/matterIdentity/createUserToken', ownerToken, {
    args: { request: { requestId: 'smoke-worker-pat', userId: bridgeUserId, name: 'linmo-worker-smoke', scopes: ['channel.work'] } },
  })).token;
  writeFileSync(businessTokenFile, businessToken, { mode: 0o600 });
  writeFileSync(workerTokenFile, workerToken, { mode: 0o600 });

  const channel = await tool(ownerToken, 'matter_channel', { action: 'create', requestId: 'smoke:channel', name: 'bridge-smoke' });
  check('创建临时频道 CHN-1', channel.id === 'CHN-1', `id=${channel.id}`);
  await tool(ownerToken, 'matter_channel', { action: 'addParticipant', channelId: 'CHN-1', memberId: bridgeUserId, role: 'worker' });
  const issue = await tool(businessToken, 'matter_issue', {
    action: 'create', requestId: 'orca:item:bridge-smoke:issue', title: '桥 worker 端到端', issueType: 'task',
    status: 'todo', assignees: [bridgeUserId], md: '来源：Orca Item (host=studio, uid=bridge-smoke)\n请经桥 worker 完成并回写。',
  });
  check('创建关联工单 ISS-1', issue.id === 'ISS-1', `id=${issue.id}`);
  const request1 = await tool(ownerToken, 'matter_channel', {
    action: 'request', requestId: 'smoke:req:1', channelId: 'CHN-1', assigneeId: bridgeUserId,
    bodyMd: '请处理 ISS-1 并回复完成结果', maxAttempts: 2,
  });
  check('创建频道请求 DSP-1', request1.handoff.id === 'DSP-1', `handoff=${request1.handoff.id}`);
  const linked = await tool(ownerToken, 'matter_channel', { action: 'linkIssue', handoffId: 'DSP-1', issueId: 'ISS-1' });
  check('请求关联工单 ISS-1', linked.linkedIssueId === 'ISS-1', `linkedIssueId=${linked.linkedIssueId}`);

  spawnBridge();
  await waitFor(() => bridgeLog.includes('bridge worker orca-bridge-smoke (runtime=orca) registered'), 8000, 'bridge registered');
  await waitFor(() => bridgeLog.includes('sse wake-up connected'), 8000, 'sse connected');
  const completed1 = await waitFor(async () => {
    const handoff = await tool(ownerToken, 'matter_channel', { action: 'getHandoff', handoffId: 'DSP-1' });
    return handoff.status === 'completed' ? handoff : null;
  }, 15000, 'DSP-1 completed');
  check('真实工单/频道请求自动接单并完成', completed1.attemptCount === 1 && completed1.leaseVersion === 1 && completed1.resultMessageId !== undefined, `status=${completed1.status} attempt=${completed1.attemptCount} leaseV=${completed1.leaseVersion}`);
  const read1 = await tool(ownerToken, 'matter_channel', { action: 'read', channelId: 'CHN-1', since: 0 });
  const result1 = read1.messages.find((message) => message.kind === 'result' && message.bodyMd.includes('模拟结果 ctx_fake_001'));
  check('结果消息写入频道结果正文', result1 !== undefined, `resultMessage=${completed1.resultMessageId}`);
  const issueAfter1 = await waitFor(async () => {
    const view = await tool(ownerToken, 'matter_issue', { action: 'get', issueId: 'ISS-1' });
    return view.issue.status === 'in_review' ? view : null;
  }, 5000, 'issue ISS-1 in_review');
  check('工单自动推进到 in_review', issueAfter1.issue.status === 'in_review', `status=${issueAfter1.issue.status}`);
  const comments1 = await tool(ownerToken, 'matter_comment', { action: 'list', entityKind: 'issue', entityId: 'ISS-1' });
  const resultComment = comments1.find((comment) => String(comment.md ?? comment.text ?? '').includes('Orca Worker 已完成 Agent Channel 请求 DSP-1'));
  check('结果评论回写工单并带 Orca worker 链接', resultComment !== undefined && String(resultComment.md ?? resultComment.text ?? '').includes('ctx_fake_001'), `comments=${comments1.length}`);
  const firstStart = successfulStarts()[0];
  check(
    '首条任务只启动 1 次 Orca worker 且带显式模型',
    successfulStarts().length === 1
      && firstStart.worktree === 'path:/tmp/fake-worktrees/matter-dsp-1-v1'
      && firstStart.model === 'minimax-cn-coding-plan/DeepSeek-Flash'
      && firstStart.effort === 'high',
    JSON.stringify({ worktree: firstStart?.worktree, model: firstStart?.model, effort: firstStart?.effort }),
  );
  const state1 = await waitFor(() => {
    if (!existsSync(stateFile)) return null;
    try { const parsed = JSON.parse(readFileSync(stateFile, 'utf8')); return parsed.attempts?.['DSP-1']?.status === 'completed' ? parsed : null; } catch { return null; }
  }, 3000, 'state DSP-1 completed');
  check('状态文件记录完成与 dispatchId 供去重', state1.attempts['DSP-1'].dispatchId === 'ctx_fake_001', JSON.stringify(state1.attempts['DSP-1']));

  // Single-instance pid lock rejects a second daemon sharing the state file.
  const second = spawn(process.execPath, [workerScript], { cwd: repoRoot, env: bridgeEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  let secondLog = '';
  second.stdout.on('data', (chunk) => { secondLog += String(chunk); });
  second.stderr.on('data', (chunk) => { secondLog += String(chunk); });
  await waitFor(() => second.exitCode !== null, 5000, 'second bridge exits on lock');
  check('单实例锁拒绝重复启动的桥 worker', second.exitCode !== 0 && secondLog.includes('BRIDGE_LOCKED'), `exit=${second.exitCode}`);
  check('第二个实例退出不影响常驻实例', bridge !== undefined && bridge.exitCode === null, `exitCode=${String(bridge?.exitCode)}`);

  // Duplicate requestId + bridge restart must not duplicate work or comments.
  const duplicateRequest = await tool(ownerToken, 'matter_channel', {
    action: 'request', requestId: 'smoke:req:1', channelId: 'CHN-1', assigneeId: bridgeUserId,
    bodyMd: '请处理 ISS-1 并回复完成结果', maxAttempts: 2,
  });
  const detailAfterDuplicate = await channelDetail(businessToken, 'CHN-1');
  check('同一 requestId 重投不新增 Handoff', duplicateRequest.handoff.id === 'DSP-1' && detailAfterDuplicate.handoffs.length === 1, `handoffs=${detailAfterDuplicate.handoffs.length}`);
  await stopBridge();
  spawnBridge();
  await waitFor(() => bridgeLog.slice(bridgeLogOffset).includes('sse wake-up connected'), 8000, 'bridge restarted and SSE reconnected');
  await sleep(600);
  const commentsAfterRestart = await tool(ownerToken, 'matter_comment', { action: 'list', entityKind: 'issue', entityId: 'ISS-1' });
  check('桥 worker 重启后不重复启动任务或重复评论', successfulStarts().length === 1 && commentsAfterRestart.length === comments1.length, `starts=${successfulStarts().length} comments=${commentsAfterRestart.length}`);

  // Server outage: fetch failures must not stop the daemon, SSE must reconnect,
  // and a new request after recovery must complete without manual steps.
  const outageOffset = bridgeLog.length;
  const sseBeforeOutage = (bridgeLog.match(/sse wake-up connected/g) ?? []).length;
  await stopServer();
  await sleep(1000);
  check('Matter 断线期间桥 worker 仍在运行（不被 fetch failed 终止）', bridge !== undefined && bridge.exitCode === null, `exitCode=${String(bridge?.exitCode)}`);
  await waitFor(() => /network error: fetch failed|sse wake-up failed|bridge worker loop error/.test(bridgeLog.slice(outageOffset)), 6000, 'bridge logged transient fetch failure');
  check('断线期间记录重试而非退出', !bridgeLog.slice(outageOffset).includes('bridge worker stopped:'), 'stopped=false');
  await startServer();
  await waitFor(() => (bridgeLog.slice(outageOffset).match(/sse wake-up connected/g) ?? []).length >= 1, 10000, 'SSE reconnected after server restart');
  check('Matter 恢复后 SSE 自动重连', (bridgeLog.match(/sse wake-up connected/g) ?? []).length > sseBeforeOutage, `connections=${(bridgeLog.match(/sse wake-up connected/g) ?? []).length}`);
  const request2 = await tool(ownerToken, 'matter_channel', {
    action: 'request', requestId: 'smoke:req:2', channelId: 'CHN-1', assigneeId: bridgeUserId,
    bodyMd: '断线恢复后继续处理', maxAttempts: 2,
  });
  const completed2 = await waitFor(async () => {
    const handoff = await tool(ownerToken, 'matter_channel', { action: 'getHandoff', handoffId: request2.handoff.id });
    return handoff.status === 'completed' ? handoff : null;
  }, 15000, 'DSP-2 completed after outage');
  check('断线恢复后新请求自动完成', completed2.attemptCount === 1 && successfulStarts().length === 2, `attempt=${completed2.attemptCount} starts=${successfulStarts().length}`);

  // Lease renewal: task runs longer than the 1.5s lease; heartbeats keep attempt 1 alive.
  await tool(ownerToken, 'matter_channel', { action: 'updatePolicy', channelId: 'CHN-1', policy: { leaseMs: 1500 } });
  updateControl({ durationMs: 3500, finalState: 'succeeded', resultText: '租约续租结果：完成' });
  const request3 = await tool(ownerToken, 'matter_channel', {
    action: 'request', requestId: 'smoke:req:3', channelId: 'CHN-1', assigneeId: bridgeUserId,
    bodyMd: '慢任务测试租约续租', maxAttempts: 2,
  });
  const completed3 = await waitFor(async () => {
    const handoff = await tool(ownerToken, 'matter_channel', { action: 'getHandoff', handoffId: request3.handoff.id });
    return handoff.status === 'completed' ? handoff : null;
  }, 15000, 'DSP-3 slow task completed');
  check('长于租约的任务靠 heartbeat 保持 attempt 1 并完成', completed3.attemptCount === 1 && completed3.leaseVersion === 1, `attempt=${completed3.attemptCount} leaseV=${completed3.leaseVersion}`);
  const read3 = await tool(ownerToken, 'matter_channel', { action: 'read', channelId: 'CHN-1', since: 0 });
  check('长任务结果正文写入频道', read3.messages.some((message) => message.kind === 'result' && message.bodyMd.includes('租约续租结果：完成')), 'result found');
  await tool(ownerToken, 'matter_channel', { action: 'updatePolicy', channelId: 'CHN-1', policy: { leaseMs: 600000 } });
  updateControl({ durationMs: 0, finalState: 'succeeded', resultText: '' });

  // Permanent worker failure -> failed (no auto retry); manual retry creates a new Handoff and succeeds.
  updateControl({ durationMs: 0, finalState: 'failed' });
  const request4 = await tool(ownerToken, 'matter_channel', {
    action: 'request', requestId: 'smoke:req:4', channelId: 'CHN-1', assigneeId: bridgeUserId,
    bodyMd: '失败演练：Orca worker 非零退出', maxAttempts: 2,
  });
  const failed4 = await waitFor(async () => {
    const handoff = await tool(ownerToken, 'matter_channel', { action: 'getHandoff', handoffId: request4.handoff.id });
    return handoff.status === 'failed' ? handoff : null;
  }, 15000, 'DSP-4 failed');
  check('Orca worker 失败记录 failed 且不自动重跑', failed4.errorCode === 'ORCA_WORKER_FAILED' && failed4.attemptCount === 1, `code=${failed4.errorCode} attempt=${failed4.attemptCount}`);
  const stateAfter4 = await waitFor(() => {
    try { return JSON.parse(readFileSync(stateFile, 'utf8')).attempts?.[failed4.id]?.status === 'failed' ? JSON.parse(readFileSync(stateFile, 'utf8')) : null; } catch { return null; }
  }, 3000, 'state DSP-4 failed');
  check('失败写入状态文件', stateAfter4.attempts[failed4.id].errorCode === 'ORCA_WORKER_FAILED', JSON.stringify(stateAfter4.attempts[failed4.id]));
  updateControl({ durationMs: 0, finalState: 'succeeded', resultText: '' });
  const startsBeforeRetry = successfulStarts().length;
  const retried = await tool(ownerToken, 'matter_channel', { action: 'retry', requestId: 'smoke:retry:4', handoffId: failed4.id, bodyMd: '人工重试处理该请求' });
  const completedRetry = await waitFor(async () => {
    const handoff = await tool(ownerToken, 'matter_channel', { action: 'getHandoff', handoffId: retried.handoff.id });
    return handoff.status === 'completed' ? handoff : null;
  }, 15000, 'retried handoff completed');
  check('失败后人工 retry 生成新 Handoff 并完成', completedRetry.id !== failed4.id && completedRetry.status === 'completed' && successfulStarts().length === startsBeforeRetry + 1, `new=${completedRetry.id}`);

  // Retryable start failure -> retry_wait under maxAttempts 2; exhausted maxAttempts 1 -> dead letter.
  await stopBridge();
  await tool(ownerToken, 'matter_channel', { action: 'updatePolicy', channelId: 'CHN-1', policy: { retryBaseMs: 500, retryCapMs: 2000 } });
  const issueRetry = await tool(ownerToken, 'matter_issue', {
    action: 'create', requestId: 'orca:item:bridge-smoke:issue-retry', title: '可重试失败回写', issueType: 'task', status: 'todo', assignees: [bridgeUserId],
  });
  updateControl({ failStartRemaining: 1 });
  const request5 = await tool(ownerToken, 'matter_channel', {
    action: 'request', requestId: 'smoke:req:5', channelId: 'CHN-1', assigneeId: bridgeUserId,
    bodyMd: '模拟 Orca 启动瞬态失败（maxAttempts=2）', maxAttempts: 2,
  });
  await tool(ownerToken, 'matter_channel', { action: 'linkIssue', handoffId: request5.handoff.id, issueId: issueRetry.id });
  spawnBridge();
  await waitFor(() => bridgeLog.slice(bridgeLogOffset).includes('bridge worker orca-bridge-smoke (runtime=orca) registered'), 8000, 'bridge registered for retry_wait');
  const retryWait = await waitFor(async () => {
    const handoff = await tool(ownerToken, 'matter_channel', { action: 'getHandoff', handoffId: request5.handoff.id });
    return handoff.status === 'retry_wait' ? handoff : null;
  }, 15000, 'DSP-6 retry_wait');
  check('可重试启动失败进入 retry_wait 等待 Host 调度', retryWait.errorCode === 'ORCA_START_FAILED' && retryWait.attemptCount === 1, `code=${retryWait.errorCode} attempt=${retryWait.attemptCount}`);
  const commentsRetry = await waitFor(async () => {
    const comments = await tool(ownerToken, 'matter_comment', { action: 'list', entityKind: 'issue', entityId: issueRetry.id });
    return comments.some((comment) => {
      const text = String(comment.md ?? comment.text ?? '');
      return text.includes('retry_wait') && text.includes('ORCA_START_FAILED');
    }) ? comments : null;
  }, 5000, 'retry_wait failure comment');
  check('retry_wait 失败原因评论回写工单', commentsRetry.some((comment) => {
    const text = String(comment.md ?? comment.text ?? '');
    return text.includes('retry_wait') && text.includes('ORCA_START_FAILED');
  }), `comments=${commentsRetry.length}`);
  await tool(ownerToken, 'matter_channel', { action: 'cancel', requestId: 'smoke:cancel:5', handoffId: retryWait.id });

  await stopBridge();
  const issueDead = await tool(ownerToken, 'matter_issue', {
    action: 'create', requestId: 'orca:item:bridge-smoke:issue-dead', title: '死信回写', issueType: 'task', status: 'todo', assignees: [bridgeUserId],
  });
  updateControl({ failStartRemaining: 1 });
  const request6 = await tool(ownerToken, 'matter_channel', {
    action: 'request', requestId: 'smoke:req:6', channelId: 'CHN-1', assigneeId: bridgeUserId,
    bodyMd: '模拟 Orca 启动瞬态失败（maxAttempts=1）', maxAttempts: 1,
  });
  await tool(ownerToken, 'matter_channel', { action: 'linkIssue', handoffId: request6.handoff.id, issueId: issueDead.id });
  spawnBridge();
  await waitFor(() => bridgeLog.slice(bridgeLogOffset).includes('bridge worker orca-bridge-smoke (runtime=orca) registered'), 8000, 'bridge registered for dead letter');
  const dead = await waitFor(async () => {
    const handoff = await tool(ownerToken, 'matter_channel', { action: 'getHandoff', handoffId: request6.handoff.id });
    return handoff.status === 'dead' ? handoff : null;
  }, 15000, 'DSP-7 dead');
  check('可重试失败耗尽 maxAttempts 进入 dead 死信', dead.errorCode === 'ORCA_START_FAILED' && dead.attemptCount === 1, `code=${dead.errorCode} attempt=${dead.attemptCount}`);
  await waitFor(() => bridgeLog.includes('DEAD-LETTER'), 3000, 'dead letter logged');
  const stateDead = await waitFor(() => {
    try {
      const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
      return parsed.deadLetters?.some((entry) => entry.handoffId === dead.id && entry.errorCode === 'ORCA_START_FAILED') ? parsed : null;
    } catch { return null; }
  }, 3000, 'state dead letter');
  check('死信写入状态文件 deadLetters', stateDead.deadLetters.some((entry) => entry.handoffId === dead.id && entry.retryable === true), JSON.stringify(stateDead.deadLetters.slice(-1)));
  const commentsDead = await tool(ownerToken, 'matter_comment', { action: 'list', entityKind: 'issue', entityId: issueDead.id });
  check('死信原因与人工 retry 提示回写工单评论', commentsDead.some((comment) => String(comment.md ?? comment.text ?? '').includes('死信（dead，ORCA_START_FAILED）')), `comments=${commentsDead.length}`);

  await stopBridge();
  check('桥 worker 优雅退出并释放单实例锁', !existsSync(lockFile), `lockExists=${existsSync(lockFile)}`);
  await stopServer();

  const dbBytes = existsSync(dbFile) ? readFileSync(dbFile).toString('latin1') : '';
  const walBytes = existsSync(`${dbFile}-wal`) ? readFileSync(`${dbFile}-wal`).toString('latin1') : '';
  const stateText = existsSync(stateFile) ? readFileSync(stateFile, 'utf8') : '';
  const leaks = [businessToken, workerToken, ownerToken].filter((secret) => secret !== '' && (
    serverLogText.includes(secret) || bridgeLog.includes(secret) || stateText.includes(secret) || dbBytes.includes(secret) || walBytes.includes(secret)
  ));
  check('令牌明文不进入日志、状态文件与 SQLite', leaks.length === 0, `leaks=${leaks.length}`);
  check('临时令牌文件权限为 0600', statSync(businessTokenFile).mode % 512 === 384 && statSync(workerTokenFile).mode % 512 === 384, 'mode=0600');
} catch (error) {
  check('执行未抛异常', false, error instanceof Error ? error.message : String(error));
  if (bridgeLog !== '') process.stderr.write(`\n--- bridge log tail ---\n${bridgeLog.split('\n').slice(-30).join('\n')}\n`);
} finally {
  await stopBridge();
  await stopServer();
  rmSync(tmp, { recursive: true, force: true });
}

let failed = 0;
for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.label}${item.detail === '' ? '' : ` · ${item.detail}`}`);
  if (!item.ok) failed += 1;
}
console.log(`\n${checks.length - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
