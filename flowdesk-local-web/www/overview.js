'use strict';

window.createFlowDeskOverview = function createFlowDeskOverview({
  t, locale, element, icon, memberName, statuses, kindLabel, openForm, save, saveMany, archive, copy, remove, move, describeError, uiError,
  message, formatMinutes, localDateKey, renderFinance, saveCustomValue, saveCustomColumn, reloadOverview, openCreate, canWrite, canManage, canSeeMoney,
  updatesOf, describeUpdate, updateMoment, workFolders, currentMember
}) {
  const $ = id => document.getElementById(id);
  const data = window.FlowDeskOverviewData;
  const host = $('hierarchy');
  const table = $('hierarchyTable');
  const head = $('overviewHead');
  const empty = $('overviewEmpty');
  const notice = $('hierarchyNotice');
  const search = $('hierarchySearch');
  const picker = $('overviewColumns');
  // Where the card view puts its choice of pies or bars: in the top bar.
  const cardControls = $('overviewCardControls');
  const columnSearch = $('overviewColumnSearch');
  const rowMenu = $('overviewRowActions');
  const detailDrawer = $('overviewDetail');
  const mergeDialog = $('mergeDialog');
  const mergeForm = $('mergeForm');
  const breakdownDialog = $('breakdownDialog');
  const breakdownForm = $('breakdownForm');
  const deleteDialog = $('deleteDialog');
  const tabs = Array.from(document.querySelectorAll('[data-overview-tab]'));
  // Column keys saved by earlier versions, before the columns took the names of Schema v2.
  const renamedColumns = { progress: 'progressPercent', completedCount: 'progressCompletedCount', bugTotal: 'bug',
    owner: 'ownerMemberId', leader: 'contactName' };
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  // A number someone typed into a column of their own is shown with the digits it was given.
  const typedNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 });
  const dash = t('common.dash');
  const separator = t('format.pathSeparator');
  const collapsed = new Set();
  // An archived row starts folded; the ones that were opened are kept here.
  const unfolded = new Set();
  const nodesById = new Map();
  const isFolded = node => node.record.archivedAt ? !unfolded.has(node.id) : collapsed.has(node.id);
  function setFolded(node, folded) {
    if (node.record.archivedAt) unfolded[folded ? 'delete' : 'add'](node.id);
    else collapsed[folded ? 'add' : 'delete'](node.id);
  }
  // What a row can be dropped into: a task goes under a version, a language row under a task.
  const parentKinds = { Version: 'Title', Task: 'Version', LanguageRow: 'Task' };
  const titleColors = new Set(['orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink']);
  // Only versions and language rows have a detail drawer.
  const detailKinds = ['Version', 'LanguageRow'];
  // The parts of the proposed total: the BUG grades and the opinions.
  const breakdownKeys = [...data.bugKeys, 'opinionCount'];
  const datePairs = [['startDate', 'dueDate'], ['actualStartDate', 'actualEndDate']];
  // Replaced in configure() by the status values declared in Schema v2.
  let taskStates = ['todo', 'progress', 'done'];
  let columns = [], selected = new Set(), defaults = [], fieldsets = [];
  // The columns people add themselves, for one title or for every title (Schema v2 constraints
  // custom-date-column and custom-date-value), follow the fixed columns of the list. They are
  // shown unless this browser has hidden them.
  // The colours a person can pick, for a title and for a column of dates alike.
  const customColors = ['purple', 'orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink'];
  const customColumnDialog = $('customColumnDialog');
  let baseColumns = [], customColumns = [], hiddenCustom = new Set(), customFieldset = null, customDraft = null;
  const sameId = (first, second) => String(first).toLowerCase() === String(second).toLowerCase();
  // The columns a row has something to show in: those it takes a value in, and the sums.
  const customOf = node => customColumns.filter(column => data.customTakes(node, column) ||
    (data.customSums(column) && data.customValue(node, column) != null));
  // A column for every title is the administrators' to change; one of a title, its editors'.
  const canChangeColumn = column => canWrite() && (Boolean(column.titleId) || canManage());
  function customText(node, column) {
    const value = data.customValue(node, column);
    if (value == null) return dash;
    const type = data.customType(column);
    if (type === 'date') return dateText(value);
    if (type === 'number') return typedNumber.format(value);
    return type === 'choice' ? data.customOption(column, value).label : value;
  }
  const isShown = column => column.key === 'name' || (column.custom ? !hiddenCustom.has(column.key) : selected.has(column.key));
  let roots = [], rows = [], members = [], languages = [], work = [], rates = [], assignments = [], budgets = [];
  let recalculate = () => {};
  let schemaEntities;
  let openDetail = null, detailOutputs = [];
  let detailInputs = null;
  let view = 'list';
  // The list and the time chart are drawn in the same table.
  const inTable = () => view === 'list' || view === 'gantt';
  let ready = false;
  let rowAnchor = null;
  let saving = false;
  let drag = null;
  let deleteTarget = null;

  function actionButton(iconName, label, handler, className = 'icon-button') {
    const button = element('button', className);
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.append(icon(iconName));
    button.addEventListener('click', handler);
    return button;
  }
  function heading(column) {
    return column.issue ? t('overview.issueColumn', { group: t('overview.issues'), column: column.label }) : column.label;
  }
  function appliesTo(column, kind) {
    return !column.kinds || column.kinds.includes(kind);
  }
  const columnOf = key => columns.find(column => column.key === key);
  const editable = node => node.canEdit && !!node.headEventId;
  const hasManualTotal = node => node.kind === 'LanguageRow' && node.record.currentProposedTotal != null;
  // A date that is only shown is written the way the date fields beside it are.
  const dateText = date => date ? date.replaceAll('-', '/') : dash;
  function displayValue(node, column) {
    if (column.custom) return customText(node, column.custom);
    if (!appliesTo(column, node.kind)) return dash;
    if (!column.metric) {
      const { record } = node;
      if (column.key === 'status') return Object.hasOwn(statuses, record.status) ? statuses[record.status] : dash;
      if (column.key === 'ownerMemberId') return memberName(record.ownerMemberId);
      if (column.key === 'languageOptionId') return node.name;
      if (column.key === 'updatedAt') return dateText(record.updatedAt?.slice(0, 10));
      if (column.editor === 'date') return dateText(data.dateOf(node, column.field));
      return record[column.field || column.key] || dash;
    }
    if (column.issue && column.key !== 'proposed' && !node.metrics.breakdownKnown) return dash;
    if (column.key === 'progressCompletedCount') {
      const { progressCompletedCount: done, progressTotalCount: total } = node.metrics;
      return done == null ? dash : t('overview.completedCount', { done, total });
    }
    const value = node.metrics[column.key];
    if (value == null) return dash;
    if (column.key === 'completionCheck' || column.key === 'progressHealth') return t('overview.judgment.' + value);
    if (column.key === 'budget') {
      const { budgetIsEstimate, budgetIsPartial } = node.metrics;
      const amount = number.format(value);
      if (budgetIsPartial) return t(budgetIsEstimate ? 'overview.budgetPartialEstimate' : 'overview.budgetPartial', { amount });
      if (budgetIsEstimate) return t('overview.budgetEstimate', { amount });
      return amount;
    }
    return number.format(column.key === 'actualMinutes' ? value / 60 : value);
  }
  // In the list, the status of a row that cannot be edited is the same tag as on every other page.
  // A row that can be edited has a select there instead, which the style sheet colours by its value.
  function paintStatus(output, node, column) {
    if (column.key !== 'status' || output.tagName !== 'SPAN') return;
    const known = appliesTo(column, node.kind) && Object.hasOwn(statuses, node.record.status);
    output.className = known ? 'tag tag-status' : '';
    if (known) output.dataset.status = node.record.status;
    else delete output.dataset.status;
  }
  // A field of the record that the list has no column for.
  function recordField(kind, key, editor) {
    const field = schemaEntities[kind].fields.find(item => item.key === key);
    return { key, field: key, label: field.label, editor };
  }
  function languageChoices(node) {
    return languages.filter(item => item.active || item.id === node.record.languageOptionId).map(item => [item.id, item.label]);
  }
  // The sections of the detail drawer: [title key, lines, options]. A line is a column of the list
  // or a field of the record, so the drawer and the list show and save the same values.
  function detailSections(node, editing) {
    const pick = (...keys) => keys.map(columnOf).filter(Boolean);
    // Where the work files of the row are kept (constraint work-folders). It is not a field of
    // the record, so it is shown while reading and is not part of the form.
    const folder = editing ? [] : [{ key: 'workFolder', label: t('workFolder.label'), editor: 'workFolder' }];
    if (node.kind === 'Version') {
      const own = (key, editor) => recordField('Version', key, editor);
      return [
        editing && ['overview.detailIdentity', [own('name', 'text'), columnOf('status'), own('description', 'topic')]],
        ['overview.versionSchedule', [...pick('startDate', 'dueDate'),
          ...['noTouchDate', 'master1Date', 'master2Date', 'bugCloseDate'].map(key => own(key, 'date'))]],
        ['overview.versionContact', [...pick('contactName'), own('deliveryUrl', 'link'), ...folder, own('versionNote', 'topic')]],
        ['overview.topic', [own('topic', 'topic')]],
        ['overview.rollup', pick('volume', 'proposed', 'bug', 'opinionCount', 'progressCompletedCount', 'plannedHours',
          'actualMinutes', 'budget', 'revisedBudget', 'actualCost'), { collapsed: true, readOnly: true }]
      ].filter(Boolean);
    }
    const language = { key: 'languageOptionId', field: 'languageOptionId', label: t('label.language') };
    return [
      ['overview.detailSchedule', [...(editing ? [language, columnOf('status')] : []), ...pick('ownerMemberId', 'startDate', 'dueDate'),
        recordField('LanguageRow', 'deliveryUrl', 'link'), ...folder]],
      ['overview.detailWork', pick('volume', 'proposed', 'progressPercent', 'plannedHours', 'actualMinutes', 'budget',
        'revisedBudget', 'actualCost')],
      ['overview.detailIssues', pick('bug', ...breakdownKeys), { breakdown: true }],
      ['overview.group.planning', columns.filter(column => column.group === 'planning')]
    ];
  }
  function toolButton(symbol, label, handler, className = 'secondary') {
    const button = element('button', className);
    button.type = 'button';
    button.append(icon(symbol), element('span', '', label));
    button.addEventListener('click', handler);
    return button;
  }
  // Updates by other members that this member has not seen yet (Schema v2 constraint
  // activity-feed): a dot stands in the cell that was changed, before its value. An update that
  // has no cell of its own on screen (a new row, archiving, a column that is not shown, a change
  // of the name) puts the dot before the name.
  function paintUpdates({ node, cells }) {
    const nameCell = cells.get('name');
    const found = new Map();
    for (const item of updatesOf(node.record.id)) {
      const column = item.kind === 'changed' ? columns.find(entry => (entry.field || entry.key) === item.field) : null;
      const own = column && column.key !== 'name' ? cells.get(column.key) : null;
      const cell = own && !own.hidden ? own : nameCell;
      found.set(cell, [...(found.get(cell) || []), item]);
    }
    for (const cell of cells.values()) {
      const items = found.get(cell) || [];
      let dot = cell.querySelector('.overview-update-dot');
      cell.classList.toggle('has-update', !!items.length);
      if (!items.length) { dot?.remove(); continue; }
      if (!dot) {
        dot = element('span', 'overview-update-dot');
        dot.setAttribute('role', 'img');
        if (cell === nameCell) cell.querySelector('.overview-name-field').before(dot);
        else cell.prepend(dot);
      }
      // One update says what it was; several say how many.
      const label = items.length === 1
        ? describeUpdate(items[0]) + '\n' + t('activity.by', { name: memberName(items[0].actorMemberId), time: updateMoment(items[0]) })
        : t('activity.bellUnread', { count: items.length });
      dot.title = label;
      dot.setAttribute('aria-label', label);
    }
  }
  // Which updates the open detail shows, to tell when it has to be drawn again.
  let detailUpdates = '';
  const updateKey = node => updatesOf(node.record.id).map(item => item.id).join(' ');
  // Called when the list of updates was read again or marked as seen.
  function refreshUpdates() {
    for (const entry of rows) paintUpdates(entry);
    // The open detail is drawn again only while it is being read, never over an edit in progress.
    if (openDetail && !detailInputs && $('overviewDetail').open && updateKey(openDetail) !== detailUpdates) detail(openDetail);
  }
  // The top of the detail: what others changed on this row, newest first, five at most.
  function updatesBlock(updates) {
    const block = element('section', 'overview-detail-updates');
    block.append(element('h3', '', t('activity.bellUnread', { count: updates.length })));
    const list = element('ul');
    for (const item of updates.slice(0, 5)) {
      const line = element('li');
      line.append(element('span', '', describeUpdate(item)),
        element('small', '', t('activity.by', { name: memberName(item.actorMemberId), time: updateMoment(item) })));
      list.append(line);
    }
    block.append(list);
    if (updates.length > 5) block.append(element('p', 'hint', t('activity.moreUpdates', { count: updates.length - 5 })));
    return block;
  }
  function detail(node, editing = false) {
    if (!detailKinds.includes(node.kind)) return;
    const { record, kind, name, path } = node;
    const host = $('overviewDetailFields');
    host.replaceChildren();
    detailOutputs = [];
    detailInputs = editing ? [] : null;
    openDetail = node;
    $('overviewDetailKind').textContent = t('overview.detailOf', { kind: kindLabel(kind) });
    $('overviewDetailTitle').textContent = name;
    $('overviewDetailPath').textContent = path.slice(0, -1).join(separator);
    const status = $('overviewDetailState');
    status.hidden = false;
    status.textContent = statuses[record.status] ?? dash;
    status.className = 'tag tag-status';
    status.dataset.status = record.status;
    $('overviewDetailEdit').hidden = editing || !editable(node);
    $('overviewDetailActions').hidden = !editing;
    $('overviewDetailError').hidden = true;
    // While reading, the updates by others stand first and the fields they changed are marked.
    const updates = editing ? [] : updatesOf(record.id);
    detailUpdates = editing ? '' : updateKey(node);
    const updated = new Set(updates.filter(item => item.kind === 'changed').map(item => item.field));
    if (updates.length) host.append(updatesBlock(updates));
    if (!editing && record.description) host.append(element('p', 'overview-detail-description', record.description));
    const manual = hasManualTotal(node);
    for (const [title, lines, options = {}] of detailSections(node, editing)) {
      if (!lines.length) continue;
      const section = element(options.collapsed ? 'details' : 'section', 'overview-detail-section');
      section.append(element(options.collapsed ? 'summary' : 'h3', '', t(title)));
      const grid = element(editing ? 'div' : 'dl', 'overview-detail-grid');
      for (const column of lines) {
        const label = column.key === 'proposed' ? t('overview.issues') : column.label;
        const wide = ['topic', 'link', 'workFolder'].includes(column.editor);
        const cell = element('div', 'overview-detail-field' + (wide ? ' is-wide' : '') +
          (updated.has(column.field || column.key) ? ' is-updated' : ''));
        // While the proposed total is typed in, its parts are entered together in their own dialog.
        const locked = options.readOnly || (manual && breakdownKeys.includes(column.key));
        const input = editing && !locked && editorFor(node, column, detailInputs, label);
        if (input) {
          const field = element('label', '', label);
          field.append(input);
          cell.append(field);
        } else {
          const output = element(editing ? 'strong' : 'dd', '');
          const link = column.editor === 'link' && linkContent(record[column.field]);
          if (link) output.append(...link);
          else if (column.editor === 'workFolder') workFolderContent(node, output);
          else {
            output.textContent = displayValue(node, column);
            detailOutputs.push([output, column]);
          }
          cell.append(element(editing ? 'span' : 'dt', '', label), output);
        }
        grid.append(cell);
      }
      section.append(grid);
      if (options.breakdown) {
        // Said only where the figures cannot say it themselves: why the parts are missing, or
        // why they cannot be typed here.
        const reason = editing && manual ? 'overview.breakdownLocked' : node.metrics.breakdownKnown ? '' : 'overview.breakdownUnknown';
        if (reason) section.append(element('p', 'hint', t(reason)));
        if (!editing && manual && editable(node)) {
          section.append(toolButton('pencil', t('overview.breakdownEdit'), () => openBreakdown(node)));
        }
      }
      host.append(section);
    }
    if (!editing) {
      const custom = customSection(node);
      if (custom) host.append(custom);
    }
    // The budget of a language row is an amount: shown to those who read amounts.
    // Confirming the first budget of a chosen row is for the chosen rows together (constraint bulk-change).
    if (!editing && kind === 'LanguageRow' && canSeeMoney()) {
      host.append(renderFinance(node, { rates, assignments, budgets, together: () => chosenWith(node, 'budget') }));
    }
    if (!editing && editable(node)) {
      const tools = element('div', 'overview-detail-tools');
      const done = record.status === 'done';
      tools.append(
        toolButton('copy', t('overview.copy'), () => { detailDrawer.close(); copyRow(node); }),
        toolButton('archive', t('overview.archive'), () => { detailDrawer.close(); archiveRow(node); }),
        toolButton(done ? 'undo' : 'check-circle', t(done ? 'overview.markTodo' : 'overview.markDone'), async () => {
          try {
            await applyEdit(node, { status: done ? 'todo' : 'done' });
            if (openDetail === node && !detailInputs) detail(node);
          } catch (error) { message(describeError(error), true); }
        }, 'overview-detail-primary'));
      host.append(tools);
    }
    if (!detailDrawer.open) detailDrawer.showModal();
    else if (editing) detailInputs[0]?.control.focus();
    else $('overviewDetailEdit').focus();
  }
  // Schema v2 constraint link-address: a link is a web address or the path of a folder.
  function linkAddress(value) {
    try {
      const address = new URL(String(value || ''));
      return ['http:', 'https:'].includes(address.protocol) ? address.href : '';
    } catch { return ''; }
  }
  const isFolderPath = value => /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/.test(String(value || ''));
  // A web address opens in a new tab. A page cannot open a folder of this PC or of a share, so
  // its path is shown with a button that copies it.
  function linkContent(value) {
    const address = linkAddress(value);
    if (address) {
      const link = element('a', '', value);
      link.href = address;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      return [link];
    }
    if (!isFolderPath(value)) return null;
    const copyPath = actionButton('copy', t('overview.copyPath'), async () => {
      try {
        await navigator.clipboard.writeText(value);
        message(t('overview.pathCopied'));
      } catch { message(t('overview.pathCopyFailed'), true); }
    }, 'icon-button overview-row-button');
    return [element('span', 'overview-link-path', value), copyPath];
  }
  // Where the work files of a row are kept: the path with the button that copies it, what there
  // is to say about it, and the button that shows it in Explorer - or makes it first, for those
  // who can edit the row.
  function workFolderContent(node, output) {
    output.textContent = t('workFolder.checking');
    const draw = found => {
      const parts = [];
      const note = workFolders.describe(found);
      if (found?.state === 'ok') {
        const list = element('ul', 'overview-folder-list');
        const item = element('li');
        item.append(...(linkContent(found.path) || [element('span', 'overview-link-path', found.path)]));
        if (note) item.append(element('span', 'overview-folder-state', note));
        list.append(item);
        parts.push(list);
      } else {
        const state = element('span', 'overview-folder-state', note);
        if (found?.state !== 'missing') state.dataset.state = 'unknown';
        parts.push(state);
      }
      if (found?.state === 'ok' || (found?.state === 'missing' && editable(node))) {
        parts.push(toolButton('folder', t(found.state === 'ok' ? 'workFolder.open' : 'workFolder.create'), async () => {
          const answer = await workFolders.open(node);
          // The folder and what is counted from it are read again.
          if (answer && openDetail === node && !detailInputs) detail(node);
        }));
      }
      output.replaceChildren(...parts);
    };
    workFolders.status(node.kind, node.record.id).then(draw, () => draw(null));
  }
  function canCloseDetail() {
    if (saving) return false;
    return !detailInputs?.some(({ control, initial }) => control.value !== initial) || window.confirm(t('overview.discardDetail'));
  }
  async function saveDetail(event) {
    event.preventDefault();
    if (!openDetail || !detailInputs || saving) return;
    const node = openDetail;
    const errorBox = $('overviewDetailError');
    errorBox.hidden = true;
    const patch = {};
    let invalid;
    for (const { control, field, label, read } of detailInputs) {
      const { value, valid, changed } = read();
      if (!valid) {
        control.setAttribute('aria-invalid', 'true');
        invalid ??= { control, label };
      } else {
        control.removeAttribute('aria-invalid');
        if (changed) patch[field] = value;
      }
    }
    if (invalid) {
      errorBox.textContent = t('overview.invalidField', { label: invalid.label });
      errorBox.hidden = false;
      invalid.control.focus();
      return;
    }
    // Schema v2 constraint language-row-breakdown: with a typed total, its parts must add up to it.
    const next = { ...node.record, ...patch };
    if (node.kind === 'LanguageRow' && next.currentProposedTotal != null && breakdownKeys.some(key => Object.hasOwn(patch, key))) {
      const sum = breakdownKeys.reduce((total, key) => total + (Number(next[key]) || 0), 0);
      if (sum !== next.currentProposedTotal) {
        errorBox.textContent = t('overview.breakdownMismatch', { sum: number.format(sum), total: number.format(next.currentProposedTotal) });
        errorBox.hidden = false;
        return;
      }
    }
    const controls = ['overviewDetailFields', 'overviewDetailClose', 'overviewDetailCancel', 'overviewDetailSave'].map($);
    controls.forEach(control => { control.disabled = true; });
    try {
      const result = Object.keys(patch).length ? await applyEdit(node, patch) : null;
      if (result?.unsaved !== 'merge.cancelled') detail(node);
      else {
        // After a cancelled choice the form stays open with what was typed. Fields that were not
        // touched take the other person's values, so that saving again cannot put the old ones back.
        for (const input of detailInputs) {
          if (input.control.value !== input.initial) continue;
          input.control.value = String(input.readValue());
          input.initial = input.control.value;
        }
      }
    } catch (error) {
      errorBox.textContent = describeError(error);
      errorBox.hidden = false;
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  }
  function setNotice(key, values) {
    notice.textContent = t(key, values);
    empty.hidden = false;
  }
  function selectOptions(control, choices, value) {
    if (value && !choices.some(([key]) => key === value)) choices.unshift([value, value]);
    control.replaceChildren(...choices.map(([key, label]) => new Option(label, key)));
    control.value = value;
  }
  // A language row shows the parts of its proposed total as input fields while the total is their
  // sum, and as buttons that open the breakdown dialog while the total is typed in.
  function syncBreakdown({ node, breakdown, total }) {
    const manual = hasManualTotal(node);
    // An empty total field shows the sum that is used in its place.
    if (total) total.placeholder = number.format(node.metrics.proposed);
    for (const { button, column, plain } of breakdown) {
      button.hidden = !manual;
      plain.hidden = manual;
      button.textContent = displayValue(node, column);
    }
  }
  // The actual hours of a language row that were corrected by hand: pointing at the cell says
  // what the daily records add up to and what the correction is.
  function paintAdjustment({ node, cells }) {
    const cell = cells.get('actualMinutes');
    if (!cell) return;
    const adjustment = node.kind === 'LanguageRow' ? node.record.actualMinutesAdjustment || 0 : 0;
    cell.title = adjustment ? t('overview.actualHoursAdjusted', { recorded: number.format(node.metrics.recordedMinutes / 60),
      adjustment: (adjustment > 0 ? '+' : '-') + number.format(Math.abs(adjustment) / 60) }) : '';
  }
  function refreshOutputs() {
    recalculate();
    for (const row of rows) {
      syncTaskDates(row);
      for (const [output, column] of row.outputs) {
        output.textContent = displayValue(row.node, column);
        paintStatus(output, row.node, column);
      }
      syncBreakdown(row);
      paintAdjustment(row);
    }
    if (openDetail) {
      $('overviewDetailTitle').textContent = openDetail.name;
      for (const [output, column] of detailOutputs) output.textContent = displayValue(openDetail, column);
    }
    updateVisibility();
    gantt.draw();
  }
  // The breakdown counts as checked while the proposed total equals the sum of its parts.
  function withBreakdown(node, patch) {
    if (!['currentProposedTotal', ...breakdownKeys].some(key => Object.hasOwn(patch, key))) return patch;
    const values = { ...node.record, ...patch };
    const sum = breakdownKeys.reduce((total, key) => total + (Number(values[key]) || 0), 0);
    return { ...patch, manualBreakdownKnown: values.currentProposedTotal != null && values.currentProposedTotal === sum };
  }
  function fieldLabel(kind, key) {
    return schemaEntities[kind].fields.find(field => field.key === key)?.label ?? key;
  }
  function fieldText(key, value) {
    if (value == null || value === '') return t('merge.empty');
    if (key === 'status') return statuses[value] ?? String(value);
    if (key === 'languageOptionId') return languages.find(item => item.id === value)?.label ?? String(value);
    if (key.endsWith('MemberId')) return memberName(value);
    if (typeof value === 'boolean') return t(value ? 'merge.yes' : 'merge.no');
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
  function changeCaption(key, memberId, occurredAt) {
    const time = new Date(occurredAt || '');
    return t(key, { name: memberName(memberId),
      time: Number.isFinite(time.getTime()) ? time.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) : dash });
  }
  // Asks which value to keep for each field. Resolves to one option index per field, or null when cancelled.
  function chooseValues(node, intro, fields) {
    const host = $('mergeFields');
    $('mergeContext').textContent = node.path.join(separator);
    host.replaceChildren(element('p', 'hint', intro));
    fields.forEach((field, index) => {
      const group = element('fieldset', 'merge-field');
      group.append(element('legend', '', field.label));
      field.options.forEach((option, choice) => {
        const label = element('label', 'merge-option');
        const radio = element('input');
        radio.type = 'radio';
        radio.name = 'merge-' + index;
        radio.value = String(choice);
        radio.checked = choice === 0;
        const text = element('span');
        text.append(element('strong', '', option.text), element('span', 'hint', option.caption));
        label.append(radio, text);
        group.append(label);
      });
      host.append(group);
    });
    return new Promise(resolve => {
      let picks = null;
      mergeForm.onsubmit = event => {
        event.preventDefault();
        const answers = new FormData(mergeForm);
        picks = fields.map((field, index) => Number(answers.get('merge-' + index)) || 0);
        mergeDialog.close();
      };
      mergeDialog.addEventListener('close', () => resolve(picks), { once: true });
      mergeDialog.showModal();
    });
  }
  // The server combines a save with newer changes made by someone else. Only when both sides
  // changed the same field does it refuse and return both values; the choice is made here.
  // A choice that was cancelled stays open on the row (node.unsettled) and is asked again
  // the next time the same field is saved with a value other than the one shown.
  async function saveCombining(node, patch) {
    node.unsettled ??= new Map();
    let theirFields = [];
    let ask = [...node.unsettled.values()]
      .filter(field => Object.hasOwn(patch, field.key) && String(patch[field.key] ?? '') !== String(node.record[field.key] ?? ''))
      .map(field => ({ ...field, yours: patch[field.key], theirs: node.record[field.key] }));
    for (;;) {
      if (ask.length) {
        const picks = await chooseValues(node, t('merge.staleIntro'), ask.map(field => ({
          label: fieldLabel(node.kind, field.key),
          options: [
            { text: fieldText(field.key, field.yours), caption: t('merge.yours') },
            { text: fieldText(field.key, field.theirs), caption: changeCaption('merge.theirs', field.theirsActorMemberId, field.theirsOccurredAt) }
          ]
        })));
        if (!picks) {
          for (const field of ask) node.unsettled.set(field.key, field);
          return { record: node.record, headEventId: node.headEventId, mergedFields: theirFields, unsaved: 'merge.cancelled' };
        }
        // The breakdown flag is worked out again from whatever is kept.
        const { manualBreakdownKnown, ...kept } = patch;
        ask.forEach((field, index) => {
          node.unsettled.delete(field.key);
          if (picks[index] === 1) delete kept[field.key];
        });
        if (!Object.keys(kept).length) {
          return { record: node.record, headEventId: node.headEventId, mergedFields: theirFields, unsaved: 'merge.kept' };
        }
        patch = withBreakdown(node, kept);
        ask = [];
      }
      try {
        const result = await save(node, patch);
        for (const key of [...Object.keys(patch), ...(result.mergedFields || [])]) node.unsettled.delete(key);
        if (theirFields.length) result.mergedFields = [...new Set([...theirFields, ...(result.mergedFields || [])])];
        return result;
      } catch (error) {
        const clash = error.conflict;
        if (!clash?.fields?.length || !clash.record) throw error;
        // Whatever is chosen next, the screen now holds the version the other save produced.
        Object.assign(node.record, clash.record);
        node.headEventId = clash.headEventId;
        theirFields = clash.theirFields || [];
        const own = {};
        for (const key of clash.ownFields || []) if (Object.hasOwn(patch, key)) own[key] = patch[key];
        patch = own;
        ask = clash.fields.map(({ key, yours, theirs, theirsActorMemberId, theirsOccurredAt }) =>
          ({ key, yours, theirs, theirsActorMemberId, theirsOccurredAt }));
      }
    }
  }
  async function settleConflict(node) {
    const fields = node.conflict?.fields;
    if (saving || mergeDialog.open || !fields?.length) return;
    const picks = await chooseValues(node, t('merge.conflictIntro'), fields.map(field => ({
      label: fieldLabel(node.kind, field.key),
      options: field.options.map(option => ({ text: fieldText(field.key, option.value),
        caption: changeCaption('merge.by', option.actorMemberId, option.occurredAt) }))
    })));
    if (!picks) return;
    const patch = {};
    fields.forEach((field, index) => { patch[field.key] = field.options[picks[index]].value; });
    try { await applyEdit(node, patch); }
    catch (error) { message(describeError(error), true); }
  }
  // Schema v2 constraint schedule-date-order, checked before a save that changes one of the dates.
  function checkDateOrder(node, patch) {
    const next = { ...node.record, ...patch };
    for (const [from, to] of datePairs) {
      if ((Object.hasOwn(patch, from) || Object.hasOwn(patch, to)) && next[from] && next[to] && next[from] > next[to]) {
        throw uiError('overview.dateOrder', { from: fieldLabel(node.kind, from), to: fieldLabel(node.kind, to) });
      }
    }
  }
  // Every change of a row is saved here: a field of the list, the form of the detail drawer, the
  // breakdown dialog, a drag to a new position and a settled conflict.
  async function applyEdit(node, patch) {
    if (saving) throw uiError('overview.waitForSave');
    checkDateOrder(node, patch);
    patch = withBreakdown(node, patch);
    saving = true;
    try {
      const result = await saveCombining(node, patch);
      Object.assign(node.record, result.record);
      node.headEventId = result.headEventId;
      if (!result.unsaved && node.conflict) {
        node.conflict = null;
        node.conflictMark?.remove();
      }
      if (node.kind === 'LanguageRow') {
        const language = languages.find(item => item.id === node.record.languageOptionId);
        if (language) node.name = language.label;
      } else node.name = node.record.name;
      const shown = new Set([...Object.keys(patch), ...(result.mergedFields || [])]);
      if (node.editors) {
        node.editors = node.editors.filter(({ control }) => control.isConnected);
        for (const { control, field, readValue } of node.editors) {
          if (shown.has(field) && document.activeElement !== control && control.getAttribute('aria-invalid') !== 'true') {
            control.value = String(readValue());
          }
        }
      }
      refreshOutputs();
      message(t(result.unsaved || (result.mergedFields?.length ? 'merge.saved' : 'common.saved')));
      return result;
    } finally {
      saving = false;
    }
  }
  // ---- several rows at once (Schema v2 constraint bulk-change) -----------------------------------
  // Rows are chosen with Ctrl and a click (one more, or one less) or with Shift and a click
  // (every row from the one chosen last to this one). What is then typed into one of the chosen
  // rows is saved for all of them that are rows of the same kind, in one request. The board
  // shows the same choice on its cards and moves the chosen cards together.
  const chosen = new Set();
  let chosenLast = null;
  const isChosen = node => chosen.has(node.id);
  function paintChosen() {
    for (const { node, row } of rows) row.classList.toggle('is-chosen', chosen.has(node.id));
    const chip = $('overviewChosen');
    chip.hidden = !chosen.size;
    chip.querySelector('span').textContent = chosen.size ? t('overview.chosenCount', { count: number.format(chosen.size) }) : '';
    queueFit();
    // The board draws its cards again, with the choice on them.
    if (ready && view === 'board') updateVisibility();
  }
  // ordered: the rows in the order a range is taken from (the rows of the list that are shown,
  // or the cards of one lane of the board).
  function choose(node, range, ordered = rows.filter(item => !item.row.hidden).map(item => item.node)) {
    const from = ordered.findIndex(item => item.id === chosenLast);
    const to = ordered.findIndex(item => item.id === node.id);
    if (range && from >= 0 && to >= 0) {
      chosen.clear();
      for (const item of ordered.slice(Math.min(from, to), Math.max(from, to) + 1)) chosen.add(item.id);
    } else {
      chosen[chosen.has(node.id) ? 'delete' : 'add'](node.id);
      chosenLast = node.id;
    }
    paintChosen();
  }
  function clearChosen() {
    if (!chosen.size) return;
    chosen.clear();
    chosenLast = null;
    paintChosen();
  }
  // The rows a change of this row is made to as well: the other chosen rows of its kind that
  // can be changed. Nothing when the row is not among the chosen ones. The name of a row (for a
  // language row, its language) and the actual hours, which are typed as a total of the row
  // itself, are always of one row.
  const ownFields = ['name', 'languageOptionId', 'actualMinutesAdjustment'];
  function chosenWith(node, field) {
    if (!chosen.has(node.id) || chosen.size < 2 || ownFields.includes(field)) return [];
    // A task whose planned dates come from its language rows takes none of its own.
    const given = item => data.plannedDates.includes(field) && data.datesFromRows(item);
    return rows.map(item => item.node).filter(item => item !== node && chosen.has(item.id) && item.kind === node.kind && item.active &&
      editable(item) && !given(item));
  }
  // One change for several rows: saved in one request, each row as a save of its own. A row
  // that is refused stays as it is and is counted; the others are saved.
  async function applyEditMany(nodes, patch) {
    if (saving) throw uiError('overview.waitForSave');
    saving = true;
    try {
      const sent = [];
      const refused = [];
      for (const node of nodes) {
        try {
          checkDateOrder(node, patch);
          sent.push({ node, patch: withBreakdown(node, patch) });
        } catch (error) { refused.push(error); }
      }
      const results = sent.length ? await saveMany(sent) : [];
      results.forEach((result, index) => {
        const { node } = sent[index];
        if (!result.ok) { refused.push(result.error); return; }
        Object.assign(node.record, result.record);
        node.headEventId = result.headEventId;
        if (node.conflict) {
          node.conflict = null;
          node.conflictMark?.remove();
        }
        const shown = new Set([...Object.keys(sent[index].patch), ...(result.mergedFields || [])]);
        node.editors = (node.editors || []).filter(({ control }) => control.isConnected);
        for (const { control, field, readValue } of node.editors) {
          if (shown.has(field) && document.activeElement !== control) {
            control.value = String(readValue());
            control.removeAttribute('aria-invalid');
          }
        }
      });
      refreshOutputs();
      const saved = nodes.length - refused.length;
      if (refused.length) {
        message(t('overview.manyPartial', { saved: number.format(saved), refused: number.format(refused.length), reason: describeError(refused[0]) }), true);
      } else message(t('overview.manySaved', { count: number.format(saved) }));
      return { saved, refused };
    } finally {
      saving = false;
    }
  }
  // A change typed into the list: for the row alone, or for the chosen rows it is one of.
  function applyChange(node, patch) {
    const others = chosenWith(node, Object.keys(patch)[0]);
    return others.length ? applyEditMany([node, ...others], patch) : applyEdit(node, patch);
  }
  // The most the actual hours of a row can be corrected by, in minutes either way (10,000 hours).
  const adjustmentLimit = 600000;
  function fieldEditor(node, field, type, label, options, draft) {
    const control = element(options ? 'select' : type === 'topic' ? 'textarea' : 'input', 'overview-field');
    const record = node.record;
    // The actual hours of a language row are typed as their total. What is saved is the difference
    // from the hours of the daily records, so later records keep adding to it; an empty field
    // takes the correction away (Schema v2 constraint actual-hours-adjustment).
    const isActual = type === 'actualHours';
    const actualMinutes = () => Math.max(0, (node.metrics?.recordedMinutes || 0) + (record[field] || 0));
    const isNumber = ['count', 'number', 'percent', 'actualHours'].includes(type);
    const nullableNumber = field === 'currentProposedTotal' || (type === 'percent' &&
      schemaEntities[node.kind].fields.some(definition => definition.key === field && definition.type === 'Percent?'));
    const readValue = () => {
      if (isActual) return Math.round(actualMinutes() / 60 * 100) / 100;
      if (nullableNumber) return record[field] ?? '';
      return record[field] ?? (isNumber ? 0 : '');
    };
    if (options) selectOptions(control, options, String(readValue()));
    else if (type === 'topic') {
      control.rows = draft ? 3 : 1;
      control.maxLength = 5000;
    } else {
      control.type = isNumber ? 'number' : type;
      if (isNumber) {
        control.min = '0';
        control.step = type === 'count' ? '1' : '0.01';
        if (type === 'percent') control.max = '100';
        control.inputMode = type === 'count' ? 'numeric' : 'decimal';
      } else if (type === 'text') {
        control.maxLength = 160;
        control.required = field === 'name';
      } else if (type === 'link') {
        control.type = 'text';
        control.maxLength = 2048;
        control.placeholder = t('overview.linkPlaceholder');
      }
    }
    control.value = String(readValue());
    control.dataset.overviewField = field;
    control.setAttribute('aria-label', t('overview.fieldLabel', { label, name: node.name }));
    function read() {
      const raw = control.value.trim();
      if (isActual) {
        const minutes = Math.round(Number(raw) * 60);
        const value = raw ? minutes - (node.metrics?.recordedMinutes || 0) : 0;
        return { valid: control.checkValidity() && Number.isSafeInteger(value) && Math.abs(value) <= adjustmentLimit, value,
          changed: raw ? minutes !== actualMinutes() : !!record[field] };
      }
      const value = isNumber ? (nullableNumber && !raw ? null : Number(raw)) : raw || (type === 'date' || type === 'link' ? null : '');
      const valid = control.checkValidity() && !(type === 'count' && value != null && !Number.isSafeInteger(value)) &&
        !(field === 'name' && !raw) && !(type === 'link' && raw && !linkAddress(raw) && !isFolderPath(raw));
      return { valid, value, changed: String(value ?? '') !== String(readValue()) };
    }
    if (draft) {
      draft.push({ control, field, label, read, readValue, initial: control.value });
      return control;
    }
    (node.editors ??= []).push({ control, field, readValue });
    control.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing && control.tagName === 'INPUT') {
        event.preventDefault();
        control.blur();
      }
    });
    control.addEventListener('change', async () => {
      const { valid, value, changed } = read();
      if (!valid) {
        control.setAttribute('aria-invalid', 'true');
        message(t('overview.invalidField', { label }), true);
        return;
      }
      if (!changed) {
        control.removeAttribute('aria-invalid');
        return;
      }
      control.readOnly = true;
      if (options) control.disabled = true;
      try {
        await applyChange(node, { [field]: value });
        control.value = String(readValue());
        control.removeAttribute('aria-invalid');
      } catch (error) {
        control.setAttribute('aria-invalid', 'true');
        message(t('overview.unsaved', { label, reason: describeError(error) }), true);
      } finally {
        control.readOnly = false;
        if (options) control.disabled = false;
      }
    });
    return control;
  }
  // The input for a column of the list or a line of the detail drawer, or null when the value is
  // worked out from other records. Figures are typed on language rows only; the rows above show sums.
  function editorFor(node, column, draft, label = column.issue ? heading(column) : column.label) {
    if (column.custom) return customEditor(node, column.custom);
    if (!editable(node) || node.kind === 'Title' || !appliesTo(column, node.kind)) return null;
    const { kind } = node;
    const editor = (field, type, options) => fieldEditor(node, field, type, label, options, draft);
    if (column.key === 'status') {
      const control = editor('status', 'select', taskStates.map(id => [id, statuses[id]]));
      // In the list the select looks like the status tag. In the edit form of the drawer it stays a field.
      if (!draft) control.classList.add('overview-status-select');
      return control;
    }
    if (column.key === 'ownerMemberId') {
      return editor('ownerMemberId', 'select', [['', dash], ...members.map(item => [item.id, item.displayName])]);
    }
    if (column.key === 'languageOptionId') return editor('languageOptionId', 'select', languageChoices(node));
    if (column.key === 'topic' && column.group) return kind === 'LanguageRow' ? null : editor('topic', 'topic');
    if (!column.editor || column.key === 'updatedAt') return null;
    if (column.group && kind !== 'LanguageRow' && !['startDate', 'dueDate', 'contactName'].includes(column.key)) return null;
    // The planned dates of a task are those of its language rows, when they have any (constraint task-dates).
    if (data.plannedDates.includes(column.key) && data.datesFromRows(node)) return null;
    return editor(column.field, column.editor);
  }
  // What a row holds in a custom column is saved as a record of its own, so two people who fill
  // different columns of the same row at once do not get in each other's way.
  async function applyCustomValue(node, column, value) {
    if (saving) throw uiError('overview.waitForSave');
    saving = true;
    try {
      const key = column.id.toLowerCase();
      const field = data.customFields[data.customType(column)];
      const saved = await saveCustomValue(node, column, node.customValues.get(key), field, value);
      const held = saved.record[field] ?? null;
      node.customValues.set(key, { id: saved.record.id, headEventId: saved.headEventId, value: held });
      for (const control of document.querySelectorAll('[data-custom-value]')) {
        if (control.dataset.customValue === node.id + ':' + key && document.activeElement !== control) control.value = held ?? '';
      }
      // The rows above show the new sum; a date may be a mark on the time chart.
      if (data.customSums(column)) refreshOutputs();
      else gantt.draw();
      return saved;
    } finally {
      saving = false;
    }
  }
  // The field of a row for a custom column, in the list and in the detail drawer. Null on a row
  // that takes no value there: a title, a row of another title, an archived row, a row that shows a sum.
  function customEditor(node, column) {
    if (!editable(node) || !data.customTakes(node, column)) return null;
    const type = data.customType(column);
    const held = () => data.customValue(node, column);
    const control = element(type === 'choice' ? 'select' : 'input', 'overview-field');
    if (type === 'choice') {
      selectOptions(control, [['', dash], ...column.options.map(option => [option.id, option.label])], held() ?? '');
    } else {
      control.type = type;
      if (type === 'date') {
        control.min = '0001-01-01';
        control.max = '9999-12-31';
      } else if (type === 'number') {
        control.min = '-1000000000000';
        control.max = '1000000000000';
        control.step = 'any';
        control.inputMode = 'decimal';
      } else control.maxLength = 500;
      control.value = held() ?? '';
    }
    control.dataset.customValue = node.id + ':' + column.id.toLowerCase();
    control.setAttribute('aria-label', t('overview.fieldLabel', { label: column.name, name: node.name }));
    control.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing && ['text', 'number'].includes(type)) {
        event.preventDefault();
        control.blur();
      }
    });
    control.addEventListener('change', async () => {
      const raw = control.value.trim();
      const value = raw === '' ? null : type === 'number' ? Number(raw) : raw;
      if (!control.checkValidity()) {
        control.setAttribute('aria-invalid', 'true');
        message(t('overview.invalidField', { label: column.name }), true);
        return;
      }
      control.removeAttribute('aria-invalid');
      if (value === held()) {
        control.value = held() ?? '';
        return;
      }
      control.readOnly = true;
      if (type === 'choice') control.disabled = true;
      try {
        // The chosen rows that take a value in this column get it too (constraint bulk-change).
        // Each value is a record of its own, so they are saved one after the other.
        const others = chosenWith(node, column.key).filter(item => data.customTakes(item, column));
        await applyCustomValue(node, column, value);
        control.value = held() ?? '';
        const refused = [];
        for (const other of others) {
          try { await applyCustomValue(other, column, value); } catch (error) { refused.push(error); }
        }
        if (refused.length) {
          message(t('overview.manyPartial', { saved: number.format(others.length + 1 - refused.length), refused: number.format(refused.length),
            reason: describeError(refused[0]) }), true);
        } else message(others.length ? t('overview.manySaved', { count: number.format(others.length + 1) }) : t('common.saved'));
      } catch (error) {
        control.setAttribute('aria-invalid', 'true');
        message(t('overview.unsaved', { label: column.name, reason: describeError(error) }), true);
      } finally {
        control.readOnly = false;
        if (type === 'choice') control.disabled = false;
      }
    });
    return control;
  }
  // The marks of a row on the time chart: the four dates of a version, and the dates the row
  // holds in the custom columns that are shown there.
  const fixedMarkColors = { noTouchDate: 'purple', master1Date: 'green', master2Date: 'blue', bugCloseDate: 'red' };
  function marksOf(node) {
    const marks = node.kind !== 'Version' ? [] : window.FlowDeskGanttData.milestoneKeys.map(key => ({ key, date: node.record[key] || null,
      label: fieldLabel('Version', key), short: t('gantt.mark.' + key), color: fixedMarkColors[key] }));
    for (const column of customOf(node)) {
      if (column.showOnGantt !== true || data.customType(column) !== 'date') continue;
      marks.push({ key: 'custom:' + column.id.toLowerCase(), date: data.customValue(node, column), label: column.name, short: column.mark,
        color: customColors.includes(column.color) ? column.color : customColors[0], column });
    }
    return marks;
  }
  // changes: [{ mark, date }]. The dates of a version are fields of its record and saved together;
  // each date of a custom column is a record of its own.
  async function saveMarks(node, changes) {
    const patch = {};
    for (const { mark, date } of changes) if (!mark.column) patch[mark.key] = date;
    let unsaved = false;
    if (Object.keys(patch).length) unsaved = !!(await applyEdit(node, patch)).unsaved;
    for (const { mark, date } of changes) if (mark.column) await applyCustomValue(node, mark.column, date);
    return { unsaved };
  }
  // The mark of a custom column as it stands on the time chart: its one or two characters in its colour.
  function customChip(column) {
    return element('span', 'custom-mark is-color-' + (customColors.includes(column.color) ? column.color : 'purple'), column.mark);
  }
  // The custom columns in the detail drawer: the value of this row in each, and the buttons that
  // add, change or delete a column, so that this needs no trip to the list.
  function customSection(node) {
    const canChange = editable(node);
    const own = customOf(node);
    if (!canChange && !own.length) return null;
    const section = element('section', 'overview-detail-section custom-dates');
    section.append(element('h3', '', t('custom.group')));
    for (const column of own) {
      const line = element('div', 'custom-date-line');
      const name = element('span', 'custom-date-name');
      if (data.customType(column) === 'date') name.append(customChip(column));
      name.append(element('span', '', column.name));
      line.append(name, customEditor(node, column) || element('strong', '', customText(node, column)));
      if (canChange && canChangeColumn(column)) {
        line.append(actionButton('pencil', t('custom.edit', { name: column.name }), () => openCustomColumn(column), 'icon-button overview-row-button'),
          actionButton('trash', t('custom.deleteNamed', { name: column.name }), () => deleteCustomColumn(column), 'icon-button overview-row-button'));
      }
      section.append(line);
    }
    if (canChange) section.append(toolButton('plus', t('custom.addHeading'), () => openCustomColumn(null, node.titleId)));
    return section;
  }
  // The settings that only one kind of column has are there while that kind is chosen.
  function showKindFields() {
    const kind = $('customColumnKind').value;
    for (const part of customColumnDialog.querySelectorAll('[data-custom-kind]')) part.hidden = part.dataset.customKind !== kind;
  }
  // One choice of a column of choices. A choice keeps its ID when it is renamed, so the rows
  // that have it show the new name.
  function addChoice(option = null) {
    const line = element('div', 'custom-choice');
    const input = element('input');
    input.type = 'text';
    input.maxLength = 40;
    input.value = option?.label || '';
    input.dataset.optionId = option?.id || '';
    input.setAttribute('aria-label', t('custom.options'));
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      const next = line.nextElementSibling;
      if (next) next.querySelector('input').focus();
      else if (input.value.trim()) addChoice().focus();
    });
    line.append(input, actionButton('trash', t('custom.optionDelete'), () => {
      line.remove();
      if (!$('customColumnChoices').children.length) addChoice().focus();
    }, 'icon-button overview-row-button'));
    $('customColumnChoices').append(line);
    return input;
  }
  // The dialog that adds a custom column to a title or to every title, or changes or deletes one.
  function openCustomColumn(column, titleId) {
    if (saving || customColumnDialog.open) return;
    const titles = roots.filter(root => root.active && editable(root));
    if (!column && !titles.length && !canManage()) { message(t('custom.noTitle'), true); return; }
    customDraft = { column, reopen: openDetail?.record.id || null };
    $('customColumnHeading').textContent = t(column ? 'custom.editHeading' : 'custom.addHeading');
    const select = $('customColumnTitle');
    const everyTitle = column ? !column.titleId : canManage();
    select.replaceChildren(...(everyTitle ? [new Option(t('custom.everyTitle'), '')] : []),
      ...(column ? roots.filter(root => sameId(root.record.id, column.titleId)) : titles).map(root => new Option(root.name, root.record.id)));
    // From the detail of a row the column is for its title; from the list, for the title that is
    // shown alone, and otherwise for every title where the member may add one.
    const own = titles.find(root => sameId(root.record.id, titleId)) || (titles.length === 1 || !everyTitle ? titles[0] : null);
    select.value = column ? column.titleId || '' : own ? own.record.id : '';
    select.disabled = !!column || select.options.length < 2;
    const kind = $('customColumnKind');
    kind.value = column ? data.customType(column) : 'date';
    kind.disabled = !!column;
    $('customColumnSum').checked = column ? data.customSums(column) : true;
    $('customColumnChoices').replaceChildren();
    for (const option of column?.options || []) addChoice(option);
    if (!$('customColumnChoices').children.length) { addChoice(); addChoice(); }
    showKindFields();
    $('customColumnName').value = column ? column.name : '';
    $('customColumnMark').value = column ? column.mark : '';
    const chosen = column && customColors.includes(column.color) ? column.color : customColors[0];
    $('customColumnColors').replaceChildren(element('legend', '', t('custom.color')), ...customColors.map(color => {
      const label = element('label', 'custom-color');
      const radio = element('input');
      radio.type = 'radio';
      radio.name = 'customColumnColor';
      radio.value = color;
      radio.checked = color === chosen;
      label.append(radio, element('span', 'custom-mark is-color-' + color), element('span', '', t('color.' + color)));
      return label;
    }));
    $('customColumnGantt').checked = column ? column.showOnGantt === true : true;
    $('customColumnDelete').hidden = !column;
    $('customColumnError').hidden = true;
    picker.open = false;
    customColumnDialog.showModal();
    $('customColumnName').focus();
  }
  // After a column was added, changed or deleted the list is read again; the detail drawer that
  // was open is shown again for the same row.
  function reopenDetail(recordId) {
    const row = recordId && rows.find(item => sameId(item.node.record.id, recordId));
    if (row) detail(row.node);
  }
  // Reads the list again after a save was refused because someone else changed the columns first.
  function reloadColumns(draft) {
    void reloadOverview().then(() => reopenDetail(draft.reopen)).catch(error => message(describeError(error), true));
  }
  async function applyCustomColumn(definition, baseEventId, done) {
    const controls = [...customColumnDialog.querySelectorAll('button, input, select')];
    const draft = customDraft;
    saving = true;
    for (const control of controls) control.dataset.wasDisabled = control.disabled;
    for (const control of controls) control.disabled = true;
    try {
      const saved = await saveCustomColumn(definition, baseEventId);
      draft.stale = false;
      customColumnDialog.close();
      reopenDetail(draft.reopen);
      message(t(done, { name: saved.record.name }));
    } catch (error) {
      // What this page shows may be out of date; it is read again once the dialog is closed.
      if (error.status === 409) draft.stale = true;
      $('customColumnError').textContent = describeError(error);
      $('customColumnError').hidden = false;
      if (!customColumnDialog.open) {
        message(describeError(error), true);
        if (draft.stale) reloadColumns(draft);
      }
    } finally {
      saving = false;
      for (const control of controls) control.disabled = control.dataset.wasDisabled === 'true';
      if (!customColumnDialog.open) customDraft = null;
    }
  }
  function submitCustomColumn(event) {
    event.preventDefault();
    if (saving || !customDraft) return;
    const { column } = customDraft;
    const valueType = $('customColumnKind').value;
    const name = $('customColumnName').value.trim();
    const mark = $('customColumnMark').value.trim();
    const options = [...$('customColumnChoices').querySelectorAll('input')]
      .map(input => ({ id: input.dataset.optionId, label: input.value.trim() })).filter(option => option.label);
    const wrong = !name ? 'custom.nameRequired' : valueType === 'date' && [...mark].length > 2 ? 'custom.markTooLong'
      : valueType === 'choice' && !options.length ? 'custom.optionRequired' : '';
    if (wrong) {
      $('customColumnError').textContent = t(wrong);
      $('customColumnError').hidden = false;
      return;
    }
    // The rows that have a choice which is taken away are left without one.
    const gone = valueType !== 'choice' ? [] : (column?.options || []).filter(option => !options.some(kept => kept.id === option.id));
    if (gone.length && !window.confirm(t('custom.confirmOptions', { names: gone.map(option => option.label).join(t('gantt.milestoneSeparator')) }))) return;
    const own = {
      date: () => ({ mark, color: customColumnDialog.querySelector('input[name="customColumnColor"]:checked')?.value || customColors[0],
        showOnGantt: $('customColumnGantt').checked }),
      text: () => ({}),
      number: () => ({ sumRows: $('customColumnSum').checked }),
      choice: () => ({ options })
    }[valueType]();
    const definition = { titleId: $('customColumnTitle').value || null, name, valueType, ...own };
    if (column) void applyCustomColumn({ ...definition, id: column.id }, column.headEventId, 'custom.saved');
    else void applyCustomColumn({ ...definition, sortOrder: customColumns.length }, '', 'custom.added');
  }
  function deleteCustomColumn(column) {
    if (saving || !window.confirm(t(column.titleId ? 'custom.confirmDelete' : 'custom.confirmDeleteEvery', { name: column.name }))) return;
    if (!customColumnDialog.open) customDraft = { column, reopen: openDetail?.record.id || null };
    void applyCustomColumn({ id: column.id, titleId: column.titleId, deletedAt: new Date().toISOString() }, column.headEventId, 'custom.deleted');
  }
  // The parts of a typed proposed total are entered together and saved only when they add up to
  // it (Schema v2 constraint language-row-breakdown).
  function openBreakdown(node) {
    if (saving || breakdownDialog.open || !hasManualTotal(node) || !editable(node)) return;
    const total = node.record.currentProposedTotal;
    $('breakdownContext').textContent = t('overview.breakdownContext', { path: node.path.join(separator), total: number.format(total) });
    const inputs = breakdownKeys.map(key => {
      const label = element('label');
      const input = element('input');
      input.type = 'number';
      input.min = '0';
      input.step = '1';
      input.inputMode = 'numeric';
      input.required = true;
      input.value = String(node.record[key] ?? 0);
      label.append(element('span', '', columnOf(key).label), input);
      return { key, input, label };
    });
    $('breakdownFields').replaceChildren(...inputs.map(item => item.label));
    const sumLine = $('breakdownSum');
    const errorBox = $('breakdownError');
    const controls = [$('breakdownSave'), $('breakdownCancel'), ...inputs.map(item => item.input)];
    errorBox.hidden = true;
    const counts = () => inputs.map(({ input }) => input.value.trim() === '' ? NaN : Number(input.value));
    function update() {
      const values = counts();
      const valid = values.every(value => Number.isSafeInteger(value) && value >= 0);
      const opinion = values.at(-1) || 0;
      const bug = values.slice(0, -1).reduce((sum, value) => sum + (value || 0), 0);
      const match = valid && bug + opinion === total;
      sumLine.textContent = t(match ? 'overview.breakdownMatch' : 'overview.breakdownDiffers',
        { bug: number.format(bug), opinion: number.format(opinion), sum: number.format(bug + opinion), total: number.format(total) });
      sumLine.classList.toggle('is-match', match);
      $('breakdownSave').disabled = !match;
      return match;
    }
    breakdownForm.oninput = () => { update(); };
    breakdownForm.onsubmit = async event => {
      event.preventDefault();
      if (saving || !update()) return;
      const values = counts();
      const patch = Object.fromEntries(inputs.map(({ key }, index) => [key, values[index]]));
      errorBox.hidden = true;
      controls.forEach(control => { control.disabled = true; });
      try {
        const result = await applyEdit(node, patch);
        if (result.unsaved !== 'merge.cancelled') {
          breakdownDialog.close();
          if (openDetail === node && !detailInputs) detail(node);
        }
      } catch (error) {
        errorBox.textContent = describeError(error);
        errorBox.hidden = false;
      } finally {
        controls.forEach(control => { control.disabled = false; });
        if (breakdownDialog.open) update();
      }
    };
    update();
    breakdownDialog.showModal();
    inputs[0].input.select();
  }
  function closeRowMenu(focus = false) {
    rowMenu.hidden = true;
    if (!rowAnchor) return;
    rowAnchor.setAttribute('aria-expanded', 'false');
    if (focus) rowAnchor.focus();
    rowAnchor = null;
  }
  // blocked: why the item cannot be used. It stays in the menu and says so when chosen.
  function menuItem(symbol, label, action, { danger = false, blocked = '' } = {}) {
    const item = element('button', 'overview-menu-item' + (danger ? ' is-danger' : ''));
    item.type = 'button';
    item.setAttribute('role', 'menuitem');
    item.append(icon(symbol), element('span', '', label));
    if (blocked) {
      item.setAttribute('aria-disabled', 'true');
      item.title = blocked;
    }
    item.addEventListener('click', () => {
      closeRowMenu();
      if (blocked) message(blocked, true);
      else action();
    });
    return item;
  }
  function countBelow(node) {
    return node.children.reduce((sum, child) => sum + 1 + countBelow(child), 0);
  }
  function archiveRow(node) {
    void archive(node).catch(error => message(describeError(error), true));
  }
  function copyRow(node) {
    if (saving) { message(t('overview.waitForSave'), true); return; }
    void copy(node).catch(error => message(describeError(error), true));
  }
  // Schema v2 constraint hierarchy-delete: a row is deleted together with the rows below it, and
  // only while no daily work is recorded under any of them.
  function confirmDelete(node) {
    if (saving || deleteDialog.open) return;
    deleteTarget = node;
    const below = countBelow(node);
    $('deleteDialogTitle').textContent = t('overview.deleteHeading', { name: node.name });
    $('deleteContext').textContent = node.path.join(separator);
    $('deleteMessage').textContent = t(below ? 'overview.deleteWithChildren' : 'overview.deleteAlone', { count: below });
    $('deleteError').hidden = true;
    deleteDialog.showModal();
    $('deleteCancel').focus();
  }
  async function submitDelete(event) {
    event.preventDefault();
    const node = deleteTarget;
    if (!node || saving) return;
    const controls = [$('deleteCancel'), $('deleteConfirm')];
    controls.forEach(control => { control.disabled = true; });
    try {
      await remove(node);
      deleteDialog.close();
    } catch (error) {
      $('deleteError').textContent = describeError(error);
      $('deleteError').hidden = false;
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  }
  // Opens the menu of a row at one of its buttons; a second press on that button closes it again.
  function showRowMenu(button, label, items) {
    rowAnchor = button;
    button.setAttribute('aria-expanded', 'true');
    rowMenu.setAttribute('aria-label', label);
    rowMenu.replaceChildren(...items);
    const rect = button.getBoundingClientRect();
    rowMenu.hidden = false;
    rowMenu.style.left = Math.max(8, Math.min(rect.right - rowMenu.offsetWidth, window.innerWidth - rowMenu.offsetWidth - 8)) + 'px';
    rowMenu.style.top = (rect.bottom + rowMenu.offsetHeight < window.innerHeight ? rect.bottom + 4 : rect.top - rowMenu.offsetHeight - 4) + 'px';
    (items.find(item => item.getAttribute('aria-checked') === 'true') || items[0]).focus();
  }
  // The colour of a title is one of eight (Schema v2 constraint title-color). It is chosen from a
  // menu on the dot of the title, and shows on the dot, in the title list and on the bars of the chart.
  const titlePalette = customColors;
  const titleDotClass = color => 'overview-title-dot' + (titleColors.has(color) ? ' title-color-' + color : '');
  // The row of a title carries the class of its colour; purple is the colour without a class.
  function paintTitleColor(row, color) {
    for (const name of [...row.classList]) if (name.startsWith('title-color-')) row.classList.remove(name);
    if (titleColors.has(color)) row.classList.add('title-color-' + color);
  }
  // Opened from the "more" menu of a title row, in its place.
  function openColorMenu(button, node) {
    if (rowAnchor === button) { closeRowMenu(true); return; }
    closeRowMenu();
    const current = titlePalette.includes(node.record.color) ? node.record.color : titlePalette[0];
    showRowMenu(button, t('overview.titleColor', { name: node.name }), titlePalette.map(color => {
      const item = element('button', 'overview-menu-item');
      item.type = 'button';
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(color === current));
      item.append(element('span', titleDotClass(color)), element('span', '', t('color.' + color)));
      item.addEventListener('click', async () => {
        closeRowMenu(true);
        if (color === current) return;
        try {
          await applyEdit(node, { color });
          const entry = rows.find(item => item.node === node);
          if (entry) paintTitleColor(entry.row, node.record.color);
        } catch (error) { message(describeError(error), true); }
      });
      return item;
    }));
  }
  function openRowMenu(button, node) {
    if (rowAnchor === button) { closeRowMenu(true); return; }
    closeRowMenu();
    // A title adds a version, a version or task adds a row below it, a language row adds another language to its task.
    const target = node.kind === 'LanguageRow' ? node.parent : node;
    const addLabel = node.kind === 'Title' ? t('hierarchy.add', { label: kindLabel('Version') })
      : t(node.kind === 'LanguageRow' ? 'overview.addSibling' : 'overview.addChild');
    const items = [menuItem('plus', addLabel, () => openForm(target.action),
      { blocked: target?.action ? '' : t('overview.addBlocked') })];
    if (editable(node)) {
      if (node.kind === 'Title') {
        // The colour of the title: the item shows the colour it has now and opens the eight to pick from.
        const colour = menuItem('grid', t('overview.titleColorItem'), () => openColorMenu(button, node));
        colour.setAttribute('aria-haspopup', 'menu');
        colour.firstElementChild.replaceWith(element('span', titleDotClass(node.record.color)));
        items.push(colour);
      }
      // The folder for the work files of the row (constraint work-folders), shown in Explorer. It
      // was made with the row; one that was taken away since is made again first.
      items.push(menuItem('folder', t('workFolder.open'), () => { void workFolders.open(node); }));
      items.push(menuItem('archive', t('overview.archive'), () => archiveRow(node)), element('hr'),
        menuItem('trash', t('overview.delete'), () => confirmDelete(node),
          { danger: true, blocked: node.dailyWorkCount ? t('overview.deleteBlocked') : '' }));
    }
    showRowMenu(button, t('overview.more', { name: node.name }), items);
  }
  // Dragging a row by its grip gives it another place among its siblings or moves it under
  // another row of the same title (Schema v2 constraint hierarchy-move).
  const siblingsOf = node => node.parent ? node.parent.children : roots;
  // Where the row would go when dropped before, after or inside the target: the new parent and
  // the new order of its rows. Null when that is not allowed or changes nothing.
  function planMove(source, target, placement) {
    if (!target || target === source || !editable(source)) return null;
    let parent = null;
    // Only a version changes titles, and only while nothing is recorded under it.
    const transfers = source.kind !== 'Title' && target.titleId !== source.titleId;
    if (source.kind === 'Title') {
      if (target.kind !== 'Title' || placement === 'inside') return null;
    } else if (transfers && source.kind !== 'Version') return null;
    else if (placement === 'inside') {
      if (target.kind !== parentKinds[source.kind] || !target.active) return null;
      parent = target;
    } else {
      if (target.kind !== source.kind || !target.parent?.active) return null;
      parent = target.parent;
    }
    if (transfers && (source.dailyWorkCount || source.confirmedBudgetCount)) {
      return { blocked: t(source.dailyWorkCount ? 'overview.transferBlockedWork' : 'overview.transferBlockedBudget') };
    }
    const rest = (parent ? parent.children : roots).filter(item => item !== source);
    const index = placement === 'inside' ? rest.length : rest.indexOf(target) + Number(placement === 'after');
    const order = [...rest.slice(0, index), source, ...rest.slice(index)];
    const current = siblingsOf(source);
    if (parent === source.parent && order.every((item, position) => item === current[position])) return null;
    return { parent, order, placement };
  }
  function clearDrop() {
    for (const { row } of rows) row.classList.remove('is-drop-before', 'is-drop-after', 'is-drop-inside');
  }
  // The row under the pointer and what dropping there would do. The upper and lower quarter of a
  // row mean before and after it, the middle means inside it; where that is not possible, the
  // nearer edge (or the inside) is taken. A plan with `blocked` says why the drop is refused.
  function dropAt(x, y) {
    const row = document.elementFromPoint(x, y)?.closest?.('tr.overview-row');
    const target = row && rows.find(item => item.row === row)?.node;
    if (!target) return null;
    const rect = row.getBoundingClientRect();
    const fraction = (y - rect.top) / rect.height;
    const edge = fraction < 0.5 ? 'before' : 'after';
    const first = fraction < 0.25 ? 'before' : fraction > 0.75 ? 'after' : 'inside';
    const plan = planMove(drag.node, target, first) || planMove(drag.node, target, first === 'inside' ? edge : 'inside');
    return plan && { ...plan, row };
  }
  function startDrag(event, node, grip) {
    if (event.button !== 0 || saving || drag) return;
    drag = { node, grip, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, active: false, ghost: null };
    grip.setPointerCapture(event.pointerId);
  }
  function moveDrag(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) return;
      drag.active = true;
      closeRowMenu();
      rows.find(item => item.node === drag.node)?.row.classList.add('is-drag-source');
      document.body.classList.add('overview-dragging');
      drag.ghost = element('div', 'overview-drag-ghost', drag.node.name);
      document.body.append(drag.ghost);
    }
    event.preventDefault();
    drag.ghost.style.left = event.clientX + 12 + 'px';
    drag.ghost.style.top = event.clientY + 12 + 'px';
    clearDrop();
    const drop = dropAt(event.clientX, event.clientY);
    if (drop && !drop.blocked) drop.row.classList.add('is-drop-' + drop.placement);
  }
  function finishDrag(event, commit) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { node, active, ghost } = drag;
    const drop = commit && active ? dropAt(event.clientX, event.clientY) : null;
    drag = null;
    clearDrop();
    ghost?.remove();
    rows.find(item => item.node === node)?.row.classList.remove('is-drag-source');
    document.body.classList.remove('overview-dragging');
    if (drop?.blocked) message(drop.blocked, true);
    else if (drop) commitMove(node, drop);
  }
  function commitMove(node, plan) {
    if (saving) { message(t('overview.waitForSave'), true); return; }
    void move(node, plan.parent, plan.order).catch(error => message(describeError(error), true));
  }
  function renderName(node, row, ancestors) {
    const tree = element('div', 'overview-tree');
    tree.style.setProperty('--depth', ancestors.length);
    // Every row with rows below it folds, a title included; an archived row starts folded.
    const toggle = node.children.length
      ? actionButton('chevron', t('hierarchy.collapse', { name: node.name }), () => {
        setFolded(node, !isFolded(node));
        updateVisibility();
      }, 'icon-button overview-toggle') : null;
    if (editable(node)) {
      const grip = actionButton('grip', t('overview.reorderRow', { name: node.name }), () => {}, 'icon-button overview-grip');
      grip.title = t('overview.reorder');
      grip.addEventListener('pointerdown', event => startDrag(event, node, grip));
      grip.addEventListener('pointermove', moveDrag, { passive: false });
      grip.addEventListener('pointerup', event => finishDrag(event, true));
      grip.addEventListener('pointercancel', event => finishDrag(event, false));
      grip.addEventListener('keydown', event => {
        if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const siblings = siblingsOf(node);
        const neighbour = siblings[siblings.indexOf(node) + (event.key === 'ArrowUp' ? -1 : 1)];
        const plan = planMove(node, neighbour, event.key === 'ArrowUp' ? 'before' : 'after');
        if (plan) commitMove(node, plan);
      });
      tree.append(grip);
    } else tree.append(element('span', 'overview-grip'));
    tree.append(toggle || element('span', 'overview-toggle'));
    // The colour of a title is the ground of its whole row (constraint title-color).
    if (node.kind === 'Title') paintTitleColor(row, node.record.color);
    const name = element('div', 'overview-name-field');
    if (editable(node)) {
      if (node.kind === 'LanguageRow') name.append(fieldEditor(node, 'languageOptionId', 'select', t('label.language'), languageChoices(node)));
      else name.append(fieldEditor(node, 'name', 'text', t('label.name')));
    } else name.append(element('strong', '', node.name));
    tree.append(name);
    if (node.conflict) {
      // The same field was changed in two places at once. Someone who can edit chooses the value to keep.
      const canSettle = editable(node) && node.conflict.fields?.length;
      const mark = element(canSettle ? 'button' : 'span', 'tag tag-warning' + (canSettle ? ' overview-conflict' : ''), t('overview.conflict'));
      mark.title = t(canSettle ? 'overview.conflictChoose' : 'overview.conflictHint');
      if (canSettle) {
        mark.type = 'button';
        mark.addEventListener('click', () => void settleConflict(node));
      }
      node.conflictMark = mark;
      tree.append(mark);
    }
    if (detailKinds.includes(node.kind)) {
      tree.append(actionButton('eye', t('overview.openDetail', { name: node.name }), () => detail(node), 'icon-button overview-row-button'));
    }
    if (editable(node)) {
      tree.append(actionButton('copy', t(node.children.length ? 'overview.copyWithChildren' : 'overview.copyRow', { name: node.name }),
        () => copyRow(node), 'icon-button overview-row-button'));
    }
    // An archived row, and the rows below it, can be looked at and nothing else; so can every
    // row by a member who only views (Schema v2 constraint member-role).
    if (node.active && canWrite()) {
      const more = actionButton('ellipsis', t('overview.more', { name: node.name }), () => openRowMenu(more, node), 'icon-button overview-row-button');
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-controls', 'overviewRowActions');
      more.setAttribute('aria-expanded', 'false');
      tree.append(more);
    }
    const cell = element('th', 'overview-name');
    cell.scope = 'row';
    cell.append(tree);
    return { cell, toggle };
  }
  // What stands in a cell: the field that is typed into, or the value alone, which is written
  // again after every change (refreshOutputs).
  function cellValue(entry, column) {
    const plain = editorFor(entry.node, column) || element('span', '', displayValue(entry.node, column));
    if (plain.tagName === 'SPAN') entry.outputs.push([plain, column]);
    return plain;
  }
  // The planned dates of a task are typed on the task while its language rows have none, and
  // only shown once they have: the cells change over when a language row gets its first date,
  // or loses its last one.
  function syncTaskDates(entry) {
    if (entry.node.kind !== 'Task') return;
    const typed = editable(entry.node) && !data.datesFromRows(entry.node);
    for (const column of columns.filter(item => data.plannedDates.includes(item.key))) {
      const cell = entry.cells.get(column.key);
      if (!cell || !!cell.querySelector('input') === typed) continue;
      entry.outputs = entry.outputs.filter(([, item]) => item !== column);
      cell.replaceChildren(cellValue(entry, column));
    }
  }
  // The cell a row has in a column: the field that is typed into, or the value alone. before:
  // the cell it goes in front of (the row is being made); without it the cell takes its place
  // in the order of the columns.
  function addCell(entry, column, before = null) {
    const { node, row, cells } = entry;
    const figure = column.metric || (column.custom && data.customType(column.custom) === 'number');
    const cell = element('td', figure ? 'overview-number' : '');
    cell.dataset.column = column.key;
    const plain = cellValue(entry, column);
    paintStatus(plain, node, column);
    cell.append(plain);
    if (node.kind === 'LanguageRow' && editable(node) && (column.key === 'bug' || breakdownKeys.includes(column.key))) {
      const button = element('button', 'overview-breakdown-button');
      button.type = 'button';
      button.title = t('overview.breakdownEdit');
      button.setAttribute('aria-label', t('overview.breakdownEditFor', { label: heading(column), name: node.name }));
      button.addEventListener('click', () => openBreakdown(node));
      cell.append(button);
      entry.breakdown.push({ button, column, plain });
    }
    let next = before;
    if (!next) {
      next = entry.chart;
      for (let at = columns.indexOf(column) + 1; at < columns.length; at++) {
        const later = cells.get(columns[at].key);
        if (later) { next = later; break; }
      }
    }
    row.insertBefore(cell, next);
    cells.set(column.key, cell);
    if (column.field === 'currentProposedTotal') entry.total = node.editors.find(({ field }) => field === 'currentProposedTotal')?.control;
  }
  function renderRow(node, ancestors) {
    node.editors = [];
    nodesById.set(node.id, node);
    const row = element('tr', 'overview-row' + (node.active ? '' : ' is-archived') + (chosen.has(node.id) ? ' is-chosen' : ''));
    row.dataset.kind = node.kind;
    row.dataset.recordId = node.record.id;
    const { cell, toggle } = renderName(node, row, ancestors);
    row.append(cell);
    // The time chart draws the bar of the row here; the cell is shown in that view only.
    const chart = element('td', 'gantt-cell');
    chart.hidden = true;
    row.append(chart);
    const entry = { node, ancestors, row, toggle, cells: new Map([['name', cell]]), outputs: [], breakdown: [], total: null, chart };
    // The cell of a column is made when the column is shown (here, or later in renderColumns).
    // Two thirds of the columns are not chosen as a rule, and making their cells for every row
    // was most of the time the list took to come up (2026-11-21).
    for (const column of columns.slice(1)) if (isShown(column)) addCell(entry, column, chart);
    paintUpdates(entry);
    paintAdjustment(entry);
    syncBreakdown(entry);
    rows.push(entry);
    host.append(row);
    for (const child of node.children) renderRow(child, [...ancestors, node.id]);
  }
  const normalized = value => value.trim().toLocaleLowerCase(locale);
  // What is searched for, and the rows that are found with the rows above them.
  function found() {
    const query = normalized(search.value);
    const matches = new Set();
    for (const { node, ancestors } of rows) {
      if (node.path.some(name => normalized(name).includes(query))) {
        matches.add(node.id);
        for (const id of ancestors) matches.add(id);
      }
    }
    return { query, matches };
  }
  // ---- folding the whole list (Schema v2 constraint overview-fold) -------------------------------
  // The heading of the names folds all the rows at once: the arrow closes everything down to the
  // titles or opens it again, and each name of a level shows the rows down to that level. A row
  // can still be opened and closed on its own afterwards. Archived rows stay folded.
  const levels = ['Title', 'Version', 'Task', 'LanguageRow'];
  let foldHeading = null;
  const foldedAt = (node, level) => !!node.record.archivedAt || levels.indexOf(node.kind) >= level;
  function foldTo(level) {
    for (const { node } of rows) if (node.children.length) setFolded(node, foldedAt(node, level));
    updateVisibility();
  }
  function nameHeading(cell) {
    const all = actionButton('chevron', '', () => foldTo(roots.every(root => !root.children.length || isFolded(root)) ? levels.length - 1 : 0),
      'icon-button overview-toggle');
    const marks = levels.map((kind, level) => {
      const label = kindLabel(kind);
      const button = element('button', 'overview-level', label);
      button.type = 'button';
      button.title = t('hierarchy.showTo', { label });
      button.addEventListener('click', () => foldTo(level));
      return button;
    });
    const line = element('div', 'overview-levels');
    line.append(all, ...marks.flatMap((mark, at) => at ? [element('span', '', '/'), mark] : [mark]));
    cell.replaceChildren(line);
    foldHeading = { all, marks };
  }
  // Which level the list is open down to now; none is marked when rows were opened one by one.
  function paintLevels(query) {
    if (!foldHeading) return;
    const parents = rows.map(({ node }) => node).filter(node => node.children.length);
    const closed = !query && roots.every(root => !root.children.length || isFolded(root));
    let level = levels.length - 1;
    while (level >= 0 && !parents.every(node => isFolded(node) === foldedAt(node, level))) level--;
    foldHeading.marks.forEach((mark, at) => {
      mark.disabled = !!query;
      mark.setAttribute('aria-pressed', String(!query && at === level));
    });
    const { all } = foldHeading;
    all.disabled = !!query;
    all.setAttribute('aria-expanded', String(!closed));
    all.title = t(closed ? 'hierarchy.openAll' : 'hierarchy.foldAll');
    all.setAttribute('aria-label', all.title);
  }
  function updateVisibility() {
    if (!ready) return;
    const { query, matches } = found();
    paintLevels(query);
    for (const { node, ancestors, row, toggle } of rows) {
      row.hidden = !matches.has(node.id) || (!query && ancestors.some(id => isFolded(nodesById.get(id)))) ||
        (view === 'gantt' && !node.active);
      if (toggle) {
        const expanded = !!query || !isFolded(node);
        toggle.disabled = !!query;
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.setAttribute('aria-label', t(expanded ? 'hierarchy.collapse' : 'hierarchy.expand', { name: node.name }));
      }
    }
    // The board, the chart and the cards show the rows in use; archived ones stay in the list.
    const shown = rows.filter(item => matches.has(item.node.id) && item.node.active).map(item => item.node);
    table.hidden = !matches.size;
    $('overviewExport').disabled = !matches.size;
    $('overviewList').hidden = !inTable();
    $('overviewAlternate').hidden = inTable() || !matches.size;
    cardControls.hidden = view !== 'cards' || !matches.size;
    empty.hidden = matches.size > 0;
    if (!matches.size) setNotice(query ? 'hierarchy.noMatch' : 'common.noTitle');
    else if (view === 'hours') hoursView.render();
    else if (view === 'members') memberView.render();
    else if (!inTable()) views.render(view, shown);
  }
  // The list shows the chosen columns. The time chart is the same table with the name column
  // and, in place of the others, one column that holds the bars.
  function renderColumns() {
    const charting = view === 'gantt';
    const chart = charting ? gantt.layout() : null;
    const visible = columns.filter(column => charting ? column.key === 'name' : isShown(column));
    const cols = visible.map(column => {
      const col = element('col');
      col.style.width = column.width + 'px';
      return col;
    });
    if (chart) {
      const col = element('col');
      col.style.width = chart.width + 'px';
      cols.push(col);
    }
    $('overviewColgroup').replaceChildren(...cols);
    table.classList.toggle('is-gantt', charting);
    table.style.setProperty('--gantt-cell-width', chart ? chart.cellWidth + 'px' : '');
    const issues = visible.filter(column => column.issue);
    const top = element('tr');
    const bottom = element('tr');
    for (const column of visible) {
      const cell = element('th', column.key === 'name' ? 'overview-name' : '', column.label);
      if (column.key === 'name') nameHeading(cell);
      cell.scope = 'col';
      cell.style.width = column.width + 'px';
      cell.dataset.column = column.key;
      if (column.custom && column.titleName) cell.title = t('custom.nameInTitle', { name: column.custom.name, title: column.titleName });
      if (column.issue) {
        if (!bottom.children.length) {
          const group = element('th', 'overview-issue-group', t('overview.issues'));
          group.colSpan = issues.length;
          top.append(group);
        }
        bottom.append(cell);
      } else {
        if (issues.length) cell.rowSpan = 2;
        top.append(cell);
      }
    }
    if (chart) top.append(chart.head);
    head.replaceChildren(...(issues.length ? [top, bottom] : [top]));
    table.firstElementChild.style.minWidth = visible.reduce((sum, column) => sum + column.width, 0) + (chart ? chart.width : 0) + 'px';
    const shownKeys = new Set(visible.map(column => column.key));
    // A column that is shown for the first time gets its cells now (addCell).
    const wanted = charting ? [] : visible.filter(column => column.key !== 'name');
    for (const row of rows) {
      let made = false;
      for (const column of wanted) {
        if (row.cells.has(column.key)) continue;
        addCell(row, column);
        made = true;
      }
      if (made) {
        syncBreakdown(row);
        paintAdjustment(row);
      }
      for (const [key, cell] of row.cells) cell.hidden = !shownKeys.has(key);
      row.chart.hidden = !charting;
      // A dot of an unseen update moves to the name when its own column is not shown.
      paintUpdates(row);
    }
    for (const group of fieldsets) {
      for (const item of group.options) item.box.checked = isShown(item.column);
    }
    $('overviewColumnCount').textContent = t('overview.columnCount',
      { selected: columns.filter(column => column.key !== 'name' && isShown(column)).length, total: columns.length - 1 });
    paintLevels(normalized(search.value));
  }
  // ---- the list as an Excel file (Schema v2 constraint overview-export) --------------------------
  // The rows that are found, in their order, and the columns that are shown. The names stand in a
  // column for each level, with the names of the rows above on every line, so that the file can be
  // filtered. Figures are numbers and dates are dates. The rows fold as they do in the list, and
  // are folded as they are now; nothing is left out because it is folded.
  const excelLook = { heading: 'E9EEF8', title: 'EEF2FB', quiet: '8A93A1' };
  const excelNumber = value => Number.isInteger(value) ? '#,##0' : '#,##0.0#';
  function excelCell(node, column) {
    const shown = displayValue(node, column);
    if (shown === dash) return null;
    if (column.custom) {
      const value = data.customValue(node, column.custom);
      const type = data.customType(column.custom);
      if (type === 'date') return { date: value };
      return type === 'number' ? { number: value, format: Number.isInteger(value) ? '#,##0' : '#,##0.0#####' } : { text: shown };
    }
    if (column.key === 'updatedAt') return { date: node.record.updatedAt.slice(0, 10) };
    if (column.editor === 'date') return { date: data.dateOf(node, column.field) };
    const value = column.metric && column.key !== 'progressCompletedCount' ? node.metrics[column.key] : null;
    if (typeof value !== 'number') return { text: shown };
    const number = Math.round((column.key === 'actualMinutes' ? value / 60 : value) * 100) / 100;
    if (column.key !== 'budget') return { number, format: excelNumber(number) };
    // An amount that is not confirmed, or not complete, says so beside the number, as in the list.
    const { budgetIsEstimate, budgetIsPartial } = node.metrics;
    const key = budgetIsPartial ? (budgetIsEstimate ? 'overview.budgetPartialEstimate' : 'overview.budgetPartial') : budgetIsEstimate ? 'overview.budgetEstimate' : '';
    return { number, format: excelNumber(number) + (key ? `"${t(key, { amount: '' })}"` : '') };
  }
  async function exportExcel() {
    const { query, matches } = found();
    const shown = columns.filter(column => column.key !== 'name' && isShown(column));
    const centered = column => ['status', 'progressCompletedCount', 'completionCheck', 'progressHealth'].includes(column.key) ||
      (column.custom && data.customType(column.custom) === 'choice');
    const look = { bold: true, fill: excelLook.heading, wrap: true, align: 'center' };
    const lines = rows.filter(({ node }) => matches.has(node.id)).map(({ node, ancestors }) => {
      const base = { ...(node.kind === 'Title' ? { fill: excelLook.title, bold: true } : {}), ...(node.active ? {} : { color: excelLook.quiet }) };
      const names = levels.map((kind, at) => {
        const own = node.path.length - 1 === at;
        return { text: node.path[at] ?? '', style: own ? { ...base, ...(node.kind === 'Version' ? { bold: true } : {}) } : { ...base, bold: false, color: excelLook.quiet } };
      });
      const cells = shown.map(column => {
        const { format, ...cell } = excelCell(node, column) || {};
        const style = { ...base, ...(format ? { format } : cell.date ? { format: 'yyyy/mm/dd', align: 'center' } : centered(column) ? { align: 'center' } : {}) };
        return { ...cell, style };
      });
      return { cells: [...names, ...cells], level: ancestors.length, folded: !query && node.children.length > 0 && isFolded(node),
        hidden: !query && ancestors.some(id => isFolded(nodesById.get(id))) };
    });
    // A column is as wide as the widest of its values (a number that does not fit shows as ####),
    // within reason for long texts; a character of full width takes the room of two.
    const room = text => [...String(text)].reduce((sum, char) => sum + (char > 'ÿ' ? 2 : 1), 0) * 1.1 + 2;
    const widest = (least, texts) => Math.ceil(Math.min(48, texts.reduce((width, text) => Math.max(width, room(text)), least)));
    const listed = rows.filter(({ node }) => matches.has(node.id)).map(({ node }) => node);
    const bytes = await window.FlowDeskXlsxWrite.build({ name: t('nav.titles'), frozen: levels.length,
      widths: [...levels.map((kind, at) => widest(12, listed.map(node => node.path[at] ?? ''))),
        ...shown.map(column => widest(Math.max(10, column.width / 8), listed.map(node => displayValue(node, column))))],
      heading: [...levels.map(kindLabel), ...shown.map(heading)].map(text => ({ text, style: look })), rows: lines });
    const scope = roots.length === 1 ? roots[0].name : '';
    const name = [t('nav.titles'), localDateKey(new Date()), scope].filter(Boolean).join('_').replace(/[\\/:*?"<>|\s]+/g, '_') + '.xlsx';
    saveExcel(bytes, name);
  }
  // Hands a workbook to the browser as a file to keep.
  function saveExcel(bytes, name) {
    const link = element('a');
    link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    message(t('overview.exported', { name }));
  }
  // Which custom columns this browser hides. Unlike the fixed columns, a custom column is shown
  // until it is hidden, so a column someone adds appears for everyone.
  function hideCustom(key, hidden) {
    hiddenCustom[hidden ? 'add' : 'delete'](key);
    window.FlowDeskViewSettings.write('hiddenCustomColumns', [...hiddenCustom]);
  }
  function showAllCustom() {
    for (const key of [...hiddenCustom]) hideCustom(key, false);
  }
  // The group of custom columns in the column picker: each with a box to show or hide it (and the
  // mark of its dates), and the buttons that change or delete it; below them the button that adds one.
  function renderCustomOptions() {
    const fieldset = customFieldset || element('fieldset', 'custom-columns');
    fieldset.replaceChildren(element('legend', '', t('custom.group')));
    const several = roots.length > 1;
    const options = columns.filter(column => column.custom).map(column => {
      const row = element('div', 'custom-column-row');
      const label = element('label');
      const box = element('input');
      box.type = 'checkbox';
      box.checked = isShown(column);
      box.addEventListener('change', () => { hideCustom(column.key, !box.checked); renderColumns(); });
      const { name } = column.custom;
      const shown = several && column.titleName ? t('custom.nameInTitle', { name, title: column.titleName }) : name;
      label.append(box, ...(data.customType(column.custom) === 'date' ? [customChip(column.custom)] : []), element('span', '', shown));
      row.append(label);
      // Showing and hiding a column is everyone's own choice; changing the columns is editing.
      if (canChangeColumn(column.custom)) {
        row.append(actionButton('pencil', t('custom.edit', { name: shown }), () => openCustomColumn(column.custom), 'icon-button overview-row-button'),
          actionButton('trash', t('custom.deleteNamed', { name: shown }), () => deleteCustomColumn(column.custom), 'icon-button overview-row-button'));
      }
      fieldset.append(row);
      return { column, label: row, box };
    });
    if (canWrite()) {
      const add = element('button', 'text-button custom-add', t('custom.add'));
      add.type = 'button';
      add.addEventListener('click', () => openCustomColumn(null));
      fieldset.append(add);
    }
    // With no column to show and none to add, the group has nothing to offer.
    fieldset.hidden = !options.length && !canWrite();
    if (!customFieldset) {
      customFieldset = fieldset;
      $('overviewColumnOptions').append(fieldset);
    }
    fieldsets = fieldsets.filter(group => group.fieldset !== fieldset).concat({ fieldset, options, keep: true });
  }
  function setColumns(keys) {
    selected = new Set(columns.filter(column => column.key === 'name' || keys.includes(column.key)).map(column => column.key));
    window.FlowDeskViewSettings.write('overviewColumns', [...selected]);
    renderColumns();
  }
  // The columns chosen in this browser. A choice saved by an earlier version is taken over once.
  function savedColumns() {
    const read = key => {
      const value = JSON.parse(window.localStorage.getItem(key));
      return Array.isArray(value) ? value : null;
    };
    try {
      const current = window.FlowDeskViewSettings.read('overviewColumns');
      if (current) return current;
      let earlier = read('flowdesk-overview-original-columns-v3');
      if (!earlier) {
        earlier = read('flowdesk-overview-original-columns-v2');
        if (!earlier) {
          earlier = read('flowdesk-overview-original-columns-v1');
          if (earlier?.includes('progress')) earlier.push('completedCount');
          if (earlier?.includes('owner')) earlier.push('leader');
        }
        if (earlier?.includes('budget')) earlier.push('revisedBudget');
      }
      return earlier && earlier.map(key => renamedColumns[key] ?? key);
    } catch { return null; /* Start with the reference defaults. */ }
  }
  function configure(schema) {
    schemaEntities = schema.entities;
    const statusType = schema.entities.LanguageRow.fields.find(field => field.key === 'status')?.type || '';
    const declared = statusType.split('|').map(value => value.trim()).filter(value => Object.hasOwn(statuses, value));
    if (declared.length) taskStates = declared;
    // The columns of amounts are there for those who read amounts (constraint member-money).
    baseColumns = data.columns(t, schema).filter(column => canSeeMoney() || !['budget', 'revisedBudget', 'actualCost'].includes(column.key));
    columns = baseColumns;
    defaults = columns.filter(column => !column.optional).map(column => column.key);
    const preferred = savedColumns();
    hiddenCustom = new Set(window.FlowDeskViewSettings.read('hiddenCustomColumns') || []);
    const host = $('overviewColumnOptions');
    host.replaceChildren();
    fieldsets = [];
    customFieldset = null;
    const groups = [
      'feedback', 'work', 'schedule', 'dates', 'planning', 'checks', 'bugReasons',
      'hpSubmit', 'hpFix', 'hpReasons', 'notes'
    ];
    for (const group of groups) {
      const fieldset = element('fieldset');
      const options = [];
      fieldset.append(element('legend', '', t('overview.group.' + group)));
      for (const column of columns.filter(item => item.group === group)) {
        const label = element('label');
        const box = element('input');
        box.type = 'checkbox';
        label.append(box, element('span', '', heading(column)));
        fieldset.append(label);
        options.push({ column, label, box });
        box.addEventListener('change', () => {
          if (box.checked) selected.add(column.key);
          else selected.delete(column.key);
          setColumns([...selected]);
        });
      }
      if (options.length) { host.append(fieldset); fieldsets.push({ fieldset, options }); }
    }
    renderCustomOptions();
    setColumns(preferred || defaults);
  }
  function renderList() {
    closeRowMenu();
    host.replaceChildren();
    rows = [];
    nodesById.clear();
    for (const root of roots) renderRow(root, []);
    renderColumns();
    updateVisibility();
    gantt.draw();
  }
  function clear() {
    ready = false;
    roots = [];
    rows = [];
    host.replaceChildren();
    table.hidden = true;
    $('overviewAlternate').hidden = true;
    closeRowMenu();
    if (detailDrawer.open) detailDrawer.close();
    if (breakdownDialog.open) breakdownDialog.close();
    if (deleteDialog.open) deleteDialog.close();
    hoursView.setData({ work: [], indirectWork: [], places: { rows: new Map(), titles: new Map() }, members });
    memberView.setData({ roots: [], work: [], days: [], members });
  }
  function setRows(branches, context) {
    // Rows that are read again take the place of the ones on screen in one step, and the list
    // stays where it was scrolled to.
    const place = { top: table.scrollTop, left: table.scrollLeft, page: window.scrollY };
    clear();
    roots = branches;
    work = context.work;
    members = context.members;
    languages = context.languages;
    rates = context.rates;
    assignments = context.assignments;
    budgets = context.budgets;
    recalculate = data.prepare(roots, work, rates, assignments, budgets, localDateKey(new Date()), context.recordedWork);
    recalculate();
    // The custom columns of the titles shown and those for every title, and what the rows hold in them.
    customColumns = (context.customColumns || []).filter(column => !column.deletedAt &&
      (!column.titleId || roots.some(root => sameId(root.record.id, column.titleId))));
    columns = [...baseColumns, ...data.customColumns(customColumns)];
    // Two titles may each have a column of the same name; those are told apart by their title.
    for (const column of columns.filter(item => item.custom)) {
      const title = roots.find(root => sameId(root.record.id, column.custom.titleId));
      column.titleName = title ? title.name : '';
      const shared = customColumns.some(other => other !== column.custom && other.name === column.custom.name);
      if (shared && title) column.label = t('custom.nameInTitle', { name: column.custom.name, title: title.name });
    }
    const valuesByRow = data.customValues(customColumns, context.customValues || []);
    const attach = node => {
      node.customValues = valuesByRow.get(node.id) || new Map();
      node.children.forEach(attach);
    };
    roots.forEach(attach);
    renderCustomOptions();
    // The work-hours records also count indirect work and the work on archived rows.
    hoursView.setData({ work, indirectWork: context.indirectWork, places: context.places, members, days: context.rowDays || [] });
    // The rows of a member count what the rows measured day by day, and the hours the member worked.
    memberView.setData({ roots, work, days: context.rowDays || [], members });
    ready = true;
    renderList();
    // Rows that are no longer there are no longer chosen.
    for (const id of [...chosen]) if (!nodesById.has(id)) chosen.delete(id);
    paintChosen();
    table.scrollTop = place.top;
    if (place.left) table.scrollLeft = place.left;
    if (window.scrollY !== place.page) window.scrollTo(0, place.page);
  }
  function focusRow(id) {
    const item = rows.find(({ node }) => node.record.id === id);
    if (!item) return;
    for (const ancestor of item.ancestors) setFolded(nodesById.get(ancestor), false);
    updateVisibility();
    if (!item.row.hidden) {
      item.row.tabIndex = -1;
      item.row.focus();
    }
  }
  // The top bar spells out as much as fits. It is measured, not tied to a screen width, because
  // the views put different things there. data-fit on the bar: 0 everything in full; 1 only the
  // chosen tab keeps its name and the buttons keep their icons; 2 the tabs become one menu;
  // 3 that menu and the column button keep only their icons; 4 the controls of the view (work
  // hours, time chart, cards) move into a panel under the bar. The bar is one line at every width.
  const topbar = $('appTopbar');
  const toolbar = $('overviewToolbar');
  const toolbarEnd = toolbar.querySelector('.overview-controls');
  const hoursControls = $('overviewHoursControls');
  const viewControls = [hoursControls, $('overviewMemberControls'), $('overviewGanttBar'), cardControls];
  const shownControls = () => viewControls.find(part => !part.hidden);
  const viewSwitch = $('overviewViewSwitch');
  const viewMenu = $('overviewViewMenu');
  const tabList = $('overviewViewTabs');
  const tabLabel = tab => tab.querySelector('span').textContent;
  function closeViewMenu(focus = false) {
    if (!tabList.classList.contains('is-open')) return;
    tabList.classList.remove('is-open');
    viewMenu.setAttribute('aria-expanded', 'false');
    if (focus) viewMenu.focus();
  }
  function openViewMenu() {
    tabList.classList.add('is-open');
    viewMenu.setAttribute('aria-expanded', 'true');
    tabs.find(tab => tab.getAttribute('aria-selected') === 'true')?.focus();
  }
  // At step 4 the controls of the view are a panel under the bar, and this button opens it.
  const controlsToggle = $('overviewControlsToggle');
  function setControlsOpen(open, focus = false) {
    const controls = shownControls();
    const shown = open && !!controls && !controlsToggle.hidden;
    for (const part of viewControls) part.classList.toggle('is-open', shown && part === controls);
    controlsToggle.setAttribute('aria-expanded', String(shown));
    if (focus) controlsToggle.focus();
  }
  const controlsOpen = () => viewControls.some(part => part.classList.contains('is-open'));
  // Whether the bar holds everything at this step: the view tabs, the controls of the view (or
  // the button that opens them) and the buttons at the end.
  function toolbarFits(level) {
    const controls = shownControls();
    const paneled = level === '4' && !!controls;
    controlsToggle.hidden = !paneled;
    const parts = [viewSwitch, ...(paneled ? [controlsToggle] : controls ? [controls] : []), toolbarEnd];
    const gap = parseFloat(getComputedStyle(toolbar).columnGap) || 0;
    const needed = parts.reduce((sum, part) => sum + part.getBoundingClientRect().width, 0) + gap * (parts.length - 1);
    return needed <= toolbar.clientWidth + 0.5;
  }
  function fitToolbar() {
    if (toolbar.hidden || !toolbar.clientWidth) return;
    const open = controlsOpen();
    toolbar.classList.add('is-measuring');
    // The last step is taken when nothing before it fits; with no controls of the view it is step 3.
    for (const level of ['0', '1', '2', '3', '4']) {
      topbar.dataset.fit = level;
      if (toolbarFits(level)) break;
    }
    toolbar.classList.remove('is-measuring');
    const level = topbar.dataset.fit;
    // A name that is no longer on screen moves to the tooltip.
    for (const tab of tabs) tab.title = level === '1' && tab.getAttribute('aria-selected') !== 'true' ? tabLabel(tab) : '';
    $('titleNew').title = level === '0' ? '' : t('overview.new');
    $('overviewExport').title = level === '0' ? '' : t('overview.exportExcel');
    picker.querySelector('summary').title = level === '0' ? '' : t('overview.columns');
    viewMenu.title = level >= '3' ? viewMenu.querySelector('span').textContent : '';
    if (level < '2') closeViewMenu();
    // A panel that was open stays open while the controls are still in a panel.
    setControlsOpen(open);
  }
  let fitFrame = 0;
  const queueFit = () => {
    cancelAnimationFrame(fitFrame);
    fitFrame = requestAnimationFrame(fitToolbar);
  };
  function setView(next) {
    view = next;
    for (const tab of tabs) {
      const active = tab.dataset.overviewTab === view;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      if (active) {
        $(inTable() ? 'overviewList' : 'overviewAlternate').setAttribute('aria-labelledby', tab.id);
        viewMenu.querySelector('use').setAttribute('href', tab.querySelector('use').getAttribute('href'));
        viewMenu.querySelector('span').textContent = tabLabel(tab);
        viewMenu.setAttribute('aria-label', t('overview.viewMenu', { view: tabLabel(tab) }));
      }
    }
    closeViewMenu(tabList.contains(document.activeElement));
    setControlsOpen(false);
    picker.hidden = next !== 'list';
    // The list and the table by member are saved as Excel files (constraint overview-export).
    $('overviewExport').hidden = next !== 'list' && next !== 'members';
    picker.open = false;
    hoursView.setActive(next === 'hours');
    memberView.setActive(next === 'members');
    gantt.setActive(next === 'gantt');
    closeRowMenu();
    renderColumns();
    updateVisibility();
    gantt.draw();
    fitToolbar();
  }
  // From the other views: a version or language row opens its detail; a title or task, which
  // has none, is shown in the list.
  function openNode(node) {
    if (detailKinds.includes(node.kind)) { detail(node); return; }
    setView('list');
    focusRow(node.record.id);
  }
  const views = window.createFlowDeskOverviewViews({ t, element, icon, statuses, taskStates: () => taskStates, locale, memberName,
    detail: openNode, canEdit: editable, save: applyEdit, saveMany: applyEditMany, isChosen, choose, create: openCreate, canCreate: canWrite,
    message, describeError, host: $('overviewAlternate'), controls: cardControls });
  // Choosing rows of the list (constraint bulk-change): Ctrl or Shift and a click anywhere on a row.
  const choosing = event => view === 'list' && event.button === 0 && (event.ctrlKey || event.metaKey || event.shiftKey);
  host.addEventListener('mousedown', event => {
    // Not into the field under the pointer, and no text marked from the last click to this one.
    if (choosing(event) && event.target.closest?.('tr.overview-row')) event.preventDefault();
  }, true);
  host.addEventListener('click', event => {
    const row = event.target.closest?.('tr.overview-row');
    const entry = row && rows.find(item => item.row === row);
    if (!entry) return;
    if (choosing(event)) {
      event.preventDefault();
      event.stopPropagation();
      choose(entry.node, event.shiftKey);
    } else if (view === 'list' && chosen.size && !chosen.has(entry.node.id)) clearChosen();
  }, true);
  $('overviewChosen').addEventListener('click', clearChosen);
  $('overviewExport').addEventListener('click', () => {
    const saved = view === 'members' ? memberView.excel().then(file => { if (file) saveExcel(file.bytes, file.name); }) : exportExcel();
    void saved.catch(error => message(describeError(error), true));
  });
  // Esc lets the choice go, unless it is pressed in a field (there it belongs to the field) or a dialog is open.
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !chosen.size || document.querySelector('dialog[open]')) return;
    if (event.target instanceof HTMLElement && event.target.matches('input, select, textarea')) return;
    clearChosen();
  });
  const hoursView = window.createFlowDeskHoursView({ t, locale, element, icon, formatMinutes, localDateKey, memberName,
    host: $('overviewAlternate') });
  // The rows of one member in a month or a week (constraint overview-by-member).
  const memberView = window.createFlowDeskMemberView({ t, locale, element, icon, localDateKey, memberName, host: $('overviewAlternate'),
    controls: $('overviewMemberControls'), currentMember, open: openNode, kindLabel,
    // The table by member can be saved while it has rows.
    drawn: has => { if (view === 'members') $('overviewExport').disabled = !has; } });
  // A bar opens the detail of its version or language row; a task has none.
  const gantt = window.createFlowDeskGantt({ t, locale, element, icon, localDateKey, toolbar: $('overviewGanttBar'), scroller: table,
    entries: () => rows, canEdit: editable, marksOf, save: applyEdit, saveMarks, message, describeError,
    datesOf: node => Object.fromEntries(data.plannedDates.map(key => [key, data.dateOf(node, key)])), datesFixed: data.datesFromRows,
    open: node => { if (detailKinds.includes(node.kind)) detail(node); },
    relayout: () => { renderColumns(); gantt.draw(); } });
  for (const tab of tabs) {
    tab.addEventListener('click', () => setView(tab.dataset.overviewTab));
    tab.addEventListener('keydown', event => {
      const index = tabs.indexOf(tab);
      // As a menu the tabs run downwards, and moving along them only moves the focus: the view
      // changes when one is chosen. Side by side, moving to a tab shows its view at once.
      const menu = tabList.classList.contains('is-open');
      if (menu && event.key === 'Escape') {
        event.preventDefault();
        closeViewMenu(true);
        return;
      }
      const after = (index + 1) % tabs.length;
      const before = (index + tabs.length - 1) % tabs.length;
      const next = { ArrowRight: after, ArrowLeft: before, ...(menu ? { ArrowDown: after, ArrowUp: before } : {}),
        Home: 0, End: tabs.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      tabs[next].focus();
      if (!menu) setView(tabs[next].dataset.overviewTab);
    });
  }
  viewMenu.addEventListener('click', () => {
    if (tabList.classList.contains('is-open')) closeViewMenu();
    else openViewMenu();
  });
  viewMenu.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' || tabList.classList.contains('is-open')) return;
    event.preventDefault();
    openViewMenu();
  });
  document.addEventListener('pointerdown', event => { if (!viewSwitch.contains(event.target)) closeViewMenu(); });
  controlsToggle.addEventListener('click', () => setControlsOpen(!controlsOpen()));
  if (window.ResizeObserver) {
    const watcher = new ResizeObserver(queueFit);
    for (const part of [toolbar, ...viewControls, toolbarEnd]) watcher.observe(part);
  } else window.addEventListener('resize', queueFit);
  $('overviewResetColumns').addEventListener('click', () => { showAllCustom(); setColumns(defaults); });
  $('customColumnForm').addEventListener('submit', submitCustomColumn);
  $('customColumnKind').addEventListener('change', showKindFields);
  $('customColumnChoiceAdd').addEventListener('click', () => addChoice().focus());
  $('customColumnCancel').addEventListener('click', () => { if (!saving) customColumnDialog.close(); });
  $('customColumnDelete').addEventListener('click', () => { if (customDraft?.column) deleteCustomColumn(customDraft.column); });
  customColumnDialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  customColumnDialog.addEventListener('close', () => {
    const draft = customDraft;
    customDraft = null;
    if (draft?.stale) reloadColumns(draft);
  });
  $('overviewDetailEdit').addEventListener('click', () => {
    if (!saving && openDetail && editable(openDetail)) detail(openDetail, true);
  });
  $('overviewDetailCancel').addEventListener('click', () => { if (openDetail && !saving) detail(openDetail); });
  $('mergeCancel').addEventListener('click', () => mergeDialog.close());
  $('breakdownCancel').addEventListener('click', () => breakdownDialog.close());
  breakdownDialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  $('deleteCancel').addEventListener('click', () => deleteDialog.close());
  $('deleteForm').addEventListener('submit', submitDelete);
  deleteDialog.addEventListener('cancel', event => { if ($('deleteConfirm').disabled) event.preventDefault(); });
  deleteDialog.addEventListener('close', () => { deleteTarget = null; });
  $('overviewDetailForm').addEventListener('submit', saveDetail);
  $('overviewDetailClose').addEventListener('click', () => { if (canCloseDetail()) detailDrawer.close(); });
  detailDrawer.addEventListener('click', event => { if (event.target === detailDrawer && canCloseDetail()) detailDrawer.close(); });
  detailDrawer.addEventListener('cancel', event => { if (!canCloseDetail()) event.preventDefault(); });
  detailDrawer.addEventListener('close', () => {
    // The event arrives after the drawer has closed; by then it may show another row already.
    if (detailDrawer.open) return;
    openDetail = null;
    detailOutputs = [];
    detailInputs = null;
  });
  $('overviewAllColumns').addEventListener('click', () => { showAllCustom(); setColumns(columns.map(column => column.key)); });
  columnSearch.addEventListener('input', () => {
    const query = normalized(columnSearch.value);
    for (const group of fieldsets) {
      for (const option of group.options) option.label.hidden = !normalized(heading(option.column)).includes(query);
      // The group of custom columns stays while nothing is searched for: it holds the button that adds one.
      group.fieldset.hidden = (!group.keep || !!query) && group.options.every(option => option.label.hidden);
    }
  });
  search.addEventListener('input', () => {
    if ((view === 'hours' || view === 'members') && search.value.trim()) setView('list');
    else updateVisibility();
  });
  table.addEventListener('scroll', () => closeRowMenu(), { passive: true });
  window.addEventListener('resize', () => closeRowMenu());
  rowMenu.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const items = [...rowMenu.querySelectorAll('[role^="menuitem"]')];
    const index = items.indexOf(document.activeElement);
    items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  });
  document.addEventListener('click', event => {
    if (picker.open && !picker.contains(event.target)) picker.open = false;
    // An item that opened another menu in place of its own (the colours of a title) is no longer
    // in the page when the click arrives here; that click was inside.
    if (rowAnchor && event.target.isConnected && !rowAnchor.contains(event.target) &&
        !rowMenu.contains(event.target)) closeRowMenu();
    // The panel of the view's controls closes on a click elsewhere. A control that redrew itself
    // is no longer in the page when the click arrives here; that click was inside.
    if (controlsOpen() && event.target.isConnected && !shownControls()?.contains(event.target) &&
        !controlsToggle.contains(event.target)) setControlsOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (rowAnchor) closeRowMenu(true);
    else if (picker.open) { picker.open = false; picker.querySelector('summary').focus(); }
    else if (controlsOpen()) setControlsOpen(false, true);
    else return;
    event.preventDefault();
  });
  return { configure, clear, setNotice, setRows, focusRow, refreshUpdates,
    reset: () => { clear(); collapsed.clear(); unfolded.clear(); search.value = ''; setView('list'); } };
};
