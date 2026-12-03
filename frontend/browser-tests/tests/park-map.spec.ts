import { messages } from "../../src/messages";
import { expect, test, type Page, type Route } from '@playwright/test';

const parks = [
  { id: 1, name: 'Canal Skatepark', latitude: 48.858, longitude: 2.352, status: 'verified', country_code: 'FR' },
  { id: 2, name: 'Station Skatepark', latitude: 48.873, longitude: 2.377, status: 'verified', country_code: 'FR' },
];
const listParks = [
  ...parks,
  { ...parks[0], id: 3, name: 'Riverside Skatepark', latitude: 48.859 },
  { ...parks[0], id: 4, name: 'Market Skatepark', latitude: 48.860 },
  { ...parks[0], id: 5, name: 'Garden Skatepark', latitude: 48.861 },
];
const start = { latitude: 48.85, longitude: 2.33 };
const routeResult = { distance_m: 2000, duration_s: 1500, path: [[start.latitude, start.longitude], [parks[0].latitude, parks[0].longitude]] };

async function openMap(page: Page, directions: (route: Route) => Promise<void>, onBounds?: (query: string) => void, viewportParks = listParks) {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1') return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    switch (url.pathname) {
      case '/api/users/me':
        return route.fulfill({ json: {
          id: 1, email: 'map@example.test', is_active: true, is_superuser: false, is_youth: false,
          profile: { country_code: 'FR', username: 'maptester', full_name: null, skate_cred: 0, level: 1, marker_emoji: null },
        } });
      case '/api/location/viewers':
      case '/api/users/me/logbook':
        return route.fulfill({ json: [] });
      case '/api/friends/':
        return route.fulfill({ json: { accepted: [], pending_incoming: [], pending_outgoing: [] } });
      case '/api/skateparks/':
        onBounds?.(url.search);
        return route.fulfill({ json: viewportParks });
      case '/api/skateparks/1/route':
        return directions(route);
      default:
        return route.fulfill({ status: 404, json: { detail: 'Not found' } });
    }
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Skateparks', exact: true })).toBeVisible();
}

async function showParkList(page: Page) {
  const filter = page.getByRole('searchbox', { name: messages.en.homeFilterParksLabel, exact: true });
  if (!(await filter.isVisible())) {
    const mobileToggle = page.getByRole('button', { name: messages.en.homeParkList, exact: true });
    if (await mobileToggle.isVisible()) await mobileToggle.click();
  }
  await expect(filter).toBeVisible();
}

async function selectPark(page: Page, name: string) {
  await showParkList(page);
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}

test('returns from directions to the same browse view and filter', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation(start);
  let latestBounds = '';
  await openMap(page, route => route.fulfill({ json: routeResult }), bounds => { latestBounds = bounds; });
  await showParkList(page);
  await page.getByRole('searchbox', { name: 'Filter parks in view by name' }).fill('Canal');
  await expect(page.getByRole('button', { name: /Station Skatepark/ })).toHaveCount(0);
  await selectPark(page, parks[0].name);
  await expect(page.locator('.leaflet-marker-icon[title="Canal Skatepark"]')).toBeInViewport();
  await page.getByRole('button', { name: 'Get directions' }).click();
  const summary = page.getByRole('region', { name: 'Route summary' });
  await expect(summary).toContainText(parks[0].name);
  await expect.poll(() => latestBounds).not.toBe('');
  await summary.getByRole('button', { name: 'Back to map' }).click();
  await expect(summary).toBeHidden();
  await showParkList(page);
  await expect(page.getByRole('searchbox', { name: 'Filter parks in view by name' })).toHaveValue('Canal');
});

test('keeps browsing and external directions available when GPS is denied', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.geolocation, 'getCurrentPosition', {
      value: (_success: PositionCallback, error: PositionErrorCallback) => {
        queueMicrotask(() => error({ code: 1, message: 'Denied', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }));
      },
    });
  });
  let directionRequests = 0;
  await openMap(page, route => {
    directionRequests += 1;
    return route.fulfill({ json: routeResult });
  });
  await selectPark(page, parks[0].name);
  await page.getByRole('button', { name: 'Get directions' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'In-app directions need your location.' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Open Google Maps directions/ })).toHaveAttribute('href', /destination=/);
  await selectPark(page, parks[1].name);
  expect(directionRequests).toBe(0);
});

test('does not show a pending route after switching parks', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation(start);
  let releaseResponse: () => void = () => {};
  const holdResponse = new Promise<void>(resolve => { releaseResponse = resolve; });
  await openMap(page, async route => {
    await holdResponse;
    await route.fulfill({ json: routeResult }).catch(() => {});
  });
  await selectPark(page, parks[0].name);
  try {
    const requested = page.waitForRequest(request => new URL(request.url()).pathname === '/api/skateparks/1/route');
    await page.getByRole('button', { name: 'Get directions' }).click();
    await requested;
    await selectPark(page, parks[1].name);
  } finally {
    releaseResponse();
  }
  await expect(page.getByRole('heading', { name: parks[1].name, exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Route summary' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Get directions' })).toBeEnabled();
});


test('desktop park list shows immediately at two parks with Add beside the heading', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openMap(page, route => route.fulfill({ json: routeResult }), undefined, listParks.slice(0, 2));
  const rail = page.locator('.ds-map-rail');
  await expect(rail.getByRole('heading', { name: messages.en.homeParksInView, exact: true })).toBeVisible();
  await expect(rail.getByRole('searchbox', { name: messages.en.homeFilterParksLabel, exact: true })).toBeVisible();
  await expect(rail.getByRole('button', { name: /Canal Skatepark/ })).toBeVisible();
  await rail.getByRole('button', { name: messages.en.homeAddParkButton, exact: true }).click();
  await expect(page.getByRole('button', { name: messages.en.homeCancelPin, exact: true })).toBeVisible();
});

for (const count of [0, 1]) {
  test(`desktop viewport with ${count} parks hides the rail but keeps Add`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const parksResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/skateparks/' && response.ok());
    await openMap(page, route => route.fulfill({ json: routeResult }), undefined, listParks.slice(0, count));
    await parksResponse;
    await expect(page.locator('.ds-map-rail')).toHaveCount(0);
    await expect(page.getByRole('searchbox', { name: messages.en.homeFilterParksLabel, exact: true })).toBeHidden();
    await expect(page.getByRole('button', { name: messages.en.homeAddParkButton, exact: true })).toBeVisible();
  });
}

test('mobile browser Back closes the park list without leaving the map', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openMap(page, route => route.fulfill({ json: routeResult }));
  const mapUrl = page.url();
  const open = page.getByRole('button', { name: messages.en.homeParkList, exact: true });
  const close = page.getByRole('button', { name: messages.en.mapBackToMap, exact: true });
  await open.click();
  await expect(close).toBeVisible();
  await expect(page).toHaveURL(mapUrl);

  await page.goBack();
  await expect(page).toHaveURL(mapUrl);
  await expect(open).toBeVisible();
  await expect(close).toBeHidden();

  await page.goForward();
  await expect(close).toBeVisible();
  await close.click();
  await expect(open).toBeVisible();
  await expect(page).toHaveURL(mapUrl);
});
