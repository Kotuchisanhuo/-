'use strict';

// The daily page keeps no data of its own. Every item is one DailyWorkEntry of Schema v2, and the
// task and language choices are the Version / Task / LanguageRow records the overview shows.
window.createFlowDeskDaily = function createFlowDeskDaily({ t, uiError, describeError, message, element, statusTag, run, isBusy,
  api, readRecords, sortedRecords, fieldLabel, formatMinutes, localDateKey, locale, getMemberId, getMembers, memberName, getTitles, canWrite,
  onSaved, openMail }) {
  const $ = id => document.getElementById(id);
  const key = id => String(id || '').toLowerCase();
  const counted = record => !record.voidedAt && ['draft', 'submitted'].includes(record.status);
  const order = record => `${record.workDate}|${record.updatedAt || ''}`;
  const empty = value => String(value).trim() === '';
  const amount = value => Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : 0;
  // The breakdown of the count (Schema v2 constraint daily-work-current-values): the field of the
  // language row, the field of the daily record, and the short name the overview uses.
  const parts = [['bugS', 'bugSAtWorkDate', 'overview.bugS'], ['bugA', 'bugAAtWorkDate', 'overview.bugA'],
    ['bugB', 'bugBAtWorkDate', 'overview.bugB'], ['bugQ', 'bugQAtWorkDate', 'overview.bugQ'],
    ['bugV', 'bugVAtWorkDate', 'overview.bugV'], ['opinionCount', 'opinionCountAtWorkDate', 'overview.opinions']];
  const partNames = parts.map(([name]) => name);
  // The breakdown a record keeps, by the names of the row's fields; nothing when it keeps none.
  const partsOf = record => parts.every(([, field]) => record[field] != null)
    ? Object.fromEntries(parts.map(([name, field]) => [name, Number(record[field])])) : null;
  const bugTotal = breakdown => breakdown.bugS + breakdown.bugA + breakdown.bugB + breakdown.bugQ + breakdown.bugV;
  const noParts = () => Object.fromEntries(partNames.map(name => [name, '']));
  // What the boxes of a form say: the six numbers, or nothing while a box is empty or not a count.
  const typedParts = c => partNames.every(name => /^\d+$/.test(String(c[name]).trim()))
    ? Object.fromEntries(partNames.map(name => [name, Number(c[name])])) : null;
  const dateInput = $('workDate');
  // Whose records the list shows: one member, or 'all'. Everyone can read; only one's own can be changed.
  const viewer = $('dailyViewer');
  const form = $('dailyForm');
  const items = $('dailyItems');
  const dayLabel = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', weekday: 'short', timeZone: 'UTC' });
  let phase = 'idle'; // idle | loading | failed | ready
  let taskChoices = [];
  let rowsByTask = new Map();
  let rowInfo = new Map();
  let entries = [];
  let composers = [];
  let editing = null;
  let pristine = true;

  function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }
  function blank() {
    return { kind: taskChoices.length ? 'direct' : 'indirect', taskId: '', rowId: '', indirectWorkName: '', hours: '1',
      completedToday: '', blockers: '', tomorrowPlan: '', proposedTotal: '', progress: '', touched: false, moreOpen: false,
      ...noParts(), partsOpen: false, partsTouched: false };
  }
  function resetComposer() {
    editing = null;
    pristine = true;
    composers = [blank()];
  }
  function fillViewer(selected = viewer.value) {
    const actor = getMemberId();
    const others = getMembers().map(item => item.record).filter(record => key(record.id) !== key(actor));
    viewer.replaceChildren(
      ...(actor ? [new Option(t('daily.viewSelf', { name: memberName(actor) }), actor)] : []),
      ...others.map(record => new Option(record.displayName || record.id, record.id)),
      new Option(t('daily.viewAll'), 'all'));
    viewer.value = [...viewer.options].some(item => item.value === selected) ? selected : actor || 'all';
  }
  function signed(value) {
    const rounded = Math.round(value * 10) / 10;
    if (!Number.isFinite(rounded)) return t('common.dash');
    return `${rounded >= 0 ? '+' : ''}${rounded}`;
  }
  // Only a submitted record shares its count and progress with the overview and with the other
  // records of its row; a draft keeps what was typed into it until it is submitted (daily-work-submit).
  const carries = record => record.kind === 'direct' && !record.voidedAt && record.status === 'submitted' &&
    record.proposedTotalAtWorkDate != null && record.progressAtWorkDate != null;
  // The newest record of the same language row before the work date; the hint compares with it.
  function previous(rowId, date) {
    let found = null;
    for (const { record } of entries) {
      if (!carries(record) || key(record.languageRowId) !== key(rowId) || !(record.workDate < date)) continue;
      if (!found || order(record) > order(found)) found = record;
    }
    return found;
  }
  // What the count, its breakdown and the progress start from (Schema v2 constraint
  // daily-work-current-values). On the newest work date it is what the overview shows now: a
  // submitted record keeps its values, so the row may have moved on since the last one. For a day
  // that has later records it is another record of that day, or else the record before that day.
  function baseline(rowId, date) {
    const row = rowInfo.get(key(rowId));
    if (!row || !validDate(date)) return null;
    const others = entries.map(item => item.record).filter(record => carries(record) &&
      key(record.languageRowId) === key(rowId) && !(editing && key(editing.record.id) === key(record.id)));
    const later = others.some(record => record.workDate > date);
    if (!later) return { proposed: row.proposed, progress: row.progress, breakdown: row.breakdown, later };
    const source = others.find(record => record.workDate === date) || previous(rowId, date);
    if (source) return { proposed: source.proposedTotalAtWorkDate, progress: source.progressAtWorkDate, breakdown: partsOf(source), later };
    return { proposed: null, progress: null, breakdown: null, later };
  }
  function prefill(c) {
    const base = c.kind === 'direct' && c.rowId ? baseline(c.rowId, dateInput.value) : null;
    c.proposedTotal = base?.proposed == null ? '' : String(base.proposed);
    c.progress = base?.progress == null ? '' : String(base.progress);
    for (const name of partNames) c[name] = base?.breakdown ? String(base.breakdown[name]) : '';
    c.touched = false;
    c.partsTouched = false;
  }
  // Boxes nobody typed in follow the row, the date and the overview.
  function refill() {
    if (editing) return;
    for (const c of composers) if (!c.touched) prefill(c);
  }
  function entryLabel({ record, titleId }) {
    if (record.kind === 'indirect') return record.indirectWorkName || t('daily.indirectWork');
    const row = rowInfo.get(key(record.languageRowId));
    if (row) return row.label;
    const title = getTitles().find(item => key(item.record.id) === key(titleId));
    return t('daily.unknownRow', { title: title?.record.name || t('common.dash') });
  }

  function labelled(text, node, className = '') {
    const label = element('label', className);
    label.append(element('span', '', text), node);
    return label;
  }
  function control(tag, name, value, attributes = {}) {
    const node = element(tag);
    node.dataset.dailyField = name;
    for (const [attribute, setting] of Object.entries(attributes)) node.setAttribute(attribute, setting);
    node.value = value;
    return node;
  }
  function picker(name, choices, selected, placeholder, disabled = false) {
    const node = element('select');
    node.dataset.dailyField = name;
    node.required = true;
    node.disabled = disabled;
    node.append(new Option(placeholder, ''), ...choices.map(item => new Option(item.label, item.id)));
    node.value = choices.find(item => key(item.id) === key(selected))?.id || '';
    return node;
  }
  // A task or row that is archived by now is still listed for the record that already uses it.
  function taskOptions(c) {
    let list = taskChoices;
    const current = rowInfo.get(key(c.rowId));
    if (current && key(current.taskId) === key(c.taskId) && !list.some(item => key(item.id) === key(c.taskId))) {
      list = [...list, { id: current.taskId, titleId: current.titleId, label: current.taskLabel }];
    }
    return list;
  }
  function rowOptions(c) {
    let list = rowsByTask.get(key(c.taskId)) || [];
    const current = rowInfo.get(key(c.rowId));
    if (current && key(current.taskId) === key(c.taskId) && !list.some(item => key(item.id) === key(current.id))) {
      list = [...list, current];
    }
    return list.map(item => ({ id: item.id, label: item.name }));
  }
  // What the fields cannot show by themselves: the change since the last record, and whether
  // the overview follows these values.
  function hint(c, date) {
    if (!c.rowId) return '';
    const prior = validDate(date) ? previous(c.rowId, date) : null;
    const notes = [];
    if (prior && !empty(c.proposedTotal) && !empty(c.progress)) {
      const now = typedParts(c);
      const before = partsOf(prior);
      notes.push(t(now && before ? 'daily.hintDeltaBug' : 'daily.hintDelta', { date: prior.workDate,
        proposed: signed(Number(c.proposedTotal) - prior.proposedTotalAtWorkDate),
        bug: now && before ? signed(bugTotal(now) - bugTotal(before)) : '',
        progress: signed(Number(c.progress) - prior.progressAtWorkDate) }));
    }
    notes.push(t(baseline(c.rowId, date)?.later ? 'daily.hintBackfill' : 'daily.hintSync'));
    return notes.join('');
  }
  function renderItem(c, index) {
    const date = dateInput.value;
    const direct = c.kind === 'direct';
    const section = element('section', 'daily-item');
    section.dataset.dailyItem = index;
    const head = element('div', 'daily-item-head');
    const title = element('div', 'daily-item-title');
    title.append(element('strong', '', t('daily.item', { index: index + 1 })));
    if (!editing && composers.length > 1) {
      const remove = element('button', 'text-button', t('daily.removeItem'));
      remove.type = 'button';
      remove.dataset.dailyRemove = index;
      remove.setAttribute('aria-label', t('daily.removeItemLabel', { index: index + 1 }));
      title.append(remove);
    }
    const kinds = element('div', 'choice-group');
    kinds.setAttribute('role', 'radiogroup');
    kinds.setAttribute('aria-label', fieldLabel('DailyWorkEntry', 'kind'));
    for (const [value, labelKey] of [['direct', 'daily.directWork'], ['indirect', 'daily.indirectWork']]) {
      const choice = element('label', 'choice');
      const radio = element('input');
      radio.type = 'radio';
      radio.name = `dailyKind${index}`;
      radio.value = value;
      radio.dataset.dailyField = 'kind';
      radio.checked = c.kind === value;
      radio.disabled = value === 'direct' && !direct && !taskChoices.length;
      choice.append(radio, element('span', '', t(labelKey)));
      kinds.append(choice);
    }
    head.append(title, kinds);
    section.append(head);

    const hours = labelled(t('daily.hours'), control('input', 'hours', c.hours,
      { type: 'number', min: '0', max: '24', step: '0.5', inputmode: 'decimal', required: '' }));
    if (direct) {
      const path = element('div', 'daily-path');
      path.append(
        labelled(t('daily.taskPath'), picker('taskId', taskOptions(c), c.taskId, t('daily.chooseTask'))),
        labelled(t('label.language'), picker('rowId', rowOptions(c), c.rowId,
          t(c.taskId ? 'daily.chooseRow' : 'daily.chooseTaskFirst'), !c.taskId)));
      const metrics = element('div', 'daily-metrics');
      const proposed = control('input', 'proposedTotal', c.proposedTotal, {
        type: 'number', min: '0', step: '1', inputmode: 'numeric', required: '' });
      // Once the breakdown was typed, the count is its sum.
      proposed.readOnly = c.partsTouched;
      metrics.append(
        labelled(fieldLabel('DailyWorkEntry', 'proposedTotalAtWorkDate'), proposed),
        labelled(fieldLabel('DailyWorkEntry', 'progressAtWorkDate'), control('input', 'progress', c.progress, {
          type: 'number', min: '0', max: '100', step: '0.1', inputmode: 'decimal', required: '' })),
        hours);
      const delta = element('p', 'hint', hint(c, date));
      delta.dataset.dailyHint = '';
      // The breakdown is there for those who want it: closed, the record keeps what the row has.
      const breakdown = element('details', 'daily-more');
      breakdown.open = c.partsOpen;
      breakdown.addEventListener('toggle', () => { c.partsOpen = breakdown.open; });
      const boxes = element('div', 'daily-parts-fields');
      for (const [name, , labelKey] of parts) {
        boxes.append(labelled(t(labelKey), control('input', name, c[name], { type: 'number', min: '0', step: '1', inputmode: 'numeric' })));
      }
      breakdown.append(element('summary', '', t('daily.parts')), boxes);
      section.append(path, metrics, delta, breakdown);
    } else {
      const indirect = element('div', 'daily-indirect');
      indirect.append(
        labelled(t('format.optional', { label: fieldLabel('DailyWorkEntry', 'indirectWorkName') }),
          control('input', 'indirectWorkName', c.indirectWorkName,
            { type: 'text', maxlength: '200', placeholder: t('daily.indirectPlaceholder') })),
        hours);
      section.append(indirect);
    }
    section.append(labelled(fieldLabel('DailyWorkEntry', 'completedToday'), control('textarea', 'completedToday', c.completedToday,
      { rows: '2', maxlength: '2000', placeholder: t('daily.completedPlaceholder') })));
    const more = element('details', 'daily-more');
    more.open = c.moreOpen;
    more.addEventListener('toggle', () => { c.moreOpen = more.open; });
    const fields = element('div', 'daily-more-fields');
    for (const name of ['blockers', 'tomorrowPlan']) {
      fields.append(labelled(fieldLabel('DailyWorkEntry', name), control('textarea', name, c[name],
        { rows: '2', maxlength: '2000', placeholder: t('daily.optionalPlaceholder') })));
    }
    more.append(element('summary', '', t('daily.more')), fields);
    section.append(more);
    return section;
  }
  function renderForm() {
    const many = composers.length > 1;
    $('daily-entry-heading').textContent = t(editing ? 'daily.editWork' : 'daily.addWork');
    $('dailyCancelEdit').hidden = !editing;
    $('dailyAddItem').hidden = Boolean(editing);
    $('dailySaveDraft').textContent = t(many ? 'daily.saveAllDrafts' : 'daily.saveDraft');
    $('dailySubmit').textContent = t(many ? 'daily.submitAll' : 'daily.submit');
    $('dailyEntryHint').textContent = editing ? t('daily.editHint')
      : phase === 'ready' && !taskChoices.length ? t('daily.noDirectTargets') : '';
    items.replaceChildren(...composers.map(renderItem));
  }
  function metricText(entry) {
    const { record } = entry;
    if (record.kind !== 'direct') return [];
    const prior = previous(record.languageRowId, record.workDate);
    const texts = [];
    for (const [value, before, labelKey, deltaKey] of [
      [record.proposedTotalAtWorkDate, prior?.proposedTotalAtWorkDate, 'daily.rowProposed', 'daily.delta'],
      [record.progressAtWorkDate, prior?.progressAtWorkDate, 'daily.rowProgress', 'daily.deltaPoints']
    ]) {
      if (value == null) continue;
      const note = before == null ? '' : t(deltaKey, { delta: signed(Number(value) - Number(before)) });
      texts.push(t(labelKey, { value }) + note);
    }
    return texts;
  }
  // The breakdown a record keeps, each count with its change since the record before: the total
  // of BUG first, then the six counts (a change is written only where there is one).
  function partsText(entry) {
    const { record } = entry;
    const now = record.kind === 'direct' ? partsOf(record) : null;
    if (!now) return [];
    const prior = previous(record.languageRowId, record.workDate);
    const before = prior ? partsOf(prior) : null;
    const texts = [t('daily.rowBugTotal', { value: bugTotal(now) }) +
      (before ? t('daily.delta', { delta: signed(bugTotal(now) - bugTotal(before)) }) : '')];
    for (const [name, , labelKey] of parts) {
      const change = before ? now[name] - before[name] : 0;
      texts.push(t('daily.rowPart', { label: t(labelKey), value: now[name] }) + (change ? t('daily.delta', { delta: signed(change) }) : ''));
    }
    return texts;
  }
  function renderEntry(entry, actor) {
    const { record } = entry;
    const row = element('article', 'daily-record');
    const head = element('div', 'daily-record-head');
    const label = entryLabel(entry);
    head.append(element('span', record.kind === 'direct' ? 'tag tag-accent' : 'tag',
      t(record.kind === 'direct' ? 'daily.directWork' : 'daily.indirectWork')), element('strong', '', label));
    // Schema v2 constraint daily-work-owner: a record is changed only by the member whose work it is.
    // A member who only views changes none, their own from before included (constraint member-role).
    const editable = canWrite() && key(record.memberMemberId) === actor &&
      (record.kind === 'indirect' || rowInfo.get(key(record.languageRowId))?.canEdit === true);
    if (editable) {
      const actions = element('div', 'actions');
      const edit = element('button', 'text-button', t('common.edit'));
      edit.type = 'button';
      edit.addEventListener('click', () => startEdit(entry));
      const cancel = element('button', 'text-button daily-void', t('daily.void'));
      cancel.type = 'button';
      cancel.addEventListener('click', () => voidEntry(entry, label));
      actions.append(edit, cancel);
      head.append(actions);
    }
    row.append(head);
    if (record.completedToday) row.append(element('p', 'record-memo', record.completedToday));
    for (const name of ['blockers', 'tomorrowPlan']) {
      if (record[name]) row.append(element('p', 'hint daily-record-note', t('format.labelValue', { label: fieldLabel('DailyWorkEntry', name), value: record[name] })));
    }
    const meta = element('div', 'record-meta');
    meta.append(element('strong', '', formatMinutes(Number(record.minutes))),
      ...metricText(entry).map(text => element('span', '', text)), statusTag(record.status));
    row.append(meta);
    const breakdown = partsText(entry);
    if (breakdown.length) {
      const line = element('div', 'record-meta');
      line.append(...breakdown.map(text => element('span', '', text)));
      row.append(line);
    }
    if (editing && key(editing.record.id) === key(record.id)) row.classList.add('is-editing');
    return row;
  }
  function renderDay() {
    const actor = key(getMemberId());
    const date = dateInput.value;
    const dateOk = validDate(date);
    const who = viewer.value;
    const everyone = who === 'all';
    const owner = entry => key(entry.record.memberMemberId);
    const minutesOf = list => list.reduce((sum, { record }) => sum + Number(record.minutes), 0);
    let mine = [];
    let notice = '';
    if (!actor) notice = t('common.chooseMember');
    else if (!dateOk) notice = t('daily.chooseDate');
    else if (phase === 'failed') notice = t('daily.loadFailed');
    else if (phase !== 'ready') notice = t('daily.loading');
    else {
      // Direct work is stored with its title, so it is read by those who can view the title;
      // indirect work is stored in the shared area (Schema v2 storage rule).
      mine = entries.filter(({ record, titleId }) => record.workDate === date && counted(record) &&
        (everyone || key(record.memberMemberId) === key(who)) &&
        Number.isSafeInteger(Number(record.minutes)) && Number(record.minutes) >= 0 &&
        (record.kind === 'direct' ? Boolean(titleId) : record.kind === 'indirect' && !titleId));
      // The selected member comes first, then the others in the order of the member list.
      const rank = new Map([actor, ...getMembers().map(item => key(item.record.id))].reverse().map((id, index) => [id, -index]));
      mine.sort((a, b) => (rank.get(owner(a)) ?? 1) - (rank.get(owner(b)) ?? 1) || owner(a).localeCompare(owner(b)) ||
        String(b.record.createdAt || '').localeCompare(String(a.record.createdAt || '')) ||
        a.record.id.localeCompare(b.record.id));
      if (!mine.length) notice = t('daily.noRecords');
    }
    const total = minutesOf(mine);
    const direct = mine.filter(({ record }) => record.kind === 'direct').length;
    $('dailySummaryLabel').textContent = [dateOk ? dayLabel.format(new Date(`${date}T00:00:00Z`)) : '',
      !actor ? '' : everyone ? t('daily.viewAll') : memberName(who)]
      .filter(Boolean).join(t('format.separator')) || t('common.dash');
    $('dailyGrandTotal').textContent = phase !== 'ready' || !actor || !dateOk ? t('common.dash')
      : total ? formatMinutes(total) : t('time.hours', { hours: 0 });
    $('dailyDirectCount').textContent = t('daily.directCount', { count: direct });
    $('dailyIndirectCount').textContent = t('daily.indirectCount', { count: mine.length - direct });
    $('dailyCount').textContent = t('daily.totalCount', { count: mine.length });
    $('dailyListCount').textContent = t('common.count', { count: mine.length });
    $('dailyNotice').textContent = notice;
    $('dailyNotice').hidden = !notice;
    $('dailyMail').disabled = phase !== 'ready' || !actor || !dateOk;
    const nodes = [];
    let shownOwner = null;
    for (const entry of mine) {
      if (everyone && owner(entry) !== shownOwner) {
        shownOwner = owner(entry);
        const head = element('h4', 'daily-member-head');
        head.append(element('span', '', memberName(shownOwner)),
          element('span', '', formatMinutes(minutesOf(mine.filter(item => owner(item) === shownOwner)))));
        nodes.push(head);
      }
      nodes.push(renderEntry(entry, actor));
    }
    $('dailyRows').replaceChildren(...nodes);
  }
  // The values of one day for the text of a mail (daily-mail-data.js, Schema v2 constraint
  // daily-mail-template): the submitted records of a member, in the order they were made, each
  // with its change since the record before. Hours are written as a number.
  const mailDate = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', timeZone: 'UTC' });
  const hoursText = minutes => String(Math.round(Number(minutes) / 60 * 100) / 100);
  // In a text for everyone the hours stand one under the other, so a whole number keeps one decimal (3.0).
  const hoursAligned = minutes => {
    const hours = Math.round(Number(minutes) / 60 * 100) / 100;
    return Number.isInteger(hours) ? hours.toFixed(1) : String(hours);
  };
  const mailShown = ({ record, titleId }) => counted(record) && (record.kind === 'direct' ? Boolean(titleId) : record.kind === 'indirect' && !titleId);
  const mailWords = window.FlowDeskDailyMail;
  // What a value moved by since the one before, in brackets; nothing without one of the two.
  const change = (value, old, deltaKey) => value == null || old == null ? '' : t(deltaKey, { delta: signed(Number(value) - Number(old)) });
  // What every piece of work says in a text: its hours and what was written for it.
  const mailWork = (record, hours) => ({ hours: hours(record.minutes), completed: record.completedToday || '',
    blockers: record.blockers || '', plan: record.tomorrowPlan || '' });
  // A piece of direct work in a text: where it was done, and what the row stood at, with the
  // change since the record before.
  function directLine(entry, hours) {
    const { record } = entry;
    const row = rowInfo.get(key(record.languageRowId));
    const prior = previous(record.languageRowId, record.workDate);
    const now = partsOf(record);
    const before = prior ? partsOf(prior) : null;
    return { ...mailWork(record, hours), target: entryLabel(entry), title: row?.titleName || '', version: row?.versionName || '',
      task: row?.taskName || '', language: row?.name || '',
      progress: record.progressAtWorkDate ?? '', progressChange: change(record.progressAtWorkDate, prior?.progressAtWorkDate, 'daily.deltaPoints'),
      proposed: record.proposedTotalAtWorkDate ?? '', proposedChange: change(record.proposedTotalAtWorkDate, prior?.proposedTotalAtWorkDate, 'daily.delta'),
      bugTotal: now ? bugTotal(now) : '', bugTotalChange: now && before ? t('daily.delta', { delta: signed(bugTotal(now) - bugTotal(before)) }) : '',
      parts: partsText(entry).slice(1).join(t('dailyMail.partsSeparator')),
      ...Object.fromEntries(partNames.map(name => [name, now ? now[name] : ''])) };
  }
  const byMade = (a, b) => String(a.record.createdAt || '').localeCompare(String(b.record.createdAt || ''));
  const minutesOf = list => list.reduce((sum, { record }) => sum + Number(record.minutes), 0);
  // The members in the order a text names them: the member who makes the mail first, then by
  // name (the order the members come from the server in is not one to rely on from day to
  // day), then anyone else who is given (a member that is not in the list), by ID.
  function mailMembers(others = []) {
    const members = new Map(getMembers().map(item => item.record)
      .sort((a, b) => String(a.displayName || '').localeCompare(String(b.displayName || ''), locale) || key(a.id).localeCompare(key(b.id)))
      .map(record => [key(record.id), record]));
    return { members, ids: [...new Set([key(getMemberId()), ...members.keys(), ...[...others].sort()])].filter(Boolean) };
  }
  // The values of one member and one day: values for the text, how many drafts were left out,
  // and the minutes of the submitted records (for the totals of everyone).
  function memberDay(who, date, hours) {
    const own = entries.filter(entry => entry.record.workDate === date && mailShown(entry) && key(entry.record.memberMemberId) === key(who)).sort(byMade);
    const sent = own.filter(({ record }) => record.status === 'submitted');
    const direct = sent.filter(({ record }) => record.kind === 'direct');
    const indirect = sent.filter(({ record }) => record.kind === 'indirect');
    const values = {
      date: mailDate.format(new Date(`${date}T00:00:00Z`)), name: memberName(who),
      totalHours: hours(minutesOf(sent)), directHours: hours(minutesOf(direct)), indirectHours: hours(minutesOf(indirect)),
      directCount: String(direct.length), indirectCount: String(indirect.length),
      direct: direct.map(entry => directLine(entry, hours)),
      indirect: indirect.map(({ record }) => ({ ...mailWork(record, hours), work: record.indirectWorkName || t('daily.indirectWork') }))
    };
    return { values, drafts: own.length - sent.length, sent: sent.length,
      minutes: { total: minutesOf(sent), direct: minutesOf(direct), indirect: minutesOf(indirect) } };
  }
  const mailContext = (...parts) => parts.filter(Boolean).join(t('format.separator'));
  function mailDay() {
    const { values, drafts } = memberDay(viewer.value === 'all' ? getMemberId() : viewer.value, dateInput.value, hoursText);
    return { values, context: mailContext(values.date, values.name, drafts ? t('dailyMail.drafts', { count: drafts }) : '') };
  }
  // What the language rows stood at on a day, for the status of the titles in a text for
  // everyone: only the rows that moved that day - a submitted daily record of that day, or a
  // day record of the row for that day that holds the progress or the count (changed in the
  // overview, or in a file of the other tool) - by task, in the order of the overview. A row
  // nobody touched that day is left out, whatever its status, and so is one of which only the
  // volume or a check count changed. The progress and the count are those of the day records of the row
  // (constraint language-row-day): the newest up to that day, and the newest before that day.
  // A row that has no such record yet stands at what the row holds now. The part to check is the
  // volume times the attainment line (the whole volume while no line is set); the progress
  // target is the one the overview shows, from the hours submitted up to that day.
  const oneDecimal = value => String(Math.round(Number(value) * 10) / 10);
  async function taskStatus(date) {
    const byRow = new Map();
    for (const { record } of await readRecords('LanguageRowDay', '')) {
      const id = key(record.languageRowId);
      if (!byRow.has(id)) byRow.set(id, []);
      byRow.get(id).push(record);
    }
    for (const list of byRow.values()) list.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const worked = new Map();
    const touched = new Set();
    for (const { record } of entries) {
      if (record.kind !== 'direct' || record.voidedAt || record.status !== 'submitted' || !(record.workDate <= date)) continue;
      const id = key(record.languageRowId);
      worked.set(id, (worked.get(id) || 0) + Number(record.minutes));
      if (record.workDate === date) touched.add(id);
    }
    const dash = t('common.dash');
    const tasks = new Map();
    for (const row of rowInfo.values()) {
      const id = key(row.id);
      const days = byRow.get(id) || [];
      if (!row.open || (!touched.has(id) && !days.some(record => record.date === date &&
        (record.progressPercent != null || record.proposedTotal != null)))) continue;
      const before = field => days.findLast(record => record[field] != null && record.date < date)?.[field];
      const stood = (field, current) => days.findLast(record => record[field] != null && record.date <= date)?.[field] ??
        (days.some(record => record[field] != null) ? null : current);
      const written = value => value == null ? '' : oneDecimal(value);
      const progress = written(stood('progressPercent', row.progress));
      const proposed = written(stood('proposedTotal', row.proposed));
      const progressBefore = written(before('progressPercent'));
      const proposedBefore = written(before('proposedTotal'));
      const volume = row.volume == null || !Number.isFinite(Number(row.volume)) ? null : Number(row.volume);
      const line = row.attainmentLine == null || !Number.isFinite(Number(row.attainmentLine)) ? 100 : Number(row.attainmentLine);
      const minutes = Math.max(0, (worked.get(id) || 0) + (Number.isSafeInteger(row.adjustment) ? row.adjustment : 0));
      const target = volume > 0 && Number(row.plannedHours) > 0 ? Math.min(100, minutes / 60 / Number(row.plannedHours) * 100) : null;
      if (!tasks.has(key(row.taskId))) tasks.set(key(row.taskId), { title: row.titleName, version: row.versionName, task: row.taskName, perRow: [] });
      tasks.get(key(row.taskId)).perRow.push({ language: row.name,
        volume: volume == null ? dash : String(volume), checkVolume: volume == null ? dash : String(Math.round(volume * line / 100)),
        attainmentLine: oneDecimal(line),
        progress: progress || dash, progressBefore, progressTrend: mailWords.trend(progressBefore, progress, t('dailyMail.percent')) || dash,
        progressChange: change(progress || null, progressBefore || null, 'daily.deltaPoints'),
        proposed: proposed || dash, proposedBefore, proposedTrend: mailWords.trend(proposedBefore, proposed) || dash,
        proposedChange: change(proposed || null, proposedBefore || null, 'daily.delta'),
        progressTarget: target == null ? dash : oneDecimal(target) });
    }
    return [...tasks.values()];
  }
  // The values of everyone for one day (a text for everyone, constraint daily-mail-template).
  // The members are those who record work (in use, and not only viewing) and anyone else who
  // has a record of that day, the member who makes the mail first and then by name (the order
  // the members come from the server in is not one to rely on from day to day). A member
  // without a submitted record of that day is there too, with no hours.
  // Outside the lines of a member the name is that of the member who makes the mail.
  async function mailTeam() {
    const date = dateInput.value;
    const actor = key(getMemberId());
    const recorded = entries.filter(entry => entry.record.workDate === date && mailShown(entry)).map(entry => key(entry.record.memberMemberId));
    const { members, ids: everyone } = mailMembers(recorded);
    const records = id => members.has(id) && members.get(id).active !== false && members.get(id).role !== 'viewer';
    const ids = everyone.filter(id => records(id) || recorded.includes(id));
    const days = ids.map(id => memberDay(id, date, hoursAligned));
    for (const day of days) day.values.reportState = day.sent ? '' : t('dailyMail.notSubmitted');
    const sum = name => days.reduce((total, day) => total + day.minutes[name], 0);
    const count = name => String(days.reduce((total, day) => total + day.values[name].length, 0));
    const values = { date: mailDate.format(new Date(`${date}T00:00:00Z`)), name: memberName(actor),
      totalHours: hoursAligned(sum('total')), directHours: hoursAligned(sum('direct')), indirectHours: hoursAligned(sum('indirect')),
      directCount: count('direct'), indirectCount: count('indirect'), memberCount: String(days.length),
      perMember: days.map(day => day.values), perTask: await taskStatus(date) };
    const drafts = days.reduce((total, day) => total + day.drafts, 0);
    const missing = days.filter(day => !day.sent).length;
    return { values, context: mailContext(values.date, t('dailyMail.everyone', { count: days.length }),
      missing ? t('dailyMail.missing', { count: missing }) : '', drafts ? t('dailyMail.drafts', { count: drafts }) : '') };
  }
  // The hours worked on each title in a day, one text for each title (constraint
  // daily-mail-template): who worked on the title and for how long, from the submitted records
  // of direct work. The titles come in the order of the overview, the members as in the text for
  // everyone. A member without time on a title is not one of its workers (a record of no time
  // says what was done, not that time was spent), and a title nobody spent time on has no text.
  function mailTitles() {
    const date = dateInput.value;
    const actor = key(getMemberId());
    const day = entries.filter(entry => entry.record.workDate === date && entry.record.kind === 'direct' && Boolean(entry.titleId) && counted(entry.record));
    const sent = day.filter(({ record }) => record.status === 'submitted');
    const { ids } = mailMembers(sent.map(owner => key(owner.record.memberMemberId)));
    const dateText = mailDate.format(new Date(`${date}T00:00:00Z`));
    const list = [];
    for (const { record: title } of sortedRecords(getTitles())) {
      const own = sent.filter(entry => key(entry.titleId) === key(title.id));
      const workers = ids.map(id => {
        const work = own.filter(entry => key(entry.record.memberMemberId) === id).sort(byMade);
        return { id, work, minutes: minutesOf(work) };
      }).filter(worker => worker.minutes > 0);
      if (!workers.length) continue;
      list.push({ label: title.name, values: { date: dateText, name: memberName(actor), title: title.name,
        memberCount: String(workers.length), totalHours: hoursAligned(workers.reduce((total, worker) => total + worker.minutes, 0)),
        perWorker: workers.map(worker => ({ name: memberName(worker.id), hours: hoursAligned(worker.minutes),
          direct: worker.work.map(entry => directLine(entry, hoursAligned)) })) } });
    }
    const drafts = day.length - sent.length;
    return { list, context: mailContext(dateText, t('dailyMail.titleCount', { count: list.length }),
      drafts ? t('dailyMail.drafts', { count: drafts }) : '') };
  }
  function render() {
    // A member who only views records nothing: the form is put away and the list is all there is.
    $('dailyComposer').hidden = Boolean(getMemberId()) && !canWrite();
    $('dailyFields').disabled = phase !== 'ready' || !canWrite() || !validDate(dateInput.value);
    renderForm();
    renderDay();
  }
  function focusField(index, field) {
    const selector = field === 'kind' ? '[data-daily-field="kind"]:checked' : `[data-daily-field="${field}"]`;
    items.children[index]?.querySelector(selector)?.focus();
  }
  function readItem(section) {
    const c = composers[Number(section.dataset.dailyItem)];
    if (!c) return null;
    for (const node of section.querySelectorAll('[data-daily-field]')) {
      if (node.type !== 'radio') c[node.dataset.dailyField] = node.value;
      else if (node.checked) c.kind = node.value;
    }
    return c;
  }
  function readForm() {
    for (const section of items.children) readItem(section);
  }

  function group(list, parentKey) {
    const groups = new Map();
    for (const entry of sortedRecords(list)) {
      const parent = key(entry.record[parentKey]);
      if (!groups.has(parent)) groups.set(parent, []);
      groups.get(parent).push(entry.record);
    }
    return groups;
  }
  async function load() {
    const actor = getMemberId();
    fillViewer();
    if (!actor) { phase = 'idle'; entries = []; render(); return; }
    phase = 'loading';
    renderDay();
    let versions, tasks, rows, languages, work;
    try {
      // The page shows one person's whole day, so it reads every visible title, whichever one the overview shows.
      [versions, tasks, rows, languages, work] = await Promise.all([
        readRecords('Version', ''), readRecords('Task', ''),
        readRecords('LanguageRow', ''), readRecords('LanguageOption', ''), readRecords('DailyWorkEntry', '')
      ]);
    } catch (error) {
      phase = 'failed';
      render();
      throw error;
    }
    if (actor !== getMemberId()) return;
    const languageNames = new Map(languages.map(({ record }) => [key(record.id), record.label]));
    const versionsByTitle = group(versions, 'titleId');
    const tasksByVersion = group(tasks, 'versionId');
    const rowsOfTask = group(rows, 'taskId');
    const separator = t('format.pathSeparator');
    taskChoices = [];
    rowsByTask = new Map();
    rowInfo = new Map();
    for (const { record: title } of sortedRecords(getTitles())) {
      // Work can be recorded on every title that is shown to the member (Schema v2 constraint title-visibility).
      const canEdit = true;
      for (const version of versionsByTitle.get(key(title.id)) || []) {
        for (const task of tasksByVersion.get(key(version.id)) || []) {
          const open = !title.archivedAt && !version.archivedAt && !task.archivedAt;
          const taskLabel = [title.name, version.name, task.name].join(separator);
          const offered = [];
          for (const row of rowsOfTask.get(key(task.id)) || []) {
            const name = languageNames.get(key(row.languageOptionId)) || t('common.unset');
            // The same numbers the overview shows: the typed total, or else the sum of the breakdown.
            const info = { id: row.id, taskId: task.id, titleId: title.id, canEdit, name, taskLabel,
              titleName: title.name, versionName: version.name, taskName: task.name,
              label: [taskLabel, name].join(separator),
              proposed: row.currentProposedTotal != null ? amount(row.currentProposedTotal)
                : partNames.reduce((sum, name) => sum + amount(row[name]), 0),
              // The breakdown goes with the total while no total was typed, or the typed one is its sum.
              breakdown: row.currentProposedTotal == null || row.manualBreakdownKnown === true
                ? Object.fromEntries(partNames.map(name => [name, amount(row[name])])) : null,
              progress: Math.min(100, amount(row.currentProgressPercent)),
              // For the status of the titles in a text for everyone (taskStatus).
              open: open && !row.archivedAt, status: row.status, volume: row.volume, attainmentLine: row.attainmentLine,
              plannedHours: row.plannedHours, adjustment: row.actualMinutesAdjustment };
            rowInfo.set(key(row.id), info);
            if (open && !row.archivedAt) offered.push(info);
          }
          if (canEdit && offered.length) {
            taskChoices.push({ id: task.id, titleId: title.id, label: taskLabel });
            rowsByTask.set(key(task.id), offered);
          }
        }
      }
    }
    entries = work;
    phase = 'ready';
    if (editing) {
      // A record that changed in the meantime is not edited from the old copy.
      const fresh = entries.find(item => key(item.record.id) === key(editing.record.id));
      if (!fresh || fresh.headEventId !== editing.headEventId || fresh.record.voidedAt) resetComposer();
    } else if (pristine) resetComposer();
    else {
      for (const c of composers) {
        if (c.kind !== 'direct') continue;
        if (!taskChoices.some(item => key(item.id) === key(c.taskId))) c.taskId = '';
        if (!(rowsByTask.get(key(c.taskId)) || []).some(row => key(row.id) === key(c.rowId))) c.rowId = '';
      }
    }
    refill();
    render();
  }
  async function reloadQuietly() {
    try { await load(); } catch (error) { console.warn(error); }
  }

  function prepare(c, index, status, date, actor) {
    const fail = (messageKey, values) => composers.length > 1
      ? uiError('daily.itemError', { index: index + 1, reason: t(messageKey, values) }) : uiError(messageKey, values);
    // Hours are entered in half-hour steps and stored as minutes; 0 is entered too, for a record
    // of a day without time on it (Schema v2: daily-work-minutes-step).
    const minutes = Math.round(Number(c.hours) * 60);
    if (empty(c.hours) || !Number.isFinite(minutes) || Math.abs(Number(c.hours) * 60 - minutes) > 1e-6 ||
        minutes < 0 || minutes > 1440 || minutes % 30 !== 0) throw fail('daily.invalidMinutes');
    // Optional text fields are nullable in Schema v2, so an empty box is saved as null.
    const data = { workDate: date, kind: c.kind, memberMemberId: editing ? editing.record.memberMemberId : actor, minutes,
      completedToday: c.completedToday.trim(), blockers: c.blockers.trim() || null, tomorrowPlan: c.tomorrowPlan.trim() || null, status };
    const body = { entity: 'DailyWorkEntry', memberId: actor, data };
    if (c.kind === 'direct') {
      const row = rowInfo.get(key(c.rowId));
      if (!row || key(row.taskId) !== key(c.taskId) || !row.canEdit) throw fail('daily.chooseTarget');
      const proposedText = c.proposedTotal.trim();
      const progressText = c.progress.trim();
      if (!proposedText || !progressText) throw fail('daily.metricsRequired');
      const proposed = Number(proposedText);
      const progress = Number(progressText);
      if (!/^\d+$/.test(proposedText) || !Number.isSafeInteger(proposed)) throw fail('daily.invalidProposed');
      if (!Number.isFinite(progress) || progress < 0 || progress > 100) throw fail('daily.invalidProgress');
      // "Carried over" means the number is the one the box started from.
      const base = baseline(row.id, date);
      Object.assign(data, { languageRowId: row.id, proposedTotalAtWorkDate: proposed,
        proposedWasInherited: !c.partsTouched && base?.proposed != null && Number(base.proposed) === proposed,
        progressAtWorkDate: progress, progressWasInherited: base?.progress != null && Number(base.progress) === progress });
      // The breakdown is sent only when it was typed here; otherwise the record keeps what the
      // row has (or, when the count was typed without it, none).
      if (c.partsTouched) {
        const breakdown = typedParts({ ...c, ...Object.fromEntries(partNames.map(name => [name, String(c[name]).trim() || '0'])) });
        if (!breakdown) throw fail('daily.invalidParts');
        for (const [name, field] of parts) data[field] = breakdown[name];
        data.proposedTotalAtWorkDate = partNames.reduce((sum, name) => sum + breakdown[name], 0);
      }
      body.titleId = row.titleId;
    } else {
      data.indirectWorkName = c.indirectWorkName.trim() || null;
    }
    if (status === 'submitted' && !data.completedToday) throw fail('daily.completedRequired');
    if (!editing) return { body };
    // Indirect work is stored in the shared area and direct work in its title's folder, and a record
    // cannot move between them. Changing the kind or the title therefore saves a new record and
    // cancels the old one.
    const moved = c.kind !== editing.record.kind || (c.kind === 'direct' && key(body.titleId) !== key(editing.titleId));
    if (moved) return { body, replaces: editing };
    data.id = editing.record.id;
    body.baseEventId = editing.headEventId;
    return { body };
  }
  async function save(status) {
    readForm();
    const actor = getMemberId();
    const date = dateInput.value;
    if (!actor) throw uiError('common.chooseMember');
    if (!validDate(date)) throw uiError('daily.chooseDate');
    const wasEditing = Boolean(editing);
    const prepared = composers.map((c, index) => prepare(c, index, status, date, actor));
    let saved = 0;
    let leftover = false;
    try {
      for (const { body, replaces } of prepared) {
        await api('/api/records', { method: 'POST', body });
        saved++;
        if (!replaces) continue;
        // The new record is safe first; if the old one cannot be cancelled it stays in the list to cancel by hand.
        try {
          await api('/api/records', { method: 'POST', body: { entity: 'DailyWorkEntry', memberId: actor,
            titleId: replaces.titleId || '', baseEventId: replaces.headEventId,
            data: { id: replaces.record.id, voidedAt: new Date().toISOString(), voidedByMemberId: actor } } });
        } catch (error) {
          console.warn(error);
          leftover = true;
        }
      }
    } catch (error) {
      // What was saved leaves the form; the rest stays so that it can be corrected and saved again.
      composers.splice(0, saved);
      if (saved) onSaved();
      await reloadQuietly();
      if (wasEditing && error.status === 409) throw uiError('daily.editConflict');
      if (saved) throw uiError('daily.partialSaved', { count: saved, error: describeError(error) });
      throw error;
    }
    resetComposer();
    onSaved();
    // What was just saved is one's own, so the list goes back to a view that includes it.
    if (viewer.value !== 'all') viewer.value = actor;
    try { await load(); }
    catch (error) {
      message(t('daily.savedRefreshFailed', { error: describeError(error) }), true);
      return;
    }
    if (leftover) message(t('daily.moveLeftover'), true);
    else message(t(status === 'submitted' ? 'daily.submittedCount' : 'daily.savedCount', { count: saved }));
  }
  function startEdit(entry) {
    if (isBusy()) return;
    const { record } = entry;
    const row = rowInfo.get(key(record.languageRowId));
    editing = entry;
    pristine = false;
    const c = { kind: record.kind, taskId: row?.taskId || '', rowId: row?.id || '',
      indirectWorkName: record.indirectWorkName || '', hours: String(Number(record.minutes) / 60),
      completedToday: record.completedToday || '', blockers: record.blockers || '', tomorrowPlan: record.tomorrowPlan || '',
      proposedTotal: String(record.proposedTotalAtWorkDate ?? ''), progress: String(record.progressAtWorkDate ?? ''),
      touched: true, moreOpen: Boolean(record.blockers || record.tomorrowPlan),
      ...Object.fromEntries(parts.map(([name, field]) => [name, partsOf(record) ? String(record[field]) : ''])),
      partsOpen: false, partsTouched: false };
    // A record saved before these two numbers existed starts from what the overview shows.
    if (record.kind === 'direct' && (record.proposedTotalAtWorkDate == null || record.progressAtWorkDate == null)) prefill(c);
    composers = [c];
    render();
    form.scrollIntoView({ block: 'nearest' });
    focusField(0, 'hours');
  }
  // A record is cancelled, not deleted (Schema v2 constraint daily-work-void).
  function voidEntry(entry, label) {
    if (isBusy() || !window.confirm(t('daily.confirmVoid', { name: label }))) return;
    run(async () => {
      const actor = getMemberId();
      try {
        await api('/api/records', { method: 'POST', body: { entity: 'DailyWorkEntry', memberId: actor,
          titleId: entry.titleId || '', baseEventId: entry.headEventId,
          data: { id: entry.record.id, voidedAt: new Date().toISOString(), voidedByMemberId: actor } } });
      } catch (error) {
        await reloadQuietly();
        throw error.status === 409 ? uiError('daily.editConflict') : error;
      }
      if (editing && key(editing.record.id) === key(entry.record.id)) resetComposer();
      onSaved();
      await load();
      message(t('daily.voided'));
    });
  }
  function shift(days) {
    if (!validDate(dateInput.value)) return;
    const date = new Date(`${dateInput.value}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    const next = date.toISOString().slice(0, 10);
    if (validDate(next)) showDate(next);
  }
  function showDate(value) {
    dateInput.value = value;
    if (editing) resetComposer();
    refill();
    render();
  }

  form.addEventListener('input', event => {
    const section = event.target.closest('[data-daily-item]');
    if (!section) return;
    pristine = false;
    const c = readItem(section);
    const field = event.target.dataset.dailyField;
    if (!c || !['proposedTotal', 'progress', ...partNames].includes(field)) return;
    c.touched = true;
    const box = name => section.querySelector(`[data-daily-field="${name}"]`);
    if (partNames.includes(field)) {
      // A breakdown that is typed decides the count: an empty box counts as 0.
      c.partsTouched = true;
      c.proposedTotal = String(partNames.reduce((sum, name) => sum + amount(c[name]), 0));
      box('proposedTotal').value = c.proposedTotal;
      box('proposedTotal').readOnly = true;
    } else if (field === 'proposedTotal') {
      // A count typed by itself has no breakdown that goes with it.
      for (const name of partNames) { c[name] = ''; box(name).value = ''; }
    }
    const note = section.querySelector('[data-daily-hint]');
    if (note) note.textContent = hint(c, dateInput.value);
  });
  form.addEventListener('change', event => {
    const field = event.target.dataset.dailyField;
    const section = event.target.closest('[data-daily-item]');
    if (!section || !['kind', 'taskId', 'rowId'].includes(field)) return;
    readForm();
    const index = Number(section.dataset.dailyItem);
    const c = composers[index];
    if (field === 'kind') { c.taskId = ''; c.rowId = ''; }
    if (field === 'taskId') {
      const offered = rowOptions({ ...c, rowId: '' });
      c.rowId = offered.length === 1 ? offered[0].id : '';
    }
    // The boxes start from the value the chosen language row has for this day.
    prefill(c);
    renderForm();
    focusField(index, field);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const status = event.submitter?.value === 'submitted' ? 'submitted' : 'draft';
    run(() => save(status));
  });
  items.addEventListener('click', event => {
    const remove = event.target.closest('[data-daily-remove]');
    if (!remove) return;
    readForm();
    composers.splice(Number(remove.dataset.dailyRemove), 1);
    renderForm();
    $('dailyAddItem').focus();
  });
  $('dailyAddItem').addEventListener('click', () => {
    readForm();
    pristine = false;
    composers.push(blank());
    renderForm();
    items.lastElementChild?.scrollIntoView({ block: 'nearest' });
    focusField(composers.length - 1, 'kind');
  });
  $('dailyCancelEdit').addEventListener('click', () => { resetComposer(); render(); });
  viewer.addEventListener('change', renderDay);
  dateInput.addEventListener('change', () => showDate(dateInput.value));
  $('dailyPrevious').addEventListener('click', () => shift(-1));
  $('dailyNext').addEventListener('click', () => shift(1));
  $('dailyToday').addEventListener('click', () => showDate(localDateKey(new Date())));
  $('dailyReload').addEventListener('click', () => run(load));
  // One button for the three kinds of text: the window works out the one the chosen template
  // is for, and asks for the values of that kind only (those of everyone read the day records).
  $('dailyMail').addEventListener('click', () => run(() => openMail({
    one: async () => mailDay(),
    all: () => mailTeam(),
    title: async () => { const { list, context } = mailTitles(); return { values: list, context }; }
  })));

  dateInput.value = localDateKey(new Date());
  resetComposer();
  fillViewer();
  render();
  return {
    load,
    reset() {
      phase = 'idle';
      // A member who only views has no records of their own, so the list starts with everyone's.
      fillViewer(getMemberId() && !canWrite() ? 'all' : getMemberId());
      entries = [];
      taskChoices = [];
      rowsByTask = new Map();
      rowInfo = new Map();
      resetComposer();
      render();
    }
  };
};
