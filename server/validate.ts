/*
 * SPDX-License-Identifier: Apache-2.0
 */
import { isDeepStrictEqual } from 'node:util';
import type { Claude } from './claude.ts';
import { HttpError } from './errors.ts';
import type { RatingType } from './judge.ts';
import { variantsOf } from './optimizer.ts';
import { docIdField } from './qdrant.ts';
import type { Kind, Store } from './store.ts';
import type { Json } from './template.ts';

type Input = Record<string, any>;

const bad = (message: string) => new HttpError(400, message);
const isObject = (value: unknown): value is Input =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function text(input: Input, key: string, max: number, required = true): string {
  const value = input[key] ?? '';
  if (typeof value !== 'string') throw bad(`${key} must be text`);
  const trimmed = value.trim();
  if (required && !trimmed) throw bad(`${key} is required`);
  if (trimmed.length > max) throw bad(`${key} must be at most ${max} characters`);
  return trimmed;
}

const nameAndDescription = (input: Input, nameRequired = true) => ({
  name: text(input, 'name', 100, nameRequired),
  description: text(input, 'description', 250, false),
});

export function querySet(input: Input) {
  if (input.sampling !== undefined && input.sampling !== 'manual') {
    throw bad('Only query sets with sampling "manual" are supported');
  }
  if (!Array.isArray(input.querySetQueries) || !input.querySetQueries.length) {
    throw bad('Add at least one query');
  }

  const queries = new Map<string, { queryText: string; customFields: Record<string, Json> }>();
  for (const item of input.querySetQueries) {
    if (!isObject(item)) throw bad('Each query must be an object with a queryText');
    const { queryText: raw, customFields: nested, ...others } = item;
    if (typeof raw !== 'string' || !raw.trim()) throw bad('Each query needs a queryText');
    const queryText = raw.trim();
    const given = { ...others, ...(isObject(nested) ? nested : {}) };
    const customFields = Object.fromEntries(
      Object.entries(given).filter(([, value]) => value !== null && value !== '')
    );
    const query = { queryText, customFields };
    const earlier = queries.get(queryText);
    if (earlier && !isDeepStrictEqual(earlier, query)) {
      throw bad(`The query "${queryText}" appears twice with different fields`);
    }
    // Results are kept by query text, so an exact repeat would only run the same query again.
    queries.set(queryText, query);
  }
  return {
    ...nameAndDescription(input),
    sampling: 'manual',
    querySetQueries: [...queries.values()],
  };
}

export function searchConfiguration(input: Input) {
  const query = text(input, 'query', 1_000_000);
  let parsed: unknown;
  try {
    parsed = JSON.parse(query);
  } catch {
    throw bad('query must be valid JSON');
  }
  if (!isObject(parsed)) throw bad('query must be a JSON object');
  docIdField(parsed);
  return { ...nameAndDescription(input), index: text(input, 'index', 255), query };
}

const wholeNumber = (value: unknown, label: string, min: number, max: number): number => {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw bad(`${label} must be a whole number from ${min} to ${max}`);
  }
  return value as number;
};

const existing = (store: Store, kind: Kind, id: unknown, label: string) => {
  const doc = typeof id === 'string' ? store.get(kind, id) : undefined;
  if (!doc) throw bad(`Select an existing ${label}`);
  return doc;
};

/** The part of an LLM judgment that decides how one document is rated. */
export function judgeSettings(input: Input, claude: Claude) {
  claude.assertUsable(input.modelId);
  const promptTemplate =
    text(input, 'promptTemplate', 10_000, false) || 'SearchText: {{searchText}}; Hits: {{hits}}';
  if (!/\{\{\s*(hits|results)\s*\}\}/.test(promptTemplate)) {
    throw bad('promptTemplate must contain {{hits}}, where the documents go');
  }
  if (!/\{\{\s*(searchText|queryText)\s*\}\}/.test(promptTemplate)) {
    throw bad('promptTemplate must contain {{searchText}}, where the query goes');
  }
  const ratingType = input.llmJudgmentRatingType ?? 'SCORE_0_1';
  if (ratingType !== 'SCORE_0_1' && ratingType !== 'RELEVANT_IRRELEVANT') {
    throw bad('llmJudgmentRatingType must be SCORE_0_1 or RELEVANT_IRRELEVANT');
  }
  const contextFields = input.contextFields ?? [];
  if (!Array.isArray(contextFields) || !contextFields.every((f) => typeof f === 'string' && f.trim())) {
    throw bad('contextFields must be a list of payload field names');
  }
  return {
    modelId: input.modelId as string,
    llmJudgmentRatingType: ratingType as RatingType,
    promptTemplate,
    contextFields: contextFields.map((field: string) => field.trim()),
    tokenLimit: wholeNumber(input.tokenLimit ?? 4000, 'The token limit', 1000, 500_000),
  };
}

/** An optimizer experiment whose results can be used again. */
function finishedOptimizer(store: Store, id: unknown) {
  if (id === undefined) return undefined;
  const experiment = existing(store, 'experiment', id, 'experiment');
  if (experiment.type !== 'HYBRID_OPTIMIZER' || experiment.status !== 'COMPLETED') {
    throw bad('Select a completed hybrid optimizer experiment');
  }
  return experiment;
}

const setupOf = ({ querySetId, searchConfigurationList, size }: Input) => ({
  querySetId,
  searchConfigurationList,
  size,
});

const MAX_REUSED_LISTS = 5;

function llmJudgment(input: Input, store: Store, claude: Claude) {
  const settings = judgeSettings(input, claude);
  // Rates what the variants of an optimizer found, instead of one search per configuration.
  const optimizer = finishedOptimizer(store, input.experimentId);
  if (optimizer) input = { ...input, ...setupOf(optimizer) };
  const querySet = existing(store, 'query_set', input.querySetId, 'query set');
  const configurations = [
    ...new Set(Array.isArray(input.searchConfigurationList) ? input.searchConfigurationList : []),
  ];
  if (!configurations.length) throw bad('Select at least one search configuration');
  configurations.forEach((id) => existing(store, 'search_configuration', id, 'search configuration'));

  const reused = Array.isArray(input.existingJudgments) ? input.existingJudgments : [];
  if (reused.length > MAX_REUSED_LISTS) throw bad(`Reuse at most ${MAX_REUSED_LISTS} judgment lists`);
  for (const id of reused) {
    const list = existing(store, 'judgment', id, 'judgment list');
    if (list.type !== 'LLM_JUDGMENT') throw bad(`"${list.name}" is not an LLM judgment list`);
    if (list.status === 'PROCESSING') throw bad(`"${list.name}" is still running`);
    if (list.metadata.llmJudgmentRatingType !== settings.llmJudgmentRatingType) {
      throw bad(`"${list.name}" uses another output schema, so its ratings can't be reused`);
    }
  }
  return {
    ...nameAndDescription(input),
    type: 'LLM_JUDGMENT',
    status: 'PROCESSING',
    metadata: {
      ...settings,
      querySetId: querySet.id,
      searchConfigurationList: configurations,
      size: wholeNumber(input.size, 'The K value', 1, 100),
      ignoreFailure: input.ignoreFailure === true,
      existingJudgments: reused,
      ...(optimizer && { experimentId: optimizer.id }),
      totalQueries: querySet.querySetQueries.length,
    },
    judgmentRatings: [],
  };
}

export function judgment(input: Input, store: Store, claude: Claude) {
  if (input.type === 'LLM_JUDGMENT') return llmJudgment(input, store, claude);
  if (input.type !== 'IMPORT_JUDGMENT') throw bad('type must be IMPORT_JUDGMENT or LLM_JUDGMENT');
  if (!Array.isArray(input.judgmentRatings) || !input.judgmentRatings.length) {
    throw bad('Add at least one rating');
  }

  const byQuery = new Map<string, Map<string, string>>();
  for (const entry of input.judgmentRatings) {
    if (!isObject(entry) || typeof entry.query !== 'string' || !entry.query.trim()) {
      throw bad('Each group of ratings needs a query');
    }
    const query = entry.query.trim();
    if (!Array.isArray(entry.ratings)) throw bad(`The query "${query}" needs a list of ratings`);
    const ratings = byQuery.get(query) ?? new Map<string, string>();
    for (const item of entry.ratings) {
      const docId = isObject(item) ? String(item.docId ?? '').trim() : '';
      if (!docId) throw bad(`A rating for "${query}" has no docId`);
      const rating = String(item.rating ?? '').trim();
      if (!rating || !Number.isFinite(Number(rating))) {
        throw bad(`The rating of document "${docId}" for "${query}" must be a number`);
      }
      ratings.set(docId, rating);
    }
    byQuery.set(query, ratings);
  }
  return {
    ...nameAndDescription(input),
    type: 'IMPORT_JUDGMENT',
    status: 'COMPLETED',
    metadata: {},
    judgmentRatings: [...byQuery].map(([query, ratings]) => ({
      query,
      ratings: [...ratings].map(([docId, rating]) => ({ docId, rating })),
    })),
  };
}

const NUMBER_OF_CONFIGURATIONS: Record<string, number> = {
  PAIRWISE_COMPARISON: 2,
  POINTWISE_EVALUATION: 1,
  HYBRID_OPTIMIZER: 1,
};
/** Variants fetch up to 10 times as many candidates per search. */
const MAX_OPTIMIZER_SIZE = 100;

export function experiment(input: Input, store: Store) {
  const expected = Object.hasOwn(NUMBER_OF_CONFIGURATIONS, String(input.type))
    ? NUMBER_OF_CONFIGURATIONS[input.type]
    : undefined;
  if (!expected) throw bad('type must be PAIRWISE_COMPARISON, POINTWISE_EVALUATION, or HYBRID_OPTIMIZER');
  const optimizer = input.type === 'HYBRID_OPTIMIZER';
  // Scores the results of an earlier run again, for example with more ratings.
  const earlier = optimizer ? finishedOptimizer(store, input.resultsFrom) : undefined;
  if (earlier) input = { ...input, ...setupOf(earlier) };
  wholeNumber(input.size, 'The K value', 1, optimizer ? MAX_OPTIMIZER_SIZE : 1000);
  const querySetId = existing(store, 'query_set', input.querySetId, 'query set').id;

  const configurations = Array.isArray(input.searchConfigurationList) ? input.searchConfigurationList : [];
  if (configurations.length !== expected || new Set(configurations).size !== expected) {
    throw bad(`Select ${expected === 1 ? '1 search configuration' : '2 different search configurations'}`);
  }
  const [first] = configurations.map((id) =>
    existing(store, 'search_configuration', id, 'search configuration')
  );
  if (optimizer) variantsOf(first.query, input.size); // Rejects queries that aren't hybrid.

  const scored = input.type !== 'PAIRWISE_COMPARISON';
  const judgments = scored && Array.isArray(input.judgmentList) ? input.judgmentList : [];
  if (scored && !judgments.length) throw bad('Select a judgment list');
  for (const id of judgments) {
    const list = existing(store, 'judgment', id, 'judgment list');
    if (list.status === 'PROCESSING') throw bad(`The judgment list "${list.name}" is still running`);
    // Missing ratings count as not relevant, so half a list would give scores that look real.
    if (list.status === 'ERROR') throw bad(`The judgment list "${list.name}" failed. Retry it first.`);
  }

  return {
    ...nameAndDescription(input, false),
    type: input.type,
    querySetId,
    searchConfigurationList: configurations,
    ...(scored && { judgmentList: judgments }),
    size: input.size,
    ...(earlier && { resultsFrom: earlier.id }),
    isScheduled: false,
    status: 'PROCESSING',
    results: [],
  };
}

/** The fields of an experiment that can change after it is created. */
export function experimentChanges(input: Input) {
  const changes: Input = {};
  if (input.name !== undefined) changes.name = text(input, 'name', 100);
  if (input.description !== undefined) changes.description = text(input, 'description', 250, false);
  return changes;
}
