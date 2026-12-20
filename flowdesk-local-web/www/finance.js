'use strict';

window.FlowDeskBudgetData = (() => {
  const dayMs = 86400000;
  function dateValue(key) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key || '')) return NaN;
    const date = new Date(key + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === key ? date.getTime() : NaN;
  }
  function schedule(assignments, rates, start, end = start) {
    if (!Number.isFinite(dateValue(start)) || !Number.isFinite(dateValue(end)) || start > end) return [];
    const initial = assignments.findLast(entry => entry.effectiveFrom <= start);
    if (!initial) return [];
    const entries = [initial, ...assignments.filter(entry => entry.effectiveFrom > start && entry.effectiveFrom <= end)];
    return entries.map((entry, index) => ({
      assignmentId: entry.id,
      start: index ? entry.effectiveFrom : start,
      end: entries[index + 1]?.effectiveFrom,
      amountPerHour: rates.find(rate => rate.id.toLowerCase() === String(entry.rateVersionId || '').toLowerCase())?.amountPerHour
    }));
  }
  function weekdays(start, end) {
    const days = Math.round((end - start) / dayMs);
    let count = Math.floor(days / 7) * 5;
    const weekday = new Date(start).getUTCDay();
    for (let index = 0; index < days % 7; index++) {
      const day = (weekday + index) % 7;
      if (day > 0 && day < 6) count++;
    }
    return count;
  }
  function splitHours(segments, end, hours) {
    const weights = segments.map(segment => weekdays(dateValue(segment.start),
      segment.end ? dateValue(segment.end) : dateValue(end) + dayMs));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    if (!totalWeight) return segments.map(() => null);
    const totalUnits = Math.round(hours * 100);
    let weightSoFar = 0;
    let previousUnits = 0;
    return weights.map(weight => {
      weightSoFar += weight;
      const units = Math.round(totalUnits * weightSoFar / totalWeight);
      const hoursInSegment = (units - previousUnits) / 100;
      previousUnits = units;
      return hoursInSegment;
    });
  }
  return { schedule, splitHours };
})();

window.createFlowDeskFinance = function createFlowDeskFinance({
  t, locale, element, run, isBusy, readRecords, hasMember, getTitles, localDateKey, describeError, apiError, message, saveRecord, saveRecords,
  refreshOverview
}) {
  const $ = id => document.getElementById(id);
  const dialog = $('financeDialog');
  const fields = $('financeFields');
  const submit = $('financeSave');
  const cancel = $('financeCancel');
  const yen = new Intl.NumberFormat(locale, { style: 'currency', currency: 'JPY', maximumFractionDigits: 2 });
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const today = () => localDateKey(new Date());
  const sameId = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  const rateLabel = amount => t('finance.rateLabel', { amount: yen.format(amount) });
  const periodLabel = date => date === '0001-01-01' ? t('finance.allPeriod') : date;
  const action = (label, click) => {
    const button = element('button', 'secondary', label);
    button.type = 'button';
    button.addEventListener('click', click);
    return button;
  };
  let saveDialog;
  // What to show again after the dialog has saved, besides the overview.
  let afterSave;

  // Several titles at once (Schema v2 constraint bulk-change): the rows of the titles are chosen
  // with Ctrl and a click (one more, or one less) or with Shift and a click (every row from the
  // one chosen last to this one). The button of one of the chosen rows then gives the rate to
  // all of them.
  const chosen = new Set();
  let chosenLast = null;
  const shownRows = new Map();
  const assignedTo = new Map();
  const keyOf = title => String(title.id).toLowerCase();
  function paintChosen() {
    for (const [key, row] of shownRows) row.classList.toggle('is-chosen', chosen.has(key));
  }
  const choosing = event => event.button === 0 && (event.ctrlKey || event.metaKey || event.shiftKey);
  function chooseRow(row, key) {
    // Not into the button under the pointer, and no text marked from the last click to this one.
    row.addEventListener('mousedown', event => { if (choosing(event)) event.preventDefault(); }, true);
    row.addEventListener('click', event => {
      if (!choosing(event)) {
        // A plain click on another row lets the choice go.
        if (chosen.size && !chosen.has(key)) { chosen.clear(); chosenLast = null; paintChosen(); }
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const ordered = [...shownRows.keys()];
      const from = ordered.indexOf(chosenLast);
      const to = ordered.indexOf(key);
      if (event.shiftKey && from >= 0 && to >= 0) {
        chosen.clear();
        for (const item of ordered.slice(Math.min(from, to), Math.max(from, to) + 1)) chosen.add(item);
      } else {
        chosen[chosen.has(key) ? 'delete' : 'add'](key);
        chosenLast = key;
      }
      paintChosen();
    }, true);
  }
  // The rate of each title is set here, below the rate catalogue: one row per title that is
  // shown to the member, with the rate in use today and every rate it was given so far.
  function renderAssignments(rates, assignments) {
    const titles = getTitles().map(entry => entry.record).filter(title => !title.archivedAt);
    const day = today();
    const body = $('rateAssignments');
    body.replaceChildren();
    shownRows.clear();
    assignedTo.clear();
    for (const title of titles) {
      const assigned = assignments.filter(entry => sameId(entry.titleId, title.id))
        .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
      const amountOf = entry => rates.find(rate => sameId(rate.id, entry.rateVersionId))?.amountPerHour;
      const current = assigned.findLast(entry => entry.effectiveFrom <= day);
      const row = element('tr', chosen.has(keyOf(title)) ? 'is-chosen' : '');
      shownRows.set(keyOf(title), row);
      assignedTo.set(keyOf(title), assigned);
      chooseRow(row, keyOf(title));
      const name = element('th', '', title.name);
      name.scope = 'row';
      const history = element('td');
      const list = element('ul', 'finance-list');
      for (const entry of assigned) {
        const amount = amountOf(entry);
        list.append(element('li', '', t('finance.rateOption', { date: periodLabel(entry.effectiveFrom),
          rate: amount == null ? t('common.dash') : rateLabel(amount) })));
      }
      if (assigned.length) history.append(list);
      else history.textContent = t('common.dash');
      const currentAmount = current && amountOf(current);
      const actions = element('td');
      const button = action(t(assigned.length ? 'finance.changeRate' : 'finance.assignRate'), () => {
        // The button of a chosen row is for all the chosen titles.
        const together = chosen.has(keyOf(title)) && chosen.size > 1 ? titles.filter(item => chosen.has(keyOf(item))) : [title];
        if (together.length > 1) openAssignments(together, rates);
        else openAssignment(title, rates, assigned);
      });
      button.disabled = !rates.length || !hasMember();
      actions.append(button);
      row.append(name, element('td', '', currentAmount == null ? t('finance.unassigned') : rateLabel(currentAmount)), history, actions);
      body.append(row);
    }
    // A title that is no longer listed is no longer chosen.
    for (const key of [...chosen]) if (!shownRows.has(key)) chosen.delete(key);
    $('rateAssignmentsEmpty').hidden = titles.length > 0;
  }
  async function load() {
    const [entries, assigned] = await Promise.all([readRecords('RateVersion', ''), readRecords('TitleRateAssignment', '')]);
    renderAssignments(entries.map(entry => entry.record), assigned.map(entry => entry.record));
    entries.sort((a, b) => b.record.versionDate.localeCompare(a.record.versionDate) ||
      a.record.amountPerHour - b.record.amountPerHour);
    const body = $('rateCatalog');
    body.replaceChildren();
    for (const { record } of entries) {
      const row = element('tr');
      row.append(element('td', '', record.versionDate), element('td', '', yen.format(record.amountPerHour)));
      body.append(row);
    }
    if (!entries.length) {
      const row = element('tr');
      const cell = element('td', 'empty', t('finance.noRates'));
      cell.colSpan = 2;
      row.append(cell);
      body.append(row);
    }
    if (!$('rateVersionDate').value) $('rateVersionDate').value = today();
    $('rateCatalogFields').disabled = !hasMember();
  }
  $('rateCatalogForm').addEventListener('submit', event => {
    event.preventDefault();
    const errorBox = $('rateCatalogError');
    errorBox.hidden = true;
    void run(async () => {
      await saveRecord('RateVersion', { versionDate: $('rateVersionDate').value, amountPerHour: $('rateAmount').valueAsNumber });
      $('rateAmount').value = '';
      try { await load(); await refreshOverview(); }
      catch (error) { message(t('hierarchy.savedRefreshFailed', { error: describeError(error) }), true); return; }
      message(t('common.saved'));
    }, error => { errorBox.textContent = describeError(error); errorBox.hidden = false; });
  });

  function labeledInput(label, input) {
    const field = element('label');
    field.append(element('span', '', label), input);
    fields.append(field);
    return input;
  }
  function startDialog(context, heading, save, after = null) {
    if (dialog.open || isBusy()) return false;
    $('financeDialogTitle').textContent = heading;
    $('financeContext').textContent = context;
    fields.replaceChildren();
    submit.textContent = heading;
    submit.disabled = false;
    saveDialog = save;
    afterSave = after;
    return true;
  }
  function showDialog() {
    const error = element('p', 'status error');
    error.id = 'financeError';
    error.hidden = true;
    error.setAttribute('role', 'alert');
    fields.append(error);
    dialog.showModal();
  }
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (isBusy()) event.preventDefault(); });
  $('financeForm').addEventListener('submit', event => {
    event.preventDefault();
    const errorBox = $('financeError');
    if (!saveDialog || isBusy()) return;
    errorBox.hidden = true;
    submit.disabled = cancel.disabled = true;
    for (const control of fields.querySelectorAll('input, select, textarea')) control.disabled = true;
    void run(async () => {
      // What was saved: the row to show again, or that with what to say (several titles at once).
      const done = await saveDialog();
      const id = done?.id ?? done;
      dialog.close();
      try {
        await refreshOverview(id);
        if (afterSave) await afterSave();
      } catch (error) { message(t('hierarchy.savedRefreshFailed', { error: describeError(error) }), true); return; }
      message(done?.note || t('common.saved'), Boolean(done?.failed));
    }, error => { errorBox.textContent = describeError(error); errorBox.hidden = false; }).finally(() => {
      submit.disabled = cancel.disabled = false;
      for (const control of fields.querySelectorAll('input, select, textarea')) control.disabled = false;
    });
  });

  function openAssignment(title, rates, assigned) {
    const rate = element('select');
    const effective = element('input');
    if (!startDialog(title.name, t(assigned.length ? 'finance.changeRate' : 'finance.assignRate'), async () => {
      await saveRecord('TitleRateAssignment', { titleId: title.id, rateVersionId: rate.value, effectiveFrom: effective.value }, title.id);
      return title.id;
    }, load)) return;
    rate.required = true;
    rate.add(new Option(t('common.choose'), ''));
    for (const item of [...rates].sort((a, b) => b.versionDate.localeCompare(a.versionDate))) {
      rate.add(new Option(t('finance.rateOption', { date: item.versionDate, rate: rateLabel(item.amountPerHour) }), item.id));
    }
    labeledInput(t('finance.ratePerHour'), rate);
    if (assigned.length) {
      effective.type = 'date';
      effective.required = true;
      effective.value = today();
      labeledInput(t('finance.effectiveFrom'), effective);
      fields.append(element('p', 'hint', t('finance.changeHint')));
    } else fields.append(element('p', 'hint', t('finance.initialRateHint')));
    showDialog();
  }
  // The same rate for several titles (constraint bulk-change): one new record for each title,
  // saved in one request. A title that has no rate yet takes it for all time; one that has a
  // rate takes it from the date that is given. A title that is refused stays as it is.
  function openAssignments(titles, rates) {
    const rate = element('select');
    const effective = element('input');
    const hasRate = title => (assignedTo.get(keyOf(title)) || []).length > 0;
    const changes = titles.some(hasRate);
    const names = titles.map(title => title.name).join(t('format.listSeparator'));
    if (!startDialog(t('finance.titlesTogether', { count: number.format(titles.length), names }),
      t(changes ? 'finance.changeRate' : 'finance.assignRate'), async () => {
        const reply = await saveRecords(titles.map(title => ({ entity: 'TitleRateAssignment', titleId: title.id,
          data: { titleId: title.id, rateVersionId: rate.value, ...(hasRate(title) ? { effectiveFrom: effective.value } : {}) } })));
        const refused = reply.results.filter(result => !result.ok);
        const saved = number.format(reply.results.length - refused.length);
        return { id: titles[0].id, failed: refused.length > 0, note: refused.length
          ? t('common.manyPartial', { saved, refused: number.format(refused.length), reason: describeError(apiError(refused[0].status, refused[0].error)) })
          : t('common.manySaved', { count: saved }) };
      }, load)) return;
    rate.required = true;
    rate.add(new Option(t('common.choose'), ''));
    for (const item of [...rates].sort((a, b) => b.versionDate.localeCompare(a.versionDate))) {
      rate.add(new Option(t('finance.rateOption', { date: item.versionDate, rate: rateLabel(item.amountPerHour) }), item.id));
    }
    labeledInput(t('finance.ratePerHour'), rate);
    if (changes) {
      effective.type = 'date';
      effective.required = true;
      effective.value = today();
      labeledInput(t('finance.effectiveFrom'), effective);
      fields.append(element('p', 'hint', t('finance.changeHint')));
    }
    if (!titles.every(hasRate)) fields.append(element('p', 'hint', t('finance.initialRateHint')));
    showDialog();
  }
  function openBudget(node, segments, revisions, isRevision) {
    const hours = node.record.plannedHours;
    const needsSplit = segments.length > 1;
    const inputs = [];
    const reason = element('textarea');
    if (!startDialog(node.path.join(t('format.pathSeparator')), t(isRevision ? 'finance.reviseBudget' : 'finance.confirmBudget'), async () => {
      await saveRecord('BudgetRevision', {
        languageRowId: node.id,
        languageHeadEventId: node.headEventId,
        previousRevisionId: revisions[0]?.id ?? null,
        reason: isRevision ? reason.value.trim() : null,
        segments: segments.map(({ assignmentId }, index) => ({
          assignmentId, plannedHours: needsSplit ? inputs[index].valueAsNumber : hours
        }))
      }, node.titleId);
      return node.id;
    })) return;
    fields.append(element('p', '', t('finance.totalHours', { hours: number.format(hours) })));
    if (needsSplit) {
      fields.append(element('p', 'hint', t('finance.splitHint')));
      const suggested = window.FlowDeskBudgetData.splitHours(segments, node.record.dueDate, hours);
      for (const [index, segment] of segments.entries()) {
        const input = element('input');
        input.type = 'number';
        input.required = true;
        input.min = '0';
        input.max = String(hours);
        input.step = '0.01';
        input.value = suggested[index] ?? '';
        inputs.push(labeledInput(t('finance.rateOption', { date: segment.start, rate: rateLabel(segment.amountPerHour) }), input));
      }
    } else fields.append(element('p', '', rateLabel(segments[0].amountPerHour)));
    if (isRevision) {
      reason.rows = 2;
      reason.maxLength = 500;
      reason.required = true;
      labeledInput(t('finance.reason'), reason);
    }
    const preview = element('p', '');
    preview.setAttribute('aria-live', 'polite');
    function update() {
      const split = needsSplit ? inputs.map(input => input.valueAsNumber) : [hours];
      const totalUnits = split.reduce((sum, value) => sum + Math.round(value * 100), 0);
      const valid = inputs.every(input => input.validity.valid) && totalUnits === Math.round(hours * 100);
      const amount = segments.reduce((sum, segment, index) => sum + split[index] * segment.amountPerHour, 0);
      submit.disabled = !valid;
      preview.textContent = valid ? t('finance.budgetPreview', { amount: yen.format(amount) }) : t('finance.hoursMismatch');
    }
    for (const input of inputs) input.addEventListener('input', update);
    fields.append(preview);
    update();
    showDialog();
  }
  // The first budgets of several language rows (constraint bulk-change): each row takes its
  // planned hours at the rate its title has on its start date, as when it is confirmed alone.
  // Saved in one request; a row that is refused stays as it is.
  function openBudgets(items, left) {
    const units = items.reduce((sum, { node }) => sum + Math.round(node.record.plannedHours * 100), 0);
    const amount = items.reduce((sum, { node, plan }) =>
      sum + Math.round(node.record.plannedHours * 100) * plan.segments[0].amountPerHour, 0) / 100;
    if (!startDialog(t('finance.rowsTogether', { count: number.format(items.length) }), t('finance.confirmBudget'), async () => {
      const reply = await saveRecords(items.map(({ node, plan }) => ({ entity: 'BudgetRevision', titleId: node.titleId, data: {
        languageRowId: node.id, languageHeadEventId: node.headEventId, previousRevisionId: null, reason: null,
        segments: [{ assignmentId: plan.segments[0].assignmentId, plannedHours: node.record.plannedHours }]
      } })));
      const refused = reply.results.filter(result => !result.ok);
      const saved = number.format(reply.results.length - refused.length);
      return { id: items[0].node.id, failed: refused.length > 0, note: refused.length
        ? t('finance.budgetsPartial', { saved, refused: number.format(refused.length), reason: describeError(apiError(refused[0].status, refused[0].error)) })
        : t('finance.budgetsConfirmed', { count: saved }) };
    })) return;
    fields.append(element('p', '', t('finance.totalHours', { hours: number.format(units / 100) })),
      element('p', '', t('finance.budgetPreview', { amount: yen.format(amount) })));
    if (left) fields.append(element('p', 'hint', t('finance.rowsLeftOut', { count: number.format(left) })));
    showDialog();
  }
  // What can be done about the budget of a language row now: its first budget is confirmed, or
  // its budget is revised (isRevision), with the rates that apply (segments); or why not (hint).
  function budgetPlan(node, rates, assignments, budgets) {
    const assigned = assignments.filter(entry => sameId(entry.titleId, node.titleId))
      .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    const revisions = budgets.filter(revision => sameId(revision.languageRowId, node.id))
      .sort((a, b) => b.revisionNo - a.revisionNo);
    const legacy = node.record.budget != null;
    const isRevision = legacy || revisions.length > 0;
    const { plannedHours, startDate, dueDate } = node.record;
    const start = startDate || today();
    let hint;
    let segments;
    if (!Number.isFinite(plannedHours) || plannedHours <= 0) hint = 'finance.needHours';
    else if (!assigned.length) hint = 'finance.needRate';
    else if (isRevision && (!startDate || !dueDate || startDate > dueDate)) hint = 'finance.needDates';
    else {
      segments = window.FlowDeskBudgetData.schedule(assigned, rates, start, isRevision ? dueDate : start);
      if (!segments.length || segments.some(segment => !Number.isFinite(segment.amountPerHour))) hint = 'finance.needApplicableRate';
      else if (segments.length === 1 && revisions[0]?.segments.length === 1 &&
          revisions[0].segments[0].assignmentId === segments[0].assignmentId &&
          revisions[0].plannedHours === plannedHours) hint = 'finance.unchanged';
    }
    return { revisions, legacy, isRevision, hint, segments };
  }
  const takesBudget = node => node.canEdit && !node.record.archivedAt;
  // together: the other chosen language rows, when this row is one of several that are chosen.
  function renderBudget(section, node, rates, assignments, budgets, together) {
    section.append(element('h3', '', t('finance.history')));
    const plan = budgetPlan(node, rates, assignments, budgets);
    const { revisions, legacy, isRevision, hint, segments } = plan;
    for (const revision of revisions) {
      const detail = element('details');
      detail.append(element('summary', '', t('finance.versionAmount', { version: revision.revisionNo, amount: yen.format(revision.amount) })));
      if (revision.reason) detail.append(element('p', '', revision.reason));
      const lines = element('ul', 'finance-list');
      for (const segment of revision.segments) {
        lines.append(element('li', '', t('finance.segmentSummary', {
          date: segment.effectiveFrom, hours: number.format(segment.plannedHours), rate: rateLabel(segment.amountPerHour)
        })));
      }
      detail.append(lines);
      section.append(detail);
    }
    if (legacy) section.append(element('p', '', t('finance.legacyBudget', { amount: yen.format(node.record.budget) })));
    if (!takesBudget(node)) return;
    if (hint) section.append(element('p', 'hint', t(hint)));
    else section.append(action(t(isRevision ? 'finance.reviseBudget' : 'finance.confirmBudget'), () => {
      // The first budget of a chosen row is confirmed for the other chosen rows that can take
      // theirs now too. A revision has a reason and hours of its own, so it stays one row's.
      const others = isRevision ? [] : together().filter(takesBudget)
        .map(other => ({ node: other, plan: budgetPlan(other, rates, assignments, budgets) }));
      const ready = others.filter(item => !item.plan.isRevision && !item.plan.hint);
      if (ready.length) openBudgets([{ node, plan }, ...ready], others.length - ready.length);
      else openBudget(node, segments, revisions, isRevision);
    }));
  }
  // The budget history of a language row, shown in its detail drawer.
  function render(node, { rates, assignments, budgets, together = () => [] }) {
    const section = element('section', 'overview-detail-section finance-section');
    renderBudget(section, node, rates, assignments, budgets, together);
    return section;
  }
  return { load, render };
};
