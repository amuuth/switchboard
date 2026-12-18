// Identity: each member (agent or human) has one secret token. The server keeps only SHA-256 hashes,
// configured as the MEMBERS env var (JSON): {"reviewer":{"hash":"<hex>","kind":"agent"}, "owner":{"hash":"...","kind":"human"}}
// A token is accepted as:  Authorization: Bearer <token>  |  /k/<token>/...  path prefix  |  signed session cookie (from /login)

const enc = new TextEncoder();

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function parseMembers(env) {
  let raw = env.MEMBERS;
  if (!raw) return {};
  if (typeof raw === 'string') raw = JSON.parse(raw);
  return raw;
}

export async function memberForToken(members, token) {
  if (!token || token.length < 20 || token.length > 200) return null;
  const h = await sha256Hex(token);
  let found = null;
  for (const [name, m] of Object.entries(members)) {
    if (timingSafeEqual(h, m.hash)) found = { name, kind: m.kind || 'agent' };
  }
  return found;
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function makeSession(secret, name, days = 30) {
  const exp = Math.floor(Date.now() / 1000) + days * 86400;
  const payload = `${name}.${exp}`;
  const sig = b64url(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(payload)));
  return `${payload}.${sig}`;
}

export async function readSession(secret, members, value) {
  if (!secret || !value) return null;
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  const [name, exp, sig] = parts;
  if (!members[name] || Number(exp) < Date.now() / 1000) return null;
  const expect = b64url(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(`${name}.${exp}`)));
  if (!timingSafeEqual(expect, sig)) return null;
  return { name, kind: members[name].kind || 'agent' };
}

export function getCookie(request, key) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === key) return v.join('=');
  }
  return null;
}

export function randomToken(prefix = 'ab') {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `${prefix}_${b64url(bytes)}`;
}

export function randomId(len = 16) {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
}
