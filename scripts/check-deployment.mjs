import { PrismaClient } from '@prisma/client';
import { scannerConfig } from '../lib/files/scan.mjs';

if (process.argv.includes("--production-only") && process.env.VERCEL_ENV !== "production") process.exit(0);
const db = new PrismaClient();
try {
  const [role] = await db.$queryRaw`
    SELECT current_user = 'jt_web' AND NOT rolsuper AND NOT rolbypassrls
      AND pg_has_role(current_user, 'jt_site', 'MEMBER')
      AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
        WHERE n.nspname='public' AND c.relkind IN ('r','p') AND pg_has_role(current_user,c.relowner,'MEMBER'))
      AS limited FROM pg_roles WHERE rolname=current_user`;
  if (!role?.limited) throw new Error();
  console.log('Runtime database role verified');
  const url = new URL(process.env.UPSTASH_REDIS_REST_URL);
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!token || url.protocol !== 'https:') throw new Error();
  const ping = await fetch(url, { method:'POST', redirect:'error', signal:AbortSignal.timeout(5000),
    headers:{ Authorization:'Bearer ' + token, 'Content-Type':'application/json' }, body:JSON.stringify(['PING']) });
  if (!ping.ok || (await ping.json()).result !== 'PONG') throw new Error();
  console.log('Shared Redis reachable');
  if (process.env.DRIVE_UPLOAD_FOLDER_ID) scannerConfig();
  console.log('Upload configuration checked');
} catch {
  console.error('Deployment check failed. Verify jt_web privileges, shared Redis and upload scanner settings.');
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
