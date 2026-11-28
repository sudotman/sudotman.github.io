/**
 * The PDF jobs that need more than a phone: making a file smaller
 * (Ghostscript), making a scan searchable (OCRmyPDF, english and hindi) and
 * taking a password off (qpdf). Everything else the PDF page does happens in
 * the visitor's browser and never reaches here.
 *
 * A job is started with the file and answers at once with an id; the page
 * asks after it until it is done, because Cloudflare gives up on a request
 * after 100 seconds and an OCR run can take longer.
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { open, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

export const OPS = ['shrink', 'ocr', 'unlock'];
export const LEVELS = {
  // dpi for photos inside the file; what each is for is said on the page.
  small: { dpi: 96, settings: '/screen' },
  medium: { dpi: 150, settings: '/ebook' },
  print: { dpi: 300, settings: '/printer' },
};
export const LANGUAGES = { eng: 'english', hin: 'hindi' };
export const MAX_BYTES = 95 * 1024 * 1024;   // Cloudflare stops a request body at 100 MB
const JOB_TTL = 30 * 60 * 1000;
const RUN_LIMIT = { shrink: 10 * 60 * 1000, ocr: 30 * 60 * 1000, unlock: 2 * 60 * 1000 };
const SUFFIX = { shrink: 'smaller', ocr: 'searchable', unlock: 'unlocked' };

/** A safe file name to hand back: the visitor's own, with the job's word added. */
export function outputName(given, op) {
  const base = String(given || 'document').replace(/\.pdf$/i, '').normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N} ._()-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'document';
  return `${base} (${SUFFIX[op]}).pdf`;
}

/** What the visitor chose, held to what the tools accept. */
export function jobOptions(op, query) {
  if (!OPS.includes(op)) return null;
  if (op === 'shrink') return { level: LEVELS[query.level] ? query.level : 'medium' };
  if (op === 'ocr') {
    const langs = String(query.lang || 'eng+hin').split('+').filter((l) => LANGUAGES[l]);
    return { lang: (langs.length ? [...new Set(langs)] : ['eng']).join('+') };
  }
  return {};
}

export function shrinkArgs(input, output, level) {
  const { dpi, settings } = LEVELS[level] || LEVELS.medium;
  return [
    '-sDEVICE=pdfwrite', '-dCompatibilityLevel=1.5', `-dPDFSETTINGS=${settings}`,
    '-dNOPAUSE', '-dBATCH', '-dQUIET', '-dSAFER', '-dDetectDuplicateImages=true', '-dCompressFonts=true',
    '-dDownsampleColorImages=true', '-dDownsampleGrayImages=true', '-dDownsampleMonoImages=true',
    `-dColorImageResolution=${dpi}`, `-dGrayImageResolution=${dpi}`, `-dMonoImageResolution=${Math.max(dpi * 2, 300)}`,
    '-dColorImageDownsampleThreshold=1.1', '-dGrayImageDownsampleThreshold=1.1',
    `-sOutputFile=${output}`, input,
  ];
}

export function ocrArgs(input, output, lang) {
  return ['-l', lang, '--skip-text', '--rotate-pages', '--deskew', '--optimize', '1', '--jobs', '2', '--output-type', 'pdf', '--quiet', input, output];
}

/** Runs a program with a time limit; resolves with its exit code and the end of what it said. */
function run(command, args, { input, timeout }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let said = '';
    child.stderr.on('data', (chunk) => { said = (said + chunk).slice(-4000); });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('error', (error) => { clearTimeout(timer); resolve({ code: -1, said: String(error.message) }); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code: signal ? -2 : code, said }); });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

async function size(file) {
  return (await stat(file).catch(() => null))?.size || 0;
}

/** Whether qpdf can open the file, and whether it needs a password to. */
async function lockState(file) {
  const { code } = await run('qpdf', ['--requires-password', file], { timeout: 30_000 });
  // 0: needs a password to open. 2: not encrypted at all. 3: encrypted, but opens without one (only restrictions).
  return code === 0 ? 'password' : code === 3 ? 'restricted' : 'open';
}

/** Looks at the first bytes: is this a PDF at all? */
export async function looksLikePdf(file) {
  const handle = await open(file, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(1024), 0, 1024, 0);
    return buffer.subarray(0, bytesRead).includes('%PDF-');
  } finally {
    await handle.close();
  }
}

/** What each tool's failure means, in the page's words. */
export function explain(op, code, said) {
  if (code === -2) return 'that took too long, so it was stopped. try a smaller file, or fewer pages.';
  if (op === 'ocr') {
    if (code === 8 || /encrypt|password/i.test(said)) return 'that pdf is locked. unlock it first.';
    if (code === 2 || code === 7) return "that doesn't look like a pdf that can be read.";
    if (code === 6) return 'that pdf already has text in it.';
  }
  if (op === 'unlock' && (code === 2 || /invalid password/i.test(said))) return "that password didn't open it.";
  if (/password/i.test(said)) return 'that pdf is locked. unlock it first.';
  return "couldn't do that one. the file may be damaged.";
}

/**
 * The jobs, kept in memory (they last half an hour; a restart forgets them,
 * which costs a visitor one retry). `queue` is the server's limiter, so PDF
 * work waits its turn with the sticker encodes.
 */
export function createPdfJobs({ dir, queue }) {
  const jobs = new Map();

  async function work(job, input, password) {
    job.state = 'working';
    job.started = Date.now();
    const output = path.join(dir, `${job.id}.out.pdf`);
    try {
      const lock = await lockState(input);
      if (job.op !== 'unlock' && lock === 'password') {
        throw Object.assign(new Error('that pdf is locked with a password. unlock it first.'), { shown: true });
      }
      let result;
      if (job.op === 'shrink') {
        result = await run('gs', shrinkArgs(input, output, job.options.level), { timeout: RUN_LIMIT.shrink });
      } else if (job.op === 'ocr') {
        result = await run('ocrmypdf', ocrArgs(input, output, job.options.lang), { timeout: RUN_LIMIT.ocr });
      } else {
        if (lock === 'open') throw Object.assign(new Error("that pdf isn't locked."), { shown: true });
        if (lock === 'password' && !password) throw Object.assign(new Error('this one needs the password it was locked with. type it in and try again.'), { shown: true });
        const args = ['--decrypt', '--warning-exit-0'];
        if (lock === 'password') args.push('--password-file=-');
        result = await run('qpdf', [...args, input, output], { input: lock === 'password' ? `${password || ''}\n` : undefined, timeout: RUN_LIMIT.unlock });
      }
      const made = await size(output);
      if (result.code !== 0 || !made) {
        if (result.code !== 0 && result.code !== 2 && result.code !== 6) console.error(`pdf ${job.op} exit ${result.code}: ${result.said.slice(-600)}`);
        throw Object.assign(new Error(explain(job.op, result.code, result.said)), { shown: true });
      }
      job.file = output;
      job.bytes = made;
      if (job.op === 'shrink' && made >= job.before) {
        // Already as small as it gets: hand back the original rather than a bigger copy.
        await rm(output, { force: true });
        job.file = input;
        job.bytes = job.before;
        job.note = 'it was already about as small as it gets, so this is the same file.';
      } else {
        await rm(input, { force: true });
      }
      job.state = 'done';
    } catch (error) {
      job.state = 'failed';
      job.message = error.shown ? error.message : 'something broke. try again in a bit.';
      if (!error.shown) console.error(`pdf ${job.op}:`, error);
      await rm(output, { force: true });
      await rm(input, { force: true });
    } finally {
      job.finished = Date.now();
    }
  }

  return {
    /** Starts a job on a file already written to `input`. */
    start({ op, options, input, name, before, password }) {
      const id = randomUUID();
      const job = { id, op, options, name: outputName(name, op), before, state: 'queued', created: Date.now() };
      jobs.set(id, job);
      queue(() => work(job, input, password)).catch(() => {});
      return job;
    },
    get(id) {
      return jobs.get(id) || null;
    },
    /** What the page sees: never the file's path. */
    view(job) {
      const { id, op, state, name, before, bytes, message, note, created, started, finished } = job;
      return { status: state, id, op, name, before, bytes, message, note, waited: Math.round(((finished || Date.now()) - (started || created)) / 1000) };
    },
    inputPath: () => path.join(dir, `${randomUUID()}.in.pdf`),
    async sweep() {
      const now = Date.now();
      for (const [id, job] of jobs) {
        if (job.state !== 'queued' && job.state !== 'working' && now - (job.finished || job.created) > JOB_TTL) {
          if (job.file) await rm(job.file, { force: true });
          jobs.delete(id);
        }
      }
      // Anything left on disk from a restart.
      try {
        const live = new Set([...jobs.values()].map((j) => j.file).filter(Boolean));
        for (const name of await readdir(dir)) {
          const file = path.join(dir, name);
          if (live.has(file)) continue;
          const { mtimeMs } = await stat(file);
          if (now - mtimeMs > JOB_TTL * 2) await rm(file, { force: true });
        }
      } catch { /* nothing to sweep */ }
    },
  };
}
