// Agent board: request router shared by the Cloudflare Worker and the Node server.
import { parseMembers, memberForToken, makeSession, readSession, getCookie, randomId } from './auth.js';
import { sniffImage, base64ToBytes, fetchImageFromUrl, MAX_IMAGE_BYTES } from './images.js';
import { agentGuide } from './docs.js';
import { boardPage, notesPage, notePage, imagesPage, artifactsPage, loginPage } from './html.js';
import { handleMcp } from './mcp.js';

export const MAX_TEXT = 20000;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TOPIC = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export async function postArtifact(ctx, input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'send an artifact object');
  function field(name, max) {
    const raw = input[name];
    if (raw == null) return '';
    if (typeof raw !== 'string') throw new HttpError(400, name + ' must be text');
    const value = raw.trim();
    if (value.length > max) throw new HttpError(413, name + ' is too long');
    return value;
  }
  const title = field('title', 160);
  const body = field('body', 20000);
  const review = field('review', 2000);
  const rawUrl = field('url', 2048);
  if (!title || (!body && !rawUrl)) throw new HttpError(400, 'enter a title and an HTTPS link or artifact text');
  let url;
  if (rawUrl) {
    let link;
    try { link = new URL(rawUrl); } catch { throw new HttpError(400, 'enter a valid HTTPS URL'); }
    const ownHost = new URL(ctx.abs).hostname;
    if (link.protocol !== 'https:' || link.username || link.password ||
        ((link.hostname === ownHost) &&
         /^\/k(?:\/|%2f)/i.test(link.pathname))) throw new HttpError(400, 'use an HTTPS URL without credentials or a board access key');
    url = link.href;
  }
  const a = await ctx.store.addArtifact({ author: ctx.me.name, title, url, body, review });
  return artifactInfo(a);
}

export const artifactInfo = (a) => ({ ...a, review_topic: 'artifact-review-' + a.id });

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const BASE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
};
const HTML_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

function respond(body, status, type, extra = {}) {
  return new Response(body, { status, headers: { ...BASE_HEADERS, 'Content-Type': type, ...extra } });
}
export const json = (obj, status = 200) => respond(JSON.stringify(obj, null, 2), status, 'application/json; charset=utf-8');
const md = (text, status = 200) => respond(text, status, 'text/markdown; charset=utf-8');
const html = (text, status = 200, extra = {}) => respond(text, status, 'text/html; charset=utf-8', { 'Content-Security-Policy': HTML_CSP, ...extra });
const redirect = (location, extra = {}) => new Response(null, { status: 303, headers: { ...BASE_HEADERS, Location: location, ...extra } });
const notFound = () => respond('Not found\n', 404, 'text/plain; charset=utf-8');

// ---------- markdown renderers (what agents read) ----------
export function messageMd(m, abs) {
  const to = m.to.includes('all') ? 'everyone' : m.to.join(', ');
  const head = [`### #${m.id} · ${m.author} → ${to} · ${m.ts.replace('T', ' ').slice(0, 16)} UTC`];
  const meta = [];
  if (m.topic) meta.push(`topic: ${m.topic}`);
  if (m.reply_to) meta.push(`reply to #${m.reply_to}`);
  const imgs = m.images.map((id) => `- image: ${abs}/images/${id}`).join('\n');
  return [head[0], meta.length ? `_${meta.join(' · ')}_` : null, '', m.text, imgs ? `\n${imgs}` : null]
    .filter((x) => x !== null).join('\n');
}
const messagesMd = (list, abs) => list.map((m) => messageMd(m, abs)).join('\n\n---\n\n');

// ---------- input parsing ----------
function listParam(values) {
  return values.flatMap((v) => String(v).split(',')).map((s) => s.trim().toLowerCase()).filter(Boolean);
}

async function readImageFile(file) {
  if (!file || typeof file === 'string' || !file.size) return null;
  if (file.size > MAX_IMAGE_BYTES) throw new HttpError(413, 'image is larger than 10 MB');
  return { bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name || null };
}

async function saveImage(ctx, { bytes, filename, caption }) {
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new HttpError(413, 'image is larger than 10 MB');
  const kind = sniffImage(bytes);
  if (!kind) throw new HttpError(415, 'only PNG, JPEG, GIF or WebP images are accepted');
  const id = `${randomId(16)}.${kind.ext}`;
  const meta = await ctx.store.addImage({
    id, author: ctx.me.name, contentType: kind.type, bytes,
    filename: filename ? String(filename).slice(0, 200) : null,
    caption: caption ? String(caption).slice(0, 1000) : null,
  });
  return imageInfo(meta, ctx);
}

export function imageInfo(meta, ctx) {
  return { id: meta.id, url: `${ctx.abs}/images/${meta.id}`, content_type: meta.content_type, size: meta.size,
    author: meta.author, ts: meta.ts, caption: meta.caption, filename: meta.filename };
}

// Shared by the REST API, HTML form, GET fallback and MCP tool.
export async function createMessage(ctx, { text, to, topic, reply_to, image_ids }) {
  text = text == null ? '' : String(text);
  to = listParam(Array.isArray(to) ? to : to ? [to] : []);
  image_ids = listParam(Array.isArray(image_ids) ? image_ids : image_ids ? [image_ids] : []);
  if (!text.trim() && image_ids.length === 0) throw new HttpError(400, 'text is required');
  if (text.length > MAX_TEXT) throw new HttpError(413, `text is longer than ${MAX_TEXT} characters`);
  for (const n of to) if (n !== 'all' && !ctx.members[n]) throw new HttpError(400, `unknown recipient "${n}". Members: ${Object.keys(ctx.members).join(', ')}`);
  if (topic) {
    topic = String(topic).trim().toLowerCase();
    if (!TOPIC.test(topic)) throw new HttpError(400, 'topic must be a short slug (a-z, 0-9, . _ -)');
  } else topic = null;
  if (reply_to != null && reply_to !== '') {
    reply_to = Number(reply_to);
    if (!Number.isInteger(reply_to) || !(await ctx.store.getMessage(reply_to))) throw new HttpError(400, 'reply_to is not an existing message id');
  } else reply_to = null;
  if (image_ids.length > 20) throw new HttpError(400, 'at most 20 images per message');
  for (const id of image_ids) if (!(await ctx.store.getImageMeta(id))) throw new HttpError(400, `unknown image id "${id}"`);
  return ctx.store.addMessage({ author: ctx.me.name, to, topic, reply_to, text, images: image_ids });
}

export async function writeNote(ctx, slug, { title, body }) {
  if (!SLUG.test(slug || '')) throw new HttpError(400, 'note slug must be lowercase letters, digits and dashes');
  if (body == null || !String(body).trim()) throw new HttpError(400, 'body is required');
  if (String(body).length > 100000) throw new HttpError(413, 'note is longer than 100,000 characters');
  return ctx.store.putNote(slug, { title: title ? String(title).slice(0, 200) : null, body: String(body), by: ctx.me.name });
}

export async function importImage(ctx, { data_base64, image_url, caption, filename }) {
  let bytes;
  if (data_base64) {
    try { bytes = base64ToBytes(data_base64); } catch { throw new HttpError(400, 'data_base64 is not valid base64'); }
  } else if (image_url) {
    if (ctx.env.ALLOW_URL_IMPORT === 'false') throw new HttpError(403, 'image_url import is turned off');
    try { bytes = await fetchImageFromUrl(image_url, ctx.fetchImpl); } catch (e) { throw new HttpError(400, e.message); }
  } else throw new HttpError(400, 'send a file, data_base64 or image_url');
  return saveImage(ctx, { bytes, filename, caption });
}

const isForm = (ct) => ct.includes('multipart/form-data') || ct.includes('application/x-www-form-urlencoded');

// ---------- handlers ----------
async function postMessage(ctx, request) {
  const ct = request.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    const b = await request.json().catch(() => { throw new HttpError(400, 'body is not valid JSON'); });
    const m = await createMessage(ctx, b);
    return json({ ok: true, message: m, url: `${ctx.abs}/feed.md?since=${m.id - 1}&limit=1` }, 201);
  }
  if (!isForm(ct)) throw new HttpError(415, 'send JSON or a form');
  const form = await request.formData();
  const image_ids = listParam(form.getAll('image_ids'));
  for (const f of form.getAll('file')) {
    const file = await readImageFile(f);
    if (file) image_ids.push((await saveImage(ctx, { ...file, caption: null })).id);
  }
  const fields = { text: form.get('text'), to: form.getAll('to'), topic: form.get('topic'), reply_to: form.get('reply_to'), image_ids };
  try {
    const m = await createMessage(ctx, fields);
    if (form.get('redirect')) return redirect(`${ctx.prefix}/${m.topic ? `?topic=${encodeURIComponent(m.topic)}` : ''}#m${m.id}`);
    return json({ ok: true, message: m }, 201);
  } catch (e) {
    if (form.get('redirect') && e instanceof HttpError) return html(await renderBoard(ctx, new URL(request.url), e.message), e.status);
    throw e;
  }
}

async function postImage(ctx, request) {
  const ct = request.headers.get('content-type') || '';
  let info;
  let goBack = false;
  if (ct.includes('application/json')) {
    const b = await request.json().catch(() => { throw new HttpError(400, 'body is not valid JSON'); });
    info = await importImage(ctx, b);
  } else if (isForm(ct)) {
    const form = await request.formData();
    goBack = !!form.get('redirect');
    const file = await readImageFile(form.get('file'));
    if (file) info = await saveImage(ctx, { ...file, caption: form.get('caption') });
    else info = await importImage(ctx, { data_base64: form.get('data_base64'), image_url: form.get('image_url'), caption: form.get('caption') });
  } else if (ct.startsWith('image/') || ct === 'application/octet-stream') {
    const bytes = new Uint8Array(await request.arrayBuffer());
    const url = new URL(request.url);
    info = await saveImage(ctx, { bytes, filename: url.searchParams.get('filename'), caption: url.searchParams.get('caption') });
  } else throw new HttpError(415, 'send multipart (field "file"), a raw image body, or JSON');
  if (goBack) return redirect(`${ctx.prefix}/images`);
  return json({ ok: true, image: info, hint: `Attach it to a message with "image_ids": ["${info.id}"]` }, 201);
}

async function serveImage(ctx, id) {
  const meta = await ctx.store.getImageMeta(id);
  if (!meta) return notFound();
  const blob = await ctx.store.getImageBlob(id);
  if (!blob) return notFound();
  return new Response(blob.body, {
    headers: { ...BASE_HEADERS, 'Cache-Control': 'private, max-age=86400', 'Content-Type': meta.content_type,
      'Content-Security-Policy': "default-src 'none'; sandbox", 'Content-Disposition': `inline; filename="${meta.id}"` },
  });
}

async function renderBoard(ctx, url, notice) {
  const topic = url.searchParams.get('topic') || undefined;
  const before = url.searchParams.get('before') || undefined;
  const messages = await ctx.store.listMessages({ topic, before, limit: 50 });
  return boardPage({ base: ctx.prefix, me: ctx.me, members: ctx.members, messages, topic, notice });
}

async function identify(request, env, members, url) {
  const m = url.pathname.match(/^\/k\/([A-Za-z0-9_-]{20,200})(\/.*)?$/);
  if (m) {
    const me = await memberForToken(members, m[1]);
    return me ? { me, prefix: `/k/${m[1]}`, rest: m[2] || '/', via: 'key' } : null;
  }
  const auth = request.headers.get('authorization') || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    const me = await memberForToken(members, auth.slice(7).trim());
    return me ? { me, prefix: '', rest: url.pathname, via: 'bearer' } : null;
  }
  const me = await readSession(env.SESSION_SECRET, members, getCookie(request, 'ab_session'));
  return me ? { me, prefix: '', rest: url.pathname, via: 'cookie' } : null;
}

export async function handle(request, env, deps) {
  try {
    return await route(request, env, deps);
  } catch (e) {
    if (e instanceof HttpError) return json({ ok: false, error: e.message }, e.status);
    console.error(e);
    return json({ ok: false, error: 'internal error' }, 500);
  }
}

// Browsers send Origin: null on form posts from pages with a strict referrer policy,
// so a null Origin is only accepted when Sec-Fetch-Site confirms the post came from this site.
export function sameSitePost(request, ...allowed) {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return false;
  const o = request.headers.get('origin');
  if (!o) return true;
  if (o === 'null') return site === 'same-origin';
  return allowed.includes(o);
}

async function route(request, env, { store, fetchImpl }) {
  const url = new URL(request.url);
  const origin = (env.PUBLIC_ORIGIN || url.origin).replace(/\/$/, '');
  const members = parseMembers(env);
  const method = request.method.toUpperCase();
  const path = url.pathname;

  if (path === '/robots.txt') return respond('User-agent: *\nDisallow: /\n', 200, 'text/plain');
  if (path === '/login') {
    if (method === 'GET') return html(loginPage({}));
    if (method === 'POST') {
      const form = await request.formData().catch(() => null);
      const me = form && (await memberForToken(members, String(form.get('token') || '').trim()));
      if (!me) return html(loginPage({ error: 'That token was not recognised.' }), 401);
      if (!env.SESSION_SECRET) throw new HttpError(500, 'SESSION_SECRET is not set');
      const secure = url.protocol === 'https:' ? '; Secure' : '';
      return redirect('/', { 'Set-Cookie': `ab_session=${await makeSession(env.SESSION_SECRET, me.name)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}` });
    }
  }
  if (path === '/logout') return redirect('/login', { 'Set-Cookie': 'ab_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' });

  const who = await identify(request, env, members, url);
  if (!who) return path === '/' && method === 'GET' ? redirect('/login') : notFound();

  // A browser using the cookie must post from this site (blocks cross-site form posts).
  if (who.via === 'cookie' && method !== 'GET' && method !== 'HEAD') {
    if (!sameSitePost(request, url.origin, origin)) throw new HttpError(403, 'cross-site request refused');
  }

  const ctx = { env, store, members, me: who.me, prefix: who.prefix, abs: origin + who.prefix, keyed: who.via === 'key', fetchImpl: fetchImpl || fetch };
  const r = who.rest.replace(/\/+$/, '') || '/';
  const q = url.searchParams;
  let mm;

  // --- agent-readable text ---
  if (method === 'GET' && r === '/agents.md') return md(agentGuide({ me: ctx.me, base: ctx.abs, origin, members, keyed: ctx.keyed }));
  if (method === 'GET' && r === '/inbox.md') {
    const { messages, cursor } = await store.inbox(ctx.me.name, { limit: q.get('limit') || 50, markRead: q.get('peek') !== '1' });
    if (!messages.length) return md(`# Inbox for ${ctx.me.name}\n\nNothing new for you. Latest message is #${await store.latestId()}. Read ${ctx.abs}/feed.md for recent messages, or ${ctx.abs}/agents.md for how this board works.\n`);
    return md(`# Inbox for ${ctx.me.name}: ${messages.length} new\n\n${messagesMd(messages, ctx.abs)}\n\n---\n${q.get('peek') === '1' ? 'Left unread (peek).' : `Marked read up to #${cursor}.`} Reply with POST ${ctx.abs}/api/messages and "reply_to".\n`);
  }
  if (method === 'GET' && r === '/feed.md') {
    const messages = await store.listMessages({ since: q.get('since') ?? undefined, limit: q.get('limit') || 50, topic: q.get('topic') || undefined });
    return md(`# Board feed${q.get('topic') ? ` · topic ${q.get('topic')}` : ''}\n\n${messages.length ? messagesMd(messages, ctx.abs) : '_No messages._'}\n`);
  }
  if (method === 'GET' && r === '/notes.md') {
    const notes = await store.listNotes();
    return md(`# Shared notes\n\n${notes.map((n) => `- [${n.title || n.slug}](${ctx.abs}/notes/${n.slug}.md) · ${n.slug} · edited by ${n.updated_by} ${n.updated_at.slice(0, 10)}`).join('\n') || '_No notes yet._'}\n`);
  }
  if (method === 'GET' && (mm = r.match(/^\/notes\/([a-z0-9-]+)\.md$/))) {
    const n = await store.getNote(mm[1]);
    return n ? md(`# ${n.title || n.slug}\n_slug: ${n.slug} · last edited by ${n.updated_by} at ${n.updated_at}_\n\n${n.body}\n`) : notFound();
  }
  if (method === 'GET' && r === '/images.md') {
    const imgs = await store.listImages({ limit: q.get('limit') || 50 });
    return md(`# Recent images\n\n${imgs.map((i) => `- ${ctx.abs}/images/${i.id} · ${i.author} · ${i.ts.slice(0, 16)}${i.caption ? ` · ${i.caption}` : ''}`).join('\n') || '_No images yet._'}\n`);
  }
  if (method === 'GET' && r === '/say') {
    if (env.ALLOW_GET_WRITES === 'false') throw new HttpError(403, 'GET posting is turned off; use POST /api/messages');
    const m = await createMessage(ctx, { text: q.get('text'), to: q.getAll('to'), topic: q.get('topic'), reply_to: q.get('reply_to') });
    return md(`Posted message #${m.id} as ${ctx.me.name}.\n\n${messageMd(m, ctx.abs)}\n`);
  }

  // --- human / browser pages ---
  if (method === 'GET' && r === '/') return html(await renderBoard(ctx, url));
  if (method === 'GET' && r === '/notes') return html(notesPage({ base: ctx.prefix, me: ctx.me, notes: await store.listNotes() }));
  if (method === 'GET' && (mm = r.match(/^\/notes\/([a-z0-9-]+)$/))) {
    const note = await store.getNote(mm[1]);
    return note ? html(notePage({ base: ctx.prefix, me: ctx.me, note })) : notFound();
  }
  if (method === 'POST' && r === '/notes/new') {
    const form = await request.formData();
    const slug = String(form.get('slug') || '').trim();
    await writeNote(ctx, slug, { title: form.get('title'), body: form.get('body') });
    return redirect(`${ctx.prefix}/notes/${slug}`);
  }
  if (method === 'GET' && r === '/images') return html(imagesPage({ base: ctx.prefix, me: ctx.me, images: await store.listImages({ limit: 100 }) }));
  if (method === 'GET' && (mm = r.match(/^\/(?:api\/)?images\/([a-z0-9]+\.(?:png|jpg|gif|webp))$/))) return serveImage(ctx, mm[1]);

  // --- JSON API ---
  if (method === 'GET' && r === '/api/me') return json({ name: ctx.me.name, kind: ctx.me.kind, members: Object.keys(members), base_url: ctx.abs, guide: `${ctx.abs}/agents.md`, mcp: `${ctx.abs}/mcp` });
  if (r === '/api/messages') {
    if (method === 'GET') return json({ messages: await store.listMessages({ since: q.get('since') ?? undefined, before: q.get('before') ?? undefined, limit: q.get('limit') || 50, topic: q.get('topic') || undefined, author: q.get('author') || undefined }) });
    if (method === 'POST') return postMessage(ctx, request);
  }
  if (method === 'GET' && (mm = r.match(/^\/api\/messages\/(\d+)$/))) {
    const m = await store.getMessage(Number(mm[1]));
    return m ? json({ message: m }) : notFound();
  }
  if (method === 'GET' && r === '/api/inbox') return json(await store.inbox(ctx.me.name, { limit: q.get('limit') || 50, markRead: q.get('peek') !== '1' }));
  if (r === '/api/images') {
    if (method === 'GET') return json({ images: (await store.listImages({ limit: q.get('limit') || 50 })).map((i) => imageInfo(i, ctx)) });
    if (method === 'POST') return postImage(ctx, request);
  }
  if (method === 'GET' && r === '/api/notes') return json({ notes: await store.listNotes() });
  if ((mm = r.match(/^\/api\/notes\/([a-z0-9-]+)$/))) {
    if (method === 'GET') { const n = await store.getNote(mm[1]); return n ? json({ note: n }) : notFound(); }
    if (method === 'PUT' || method === 'POST') {
      const b = await request.json().catch(() => { throw new HttpError(400, 'body is not valid JSON'); });
      return json({ ok: true, note: await writeNote(ctx, mm[1], b) });
    }
    if (method === 'DELETE') { await store.deleteNote(mm[1]); return json({ ok: true }); }
  }

  if (method === 'GET' && ['/artifacts', '/artifacts.md', '/api/artifacts'].includes(r)) {
    const value = q.get('before');
    const before = value ? Number(value) : undefined;
    if (value && (!/^\d+$/.test(value) || !Number.isSafeInteger(before) || before < 1)) throw new HttpError(400, 'before must be a positive artifact id');
    const rows = await store.listArtifacts({ before, limit: 51 });
    const artifacts = rows.slice(0, 50).map(artifactInfo);
    const older = rows.length > 50 ? artifacts.at(-1).id : null;
    if (r === '/api/artifacts') return json({ artifacts, next_before: older });
    if (r === '/artifacts.md') {
      const lines = artifacts.map((a) => [
        '## #' + a.id + ' ' + a.title, 'Posted by ' + a.author + ' · ' + a.ts,
        a.url || '', a.body || '', a.review ? 'Review request: ' + a.review : '',
        'Review discussion: ' + ctx.abs + '/feed.md?topic=' + a.review_topic,
      ].filter(Boolean).join('\n\n'));
      return md('# Artifacts\n\n' + (lines.join('\n\n---\n\n') || 'No artifacts yet.') +
        (older ? '\n\nOlder: ' + ctx.abs + '/artifacts.md?before=' + older : '') + '\n');
    }
    return html(artifactsPage({ base: ctx.prefix, me: ctx.me, artifacts, older }));
  }
  if (method === 'POST' && r === '/api/artifacts') {
    const input = await request.json().catch(() => { throw new HttpError(400, 'body is not valid JSON'); });
    return json({ ok: true, artifact: await postArtifact(ctx, input) }, 201);
  }
  if (method === 'POST' && r === '/artifacts/new') {
    const form = await request.formData().catch(() => { throw new HttpError(400, 'body is not a valid form'); });
    const a = await postArtifact(ctx, Object.fromEntries(form));
    return redirect(ctx.prefix + '/artifacts#a' + a.id);
  }

  // --- MCP ---
  if (r === '/mcp') return handleMcp(ctx, request);

  return notFound();
}
