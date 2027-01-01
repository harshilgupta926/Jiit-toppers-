import 'server-only';
import { scannerConfig, scanDocument } from '@/lib/files/scan.mjs';

import { SIGNATURE_BYTES, readStart, startsLikeType } from '@/lib/files/file-signature.mjs';

export const MAX_RESOURCE_BYTES = 20 * 1024 * 1024;
const allowed: Record<string, string> = {
  pdf: 'application/pdf', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function resourceMime(name: string) {
  const extension = name.includes('.') ? name.split('.').pop()?.toLowerCase() ?? '' : '';
  return Object.prototype.hasOwnProperty.call(allowed, extension) ? allowed[extension] : null;
}

async function token() {
  const { DRIVE_UPLOAD_CLIENT_ID, DRIVE_UPLOAD_CLIENT_SECRET, DRIVE_UPLOAD_REFRESH_TOKEN } = process.env;
  if (!DRIVE_UPLOAD_CLIENT_ID || !DRIVE_UPLOAD_CLIENT_SECRET || !DRIVE_UPLOAD_REFRESH_TOKEN) throw new Error('DRIVE_NOT_CONFIGURED');
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({ client_id: DRIVE_UPLOAD_CLIENT_ID, client_secret: DRIVE_UPLOAD_CLIENT_SECRET, refresh_token: DRIVE_UPLOAD_REFRESH_TOKEN, grant_type: 'refresh_token' }),
  });
  if (!response.ok) throw new Error('DRIVE_AUTH_FAILED');
  const data = await response.json();
  if (typeof data.access_token !== 'string') throw new Error('DRIVE_AUTH_FAILED');
  return data.access_token as string;
}

export async function beginDriveUpload(name: string, mime: string, size: number) {
  scannerConfig();
  const folder = process.env.DRIVE_UPLOAD_FOLDER_ID;
  if (!folder) throw new Error('DRIVE_NOT_CONFIGURED');
  const authorization = 'Bearer ' + await token();
  const ids = await fetch('https://www.googleapis.com/drive/v3/files/generateIds?count=1&space=drive', { headers: { authorization }, cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (!ids.ok) throw new Error('DRIVE_ID_FAILED');
  const { ids: generated } = await ids.json();
  const id = generated?.[0];
  if (typeof id !== 'string') throw new Error('DRIVE_ID_FAILED');
  const response = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true', {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(15000),
    headers: { authorization, 'Content-Type': 'application/json', 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(size) },
    body: JSON.stringify({ id, name, mimeType: mime, parents: [folder] }),
  });
  const url = response.headers.get('location');
  if (!response.ok || !url || new URL(url).origin !== 'https://www.googleapis.com') throw new Error('DRIVE_UPLOAD_INIT_FAILED');
  return { id: id as string, url };
}

/** Whether the file is in the upload folder, whole, and is the kind of file it says it is. */
export async function verifyDriveUpload(id: string, expectedSize: bigint, mime: string) {
  const file = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?supportsAllDrives=true';
  const authorization = 'Bearer ' + await token();
  const response = await fetch(file + '&fields=id,size,mimeType,parents,trashed', {
    headers: { authorization }, cache: 'no-store', signal: AbortSignal.timeout(15000),
  });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error('DRIVE_VERIFY_FAILED');
  const data = await response.json();
  const uploaded = data.id === id && data.size === expectedSize.toString() && data.mimeType === mime && data.trashed === false && Array.isArray(data.parents) && data.parents.includes(process.env.DRIVE_UPLOAD_FOLDER_ID);
  if (!uploaded) return false;

  // Drive repeats the type the browser claimed, so look at how the file really begins.
  const start = await fetch(file + '&alt=media', {
    headers: { authorization, range: `bytes=0-${SIGNATURE_BYTES - 1}` }, cache: 'no-store', signal: AbortSignal.timeout(15000),
  });
  if (!start.ok) throw new Error('DRIVE_VERIFY_FAILED');
  if (!startsLikeType(await readStart(start), mime)) return false;
  const config = scannerConfig();
  const media = await fetch(file + '&alt=media', {
    headers: { authorization }, cache: 'no-store', signal: AbortSignal.timeout(20000),
  });
  if (media.status !== 200) throw new Error('DRIVE_VERIFY_FAILED');
  return scanDocument(media, Number(expectedSize), mime, config);
}

export async function deleteDriveUpload(id: string) {
  const response = await fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?supportsAllDrives=true', {
    method: 'DELETE', headers: { authorization: 'Bearer ' + await token() }, cache: 'no-store', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok && response.status !== 404) throw new Error('DRIVE_DELETE_FAILED');
}
