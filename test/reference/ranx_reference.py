# SPDX-License-Identifier: Apache-2.0
"""Writes test/fixtures/ranx.json: scores from ranx for random rankings. See README.md."""

import json
import random
import sys

from ranx import Qrels, Run, evaluate

random.seed(11)
cases = []
for _ in range(200):
    k = random.randint(1, 10)
    ids = [f"d{i}" for i in range(20)]
    # At least k results: ranx always divides precision by k, but upstream by the results returned.
    docs = random.sample(ids, random.randint(k, 20))
    ratings = {i: random.randint(0, 3) for i in random.sample(ids, random.randint(3, 20))}
    if not any(ratings.values()):
        continue
    cutoff = random.randint(1, 3)

    run = Run({"q": {doc: float(len(docs) - i) for i, doc in enumerate(docs)}})
    graded = Qrels({"q": {d: r for d, r in ratings.items() if r > 0}})
    # ndcg_burges uses the exponential gain, 2^rating - 1.
    scores = {f"NDCG@{k}": float(evaluate(graded, run, f"ndcg_burges@{k}"))}

    relevant = {d: 1 for d, r in ratings.items() if r >= cutoff}
    if relevant:
        binary = Qrels({"q": relevant})
        for ours, theirs in [
            (f"Precision@{k}", f"precision@{k}"),
            (f"Recall@{k}", f"recall@{k}"),
            (f"MAP@{k}", f"map@{k}"),
            ("MRR", f"mrr@{k}"),
        ]:
            scores[ours] = float(evaluate(binary, run, theirs))
    cases.append({"k": k, "docs": docs, "ratings": ratings, "cutoff": cutoff, "scores": scores})

json.dump(cases, sys.stdout)
