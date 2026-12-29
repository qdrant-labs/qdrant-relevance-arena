/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * Writes test/fixtures/upstream.json: scores from the original Java code, for random rankings.
 * See test/reference/README.md.
 */
import java.util.*;
import org.opensearch.searchrelevance.metrics.EvaluationMetrics;
import org.opensearch.searchrelevance.metrics.calculator.PairComparison;

public class Upstream {
    static final Random RANDOM = new Random(7);

    static List<String> ranking(int length) {
        List<String> ids = new ArrayList<>();
        for (int i = 0; i < 20; i++) ids.add("d" + i);
        Collections.shuffle(ids, RANDOM);
        return new ArrayList<>(ids.subList(0, length));
    }

    static String json(List<String> ids) {
        return ids.isEmpty() ? "[]" : "[\"" + String.join("\",\"", ids) + "\"]";
    }

    public static void main(String[] args) {
        List<String> evaluations = new ArrayList<>();
        for (int n = 0; n < 300; n++) {
            int k = 1 + RANDOM.nextInt(10);
            List<String> docs = ranking(RANDOM.nextInt(k + 1));
            Map<String, String> ratings = new TreeMap<>();
            for (int i = 0; i < 20; i++) {
                if (RANDOM.nextInt(3) > 0) ratings.put("d" + i, String.valueOf(RANDOM.nextInt(4)));
            }
            StringJoiner rated = new StringJoiner(",", "{", "}");
            ratings.forEach((id, rating) -> rated.add("\"" + id + "\":" + rating));
            StringJoiner scores = new StringJoiner(",", "{", "}");
            for (Map<String, Object> m : EvaluationMetrics.calculateEvaluationMetrics(docs, ratings, k)) {
                scores.add("\"" + m.get("metric") + "\":" + m.get("value"));
            }
            evaluations.add("{\"k\":" + k + ",\"docs\":" + json(docs) + ",\"ratings\":" + rated + ",\"scores\":" + scores + "}");
        }

        List<String> comparisons = new ArrayList<>();
        for (int n = 0; n < 300; n++) {
            List<String> a = ranking(RANDOM.nextInt(11));
            List<String> b = ranking(RANDOM.nextInt(11));
            comparisons.add("{\"a\":" + json(a) + ",\"b\":" + json(b) + ",\"scores\":{"
                + "\"jaccard\":" + PairComparison.calculateJaccardSimilarity(a, b)
                + ",\"rbo50\":" + PairComparison.calculateRBOSimilarity(a, b, 0.5)
                + ",\"rbo90\":" + PairComparison.calculateRBOSimilarity(a, b, 0.9)
                + ",\"frequencyWeighted\":" + PairComparison.calculateFrequencyWeightedSimilarity(a, b) + "}}");
        }
        System.out.println("{\"evaluations\":[\n" + String.join(",\n", evaluations)
            + "\n],\"comparisons\":[\n" + String.join(",\n", comparisons) + "\n]}");
    }
}
