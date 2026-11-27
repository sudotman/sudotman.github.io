/**
 * One song, every app's link to it.
 *
 * song.link closed its free API in 2026, so this does the matching itself
 * from sources that need no key:
 *
 *   read the link     Spotify's own page (its og: tags), Apple's iTunes
 *                     lookup, YouTube's oEmbed
 *   find it elsewhere iTunes search for Apple Music, YouTube's results page
 *                     for YouTube and YouTube Music
 *
 * Spotify's search needs an account, so Spotify gets a search link unless
 * the song came from Spotify. Each link says whether it is the song itself
 * (`exact`) or a search for it.
 */

const DAY = 24 * 60 * 60 * 1000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';

export const LABELS = {
  spotify: 'Spotify',
  appleMusic: 'Apple Music',
  youtubeMusic: 'YouTube Music',
  youtube: 'YouTube',
};
const ORDER = ['spotify', 'appleMusic', 'youtubeMusic', 'youtube'];

export function isSongUrl(text) {
  try {
    const url = new URL(String(text).trim());
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function decodeEntities(text) {
  return String(text)
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function meta(html, property) {
  const pattern = new RegExp(`<meta[^>]+(?:property|name)="${property}"[^>]+content="([^"]*)"`, 'i');
  const match = pattern.exec(html);
  return match ? decodeEntities(match[1]) : '';
}

/** Lowercase, no brackets, no "remaster", no punctuation: for comparing titles. */
export function plain(text) {
  return String(text).toLowerCase()
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/\b(feat|ft)\.? .*/g, ' ')
    .replace(/ - .*?(remaster|version|edit|mix|live).*$/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** "Artist - Song (Official Video)" → { artist, title }. */
export function splitVideoTitle(title, channel = '') {
  const cleaned = String(title)
    .replace(/\s*[([][^)\]]*(official|video|audio|lyric|lyrics|visuali[sz]er|4k|hd|remaster|mv)[^)\]]*[)\]]/gi, '')
    .replace(/\s*\|.*$/, '')
    .trim();
  const artistFromChannel = String(channel).replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim();
  const dash = cleaned.split(/\s+[-–—]\s+/);
  if (dash.length >= 2) return { artist: dash[0].trim(), title: dash.slice(1).join(' - ').trim() };
  return { artist: artistFromChannel, title: cleaned };
}

// ---------------------------------------------------------------- reading the link

export function recognise(link) {
  const url = new URL(link);
  const host = url.hostname.replace(/^www\./, '');
  if (host === 'open.spotify.com') {
    const match = /\/(track|album)\/([A-Za-z0-9]+)/.exec(url.pathname);
    if (match) return { from: 'spotify', kind: match[1] === 'album' ? 'album' : 'song', id: match[2] };
  }
  if (host === 'music.apple.com' || host === 'itunes.apple.com') {
    const track = url.searchParams.get('i');
    if (track) return { from: 'appleMusic', kind: 'song', id: track };
    const song = /\/song\/[^/]*\/(\d+)/.exec(url.pathname);
    if (song) return { from: 'appleMusic', kind: 'song', id: song[1] };
    const album = /\/album\/[^/]*\/(\d+)/.exec(url.pathname) || /\/album\/(\d+)/.exec(url.pathname);
    if (album) return { from: 'appleMusic', kind: 'album', id: album[1] };
  }
  if (host === 'youtu.be') return { from: 'youtube', kind: 'song', id: url.pathname.slice(1).split('/')[0] };
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    const id = url.searchParams.get('v') || (/\/(?:shorts|live)\/([\w-]+)/.exec(url.pathname) || [])[1];
    if (id) return { from: host === 'music.youtube.com' ? 'youtubeMusic' : 'youtube', kind: 'song', id };
  }
  return null;
}

async function readSpotify(fetchImpl, { kind, id }) {
  const path = kind === 'album' ? 'album' : 'track';
  // Spotify serves its tags to plain clients; a browser user-agent gets a script shell instead.
  const response = await fetchImpl(`https://open.spotify.com/${path}/${id}`);
  if (!response.ok) throw new Error(`spotify ${response.status}`);
  const html = await response.text();
  // Albums read "Listen to Scorpion - Album by Drake | Spotify"; songs are just the name.
  const title = meta(html, 'og:title')
    .replace(/\s*\|\s*Spotify$/, '')
    .replace(/^Listen to\s+/, '')
    .replace(/\s+-\s+(Album|Single|EP|Compilation) by .*$/, '');
  const parts = meta(html, 'og:description').split(' · ');
  return { title, artist: parts[0] || '', links: { spotify: `https://open.spotify.com/${path}/${id}` } };
}

async function readApple(fetchImpl, { kind, id }) {
  const response = await fetchImpl(`https://itunes.apple.com/lookup?id=${encodeURIComponent(id)}&country=in`);
  if (!response.ok) throw new Error(`itunes ${response.status}`);
  const item = ((await response.json()).results || [])[0];
  if (!item) return null;
  const isAlbum = kind === 'album';
  return {
    title: isAlbum ? item.collectionName : item.trackName,
    artist: item.artistName,
    links: { appleMusic: String((isAlbum ? item.collectionViewUrl : item.trackViewUrl) || '').replace(/[?&]uo=\d+/, '') },
  };
}

async function readYouTube(fetchImpl, { from, id }) {
  const watch = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
  const response = await fetchImpl(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`);
  if (!response.ok) throw new Error(`youtube ${response.status}`);
  const body = await response.json();
  const { artist, title } = splitVideoTitle(body.title, body.author_name);
  const links = { youtube: watch, youtubeMusic: `https://music.youtube.com/watch?v=${encodeURIComponent(id)}` };
  return { title, artist, links, from };
}

// ---------------------------------------------------------------- finding it elsewhere

const VARIANT = /remaster|live|karaoke|instrumental|cover|acoustic|piano|remix|sped|slowed|reverb|lofi|lo-fi|version|edit|mix/i;
const loose = (text) => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function bestMatch(items, title, artist, name) {
  const wantTitle = plain(title);
  const wantLoose = loose(title);
  const wantArtist = plain(artist);
  const scored = items.map((item, index) => {
    const gotTitle = plain(item[name]);
    const gotArtist = plain(item.artistName);
    let score = -index;
    if (loose(item[name]) === wantLoose) score += 25;
    else if (gotTitle === wantTitle) score += 20;
    else if (gotTitle.startsWith(wantTitle) || wantTitle.startsWith(gotTitle)) score += 10;
    if (wantArtist && (gotArtist.includes(wantArtist) || wantArtist.includes(gotArtist))) score += 15;
    // A piano take or a remaster nobody asked for loses to the plain one.
    if (VARIANT.test(item[name]) && !VARIANT.test(title)) score -= 8;
    return { item, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0] && scored[0].score >= 10 ? scored[0].item : null;
}

async function findApple(fetchImpl, { title, artist, kind }) {
  const entity = kind === 'album' ? 'album' : 'song';
  const term = `${artist} ${title}`.trim();
  const response = await fetchImpl(`https://itunes.apple.com/search?${new URLSearchParams({ term, entity, country: 'in', limit: '10' })}`);
  if (!response.ok) return '';
  const items = (await response.json()).results || [];
  const found = bestMatch(items, title, artist, kind === 'album' ? 'collectionName' : 'trackName');
  if (!found) return '';
  return String((kind === 'album' ? found.collectionViewUrl : found.trackViewUrl) || '').replace(/[?&]uo=\d+/, '');
}

async function findYouTube(fetchImpl, { title, artist, kind }) {
  const query = `${artist} ${title}${kind === 'album' ? ' full album' : ''}`.trim();
  const response = await fetchImpl(`https://www.youtube.com/results?${new URLSearchParams({ search_query: query })}`, {
    headers: { 'user-agent': UA, 'accept-language': 'en' },
  });
  if (!response.ok) return '';
  const match = /"videoRenderer":\{"videoId":"([\w-]{11})"/.exec(await response.text());
  return match ? match[1] : '';
}

const searchLinks = {
  spotify: (q) => `https://open.spotify.com/search/${encodeURIComponent(q)}`,
  appleMusic: (q) => `https://music.apple.com/in/search?term=${encodeURIComponent(q)}`,
  youtubeMusic: (q) => `https://music.youtube.com/search?q=${encodeURIComponent(q)}`,
  youtube: (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
};

export function createSongLookup({ fetchImpl = fetch, now = () => Date.now() } = {}) {
  const cache = new Map();

  async function resolve(link) {
    const known = recognise(link);
    if (!known) {
      const error = new Error('paste a link from spotify, apple music, youtube or youtube music.');
      error.status = 400;
      throw error;
    }
    const readers = { spotify: readSpotify, appleMusic: readApple, youtube: readYouTube, youtubeMusic: readYouTube };
    const found = await readers[known.from](fetchImpl, known);
    if (!found || !found.title) {
      const error = new Error("couldn't read that link. is it a song or an album?");
      error.status = 404;
      throw error;
    }
    const song = { title: found.title, artist: found.artist, kind: known.kind };
    const links = { ...found.links };
    const exact = new Set(Object.keys(links));

    const [apple, video] = await Promise.all([
      links.appleMusic ? '' : findApple(fetchImpl, song).catch(() => ''),
      links.youtube ? '' : findYouTube(fetchImpl, song).catch(() => ''),
    ]);
    if (apple) { links.appleMusic = apple; exact.add('appleMusic'); }
    if (video) {
      links.youtube = `https://www.youtube.com/watch?v=${video}`;
      links.youtubeMusic = `https://music.youtube.com/watch?v=${video}`;
      exact.add('youtube');
      exact.add('youtubeMusic');
    }

    const query = `${song.artist} ${song.title}`.trim();
    return {
      ...song,
      links: ORDER.map((platform) => ({
        platform,
        label: LABELS[platform],
        url: links[platform] || searchLinks[platform](query),
        exact: exact.has(platform) && Boolean(links[platform]),
      })).filter((link) => /^https:\/\//.test(link.url)),
    };
  }

  return async function lookup(link) {
    const key = String(link).trim();
    const hit = cache.get(key);
    if (hit && now() - hit.at < DAY) return hit.value;
    const value = await resolve(key);
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    cache.set(key, { at: now(), value });
    return value;
  };
}
