/**
 * Talking to the cobalt container.
 *
 * Cobalt is never exposed on its own: the page asks this app, this app asks
 * cobalt on the compose network, and the file links cobalt hands back are
 * rewritten to this app's own `/tunnel`, which streams them through. So
 * cobalt's API_URL can stay internal and the same links work on the LAN and
 * through Cloudflare.
 */

export const MODES = new Set(['auto', 'audio', 'mute']);
export const QUALITIES = new Set(['max', '4320', '2160', '1440', '1080', '720', '480', '360', '240', '144']);

const CHOICES = {
  youtubeVideoCodec: ['h264', 'av1', 'vp9'],
  youtubeVideoContainer: ['auto', 'mp4', 'webm', 'mkv'],
  audioFormat: ['mp3', 'best', 'ogg', 'opus', 'wav'],
  audioBitrate: ['320', '256', '128', '96', '64'],
  filenameStyle: ['pretty', 'classic', 'basic', 'nerdy'],
};
const SWITCHES = ['youtubeBetterAudio', 'allowH265', 'tiktokFullAudio', 'disableMetadata'];
const LANGUAGE = /^[0-9a-zA-Z-]{2,8}$/;

/**
 * What the download page asked for, as a cobalt request. Only cobalt's own
 * values get through; anything else falls back to the defaults the page shows.
 * cobalt rejects unknown keys, so nothing is passed that isn't listed here.
 */
export function fetchOptions(body = {}) {
  const options = {
    downloadMode: MODES.has(body.mode) ? body.mode : 'auto',
    videoQuality: QUALITIES.has(String(body.quality)) ? String(body.quality) : '1080',
    youtubeVideoCodec: 'h264',
    youtubeVideoContainer: 'auto',
    audioFormat: 'mp3',
    audioBitrate: '320',
    filenameStyle: 'pretty',
    convertGif: body.convertGif !== false,
  };
  for (const [key, allowed] of Object.entries(CHOICES)) {
    if (allowed.includes(String(body[key]))) options[key] = String(body[key]);
  }
  for (const key of SWITCHES) {
    if (body[key] === true) options[key] = true;
  }
  for (const key of ['youtubeDubLang', 'subtitleLang']) {
    const value = String(body[key] || '').trim();
    if (LANGUAGE.test(value)) options[key] = value;
  }
  return options;
}

/** What to tell a person for each of cobalt's error codes. */
const MESSAGES = [
  [/link\.(invalid|unsupported)|service\.unsupported/, "that link isn't one it can read. paste the link to the post itself."],
  [/content\.(video|post)\.(unavailable|private)|fetch\.empty/, "couldn't see anything at that link. it may be private, deleted, or age-restricted."],
  [/content\.too_long/, 'that one is too long to fetch.'],
  [/youtube\.(login|token|decipher|no_session)|youtube\.api_error/, 'youtube is refusing right now. try again later, or tell satyam.'],
  [/rate_exceeded/, 'too many at once. wait a minute and try again.'],
  [/fetch\.(fail|critical|rate)/, "the site didn't answer properly. try again in a bit."],
  [/content\.region/, "that isn't available from here."],
  [/no_matching_format|youtube\.codec/, "that video doesn't come in that codec or quality. set the youtube codec back to h264, or pick another quality."],
];

export function explainError(code = '') {
  for (const [pattern, message] of MESSAGES) if (pattern.test(code)) return message;
  return `something went wrong (${code || 'no reason given'}).`;
}

/** cobalt's absolute tunnel URL → this app's relative one, or '' if it isn't a tunnel. */
export function localTunnel(address) {
  try {
    const url = new URL(address);
    return url.pathname === '/tunnel' && url.search ? `/tunnel${url.search}` : '';
  } catch {
    return '';
  }
}

/** Cobalt's answer, with every file link pointed at this app. */
export function shapeResult(body) {
  if (!body || typeof body !== 'object') return { status: 'error', message: explainError() };
  if (body.status === 'tunnel' || body.status === 'redirect') {
    const href = localTunnel(body.url);
    if (!href) return { status: 'error', message: explainError('unexpected.redirect') };
    return { status: 'file', href, filename: String(body.filename || 'download') };
  }
  if (body.status === 'picker') {
    const items = (body.picker || [])
      .map((item, index) => ({ type: String(item.type || 'file'), href: localTunnel(item.url), index }))
      .filter((item) => item.href);
    const audio = body.audio ? localTunnel(body.audio) : '';
    return { status: 'picker', items, audio, audioFilename: String(body.audioFilename || '') };
  }
  if (body.status === 'error') {
    const code = String(body.error?.code || '');
    return { status: 'error', code, message: explainError(code) };
  }
  return { status: 'error', message: explainError(`unexpected.${body.status}`) };
}

export function isWebUrl(text) {
  if (typeof text !== 'string' || text.length > 2048) return false;
  try {
    const url = new URL(text.trim());
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

export function createCobalt({ base, fetchImpl = fetch }) {
  const root = base.replace(/\/$/, '');

  async function ask(body) {
    const response = await fetchImpl(`${root}/`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ alwaysProxy: true, filenameStyle: 'pretty', ...body }),
    });
    let json = null;
    try { json = await response.json(); } catch { /* fall through */ }
    return shapeResult(json);
  }

  /** Opens a tunnel stream on cobalt for a `/tunnel?…` path this app handed out. */
  function open(path, init = {}) {
    if (!path.startsWith('/tunnel?')) throw new Error('not a tunnel');
    return fetchImpl(`${root}${path}`, init);
  }

  return { ask, open };
}
