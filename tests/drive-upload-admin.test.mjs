import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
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
function fixture({ role = 'ADMIN', signedIn = true, allowed = true, verified = true, count = 0, fail = false, missing = false } = {}) {
  const writes = [];
  const resource = { id: 'r1', uploaderId: 'u1', storageKey: 'file1', sizeBytes: 100n, mimeType: mime, status: 'PENDING', sourceUrl: null };
  const drive = load('lib/drive-upload.ts', { 'server-only': {} });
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
      resource: { create: async ({ data }) => { writes.push(data); return { id: 'r1' }; } },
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
    '@/lib/server/ip-throttle': { allowAsync: async () => allowed },
    '@/lib/prisma': { prisma: db },
    '@/lib/http/read-json-bounded.mjs': { readJsonBounded },
    '@/lib/drive-upload': { ...drive, beginDriveUpload: async () => { if (fail) throw new Error('offline'); return { id: 'file1', url: 'https://www.googleapis.com/upload/test' }; }, verifyDriveUpload: async () => { if (fail) throw new Error('offline'); return verified; } },
  };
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
