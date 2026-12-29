/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * Starts the upstream UI without OpenSearch Dashboards, by giving it the few services it uses.
 */
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { EuiGlobalToastList } from '@elastic/eui';
import 'brace';
import 'brace/mode/json';
import 'brace/theme/github';
import '@opensearch-project/oui/dist/eui_theme_light.css';
import { SearchRelevanceApp } from 'upstream/public/components/app';
import { ConfigProvider } from 'upstream/public/contexts/date_format_context';
import 'upstream/public/index.scss';
import './page.css';
import logo from './logo/qdrant-logo-light.svg';
import { OpenSearchDashboardsContextProvider } from './dashboards_react';
import { ReactExpressionRenderer } from './vega';
// Last, so that it wins over the styles above.
import './theme.css';

const request = (method: string) => async (path: string, options: any = {}) => {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: options.body ? { 'content-type': 'application/json' } : {},
      body: options.body,
    });
  } catch {
    const message = "Can't reach the Relevance Arena server";
    throw Object.assign(new Error(message), { body: { statusCode: 0, message } });
  }
  const body = await response.json().catch(() => ({
    statusCode: response.status,
    message: response.statusText,
  }));
  if (!response.ok) throw Object.assign(new Error(body.message), { body });
  return body;
};

const http = {
  get: request('GET'),
  post: request('POST'),
  put: request('PUT'),
  patch: request('PATCH'),
  delete: request('DELETE'),
  basePath: { prepend: (path: string) => path, get: () => '' },
};

let showToast: (toast: any) => void = () => {};
let nextToast = 0;
const toast = (color: string, iconType?: string) => (input: any, options?: any) => {
  const { title, text, toastLifeTimeMs } = typeof input === 'string' ? { title: input } : input;
  showToast({
    id: String(nextToast++),
    title: options?.title ?? title,
    text: options?.title ? input?.message ?? text : text,
    color,
    iconType,
    toastLifeTimeMs,
  });
};
const toasts = {
  add: toast('primary'),
  addSuccess: toast('success', 'check'),
  addWarning: toast('warning', 'alert'),
  addDanger: toast('danger', 'alert'),
  addError: toast('danger', 'alert'),
};

const Toasts = () => {
  const [list, setList] = useState<any[]>([]);
  useEffect(() => {
    showToast = (added) => setList((current) => [...current, added]);
  }, []);
  return (
    <EuiGlobalToastList
      toasts={list}
      toastLifeTimeMs={6000}
      dismissToast={(removed: any) => setList((current) => current.filter((t) => t.id !== removed.id))}
    />
  );
};

const Header = () => (
  <header className="arenaHeader">
    <a href="#/">
      <img className="arenaHeader__logo" src={logo} alt="Qdrant" />
    </a>
    <span className="arenaHeader__name">Relevance Arena</span>
  </header>
);

const noop = () => {};
const uiSettings: any = {
  // Everything else that the UI asks for is an on/off setting for features to keep on.
  get: (key: string) => (key === 'dateFormat' ? 'MMM D, YYYY @ HH:mm:ss' : true),
};
const services: any = {
  http,
  uiSettings,
  notifications: { toasts },
  chrome: { navGroup: { getNavGroupEnabled: () => false }, setBreadcrumbs: noop },
  application: { navigateToApp: noop, capabilities: {} },
  navigation: { ui: { HeaderControl: () => null, TopNavMenu: () => null } },
  savedObjects: { client: {} },
  expressions: { ReactExpressionRenderer },
  share: {},
  overlays: {},
};

createRoot(document.getElementById('root')!).render(
  <OpenSearchDashboardsContextProvider services={services}>
    <Header />
    <ConfigProvider
      uiSettings={uiSettings}
      dataSourceEnabled={false}
      dataSourceManagement={undefined as any}
      setHeaderActionMenu={noop}
      navigation={services.navigation}
    >
      <SearchRelevanceApp {...services} dataSourceEnabled={false} setActionMenu={noop} />
    </ConfigProvider>
    <Toasts />
  </OpenSearchDashboardsContextProvider>
);
