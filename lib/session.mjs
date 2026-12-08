// Hosted demo: every browser keeps its own demo state (organizer answers, shares, read marks, share requests)
// in one cookie. The server signs it, so editing the cookie can't grant access: a cookie with a bad signature
// is ignored and the browser gets a fresh demo. Nothing else is stored on the server.
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fresh } from './store.mjs';

const NAME = 'mm_demo';
const MAX_AGE = 14 * 24 * 3600; // two weeks: long enough for a review
const MAX_LEN = 3800; // browsers drop cookies over ~4 KB

// The signing key is derived from the API key, so there is no second secret to keep. Without an API key
// (model not connected) each server instance makes its own key, and the demo may reset between instances.
const KEY = crypto.createHash('sha256')
  .update(`meeting-memory demo state v1|${process.env.ANTHROPIC_API_KEY || crypto.randomBytes(32).toString('hex')}`)
  .digest();
const sign = (data) => crypto.createHmac('sha256', KEY).update(data).digest('base64url');

export function readState(req) {
  const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${NAME}=`))?.slice(NAME.length + 1);
  if (!raw) return fresh();
  const [data, sig] = raw.split('.');
  if (!data || !sig) return fresh();
  const want = Buffer.from(sign(data));
  const got = Buffer.from(sig);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return fresh();
  try {
    return { ...fresh(), ...JSON.parse(zlib.inflateRawSync(Buffer.from(data, 'base64url')).toString('utf8')) };
  } catch {
    return fresh();
  }
}

export function stateCookie(state, secure) {
  const s = structuredClone(state);
  // Keep it small: the latest notifications per person and the latest share requests.
  for (const k of Object.keys(s.notifications || {})) s.notifications[k] = s.notifications[k].slice(-20);
  s.pending = Object.fromEntries(Object.entries(s.pending || {}).sort((a, b) => b[1].at - a[1].at).slice(0, 5));
  let data = encode(s);
  // Still too big (dozens of shares): drop the oldest shares and their notifications until it fits.
  while (data.length > MAX_LEN && s.grants.length) {
    const g = s.grants.shift();
    s.notifications[g.to] = (s.notifications[g.to] || []).filter((n) => !(n.meetingId === g.meetingId && n.from === g.by));
    data = encode(s);
  }
  return `${NAME}=${data}.${sign(data)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE}${secure ? '; Secure' : ''}`;
}
const encode = (s) => zlib.deflateRawSync(Buffer.from(JSON.stringify(s))).toString('base64url');
