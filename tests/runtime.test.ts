import { describe, expect, test } from 'vitest';
import { captureRuntime, hasConfigSurface, hasDatabase, heatStore, repository } from '../src/lib/runtime.js';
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

describe('a capability the deployment did not grant', () => {
  test('a throwing tryResolve does not escape captureRuntime, and the other capability is still captured', () => {
    // The guarded container THROWS ModuleCapabilityDeniedError from tryResolve when the tier or the
    // deployment did not grant the token — `data.sql` is granted only by MODULE_SQL_GRANTS. On 2026-12-26
    // this module asked for core.Db first and the throw escaped onLoad: the module was logged
    // module-load-failed, the config writer two lines below was never captured, and every panel answered
    // "this deployment granted NYLA no config writer".
    const denied = new Error('ModuleCapabilityDeniedError: nyla (marketplace) may not use data.sql');
    captureRuntime({
      tryResolve: (token: symbol) => {
        if (token === DB_TOKEN) throw denied;
        if (token === CONFIG_WRITER_TOKEN) {
          return { read: async () => ({}), write: async () => undefined };
        }
        return undefined;
      },
    });
    expect(hasDatabase()).toBe(false);
    expect(hasConfigSurface()).toBe(true);
    expect(heatStore()).toBeDefined();
  });

  test('with no SQL the store is the module’s own config namespace', async () => {
    captureRuntime({
      tryResolve: (token: symbol) =>
        token === CONFIG_WRITER_TOKEN ? { read: async () => ({}), write: async () => undefined } : undefined,
    });
    const store = heatStore();
    expect(store).toBeDefined();
    expect(await store?.words('g')).toEqual({ softword: [], badword: [], banword: [], whitelist: [], regex: [] });
  });

  test('with neither capability there is no store, and the module says so rather than throwing', () => {
    captureRuntime({ tryResolve: () => undefined });
    expect(heatStore()).toBeUndefined();
  });
});
