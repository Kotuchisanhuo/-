'use strict';

// The weekly ledger shows the rows of the overview with the figures the overview worked out for
// them. A row is named with the derived fields of Schema v2, because a submitted version keeps it
// as it is. Only the two values of the week are added from the weekly data.
window.FlowDeskWeeklyData = (() => {
  const figureKeys = ['volume', 'progressPercent', 'progressCompletedCount', 'progressTotalCount', 'plannedHours', 'actualMinutes',
    'remainingHours', 'budget', 'budgetIsEstimate', 'budgetIsPartial', 'revisedBudget', 'actualCost'];
  // The overview holds these figures under the same names, so they are taken over as they are.
  function figures(node) {
    const metrics = node?.metrics || {};
    const row = {};
    for (const key of figureKeys) row[key] = metrics[key] ?? null;
    return row;
  }
  function row(node, parent, weekMinutes, progressChangeInWeek = null) {
    return { kind: node.kind, id: node.record.id, parentId: parent ? parent.record.id : null, name: node.name ?? null,
      // An archived row, or a row below one, is listed where it is in the overview, in grey.
      status: node.record.status ?? null, archived: node.active === false, ...figures(node), weekMinutes, progressChangeInWeek };
  }
  // root: a title of the overview with its metrics. draft: the weekly data of the same title.
  function buildLedger(root, draft) {
    const key = id => String(id || '').toLowerCase();
    const weekRows = new Map(draft.languageRows.map(item => [key(item.id), item]));
    const weekTasks = new Map(draft.tasks.map(item => [key(item.taskId), item]));
    const rows = [];
    const listed = new Set();
    for (const version of root.children) {
      const versionRow = row(version, null, 0);
      rows.push(versionRow);
      for (const task of version.children) {
        const taskRow = row(task, version, 0);
        rows.push(taskRow);
        listed.add(key(task.record.id));
        for (const language of task.children) {
          const own = weekRows.get(key(language.record.id));
          const languageRow = row(language, task, own?.weekMinutes || 0, own?.progressChangeInWeek ?? null);
          rows.push(languageRow);
          taskRow.weekMinutes += languageRow.weekMinutes;
        }
        // The task total of the weekly data also counts work on language rows that were archived since.
        taskRow.weekMinutes = weekTasks.get(key(task.record.id))?.minutes ?? taskRow.weekMinutes;
        versionRow.weekMinutes += taskRow.weekMinutes;
      }
    }
    // A task of the weekly data that the overview does not list (versions submitted before archived
    // rows were shown there hold such tasks). It is listed with what the week has for it.
    for (const task of draft.tasks) {
      if (listed.has(key(task.taskId))) continue;
      rows.push({ kind: 'Task', id: task.taskId, parentId: task.versionId, name: task.taskName, status: null, archived: true,
        ...figures(null), weekMinutes: task.minutes, progressChangeInWeek: null });
    }
    return { ...figures(root), weekMinutes: draft.totalMinutes, progressChangeInWeek: null, rows };
  }
  return { buildLedger };
})();

// The order of the ledger columns is a preference of this browser. A saved order keeps working
// when columns are added later: unknown keys are dropped and a missing one goes next to the
// column it follows by default.
window.FlowDeskWeeklyColumns = (() => {
  const defaults = ['name', 'note', 'status', 'volume', 'progress', 'planned', 'week', 'actual', 'remaining', 'budget', 'revised', 'cost'];
  function normalize(saved) {
    const order = [];
    for (const key of Array.isArray(saved) ? saved : []) if (defaults.includes(key) && !order.includes(key)) order.push(key);
    defaults.forEach((key, index) => {
      if (order.includes(key)) return;
      const before = order.indexOf(defaults[index - 1]);
      order.splice(before < 0 ? order.length : before + 1, 0, key);
    });
    return order;
  }
  function move(order, from, to) {
    const next = normalize(order);
    if (!next.includes(from) || !next.includes(to) || from === to) return next;
    next.splice(next.indexOf(from), 1);
    next.splice(next.indexOf(to), 0, from);
    return next;
  }
  function shift(order, key, delta) {
    const next = normalize(order);
    const index = next.indexOf(key);
    const target = index + Math.sign(delta);
    if (index < 0 || target < 0 || target >= next.length) return next;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  }
  return { defaults, normalize, move, shift };
})();

// What a saved file of the week does once it is open (Schema v2 constraint weekly-export): rows
// fold, the rows of some statuses are left out, and columns are left out. core decides - which
// row is under which, which rows the chosen statuses keep, what is shown - and knows nothing of a
// page; enhance is what it does to the table of the file. Both are written into the file as they
// stand here (their source text), so the file needs nothing else, and the tests run the same core.
window.FlowDeskWeeklyFile = (() => {
  function core() {
    var known = { todo: true, progress: true, hold: true, done: true };
    // rows: { level, status } in the order of the table. A row without a level (the total) is
    // no part of the tree. A row is under the nearest row before it that has a smaller level.
    function tree(rows) {
      var roots = [], stack = [];
      rows.forEach(function (row, at) {
        if (row.level == null) return;
        var node = { at: at, level: row.level, status: row.status, kids: [], parent: null, closed: false };
        while (stack.length && stack[stack.length - 1].level >= node.level) stack.pop();
        if (stack.length) { node.parent = stack[stack.length - 1]; node.parent.kids.push(node); } else roots.push(node);
        stack.push(node);
      });
      return roots;
    }
    function each(nodes, visit) { nodes.forEach(function (node) { visit(node); each(node.kids, visit); }); }
    // Which rows the chosen statuses keep. chosen: { todo: true, ... }. A row is kept when its own
    // status is chosen, or when a row under it is kept (it is then what the kept row stands
    // under). A row that has no status, and no row with one under it (indirect work, a title
    // without rows), is no part of the choice: it stays as long as the row it stands under does.
    function keep(nodes, chosen) {
      function visit(node, above) {
        var own = known.hasOwnProperty(node.status);
        var any = false;
        node.weighed = own;
        node.kids.forEach(function (kid) {
          visit(kid, true);
          if (kid.weighed) { node.weighed = true; if (kid.kept) any = true; }
        });
        node.kept = node.weighed ? (own && chosen[node.status] === true) || any : above;
        // What is not weighed under a row that is left out goes with it.
        if (!node.kept) each(node.kids, function (kid) { if (!kid.weighed) kid.kept = false; });
      }
      nodes.forEach(function (node) { visit(node, true); });
    }
    // A row is shown while it is kept and no row above it is folded or left out. off: a row
    // that was taken out by name (a title that is not ticked); everything under it goes with it.
    function shown(node) {
      if (node.kept === false || node.off) return false;
      for (var up = node.parent; up; up = up.parent) if (up.closed || up.kept === false || up.off) return false;
      return true;
    }
    // How many rows are shown under a row: what a cell that spans them has to span.
    function below(node) {
      var count = 0;
      if (!node.closed) node.kids.forEach(function (kid) { if (kid.kept !== false && !kid.off) count += 1 + below(kid); });
      return count;
    }
    return { tree: tree, each: each, keep: keep, shown: shown, below: below };
  }
  // labels: the words of the file - { open, close, columns, title, all, status, none, colon, comma,
  // statuses: { todo, progress, hold, done } }.
  function enhance(core, labels) {
    var table = document.querySelector('table');
    if (!table || !table.tBodies.length) return;
    var body = table.tBodies[0];
    var lines = [].slice.call(body.rows);
    var nodes = core.tree(lines.map(function (line) {
      return { level: line.hasAttribute('data-l') ? Number(line.getAttribute('data-l')) : null, status: line.getAttribute('data-s') };
    }));
    var chosen = { todo: true, progress: true, hold: true, done: true };
    function draw() {
      core.keep(nodes, chosen);
      core.each(nodes, function (node) {
        var line = lines[node.at];
        line.hidden = !core.shown(node);
        if (node.button) {
          node.button.textContent = node.closed ? '▸' : '▾';
          node.button.title = node.closed ? labels.open : labels.close;
          node.button.setAttribute('aria-expanded', String(!node.closed));
        }
        // The comment of a task stands beside the task and its language rows.
        [].forEach.call(line.cells, function (cell) { if (cell.hasAttribute('data-span')) cell.rowSpan = 1 + core.below(node); });
      });
    }
    // Above the table: two lists that drop down, each with a box to tick for every entry - the
    // statuses whose rows are shown, and the columns that are shown.
    var bar = document.createElement('div');
    bar.className = 'bar';
    function drop(text) {
      var box = document.createElement('details');
      box.className = 'drop';
      var summary = document.createElement('summary');
      summary.textContent = text;
      var menu = document.createElement('div');
      menu.className = 'menu';
      box.appendChild(summary);
      box.appendChild(menu);
      bar.appendChild(box);
      return { box: box, summary: summary, menu: menu };
    }
    function entry(menu, content, change) {
      var label = document.createElement('label');
      var input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = true;
      input.onchange = function () { change(input.checked); };
      label.appendChild(input);
      label.appendChild(content);
      menu.appendChild(label);
      return input;
    }
    // The titles: every row that stands under nothing (a title, or indirect work), by its name.
    // Not ticked is left out with everything under it. The first entry ticks them all, or none.
    var titleList = drop(labels.title);
    var titleBoxes = [];
    function titlesLeft() {
      var left = titleBoxes.filter(function (input) { return input.checked; }).length;
      titleAll.checked = left === titleBoxes.length;
      titleAll.indeterminate = left > 0 && left < titleBoxes.length;
      titleList.summary.textContent = left === titleBoxes.length ? labels.title : labels.title + labels.colon + left + ' / ' + titleBoxes.length;
      titleList.box.className = left === titleBoxes.length ? 'drop' : 'drop on';
      draw();
    }
    var titleAll = entry(titleList.menu, document.createTextNode(labels.all), function (ticked) {
      titleBoxes.forEach(function (input, at) { input.checked = ticked; nodes[at].off = !ticked; });
      titlesLeft();
    });
    titleAll.parentNode.className = 'all';
    nodes.forEach(function (node) {
      var name = lines[node.at].querySelector('.k-name');
      titleBoxes.push(entry(titleList.menu, document.createTextNode(name ? name.textContent : ''), function (ticked) {
        node.off = !ticked;
        titlesLeft();
      }));
    });
    // The statuses: ticked is shown. What is left when some are not ticked is said on the button.
    var order = ['todo', 'progress', 'hold', 'done'];
    var state = drop(labels.status);
    order.forEach(function (status) {
      var tag = document.createElement('span');
      tag.className = 'tag tag-status is-' + status;
      tag.textContent = labels.statuses[status];
      entry(state.menu, tag, function (ticked) {
        chosen[status] = ticked;
        var left = order.filter(function (key) { return chosen[key]; }).map(function (key) { return labels.statuses[key]; });
        state.summary.textContent = left.length === order.length ? labels.status
          : labels.status + labels.colon + (left.length ? left.join(labels.comma) : labels.none);
        state.box.className = left.length === order.length ? 'drop' : 'drop on';
        draw();
      });
    });
    // The columns: one entry for each column but the names.
    var columnList = drop(labels.columns);
    [].forEach.call(table.tHead.rows[0].cells, function (head) {
      var key = (/(?:^| )k-([a-z]+)/.exec(head.className) || [])[1];
      if (!key || key === 'name') return;
      entry(columnList.menu, document.createTextNode(head.textContent), function (ticked) {
        table.classList.toggle('h-' + key, !ticked);
        columnList.box.className = /(?:^| )h-/.test(table.className) ? 'drop on' : 'drop';
      });
    });
    table.parentNode.insertBefore(bar, table);
    // A list closes when something else is pressed.
    document.addEventListener('click', function (event) {
      [].forEach.call(bar.querySelectorAll('details[open]'), function (box) {
        if (!box.contains(event.target)) box.removeAttribute('open');
      });
    });
    // Folding: a row with rows under it gets a button; an archived one starts folded.
    core.each(nodes, function (node) {
      var line = lines[node.at];
      [].forEach.call(line.cells, function (cell) { if (cell.rowSpan > 1) cell.setAttribute('data-span', '1'); });
      var name = line.querySelector('.k-name');
      if (!name) return;
      var mark = document.createElement(node.kids.length ? 'button' : 'span');
      mark.className = 'fold';
      if (node.kids.length) {
        mark.type = 'button';
        mark.onclick = function () { node.closed = !node.closed; draw(); };
        node.button = mark;
        node.closed = line.classList.contains('archived');
      }
      // The name stands in a box of its own: the mark goes into it, before the dot.
      var holder = name.firstElementChild && name.firstElementChild.tagName === 'DIV' ? name.firstElementChild : name;
      holder.insertBefore(mark, holder.firstChild);
    });
    draw();
  }
  return { core, enhance, ...core() };
})();

window.createWeeklyView = function createWeeklyView({ api, run, element, icon, t, uiError, describeError, locale, formatMinutes,
  message, statusTag, weekMonday, localDateKey, getMemberId, getTitleId, getTitles, getRoots, reloadHierarchy,
  isHierarchyStale, onOpenRow, canSeeMoney }) {
  const $ = id => document.getElementById(id);
  const columns = window.FlowDeskWeeklyColumns;
  const { buildLedger } = window.FlowDeskWeeklyData;
  const dialog = $('weekSubmitDialog');
  const dash = t('common.dash');
  const dateKey = date => date.toISOString().slice(0, 10);
  const hoursFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const percentFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const known = value => typeof value === 'number' && Number.isFinite(value);
  const sameId = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  const columnMeta = {
    name: { label: t('weekly.colName') },
    note: { label: t('weekly.colNote') },
    status: { label: t('label.status'), centered: true },
    volume: { label: t('overview.volume'), numeric: true },
    // The status and progress columns are centred: the heading, the tags, the counts and the percentages.
    progress: { label: t('weekly.colProgress'), numeric: true, centered: true },
    planned: { label: t('label.plannedHours'), numeric: true },
    week: { label: t('weekly.colWeek'), numeric: true },
    actual: { label: t('overview.actualHours'), numeric: true },
    remaining: { label: t('overview.remainingHours'), numeric: true },
    budget: { label: t('overview.budget'), numeric: true },
    revised: { label: t('overview.revisedBudget'), numeric: true },
    cost: { label: t('overview.actualCost'), numeric: true }
  };
  // The columns of amounts are shown to those who read amounts (Schema v2 constraint
  // member-money); the order of the columns is kept whole, so nothing is lost for the others.
  const moneyColumns = ['budget', 'revised', 'cost'];
  const shownColumns = () => canSeeMoney() ? columnOrder : columnOrder.filter(key => !moneyColumns.includes(key));
  const currentWeek = () => dateKey(weekMonday(localDateKey(new Date())));
  function shiftDays(key, days) {
    const date = new Date(`${key}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return dateKey(date);
  }
  // The Monday some weeks away, or the same week when that would leave the supported dates.
  function shiftWeek(key, weeks) {
    const next = shiftDays(key, weeks * 7);
    return weekMonday(next) ? next : key;
  }

  // The order of the columns is one of the view choices (view-settings.js): kept in this browser
  // and, with a member chosen, in the member's settings.
  let columnOrder = columns.normalize(window.FlowDeskViewSettings.read('weeklyColumns'));
  let mode = 'edit';
  let week = currentWeek();
  let data = null;
  let generation = 0;
  let noteQueue = Promise.resolve();
  let pickerCount = 12;
  let draggedColumn = '';
  let pending = null;
  let submitting = false;
  const collapsed = new Set();

  function reset(notice = t('common.chooseMemberBelow')) {
    // The member may have changed, and with them whether the columns of amounts are listed.
    renderColumnMenu();
    generation++;
    data = null;
    closePicker();
    $('weekRows').replaceChildren();
    $('weekResults').hidden = true;
    $('weekEmpty').hidden = true;
    $('weekStats').hidden = true;
    $('weekDraftHint').hidden = true;
    $('weekVersionField').hidden = true;
    $('weekSubmit').hidden = true;
    $('weekNotice').textContent = notice;
    $('weekNotice').hidden = false;
    renderWeekTrigger();
    renderMode();
  }
  function renderMode() {
    $('weekModeEdit').setAttribute('aria-pressed', String(mode === 'edit'));
    $('weekModeRead').setAttribute('aria-pressed', String(mode === 'read'));
  }

  // Week picker: the weeks back from this week, with whether a version was submitted.
  function weekCounts() {
    const counts = new Map();
    for (const item of data?.submittedWeeks || []) {
      const entry = counts.get(item.weekStartDate) || { titles: 0, versions: 0 };
      entry.titles++;
      entry.versions += item.versionCount;
      counts.set(item.weekStartDate, entry);
    }
    return counts;
  }
  function renderWeekTrigger() {
    const submitted = weekCounts().has(week);
    const end = shiftDays(week, 6);
    $('weekRange').textContent = t('format.range', { start: week, end });
    // The short form, for a top bar that has no room for the years.
    const short = date => date.slice(5).replace('-', '/');
    $('weekRangeShort').textContent = t('format.range', { start: short(week), end: short(end) });
    $('weekState').textContent = t(submitted ? 'weekly.weekSubmitted' : 'weekly.weekNotSubmitted');
    $('weekState').className = `tag${submitted ? ' tag-success' : ''}`;
  }
  function closePicker() {
    $('weekPanel').hidden = true;
    $('weekPicker').setAttribute('aria-expanded', 'false');
  }
  function renderPicker() {
    const counts = weekCounts();
    const single = data?.titles.length === 1;
    const first = week > currentWeek() ? week : currentWeek();
    const behind = Math.round((Date.parse(first) - Date.parse(week)) / 604800000);
    pickerCount = Math.max(pickerCount, behind + 1);
    const options = [];
    let key = first;
    for (let index = 0; index < pickerCount; index++) {
      const target = key;
      const entry = counts.get(target);
      const option = element('button', 'weekly-week-option');
      option.type = 'button';
      option.title = t('format.range', { start: target, end: shiftDays(target, 6) });
      if (target === week) option.setAttribute('aria-current', 'date');
      option.append(element('span', '', t('weekly.weekOption', { date: `${target.slice(5, 7)}/${target.slice(8, 10)}` })),
        element('span', `tag${entry ? ' tag-success' : ''}`, t(entry ? 'weekly.weekSubmitted' : 'weekly.weekNotSubmitted')),
        element('span', 'hint', !entry ? '' : single ? t('weekly.weekVersionCount', { count: entry.versions })
          : t('weekly.weekTitleCount', { count: entry.titles })));
      option.addEventListener('click', () => changeWeek(target));
      options.push(option);
      const previous = shiftWeek(key, -1);
      if (previous === key) break;
      key = previous;
    }
    $('weekPanelRows').replaceChildren(...options);
  }
  function togglePicker() {
    if (!$('weekPanel').hidden) { closePicker(); return; }
    renderPicker();
    $('weekPanel').hidden = false;
    $('weekPicker').setAttribute('aria-expanded', 'true');
  }

  // Comments are saved one after another when their field is left, apart from the other actions of the page.
  function hasUnsaved() {
    return Boolean(data) && mode === 'edit' && data.titles.some(title => (title.tasks || [])
      .some(task => task.draftText != null && task.draftText.trim() !== (task.noteText ?? '')));
  }
  async function leave() {
    await noteQueue;
    if (hasUnsaved()) throw uiError('weekly.unsavedSwitch');
  }
  function showNoteState(task) {
    const node = task.feedback;
    if (!node) return;
    const state = task.noteState;
    node.className = `hint weekly-note-status${state?.error ? ' weekly-error' : ''}`;
    node.textContent = state?.error || (state === 'saving' ? t('weekly.commentSaving') : state === 'saved' ? t('common.saved')
      : task.noteFromTopic ? t('weekly.commentFromTopic') : '');
  }
  function saveNote(title, task) {
    const actor = getMemberId();
    noteQueue = noteQueue.then(async () => {
      if (task.draftText == null) return;
      const text = task.draftText.trim();
      if (text === (task.noteText ?? '')) { task.draftText = null; task.noteState = ''; showNoteState(task); return; }
      task.noteState = 'saving';
      showNoteState(task);
      try {
        const record = { weekStartDate: title.weekStartDate, taskId: task.taskId, text };
        if (task.note) record.id = task.note.record.id;
        const saved = await api('/api/records', { method: 'POST', body: { entity: 'WeeklyNote', memberId: actor,
          titleId: title.titleId, baseEventId: task.note?.headEventId || '', data: record } });
        task.note = saved;
        task.noteText = saved.record.text;
        task.noteFromTopic = false;
        if ((task.draftText ?? '').trim() === saved.record.text) task.draftText = null;
        task.noteState = 'saved';
        // The draft no longer matches the token it was loaded with; it is read again before a submission.
        title.draftToken = null;
        title.changedSinceLatest = true;
        if (title.meta) title.meta.replaceChildren(...draftTags(title));
      } catch (error) {
        task.noteState = { error: error.status === 409 ? t('weekly.commentConflict') : describeError(error) };
      }
      showNoteState(task);
    });
    return noteQueue;
  }

  // What is shown for one title: its live draft, or the section kept by a submitted version.
  // True while the rows are put together for a file (exportHtml): every row is open then, and
  // nothing of the screen is touched.
  let exporting = false;
  const isClosed = key => !exporting && collapsed.has(key);
  function titleViews() {
    return data.titles.map(title => {
      if (mode === 'edit') return { title, section: title };
      // A title without a submitted version for the week is shown as it stands now (constraint weekly-read-view).
      if (title.current) return { title, section: title, live: true };
      const submission = title.submission;
      const section = submission?.sections?.[0];
      const valid = Boolean(section) && sameId(section.titleId, title.titleId) && Array.isArray(section.tasks);
      return { title, section: valid ? section : null, submission: valid ? submission : null, invalid: Boolean(submission) && !valid };
    });
  }
  // Versions submitted before the ledger existed kept only the hours and comments of each task.
  // The same is shown for a title whose overview rows are not loaded.
  function ledgerOf(section) {
    if (Array.isArray(section.ledger?.rows)) return section.ledger;
    const rows = [];
    let version = null;
    for (const task of section.tasks) {
      if (!version || version.id !== task.versionId) {
        version = { kind: 'Version', id: task.versionId, name: task.versionName, weekMinutes: 0 };
        rows.push(version);
      }
      version.weekMinutes += task.minutes;
      rows.push({ kind: 'Task', id: task.taskId, parentId: task.versionId, name: task.taskName, weekMinutes: task.minutes });
    }
    return { legacy: true, weekMinutes: section.totalMinutes, rows };
  }
  function tree(rows) {
    const versions = [];
    const archivedTasks = [];
    let version = null;
    let task = null;
    for (const row of rows) {
      if (row.kind === 'Version') { version = { row, tasks: [] }; versions.push(version); task = null; }
      // An archived task stands under its version. One that follows another version is a task the
      // overview did not list when the version was submitted; those are shown last.
      else if (row.kind === 'Task' && row.archived && !(version && sameId(row.parentId, version.row.id))) {
        task = null;
        archivedTasks.push({ row, languages: [] });
      }
      else if (row.kind === 'Task' && version) { task = { row, languages: [] }; version.tasks.push(task); }
      else if (row.kind === 'LanguageRow' && task) task.languages.push(row);
    }
    return { versions, archivedTasks };
  }

  const hoursText = value => known(value) ? hoursFormat.format(value) : dash;
  const minutesText = value => known(value) ? hoursFormat.format(value / 60) : dash;
  const numberCell = (text, className = '') => element('td', `is-number${className ? ` ${className}` : ''}`, text);
  // The figures are the overview's and are written the way the overview writes them.
  function budgetText(figures) {
    if (!known(figures.budget)) return dash;
    const amount = hoursFormat.format(figures.budget);
    const key = figures.budgetIsPartial && figures.budgetIsEstimate ? 'overview.budgetPartialEstimate'
      : figures.budgetIsPartial ? 'overview.budgetPartial' : figures.budgetIsEstimate ? 'overview.budgetEstimate' : '';
    return key ? t(key, { amount }) : amount;
  }
  function figureCells(figures) {
    // Without planned hours there is nothing to measure the remaining hours against.
    const remaining = figures.plannedHours ? figures.remainingHours : null;
    return {
      // The volume is the overview's too: of a language row its own, of the rows above the sum.
      // A version submitted before the column was there holds none.
      volume: numberCell(hoursText(figures.volume)),
      planned: numberCell(hoursText(figures.plannedHours)),
      week: numberCell(minutesText(figures.weekMinutes)),
      actual: numberCell(minutesText(figures.actualMinutes)),
      remaining: numberCell(hoursText(remaining), known(remaining) && remaining < 0 ? 'weekly-negative' : ''),
      budget: numberCell(budgetText(figures)),
      revised: numberCell(hoursText(figures.revisedBudget)),
      cost: numberCell(hoursText(figures.actualCost))
    };
  }
  function signed(value) {
    const size = percentFormat.format(Math.abs(value));
    return t(value > 0 ? 'weekly.changeUp' : value < 0 ? 'weekly.changeDown' : 'weekly.changeNone', { value: size });
  }
  function countChip(row, unit) {
    const done = row.progressCompletedCount;
    const total = row.progressTotalCount;
    if (!known(done) || !known(total) || !total) return document.createTextNode(dash);
    const chip = element('span', 'tag tag-accent', t('overview.completedCount', { done, total }));
    chip.title = t('weekly.completedOf', { done, total, unit });
    return chip;
  }
  function meter(value, change) {
    const box = element('div', 'weekly-progress');
    const bar = element('progress');
    bar.max = 100;
    bar.value = Math.max(0, Math.min(100, value));
    bar.setAttribute('aria-label', t('weekly.colProgress'));
    box.append(element('span', '', t('format.percent', { value: percentFormat.format(value) })), bar);
    if (known(change)) {
      box.append(element('span', `weekly-progress-change${change > 0 ? ' is-up' : change < 0 ? ' is-down' : ''}`,
        t('weekly.progressChange', { change: signed(change) })));
    }
    return box;
  }
  function nameCell({ depth, name, key = '', expandable = false, heading = false, dot = null, open = '', extra = [] }) {
    const cell = element('td');
    const box = element('div', 'weekly-ledger-name');
    box.style.setProperty('--weekly-depth', String(depth));
    if (expandable) {
      const closed = collapsed.has(key);
      const toggle = element('button', 'icon-button weekly-expand');
      toggle.type = 'button';
      toggle.dataset.collapse = key;
      toggle.setAttribute('aria-expanded', String(!closed));
      toggle.setAttribute('aria-label', t(closed ? 'weekly.expand' : 'weekly.collapse', { name }));
      toggle.append(icon('chevron'));
      toggle.addEventListener('click', () => {
        if (closed) collapsed.delete(key); else collapsed.add(key);
        render(`[data-collapse="${CSS.escape(key)}"]`);
      });
      box.append(toggle);
    } else box.append(element('span', 'weekly-expand'));
    if (dot) box.append(dot);
    if (heading) box.append(element('strong', 'weekly-row-name', name));
    else if (open && mode === 'edit') {
      const link = element('button', 'text-button weekly-row-name', name);
      link.type = 'button';
      link.title = t('weekly.openRow', { name });
      link.addEventListener('click', () => onOpenRow(open));
      box.append(link);
    } else box.append(element('span', 'weekly-row-name', name));
    box.append(...extra);
    cell.append(box);
    return cell;
  }
  // The dot of a row has the colour of its title; the rows below the version are a step lighter each.
  // Purple is the colour without a class (Schema v2 constraint title-color).
  const dotColors = ['orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink'];
  const colorClass = color => dotColors.includes(color) ? ` title-color-${color}` : '';
  const depthDot = (depth, color = '') => element('span', `weekly-dot depth-${depth}${colorClass(color)}`);
  const blank = () => element('td');
  const blankFigures = () => ({ volume: blank(), planned: blank(), week: blank(), actual: blank(), remaining: blank(), budget: blank(),
    revised: blank(), cost: blank() });

  function draftTags(title) {
    const tags = [title.latestVersion
      ? element('span', 'tag tag-success', t('weekly.tagSubmitted', { version: title.latestVersion }))
      : element('span', 'tag', t('weekly.weekNotSubmitted'))];
    if (title.latestVersion && title.changedSinceLatest) tags.push(element('span', 'tag tag-warning', t('weekly.tagChanged')));
    return tags;
  }
  function revisionText(submission) {
    const section = submission.sections[0];
    const when = new Date(submission.submittedAt);
    return [submission.memberId ? t('weekly.legacy') : '', submission.memberId ? section.targetMemberName : '',
      t('weekly.version', { version: submission.version }),
      Number.isFinite(when.getTime()) ? when.toLocaleString(locale) : submission.submittedAt,
      section.submittedByName].filter(Boolean).join(t('format.separator'));
  }
  function noteCell(view, task) {
    const cell = element('td', 'weekly-note');
    if (!task) return cell;
    // The comment of an archived task can be read but not changed, like the task itself.
    // In a file the comment is text, with what was typed and not saved yet.
    if (exporting || mode !== 'edit' || !view.title.canEdit || task.archived) {
      const text = exporting ? task.draftText ?? task.noteText : task.noteText;
      cell.append(element('p', `weekly-note-text${text ? '' : ' is-empty'}`, text || dash));
      return cell;
    }
    const field = element('textarea');
    field.rows = 2;
    field.maxLength = 5000;
    field.value = task.draftText ?? task.noteText ?? '';
    field.placeholder = t('weekly.commentPlaceholder');
    field.setAttribute('aria-label', t('weekly.commentFor', { name: task.taskName }));
    field.addEventListener('input', () => { task.draftText = field.value; });
    field.addEventListener('change', () => { void saveNote(view.title, task); });
    task.feedback = element('span');
    task.feedback.setAttribute('role', 'status');
    showNoteState(task);
    cell.append(field, task.feedback);
    return cell;
  }
  function ledgerRow(row, depth, { key = '', expandable = false, note = blank(), extra = [], name = row.name, color = '' } = {}) {
    const label = row.kind === 'LanguageRow' ? name || t('daily.unknownLanguage') : name;
    const status = element('td', 'is-center');
    status.append(row.status ? statusTag(row.status) : dash);
    const progress = element('td', 'is-number is-center');
    progress.append(row.kind === 'Version' ? countChip(row, t('label.task'))
      : known(row.progressPercent) ? meter(row.progressPercent, row.progressChangeInWeek) : dash);
    // level and status are for a saved file: where the row stands under the others, and what it is left out by.
    return { className: `weekly-ledger-row${row.archived ? ' is-archived' : ''}`, level: depth, status: row.status || '', cells: {
      name: nameCell({ depth, name: label, key, expandable, dot: depthDot(depth, color), open: row.archived ? '' : row.id, extra }),
      note, status, progress, ...figureCells(row) } };
  }
  function titleRows(view, rows) {
    const { title, section } = view;
    const key = `Title:${title.titleId}`;
    const color = getTitles().find(item => sameId(item.record.id, title.titleId))?.record.color;
    const dot = element('span', `weekly-dot${colorClass(color)}`);
    const meta = element('td', 'weekly-title-meta');
    if (!section) {
      meta.append(element('span', 'tag', t(view.invalid ? 'weekly.invalidSnapshot' : 'weekly.notSubmittedThisWeek')));
      rows.push({ className: 'weekly-ledger-title is-muted', level: 0, cells: { name: nameCell({ depth: 0, name: title.titleName, heading: true, dot }),
        note: meta, status: blank(), progress: blank(), ...blankFigures() } });
      return;
    }
    const ledger = ledgerOf(section);
    if (mode === 'edit') { meta.append(...draftTags(title)); if (!exporting) title.meta = meta; }
    // In the read view a title that was not submitted carries no mark: the version is what marks the others.
    else if (!view.live) {
      meta.append(element('span', 'weekly-revision', revisionText(view.submission)));
      if (ledger.legacy) meta.append(element('span', 'hint', t('weekly.legacySnapshot')));
    }
    const status = element('td', 'is-center');
    status.append(dash);
    const progress = element('td', 'is-number is-center');
    progress.append(countChip(ledger, t('label.version')));
    rows.push({ className: 'weekly-ledger-title', level: 0, cells: {
      name: nameCell({ depth: 0, name: section.titleName, key, expandable: ledger.rows.length > 0, heading: true, dot }),
      note: meta, status, progress, ...figureCells({ ...ledger, weekMinutes: section.totalMinutes }) } });
    if (isClosed(key)) return;
    const details = new Map(section.tasks.map(task => [String(task.taskId).toLowerCase(), task]));
    function taskRows(task, depth, name) {
      const taskKey = `Task:${task.row.id}`;
      const languages = isClosed(taskKey) ? [] : task.languages;
      const detail = details.get(String(task.row.id).toLowerCase());
      const note = noteCell(view, detail);
      note.rowSpan = 1 + languages.length;
      // The daily records of the week are counted at the top of the page; they are not listed
      // under the task (Schema v2 constraint weekly-daily-records).
      rows.push(ledgerRow(task.row, depth, { key: taskKey, expandable: task.languages.length > 0, note, name, color }));
      for (const language of languages) rows.push(ledgerRow(language, depth + 1, { note: null, color }));
    }
    const { versions, archivedTasks } = tree(ledger.rows);
    for (const version of versions) {
      const versionKey = `Version:${version.row.id}`;
      rows.push(ledgerRow(version.row, 1, { key: versionKey, expandable: version.tasks.length > 0, color }));
      if (!isClosed(versionKey)) for (const task of version.tasks) taskRows(task, 2);
    }
    // Archived tasks are not rows of the overview: they are listed last, under the name of their version.
    for (const task of archivedTasks) {
      const versionName = details.get(String(task.row.id).toLowerCase())?.versionName;
      taskRows(task, 1, [versionName, task.row.name].filter(Boolean).join(t('format.pathSeparator')));
    }
    if (section.unlinkedCount) {
      rows.push({ className: 'weekly-ledger-row is-muted', level: 1, cells: {
        name: nameCell({ depth: 1, name: t('weekly.unlinkedRow', { count: section.unlinkedCount }) }),
        note: blank(), status: blank(), progress: blank(), ...blankFigures(), week: numberCell(minutesText(section.unlinkedMinutes)) } });
    }
  }
  // Indirect work belongs to no title: one row per member, shown while every title is listed.
  function indirectRows(rows) {
    const actor = getMemberId();
    const members = data.indirect.members.filter(member => mode === 'edit' || member.latestVersion > 0);
    if (getTitleId() || !members.length) return null;
    const total = mode === 'edit' ? data.indirect.totalMinutes : data.indirect.submittedTotalMinutes;
    rows.push({ className: 'weekly-ledger-title', level: 0, cells: {
      name: nameCell({ depth: 0, name: t('daily.indirectWork'), key: 'Indirect', expandable: true, heading: true, dot: element('span', 'weekly-dot depth-3') }),
      note: blank(), status: blank(), progress: blank(), ...blankFigures(), week: numberCell(minutesText(total)) } });
    if (isClosed('Indirect')) return total;
    for (const member of members) {
      const note = element('td', 'weekly-title-meta');
      if (mode === 'read') {
        const when = new Date(member.submittedAt);
        note.append(element('span', 'weekly-revision', [t('weekly.version', { version: member.latestVersion }),
          Number.isFinite(when.getTime()) ? when.toLocaleString(locale) : member.submittedAt].filter(Boolean).join(t('format.separator'))));
      } else {
        note.append(member.latestVersion
          ? element('span', 'tag tag-success', t('weekly.indirectSubmitted', { version: member.latestVersion, total: formatMinutes(member.submittedMinutes) }))
          : element('span', 'tag', t('weekly.weekNotSubmitted')));
        if (member.latestVersion && member.changed) note.append(element('span', 'tag tag-warning', t('weekly.tagChanged')));
      }
      const extra = sameId(member.memberId, actor) ? [element('span', 'tag tag-accent', t('weekly.self'))] : [];
      rows.push({ className: 'weekly-ledger-row', level: 1, cells: {
        name: nameCell({ depth: 1, name: member.memberName || t('daily.unknownMember'), dot: depthDot(1), extra }),
        note, status: blank(), progress: blank(), ...blankFigures(),
        week: numberCell(minutesText(mode === 'edit' ? member.minutes : member.submittedMinutes)) } });
    }
    return total;
  }
  function totalRow(shown, indirectMinutes) {
    const ledgers = shown.map(view => ledgerOf(view.section));
    const sum = key => ledgers.length && ledgers.every(ledger => known(ledger[key]))
      ? ledgers.reduce((total, ledger) => total + ledger[key], 0) : null;
    // The titles are added up the way the overview adds up the rows under a title.
    const budgets = ledgers.filter(ledger => known(ledger.budget));
    const partial = budgets.length < ledgers.length || budgets.some(ledger => ledger.budgetIsPartial);
    const estimate = budgets.some(ledger => ledger.budgetIsEstimate);
    const name = element('td');
    name.append(element('strong', '', t('weekly.total')));
    // The tasks that are done of all tasks: the counts the version rows show, added up.
    const versions = ledgers.flatMap(ledger => ledger.rows.filter(row => row.kind === 'Version'));
    const counted = versions.every(row => known(row.progressCompletedCount) && known(row.progressTotalCount));
    const done = versions.reduce((total, row) => total + (row.progressCompletedCount || 0), 0);
    const tasks = versions.reduce((total, row) => total + (row.progressTotalCount || 0), 0);
    const progress = element('td', 'is-number is-center');
    if (counted && tasks) {
      progress.textContent = t('overview.completedCount', { done, total: tasks });
      progress.title = t('weekly.completedOf', { done, total: tasks, unit: t('label.task') });
    } else progress.textContent = dash;
    return { className: 'weekly-ledger-total', cells: { name, note: blank(), status: blank(), progress, ...figureCells({
      volume: sum('volume'), plannedHours: sum('plannedHours'),
      weekMinutes: shown.reduce((total, view) => total + view.section.totalMinutes, 0) + (indirectMinutes || 0),
      actualMinutes: sum('actualMinutes'), remainingHours: sum('remainingHours'),
      budget: budgets.length ? budgets.reduce((total, ledger) => total + ledger.budget, 0) : null,
      budgetIsPartial: partial, budgetIsEstimate: estimate,
      revisedBudget: !partial && !estimate && budgets.some(ledger => known(ledger.revisedBudget))
        ? budgets.reduce((total, ledger) => total + (ledger.revisedBudget ?? ledger.budget), 0) : null,
      actualCost: sum('actualCost') }) } };
  }
  function renderStats(shown, indirectMinutes) {
    const tasks = shown.flatMap(view => view.section.tasks);
    // Tasks that are not done, counted from the rows of the overview. Old versions kept no status.
    const ledgers = shown.map(view => ledgerOf(view.section));
    const open = ledgers.some(ledger => ledger.legacy) ? null : ledgers.reduce((total, ledger) =>
      total + ledger.rows.filter(row => row.kind === 'Task' && !row.archived && row.status !== 'done').length, 0);
    $('weekStatTitles').textContent = String(shown.length);
    $('weekStatHours').textContent = formatMinutes(shown.reduce((total, view) => total + view.section.totalMinutes, 0) + (indirectMinutes || 0));
    $('weekStatDaily').textContent = t('common.count', { count: tasks.reduce((total, task) => total + task.records.length, 0) });
    $('weekStatOpen').textContent = open == null ? dash : t('common.count', { count: open });
  }
  function renderHead() {
    $('weekCols').replaceChildren(...shownColumns().map(key => element('col', `weekly-col-${key}`)));
    $('weekHead').replaceChildren(...shownColumns().map(key => {
      const cell = element('th', [columnMeta[key].numeric ? 'is-number' : '', columnMeta[key].centered ? 'is-center' : '']
        .filter(Boolean).join(' '), columnMeta[key].label);
      cell.scope = 'col';
      return cell;
    }));
  }
  function renderVersions(views) {
    const view = mode === 'read' && views.length === 1 ? views[0] : null;
    const versions = view?.title.versions || [];
    const show = versions.length > 1 || (versions.length === 1 && !view.title.submission);
    $('weekVersionField').hidden = !show;
    if (!show) return;
    const options = versions.map(item => {
      const label = t('weekly.version', { version: item.version });
      return new Option(item.memberId ? [t('weekly.legacy'), item.memberName || t('daily.unknownMember'), label].join(t('format.separator')) : label, item.id);
    });
    if (!view.title.submission) options.unshift(new Option(t('common.choose'), ''));
    $('weekVersion').replaceChildren(...options);
    $('weekVersion').value = view.title.submission?.id || '';
  }
  function render(focus = '') {
    renderWeekTrigger();
    renderMode();
    if (!data) return;
    const views = titleViews();
    const shown = views.filter(view => view.section);
    const rows = [];
    for (const view of views) titleRows(view, rows);
    const indirectMinutes = indirectRows(rows);
    const hasContent = mode === 'edit' ? rows.length > 0 : shown.length > 0 || indirectMinutes != null;
    if (hasContent) rows.unshift(totalRow(shown, indirectMinutes));
    renderHead();
    $('weekRows').replaceChildren(...(hasContent ? rows : []).map(row => {
      const line = element('tr', row.className);
      for (const key of shownColumns()) if (row.cells[key]) line.append(row.cells[key]);
      return line;
    }));
    if (hasContent) renderStats(shown, indirectMinutes);
    $('weekStats').hidden = !hasContent;
    $('weekResults').hidden = !hasContent;
    // Both modes list every title now, so the page is empty only when there is no title to show.
    $('weekEmpty').hidden = true;
    $('weekNotice').hidden = hasContent;
    $('weekNotice').textContent = t('common.noTitle');
    // A submitted version does not follow later changes, a title that was not submitted shows what
    // is on record now; that is said, because the figures cannot show it.
    $('weekDraftHint').hidden = !hasContent || mode === 'edit';
    $('weekDraftHint').textContent = t(views.some(view => view.live) ? 'weekly.readHintLive' : 'weekly.readHint');
    $('weekExport').hidden = !hasContent;
    renderVersions(views);
    const own = data.indirect.members.some(member => sameId(member.memberId, getMemberId()));
    $('weekSubmit').hidden = mode !== 'edit' || !(data.titles.some(title => title.canEdit) || (own && !getTitleId()));
    if (focus) $('weekRows').querySelector(focus)?.focus();
  }

  function fetchLedger() {
    const query = new URLSearchParams({ memberId: getMemberId(), weekStartDate: week, view: mode === 'edit' ? 'draft' : 'submitted' });
    if (getTitleId()) query.set('titleId', getTitleId());
    return api(`/api/weekly-ledger?${query}`);
  }
  // refresh: read the overview's rows again first, so the ledger shows what is on record now.
  async function load({ refresh = false } = {}) {
    const actor = getMemberId();
    reset(actor ? t('weekly.loading') : undefined);
    if (!actor) return;
    const turn = generation;
    let result;
    try {
      // The viewing mode shows the titles that were not submitted as they stand now, so it reads the overview too.
      if (refresh || isHierarchyStale()) await reloadHierarchy();
      result = await fetchLedger();
    } catch (error) { reset(t('weekly.loadFailed')); throw error; }
    if (turn !== generation) return;
    data = result;
    // The draft of a title is its overview rows and figures plus the week's own data.
    for (const title of data.titles) {
      if (mode !== 'edit' && !title.current) continue;
      const root = getRoots().find(node => sameId(node.record.id, title.titleId));
      title.ledger = root ? buildLedger(root, title) : null;
    }
    render();
  }
  function changeWeek(next) {
    closePicker();
    run(async () => {
      await leave();
      week = next;
      await load();
    });
  }
  function changeMode(next) {
    if (mode === next) return;
    run(async () => {
      await leave();
      mode = next;
      await load();
    });
  }
  async function changeVersion() {
    const title = data?.titles.length === 1 ? data.titles[0] : null;
    const selected = $('weekVersion').value;
    if (!title || !selected || mode !== 'read') return;
    const query = new URLSearchParams({ memberId: getMemberId(), titleId: title.titleId, weekStartDate: data.weekStartDate, submissionId: selected });
    try { title.submission = await api(`/api/weekly-submissions?${query}`); }
    catch (error) { $('weekVersion').value = title.submission?.id || ''; throw error; }
    render();
  }

  // Submission: one new version for each chosen title, and the member's own total of indirect work.
  // What gets submitted is the ledger on the screen, so it has to be the current one: the tokens of
  // the titles are read before and after the overview's rows, and both readings must agree.
  async function loadForSubmission() {
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await fetchLedger();
      await load({ refresh: true });
      if (!data) return;
      const unchanged = data.titles.every(title => !title.canEdit ||
        before.titles.find(item => sameId(item.titleId, title.titleId))?.draftToken === title.draftToken);
      if (unchanged) return;
    }
    throw uiError('weekly.stillChanging');
  }
  async function openSubmission() {
    await noteQueue;
    if (hasUnsaved()) throw uiError('weekly.unsavedSubmit');
    await loadForSubmission();
    if (!data || mode !== 'edit') return;
    const actor = getMemberId();
    const weekStartDate = data.weekStartDate;
    const items = data.titles.filter(title => title.canEdit && title.draftToken && title.changedSinceLatest && title.ledger).map(title => ({
      label: title.titleName,
      detail: t('weekly.submitTitleItem', { version: title.latestVersion + 1, total: formatMinutes(title.totalMinutes) }),
      send: () => api('/api/weekly-submissions', { method: 'POST', body: { memberId: actor, titleId: title.titleId, weekStartDate,
        baseVersion: title.latestVersion, draftToken: title.draftToken, ledger: title.ledger } })
    }));
    const own = getTitleId() ? null : data.indirect.members.find(member => sameId(member.memberId, actor));
    if (own?.changed) {
      items.push({
        label: t('weekly.submitIndirectItem'),
        detail: t('weekly.submitIndirectDetail', { version: own.latestVersion + 1, total: formatMinutes(own.minutes) }),
        send: () => api('/api/weekly-indirect-submissions', { method: 'POST', body: { memberId: actor, weekStartDate,
          baseVersion: own.latestVersion, indirectMinutes: own.minutes } })
      });
    }
    if (!items.length) { message(t('weekly.nothingToSubmit')); return; }
    $('weekSubmitSummary').textContent = t('format.range', { start: data.weekStartDate, end: data.weekEndDate });
    $('weekSubmitList').replaceChildren(...items.map(item => {
      const line = element('li');
      const label = element('label', 'choice');
      item.box = element('input');
      item.box.type = 'checkbox';
      item.box.checked = true;
      item.state = element('span', 'tag tag-success', t('weekly.submitDone'));
      item.state.hidden = true;
      label.append(item.box, element('strong', '', item.label), element('span', 'hint', item.detail), item.state);
      line.append(label);
      return line;
    }));
    $('weekSubmitError').hidden = true;
    pending = { items };
    dialog.showModal();
  }
  async function submit() {
    if (!pending || !dialog.open) return;
    $('weekSubmitError').hidden = true;
    const batch = pending;
    const chosen = batch.items.filter(item => item.box.checked && !item.done);
    if (!chosen.length && !batch.items.some(item => item.done)) throw uiError('weekly.chooseSubmit');
    submitting = true;
    try {
      for (const item of chosen) {
        await item.send();
        item.done = true;
        item.box.disabled = true;
        item.state.hidden = false;
      }
    } finally { submitting = false; }
    pending = null;
    dialog.close();
    mode = 'read';
    await load();
    message(t('weekly.submissionSaved', { count: batch.items.filter(item => item.done).length }));
  }

  function setColumnOrder(next, focus = null) {
    columnOrder = columns.normalize(next);
    window.FlowDeskViewSettings.write('weeklyColumns', columnOrder);
    renderColumnMenu();
    render();
    // The arrow that was pressed keeps the focus; at either end of the list the other arrow takes it.
    const item = focus && $('weekColumnList').querySelector(`[data-column="${focus.key}"]`);
    if (item) (item.querySelector(`.${focus.className}:not(:disabled)`) || item.querySelector('button:not(:disabled)'))?.focus();
  }
  function renderColumnMenu() {
    const shown = shownColumns();
    // An arrow changes places with the column shown next to it, whatever stands between them unseen.
    const swap = (key, other) => {
      const next = columns.normalize(columnOrder);
      const from = next.indexOf(key), to = next.indexOf(other);
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    };
    $('weekColumnList').replaceChildren(...shown.map((key, index) => {
      const label = columnMeta[key].label;
      const item = element('li', 'weekly-columns-item');
      item.draggable = true;
      item.dataset.column = key;
      const arrow = (delta, textKey, className) => {
        const button = element('button', `icon-button ${className}`);
        button.type = 'button';
        button.disabled = index + delta < 0 || index + delta >= shown.length;
        button.title = t(textKey, { label });
        button.setAttribute('aria-label', button.title);
        button.append(icon('chevron'));
        button.addEventListener('click', () => setColumnOrder(swap(key, shown[index + delta]), { key, className }));
        return button;
      };
      const grip = element('span', 'weekly-columns-grip');
      grip.append(icon('grip'));
      item.append(grip, element('span', 'weekly-columns-label', label),
        arrow(-1, 'weekly.columnUp', 'weekly-columns-up'), arrow(1, 'weekly.columnDown', 'weekly-columns-down'));
      item.addEventListener('dragstart', event => {
        draggedColumn = key;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', key);
      });
      item.addEventListener('dragover', event => { if (draggedColumn && draggedColumn !== key) event.preventDefault(); });
      item.addEventListener('drop', event => {
        if (!draggedColumn) return;
        event.preventDefault();
        const from = draggedColumn;
        draggedColumn = '';
        setColumnOrder(columns.move(columnOrder, from, key));
      });
      item.addEventListener('dragend', () => { draggedColumn = ''; });
      return item;
    }));
  }

  $('weekModeEdit').addEventListener('click', () => changeMode('edit'));
  $('weekModeRead').addEventListener('click', () => changeMode('read'));
  $('weekPrevious').addEventListener('click', () => changeWeek(shiftWeek(week, -1)));
  $('weekNext').addEventListener('click', () => changeWeek(shiftWeek(week, 1)));
  $('weekToday').addEventListener('click', () => changeWeek(currentWeek()));
  $('weekPicker').addEventListener('click', togglePicker);
  $('weekPanelMore').addEventListener('click', () => { pickerCount += 12; renderPicker(); });
  // ---- saving the week as a file -------------------------------------------------------------------
  // The week as the page shows it - the mode, the title, the columns - as one HTML file that needs
  // nothing else to be read: every row written out, the comments and figures as text, a few
  // styles of its own, and the little it does itself once it is open (FlowDeskWeeklyFile: rows
  // fold, the rows of a status are left out, columns are left out). Where its script does not
  // run, it is the whole table, open.
  const escapeHtml = text => String(text).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]));
  const exportClasses = ['tag', 'tag-accent', 'tag-success', 'tag-warning', 'tag-status', 'weekly-negative', 'weekly-revision', 'is-empty'];
  const exportStatuses = ['todo', 'progress', 'hold', 'done'];
  // What is inside a cell, as plain HTML: text, and the few marks that carry meaning.
  function exportContent(node) {
    if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.textContent);
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.tagName.toLowerCase();
    if (['svg', 'progress', 'input', 'select'].includes(tag)) return '';
    // What the progress moved by in the week ("this week +3") is on the page only: the file has the progress alone.
    if (node.classList.contains('weekly-progress-change')) return '';
    // The dot of a row: the colour of its title, lighter level by level as on the page.
    if (node.classList.contains('weekly-dot')) {
      const marks = [...node.classList].map(name => name.startsWith('depth-') ? 'd' + name.slice(6)
        : name.startsWith('title-color-') ? 'c-' + name.slice(12) : '').filter(Boolean);
      return `<span class="${['dot', ...marks].join(' ')}"></span>`;
    }
    if (tag === 'textarea') return escapeHtml(node.value);
    const inner = [...node.childNodes].map(exportContent).join('');
    // A button that is only an icon (opening and closing a row) says nothing in a file.
    if (!inner.trim()) return '';
    const kept = exportClasses.filter(name => node.classList.contains(name));
    // A status tag keeps its colour: the file has one class for each status.
    if (kept.includes('tag-status') && exportStatuses.includes(node.dataset.status)) kept.push('is-' + node.dataset.status);
    const element = ['strong', 'p', 'ul', 'li'].includes(tag) ? tag : ['div'].includes(tag) ? 'div' : 'span';
    return `<${element}${kept.length ? ` class="${kept.join(' ')}"` : ''}>${inner}</${element}>`;
  }
  function exportRow(row) {
    const kinds = { 'weekly-ledger-title': 'title', 'weekly-ledger-total': 'total', 'is-archived': 'archived', 'is-muted': 'muted' };
    const classes = Object.entries(kinds).filter(([name]) => row.className.split(' ').includes(name)).map(([, kind]) => kind);
    // Where the row stands under the others and its status: what the file folds the rows by and leaves them out by.
    const place = (row.level == null ? '' : ` data-l="${row.level}"`) + (exportStatuses.includes(row.status) ? ` data-s="${row.status}"` : '');
    const open = `<tr${classes.length ? ` class="${classes.join(' ')}"` : ''}${place}>`;
    const cells = shownColumns().filter(key => row.cells[key]).map(key => {
      const cell = row.cells[key];
      const depth = cell.querySelector('.weekly-ledger-name')?.style.getPropertyValue('--weekly-depth');
      // k-<column>: the file leaves a column out by this name.
      const marks = [`k-${key}`, cell.classList.contains('is-number') ? 'num' : '', cell.classList.contains('is-center') ? 'mid' : '',
        cell.classList.contains('weekly-note') ? 'top' : ''].filter(Boolean);
      const attributes = [marks.length ? ` class="${marks.join(' ')}"` : '', cell.rowSpan > 1 ? ` rowspan="${cell.rowSpan}"` : '',
        cell.colSpan > 1 ? ` colspan="${cell.colSpan}"` : '', depth ? ` style="padding-left:${0.6 + Number(depth) * 1.4}em"` : ''].join('');
      return `<td${attributes}>${[...cell.childNodes].map(exportContent).join('')}</td>`;
    });
    return `${open}${cells.join('')}</tr>`;
  }
  const exportStyles = `
body{margin:24px;font-family:"Yu Gothic UI","Meiryo",system-ui,sans-serif;font-size:13px;line-height:1.5;color:#1b1f27;background:#fff}
.head{display:flex;flex-wrap:wrap;align-items:center;gap:8px 24px;margin:0 0 16px}
h1{margin:0;font-size:20px;white-space:nowrap}
.stats{display:flex;flex-wrap:wrap;gap:8px;margin:0;padding:0;list-style:none}
.stats li{display:flex;align-items:baseline;gap:8px;padding:2px 10px;border:1px solid #d9dee6;border-radius:6px;white-space:nowrap}
.stats span{color:#5b6472;font-size:12px}
.stats strong{font-size:15px}
table{width:100%;border-collapse:collapse}
th,td{padding:6px 8px;border:1px solid #d9dee6;text-align:left;vertical-align:middle}
th{background:#f3f5f8;font-weight:600;white-space:nowrap}
.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.mid{text-align:center}
.top{vertical-align:top}
.wide{min-width:26em}
tr.title td{background:#eef2fb;font-weight:600}
tr.total td{background:#f3f5f8;font-weight:600}
tr.archived td,tr.muted td{color:#8a93a1}
td p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.tag{display:inline-block;margin-right:4px;padding:0 6px;border:1px solid #c5ccd8;border-radius:4px;font-size:12px;font-weight:400;white-space:nowrap;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.dot{display:inline-block;width:8px;height:8px;margin-right:6px;border-radius:4px;background:#a78bfa;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.dot.d1{opacity:.75}
.dot.d2{opacity:.5}
.dot.d3{opacity:.3}
.c-orange{background:#fb923c}
.c-blue{background:#38bdf8}
.c-green{background:#2dd4bf}
.c-red{background:#f43f5e}
.c-brown{background:#b9794c}
.c-magenta{background:#d946ef}
.c-pink{background:#f472b6}
.mid .tag{margin-right:0}
.tag-accent{border-color:#cfdcff;background:#f2f6ff;color:#1d4fd8}
.tag-success{border-color:#a7e9c0;background:#ecfdf3;color:#15803d}
.tag-warning{border-color:#fcd980;background:#fffaeb;color:#b45309}
.tag-status{min-width:3em;padding:0 8px;border-color:transparent;background:#e9ebf0;color:#4d5461;font-weight:600;text-align:center}
.tag-status.is-progress{background:#e6eeff;color:#1d4fd8}
.tag-status.is-hold{background:#fef9c3;color:#854d0e}
.tag-status.is-done{background:#ecfccb;color:#3f6212}
.weekly-negative{color:#c0392b}
.weekly-revision,.is-empty{color:#5b6472;font-weight:400}
.note{margin:16px 0 0;color:#5b6472}
td.k-progress{background:#f2f6ff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
th.k-progress,tr.title td.k-progress,tr.total td.k-progress{background:#dfe8fb;-webkit-print-color-adjust:exact;print-color-adjust:exact}
td.k-progress div>span:first-child{font-weight:600}
.fold{display:inline-block;width:1.4em;margin:0;padding:0;border:0;background:none;color:#5b6472;font:inherit;text-align:left;vertical-align:baseline}
button.fold{cursor:pointer}
.bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 8px}
.drop{position:relative}
.drop summary{display:block;padding:1px 10px;border:1px solid #c5ccd8;border-radius:6px;background:#fff;white-space:nowrap;cursor:pointer;list-style:none}
.drop summary::-webkit-details-marker{display:none}
.drop summary::after{content:" \\25BE";color:#5b6472}
.drop.on summary{border-color:#9db7f5;background:#e6eeff;color:#1d4fd8}
.drop .menu{position:absolute;z-index:2;top:100%;left:0;min-width:100%;margin-top:4px;padding:4px 12px 8px;border:1px solid #c5ccd8;border-radius:6px;background:#fff;box-sizing:border-box}
.drop .menu{max-height:60vh;overflow:auto}
.drop label{display:block;margin-top:4px;white-space:nowrap;cursor:pointer}
.drop label.all{padding-bottom:4px;border-bottom:1px solid #d9dee6}
.drop input{margin:0 6px 0 0;vertical-align:-1px}
.drop .tag{margin-right:0}
${window.FlowDeskWeeklyColumns.defaults.map(key => `.h-${key} .k-${key}`).join(',')}{display:none}
@media print{body{margin:0}.bar,.fold{display:none}}`;
  // The whole file as text; nothing when the page has nothing to show.
  function exportDocument() {
    if (!data) return '';
    exporting = true;
    let rows;
    let views;
    try {
      views = titleViews();
      const shown = views.filter(view => view.section);
      rows = [];
      for (const view of views) titleRows(view, rows);
      const indirectMinutes = indirectRows(rows);
      if (!rows.length) return '';
      rows.unshift(totalRow(shown, indirectMinutes));
    } finally { exporting = false; }
    const columnKeys = shownColumns();
    const range = t('format.range', { start: data.weekStartDate, end: data.weekEndDate });
    const heading = t('weekly.exportTitle', { range });
    const stats = [['weekly.statTitles', 'weekStatTitles'], ['weekly.statHours', 'weekStatHours'], ['weekly.statDaily', 'weekStatDaily'],
      ['weekly.statOpenTasks', 'weekStatOpen']]
      .map(([label, id]) => `<li><span>${escapeHtml(t(label))}</span><strong>${escapeHtml($(id).textContent)}</strong></li>`);
    const head = columnKeys.map(key => {
      const marks = [`k-${key}`, columnMeta[key].numeric ? 'num' : '', columnMeta[key].centered ? 'mid' : '', key === 'note' ? 'wide' : ''].filter(Boolean);
      return `<th class="${marks.join(' ')}">${escapeHtml(columnMeta[key].label)}</th>`;
    });
    const note = mode === 'edit' ? '' : `<p class="note">${escapeHtml(t(views.some(view => view.live) ? 'weekly.readHintLive' : 'weekly.readHint'))}</p>`;
    // What the file does once it is open (FlowDeskWeeklyFile): written in as text, with the words of its buttons.
    const file = window.FlowDeskWeeklyFile;
    const labels = JSON.stringify({ open: t('weekly.fileOpen'), close: t('weekly.fileClose'), columns: t('weekly.fileColumns'),
      title: t('label.title'), all: t('weekly.fileAll'),
      status: t('label.status'), none: t('weekly.fileNone'), colon: t('weekly.fileColon'), comma: t('weekly.fileComma'),
      // The statuses by the words their tags have in the table.
      statuses: Object.fromEntries(exportStatuses.map(status => [status, statusTag(status).textContent])) }).replace(/</g, '\\u003c');
    const script = `<script>\n(function(){\nvar core=(${file.core.toString()})();\n(${file.enhance.toString()})(core,${labels});\n})();\n</script>`;
    return `<!doctype html>\n<html lang="${escapeHtml(locale)}">\n<head>\n<meta charset="utf-8">\n<title>${escapeHtml(heading)}</title>\n<style>${exportStyles}\n</style>\n</head>\n<body>\n` +
      // The figures of the week stand beside the heading, on its line while the page is wide enough.
      `<div class="head">\n<h1>${escapeHtml(heading)}</h1>\n<ul class="stats">${stats.join('')}</ul>\n</div>\n<table>\n<thead><tr>${head.join('')}</tr></thead>\n<tbody>\n` +
      `${rows.map(exportRow).join('\n')}\n</tbody>\n</table>\n${note}\n${script}\n</body>\n</html>\n`;
  }
  function exportHtml() {
    const html = exportDocument();
    if (!html) return;
    const scope = getTitleId() ? getTitles().find(item => sameId(item.record.id, getTitleId()))?.record.name || '' : '';
    const name = [t('nav.weekly'), data.weekStartDate, scope].filter(Boolean).join('_').replace(/[\\/:*?"<>|\s]+/g, '_') + '.html';
    const link = element('a');
    link.href = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    message(t('weekly.exported', { name }));
  }
  $('weekExport').addEventListener('click', exportHtml);
  $('weekReload').addEventListener('click', () => run(() => load({ refresh: true })));
  $('weekVersion').addEventListener('change', () => run(changeVersion));
  $('weekSubmit').addEventListener('click', () => run(openSubmission));
  $('weekSubmitCancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (submitting) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    // Closed after only part of the list was submitted: show what is on record now.
    const partial = pending?.items.some(item => item.done);
    pending = null;
    if (partial) run(() => load());
  });
  $('weekSubmitForm').addEventListener('submit', event => {
    event.preventDefault();
    run(submit, error => {
      if (!dialog.open) { message(describeError(error), true); return; }
      $('weekSubmitError').textContent = error.status === 409 ? t('weekly.submissionConflict') : describeError(error);
      $('weekSubmitError').hidden = false;
    });
  });
  document.addEventListener('click', event => {
    // The clicked control may already be replaced by a new one, so the path of the click is checked.
    const path = event.composedPath();
    if (!$('weekPanel').hidden && !path.includes($('weekPicker').parentElement)) closePicker();
    if ($('weekColumns').open && !path.includes($('weekColumns'))) $('weekColumns').open = false;
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (!$('weekPanel').hidden) { event.preventDefault(); closePicker(); $('weekPicker').focus(); }
    else if ($('weekColumns').open) { event.preventDefault(); $('weekColumns').open = false; }
  });
  renderColumnMenu();
  reset();
  // The view choices of another member were taken over: the order of the columns is read again.
  function readSettings() {
    columnOrder = columns.normalize(window.FlowDeskViewSettings.read('weeklyColumns'));
    renderColumnMenu();
  }
  return { load, reset, readSettings };
};
