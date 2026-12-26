import { describe, expect, test } from 'vitest';
import { captureRuntime, hasConfigSurface, hasDatabase, repository } from '../src/lib/runtime.js';
import { DB_TOKEN, CONFIG_WRITER_TOKEN } from '../src/lib/runtime.js';

const raw: string[] = [];
const tables: string[] = [];

const query = {
  where: () => query,
  andWhere: () => query,
  first: async () => undefined,
  select: async () => [],
  insert: async () => undefined,
  update: async () => undefined,
  del: async () => 0,
};

const knex = Object.assign(
  (table: string) => {
    tables.push(table);
    return query;
  },
  {
    raw: async (sql: string) => {
      raw.push(sql);
      return undefined;
    },
  },
);

describe('what the container hands the module', () => {
  test('a deployment with no SQL grant leaves the module without a repository, and it still loads', () => {
    captureRuntime({ tryResolve: () => undefined });
    expect(hasDatabase()).toBe(false);
    expect(repository()).toBeUndefined();
    expect(hasConfigSurface()).toBe(false);
  });

  test('the Db token is the client, and its knex is the callable one', async () => {
    captureRuntime({
      tryResolve: (token: symbol) => (token === DB_TOKEN ? { knex } : undefined),
    });
    expect(hasDatabase()).toBe(true);
    const repo = repository();
    expect(repo).toBeDefined();

    await repo?.ensureSchema();
    expect(raw.join('\n')).toContain('CREATE TABLE IF NOT EXISTS nyla_heat');
    expect(raw.join('\n')).toContain('CREATE TABLE IF NOT EXISTS nyla_words');

    await repo?.find('g1', 'u1');
    expect(tables).toContain('nyla_heat');
  });

  test('the config writer is captured from its own token', () => {
    captureRuntime({
      tryResolve: (token: symbol) =>
        token === CONFIG_WRITER_TOKEN ? { read: async () => ({}), write: async () => undefined } : undefined,
    });
    expect(hasConfigSurface()).toBe(true);
  });

  test('a container that resolves neither leaves the module with nothing rather than throwing', () => {
    captureRuntime(undefined);
    expect(hasDatabase()).toBe(false);
    expect(hasConfigSurface()).toBe(false);
  });
});
