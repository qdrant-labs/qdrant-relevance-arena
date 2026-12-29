# SPDX-License-Identifier: Apache-2.0
"""Turns your own queries into a query set for the lab.

    uv run --with fastembed embed_queries.py my-queries.txt > my-queries.jsonl

my-queries.txt has one query per line. The model is the text half of the one that made the image
vectors in the collection, so text and photos can be compared. The first run downloads it.
"""
import json
import sys

from fastembed import TextEmbedding

with open(sys.argv[1], encoding="utf-8") as file:
    queries = [line.strip() for line in file if line.strip()]

model = TextEmbedding("Qdrant/clip-ViT-B-32-text")
for query, vector in zip(queries, model.embed(queries)):
    print(json.dumps({"queryText": query, "imageVector": [round(float(x), 6) for x in vector]}))
