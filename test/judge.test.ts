// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { Claude } from '../server/claude.ts';
import { Judge } from '../server/judge.ts';
import { Qdrant } from '../server/qdrant.ts';
import { Runner } from '../server/runner.ts';
import { Store } from '../server/store.ts';

const MODEL = 'claude-test';
type Reply = { status?: number; headers?: Record<string, string>; body: any };

let store: Store;
let judge: Judge;
let qdrant: Qdrant;
let claude: Claude;
let base: string;
const servers: Server[] = [];
/** Document IDs to payloads that the fake Qdrant returns, by query text. */
let found: Record<string, Record<string, object>>;
let searches: any[];
let prompts: any[];
/** Answers a request to the fake Claude. By default, it rates every document 0.5. */
let answer: (body: any, documents: Array<{ id: number; document: any }>) => Reply;

const says = (value: unknown, stop_reason = 'end_turn'): Reply => ({
  body: {
    stop_reason,
    content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(value) }],
    usage: { input_tokens: 100, output_tokens: 10 },
  },
});
const scores = (documents: Array<{ id: number }>, score: unknown = 0.5) =>
  says({ ratings: documents.map(({ id }) => ({ id, score })) });

async function serve(reply: (path: string, body: any, headers: any) => Reply): Promise<string> {
  const server = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const { status = 200, headers, body } = reply(request.url!, JSON.parse(text), request.headers);
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(JSON.stringify(body));
  });
  return listen(server);
}

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

before(async () => {
  qdrant = new Qdrant(
    await serve((_path, body) => {
      searches.push(body);
      const points = Object.entries(found[body.query.text] ?? {});
      return {
        body: { time: 0, result: { points: points.slice(0, body.limit).map(([id, payload]) => ({ id, payload })) } },
      };
    })
  );
  const url = await serve((path, body, headers) => {
    prompts.push({ path, body, headers });
    return answer(body, JSON.parse(body.messages[0].content.match(/\[\{"id":1.*\}\]/s)[0]));
  });
  claude = new Claude({ apiKey: 'secret', models: [MODEL], url, retryDelayMs: 1 });
  store = new Store(':memory:');
  judge = new Judge(store, qdrant, claude);
  const runner = new Runner(store, qdrant, 'auto');
  base = await listen(createApp({ store, qdrant, runner, claude, judge, uiDir: '.', allowedHosts: [] }));
});

after(() => {
  servers.forEach((server) => server.close());
  store.close();
});

beforeEach(() => {
  found = { lamp: { a: { title: 'desk lamp' }, b: { title: 'towel' } } };
  searches = [];
  prompts = [];
  answer = (_body, documents) => scores(documents);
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

const get = async (id: string) => (await call('GET', `/judgments/${id}`)).body.hits.hits[0]._source;

async function setUp(queries: string[]) {
  return {
    querySetId: await create('/query_sets', {
      name: 'q',
      querySetQueries: queries.map((queryText) => ({ queryText, hint: `about ${queryText}` })),
    }),
    configurationId: await create('/search_configurations', {
      name: 'c',
      index: 'products',
      query: JSON.stringify({ query: { text: '%queryText%' }, with_payload: false }),
    }),
  };
}

async function rate(queries: string[], options: object = {}) {
  const { querySetId, configurationId } = await setUp(queries);
  const id = await create('/judgments', {
    name: 'j',
    type: 'LLM_JUDGMENT',
    querySetId,
    searchConfigurationList: [configurationId],
    size: 5,
    modelId: MODEL,
    ...options,
  });
  await judge.idle();
  return { id, querySetId, configurationId, judgment: await get(id) };
}

test('a model rates what the search found', async () => {
  answer = (_body, documents) =>
    says({ ratings: documents.map(({ id, document }) => ({ id, score: document.title === 'towel' ? 0 : 0.9 })) });
  const { judgment } = await rate(['lamp', 'nothing']);
  assert.equal(judgment.status, 'COMPLETED');
  assert.deepEqual(judgment.judgmentRatings, [
    { query: 'lamp', ratings: [{ docId: 'a', rating: '0.9' }, { docId: 'b', rating: '0' }], failures: [] },
    { query: 'nothing', ratings: [], failures: [] },
  ]);
  assert.equal(judgment.metadata.failedQueries, 0);
  assert.equal(judgment.metadata.inputTokens, 100);
  // The payload is needed, whatever the search configuration says.
  assert.equal(searches[0].with_payload, true);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].path, '/v1/messages');
  assert.equal(prompts[0].headers['x-api-key'], 'secret');
  assert.equal(prompts[0].body.output_config.format.type, 'json_schema');
  assert.equal(
    prompts[0].body.messages[0].content,
    'SearchText: lamp; Hits: [{"id":1,"document":{"title":"desk lamp"}},{"id":2,"document":{"title":"towel"}}]'
  );
});

test('a custom prompt gets the query fields, and documents cannot add placeholders', async () => {
  found.lamp = { a: { title: '{{hint}} $&' } };
  answer = () => says({ ratings: [{ id: 1, relevance: 'RELEVANT' }] });
  const { judgment } = await rate(['lamp'], {
    promptTemplate: '{{queryText}}, {{ hint }}, {{unknown}}: {{hits}}',
    llmJudgmentRatingType: 'RELEVANT_IRRELEVANT',
    contextFields: ['title'],
  });
  assert.deepEqual(judgment.judgmentRatings[0].ratings, [{ docId: 'a', rating: '1.0' }]);
  assert.deepEqual(searches[0].with_payload, ['title']);
  assert.equal(
    prompts[0].body.messages[0].content,
    'lamp, about lamp, : [{"id":1,"document":{"title":"{{hint}} $&"}}]'
  );
});

test('missing and invalid ratings are failures, and a retry asks only for those', async () => {
  answer = () => says({ ratings: [{ id: 1, score: 0.7 }, { id: 2, score: 7 }, { id: 9, score: 1 }] });
  const { id, judgment, querySetId, configurationId } = await rate(['lamp'], { ignoreFailure: true });
  assert.equal(judgment.status, 'COMPLETED');
  assert.deepEqual(judgment.judgmentRatings[0].ratings, [{ docId: 'a', rating: '0.7' }]);
  assert.deepEqual(judgment.judgmentRatings[0].failures.map((f: any) => f.docId), ['b']);
  assert.equal(judgment.metadata.failedQueries, 1);

  answer = (_body, documents) => scores(documents, 0.1);
  assert.equal((await call('POST', `/judgments/retry/${id}`)).status, 200);
  await judge.idle();
  const retried = await get(id);
  assert.deepEqual(retried.judgmentRatings[0], {
    query: 'lamp',
    ratings: [{ docId: 'a', rating: '0.7' }, { docId: 'b', rating: '0.1' }],
    failures: [],
  });
  assert.equal(retried.metadata.failedQueries, 0);
  assert.equal(retried.metadata.error, undefined);
  assert.equal(retried.metadata.inputTokens, 200);
  assert.equal((await call('POST', `/judgments/retry/${id}`)).status, 400);

  // Another list can reuse the ratings without asking the model again.
  prompts = [];
  const reuse = await create('/judgments', {
    name: 'k', type: 'LLM_JUDGMENT', querySetId, searchConfigurationList: [configurationId],
    size: 5, modelId: MODEL, existingJudgments: [id],
  });
  await judge.idle();
  assert.deepEqual((await get(reuse)).judgmentRatings, retried.judgmentRatings);
  assert.equal(prompts.length, 0);
});

test('without "ignore failure", the first failure stops the list, and it cannot be used', async () => {
  const queries = Array.from({ length: 30 }, (_, i) => `q${i}`);
  found = Object.fromEntries(queries.map((query) => [query, { a: { title: 'x' } }]));
  answer = () => says({}, 'refusal');
  const { id, judgment, querySetId, configurationId } = await rate(queries);
  assert.equal(judgment.status, 'ERROR');
  assert.match(judgment.metadata.error, /declined/);
  assert.equal(judgment.metadata.failedQueries, 30);
  assert.ok(prompts.length <= 4);
  const result = await call('PUT', '/experiments', {
    type: 'POINTWISE_EVALUATION', querySetId, searchConfigurationList: [configurationId], judgmentList: [id], size: 5,
  });
  assert.equal(result.status, 400);
  assert.match(result.body.message, /Retry it first/);
});

test('a wrong key stops the list even when failures are ignored', async () => {
  answer = () => ({ status: 401, body: { error: { message: 'invalid x-api-key' } } });
  const { judgment } = await rate(['lamp'], { ignoreFailure: true });
  assert.equal(judgment.status, 'ERROR');
  assert.match(judgment.metadata.error, /Check ANTHROPIC_API_KEY/);
  assert.equal(prompts.length, 1);
});

test('a busy API and a malformed answer are tried again', async () => {
  const replies: Reply[] = [
    { status: 529, body: {} },
    { status: 429, headers: { 'retry-after': '0' }, body: {} },
  ];
  answer = (_body, documents) => replies.shift() ?? scores(documents);
  assert.equal((await rate(['lamp'])).judgment.status, 'COMPLETED');
  assert.equal(prompts.length, 3);

  prompts = [];
  answer = (_body, documents) =>
    prompts.length === 1 ? says({}, 'schema_enforcement_failed') : scores(documents);
  assert.equal((await rate(['lamp'])).judgment.status, 'COMPLETED');
});

test('documents are split over requests by size, and one that never fits fails', async () => {
  const text = (length: number) => ({ title: 'x'.repeat(length) });
  found.lamp = { a: text(3000), b: text(3000), c: text(30_000), d: {} };
  const { judgment } = await rate(['lamp'], { tokenLimit: 2000, ignoreFailure: true });
  assert.equal(prompts.length, 2);
  assert.deepEqual(judgment.judgmentRatings[0].ratings.map((r: any) => r.docId), ['a', 'b']);
  assert.deepEqual(
    judgment.judgmentRatings[0].failures.map((f: any) => [f.docId, /limit|payload/.exec(f.error)![0]]),
    [['c', 'limit'], ['d', 'payload']]
  );
});

test('ratings can be edited, all or none', async () => {
  answer = () => says({ ratings: [{ id: 1, score: 0.7 }] });
  const { id } = await rate(['lamp'], { ignoreFailure: true });
  const edit = (ratings: object[]) =>
    call('PUT', `/judgments/${id}`, { judgmentRatings: [{ query: 'lamp', ratings }] });
  assert.equal((await edit([{ docId: 'a', rating: '0.2' }, { docId: 'b', rating: '2' }])).status, 400);
  assert.equal((await edit([{ docId: 'a', rating: '0.2' }, { docId: 'z', rating: '1' }])).status, 404);
  assert.equal((await get(id)).judgmentRatings[0].ratings[0].rating, '0.7');

  assert.equal((await edit([{ docId: 'a', rating: '0.2' }, { docId: 'b', rating: '1' }])).status, 200);
  const edited = await get(id);
  assert.deepEqual(edited.judgmentRatings[0].ratings.map((r: any) => r.rating), ['0.2', '1']);
  assert.equal(edited.metadata.failedQueries, 0);

  const imported = await create('/judgments', {
    name: 'i', type: 'IMPORT_JUDGMENT', judgmentRatings: [{ query: 'lamp', ratings: [{ docId: 'a', rating: 1 }] }],
  });
  assert.equal((await call('PUT', `/judgments/${imported}`, { judgmentRatings: [] })).status, 400);
});

test('a prompt can be tried on real results', async () => {
  const { configurationId } = await setUp(['lamp']);
  const body = { modelId: MODEL, promptTemplate: '{{searchText}} {{hits}}', placeholderValues: { searchText: 'lamp' } };
  const tried = await call('POST', '/judgments/validate_prompt', { ...body, searchConfigurationId: configurationId });
  assert.equal(tried.body.success, true);
  assert.equal(JSON.parse(tried.body.rawResponse).ratings.length, 2);
  const missing = await call('POST', '/judgments/validate_prompt', body);
  assert.match(missing.body.message, /Select a search configuration/);
  assert.equal((await call('POST', '/models', {})).body.hits.hits[0]._id, MODEL);
});

test('invalid settings are explained', async () => {
  const { querySetId, configurationId } = await setUp(['lamp']);
  const valid = {
    name: 'j', type: 'LLM_JUDGMENT', querySetId, searchConfigurationList: [configurationId], size: 5, modelId: MODEL,
  };
  const cases: Array<[object, RegExp]> = [
    [{ modelId: 'other' }, /one of these models/],
    [{ promptTemplate: '{{searchText}}' }, /\{\{hits\}\}/],
    [{ size: null }, /K value/],
    [{ tokenLimit: 5 }, /token limit/],
    [{ searchConfigurationList: [] }, /at least one search configuration/],
    [{ existingJudgments: ['nope'] }, /existing judgment list/],
  ];
  for (const [change, message] of cases) {
    const result = await call('PUT', '/judgments', { ...valid, ...change });
    assert.equal(result.status, 400);
    assert.match(result.body.message, message);
  }
});

test('a stopped server keeps the ratings, and a retry continues', async () => {
  const { id } = await rate(['lamp']);
  const judgment = store.get('judgment', id)!;
  store.put('judgment', { ...judgment, status: 'PROCESSING', metadata: { ...judgment.metadata, totalQueries: 2 } });
  assert.equal((await call('PUT', `/judgments/${id}`, { judgmentRatings: [] })).status, 409);
  assert.equal(new Judge(store, qdrant, claude).recover(), 1);
  const recovered = await get(id);
  assert.equal(recovered.status, 'ERROR');
  assert.equal(recovered.judgmentRatings[0].ratings.length, 2);
  assert.equal(recovered.metadata.failedQueries, 1);

  // Stopping also ends a request that is under way.
  const stopped = new Judge(store, qdrant, claude);
  answer = (_body, documents) => {
    void stopped.stop();
    return { ...scores(documents), status: 529 };
  };
  store.put('judgment', { ...judgment, status: 'PROCESSING', judgmentRatings: [] });
  stopped.start(store.get('judgment', id)!);
  await stopped.idle();
  assert.match((await get(id)).metadata.error, /server stopped/);
});
