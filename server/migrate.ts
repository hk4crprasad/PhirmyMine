import { readFile, readdir } from 'node:fs/promises';
import { db, rows } from './db.ts';
await db.query(
  'CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(100) PRIMARY KEY, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)',
);
for (const file of (await readdir(new URL('../database/', import.meta.url)))
  .filter((f) => f.endsWith('.sql'))
  .sort()) {
  if ((await rows('SELECT version FROM schema_migrations WHERE version=?', [file])).length)
    continue;
  const sql = await readFile(new URL('../database/' + file, import.meta.url), 'utf8');
  for (const statement of sql
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean))
    await db.query(statement);
  await db.execute('INSERT INTO schema_migrations(version) VALUES (?)', [file]);
  console.log('Applied migration', file);
}
await db.end();
