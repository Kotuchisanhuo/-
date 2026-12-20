'use strict';

// How the pages are shown: the columns of the overview list, the custom date columns that are
// hidden, the chart of the card view and the order of the weekly columns. The pages read and
// write these choices here. They are kept in this browser (localStorage), so a page can start
// without data; with a member chosen they are also kept in the member's settings and taken over
// from them (Schema v2 constraint member-preference; preferences.js does that through watch,
// snapshot and adopt).
window.FlowDeskViewSettings = (() => {
  // The name of each choice in MemberPreference.viewSettings, and the key it has in this browser.
  const places = {
    overviewColumns: 'flowdesk-overview-original-columns-v4',
    hiddenCustomColumns: 'flowdesk-overview-hidden-custom-columns-v1',
    cardChart: 'flowdesk-overview-card-chart-v1',
    weeklyColumns: 'flowdesk-weekly-column-order-v1'
  };
  const lists = ['overviewColumns', 'hiddenCustomColumns', 'weeklyColumns'];
  let watcher = null;

  function read(name) {
    try {
      const saved = window.localStorage.getItem(places[name]);
      if (saved == null) return null;
      if (!lists.includes(name)) return saved;
      const value = JSON.parse(saved);
      return Array.isArray(value) ? value : null;
    } catch { return null; /* nothing was chosen, or the browser keeps nothing */ }
  }
  function keep(name, value) {
    try { window.localStorage.setItem(places[name], lists.includes(name) ? JSON.stringify(value) : String(value)); }
    catch { /* the choice still holds in this page */ }
  }
  // A page made a choice: it is kept here and reported, so it can go into the member's settings.
  function write(name, value) {
    keep(name, value);
    if (watcher) watcher();
  }
  // Every choice that was made, as it goes into the member's settings.
  function snapshot() {
    const choices = {};
    for (const name of Object.keys(places)) {
      const value = read(name);
      if (value != null) choices[name] = value;
    }
    return choices;
  }
  // The choices of a member are taken over into this browser. Says whether anything changed,
  // so the pages are only set up again when they have to be.
  function adopt(choices) {
    let changed = false;
    for (const name of Object.keys(places)) {
      const value = choices ? choices[name] : null;
      if (value == null || JSON.stringify(value) === JSON.stringify(read(name))) continue;
      keep(name, value);
      changed = true;
    }
    return changed;
  }
  return { read, write, snapshot, adopt, watch: listener => { watcher = listener; } };
})();
