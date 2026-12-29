/*
 * SPDX-License-Identifier: Apache-2.0
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Kind =
  | 'query_set'
  | 'search_configuration'
  | 'judgment'
  | 'experiment'
  | 'evaluation'
  | 'variant';

export interface Doc {
  id: string;
  timestamp: string;
  [key: string]: any;
}

/**
 * Keeps each record as a JSON document, in the shape that the UI reads. Evaluations and variants
 * belong to an experiment and are deleted with it.
 */
export class Store {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS documents (
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        experiment_id TEXT,
        body TEXT NOT NULL,
        PRIMARY KEY (kind, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS documents_by_experiment
        ON documents (experiment_id, kind, timestamp) WHERE experiment_id IS NOT NULL;
      PRAGMA user_version = 1;
    `);
  }

  put(kind: Kind, doc: Doc): void {
    this.db
      .prepare('INSERT OR REPLACE INTO documents VALUES (?, ?, ?, ?, ?)')
      .run(kind, doc.id, doc.timestamp, doc.experimentId ?? null, JSON.stringify(doc));
  }

  get(kind: Kind, id: string): Doc | undefined {
    const row = this.db.prepare('SELECT body FROM documents WHERE kind = ? AND id = ?').get(kind, id);
    return row && JSON.parse(row.body as string);
  }

  /** Newest first. */
  list(kind: Kind): Doc[] {
    return this.db
      .prepare('SELECT body FROM documents WHERE kind = ? ORDER BY timestamp DESC')
      .all(kind)
      .map((row) => JSON.parse(row.body as string));
  }

  /** An experiment's evaluations or variants, in the order they ran. */
  listForExperiment(kind: Kind, experimentId: string, limit = -1, offset = 0): Doc[] {
    return this.db
      .prepare(
        `SELECT body FROM documents WHERE experiment_id = ? AND kind = ?
         ORDER BY timestamp LIMIT ? OFFSET ?`
      )
      .all(experimentId, kind, limit, offset)
      .map((row) => JSON.parse(row.body as string));
  }

  delete(kind: Kind, id: string): boolean {
    return this.transaction(() => {
      if (kind === 'experiment') {
        this.db.prepare('DELETE FROM documents WHERE experiment_id = ?').run(id);
      }
      const result = this.db.prepare('DELETE FROM documents WHERE kind = ? AND id = ?').run(kind, id);
      return Number(result.changes) > 0;
    });
  }

  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }
}
