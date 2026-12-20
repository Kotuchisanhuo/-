'use strict';

// canOpenSettings(section): whether the member using the screen may open that part of the settings.
window.createFlowDeskLayout = function createFlowDeskLayout({ t, onTitleSelect, canOpenSettings }) {
  const $ = id => document.getElementById(id);
  const pages = [
    { id: 'mytasks', label: t('nav.mytasks'), icon: 'check-circle' },
    { id: 'titles', label: t('nav.titles'), icon: 'grid' },
    { id: 'daily', label: t('nav.daily'), icon: 'list' },
    { id: 'weekly', label: t('nav.weekly'), icon: 'chart' },
    { id: 'reports', label: t('nav.reports'), icon: 'report' },
    { id: 'archive', label: t('nav.archive'), icon: 'archive' },
    { id: 'settings', label: t('nav.settings'), icon: 'folder', sidebarOnly: true }
  ];
  const pageLabels = new Map(pages.map(item => [item.id, item.label]));
  const titleColors = new Set(['orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink']);
  const sider = $('navDrawer');
  const trigger = $('navOpen');
  const profile = $('railProfile');
  const backdrop = $('navBackdrop');
  const main = $('layoutMain');
  const search = $('hierarchySearch');
  const searchToggle = $('layoutSearchToggle');
  let opener = trigger;
  let visible = false;
  let titles = [];
  let selectedTitle = '';

  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(ns, 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.append(use);
    return svg;
  }
  function page() {
    const id = window.location.hash.slice(1);
    if (id.startsWith('settings/')) return 'settings';
    return pageLabels.has(id) ? id : 'titles';
  }
  function settingsSection() {
    const id = window.location.hash.split('/')[1];
    return ['members', 'permissions', 'languages', 'rates', 'import', 'migration'].includes(id) ? id : 'workspace';
  }
  function navLink(item, compact) {
    const link = document.createElement('a');
    link.href = `#${item.id}`;
    link.dataset.pageLink = item.id;
    link.className = compact ? 'icon-button' : 'side-link';
    link.title = item.label;
    if (compact) link.setAttribute('aria-label', item.label);
    link.append(icon(item.icon));
    if (!compact) link.append(item.label);
    return link;
  }
  function setCurrent(node, current, value = 'page') {
    if (current) node.setAttribute('aria-current', value);
    else node.removeAttribute('aria-current');
  }
  function updateHeading(id) {
    const title = id === 'titles' && titles.find(item => item.id === selectedTitle);
    const label = title?.name || pageLabels.get(id);
    $('pageTitle').textContent = label;
    document.title = t('format.pageTitle', { page: label, app: t('app.name') });
  }
  // The top bar is one line at every width. The pages other than the list keep their controls in
  // a group marked data-page-tools; when the line is too short for them it is fitted in steps,
  // and the step is set as data-fit on the bar (the styles are in layout.css):
  // 1 the labels of fields and the words of buttons that have an icon go, long texts take their
  //   short form; 2 the controls of less weight (data-more="1") move into a panel that the "..."
  //   button opens; 3 so do the next ones (data-more="2"), and the name of the page goes;
  //   4 what a page can still do without goes too (the styles of the page say what).
  // It is measured, not tied to a screen width, because the pages hold different things.
  // The list fits its own bar (overview.js).
  const bar = $('appTopbar');
  const shownTools = () => document.querySelector('[data-page-tools]:not([hidden])');
  const moreToggle = tools => tools.querySelector('[data-more-toggle]');
  // A group has something to show when one of its controls is not put away.
  const filled = group => !!group &&
    [...group.children].some(child => !child.hidden && (!child.classList.contains('tools-more') || filled(child)));
  function setMoreOpen(tools, open) {
    const panel = tools.querySelector('.tools-more.is-panel');
    for (const group of tools.querySelectorAll('.tools-more')) group.classList.toggle('is-open', open && group === panel);
    moreToggle(tools)?.setAttribute('aria-expanded', String(open && !!panel));
  }
  function closeMore(tools, focus = false) {
    if (!tools.querySelector('.tools-more.is-open')) return false;
    setMoreOpen(tools, false);
    if (focus) moreToggle(tools)?.focus();
    return true;
  }
  function setFit(tools, level) {
    bar.dataset.fit = String(level);
    if (!tools) return;
    const first = tools.querySelector('[data-more="1"]');
    const second = tools.querySelector('[data-more="2"]');
    const panel = level >= 3 && filled(second) ? second : level >= 2 && filled(first) ? first : null;
    for (const group of [first, second]) if (group) group.classList.toggle('is-panel', group === panel);
    const toggle = moreToggle(tools);
    if (toggle) toggle.hidden = !panel;
  }
  function barFits() {
    const style = getComputedStyle(bar);
    const room = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const parts = [...bar.children].filter(part => part.getClientRects().length && getComputedStyle(part).position !== 'absolute');
    const gap = parseFloat(style.columnGap) || 0;
    return parts.reduce((sum, part) => sum + part.getBoundingClientRect().width, 0) + gap * (parts.length - 1) <= room + 0.5;
  }
  let barWatcher = null;
  const watchBar = () => barWatcher?.observe(bar, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
  function fitBar() {
    if (bar.classList.contains('topbar-overview') || !bar.clientWidth) return;
    const tools = shownTools();
    const open = !!tools?.querySelector('.tools-more.is-open');
    // Fitting changes what it watches; those changes are its own.
    barWatcher?.disconnect();
    bar.classList.add('is-measuring');
    // The last step is taken when nothing before it fits.
    let level = 0;
    for (; level < 4; level++) {
      setFit(tools, level);
      if (barFits()) break;
    }
    if (level === 4) setFit(tools, 4);
    bar.classList.remove('is-measuring');
    // A panel that was open stays open while the same controls are still in a panel.
    if (tools) setMoreOpen(tools, open);
    watchBar();
  }
  let fitFrame = 0;
  const queueFit = () => {
    cancelAnimationFrame(fitFrame);
    fitFrame = requestAnimationFrame(fitBar);
  };
  function render(focus = false) {
    const id = page();
    for (const panel of document.querySelectorAll('[data-page]')) panel.hidden = panel.dataset.page !== id;
    if (id === 'settings') {
      const section = settingsSection();
      // A part that is not the member's to open is not in the menu; asked for by its address, it
      // says so instead of showing its content (Schema v2 constraint member-admin).
      const shown = canOpenSettings(section) ? section : 'denied';
      for (const panel of document.querySelectorAll('[data-settings-panel]')) panel.hidden = panel.dataset.settingsPanel !== shown;
      for (const link of document.querySelectorAll('[data-settings-link]')) {
        link.hidden = !canOpenSettings(link.dataset.settingsLink);
        setCurrent(link, link.dataset.settingsLink === section);
      }
    }
    for (const link of document.querySelectorAll('[data-page-link]')) setCurrent(link, link.dataset.pageLink === id);
    for (const button of document.querySelectorAll('[data-layout-title]')) {
      setCurrent(button, id === 'titles' && button.dataset.layoutTitle === selectedTitle, 'true');
    }
    $('pageTitle').classList.toggle('sr-only', id === 'titles');
    $('appTopbar').classList.toggle('topbar-overview', id === 'titles');
    $('overviewToolbar').hidden = id !== 'titles';
    // The controls of a page sit in the top bar, beside its name.
    for (const tools of document.querySelectorAll('[data-page-tools]')) {
      if (tools.dataset.pageTools !== id) closeMore(tools);
      tools.hidden = tools.dataset.pageTools !== id;
    }
    if (id !== 'titles') $('overviewColumns').open = false;
    updateHeading(id);
    fitBar();
    if (focus) {
      window.scrollTo(0, 0);
      if (document.activeElement !== search) $('pageTitle').focus();
    }
  }
  function setSider(open, source = trigger, focusTarget = $('navClose')) {
    if (open === visible) { if (open) focusTarget.focus(); return; }
    if (open) opener = source;
    const restoreFocus = !open && sider.contains(document.activeElement);
    visible = open;
    sider.classList.toggle('is-open', open);
    sider.inert = !open;
    main.inert = open;
    sider.setAttribute('aria-hidden', String(!open));
    backdrop.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    profile.setAttribute('aria-expanded', String(open));
    if (open) focusTarget.focus();
    else if (restoreFocus) opener.focus();
  }
  function setSearch(open, focus = false) {
    search.hidden = !open;
    searchToggle.setAttribute('aria-expanded', String(open));
    if (focus) (open ? search : searchToggle).focus();
  }
  function titleButton(item, compact) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `${compact ? 'icon-button rail-title' : 'side-title'}${titleColors.has(item.color) ? ` title-color-${item.color}` : ''}`;
    button.dataset.layoutTitle = item.id;
    // In the rail a title is a block of its colour; the name is its label and tooltip.
    button.textContent = compact ? '' : item.name;
    if (compact) button.setAttribute('aria-label', item.name);
    button.title = item.name;
    setCurrent(button, page() === 'titles' && item.id === selectedTitle, 'true');
    button.addEventListener('click', () => {
      if (onTitleSelect(item.id) !== false) setSider(false);
    });
    return button;
  }
  function renderTitles(records, current) {
    titles = records.map(item => ({ id: item.id, name: item.name || item.id, color: item.color }));
    selectedTitle = current;
    $('railTitleNav').replaceChildren(...titles.map(item => titleButton(item, true)));
    $('navTitles').replaceChildren(...(titles.length ? [
      ...titles.map(item => titleButton(item, false)), titleButton({ id: '', name: t('nav.allTitles') }, false)
    ] : []));
    updateHeading(page());
  }
  function setWorkspace(path) {
    const parts = String(path || '').split(/[\\/]/).filter(Boolean);
    $('layoutWorkspaceName').textContent = parts.at(-1) || t('app.shortName');
  }
  function setMember(name) {
    const badge = [...String(name || '').trim()].slice(0, 2).join('').toUpperCase() || t('common.dash');
    profile.textContent = badge;
    $('siderAvatar').textContent = badge;
    profile.title = name ? t('nav.memberTitle', { name }) : t('nav.pickMember');
    profile.setAttribute('aria-label', name ? t('nav.memberChange', { name }) : t('nav.pickMember'));
  }

  // The top bar grows by a line when the controls of a page do not fit beside its name. What
  // stays in view under the bar reads its height from here.
  if (window.ResizeObserver) {
    new ResizeObserver(() => {
      if (bar.offsetHeight) document.documentElement.style.setProperty('--layout-topbar-height', bar.offsetHeight + 'px');
    }).observe(bar);
    // The bar is fitted again when its width changes or what a page shows in it does.
    const sizes = new ResizeObserver(queueFit);
    for (const part of [bar, $('pageToolbarHost'), ...document.querySelectorAll('[data-page-tools]')]) sizes.observe(part);
  } else window.addEventListener('resize', queueFit);
  barWatcher = new MutationObserver(queueFit);
  watchBar();
  for (const tools of document.querySelectorAll('[data-page-tools]')) {
    moreToggle(tools)?.addEventListener('click', () => setMoreOpen(tools, !tools.querySelector('.tools-more.is-open')));
  }
  $('railPages').replaceChildren(...pages.filter(item => !item.sidebarOnly).map(item => navLink(item, true)));
  $('sidePages').replaceChildren(...pages.map(item => navLink(item, false)));
  trigger.addEventListener('click', () => setSider(!visible));
  profile.addEventListener('click', () => setSider(true, profile, $('memberSelect')));
  $('navClose').addEventListener('click', () => setSider(false));
  backdrop.addEventListener('click', () => setSider(false));
  function followPage(event) {
    const link = event.target.closest('[data-page-link]');
    if (!link) return;
    if (link.dataset.pageLink === 'titles' && selectedTitle) onTitleSelect('');
    setSider(false);
  }
  sider.addEventListener('click', followPage);
  $('railPages').addEventListener('click', followPage);
  searchToggle.addEventListener('click', () => setSearch(search.hidden, true));
  search.addEventListener('input', () => {
    if (search.value.trim() && page() !== 'titles') window.location.hash = 'titles';
  });
  document.addEventListener('click', event => {
    if (!search.hidden && !$('layoutSearch').contains(event.target)) setSearch(false);
    // A click elsewhere closes the panel of the bar. A control that redrew itself is no longer in
    // the page when the click arrives here; that click was inside.
    const tools = shownTools();
    if (tools && event.target.isConnected && !tools.querySelector('.tools-more.is-open')?.contains(event.target) &&
        !moreToggle(tools)?.contains(event.target)) closeMore(tools);
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    const tools = shownTools();
    if (visible) { event.preventDefault(); setSider(false); }
    else if (tools && closeMore(tools, true)) event.preventDefault();
    else if (!search.hidden) { event.preventDefault(); setSearch(false, true); }
  });
  return { page, settingsSection, render, renderTitles, setWorkspace, setMember };
};
