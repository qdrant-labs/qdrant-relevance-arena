/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modified: translated from Java to TypeScript from opensearch-project/search-relevance
 * (metrics/EvaluationMetrics, calculator/Evaluation, calculator/PairComparison and
 * calculator/JudgmentThresholdCalculator). Scores are not rounded here; the UI rounds for display.
 */

export interface Metric {
  metric: string;
  value: number;
}

/** Document ID to rating. */
export type Ratings = Map<string, number>;

/** `auto` picks a cutoff for each query from its ratings, as upstream does. */
export type Cutoff = number | 'auto';

/**
 * The lowest rating that counts as relevant for the yes/no metrics (precision, recall, MAP, MRR):
 * the higher of half the top rating and the 90th percentile (nearest rank).
 */
export function autoCutoff(ratings: Ratings): number {
  const sorted = [...ratings.values()].sort((a, b) => a - b);
  const max = sorted.at(-1);
  if (!max) return 0;
  const p90 = sorted[Math.ceil(0.9 * sorted.length) - 1];
  return Math.max(0.5 * max, p90);
}

const gain = (rating: number, index: number) => (2 ** rating - 1) / Math.log2(index + 2);

export function evaluationMetrics(
  docIds: string[],
  ratings: Ratings,
  k: number,
  cutoff: Cutoff = 'auto'
): Metric[] {
  const threshold = cutoff === 'auto' ? autoCutoff(ratings) : cutoff;
  const isRelevant = (rating: number | undefined) =>
    rating !== undefined && rating > 0 && rating >= threshold;

  const top = docIds.slice(0, k);
  const totalRelevant = [...ratings.values()].filter(isRelevant).length;

  let found = 0;
  let precisionSum = 0;
  let firstRank = 0;
  let dcg = 0;
  top.forEach((id, i) => {
    const rating = ratings.get(id);
    if (isRelevant(rating)) {
      found += 1;
      precisionSum += found / (i + 1);
      firstRank ||= i + 1;
    }
    if (rating !== undefined) dcg += gain(rating, i);
  });

  // The ideal ranking uses every judged document, not only the ones that were returned.
  const idealDcg = [...ratings.values()]
    .sort((a, b) => b - a)
    .slice(0, k)
    .reduce((sum, rating, i) => sum + gain(rating, i), 0);
  const judged = docIds.filter((id) => ratings.has(id)).length;

  return [
    { metric: `Coverage@${k}`, value: docIds.length ? judged / docIds.length : 0 },
    { metric: `Precision@${k}`, value: top.length ? found / top.length : 0 },
    { metric: `Recall@${k}`, value: totalRelevant ? found / totalRelevant : 0 },
    { metric: `MAP@${k}`, value: found ? precisionSum / totalRelevant : 0 },
    { metric: 'MRR', value: firstRank ? 1 / firstRank : 0 },
    { metric: `DCG@${k}`, value: dcg },
    { metric: `NDCG@${k}`, value: idealDcg > 0 ? dcg / idealDcg : 0 },
  ];
}

/** Rank-biased overlap of two rankings without repeated documents. */
function rankBiasedOverlap(a: string[], b: string[], p: number): number {
  const depth = Math.max(a.length, b.length);
  if (!depth) return 0;
  const seenA = new Set<string>();
  const seenB = new Set<string>();
  let overlap = 0;
  let sum = 0;
  let weight = 1;
  for (let i = 0; i < depth; i++) {
    if (i < a.length) {
      seenA.add(a[i]);
      if (seenB.has(a[i])) overlap += 1;
    }
    if (i < b.length) {
      seenB.add(b[i]);
      if (seenA.has(b[i])) overlap += 1;
    }
    sum += (weight * overlap) / Math.max(seenA.size, seenB.size);
    weight *= p;
  }
  return (sum * (1 - p)) / (1 - p ** depth);
}

/** How similar two result lists are. Each list must not repeat a document. */
export function comparisonMetrics(a: string[], b: string[]): Metric[] {
  const inB = new Set(b);
  const shared = a.filter((id) => inB.has(id)).length;
  const union = a.length + b.length - shared;

  // Each list spreads a weight of 1 over its documents; a document's weight is the mean of both.
  const weightA = a.length ? 1 / a.length : 0;
  const weightB = b.length ? 1 / b.length : 0;
  const totalWeight = ((a.length ? 1 : 0) + (b.length ? 1 : 0)) / 2;
  const sharedWeight = (shared * (weightA + weightB)) / 2;

  return [
    { metric: 'jaccard', value: union ? shared / union : 0 },
    { metric: 'rbo50', value: rankBiasedOverlap(a, b, 0.5) },
    { metric: 'rbo90', value: rankBiasedOverlap(a, b, 0.9) },
    { metric: 'frequencyWeighted', value: totalWeight ? sharedWeight / totalWeight : 0 },
  ];
}
