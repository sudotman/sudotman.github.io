/**
 * A short clip, ready to become a WhatsApp sticker.
 *
 * Three shapes of the same cut:
 * - `clip`, an MP4 for the phone. A WebP saved on a phone doesn't arrive in
 *   WhatsApp as a sticker; WhatsApp's own sticker maker (sticker tray → Create)
 *   turns a video or GIF from the photo library into an animated one. So the
 *   phone gets a short, square, silent clip to save to Photos.
 * - `gif`, the same for people whose maker or app wants a GIF.
 * - `webp`, the finished sticker, which WhatsApp Web and the desktop app send
 *   as a sticker when it's attached.
 *
 * The WebP has to be exactly 512×512, under 500 KB and no longer than ten
 * seconds. Twitter's "GIFs" are silent looping MP4s, and
 * most of them come out well over 500 KB at a first try, so the encode walks
 * down a ladder — frame rate first, then quality — and keeps the first rung
 * that fits. Smooth and slightly soft beats sharp and stuttering.
 */

import { spawn } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';

export const SIZE = 512;
export const MAX_BYTES = 500 * 1024;
export const TARGET_BYTES = 490 * 1024;   // room for WhatsApp's own rounding
export const MAX_SECONDS = 10;

/** [frames per second, quality], best first. */
export const LADDER = [
  [20, 75], [15, 70], [15, 55], [12, 50], [12, 40], [10, 35], [10, 25], [8, 20],
];

export const FORMATS = ['clip', 'gif', 'webp'];

const HEX = /^#?([0-9a-f]{6})$/i;

function clamp(value, low, high, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(high, Math.max(low, number));
}

/** Reads what the page asked for into something safe to hand to ffmpeg. */
export function normaliseOptions(input = {}, duration = MAX_SECONDS) {
  const length = Math.max(0.1, duration || MAX_SECONDS);
  const start = clamp(input.start, 0, Math.max(0, length - 0.1), 0);
  let end = clamp(input.end, start + 0.1, length, Math.min(length, start + MAX_SECONDS));
  if (end - start > MAX_SECONDS) end = start + MAX_SECONDS;
  const fit = input.fit === 'fill' ? 'fill' : 'fit';
  const focusX = clamp(input.focusX, 0, 1, 0.5);
  const focusY = clamp(input.focusY, 0, 1, 0.5);
  const match = HEX.exec(String(input.key || ''));
  const key = match ? match[1].toLowerCase() : '';
  const similarity = clamp(input.similarity, 0.01, 0.6, 0.15);
  const format = FORMATS.includes(input.format) ? input.format : 'clip';
  return {
    format,
    start: Math.round(start * 100) / 100,
    end: Math.round(end * 100) / 100,
    fit, focusX, focusY, key, similarity,
  };
}

/** The -vf chain for one rung of the ladder. */
export function filterChain(options, fps) {
  const steps = [`fps=${fps}`];
  if (options.fit === 'fill') {
    steps.push(`scale=${SIZE}:${SIZE}:force_original_aspect_ratio=increase:flags=lanczos`);
    steps.push(`crop=${SIZE}:${SIZE}:(iw-${SIZE})*${options.focusX.toFixed(3)}:(ih-${SIZE})*${options.focusY.toFixed(3)}`);
    steps.push('format=rgba');
  } else {
    steps.push(`scale=${SIZE}:${SIZE}:force_original_aspect_ratio=decrease:flags=lanczos`);
    steps.push('format=rgba');
  }
  if (options.key) steps.push(`colorkey=0x${options.key}:${options.similarity.toFixed(3)}:0.08`);
  if (options.fit !== 'fill') steps.push(`pad=${SIZE}:${SIZE}:(ow-iw)/2:(oh-ih)/2:color=black@0`);
  // Padding or a keyed background means transparency; a full-bleed crop does not need it.
  steps.push(options.fit === 'fill' && !options.key ? 'format=yuv420p' : 'format=yuva420p');
  return steps.join(',');
}

/**
 * The -vf chain for the clip and the GIF. `fill` crops to the square; `fit`
 * keeps the whole picture at its own shape (an MP4 can't be see-through, so
 * there is nothing to pad with), longest side 512.
 */
export function plainChain(options, fps) {
  const steps = [`fps=${fps}`];
  if (options.fit === 'fill') {
    steps.push(`scale=${SIZE}:${SIZE}:force_original_aspect_ratio=increase:flags=lanczos`);
    steps.push(`crop=${SIZE}:${SIZE}:(iw-${SIZE})*${options.focusX.toFixed(3)}:(ih-${SIZE})*${options.focusY.toFixed(3)}`);
  } else {
    steps.push(`scale=${SIZE}:${SIZE}:force_original_aspect_ratio=decrease:flags=lanczos`);
    steps.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }
  return steps.join(',');
}

function trimArgs(input, options) {
  return [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-ss', String(options.start), '-t', String(Math.round((options.end - options.start) * 100) / 100),
    '-i', input, '-an', '-sn', '-dn',
  ];
}

/** Silent H.264 that the Photos app takes and WhatsApp's sticker maker reads. */
export function clipArgs(input, output, options) {
  return [
    ...trimArgs(input, options),
    '-vf', `${plainChain(options, 30)},format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-profile:v', 'high',
    '-movflags', '+faststart', '-f', 'mp4', output,
  ];
}

/** A GIF with its own palette; a keyed colour becomes its one see-through entry. */
export function gifArgs(input, output, options) {
  let chain = plainChain(options, 15);
  if (options.key) chain += `,format=rgba,colorkey=0x${options.key}:${options.similarity.toFixed(3)}:0`;
  const palette = options.key ? 'palettegen=max_colors=128:reserve_transparent=1' : 'palettegen=max_colors=128';
  const use = options.key ? 'paletteuse=dither=bayer:bayer_scale=4:alpha_threshold=128' : 'paletteuse=dither=bayer:bayer_scale=4';
  return [
    ...trimArgs(input, options),
    '-filter_complex', `[0:v]${chain},split[a][b];[a]${palette}[p];[b][p]${use}`,
    '-loop', '0', '-f', 'gif', output,
  ];
}

export function encodeArgs(input, output, options, [fps, quality]) {
  return [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-ss', String(options.start), '-t', String(Math.round((options.end - options.start) * 100) / 100),
    '-i', input,
    '-an', '-sn', '-dn',
    '-vf', filterChain(options, fps),
    '-c:v', 'libwebp_anim', '-lossless', '0', '-q:v', String(quality),
    '-compression_level', '4', '-loop', '0',
    '-f', 'webp', output,
  ];
}

function run(command, args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} exited ${code}: ${stderr.trim().slice(-400)}`));
    });
  });
}

/** Duration in seconds and whether there is a picture to work with. */
export async function probe(file) {
  const out = await run('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,codec_type:format=duration',
    '-of', 'json', file,
  ], 30000);
  const info = JSON.parse(out);
  const stream = (info.streams || [])[0];
  if (!stream) throw new Error('no video in that file');
  const duration = Number(info.format?.duration);
  return {
    duration: Number.isFinite(duration) && duration > 0 ? duration : MAX_SECONDS,
    width: stream.width,
    height: stream.height,
  };
}

/**
 * An uploaded clip as H.264, so every phone's browser can preview it: a GIF
 * won't play in a <video>, and Android won't play an iPhone's HEVC. Only the
 * first minute is kept; a sticker is ten seconds at most anyway.
 */
export async function toPreviewable(input, output) {
  await run('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-t', '60',
    '-an', '-sn', '-dn',
    '-vf', 'scale=trunc(min(iw\\,1280)/2)*2:-2:flags=lanczos,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
    '-movflags', '+faststart', '-f', 'mp4', output,
  ]);
}

/** Far over the limit skips rungs that would plainly be too big as well. */
export function nextRung(index, bytes, length) {
  const over = bytes / TARGET_BYTES;
  const step = 1 + (over > 1.4 ? 1 : 0) + (over > 1.9 ? 1 : 0);
  const last = length - 1;
  if (index >= last) return length;               // that was the last rung: stop
  return Math.min(last, index + step);            // never skip past the last rung
}

/**
 * Encodes rung after rung until one fits. Resolves to
 * { ok, bytes, data, fps, quality, tries, options }; `ok` is false when even
 * the last rung is too big, with the smallest attempt's size in `bytes`.
 */
export async function makeSticker(input, workPath, requested, ladder = LADDER) {
  const { duration } = await probe(input);
  const options = normaliseOptions(requested, duration);
  let smallest = Infinity;
  let tries = 0;
  try {
    let index = 0;
    while (index < ladder.length) {
      const rung = ladder[index];
      tries += 1;
      await run('ffmpeg', encodeArgs(input, workPath, options, rung));
      const data = await readFile(workPath);
      if (data.length <= TARGET_BYTES) {
        return { ok: true, bytes: data.length, data, fps: rung[0], quality: rung[1], tries, options };
      }
      smallest = Math.min(smallest, data.length);
      index = nextRung(index, data.length, ladder.length);
    }
  } finally {
    await rm(workPath, { force: true });
  }
  return { ok: false, bytes: smallest, tries, options };
}

export const OUTPUT_TYPES = { clip: 'video/mp4', gif: 'image/gif', webp: 'image/webp' };
export const OUTPUT_NAMES = { clip: 'sticker.mp4', gif: 'sticker.gif', webp: 'sticker.webp' };

/**
 * Makes whichever shape was asked for. Resolves like makeSticker; the clip and
 * the GIF have no size ladder, since the phone's sticker maker re-encodes them.
 */
export async function makeOutput(input, workBase, requested) {
  const { duration } = await probe(input);
  const options = normaliseOptions(requested, duration);
  if (options.format === 'webp') return makeSticker(input, `${workBase}.webp`, options);
  const work = `${workBase}.${options.format === 'gif' ? 'gif' : 'mp4'}`;
  try {
    const args = options.format === 'gif' ? gifArgs(input, work, options) : clipArgs(input, work, options);
    await run('ffmpeg', args);
    const data = await readFile(work);
    return { ok: true, bytes: data.length, data, fps: options.format === 'gif' ? 15 : 30, tries: 1, options };
  } finally {
    await rm(work, { force: true });
  }
}
