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
import { outputName, jobOptions, shrinkArgs, ocrArgs, explain } from './tools/app/pdf.mjs';
import { check, extract, registrable, borrowedNames, readAddress, scriptedRedirect, createFeed, createScamCheck } from './tools/scam/core.mjs';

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

// ---------------------------------------------------------------- pdf jobs

await test('pdf jobs take only what the tools accept', () => {
  assert.equal(jobOptions('rm -rf', {}), null);
  assert.deepEqual(jobOptions('shrink', { level: 'small' }), { level: 'small' });
  assert.deepEqual(jobOptions('shrink', { level: '/printer -dEvil' }), { level: 'medium' });
  assert.deepEqual(jobOptions('ocr', { lang: 'hin+eng+hin' }), { lang: 'hin+eng' });
  assert.deepEqual(jobOptions('ocr', { lang: 'eng+../../x' }), { lang: 'eng' });
  assert.deepEqual(jobOptions('ocr', {}), { lang: 'eng+hin' });
  assert.deepEqual(jobOptions('unlock', { password: 'x' }), {}, 'the password travels in a header, never as an option');
});

await test('a pdf job hands back a tidy name', () => {
  assert.equal(outputName('Scan 2026-11-01.PDF', 'shrink'), 'Scan 2026-11-01 (smaller).pdf');
  assert.equal(outputName('../../etc/passwd', 'ocr'), '.. .. etc passwd (searchable).pdf');
  assert.equal(outputName('बिजली बिल.pdf', 'unlock'), 'बिजली बिल (unlocked).pdf');
  assert.equal(outputName('', 'shrink'), 'document (smaller).pdf');
  assert.ok(!outputName('a"b\r\nc.pdf', 'shrink').match(/["\r\n]/));
});

await test('ghostscript and ocrmypdf get files, never options, from the visitor', () => {
  const gs = shrinkArgs('/tmp/in.pdf', '/tmp/out.pdf', 'small');
  assert.ok(gs.includes('-dSAFER'));
  assert.ok(gs.includes('-dColorImageResolution=96'));
  assert.equal(gs.at(-1), '/tmp/in.pdf');
  assert.ok(shrinkArgs('i', 'o', 'nonsense').includes('-dPDFSETTINGS=/ebook'));
  const ocr = ocrArgs('/tmp/in.pdf', '/tmp/out.pdf', 'eng+hin');
  assert.deepEqual(ocr.slice(0, 2), ['-l', 'eng+hin']);
  assert.ok(ocr.includes('--skip-text'), 'pages that already have text are left alone');
  assert.deepEqual(ocr.slice(-2), ['/tmp/in.pdf', '/tmp/out.pdf']);
});

await test('pdf failures are said plainly', () => {
  assert.match(explain('unlock', 2, 'invalid password'), /password didn't open/);
  assert.match(explain('ocr', 8, ''), /locked/);
  assert.match(explain('shrink', -2, ''), /too long/);
});

// ---------------------------------------------------------------- is this a scam?

const verdict = async (text) => (await check(text)).verdict;

await test('links, numbers and UPI IDs are found in a message', () => {
  const found = extract('KYC pending. visit sbi-kyc.top/login, or https://bit.ly/x). Call +91 98765 43210 or pay refund@ybl. Rs.500 e.g. mail me@gmail.com');
  assert.deepEqual(found.links.map((l) => l.url), ['https://bit.ly/x', 'http://sbi-kyc.top/login']);
  assert.deepEqual(found.phones, ['+919876543210']);
  assert.deepEqual(found.upis, ['refund@ybl']);
});

await test('the registered part of an address is what counts', () => {
  assert.equal(registrable('kyc.sbi-update.xyz'), 'sbi-update.xyz');
  assert.equal(registrable('www.onlinesbi.sbi'), 'onlinesbi.sbi');
  assert.equal(registrable('retail.sbi.co.in'), 'sbi.co.in');
  assert.equal(registrable('sbi-login.web.app'), 'sbi-login.web.app', 'a free host is an ending, like co.in');
});

await test("a bank's name on someone else's address is caught; the bank's own is not", () => {
  assert.deepEqual(borrowedNames('sbi-kyc-update.xyz').map((b) => b.name), ['SBI']);
  assert.deepEqual(borrowedNames('onlinesb1.co').map((b) => b.name), ['SBI'], 'a 1 for an i');
  assert.deepEqual(borrowedNames('hdfcbank-netbanking.in').map((b) => b.name), ['HDFC Bank']);
  assert.deepEqual(borrowedNames('indiapost.gov.in.track-pkg.top').map((b) => b.name), ['India Post']);
  assert.deepEqual(borrowedNames('www.onlinesbi.sbi'), []);
  assert.deepEqual(borrowedNames('hdfc.bank.in'), []);
  for (const innocent of ['public.com', 'praxis.com', 'basbi.org', 'arcticle.com', 'satyam.lol']) {
    assert.deepEqual(borrowedNames(innocent), [], innocent);
  }
});

await test('an address gives itself away', () => {
  const weights = (href) => readAddress(href).signs.map((s) => s.weight);
  assert.ok(weights('https://www.sbi.co.in@evil.example/login').length, 'the @ trick');
  assert.ok(weights('http://103.21.4.9/kyc').includes(3), 'a bare number');
  assert.ok(weights('https://xn--hdfcbnk-9ua.com/').includes(3), 'another alphabet');
  assert.ok(weights('https://pmkisan-gov.online/').includes(4), 'pretends to be the government');
  assert.ok(weights('https://example.com/app.apk').includes(5), 'an app from outside the play store');
  assert.ok(weights('https://incometax.gov.in/').every((w) => w < 0), "the government's own");
});

await test('the bank\'s own OTP message is not a scam; asking for the OTP is', async () => {
  assert.equal(await verdict('123456 is your OTP for txn of Rs 500. Do not share it with anyone. -HDFC Bank'), 'clear');
  assert.equal(await verdict('मैं बैंक से बोल रहा हूँ, आपका ओटीपी बताएं'), 'scam');
  assert.equal(await verdict('sir please share the OTP you just got to stop the debit'), 'scam');
});

await test('the scams india gets most are called scams', async () => {
  for (const text of [
    'Dear Consumer your electricity power will be disconnected tonight at 9.30pm. Please contact our officer 9876543210',
    'This is CBI. A parcel with drugs in your name was seized. You are under digital arrest, stay on video call.',
    'Part time job! earn Rs 3000 daily by liking youtube videos. contact on telegram',
    'Congratulations! You won Rs 25 lakh in KBC lucky draw. Pay processing fee to claim.',
    'Your SBI YONO account will be blocked today. Update PAN: https://sbi-yono-kyc.xyz',
    'Install AnyDesk so I can process your refund',
  ]) {
    assert.equal(await verdict(text), 'scam', text);
  }
  assert.equal(await verdict('see you at 7, bring the cake'), 'clear');
  assert.equal(await verdict('your Amazon order has shipped: https://www.amazon.in/gp/your-orders'), 'clear');
});

const fakeNet = (pages) => async (url, init = {}) => {
  const page = pages[url] || pages[url.replace(/\/$/, '')];
  if (!page) throw new TypeError('fetch failed');
  if (page.to) return new Response(null, { status: 301, headers: { location: page.to } });
  return new Response(page.body || '', { status: 200, headers: { 'content-type': page.type || 'text/html' } });
};

await test('a short link is followed to where it lands, and that place is judged', async () => {
  const fetch = fakeNet({
    'https://bit.ly/abc': { to: 'https://sbi-rewards.top/claim' },
    'https://sbi-rewards.top/claim': { body: '<title>SBI Rewards</title><form><input name="otp"><input type=password></form>' },
    'https://rdap.org/domain/sbi-rewards.top': { body: JSON.stringify({ events: [{ eventAction: 'registration', eventDate: '2026-11-25T00:00:00Z' }] }), type: 'application/json' },
  });
  const report = await check('claim your points https://bit.ly/abc', { fetch, now: () => Date.parse('2026-11-28T00:00:00Z') });
  const link = report.links[0];
  assert.deepEqual(link.chain, ['https://bit.ly/abc', 'https://sbi-rewards.top/claim']);
  assert.equal(link.age.days, 3);
  const texts = link.signs.map((s) => s.text).join(' ');
  assert.match(texts, /SBI's name/);
  assert.match(texts, /made 3 days ago/);
  assert.match(texts, /asks for a password, an OTP/);
  assert.equal(report.verdict, 'scam');
});

await test('a page that sends you on by itself is followed too', () => {
  assert.equal(scriptedRedirect('<meta http-equiv="refresh" content="0; url=https://x.top/a">', 'https://a.com/'), 'https://x.top/a');
  assert.equal(scriptedRedirect('<script>window.location.href = "/next"</script>', 'https://a.com/b'), 'https://a.com/next');
  assert.equal(scriptedRedirect('<script>location.replace("javascript:alert(1)")</script>', 'https://a.com/'), '');
  assert.equal(scriptedRedirect('<p>hello</p>', 'https://a.com/'), '');
});

await test('a link on the phishing list is a scam whatever else it looks like', async () => {
  const fetch = fakeNet({
    'https://feed.test/list': { body: 'https://plain-looking.example/page\nhttps://bit.ly/zzz\n', type: 'text/plain' },
    'https://plain-looking.example/other': { body: '<title>hello</title>' },
  });
  const feed = createFeed({ fetch, url: 'https://feed.test/list' });
  const report = await check('look https://plain-looking.example/other', { fetch, feed });
  assert.match(report.links[0].signs[0].text, /openphish/);
  assert.equal(report.verdict, 'scam');
  const list = await feed();
  assert.equal(list.hosts.has('bit.ly'), false, 'a shortener is listed by link, never as a whole host');
});

await test('the scam check answers only what it should', async () => {
  const scam = createScamCheck({ limit: async (ip) => ip !== 'greedy' });
  const ask = (init, ip = 'x') => scam.handle(new Request('https://tools.satyam.lol/api/scam', { method: 'POST', headers: { 'content-type': 'application/json', ...(init.headers || {}) }, body: init.body }), { ip });
  assert.equal((await ask({ body: JSON.stringify({ text: 'hello' }) })).status, 200);
  assert.equal((await ask({ body: JSON.stringify({ text: '' }) })).status, 400);
  assert.equal((await ask({ body: 'not json' })).status, 400);
  assert.equal((await ask({ body: JSON.stringify({ text: 'hi' }) }, 'greedy')).status, 429);
  assert.equal((await ask({ body: JSON.stringify({ text: 'hi' }), headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await ask({ body: JSON.stringify({ text: 'hi' }), headers: { origin: 'https://tools.satyam.lol' } })).status, 200);
  assert.equal((await ask({ body: JSON.stringify({ text: 'x'.repeat(30000) }) })).status, 413);
  const get = await scam.handle(new Request('https://tools.satyam.lol/api/scam'), { ip: 'x' });
  assert.equal(get.status, 405);
});

console.log(`tools: ${passed} checks passed.`);
