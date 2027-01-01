import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as scan from '../lib/files/scan.mjs';
import * as signature from '../lib/files/file-signature.mjs';
import { addressCeiling } from '../lib/server/rate-limit-core.mjs';
import ts from 'typescript';
import { z } from 'zod';
import { ResourceType, ResourceStatus } from '@prisma/client';
import { readJsonBounded } from '../lib/http/read-json-bounded.mjs';

// Execute the actual TypeScript handlers with explicit dependency doubles.
function load(path, deps) {
  const source = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports, require: name => {
      if (!Object.hasOwn(deps, name)) throw new Error('Unexpected dependency: ' + name);
      return deps[name];
    }, URL, URLSearchParams, AbortSignal, BigInt, ...deps.globals,
  }, { filename: path });
  return exports;
}

const mime = 'application/pdf';
const origin = 'https://example.test';
const valid = { semester: 1, subjectName: 'Math', category: ResourceType.NOTE, name: 'notes.pdf', size: 100 };
const context = { params: Promise.resolve({ id: 'r1' }) };
function request(body, method = 'POST', requestOrigin = origin) {
  const req = new Request(origin + '/api/resources', {
    method, headers: { origin: requestOrigin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  req.nextUrl = new URL(req.url);
  return req;
}
function fixture({ role = 'ADMIN', signedIn = true, allowed = true, verified = true, count = 0, fail = false, missing = false, record, liveDrive } = {}) {
  const writes = [];
  const resource = { id: 'r1', uploaderId: 'u1', storageKey: 'file1', sizeBytes: 100n, mimeType: mime, status: 'PENDING', sourceUrl: null, ...record };
  const drive = load('lib/drive-upload.ts', { 'server-only': {}, '@/lib/files/scan.mjs': scan, '@/lib/files/file-signature.mjs': signature });
  const db = {
    resource: {
      count: async () => count,
      findUnique: async () => missing ? null : resource,
      findFirst: async ({ where }) => !missing && where.uploaderId === resource.uploaderId && where.status === resource.status ? resource : null,
      update: async ({ data, select }) => {
        writes.push(data);
        const updated = { ...resource, ...data };
        return select ? Object.fromEntries(Object.keys(select).filter(key => select[key]).map(key => [key, updated[key]])) : updated;
      },
    },
    $transaction: async fn => fn({
      resourceSubmission: { create: async () => ({ id: 'g1' }) },
      resource: { create: async ({ data }) => { writes.push(data); Object.assign(resource, data); return { id: 'r1' }; } },
    }),
  };
  const deps = {
    'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
    '@prisma/client': { ResourceType, ResourceStatus },
    zod: { z },
    '@/lib/auth/current-user': {
      requireAppUser: async () => signedIn ? { ok: true, user: { id: 'u1', role } } : { ok: false, code: 'UNAUTHENTICATED', status: 401 },
      isModerator: user => ['ADMIN', 'MODERATOR'].includes(user.role),
    },
    '@/lib/server/ip-throttle': { limitAddress: async () => allowed ? null : new Response(null, { status: 429 }), limitAccount: async () => null },
    '@/lib/prisma': { prisma: db },
    '@/lib/http/read-json-bounded.mjs': { readJsonBounded },
    '@/lib/drive-upload': liveDrive ?? { ...drive, beginDriveUpload: async () => { if (fail) throw new Error('offline'); return { id: 'file1', url: 'https://www.googleapis.com/upload/test' }; }, verifyDriveUpload: async () => { if (fail) throw new Error('offline'); return verified; } },
  };
  deps['@/lib/http/api'] = load('lib/http/api.ts', {
    ...deps, 'server-only': {}, 'next/headers': {}, globals: { performance },
    '@/lib/server/rate-limit-core.mjs': { addressCeiling },
    '@/lib/observability/figures': {}, '@/lib/observability/telemetry.mjs': {},
    '@/lib/observability/error-reporter': {},
  });
  deps['@/lib/server/notify'] = { audit: async () => {} };
  deps['@/lib/server/vault-index'] = { clearVaultIndex: () => {} };
  return { writes, init: load('app/api/resources/upload/route.ts', deps).POST, verify: load('app/api/resources/upload/[id]/route.ts', deps).POST, patch: load('app/api/resources/[id]/route.ts', deps).PATCH };
}
test('upload initialization validates file type and size', async () => {
  const f = fixture();
  for (const name of ['bad.zip', 'pdf', 'bad.constructor', 'bad.png']) {
    assert.equal((await f.init(request({ ...valid, name }))).status, 400);
  }
  for (const size of [0, 20 * 1024 * 1024 + 1, 1.5]) {
    assert.equal((await f.init(request({ ...valid, size }))).status, 400);
  }
  assert.equal(f.writes.length, 0);
});
test('valid upload creates a pending resource, never an approved one', async () => {
  const f = fixture({ role: 'STUDENT' });
  const res = await f.init(request(valid));
  assert.equal(res.status, 201);
  assert.equal(f.writes[0].status, 'PENDING');
  assert.equal(f.writes[0].uploaderId, 'u1');
  assert.equal(f.writes[0].sizeBytes, 100n);
  assert.match(res.headers.get('cache-control'), /no-store/);
});
test('upload guards reject anonymous, cross-origin, throttled and over-quota requests', async () => {
  for (const [opts, expected, from] of [[{ signedIn: false }, 401], [{ allowed: false }, 429], [{ count: 30 }, 429], [{}, 403, 'https://other.test']]) {
    const f = fixture(opts);
    assert.equal((await f.init(request(valid, 'POST', from))).status, expected);
    assert.equal(f.writes.length, 0);
  }
});
test('Drive initialization outage creates no resource', async () => {
  const f = fixture({ fail: true });
  assert.equal((await f.init(request(valid))).status, 503);
  assert.equal(f.writes.length, 0);
});
test('verification distinguishes missing, incomplete and unavailable uploads', async () => {
  for (const [opts, status] of [[{}, 200], [{ missing: true }, 404], [{ verified: false }, 409], [{ fail: true }, 503], [{ signedIn: false }, 401]]) {
    const f = fixture(opts);
    assert.equal((await f.verify(request({}), context)).status, status);
  }
});
const approval = { action: 'APPROVE', sourceUrl: 'https://drive.google.com/file/d/file1/view' };
test('only admins can approve or reject uploaded files', async () => {
  for (const role of ['STUDENT', 'MODERATOR']) {
    const f = fixture({ role });
    for (const body of [approval, { action: 'REJECT' }]) {
      assert.equal((await f.patch(request(body, 'PATCH'), context)).status, 403);
    }
    assert.equal(f.writes.length, 0);
  }
});
test('admin approval requires verified upload and valid final Drive link', async () => {
  for (const [opts, body, status] of [[{ verified: false }, approval, 409], [{}, { action: 'APPROVE' }, 400], [{}, { ...approval, sourceUrl: 'https://evil.test/file' }, 400], [{ fail: true }, approval, 503]]) {
    const f = fixture(opts);
    assert.equal((await f.patch(request(body, 'PATCH'), context)).status, status);
    assert.equal(f.writes.length, 0);
  }
});
test('admin approval and rejection persist reviewer and status', async () => {
  for (const [body, status] of [[approval, 'APPROVED'], [{ action: 'REJECT', rejectionNote: 'Wrong subject' }, 'REJECTED']]) {
    const f = fixture();
    assert.equal((await f.patch(request(body, 'PATCH'), context)).status, 200);
    assert.equal(f.writes[0].status, status);
    assert.equal(f.writes[0].reviewerId, 'u1');
    assert.equal(f.writes[0].rejectionNote, body.rejectionNote ?? null);
  }
});

/** Opt in only with a disposable Drive folder. The database and accounts stay isolated. */
test('live Google Drive upload, verification and admin decision', {
  skip: process.env.RUN_LIVE_DRIVE !== '1' && 'requires RUN_LIVE_DRIVE=1 and Drive credentials',
}, async () => {
  for (const key of ['CLIENT_ID', 'CLIENT_SECRET', 'REFRESH_TOKEN', 'FOLDER_ID']) {
    assert.ok(process.env['DRIVE_UPLOAD_' + key], 'Missing DRIVE_UPLOAD_' + key);
  }
  const drive = load('lib/drive-upload.ts', {
    'server-only': {}, '@/lib/files/scan.mjs': scan, '@/lib/files/file-signature.mjs': signature,
    globals: { fetch, process },
  });
  const student = fixture({ role: 'STUDENT', liveDrive: drive });
  // Single blank page, including the PDF cross-reference table.
  const bytes = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> >>\nendobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n203\n%%EOF\n");
  const init = await student.init(request({ ...valid, name: 'drive-check-' + Date.now() + '.pdf', size: bytes.length }));
  assert.equal(init.status, 201);
  const { url } = await init.json();
  const { storageKey } = student.writes[0];
  assert.ok(storageKey);
  try {
    assert.equal((await student.verify(request({}), context)).status, 409);
    const upload = await fetch(url, {
      method: 'PUT', headers: { 'Content-Type': mime }, body: bytes,
      signal: AbortSignal.timeout(30000), redirect: 'error',
    });
    assert.ok(upload.ok, 'Drive PUT failed with HTTP ' + upload.status);
    assert.equal((await student.verify(request({}), context)).status, 200);
    assert.equal(await drive.verifyDriveUpload(storageKey, BigInt(bytes.length + 1), mime), false);
    const body = { action: 'APPROVE', sourceUrl: 'https://drive.google.com/file/d/' + storageKey + '/view' };
    assert.equal((await student.patch(request(body, 'PATCH'), context)).status, 403);
    const admin = fixture({ liveDrive: drive, record: student.writes[0] });
    const result = await admin.patch(request(body, 'PATCH'), context);
    assert.equal(result.status, 200);
    assert.equal(admin.writes[0].status, 'APPROVED');
    assert.equal(admin.writes[0].sourceUrl, body.sourceUrl);
  } finally {
    await drive.deleteDriveUpload(storageKey);
    assert.equal(await drive.verifyDriveUpload(storageKey, BigInt(bytes.length), mime), false);
  }
});

test('a lost PUT response never deletes a verified or uncertain Drive upload', async () => {
  for (const [result, cleanup, accepted] of [
    [{ ok: true, data: { verified: true } }, false, true],
    [{ ok: false, status: 503 }, false, false],
    [{ ok: false, status: 409, error: 'UPLOAD_NOT_VERIFIED' }, true, false],
  ]) {
    const calls = [];
    const { transferToDrive } = load('lib/client/drive-transfer.ts', {
      globals: { fetch: async () => { throw new TypeError('Failed to fetch'); } },
      './request': { request: async (url, options) => {
        calls.push([options.method, url]);
        return options.method === 'DELETE' ? { ok: true } : result;
      } },
    });
    const problem = await transferToDrive(new Blob(['%PDF-']), { id: 'r1', url: 'https://www.googleapis.com/upload/test', mime });
    assert.equal(problem === null, accepted);
    const expected = [['POST', '/api/resources/upload/r1']];
    if (cleanup) expected.push(['DELETE', '/api/resources/r1']);
    assert.deepEqual(calls, expected);
  }
});
