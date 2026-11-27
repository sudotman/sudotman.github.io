#!/usr/bin/env node
/**
 * Pins the rules of tools.satyam.lol (scripts/tools/) that don't need Docker,
 * ffmpeg or the network: who may use the heavy tools, what cobalt's answers become, how a
 * sticker is framed and sized, and how a song link is read.
 */

import assert from 'node:assert/strict';
import { createGate, createLimiter, isPrivateAddress, COOKIE } from './tools/app/gate.mjs';
import { explainError, localTunnel, shapeResult, isWebUrl, fetchOptions } from './tools/app/cobalt.mjs';
import { normaliseOptions, filterChain, encodeArgs, plainChain, clipArgs, gifArgs, nextRung, LADDER, MAX_SECONDS } from './tools/app/sticker.mjs';
import { recognise, splitVideoTitle, plain } from './tools/app/song.mjs';

let passed = 0;
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    console.error(`✗ ${name}`);
    throw error;
  }
}

// ---------------------------------------------------------------- password

const request = (headers = {}, remoteAddress = '192.168.1.36') => ({ headers, socket: { remoteAddress } });
const tunnelled = (headers = {}) => request({ 'cf-connecting-ip': '203.0.113.9', ...headers }, '172.18.0.5');
const cookieFrom = (setCookie) => setCookie.split(';')[0];

await test('private addresses are recognised', () => {
  for (const ip of ['127.0.0.1', '::1', '10.0.0.4', '192.168.1.36', '172.18.0.3', '::ffff:192.168.1.9', 'fd12::1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '']) assert.equal(isPrivateAddress(ip), false, ip);
});

await test('at home no password is asked; through the tunnel it is', () => {
  const gate = createGate({ password: 'mango lassi', secret: 's' });
  assert.equal(gate.unlocked(request()), true);
  assert.equal(gate.unlocked(request({}, '8.8.8.8')), false);
  assert.equal(gate.unlocked(tunnelled()), false);
});

await test('with no password set, the heavy tools are home-only', () => {
  const gate = createGate({ password: '', secret: 's' });
  assert.equal(gate.unlocked(request()), true);
  assert.equal(gate.unlocked(tunnelled()), false);
  assert.equal(gate.unlock(tunnelled(), '').status, 503);
});

await test('the right password earns a cookie that unlocks for six months', () => {
  let time = 1_800_000_000_000;
  const gate = createGate({ password: 'mango lassi', secret: 's', now: () => time });
  assert.equal(gate.unlock(tunnelled(), 'mango').ok, false);
  const result = gate.unlock(tunnelled(), 'mango lassi');
  assert.equal(result.ok, true);
  assert.match(result.cookie, new RegExp(`^${COOKIE}=`));
  assert.match(result.cookie, /HttpOnly/);
  assert.match(result.cookie, /SameSite=Strict/);
  assert.match(result.cookie, /Secure/, 'Secure through the tunnel');
  const cookie = cookieFrom(result.cookie);
  assert.equal(gate.unlocked(tunnelled({ cookie: `other=1; ${cookie}` })), true);
  time += 179 * 24 * 60 * 60 * 1000;
  assert.equal(gate.unlocked(tunnelled({ cookie })), true);
  time += 2 * 24 * 60 * 60 * 1000;
  assert.equal(gate.unlocked(tunnelled({ cookie })), false, 'expired');
});

await test('forged, altered or old-password cookies are refused', () => {
  const gate = createGate({ password: 'mango lassi', secret: 's' });
  const cookie = cookieFrom(gate.unlock(tunnelled(), 'mango lassi').cookie);
  const [name, value] = cookie.split('=');
  const [expiry, signature] = value.split('.');
  assert.equal(gate.unlocked(tunnelled({ cookie: `${name}=${Number(expiry) + 999}.${signature}` })), false);
  assert.equal(gate.unlocked(tunnelled({ cookie: `${name}=${expiry}.${signature.slice(0, -2)}xx` })), false);
  assert.equal(gate.unlocked(tunnelled({ cookie: `${name}=garbage` })), false);
  const otherSecret = createGate({ password: 'mango lassi', secret: 't' });
  assert.equal(otherSecret.unlocked(tunnelled({ cookie })), false);
  const newPassword = createGate({ password: 'chai', secret: 's' });
  assert.equal(newPassword.unlocked(tunnelled({ cookie })), false, 'changing the password signs everyone out');
});

await test('guessing is limited per address and overall', () => {
  const gate = createGate({ password: 'mango lassi', secret: 's' });
  for (let i = 0; i < 8; i += 1) assert.equal(gate.unlock(tunnelled(), 'wrong').status, 401);
  assert.equal(gate.unlock(tunnelled(), 'mango lassi').status, 429, 'even the right one waits');
  const other = tunnelled({ 'cf-connecting-ip': '198.51.100.4' });
  assert.equal(gate.unlock(other, 'mango lassi').ok, true, 'another address is not held up');
});

await test('the limiter resets after its window', () => {
  let time = 0;
  const take = createLimiter({ max: 2, windowMs: 1000, now: () => time });
  assert.equal(take('a'), true);
  assert.equal(take('a'), true);
  assert.equal(take('a'), false);
  assert.equal(take('b'), true);
  time = 1000;
  assert.equal(take('a'), true);
});

// ---------------------------------------------------------------- cobalt

await test('cobalt tunnels are rewritten to this app, and nothing else is', () => {
  assert.equal(localTunnel('http://cobalt:9000/tunnel?id=a&sig=b'), '/tunnel?id=a&sig=b');
  assert.equal(localTunnel('https://video.twimg.com/x.mp4'), '');
  assert.equal(localTunnel('http://cobalt:9000/tunnel'), '');
  assert.equal(localTunnel('nonsense'), '');
});

await test("cobalt's answers are shaped for the page", () => {
  assert.deepEqual(
    shapeResult({ status: 'tunnel', url: 'http://cobalt:9000/tunnel?id=1', filename: 'a.mp4' }),
    { status: 'file', href: '/tunnel?id=1', filename: 'a.mp4' },
  );
  const picker = shapeResult({
    status: 'picker',
    picker: [{ type: 'video', url: 'http://cobalt:9000/tunnel?id=2' }, { type: 'photo', url: 'https://elsewhere/x.jpg' }],
  });
  assert.equal(picker.items.length, 1);
  assert.equal(picker.items[0].href, '/tunnel?id=2');
  const error = shapeResult({ status: 'error', error: { code: 'error.api.youtube.login' } });
  assert.match(error.message, /youtube/);
  assert.equal(shapeResult({ status: 'redirect', url: 'https://elsewhere/x' }).status, 'error');
  assert.equal(shapeResult(null).status, 'error');
  assert.match(explainError('error.api.whatever'), /error\.api\.whatever/);
});

await test('only web links are sent to cobalt', () => {
  assert.equal(isWebUrl('https://x.com/a/status/1'), true);
  assert.equal(isWebUrl('javascript:alert(1)'), false);
  assert.equal(isWebUrl('file:///etc/passwd'), false);
  assert.equal(isWebUrl(`https://x.com/${'a'.repeat(3000)}`), false);
  assert.equal(isWebUrl(42), false);
});

// ---------------------------------------------------------------- sticker

await test('sticker options are clamped to what WhatsApp takes', () => {
  const defaults = normaliseOptions({}, 4);
  assert.equal(defaults.start, 0);
  assert.equal(defaults.end, 4);
  assert.equal(defaults.fit, 'fit');
  const long = normaliseOptions({ start: 2, end: 30 }, 40);
  assert.equal(long.end - long.start, MAX_SECONDS);
  const odd = normaliseOptions({ start: -5, end: 'x', fit: 'stretch', focusX: 9, key: 'red; rm -rf', similarity: 5 }, 6);
  assert.equal(odd.start, 0);
  assert.equal(odd.fit, 'fit');
  assert.equal(odd.focusX, 1);
  assert.equal(odd.key, '');
  assert.equal(odd.similarity, 0.6);
  assert.equal(normaliseOptions({ key: '#00FF00' }, 3).key, '00ff00');
});

await test('the filter chain frames, keys and pads to 512 square', () => {
  const fit = filterChain(normaliseOptions({}, 3), 15);
  assert.match(fit, /^fps=15,/);
  assert.match(fit, /force_original_aspect_ratio=decrease/);
  assert.match(fit, /pad=512:512/);
  assert.match(fit, /format=yuva420p$/);
  const fill = filterChain(normaliseOptions({ fit: 'fill', focusX: 0.25 }, 3), 12);
  assert.match(fill, /crop=512:512:\(iw-512\)\*0\.250/);
  assert.doesNotMatch(fill, /pad=/);
  assert.match(fill, /format=yuv420p$/);
  const keyed = filterChain(normaliseOptions({ key: '00ff00', similarity: 0.2 }, 3), 12);
  assert.match(keyed, /colorkey=0x00ff00:0\.200:/);
  const args = encodeArgs('in.mp4', 'out.webp', normaliseOptions({ start: 1, end: 3 }, 5), [15, 70]);
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 4), ['-ss', '1', '-t', '2']);
  assert.ok(args.includes('libwebp_anim'));
  assert.equal(args[args.indexOf('-loop') + 1], '0');
});

await test('the phone gets a clip by default; gif and webp on request', () => {
  assert.equal(normaliseOptions({}, 3).format, 'clip');
  assert.equal(normaliseOptions({ format: 'gif' }, 3).format, 'gif');
  assert.equal(normaliseOptions({ format: 'exe' }, 3).format, 'clip');
  const fit = plainChain(normaliseOptions({}, 3), 30);
  assert.doesNotMatch(fit, /pad=/, 'a clip cannot be see-through, so it is not padded');
  assert.match(fit, /trunc\(iw\/2\)\*2/, 'h264 needs even sides');
  const clip = clipArgs('in.mp4', 'out.mp4', normaliseOptions({ fit: 'fill', key: '00ff00' }, 3));
  assert.ok(clip.includes('libx264') && clip.includes('-an'));
  assert.doesNotMatch(clip.join(' '), /colorkey/, 'the clip ignores the colour key');
  const gif = gifArgs('in.mp4', 'out.gif', normaliseOptions({ key: '00ff00' }, 3));
  assert.match(gif.join(' '), /colorkey=0x00ff00.*reserve_transparent=1/);
});

await test('download settings only pass what cobalt takes', () => {
  const plainOnes = fetchOptions({});
  assert.deepEqual(plainOnes, {
    downloadMode: 'auto', videoQuality: '1080', youtubeVideoCodec: 'h264', youtubeVideoContainer: 'auto',
    audioFormat: 'mp3', audioBitrate: '320', filenameStyle: 'pretty', convertGif: true,
  });
  const chosen = fetchOptions({
    mode: 'audio', quality: '2160', youtubeVideoCodec: 'av1', audioFormat: 'opus', audioBitrate: '128',
    youtubeBetterAudio: true, allowH265: 'yes', subtitleLang: 'en', youtubeDubLang: 'hi; rm', convertGif: false,
    alwaysProxy: false, localProcessing: 'forced',
  });
  assert.equal(chosen.downloadMode, 'audio');
  assert.equal(chosen.videoQuality, '2160');
  assert.equal(chosen.youtubeVideoCodec, 'av1');
  assert.equal(chosen.audioFormat, 'opus');
  assert.equal(chosen.youtubeBetterAudio, true);
  assert.equal(chosen.allowH265, undefined, 'only a real true switches it on');
  assert.equal(chosen.subtitleLang, 'en');
  assert.equal(chosen.youtubeDubLang, undefined);
  assert.equal(chosen.convertGif, false);
  assert.equal(chosen.alwaysProxy, undefined, 'the page never turns off the proxy');
  assert.equal(chosen.localProcessing, undefined);
  assert.equal(fetchOptions({ youtubeVideoCodec: 'h266', quality: '99' }).youtubeVideoCodec, 'h264');
});

await test('the ladder skips rungs when far over, and always tries the last', () => {
  const target = 490 * 1024;
  assert.equal(nextRung(0, target * 1.1, LADDER.length), 1);
  assert.equal(nextRung(0, target * 1.5, LADDER.length), 2);
  assert.equal(nextRung(0, target * 3, LADDER.length), 3);
  assert.equal(nextRung(LADDER.length - 2, target * 3, LADDER.length), LADDER.length - 1);
  assert.equal(nextRung(LADDER.length - 1, target * 3, LADDER.length), LADDER.length);
  for (let i = 1; i < LADDER.length; i += 1) {
    const [fps, quality] = LADDER[i];
    const [fpsBefore, qualityBefore] = LADDER[i - 1];
    assert.ok(fps < fpsBefore || quality < qualityBefore, `rung ${i} is smaller than rung ${i - 1}`);
  }
});

// ---------------------------------------------------------------- song

await test('song links are recognised by service', () => {
  assert.deepEqual(recognise('https://open.spotify.com/intl-en/track/4cOdK2wGLETKBW3PvgPWqT?si=x'), { from: 'spotify', kind: 'song', id: '4cOdK2wGLETKBW3PvgPWqT' });
  assert.deepEqual(recognise('https://open.spotify.com/album/1ATL5GLyefJaxhQzSPVrLX'), { from: 'spotify', kind: 'album', id: '1ATL5GLyefJaxhQzSPVrLX' });
  assert.deepEqual(recognise('https://music.apple.com/in/album/x/1559523357?i=1559523359'), { from: 'appleMusic', kind: 'song', id: '1559523359' });
  assert.deepEqual(recognise('https://music.apple.com/in/album/x/1559523357'), { from: 'appleMusic', kind: 'album', id: '1559523357' });
  assert.deepEqual(recognise('https://youtu.be/dQw4w9WgXcQ?t=3'), { from: 'youtube', kind: 'song', id: 'dQw4w9WgXcQ' });
  assert.deepEqual(recognise('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=x'), { from: 'youtubeMusic', kind: 'song', id: 'dQw4w9WgXcQ' });
  assert.equal(recognise('https://example.com/song'), null);
});

await test('video titles are split into artist and song', () => {
  assert.deepEqual(
    splitVideoTitle('Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)', 'Rick Astley'),
    { artist: 'Rick Astley', title: 'Never Gonna Give You Up' },
  );
  assert.deepEqual(splitVideoTitle('Kesariya', 'Arijit Singh - Topic'), { artist: 'Arijit Singh', title: 'Kesariya' });
  assert.equal(plain('Yellow (Remastered 2020)'), plain('yellow'));
});

console.log(`tools: ${passed} checks passed.`);
