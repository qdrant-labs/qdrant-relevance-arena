# Qdrant Relevance Arena

Qdrant Relevance Arena is an open-source tool for measuring and tuning search relevance on [Qdrant](https://qdrant.tech/).

The same collection can be searched in many ways: by keyword, with dense or sparse vectors, or with a hybrid query that combines them. Each choice changes what your users find, and trying a few queries by hand doesn't show which one works best. Relevance Arena runs a whole set of queries against your collection, scores the results with standard relevance metrics, and shows where one search configuration performs better than another.

It is made for search engineers and the product teams they work with. You do everything in a web interface: compare searches, rate results yourself or with an LLM as a judge, and optimize the parameters of hybrid queries. Relevance Arena only reads from your collections. When you find a better configuration, you apply it in your own application.

![Two result lists for the query "red leather sofa", side by side. The first list has a pair of boys' slippers in fifth place, and the second list has only sofas. The lists have 2 products in common.](docs/images/comparison.png)

## How It Works

To score a search, you need three things:

- **Query set:** the queries that your users type, such as `desk lamp`.
- **Search configuration:** the Qdrant query to test, with a placeholder for the user's text.
- **Judgment list:** ratings that say how well each document fits a query. Upload them as a CSV file, or use an [LLM as a judge](#use-an-llm-as-a-judge).

Relevance Arena runs every query, compares the results with the ratings, and gives you a score for each query and for the whole set. The [guide](docs/guide.md) explains the file formats, dense vectors, metrics, and all settings.

## What You Can Do

| Experiment | What it tells you |
|---|---|
| **Query Analysis** | How the results of two searches differ for one query, side by side |
| **Query Set Comparison** | How much the results of two searches overlap across many queries |
| **Search Evaluation** | How good a search is, with metrics such as NDCG, precision, recall, and MRR |
| **Hybrid Search Optimizer** | Which fusion method, weights, and prefetch limits work best for your hybrid search |

## Quick Start

You need [Docker](https://docs.docker.com/get-docker/) with Compose 2.24 or later.

```sh
git clone https://github.com/qdrant-labs/qdrant-relevance-arena.git
cd qdrant-relevance-arena
docker compose up -d --build
```

This starts the app and a local Qdrant. The first time, it also downloads 44,932 sample products (183 MB).

To skip the download, put `SAMPLE_DATASET=off` before `docker compose up`.

Then open:

- **The app:** http://localhost:5601
- **The tutorial:** http://localhost:5601/lab/, which walks you through all four experiments with the sample products

To stop, run `docker compose down`. Your data is kept.

## Use Your Own Qdrant

You need Node.js 22.18 or later. If the Docker version is running, stop it first, because both use port 5601. In the project folder, run:

```sh
npm ci
npm run build
QDRANT_URL=http://localhost:6333 npm start
```

For Qdrant Cloud, use your cluster's address and add your API key. A read-only key is enough:

```sh
QDRANT_URL=https://your-cluster-address:6333 QDRANT_API_KEY=your-key npm start
```

## Use an LLM as a Judge

Claude can rate the results for you. This is optional, and you need an [Anthropic API key](https://platform.claude.com/settings/keys).

- **With Docker:** copy `.env.example` to `.env`, remove the `#` before `ANTHROPIC_API_KEY=`, add your key after it, and run `docker compose up -d` again.
- **With Node.js:** set `ANTHROPIC_API_KEY` as an environment variable before `npm start`.

Your queries and the documents they find are sent to Anthropic, and you pay for the usage.

## Security

The app has no login. Anyone who can reach it can read your collections and use your Claude key. Run it on your own computer or a trusted network.

## Development

```sh
npm ci           # Install the dependencies
npm test         # Run the tests
npm run check    # Check the types
npm run build    # Build the UI
```

| Folder | Contents |
|---|---|
| `server/` | The server, in TypeScript |
| `ui/upstream/` | The original OpenSearch UI. Don't edit it. |
| `ui/changes.mjs`, `ui/overrides/`, `ui/platform/` | Our changes to the UI |
| `lab/` | The tutorial |
| `examples/` | Scripts that load the sample data |

## Credits

Relevance Arena is inspired by OpenSearch's [search-relevance](https://github.com/opensearch-project/search-relevance) plugin. Its UI includes code from [dashboards-search-relevance](https://github.com/opensearch-project/dashboards-search-relevance).

## License

[Apache 2.0](LICENSE)
