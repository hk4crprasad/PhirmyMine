import mysql, { type PoolConnection, type RowDataPacket } from 'mysql2/promise';
import { config } from './config.ts';
export const db = mysql.createPool(config.db);
export async function rows(
  sql: string,
  values: (string | number | boolean | Date | Buffer | null)[] = [],
  connection?: PoolConnection,
): Promise<any[]> {
  const [result] = await (connection || db).execute<RowDataPacket[]>(sql, values);
  return result;
}
export async function exec(
  sql: string,
  values: (string | number | boolean | Date | Buffer | null)[] = [],
  connection?: PoolConnection,
) {
  return (connection || db).execute(sql, values);
}
export async function transaction<T>(fn: (c: PoolConnection) => Promise<T>): Promise<T> {
  const c = await db.getConnection();
  try {
    await c.beginTransaction();
    const result = await fn(c);
    await c.commit();
    return result;
  } catch (error) {
    await c.rollback();
    throw error;
  } finally {
    c.release();
  }
}
