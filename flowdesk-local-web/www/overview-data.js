'use strict';

window.FlowDeskOverviewData = (() => {
  const textCheckCounts = ['checkOk', 'checkReview', 'checkPending', 'checkExcluded'];
  const bugReasonCounts = [
    'bugMistranslation', 'bugTypo', 'bugInconsistency', 'bugSpecQuestion', 'bugCreationStandard'
  ];
  const hpSubmit = ['hpSubmitS', 'hpSubmitA', 'hpSubmitB', 'hpSubmitV', 'hpSubmitQ', 'hpSubmitOpinion'];
  const hpFix = ['hpFixS', 'hpFixA', 'hpFixB', 'hpFixV', 'hpFixQ', 'hpFixOpinion'];
  const hpReasons = ['hpMistranslation', 'hpTypo', 'hpInconsistency', 'hpSpecQuestion', 'hpCreationStandard'];
  const bugKeys = ['bugS', 'bugA', 'bugB', 'bugQ', 'bugV'];
  // The figures of a row carry the names Schema v2 gives them (fields of LanguageRow and derivedFields).
  const sumKeys = ['volume', 'proposed', 'bug', ...bugKeys, 'opinionCount', 'plannedHours',
    'actualMinutes', ...textCheckCounts, ...bugReasonCounts, ...hpSubmit, ...hpFix, ...hpReasons];

  function columns(t, schema) {
    const fields = new Map(schema.entities.LanguageRow.fields.map(field => [field.key, field]));
    const languagePlanning = { metric: true, optional: true, kinds: ['LanguageRow'] };
    const column = (key, label, width, group, settings = {}) => ({ key, label: t(label), width, group, ...settings });
    const metric = (key, label, width, group, editor, field = key) =>
      column(key, label, width, group, { metric: true, editor, field });
    const issue = (key, label, width, editor, field = key) =>
      ({ ...metric(key, label, width, 'feedback', editor, field), issue: true, optional: key === 'bugV' });
    function extras(keys, width, group, editor, metric = false) {
      return keys.filter(key => fields.has(key)).map(key => ({
        key, label: fields.get(key).label, width, group, editor, metric, field: key, optional: true
      }));
    }
    return [
      column('name', 'hierarchy.columns', 320, 'fixed'),
      metric('volume', 'overview.volume', 80, 'feedback', 'count'),
      issue('proposed', 'overview.issueTotal', 80, 'count', 'currentProposedTotal'),
      issue('bug', 'overview.bugTotal', 80),
      issue('bugS', 'overview.bugS', 64, 'count'),
      issue('bugA', 'overview.bugA', 64, 'count'),
      issue('bugB', 'overview.bugB', 64, 'count'),
      issue('bugQ', 'overview.bugQ', 64, 'count'),
      issue('bugV', 'overview.bugV', 80, 'count'),
      issue('opinionCount', 'overview.opinions', 80, 'count'),
      { ...metric('progressPercent', 'overview.progress', 88, 'work', 'percent', 'currentProgressPercent'), kinds: ['Task', 'LanguageRow'] },
      // Shown as progressCompletedCount / progressTotalCount.
      column('progressCompletedCount', 'overview.completedCountLabel', 88, 'work', { metric: true, kinds: ['Title', 'Version'] }),
      metric('plannedHours', 'label.plannedHours', 124, 'work', 'number'),
      // Typed as the total in hours; what is saved is its difference from the daily records.
      metric('actualMinutes', 'overview.actualHours', 124, 'work', 'actualHours', 'actualMinutesAdjustment'),
      metric('budget', 'overview.budget', 144, 'work'),
      metric('revisedBudget', 'overview.revisedBudget', 112, 'work'),
      metric('actualCost', 'overview.actualCost', 98, 'work'),
      column('status', 'label.status', 105, 'schedule'),
      column('ownerMemberId', 'label.owner', 112, 'schedule', { field: 'ownerMemberId', kinds: ['Task', 'LanguageRow'] }),
      column('contactName', 'overview.leader', 112, 'schedule', { field: 'contactName', editor: 'text', kinds: ['Version'] }),
      column('startDate', 'label.startDate', 125, 'schedule', { field: 'startDate', editor: 'date' }),
      column('dueDate', 'label.dueDate', 125, 'schedule', { field: 'dueDate', editor: 'date' }),
      ...extras(['recordDate', 'updatedAt', 'actualEndDate', 'actualStartDate'], 126, 'dates', 'date'),
      { ...metric('dailyWork', 'overview.dailyWork', 104, 'dates'), optional: true },
      column('progressTarget', 'overview.progressTarget', 132, 'planning', languagePlanning),
      ...extras(['attainmentLine', 'cautionThreshold'], 132, 'planning', 'percent', true)
        .map(item => ({ ...item, ...languagePlanning })),
      column('completionCheck', 'overview.completionCheck', 104, 'planning', languagePlanning),
      column('progressHealth', 'overview.progressHealth', 104, 'planning', languagePlanning),
      ...extras(textCheckCounts, 112, 'checks', 'count', true),
      ...extras(bugReasonCounts, 112, 'bugReasons', 'count', true),
      ...extras(hpSubmit, 104, 'hpSubmit', 'count', true),
      { ...metric('hpSubmitTotal', 'overview.hpSubmitTotal', 104, 'hpSubmit'), optional: true },
      ...extras(hpFix, 104, 'hpFix', 'count', true),
      { ...metric('hpFixTotal', 'overview.hpFixTotal', 104, 'hpFix'), optional: true },
      { ...metric('hpFixRate', 'overview.hpFixRate', 124, 'hpFix'), optional: true },
      ...extras(hpReasons, 112, 'hpReasons', 'count', true),
      column('topic', 'overview.topic', 260, 'notes', { optional: true })
    ];
  }

  function amount(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }
  function percent(value) {
    return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
  }
  // What was submitted to HP and what was fixed there, the six counts together (an opinion counts
  // like a BUG), and the share that was fixed, in percent (Schema v2 constraint hp-fix-rate). A
  // row above is worked out from its sums, not from the rates below it. Nothing was submitted:
  // there is no rate.
  function hpTotals(metrics) {
    metrics.hpSubmitTotal = hpSubmit.reduce((sum, key) => sum + metrics[key], 0);
    metrics.hpFixTotal = hpFix.reduce((sum, key) => sum + metrics[key], 0);
    metrics.hpFixRate = metrics.hpSubmitTotal > 0 ? metrics.hpFixTotal / metrics.hpSubmitTotal * 100 : null;
  }
  function index(items, key) {
    const groups = new Map();
    for (const item of items) {
      const id = String(item[key] || '').toLowerCase();
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(item);
    }
    return groups;
  }
  // The dates of a task are those of the language rows under it (Schema v2 constraint
  // task-dates): it starts with the first of them and ends with the last. They are worked out
  // here whenever they are shown, and kept nowhere. An archived language row does not count.
  // The planned dates a task was given itself are used while none of its language rows has a
  // planned date. The day the work was finished is there once every language row has one:
  // until then the task is not finished.
  const plannedDates = ['startDate', 'dueDate'];
  const taskDates = { startDate: 'first', dueDate: 'last', actualStartDate: 'first', actualEndDate: 'whole', recordDate: 'last' };
  const rowsInUse = node => node.kind === 'Task' ? node.children.filter(child => !child.record.archivedAt) : [];
  // Whether the planned dates of a task come from its language rows; they are not typed then.
  const datesFromRows = node => rowsInUse(node).some(({ record }) => plannedDates.some(key => record[key]));
  function dateOf(node, key) {
    const rule = node.kind === 'Task' && taskDates[key];
    if (!rule || (plannedDates.includes(key) && !datesFromRows(node))) return node.record[key] || null;
    const rows = rowsInUse(node);
    const dates = rows.map(({ record }) => record[key]).filter(Boolean).sort();
    if (!dates.length || (rule === 'whole' && dates.length < rows.length)) return null;
    return rule === 'first' ? dates[0] : dates[dates.length - 1];
  }
  // work: the daily records that count as hours (submitted, not cancelled). recorded: every daily
  // record that was not cancelled, drafts included; a row that has one cannot be deleted.
  function prepare(roots, work, rates, assignments, budgets = [], today = '', recorded = work) {
    const workByRow = index(work, 'languageRowId');
    const recordedByRow = index(recorded, 'languageRowId');
    const budgetsByRow = index(budgets, 'languageRowId');
    const ratesById = new Map(rates.map(rate => [rate.id.toLowerCase(), rate.amountPerHour]));
    const assignmentsByTitle = index(assignments, 'titleId');
    for (const entries of assignmentsByTitle.values()) {
      entries.sort((a, b) => String(b.effectiveFrom).localeCompare(String(a.effectiveFrom)));
    }
    for (const entries of budgetsByRow.values()) entries.sort((a, b) => b.revisionNo - a.revisionNo);
    function update(node, path = []) {
      const record = node.record;
      node.path = [...path, node.name];
      for (const child of node.children) update(child, node.path);
      if (node.kind === 'LanguageRow') {
        const entries = workByRow.get(node.id) || [];
        // A row with daily work under it cannot be deleted (Schema v2 constraint hierarchy-delete).
        node.dailyWorkCount = (recordedByRow.get(node.id) || []).length;
        const metrics = Object.fromEntries(sumKeys.map(key => [key, amount(record[key])]));
        const revisions = budgetsByRow.get(node.id.toLowerCase()) || [];
        // A version with a confirmed budget under it stays in its title (Schema v2 constraint hierarchy-move).
        node.confirmedBudgetCount = revisions.length;
        const titleRates = assignmentsByTitle.get(node.titleId.toLowerCase()) || [];
        const rateAt = date => {
          const assignment = titleRates.find(item => item.effectiveFrom <= date);
          return ratesById.get(String(assignment?.rateVersionId || '').toLowerCase());
        };
        const originalBudget = record.budget != null ? amount(record.budget) :
          (revisions.find(item => item.revisionNo === 1)?.amount ?? null);
        let estimate = null;
        if (originalBudget == null && Number.isFinite(record.plannedHours) && record.plannedHours > 0) {
          const start = record.startDate || today;
          const date = new Date(start + 'T00:00:00Z');
          if (Number.isFinite(date.getTime()) && start >= '0001-01-01' && date.toISOString().slice(0, 10) === start) {
            const rate = rateAt(start);
            if (Number.isFinite(rate) && rate >= 0) estimate = record.plannedHours * rate;
          }
        }
        metrics.budgetRowCount = 1;
        metrics.budget = originalBudget ?? estimate;
        metrics.budgetIsEstimate = estimate != null;
        metrics.revisedBudget = revisions[0]?.revisionNo > 1 ? revisions[0].amount : null;
        metrics.bug = bugKeys.reduce((sum, key) => sum + metrics[key], 0);
        hpTotals(metrics);
        const breakdown = metrics.bug + metrics.opinionCount;
        metrics.proposed = record.currentProposedTotal == null ? breakdown : amount(record.currentProposedTotal);
        metrics.breakdownKnown = record.currentProposedTotal == null ||
          (record.manualBreakdownKnown === true && breakdown === metrics.proposed);
        const currentProgress = percent(record.currentProgressPercent);
        metrics.progressPercent = Math.min(100, amount(record.currentProgressPercent));
        metrics.attainmentLine = percent(record.attainmentLine);
        metrics.cautionThreshold = percent(record.cautionThreshold);
        // The hours of a row are those of its submitted daily records, plus what was corrected by
        // hand on the row (Schema v2 constraint actual-hours-adjustment). recordedMinutes is the
        // part from the daily records alone.
        const adjustment = Number.isSafeInteger(record.actualMinutesAdjustment) ? record.actualMinutesAdjustment : 0;
        metrics.recordedMinutes = entries.reduce((sum, item) => sum + item.minutes, 0);
        metrics.actualMinutes = Math.max(0, metrics.recordedMinutes + adjustment);
        metrics.remainingHours = metrics.plannedHours - metrics.actualMinutes / 60;
        metrics.progressTarget = metrics.volume > 0 && metrics.plannedHours > 0
          ? Math.min(100, metrics.actualMinutes / 60 / metrics.plannedHours * 100)
          : null;
        if (metrics.attainmentLine == null || currentProgress == null) metrics.completionCheck = 'unassessed';
        else metrics.completionCheck = currentProgress >= metrics.attainmentLine ? 'reached' : 'pending';
        if (metrics.progressTarget == null || currentProgress == null || metrics.cautionThreshold == null) {
          metrics.progressHealth = 'unassessed';
        } else {
          const allowed = currentProgress + metrics.cautionThreshold;
          metrics.progressHealth = metrics.progressTarget > allowed + 1e-9 ? 'caution' : 'safe';
        }
        metrics.dailyWork = record.recordDate
          ? entries.reduce((sum, item) => sum + (item.workDate === record.recordDate ? item.minutes : 0), 0) / 60 : null;
        const costs = entries.map(item => {
          const rate = rateAt(item.workDate);
          return rate == null ? null : item.minutes * amount(rate) / 60;
        });
        // The corrected part belongs to no day: it costs what an hour of the title costs today.
        if (adjustment) {
          const rate = rateAt(today);
          costs.push(rate == null ? null : adjustment * amount(rate) / 60);
        }
        metrics.actualCost = costs.includes(null) ? null : Math.max(0, costs.reduce((sum, cost) => sum + cost, 0));
        node.metrics = metrics;
        return;
      }
      const children = node.children.map(child => child.metrics);
      node.dailyWorkCount = node.children.reduce((sum, child) => sum + child.dailyWorkCount, 0);
      node.confirmedBudgetCount = node.children.reduce((sum, child) => sum + child.confirmedBudgetCount, 0);
      const metrics = Object.fromEntries(sumKeys.map(key => [key, children.reduce((sum, item) => sum + item[key], 0)]));
      metrics.remainingHours = metrics.plannedHours - metrics.actualMinutes / 60;
      hpTotals(metrics);
      const budgetChildren = children.filter(item => item.budgetRowCount > 0);
      const budgetAmounts = budgetChildren.filter(item => item.budget != null);
      metrics.budgetRowCount = budgetChildren.reduce((sum, item) => sum + item.budgetRowCount, 0);
      metrics.budgetIsPartial = budgetAmounts.length < budgetChildren.length || budgetAmounts.some(item => item.budgetIsPartial);
      metrics.budgetIsEstimate = budgetAmounts.some(item => item.budgetIsEstimate);
      metrics.budget = budgetAmounts.length ? budgetAmounts.reduce((sum, item) => sum + item.budget, 0) : null;
      metrics.revisedBudget = !metrics.budgetIsPartial && !metrics.budgetIsEstimate && budgetChildren.some(item => item.revisedBudget != null)
        ? budgetChildren.reduce((sum, item) => sum + (item.revisedBudget ?? item.budget), 0) : null;
      metrics.breakdownKnown = children.every(item => item.breakdownKnown);
      metrics.actualCost = children.some(item => item.actualCost == null) ? null :
        children.reduce((sum, item) => sum + item.actualCost, 0);
      metrics.progressPercent = node.kind === 'Task' && children.length
        ? children.reduce((sum, item) => sum + item.progressPercent, 0) / children.length
        : null;
      if (node.kind === 'Title' || node.kind === 'Version') {
        metrics.progressCompletedCount = node.children.filter(child => child.record.status === 'done').length;
        metrics.progressTotalCount = children.length;
      }
      node.metrics = metrics;
    }
    return () => { for (const root of roots) update(root); };
  }

  // What a custom column holds (Schema v2 constraint custom-date-column) and the field of the value
  // record it is kept in. A column saved before there were kinds holds dates.
  const customFields = { date: 'date', text: 'text', number: 'number', choice: 'optionId' };
  const customType = column => Object.hasOwn(customFields, column.valueType) ? column.valueType : 'date';
  const customWidths = { date: 132, text: 180, number: 104, choice: 132 };
  const customOption = (column, id) => (column.options || []).find(option => option.id === id) || null;
  // The custom columns as columns of the list. definitions: CustomDateColumn records that were not deleted.
  function customColumns(definitions) {
    return definitions.map(column => ({ key: 'custom:' + column.id.toLowerCase(), label: column.name, width: customWidths[customType(column)],
      group: 'custom', custom: column }));
  }
  // The value a record holds for its column, or null. A choice that was taken out of the column is none.
  function customHeld(column, record) {
    const type = customType(column);
    const value = record[customFields[type]];
    if (type === 'number') return Number.isFinite(value) ? value : null;
    if (type === 'choice') return customOption(column, value) ? value : null;
    return value || null;
  }
  // The values rows hold in those columns (constraint custom-date-value): row ID -> column ID ->
  // { id, headEventId, value }. A value of a column that is gone is left out.
  function customValues(definitions, values) {
    const known = new Map(definitions.map(column => [column.id.toLowerCase(), column]));
    const byRow = new Map();
    for (const record of values) {
      const id = String(record.columnId).toLowerCase();
      const row = String(record.rowId).toLowerCase();
      if (!known.has(id)) continue;
      if (!byRow.has(row)) byRow.set(row, new Map());
      byRow.get(row).set(id, { id: record.id, headEventId: record.headEventId, value: customHeld(known.get(id), record) });
    }
    return byRow;
  }
  // Whether the rows above the language rows show a sum in this column, and are not typed into.
  const customSums = column => customType(column) === 'number' && column.sumRows === true;
  // The value of a row in a column, or null: its own one, or the sum of the language rows under it.
  // The last digits that adding fractions brings in are rounded away.
  function customValue(node, column) {
    if (!customSums(column) || node.kind === 'LanguageRow') return node.customValues?.get(column.id.toLowerCase())?.value ?? null;
    const held = node.children.map(child => customValue(child, column)).filter(value => value != null);
    return held.length ? Math.round(held.reduce((sum, value) => sum + value, 0) * 1e6) / 1e6 : null;
  }
  // Whether a row takes a value of its own in this column: a version, a task or a language row of a
  // title the column is for (a column without a title is for every title).
  function customTakes(node, column) {
    if (!['Version', 'Task', 'LanguageRow'].includes(node.kind) || (customSums(column) && node.kind !== 'LanguageRow')) return false;
    return !column.titleId || String(column.titleId).toLowerCase() === String(node.titleId).toLowerCase();
  }
  // The lanes of the board (Schema v2 constraint overview-board): the language rows by their
  // status, in the order of the list. A row without a status, or with one that has no lane,
  // stands in the first lane.
  // statusOf: the status a row is shown under; the board gives one for a card that was moved
  // and whose save is still on its way.
  function lanes(nodes, states, statusOf = node => node.record.status) {
    const rows = nodes.filter(node => node.kind === 'LanguageRow');
    const laneOf = node => states.includes(statusOf(node)) ? statusOf(node) : states[0];
    return states.map(status => ({ status, rows: rows.filter(node => laneOf(node) === status) }));
  }
  // What a card of the card view draws for a language row (Schema v2 constraint overview-cards),
  // from the figures of the list. main: the volume split into BUG, opinions and what is left;
  // grades: the BUG count by grade, in the order of bugKeys. While the breakdown of the proposed
  // total is not known, main shows the proposed total as one part and the grades stay empty.
  function cardChart(metrics) {
    const known = metrics.breakdownKnown !== false;
    const volume = amount(metrics.volume), proposed = amount(metrics.proposed);
    const bug = known ? amount(metrics.bug) : 0, opinion = known ? amount(metrics.opinionCount) : 0;
    const remaining = Math.max(volume - proposed, 0);
    const first = known ? bug : Math.min(proposed, volume || proposed);
    const grades = bugKeys.map(key => known ? amount(metrics[key]) : 0);
    return { known, volume, proposed, bug, opinion, remaining,
      rate: volume > 0 ? proposed / volume : null,
      excess: volume > 0 ? Math.max(proposed - volume, 0) : 0,
      main: first + opinion + remaining ? [first, opinion, remaining] : [0, 0, 1],
      grades, gradeShares: grades.map(value => bug ? value / bug : 0),
      // What was submitted to HP, what was fixed of it, and the share that was fixed (constraint hp-fix-rate).
      hpSubmitted: amount(metrics.hpSubmitTotal), hpFixed: amount(metrics.hpFixTotal),
      fixRate: metrics.hpFixRate == null ? null : metrics.hpFixRate / 100 };
  }
  return { columns, prepare, bugKeys, plannedDates, datesFromRows, dateOf, lanes, cardChart,
    customFields, customType, customOption, customColumns, customValues, customSums, customValue, customTakes };
})();
