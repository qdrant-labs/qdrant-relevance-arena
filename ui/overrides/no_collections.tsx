/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modified: rewritten for Qdrant.
 */
import React from 'react';
import { EuiEmptyPrompt, EuiLink, EuiPageBody } from '@elastic/eui';

export const CreateIndex = (_props: { chrome: unknown; application: unknown }) => (
  <EuiPageBody>
    <EuiEmptyPrompt
      title={<h2>No collections found</h2>}
      body={
        <p>
          Either Qdrant has no collections yet, or Relevance Arena can&apos;t reach it. Check{' '}
          <code>QDRANT_URL</code>, or{' '}
          <EuiLink href="https://qdrant.tech/documentation/manage-data/collections/" target="_blank">
            create a collection
          </EuiLink>
          .
        </p>
      }
    />
  </EuiPageBody>
);
