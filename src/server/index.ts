import { configFromEnv, loadEnvFile } from './config';
import { consoleMailer, makeCtx } from './context';
import { openDatabase } from './db/client';
import { createApp } from './app';
import { MockBank } from './connectors/mockbank';
import { OpenBankingConnector } from './connectors/openbanking';

loadEnvFile();
const config = configFromEnv();
const db = openDatabase(process.env.VAULT_DB ?? 'data/vault.db');
const port = Number(process.env.PORT ?? 3000);
const mockBank = config.mockBank ? new MockBank(new Date(config.now()).toISOString().slice(0, 10), config.now) : undefined;
const connectors = mockBank
  ? [new OpenBankingConnector('sandbox', 'Sandbox Bank', `http://127.0.0.1:${port}/mock-bank`, 'vault-dev', fetch, 50, '/mock-bank')]
  : [];
const app = createApp(makeCtx(db, config, consoleMailer, connectors), { mockBank });
app.listen(port, '127.0.0.1', () => {
  console.log(`Vault listening on http://localhost:${port}`);
});
