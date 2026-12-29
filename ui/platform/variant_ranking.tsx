/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * The result of a hybrid optimizer: which variant is best, how far to trust that, and what to do
 * with it. Upstream only lists every variant for every query.
 */
import React, { useEffect, useState } from 'react';
import {
  EuiBadge,
  EuiButton,
  EuiButtonEmpty,
  EuiCallOut,
  EuiFieldText,
  EuiFormRow,
  EuiInMemoryTable,
  EuiLink,
  EuiModal,
  EuiModalBody,
  EuiModalFooter,
  EuiModalHeader,
  EuiModalHeaderTitle,
  EuiPanel,
  EuiSelect,
  EuiSpacer,
  EuiText,
  EuiTitle,
} from '@elastic/eui';
import { Routes, ServiceEndpoints } from 'upstream/common';

const POLL_MS = 3000;
/** Below this many queries with a different score, a difference can easily be luck. */
const FEW_QUERIES = 10;
const COLUMNS = ['NDCG', 'Coverage', 'Precision', 'Recall'];

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const metric = (variant: any, name: string) =>
  variant.metrics.find((m: any) => m.metric.startsWith(name))?.value ?? 0;
const score = (value: number) => value.toFixed(3);
const reason = (error: any) => error?.body?.message ?? error?.message ?? String(error);
const sources = (response: any) => (response?.hits?.hits ?? []).map((hit: any) => hit._source);

export const VariantRanking = ({ http, notifications, history, experiment, searchConfiguration }: any) => {
  const { ranking, unratedDocuments, documents, skippedQueries, failedVariants } = experiment;
  const [best] = ranking;
  const current = ranking.find((variant: any) => variant.isCurrent);
  const [busy, setBusy] = useState(false);

  /** Runs an action once at a time, and shows why it failed. */
  const attempt = async (title: string, action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      notifications.toasts.addDanger({ title, text: reason(error) });
    } finally {
      setBusy(false);
    }
  };

  const save = (variant: any) =>
    attempt('Could not save the search configuration', async () => {
      const suffix = ` (${variant.name})`;
      const { search_configuration_id: id } = await http.post(ServiceEndpoints.SearchConfigurations, {
        body: JSON.stringify({
          name: `${searchConfiguration.name.slice(0, Math.max(0, 100 - suffix.length))}${suffix}`.slice(0, 100),
          description: `From the optimizer experiment "${experiment.name}"`.slice(0, 250),
          index: searchConfiguration.index,
          query: variant.query,
        }),
      });
      notifications.toasts.addSuccess('Search configuration saved');
      history.push(`${Routes.SearchConfigurationViewPrefix}/${id}`);
    });

  const bestScore = metric(best, 'NDCG');
  const ndcg = best.metrics.find((m: any) => m.metric.startsWith('NDCG')).metric;
  const changed = best.better + best.worse;

  let result;
  if (bestScore === 0) {
    result = (
      <EuiCallOut title="No variant found a relevant document" color="warning" iconType="alert">
        <p>
          Every score is 0, so there is no best variant. Check that the judgment list has ratings above 0 for
          exactly these query texts, and that it uses the same document IDs as the search.
        </p>
      </EuiCallOut>
    );
  } else if (best.isCurrent) {
    result = (
      <EuiCallOut title="No variant beats your current settings" iconType="iInCircle">
        <p>
          {best.name}: {ndcg} {score(bestScore)}
        </p>
      </EuiCallOut>
    );
  } else {
    result = (
      <EuiCallOut title={`Best variant: ${best.name}`} color="success" iconType="check">
        <p>
          {ndcg} {score(bestScore)}
          {current && (
            <>
              , against {score(metric(current, 'NDCG'))} for your current settings. It is better on{' '}
              {count(best.better, 'query', 'queries')} and worse on {best.worse}.
              {changed < FEW_QUERIES && ' With so few differences, this can be chance: try it with more queries.'}
            </>
          )}
        </p>
        <EuiButton size="s" fill isDisabled={busy} onClick={() => save(best)}>
          Save as search configuration
        </EuiButton>
      </EuiCallOut>
    );
  }

  return (
    <>
      {result}
      <EuiSpacer size="m" />
      {unratedDocuments > 0 && (
        <>
          <MissingRatings {...{ http, history, experiment, unratedDocuments, documents, busy, attempt }} />
          <EuiSpacer size="m" />
        </>
      )}
      {(skippedQueries.length > 0 || failedVariants.length > 0) && (
        <>
          <EuiCallOut title="Some searches failed" color="warning" iconType="alert">
            {skippedQueries.length > 0 && (
              <p>
                {count(skippedQueries.length, 'query', 'queries')} failed with every variant and{' '}
                {skippedQueries.length === 1 ? "doesn't" : "don't"} count. {skippedQueries[0].queryText}:{' '}
                {skippedQueries[0].error.replace(/^Query ".*?": /, '')}
              </p>
            )}
            {failedVariants.length > 0 && (
              <p>
                {count(failedVariants.length, 'variant')} failed on some queries and{' '}
                {failedVariants.length === 1 ? "isn't" : "aren't"} ranked. {failedVariants[0].name}:{' '}
                {failedVariants[0].error}
              </p>
            )}
          </EuiCallOut>
          <EuiSpacer size="m" />
        </>
      )}
      <EuiPanel hasBorder paddingSize="l">
        <EuiTitle size="s">
          <h2>Ranking</h2>
        </EuiTitle>
        <EuiText size="s" color="subdued">
          <p>Averages over {count(experiment.results.length, 'query', 'queries')}, best {ndcg} first.</p>
        </EuiText>
        <EuiSpacer size="m" />
        <EuiInMemoryTable
          items={ranking.map((variant: any, i: number) => ({
            ...variant,
            position: i + 1,
            ...Object.fromEntries(COLUMNS.map((name) => [name, metric(variant, name)])),
          }))}
          itemId="variantId"
          pagination={{ initialPageSize: 10, pageSizeOptions: [10, 25] }}
          sorting={{ sort: { field: 'position', direction: 'asc' } }}
          columns={[
            { field: 'position', name: '#', sortable: true, width: '48px' },
            {
              field: 'name',
              name: 'Variant',
              sortable: true,
              width: '32%',
              render: (name: string, variant: any) => (
                <span>
                  {name} {variant.isCurrent && <EuiBadge color="hollow">Current</EuiBadge>}
                </span>
              ),
            },
            ...COLUMNS.map((name) => ({
              field: name,
              name: best.metrics.find((m: any) => m.metric.startsWith(name)).metric,
              sortable: true,
              render: name === 'Coverage' ? (value: number) => `${Math.floor(value * 100)}%` : score,
            })),
            ...(current
              ? [
                  {
                    field: 'better',
                    name: 'Better / worse',
                    width: '120px',
                    sortable: true,
                    render: (better: number, variant: any) =>
                      variant.isCurrent ? '-' : `${better} / ${variant.worse}`,
                  },
                ]
              : []),
            { field: 'took', name: 'Time', sortable: true, render: (took: number) => `${took.toFixed(1)} ms` },
            {
              name: 'Actions',
              width: '80px',
              render: (variant: any) =>
                variant.isCurrent ? null : (
                  <EuiButtonEmpty
                    size="xs"
                    isDisabled={busy}
                    aria-label={`Save ${variant.name} as search configuration`}
                    onClick={() => save(variant)}
                  >
                    Save
                  </EuiButtonEmpty>
                ),
            },
          ]}
        />
      </EuiPanel>
      <EuiSpacer size="m" />
    </>
  );
};

/** Says how many documents have no rating, and lets a language model rate them. */
const MissingRatings = ({ http, history, experiment, unratedDocuments, documents, busy, attempt }: any) => {
  const [judgments, setJudgments] = useState<any[]>();
  const [models, setModels] = useState<string[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [model, setModel] = useState('');
  const [fields, setFields] = useState('');
  const [revision, setRevision] = useState(0);

  // The newest list that was made from this experiment.
  const made = judgments?.find((judgment) => judgment.metadata?.experimentId === experiment.id);
  const isRunning = made?.status === 'PROCESSING';

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const found = sources(await http.get(ServiceEndpoints.Judgments));
        if (active) setJudgments(found);
      } catch {
        // The next poll or visit tries again.
      }
    };
    load();
    const timer = isRunning ? setInterval(load, POLL_MS) : undefined;
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [http, isRunning, revision]);

  useEffect(() => {
    http.post(ServiceEndpoints.GetModels, { body: '{}' }).then(
      (response: any) => {
        const names = sources(response).map(({ name }: any) => name);
        setModels(names);
        setModel((chosen) => chosen || names[0] || '');
      },
      () => {}
    );
  }, [http]);

  if (!judgments) return null;

  const used = experiment.judgmentList.map((id: string) => judgments.find((judgment) => judgment.id === id));
  const settings = used[0]?.metadata ?? {};
  // Ratings can only be mixed if they come from the same model, prompt, and scale.
  const extended = used.length === 1 && used[0]?.type === 'LLM_JUDGMENT' && models.includes(settings.modelId);

  const rate = () =>
    attempt('Could not start rating', async () => {
      const { modelId, promptTemplate, llmJudgmentRatingType, contextFields, tokenLimit } = settings;
      await http.post(ServiceEndpoints.Judgments, {
        body: JSON.stringify({
          type: 'LLM_JUDGMENT',
          name: `Ratings for ${experiment.name}`.slice(0, 100),
          experimentId: experiment.id,
          ignoreFailure: true,
          ...(extended
            ? {
                modelId,
                promptTemplate,
                llmJudgmentRatingType,
                contextFields,
                tokenLimit,
                existingJudgments: [used[0].id],
              }
            : {
                modelId: model,
                contextFields: fields.split(',').map((field) => field.trim()).filter(Boolean),
              }),
        }),
      });
      setIsOpen(false);
      setRevision((n) => n + 1);
    });

  const scoreAgain = () =>
    attempt('Could not score the results again', async () => {
      const { experiment_id: id } = await http.post(ServiceEndpoints.Experiments, {
        body: JSON.stringify({
          type: 'HYBRID_OPTIMIZER',
          resultsFrom: experiment.id,
          judgmentList: [made.id],
          name: `${experiment.name.slice(0, 82)} (with new ratings)`,
        }),
      });
      history.push(`${Routes.ExperimentViewPrefix}/${id}`);
    });

  const link = made && (
    <EuiLink onClick={() => history.push(`${Routes.JudgmentViewPrefix}/${made.id}`)}>{made.name}</EuiLink>
  );
  let next;
  if (made?.status === 'PROCESSING') {
    next = <p>The model is rating them now, in the judgment list {link}.</p>;
  } else if (made?.status === 'COMPLETED') {
    next = (
      <>
        <p>The judgment list {link} now has ratings for them.</p>
        <EuiButton size="s" color="primary" isDisabled={busy} onClick={scoreAgain}>
          Score again with the new ratings
        </EuiButton>
      </>
    );
  } else if (made) {
    next = (
      <p>
        Rating them failed: {made.metadata.error} You can retry it from the list of judgments. It is named {link}.
      </p>
    );
  } else if (!models.length) {
    next = <p>To let a language model rate them, set ANTHROPIC_API_KEY on the server.</p>;
  } else {
    next = (
      <EuiButton size="s" color="primary" onClick={() => setIsOpen(true)}>
        Rate with a language model
      </EuiButton>
    );
  }

  return (
    <>
      <EuiCallOut
        title={`${unratedDocuments.toLocaleString()} of ${count(documents, 'result')} ${
          unratedDocuments === 1 ? 'has' : 'have'
        } no rating`}
        color="warning"
        iconType="alert"
      >
        <p>
          They count as not relevant. A variant that finds good documents nobody rated gets a score that is too
          low, so the order can be wrong.
        </p>
        {next}
      </EuiCallOut>
      {isOpen && (
        <EuiModal onClose={() => setIsOpen(false)} maxWidth={520}>
          <EuiModalHeader>
            <EuiModalHeaderTitle>
              <h2>Rate with a language model</h2>
            </EuiModalHeaderTitle>
          </EuiModalHeader>
          <EuiModalBody>
            <EuiText size="s">
              {extended ? (
                <p>
                  {settings.modelId} rates the {count(unratedDocuments, 'missing result')} with the settings of{' '}
                  <strong>{used[0].name}</strong>. The ratings that you have are copied to a new list, and the
                  old one stays as it is.
                </p>
              ) : (
                <p>
                  The model rates all {count(documents, 'result')} into a new list. It doesn&apos;t add to your
                  own list, because ratings from two sources and scales can&apos;t be mixed.
                </p>
              )}
              <p>The queries and the documents are sent to Anthropic, and use your API credit.</p>
            </EuiText>
            {!extended && (
              <>
                <EuiSpacer size="m" />
                <EuiFormRow label="Model" fullWidth>
                  <EuiSelect
                    fullWidth
                    options={models.map((name) => ({ value: name, text: name }))}
                    value={model}
                    onChange={(event: any) => setModel(event.target.value)}
                  />
                </EuiFormRow>
                <EuiFormRow
                  label="Context fields"
                  helpText="The payload fields that the model gets to see, separated by commas. Without any, it gets the whole payload."
                  fullWidth
                >
                  <EuiFieldText
                    fullWidth
                    placeholder="title, description"
                    value={fields}
                    onChange={(event: any) => setFields(event.target.value)}
                  />
                </EuiFormRow>
              </>
            )}
          </EuiModalBody>
          <EuiModalFooter>
            <EuiButtonEmpty onClick={() => setIsOpen(false)}>Cancel</EuiButtonEmpty>
            <EuiButton fill isLoading={busy} onClick={rate}>
              Start rating
            </EuiButton>
          </EuiModalFooter>
        </EuiModal>
      )}
    </>
  );
};
