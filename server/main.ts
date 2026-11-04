import { makeApp } from './app.ts';
import { db } from './db.ts';
const app = makeApp();
await app.listen({ host: '127.0.0.1', port: Number(process.env.PORT || 3100) });
for (const event of ['SIGINT', 'SIGTERM'])
  process.on(event, async () => {
    await app.close();
    await db.end();
    process.exit(0);
  });
