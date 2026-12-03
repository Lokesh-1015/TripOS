// Mobile review fixes: compact trip bar, full-height chat, ongoing trips, over-budget, one mobile nav,
// Explore filters sheet, empty states, notifications sheet, 16px fields and People on a phone.
import { expect, test, type Browser, type Page } from '@playwright/test';

const stamp = Date.now().toString(36);
const PASSWORD = 'correct-horse';
const PHONE = { width: 372, height: 800 };
let n = 0;

async function newUser(browser: Browser, first: string, viewport = PHONE) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/signup');
  await page.getByTestId('signup-name-input').fill(`${first} Tester`);
  await page.getByTestId('signup-email-input').fill(`${first.toLowerCase()}-r5-${stamp}-${n++}@example.test`);
  await page.getByTestId('signup-password-input').fill(PASSWORD);
  await page.getByTestId('signup-submit-button').click();
  await page.getByTestId('onboarding-next-button').click();
  await page.getByTestId('onboarding-finish-button').click();
  await page.getByTestId('onboarding-friends-skip').click();
  await page.getByTestId('dashboard-welcome').waitFor();
  const me = (await (await page.request.get('/api/state')).json()).user.id as string;
  return { page, context, errors, me };
}

/** A date relative to today, as the app's local calendar sees it. */
const day = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

async function newTrip(page: Page, over: Record<string, unknown> = {}) {
  const id = `trip-r5-${stamp}-${n++}`;
  const res = await page.request.post('/api/trips', { data: { id, name: 'Vrindavan', destination: 'Vrindavan', cover: 'https://images.unsplash.com/photo-1597167231350-d057a45dc868', startDate: day(-3), endDate: day(1), budget: 40000, ...over } });
  expect(res.status()).toBe(201);
  return { id, joinCode: (await res.json()).joinCode as string };
}

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('an ongoing trip says which day it is, skips the prep list and opens Plan on today', async ({ browser }) => {
  const { page, context, errors } = await newUser(browser, 'Ongoing');
  const trip = await newTrip(page);
  await page.goto(`/app/trips/${trip.id}`);
  await expect(page.getByTestId('trip-header-today')).toHaveText('Day 4 of 5');
  await expect(page.getByTestId('getting-started')).toHaveCount(0);
  await page.goto('/app');
  await expect(page.getByTestId('dashboard-today')).toHaveText('Day 4');
  await page.goto(`/app/trips/${trip.id}/itinerary`);
  await expect(page.getByText(/^Day 4 ·/)).toBeVisible();
  expect(errors).toEqual([]);
  await context.close();
});

test('on a phone, only Overview has the big trip header; other tabs get a short sticky bar', async ({ browser }) => {
  const { page, context, errors } = await newUser(browser, 'Header');
  const trip = await newTrip(page);
  await page.goto(`/app/trips/${trip.id}`);
  const header = page.getByTestId('trip-header');
  expect((await header.boundingBox())!.height).toBeGreaterThan(180);
  for (const tab of ['itinerary', 'expenses', 'chat', 'map']) {
    await page.goto(`/app/trips/${trip.id}/${tab}`);
    await expect(header).toHaveAttribute('data-compact', 'true');
    expect((await header.boundingBox())!.height, tab).toBeLessThanOrEqual(64);
    await expect(page.getByTestId('trip-compact-dates')).toContainText('Day 4 of 5');
    expect(await sideways(page), tab).toBeLessThanOrEqual(0);
  }
  // Desktop is unchanged.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/app/trips/${trip.id}/expenses`);
  expect((await header.boundingBox())!.height).toBeGreaterThan(180);
  expect(errors).toEqual([]);
  await context.close();
});

test('chat fills a phone screen with the message box above the bar, and attachments behind one +', async ({ browser }) => {
  const { page, context, errors } = await newUser(browser, 'Chatty');
  const trip = await newTrip(page);
  await page.goto(`/app/trips/${trip.id}/chat`);
  const input = page.getByTestId('chat-message-input');
  await expect(input).toBeVisible();
  const box = (await input.boundingBox())!;
  const bar = (await page.getByTestId('trip-mobile-bar').boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
  expect(box.width).toBeGreaterThan(180);
  await expect(page.getByTestId('chat-location-button')).toBeHidden();
  await page.getByTestId('chat-attach-menu-button').click();
  for (const id of ['image', 'file', 'poll']) await expect(page.getByTestId(`chat-attach-menu-${id}`)).toBeVisible();
  await page.getByTestId('chat-attach-menu-poll').click();
  await expect(page.getByTestId('new-poll-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await input.fill('Hello from a phone');
  await page.getByTestId('chat-send-button').click();
  await expect(page.locator('[data-testid^="chat-message-"]').filter({ hasText: 'Hello from a phone' })).toBeVisible();
  expect(errors).toEqual([]);
  await context.close();
});

test('spending over budget turns red and says by how much', async ({ browser }) => {
  const { page, context, me } = await newUser(browser, 'Spender');
  const trip = await newTrip(page, { budget: 40000 });
  await page.request.put(`/api/trips/${trip.id}/expenses/exp-r5-${stamp}`, { data: { title: 'Homestay', amount: 120000, category: 'stay', paidBy: me, date: day(-2), splitType: 'equal', shares: [{ memberId: me, amount: 120000 }] } });
  await page.goto(`/app/trips/${trip.id}/expenses`);
  await expect(page.getByTestId('expenses-budget-bar-over')).toHaveText('₹80,000 over');
  await expect(page.getByTestId('expenses-budget-bar').getByRole('progressbar').locator('div')).toHaveClass(/bg-destructive/);
  await expect(page.getByTestId('expenses-remaining')).toHaveText('₹80,000 over');
  await page.goto('/app');
  await expect(page.getByTestId('dashboard-budget-bar-over')).toHaveText('₹80,000 over');
  await context.close();
});

test('phones navigate with the bottom bar and More only, with one name per page', async ({ browser }) => {
  const { page, context } = await newUser(browser, 'Navvy');
  await expect(page.getByTestId('mobile-menu-button')).toHaveCount(0);
  await expect(page.getByTestId('header-account-menu-button')).toBeVisible();
  await page.getByTestId('mobile-nav-more').click();
  await expect(page.getByTestId('mobile-more-documents')).toHaveText('Documents');
  await page.getByTestId('mobile-more-documents').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Documents');
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByTestId('nav-home')).toBeVisible();
  await expect(page.getByTestId('nav-documents')).toBeVisible();
  await context.close();
});

test('Explore on a phone shows trips straight away, with the filters in a sheet', async ({ browser }) => {
  const { page, context } = await newUser(browser, 'Explorer');
  await page.goto('/app/explore');
  await expect(page.getByTestId('explore-destination')).toBeVisible();
  await expect(page.getByTestId('explore-month')).toHaveCount(0);
  await page.getByTestId('explore-filters-button').click();
  await expect(page.getByTestId('explore-filters-sheet')).toBeVisible();
  await page.getByTestId('explore-available').click();
  await page.getByTestId('explore-filters-done').click();
  await expect(page.getByTestId('explore-filters-button')).toHaveText(/Filters \(1\)/);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await context.close();
});

test('empty tasks and memories offer the right first step', async ({ browser }) => {
  const { page, context } = await newUser(browser, 'Empty');
  await expect(page.getByTestId('dashboard-summary-tasks')).toContainText('No tasks yet');
  const past = await newTrip(page, { startDate: day(-10), endDate: day(-6) });
  await page.goto(`/app/trips/${past.id}`);
  await expect(page.getByTestId('overview-tasks-empty')).toContainText('No tasks yet');
  await expect(page.getByTestId('overview-add-task')).toBeVisible();
  await page.goto(`/app/trips/${past.id}/memories`);
  await expect(page.getByTestId('memories-replay-link')).toHaveCount(0);
  await expect(page.getByTestId('memories-empty-add')).toBeVisible();
  await context.close();
});

test('phone fields use 16px text, notifications open full screen, and People fits the screen', async ({ browser }) => {
  const owner = await newUser(browser, 'Owner');
  const friend = await newUser(browser, 'Friendwithaverylongname');
  const trip = await newTrip(owner.page);
  await friend.page.request.post(`/api/invites/${trip.joinCode}/accept`);
  const page = owner.page;
  await page.goto('/app/trips');
  expect(await page.getByTestId('trips-search-input').evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px');
  await page.getByTestId('notifications-bell-button').click();
  const panel = (await page.getByTestId('notifications-panel').boundingBox())!;
  expect(panel.width).toBeGreaterThanOrEqual(PHONE.width - 1);
  await page.keyboard.press('Escape');
  await page.goto('/app/people');
  await expect(page.getByTestId('people-co-travellers')).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await owner.context.close();
  await friend.context.close();
});
