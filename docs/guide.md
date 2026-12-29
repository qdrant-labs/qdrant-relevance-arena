# Guide

How each part of Relevance Arena works, and what to watch out for. If you are new to it, do the [tutorial](../README.md#quick-start) first.

- [Evaluate a search](#evaluate-a-search)
- [Let a language model rate](#let-a-language-model-rate)
- [Optimize a hybrid search](#optimize-a-hybrid-search)
- [Your own document IDs](#your-own-document-ids)
- [Dense vectors](#dense-vectors)
- [Metrics](#metrics)
- [Sample data](#sample-data)
- [Settings](#settings)
- [Good to know](#good-to-know)

## Evaluate a search

1. **Create a query set.** Type the queries, or upload a file with one JSON object per line:

   ```json
   {"queryText": "desk lamp"}
   {"queryText": "kitchen towel"}
   ```

2. **Create a search configuration.** This is the body of a [Qdrant query](https://qdrant.tech/documentation/search/hybrid-queries/), with `%queryText%` where the query goes:

   ```json
   {
     "query": { "text": "%queryText%" },
     "using": "title"
   }
   ```

3. **Create a judgment list.** Upload a CSV file with your ratings. Higher is better, and 0 means not relevant:

   ```csv
   query,docid,rating
   desk lamp,17,3
   desk lamp,42,0
   ```

4. **Start a Search Evaluation** with all three.

Queries are matched to ratings by their exact text.

## Let a language model rate

With `ANTHROPIC_API_KEY` set, Claude can rate the documents instead of a CSV file. With Docker, copy `.env.example` to `.env` and set it there: Compose doesn't take it from your shell.

Create a judgment list of the type **Explicit (LLM Judge)**, and choose a query set, one or more search configurations, and a model. Relevance Arena runs each search, takes the top K documents of each, and asks the model to rate them, either from 0 to 1 or as relevant or irrelevant.

- **Data leaves your network.** The queries and the documents' payloads go to Anthropic. **Context Fields** limits this to the fields you name, which also makes it cheaper. Claude Opus 5.6 requires 30-day data retention.
- **Include every search that you want to compare.** Only documents that one of the chosen searches returned get a rating, and documents without one count as not relevant. Use a K at least as high as in your experiments.
- **Try the prompt first.** Under **Advanced Settings**, **Validate Prompt** rates the first three results of a real search.
- **Check the ratings.** A model makes mistakes. Open the list, compare a sample with your own opinion, and use **Edit** to correct ratings.
- **After a failure,** the ratings so far are kept, and the retry button in the list of judgments rates only what is missing. Without **Ignore Failure**, the first failure stops the list. A list that failed can't be used in an evaluation.

These ratings go from 0 to 1. Don't combine them with a list on another scale, and if you set `RELEVANCE_CUTOFF` to a number, choose it to match.

## Optimize a hybrid search

A **Hybrid Search Optimizer** experiment takes a search configuration with 2 to 5 searches in `prefetch`, combined with RRF or DBSF, and tries other settings for it:

- **Fusion and weights:** RRF with five balances from 10/90 to 90/10, and DBSF with equal weights. With more than two searches, RRF tries equal weights, and each search counting three times as much as the others.
- **Prefetch limits:** 2, 5, and 10 times K.

With two searches, that is 18 variants besides your current settings, and each one runs on every query. Filters and everything else in the query stay the same. The result ranks the variants by NDCG, and you can save any of them as a new search configuration.

- **Look at the coverage first.** Variants find documents that nobody rated, and those count as not relevant, which can turn the order around. The result says how many there are. With `ANTHROPIC_API_KEY` set, Claude can rate them, and you can then score the same results again.
- **Use enough queries.** "Better / worse" counts the queries on which a variant beats or loses to your current settings. If it is only a few, the difference can be chance.
- **Weights add up to the number of searches.** Their size matters in Qdrant, not only their ratio: `[0.5, 0.5]` doesn't rank like `[1, 1]`.
- **A variant that fails on some queries isn't ranked,** and a query that fails with every variant doesn't count.

K can be at most 100, and the outer query can't have a `score_threshold`, because each fusion has its own range of scores.

## Your own document IDs

By default, a document is a point and its ID is the point ID. If your ratings use other IDs, or if you split documents into several points, add `doc_id_field` with the payload field that holds the document's ID:

```json
{
  "query": { "text": "%queryText%" },
  "using": "text",
  "doc_id_field": "sku"
}
```

Each document then appears once, ranked by its best point. This uses Qdrant's grouping, so the field must hold text or whole numbers. An index on the field makes it faster.

## Dense vectors

There are two ways to search dense vectors:

- **Let Qdrant create the embeddings**, if your setup has [inference](https://qdrant.tech/documentation/inference/): `"query": { "text": "%queryText%", "model": "..." }`.
- **Bring your own query vectors.** Add them to the query set, and refer to them by name. Any extra field of a query works this way.

  ```json
  {"queryText": "desk lamp", "vector": [0.12, -0.53, 0.08]}
  ```

  ```json
  { "query": "{{vector}}", "using": "dense" }
  ```

The live side-by-side comparison only knows the text you type, so it can't use the second way.

## Metrics

The tests compare the scores with OpenSearch's own code and with [`ranx`](https://github.com/AmenRa/ranx).

- **NDCG and DCG** use the exponential gain, 2^rating − 1. Many tools use the rating itself, which gives other numbers.
- **Precision, recall, MAP, and MRR** need a yes or no for each document. With `RELEVANCE_CUTOFF=auto`, a document counts as relevant if its rating reaches the higher of half the query's top rating and the 90th percentile of its ratings. If the top rating is 3, a document rated 1 doesn't count. Set a number to use the same cutoff everywhere.
- **Precision** divides by the number of results returned, if there are fewer than K.
- **Coverage** is the share of the results that have a rating. Documents without one count as not relevant, so other scores mean little when coverage is low.
- **Averages** include every query that ran. A query without ratings scores 0.

Scores are rounded for display only, not before averaging.

## Sample data

Docker imports the sample products into the collection `amazon-berkeley`, unless it already exists. Two scripts load data by hand. They need Node.js, and Qdrant 1.20 or later:

```sh
# The same products (183 MB)
QDRANT_URL=http://localhost:7333 npm run dataset

# A small made-up shop with finished experiments. The app has to be running.
QDRANT_URL=http://localhost:7333 npm run demo
```

Port 7333 is the Qdrant that Docker starts. Without `QDRANT_URL`, the scripts use `http://localhost:6333`.

## Settings

Set these as environment variables, or in `.env` with Docker. The local Docker setup always uses its own Qdrant, so `QDRANT_URL` has no effect there.

| Name | Default | Meaning |
|---|---|---|
| `QDRANT_URL` | `http://localhost:6333` | Where Qdrant is |
| `QDRANT_API_KEY` | none | Qdrant's API key. It stays on the server. |
| `HOST` | `127.0.0.1` | Address to listen on (`0.0.0.0` in the Docker image) |
| `PORT` | `5601` | Port to listen on |
| `DATA_FILE` | `data/arena.db` | The SQLite file |
| `RELEVANCE_CUTOFF` | `auto` | Lowest rating that counts as relevant. See [Metrics](#metrics). |
| `ANTHROPIC_API_KEY` | none | Claude API key, for [judgments by a language model](#let-a-language-model-rate). It stays on the server. |
| `JUDGE_MODELS` | `claude-opus-5-6,claude-sonnet-5-6,claude-haiku-5-5` | Comma-separated models that users can choose |
| `ANTHROPIC_BASE_URL` | `https://api.anthropic.com` | Another address for the Claude API, such as a gateway |
| `ALLOWED_HOSTS` | none | Comma-separated host names that browsers may use to reach the server, besides `localhost` and IP addresses |
| `SAMPLE_DATASET` | `on` | With Docker, `off` skips the sample products |

## Good to know

- An experiment runs its queries one after another, so that the time shown for each query isn't affected by the others.
- If the server stops during an experiment, the experiment is marked as failed.
