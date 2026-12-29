/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * The HTTP API. Routes and response shapes follow the OpenSearch Dashboards plugin's server, so
 * that its UI works unchanged.
 */
import { randomUUID } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import type { Claude } from './claude.ts';
import { HttpError } from './errors.ts';
import type { Judge } from './judge.ts';
import type { Qdrant } from './qdrant.ts';
import { docIdField } from './qdrant.ts';
import type { Runner } from './runner.ts';
import type { Doc, Kind, Store } from './store.ts';
import * as validate from './validate.ts';

const API = '/api/relevancy/';
const MAX_BODY_BYTES = 64 * 1024 * 1024;

const KINDS: Record<string, Kind> = {
  query_sets: 'query_set',
  search_configurations: 'search_configuration',
  judgments: 'judgment',
  experiments: 'experiment',
};

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.csv': 'text/csv; charset=utf-8',
  '.jsonl': 'application/x-ndjson',
};

export interface AppOptions {
  store: Store;
  qdrant: Qdrant;
  runner: Runner;
  claude: Claude;
  judge: Judge;
  uiDir: string;
  /** Host names, besides localhost and IP addresses, that browsers may use to reach the server. */
  allowedHosts: string[];
}

const asHits = (docs: Doc[]) => ({
  hits: {
    total: { value: docs.length, relation: 'eq' },
    hits: docs.map((doc) => ({ _id: doc.id, _score: 1, _source: doc })),
  },
});

export function createApp(options: AppOptions): Server {
  const { store, qdrant, runner, claude, judge, uiDir, allowedHosts } = options;
  const uiRoot = resolve(uiDir);

  /**
   * There is no login, so other websites open in the same browser must not be able to use the API:
   * a foreign Host means DNS rebinding, and a foreign Origin means a cross-site request.
   */
  function checkSender(request: IncomingMessage): void {
    const host = request.headers.host ?? '';
    const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
    if (name !== 'localhost' && !isIP(name) && !allowedHosts.includes(name)) {
      throw new HttpError(403, `Host "${name}" is not allowed. Add it to ALLOWED_HOSTS.`);
    }
    const origin = request.headers.origin;
    if (origin && origin.replace(/^https?:\/\//, '') !== host) {
      throw new HttpError(403, 'Requests from other sites are not allowed');
    }
  }

  async function readJson(request: IncomingMessage): Promise<Record<string, any>> {
    if (!request.headers['content-type']?.startsWith('application/json')) {
      throw new HttpError(415, 'Send the request body as application/json');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw new HttpError(413, 'The request is larger than 64 MB');
      chunks.push(chunk);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      throw new HttpError(400, 'The request body is not valid JSON');
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new HttpError(400, 'The request body must be a JSON object');
    }
    return body;
  }

  /** The UI sends every search here: to Qdrant, for documents by ID, and for stored results. */
  async function search(query: Record<string, any>) {
    const { index, query: clause } = query;
    if (typeof index !== 'string' || !index) throw new HttpError(400, 'Select a collection');

    const experimentId = clause?.match?.experimentId;
    if (typeof experimentId === 'string') {
      if (index === 'search-relevance-evaluation-result') {
        return asHits(store.listForExperiment('evaluation', experimentId, query.size, query.from));
      }
      if (index === 'search-relevance-experiment-variant') {
        return asHits(store.listForExperiment('variant', experimentId, query.size, query.from));
      }
    }
    if (index === 'search-relevance-experiment-variant' && Array.isArray(clause?.terms?._id)) {
      return asHits(clause.terms._id.flatMap((id: unknown) => store.get('variant', String(id)) ?? []));
    }

    let hits;
    let took = 0;
    const ids = clause?.terms?._id;
    if (Array.isArray(ids)) {
      const configuration = store.get('search_configuration', String(query.searchConfigurationId));
      const field = configuration && docIdField(JSON.parse(configuration.query));
      hits = await qdrant.getDocuments(index, ids.map(String), field);
    } else {
      const size = Number(query.size ?? query.limit ?? 10);
      if (!Number.isInteger(size) || size < 1 || size > 1000) {
        throw new HttpError(400, 'limit must be a whole number from 1 to 1000');
      }
      ({ hits, took } = await qdrant.search(index, query, size));
    }
    return {
      took,
      hits: {
        total: { value: hits.length, relation: 'eq' },
        max_score: hits[0]?._score ?? 0,
        hits,
      },
    };
  }

  function assertUnused(kind: Kind, id: string): void {
    const users = store
      .list('experiment')
      .filter(
        (e) =>
          e.querySetId === id ||
          e.searchConfigurationList.includes(id) ||
          e.judgmentList?.includes(id)
      ).length;
    if (kind !== 'experiment' && users) {
      throw new HttpError(
        409,
        `${users} experiment${users === 1 ? ' uses' : 's use'} this. Delete ${users === 1 ? 'it' : 'them'} first.`
      );
    }
  }

  function create(kind: Kind, input: Record<string, any>) {
    const fields =
      kind === 'experiment'
        ? validate.experiment(input, store)
        : kind === 'query_set'
          ? validate.querySet(input)
          : kind === 'judgment'
            ? validate.judgment(input, store, claude)
            : validate.searchConfiguration(input);
    const doc: Doc = { id: randomUUID(), timestamp: new Date().toISOString(), ...fields };
    // The UI recognizes this form as an automatic name, and suggests changing it.
    if (kind === 'experiment' && !doc.name) doc.name = `${doc.type}-${doc.id.slice(0, 8)}`;
    store.put(kind, doc);
    if (kind === 'experiment') runner.start(doc);
    if (doc.type === 'LLM_JUDGMENT') judge.start(doc);
    return { [`${kind}_id`]: doc.id };
  }

  /** Tries a prompt on the first results of a real search. */
  async function validatePrompt(input: Record<string, any>) {
    const { searchText, queryText, ...customFields } = input.placeholderValues ?? {};
    const text = String(searchText ?? queryText ?? '').trim();
    if (!text) throw new HttpError(400, 'Enter a sample value for searchText');
    const settings = validate.judgeSettings(input, claude);
    const result = await judge.tryPrompt(settings, input.searchConfigurationId, {
      queryText: text,
      customFields,
    });
    return { success: true, rawResponse: JSON.stringify(result, null, 2) };
  }

  async function handleApi(request: IncomingMessage, path: string): Promise<unknown> {
    const method = request.method ?? 'GET';
    const [resource, id, ...rest] = path.replace(/\/+$/, '').split('/').map(decodeURIComponent);

    if (resource === 'search') {
      if (method === 'POST' && !id) {
        const { query } = await readJson(request);
        // The UI expects a failed search as a normal response that holds the error.
        try {
          if (typeof query !== 'object' || !query) throw new HttpError(400, 'Enter a query');
          return { result: await search(query) };
        } catch (error) {
          if (!(error instanceof HttpError)) throw error;
          return { errorMessage: { statusCode: error.status, body: error.message } };
        }
      }
      if (method === 'GET' && id === 'indexes' && !rest.length) {
        return (await qdrant.collections()).map((name) => ({ index: name, uuid: name }));
      }
      if (method === 'GET' && id === 'indexes') return [];
      if (method === 'GET' && id === 'pipelines') return {};
    }

    if (method === 'POST' && resource === 'models' && !id) {
      // The UI lists only models that OpenSearch would call remote and deployed.
      return asHits(
        claude.models.map((name) => ({
          id: name,
          timestamp: '',
          name,
          algorithm: 'REMOTE',
          model_state: 'DEPLOYED',
        }))
      );
    }
    if (method === 'POST' && resource === 'judgments') {
      if (id === 'validate_prompt' && !rest.length) return validatePrompt(await readJson(request));
      if (id === 'retry' && rest.length === 1) {
        judge.retry(rest[0]);
        return { result: 'started' };
      }
    }

    const kind = Object.hasOwn(KINDS, resource) ? KINDS[resource] : undefined;
    if (!kind || rest.length) throw new HttpError(404, 'Not found');

    if (!id) {
      if (method === 'POST' || method === 'PUT') return create(kind, await readJson(request));
      if (method !== 'GET') throw new HttpError(405, 'Method not allowed');
      const docs = store.list(kind);
      // The list page doesn't show ratings, and they can be large.
      return asHits(kind === 'judgment' ? docs.map(({ judgmentRatings, ...doc }) => doc as Doc) : docs);
    }

    const doc = store.get(kind, id);
    if (!doc) throw new HttpError(404, 'Not found');
    if (method === 'GET') return asHits([doc]);
    if (method === 'PATCH' && kind === 'experiment') {
      const changes = validate.experimentChanges(await readJson(request));
      const current = store.get(kind, id);
      if (!current) throw new HttpError(404, 'Not found');
      store.put(kind, { ...current, ...changes });
      return { result: 'updated' };
    }
    if (method === 'PUT' && kind === 'judgment') {
      judge.edit(id, (await readJson(request)).judgmentRatings);
      return { result: 'updated' };
    }
    if (method === 'DELETE') {
      assertUnused(kind, id);
      store.delete(kind, id);
      return { result: 'deleted' };
    }
    throw new HttpError(405, 'Method not allowed');
  }

  function serveFile(request: IncomingMessage, response: ServerResponse, path: string): void {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      throw new HttpError(405, 'Method not allowed');
    }
    if (path === '/lab') return void response.writeHead(302, { location: '/lab/' }).end();
    const file = resolve(join(uiRoot, path.endsWith('/') ? `${path}index.html` : path));
    if (!file.startsWith(uiRoot + sep)) throw new HttpError(404, 'Not found');
    const stats = statSync(file, { throwIfNoEntry: false });
    if (!stats?.isFile()) throw new HttpError(404, 'Not found');
    response.writeHead(200, {
      'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream',
      'content-length': stats.size,
      // Chunks have a hash in their name; the entry files don't.
      'cache-control': path.startsWith('/chunks/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
    });
    if (request.method === 'HEAD') response.end();
    else createReadStream(file).on('error', () => response.destroy()).pipe(response);
  }

  return createServer(async (request, response) => {
    const sendJson = (status: number, body: unknown) => {
      if (response.headersSent) return void response.destroy();
      response.writeHead(status, {
        'content-type': 'application/json',
        'x-content-type-options': 'nosniff',
      });
      response.end(JSON.stringify(body));
    };
    try {
      checkSender(request);
      let path: string;
      try {
        path = new URL(request.url ?? '/', 'http://localhost').pathname;
        if (decodeURIComponent(path).includes('\0')) throw new Error('null byte');
      } catch {
        throw new HttpError(400, 'Invalid URL');
      }
      if (path === '/healthz') sendJson(200, { status: 'ok' });
      else if (path.startsWith(API)) sendJson(200, await handleApi(request, path.slice(API.length)));
      else serveFile(request, response, decodeURIComponent(path));
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(error.status, { statusCode: error.status, message: error.message });
      } else {
        console.error(`${request.method} ${request.url} failed:`, error);
        sendJson(500, { statusCode: 500, message: 'Something went wrong. Check the server log.' });
      }
    }
  });
}
