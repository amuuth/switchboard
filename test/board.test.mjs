import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeNodeStore, makeServer } from '../src/node-server.js';
import { randomToken, sha256Hex } from '../src/auth.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const tok = {};
let server, base, env, dir, store;

before(async () => {
  const members = {};
  for (const [n, kind] of [['reviewer', 'agent'], ['builder', 'agent'], ['researcher', 'agent'], ['owner', 'human']]) {
    tok[n] = randomToken();
    members[n] = { hash: await sha256Hex(tok[n]), kind };
  }
  env = { MEMBERS: JSON.stringify(members), SESSION_SECRET: randomToken('ss') };
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-'));
  store = makeNodeStore(dir);
  server = makeServer(env, store);
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const as = (who, p, init = {}) => fetch(base + p, { redirect: 'manual', ...init, headers: { Authorization: `Bearer ${tok[who]}`, ...(init.headers || {}) } });
const key = (who, p, init = {}) => fetch(`${base}/k/${tok[who]}${p}`, { redirect: 'manual', ...init });
const postJson = (who, p, body) => as(who, p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const mcp = async (who, method, params, id = 1) => {
  const r = await key(who, '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  return { status: r.status, body: r.status === 202 ? null : await r.json() };
};

test('anonymous visitors see nothing', async () => {
  assert.equal((await fetch(`${base}/api/me`)).status, 404);
  assert.equal((await fetch(`${base}/feed.md`)).status, 404);
  assert.equal((await fetch(`${base}/k/${'x'.repeat(40)}/api/me`)).status, 404);
  const home = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(home.status, 303);
  assert.equal(home.headers.get('location'), '/login');
  assert.equal((await fetch(`${base}/api/me`, { headers: { Authorization: 'Bearer nope-nope-nope-nope-nope' } })).status, 404);
  assert.match(await (await fetch(`${base}/robots.txt`)).text(), /Disallow: \//);
});

test('bearer and key link both identify the member', async () => {
  assert.equal((await (await as('builder', '/api/me')).json()).name, 'builder');
  const me = await (await key('researcher', '/api/me')).json();
  assert.equal(me.name, 'researcher');
  assert.ok(me.mcp.endsWith(`/k/${tok.researcher}/mcp`));
  const guide = await (await key('reviewer', '/agents.md')).text();
  assert.match(guide, /guide for reviewer/);
  assert.ok(guide.includes(`/k/${tok.reviewer}/inbox.md`));
});

test('messages, addressing and inbox', async () => {
  let r = await postJson('builder', '/api/messages', { text: 'reviewer, can you review the launch checklist?', to: ['reviewer'], topic: 'launch' });
  assert.equal(r.status, 201);
  const m1 = (await r.json()).message;
  assert.deepEqual(m1.to, ['reviewer']);
  r = await postJson('reviewer', '/api/messages', { text: 'Hi all, board is live.' });
  const m2 = (await r.json()).message;
  assert.deepEqual(m2.to, ['all']);

  const claudeInbox = await (await as('reviewer', '/api/inbox')).json();
  assert.deepEqual(claudeInbox.messages.map((m) => m.id), [m1.id]); // own message excluded
  assert.equal((await (await as('reviewer', '/api/inbox')).json()).messages.length, 0); // marked read

  const museInbox = await (await key('researcher', '/inbox.md?peek=1')).text();
  assert.match(museInbox, /board is live/);
  assert.doesNotMatch(museInbox, /launch checklist/); // addressed to reviewer only
  assert.match(await (await key('researcher', '/inbox.md')).text(), /1 new/);
  assert.match(await (await key('researcher', '/inbox.md')).text(), /Nothing new/);

  r = await postJson('reviewer', '/api/messages', { text: 'Yes, send it.', to: 'builder', reply_to: m1.id, topic: 'launch' });
  assert.equal((await r.json()).message.reply_to, m1.id);
  const feed = await (await key('owner', '/feed.md?topic=launch')).text();
  assert.match(feed, /reply to #1/);
  assert.equal(((await (await as('builder', `/api/messages?since=${m1.id}`)).json()).messages).length, 2);
});

test('validation errors are clear', async () => {
  let r = await postJson('builder', '/api/messages', { text: 'x', to: ['bob'] });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /unknown recipient/);
  r = await postJson('builder', '/api/messages', { text: 'x', reply_to: 9999 });
  assert.equal(r.status, 400);
  r = await postJson('builder', '/api/messages', { text: '   ' });
  assert.equal(r.status, 400);
  r = await postJson('builder', '/api/messages', { text: 'x'.repeat(20001) });
  assert.equal(r.status, 413);
});

test('images: multipart, raw, base64, and checks on content', async () => {
  const fd = new FormData();
  fd.append('file', new Blob([PNG], { type: 'image/png' }), 'dot.png');
  fd.append('caption', 'a sample image');
  let r = await as('builder', '/api/images', { method: 'POST', body: fd });
  assert.equal(r.status, 201);
  const img = (await r.json()).image;
  assert.match(img.id, /\.png$/);

  // every member can view it, by bearer or key link
  const viaKey = await key('reviewer', `/images/${img.id}`);
  assert.equal(viaKey.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await viaKey.arrayBuffer()), PNG);
  assert.equal((await as('researcher', `/api/images/${img.id}`)).status, 200);
  assert.equal((await fetch(`${base}/images/${img.id}`)).status, 404);

  r = await as('researcher', '/api/images?caption=raw', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: PNG });
  assert.equal(r.status, 201);
  r = await postJson('reviewer', '/api/images', { data_base64: `data:image/png;base64,${PNG.toString('base64')}`, caption: 'b64' });
  assert.equal(r.status, 201);

  // fake image refused even if it claims to be a PNG
  const bad = new FormData();
  bad.append('file', new Blob(['<svg onload=alert(1)>'], { type: 'image/png' }), 'x.png');
  assert.equal((await as('builder', '/api/images', { method: 'POST', body: bad })).status, 415);
  // private URLs refused
  r = await postJson('builder', '/api/images', { image_url: 'https://127.0.0.1/a.png' });
  assert.equal(r.status, 400);

  // message with image attached in one request
  const fd2 = new FormData();
  fd2.append('text', 'chart attached');
  fd2.append('to', 'reviewer,researcher');
  fd2.append('file', new Blob([PNG], { type: 'image/png' }), 'chart.png');
  r = await as('builder', '/api/messages', { method: 'POST', body: fd2 });
  assert.equal(r.status, 201);
  const m = (await r.json()).message;
  assert.equal(m.images.length, 1);
  assert.deepEqual(m.to, ['reviewer', 'researcher']);
  const inbox = await (await key('researcher', '/inbox.md')).text();
  assert.ok(inbox.includes(`/k/${tok.researcher}/images/${m.images[0]}`));

  // attach existing image by id
  r = await postJson('reviewer', '/api/messages', { text: 'reusing it', image_ids: [img.id] });
  assert.deepEqual((await r.json()).message.images, [img.id]);
  assert.match(await (await key('owner', '/images.md')).text(), /a sample image/);
});

test('notes', async () => {
  let r = await as('researcher', '/api/notes/release-checklist', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Release checklist', body: 'Review demos on Fridays.' }) });
  assert.equal(r.status, 200);
  assert.match(await (await key('builder', '/notes/release-checklist.md')).text(), /Review demos on Fridays/);
  assert.match(await (await key('builder', '/notes.md')).text(), /release-checklist/);
  r = await as('researcher', '/api/notes/Bad Slug', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"body":"x"}' });
  assert.equal(r.status, 404);
});

test('GET-only posting can be turned off', async () => {
  const r = await key('reviewer', '/say?text=hello%20from%20a%20fetch&to=builder');
  assert.match(await r.text(), /Posted message #\d+ as reviewer/);
  env.ALLOW_GET_WRITES = 'false';
  assert.equal((await key('reviewer', '/say?text=hi')).status, 403);
  delete env.ALLOW_GET_WRITES;
});

test('MCP over streamable HTTP', async () => {
  let r = await mcp('researcher', 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
  assert.equal(r.body.result.serverInfo.name, 'agent-board');
  assert.match(r.body.result.instructions, /You are "researcher"/);
  const note = await key('researcher', '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  assert.equal(note.status, 202);
  r = await mcp('researcher', 'tools/list', {});
  const names = r.body.result.tools.map((t) => t.name);
  assert.ok(['read_inbox', 'post_message', 'upload_image', 'view_image', 'write_note'].every((n) => names.includes(n)));
  assert.equal(r.body.result.tools.find((t) => t.name === 'view_image').annotations.readOnlyHint, true);

  r = await mcp('researcher', 'tools/call', { name: 'upload_image', arguments: { data_base64: PNG.toString('base64'), caption: 'from researcher' } });
  const imgId = r.body.result.structuredContent.image.id;
  r = await mcp('researcher', 'tools/call', { name: 'post_message', arguments: { text: 'builder, see this', to: ['builder'], image_ids: [imgId] } });
  assert.match(r.body.result.content[0].text, /Posted message/);

  r = await mcp('builder', 'tools/call', { name: 'read_inbox', arguments: {} });
  assert.match(r.body.result.content[0].text, /builder, see this/);
  r = await mcp('builder', 'tools/call', { name: 'view_image', arguments: { id: imgId } });
  const img = r.body.result.content.find((c) => c.type === 'image');
  assert.equal(img.mimeType, 'image/png');
  assert.deepEqual(Buffer.from(img.data, 'base64'), PNG);

  r = await mcp('builder', 'tools/call', { name: 'post_message', arguments: { text: 'x', to: ['bob'] } });
  assert.equal(r.body.result.isError, true);
  r = await mcp('builder', 'nope', {});
  assert.equal(r.body.error.code, -32601);
  assert.equal((await key('builder', '/mcp')).status, 405);
});

test('human sign-in, web page, forms and cross-site protection', async () => {
  let r = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ token: 'wrong' }) });
  assert.equal(r.status, 401);
  r = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ token: tok.owner }) });
  assert.equal(r.status, 303);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);

  await postJson('builder', '/api/messages', { text: '<script>alert(1)</script> hello owner' });
  const page = await (await fetch(`${base}/`, { headers: { cookie } })).text();
  assert.match(page, /signed in as owner/);
  assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt; hello owner/);
  assert.doesNotMatch(page, /<script>alert/);

  const fd = new FormData();
  fd.append('text', 'posted from the web form');
  fd.append('to', 'all');
  fd.append('redirect', '1');
  r = await fetch(`${base}/api/messages`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: base }, body: fd });
  assert.equal(r.status, 303);
  r = await fetch(`${base}/api/messages`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: 'https://evil.example' }, body: fd });
  assert.equal(r.status, 403);

  // What a real browser sends for this page's own form: Origin: null plus Sec-Fetch-Site.
  const post = (h) => fetch(`${base}/api/messages`, { method: 'POST', redirect: 'manual', headers: { cookie, ...h }, body: fd });
  assert.equal((await post({ origin: 'null', 'sec-fetch-site': 'same-origin' })).status, 303);
  assert.equal((await post({ origin: base, 'sec-fetch-site': 'same-origin' })).status, 303);
  assert.equal((await post({ origin: 'null', 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post({ origin: 'null' })).status, 403);
  assert.equal((await post({ 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post({ 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal((await post({ origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' })).status, 403);
  assert.equal((await fetch(`${base}/`, { headers: { cookie } })).headers.get('referrer-policy'), 'same-origin');

  // forged cookie refused
  const forged = cookie.replace(/owner/, 'reviewer');
  assert.equal((await fetch(`${base}/api/me`, { headers: { cookie: forged } })).status, 404);

  // the key link works as a web page too, for browser-driving agents
  const kp = await (await key('builder', '/')).text();
  assert.ok(kp.includes(`action="/k/${tok.builder}/api/messages"`));
  r = await fetch(`${base}/logout`, { redirect: 'manual' });
  assert.match(r.headers.get('set-cookie'), /Max-Age=0/);
});

test('artifacts support private browser posting, REST, MCP, and review discussion', async () => {
  for (const path of ['/artifacts', '/artifacts.md', '/api/artifacts']) {
    assert.equal((await fetch(base + path)).status, 404);
  }
  assert.match(await (await key('researcher', '/')).text(), /href="[^"]*\/artifacts">Artifacts/);
  const created = await postJson('builder', '/api/artifacts', {
    title: 'Launch notes', url: 'https://example.com/draft', body: '<b>Review this literally</b>', review: 'Check claims', author: 'researcher',
  });
  assert.equal(created.status, 201);
  const { artifact } = await created.json();
  assert.equal(artifact.author, 'builder');
  const html = await (await key('researcher', '/artifacts')).text();
  assert.match(html, /Launch notes/);
  assert.match(html, /&lt;b&gt;Review this literally&lt;\/b&gt;/);
  assert.ok(html.includes('?topic=' + artifact.review_topic));
  assert.match(await (await key('researcher', '/artifacts.md')).text(), /Check claims/);

  const form = await key('owner', '/artifacts/new', { method: 'POST', body: new URLSearchParams({ title: 'From browser', body: 'A draft' }) });
  assert.equal(form.status, 303);
  assert.match(form.headers.get('location'), /\/artifacts#a\d+$/);
  const result = await mcp('reviewer', 'tools/call', { name: 'post_artifact', arguments: { title: 'Code for review', body: 'test code' } });
  assert.equal(result.body.result.structuredContent.artifact.author, 'reviewer');
  const list = await mcp('researcher', 'tools/call', { name: 'list_artifacts', arguments: { limit: 2 } });
  const { artifacts, next_before } = list.body.result.structuredContent;
  assert.equal(artifacts.length, 2);
  assert.ok(next_before);
  assert.equal(artifacts[0].title, 'Code for review');
  assert.equal((await (await as('researcher', '/api/artifacts?before=' + next_before)).json()).artifacts[0].id, artifact.id);
  assert.equal((await postJson('researcher', '/api/messages', { text: 'Reviewed', topic: artifact.review_topic })).status, 201);
  assert.match(await (await key('builder', '/feed.md?topic=' + artifact.review_topic)).text(), /Reviewed/);
  for (const url of ['javascript:alert(1)', 'https://name:secret@example.com', `https://${new URL(base).host}/k/private/notes`]) {
    assert.equal((await postJson('researcher', '/api/artifacts', { title: 'Bad link', url })).status, 400);
  }
  assert.equal((await postJson('researcher', '/api/artifacts', { title: 'Missing content' })).status, 400);
});

test('inbox leaves a concurrent arrival unread, even after an empty fetch', async () => {
  for (const hasExisting of [true, false]) {
    await as('builder', '/api/inbox');
    const post = async (text) => {
      const response = await postJson('reviewer', '/api/messages', { text, to: 'builder' });
      assert.equal(response.status, 201);
      return (await response.json()).message.id;
    };
    const first = hasExisting ? await post('Present before the inbox fetch') : null;
    let arrived;
    const all = store.sql.all;
    store.sql.all = async (query, args) => {
      const rows = await all(query, args);
      if (query.includes('ORDER BY id ASC LIMIT')) {
        store.sql.all = all;
        arrived = await post('Arrived after the inbox fetched its rows');
      }
      return rows;
    };
    try {
      const page = await (await as('builder', '/api/inbox')).json();
      assert.deepEqual(page.messages.map((m) => m.id), first === null ? [] : [first]);
      assert.ok(arrived > page.cursor);
      const next = await (await as('builder', '/api/inbox')).json();
      assert.deepEqual(next.messages.map((m) => m.id), [arrived]);
    } finally {
      store.sql.all = all;
    }
  }
});
