/**
 * Is this a scam? on Cloudflare. It answers POST /api/scam on
 * tools.satyam.lol (a route laid over the tunnel; see wrangler.toml), so the
 * page asks its own origin, and scam sites are opened from Cloudflare rather
 * than from the house.
 *
 * All of the logic is core.mjs. This hands it fetch, the phishing list, an
 * optional Google Safe Browsing key and the per-address limit.
 */

import { createFeed, createScamCheck } from './core.mjs';

let feed;
const recent = new Map();

/** Ten checks a minute per address: the RATE binding when there is one, memory when not. */
async function underLimit(env, ip) {
  if (env.RATE?.limit) {
    const { success } = await env.RATE.limit({ key: ip || 'unknown' });
    return success;
  }
  const now = Date.now();
  const times = (recent.get(ip) || []).filter((t) => now - t < 60_000);
  times.push(now);
  recent.set(ip, times);
  if (recent.size > 5000) recent.clear();
  return times.length <= 10;
}

function safeBrowsing(key) {
  if (!key) return undefined;
  return async (urls) => {
    const response = await fetch(`https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client: { clientId: 'tools-satyam-lol', clientVersion: '1' },
        threatInfo: {
          threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'],
          platformTypes: ['ANY_PLATFORM'],
          threatEntryTypes: ['URL'],
          threatEntries: urls.slice(0, 20).map((url) => ({ url })),
        },
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return [];
    return (await response.json()).matches || [];
  };
}

export default {
  async fetch(request, env) {
    feed ||= createFeed({ fetch: (url, init) => fetch(url, init) });
    const scam = createScamCheck({
      fetch: (url, init) => fetch(url, init),
      feed,
      safeBrowsing: safeBrowsing(env.SAFE_BROWSING_KEY),
      limit: (ip) => underLimit(env, ip),
      origins: String(env.ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    });
    return scam.handle(request, { ip: request.headers.get('CF-Connecting-IP') || '' });
  },
};
