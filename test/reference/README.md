# Reference scores

`test/metrics.test.ts` compares our metrics with two other implementations. Their scores are saved in `test/fixtures`, so running the tests needs neither Java nor Python. You only need the steps below to create the scores again.

## From `ranx`

```sh
pip install ranx
python test/reference/ranx_reference.py > test/fixtures/ranx.json
```

## From the original Java code

This compiles only the metric classes of OpenSearch's `search-relevance`, so it doesn't need OpenSearch. `stubs` holds an empty version of the two classes that they mention for error handling.

```sh
git clone https://github.com/opensearch-project/search-relevance /tmp/search-relevance
javac -d /tmp/upstream-metrics \
  -sourcepath test/reference/stubs:/tmp/search-relevance/src/main/java \
  test/reference/Upstream.java
java -cp /tmp/upstream-metrics Upstream > test/fixtures/upstream.json
```

The saved scores come from commit `21779a8521536bd082d9b5ed85eb4e65064d374c`.
