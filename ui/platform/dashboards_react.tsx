/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stand-ins for the parts of OpenSearch Dashboards' React library that the UI uses.
 */
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { EuiInMemoryTable, EuiSpacer, EuiTitle } from '@elastic/eui';

const Services = createContext<{ services: any }>({ services: {} });

export const OpenSearchDashboardsContextProvider = ({ services, children }: any) => (
  <Services.Provider value={{ services }}>{children}</Services.Provider>
);

export const useOpenSearchDashboards = <T,>() => useContext(Services) as { services: T & any };

/** Link props that navigate inside the app, but still allow opening a link in a new tab. */
export const reactRouterNavigate = (history: any, to: any) => {
  const [pathname, search = ''] = typeof to === 'string' ? to.split('?') : [];
  return {
    href: history.createHref(typeof to === 'string' ? { pathname, search } : to),
    onClick: (event: React.MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      event.preventDefault();
      history.push(to);
    },
  };
};

/** Like the original, loads once and again when the search text changes, not on every render. */
export const TableListView = ({
  findItems,
  tableColumns,
  tableListTitle,
  headingId,
  initialPageSize = 10,
  search,
  sorting,
  noItemsFragment,
  entityNamePlural = 'items',
}: any) => {
  const [items, setItems] = useState<any[]>([]);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const find = useRef(findItems);
  find.current = findItems;

  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      async () => {
        setLoading(true);
        setError('');
        try {
          const found = await find.current(filter);
          if (current) setItems(found?.hits ?? []);
        } catch (failure) {
          if (current) setError((failure as any)?.body?.message ?? 'Could not load this list');
        } finally {
          if (current) setLoading(false);
        }
      },
      filter ? 200 : 0
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [filter]);

  return (
    <>
      {tableListTitle && (
        <>
          <EuiTitle size="s">
            <h2 id={headingId}>{tableListTitle}</h2>
          </EuiTitle>
          <EuiSpacer size="m" />
        </>
      )}
      <EuiInMemoryTable
        items={items}
        columns={tableColumns}
        loading={loading}
        error={error || undefined}
        message={noItemsFragment ?? (filter ? `No ${entityNamePlural} match` : `No ${entityNamePlural} yet`)}
        pagination={{ initialPageSize, pageSizeOptions: [10, 20, 50] }}
        sorting={sorting ?? true}
        search={{
          box: { incremental: true, placeholder: search?.box?.placeholder },
          onChange: ({ queryText }: { queryText: string }) => {
            setFilter(queryText);
            return false; // The search text is applied by findItems.
          },
        }}
      />
    </>
  );
};
