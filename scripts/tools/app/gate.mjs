/**
 * Who may use the tools that cost the PC something.
 *
 * Downloads and stickers run cobalt and ffmpeg on the media PC, so they sit
 * behind one shared password (TOOLS_PASSWORD). Typing it once sets a signed
 * cookie that lasts six months, so family enter it once per phone. The hub,
 * the pages and song lookups stay open; song lookups are rate limited instead.
 *
 * At home (a private address, not through the tunnel) no password is asked.
 * With no password configured, the heavy tools are home-only: fail closed.
 *
 * Changing TOOLS_PASSWORD signs everyone out, because each cookie is bound to
 * a fingerprint of the password it was earned with.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const COOKIE = 'tools_key';
export const MAX_AGE = 180 * 24 * 60 * 60;          // seconds

export function isPrivateAddress(address = '') {
  const ip = address.replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1'
    || /^10\./.test(ip)
    || /^192\.168\./.test(ip)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
    || /^f[cd][0-9a-f]{2}:/i.test(ip);
}

/** True when the request came through Cloudflare rather than from the house. */
export function viaTunnel(request) {
  return Boolean(request.headers['cf-connecting-ip'] || request.headers['cf-ray']);
}

/** The visitor's address as Cloudflare saw it, or the socket's. */
export function clientAddress(request) {
  return String(request.headers['cf-connecting-ip'] || request.socket.remoteAddress || '');
}

function readCookie(request, name) {
  for (const part of String(request.headers.cookie || '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return '';
}

const sha = (text) => createHash('sha256').update(String(text)).digest();

/** A fixed-window counter per key, for slowing down guesses and lookups. */
export function createLimiter({ max, windowMs, now = () => Date.now() }) {
  const hits = new Map();
  return function take(key) {
    const time = now();
    const entry = hits.get(key);
    if (!entry || time - entry.start >= windowMs) {
      if (hits.size > 5000) hits.clear();
      hits.set(key, { start: time, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= max;
  };
}

export function createGate({ password = '', secret = '', now = () => Date.now() } = {}) {
  const key = secret || randomBytes(32).toString('hex');
  const fingerprint = password ? sha(`tools:${password}`).toString('hex').slice(0, 16) : '';
  const guesses = createLimiter({ max: 8, windowMs: 15 * 60 * 1000, now });
  const allGuesses = createLimiter({ max: 60, windowMs: 60 * 60 * 1000, now });

  const signature = (expiry) => createHmac('sha256', key).update(`${expiry}.${fingerprint}`).digest('base64url');

  function issue() {
    const expiry = Math.floor(now() / 1000) + MAX_AGE;
    return `${expiry}.${signature(expiry)}`;
  }

  function valid(token) {
    if (!password) return false;
    const [expiry, given] = String(token || '').split('.');
    if (!/^\d+$/.test(expiry || '') || !given) return false;
    if (Number(expiry) < now() / 1000) return false;
    const expected = Buffer.from(signature(expiry));
    const actual = Buffer.from(given);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  function atHome(request) {
    return !viaTunnel(request) && isPrivateAddress(request.socket.remoteAddress);
  }

  /** May this request use the heavy tools? */
  function unlocked(request) {
    return atHome(request) || valid(readCookie(request, COOKIE));
  }

  /**
   * Checks a typed password. Resolves to { ok, cookie } or { ok: false, status, message }.
   * Wrong guesses are limited per address and across everyone.
   */
  function unlock(request, typed) {
    if (!password) return { ok: false, status: 503, message: "there's no password set yet. ask satyam." };
    const who = clientAddress(request);
    if (!guesses(who) || !allGuesses('all')) {
      return { ok: false, status: 429, message: 'too many tries. wait a while and try again.' };
    }
    const right = timingSafeEqual(sha(String(typed || '')), sha(password));
    if (!right) return { ok: false, status: 401, message: "that's not it." };
    const secure = viaTunnel(request) || request.headers['x-forwarded-proto'] === 'https';
    const cookie = [
      `${COOKIE}=${issue()}`,
      'Path=/',
      `Max-Age=${MAX_AGE}`,
      'HttpOnly',
      'SameSite=Strict',
      secure ? 'Secure' : '',
    ].filter(Boolean).join('; ');
    return { ok: true, cookie };
  }

  return { unlocked, unlock, atHome, hasPassword: Boolean(password) };
}
