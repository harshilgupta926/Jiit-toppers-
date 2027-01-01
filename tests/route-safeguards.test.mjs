import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SIGNATURE_BYTES, startsLikeType } from '../lib/files/file-signature.mjs';
import './fixtures/site-modules.mjs';

/** Routes that check for a moderator or admin but change nothing worth an entry, and why. */
const NO_AUDIT = {
  'admin/drive/folders/[id]/sync': 'repeats the scheduled sync',
  'hackathons/sync': 'repeats the scheduled sync',
  'jobs/process': 'repeats the scheduled job',
  'community/discussions/[id]/replies': 'a moderator replies like anyone else',
  resources: 'a submission; approving it is recorded',
};

test('everything a moderator or admin changes is written to the audit log', () => {
  const api = path.join(process.cwd(), 'app/api');
  const missing = [];
  const checked = new Set();
  for (const file of fs.readdirSync(api, { recursive: true }).map(String)) {
    if (path.basename(file) !== 'route.ts') continue;
    const source = fs.readFileSync(path.join(api, file), 'utf8');
    const name = path.dirname(file).split(path.sep).join('/');
    if (!/export (async function|const) (POST|PUT|PATCH|DELETE)\b/.test(source)) continue;
    if (!/role: '(ADMIN|MODERATOR)'|isModerator\(|requireAdmin\(/.test(source)) continue;
    checked.add(name);
    if (name in NO_AUDIT) continue;
    // Each changing handler by itself, so one entry does not cover for another.
    for (const [handler, method] of source.matchAll(/export async function (POST|PUT|PATCH|DELETE)\b[\s\S]*?\n}\n/g)) {
      if (/role: '(ADMIN|MODERATOR)'|isModerator\(|requireAdmin\(/.test(handler) && !/\baudit\(|auditEvent\.create|ByAdmin\(|applyAdmin/.test(handler)) missing.push(`${method} ${name}`);
    }
  }
  assert.deepEqual(missing, []);
  assert.deepEqual(Object.keys(NO_AUDIT).filter(name => !checked.has(name)), [], 'these exceptions no longer exist');
});

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const text = value => new TextEncoder().encode(value);

test('a file must begin the way its type says', () => {
  const zip = text('PK\u0003\u0004rest');
  const good = [[text('%PDF-1.7\n'), 'application/pdf'], [text('\n\n%PDF-1.4'), 'application/pdf'], [zip, DOCX], [zip, PPTX],
    [Uint8Array.from(OLE), 'application/msword'], [Uint8Array.from(OLE), 'application/vnd.ms-powerpoint']];
  for (const [bytes, mime] of good) assert.equal(startsLikeType(bytes, mime), true, mime);
  const bad = [[text('MZ\u0090'), 'application/pdf'], [text('<!doctype html><script>'), 'application/pdf'], [zip, 'application/pdf'], [text('%PDF-1.7'), DOCX],
    [zip, 'application/msword'], [Uint8Array.from(OLE.slice(0, 7)), 'application/msword'], [new Uint8Array(), 'application/pdf'], [new Uint8Array(), DOCX],
    [text(`${' '.repeat(SIGNATURE_BYTES)}%PDF-1.7`), 'application/pdf'], [text('<html>'), 'text/html'], [zip, 'constructor']];
  for (const [bytes, mime] of bad) assert.equal(startsLikeType(bytes, mime), false, `${mime} ${bytes.slice(0, 8)}`);
});

test('an uploaded file is opened before it is accepted', async t => {
  Object.assign(process.env, { UPLOAD_SCAN_URL: 'https://scan.invalid/', UPLOAD_SCAN_TOKEN: 'fake', DRIVE_UPLOAD_CLIENT_ID: 'id', DRIVE_UPLOAD_CLIENT_SECRET: 'secret', DRIVE_UPLOAD_REFRESH_TOKEN: 'refresh', DRIVE_UPLOAD_FOLDER_ID: 'folder' });
  const { verifyDriveUpload } = await import('../lib/drive-upload.ts');
  const details = { id: 'file', size: '9', mimeType: 'application/pdf', trashed: false, parents: ['folder'] };
  let content, metadata, ranges;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://oauth2.googleapis.com/')) return Response.json({ access_token: 'access' });
    if (String(url) === 'https://scan.invalid/') return Response.json({ clean: true, detectedMime: 'application/pdf' });
    if (String(url).includes('alt=media') && !options.headers.range) return new Response('%PDF-1.7\n');
    if (!String(url).includes('alt=media')) return Response.json(metadata);
    ranges.push(options.headers.range);
    return content;
  });
  const verify = (body, changed = {}) => { content = body; metadata = { ...details, ...changed }; ranges = []; return verifyDriveUpload('file', 9n, 'application/pdf'); };

  assert.equal(await verify(new Response('%PDF-1.7\n', { status: 206 })), true);
  assert.deepEqual(ranges, [`bytes=0-${SIGNATURE_BYTES - 1}`]);
  assert.equal(await verify(new Response('<html>oops')), false);
  // Range ignored: a 200 with an endless file, in small and in large pieces. Only the start is read, then the download is stopped.
  for (const size of [100, 65_536]) {
    let sent = 0;
    let stopped = false;
    const endless = new ReadableStream({
      pull(controller) { const part = new Uint8Array(size); if (!sent) part.set(text('%PDF-1.7')); sent += size; controller.enqueue(part); },
      cancel() { stopped = true; },
    });
    assert.equal(await verify(new Response(endless, { status: 200 })), true);
    assert.equal(stopped, true);
    assert.ok(sent <= SIGNATURE_BYTES + 3 * size, `${sent} bytes read`);
  }
  // A header split between pieces is still recognised, and an empty answer is not.
  assert.equal(await verify(new Response(new ReadableStream({ start(controller) { controller.enqueue(text('%P')); controller.enqueue(text('DF-1.7')); controller.close(); } }))), true);
  assert.equal(await verify(new Response(null)), false);
  // Somewhere else, or another size: refused without opening it.
  assert.equal(await verify(new Response('%PDF-1.7'), { parents: ['elsewhere'] }), false);
  assert.deepEqual(ranges, []);
  assert.equal(await verify(new Response('%PDF-1.7'), { size: '10' }), false);
  await assert.rejects(verify(new Response('', { status: 500 })), /DRIVE_VERIFY_FAILED/);
});
