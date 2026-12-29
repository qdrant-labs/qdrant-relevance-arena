/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stand-in for Dashboards' expression renderer, which the UI uses only to draw Vega-Lite charts.
 */
import React, { useEffect, useRef, useState } from 'react';

const PREFIX = 'vega spec=';

export const ReactExpressionRenderer = ({ expression, renderError }: any) => {
  const element = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    let finalize = () => {};
    setError('');
    (async () => {
      try {
        const { default: embed } = await import('vega-embed');
        if (!current || !element.current) return;
        const spec = JSON.parse(JSON.parse(expression.slice(PREFIX.length)));
        const result = await embed(
          element.current,
          { width: 'container', height: 'container', ...spec },
          { actions: false, renderer: 'svg' }
        );
        finalize = result.finalize;
        if (!current) finalize();
      } catch (failure) {
        if (current) setError((failure as Error).message);
      }
    })();
    return () => {
      current = false;
      finalize();
    };
  }, [expression]);

  if (error) return renderError(error);
  return (
    <div className="vgaVis__view" style={{ height: '100%' }}>
      <div ref={element} style={{ width: '100%', height: '100%' }} />
    </div>
  );
};
