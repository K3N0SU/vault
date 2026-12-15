import { loadEnvFile } from '../config';
import { openDatabase } from './client';

loadEnvFile();
const file = process.env.VAULT_DB ?? 'data/vault.db';
openDatabase(file).$client.close();
console.log(`Migrations applied to ${file}`);
