import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const secretsPath = process.env.OUT || 'secrets.local.json';
let config;
try {
  config = JSON.parse(readFileSync(secretsPath, 'utf8'));
} catch {
  console.error('Cannot read the private local config. Run npm run tokens first.');
  process.exit(1);
}
if (!config.MEMBERS || !config.SESSION_SECRET) {
  console.error('Local config must contain MEMBERS and SESSION_SECRET.');
  process.exit(1);
}
const server = spawnSync(process.execPath, ['src/node-server.js'], {
  stdio: 'inherit',
  env: {
    ALLOW_GET_WRITES: 'false',
    ALLOW_URL_IMPORT: 'false',
    ...process.env,
    MEMBERS: JSON.stringify(config.MEMBERS),
    SESSION_SECRET: config.SESSION_SECRET,
  },
});
process.exitCode = server.status ?? 1;
