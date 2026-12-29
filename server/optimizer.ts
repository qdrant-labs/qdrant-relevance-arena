/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * Finds better settings for a hybrid query: how its searches are combined, how much each one
 * counts, and how many candidates each one contributes.
 */
import { isDeepStrictEqual } from 'node:util';
import { HttpError } from './errors.ts';
import type { Metric } from './metrics.ts';

type Body = Record<string, any>;

export interface Parameters {
  combination: 'rrf' | 'dbsf';
  /** One per search, adding up to the number of searches when the optimizer made them. */
  weights: number[];
  /** RRF only. */
  rank_constant?: number;
  /** One per search. */
  prefetch_limits: number[];
}

export interface Variant {
  name: string;
  /** The settings that the search configuration has now. */
  isCurrent: boolean;
  parameters: Parameters;
  /** A query template, like the one in a search configuration. */
  query: string;
}

/** What one variant did on one query. */
export interface Outcome {
  metrics: Metric[];
  took: number;
}

export interface Ranked {
  name: string;
  isCurrent: boolean;
  metrics: Metric[];
  took: number;
  /** Queries on which this variant's NDCG is higher or lower than the current settings'. */
  better: number;
  worse: number;
}

/** With more searches there would be too many combinations to run one after another. */
const MAX_SEARCHES = 5;
/** Each search contributes this many times K candidates. */
const LIMIT_FACTORS = [2, 5, 10];
/** With two searches, how much the first one counts. */
const SHARES = [0.1, 0.3, 0.5, 0.7, 0.9];
/** With more, how much one search counts against each of the others. */
const EMPHASIS = 3;

// Qdrant's defaults.
const RANK_CONSTANT = 2;
const PREFETCH_LIMIT = 10;

const isObject = (value: unknown): value is Body =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const bad = (message: string) => new HttpError(400, message);

/** Reads the settings of a hybrid query, or explains why it can't be optimized. */
function currentParameters(body: Body): Parameters {
  const searches = body.prefetch;
  if (!Array.isArray(searches) || searches.length < 2 || !searches.every(isObject)) {
    throw bad('The optimizer needs a hybrid query: a "prefetch" list with at least 2 searches');
  }
  if (searches.length > MAX_SEARCHES) {
    throw bad(`The optimizer supports at most ${MAX_SEARCHES} searches in "prefetch"`);
  }
  const query = isObject(body.query) ? body.query : {};
  const combination = (['rrf', 'dbsf'] as const).find((name) => query.fusion === name || isObject(query[name]));
  if (!combination) {
    throw bad('The optimizer needs a query that combines its searches with "rrf" or "dbsf" fusion');
  }
  // Each kind of fusion has its own range of scores, so one threshold would favor some variants.
  if (body.score_threshold !== undefined) {
    throw bad('Remove "score_threshold" from the outer query: fused scores change with the settings');
  }
  const { k, weights } = query[combination] ?? {};
  return {
    combination,
    weights: Array.isArray(weights) ? weights : searches.map(() => 1),
    ...(combination === 'rrf' && { rank_constant: k ?? RANK_CONSTANT }),
    prefetch_limits: searches.map((search) => search.limit ?? PREFETCH_LIMIT),
  };
}

/**
 * The weights to try. They always add up to the number of searches, because their size matters in
 * Qdrant: a rank is divided by the weight, so [0.5, 0.5] doesn't rank like [1, 1].
 */
function weightsToTry(searches: number): number[][] {
  if (searches === 2) return SHARES.map((share) => [round(share * 2), round((1 - share) * 2)]);
  const equal = Array.from({ length: searches }, () => 1);
  const unit = searches / (searches - 1 + EMPHASIS);
  return [equal, ...equal.map((_, chosen) => equal.map((_, i) => round(i === chosen ? unit * EMPHASIS : unit)))];
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/** What to call each search: its vector's name, with a number if it is used twice. */
function searchNames(searches: Body[]): string[] {
  const names = searches.map((search) => (typeof search.using === 'string' && search.using) || 'default vector');
  return names.map((name, i) =>
    names.indexOf(name) === names.lastIndexOf(name) ? name : `${name} #${names.slice(0, i + 1).filter((n) => n === name).length}`
  );
}

function describe({ combination, weights, prefetch_limits: limits }: Parameters, searches: string[]): string {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const balance = weights.every((weight) => weight === weights[0])
    ? 'equal weights'
    : weights.map((weight, i) => `${searches[i]} ${Math.round((weight / total) * 100)}%`).join(' / ');
  const limit = new Set(limits).size === 1 ? limits[0] : limits.join(' / ');
  return `${combination.toUpperCase()}, ${balance}, prefetch ${limit}`;
}

/** The current settings first, then the ones to try, with the cheapest first. */
export function variantsOf(template: string, k: number): Variant[] {
  const body: Body = JSON.parse(template);
  const current = currentParameters(body);
  const searches = searchNames(body.prefetch);
  const variants: Variant[] = [
    { name: describe(current, searches), isCurrent: true, parameters: current, query: template },
  ];

  const add = (query: Body, parameters: Parameters) => {
    if (isDeepStrictEqual(parameters, current)) return;
    const prefetch = body.prefetch.map((search: Body, i: number) => ({
      ...search,
      limit: parameters.prefetch_limits[i],
    }));
    variants.push({
      name: describe(parameters, searches),
      isCurrent: false,
      parameters,
      query: JSON.stringify({ ...body, prefetch, query }, null, 2),
    });
  };

  // A constant that was chosen on purpose stays.
  const configured = body.query.rrf?.k;
  const constant = configured === undefined ? {} : { k: configured };
  for (const factor of LIMIT_FACTORS) {
    const prefetch_limits = searches.map(() => factor * k);
    for (const weights of weightsToTry(searches.length)) {
      add(
        { rrf: { ...constant, weights } },
        { combination: 'rrf', weights, rank_constant: configured ?? RANK_CONSTANT, prefetch_limits }
      );
    }
    add({ fusion: 'dbsf' }, { combination: 'dbsf', weights: searches.map(() => 1), prefetch_limits });
  }
  return variants;
}

const valueOf = (metrics: Metric[], name: string) =>
  metrics.find(({ metric }) => metric.startsWith(name))?.value ?? 0;
/** Without the noise of adding floating-point numbers in another order. */
const same = (value: number) => Math.round(value * 1e9);

/**
 * Orders variants by their average NDCG. Every variant needs an outcome for each of the same
 * queries. Equal scores keep the given order: the current settings, then the cheapest.
 */
export function rank<T extends { name: string; isCurrent: boolean; outcomes: Outcome[] }>(
  variants: T[]
): Array<Omit<T, 'outcomes'> & Ranked> {
  const current = variants.find((variant) => variant.isCurrent);
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  return variants
    .map(({ outcomes, ...variant }) => {
      const against = outcomes.map((outcome, i) =>
        current ? same(valueOf(outcome.metrics, 'NDCG')) - same(valueOf(current.outcomes[i].metrics, 'NDCG')) : 0
      );
      return {
        ...variant,
        metrics: outcomes[0].metrics.map(({ metric }, i) => ({
          metric,
          value: mean(outcomes.map((outcome) => outcome.metrics[i].value)),
        })),
        took: mean(outcomes.map((outcome) => outcome.took)),
        better: against.filter((difference) => difference > 0).length,
        worse: against.filter((difference) => difference < 0).length,
      };
    })
    .sort((a, b) => same(valueOf(b.metrics, 'NDCG')) - same(valueOf(a.metrics, 'NDCG')));
}
