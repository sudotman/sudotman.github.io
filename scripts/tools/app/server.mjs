#!/usr/bin/env node
/**
 * tools.satyam.lol: a few small tools for family, on the media PC.
 *
 *   /         the hub
 *   /dl       save a video or its sound (cobalt)
 *   /sticker  a clip as a WhatsApp sticker (cobalt + ffmpeg)
 *   /song     a song link for every app
 *   /scam     is this a scam? (answered by a Cloudflare Worker; see ../scam/)
 *   /pdf      a PDF kit: most of it in the browser, shrink/OCR/unlock here
 *
 * Plain node:http, no dependencies. Downloads and stickers use the PC's
 * compute, so they need the shared password; see gate.mjs.
 */

import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

import { clientAddress, createGate, createLimiter } from './gate.mjs';
import { createCobalt, isWebUrl, fetchOptions } from './cobalt.mjs';
import { createSongLookup, isSongUrl } from './song.mjs';
import { makeOutput, probe, toPreviewable, MAX_BYTES, OUTPUT_TYPES, OUTPUT_NAMES } from './sticker.mjs';
import { createPdfJobs, jobOptions, looksLikePdf, MAX_BYTES as PDF_MAX_BYTES } from './pdf.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(HERE, 'public');
const WORK = path.join(tmpdir(), 'tools-stickers');
const PDF_WORK = path.join(tmpdir(), 'tools-pdf');
// Is this a scam? runs on Cloudflare (scripts/tools/scam/), laid over /api/scam on the
// public hostname. At home the request reaches this server instead, which passes it on.
const SCAM_URL = isWebUrl(process.env.SCAM_URL || '') ? process.env.SCAM_URL : 'https://tools.satyam.lol/api/scam';

const PORT = Number(process.env.PORT || 3000);
const cobalt = createCobalt({ base: process.env.COBALT || 'http://cobalt:9000' });
const gate = createGate({ password: process.env.TOOLS_PASSWORD || '', secret: process.env.SESSION_SECRET || '' });
const songLookups = createLimiter({ max: 20, windowMs: 60 * 1000 });   // per address; keeps the PC off blocklists
const lookupSong = createSongLookup();
const FILMS_URL = isWebUrl(process.env.FILMS_URL || '') ? process.env.FILMS_URL : '';

const SOURCE_LIMIT = 60 * 1024 * 1024;   // a source clip, fetched or uploaded
const SOURCE_TTL = 30 * 60 * 1000;
const ID = /^[0-9a-f-]{36}$/;

const PAGES = { '/': 'index.html', '/dl': 'dl.html', '/sticker': 'sticker.html', '/song': 'song.html', '/scam': 'scam.html', '/pdf': 'pdf.html' };
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.pfb': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const SECURITY = {
  'content-security-policy': "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
};

// ---------------------------------------------------------------- helpers

function send(response, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  response.writeHead(status, {
    ...SECURITY,
    'content-type': typeof body === 'object' && !Buffer.isBuffer(body) ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  response.end(data);
}

function fail(response, status, message) {
  send(response, status, { status: 'error', message });
}

async function readBody(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('too large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request) {
  const raw = await readBody(request, 16 * 1024);
  try {
    return JSON.parse(raw.toString('utf8') || '{}');
  } catch {
    const error = new Error('bad json');
    error.status = 400;
    throw error;
  }
}

/** At most two ffmpeg jobs at a time; the PC is also serving films. */
function limiter(max) {
  let active = 0;
  const waiting = [];
  return async function run(task) {
    if (active >= max) await new Promise((resolve) => waiting.push(resolve));
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}
const encode = limiter(2);
const pdfJobs = createPdfJobs({ dir: PDF_WORK, queue: limiter(1) });
setInterval(() => pdfJobs.sweep(), 5 * 60 * 1000).unref();

// ---------------------------------------------------------------- sources

const sourcePath = (id) => path.join(WORK, `${id}.src`);

async function keepSource(stream, { reencode = false } = {}) {
  await mkdir(WORK, { recursive: true });
await mkdir(PDF_WORK, { recursive: true });
  const id = randomUUID();
  const file = sourcePath(id);
  const raw = reencode ? `${file}.upload` : file;
  let size = 0;
  try {
    await pipeline(stream, async function* (chunks) {
      for await (const chunk of chunks) {
        size += chunk.length;
        if (size > SOURCE_LIMIT) throw Object.assign(new Error('that clip is too big (60 MB at most).'), { status: 413 });
        yield chunk;
      }
    }, createWriteStream(raw));
  } catch (error) {
    await rm(raw, { force: true });
    if (error.status) throw error;
    throw Object.assign(new Error("couldn't get the whole clip. try again."), { status: 502 });
  }
  try {
    if (reencode) await encode(() => toPreviewable(raw, file));
    return { id, ...(await probe(file)) };
  } catch {
    await rm(file, { force: true });
    throw Object.assign(new Error("that file doesn't have a video in it."), { status: 422 });
  } finally {
    if (reencode) await rm(raw, { force: true });
  }
}

async function sweepSources() {
  try {
    for (const name of await readdir(WORK)) {
      const file = path.join(WORK, name);
      const { mtimeMs } = await stat(file);
      if (Date.now() - mtimeMs > SOURCE_TTL) await rm(file, { force: true });
    }
  } catch { /* nothing to sweep */ }
}
setInterval(sweepSources, 5 * 60 * 1000).unref();

// ---------------------------------------------------------------- routes

/** Routes that run cobalt or ffmpeg, and so need the password. */
function isHeavy(pathname) {
  return pathname === '/tunnel' || pathname === '/api/fetch' || pathname.startsWith('/api/sticker/') || pathname.startsWith('/api/pdf/');
}

async function api(request, response, url) {
  const route = `${request.method} ${url.pathname}`;

  if (route === 'GET /api/hub') {
    return send(response, 200, { films: FILMS_URL, unlocked: gate.unlocked(request) });
  }

  if (route === 'POST /api/unlock') {
    const body = await readJson(request);
    const result = gate.unlock(request, body.password);
    if (!result.ok) return fail(response, result.status, result.message);
    return send(response, 200, { status: 'unlocked' }, { 'set-cookie': result.cookie });
  }

  if (route === 'POST /api/fetch') {
    const body = await readJson(request);
    if (!isWebUrl(body.url)) return fail(response, 400, 'paste a link first.');
    const result = await cobalt.ask({ url: body.url.trim(), ...fetchOptions(body) });
    return send(response, result.status === 'error' ? 422 : 200, result);
  }

  if (route === 'POST /api/sticker/from-link') {
    const body = await readJson(request);
    if (!isWebUrl(body.url)) return fail(response, 400, 'paste a link first.');
    const result = await cobalt.ask({ url: body.url.trim(), downloadMode: 'auto', videoQuality: '720', convertGif: false });
    let href = '';
    if (result.status === 'file') href = result.href;
    if (result.status === 'picker') {
      const moving = result.items.filter((item) => item.type === 'gif' || item.type === 'video');
      const chosen = moving[Number(body.index) || 0] || moving[0];
      if (!chosen) return fail(response, 422, 'that post has no gif or video in it.');
      href = chosen.href;
    }
    if (!href) return send(response, 422, result);
    const upstream = await cobalt.open(href);
    if (!upstream.ok || !upstream.body) return fail(response, 502, "couldn't fetch the clip. try again in a bit.");
    const source = await keepSource(Readable.fromWeb(upstream.body));
    return send(response, 200, { status: 'source', ...source, preview: `/api/sticker/source/${source.id}` });
  }

  if (route === 'POST /api/sticker/upload') {
    const type = String(request.headers['content-type'] || '');
    if (!/^(video|image)\//.test(type)) return fail(response, 415, 'choose a video or gif.');
    const source = await keepSource(request, { reencode: true });
    return send(response, 200, { status: 'source', ...source, preview: `/api/sticker/source/${source.id}` });
  }

  if (request.method === 'GET' && url.pathname.startsWith('/api/sticker/source/')) {
    const id = url.pathname.split('/').pop();
    if (!ID.test(id)) return fail(response, 404, 'gone.');
    const file = sourcePath(id);
    const info = await stat(file).catch(() => null);
    if (!info) return fail(response, 404, 'that clip has expired. fetch it again.');
    return streamFile(request, response, file, info.size, 'video/mp4');
  }

  if (route === 'POST /api/sticker/make') {
    const body = await readJson(request);
    if (!ID.test(String(body.id || ''))) return fail(response, 400, 'fetch a clip first.');
    const file = sourcePath(body.id);
    if (!(await stat(file).catch(() => null))) return fail(response, 404, 'that clip has expired. fetch it again.');
    const work = path.join(WORK, randomUUID());
    const result = await encode(() => makeOutput(file, work, body));
    if (!result.ok) {
      return fail(response, 422, `even at its smallest it's ${Math.round(result.bytes / 1024)} KB, over WhatsApp's ${Math.round(MAX_BYTES / 1024)} KB. make it shorter, or make the clip instead.`);
    }
    const format = result.options.format;
    return send(response, 200, result.data, {
      'content-type': OUTPUT_TYPES[format],
      'x-sticker-format': format,
      'x-sticker-name': OUTPUT_NAMES[format],
      'x-sticker-bytes': String(result.bytes),
      'x-sticker-fps': String(result.fps),
      'x-sticker-seconds': String(Math.round((result.options.end - result.options.start) * 10) / 10),
    });
  }

  if (route === 'POST /api/scam') {
    // Only reached at home: through the tunnel, Cloudflare answers this path itself.
    if (request.headers['x-tools-hop']) return fail(response, 503, "the scam check isn't answering right now. try again in a bit.");
    const body = await readBody(request, 32 * 1024);
    const upstream = await fetch(SCAM_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tools-hop': '1' },
      body,
      signal: AbortSignal.timeout(60_000),
    }).catch(() => null);
    if (!upstream) return fail(response, 502, "couldn't reach the scam check. try again in a bit.");
    return send(response, upstream.status, Buffer.from(await upstream.arrayBuffer()), { 'content-type': 'application/json; charset=utf-8' });
  }

  if (route === 'POST /api/pdf/jobs') {
    const op = url.searchParams.get('op');
    const options = jobOptions(op, Object.fromEntries(url.searchParams));
    if (!options) return fail(response, 400, 'pick what to do with it.');
    if (Number(request.headers['content-length'] || 0) > PDF_MAX_BYTES) return fail(response, 413, 'that pdf is too big (95 MB at most).');
    await mkdir(PDF_WORK, { recursive: true });
    const input = pdfJobs.inputPath();
    let before = 0;
    try {
      await pipeline(request, async function* (chunks) {
        for await (const chunk of chunks) {
          before += chunk.length;
          if (before > PDF_MAX_BYTES) throw Object.assign(new Error('that pdf is too big (95 MB at most).'), { status: 413 });
          yield chunk;
        }
      }, createWriteStream(input));
      if (!before || !(await looksLikePdf(input))) throw Object.assign(new Error("that isn't a pdf."), { status: 415 });
    } catch (error) {
      await rm(input, { force: true });
      if (error.status) throw error;
      throw Object.assign(new Error("the file didn't arrive whole. try again."), { status: 502 });
    }
    let password = '';
    if (op === 'unlock') {
      try { password = decodeURIComponent(String(request.headers['x-pdf-password'] || '')); } catch { password = ''; }
    }
    const job = pdfJobs.start({ op, options, input, name: url.searchParams.get('name'), before, password });
    return send(response, 202, pdfJobs.view(job));
  }

  const jobPath = /^\/api\/pdf\/jobs\/([0-9a-f-]{36})(\/file)?$/.exec(url.pathname);
  if (request.method === 'GET' && jobPath) {
    const job = pdfJobs.get(jobPath[1]);
    if (!job) return fail(response, 404, 'that one has expired. start it again.');
    if (!jobPath[2]) return send(response, 200, pdfJobs.view(job));
    if (job.state !== 'done') return fail(response, 409, 'not ready yet.');
    const info = await stat(job.file).catch(() => null);
    if (!info) return fail(response, 404, 'that one has expired. start it again.');
    response.writeHead(200, {
      ...SECURITY,
      'content-type': 'application/pdf',
      'content-length': info.size,
      'content-disposition': `attachment; filename="document.pdf"; filename*=UTF-8''${encodeURIComponent(job.name)}`,
      'cache-control': 'no-store',
    });
    return createReadStream(job.file).pipe(response);
  }

  if (route === 'POST /api/song') {
    if (!songLookups(clientAddress(request))) return fail(response, 429, 'too many lookups. wait a minute.');
    const body = await readJson(request);
    if (!isSongUrl(body.url)) return fail(response, 400, 'paste a song link first.');
    try {
      return send(response, 200, { status: 'song', ...(await lookupSong(body.url)) });
    } catch (error) {
      return fail(response, error.status || 502, error.status ? error.message : "couldn't look that up just now. try again in a bit.");
    }
  }

  return fail(response, 404, 'no such thing.');
}

/** Serves a file with Range support, so the preview video can seek. */
function streamFile(request, response, file, size, type) {
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range || '');
  const headers = { ...SECURITY, 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(size - 1, end);
    if (start > end) {
      response.writeHead(416, { ...headers, 'content-range': `bytes */${size}` });
      return response.end();
    }
    response.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    return createReadStream(file, { start, end }).pipe(response);
  }
  response.writeHead(200, { ...headers, 'content-length': size });
  return createReadStream(file).pipe(response);
}

const PASS_HEADERS = ['content-type', 'content-length', 'content-disposition', 'estimated-content-length'];

async function tunnel(request, response, url) {
  const controller = new AbortController();
  response.on('close', () => controller.abort());
  const upstream = await cobalt.open(`/tunnel${url.search}`, { signal: controller.signal });
  const headers = { ...SECURITY, 'cache-control': 'no-store' };
  for (const name of PASS_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) headers[name] = value;
  }
  response.writeHead(upstream.status, headers);
  if (!upstream.body) return response.end();
  await pipeline(Readable.fromWeb(upstream.body), response).catch(() => {});
}

/**
 * A fingerprint of the public files, fixed for the life of the process (they
 * only change with a rebuild). Pages link their CSS and JS with it, because
 * Cloudflare overrides `no-cache` on static files with a four-hour browser
 * cache; a new fingerprint is a new URL, so a redeploy reaches every phone.
 */
let assetVersion = '';
async function version() {
  if (assetVersion) return assetVersion;
  const hash = createHash('sha256');
  // vendor/ is left out: its folders carry their own version numbers.
  for (const entry of (await readdir(PUBLIC, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile()) continue;
    hash.update(entry.name);
    hash.update(await readFile(path.join(PUBLIC, entry.name)));
  }
  assetVersion = hash.digest('hex').slice(0, 10);
  return assetVersion;
}

async function staticFile(response, name, versioned = false) {
  const file = path.join(PUBLIC, name);
  if (!file.startsWith(PUBLIC + path.sep)) return fail(response, 404, 'no such thing.');
  let data = await readFile(file).catch(() => null);
  if (!data) return fail(response, 404, 'no such thing.');
  if (file.endsWith('.html')) {
    const v = await version();
    data = data.toString('utf8').replace(/(["'])\/static\/([\w.-]+)\1/g, `$1/static/$2?v=${v}$1`);
  }
  // Vendored libraries live under a folder named for their version, so they never change in place.
  const fixed = versioned || name.startsWith('vendor/');
  send(response, 200, data, {
    'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
    'cache-control': fixed ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://tools.local');
  try {
    if (url.pathname === '/healthz') return send(response, 200, 'ok');

    if (isHeavy(url.pathname) && !gate.unlocked(request)) {
      return send(response, 401, { status: 'locked', message: 'this one needs the password.' });
    }

    if (url.pathname === '/tunnel' && request.method === 'GET') return await tunnel(request, response, url);
    if (url.pathname.startsWith('/api/')) return await api(request, response, url);
    if (request.method !== 'GET' && request.method !== 'HEAD') return fail(response, 405, 'no.');
    if (PAGES[url.pathname]) return await staticFile(response, PAGES[url.pathname]);
    if (url.pathname.startsWith('/static/')) {
      const versioned = url.searchParams.get('v') === (await version());
      return await staticFile(response, url.pathname.slice('/static/'.length), versioned);
    }
    return fail(response, 404, 'no such thing.');
  } catch (error) {
    if (response.headersSent) return response.destroy();
    const status = error.status || 500;
    if (status >= 500) console.error(`${request.method} ${url.pathname}:`, error);
    return fail(response, status, status >= 500 ? 'something broke. try again in a bit.' : error.message);
  }
});

await mkdir(WORK, { recursive: true });
await mkdir(PDF_WORK, { recursive: true });
server.requestTimeout = 5 * 60 * 1000;
server.listen(PORT, () => {
  console.log(`tools on :${PORT} (${gate.hasPassword ? 'password set' : 'no password: heavy tools are home-only'})`);
});
