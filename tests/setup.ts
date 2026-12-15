import { randomBytes } from 'node:crypto';

process.env.VAULT_MASTER_KEYS ??= `k1:${randomBytes(32).toString('base64')}`;
process.env.VAULT_CSRF_SECRET ??= randomBytes(32).toString('base64');
