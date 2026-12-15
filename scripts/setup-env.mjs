import { existsSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

if (existsSync('.env')) {
  console.log('.env already exists, leaving it alone');
} else {
  const lines = [
    '# Master keys for envelope encryption. First entry is active; keep old ones until rewrapped.',
    `VAULT_MASTER_KEYS=k1:${randomBytes(32).toString('base64')}`,
    `VAULT_CSRF_SECRET=${randomBytes(32).toString('base64')}`,
    'VAULT_DB=data/vault.db',
    'PORT=3000',
  ];
  writeFileSync('.env', lines.join('\n') + '\n', { mode: 0o600 });
  console.log('Wrote .env with new random keys');
}
