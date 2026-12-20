'use strict';

window.createFlowDeskOverviewViews = function createFlowDeskOverviewViews({
  t, element, icon, statuses, taskStates, locale, memberName, detail, canEdit, save, saveMany, isChosen, choose, create, canCreate, message,
  describeError, host, controls
}) {
  const { lanes, cardChart, bugKeys } = window.FlowDeskOverviewData;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  // The card view draws with the colours of the design tokens: BUG, opinions and what is left
  // of the volume; then the BUG grades in the order of the list (S, A, B, Q, V).
  const mainColors = ['var(--chart-bug)', 'var(--chart-opinion)', 'var(--chart-rest)'];
  const gradeColors = ['var(--grade-s)', 'var(--grade-a)', 'var(--grade-b)', 'var(--grade-q)', 'var(--grade-v)'];
  const gradeNames = bugKeys.map(key => t('overview.' + key));
  // Pies or bars is one of the view choices (view-settings.js); it is read each time the cards are drawn.
  const savedChartMode = () => window.FlowDeskViewSettings.read('cardChart') === 'bars' ? 'bars' : 'pies';
  let chartMode = savedChartMode();

  function button(label, action, className = 'text-button') {
    const control = element('button', className, label);
    control.type = 'button';
    control.addEventListener('click', action);
    return control;
  }
  function modeControl(entries, active, change) {
    const group = element('div', 'overview-modes');
    for (const [key, label] of entries) {
      const option = button(t(label), () => change(key));
      option.setAttribute('aria-pressed', String(key === active));
      group.append(option);
    }
    return group;
  }
  function empty(key) { return element('p', 'overview-empty', t(key)); }
  // The board: one lane per status and one card per language row. Dragging a card to another
  // lane gives the row that status (Schema v2 constraint overview-board).
  const separator = t('format.pathSeparator');
  const titleColors = new Set(['orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink']);
  const shortDate = date => Number(date.slice(5, 7)) + '/' + Number(date.slice(8));
  let cardDrag = null;
  let cardClickGuard = 0;
  const laneAt = (x, y) => document.elementFromPoint(x, y)?.closest?.('.overview-lane') || null;
  function clearLanes() {
    for (const lane of host.querySelectorAll('.overview-lane.is-drop-target')) lane.classList.remove('is-drop-target');
  }
  // A card stands in its new lane the moment it is let go; its save is sent after that, and the
  // saves of several cards go one after another. A save to a data folder on a network share
  // takes a moment, and the board does not wait for it (2026-11-21). moved: the status a card
  // was given, until its save has come back; the board draws the card there, a shade lighter.
  // A save that fails puts the card back where it was and says why.
  const moved = new Map();
  let boardNodes = [];
  let saves = Promise.resolve();
  const showsBoard = () => !!host.querySelector('.overview-board');
  const shownStatus = node => moved.get(node.id) ?? node.record.status;
  // A card that is one of the chosen cards takes the others along (Schema v2 constraint
  // bulk-change): every chosen card that can be moved and does not stand in that lane yet goes
  // there, and they are saved in one request.
  function moveCard(node, status) {
    const group = isChosen(node) ? boardNodes.filter(item => item.kind === 'LanguageRow' && isChosen(item) && canEdit(item) && shownStatus(item) !== status) : [node];
    if (!group.includes(node)) group.unshift(node);
    for (const item of group) moved.set(item.id, status);
    renderBoard(boardNodes);
    saves = saves.then(async () => {
      try {
        if (group.length > 1) await saveMany(group, { status });
        else {
          const result = await save(node, { status });
          if (!result.unsaved) message(t('overview.boardMoved', { name: node.path.slice(-2).join(separator), status: statuses[status] }));
        }
      } catch (error) {
        message(describeError(error), true);
      } finally {
        // Unless a card was moved again meanwhile: that move has its own save waiting.
        for (const item of group) if (moved.get(item.id) === status) moved.delete(item.id);
        if (showsBoard()) renderBoard(boardNodes);
      }
    });
  }
  // A card is picked up at once with the mouse. A finger has to rest on it for a moment first, so
  // that a swipe still scrolls the board.
  function liftCard(drag) {
    const rect = drag.card.getBoundingClientRect();
    drag.active = true;
    drag.offsetX = drag.startX - rect.left;
    drag.offsetY = drag.startY - rect.top;
    drag.ghost = drag.card.cloneNode(true);
    drag.ghost.classList.add('overview-card-ghost');
    drag.ghost.setAttribute('aria-hidden', 'true');
    drag.ghost.removeAttribute('tabindex');
    drag.ghost.style.width = rect.width + 'px';
    drag.ghost.style.left = rect.left + 'px';
    drag.ghost.style.top = rect.top + 'px';
    document.body.append(drag.ghost);
    drag.card.classList.add('is-drag-source');
    document.body.classList.add('overview-dragging');
  }
  function dropCard(drag) {
    clearTimeout(drag.timer);
    drag.ghost?.remove();
    drag.card.classList.remove('is-drag-source');
    document.body.classList.remove('overview-dragging');
    clearLanes();
  }
  // status: the lane the card stands in; dropping it there changes nothing.
  function boardCard(node, status) {
    const { record } = node;
    const movable = canEdit(node);
    const path = node.path.slice(0, -1).join(separator);
    const box = element('article', 'overview-board-card' + (movable ? ' is-movable' : '') + (moved.has(node.id) ? ' is-saving' : '') +
      (isChosen(node) ? ' is-chosen' : ''));
    // Ctrl or Shift and a click choose the card (Shift: every card of the lane from the one
    // chosen last to this one) instead of opening it or picking it up.
    const choosing = event => event.ctrlKey || event.metaKey || event.shiftKey;
    box.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !choosing(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cardClickGuard = Date.now() + 450;
      choose(node, event.shiftKey, lanes(boardNodes, taskStates(), shownStatus).find(lane => lane.status === status).rows);
    });
    box.tabIndex = 0;
    box.setAttribute('role', 'button');
    box.setAttribute('aria-label', t('overview.boardCard', { name: node.name, path }));
    let title = node;
    while (title.parent) title = title.parent;
    const owner = record.ownerMemberId ? memberName(record.ownerMemberId) : '';
    // The icon of the owner wears the colour the owner chose for it (constraint member-preference).
    const avatar = element('span', ('overview-avatar ' + (window.FlowDeskAvatars?.classOf(record.ownerMemberId) || '')).trim(),
      [...owner.trim()][0] || t('common.dash'));
    avatar.title = owner || t('common.unset');
    const date = element('span', 'overview-card-date');
    date.append(icon('calendar'), element('span', '', record.dueDate ? shortDate(record.dueDate) : t('common.dash')));
    const place = element('p', 'overview-card-place', node.path.slice(1, -1).join(separator));
    place.title = path;
    const footer = element('footer', 'overview-board-footer');
    footer.append(avatar, date);
    box.append(element('span', 'tag overview-card-tag' + (titleColors.has(title.record.color) ? ' title-color-' + title.record.color : ''),
      node.path[0]), element('h3', 'overview-card-name', node.name), place, footer);
    box.addEventListener('click', () => { if (Date.now() >= cardClickGuard) detail(node); });
    box.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      detail(node);
    });
    if (!movable) return box;
    box.addEventListener('pointerdown', event => {
      if (event.button !== 0 || cardDrag) return;
      const touch = event.pointerType === 'touch';
      const drag = { node, card: box, status, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, active: false, touch };
      cardDrag = drag;
      if (touch) drag.timer = setTimeout(() => { if (cardDrag === drag) liftCard(drag); }, 220);
      else box.setPointerCapture(event.pointerId);
    });
    box.addEventListener('pointermove', event => {
      const drag = cardDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (!drag.active) {
        if (drag.touch) {
          if (distance > 9) { cardDrag = null; dropCard(drag); }
          return;
        }
        if (distance < 6) return;
        liftCard(drag);
      }
      event.preventDefault();
      drag.ghost.style.left = event.clientX - drag.offsetX + 'px';
      drag.ghost.style.top = event.clientY - drag.offsetY + 'px';
      clearLanes();
      const lane = laneAt(event.clientX, event.clientY);
      if (lane && lane.dataset.status !== drag.status) lane.classList.add('is-drop-target');
    }, { passive: false });
    // While a card is carried by a finger, the page must not scroll under it.
    box.addEventListener('touchmove', event => { if (cardDrag?.active) event.preventDefault(); }, { passive: false });
    const finish = commit => event => {
      const drag = cardDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      cardDrag = null;
      const lane = commit && drag.active ? laneAt(event.clientX, event.clientY) : null;
      dropCard(drag);
      if (drag.active) cardClickGuard = Date.now() + 450;
      if (lane && lane.dataset.status !== drag.status) void moveCard(node, lane.dataset.status);
    };
    box.addEventListener('pointerup', finish(true));
    box.addEventListener('pointercancel', finish(false));
    return box;
  }
  function statusTag(status) {
    const tag = element('span', 'tag tag-status', statuses[status]);
    tag.dataset.status = status;
    return tag;
  }
  function renderBoard(nodes) {
    boardNodes = nodes;
    const board = element('div', 'overview-board');
    for (const { status, rows } of lanes(nodes, taskStates(), shownStatus)) {
      const lane = element('section', 'overview-lane');
      lane.dataset.status = status;
      const head = element('header', 'overview-lane-head');
      const name = element('h3', '');
      name.append(statusTag(status));
      head.append(name, element('span', 'tag', number.format(rows.length)));
      lane.append(head);
      for (const node of rows) lane.append(boardCard(node, status));
      if (!rows.length) lane.append(empty('overview.noLanguageRows'));
      // A new language row starts as not started, so rows are added from that lane only. Both
      // buttons open the same drawer as "new" in the top bar, and like it are not offered to a
      // member who only views.
      if (status === 'todo' && canCreate()) {
        const add = button('', create, 'icon-button overview-lane-add');
        add.title = t('overview.boardAdd');
        add.setAttribute('aria-label', add.title);
        add.setAttribute('aria-haspopup', 'dialog');
        add.append(icon('plus'));
        head.append(add);
        const more = button('', create, 'text-button overview-lane-new');
        more.setAttribute('aria-haspopup', 'dialog');
        more.append(icon('plus'), element('span', '', t('overview.new')));
        lane.append(more);
      }
      board.append(lane);
    }
    host.replaceChildren(board);
  }
  // The card view: one card per language row with its proposed total against the volume and its
  // BUG count by grade, as two rings or as bars (Schema v2 constraint overview-cards).
  const share = value => t('format.percent', { value: number.format(Math.round(value * 1000) / 10) });
  // A ring of some values in their colours; an empty ring when there is nothing to show.
  function ring(className, values, colors, label, big, small) {
    const total = values.reduce((sum, value) => sum + value, 0);
    let start = 0;
    const stops = values.flatMap((value, index) => {
      if (!value) return [];
      const end = start + value / total * 100;
      const stop = colors[index] + ' ' + start.toFixed(3) + '% ' + end.toFixed(3) + '%';
      start = end;
      return [stop];
    });
    const chart = element('span', 'card-ring ' + className);
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', label);
    chart.style.background = 'conic-gradient(' + (stops.length ? stops.join(', ') : 'var(--chart-rest) 0 100%') + ')';
    const center = element('span', 'card-ring-center');
    center.append(element('strong', '', big), element('small', '', small));
    chart.append(center);
    return chart;
  }
  function legendItem(color, name, value) {
    const item = element('span', 'card-legend-item');
    const mark = element('i');
    mark.style.background = color;
    item.append(mark, element('span', '', name), element('b', '', value));
    return item;
  }
  function pies(chart) {
    const count = value => number.format(value);
    const rate = chart.rate == null ? t('common.dash') : t('format.percent', { value: number.format(Math.round(chart.rate * 100)) });
    const total = chart.volume ? t('overview.cardTotal', { proposed: count(chart.proposed), volume: count(chart.volume) })
      : t(chart.proposed ? 'overview.cardNoVolume' : 'overview.cardNoData');
    const mainLabel = t(chart.known ? 'overview.cardMainLabel' : 'overview.cardMainLabelUnknown',
      { volume: count(chart.volume), proposed: count(chart.proposed), bug: count(chart.bug), opinion: count(chart.opinion) });
    const block = (title, chartElement) => {
      const box = element('span', 'card-ring-block');
      box.append(element('span', 'card-ring-title', title), chartElement);
      return box;
    };
    const rings = element('span', 'card-rings');
    rings.append(block(t('overview.cardMainTitle'), ring('is-main', chart.main, mainColors, mainLabel, rate, total)),
      block(t('overview.cardGradeTitle'), ring('is-grades', chart.grades, gradeColors,
        chart.known ? t('overview.cardGradeLabel', { bug: count(chart.bug) }) : t('overview.cardGradeUnknown'),
        chart.known ? count(chart.bug) : t('common.dash'), t('overview.cardBug'))));
    const main = element('span', 'card-main-legend');
    if (chart.known) main.append(legendItem(mainColors[0], t('overview.cardBug'), count(chart.bug)), legendItem(mainColors[1], t('overview.opinions'), count(chart.opinion)));
    else main.append(legendItem(mainColors[0], t('overview.issues'), count(chart.proposed)));
    main.append(legendItem(mainColors[2], t('overview.cardRemaining'), count(chart.remaining)));
    const grades = element('span', 'card-grade-legend');
    if (!chart.known) grades.append(element('span', 'card-grade-empty', t('overview.cardTotalOnly')));
    else if (chart.bug) {
      chart.grades.forEach((value, index) => grades.append(legendItem(gradeColors[index], gradeNames[index],
        t('overview.cardGradeShare', { count: count(value), share: share(chart.gradeShares[index]) }))));
    }
    return [rings, main, grades];
  }
  function bars(chart) {
    const count = value => number.format(value);
    const box = element('span', 'card-bars');
    const summary = element('span', 'card-bars-summary');
    summary.append(element('strong', '', t('overview.cardBugCount', { bug: chart.known ? count(chart.bug) : t('common.dash') })),
      element('span', '', t('overview.cardProposedOfVolume', { proposed: count(chart.proposed), volume: count(chart.volume) })));
    box.append(summary);
    if (!chart.known) box.append(element('span', 'card-bars-note', t('overview.cardTotalOnly')));
    const maximum = Math.max(1, ...chart.grades);
    const list = element('span', 'card-grade-bars');
    list.setAttribute('role', 'img');
    list.setAttribute('aria-label', chart.known
      ? gradeNames.map((name, index) => name + ' ' + count(chart.grades[index])).join(t('gantt.milestoneSeparator')) : t('overview.cardGradeUnknown'));
    chart.grades.forEach((value, index) => {
      const row = element('span', 'card-grade-bar');
      const track = element('span', 'card-grade-track');
      const fill = element('span');
      fill.style.width = (chart.known ? Math.round(value / maximum * 100) : 0) + '%';
      fill.style.background = gradeColors[index];
      track.append(fill);
      row.append(element('b', '', gradeNames[index]), track, element('span', '', chart.known ? count(value) : t('common.dash')));
      list.append(row);
    });
    box.append(list);
    return [box];
  }
  // How much of what was submitted to HP was fixed (Schema v2 constraint hp-fix-rate): the rate,
  // the two counts it is made of, and a bar. Nothing was submitted: a dash and an empty bar.
  function fixRate(chart) {
    const count = value => number.format(value);
    const box = element('span', 'card-fix');
    const head = element('span', 'card-fix-head');
    head.append(element('span', '', t('overview.hpFixRateName')),
      element('strong', '', chart.fixRate == null ? t('common.dash') : share(chart.fixRate)),
      element('small', '', t('overview.cardFixOf', { fixed: count(chart.hpFixed), submitted: count(chart.hpSubmitted) })));
    const track = element('span', 'card-grade-track');
    const fill = element('span');
    fill.style.width = Math.min(100, Math.round((chart.fixRate || 0) * 100)) + '%';
    track.append(fill);
    box.append(head, track);
    return box;
  }
  function metricCard(node) {
    const chart = cardChart(node.metrics);
    const count = value => number.format(value);
    const place = node.path.slice(1, -1).join(separator);
    const status = Object.hasOwn(statuses, node.record.status) ? node.record.status : 'todo';
    let title = node;
    while (title.parent) title = title.parent;
    const box = button('', () => detail(node), 'overview-metric-card');
    box.setAttribute('aria-label', t(chart.known ? 'overview.cardLabel' : 'overview.cardLabelUnknown', { name: node.name,
      path: node.path.slice(0, -1).join(separator), volume: count(chart.volume), proposed: count(chart.proposed), bug: count(chart.bug),
      opinion: count(chart.opinion) }));
    const top = element('span', 'overview-card-head');
    const state = statusTag(status);
    top.append(element('span', 'tag overview-card-tag' + (titleColors.has(title.record.color) ? ' title-color-' + title.record.color : ''),
      node.path[0]), state);
    const parent = element('span', 'overview-card-parent', place);
    parent.title = place;
    box.append(top, element('strong', 'overview-card-title', node.name), parent, ...(chartMode === 'bars' ? bars(chart) : pies(chart)),
      fixRate(chart));
    // The volume is what the proposed total is measured against, so a total without or beyond it is pointed out.
    const note = chart.volume === 0 && chart.proposed > 0 ? t('overview.cardNeedsVolume')
      : chart.excess > 0 ? t('overview.cardExcess', { count: count(chart.excess) }) : '';
    if (note) box.append(element('span', 'overview-card-note', note));
    return box;
  }
  function renderCards(nodes) {
    chartMode = savedChartMode();
    const modes = modeControl([['pies', 'overview.pies'], ['bars', 'overview.bars']], chartMode, mode => {
      chartMode = mode;
      window.FlowDeskViewSettings.write('cardChart', mode);
      renderCards(nodes);
      controls.querySelector('[aria-pressed="true"]')?.focus();
    });
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', t('overview.cardModes'));
    const rows = nodes.filter(item => item.kind === 'LanguageRow');
    const grid = element('div', 'overview-cards');
    grid.append(...rows.map(metricCard));
    // Pies or bars is chosen in the top bar (controls); the cards take the page.
    controls.replaceChildren(modes);
    host.replaceChildren(rows.length ? grid : empty('overview.noLanguageRows'));
  }
  // The time chart is drawn by overview-gantt.js, the work-hours records by overview-hours.js.
  return { render(view, nodes) {
    if (view === 'board') renderBoard(nodes);
    else if (view === 'cards') renderCards(nodes);
  } };
};
