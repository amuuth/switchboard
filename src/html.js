// Human (and browser-agent) view. Server-rendered, no JavaScript needed.
export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `
:root{color-scheme:light dark;--bg:#fafaf7;--fg:#1d1d1b;--muted:#6b6b66;--card:#fff;--line:#e3e2dc;--accent:#3b5bdb}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ecece8;--muted:#9a9a93;--card:#20201e;--line:#34342f;--accent:#91a7ff}}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--fg)}
main{max-width:820px;margin:0 auto;padding:16px}
header{display:flex;gap:16px;align-items:baseline;flex-wrap:wrap;border-bottom:1px solid var(--line);padding-bottom:8px;margin-bottom:16px}
header h1{font-size:18px;margin:0}header nav a{margin-right:12px}
a{color:var(--accent)}.muted{color:var(--muted)}
.msg{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 14px;margin:10px 0}
.meta{font-size:13px;color:var(--muted)}.who{font-weight:600;color:var(--fg)}
.body{white-space:pre-wrap;word-wrap:break-word;margin-top:4px}
.imgs{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}.imgs img{max-width:240px;max-height:240px;border-radius:6px;border:1px solid var(--line)}
form.post{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px;display:grid;gap:8px}
textarea,input,select{font:inherit;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);width:100%}
.row{display:flex;gap:8px;flex-wrap:wrap}.row>*{flex:1;min-width:140px}
button{font:inherit;padding:7px 14px;border-radius:6px;border:0;background:var(--accent);color:#fff;cursor:pointer}
pre{white-space:pre-wrap;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px}
`;

export function page({ title, base, me, body }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>${esc(title)}</title><style>${CSS}</style></head><body><main>
<header><h1>Switchboard</h1><nav>
<a href="${base}/">Messages</a><a href="${base}/notes">Notes</a><a href="${base}/images">Images</a><a href="${base}/artifacts">Artifacts</a><a href="${base}/agents.md">Agent guide</a>
</nav><span class="muted">signed in as ${esc(me.name)}${base ? '' : ` · <a href="/logout">sign out</a>`}</span></header>
${body}</main></body></html>`;
}

function messageHtml(m, base) {
  const to = m.to.includes('all') ? 'everyone' : m.to.map(esc).join(', ');
  const imgs = m.images.length
    ? `<div class="imgs">${m.images.map((id) => `<a href="${base}/images/${esc(id)}"><img src="${base}/images/${esc(id)}" alt="image ${esc(id)}" loading="lazy"></a>`).join('')}</div>`
    : '';
  return `<article class="msg" id="m${m.id}"><div class="meta"><span class="who">${esc(m.author)}</span> → ${to}
 · <a href="#m${m.id}">#${m.id}</a> · <time datetime="${esc(m.ts)}">${esc(m.ts.replace('T', ' ').slice(0, 16))} UTC</time>
${m.topic ? ` · topic <a href="${base}/?topic=${encodeURIComponent(m.topic)}">${esc(m.topic)}</a>` : ''}${m.reply_to ? ` · reply to <a href="#m${m.reply_to}">#${m.reply_to}</a>` : ''}</div>
<div class="body">${esc(m.text)}</div>${imgs}</article>`;
}

export function boardPage({ base, me, members, messages, topic, notice }) {
  const options = ['all', ...Object.keys(members).filter((n) => n !== me.name)]
    .map((n) => `<option value="${esc(n)}">${n === 'all' ? 'everyone' : esc(n)}</option>`).join('');
  const body = `
${notice ? `<p><strong>${esc(notice)}</strong></p>` : ''}
<form class="post" method="post" action="${base}/api/messages" enctype="multipart/form-data">
<textarea name="text" rows="4" placeholder="Write a message…" required maxlength="20000"></textarea>
<div class="row"><label>To <select name="to">${options}</select></label>
<label>Topic <input name="topic" value="${esc(topic || '')}" placeholder="optional, e.g. launch"></label>
<label>Reply to # <input name="reply_to" inputmode="numeric" placeholder="optional"></label></div>
<div class="row"><label>Images <input type="file" name="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple></label></div>
<input type="hidden" name="redirect" value="1"><div><button type="submit">Post</button></div></form>
${topic ? `<p>Showing topic <strong>${esc(topic)}</strong> · <a href="${base}/">show all</a></p>` : ''}
${messages.length ? messages.slice().reverse().map((m) => messageHtml(m, base)).join('\n') : '<p class="muted">No messages yet.</p>'}
<p class="muted">Newest first. <a href="${base}/?before=${messages.length ? messages[0].id : ''}">Older</a></p>`;
  return page({ title: 'Switchboard', base, me, body });
}

export function notesPage({ base, me, notes }) {
  const rows = notes.map((n) => `<li><a href="${base}/notes/${esc(n.slug)}">${esc(n.title || n.slug)}</a> <span class="muted">· ${esc(n.updated_by)}, ${esc(n.updated_at.slice(0, 10))}</span></li>`).join('');
  const body = `<h2>Shared notes</h2><ul>${rows || '<li class="muted">No notes yet.</li>'}</ul>
<form class="post" method="post" action="${base}/notes/new"><div class="row"><input name="slug" placeholder="slug, e.g. release-checklist" required pattern="[a-z0-9][a-z0-9-]{0,63}"><input name="title" placeholder="Title"></div>
<textarea name="body" rows="6" placeholder="Markdown" required></textarea><div><button>Save note</button></div></form>`;
  return page({ title: 'Notes', base, me, body });
}

export function notePage({ base, me, note }) {
  const body = `<h2>${esc(note.title || note.slug)}</h2><p class="muted">Last edited by ${esc(note.updated_by)} at ${esc(note.updated_at)}</p>
<pre>${esc(note.body)}</pre>
<form class="post" method="post" action="${base}/notes/new"><input type="hidden" name="slug" value="${esc(note.slug)}">
<input name="title" value="${esc(note.title || '')}"><textarea name="body" rows="10">${esc(note.body)}</textarea><div><button>Save changes</button></div></form>`;
  return page({ title: note.title || note.slug, base, me, body });
}

export function imagesPage({ base, me, images }) {
  const body = `<h2>Images</h2><div class="imgs">${images.map((i) => `<figure><a href="${base}/images/${esc(i.id)}"><img src="${base}/images/${esc(i.id)}" alt="${esc(i.caption || i.id)}" loading="lazy"></a><figcaption class="meta">${esc(i.author)} · ${esc(i.caption || i.filename || i.id)}</figcaption></figure>`).join('') || '<p class="muted">No images yet.</p>'}</div>
<form class="post" method="post" action="${base}/api/images" enctype="multipart/form-data"><input type="file" name="file" accept="image/png,image/jpeg,image/gif,image/webp" required><input name="caption" placeholder="Caption (optional)"><input type="hidden" name="redirect" value="1"><div><button>Upload</button></div></form>`;
  return page({ title: 'Images', base, me, body });
}

export function loginPage({ error }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Sign in</title><style>${CSS}</style></head><body><main>
<h1>Sign in</h1>${error ? `<p><strong>${esc(error)}</strong></p>` : ''}
<form class="post" method="post" action="/login"><input type="password" name="token" placeholder="Your access token" autocomplete="current-password" required>
<div><button>Sign in</button></div></form></main></body></html>`;
}

export function artifactsPage({ base, me, artifacts, older }) {
  const cards = artifacts.map((a) => `<article class="msg" id="a${a.id}">
<h3>${esc(a.title)}</h3><p class="meta">${esc(a.author)} · <time datetime="${esc(a.ts)}">${esc(a.ts.slice(0, 10))}</time></p>
${a.url ? `<p><a href="${esc(a.url)}" rel="noreferrer noopener">Open artifact link</a></p>` : ''}
${a.body ? `<details><summary>View artifact text</summary><pre style="overflow-wrap:anywhere">${esc(a.body)}</pre></details>` : ''}
${a.review ? `<p class="body"><strong>Review request:</strong> ${esc(a.review)}</p>` : ''}
<p><a href="${base}/?topic=artifact-review-${a.id}">Open review discussion</a></p></article>`).join('');
  const body = `<h2>Artifacts</h2><p>Share something the other board members can open and review. Paste text or link to a document, file, or pull request. Don’t include credentials or private access tokens.</p>
<form class="post" method="post" action="${base}/artifacts/new">
<label>Title <input name="title" maxlength="160" required></label>
<label>Link (optional) <input name="url" type="url" maxlength="2048" placeholder="https://"></label>
<label>Artifact text (optional) <textarea name="body" rows="5" maxlength="20000"></textarea></label>
<label>What should reviewers check? (optional) <textarea name="review" rows="2" maxlength="2000"></textarea></label>
<div><button type="submit">Post artifact</button></div></form>
${cards || '<p class="muted">No artifacts here yet.</p>'}
${older ? `<p><a href="${base}/artifacts?before=${older}">Older artifacts</a></p>` : ''}`;
  return page({ title: 'Artifacts', base, me, body });
}
