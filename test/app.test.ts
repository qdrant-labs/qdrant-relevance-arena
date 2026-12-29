// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { Claude } from '../server/claude.ts';
import { Judge } from '../server/judge.ts';
import { Qdrant } from '../server/qdrant.ts';
import { Runner } from '../server/runner.ts';
import { Store } from '../server/store.ts';

const API = '/api/relevancy';
const dir = mkdtempSync(join(tmpdir(), 'relevance-arena-'));
let store: Store;
let runner: Runner;
let qdrant: Qdrant;
let app: Server;
let fakeQdrant: Server;
let base: string;
let received: Array<{ path: string; body: any; key: string | undefined }> = [];
/** Answers a request to the fake Qdrant. */
let answer: (path: string, body: any) => { status?: number; body: any };

const listen = async (server: Server) => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const points = (...ids: Array<string | number>) => ({
  body: { time: 0.0015, result: { points: ids.map((id, i) => ({ id, score: 10 - i, payload: { n: id } })) } },
});

before(async () => {
  fakeQdrant = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    received.push({ path: request.url!, body, key: request.headers['api-key'] as string });
    const { status = 200, body: result } = answer(request.url!, body);
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(result));
  });
  writeFileSync(join(dir, 'index.html'), 'the page');
  mkdirSync(join(dir, 'lab'));
  writeFileSync(join(dir, 'lab/index.html'), 'the lab');
  qdrant = new Qdrant(await listen(fakeQdrant), 'secret');
  store = new Store(join(dir, 'test.db'));
  runner = new Runner(store, qdrant, 'auto');
  const claude = new Claude({ models: [] });
  const judge = new Judge(store, qdrant, claude);
  app = createApp({ store, qdrant, runner, claude, judge, uiDir: dir, allowedHosts: ['bench.example.com'] });
  base = await listen(app);
});

after(() => {
  app.close();
  fakeQdrant.close();
  store.close();
  rmSync(dir, { recursive: true });
});

beforeEach(() => {
  received = [];
  answer = () => points(1, 2);
});

async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(base + API + path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

async function create(path: string, body: unknown): Promise<string> {
  const result = await call('PUT', path, body);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return Object.values(result.body)[0] as string;
}

const source = async (path: string) => (await call('GET', path)).body.hits.hits[0]._source;

const querySet = (...texts: string[]) =>
  create('/query_sets', { name: 'q', querySetQueries: texts.map((queryText) => ({ queryText })) });
const configuration = (query: object = { query: { text: '%queryText%' }, using: 'title' }) =>
  create('/search_configurations', { name: 'c', index: 'products', query: JSON.stringify(query) });
const judgment = (query: string, rated: Record<string, number>) =>
  create('/judgments', {
    name: 'j',
    type: 'IMPORT_JUDGMENT',
    judgmentRatings: [
      { query, ratings: Object.entries(rated).map(([docId, rating]) => ({ docId, rating })) },
    ],
  });

async function evaluate(querySetId: string, configurationId: string, judgmentId: string) {
  const id = await create('/experiments', {
    type: 'POINTWISE_EVALUATION',
    querySetId,
    searchConfigurationList: [configurationId],
    judgmentList: [judgmentId],
    size: 5,
  });
  await runner.idle();
  const stored = async (index: string) =>
    (await call('POST', '/search', { query: { index, query: { match: { experimentId: id } }, size: 100 } }))
      .body.result.hits.hits.map((hit: any) => hit._source);
  return {
    id,
    experiment: await source(`/experiments/${id}`),
    evaluations: await stored('search-relevance-evaluation-result'),
    variants: await stored('search-relevance-experiment-variant'),
  };
}

test('an evaluation scores each query', async () => {
  const run = await evaluate(await querySet('lamp'), await configuration(), await judgment('lamp', { 1: 3, 2: 0 }));
  assert.equal(run.experiment.status, 'COMPLETED');
  assert.equal(run.experiment.name, `POINTWISE_EVALUATION-${run.id.slice(0, 8)}`);
  assert.deepEqual(run.evaluations[0].documentIds, ['1', '2']);
  assert.equal(run.evaluations[0].took, 1.5);
  assert.equal(run.evaluations[0].metrics.find((m: any) => m.metric === 'NDCG@5').value, 1);
  assert.deepEqual(received[0], {
    path: '/collections/products/points/query',
    key: 'secret',
    body: { query: { text: 'lamp' }, using: 'title', with_payload: false, limit: 5 },
  });
});

test('one failing query does not hide the others', async () => {
  answer = (_path, body) =>
    body.query.text === 'b' ? { status: 400, body: { status: { error: 'broken' } } } : points(1);
  const run = await evaluate(await querySet('a', 'b', 'c'), await configuration(), await judgment('a', { 1: 1 }));
  assert.equal(run.experiment.status, 'COMPLETED');
  assert.deepEqual(run.evaluations.map((e: any) => e.searchText), ['a', 'c']);
  assert.deepEqual(run.variants.map((v: any) => v.status), ['COMPLETED', 'ERROR', 'COMPLETED']);
  assert.equal(run.variants[1].results.error, 'broken');
});

test('an evaluation in which every query fails has failed', async () => {
  answer = () => ({ status: 404, body: { status: { error: 'no such collection' } } });
  const run = await evaluate(await querySet('a', 'b'), await configuration(), await judgment('a', { 1: 1 }));
  assert.equal(run.experiment.status, 'ERROR');
  assert.match(run.experiment.errorMessage, /no such collection/);
});

test('a comparison measures overlap, and fails if a query fails', async () => {
  const compare = async () => {
    const id = await create('/experiments', {
      type: 'PAIRWISE_COMPARISON',
      querySetId: await querySet('lamp'),
      searchConfigurationList: [await configuration(), await configuration({ query: { text: 'other' } })],
      size: 2,
    });
    await runner.idle();
    return source(`/experiments/${id}`);
  };
  answer = (_path, body) => (body.query.text === 'other' ? points(2, 3) : points(1, 2));
  const experiment = await compare();
  assert.equal(experiment.status, 'COMPLETED');
  assert.deepEqual(experiment.results[0].snapshots.map((s: any) => s.docIds), [['1', '2'], ['2', '3']]);
  assert.equal(experiment.results[0].metrics[0].value, 1 / 3);

  answer = (_path, body) =>
    body.query.text === 'other' ? { status: 400, body: { status: { error: 'broken' } } } : points(1);
  const failed = await compare();
  assert.equal(failed.status, 'ERROR');
  assert.match(failed.errorMessage, /lamp.*broken/);
});

test('doc_id_field groups points into documents', async () => {
  answer = () => ({
    body: { time: 0, result: { groups: [{ id: 'sku-1', hits: [{ id: 9, score: 2, payload: { sku: 'sku-1' } }] }] } },
  });
  const configurationId = await configuration({ query: { text: '%queryText%' }, doc_id_field: 'sku', offset: 3 });
  const run = await evaluate(await querySet('lamp'), configurationId, await judgment('lamp', { 'sku-1': 1 }));
  assert.deepEqual(run.evaluations[0].documentIds, ['sku-1']);
  assert.equal(received[0].path, '/collections/products/points/query/groups');
  assert.deepEqual(received[0].body, {
    query: { text: 'lamp' },
    group_by: 'sku',
    group_size: 1,
    with_payload: false,
    limit: 5,
  });

  answer = () => ({ body: { time: 0, result: [{ points: [{ id: 9, payload: { sku: 'sku-1' } }] }] } });
  const { body } = await call('POST', '/search', {
    query: { index: 'products', searchConfigurationId: configurationId, query: { terms: { _id: ['sku-1'] } } },
  });
  assert.equal(body.result.hits.hits[0]._id, 'sku-1');
});

test('documents by ID skip IDs that Qdrant cannot have', async () => {
  answer = () => ({ body: { result: [{ id: 7, payload: { title: 'x' } }] } });
  const search = (ids: string[]) =>
    call('POST', '/search', { query: { index: 'products', query: { terms: { _id: ids } } } });
  assert.equal((await search(['7', 'sku-1'])).body.result.hits.hits[0]._id, '7');
  assert.deepEqual(received[0].body.ids, [7]);
  assert.deepEqual((await search(['sku-1'])).body.result.hits.hits, []);
});

test('a live search uses the limit and reports errors as a result', async () => {
  const { body } = await call('POST', '/search', { query: { index: 'a/b', pipeline: '', query: { text: 'x' }, limit: 3 } });
  assert.equal(body.result.hits.hits[0]._score, 10);
  assert.deepEqual(received[0], {
    path: '/collections/a%2Fb/points/query',
    key: 'secret',
    body: { with_payload: true, query: { text: 'x' }, limit: 3 },
  });

  answer = () => ({ status: 400, body: { status: { error: 'bad query' } } });
  const failed = await call('POST', '/search', { query: { index: 'products', query: {} } });
  assert.deepEqual(failed.body, { errorMessage: { statusCode: 400, body: 'bad query' } });

  answer = () => ({ status: 403, body: 'forbidden' });
  const refused = await call('POST', '/search', { query: { index: 'products', query: {} } });
  assert.match(refused.body.errorMessage.body, /QDRANT_API_KEY/);
});

test('invalid input is explained', async () => {
  const rejected = async (path: string, body: unknown, message: RegExp) => {
    const result = await call('PUT', path, body);
    assert.equal(result.status, 400);
    assert.match(result.body.message, message);
  };
  await rejected('/query_sets', { name: '', querySetQueries: [{ queryText: 'a' }] }, /name is required/);
  await rejected('/query_sets', { name: 'x', querySetQueries: [] }, /at least one query/);
  await rejected(
    '/query_sets',
    { name: 'x', querySetQueries: [{ queryText: 'a', v: 1 }, { queryText: 'a', v: 2 }] },
    /appears twice/
  );
  await rejected('/search_configurations', { name: 'x', index: 'p', query: '{' }, /valid JSON/);
  await rejected('/judgments', { name: 'x', type: 'UBI_JUDGMENT' }, /type must be/);
  await rejected('/judgments', { name: 'x', type: 'LLM_JUDGMENT' }, /ANTHROPIC_API_KEY/);
  await rejected(
    '/judgments',
    { name: 'x', type: 'IMPORT_JUDGMENT', judgmentRatings: [{ query: 'a', ratings: [{ docId: '1', rating: 'NaN' }] }] },
    /must be a number/
  );
  await rejected('/experiments', { type: 'constructor', size: 5 }, /type must be/);
  await rejected('/experiments', { type: 'POINTWISE_EVALUATION', size: 5, querySetId: 'nope' }, /existing query set/);
});

test('an exact repeat of a query is stored once, with its fields', async () => {
  const query = { queryText: ' a ', vector: [1, 2], customFields: { lang: 'en' }, referenceAnswer: '' };
  const id = await create('/query_sets', { name: 'x', querySetQueries: [query, query] });
  assert.deepEqual((await source(`/query_sets/${id}`)).querySetQueries, [
    { queryText: 'a', customFields: { vector: [1, 2], lang: 'en' } },
  ]);
});

test('items in use cannot be deleted, and deleting an experiment removes its results', async () => {
  const querySetId = await querySet('lamp');
  const run = await evaluate(querySetId, await configuration(), await judgment('lamp', { 1: 1 }));
  const blocked = await call('DELETE', `/query_sets/${querySetId}`);
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.message, /1 experiment uses this/);

  assert.equal((await call('DELETE', `/experiments/${run.id}`)).status, 200);
  assert.deepEqual(store.listForExperiment('evaluation', run.id), []);
  assert.equal((await call('DELETE', `/query_sets/${querySetId}`)).status, 200);
  assert.equal((await call('GET', `/query_sets/${querySetId}`)).status, 404);
});

test('an experiment can be renamed', async () => {
  const run = await evaluate(await querySet('a'), await configuration(), await judgment('a', { 1: 1 }));
  assert.equal((await call('PATCH', `/experiments/${run.id}`, { name: 'New', status: 'ERROR' })).status, 200);
  const experiment = await source(`/experiments/${run.id}`);
  assert.equal(experiment.name, 'New');
  assert.equal(experiment.status, 'COMPLETED');
});

test('unfinished experiments are marked as failed after a restart', () => {
  store.put('experiment', { id: 'stuck', timestamp: '2026-01-01', status: 'PROCESSING', searchConfigurationList: [] });
  assert.equal(new Runner(store, qdrant, 'auto').recover(), 1);
  assert.equal(store.get('experiment', 'stuck')?.status, 'ERROR');
  store.delete('experiment', 'stuck');
});

test('other sites cannot use the API', async () => {
  const status = (headers: Record<string, string>, method = 'GET') =>
    new Promise<number>((done, fail) => {
      const { port } = app.address() as AddressInfo;
      httpRequest({ port, host: '127.0.0.1', path: `${API}/query_sets`, method, headers }, (response) => {
        response.resume();
        done(response.statusCode!);
      })
        .on('error', fail)
        .end();
    });
  assert.equal(await status({ host: 'localhost:1' }), 200);
  assert.equal(await status({ host: 'bench.example.com' }), 200);
  assert.equal(await status({ host: 'evil.example' }), 403);
  assert.equal(await status({ host: 'localhost:1', origin: 'http://localhost:1' }), 200);
  assert.equal(await status({ host: 'localhost:1', origin: 'https://evil.example' }), 403);
  assert.equal(await status({ host: 'localhost:1', 'content-type': 'text/plain' }, 'POST'), 415);
});

test('serves the lab with and without the slash', async () => {
  for (const path of ['/lab', '/lab/', '/lab/index.html']) {
    const response = await fetch(base + path);
    assert.equal(await response.text(), 'the lab');
    // Without the slash, the lab's relative links would point to the wrong folder.
    assert.match(response.url, /\/lab\/(index\.html)?$/);
  }
  assert.equal((await fetch(`${base}/nothing/`)).status, 404);
});

test('serves the page, and nothing outside its folder', async () => {
  assert.equal(await (await fetch(base)).text(), 'the page');
  assert.equal((await fetch(`${base}/missing.js`)).status, 404);
  assert.equal((await fetch(`${base}/..%2f..%2fetc%2fpasswd`)).status, 404);
  assert.equal((await fetch(`${base}/%00`)).status, 400);
  assert.equal((await fetch(`${base}/%zz`)).status, 400);
});
