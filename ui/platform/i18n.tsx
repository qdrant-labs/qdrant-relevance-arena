/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stand-in for Dashboards' translation library: always English.
 */
import React from 'react';

export const i18n = {
  translate: (_id: string, { defaultMessage, values = {} }: any): string =>
    defaultMessage.replace(/\{(\w+)\}/g, (match: string, key: string) => String(values[key] ?? match)),
};

export const I18nProvider = ({ children }: { children: React.ReactNode }) => <>{children}</>;
