/** Only an operator-controlled HTTPS scanner may receive private documents. */
export function scannerConfig(env = process.env) {
  const token = env.UPLOAD_SCAN_TOKEN?.trim();
  const endpoint = env.UPLOAD_SCAN_URL?.trim();
  if (!endpoint || !token) throw new Error('UPLOAD_SCAN_UNAVAILABLE');
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('UPLOAD_SCAN_UNAVAILABLE');
  return { url, token };
}

export async function scanDocument(response, size, mime, config, send = fetch) {
  if (!response.body || !Number.isSafeInteger(size) || size <= 0 || size > 20 * 1024 * 1024) return false;
  const reader = response.body.getReader();
  const bytes = new Uint8Array(size);
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > size) return false;
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (offset !== size) return false;
  const verdict = await send(config.url, {
    method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  if (verdict.status !== 200) throw new Error('UPLOAD_SCAN_UNAVAILABLE');
  const result = await verdict.json();
  return result?.clean === true && result.detectedMime === mime;
}
