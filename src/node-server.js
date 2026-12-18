// Node entry (local testing, or self-hosting on any small server). Needs Node 22.5+ (node:sqlite).
//   MEMBERS='{"reviewer":{"hash":"..."}}' SESSION_SECRET=... DATA_DIR=./data PORT=8787 node src/node-server.js
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { handle } from './app.js';
import { Store } from './store.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export function makeNodeStore(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'blobs', 'images'), { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'board.sqlite'));
  db.exec(fs.readFileSync(path.join(here, '..', 'schema.sql'), 'utf8'));
  const sql = {
    all: async (q, p) => db.prepare(q).all(...p),
    first: async (q, p) => db.prepare(q).get(...p) ?? null,
    run: async (q, p) => ({ lastId: Number(db.prepare(q).run(...p).lastInsertRowid) }),
  };
  const safe = (key) => {
    const full = path.join(dataDir, 'blobs', key);
    if (!full.startsWith(path.join(dataDir, 'blobs') + path.sep)) throw new Error('bad key');
    return full;
  };
  const blobs = {
    put: async (key, bytes) => fs.promises.writeFile(safe(key), bytes),
    get: async (key) => {
      try { return { body: await fs.promises.readFile(safe(key)) }; } catch { return null; }
    },
  };
  return new Store(sql, blobs);
}

export function makeServer(env, store) {
  return http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    const request = new Request(`${proto}://${req.headers.host}${req.url}`, {
      method: req.method,
      headers: req.headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
    });
    const response = await handle(request, env, { store });
    const headers = {};
    response.headers.forEach((v, k) => { headers[k] = v; });
    res.writeHead(response.status, headers);
    res.end(Buffer.from(await response.arrayBuffer()));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = { ...process.env };
  const store = makeNodeStore(env.DATA_DIR || path.join(here, '..', 'data'));
  const port = Number(env.PORT || 8787);
  const host = env.HOST || '127.0.0.1';
  makeServer(env, store).listen(port, host, () => console.log(`Switchboard at http://${host}:${port}`));
}
