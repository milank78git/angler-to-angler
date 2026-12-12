import { readFile, writeFile } from 'node:fs/promises';
const data = JSON.parse(await readFile('build/pwa/account-config.json', 'utf8'));
const id = process.env.ANGLER_REMINDERS_DATABASE;
const domain = process.env.ANGLER_PWA_HOST;
if (domain && !/^[a-z0-9-]+\.horistum\.(?:com|cz|dev|eu)$/.test(domain))
  throw Error('Use an isolated Horistum subdomain');
const config = {
  name: 'angler-journal',
  compatibility_date: '2026-01-01',
  assets: { directory: './pwa' },
  ...(domain ? { routes: [{ pattern: domain, custom_domain: true }], workers_dev: false } : {}),
};
if (data.pushKey) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('Configure the reminders database first');
  config.main = '../deploy/pwa/scheduler.mjs';
  config.assets.binding = 'ASSETS';
  config.assets.run_worker_first = ['/api/reminders'];
  config.vars = { ACCOUNT_URL: data.url, PUBLIC_KEY: data.publishableKey, PUSH_KEY: data.pushKey };
  config.d1_databases = [{ binding: 'REMINDERS', database_name: 'angler-reminders', database_id: id }];
  config.triggers = { crons: ['*/5 * * * *'] };
}
await writeFile('build/wrangler.json', JSON.stringify(config, null, 2));
