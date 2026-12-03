// Phone bottom bar with "More", an overview-only home page, and editing, stopping and deleting polls.
import { expect, test, type Browser } from '@playwright/test';

const stamp = Date.now().toString(36);
const PASSWORD = 'correct-horse';
let n = 0;

async function newUser(browser: Browser, first: string, viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/signup');
  await page.getByTestId('signup-name-input').fill(`${first} Tester`);
  await page.getByTestId('signup-email-input').fill(`${first.toLowerCase()}-r4-${stamp}-${n++}@example.test`);
  await page.getByTestId('signup-password-input').fill(PASSWORD);
  await page.getByTestId('signup-submit-button').click();
  await page.getByTestId('onboarding-next-button').click();
  await page.getByTestId('onboarding-finish-button').click();
  await page.getByTestId('onboarding-friends-skip').click();
  await page.getByTestId('dashboard-welcome').waitFor();
  return { page, context, errors };
}

async function newTrip(page: import('@playwright/test').Page, name = 'Goa Long Weekend') {
  const id = `trip-r4-${stamp}-${n++}`;
  const res = await page.request.post('/api/trips', { data: { id, name, destination: 'Goa', cover: 'https://images.unsplash.com/photo-1597167231350-d057a45dc868', startDate: '2030-03-01', endDate: '2030-03-04', budget: 50000 } });
  expect(res.status()).toBe(201);
  return { id, joinCode: (await res.json()).joinCode as string };
}

async function poll(page: import('@playwright/test').Page, tripId: string, question: string) {
  const id = `poll-r4-${stamp}-${n++}`;
  const a = `o-r4-${stamp}-${n++}`, b = `o-r4-${stamp}-${n++}`;
  expect((await page.request.put(`/api/trips/${tripId}/polls/${id}`, { data: { question, category: 'activity', options: [{ id: a, label: 'Yes' }, { id: b, label: 'No' }] } })).status()).toBe(200);
  return { id, a, b };
}

test('phones get Home, Trips, Create, Explore and More in the bottom bar', async ({ browser }) => {
  const { page, context, errors } = await newUser(browser, 'Phone', { width: 390, height: 844 });
  const bar = page.getByTestId('mobile-bottom-nav');
  await expect(bar).toBeVisible();
  for (const id of ['mobile-nav-home', 'mobile-nav-trips', 'mobile-nav-create', 'mobile-nav-explore', 'mobile-nav-more']) await expect(page.getByTestId(id)).toBeVisible();
  await page.getByTestId('mobile-nav-explore').click();
  await expect(page).toHaveURL(/\/app\/explore/);
  await page.getByTestId('mobile-nav-more').click();
  const sheet = page.getByTestId('mobile-more-sheet');
  await expect(sheet).toBeVisible();
  for (const label of ['feed', 'people', 'expenses', 'tasks', 'memories', 'documents', 'settings', 'help']) await expect(page.getByTestId(`mobile-more-${label}`)).toBeVisible();
  await page.getByTestId('mobile-more-tasks').click();
  await expect(page).toHaveURL(/\/app\/tasks/);
  await expect(sheet).toHaveCount(0);
  // Pages fit the screen: nothing scrolls sideways.
  for (const path of ['/app', '/app/expenses', '/app/settings', '/app/explore']) {
    await page.goto(path);
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0);
  }
  expect(errors).toEqual([]);
  await context.close();
});

test('home shows an overview, and each part opens its own page', async ({ browser }) => {
  const { page, context, errors } = await newUser(browser, 'Home');
  await expect(page.getByTestId('dashboard-explore-button')).toHaveText(/Explore/);
  await expect(page.getByText('Get inspired')).toHaveCount(0);
  const trip = await newTrip(page);
  const me = (await (await page.request.get('/api/state')).json()).user.id;
  await page.request.put(`/api/trips/${trip.id}/tasks/task-r4-${stamp}`, { data: { title: 'Book cabs', assignee: me, due: '2030-02-20', priority: 'high' } });
  await page.reload();
  const summary = page.getByTestId('dashboard-summary');
  await expect(summary).toBeVisible();
  await expect(page.getByTestId('dashboard-summary-tasks')).toContainText('1 open');
  await expect(page.getByTestId('dashboard-summary-expenses')).toContainText('None yet');
  // No detailed lists on the home page any more.
  await expect(page.locator('[data-testid^="dashboard-expense-"]')).toHaveCount(0);
  await expect(page.locator('[data-testid^="dashboard-task-complete-"]')).toHaveCount(0);
  for (const [tile, url] of [['dashboard-summary-expenses', /\/app\/expenses$/], ['dashboard-summary-tasks', /\/app\/tasks$/], ['dashboard-summary-memories', /\/app\/memories$/], ['dashboard-summary-documents', /\/app\/documents$/]] as const) {
    await page.goto('/app');
    await page.getByTestId(tile).click();
    await expect(page).toHaveURL(url);
  }
  // The trip overview's numbers open their tabs too.
  await page.goto(`/app/trips/${trip.id}`);
  await page.getByTestId('overview-stat-tasks-link').click();
  await expect(page).toHaveURL(new RegExp(`/app/trips/${trip.id}/tasks$`));
  expect(errors).toEqual([]);
  await context.close();
});

test('a poll can be edited, stopped and deleted by its creator or an admin, and by nobody else', async ({ browser }) => {
  const owner = await newUser(browser, 'Owner');
  const member = await newUser(browser, 'Member');
  const other = await newUser(browser, 'Other');
  const trip = await newTrip(owner.page, 'Poll Trip');
  for (const u of [member, other]) expect((await u.page.request.post(`/api/invites/${trip.joinCode}/accept`)).status()).toBe(200);
  const mine = await poll(member.page, trip.id, 'Rent scooters?');
  await owner.page.request.post(`/api/trips/${trip.id}/polls/${mine.id}/vote`, { data: { optionId: mine.a } });

  // Another member sees no controls on it.
  await other.page.goto(`/app/trips/${trip.id}`);
  await expect(other.page.getByTestId(`poll-card-${mine.id}`)).toBeVisible();
  await expect(other.page.getByTestId(`poll-menu-${mine.id}`)).toHaveCount(0);

  // The creator edits it: the vote on the option that stays is kept.
  const p = member.page;
  await p.goto(`/app/trips/${trip.id}`);
  await p.getByTestId(`poll-menu-${mine.id}`).click();
  await p.getByTestId(`poll-edit-${mine.id}`).click();
  await expect(p.getByTestId('edit-poll-question-input')).toHaveValue('Rent scooters?');
  await p.getByTestId('edit-poll-question-input').fill('Rent scooters for all four days?');
  await p.getByTestId('edit-poll-option-input-0').fill('Yes, all four');
  await p.getByTestId('edit-poll-add-option-button').click();
  await p.getByTestId('edit-poll-option-input-2').fill('Only two days');
  await p.getByTestId('edit-poll-save-button').click();
  await expect(p.getByTestId(`poll-question-${mine.id}`)).toHaveText('Rent scooters for all four days?');
  await expect(p.getByTestId(`poll-option-votes-${mine.a}`)).toHaveText('1');
  await other.page.reload();
  await expect(other.page.getByTestId(`poll-question-${mine.id}`)).toHaveText('Rent scooters for all four days?');

  // The creator stops voting; then nobody can vote.
  await p.getByTestId(`poll-menu-${mine.id}`).click();
  await p.getByTestId(`poll-toggle-close-${mine.id}`).click();
  await expect(p.getByTestId(`poll-card-${mine.id}`)).toContainText(/closed/i);
  await expect.poll(async () => (await other.page.request.post(`/api/trips/${trip.id}/polls/${mine.id}/vote`, { data: { optionId: mine.b } })).status()).toBe(409);

  // An admin (the owner) can delete someone else's poll.
  await owner.page.goto(`/app/trips/${trip.id}`);
  await owner.page.getByTestId(`poll-menu-${mine.id}`).click();
  await owner.page.getByTestId(`poll-delete-${mine.id}`).click();
  await owner.page.getByTestId('confirm-accept-button').click();
  await expect(owner.page.getByTestId(`poll-card-${mine.id}`)).toHaveCount(0);
  await expect.poll(async () => (await (await other.page.request.get(`/api/trips/${trip.id}`)).json()).polls.length).toBe(0);

  // The server refuses the same actions from a member who didn't create the poll.
  const owners = await poll(owner.page, trip.id, 'Leave at 6am?');
  const body = { question: 'Hacked?', category: 'activity', options: [{ id: owners.a, label: 'Yes' }, { id: owners.b, label: 'No' }] };
  expect((await other.page.request.put(`/api/trips/${trip.id}/polls/${owners.id}`, { data: body })).status()).toBe(403);
  expect((await other.page.request.delete(`/api/trips/${trip.id}/polls/${owners.id}`)).status()).toBe(403);
  for (const u of [owner, member, other]) { expect(u.errors).toEqual([]); await u.context.close(); }
});

test('the sign-in panel shows real totals from the server, not made-up numbers', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto('/login');
  const stats = await (await page.request.get('/api/stats')).json();
  await expect(page.getByTestId('auth-live-stats')).toBeVisible();
  await expect(page.getByTestId('auth-stat-trips').or(page.getByTestId('auth-stat-trip'))).toHaveText(stats.trips.toLocaleString('en-IN'));
  await expect(page.getByTestId('auth-live-stats')).not.toContainText('lost tickets');
  await context.close();
});

test('the Google button fits a small phone instead of pushing the page sideways', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 800 } });
  await context.route('**/api/auth/config', (route) => route.fulfill({ json: { googleClientId: 'test-client-id' } }));
  await context.route('**/accounts.google.com/gsi/client', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: `window.google = { accounts: { id: { initialize() {}, renderButton(el, o) { window.__googleWidth = o.width; const d = document.createElement('div'); d.style.width = o.width + 'px'; d.style.height = '40px'; el.appendChild(d); } } } };` }),
  );
  const page = await context.newPage();
  for (const path of ['/login', '/signup']) {
    await page.goto(path);
    await page.getByTestId('google-signin').waitFor();
    expect(await page.evaluate(() => (window as unknown as { __googleWidth: number }).__googleWidth)).toBeLessThanOrEqual(328);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0);
  }
  await context.close();
});
