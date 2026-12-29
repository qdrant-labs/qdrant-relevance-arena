/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * Imports a sample dataset from Qdrant's public list, the one under "Datasets" in its dashboard:
 * 44,932 Amazon products with names, photos, and an image embedding. The lab in lab/ uses it.
 * Compose runs this on every start. A collection that already exists stays as it is.
 */
import { request } from 'node:http';
import { request as secureRequest } from 'node:https';

const QDRANT = (process.env.QDRANT_URL ?? 'http://localhost:6333').replace(/\/+$/, '');
const COLLECTION = 'amazon-berkeley';
const SNAPSHOT = 'https://snapshots.qdrant.io/amazon-berkeley-objects.snapshot';
const WAIT_MS = 60_000;

if (/^(off|false|no|0)$/i.test(process.env.SAMPLE_DATASET ?? '')) {
  console.log('SAMPLE_DATASET is off, so there is nothing to import.');
  process.exit(0);
}

/** Not fetch(), which gives up after five minutes: Qdrant only answers once the download is done. */
function call(method, path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(QDRANT + path);
    const outgoing = (url.protocol === 'https:' ? secureRequest : request)(
      url,
      {
        method,
        headers: {
          'content-type': 'application/json',
          ...(process.env.QDRANT_API_KEY && { 'api-key': process.env.QDRANT_API_KEY }),
        },
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => (text += chunk));
        response.on('error', reject);
        response.on('end', () => {
          let data;
          try {
            data = JSON.parse(text);
          } catch {
            data = undefined;
          }
          if (response.statusCode < 300 && data) return resolve(data.result);
          const reason = data?.status?.error ?? (text.slice(0, 300) || `status ${response.statusCode}`);
          reject(Object.assign(new Error(reason), { answered: true }));
        });
      }
    );
    outgoing.on('error', reject);
    outgoing.end(body && JSON.stringify(body));
  });
}

/** Waits while Qdrant starts. An answer that refuses the request won't get better by waiting. */
async function exists() {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    try {
      return (await call('GET', `/collections/${COLLECTION}/exists`)).exists;
    } catch (error) {
      if (error.answered || Date.now() > deadline) throw error;
      await new Promise((done) => setTimeout(done, 1000));
    }
  }
}

try {
  if (await exists()) {
    console.log(`The collection "${COLLECTION}" is already there.`);
  } else {
    console.log(`Importing "${COLLECTION}". Qdrant downloads 183 MB, which can take a few minutes.`);
    await call('PUT', `/collections/${COLLECTION}/snapshots/recover?wait=true`, { location: SNAPSHOT });
    const { points_count: points } = await call('GET', `/collections/${COLLECTION}`);
    console.log(`Done: "${COLLECTION}" has ${points.toLocaleString('en-US')} products.`);
  }
} catch (error) {
  console.error(`Could not import "${COLLECTION}" into ${QDRANT}: ${error.message || error.code}`);
  process.exitCode = 1;
}
