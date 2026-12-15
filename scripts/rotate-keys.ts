import { eq } from 'drizzle-orm';
import { configFromEnv, loadEnvFile } from '../src/server/config';
import { openDatabase } from '../src/server/db/client';
import { users } from '../src/server/db/schema';
import { FieldCrypto } from '../src/server/lib/keyring';

loadEnvFile();
const config = configFromEnv();
const db = openDatabase(process.env.VAULT_DB ?? 'data/vault.db');
const fc = new FieldCrypto(db, config.masterKeys, config.activeMasterKeyId);
const [cmd, arg] = process.argv.slice(2);
if (cmd === 'rewrap') {
  console.log(`Rewrapped ${fc.rewrapAll()} data key(s) under master key ${config.activeMasterKeyId}`);
} else if (cmd === 'rotate-user' && arg) {
  const u = db.select().from(users).where(eq(users.email, arg.toLowerCase())).get();
  if (!u) throw new Error(`No user ${arg}`);
  console.log(`Re-encrypted ${fc.rotateUserKey(u.id).fields} field(s) for ${u.email}`);
} else {
  console.log('usage: tsx scripts/rotate-keys.ts rewrap | rotate-user <email>');
  process.exitCode = 1;
}
db.$client.close();
