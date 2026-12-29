/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * Fills Qdrant and Relevance Arena with a small made-up shop, to try things out: `npm run demo`.
 * It needs Qdrant 1.20 or later, for BM25 on a text index, and a running Relevance Arena.
 */
const QDRANT = process.env.QDRANT_URL ?? 'http://localhost:6333';
const ARENA = process.env.ARENA_URL ?? 'http://localhost:5601';
const COLLECTION = 'relevance-arena-demo';

async function call(method, url, body) {
  const response = await fetch(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(url.startsWith(QDRANT) && process.env.QDRANT_API_KEY && { 'api-key': process.env.QDRANT_API_KEY }),
    },
    body: body && JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`${method} ${url}: ${JSON.stringify(result)}`);
  return result;
}

const { result: existing } = await call('GET', `${QDRANT}/collections/${COLLECTION}/exists`);
if (existing.exists) {
  console.error(`The collection "${COLLECTION}" already exists. Delete it first to run the demo again.`);
  process.exit(1);
}

const styles = {
  towel: ['kitchen', 'bath', 'beach'],
  lamp: ['desk', 'floor', 'bedside'],
  kettle: ['electric', 'stovetop', 'travel'],
  chair: ['office', 'dining', 'garden'],
  bottle: ['steel', 'glass', 'kids'],
};
const about = {
  towel: 'Dries dishes and hands, absorbs water',
  lamp: 'Warm light for reading at night',
  kettle: 'Boils water for tea and coffee',
  chair: 'Comfortable seat with back support',
  bottle: 'Keeps water cold while you travel',
};
const points = [];
for (const [category, list] of Object.entries(styles)) {
  for (const style of list) {
    for (const material of ['cotton', 'steel', 'bamboo', 'ceramic']) {
      points.push({
        id: points.length + 1,
        vector: {},
        payload: {
          sku: `${category}-${style}-${material}`,
          title: `${material} ${style} ${category}`,
          description: `${about[category]}. Made for ${style} use from ${material}.`,
          category,
          style,
        },
      });
    }
  }
}

const collection = `${QDRANT}/collections/${COLLECTION}`;
await call('PUT', collection, {});
for (const field of ['title', 'description']) {
  await call('PUT', `${collection}/index?wait=true`, {
    field_name: field,
    field_schema: { type: 'text', scoring: true },
  });
}
await call('PUT', `${collection}/index?wait=true`, { field_name: 'sku', field_schema: 'keyword' });
await call('PUT', `${collection}/points?wait=true`, { points });

// Each query, and the category and style that answer it best.
const queries = [
  ['kitchen towel', 'towel', 'kitchen'],
  ['desk lamp for reading', 'lamp', 'desk'],
  ['travel kettle for tea', 'kettle', 'travel'],
  ['office chair back support', 'chair', 'office'],
  ['steel water bottle', 'bottle', 'steel'],
  ['beach towel cotton', 'towel', 'beach'],
  ['garden seat', 'chair', 'garden'],
  ['boil water', 'kettle', 'electric'],
];

const create = async (path, body) =>
  Object.values(await call('PUT', `${ARENA}/api/relevancy/${path}`, body))[0];

const querySetId = await create('query_sets', {
  name: 'Demo: home goods',
  querySetQueries: queries.map(([queryText]) => ({ queryText })),
});
const judgmentId = await create('judgments', {
  name: 'Demo: ratings by rule',
  type: 'IMPORT_JUDGMENT',
  judgmentRatings: queries.map(([query, category, style]) => ({
    query,
    ratings: points.map(({ payload }) => ({
      docId: payload.sku,
      rating: payload.category !== category ? 0 : payload.style === style ? 3 : 1,
    })),
  })),
});

const text = { text: '%queryText%' };
const configuration = (name, query) =>
  create('search_configurations', {
    name,
    index: COLLECTION,
    query: JSON.stringify({ ...query, doc_id_field: 'sku' }, null, 2),
  });
const title = await configuration('Demo: title', { query: text, using: 'title' });
const both = await configuration('Demo: title and description', {
  prefetch: [
    { query: text, using: 'title', limit: 30 },
    { query: text, using: 'description', limit: 30 },
  ],
  query: { fusion: 'rrf' },
});

await create('experiments', {
  name: 'Demo: how the two searches differ',
  type: 'PAIRWISE_COMPARISON',
  querySetId,
  searchConfigurationList: [title, both],
  size: 5,
});
for (const [name, id] of [['title', title], ['title and description', both]]) {
  await create('experiments', {
    name: `Demo: quality of ${name}`,
    type: 'POINTWISE_EVALUATION',
    querySetId,
    searchConfigurationList: [id],
    judgmentList: [judgmentId],
    size: 5,
  });
}
await create('experiments', {
  name: 'Demo: better settings for title and description',
  type: 'HYBRID_OPTIMIZER',
  querySetId,
  searchConfigurationList: [both],
  judgmentList: [judgmentId],
  size: 5,
});
console.log(`Done. Open ${ARENA} to see the experiments.`);
