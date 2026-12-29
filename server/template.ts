/*
 * SPDX-License-Identifier: Apache-2.0
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const PLACEHOLDER = /%queryText%|%SearchText%|\{\{\s*([\w.-]+)\s*\}\}/g;

/**
 * Fills a query template for one query. The template is parsed first and values are put into the
 * parsed tree, so quotes or braces in a query can't change the request's structure.
 *
 * `%queryText%` and `{{queryText}}` stand for the query's text, and `{{name}}` for a custom field.
 * A string that is only a placeholder takes the field's own type, so "{{vector}}" can become an
 * array of numbers.
 */
export function fillTemplate(template: string, queryText: string, fields: Record<string, Json> = {}) {
  const lookup = (name: string | undefined): Json => {
    if (name === undefined || name === 'queryText') return queryText;
    if (Object.hasOwn(fields, name)) return fields[name];
    throw new Error(`The query template uses {{${name}}}, but this query has no "${name}" field`);
  };

  const fill = (value: Json): Json => {
    if (typeof value === 'string') {
      const matches = [...value.matchAll(PLACEHOLDER)];
      if (matches.length === 1 && matches[0][0] === value) return lookup(matches[0][1]);
      return value.replace(PLACEHOLDER, (_match, name) => {
        const found = lookup(name);
        return typeof found === 'string' ? found : JSON.stringify(found);
      });
    }
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item)]));
    }
    return value;
  };

  return fill(JSON.parse(template)) as Record<string, Json>;
}
