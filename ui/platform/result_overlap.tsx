/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * How many results two searches have in common, over the two lists. Upstream draws this as three
 * overlapping boxes.
 */
import React from 'react';

/** "Setup 1 Results" and "My search result" both name a list. Here only the search matters. */
const searchName = (title: string) => title.replace(/ results?$/i, '');

export const ResultOverlap = ({ statistics, title1, title2 }: any) => {
  const parts = [
    { kind: 'first', count: statistics.onlyInResult1, label: `Only in ${searchName(title1)}` },
    { kind: 'both', count: statistics.inBoth, label: 'In both' },
    { kind: 'second', count: statistics.onlyInResult2, label: `Only in ${searchName(title2)}` },
  ];
  return (
    <div className="arenaOverlap" data-test-subj="resultOverlap">
      <div className="arenaOverlap__counts">
        {parts.map(({ kind, count, label }) => (
          <div key={kind} className="arenaOverlap__count">
            <div className="arenaOverlap__value">{count}</div>
            <div className="arenaOverlap__label">
              <span className={`arenaOverlap__dot arenaOverlap--${kind}`} />
              {label}
            </div>
          </div>
        ))}
      </div>
      {/* The same numbers as a bar, so screen readers can skip it. */}
      <div className="arenaOverlap__bar" aria-hidden="true">
        {parts
          .filter(({ count }) => count > 0)
          .map(({ kind, count }) => (
            <div key={kind} className={`arenaOverlap--${kind}`} style={{ flexGrow: count }} />
          ))}
      </div>
    </div>
  );
};
