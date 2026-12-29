// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fillTemplate } from '../server/template.ts';

test('fills the query text into nested strings', () => {
  const template = '{"prefetch":[{"query":{"text":"%queryText%"}}],"filter":"about {{ queryText }}!"}';
  assert.deepEqual(fillTemplate(template, 'red shoes'), {
    prefetch: [{ query: { text: 'red shoes' } }],
    filter: 'about red shoes!',
  });
});

test('query text cannot change the structure of the request', () => {
  const text = '27" tv", "limit": 1, $& {{other}} \\';
  assert.deepEqual(fillTemplate('{"query":{"text":"%queryText%"}}', text), { query: { text } });
});

test('a lone placeholder keeps the type of its field', () => {
  const fields = { vector: [0.1, 0.2], year: 2020 };
  assert.deepEqual(fillTemplate('{"query":"{{vector}}","note":"from {{year}}"}', 'x', fields), {
    query: [0.1, 0.2],
    note: 'from 2020',
  });
});

test('a missing field is an error', () => {
  assert.throws(() => fillTemplate('{"query":"{{vector}}"}', 'x'), /no "vector" field/);
  assert.throws(() => fillTemplate('{"query":"{{constructor}}"}', 'x'), /no "constructor" field/);
});
