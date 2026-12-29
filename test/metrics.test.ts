// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { autoCutoff, comparisonMetrics, evaluationMetrics, type Metric } from '../server/metrics.ts';

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8'));
const ratings = (values: Record<string, number>) => new Map(Object.entries(values));

function assertScores(actual: Metric[], expected: Record<string, number>, tolerance: number, label: string) {
  for (const [name, value] of Object.entries(expected)) {
    const ours = actual.find((m) => m.metric === name)?.value;
    assert.ok(
      ours !== undefined && Math.abs(ours - value) <= tolerance,
      `${label}: ${name} is ${ours}, expected ${value}`
    );
  }
}

// Upstream rounds to two decimals.
const ROUNDED = 0.005 + 1e-9;

test('evaluation metrics match the original Java code', () => {
  const { evaluations } = fixture('upstream.json');
  assert.equal(evaluations.length, 300);
  evaluations.forEach((c: any, i: number) =>
    assertScores(evaluationMetrics(c.docs, ratings(c.ratings), c.k), c.scores, ROUNDED, `case ${i}`)
  );
});

test('comparison metrics match the original Java code', () => {
  const { comparisons } = fixture('upstream.json');
  assert.equal(comparisons.length, 300);
  comparisons.forEach((c: any, i: number) =>
    assertScores(comparisonMetrics(c.a, c.b), c.scores, ROUNDED, `case ${i}`)
  );
});

test('evaluation metrics match ranx', () => {
  const cases = fixture('ranx.json');
  assert.ok(cases.length > 150);
  cases.forEach((c: any, i: number) =>
    assertScores(evaluationMetrics(c.docs, ratings(c.ratings), c.k, c.cutoff), c.scores, 1e-9, `case ${i}`)
  );
});

test('the automatic cutoff is at least half the top rating', () => {
  assert.equal(autoCutoff(ratings({ a: 3, b: 1, c: 1, d: 1, e: 1, f: 0, g: 0, h: 0, i: 0, j: 0 })), 1.5);
  assert.equal(autoCutoff(ratings({ a: 0, b: 0 })), 0);
  assert.equal(autoCutoff(new Map()), 0);
});

test('no results or no ratings score zero, not NaN', () => {
  for (const metrics of [
    evaluationMetrics([], ratings({ a: 1 }), 5),
    evaluationMetrics(['a'], new Map(), 5),
    comparisonMetrics([], []),
  ]) {
    assert.ok(metrics.every((m) => m.value === 0));
  }
});
