'use strict';

// The overview by member (Schema v2 constraint overview-by-member). The view keeps no data of its
// own: for one member and one period it lists the language rows the member is the owner of, with
// the rows above them, and what those rows counted in the period and in all.
window.FlowDeskMemberData = (() => {
  const dayMs = 86400000;
  const lower = value => String(value || '').toLowerCase();
  // What was submitted to HP and what was fixed there, by grade; an opinion counts like a BUG here.
  const submitKeys = ['hpSubmitS', 'hpSubmitA', 'hpSubmitB', 'hpSubmitV', 'hpSubmitQ', 'hpSubmitOpinion'];
  const fixKeys = ['hpFixS', 'hpFixA', 'hpFixB', 'hpFixV', 'hpFixQ', 'hpFixOpinion'];
  const valueKeys = ['found', 'submitted', 'submittedTotal', 'fixedMonth', 'fixedTotal', 'minutes'];
  const parse = date => new Date(date + 'T00:00:00Z');
  const key = date => date.toISOString().slice(0, 10);
  const sum = (record, keys) => keys.reduce((total, name) => total + (Number.isFinite(record[name]) ? record[name] : 0), 0);

  // The calendar month and the week (Monday to Sunday) a day lies in.
  function month(date) {
    const day = parse(date);
    return { start: key(new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1))),
      end: key(new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0))) };
  }
  function week(date) {
    const day = parse(date);
    const start = day.getTime() - (day.getUTCDay() + 6) % 7 * dayMs;
    return { start: key(new Date(start)), end: key(new Date(start + 6 * dayMs)) };
  }
  const periodOf = (mode, date) => mode === 'week' ? week(date) : month(date);
  // The period that many months or weeks before or after.
  function shift(mode, period, offset) {
    if (mode === 'week') return week(key(new Date(parse(period.start).getTime() + offset * 7 * dayMs)));
    const day = parse(period.start);
    return month(key(new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + offset, 1))));
  }
  const dayBefore = date => key(new Date(parse(date).getTime() - dayMs));

  // What each language row had submitted and fixed in all at the end of every day one of those
  // counts changed. The record of a day (LanguageRowDay of Schema v2) holds the counts that
  // changed that day only, so every count goes on from the day it was written last.
  function counted(days = []) {
    const byRow = new Map();
    for (const record of days) {
      if (![...submitKeys, ...fixKeys].some(name => Number.isFinite(record[name]))) continue;
      const row = lower(record.languageRowId);
      if (!byRow.has(row)) byRow.set(row, []);
      byRow.get(row).push(record);
    }
    return new Map([...byRow].map(([row, records]) => {
      const now = {};
      return [row, records.sort((a, b) => String(a.date).localeCompare(String(b.date))).map(record => {
        for (const name of [...submitKeys, ...fixKeys]) if (Number.isFinite(record[name])) now[name] = record[name];
        return { date: record.date, submitted: sum(now, submitKeys), fixed: sum(now, fixKeys) };
      })];
    }));
  }
  // The value a row had at the end of a day: the one of the last day that has it. Before the
  // first of them the row had counted nothing.
  function at(list, date, field) {
    let value = 0;
    for (const item of list || []) {
      if (item.date > date) break;
      if (item[field] !== null && item[field] !== undefined) value = item[field];
    }
    return value;
  }
  // How much a count grew within a period: what the row had at its end, less what it had the
  // day before it started. A count that was corrected downwards gives less than nothing.
  const grown = (list, field, period) => at(list, period.end, field) - at(list, dayBefore(period.start), field);

  // The lines of the table, in the order of the overview: every language row whose owner is the
  // member, below its title, version and task; a row above holds the sums of the rows below it.
  // roots: the titles of the overview (nodes with kind, record, name, children).
  // period: { start, end }. fixedMonth is of the calendar month the period ends in.
  // work: the daily records that count as hours (submitted, not cancelled); the hours are those
  // the member worked on the row in the period. days: the records of the rows and the days.
  // readings: the proposed total of the rows day by day (FlowDeskHoursData.readings).
  // activeOnly: leave out the rows on which nothing happened in the period.
  // Gives { lines: [{ node, depth, archived, values }], total }.
  function table({ roots = [], memberId, period, work = [], days = [], readings = new Map(), activeOnly = false }) {
    const member = lower(memberId);
    const monthly = month(period.end);
    const counts = counted(days);
    const minutes = new Map();
    for (const record of work) {
      if (lower(record.memberMemberId) !== member || !(record.workDate >= period.start && record.workDate <= period.end)) continue;
      const row = lower(record.languageRowId);
      minutes.set(row, (minutes.get(row) || 0) + (Number.isFinite(record.minutes) ? record.minutes : 0));
    }
    const nothing = () => Object.fromEntries(valueKeys.map(name => [name, 0]));
    function walk(node, depth, archived) {
      const gone = archived || !!node.record.archivedAt;
      if (node.kind === 'LanguageRow') {
        if (!member || lower(node.record.ownerMemberId) !== member) return null;
        const id = lower(node.record.id || node.id);
        const list = counts.get(id);
        const values = { found: grown(readings.get(id), 'proposed', period), submitted: grown(list, 'submitted', period),
          submittedTotal: sum(node.record, submitKeys), fixedMonth: grown(list, 'fixed', monthly), fixedTotal: sum(node.record, fixKeys),
          minutes: minutes.get(id) || 0 };
        if (activeOnly && !values.found && !values.submitted && !values.fixedMonth && !values.minutes) return null;
        return [{ node, depth, archived: gone, values }];
      }
      const values = nothing();
      const below = [];
      for (const child of node.children || []) {
        const part = walk(child, depth + 1, gone);
        if (!part) continue;
        for (const name of valueKeys) values[name] += part[0].values[name];
        below.push(...part);
      }
      return below.length ? [{ node, depth, archived: gone, values }, ...below] : null;
    }
    const lines = [];
    const total = nothing();
    for (const root of roots) {
      const part = walk(root, 0, false);
      if (!part) continue;
      for (const name of valueKeys) total[name] += part[0].values[name];
      lines.push(...part);
    }
    return { lines, total, month: monthly };
  }

  // The table as the cells of an Excel sheet (constraint overview-export), laid out as the list
  // saves itself: a column for each level with the names of the rows above on every line, so
  // that the file can be filtered, then the six figures as numbers. The sum of all rows leads.
  // words: { levels: the names of the four levels, columns: the names of the six figures, total }.
  function sheet(result, words) {
    const look = { heading: 'E9EEF8', title: 'EEF2FB', quiet: '8A93A1' };
    const whole = value => ({ number: value, format: '#,##0' });
    const hours = minutes => {
      const number = Math.round(minutes / 60 * 100) / 100;
      return { number, format: Number.isInteger(number) ? '#,##0' : '#,##0.0#' };
    };
    const figures = (values, base) => [whole(values.found), whole(values.submitted), whole(values.submittedTotal),
      whole(values.fixedMonth), whole(values.fixedTotal), hours(values.minutes)]
      .map(({ number, format }) => ({ number, style: { ...base, format } }));
    const strong = { bold: true };
    const rows = [{ cells: [...words.levels.map((name, at) => ({ text: at ? '' : words.total, style: strong })),
      ...figures(result.total, strong)], level: 0 }];
    const trail = [];
    for (const line of result.lines) {
      trail.length = line.depth;
      trail[line.depth] = line.node.name;
      const base = { ...(line.node.kind === 'Title' ? { fill: look.title, bold: true } : {}), ...(line.archived ? { color: look.quiet } : {}) };
      const names = words.levels.map((name, at) => ({ text: trail[at] ?? '',
        style: at === line.depth ? base : { ...base, bold: false, color: look.quiet } }));
      rows.push({ cells: [...names, ...figures(line.values, base)], level: line.depth });
    }
    // A column is as wide as the widest of its names; a character of full width takes the room of two.
    const room = text => [...String(text)].reduce((sum, char) => sum + (char > '\u00ff' ? 2 : 1), 0) * 1.1 + 2;
    const widest = (least, texts) => Math.ceil(Math.min(48, texts.reduce((width, text) => Math.max(width, room(text)), least)));
    const heading = [...words.levels, ...words.columns].map(text => ({ text, style: { bold: true, fill: look.heading, wrap: true, align: 'center' } }));
    const widths = [...words.levels.map((name, at) => widest(12, rows.map(row => row.cells[at].text))),
      ...words.columns.map(name => widest(12, [name]))];
    return { heading, rows, widths, frozen: words.levels.length };
  }

  return { submitKeys, fixKeys, valueKeys, month, week, periodOf, shift, counted, table, sheet };
})();

// The view: a member and a month or a week are chosen in the top bar, and the table fills the page.
window.createFlowDeskMemberView = function createFlowDeskMemberView({
  t, locale, element, icon, localDateKey, memberName, kindLabel, host, controls, currentMember, open, drawn
}) {
  const data = window.FlowDeskMemberData;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const titleColors = new Set(['orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink']);
  const lower = value => String(value || '').toLowerCase();
  const today = () => localDateKey(new Date());
  let context = { roots: [], work: [], days: [], members: [] };
  let readings = new Map();
  let active = false;
  // The member whose rows are shown: the one who uses the screen, until another is chosen.
  let memberId = '';
  let mode = 'month';
  let period = data.periodOf(mode, today());
  let activeOnly = true;

  const monthText = date => t('hours.yearMonth', { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) });
  const shortDate = date => Number(date.slice(5, 7)) + '/' + Number(date.slice(8, 10));
  const periodText = () => mode === 'month' ? monthText(period.start)
    : t('hours.rangeShort', { start: period.start.slice(0, 4) + '/' + shortDate(period.start), end: shortDate(period.end) });
  function button(label, action, className = '') {
    const control = element('button', className, label);
    control.type = 'button';
    control.addEventListener('click', action);
    return control;
  }
  function redraw(focus) {
    render();
    if (focus) controls.querySelector(focus)?.focus();
  }
  const chosenMember = () => {
    const known = context.members.some(member => lower(member.id) === lower(memberId));
    return known ? memberId : (currentMember() || context.members[0]?.id || '');
  };
  function memberChoice() {
    const select = element('select', 'byowner-member');
    select.id = 'memberViewMember';
    select.setAttribute('aria-label', t('label.member'));
    const chosen = lower(chosenMember());
    for (const member of context.members) {
      // A member who no longer uses the app keeps the rows that were theirs.
      if (member.active === false && lower(member.id) !== chosen) continue;
      const option = element('option', '', memberName(member.id));
      option.value = member.id;
      option.selected = lower(member.id) === chosen;
      select.append(option);
    }
    select.addEventListener('change', () => {
      memberId = select.value;
      redraw('#memberViewMember');
    });
    return select;
  }
  function modeChoice() {
    const group = element('div', 'overview-modes');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', t('memberView.period'));
    for (const [value, label] of [['month', 'memberView.month'], ['week', 'memberView.week']]) {
      const option = button(t(label), () => {
        // The week of today when it lies in the month that was shown, else the first week of that month.
        const now = today();
        const anchor = value === 'month' ? period.start : (now >= period.start && now <= period.end ? now : period.start);
        mode = value;
        period = data.periodOf(mode, anchor);
        redraw('[data-member-mode="' + value + '"]');
      });
      option.dataset.memberMode = value;
      option.setAttribute('aria-pressed', String(value === mode));
      group.append(option);
    }
    return group;
  }
  function periodSteps() {
    const nav = element('div', 'gantt-nav byowner-steps');
    const step = (direction, label) => {
      const control = button('', () => {
        period = data.shift(mode, period, direction);
        redraw('[data-gantt-step="' + direction + '"]');
      }, 'secondary icon-button');
      control.dataset.ganttStep = direction;
      control.title = label;
      control.setAttribute('aria-label', label);
      control.append(icon('chevron'));
      return control;
    };
    // The period itself leads back to the month or week of today.
    const now = button(periodText(), () => {
      period = data.periodOf(mode, today());
      redraw('#memberViewPeriod');
    }, 'secondary byowner-period');
    now.id = 'memberViewPeriod';
    now.title = t(mode === 'month' ? 'memberView.thisMonth' : 'memberView.thisWeek');
    nav.append(step(-1, t(mode === 'month' ? 'hours.previousMonth' : 'memberView.previousWeek')), now,
      step(1, t(mode === 'month' ? 'hours.nextMonth' : 'memberView.nextWeek')));
    return nav;
  }
  function activeChoice() {
    const line = element('label', 'hours-check');
    const box = element('input');
    box.type = 'checkbox';
    box.id = 'memberViewActive';
    box.checked = activeOnly;
    box.addEventListener('change', () => {
      activeOnly = box.checked;
      redraw('#memberViewActive');
    });
    line.append(box, element('span', '', t('memberView.activeOnly')));
    return line;
  }

  function valueCells(values) {
    const cell = (value, className = '') => element('td', 'hours-number' + (value ? '' : ' is-nothing') + (className ? ' ' + className : ''),
      number.format(value));
    return [cell(values.found), cell(values.submitted), cell(values.submittedTotal), cell(values.fixedMonth), cell(values.fixedTotal),
      cell(values.minutes / 60)];
  }
  const columnsOf = result => [['name', t('memberView.colRow')], ['found', t('memberView.colFound')], ['submitted', t('memberView.colSubmitted')],
    ['submittedTotal', t('memberView.colSubmittedTotal')],
    ['fixedMonth', t('memberView.colFixedMonth', { month: t('hours.month', { month: Number(result.month.start.slice(5, 7)) }) })],
    ['fixedTotal', t('memberView.colFixedTotal')], ['minutes', t('memberView.colHours')]];
  const tableNow = () => data.table({ roots: context.roots, memberId, period, work: context.work, days: context.days, readings, activeOnly });
  function draw(result) {
    const columns = columnsOf(result);
    const wrap = element('div', 'table-wrap hours-table-wrap');
    const table = element('table', 'hours-table byowner-table');
    const head = element('tr');
    for (const [name, label] of columns) {
      const cell = element('th', 'byowner-col-' + name, label);
      cell.scope = 'col';
      head.append(cell);
    }
    const body = element('tbody');
    if (result.lines.length) {
      const total = element('tr', 'hours-total-row');
      const label = element('th', '', t('memberView.total'));
      label.scope = 'row';
      total.append(label, ...valueCells(result.total));
      body.append(total);
    }
    for (const line of result.lines) {
      const row = element('tr', 'byowner-row');
      row.dataset.kind = line.node.kind;
      row.classList.toggle('is-archived', line.archived);
      if (line.node.kind === 'Title' && titleColors.has(line.node.record.color)) row.classList.add('title-color-' + line.node.record.color);
      const name = element('th', 'byowner-name');
      name.scope = 'row';
      name.style.setProperty('--depth', String(line.depth));
      // A language row opens its detail, as it does in the other views.
      if (line.node.kind === 'LanguageRow') name.append(button(line.node.name, () => open(line.node), 'text-button hours-open'));
      else name.textContent = line.node.name;
      row.append(name, ...valueCells(line.values));
      body.append(row);
    }
    if (!result.lines.length) {
      const row = element('tr');
      const cell = element('td', 'empty', t(activeOnly ? 'memberView.noActiveRows' : 'memberView.noRows'));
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
    // Nothing is read yet (no member uses the screen): there is nobody to choose and nothing to show.
    if (!context.members.length) {
      controls.replaceChildren();
      host.replaceChildren();
      drawn?.(false);
      return;
    }
    memberId = chosenMember();
    controls.replaceChildren(activeChoice(), memberChoice(), modeChoice(), periodSteps());
    const result = tableNow();
    host.replaceChildren(draw(result));
    drawn?.(result.lines.length > 0);
  }
  // The table as it is shown - this member, this period, these rows - as an Excel file (constraint
  // overview-export). Gives the bytes and the name of the file; nothing while there are no rows.
  async function excel() {
    const result = tableNow();
    if (!result.lines.length) return null;
    const who = memberName(memberId);
    const when = mode === 'month' ? period.start.slice(0, 7) : period.start + '_' + period.end;
    const bytes = await window.FlowDeskXlsxWrite.build({ name: who + ' ' + when,
      ...data.sheet(result, { levels: ['Title', 'Version', 'Task', 'LanguageRow'].map(kindLabel),
        columns: columnsOf(result).slice(1).map(([, label]) => label), total: t('memberView.total') }) });
    return { bytes, name: [t('overview.members'), who, when].join('_').replace(/[\\/:*?"<>|\s]+/g, '_') + '.xlsx' };
  }

  return {
    // context: { roots, work, days, members } of the hierarchy that was loaded.
    setData(next) {
      context = next;
      readings = window.FlowDeskHoursData.readings(next.work, next.days || []);
      render();
    },
    setActive(next) {
      active = next;
      controls.hidden = !next;
      if (!next) controls.replaceChildren();
      else render();
    },
    render,
    excel
  };
};
