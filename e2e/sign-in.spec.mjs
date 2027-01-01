import { createHmac } from 'node:crypto';
import { expect } from '@playwright/test';
import { db, expectNoSideScroll, signIn, test, watchForErrors } from './helpers.mjs';

test.afterAll(() => db.$disconnect());

/** Presses the button and reads what this site would send to Google. The real Google is never opened. */
async function goToGoogle(page, next) {
  await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
  // A fresh visit includes the real opening animation. Wait for it to finish.
  await expect(page.locator('.intro-screen')).toBeHidden();
  await expectNoSideScroll(page);
  const google = page.getByRole('link', { name: 'Continue with Google' });
  await expect(google).toBeVisible();
  // Scroll as a visitor would, then still verify that neither the header nor the
  // bottom navigation covers either edge of the button, including after errors.
  await google.evaluate(link => link.scrollIntoView({ block: 'center', inline: 'nearest' }));
  await expect.poll(() => google.evaluate(link => {
    const { left, width, top, bottom } = link.getBoundingClientRect();
    return [top + 3, bottom - 3].every(y => link.contains(document.elementFromPoint(left + width / 2, y)));
  })).toBe(true);
  let sent;
  await page.route('**/api/sign-in/google?*', async route => {
    const response = await route.fetch({ maxRedirects: 0 });
    sent = new URL(response.headers().location);
    await route.fulfill({ status: 200, contentType: 'text/html', headers: { 'set-cookie': response.headers()['set-cookie'] }, body: '<h1>Google</h1>' });
  }, { times: 1 });
  await google.click();
  await expect(page.getByRole('heading', { name: 'Google', exact: true })).toBeVisible();
  expect(sent.origin).toBe('https://accounts.google.com');
  return sent.searchParams;
}

/** The address Google sends the student back to. */
function comeBack(sent, { email, name = 'E2E Google Student', state = sent.get('state'), nonce = sent.get('nonce') }) {
  const code = `signin-${Buffer.from(JSON.stringify({ email, name, nonce, challenge: sent.get('code_challenge') })).toString('base64url')}`;
  return `/api/classroom/callback?${new URLSearchParams({ state, code })}`;
}

test('a student signs in with Google and lands on the page they wanted', async ({ page }, info) => {
  const problems = watchForErrors(page);
  const email = `e2e-google-${info.project.name}@mail.jiit.ac.in`;
  const sent = await goToGoogle(page, '/vault?tab=pyqs');
  expect(sent.get('scope')).toBe('openid email profile');
  expect(new URL(sent.get('redirect_uri')).pathname).toBe('/api/classroom/callback');

  const back = comeBack(sent, { email });
  await page.goto(back);
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe('/vault?tab=pyqs');
  const me = await (await page.request.get('/api/me')).json();
  expect(me.user).toMatchObject({ email, name: 'E2E Google Student' });
  await page.reload();
  expect((await page.request.get('/api/me')).status()).toBe(200);

  // The same return address is worthless a second time.
  await page.context().clearCookies();
  await page.goto(back);
  await expect(page.getByText('That sign-in took too long.')).toBeVisible();
  expect((await page.request.get('/api/me')).status()).toBe(401);
  expect(problems).toEqual([]);
});

test('a return that does not match the attempt never signs anyone in', async ({ page }, info) => {
  const email = `e2e-forged-${info.project.name}@mail.jiit.ac.in`;
  let sent = await goToGoogle(page, '/dashboard');
  await page.goto(comeBack(sent, { email, state: 'signin.someone-elses' }));
  await expect(page.getByText('That sign-in took too long.')).toBeVisible();

  sent = await goToGoogle(page, '/dashboard');
  await page.goto(comeBack(sent, { email, nonce: 'someone-elses' }));
  await expect(page.getByText('Google sign-in didn’t go through.')).toBeVisible();

  sent = await goToGoogle(page, '/dashboard');
  await page.goto(`/api/classroom/callback?${new URLSearchParams({ state: sent.get('state'), error: 'access_denied' })}`);
  await expect(page.getByText('Google sign-in was cancelled.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible();

  expect((await page.request.get('/api/me')).status()).toBe(401);
  expect(await db.user.count({ where: { email } })).toBe(0);
  const away = await page.request.get('/api/sign-in/google?next=https://evil.example', { maxRedirects: 0 });
  expect(new URL(away.headers().location).hostname).toBe('accounts.google.com');
  for (const path of ['sign-up/email', 'sign-in/email']) expect((await page.request.post(`/api/auth/${path}`, { data: {} })).status()).toBe(403);
});

function totp(secret) {
  const bits = [...secret.replace(/=+$/, '')].map(char => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = createHmac('sha1', key).update(step).digest();
  return String((hash.readUInt32BE(hash[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
}

test('two-factor login keeps the account shut until the second code is entered', async ({ page, baseURL }, info) => {
  const email = `e2e-2fa-${info.project.name}@mail.jiit.ac.in`;
  await signIn(page, email, '/account');
  const post = data => page.request.post('/api/auth/2fa', { headers: { origin: baseURL }, data });
  const { secret } = await (await post({ action: 'enroll' })).json();
  const on = await (await post({ action: 'verify', code: totp(secret) })).json();
  expect(on.enabled).toBe(true);
  expect((await page.request.get('/api/me')).status()).toBe(200);
  expect(await (await page.request.get('/api/me/sync')).text()).not.toContain(secret);
  expect(await (await page.request.get('/api/settings/export')).text()).not.toContain(secret);

  // Another device: the email code alone is not enough.
  await page.context().clearCookies();
  await signIn(page, email, '/account');
  await expect(page.getByRole('heading', { name: 'One more step' })).toBeVisible();
  await expectNoSideScroll(page);
  for (const path of ['/api/me', '/api/me/sync', '/api/settings/export', '/api/auth/2fa']) expect((await page.request.get(path)).status(), path).toBe(403);
  expect((await post({ action: 'disable', code: totp(secret) })).status()).toBe(403);

  await page.getByLabel('Two-factor code').fill('000000');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('That code didn’t match.')).toBeVisible();
  await page.getByLabel('Two-factor code').fill(on.recoveryCode);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByLabel('Display name')).toBeVisible();
  expect((await page.request.get('/api/me')).status()).toBe(200);
});

test('a wrong code and a busy sign-in are explained, and the right code still works', async ({ page }, info) => {
  await page.goto('/sign-in?next=/dashboard');
  await page.getByRole('textbox', { name: /email/i }).fill(`e2e-typo-${info.project.name}@mail.jiit.ac.in`);
  const send = page.getByRole('button', { name: 'Email me a sign-in code' });
  const sending = '**/api/auth/email-otp/send-verification-otp';
  await page.route(sending, route => route.fulfill({ status: 429, json: { error: 'RATE_LIMITED' } }));
  await send.click();
  await expect(page.getByText('Sign-in emails are busy right now.')).toBeVisible();
  await page.unroute(sending);

  await send.click();
  await page.getByLabel(/code from the email/i).fill('111111');
  await page.getByRole('button', { name: 'Sign in with code' }).click();
  await expect(page.getByText('That code is wrong or has expired.')).toBeVisible();
  await page.getByLabel(/code from the email/i).fill('424242');
  await page.getByRole('button', { name: 'Sign in with code' }).click();
  await page.waitForURL('**/dashboard');
});
