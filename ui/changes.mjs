/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * Every change made to the upstream UI. ui/upstream stays an exact copy, and the build applies
 * these while bundling. It stops if a `from` text isn't found exactly once, so an upstream update
 * can't silently undo a change.
 *
 * ui/upstream comes from opensearch-project/dashboards-search-relevance, commit
 * 3c6fa61a374814ff06952e8d9ce27302b9598387, without its tests and plugin registration. To update it,
 * replace the files and build.
 */

/** Upstream files replaced as a whole, by a file in ui/overrides. */
export const overrides = {
  'public/components/common/flyout.tsx': 'help_flyout.tsx',
  'public/components/query_compare/create_index.tsx': 'no_collections.tsx',
  // 40 KB of saved objects for OpenSearch Dashboards, which has no equivalent here.
  'public/components/common_utils/dashboards_data.ts': 'dashboards_data.ts',
};

const C = 'public/components';

export const changes = {
  'common/error_handling.ts': [
    [`MESSAGE = 'Search Relevance Workbench is disabled'`, `MESSAGE = 'Relevance Arena is disabled'`],
    [
      `'Search Relevance Workbench is disabled. Please activate the opensearch-search-relevance plugin.'`,
      `'Relevance Arena is disabled.'`,
    ],
  ],

  // --- Features that need parts of OpenSearch, or that the server doesn't have yet ---

  [`${C}/experiment/views/experiment_listing.tsx`]: [
    [
      `          <EuiButton
            onClick={handleManualDashboardInstall}
            size="s"
            iconType="dashboardApp"
            color="primary"
          >
            Install Dashboards
          </EuiButton>,
`,
      '',
    ],
    [
      `          {item.type === 'POINTWISE_EVALUATION' && item.status === 'COMPLETED' && (
            <EuiToolTip content="View Visualization">`,
      `          {false && (
            <EuiToolTip content="View Visualization">`,
    ],
    [
      `          {item.type === 'POINTWISE_EVALUATION' && item.status === 'COMPLETED' && (
            displayScheduleIcon(item)
          )}
`,
      '',
    ],
    [
      `          {item.type === 'HYBRID_OPTIMIZER' && item.status === 'COMPLETED' && (
            <EuiToolTip content="View Visualization">`,
      `          {false && (
            <EuiToolTip content="View Visualization">`,
    ],
    [
      `          {item.type === 'HYBRID_OPTIMIZER' && item.status === 'COMPLETED' && (
            displayScheduleIcon(item)
          )}
`,
      '',
    ],
  ],

  [`${C}/query_set/hooks/use_query_set_form.ts`]: [
    [`useState('random')`, `useState('manual')`],
    [`const [isManualInput, setIsManualInput] = useState(false);`, `const [isManualInput, setIsManualInput] = useState(true);`],
  ],

  [`${C}/query_set/components/query_set_form.tsx`]: [
    [
      `      <EuiFormRow fullWidth>
        <EuiButton
          onClick={() => setIsManualInput(!isManualInput)}
          size="s"
          iconType={isManualInput ? 'aggregate' : 'inputOutput'}
        >
          Switch to {isManualInput ? 'sampling queries from UBI data' : 'manually adding queries'}
        </EuiButton>
      </EuiFormRow>
`,
      '',
    ],
    [
      `(one JSON object per line containing queryText and referenceAnswer)`,
      `(one JSON object per line with a queryText). Any other fields can be used in query templates as {{field}}.`,
    ],
  ],

  [`${C}/query_set/views/query_set_create.tsx`]: [
    [
      `            Create a new query set by{' '}
            <a
              href="https://docs.opensearch.org/latest/search-plugins/search-relevance/query-sets/"
              target="_blank"
              rel="noopener noreferrer"
            >
              either sampling from UBI data stored in the ubi_queries index or manually uploading a
              file
            </a>
            .
`,
      `            Create a new query set by uploading a file or typing the queries.
`,
    ],
  ],

  [`${C}/judgment/hooks/use_judgment_form.ts`]: [
    [`type: JudgmentType.LLM,`, `type: JudgmentType.IMPORT,`],
  ],

  [`${C}/judgment/components/judgment_form.tsx`]: [
    [
      `            There are many types of judgments available. Learn more in{' '}
            <a href="https://opensearch.org/docs/latest/search-plugins/search-relevance/index/">
              Types of Judgments
            </a>
            .
`,
      `            Import ratings that you already have, or let a language model rate your search results.
`,
    ],
    [
      `            { value: JudgmentType.UBI, text: 'Implicit (Click based)' },
`,
      '',
    ],
  ],

  [`${C}/judgment/components/llm_judgment_fields.tsx`]: [
    [`label="Model ID"`, `label="Model"`],
    [
      `helpText="The ID of the LLM model that is used for the judging process."`,
      `helpText="The model that rates the documents. The queries and the documents found are sent to Anthropic. If the list is empty, set ANTHROPIC_API_KEY on the server."`,
    ],
    // The prompt test starts with the model chosen above.
    [
      `        <AdvancedSettings
          formData={formData}`,
      `        <AdvancedSettings
          formData={{ ...formData, modelId: selectedModel[0]?.value }}`,
    ],
  ],

  [`${C}/judgment/components/advanced_settings.tsx`]: [
    // The chosen output schema was never sent.
    [
      `updateFormData({ promptTemplate: templateString });`,
      `updateFormData({ promptTemplate: templateString, llmJudgmentRatingType: outputSchema });`,
    ],
    // The test uses the first results of the chosen search, so it needs to know which one.
    [
      `    modelId: formData.modelId,
    httpClient,
  });`,
      `    modelId: formData.modelId,
    httpClient,
    testSettings: {
      searchConfigurationId: selectedSearchConfigs[0]?.value,
      contextFields: formData.contextFields,
      tokenLimit: formData.tokenLimit,
    },
  } as any);`,
    ],
    [
      `helpText="Specify context fields used for the LLM judgment."`,
      `helpText="The payload fields that the model gets to see. Without any, it gets the whole payload."`,
    ],
    [
      `helpText="Please check token limit for the modelId (1000-500000)"`,
      `helpText="The most tokens to send in one request (1000-500000). Results that don't fit are split over several requests."`,
    ],
    // Typing a number was impossible, because its first digits are below the minimum.
    [`if (isValidTokenLimit(value)) {`, `if (value > 0) {`],
  ],

  [`${C}/judgment/hooks/use_prompt_template.ts`]: [
    [
      `  modelId,
  httpClient,
}: UsePromptTemplateProps = {}): UsePromptTemplateReturn => {`,
      `  modelId,
  httpClient,
  testSettings,
}: UsePromptTemplateProps & { testSettings?: any } = {}): UsePromptTemplateReturn => {`,
    ],
    // The server adds the system prompt, so that a test runs exactly what a judgment would.
    [
      `        promptTemplate,
        placeholderValues,
      };`,
      `        ...testSettings,
        promptTemplate: userInstructions,
        llmJudgmentRatingType: outputSchema,
        placeholderValues,
      };`,
    ],
    [
      `    [validationModelId, httpClient, buildFullPrompt]`,
      `    [validationModelId, httpClient, buildFullPrompt, testSettings]`,
    ],
  ],

  [`${C}/judgment/components/prompt_template/validation_panel.tsx`]: [
    [
      `Test your prompt template with sample values to verify the LLM output before saving.`,
      `Test the prompt on the first 3 results of the first search configuration selected above.`,
    ],
  ],

  [`${C}/judgment/utils/form_processor.ts`]: [
    [
      `      ...(formData.promptTemplate && { promptTemplate: formData.promptTemplate }),`,
      `      ...(formData.promptTemplate && { promptTemplate: formData.promptTemplate }),
      llmJudgmentRatingType: (formData as any).llmJudgmentRatingType,`,
    ],
  ],

  // Shows why a list or a document failed.
  [`${C}/judgment/views/judgment_view.tsx`]: [
    [
      `        <EuiFormRow label="Metadata" fullWidth>`,
      `        {judgment.metadata?.error && (
          <>
            <EuiSpacer size="m" />
            <EuiCallOut
              title={judgment.status === 'ERROR' ? 'This judgment list failed' : 'Some documents have no rating'}
              color={judgment.status === 'ERROR' ? 'danger' : 'warning'}
              iconType="alert"
            >
              <p>{judgment.metadata.error}</p>
            </EuiCallOut>
          </>
        )}

        <EuiFormRow label="Metadata" fullWidth>`,
    ],
    [
      `({ query, docId: f.docId, rating: '' });`,
      `({ query, docId: f.docId, rating: '', error: f.error });`,
    ],
    [
      `    { field: 'docId', name: 'Doc ID', sortable: true },
    ...(editable`,
      `    { field: 'docId', name: 'Doc ID', sortable: true },
    { field: 'error', name: 'Reason' },
    ...(editable`,
    ],
  ],

  [`${C}/search_configuration/components/search_configuration_form.tsx`]: [
    [
      `      <EuiFormRow
        label={
          <p>
            Search Pipeline <i> - optional </i>
          </p>
        }`,
      `      <EuiFormRow
        style={{ display: 'none' }}
        label={
          <p>
            Search Pipeline <i> - optional </i>
          </p>
        }`,
    ],
    [
      `label="Index" helpText="Select an index for this search configuration."`,
      `label="Collection" helpText="Select a Qdrant collection for this search configuration."`,
    ],
    [`placeholder="Select an index"`, `placeholder="Select a collection"`],
    [
      `helpText="Define the query in JSON format. Use %queryText% to represent the specific query text."`,
      `helpText="The body of a Qdrant query (POST /collections/{name}/points/query) as JSON. Use %queryText% for the query text, and {{field}} for a field of the query set."`,
    ],
  ],

  [`${C}/search_configuration/views/search_configuration_view.tsx`]: [
    [
      `        <EuiFormRow label="Search Pipeline" fullWidth>
          <EuiText>{searchConfiguration.searchPipeline || 'None'}</EuiText>
        </EuiFormRow>
`,
      '',
    ],
    [`label="Index"`, `label="Collection"`],
  ],

  [`${C}/query_compare/search_result/search_components/search_configs/search_config.tsx`]: [
    [
      `        {/* Pipeline */}
        <EuiFlexItem>`,
      `        {/* Pipeline */}
        <EuiFlexItem style={{ display: 'none' }}>`,
    ],
    [`label="Index"`, `label="Collection"`],
    [`aria-label="Search Index"`, `aria-label="Collection"`],
    [
      `            <a href="https://opensearch.org/docs/latest/query-dsl/index/">OpenSearch Query DSL</a>.
            Use %queryText% to refer to the text in the search bar`,
      `            <a
              href="https://qdrant.tech/documentation/search/hybrid-queries/"
              target="_blank"
              rel="noopener noreferrer"
            >
              Qdrant&apos;s query format
            </a>
            . Use %queryText% to refer to the text in the search bar`,
    ],
  ],

  // --- Hybrid optimizer: the variants are Qdrant's, and a ranking comes first ---

  [`${C}/experiment/template_card/template_cards.tsx`]: [
    [
      `'Find the best balance between neural and lexical hybrid search configuration.'`,
      `'Find the fusion, weights, and prefetch limits that work best for a hybrid search.'`,
    ],
  ],
  [`${C}/experiment/get_started_accordion.tsx`]: [
    [
      `'Select the query set containing queries you want to use to optimize lexical versus vector weighting for optimal search results in your Hybrid query.'`,
      `'Select the queries to try every variant on. The more there are, the more you can trust the result.'`,
    ],
    [
      `'Set up the hybrid search parameters in a Search Configuration you want to optimize.'`,
      `'Select a search configuration with at least 2 searches in "prefetch", combined with RRF or DBSF.'`,
    ],
    [
      `'Pick the judgment list to use in evaluating search results. Typically you want implicit judgments sourced from actual user behavior.'`,
      `'Pick the judgment list to score the results with. Documents without a rating count as not relevant.'`,
    ],
    [
      `'Execute the optimizer to find the best weights and configurations for your hybrid search.'`,
      `'Run the current settings and up to 21 others on every query.'`,
    ],
    [
      `'Look at the tabular result data to understand which variant performed best.'`,
      `'See which variant has the best NDCG, and save it as a new search configuration.'`,
    ],
  ],
  [`${C}/experiment/views/hybrid_optimizer_experiment_view.tsx`]: [
    [
      `import { formatTook, parseTook } from '../../../utils/took';`,
      `import { formatTook, parseTook } from '../../../utils/took';
import { VariantRanking } from '../../../../../platform/variant_ranking';`,
    ],
    // SQLite has no limit like OpenSearch's.
    [
      `const maxSize = 10000; // OpenSearch max result window`,
      `const maxSize = Number.MAX_SAFE_INTEGER;`,
    ],
    [
      `            ] = {
              metrics: nMetrics,`,
      `            ] = {
              variantName: hit._source.variantName,
              metrics: nMetrics,`,
    ],
    [
      `  metrics: Record<string, number>;
  took?: number;`,
      `  variantName?: string;
  metrics: Record<string, number>;
  took?: number;`,
    ],
    [
      `            variantId,
            metrics: data.metrics,`,
      `            variantId,
            variantName: data.variantName,
            metrics: data.metrics,`,
    ],
    [
      `          field: 'variantId',
          name: 'Variant ID',
          dataType: 'string',
          sortable: true,
          render: (variantId: string) => (
            <EuiButtonEmpty size="xs" onClick={() => fetchVariantDetails(variantId)}>
              {variantId}
            </EuiButtonEmpty>
          ),`,
      `          field: 'variantName',
          name: 'Variant',
          dataType: 'string',
          sortable: true,
          width: '30%',
          render: (variantName: string, { variantId }: any) => (
            <EuiLink onClick={() => fetchVariantDetails(variantId)}>{variantName}</EuiLink>
          ),`,
    ],
    [
      `  EuiButtonEmpty,
  EuiCallOut,`,
      `  EuiButtonEmpty,
  EuiLink,
  EuiTitle,
  EuiCallOut,`,
    ],
    [
      `      <EuiPanel hasBorder paddingSize="l">
        {error ? (`,
      `      {(experiment as any)?.ranking && (
        <VariantRanking
          key={experiment!.id}
          http={http}
          notifications={notifications}
          history={history}
          experiment={experiment}
          searchConfiguration={searchConfiguration}
        />
      )}
      <EuiPanel hasBorder paddingSize="l">
        <EuiTitle size="s">
          <h2>Results by query</h2>
        </EuiTitle>
        <EuiSpacer size="m" />
        {error ? (`,
    ],
    [`initialPageSize={50}`, `initialPageSize={10}`],
    [
      `                means all query variants failed to run — for a Hybrid Optimizer experiment, a
                common cause is that the search configuration&apos;s query is not of type{' '}
                <EuiCode>hybrid</EuiCode>. Check the search configuration and run the experiment
                again.`,
      `                means that every variant failed. Check the search configuration and run the
                experiment again.`,
    ],
  ],
  [`${C}/experiment/metrics/variant_details.tsx`]: [
    [
      `  const { combination, normalization, weights, rank_constant } = variantDetails.parameters;`,
      `  const { combination, weights, rank_constant, prefetch_limits } = variantDetails.parameters as any;
  const { query } = variantDetails as any;`,
    ],
    [
      `<EuiBadge color="success">{combination}</EuiBadge>`,
      `<EuiBadge color="hollow">{combination.toUpperCase()}</EuiBadge>`,
    ],
    [
      `            description: <EuiBadge color="primary">{String(rank_constant ?? 'N/A')}</EuiBadge>,
          },
        ]
      : [
          {
            title: 'Normalization',
            description: <EuiBadge color="primary">{normalization}</EuiBadge>,
          },
          {
            title: 'Weights',
            description: (
              <EuiCodeBlock language="json" paddingSize="s" isCopyable>
                {JSON.stringify(weights, null, 2)}
              </EuiCodeBlock>
            ),
          },
        ]),
  ];`,
      `            description: String(rank_constant),
          },
        ]
      : []),
    { title: 'Weights', description: weights.join(' / ') },
    { title: 'Prefetch limits', description: prefetch_limits.join(' / ') },
  ];`,
    ],
    [
      `          <EuiDescriptionList type="column" listItems={parameterItems} compressed />
        </EuiPanel>`,
      `          <EuiDescriptionList type="column" listItems={parameterItems} compressed />
        </EuiPanel>
        <EuiSpacer size="m" />
        <EuiCodeBlock language="json" paddingSize="s" overflowHeight={320} isCopyable>
          {JSON.stringify(JSON.parse(query), null, 2)}
        </EuiCodeBlock>`,
    ],
  ],

  // --- Wording ---

  [`${C}/search_configuration/views/search_configuration_listing.tsx`]: [
    [`name: 'Index',`, `name: 'Collection',`],
  ],
  [`${C}/search_configuration/hooks/use_search_configuration_form.ts`]: [
    [`text: 'No index. Please select an index',`, `text: 'Select a collection',`],
  ],
  [`${C}/search_configuration/utils/validation.ts`]: [
    [`'No index selected. Please select an index.'`, `'Select a collection.'`],
  ],
  // --- The Qdrant look, where styles alone aren't enough ---

  [`${C}/query_compare/search_result/visual_comparison/visual_comparison.tsx`]: [
    [
      `import './visual_comparison.scss';`,
      `import './visual_comparison.scss';
import { ResultOverlap } from '../../../../../../platform/result_overlap';`,
    ],
    [
      `  const vennDiagram = (
    <div className="venn-container">
      {/* Result 1 rectangle (left) */}
      <div className="venn-left" style={vennDiagramStyle.left}>
        <div className="venn-value">{statistics.onlyInResult1}</div>
        <div className="venn-label">Unique</div>
      </div>

      {/* Intersection (middle) */}
      <div className="venn-middle" style={vennDiagramStyle.middle}>
        <div className="venn-value">{statistics.inBoth}</div>
        <div className="venn-label">Common</div>
      </div>

      {/* Result 2 rectangle (right) */}
      <div className="venn-right" style={vennDiagramStyle.right}>
        <div className="venn-value">{statistics.onlyInResult2}</div>
        <div className="venn-label">Unique</div>
      </div>
    </div>
  );
`,
      `  const vennDiagram = (
    <ResultOverlap statistics={statistics} title1={resultText1} title2={resultText2} />
  );
`,
    ],
  ],

  'public/types/index.ts': [
    [
      `'An index is required to compare search results. Select an index.'`,
      `'Select a collection.'`,
    ],
    // Keeps the reason that an experiment failed.
    [
      `    ...(description !== undefined ? { description } : {}),
  };`,
      `    ...(description !== undefined ? { description } : {}),
    ...(source.errorMessage ? { errorMessage: source.errorMessage } : {}),
  } as any;`,
    ],
  ],
  [`${C}/experiment/metrics/query_time_chart.tsx`]: [
    [`'Time OpenSearch took for each query`, `'Time Qdrant took for each query`],
    [`How long OpenSearch took to run`, `How long Qdrant took to run`],
  ],
  'common/index.ts': [
    [
      `'OpenSearch search time for this query (cluster "took"), in milliseconds.`,
      `'Time that Qdrant reported for this query, in milliseconds.`,
    ],
    [
      `'Average OpenSearch search time (cluster "took") across queries that recorded latency.'`,
      `'Average time that Qdrant reported, across queries that recorded it.'`,
    ],
  ],

  // --- Behavior ---

  [`${C}/experiment/views/experiment_view.tsx`]: [
    [
      `<p>This experiment ended with status {experiment.status}.</p>`,
      `<p>{(experiment as any).errorMessage || \`This experiment ended with status \${experiment.status}.\`}</p>`,
    ],
    // Going from one experiment straight to another kept the first one's table.
    [
      `        <HybridOptimizerExperimentViewWithRouter
          http={http}`,
      `        <HybridOptimizerExperimentViewWithRouter
          key={experiment.id}
          http={http}`,
    ],
  ],

  // The server needs the configuration to know which payload field holds the document IDs.
  [`${C}/experiment/views/pairwise_experiment_view.tsx`]: [
    [
      `        index: searchConfigurations[0].index,`,
      `        searchConfigurationId: searchConfigurations[0].id,
        index: searchConfigurations[0].index,`,
    ],
    [
      `        index: searchConfigurations[1].index,`,
      `        searchConfigurationId: searchConfigurations[1].id,
        index: searchConfigurations[1].index,`,
    ],
  ],

  // Lists and objects in the payload showed as "[object Object]".
  [`${C}/search_configuration/components/results_panel.tsx`]: [
    [
      `let displayValue = String(value);`,
      `let displayValue = typeof value === 'object' ? JSON.stringify(value) : String(value);`,
    ],
  ],

  // Search text with a quote or a backslash broke the query.
  [`${C}/query_compare/search_result/search/query_processor.ts`]: [
    [
      `queryString.replace(/%SearchText%|%queryText%/g, value)`,
      `queryString.replace(/%SearchText%|%queryText%|\\{\\{\\s*queryText\\s*\\}\\}/g, () => JSON.stringify(value).slice(1, -1))`,
    ],
  ],
  [`${C}/search_configuration/utils/query_processor.ts`]: [
    [
      `query.replace(/%SearchText%|%queryText%/g, searchText)`,
      `query.replace(/%SearchText%|%queryText%|\\{\\{\\s*queryText\\s*\\}\\}/g, () => JSON.stringify(searchText).slice(1, -1))`,
    ],
    // OpenSearch accepts a bare query clause; a Qdrant body is always complete.
    [
      `return parsedQuery.query ? parsedQuery : { query: parsedQuery };`,
      `return parsedQuery;`,
    ],
  ],

  // Keeps extra fields of uploaded queries, for use in query templates.
  [`${C}/query_set/utils/file_processor.ts`]: [
    [
      `      return {
        queryText: String(parsed.queryText).trim(),`,
      `      return {
        ...parsed,
        queryText: String(parsed.queryText).trim(),`,
    ],
    [
      `          queryList.push({
            queryText: String(parsed.queryText).trim(),`,
      `          queryList.push({
            ...parsed,
            queryText: String(parsed.queryText).trim(),`,
    ],
  ],
};
