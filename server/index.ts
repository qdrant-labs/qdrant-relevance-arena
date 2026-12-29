/*
 * SPDX-License-Identifier: Apache-2.0
 */
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { Claude } from './claude.ts';
import { Judge } from './judge.ts';
import type { Cutoff } from './metrics.ts';
import { Qdrant } from './qdrant.ts';
import { Runner } from './runner.ts';
import { Store } from './store.ts';

const {
  QDRANT_URL = 'http://localhost:6333',
  QDRANT_API_KEY,
  HOST = '127.0.0.1',
  PORT = '5601',
  DATA_FILE = 'data/arena.db',
  RELEVANCE_CUTOFF = 'auto',
  ALLOWED_HOSTS = '',
  ANTHROPIC_API_KEY,
  ANTHROPIC_BASE_URL,
  JUDGE_MODELS = 'claude-opus-5-6,claude-sonnet-5-6,claude-haiku-5-5',
} = process.env;

const splitList = (text: string) => text.split(',').map((item) => item.trim()).filter(Boolean);

const cutoff: Cutoff = RELEVANCE_CUTOFF === 'auto' ? 'auto' : Number(RELEVANCE_CUTOFF);
if (cutoff !== 'auto' && !Number.isFinite(cutoff)) {
  console.error('RELEVANCE_CUTOFF must be "auto" or a number');
  process.exit(1);
}

const store = new Store(DATA_FILE);
const qdrant = new Qdrant(QDRANT_URL, QDRANT_API_KEY);
const runner = new Runner(store, qdrant, cutoff);
const claude = new Claude({
  apiKey: ANTHROPIC_API_KEY,
  url: ANTHROPIC_BASE_URL,
  models: splitList(JUDGE_MODELS),
});
const judge = new Judge(store, qdrant, claude);
const interrupted = runner.recover() + judge.recover();
if (interrupted) console.log(`Marked ${interrupted} interrupted experiment(s) or judgment list(s) as failed`);

const server = createApp({
  store,
  qdrant,
  runner,
  claude,
  judge,
  uiDir: fileURLToPath(new URL('../dist', import.meta.url)),
  allowedHosts: splitList(ALLOWED_HOSTS.toLowerCase()),
});

server.on('error', (error) => {
  console.error(error.message);
  process.exit(1);
});
server.listen(Number(PORT), HOST, () => {
  console.log(`Relevance Arena: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`Qdrant: ${QDRANT_URL}`);
  console.log(`LLM judgments: ${claude.models.join(', ') || 'off, ANTHROPIC_API_KEY is not set'}`);
});

let closing = false;
async function shutDown() {
  if (closing) return;
  closing = true;
  server.close();
  server.closeIdleConnections();
  await Promise.all([runner.stop(), judge.stop()]);
  store.close();
  process.exit(0);
}
process.on('SIGINT', shutDown);
process.on('SIGTERM', shutDown);
