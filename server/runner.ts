/*
 * SPDX-License-Identifier: Apache-2.0
 */
import { randomUUID } from 'node:crypto';
import { HttpError } from './errors.ts';
import { comparisonMetrics, evaluationMetrics, type Cutoff, type Ratings } from './metrics.ts';
import { rank, variantsOf, type Outcome } from './optimizer.ts';
import type { Qdrant } from './qdrant.ts';
import type { Doc, Store } from './store.ts';
import { fillTemplate, type Json } from './template.ts';

interface Query {
  queryText: string;
  customFields?: Record<string, Json>;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Ratings for one query text, from every judgment list given. Later lists win. */
function ratingsFor(judgments: Doc[], queryText: string): Ratings {
  const ratings: Ratings = new Map();
  for (const judgment of judgments) {
    for (const entry of judgment.judgmentRatings) {
      if (entry.query !== queryText) continue;
      for (const { docId, rating } of entry.ratings) ratings.set(docId, Number(rating));
    }
  }
  return ratings;
}

/**
 * Runs experiments in the background. Queries run one at a time, so that the recorded search times
 * aren't inflated by the experiment's own load.
 */
export class Runner {
  private store: Store;
  private qdrant: Qdrant;
  private cutoff: Cutoff;
  private running = new Set<Promise<void>>();
  private stopping = false;

  constructor(store: Store, qdrant: Qdrant, cutoff: Cutoff) {
    this.store = store;
    this.qdrant = qdrant;
    this.cutoff = cutoff;
  }

  /** Marks experiments that a previous process left unfinished as failed. */
  recover(): number {
    const unfinished = this.store.list('experiment').filter((e) => e.status === 'PROCESSING');
    for (const experiment of unfinished) {
      this.finish(experiment.id, {
        status: 'ERROR',
        errorMessage: 'The server stopped before this experiment finished. Create it again to rerun it.',
      });
    }
    return unfinished.length;
  }

  start(experiment: Doc): void {
    const work = this.run(experiment)
      .catch((error) => {
        console.error(`Experiment ${experiment.id} failed: ${messageOf(error)}`);
        this.finish(experiment.id, { status: 'ERROR', errorMessage: messageOf(error) });
      })
      .finally(() => this.running.delete(work));
    this.running.add(work);
  }

  /** Stops after the current query of each running experiment. */
  async stop(): Promise<void> {
    this.stopping = true;
    await Promise.all(this.running);
  }

  /** Resolves when every running experiment has ended. */
  async idle(): Promise<void> {
    await Promise.all(this.running);
  }

  private async run(experiment: Doc): Promise<void> {
    const querySet = this.store.get('query_set', experiment.querySetId)!;
    const configurations = experiment.searchConfigurationList.map(
      (id: string) => this.store.get('search_configuration', id)!
    );
    if (experiment.type === 'PAIRWISE_COMPARISON') {
      await this.compare(experiment, querySet.querySetQueries, configurations);
    } else if (experiment.type === 'HYBRID_OPTIMIZER') {
      await this.optimize(experiment, querySet.querySetQueries, configurations[0]);
    } else {
      await this.evaluate(experiment, querySet.querySetQueries, configurations[0]);
    }
  }

  private search(configuration: Doc, query: Query, size: number) {
    const body = fillTemplate(configuration.query, query.queryText, query.customFields);
    return this.qdrant.search(configuration.index, body, size, false);
  }

  private async compare(experiment: Doc, queries: Query[], configurations: Doc[]): Promise<void> {
    const results: object[] = [];
    for (const query of queries) {
      if (this.isCancelled(experiment.id)) return;
      const snapshots: Array<{ searchConfigurationId: string; docIds: string[]; took: number }> = [];
      for (const configuration of configurations) {
        try {
          const { hits, took } = await this.search(configuration, query, experiment.size);
          snapshots.push({
            searchConfigurationId: configuration.id,
            docIds: hits.map((hit) => hit._id),
            took,
          });
        } catch (error) {
          // The comparison view averages over every query, so a gap would pass for a low overlap.
          throw new Error(
            `"${configuration.name}" failed on the query "${query.queryText}": ${messageOf(error)}`
          );
        }
      }
      results.push({
        query_text: query.queryText,
        snapshots,
        metrics: comparisonMetrics(snapshots[0].docIds, snapshots[1].docIds),
      });
    }
    this.finish(experiment.id, { status: 'COMPLETED', results });
  }

  private async evaluate(experiment: Doc, queries: Query[], configuration: Doc): Promise<void> {
    const judgments = experiment.judgmentList.map((id: string) => this.store.get('judgment', id)!);
    const results: object[] = [];
    let failures = 0;
    let firstError = '';
    let lastTime = 0;

    for (const query of queries) {
      if (this.isCancelled(experiment.id)) return;
      const variantId = randomUUID();
      const evaluationId = randomUUID();
      const variant = { id: variantId, experimentId: experiment.id, type: experiment.type, parameters: {} };
      let docIds: string[] | undefined;
      let took = 0;
      let message = '';
      try {
        const result = await this.search(configuration, query, experiment.size);
        docIds = result.hits.map((hit) => hit._id);
        took = result.took;
      } catch (error) {
        message = messageOf(error);
        firstError ||= `Query "${query.queryText}": ${message}`;
        failures += 1;
      }

      // The UI pairs variants with queries by time, so no two may share a timestamp.
      lastTime = Math.max(Date.now(), lastTime + 1);
      const timestamp = new Date(lastTime).toISOString();
      const saved = this.store.transaction(() => {
        if (!this.store.get('experiment', experiment.id)) return false;
        if (docIds) {
          this.store.put('evaluation', {
            id: evaluationId,
            timestamp,
            experimentId: experiment.id,
            experimentVariantId: variantId,
            searchConfigurationId: configuration.id,
            searchText: query.queryText,
            judgmentList: experiment.judgmentList,
            documentIds: docIds,
            metrics: evaluationMetrics(
              docIds,
              ratingsFor(judgments, query.queryText),
              experiment.size,
              this.cutoff
            ),
            took,
          });
        }
        this.store.put('variant', {
          ...variant,
          timestamp,
          status: docIds ? 'COMPLETED' : 'ERROR',
          results: docIds ? { evaluationResultId: evaluationId } : { error: message },
        });
        return true;
      });
      if (!saved) return;

      results.push({
        queryText: query.queryText,
        searchConfigurationId: configuration.id,
        ...(docIds && { evaluationId }),
      });
    }

    this.finish(
      experiment.id,
      failures === queries.length
        ? { status: 'ERROR', results, errorMessage: `Every query failed. ${firstError}` }
        : { status: 'COMPLETED', results }
    );
  }

  /** Runs every variant of a hybrid query on every query, and ranks the variants. */
  private async optimize(experiment: Doc, queries: Query[], configuration: Doc): Promise<void> {
    const { id: experimentId, size, judgmentList } = experiment;
    const judgments = judgmentList.map((id: string) => this.store.get('judgment', id)!);
    const variants = variantsOf(configuration.query, size).map((variant) => ({
      ...variant,
      variantId: randomUUID() as string,
      outcomes: [] as Outcome[],
      error: '',
    }));
    // With scores that are equal, Qdrant can return other documents for the same query. Scoring again
    // therefore takes the recorded results, which are the ones that got new ratings.
    const recorded =
      experiment.resultsFrom &&
      new Map<string, Doc>(
        this.store
          .listForExperiment('evaluation', experiment.resultsFrom)
          .map((evaluation) => [JSON.stringify([evaluation.variantName, evaluation.searchText]), evaluation])
      );
    const run = async (variant: { name: string; query: string }, query: Query) => {
      if (recorded) {
        const evaluation = recorded.get(JSON.stringify([variant.name, query.queryText]));
        if (!evaluation) throw new Error('This search failed in the experiment that is scored again');
        return { docIds: evaluation.documentIds as string[], took: evaluation.took as number };
      }
      const { hits, took } = await this.search({ ...configuration, query: variant.query }, query, size);
      return { docIds: hits.map((hit) => hit._id), took };
    };
    const skipped: Array<{ queryText: string; error: string }> = [];
    const results: object[] = [];
    const found: Array<{ variant: (typeof variants)[number]; docIds: string[]; queryText: string; ratings: Ratings }> = [];
    let lastTime = 0;

    for (const [turn, query] of queries.entries()) {
      const ratings = ratingsFor(judgments, query.queryText);
      const answers = new Map<(typeof variants)[number], { docIds: string[]; took: number }>();
      const errors = new Map<(typeof variants)[number], string>();
      for (let i = 0; i < variants.length; i++) {
        if (this.isCancelled(experimentId)) return;
        // Another variant starts each time: the first one warms Qdrant's caches for the others.
        const variant = variants[(turn + i) % variants.length];
        try {
          answers.set(variant, await run(variant, query));
        } catch (error) {
          const message = `Query "${query.queryText}": ${messageOf(error)}`;
          // Qdrant is down or too slow, which says nothing about the variants.
          if (error instanceof HttpError && error.status === 502) throw new Error(message);
          errors.set(variant, message);
        }
      }
      if (!answers.size) {
        skipped.push({ queryText: query.queryText, error: [...errors.values()][0] });
        continue;
      }
      for (const [variant, error] of errors) variant.error ||= error;

      const evaluations = variants.flatMap((variant): Doc[] => {
        const answer = answers.get(variant);
        if (!answer) return [];
        const metrics = evaluationMetrics(answer.docIds, ratings, size, this.cutoff);
        variant.outcomes.push({ metrics, took: answer.took });
        found.push({ variant, docIds: answer.docIds, queryText: query.queryText, ratings });
        lastTime = Math.max(Date.now(), lastTime + 1);
        return [
          {
            id: randomUUID(),
            timestamp: new Date(lastTime).toISOString(),
            experimentId,
            experimentVariantId: variant.variantId,
            variantName: variant.name,
            searchConfigurationId: configuration.id,
            searchText: query.queryText,
            judgmentList,
            documentIds: answer.docIds,
            metrics,
            took: answer.took,
          },
        ];
      });
      const saved = this.store.transaction(() => {
        if (!this.store.get('experiment', experimentId)) return false;
        evaluations.forEach((evaluation) => this.store.put('evaluation', evaluation));
        return true;
      });
      if (!saved) return;
      results.push({ queryText: query.queryText, searchConfigurationId: configuration.id });
    }

    if (skipped.length === queries.length) {
      const errorMessage = `Every query failed. ${skipped[0].error}`;
      return this.finish(experimentId, { status: 'ERROR', errorMessage });
    }
    // An average over fewer queries can't be compared, so a variant that failed once is left out.
    const complete = variants.filter(({ error }) => !error);
    if (!complete.length) {
      const errorMessage = `Every variant failed on at least one query. ${variants[0].error}`;
      return this.finish(experimentId, { status: 'ERROR', results, errorMessage });
    }

    const documents = new Set<string>();
    const unrated = new Set<string>();
    for (const { variant, docIds, queryText, ratings } of found) {
      if (variant.error) continue;
      for (const docId of docIds) {
        const key = JSON.stringify([queryText, docId]);
        documents.add(key);
        if (!ratings.has(docId)) unrated.add(key);
      }
    }
    this.store.transaction(() => {
      if (!this.store.get('experiment', experimentId)) return;
      const timestamp = new Date().toISOString();
      for (const { variantId, outcomes, error, ...variant } of variants) {
        this.store.put('variant', {
          id: variantId,
          timestamp,
          experimentId,
          type: experiment.type,
          ...variant,
          index: configuration.index,
          status: error ? 'ERROR' : 'COMPLETED',
          results: error ? { error } : {},
        });
      }
      this.finish(experimentId, {
        status: 'COMPLETED',
        results,
        ranking: rank(complete.map(({ error, ...variant }) => variant)),
        failedVariants: variants.filter(({ error }) => error).map(({ name, error }) => ({ name, error })),
        skippedQueries: skipped,
        documents: documents.size,
        unratedDocuments: unrated.size,
      });
    });
  }

  private isCancelled(experimentId: string): boolean {
    if (this.stopping) {
      throw new Error('The server stopped before this experiment finished. Create it again to rerun it.');
    }
    return !this.store.get('experiment', experimentId);
  }

  /** Merges into the stored experiment, which may have been renamed or deleted meanwhile. */
  private finish(id: string, changes: object): void {
    const experiment = this.store.get('experiment', id);
    if (experiment) this.store.put('experiment', { ...experiment, ...changes });
  }
}
