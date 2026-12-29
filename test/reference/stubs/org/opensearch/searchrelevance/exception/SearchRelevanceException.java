// SPDX-License-Identifier: Apache-2.0
package org.opensearch.searchrelevance.exception;

import org.opensearch.core.rest.RestStatus;

public class SearchRelevanceException extends RuntimeException {
    public SearchRelevanceException(String message, RestStatus status) {
        super(message);
    }
}
