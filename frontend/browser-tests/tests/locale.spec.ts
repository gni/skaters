import { expect, test } from '@playwright/test';
import { messages } from '../../src/messages';

const cases = [
  { locale: 'fr-FR', expected: 'fr' },
  { locale: 'en-US', expected: 'en' },
  { locale: 'de-DE', expected: 'en' },
] as const;

for (const { locale, expected } of cases) {
  test.describe(`browser locale ${locale}`, () => {
    test.use({ locale });

    test(`uses ${expected} for the document`, async ({ page }) => {
      await page.route('**/api/**', route => route.fulfill({ status: 401, json: { detail: 'Not authenticated' } }));
      await page.goto('/login');
      await expect(page.locator('html')).toHaveAttribute('lang', expected);
      await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', messages[expected].documentDescription);
    });
  });
}

test('tries the next preferred language before falling back', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'languages', { get: () => ['de-DE', 'fr-CA', 'en-US'] });
  });
  await page.route('**/api/**', route => route.fulfill({ status: 401, json: { detail: 'Not authenticated' } }));
  await page.goto('/login');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', messages.fr.documentDescription);
});

test.describe('profile language picker', () => {
  test.use({ locale: 'en-US' });

  test('persists a manual language choice and can restore automatic detection', async ({ page }) => {
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/users/me') return route.fulfill({ json: {
        id: 1, email: 'locale@example.test', is_active: true, is_superuser: false, is_youth: false,
        profile: { country_code: 'FR', username: 'localetester', full_name: null, skate_cred: 0, level: 1, marker_emoji: null },
      } });
      if (path === '/api/friends/') return route.fulfill({ json: { accepted: [], pending_incoming: [], pending_outgoing: [] } });
      if (path === '/api/location/viewers') return route.fulfill({ json: [] });
      return route.fulfill({ status: 404, json: { detail: 'Not found' } });
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/profile');
    const header = page.locator('header.ds-topbar');
    const menu = page.getByRole('menu');
    const languageButton = (language: 'en' | 'fr') => header.getByRole('button', { name: messages[language].profileChangeLanguage, exact: true });
    await expect(header.getByRole('link', { name: messages.en.yourProfile, exact: true })).toBeHidden();
    await expect(page.locator('aside.ds-sidebar').getByRole('link', { name: messages.en.navProfile, exact: true })).toBeVisible();
    await languageButton('en').click();
    await expect(menu.getByRole('menuitem', { name: messages.en.profileLanguageAutomatic, exact: true })).toHaveAttribute('aria-current', 'true');
    await menu.getByRole('menuitem', { name: 'Français', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await expect(page.getByRole('heading', { name: messages.fr.navProfile, exact: true })).toBeVisible();
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await languageButton('fr').click();
    await expect(menu.getByRole('menuitem', { name: 'Français', exact: true })).toHaveAttribute('aria-current', 'true');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(languageButton('fr')).toBeFocused();
    await page.getByRole('button', { name: messages.fr.profileChangeLanguage, exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: messages.fr.profileLanguageAutomatic, exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { name: messages.en.navProfile, exact: true })).toBeVisible();
    await languageButton('en').click();
    await expect(menu.getByRole('menuitem', { name: messages.en.profileLanguageAutomatic, exact: true })).toHaveAttribute('aria-current', 'true');
  });
});
