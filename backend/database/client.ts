import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sql, type SQL } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Config } from "../core/config";
import * as schema from "./schema";

export type Schema = typeof schema;
export type Database = PgDatabase<PgQueryResultHKT, Schema>;

export interface DatabaseHandle {
  db: Database;
  driver: "pglite" | "postgres";
  /** Round-trip latency of `select 1`, in ms. Throws if the database is unreachable. */
  ping(): Promise<number>;
  migrate(): Promise<void>;
  close(): Promise<void>;
}

export const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../migrations");

type DbConfig = Pick<Config, "DATABASE_DRIVER" | "PGLITE_DATA_DIR" | "DATABASE_URL"> & Partial<Pick<Config, "MIGRATIONS_DIR">>;

export async function createDatabase(config: DbConfig): Promise<DatabaseHandle> {
  const migrationsFolder = config.MIGRATIONS_DIR ?? MIGRATIONS_DIR;
  if (config.DATABASE_DRIVER === "postgres") return createPostgres(config.DATABASE_URL!, migrationsFolder);
  return createPglite(config.PGLITE_DATA_DIR, migrationsFolder);
}

async function createPglite(dataDir: string, migrationsFolder: string): Promise<DatabaseHandle> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");

  const inMemory = dataDir.startsWith("memory://");
  if (!inMemory) mkdirSync(resolve(dataDir), { recursive: true });
  const client = new PGlite(inMemory ? undefined : resolve(dataDir));
  const db = drizzle({ client, schema });

  return {
    db: db as unknown as Database,
    driver: "pglite",
    ping: () => timedPing(db as unknown as Database),
    migrate: () => migrate(db, { migrationsFolder }),
    close: () => client.close(),
  };
}

async function createPostgres(url: string, migrationsFolder: string): Promise<DatabaseHandle> {
  const { default: pg } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");

  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const db = drizzle({ client: pool, schema });

  return {
    db: db as unknown as Database,
    driver: "postgres",
    ping: () => timedPing(db as unknown as Database),
    migrate: () => migrate(db, { migrationsFolder }),
    close: () => pool.end(),
  };
}

/** Raw SQL returning rows. Both drivers return `{ rows }`, but the shared PgDatabase type leaves it `unknown`. */
export async function queryRows<T>(db: Database, query: SQL): Promise<T[]> {
  const result = (await db.execute(query)) as unknown as { rows: T[] };
  return result.rows;
}

async function timedPing(db: Database): Promise<number> {
  const started = performance.now();
  await db.execute(sql`select 1`);
  return Math.round((performance.now() - started) * 100) / 100;
}
