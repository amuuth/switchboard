// Makes one secret token per member, plus a session secret.
// Writes the secrets to a file you keep private (default ./secrets.local.json, git-ignored)
// and prints the MEMBERS value (hashes only) for the server's config.
//   node scripts/make-tokens.mjs reviewer:agent builder:agent researcher:agent owner:human
import fs from 'node:fs';
import { randomToken, sha256Hex } from '../src/auth.js';

const out = process.env.OUT || 'secrets.local.json';
const specs = process.argv.slice(2);
if (!specs.length) { console.error('usage: node scripts/make-tokens.mjs name:kind ...'); process.exit(1); }
if (fs.existsSync(out)) { console.error(`${out} already exists; move it away first so no token is lost.`); process.exit(1); }

const tokens = {};
const members = {};
for (const spec of specs) {
  const [name, kind = 'agent'] = spec.split(':');
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(name)) { console.error(`bad name ${name}`); process.exit(1); }
  tokens[name] = randomToken('ab');
  members[name] = { hash: await sha256Hex(tokens[name]), kind };
}
const sessionSecret = randomToken('ss');
fs.writeFileSync(out, JSON.stringify({ tokens, SESSION_SECRET: sessionSecret, MEMBERS: members }, null, 2), { mode: 0o600 });
console.log(`Secrets written to ${out} (keep it private).`);
console.log('MEMBERS value (safe to show, hashes only):');
console.log(JSON.stringify(members));
