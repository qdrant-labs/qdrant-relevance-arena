// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { Claude } from '../server/claude.ts';
import { Judge } from '../server/judge.ts';
import { variantsOf } from '../server/optimizer.ts';
import { Qdrant } from '../server/qdrant.ts';
import { Runner } from '../server/runner.ts';
import { Store } from '../server/store.ts';

const text = { text: '%queryText%' };
const hybrid = (query: object = { fusion: 'rrf' }, limit = 30) => ({
  prefetch: [
    { query: text, using: 'title', limit },
    { query: text, using: 'body', limit },
  ],
  query,
  doc_id_field: 'sku',
});
const variants = (query: object, k = 10) => variantsOf(JSON.stringify(query), k);

test('variants keep the query and change only its settings', () => {
  const [current, ...others] = variants(hybrid());
  assert.equal(current.isCurrent, true);
  assert.equal(current.name, 'RRF, equal weights, prefetch 30');
  assert.deepEqual(JSON.parse(current.query), hybrid());
  assert.equal(others.length, 18);
  assert.equal(new Set(others.map(({ name }) => name)).size, 18);
  assert.equal(others[0].name, 'RRF, title 10% / body 90%, prefetch 20');
  assert.deepEqual(JSON.parse(others[0].query), {
    ...hybrid({ rrf: { weights: [0.2, 1.8] } }, 20),
  });
  for (const { parameters } of others) {
    assert.equal(parameters.weights[0] + parameters.weights[1], 2);
  }
});

test('current settings are not tried twice, and a chosen constant stays', () => {
  assert.equal(variants(hybrid({ fusion: 'rrf' }, 20)).length, 18);
  assert.equal(variants(hybrid({ dbsf: {} }, 50)).length, 18);
  const [current, next] = variants(hybrid({ rrf: { k: 60, weights: [1, 3] } }));
  assert.equal(current.name, 'RRF, title 25% / body 75%, prefetch 30');
  assert.deepEqual(JSON.parse(next.query).query, { rrf: { k: 60, weights: [0.2, 1.8] } });
});

test('three searches are tried equal and each one emphasized', () => {
  const query = hybrid();
  query.prefetch.push({ query: text, using: 'title', limit: 30 });
  const list = variants(query);
  assert.equal(list.length, 16);
  assert.equal(list[2].name, 'RRF, title #1 60% / body 20% / title #2 20%, prefetch 20');
});

test('queries that cannot be optimized are explained', () => {
  const rejected = (query: object, message: RegExp) => assert.throws(() => variants(query), message);
  rejected({ query: text }, /needs a hybrid query/);
  rejected({ ...hybrid(), prefetch: [hybrid().prefetch[0]] }, /at least 2 searches/);
  rejected(hybrid({ formula: {} }), /"rrf" or "dbsf"/);
  rejected({ ...hybrid(), score_threshold: 0.5 }, /score_threshold/);
});

/** Documents that the fake Qdrant finds by ID. */
let byId: string[];
const servers: Server[] = [];
let store: Store;
let runner: Runner;
let judge: Judge;
let base: string;
let searches: any[];
let rated: string[];
let fetched: any[];
/** Answers a search in the fake Qdrant. Document IDs, or an error. */
let answer: (body: any) => string[] | { status: number };

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const serve = (reply: (body: any) => { status?: number; body: any }) =>
  listen(
    createServer(async (request, response) => {
      let input = '';
      for await (const chunk of request) input += chunk;
      const { status = 200, body } = reply(JSON.parse(input));
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    })
  );

before(async () => {
  const qdrant = new Qdrant(
    await serve((body) => {
      if (body.ids) {
        const result = byId.map((id) => ({ id, payload: { title: `by ID: ${id}` } }));
        fetched.push(body);
        return { body: { result } };
      }
      searches.push(body);
      const found = answer(body);
      if (!Array.isArray(found)) return { status: found.status, body: { status: { error: 'broken' } } };
      const points = found.slice(0, body.limit).map((id) => ({ id, payload: { title: id } }));
      return { body: { time: 0.001, result: { points } } };
    })
  );
  const url = await serve((body) => {
    const documents = JSON.parse(body.messages[0].content.match(/\[\{"id":1.*\}\]/s)[0]);
    rated.push(...documents.map((d: any) => d.document.title));
    const ratings = documents.map(({ id }: any) => ({ id, score: 1 }));
    return {
      body: {
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: JSON.stringify({ ratings }) }],
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    };
  });
  const claude = new Claude({ apiKey: 'secret', models: ['m'], url, retryDelayMs: 1 });
  store = new Store(':memory:');
  judge = new Judge(store, qdrant, claude);
  runner = new Runner(store, qdrant, 'auto');
  base = await listen(createApp({ store, qdrant, runner, claude, judge, uiDir: '.', allowedHosts: [] }));
});

after(() => {
  servers.forEach((server) => server.close());
  store.close();
});

/** Only variants that favor the title put the relevant document first. DBSF finds an unrated one. */
const favorsTitle = (body: any) => body.query.rrf?.weights[0] > 1;
beforeEach(() => {
  searches = [];
  rated = [];
  fetched = [];
  byId = [];
  answer = (body) => (body.query.fusion === 'dbsf' ? ['new', 'good'] : favorsTitle(body) ? ['good', 'bad'] : ['bad', 'good']);
});

async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(`${base}/api/relevancy${path}`, {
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

async function setUp(texts: string[], query: object = { ...hybrid(), doc_id_field: undefined }) {
  return {
    type: 'HYBRID_OPTIMIZER',
    size: 5,
    querySetId: await create('/query_sets', { name: 'q', querySetQueries: texts.map((queryText) => ({ queryText })) }),
    searchConfigurationList: [
      await create('/search_configurations', { name: 'c', index: 'products', query: JSON.stringify(query) }),
    ],
    judgmentList: [
      await create('/judgments', {
        name: 'j',
        type: 'IMPORT_JUDGMENT',
        judgmentRatings: texts.map((text) => ({
          query: text,
          ratings: [{ docId: 'good', rating: 1 }, { docId: 'bad', rating: 0 }],
        })),
      }),
    ],
  };
}
async function optimize(input: object) {
  const id = await create('/experiments', input);
  await runner.idle();
  return source(`/experiments/${id}`);
}
const stored = async (index: string, query: object) =>
  (await call('POST', '/search', { query: { index, query, size: 1000 } })).body.result.hits.hits.map(
    (hit: any) => hit._source
  );

test('the optimizer ranks variants against the current settings', async () => {
  const experiment = await optimize(await setUp(['lamp', 'towel']));
  assert.equal(experiment.status, 'COMPLETED');
  assert.equal(experiment.results.length, 2);
  assert.equal(experiment.ranking.length, 19);
  const [best] = experiment.ranking;
  // Two shares score the same with every limit, so the first and cheapest one wins.
  assert.equal(best.name, 'RRF, title 70% / body 30%, prefetch 10');
  assert.equal(best.metrics.find((m: any) => m.metric === 'NDCG@5').value, 1);
  assert.deepEqual([best.better, best.worse, best.took], [2, 0, 1]);
  assert.equal(experiment.ranking.find((v: any) => v.isCurrent).better, 0);
  assert.deepEqual([experiment.documents, experiment.unratedDocuments], [6, 2]);
  assert.equal(searches.length, 38);
  assert.notDeepEqual(searches[0].query, searches[19].query); // Another variant starts.

  const evaluations = await stored('search-relevance-evaluation-result', { match: { experimentId: experiment.id } });
  assert.equal(evaluations.length, 38);
  const [variant] = await stored('search-relevance-experiment-variant', { terms: { _id: [best.variantId] } });
  assert.deepEqual(variant.parameters, best.parameters);
  assert.ok(evaluations.some((e: any) => e.experimentVariantId === best.variantId && e.variantName === best.name));
});

test('a query that always fails is skipped, and a variant that sometimes fails is not ranked', async () => {
  const usual = answer;
  answer = (body) => {
    const query = body.prefetch[0].query.text;
    if (query === 'broken') return { status: 400 };
    return query === 'towel' && body.query.fusion === 'dbsf' ? { status: 400 } : usual(body);
  };
  const experiment = await optimize(await setUp(['lamp', 'broken', 'towel']));
  assert.equal(experiment.status, 'COMPLETED');
  assert.deepEqual(experiment.skippedQueries.map((q: any) => q.queryText), ['broken']);
  assert.equal(experiment.failedVariants.length, 3);
  assert.match(experiment.failedVariants[0].error, /"towel": broken/);
  assert.equal(experiment.ranking.length, 16);
  assert.equal(experiment.unratedDocuments, 0);
});

test('an optimizer without any result has failed', async () => {
  answer = () => ({ status: 400 });
  assert.match((await optimize(await setUp(['lamp']))).errorMessage, /Every query failed.*broken/);
  answer = () => ({ status: 500 });
  searches = [];
  assert.match((await optimize(await setUp(['lamp', 'towel']))).errorMessage, /"lamp": broken/);
  assert.equal(searches.length, 1); // It doesn't go on while Qdrant is down.
});

test('a plain search or a large K is refused before anything runs', async () => {
  const plain = await setUp(['lamp'], { query: text });
  assert.match((await call('PUT', '/experiments', plain)).body.message, /needs a hybrid query/);
  const large = { ...(await setUp(['lamp'])), size: 101 };
  assert.match((await call('PUT', '/experiments', large)).body.message, /from 1 to 100/);
});

test('a model rates what the variants found, and a new run uses it', async () => {
  const input = await setUp(['lamp']);
  const experiment = await optimize(input);
  const list = { name: 'llm', type: 'LLM_JUDGMENT', modelId: 'm' };
  const first = await create('/judgments', { ...list, experimentId: experiment.id });
  await judge.idle();
  const judgment = await source(`/judgments/${first}`);
  assert.equal(judgment.status, 'COMPLETED');
  assert.equal(judgment.metadata.size, 5);
  assert.deepEqual(rated.sort(), ['bad', 'good', 'new']);

  rated = [];
  const again = await create('/judgments', { ...list, experimentId: experiment.id, existingJudgments: [first] });
  await judge.idle();
  assert.equal((await source(`/judgments/${again}`)).metadata.ratedDocuments, 3);
  assert.deepEqual(rated, []);

  searches = [];
  const next = await optimize({ type: input.type, judgmentList: [first], resultsFrom: experiment.id });
  assert.equal(next.unratedDocuments, 0);
  assert.equal(next.ranking.length, 19);
  assert.deepEqual([next.size, next.querySetId], [5, input.querySetId]);
  assert.deepEqual(searches, []);

  assert.match(
    (await call('PUT', '/judgments', { ...list, experimentId: 'nope' })).body.message,
    /existing experiment/
  );
});

test('exactly the recorded documents are rated, even if the searches now find others', async () => {
  const experiment = await optimize(await setUp(['lamp'], { ...hybrid(), doc_id_field: undefined }));
  answer = () => ['other', 'good'];
  byId = ['7'];
  const stored = store.listForExperiment('evaluation', experiment.id);
  for (const evaluation of stored) {
    const documentIds = evaluation.documentIds.map((id: string) => (id === 'bad' ? '7' : id === 'new' ? '8' : id));
    store.put('evaluation', { ...evaluation, documentIds } as typeof evaluation);
  }
  const id = await create('/judgments', {
    name: 'llm',
    type: 'LLM_JUDGMENT',
    modelId: 'm',
    contextFields: ['title'],
    ignoreFailure: true,
    experimentId: experiment.id,
  });
  await judge.idle();
  const [entry] = (await source(`/judgments/${id}`)).judgmentRatings;
  assert.deepEqual(rated.sort(), ['by ID: 7', 'good']);
  assert.deepEqual(entry.ratings.map((r: any) => r.docId).sort(), ['7', 'good']);
  assert.deepEqual(entry.failures, [{ docId: '8', error: 'The document no longer exists' }]);
  // The model may only see the chosen fields, also of documents fetched by ID.
  assert.deepEqual(fetched[0], { ids: [7, 8], with_payload: ['title'] });
});
