'use strict';

// The time chart of the overview. It keeps no data of its own: a bar is the planned period of a
// version, task or language row (startDate and dueDate of Schema v2), and dragging a bar saves
// those two fields (Schema v2 constraint overview-gantt).
window.FlowDeskGanttData = (() => {
  const dayMs = 86400000;
  const { isDateKey } = window.FlowDeskHoursData;
  const parse = value => new Date(value + 'T00:00:00Z');
  const dateKey = date => date.toISOString().slice(0, 10);
  const addDays = (value, days) => dateKey(new Date(parse(value).getTime() + days * dayMs));
  const cellWidths = { day: 42, week: 112, month: 160 };
  // The dates of a version that the chart marks, in the order of the schedule.
  const milestoneKeys = ['noTouchDate', 'master1Date', 'master2Date', 'bugCloseDate'];

  // The same day of another month, or the last day of that month when it is shorter.
  function shiftMonths(value, months) {
    const date = parse(value);
    const first = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    first.setUTCDate(Math.min(date.getUTCDate(), last));
    return dateKey(first);
  }
  // The period shown around today: one month back and three ahead, three and six, or six and twelve.
  function presetRange(kind, today) {
    const offsets = { near: [-1, 3], middle: [-3, 6], wide: [-6, 12] }[kind];
    if (!offsets || !isDateKey(today)) return null;
    return { start: shiftMonths(today, offsets[0]), end: shiftMonths(today, offsets[1]) };
  }
  // A period runs from its first to its last day and is shorter than two years.
  function isValidRange(range) {
    if (!range || !isDateKey(range.start) || !isDateKey(range.end) || range.start > range.end) return false;
    const limit = parse(range.start);
    limit.setUTCFullYear(limit.getUTCFullYear() + 2);
    return Number.isFinite(limit.getTime()) && range.end < dateKey(limit);
  }
  // One step back or ahead: a week by days, four weeks by weeks, a month by months.
  function shiftRange(range, scale, direction) {
    if (!isValidRange(range) || !Number.isInteger(direction)) return null;
    const days = { day: 7, week: 28 }[scale];
    const next = days ? { start: addDays(range.start, direction * days), end: addDays(range.end, direction * days) }
      : scale === 'month' ? { start: shiftMonths(range.start, direction), end: shiftMonths(range.end, direction) } : null;
    return next && isValidRange(next) ? next : null;
  }
  // The period of the same length that has today in it; unchanged while today is already shown.
  function rangeWithToday(range, today) {
    if (!isValidRange(range) || !isDateKey(today)) return null;
    const length = Math.round((parse(range.end) - parse(range.start)) / dayMs);
    const before = Math.round((parse(today) - parse(range.start)) / dayMs);
    const start = addDays(today, -Math.min(Math.max(before, 0), length));
    return { start, end: addDays(start, length) };
  }

  // The columns of the chart for a period: days, weeks from Monday, or calendar months.
  // start is the first day shown, end the day after the last one.
  function timeline(scale, range) {
    if (!Object.hasOwn(cellWidths, scale) || !isValidRange(range)) return null;
    const base = parse(range.start);
    if (scale === 'month') base.setUTCDate(1);
    else if (scale === 'week') base.setUTCDate(base.getUTCDate() - ((base.getUTCDay() + 6) % 7));
    const after = parse(addDays(range.end, 1));
    const count = scale === 'month'
      ? (after.getUTCFullYear() - base.getUTCFullYear()) * 12 + after.getUTCMonth() - base.getUTCMonth() + (after.getUTCDate() > 1 ? 1 : 0)
      : Math.ceil((after - base) / dayMs / (scale === 'week' ? 7 : 1));
    const periods = Array.from({ length: count }, (_, index) => {
      const from = new Date(base), to = new Date(base);
      if (scale === 'month') {
        from.setUTCMonth(base.getUTCMonth() + index);
        to.setUTCMonth(base.getUTCMonth() + index + 1);
      } else {
        const length = scale === 'day' ? 1 : 7;
        from.setUTCDate(base.getUTCDate() + index * length);
        to.setUTCDate(base.getUTCDate() + (index + 1) * length);
      }
      return { start: dateKey(from), end: dateKey(to), days: Math.round((to - from) / dayMs) };
    });
    const cellWidth = cellWidths[scale];
    return { scale, cellWidth, periods, start: periods[0].start, end: periods.at(-1).end, width: count * cellWidth };
  }
  // Where a day begins on the chart, in pixels from its left edge.
  function dateX(date, line) {
    if (!isDateKey(date) || !line?.periods?.length) return null;
    if (date <= line.start) return 0;
    if (date >= line.end) return line.width;
    const index = line.periods.findIndex(period => date >= period.start && date < period.end);
    const period = line.periods[index];
    return (index + (parse(date) - parse(period.start)) / dayMs / period.days) * line.cellWidth;
  }
  // The middle of a day, where the line of today and the marks of a version stand. Null outside the chart.
  function dayCenter(date, line) {
    if (!isDateKey(date) || !line?.periods?.length || date < line.start || date >= line.end) return null;
    const period = line.periods.find(item => date >= item.start && date < item.end);
    return dateX(date, line) + line.cellWidth / period.days / 2;
  }

  // The days a bar covers. A row with only a due date is drawn from three days before it, a row
  // with only a start date on that one day; a row without dates, or with dates the wrong way
  // round, has no bar.
  function period(record) {
    const start = isDateKey(record?.startDate) ? record.startDate : null;
    const end = isDateKey(record?.dueDate) ? record.dueDate : null;
    if (start && end) return start <= end ? { start, end } : null;
    if (end) return { start: addDays(end, -3), end };
    return start ? { start, end: start } : null;
  }
  function span(record, line) {
    const days = period(record);
    if (!days || !line?.periods?.length) return null;
    const after = addDays(days.end, 1);
    if (after <= line.start || days.start >= line.end) return null;
    const left = dateX(days.start, line);
    return { left, width: dateX(after, line) - left };
  }
  // How many days a drag of some pixels stands for, by the column the bar starts in.
  function dragDays(distance, line, anchor) {
    if (!Number.isFinite(distance) || !line?.periods?.length) return 0;
    const column = line.periods.find(item => anchor >= item.start && anchor < item.end) || line.periods[0];
    return Math.round(distance / line.cellWidth * column.days);
  }
  // The dates after moving the bar (mode move) or one of its ends (start, end) by some days.
  // An end stops at the other end. Null when nothing changes.
  function adjust(record, mode, days) {
    const current = period(record);
    const delta = Math.trunc(days);
    if (!current || !['move', 'start', 'end'].includes(mode) || !Number.isFinite(delta) || !delta) return null;
    let { start, end } = current;
    if (mode !== 'end') start = addDays(start, delta);
    if (mode !== 'start') end = addDays(end, delta);
    if (mode === 'start' && start > current.end) start = current.end;
    if (mode === 'end' && end < current.start) end = current.start;
    if (!isDateKey(start) || !isDateKey(end) || (start === current.start && end === current.end)) return null;
    return { startDate: start, dueDate: end };
  }
  // A date some days on. Null when nothing changes or the date would leave the calendar.
  function shift(date, days) {
    const delta = Math.trunc(days);
    if (!isDateKey(date) || !Number.isFinite(delta) || !delta) return null;
    const next = addDays(date, delta);
    return isDateKey(next) ? next : null;
  }
  // How much of a bar is filled, in percent: the progress of a task or language row, the share of
  // finished tasks of a version. Null when there is nothing to show.
  function progress(kind, metrics) {
    if (kind === 'Version') {
      return metrics?.progressTotalCount > 0 ? metrics.progressCompletedCount / metrics.progressTotalCount * 100 : null;
    }
    return Number.isFinite(metrics?.progressPercent) ? Math.min(100, Math.max(0, metrics.progressPercent)) : null;
  }
  // The marked dates of a row that fall on the chart: the four dates of a version and the dates
  // of custom columns. items: [{ key, date, ... }]. Dates closer than 20 pixels share a mark.
  function milestones(items, line) {
    const marks = items.map(item => ({ ...item, x: dayCenter(item.date, line) }))
      .filter(mark => mark.x != null).sort((a, b) => a.x - b.x);
    const groups = [];
    for (const mark of marks) {
      const last = groups.at(-1);
      if (last && mark.x - last.items.at(-1).x < 20) {
        last.items.push(mark);
        last.x = last.items.reduce((sum, item) => sum + item.x, 0) / last.items.length;
      } else groups.push({ x: mark.x, items: [mark] });
    }
    return groups;
  }

  return { milestoneKeys, shiftMonths, presetRange, isValidRange, shiftRange, rangeWithToday, timeline, dateX, dayCenter,
    period, span, dragDays, adjust, shift, progress, milestones };
})();

// The view. It draws into the table of the list: the name column stays as it is, with its
// handles, names and row buttons, and one cell per row holds the bar of that row.
// entries(): the rows of the list, each with its node and its chart cell. datesOf(node): the
// planned dates of a row, { startDate, dueDate }; those of a task may come from its language
// rows (datesFixed(node)), and its bar then follows theirs and is not dragged itself.
window.createFlowDeskGantt = function createFlowDeskGantt({
  t, locale, element, icon, localDateKey, toolbar, scroller, entries, canEdit, datesOf, datesFixed, marksOf, save, saveMarks, open, relayout,
  message, describeError
}) {
  const data = window.FlowDeskGanttData;
  const hours = window.FlowDeskHoursData;
  const drawCalendar = window.createFlowDeskCalendar({ t, locale, element, icon });
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' });
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const titleColors = new Set(['orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink']);
  // What the filled part of a bar stands for: the finished tasks of a version, the progress of the other rows.
  const progressLabel = node => t(node.kind === 'Version' ? 'overview.completedCountLabel' : 'gantt.progress');
  const today = () => localDateKey(new Date());
  const fullDate = date => date.replaceAll('-', '/');
  const shortDate = date => Number(date.slice(5, 7)) + '/' + Number(date.slice(8));
  const rangeText = (start, end, show = fullDate) => t('hours.range', { start: show(start), end: show(end) });
  let active = false;
  let scale = 'day';
  let range = data.presetRange('near', today());
  // While the period panel is open: { cursor (first day of the month shown), draft }.
  let picker = null;
  // Where the chart scrolls to when it is drawn next: 'today', or null to stay.
  let scrollTo = 'today';
  let drag = null;
  let markDrag = null;
  let pressed = 'move';
  let clickGuard = 0;

  const line = () => data.timeline(scale, range);
  function button(label, action, className = '') {
    const control = element('button', className, label);
    control.type = 'button';
    control.addEventListener('click', action);
    return control;
  }
  // The row above a row that is of some kind: its version for the marks, its title for the colour.
  function above(node, kind) {
    for (let item = node; item; item = item.parent) if (item.kind === kind) return item;
    return null;
  }

  function show(next, focus) {
    if (next.scale) scale = next.scale;
    if (next.range) range = next.range;
    scrollTo = next.keepScroll ? null : 'today';
    picker = null;
    relayout();
    if (focus) toolbar.querySelector(focus)?.focus();
  }
  function redrawToolbar(focus) {
    renderToolbar();
    if (focus) toolbar.querySelector(focus)?.focus();
  }
  function rangePicker() {
    const wrap = element('div', 'hours-period-picker gantt-range');
    const text = rangeText(range.start, range.end);
    const trigger = button('', () => {
      picker = picker ? null : { cursor: range.start.slice(0, 7) + '-01', draft: { ...range, pickingEnd: false } };
      redrawToolbar(picker ? '[data-gantt-input="start"]' : '#ganttRangeToggle');
    }, 'secondary hours-trigger');
    trigger.id = 'ganttRangeToggle';
    trigger.title = text;
    trigger.setAttribute('aria-label', t('gantt.range', { range: text }));
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', String(!!picker));
    // In full, and without the years for a top bar that is short of room (overview.css).
    trigger.append(icon('calendar'), element('span', 'hours-period-full', text),
      element('span', 'hours-period-compact', rangeText(range.start, range.end, shortDate)), icon('chevron'));
    wrap.append(trigger);
    if (!picker) return wrap;
    const { draft } = picker;
    const complete = !!(draft.start && draft.end);
    const valid = data.isValidRange(draft);
    const panel = element('div', 'hours-menu hours-period-panel gantt-range-panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', t('gantt.pickRange'));
    const fields = element('div', 'gantt-range-fields');
    for (const [key, label] of [['start', 'gantt.rangeStart'], ['end', 'gantt.rangeEnd']]) {
      const field = element('label');
      const input = element('input');
      input.type = 'date';
      input.min = '0001-01-01';
      input.max = '9999-12-31';
      input.value = draft[key] || '';
      input.dataset.ganttInput = key;
      input.addEventListener('change', () => {
        picker.draft = { ...picker.draft, [key]: hours.isDateKey(input.value) ? input.value : null, pickingEnd: false };
        if (hours.isDateKey(input.value)) picker.cursor = (picker.draft.start || input.value).slice(0, 7) + '-01';
        redrawToolbar('[data-gantt-input="' + key + '"]');
      });
      field.append(element('span', '', t(label)), input);
      fields.append(field);
    }
    const presets = element('div', 'actions gantt-range-presets');
    for (const kind of ['near', 'middle', 'wide']) {
      presets.append(button(t('gantt.preset.' + kind), () => show({ range: data.presetRange(kind, today()) }, '#ganttRangeToggle'), 'text-button'));
    }
    const calendars = element('div', 'hours-calendars');
    const month = (value, second) => drawCalendar({ month: value, second, draft, today: today(),
      onStep: (offset, focus) => { picker.cursor = hours.shiftMonth(picker.cursor, offset); redrawToolbar(focus); },
      onJump: (next, focus) => { picker.cursor = next; redrawToolbar(focus); },
      onPick: (date, focus) => {
        picker.draft = hours.pick(picker.draft, date, 'range');
        redrawToolbar(data.isValidRange(picker.draft) ? '#ganttRangeConfirm' : focus);
      } });
    calendars.append(month(picker.cursor, false), month(hours.shiftMonth(picker.cursor, 1), true));
    const foot = element('div', 'hours-period-foot');
    // The calendar shows what is chosen; only a period that cannot be shown is put into words.
    const hint = element('span', 'hint', complete && !valid ? t('gantt.rangeInvalid') : '');
    hint.setAttribute('role', 'status');
    const actions = element('div', 'actions');
    const confirm = button(t('hours.confirmPeriod'), () => {
      if (data.isValidRange(picker.draft)) show({ range: { start: picker.draft.start, end: picker.draft.end } }, '#ganttRangeToggle');
    });
    confirm.id = 'ganttRangeConfirm';
    confirm.disabled = !valid;
    actions.append(button(t('common.cancel'), () => { picker = null; redrawToolbar('#ganttRangeToggle'); }, 'secondary'), confirm);
    foot.append(hint, actions);
    panel.append(fields, presets, calendars, foot);
    wrap.append(panel);
    return wrap;
  }
  function renderToolbar() {
    const scales = element('div', 'overview-modes');
    scales.setAttribute('role', 'group');
    scales.setAttribute('aria-label', t('gantt.scale'));
    for (const [value, label] of [['day', 'overview.scaleDay'], ['week', 'overview.scaleWeek'], ['month', 'overview.scaleMonth']]) {
      const option = button(t(label), () => show({ scale: value }, '[data-gantt-scale="' + value + '"]'));
      option.dataset.ganttScale = value;
      option.setAttribute('aria-pressed', String(value === scale));
      scales.append(option);
    }
    const nav = element('div', 'gantt-nav');
    const step = (direction, label) => {
      const control = button('', () => {
        const next = data.shiftRange(range, scale, direction);
        if (next) show({ range: next, keepScroll: true }, '[data-gantt-step="' + direction + '"]');
      }, 'secondary icon-button');
      control.dataset.ganttStep = direction;
      control.title = label;
      control.setAttribute('aria-label', label);
      control.append(icon('chevron'));
      return control;
    };
    nav.append(step(-1, t('gantt.back.' + scale)),
      button(t('overview.today'), () => show({ range: data.rangeWithToday(range, today()) || range }, '#ganttToday'), 'secondary'),
      step(1, t('gantt.ahead.' + scale)));
    nav.children[1].id = 'ganttToday';
    const actions = element('div', 'gantt-actions');
    actions.append(scales, rangePicker(), nav);
    toolbar.replaceChildren(actions);
  }

  function head() {
    const chart = line();
    const now = today();
    const cell = element('th', 'gantt-head');
    cell.scope = 'col';
    cell.setAttribute('aria-label', t('gantt.title'));
    const strip = element('div', 'gantt-periods');
    strip.style.gridTemplateColumns = 'repeat(' + chart.periods.length + ', ' + chart.cellWidth + 'px)';
    for (const period of chart.periods) {
      const first = new Date(period.start + 'T00:00:00Z');
      const year = first.getUTCFullYear(), month = first.getUTCMonth() + 1;
      const box = element('div', 'gantt-period is-' + scale + (now >= period.start && now < period.end ? ' is-today' : '') +
        (scale === 'day' && first.getUTCDay() % 6 === 0 ? ' is-weekend' : ''));
      box.title = fullDate(period.start);
      if (scale === 'day') {
        box.append(element('span', 'gantt-period-month', t('hours.month', { month })), element('span', '', weekday.format(first)),
          element('strong', '', String(first.getUTCDate())));
      } else {
        const last = new Date(new Date(period.end + 'T00:00:00Z').getTime() - 86400000);
        box.append(element('span', '', t('hours.year', { year })), element('strong', '', scale === 'month' ? t('hours.month', { month })
          : rangeText(period.start, last.toISOString().slice(0, 10), shortDate)));
      }
      strip.append(box);
    }
    cell.append(strip);
    return cell;
  }

  function resetBar({ box, left, width }) {
    box.classList.remove('is-adjusting');
    box.style.left = left;
    box.style.width = width;
  }
  function place(box, span, chart, forward) {
    box.style.left = (span ? span.left + 2 : forward ? chart.width - 24 : -24) + 'px';
    box.style.width = (span ? Math.max(20, span.width - 4) : 24) + 'px';
  }
  // Saves the new dates through the save of the list, so the order of the dates is checked and a
  // change made elsewhere in the meantime is combined in the same way.
  async function commit(node, dates, focus) {
    const patch = {};
    for (const key of ['startDate', 'dueDate']) if (dates[key] !== (node.record[key] || null)) patch[key] = dates[key];
    try {
      const result = await save(node, patch);
      if (!result.unsaved) message(t('gantt.datesChanged', { name: node.name, range: rangeText(dates.startDate, dates.dueDate, shortDate) }));
    } catch (error) {
      message(describeError(error), true);
    }
    draw();
    if (focus) scroller.querySelector('[data-gantt-id="' + CSS.escape(node.record.id) + '"] ' + focus)?.focus();
  }
  function bar(node, span, chart) {
    const days = data.period(datesOf(node));
    const title = above(node, 'Title');
    const box = element('div', 'gantt-bar' + (span.width < 36 ? ' is-compact' : '') +
      (titleColors.has(title?.record.color) ? ' title-color-' + title.record.color : ''));
    box.dataset.ganttId = node.record.id;
    place(box, span);
    // The bar carries no name: the row is named in the column on the left. It is filled as far as
    // the row has progressed, and says how far when there is room.
    const done = data.progress(node.kind, node.metrics);
    const share = done == null ? '' : node.kind === 'Version'
      ? t('overview.completedCount', { done: node.metrics.progressCompletedCount, total: node.metrics.progressTotalCount })
      : t('format.percent', { value: number.format(done) });
    const body = element('button', 'gantt-bar-body', share);
    body.type = 'button';
    const range = rangeText(days.start, days.end, shortDate);
    body.title = done == null ? t('gantt.barTitle', { name: node.name, range })
      : t('gantt.barTitleProgress', { name: node.name, range, label: progressLabel(node), progress: share });
    body.setAttribute('aria-label', body.title);
    if (done != null) {
      const fill = element('span', 'gantt-bar-fill');
      fill.style.width = done + '%';
      box.append(fill);
    }
    box.addEventListener('click', event => {
      // A click that ends a drag, or one on a handle, opens nothing.
      if (Date.now() < clickGuard || event.target.closest('.gantt-handle') || (event.detail > 0 && pressed !== 'move')) return;
      open(node);
    });
    if (!canEdit(node) || datesFixed(node)) { box.append(body); return box; }
    const nudge = (mode, focus) => event => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || (mode === 'move' && !event.shiftKey)) return;
      event.preventDefault();
      const dates = data.adjust(node.record, mode, event.key === 'ArrowRight' ? 1 : -1);
      if (dates) void commit(node, dates, focus);
    };
    const handle = (edge, label) => {
      const control = element('button', 'gantt-handle is-' + edge);
      control.type = 'button';
      control.dataset.ganttEdge = edge;
      control.title = t(label);
      control.setAttribute('aria-label', t(label + 'For', { name: node.name }));
      control.addEventListener('keydown', nudge(edge, '[data-gantt-edge="' + edge + '"]'));
      return control;
    };
    body.addEventListener('keydown', nudge('move', '.gantt-bar-body'));
    const tip = element('span', 'gantt-tip');
    tip.setAttribute('aria-hidden', 'true');
    box.append(handle('start', 'gantt.dragStart'), body, handle('end', 'gantt.dragEnd'), tip);
    box.addEventListener('pointerdown', event => {
      if (event.button !== 0 || drag) return;
      pressed = event.target.closest('[data-gantt-edge]')?.dataset.ganttEdge || 'move';
      drag = { node, box, chart, tip, pointerId: event.pointerId, mode: pressed, startX: event.clientX, scrollLeft: scroller.scrollLeft,
        left: box.style.left, width: box.style.width, anchor: days.start, moved: false, dates: null };
      box.setPointerCapture(event.pointerId);
    });
    box.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const distance = event.clientX - drag.startX + scroller.scrollLeft - drag.scrollLeft;
      if (Math.abs(distance) > 5) drag.moved = true;
      if (!drag.moved) return;
      event.preventDefault();
      const moved = data.dragDays(distance, drag.chart, drag.anchor);
      drag.dates = data.adjust(drag.node.record, drag.mode, moved);
      if (!drag.dates) { resetBar(drag); return; }
      drag.box.classList.add('is-adjusting');
      drag.tip.textContent = rangeText(drag.dates.startDate, drag.dates.dueDate, shortDate);
      place(drag.box, data.span(drag.dates, drag.chart), drag.chart, moved > 0);
    }, { passive: false });
    const finish = save => event => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const ended = drag;
      drag = null;
      if (ended.moved) clickGuard = Date.now() + 500;
      if (save && ended.dates) void commit(ended.node, ended.dates);
      else resetBar(ended);
    };
    box.addEventListener('pointerup', finish(true));
    box.addEventListener('pointercancel', finish(false));
    return box;
  }
  // The dates of some marks as text: "ノータッチ日：2026/11/25、1st Master日：2026/11/26".
  function markText(items, show) {
    return items.map(item => t('gantt.milestone', { label: item.label, date: show(item.date) })).join(t('gantt.milestoneSeparator'));
  }
  // changes: [{ mark, date }], the marks of one row and the days they were moved to.
  async function commitMarks(owner, changes, focusKey) {
    try {
      const result = await saveMarks(owner, changes);
      if (!result.unsaved) {
        message(t('gantt.marksChanged', { name: owner.name,
          marks: markText(changes.map(({ mark, date }) => ({ label: mark.label, date })), shortDate) }));
      }
    } catch (error) {
      message(describeError(error), true);
    }
    draw();
    if (!focusKey) return;
    [...scroller.querySelectorAll('button.gantt-milestone')]
      .find(mark => mark.dataset.ganttMark === owner.record.id && mark.dataset.ganttKeys.split(' ').includes(focusKey))?.focus();
  }
  // The marks of a row: buttons on the row itself, dashed lines (continuation) on the rows below a version.
  function marks(owner, chart, continuation) {
    return data.milestones(marksOf(owner), chart).map(group => {
      const first = group.items[0];
      const mark = element(continuation ? 'span' : 'button', 'gantt-milestone is-color-' + first.color + (continuation ? ' is-continuation' : ''));
      mark.style.left = Math.round(group.x * 10) / 10 + 'px';
      if (continuation) { mark.setAttribute('aria-hidden', 'true'); return mark; }
      const label = markText(group.items, fullDate);
      mark.type = 'button';
      mark.title = label;
      mark.setAttribute('aria-label', canEdit(owner) ? t('gantt.markMove', { marks: label }) : label);
      mark.dataset.ganttMark = owner.record.id;
      mark.dataset.ganttKeys = group.items.map(item => item.key).join(' ');
      mark.append(element('span', 'gantt-milestone-label', first.short + (group.items.length > 1 ? '+' + (group.items.length - 1) : '')));
      mark.addEventListener('click', () => { if (Date.now() >= clickGuard) open(owner); });
      if (!canEdit(owner)) return mark;
      // A mark is dragged to another day like the end of a bar; dates that share a mark move together.
      const moved = days => {
        const changes = group.items.map(item => ({ mark: item, date: data.shift(item.date, days) }));
        return changes.every(change => change.date) ? changes : null;
      };
      const tip = element('span', 'gantt-tip');
      tip.setAttribute('aria-hidden', 'true');
      mark.append(tip);
      mark.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        const changes = moved(event.key === 'ArrowRight' ? 1 : -1);
        if (changes) void commitMarks(owner, changes, first.key);
      });
      mark.addEventListener('pointerdown', event => {
        if (event.button !== 0 || markDrag) return;
        markDrag = { mark, tip, pointerId: event.pointerId, startX: event.clientX, scrollLeft: scroller.scrollLeft, left: mark.style.left,
          moved: false, changes: null };
        mark.setPointerCapture(event.pointerId);
      });
      mark.addEventListener('pointermove', event => {
        if (!markDrag || event.pointerId !== markDrag.pointerId) return;
        const distance = event.clientX - markDrag.startX + scroller.scrollLeft - markDrag.scrollLeft;
        if (Math.abs(distance) > 5) markDrag.moved = true;
        if (!markDrag.moved) return;
        event.preventDefault();
        const days = data.dragDays(distance, chart, first.date);
        markDrag.changes = moved(days);
        mark.classList.toggle('is-adjusting', !!markDrag.changes);
        if (!markDrag.changes) { mark.style.left = markDrag.left; return; }
        tip.textContent = markText(markDrag.changes.map(change => ({ label: change.mark.label, date: change.date })), shortDate);
        // Outside the chart the mark waits at the edge it left through.
        const x = data.dayCenter(markDrag.changes[0].date, chart) ?? (days > 0 ? chart.width : 0);
        mark.style.left = Math.round((group.x + x - first.x) * 10) / 10 + 'px';
      }, { passive: false });
      const finish = save => event => {
        if (!markDrag || event.pointerId !== markDrag.pointerId) return;
        const ended = markDrag;
        markDrag = null;
        if (ended.moved) clickGuard = Date.now() + 500;
        if (save && ended.changes) void commitMarks(owner, ended.changes);
        else { mark.classList.remove('is-adjusting'); mark.style.left = ended.left; }
      };
      mark.addEventListener('pointerup', finish(true));
      mark.addEventListener('pointercancel', finish(false));
      return mark;
    });
  }
  function track(node, chart, todayX) {
    const box = element('div', 'gantt-track');
    if (node.kind === 'Title') return box;
    if (todayX != null) {
      const mark = element('span', 'gantt-today-line');
      mark.style.left = todayX + 'px';
      box.append(mark);
    }
    const span = data.span(datesOf(node), chart);
    if (span) box.append(bar(node, span, chart));
    // A row shows its own marks; the rows below a version also carry the lines of that version.
    const version = above(node, 'Version');
    if (version && version !== node) box.append(...marks(version, chart, true));
    box.append(...marks(node, chart, false));
    return box;
  }
  // Draws the bar of every row again, and scrolls to today when the period or the scale changed.
  function draw() {
    if (!active) return;
    const chart = line();
    const todayX = data.dayCenter(today(), chart);
    for (const entry of entries()) entry.chart.replaceChildren(track(entry.node, chart, todayX));
    if (scrollTo !== 'today') return;
    scrollTo = null;
    const name = scroller.querySelector('thead .overview-name');
    const shown = scroller.clientWidth - (name ? name.getBoundingClientRect().width : 0);
    scroller.scrollLeft = Math.max(0, data.dateX(today(), chart) - shown * 0.35);
  }

  document.addEventListener('click', event => {
    if (!picker || event.target.closest('.gantt-range') || !event.target.isConnected) return;
    picker = null;
    renderToolbar();
  });
  toolbar.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !picker) return;
    // The key is used up here: what the bar itself closes on Escape stays open.
    event.preventDefault();
    picker = null;
    redrawToolbar('#ganttRangeToggle');
  });

  return {
    setActive(next) {
      if (next && !active) scrollTo = 'today';
      active = next;
      toolbar.hidden = !next;
      picker = null;
      if (next) renderToolbar();
    },
    // The width of the chart column and its heading, for the table of the list.
    layout() { renderToolbar(); return { width: line().width, cellWidth: line().cellWidth, head: head() }; },
    draw
  };
};
