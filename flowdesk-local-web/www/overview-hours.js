'use strict';

// The work-hours records of the overview. The view keeps no data of its own: it lists the daily
// records of a period (DailyWorkEntry of Schema v2), by date or added up along the hierarchy.
window.FlowDeskHoursData = (() => {
  const dayMs = 86400000;
  const lower = value => String(value || '').toLowerCase();
  const dateKey = date => date.toISOString().slice(0, 10);

  function isDateKey(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && dateKey(date) === value;
  }
  // month: the first day of a month (yyyy-MM-01).
  function shiftMonth(month, offset) {
    return dateKey(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + offset, 1)));
  }
  // The six weeks a calendar shows for a month, starting on a Sunday.
  function monthCells(month) {
    const first = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1));
    const start = first.getTime() - first.getUTCDay() * dayMs;
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start + index * dayMs);
      return { date: dateKey(date), inMonth: date.getUTCMonth() === first.getUTCMonth() };
    });
  }
  // A click on a day of the calendar. A range takes two clicks, in either order.
  function pick(draft, date, mode) {
    if (!isDateKey(date)) return draft;
    if (mode === 'day') return { start: date, end: date, pickingEnd: false };
    if (!draft.pickingEnd) return { start: date, end: null, pickingEnd: true };
    return { start: date < draft.start ? date : draft.start, end: date < draft.start ? draft.start : date, pickingEnd: false };
  }
  function preset(kind, today) {
    if (!isDateKey(today)) return null;
    if (kind === 'today') return { start: today, end: today, mode: 'day' };
    const date = new Date(today + 'T00:00:00Z');
    if (kind === 'week') {
      const monday = date.getTime() - ((date.getUTCDay() + 6) % 7) * dayMs;
      return { start: dateKey(new Date(monday)), end: dateKey(new Date(monday + 6 * dayMs)), mode: 'range' };
    }
    if (kind === 'month') {
      return { start: today.slice(0, 7) + '-01',
        end: dateKey(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0))), mode: 'range' };
    }
    return null;
  }

  // Where each language row sits: its title, version, task and language, in the order of the
  // overview. Archived rows are included, because the hours worked on them stay on record.
  // Each list holds records of Schema v2 in display order; languageName gives the label of a language.
  function buildPlaces({ titles = [], versions = [], tasks = [], rows = [], languageName }) {
    const index = records => new Map(records.map((record, order) => [lower(record.id), { record, order }]));
    const titleById = index(titles), versionById = index(versions), taskById = index(tasks);
    const part = (kind, item, label) => ({ key: kind + ':' + lower(item.record.id), kind, label, order: item.order,
      archived: !!item.record.archivedAt });
    // plans: what is planned for each language row, and what was corrected by hand on its hours.
    const places = { rows: new Map(), titles: new Map(), plans: new Map() };
    for (const title of titleById.values()) places.titles.set(lower(title.record.id), part('Title', title, title.record.name));
    rows.forEach((record, order) => {
      const task = taskById.get(lower(record.taskId));
      const version = task && versionById.get(lower(task.record.versionId));
      const title = version && titleById.get(lower(version.record.titleId));
      if (!title) return;
      places.plans.set(lower(record.id), { plannedHours: Number.isFinite(record.plannedHours) ? record.plannedHours : 0,
        adjustment: Number.isSafeInteger(record.actualMinutesAdjustment) ? record.actualMinutesAdjustment : 0 });
      places.rows.set(lower(record.id), [part('Title', title, title.record.name), part('Version', version, version.record.name),
        part('Task', task, task.record.name), part('LanguageRow', { record, order }, languageName(record.languageOptionId))]);
    });
    return places;
  }

  function entry(record, kind, nodes) {
    const path = nodes.map(node => node.label);
    return { id: record.id, date: record.workDate, memberId: record.memberMemberId, minutes: record.minutes, kind, nodes, path,
      pathText: path.join(' / '), archived: nodes.some(node => node.archived), note: record.completedToday || '',
      rowId: kind === 'direct' ? lower(record.languageRowId) : '' };
  }
  // One line per daily record of the period: where the hours belong and who worked them.
  // work: direct records, indirectWork: indirect ones; both without the cancelled records.
  // memberIds: null for everyone, or the lower-case IDs to keep. labels: the names for indirect work
  // as a whole (indirect), for indirect work without a name (unnamed), for a language row that
  // cannot be found (missing) and for a title that cannot be found (unknownTitle).
  function listEntries({ work = [], indirectWork = [], places, labels, start = '', end = '', memberIds = null, memberOrder = new Map() }) {
    const wanted = record => (!start || record.workDate >= start) && (!end || record.workDate <= end) &&
      (memberIds === null || memberIds.has(lower(record.memberMemberId)));
    const entries = [];
    for (const record of work) {
      if (!wanted(record)) continue;
      const titleKey = lower(record.titleId);
      const nodes = places.rows.get(lower(record.languageRowId)) || [
        places.titles.get(titleKey) || { key: 'Title:' + titleKey, kind: 'Title', label: labels.unknownTitle, order: Infinity, archived: false },
        { key: 'Missing:' + titleKey, kind: 'Missing', label: labels.missing, order: Infinity, archived: false }];
      entries.push(entry(record, 'direct', nodes));
    }
    // Indirect work belongs to no title. It has a place of its own beside the titles, and under
    // that one place for each kind of work: the name it was recorded with.
    const indirectPlace = { key: 'Indirect', kind: 'IndirectGroup', label: labels.indirect, order: Infinity, archived: false };
    for (const record of indirectWork) {
      if (!wanted(record)) continue;
      const name = String(record.indirectWorkName || '').trim() || labels.unnamed;
      entries.push(entry(record, 'indirect', [indirectPlace,
        { key: 'Indirect:' + name, kind: 'Indirect', label: name, order: Infinity, archived: false }]));
    }
    const rank = id => memberOrder.get(lower(id)) ?? Infinity;
    return entries.sort((a, b) => b.date.localeCompare(a.date) || rank(a.memberId) - rank(b.memberId) ||
      a.pathText.localeCompare(b.pathText));
  }

  // What each language row measured day by day: its progress and its cumulative count. They are
  // the records of the row and the day (LanguageRowDay of Schema v2, constraint language-row-day),
  // written whenever a value of the row changes. For days from before those records were kept,
  // they are what the daily records of the day keep: one set for a row and a day, given by the
  // record saved last. A value of the day record stands before that of a daily record.
  // work: the direct records of every day, not of the period only, since a day is compared with
  // the day measured before it. The days of a row are in order.
  function readings(work = [], days = []) {
    const byRow = new Map();
    const dayOf = (rowId, date) => {
      const row = lower(rowId);
      if (!byRow.has(row)) byRow.set(row, new Map());
      const found = byRow.get(row);
      if (!found.has(date)) found.set(date, { date, progress: null, proposed: null, saved: '' });
      return found.get(date);
    };
    for (const record of work) {
      const progress = record.progressAtWorkDate ?? null, proposed = record.proposedTotalAtWorkDate ?? null;
      if (progress === null && proposed === null) continue;
      const day = dayOf(record.languageRowId, record.workDate);
      const saved = String(record.updatedAt || '');
      if (saved >= day.saved) Object.assign(day, { progress, proposed, saved });
    }
    for (const record of days) {
      const progress = record.progressPercent ?? null, proposed = record.proposedTotal ?? null;
      if (progress === null && proposed === null) continue;
      const day = dayOf(record.languageRowId, record.date);
      if (progress !== null) day.progress = progress;
      if (proposed !== null) day.proposed = proposed;
    }
    return new Map([...byRow].map(([row, found]) => [row,
      [...found.values()].sort((a, b) => a.date.localeCompare(b.date)).map(({ saved, ...day }) => day)]));
  }

  // The entries as the table of the rows over time: one line for a language row (or one kind of
  // indirect work) and a day, with the hours of that day and what the row measured on it, and in
  // it the work of each member. progressChange and proposedChange are the difference to the day
  // the row was measured before, however long ago; null when there is nothing to compare.
  // remainingAt: what is still planned for a language row at the end of a day (remainingAt below).
  // quiet: { places, start, end, rowKey } to add the days of the period on which a row (of the
  // row of the hierarchy rowKey, or any) was measured and nobody recorded work on it: a value
  // that came from a file or was typed in the overview. Such a line has no work and no hours.
  function dayLines(entries, readingsByRow = new Map(), memberOrder = new Map(), remainingAt = () => null, quiet = null) {
    const rank = id => memberOrder.get(lower(id)) ?? Infinity;
    const lines = new Map();
    for (const item of entries) {
      const placeKey = item.nodes.at(-1).key;
      const key = item.date + '|' + placeKey;
      if (!lines.has(key)) {
        lines.set(key, { key, date: item.date, kind: item.kind, placeKey, nodes: item.nodes, pathText: item.pathText,
          archived: item.archived, rowId: item.rowId, minutes: 0, work: [] });
      }
      const line = lines.get(key);
      line.minutes += item.minutes;
      line.work.push({ id: item.id, memberId: item.memberId, minutes: item.minutes, note: item.note });
    }
    if (quiet) {
      for (const [rowId, days] of readingsByRow) {
        const nodes = quiet.places.rows.get(rowId);
        if (!nodes || (quiet.rowKey && !nodes.some(node => node.key === quiet.rowKey))) continue;
        const placeKey = nodes.at(-1).key;
        for (const day of days) {
          if ((quiet.start && day.date < quiet.start) || (quiet.end && day.date > quiet.end)) continue;
          const key = day.date + '|' + placeKey;
          if (lines.has(key)) continue;
          lines.set(key, { key, date: day.date, kind: 'direct', placeKey, nodes, pathText: nodes.map(node => node.label).join(' / '),
            archived: nodes.some(node => node.archived), rowId, minutes: 0, work: [] });
        }
      }
    }
    return [...lines.values()].map(line => {
      line.work.sort((a, b) => rank(a.memberId) - rank(b.memberId));
      const days = (line.rowId && readingsByRow.get(line.rowId)) || [];
      const now = days.find(day => day.date === line.date) || null;
      const change = name => {
        if (!now || now[name] === null) return null;
        let before = null;
        for (const day of days) {
          if (day.date >= line.date) break;
          if (day[name] !== null) before = day[name];
        }
        return before === null ? null : now[name] - before;
      };
      return { ...line, progress: now ? now.progress : null, proposed: now ? now.proposed : null,
        progressChange: change('progress'), proposedChange: change('proposed'),
        remainingMinutes: line.rowId ? remainingAt(line.rowId, line.date) : null };
    }).sort((a, b) => b.date.localeCompare(a.date) || (a.kind === b.kind ? 0 : a.kind === 'direct' ? -1 : 1) ||
      a.pathText.localeCompare(b.pathText));
  }

  // The entries of one row of the hierarchy and of everything below it.
  function within(entries, rowKey) {
    return rowKey ? entries.filter(item => item.nodes.some(node => node.key === rowKey)) : entries;
  }

  // The hours still planned for the language rows of a row of the hierarchy (rowKey; none: every
  // row) on the day the period ends: what is planned for them, less what anyone worked on them up
  // to that day and what was corrected by hand on a row - the hours as the overview counts them
  // (Schema v2 constraint actual-hours-adjustment), so with a period that ends today this is the
  // remaining time the overview shows. work: the direct records of every day and every member.
  // null where there is no language row (indirect work).
  function remaining({ places, work = [], rowKey = null, end = '' }) {
    const worked = new Map();
    for (const record of work) {
      if (end && record.workDate > end) continue;
      const row = lower(record.languageRowId);
      worked.set(row, (worked.get(row) || 0) + record.minutes);
    }
    let rowCount = 0, plannedHours = 0, actualMinutes = 0;
    for (const [row, nodes] of places.rows) {
      if (rowKey && !nodes.some(node => node.key === rowKey)) continue;
      const plan = places.plans?.get(row) || { plannedHours: 0, adjustment: 0 };
      rowCount++;
      plannedHours += plan.plannedHours;
      actualMinutes += Math.max(0, (worked.get(row) || 0) + plan.adjustment);
    }
    return rowCount ? { plannedHours, actualMinutes, remainingMinutes: Math.round(plannedHours * 60 - actualMinutes) } : null;
  }
  // The same for one language row at the end of a day: (rowId, date) gives the minutes still
  // planned then, or null for a row that is not known.
  function remainingAt({ places, work = [] }) {
    const byRow = new Map();
    for (const record of work) {
      const row = lower(record.languageRowId);
      if (!byRow.has(row)) byRow.set(row, new Map());
      const days = byRow.get(row);
      days.set(record.workDate, (days.get(record.workDate) || 0) + record.minutes);
    }
    // For each row, the minutes worked on it up to the end of each day it was worked on, in the order of the days.
    for (const [row, days] of byRow) {
      let sum = 0;
      byRow.set(row, [...days].sort((a, b) => a[0].localeCompare(b[0])).map(([date, minutes]) => [date, sum += minutes]));
    }
    return (rowId, date) => {
      const plan = places.plans?.get(rowId);
      if (!plan) return null;
      let worked = 0;
      for (const [day, minutes] of byRow.get(rowId) || []) {
        if (day > date) break;
        worked = minutes;
      }
      return Math.round(plan.plannedHours * 60 - Math.max(0, worked + plan.adjustment));
    };
  }

  return { isDateKey, shiftMonth, monthCells, pick, preset, buildPlaces, listEntries, readings, dayLines, within, remaining, remainingAt };
})();

// One month of a date picker: the steps and choices that lead to other months, and its days.
// The work-hours records and the time chart of the overview both pick their period with it.
// draft: { start, end } as far as chosen. forward: the heading also has a step to the next month.
// The callbacks get the selector of the control to focus once the picker is drawn again.
window.createFlowDeskCalendar = function createFlowDeskCalendar({ t, locale, element, icon }) {
  const data = window.FlowDeskHoursData;
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' });
  return function calendar({ month, draft, today, second = false, forward = second, onStep, onJump, onPick }) {
    const year = Number(month.slice(0, 4)), monthNumber = Number(month.slice(5, 7));
    const box = element('div', 'hours-calendar');
    const head = element('div', 'hours-calendar-head');
    const step = (offset, label) => {
      const control = element('button', 'icon-button hours-step');
      control.type = 'button';
      control.dataset.calendarStep = offset;
      control.title = label;
      control.setAttribute('aria-label', label);
      control.append(icon('chevron'));
      control.addEventListener('click', () => onStep(offset, '[data-calendar-step="' + offset + '"]'));
      return control;
    };
    if (second) head.append(element('strong', '', t('hours.yearMonth', { year, month: monthNumber })));
    else {
      const years = element('select'), months = element('select');
      years.dataset.calendarYear = '';
      months.dataset.calendarMonth = '';
      years.setAttribute('aria-label', t('hours.yearLabel'));
      months.setAttribute('aria-label', t('hours.monthLabel'));
      for (let value = year - 10; value <= year + 10; value++) years.add(new Option(t('hours.year', { year: value }), value));
      for (let value = 1; value <= 12; value++) months.add(new Option(t('hours.month', { month: value }), value));
      years.value = year;
      months.value = monthNumber;
      const jump = selector => () => onJump(years.value + '-' + String(months.value).padStart(2, '0') + '-01', selector);
      years.addEventListener('change', jump('[data-calendar-year]'));
      months.addEventListener('change', jump('[data-calendar-month]'));
      const selects = element('div', 'hours-month-select');
      selects.append(years, months);
      head.append(step(-1, t('hours.previousMonth')), selects);
    }
    if (forward) head.append(step(1, t('hours.nextMonth')));
    const names = element('div', 'hours-weekdays');
    // 2023-01-01 was a Sunday.
    for (let day = 0; day < 7; day++) names.append(element('span', '', weekday.format(new Date(Date.UTC(2023, 0, 1 + day)))));
    const days = element('div', 'hours-days');
    for (const cell of data.monthCells(month)) {
      const chosen = cell.date === draft.start || cell.date === draft.end;
      const inside = draft.end && cell.date > draft.start && cell.date < draft.end;
      const day = element('button', 'hours-day' + (cell.inMonth ? '' : ' is-outside') + (cell.date === today ? ' is-today' : '') +
        (inside ? ' is-inside' : '') + (chosen ? ' is-chosen' : ''), String(Number(cell.date.slice(8))));
      day.type = 'button';
      // The same day can be shown in both months of a range; the focus returns to the one in its own month.
      if (cell.inMonth) day.dataset.calendarDate = cell.date;
      day.setAttribute('aria-label', cell.date);
      day.setAttribute('aria-pressed', String(chosen));
      day.addEventListener('click', () => onPick(cell.date, '[data-calendar-date="' + cell.date + '"]'));
      days.append(day);
    }
    box.append(head, names, days);
    return box;
  };
};

// The view: its controls sit in the top bar next to the view tabs, and the table of the rows over
// time fills the page. A row of the hierarchy is chosen by its name, and then only it is shown.
window.createFlowDeskHoursView = function createFlowDeskHoursView({
  t, locale, element, icon, localDateKey, memberName, host
}) {
  const $ = id => document.getElementById(id);
  const data = window.FlowDeskHoursData;
  const controls = $('overviewHoursControls');
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const drawCalendar = window.createFlowDeskCalendar({ t, locale, element, icon });
  const separator = t('format.pathSeparator');
  const lower = value => String(value || '').toLowerCase();
  const hours = minutes => number.format(minutes / 60);
  const today = () => localDateKey(new Date());
  const fullDate = date => date.replaceAll('-', '/');
  const shortDate = date => date.slice(5).replace('-', '/');
  const labels = { indirect: t('daily.indirectWork'), unnamed: t('common.unset'), missing: t('daily.unknownLanguage'),
    unknownTitle: t('common.unset') };
  let context = { work: [], indirectWork: [], places: { rows: new Map(), titles: new Map() }, members: [] };
  let active = false;
  // null: everyone. Otherwise the lower-case IDs of the chosen members.
  let selectedMembers = null;
  // Indirect work belongs to no title, so it is shown or left out by its own choice.
  let showIndirect = true;
  let period ={ start: today().slice(0, 7) + '-01', end: today() };
  let dateMode = 'range';
  // While the period panel is open: { mode, cursor (first day of the month shown), draft }.
  let picker = null;
  let memberMenuOpen = false;
  // The row whose table over time is shown, with the rows above it: { key, nodes: [{ key, label, kind }] }.
  // null: every row.
  let scope = null;
  // What the language rows measured on each day (data.readings), read once for the data that is shown.
  let measured = new Map();
  // What is still planned for a language row at the end of a day (data.remainingAt), for the same data.
  let leftAt = () => null;

  const memberOrder = () => new Map(context.members.map((member, index) => [lower(member.id), index]));
  const periodText = (short = false) => {
    const show = short ? shortDate : fullDate;
    return dateMode === 'day' ? show(period.start) : t(short ? 'hours.rangeShort' : 'hours.range', { start: show(period.start), end: show(period.end) });
  };
  function button(label, action, className = '') {
    const control = element('button', className, label);
    control.type = 'button';
    control.addEventListener('click', action);
    return control;
  }
  function modeGroup(label, choices, current, change) {
    const group = element('div', 'overview-modes');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    for (const [value, text] of choices) {
      const option = button(text, () => change(value));
      option.dataset.hoursChoice = value;
      option.setAttribute('aria-pressed', String(value === current));
      group.append(option);
    }
    return group;
  }
  // Draws everything again and puts the focus back on the control that was used.
  function redraw(focus) {
    render();
    if (focus) (controls.querySelector(focus) || host.querySelector(focus))?.focus();
  }

  function memberPicker() {
    const ids = context.members.map(member => lower(member.id));
    const count = selectedMembers === null ? ids.length : ids.filter(id => selectedMembers.has(id)).length;
    const label = count === ids.length ? t('overview.allMembers') : count ? t('hours.memberCount', { count }) : t('hours.noMembers');
    const wrap = element('div', 'hours-member-picker');
    const trigger = button('', () => {
      memberMenuOpen = !memberMenuOpen;
      picker = null;
      redraw(memberMenuOpen ? '[data-hours-member="all"]' : '#hoursMemberToggle');
    }, 'secondary hours-trigger');
    trigger.id = 'hoursMemberToggle';
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', String(memberMenuOpen));
    trigger.append(element('span', '', t('hours.members', { label })), icon('chevron'));
    wrap.append(trigger);
    if (!memberMenuOpen) return wrap;
    const menu = element('div', 'hours-menu');
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', t('hours.pickMembers'));
    function option(value, text, checked) {
      const line = element('label', 'hours-member-option');
      const box = element('input');
      box.type = 'checkbox';
      box.checked = checked;
      box.dataset.hoursMember = value;
      box.addEventListener('change', () => {
        if (value === 'all') selectedMembers = box.checked ? null : new Set();
        else {
          const next = new Set(selectedMembers === null ? ids : selectedMembers);
          if (box.checked) next.add(value);
          else next.delete(value);
          selectedMembers = ids.every(id => next.has(id)) ? null : next;
        }
        redraw('[data-hours-member="' + value + '"]');
      });
      line.append(box, element('span', '', text));
      return line;
    }
    const head = element('div', 'hours-menu-head');
    head.append(option('all', t('overview.allMembers'), count === ids.length), button(t('hours.clearMembers'), () => {
      selectedMembers = new Set();
      redraw('[data-hours-member="all"]');
    }, 'text-button'));
    const list = element('div', 'hours-member-options');
    for (const member of context.members) {
      const id = lower(member.id);
      list.append(option(id, member.displayName || member.id, selectedMembers === null || selectedMembers.has(id)));
    }
    menu.append(head, list);
    wrap.append(menu);
    return wrap;
  }

  function commitPeriod(next, nextMode) {
    period = { start: next.start, end: next.end };
    dateMode = nextMode;
    picker = null;
    redraw('#hoursPeriodToggle');
  }
  function calendar(month, second) {
    return drawCalendar({ month, second, forward: second || picker.mode === 'day', draft: picker.draft, today: today(),
      onStep: (offset, focus) => { picker.cursor = data.shiftMonth(picker.cursor, offset); redraw(focus); },
      onJump: (next, focus) => { picker.cursor = next; redraw(focus); },
      onPick: (date, focus) => {
        picker.draft = data.pick(picker.draft, date, picker.mode);
        if (picker.mode === 'day') commitPeriod(picker.draft, 'day');
        else redraw(picker.draft.end ? '#hoursPeriodConfirm' : focus);
      } });
  }
  function periodPicker() {
    const wrap = element('div', 'hours-period-picker');
    const trigger = button('', () => {
      picker = picker ? null : { mode: dateMode, cursor: period.start.slice(0, 7) + '-01', draft: { ...period, pickingEnd: false } };
      memberMenuOpen = false;
      redraw(picker ? '[data-calendar-year]' : '#hoursPeriodToggle');
    }, 'secondary hours-trigger');
    trigger.id = 'hoursPeriodToggle';
    trigger.title = periodText();
    trigger.setAttribute('aria-label', t('hours.period', { period: periodText() }));
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', String(!!picker));
    trigger.append(icon('calendar'), element('span', 'hours-period-full', periodText()), element('span', 'hours-period-compact', periodText(true)),
      icon('chevron'));
    wrap.append(trigger);
    if (!picker) return wrap;
    const panel = element('div', 'hours-menu hours-period-panel' + (picker.mode === 'day' ? ' is-single' : ''));
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', t('hours.pickPeriod'));
    const modes = modeGroup(t('hours.pickPeriod'), [['day', t('hours.singleDay')], ['range', t('hours.dateRange')]], picker.mode, next => {
      picker.mode = next;
      const day = picker.draft.end || picker.draft.start;
      picker.draft = next === 'day' ? { start: day, end: day, pickingEnd: false } : { ...period, pickingEnd: false };
      redraw('.hours-period-panel [data-hours-choice="' + next + '"]');
    });
    const calendars = element('div', 'hours-calendars');
    calendars.append(calendar(picker.cursor, false));
    if (picker.mode === 'range') calendars.append(calendar(data.shiftMonth(picker.cursor, 1), true));
    const foot = element('div', 'hours-period-foot');
    const shortcuts = element('div', 'actions');
    for (const [kind, key] of [['today', 'overview.today'], ['week', 'weekly.thisWeek'], ['month', 'hours.thisMonth']]) {
      shortcuts.append(button(t(key), () => {
        const next = data.preset(kind, today());
        if (next) commitPeriod(next, next.mode);
      }, 'text-button'));
    }
    const actions = element('div', 'actions');
    actions.append(button(t('common.cancel'), () => { picker = null; redraw('#hoursPeriodToggle'); }, 'secondary'));
    if (picker.mode === 'range') {
      const confirm = button(t('hours.confirmPeriod'), () => { if (picker.draft.end) commitPeriod(picker.draft, 'range'); });
      confirm.id = 'hoursPeriodConfirm';
      confirm.disabled = !picker.draft.end;
      actions.append(confirm);
    }
    foot.append(shortcuts, actions);
    panel.append(modes, calendars, foot);
    wrap.append(panel);
    return wrap;
  }
  function indirectChoice() {
    const line = element('label', 'hours-check');
    const box = element('input');
    box.type = 'checkbox';
    box.id = 'hoursIndirect';
    box.checked = showIndirect;
    box.addEventListener('change', () => {
      showIndirect = box.checked;
      redraw('#hoursIndirect');
    });
    line.append(box, element('span', '', t('daily.indirectWork')));
    return line;
  }
  function renderControls() {
    controls.replaceChildren(indirectChoice(), memberPicker(), periodPicker());
  }

  const signed = value => {
    const rounded = Math.round(value * 10) / 10;
    return (rounded >= 0 ? '+' : '') + rounded;
  };
  const plainNodes = nodes => nodes.map(({ key, label, kind }) => ({ key, label, kind }));
  // Shows the table over time of one row of the hierarchy and of the rows below it.
  function openRows(nodes) {
    scope = { key: nodes.at(-1).key, nodes: plainNodes(nodes) };
    redraw('.hours-scope button:last-of-type');
  }
  // The rows from the title down to the one that is shown; each of them leads to its own table.
  function scopeTrail() {
    const trail = element('nav', 'hours-scope');
    trail.setAttribute('aria-label', t('hours.scopeLabel'));
    trail.append(button(t('hours.scopeAll'), () => { scope = null; redraw('.hours-timeline .hours-open'); }, 'text-button'));
    scope.nodes.forEach((node, index) => {
      trail.append(icon('chevron'));
      if (index === scope.nodes.length - 1) {
        const here = element('strong', '', node.label);
        here.setAttribute('aria-current', 'true');
        trail.append(here);
      } else trail.append(button(node.label, () => openRows(scope.nodes.slice(0, index + 1)), 'text-button'));
    });
    return trail;
  }
  // A measured value, and next to it how much it changed: the values of a column stay under each
  // other whether a line has a change or not.
  function measureCell(value, change, unit = '') {
    const cell = element('td', 'hours-number');
    if (value === null) return cell;
    const box = element('span', 'hours-measure');
    box.append(element('span', '', number.format(value) + unit),
      element('span', 'hours-change', change === null ? '' : t('daily.delta', { delta: signed(change) })));
    cell.append(box);
    return cell;
  }
  // The table over time: a line for a row and a day, and in it a line for each member who worked
  // on it that day (one member: the two are one line).
  function dayTable(lines, totalMinutes) {
    const shown = scope?.nodes.at(-1);
    // The table of one language row, or of one kind of indirect work, has no column for the place.
    const showPlace = !shown || !['LanguageRow', 'Missing', 'Indirect'].includes(shown.kind);
    const columns = [['date', 'hours.colDate'], ...(showPlace ? [['place', 'hours.colPlace']] : []), ['member', 'label.member'],
      ['hours', 'hours.colHours'], ['remaining', 'hours.colRemaining'], ['progress', 'hours.colProgress'], ['proposed', 'hours.colProposed'],
      ['note', 'hours.colNote']];
    const wrap = element('div', 'table-wrap hours-table-wrap');
    const table = element('table', 'hours-table hours-timeline');
    const head = element('tr');
    for (const [name, key] of columns) {
      const cell = element('th', 'hours-col-' + name, t(key));
      cell.scope = 'col';
      head.append(cell);
    }
    const body = element('tbody');
    const total = element('tr', 'hours-total-row');
    const totalLabel = element('th', '', t('hours.total'));
    totalLabel.scope = 'row';
    totalLabel.colSpan = showPlace ? 3 : 2;
    const totalRest = element('td');
    totalRest.colSpan = 3;
    // Under the hours still planned: those of all the rows that are shown, on the day the period ends.
    const left = data.remaining({ places: context.places, work: context.work, rowKey: scope?.key, end: period.end });
    const totalLeft = element('td', 'hours-number', left ? hours(left.remainingMinutes) : '');
    if (left) {
      totalLeft.title = t('hours.remainingOf', { planned: number.format(left.plannedHours), actual: hours(left.actualMinutes),
        date: fullDate(period.end) });
    }
    total.append(totalLabel, element('td', 'hours-number', hours(totalMinutes)), totalLeft, totalRest);
    body.append(total);
    const depth = scope ? scope.nodes.length : 0;
    lines.forEach((line, index) => {
      // One member that day: one line. Several: the line of the day, and one for each of them.
      // Nobody (the row was only measured that day): the line of the day without work.
      const single = line.work.length === 1;
      const quiet = line.work.length === 0;
      // Where several rows share a day, a heavier line parts the days; the table of one row has a day on every line.
      const row = element('tr', 'hours-day-row' + (showPlace && index && lines[index - 1].date !== line.date ? ' hours-group-start' : ''));
      row.classList.toggle('is-archived', line.archived);
      row.append(element('td', '', fullDate(line.date)));
      if (showPlace) {
        // Every part of the name leads to the table of that row: the title, the version, the task, the language.
        const cell = element('td', 'hours-place');
        cell.title = line.pathText.replaceAll(' / ', separator);
        line.nodes.forEach((node, at) => {
          if (at < depth) return;
          if (at > depth) cell.append(separator);
          const open = button(node.label, () => openRows(line.nodes.slice(0, at + 1)), 'text-button hours-open');
          open.setAttribute('aria-label', t('hours.showRows', { name: line.nodes.slice(0, at + 1).map(part => part.label).join(separator) }));
          cell.append(open);
        });
        row.append(cell);
      }
      row.append(element('td', '', single ? memberName(line.work[0].memberId) : ''),
        element('td', 'hours-number' + (single ? '' : ' hours-day-sum'), quiet ? '' : hours(line.minutes)),
        element('td', 'hours-number', line.remainingMinutes === null ? '' : hours(line.remainingMinutes)),
        measureCell(line.progress, line.progressChange, '%'),
        measureCell(line.proposed, line.proposedChange),
        element('td', 'hours-note', single ? line.work[0].note : ''));
      body.append(row);
      if (single) return;
      for (const work of line.work) {
        const part = element('tr', 'hours-work-row');
        part.classList.toggle('is-archived', line.archived);
        const lead = element('td');
        lead.colSpan = showPlace ? 2 : 1;
        const gap = element('td');
        gap.colSpan = 3;
        part.append(lead, element('td', '', memberName(work.memberId)), element('td', 'hours-number', hours(work.minutes)), gap,
          element('td', 'hours-note', work.note));
        body.append(part);
      }
    });
    if (!lines.length) {
      const row = element('tr');
      const cell = element('td', 'empty', t('overview.noHours'));
      cell.colSpan = columns.length;
      row.append(cell);
      body.append(row);
    }
    const header = element('thead');
    header.append(head);
    table.append(header, body);
    wrap.append(table);
    return wrap;
  }

  function render() {
    if (!active) return;
    renderControls();
    const order = memberOrder();
    const entries = data.listEntries({ work: context.work, indirectWork: showIndirect ? context.indirectWork : [], places: context.places,
      labels, start: period.start, end: period.end, memberIds: selectedMembers, memberOrder: order });
    const shown = data.within(entries, scope?.key);
    // Days on which a row was only measured belong to no member: they are shown while everyone is.
    const quiet = selectedMembers === null ? { places: context.places, start: period.start, end: period.end, rowKey: scope?.key } : null;
    const table = dayTable(data.dayLines(shown, measured, order, leftAt, quiet), shown.reduce((sum, item) => sum + item.minutes, 0));
    host.replaceChildren(...(scope ? [scopeTrail(), table] : [table]));
  }
  function closePopups() {
    if (!picker && !memberMenuOpen) return false;
    picker = null;
    memberMenuOpen = false;
    renderControls();
    return true;
  }

  document.addEventListener('click', event => {
    if (!active) return;
    // A control that was drawn again is no longer in the page, but it still knows the picker it was in.
    const inside = event.target.closest?.(memberMenuOpen ? '.hours-member-picker' : '.hours-period-picker');
    if ((memberMenuOpen || picker) && !inside) closePopups();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !active) return;
    const wasPeriod = !!picker;
    if (closePopups()) {
      event.preventDefault();
      $(wasPeriod ? 'hoursPeriodToggle' : 'hoursMemberToggle')?.focus();
    }
  });

  return {
    // context: { work, indirectWork, places, members, days } of the hierarchy that was loaded
    // (days: what the language rows measured day by day, LanguageRowDay of Schema v2).
    setData(next) {
      context = next;
      measured = data.readings(next.work, next.days || []);
      leftAt = data.remainingAt({ places: next.places, work: next.work });
      render();
    },
    setActive(next) {
      active = next;
      controls.hidden = !next;
      if (!next) {
        picker = null;
        memberMenuOpen = false;
        controls.replaceChildren();
      } else render();
    },
    render
  };
};
