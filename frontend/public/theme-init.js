(() => {
  const root = document.documentElement;
  const colors = ['blue', 'emerald', 'rose', 'orange', 'navy', 'azure'];
  const sizes = ['sm', 'base', 'lg'];
  let theme, color, fontSize;
  try {
    theme = localStorage.getItem('skaters-theme');
    color = localStorage.getItem('skaters-color');
    fontSize = localStorage.getItem('skaters-font-size');
  } catch {}
  root.dataset.color = colors.includes(color) ? color : 'blue';
  root.dataset.fontSize = sizes.includes(fontSize) ? fontSize : 'base';
  const preference = matchMedia('(prefers-color-scheme: dark)');
  root.dataset.themePreference = theme === 'light' || theme === 'dark' ? theme : 'auto';
  function apply(next) {
    root.dataset.theme = next;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'dark' ? '#0f1115' : '#f6f7f9');
  }
  apply(root.dataset.themePreference === 'auto' ? (preference.matches ? 'dark' : 'light') : root.dataset.themePreference);
  preference.addEventListener('change', event => {
    if (root.dataset.themePreference === 'auto') apply(event.matches ? 'dark' : 'light');
  });
})();
