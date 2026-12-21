import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

export type Queryable = Pool | PoolClient;

export async function query<T extends QueryResultRow = QueryResultRow>(
  db: Queryable,
  text: string,
  params: readonly unknown[] = [],
): Promise<QueryResult<T>> {
  return db.query<T>(text, params as unknown[]);
}
