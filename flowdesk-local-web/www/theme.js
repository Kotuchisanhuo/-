// The theme: light, dark, or the blue and yellow one ("カプコン"). Runs before the page is
// drawn, so the first paint already has the right colours. The choice is kept in this browser
// (localStorage), so the next start needs no data to paint. With a member chosen it is also
// kept in the member's settings and taken over from them (Schema v2 constraint
// member-preference; preferences.js does that through watch and adopt).
(() => {
  'use strict';
  const key = 'flowdesk-theme-v1';
  // system: light or dark, as the PC is set. The others are the themes themselves.
  const modes = ['light', 'dark', 'system', 'capcom'];
  let watcher = null;
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  const read = () => {
    try {
      const saved = localStorage.getItem(key);
      return modes.includes(saved) ? saved : 'light';
    } catch { return 'light'; }
  };
  let mode = read();
  const resolved = () => mode === 'system' ? (system.matches ? 'dark' : 'light') : mode;
  const buttons = () => document.querySelectorAll('[data-theme-mode]');
  const apply = () => {
    document.documentElement.dataset.theme = resolved();
    for (const button of buttons()) button.setAttribute('aria-pressed', String(button.dataset.themeMode === mode));
  };
  // adopt: the choice comes from the settings of the member, so it is not reported back as a new choice.
  const adopt = next => {
    if (!modes.includes(next)) return;
    mode = next;
    try { localStorage.setItem(key, mode); } catch { /* the choice then lasts until the page is closed */ }
    apply();
  };
  const set = next => {
    if (!modes.includes(next)) return;
    adopt(next);
    if (watcher) watcher(mode);
  };
  apply();
  system.addEventListener('change', apply);
  // Another tab of the same browser changed the choice.
  window.addEventListener('storage', event => {
    if (event.key !== key) return;
    mode = read();
    apply();
  });
  document.addEventListener('DOMContentLoaded', () => {
    for (const button of buttons()) button.addEventListener('click', () => set(button.dataset.themeMode));
    apply();
  });
  window.FlowDeskTheme = { modes, get: () => mode, resolved, set, adopt, watch: listener => { watcher = listener; } };
})();
