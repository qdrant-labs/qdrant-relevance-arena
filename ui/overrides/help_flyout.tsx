/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modified: rewritten for Qdrant's query format.
 */
import React from 'react';
import {
  EuiCode,
  EuiCodeBlock,
  EuiFlyout,
  EuiFlyoutBody,
  EuiFlyoutHeader,
  EuiLink,
  EuiText,
  EuiTitle,
} from '@elastic/eui';
import { useSearchRelevanceContext } from '../../contexts';

const fullText = `{
  "query": { "text": "%queryText%" },
  "using": "title"
}`;

const hybrid = `{
  "prefetch": [
    { "query": { "text": "%queryText%" }, "using": "title", "limit": 50 },
    { "query": { "text": "%queryText%" }, "using": "description", "limit": 50 }
  ],
  "query": { "fusion": "rrf" }
}`;

const inference = `{
  "query": { "text": "%queryText%", "model": "your-model-name" },
  "using": "your-vector-name"
}`;

const documents = `{
  "query": { "text": "%queryText%" },
  "using": "text",
  "doc_id_field": "sku"
}`;

const Json = ({ children }: { children: string }) => (
  <EuiCodeBlock isCopyable language="json">
    {children}
  </EuiCodeBlock>
);

export const Flyout = () => {
  const { setShowFlyout } = useSearchRelevanceContext();
  return (
    <EuiFlyout
      ownFocus
      onClose={() => setShowFlyout(false)}
      aria-labelledby="flyoutTitle"
      paddingSize="l"
    >
      <EuiFlyoutHeader hasBorder>
        <EuiTitle size="m">
          <h2 id="flyoutTitle">Help</h2>
        </EuiTitle>
      </EuiFlyoutHeader>
      <EuiFlyoutBody>
        <EuiText>
          <h3>Query format</h3>
          <p>
            Enter the body of a{' '}
            <EuiLink href="https://qdrant.tech/documentation/search/hybrid-queries/" target="_blank">
              Qdrant query
            </EuiLink>
            . <EuiCode>%queryText%</EuiCode> stands for the text in the search bar. Select a
            collection for each setup, then select <strong>Search</strong> to compare the results.
          </p>
          <h3>Full-text search</h3>
          <p>
            Needs Qdrant 1.20 or later, and a text index with scoring on the field that{' '}
            <EuiCode>using</EuiCode> names.
          </p>
          <Json>{fullText}</Json>
          <h3>Combined searches</h3>
          <p>This one ranks by two fields and fuses the rankings.</p>
          <Json>{hybrid}</Json>
          <h3>Dense vectors</h3>
          <p>If Qdrant creates the embeddings, name the model.</p>
          <Json>{inference}</Json>
          <h3>Your own document IDs</h3>
          <p>
            Add <EuiCode>doc_id_field</EuiCode> to identify documents by a payload field instead of
            the point ID. A document that is split into several points then appears once.
          </p>
          <Json>{documents}</Json>
        </EuiText>
      </EuiFlyoutBody>
    </EuiFlyout>
  );
};
