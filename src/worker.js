// Cloudflare Worker entry: D1 database (binding DB) + R2 bucket (binding IMAGES).
import { handle } from './app.js';
import { Store } from './store.js';

function d1(db) {
  return {
    all: async (q, p) => (await db.prepare(q).bind(...p).all()).results,
    first: async (q, p) => db.prepare(q).bind(...p).first(),
    run: async (q, p) => ({ lastId: (await db.prepare(q).bind(...p).run()).meta.last_row_id }),
  };
}

function r2(bucket) {
  return {
    put: (key, bytes, contentType) => bucket.put(key, bytes, { httpMetadata: { contentType } }),
    get: async (key) => {
      const o = await bucket.get(key);
      return o ? { body: o.body, contentType: o.httpMetadata?.contentType } : null;
    },
  };
}

// Workers KV as an alternative image store (binding IMAGES_KV), for accounts without R2 turned on.
function kv(ns) {
  return {
    put: (key, bytes, contentType) => ns.put(key, bytes, { metadata: { contentType } }),
    get: async (key) => {
      const body = await ns.get(key, 'stream');
      return body ? { body } : null;
    },
  };
}

export default {
  async fetch(request, env) {
    const blobs = env.IMAGES ? r2(env.IMAGES) : kv(env.IMAGES_KV);
    return handle(request, env, { store: new Store(d1(env.DB), blobs) });
  },
};
