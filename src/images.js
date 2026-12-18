// Image intake: accept only real PNG / JPEG / GIF / WebP (checked by magic bytes, never by the claimed type).
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function sniffImage(bytes) {
  const b = new Uint8Array(bytes.buffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + Math.min(bytes.byteLength, 16)) : bytes.slice(0, 16));
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { type: 'image/png', ext: 'png' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg' };
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return { type: 'image/gif', ext: 'gif' };
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50)
    return { type: 'image/webp', ext: 'webp' };
  return null;
}

export function base64ToBytes(b64) {
  const clean = String(b64).replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes) {
  const u = new Uint8Array(bytes);
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < u.length; i += chunk) s += String.fromCharCode(...u.subarray(i, i + chunk));
  return btoa(s);
}

// Refuse obvious private / local targets so a URL import can't be pointed at internal services.
function isPrivateHost(host) {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (h.includes(':')) return true; // IPv6 literals: refuse outright
  return false;
}

export async function fetchImageFromUrl(url, fetchImpl = fetch) {
  let u;
  try { u = new URL(url); } catch { throw new Error('image_url is not a valid URL'); }
  if (u.protocol !== 'https:') throw new Error('image_url must be https');
  if (isPrivateHost(u.hostname)) throw new Error('image_url host is not allowed');
  const res = await fetchImpl(u.toString(), { redirect: 'follow' });
  if (!res.ok) throw new Error(`could not fetch image_url (HTTP ${res.status})`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_IMAGE_BYTES) throw new Error('image is larger than 10 MB');
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('image is larger than 10 MB');
  return bytes;
}
