/*
 * SPDX-License-Identifier: Apache-2.0
 */
import { HttpError } from './errors.ts';

type Body = Record<string, any>;

interface Point {
  id: string | number;
  score?: number;
  payload?: Record<string, unknown> | null;
}

/** One result, in the shape that the UI reads. */
export interface Hit {
  _index: string;
  _id: string;
  _score: number;
  _source: Record<string, unknown>;
}

export interface SearchResult {
  hits: Hit[];
  took: number;
}

/** Keys that the UI or this server adds to a query and that Qdrant doesn't know. */
const OWN_KEYS = ['index', 'size', 'pipeline', 'searchConfigurationId', 'doc_id_field'];

const UUID = /^[0-9a-f]{8}-?([0-9a-f]{4}-?){3}[0-9a-f]{12}$/i;

/** Qdrant's IDs are unsigned integers or UUIDs. Returns undefined for anything else. */
function toPointId(id: string): string | number | undefined {
  if (/^\d+$/.test(id) && Number.isSafeInteger(Number(id))) return Number(id);
  return UUID.test(id) ? id : undefined;
}

export function docIdField(query: Body): string | undefined {
  const field = query.doc_id_field;
  if (field === undefined) return undefined;
  if (typeof field !== 'string' || !field) {
    throw new HttpError(400, 'doc_id_field must be the name of a payload field');
  }
  return field;
}

export class Qdrant {
  private url: string;
  private apiKey: string | undefined;
  private timeoutMs: number;

  constructor(url: string, apiKey?: string, timeoutMs = 30_000) {
    this.url = url.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.timeoutMs = timeoutMs;
  }

  private async call(method: string, path: string, body?: Body): Promise<any> {
    let response: Response;
    try {
      response = await fetch(this.url + path, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(this.apiKey && { 'api-key': this.apiKey }),
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const timedOut = (error as Error).name === 'TimeoutError';
      throw new HttpError(
        502,
        timedOut
          ? `Qdrant did not answer within ${this.timeoutMs / 1000} seconds`
          : `Can't reach Qdrant at ${this.url}`
      );
    }
    const text = await response.text();
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }
    if (!response.ok) {
      const reason = data?.status?.error ?? (text.slice(0, 300) || response.statusText);
      // A rejected query is the user's to fix, so it keeps its 4xx. A rejected key is ours.
      const auth = response.status === 401 || response.status === 403;
      throw new HttpError(
        response.status >= 500 || auth ? 502 : response.status,
        auth ? 'Qdrant refused the API key. Check QDRANT_API_KEY.' : reason
      );
    }
    return data;
  }

  /** Collection and alias names. */
  async collections(): Promise<string[]> {
    const [collections, aliases] = await Promise.all([
      this.call('GET', '/collections'),
      this.call('GET', '/aliases'),
    ]);
    return [
      ...collections.result.collections.map((c: { name: string }) => c.name),
      ...aliases.result.aliases.map((a: { alias_name: string }) => a.alias_name),
    ].sort();
  }

  /**
   * Runs a Qdrant query body and returns at most `size` documents.
   *
   * With `doc_id_field`, results are grouped by that payload field: each document appears once, at
   * its best point, under its own ID instead of the point's.
   */
  async search(collection: string, query: Body, size: number, withPayload = true): Promise<SearchResult> {
    const field = docIdField(query);
    const body: Body = { with_payload: withPayload, ...query };
    for (const key of OWN_KEYS) delete body[key];
    if (!withPayload) body.with_payload = false;
    body.limit = size;

    const path = `/collections/${encodeURIComponent(collection)}/points/query`;
    if (!field) {
      const data = await this.call('POST', path, body);
      return {
        took: data.time * 1000,
        hits: data.result.points.map((point: Point) => toHit(collection, String(point.id), point)),
      };
    }

    delete body.offset;
    const data = await this.call('POST', `${path}/groups`, {
      ...body,
      group_by: field,
      group_size: 1,
    });
    return {
      took: data.time * 1000,
      hits: data.result.groups.map((group: { id: string | number; hits: Point[] }) =>
        toHit(collection, String(group.id), group.hits[0])
      ),
    };
  }

  /** Fetches documents by the IDs that `search` returned. Missing ones are left out. */
  async getDocuments(
    collection: string,
    ids: string[],
    field?: string,
    withPayload: true | string[] = true
  ): Promise<Hit[]> {
    if (!ids.length) return [];
    const base = `/collections/${encodeURIComponent(collection)}/points`;
    if (!field) {
      const pointIds = ids.map(toPointId).filter((id) => id !== undefined);
      if (!pointIds.length) return [];
      const data = await this.call('POST', base, { ids: pointIds, with_payload: withPayload });
      return data.result.map((point: Point) => toHit(collection, String(point.id), point));
    }

    const data = await this.call('POST', `${base}/query/batch`, {
      searches: ids.map((id) => {
        // The payload may hold the ID as text or as a number.
        const should: Body[] = [{ key: field, match: { value: id } }];
        const number = toPointId(id);
        if (typeof number === 'number') should.push({ key: field, match: { value: number } });
        return { filter: { should }, limit: 1, with_payload: withPayload };
      }),
    });
    return data.result.flatMap((result: { points: Point[] }, i: number) =>
      result.points.map((point) => toHit(collection, ids[i], point))
    );
  }
}

function toHit(collection: string, id: string, point: Point): Hit {
  return { _index: collection, _id: id, _score: point.score ?? 0, _source: point.payload ?? {} };
}
