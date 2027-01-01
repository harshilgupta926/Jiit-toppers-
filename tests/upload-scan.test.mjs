import test from 'node:test';
import assert from 'node:assert/strict';
import { scannerConfig, scanDocument } from '../lib/files/scan.mjs';

test('scanner requires a private HTTPS configuration', () => {
  assert.throws(() => scannerConfig({}));
  assert.throws(() => scannerConfig({UPLOAD_SCAN_URL:'http://example.invalid', UPLOAD_SCAN_TOKEN:'test'}));
});
test('only complete documents with matching clean verdicts pass', async () => {
  const check = (size, clean, detectedMime) => scanDocument(new Response('abc'), size, 'application/pdf', {}, async (_, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(new TextDecoder().decode(options.body), 'abc');
    return Response.json({clean, detectedMime});
  });
  assert.equal(await check(3,true,'application/pdf'),true);
  assert.equal(await check(3,false,'application/pdf'),false);
  assert.equal(await check(3,true,'application/zip'),false);
  for (const size of [2,4]) assert.equal(await check(size,true,'application/pdf'),false);
  await assert.rejects(scanDocument(new Response('abc'),3,'application/pdf',{},async () => new Response(null,{status:503})));
});
