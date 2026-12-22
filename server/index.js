import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildApp } from './app.js';

const { PORT = 3000, HOST = '127.0.0.1', DB_PATH = 'var/wiki.db', NODE_ENV, TRUST_PROXY } = process.env;
mkdirSync(dirname(DB_PATH), { recursive: true });

const app = await buildApp({
  dbPath: DB_PATH,
  trustProxy: TRUST_PROXY === '1',
  secureCookie: NODE_ENV === 'production',
  logger: { level: 'warn' },
});
await app.listen({ port: Number(PORT), host: HOST });
console.log(`Läuft auf http://localhost:${PORT}`);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close().then(() => process.exit(0)));
