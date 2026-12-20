'use strict';

window.createFlowDeskHierarchyBatch = function createFlowDeskHierarchyBatch({
  t, element, icon, forms, run, isBusy, createRecord, findRecord, refresh, describeError, uiError
}) {
  const $ = id => document.getElementById(id);
  const drawer = $('hierarchyBatchDrawer');
  const form = $('hierarchyBatchForm');
  const picker = $('overviewCreateParent');
  const host = $('batchRows');
  const feedback = $('batchFeedback');
  const children = { Title: 'Version', Version: 'Task', Task: 'LanguageRow' };
  let rows = [];
  let context = { workspaceId: '', memberId: '', targets: [], languages: [] };
  let saving = false;

  function show(text, error = false) {
    feedback.textContent = text;
    feedback.className = 'status' + (error ? ' error' : '');
    feedback.hidden = false;
  }
  function orderedRows() {
    const result = [];
    function append(parent) {
      for (const row of rows) {
        if (row.parent !== parent) continue;
        result.push(row);
        append(row);
      }
    }
    append(null);
    return result;
  }
  function add(parent = null) {
    if (saving || isBusy() || !context.memberId) return;
    const target = parent ? null : context.targets.find(({ action }) => action.parent.id === picker.value);
    if (!parent && picker.value && !target) return;
    const entity = parent ? children[parent.entity] : (target?.action.entity || 'Title');
    if (!entity) return;
    const row = {
      id: crypto.randomUUID(), parent, entity,
      externalParentId: target?.action.parent.id,
      externalPath: target?.node.path.join(t('format.pathSeparator')),
      titleId: parent ? (parent.entity === 'Title' ? parent.id : parent.titleId) : (target?.action.titleId || ''),
      depth: parent ? parent.depth + 1 : 0,
      value: '', saved: false, attempt: null
    };
    rows.push(row);
    render()?.get(row)?.focus();
  }
  function remove(row) {
    if (saving || isBusy()) return;
    const removed = new Set([row]);
    for (const candidate of orderedRows()) {
      if (removed.has(candidate.parent)) removed.add(candidate);
    }
    if ([...removed].some(item => item.saved || item.attempt)) return;
    rows = rows.filter(item => !removed.has(item));
    render();
    $('batchAddRow').focus();
  }
  function button(symbol, label, onClick) {
    const control = element('button', 'icon-button');
    control.type = 'button';
    control.disabled = saving;
    control.title = label;
    control.setAttribute('aria-label', label);
    control.append(icon(symbol));
    control.addEventListener('click', onClick);
    return control;
  }
  function render() {
    const ordered = orderedRows();
    const saved = ordered.filter(row => row.saved).length;
    const pending = ordered.length - saved;
    $('batchCount').textContent = t('batch.count', { pending, saved });
    $('batchSubmit').disabled = !pending || saving;
    $('batchAddRow').disabled = saving;
    $('batchClose').disabled = saving;
    $('batchEmpty').hidden = ordered.length > 0;
    $('batchLanguageSettings').hidden = context.languages.length > 0;
    host.replaceChildren();
    const controls = new Map();
    ordered.forEach((row, index) => {
      const item = element('li', 'batch-row');
      item.dataset.batchRow = row.id;
      item.style.setProperty('--batch-depth', row.depth);
      const label = element('label');
      label.append(element('span', 'tag tag-accent', forms[row.entity].label));
      const isLanguage = row.entity === 'LanguageRow';
      const field = element(isLanguage ? 'select' : 'input');
      if (isLanguage) {
        field.append(new Option(t('common.choose'), ''), ...context.languages.map(({ record }) => new Option(record.label, record.id)));
        if (row.value && !context.languages.some(({ record }) => record.id === row.value)) {
          field.add(new Option(t('common.unset'), row.value));
        }
      } else field.maxLength = 160;
      field.value = row.value;
      field.required = true;
      field.disabled = saving || row.saved || !!row.attempt;
      field.setAttribute('aria-label', t('batch.rowLabel', { row: index + 1, field: isLanguage ? t('label.language') : t('label.name') }));
      field.addEventListener('input', () => { row.value = field.value; field.removeAttribute('aria-invalid'); });
      label.append(field);
      item.append(label);
      const actions = element('div', 'actions');
      if (children[row.entity]) actions.append(button('plus', t('batch.child', { kind: forms[children[row.entity]].label }), () => add(row)));
      if (!row.saved && !row.attempt) {
        const hasChildren = rows.some(candidate => candidate.parent === row);
        actions.append(button('trash', t(hasChildren ? 'batch.removeBranch' : 'batch.remove'), () => remove(row)));
      }
      if (row.saved) {
        const saved = element('span', 'batch-saved');
        saved.title = t('batch.rowCreated');
        saved.setAttribute('role', 'img');
        saved.setAttribute('aria-label', saved.title);
        saved.append(icon('check-circle'));
        actions.append(saved);
      }
      item.append(actions);
      if (row.externalPath) item.append(element('small', 'hint', t('hierarchy.parent', { name: row.externalPath })));
      host.append(item);
      controls.set(row, field);
    });
    return controls;
  }
  function setContext(next) {
    const changed = next.workspaceId !== context.workspaceId || next.memberId !== context.memberId;
    if (changed) {
      rows = [];
      feedback.hidden = true;
    }
    context = next;
    const previous = changed ? '' : picker.value;
    picker.replaceChildren(new Option(t('overview.newTitle'), ''), ...context.targets.map(({ action, node }) =>
      new Option(t('overview.createUnder', { path: node.path.join(t('format.pathSeparator')), kind: forms[action.entity].label }), action.parent.id)));
    if ([...picker.options].some(option => option.value === previous)) picker.value = previous;
    render();
  }
  function buildPayload(row) {
    const data = { id: row.id };
    if (row.entity === 'LanguageRow') data.languageOptionId = row.value;
    else data.name = row.value.trim();
    if (forms[row.entity].parentKey) data[forms[row.entity].parentKey] = row.parent?.id || row.externalParentId;
    return data;
  }
  async function saveRow(row, actor) {
    if (row.attempt) {
      const existing = await findRecord(row.entity, row.id);
      if (existing) {
        if (existing.record.createdByMemberId !== actor ||
            !Object.entries(row.attempt).every(([key, value]) => existing.record[key] === value)) {
          throw uiError('batch.alreadyExists');
        }
        row.saved = true;
        row.attempt = null;
        return;
      }
      row.attempt = null;
    }
    row.attempt = buildPayload(row);
    try {
      await createRecord({ entity: row.entity, memberId: actor, titleId: row.titleId, data: row.attempt });
      row.saved = true;
      row.attempt = null;
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && error.status !== 409) row.attempt = null;
      throw error;
    }
  }
  function submit(event) {
    event.preventDefault();
    if (saving || isBusy() || !context.memberId) return;
    const ordered = orderedRows();
    const pending = ordered.filter(row => !row.saved);
    if (!pending.length) return;
    const validLanguages = new Set(context.languages.map(({ record }) => record.id));
    const validParents = new Set(context.targets.map(({ action }) => action.parent.id));
    for (const row of pending) {
      const index = ordered.indexOf(row) + 1;
      const value = row.value.trim();
      if (!row.attempt && (!value || value.length > 160 || (row.entity === 'LanguageRow' && !validLanguages.has(value)))) {
        show(t('batch.invalidRow', { row: index }), true);
        const field = host.children[index - 1].querySelector('input, select');
        field.setAttribute('aria-invalid', 'true');
        field.focus();
        return;
      }
      if (row.externalParentId && !validParents.has(row.externalParentId)) {
        show(t('batch.rowError', { row: index, reason: t('batch.parentUnavailable') }), true);
        return;
      }
    }
    feedback.hidden = true;
    const actor = context.memberId;
    saving = true;
    void run(async () => {
      let errorMessage;
      let created = 0;
      try {
        render();
        for (const row of pending) {
          try {
            await saveRow(row, actor);
            created++;
            $('batchCount').textContent = t('batch.count', { pending: pending.length - created, saved: ordered.length - pending.length + created });
          } catch (error) {
            errorMessage = t('batch.rowError', { row: ordered.indexOf(row) + 1, reason: describeError(error) });
            break;
          }
        }
        const saved = ordered.filter(row => row.saved).length;
        if (saved === ordered.length) rows = [];
        if (created) {
          try { await refresh(); }
          catch (error) {
            errorMessage = [errorMessage, t('batch.refreshFailed', { reason: describeError(error) })].filter(Boolean).join(' ');
          }
        }
        if (errorMessage) show(t('batch.partial', { saved, reason: errorMessage }), true);
        else show(t('batch.created', { count: saved }));
      } finally {
        saving = false;
        render();
      }
    });
  }

  $('batchAddRow').addEventListener('click', () => add());
  form.addEventListener('submit', submit);
  function close() {
    if (!saving) drawer.close();
  }
  $('batchClose').addEventListener('click', close);
  $('batchLanguageSettings').addEventListener('click', close);
  drawer.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  return { setContext, open() {
    if (!drawer.open && !isBusy() && context.memberId) drawer.showModal();
  } };
};
