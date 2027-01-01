import { expect } from '@playwright/test';
import { db, test, signIn, expectNoSideScroll } from './helpers.mjs';
import { randomUUID } from 'node:crypto';

test.afterAll(() => db.$disconnect());

test('compact home retains the original interactive mascot and academic shortcuts', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/');
  const mascot = page.getByRole('button', { name: /Topper. Tap for the next tip/ });
  await expect(mascot.locator('svg')).toBeVisible();
  await expect(page.locator('.stage-bubble')).toBeVisible();
  await expect(page.locator('.world-canvas, .world .festival-canvas, .launch-stage .festival-canvas')).toHaveCount(0);
  await expect(mascot).toHaveAttribute('data-mood', 'idle');
  await mascot.click();
  await expect(mascot).not.toHaveAttribute('data-mood', 'idle');
  await mascot.dblclick();
  await expect(page.getByRole('button', { name: 'Close Topper, the assistant' }).locator('svg')).toBeVisible();
  await page.getByRole('button', { name: 'Close Topper, the assistant' }).click();
  // Compact screens expose these shortcuts in the main dock rather than the
  // duplicate home-launch dock, which is deliberately hidden at this width.
  const dock = page.getByRole('navigation', { name: 'Main dock navigation' });
  for (const [name, href] of [['Portal', '/portal'], ['Timetable', '/timetable']]) {
    const shortcut = dock.getByRole('link', { name, exact: true });
    await expect(shortcut).toBeVisible();
    await expect(shortcut).toHaveAttribute('href', href);
  }
  await expectNoSideScroll(page);
});

test('students can find unanswered threads, quote a reply and see approved contributions', async ({ page }) => {
  test.setTimeout(90_000);
  const token = randomUUID().slice(0, 12);
  const email = 'contributor-' + token + '@mail.jiit.ac.in';
  await signIn(page, email, '/community');
  const { id } = await db.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  const title = 'Campus help ' + token;
  const thread = await db.discussion.create({ data: { authorId: id, category: 'QUESTION', title, body: 'Where is the lab?' } });
  try {
    const filter = '/community?sort=unreplied&q=' + token;
    await page.goto(filter);
    await expect(page.getByRole('link', { name: title })).toBeVisible();
    await db.discussionReply.create({ data: { authorId: id, discussionId: thread.id, body: 'Check the ground floor.' } });
    await page.reload();
    await expect(page.getByText('No threads waiting for a first reply')).toBeVisible();
    await page.goto('/community/' + thread.id);
    const field = page.getByLabel('Your reply');
    await field.fill('Thank you!');
    await page.getByRole('button', { name: 'Quote reply' }).click();
    await expect(field).toHaveValue(/Check the ground floor\.\n\nThank you!$/);
    await db.resource.createMany({ data: ['APPROVED','PENDING','REJECTED'].map(status => ({
      title, type: 'NOTE', status, uploaderId: id,
    })) });
    await page.goto('/vault');
    await expect(page.getByText('Your contributions · 1 this month · 1 all time')).toBeVisible();
    await page.goto('/community/u/' + id);
    await expect(page.getByText('Contributor', { exact: true })).toBeVisible();
  } finally {
    await db.resource.deleteMany({ where: { uploaderId: id, title } });
    await db.discussion.delete({ where: { id: thread.id } });
  }
});
