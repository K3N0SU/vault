import { rmSync } from 'node:fs';
import { configFromEnv, loadEnvFile } from '../config';
import { openDatabase } from './client';
import { FieldCrypto } from '../lib/keyring';
import { DEMO_PASSWORD, DEMO_USERS, seedDemo } from './synthetic';

loadEnvFile();
const config = configFromEnv();
const file = process.env.VAULT_DB ?? 'data/vault.db';
for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });
const db = openDatabase(file);
const t0 = Date.now();
const result = await seedDemo(db, { crypto: new FieldCrypto(db, config.masterKeys, config.activeMasterKeyId), now: config.now() });
db.$client.close();
console.log(`Seeded ${file} with ${result.transactions} synthetic transactions in ${Date.now() - t0} ms`);
console.log('Demo logins (synthetic, local only), all with the same password:');
for (const [role, email] of Object.entries(DEMO_USERS)) console.log(`  ${role.padEnd(8)} ${email}`);
console.log(`  password ${DEMO_PASSWORD}`);
