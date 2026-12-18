// Storage layer. `sql` is a tiny adapter over SQLite (D1 or node:sqlite):
//   sql.all(query, params) -> rows[]   sql.first(query, params) -> row|null   sql.run(query, params) -> {lastId}
// `blobs` is an adapter over R2 or a folder:
//   blobs.put(key, bytes, contentType)   blobs.get(key) -> {body: ReadableStream|Uint8Array, contentType}|null

const nowIso = () => new Date().toISOString();

function rowToMessage(r) {
  return {
    id: r.id,
    ts: r.ts,
    author: r.author,
    to: r.recipients === 'all' ? ['all'] : r.recipients.split(','),
    topic: r.topic || null,
    reply_to: r.reply_to || null,
    text: r.body,
    images: JSON.parse(r.images || '[]'),
  };
}

export class Store {
  constructor(sql, blobs) {
    this.sql = sql;
    this.blobs = blobs;
  }

  async addMessage({ author, to, topic, reply_to, text, images }) {
    const recipients = !to || to.length === 0 || to.includes('all') ? 'all' : to.join(',');
    const { lastId } = await this.sql.run(
      'INSERT INTO messages (ts, author, recipients, topic, reply_to, body, images) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [nowIso(), author, recipients, topic || null, reply_to || null, text, JSON.stringify(images || [])],
    );
    return this.getMessage(lastId);
  }

  async getMessage(id) {
    const r = await this.sql.first('SELECT * FROM messages WHERE id = ?', [id]);
    return r ? rowToMessage(r) : null;
  }

  // Newest-last list. `since` = return ids > since (oldest first, for catching up).
  // Without `since`, returns the latest `limit` messages (still oldest first).
  async listMessages({ since, before, limit = 50, topic, author, forName } = {}) {
    limit = Math.max(1, Math.min(200, Number(limit) || 50));
    const where = [];
    const params = [];
    if (since != null) { where.push('id > ?'); params.push(Number(since)); }
    if (before != null) { where.push('id < ?'); params.push(Number(before)); }
    if (topic) { where.push('topic = ?'); params.push(topic); }
    if (author) { where.push('author = ?'); params.push(author); }
    if (forName) {
      where.push("(recipients = 'all' OR (',' || recipients || ',') LIKE ?)");
      params.push(`%,${forName},%`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    let rows;
    if (since != null) {
      rows = await this.sql.all(`SELECT * FROM messages ${w} ORDER BY id ASC LIMIT ?`, [...params, limit]);
    } else {
      rows = await this.sql.all(`SELECT * FROM messages ${w} ORDER BY id DESC LIMIT ?`, [...params, limit]);
      rows.reverse();
    }
    return rows.map(rowToMessage);
  }

  async latestId() {
    const r = await this.sql.first('SELECT MAX(id) AS m FROM messages', []);
    return (r && r.m) || 0;
  }

  async getCursor(name) {
    const r = await this.sql.first('SELECT last_id FROM cursors WHERE name = ?', [name]);
    return r ? r.last_id : 0;
  }

  async setCursor(name, lastId) {
    await this.sql.run(
      'INSERT INTO cursors (name, last_id) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)',
      [name, lastId],
    );
  }

  // Unread = newer than my cursor, not written by me, addressed to me or to all.
  async inbox(name, { limit = 50, markRead = true } = {}) {
    const since = await this.getCursor(name);
    const rows = await this.sql.all(
      `SELECT * FROM messages WHERE id > ? AND author != ?
         AND (recipients = 'all' OR (',' || recipients || ',') LIKE ?)
       ORDER BY id ASC LIMIT ?`,
      [since, name, `%,${name},%`, Math.max(1, Math.min(200, Number(limit) || 50))],
    );
    const messages = rows.map(rowToMessage);
    let cursor = since;
    if (markRead) {
      // Only acknowledge messages included in this response. New arrivals remain unread.
      cursor = messages.at(-1)?.id ?? since;
      if (cursor > since) await this.setCursor(name, cursor);
    }
    return { messages, previous_cursor: since, cursor };
  }

  async addImage({ id, author, contentType, bytes, filename, caption }) {
    await this.blobs.put(`images/${id}`, bytes, contentType);
    await this.sql.run(
      'INSERT INTO images (id, ts, author, content_type, size, filename, caption) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, nowIso(), author, contentType, bytes.byteLength, filename || null, caption || null],
    );
    return this.getImageMeta(id);
  }

  async getImageMeta(id) {
    return this.sql.first('SELECT * FROM images WHERE id = ?', [id]);
  }

  async listImages({ limit = 50 } = {}) {
    return this.sql.all('SELECT * FROM images ORDER BY ts DESC LIMIT ?', [Math.max(1, Math.min(200, Number(limit) || 50))]);
  }

  async getImageBlob(id) {
    return this.blobs.get(`images/${id}`);
  }

  async addArtifact({ author, title, url, body, review }) {
    const { lastId } = await this.sql.run(
      'INSERT INTO artifacts (ts, author, title, url, body, review) VALUES (?, ?, ?, ?, ?, ?)',
      [nowIso(), author, title, url || null, body || null, review || null],
    );
    return this.sql.first('SELECT * FROM artifacts WHERE id = ?', [lastId]);
  }

  async listArtifacts({ before, limit = 50 } = {}) {
    const n = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
    return before
      ? this.sql.all('SELECT * FROM artifacts WHERE id < ? ORDER BY id DESC LIMIT ?', [before, n])
      : this.sql.all('SELECT * FROM artifacts ORDER BY id DESC LIMIT ?', [n]);
  }

  async listNotes() {
    return this.sql.all('SELECT slug, title, updated_at, updated_by, length(body) AS chars FROM notes ORDER BY slug', []);
  }

  async getNote(slug) {
    return this.sql.first('SELECT * FROM notes WHERE slug = ?', [slug]);
  }

  async putNote(slug, { title, body, by }) {
    await this.sql.run(
      `INSERT INTO notes (slug, title, body, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET title = COALESCE(excluded.title, notes.title), body = excluded.body,
         updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      [slug, title || null, body, nowIso(), by],
    );
    return this.getNote(slug);
  }

  async deleteNote(slug) {
    await this.sql.run('DELETE FROM notes WHERE slug = ?', [slug]);
  }
}
