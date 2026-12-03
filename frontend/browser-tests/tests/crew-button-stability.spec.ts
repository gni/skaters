import { expect, test } from '@playwright/test';

for (const theme of ['light', 'dark']) {
  test(`unrelated Crew buttons retain their visual styles during a mutation (${theme})`, async ({ page }) => {
    await page.route('**/crew-style-regression', route => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html data-theme="${theme}" data-color="blue" data-font-size="base"><head>
        <link rel="stylesheet" href="/src/shared/styles/styles.css?direct">
        <link rel="stylesheet" href="/src/features/friends/screens/crew.css?direct">
        </head><body class="ds-app"><main class="ds-container ds-crew-layout ds-crew-redesign">
          <button class="ds-btn ds-btn-secondary" id="active">Renew access</button>
          <button class="ds-btn ds-btn-secondary" data-test-waiting>Grant access</button>
          <button class="ds-btn ds-btn-primary" data-test-waiting>Accept</button>
          <button class="ds-btn ds-btn-ghost" data-test-waiting>Decline</button>
          <button class="ds-btn ds-btn-danger" data-test-waiting>Remove</button>
          <button class="ds-btn ds-btn-ghost ds-btn-icon" data-test-waiting aria-label="More">...</button>
          <section class="ds-crew-location"><button class="ds-btn ds-btn-ghost ds-crew-revoke" data-test-waiting>Revoke</button></section>
          <button class="ds-btn ds-btn-secondary" data-test-waiting>Show blocked accounts</button>
          <button class="ds-btn ds-btn-secondary" data-test-waiting>Load more</button>
        </main></body></html>`,
    }));
    await page.goto('/crew-style-regression');
    await page.mouse.move(0, 0);
    const buttons = page.locator('[data-test-waiting]');
    const snapshot = () => buttons.evaluateAll(elements => elements.map(element => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        background: style.backgroundColor, color: style.color, border: style.border,
        radius: style.borderRadius, shadow: style.boxShadow, opacity: style.opacity,
        outline: style.outline, filter: style.filter, transform: style.transform,
        width: rect.width, height: rect.height, font: style.font,
      };
    }));
    await expect(buttons.first()).toHaveCSS('display', 'inline-flex');
    const baseline = await snapshot();
    await page.evaluate(() => {
      const active = document.querySelector<HTMLButtonElement>('#active')!;
      active.disabled = true;
      active.setAttribute('aria-busy', 'true');
      document.querySelectorAll<HTMLButtonElement>('[data-test-waiting]').forEach(button => {
        button.dataset.actionWaiting = 'true';
        button.disabled = true;
      });
    });
    for (const button of await buttons.all()) await expect(button).toBeDisabled();
    expect(await snapshot()).toEqual(baseline);
    expect(await buttons.evaluateAll(elements => elements.flatMap(element => element.getAnimations().map(animation => animation.constructor.name)))).not.toContain('CSSTransition');
    await page.evaluate(() => {
      document.querySelectorAll<HTMLButtonElement>('button').forEach(button => {
        button.disabled = false;
        delete button.dataset.actionWaiting;
        button.removeAttribute('aria-busy');
      });
    });
    expect(await snapshot()).toEqual(baseline);
  });
}
