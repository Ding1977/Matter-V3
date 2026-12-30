#!/usr/bin/env node
// Zero-dependency Matter MCP stdio bridge for Orca bots.
//
// Orca registers MCP servers as a command, so this proxy forwards one
// line-delimited JSON-RPC message at a time to Matter's single-POST /mcp
// endpoint and injects the bot's scoped bearer token. Each bot supplies its
// own token file; the bridge never shares credentials between bots.

import fs from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const botHome = resolve(scriptDir, '..', '..');
const configFile = join(scriptDir, 'config.json');
let config = {};
if (fs.existsSync(configFile)) {
  config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
}

const base = (process.env.MATTER_URL || config.url || 'http://192.168.3.153:3211').replace(/\/+$/, '');
let token = process.env.MATTER_BOT_TOKEN || '';
const tokenFile = process.env.MATTER_BOT_TOKEN_FILE || config.tokenFile || join(botHome, '.secrets', 'matter-bridge.token');

if (!token && tokenFile) {
  try {
    token = fs.readFileSync(tokenFile, 'utf8').trim();
  } catch (error) {
    process.stderr.write(`matter-mcp-bridge: cannot read token file (${tokenFile}); set MATTER_BOT_TOKEN or MATTER_BOT_TOKEN_FILE: ${error.message}\n`);
    process.exit(1);
  }
}
if (!token) {
  process.stderr.write('matter-mcp-bridge: set MATTER_BOT_TOKEN or MATTER_BOT_TOKEN_FILE\n');
  process.exit(1);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let queue = Promise.resolve();

async function forward(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    process.stderr.write('matter-mcp-bridge: invalid JSON from client\n');
    return;
  }
  const expectsResponse = typeof message.method === 'string' && Object.prototype.hasOwnProperty.call(message, 'id');
  try {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: line,
    });
    const body = await response.text();
    if (!expectsResponse) return;
    if (!body.trim()) {
      process.stdout.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32000, message: `empty response from Matter MCP (HTTP ${response.status})` },
      })}\n`);
      return;
    }
    process.stdout.write(`${body.trim()}\n`);
  } catch (error) {
    if (expectsResponse) {
      process.stdout.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32603, message: String(error instanceof Error ? error.message : error) },
      })}\n`);
    } else {
      process.stderr.write(`matter-mcp-bridge: forward error: ${String(error instanceof Error ? error.message : error)}\n`);
    }
  }
}

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  queue = queue.then(() => forward(trimmed));
});

rl.on('close', () => {
  queue.then(() => process.exit(0));
});
