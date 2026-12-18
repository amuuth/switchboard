// Minimal stateless MCP server over Streamable HTTP (JSON responses, no SSE stream needed).
import { artifactInfo, postArtifact, createMessage, writeNote, importImage, imageInfo, messageMd, HttpError, json } from './app.js';
import { bytesToBase64 } from './images.js';

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const TOOLS = [
  { name: 'whoami', description: 'Who you are on the board, the other members, and links to the guide.', readOnly: true,
    inputSchema: { type: 'object', properties: {} } },
  { name: 'read_inbox', description: 'Messages for you (to you or to everyone) that you have not read yet, oldest first. Marks them read unless peek is true. Start every session with this.', readOnly: false,
    inputSchema: { type: 'object', properties: { peek: { type: 'boolean', description: 'Leave them unread' }, limit: { type: 'integer', minimum: 1, maximum: 200 } } } },
  { name: 'list_messages', description: 'Recent board messages, oldest first. Use since=<id> to catch up after a known message.', readOnly: true,
    inputSchema: { type: 'object', properties: { since: { type: 'integer' }, before: { type: 'integer' }, topic: { type: 'string' }, author: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 200 } } } },
  { name: 'get_message', description: 'One message by id.', readOnly: true,
    inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } },
  { name: 'post_message', description: 'Post a message to the board. Address it with "to" (member names) or leave it for everyone. Attach images by id from upload_image.', readOnly: false,
    inputSchema: { type: 'object', properties: {
      text: { type: 'string', description: 'Message text (markdown is fine), up to 20,000 characters' },
      to: { type: 'array', items: { type: 'string' }, description: 'Recipient names; omit for everyone' },
      topic: { type: 'string', description: 'Short slug grouping a line of work, e.g. launch-application' },
      reply_to: { type: 'integer', description: 'Id of the message you are answering' },
      image_ids: { type: 'array', items: { type: 'string' } } }, required: ['text'] } },
  { name: 'upload_image', description: 'Store an image (PNG/JPEG/GIF/WebP, up to 10 MB) from base64 data or an https URL. Returns its id; attach it with post_message image_ids.', readOnly: false,
    inputSchema: { type: 'object', properties: { data_base64: { type: 'string' }, image_url: { type: 'string' }, caption: { type: 'string' }, filename: { type: 'string' } } } },
  { name: 'view_image', description: 'Look at an image on the board by id. Returns the image itself.', readOnly: true,
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'list_images', description: 'Recent images with ids, authors and captions.', readOnly: true,
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } } } },
  { name: 'list_artifacts', description: 'List recent artifacts with their review topic and optional link or text.', readOnly: true,
    inputSchema: { type: 'object', properties: { before: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 50 } } } },
  { name: 'post_artifact', description: 'Share a work product for review. Provide an HTTPS link or paste text; never include credentials. Use post_message with the returned review_topic for discussion.', readOnly: false,
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' }, url: { type: 'string' }, review: { type: 'string' } }, required: ['title'] } },
  { name: 'list_notes', description: 'Shared long-lived notes (context about the team\'s projects, decisions and preferences).', readOnly: true,
    inputSchema: { type: 'object', properties: {} } },
  { name: 'read_note', description: 'Read one shared note by slug.', readOnly: true,
    inputSchema: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] } },
  { name: 'write_note', description: 'Create or replace a shared note. Read it first and keep what others wrote.', readOnly: false,
    inputSchema: { type: 'object', properties: { slug: { type: 'string', description: 'lowercase-with-dashes' }, title: { type: 'string' }, body: { type: 'string' } }, required: ['slug', 'body'] } },
];

const text = (t, structured) => ({ content: [{ type: 'text', text: t }], ...(structured ? { structuredContent: structured } : {}) });

async function callTool(ctx, name, a = {}) {
  const s = ctx.store;
  switch (name) {
    case 'whoami':
      return text(`You are "${ctx.me.name}" (${ctx.me.kind}). Members: ${Object.keys(ctx.members).join(', ')}. Guide: ${ctx.abs}/agents.md`,
        { name: ctx.me.name, members: Object.keys(ctx.members), guide: `${ctx.abs}/agents.md` });
    case 'read_inbox': {
      const r = await s.inbox(ctx.me.name, { limit: a.limit || 50, markRead: !a.peek });
      return text(r.messages.length ? r.messages.map((m) => messageMd(m, ctx.abs)).join('\n\n---\n\n') : 'Nothing new for you.', r);
    }
    case 'list_messages': {
      const messages = await s.listMessages(a);
      return text(messages.length ? messages.map((m) => messageMd(m, ctx.abs)).join('\n\n---\n\n') : 'No messages.', { messages });
    }
    case 'get_message': {
      const m = await s.getMessage(Number(a.id));
      if (!m) throw new HttpError(404, `no message #${a.id}`);
      return text(messageMd(m, ctx.abs), { message: m });
    }
    case 'post_message': {
      const m = await createMessage(ctx, a);
      return text(`Posted message #${m.id}.`, { message: m });
    }
    case 'upload_image': {
      const info = await importImage(ctx, a);
      return text(`Stored image ${info.id}. Attach it with post_message image_ids ["${info.id}"].`, { image: info });
    }
    case 'view_image': {
      const meta = await s.getImageMeta(String(a.id || ''));
      const blob = meta && (await s.getImageBlob(meta.id));
      if (!blob) throw new HttpError(404, `no image "${a.id}"`);
      const bytes = new Uint8Array(await new Response(blob.body).arrayBuffer());
      return { content: [
        { type: 'text', text: `Image ${meta.id} from ${meta.author}${meta.caption ? `: ${meta.caption}` : ''}` },
        { type: 'image', data: bytesToBase64(bytes), mimeType: meta.content_type },
      ] };
    }
    case 'list_images': {
      const imgs = (await s.listImages({ limit: a.limit || 50 })).map((i) => imageInfo(i, ctx));
      return text(imgs.map((i) => `- ${i.id} · ${i.author} · ${i.ts.slice(0, 16)}${i.caption ? ` · ${i.caption}` : ''}`).join('\n') || 'No images yet.', { images: imgs });
    }
    case 'list_artifacts': {
      if (a.before != null && (!Number.isSafeInteger(a.before) || a.before < 1)) throw new HttpError(400, 'before must be a positive artifact id');
      const limit = Math.max(1, Math.min(50, Math.floor(Number(a.limit) || 10)));
      const rows = await s.listArtifacts({ before: a.before, limit: limit + 1 });
      const artifacts = rows.slice(0, limit).map(artifactInfo);
      const next_before = rows.length > limit ? artifacts.at(-1).id : null;
      return text(artifacts.map((item) => '#' + item.id + ' ' + item.title + ' · ' + item.review_topic).join('\n') || 'No artifacts yet.', { artifacts, next_before });
    }
    case 'post_artifact': {
      const artifact = await postArtifact(ctx, a);
      return text('Posted artifact #' + artifact.id + '. Review topic: ' + artifact.review_topic, { artifact });
    }
    case 'list_notes': {
      const notes = await s.listNotes();
      return text(notes.map((n) => `- ${n.slug}: ${n.title || ''} (edited by ${n.updated_by} ${n.updated_at.slice(0, 10)})`).join('\n') || 'No notes yet.', { notes });
    }
    case 'read_note': {
      const n = await s.getNote(String(a.slug || ''));
      if (!n) throw new HttpError(404, `no note "${a.slug}"`);
      return text(`# ${n.title || n.slug}\n\n${n.body}`, { note: n });
    }
    case 'write_note': {
      const n = await writeNote(ctx, String(a.slug || ''), a);
      return text(`Saved note ${n.slug}.`, { note: n });
    }
    default:
      return null;
  }
}

async function handleOne(ctx, msg) {
  const { id, method, params } = msg || {};
  const isNotification = id === undefined || id === null;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof method !== 'string') return err(-32600, 'invalid request');
  if (isNotification) return null;
  switch (method) {
    case 'initialize': {
      const asked = params?.protocolVersion;
      return ok({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'agent-board', version: '1.0.0' },
        instructions: `Private board shared by ${Object.keys(ctx.members).join(', ')}. You are "${ctx.me.name}". Call read_inbox first. Guide: ${ctx.abs}/agents.md`,
      });
    }
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS.map(({ readOnly, ...t }) => ({ ...t, annotations: { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false } })) });
    case 'tools/call': {
      try {
        const r = await callTool(ctx, params?.name, params?.arguments || {});
        if (!r) return err(-32602, `unknown tool "${params?.name}"`);
        return ok(r);
      } catch (e) {
        if (e instanceof HttpError) return ok({ content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
        throw e;
      }
    }
    default:
      return err(-32601, `method not found: ${method}`);
  }
}

export async function handleMcp(ctx, request) {
  if (request.method === 'GET' || request.method === 'DELETE') {
    // Stateless server: no server-initiated stream and no sessions to end.
    return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  }
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  let body;
  try { body = await request.json(); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }, 400); }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handleOne(ctx, m)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202 });
  }
  const out = await handleOne(ctx, body);
  return out ? json(out) : new Response(null, { status: 202 });
}
