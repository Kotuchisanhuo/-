(async () => {
  'use strict';
  const { t, uiError, apiError, apiReason, describeError, locale } = await window.flowDeskI18n.load();
  const $ = id => document.getElementById(id);
  // The colours a title can have (Schema v2 constraint title-color).
  const titleColors = ['purple', 'orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink'];
  const state = { token: '', schema: null, members: [], titles: [], languages: [], roots: [], rowsMember: '',
    hierarchyDraft: null, languageCatalog: [], createTargets: [], busy: false, pendingViewLoad: false, hierarchyStale: false };
  const statuses = { todo: t('status.todo'), progress: t('status.progress'), hold: t('status.hold'), done: t('status.done'), draft: t('status.draft'), submitted: t('status.submitted') };
  const hierarchyForms = {
    Title: { label: t('label.title') },
    Version: { label: t('label.version'), parentKey: 'titleId' },
    Task: { label: t('label.task'), parentKey: 'versionId' },
    LanguageRow: { label: t('label.languageRow'), parentKey: 'taskId' }
  };
  const option = (value, label) => new Option(label, value);
  const memberId = () => $('memberSelect').value;
  const titleId = () => $('titleSelect').value;
  const params = values => new URLSearchParams(Object.entries(values).filter(([, value]) => value !== '')).toString();
  // What the member using the screen may do (Schema v2 constraints member-role and member-admin).
  // The server decides for itself; these put away what it would refuse.
  const currentMember = () => state.members.find(({ record }) => record.id === memberId())?.record || null;
  const roleOf = record => ['admin', 'member', 'viewer'].includes(record?.role) ? record.role : record?.isAdmin === true ? 'admin' : 'member';
  // Recording and editing: every role but "view only".
  const canWrite = () => Boolean(currentMember()) && roleOf(currentMember()) !== 'viewer';
  // Members, permissions, languages and rates: the administrators, or anyone while there is none yet.
  const canManage = () => currentMember()?.isAdmin === true || !state.members.some(({ record }) => record.isAdmin === true);
  // Amounts of money (constraint member-money): the administrators and the members who only
  // view; a member who records and edits sees none. Anyone while there is no administrator yet.
  const canSeeMoney = () => canManage() || (Boolean(currentMember()) && roleOf(currentMember()) === 'viewer');
  // Confidential titles and reports (constraints title-visibility and report-visibility): the
  // administrators and the members allowed to see confidential titles.
  const canSeeConfidential = () => currentMember()?.isAdmin === true || currentMember()?.canViewConfidential === true;

  function element(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = text;
    return node;
  }
  function icon(name) {
    const namespace = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(namespace, 'svg');
    const use = document.createElementNS(namespace, 'use');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', '#i-' + name);
    svg.append(use);
    return svg;
  }
  function localDateKey(date) {
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0')).join('-');
  }
  function weekMonday(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01' || value > '9999-12-26') return null;
    const date = new Date(`${value}T00:00:00Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    return date;
  }
  function activeDataView() {
    const page = layout.page();
    // A part of the settings that is not open to the member reads nothing.
    if (page === 'settings' && !canManage()) return null;
    if (page === 'settings' && layout.settingsSection() === 'languages') return languageSettings;
    if (page === 'settings' && layout.settingsSection() === 'rates') return finance;
    if (page === 'settings' && layout.settingsSection() === 'permissions') return permissions;
    // What other tools hand over (read by itself), and the data of the past (imported once, by hand).
    if (page === 'settings' && ['import', 'migration'].includes(layout.settingsSection())) return importer;
    return page === 'daily' ? daily : page === 'weekly' ? weekly : page === 'reports' ? reports : null;
  }
  function memberName(id) {
    const key = String(id || '').toLowerCase();
    return state.members.find(({ record }) => record.id.toLowerCase() === key)?.record.displayName || t('common.dash');
  }
  function statusTag(status) {
    const label = Object.hasOwn(statuses, status) ? statuses[status] : t('common.dash');
    // The four states of a row share one look; a daily record is a draft or submitted.
    if (!['todo', 'progress', 'hold', 'done'].includes(status)) return element('span', `tag${status === 'submitted' ? ' tag-success' : ''}`, label);
    const tag = element('span', 'tag tag-status', label);
    tag.dataset.status = status;
    return tag;
  }

  // Global feedback floats above the page (and above open dialogs) and closes by itself.
  let messageTimer = 0;
  function closeMessage() {
    const toast = $('status');
    window.clearTimeout(messageTimer);
    toast.classList.remove('is-open');
    try { toast.hidePopover(); } catch { /* not shown, or the Popover API is unavailable */ }
  }
  function message(text, isError = false) {
    const toast = $('status');
    closeMessage();
    toast.textContent = text;
    toast.className = `toast is-open${isError ? ' error' : ''}`;
    try { toast.showPopover(); } catch { /* falls back to the fixed position from the stylesheet */ }
    messageTimer = window.setTimeout(closeMessage, isError ? 10000 : 3000);
  }
  $('status').addEventListener('click', closeMessage);
  // direct: the request is sent as it is; the administrator is not asked for their password.
  async function api(path, { direct = false, ...options } = {}) {
    const init = { ...options, headers: { ...(options.headers || {}) } };
    // The login kept in this browser (Schema v2 constraint workspace-identity).
    const session = account.token();
    if (session) init.headers['X-FlowDesk-Session'] = session;
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.headers['X-FlowDesk-Token'] = state.token;
      init.body = JSON.stringify(options.body);
    }
    let response;
    try { response = await fetch(path, init); }
    catch (error) { console.error(error); throw uiError('error.connection'); }
    let result;
    try { result = await response.json(); } catch { throw uiError('error.response', { status: response.status }, response.status); }
    if (!response.ok) {
      // The login is no longer known to the server: the page starts again at the login screen.
      if (response.status === 401 && result?.error === 'Login required') account.expired();
      // An administrator who logged in as the Windows user enters their password, and the
      // request is sent once more (constraint member-login).
      if (response.status === 403 && result?.error === 'Administrator password required' && !direct) {
        if (await account.elevate()) return api(path, { ...options, direct: true });
        throw uiError('account.elevateCancelled', {}, 403);
      }
      const error = apiError(response.status, result?.error);
      // Both values of each field that someone else changed first; the overview offers the choice.
      if (result?.conflict) error.conflict = result.conflict;
      throw error;
    }
    return result;
  }
  async function readRecords(kind, scope = titleId(), filters = {}) {
    const query = params({ entity: kind, memberId: memberId(), titleId: scope, ...filters });
    return (await api(`/api/records?${query}`)).records;
  }
  // Several kinds of records in one request, each as readRecords would read it; the answers come
  // in the order asked for. One request instead of one per kind: the server answers them in turn.
  const recordSet = (kind, scope = titleId(), filters = {}) => ({ entity: kind, ...(scope ? { titleId: scope } : {}), ...filters });
  async function readRecordSets(queries) {
    const reply = await api('/api/records/read', { method: 'POST', body: { memberId: memberId(), queries } });
    return reply.results.map(item => item.records);
  }
  async function run(action, onError = error => message(describeError(error), true)) {
    if (state.busy) return;
    state.busy = true;
    const controls = [...document.querySelectorAll('main form button, main form select, #memberSelect, #titleSelect, ' +
      '#hierarchySave, #hierarchyCancel, #overviewCreateParent, ' +
      '#languageOptionName, #languageCatalogList button, #permissionMembers input, #permissionTitles select, ' +
      '#rateAssignments button, ' +
      '#dailyViewer, #workDate, #dailyPrevious, #dailyNext, #dailyToday, #dailyReload, #titleNew, ' +
      '#weekModeEdit, #weekModeRead, #weekPrevious, #weekNext, #weekToday, #weekPicker, #weekReload, #weekVersion, #weekSubmit, ' +
      '#weekSubmitCancel, #weekSubmitConfirm, .weekly-note textarea, ' +
      '#reportHome button, #reportEditor button, #reportNew, #reportBar button, #reportDepth, #reportColumns input, #reportFigures input, #reportAsOf, #reportVersion, ' +
      '#reportDialog button')]
      .filter(control => !control.disabled);
    controls.forEach(control => { control.disabled = true; });
    try { await action(); } catch (error) { onError(error); }
    finally {
      controls.forEach(control => { control.disabled = false; });
      state.busy = false;
      if (state.pendingViewLoad) {
        state.pendingViewLoad = false;
        const view = activeDataView();
        if (view) void run(view.load);
      }
    }
  }

  // Schema v2 constraint workspace-identity: how this data folder decides who is using the
  // screen. Says whether the screen can go on: where a login is required and nobody is logged
  // in, only the login screen is shown.
  async function readIdentity() {
    const { ready, bootstrap } = await account.start();
    state.token = bootstrap.token;
    // With a login the name of the member is shown, not chosen.
    $('memberChoice').hidden = account.mode() === 'login';
    $('memberFixed').hidden = account.mode() !== 'login';
    if (!ready) {
      state.members = [];
      $('memberSelect').replaceChildren(option('', t('common.choose')));
      layout.setMember('');
      preferences.reset();
      members.reset();
    }
    return ready;
  }
  async function loadMembers(preferred = '') {
    const [result, settings] = await Promise.all([api('/api/records?entity=Member'), api('/api/records?entity=WorkspaceSetting')]);
    state.members = result.records;
    // The settings of the workspace: one record, the oldest if two were ever made at one moment.
    state.workspaceSetting = [...settings.records].sort((a, b) => String(a.record.createdAt).localeCompare(String(b.record.createdAt)))[0] || null;
    $('workspaceSetup').hidden = state.members.length > 0;
    const before = preferred || memberId();
    $('memberSelect').replaceChildren(option('', t('common.choose')));
    // A member whose use was stopped is not offered (constraint member-admin).
    for (const item of state.members.filter(({ record }) => record.active !== false)) {
      $('memberSelect').add(option(item.record.id, item.record.displayName || item.record.id));
    }
    if (account.mode() === 'login') {
      $('memberSelect').value = account.fixedMemberId();
      $('memberFixed').textContent = memberName(account.fixedMemberId());
    } else if (state.members.some(item => item.record.id === before && item.record.active !== false)) $('memberSelect').value = before;
    else {
      // Schema v2 constraint member-windows-user: with no one chosen yet, the member registered
      // under the Windows user of this PC is chosen. It saves a step and proves nothing.
      const usable = state.members.filter(({ record }) => record.active !== false);
      const pcUser = account.windowsUserName().trim().toLowerCase();
      const mine = pcUser && usable.find(({ record }) => String(record.windowsUserName || '').trim().toLowerCase() === pcUser);
      if (mine) $('memberSelect').value = mine.record.id;
      else if (usable.length === 1) $('memberSelect').value = usable[0].record.id;
    }
    layout.setMember(memberId() ? memberName(memberId()) : '');
    // The accounts of the members, as far as the member using the screen may know them.
    await members.loadAccounts();
    // What the member may open depends on their role, which may have changed just now.
    layout.render();
    showMoneyColumns();
  }
  // The overview lists its columns of amounts for those who read amounts: when that changes with
  // the member or their role, the columns are set up again.
  function showMoneyColumns() {
    if (!state.schema || state.moneyShown === canSeeMoney()) return;
    state.moneyShown = canSeeMoney();
    overview.configure(state.schema);
  }
  function sortedMembers() {
    return [...state.members].sort((a, b) => String(a.record.displayName || '').localeCompare(String(b.record.displayName || ''), locale));
  }
  // What is on screen stays while it is read again for the same member, so that the page does
  // not go blank and come back after each change. For another member it is taken away first.
  const keepsRows = () => state.roots.length > 0 && state.rowsMember === memberId();
  function dropHierarchy(key) {
    state.roots = [];
    overview.clear();
    mytasks.clear();
    archive.clear();
    if (key) setHierarchyNotice(key);
  }
  async function loadTitles(preferred = '') {
    const before = preferred || titleId();
    state.titles = [];
    if (!keepsRows()) {
      dropHierarchy();
      layout.renderTitles([], '');
    }
    weekly.reset();
    reports.reset();
    daily.reset();
    $('titleSelect').replaceChildren(option('', t('nav.allVisibleTitles')));
    let result = await api(`/api/titles?${params({ memberId: memberId() })}`);
    // Titles saved before colours were given out get one each, once (Schema v2 constraint
    // title-color). It is tried once per page; a title that could not take a colour stays purple.
    if (canWrite() && !state.titleColorsChecked && result.records.some(item => !titleColors.includes(item.record.color))) {
      state.titleColorsChecked = true;
      try {
        const filled = await api('/api/titles/colors', { method: 'POST', body: { memberId: memberId() } });
        if (filled.updatedIds.length) result = await api(`/api/titles?${params({ memberId: memberId() })}`);
      } catch (error) { console.warn(error); }
    }
    state.titles = result.records;
    for (const item of state.titles) $('titleSelect').add(option(item.record.id, item.record.name || item.record.id));
    if (state.titles.some(item => item.record.id === before)) $('titleSelect').value = before;
  }
  function sortedRecords(entries, labelKey = 'name') {
    return [...entries].sort((left, right) => {
      const a = left.record, b = right.record;
      return (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) ||
        String(a[labelKey] || '').localeCompare(String(b[labelKey] || ''), locale) || a.id.localeCompare(b.id);
    });
  }
  function groupByParent(entries, key) {
    const groups = new Map();
    for (const entry of sortedRecords(entries)) {
      const parent = String(entry.record[key] || '').toLowerCase();
      if (!groups.has(parent)) groups.set(parent, []);
      groups.get(parent).push(entry);
    }
    return groups;
  }
  function setHierarchyNotice(key) {
    overview.setNotice(key);
    mytasks.setNotice(t(key));
    archive.setNotice(t(key));
  }
  // The rows of the given titles as a tree: versions, tasks and language rows under each title.
  // targets: where the places a new row can be added are collected, when the caller wants them.
  function buildRoots(titles, versions, tasks, rows, languageNames, targets = null) {
    const childGroups = { Title: groupByParent(versions, 'titleId'), Version: groupByParent(tasks, 'versionId'),
      Task: groupByParent(rows, 'taskId') };
    const childKinds = { Title: 'Version', Version: 'Task', Task: 'LanguageRow' };
    const writable = canWrite();
    return titles.map(titleEntry => {
      const title = titleEntry.record;
      function buildBranch(kind, entry, parentPath, parent = null) {
        const { record, headEventId } = entry;
        const id = record.id.toLowerCase();
        const name = kind === 'LanguageRow' ? languageNames.get(String(record.languageOptionId).toLowerCase()) || t('common.unset') : record.name;
        const path = [...parentPath, name];
        const children = childGroups[kind]?.get(id) || [];
        const child = childKinds[kind];
        // A title that is shown to the member can be edited by them (Schema v2 constraint
        // title-visibility). An archived row and every row below it stay in the overview, where
        // they are shown and counted but cannot be changed (constraint hierarchy-archive).
        const active = !record.archivedAt && (parent?.active ?? true);
        // A member who only views changes no row and adds none (constraint member-role).
        const action = active && writable && child && (child !== 'LanguageRow' || state.languages.length)
          ? { entity: child, titleId: title.id, parent: record } : null;
        const node = { kind, record, id, name, headEventId, titleId: title.id, canEdit: active && writable, action, parent, children: [],
          conflict: entry.conflict || null, active };
        if (action && targets) targets.push({ action, node });
        node.children = children.map(next => buildBranch(child, next, path, node));
        return node;
      }
      return buildBranch('Title', titleEntry, []);
    });
  }
  // Hours are counted from submitted daily records only (Schema v2 constraint daily-work-submit).
  function countsAsHours(record) {
    return !record.voidedAt && record.status === 'submitted' && Number.isSafeInteger(record.minutes) && record.minutes >= 0;
  }
  // A summary report covers its titles whatever title the overview is narrowed to (constraint
  // summary-report). With every title shown the overview's rows are those rows; narrowed to one
  // title, the rows of all titles are read for the report, with the same figures worked out.
  async function reportRoots() {
    if (!titleId()) {
      if (state.hierarchyStale) await loadHierarchy();
      return state.roots;
    }
    const [versions, tasks, rows, languages, work, rates, assignments, budgets] = await readRecordSets(
      ['Version', 'Task', 'LanguageRow', 'LanguageOption', 'DailyWorkEntry', 'RateVersion', 'TitleRateAssignment', 'BudgetRevision']
        .map(kind => recordSet(kind, '')));
    const languageNames = new Map(languages.map(({ record }) => [record.id.toLowerCase(), record.label]));
    const roots = buildRoots(sortedRecords(state.titles), versions, tasks, rows, languageNames);
    const direct = work.map(item => item.record).filter(record => record.kind === 'direct');
    window.FlowDeskOverviewData.prepare(roots, direct.filter(countsAsHours), rates.map(item => item.record),
      assignments.map(item => item.record), budgets.map(item => item.record), localDateKey(new Date()),
      direct.filter(record => !record.voidedAt))();
    return roots;
  }
  // The rows of every title as they were saved at the end of each of the given days, with the
  // figures the overview would have shown then (constraint report-as-of). Language names are today's.
  async function reportSnapshots(dates) {
    const query = params({ memberId: memberId(), dates: dates.join(',') });
    const [reply, languages] = await Promise.all([api(`/api/report-snapshots?${query}`), readRecords('LanguageOption', '')]);
    const languageNames = new Map(languages.map(({ record }) => [record.id.toLowerCase(), record.label]));
    const records = entries => entries.map(entry => entry.record);
    const found = new Map();
    for (const { date, records: saved } of reply.snapshots) {
      const roots = buildRoots(sortedRecords(saved.Title), saved.Version, saved.Task, saved.LanguageRow, languageNames);
      const direct = records(saved.DailyWorkEntry);
      window.FlowDeskOverviewData.prepare(roots, direct.filter(countsAsHours), records(saved.RateVersion),
        records(saved.TitleRateAssignment), records(saved.BudgetRevision), date, direct.filter(record => !record.voidedAt))();
      found.set(date, roots);
    }
    return found;
  }
  async function loadHierarchy() {
    state.hierarchyStale = false;
    state.createTargets = [];
    $('titleNew').hidden = !canWrite();
    $('workFoldersFill').hidden = !canWrite();
    // The place for the folders of the titles is shown to every member and set by an administrator.
    $('workFolderRootForm').hidden = !memberId();
    for (const control of $('workFolderRootForm').querySelectorAll('input, button')) control.disabled = !canManage();
    layout.renderTitles(sortedRecords(state.titles).filter(({ record }) => !record.archivedAt).map(({ record }) => record), titleId());
    state.languages = [];
    if (!memberId()) { dropHierarchy('hierarchy.selectMember'); return; }
    const titles = sortedRecords(state.titles.filter(entry => !titleId() || entry.record.id === titleId()));
    // With nothing on screen yet the page says that it is reading; rows that are shown stay until the new ones are there.
    if (!keepsRows()) dropHierarchy('hierarchy.loading');
    try {
      if (!titles.length) {
        state.languages = sortedRecords(await readRecords('LanguageOption', ''), 'label').filter(({ record }) => record.active === true);
        dropHierarchy('common.noTitle');
        return;
      }
      // With one title chosen, its daily records do not include the indirect work, which is stored
      // outside the titles; it is read on its own then.
      const [versions, tasks, rows, languages, work, rates, assignments, budgets, customColumns, customValues, rowDays, sharedWork] = await readRecordSets([
        recordSet('Version'), recordSet('Task'), recordSet('LanguageRow'),
        recordSet('LanguageOption', ''), recordSet('DailyWorkEntry'), recordSet('RateVersion', ''),
        recordSet('TitleRateAssignment'), recordSet('BudgetRevision'),
        // The columns for every title are stored outside the titles, so all columns are read.
        recordSet('CustomDateColumn', ''), recordSet('CustomDateValue'), recordSet('LanguageRowDay'),
        ...(titleId() ? [recordSet('DailyWorkEntry', '', { field: 'kind', value: 'indirect' })] : [])
      ]);
      const indirect = sharedWork || work;
      state.languages = sortedRecords(languages, 'label').filter(({ record }) => record.active === true);
      const languageNames = new Map(languages.map(({ record }) => [record.id.toLowerCase(), record.label]));
      const roots = buildRoots(titles, versions, tasks, rows, languageNames, state.createTargets);
      const counted = countsAsHours;
      const activeWork = work.map(item => item.record).filter(record => record.kind === 'direct' && counted(record));
      // A draft still stands in the way of deleting its row (hierarchy-delete).
      const recordedWork = work.map(item => item.record).filter(record => record.kind === 'direct' && !record.voidedAt);
      // The work-hours records list every language row that has hours, archived ones included, and
      // the indirect work, which belongs to no title and is read whatever title is shown.
      const indirectWork = indirect.map(item => item.record).filter(record => record.kind === 'indirect' && counted(record));
      const records = entries => sortedRecords(entries).map(entry => entry.record);
      const places = window.FlowDeskHoursData.buildPlaces({ titles: records(state.titles), versions: records(versions),
        tasks: records(tasks), rows: records(rows),
        languageName: id => languageNames.get(String(id).toLowerCase()) || t('common.unset') });
      overview.setRows(roots, { members: state.members.map(item => item.record), languages: languages.map(item => item.record),
        work: activeWork, recordedWork, indirectWork, places,
        // What the language rows measured day by day (Schema v2 constraint language-row-day), for the table of the rows over time.
        rowDays: rowDays.map(item => item.record),
        rates: rates.map(item => item.record), assignments: assignments.map(item => item.record),
        budgets: budgets.map(item => item.record),
        // The custom columns, of one title or for every title, and what the rows hold in them.
        customColumns: sortedRecords(customColumns).map(({ record, headEventId }) => ({ ...record, headEventId })),
        customValues: customValues.map(({ record, headEventId }) => ({ ...record, headEventId })) });
      mytasks.setRows(roots);
      archive.setRows(roots);
      // The weekly ledger reads these same rows and the figures the overview worked out for them.
      state.roots = roots;
      state.rowsMember = memberId();
    } catch (error) {
      dropHierarchy('hierarchy.loadFailed');
      throw error;
    }
  }
  function renderLanguageCatalog(entries) {
    state.languageCatalog = sortedRecords(entries, 'label');
    $('languageOptionFields').disabled = !memberId();
    $('languageMemberNotice').hidden = !!memberId();
    const items = state.languageCatalog.map(entry => {
      const { record } = entry;
      const active = record.active === true;
      const name = record.label;
      const row = element('li', 'language-catalog-row');
      // The name is changed in place: saved when the field is left, or on Enter. The rows that
      // use the language show the new name from then on.
      const field = element('input');
      field.type = 'text';
      field.maxLength = 160;
      field.value = name;
      field.disabled = !memberId();
      field.setAttribute('aria-label', t('language.renameOf', { name }));
      field.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) field.blur(); });
      field.addEventListener('change', () => {
        if (field.value.trim() === name) { field.value = name; return; }
        updateLanguageOption(entry, false, field.value.trim());
      });
      row.append(field);
      if (!active) row.append(element('span', 'tag', t('language.inactiveTag')));
      const actions = element('div', 'actions');
      for (const [symbol, key, remove] of [
        [active ? 'ban' : 'check-circle', active ? 'language.disable' : 'language.enable', false],
        ['trash', 'language.delete', true]
      ]) {
        const button = element('button', 'icon-button');
        button.type = 'button';
        button.disabled = !memberId();
        button.title = t(key, { name });
        button.setAttribute('aria-label', button.title);
        button.append(icon(symbol));
        button.addEventListener('click', () => updateLanguageOption(entry, remove));
        actions.append(button);
      }
      row.append(actions);
      return row;
    });
    $('languageCatalogList').replaceChildren(...items);
    $('languageCatalogEmpty').hidden = items.length > 0;
  }
  async function loadLanguageCatalog() {
    renderLanguageCatalog(await readRecords('LanguageOption', ''));
  }
  function languageError(error) {
    $('languageOptionError').textContent = describeError(error);
    $('languageOptionError').hidden = false;
  }
  async function refreshLanguageViews() {
    try { await refreshViews(); }
    catch (error) { languageError(uiError('hierarchy.savedRefreshFailed', { error: describeError(error) })); }
  }
  async function saveLanguageOption(path, body) {
    try { return await api(path, { method: 'POST', body }); }
    catch (error) {
      if (error.status === 409) {
        try { await loadLanguageCatalog(); } catch (refreshError) { console.warn(refreshError); }
      }
      throw error;
    }
  }
  // remove: the language is deleted. label: it is renamed. Neither: it is turned on or off.
  function updateLanguageOption(entry, remove, label = null) {
    // A name that could not be taken goes back to what is on record.
    if (state.busy || !memberId()) { renderLanguageCatalog(state.languageCatalog); return; }
    const { record, headEventId } = entry;
    if (remove && !window.confirm(t('language.confirmDelete', { name: record.label }))) return;
    void run(async () => {
      $('languageOptionError').hidden = true;
      const revision = { memberId: memberId(), baseEventId: headEventId };
      let saved;
      try {
        saved = remove
          ? await saveLanguageOption('/api/language-options/delete', { ...revision, id: record.id })
          : await saveLanguageOption('/api/records', { ...revision, entity: 'LanguageOption',
            data: label === null ? { id: record.id, active: record.active !== true } : { id: record.id, label } });
      } catch (error) {
        if (remove && error.status === 404) throw uiError('language.deleteRestart');
        throw error;
      }
      const entries = state.languageCatalog.filter(item => item.record.id !== record.id);
      if (!remove) entries.push(saved);
      renderLanguageCatalog(entries);
      if (label === null && layout.page() === 'settings' && layout.settingsSection() === 'languages') $('languageOptionName').focus();
      await refreshLanguageViews();
    }, error => {
      renderLanguageCatalog(state.languageCatalog);
      languageError(error);
    });
  }
  function hierarchyError(error) {
    $('hierarchyError').textContent = describeError(error);
    $('hierarchyError').hidden = false;
  }
  function openHierarchyForm(action) {
    if (state.busy || !memberId()) return;
    const { entity: kind, parent } = action;
    const label = hierarchyForms[kind].label;
    const isLanguageRow = kind === 'LanguageRow';
    state.hierarchyDraft = { ...action, memberId: memberId() };
    $('hierarchyDialogTitle').textContent = t('hierarchy.add', { label });
    $('hierarchyParent').textContent = parent ? t('hierarchy.parent', { name: parent.name }) : '';
    $('hierarchyNameField').hidden = isLanguageRow;
    $('hierarchyName').disabled = isLanguageRow;
    $('hierarchyName').value = '';
    $('hierarchyLanguageField').hidden = !isLanguageRow;
    $('hierarchyLanguage').disabled = !isLanguageRow;
    $('hierarchyLanguage').replaceChildren(option('', t('common.choose')),
      ...state.languages.map(({ record }) => option(record.id, record.label)));
    $('hierarchyError').hidden = true;
    if (!$('hierarchyDialog').open) $('hierarchyDialog').showModal();
  }
  async function saveOverviewField(node, patch) {
    if (state.busy || !memberId()) throw uiError('overview.waitForSave');
    let result, failure;
    await run(async () => {
      result = await api('/api/records', { method: 'POST', body: { entity: node.kind, memberId: memberId(),
        titleId: node.titleId, baseEventId: node.headEventId, data: { ...patch, id: node.record.id } } });
      if (node.kind === 'Title') {
        const entry = state.titles.find(item => item.record.id === node.record.id);
        if (entry) Object.assign(entry, result);
        layout.renderTitles(sortedRecords(state.titles).filter(({ record }) => !record.archivedAt).map(({ record }) => record), titleId());
      }
    }, error => { failure = error; });
    if (failure) throw failure;
    return result;
  }
  // One change for several rows of the overview (Schema v2 constraint bulk-change): one request,
  // each row a save of its own. items: [{ node, patch }]. Answers one result for each, in their
  // order: ok with the saved record, or not ok with the reason as an error.
  async function saveOverviewFields(items) {
    if (state.busy || !memberId()) throw uiError('overview.waitForSave');
    let reply, failure;
    await run(async () => {
      reply = await api('/api/records/batch', { method: 'POST', body: { memberId: memberId(), saves: items.map(({ node, patch }) =>
        ({ entity: node.kind, titleId: node.titleId, baseEventId: node.headEventId, data: { ...patch, id: node.record.id } })) } });
      let titles = false;
      reply.results.forEach((result, index) => {
        if (!result.ok || items[index].node.kind !== 'Title') return;
        const entry = state.titles.find(item => item.record.id === items[index].node.record.id);
        if (entry) Object.assign(entry, { record: result.record, headEventId: result.headEventId });
        titles = true;
      });
      if (titles) layout.renderTitles(sortedRecords(state.titles).filter(({ record }) => !record.archivedAt).map(({ record }) => record), titleId());
    }, error => { failure = error; });
    if (failure) throw failure;
    return reply.results.map(result => result.ok ? result : { ok: false, error: apiError(result.status, result.error) });
  }
  // What a row holds in a custom column (Schema v2 constraint custom-date-value).
  // current: the saved value of that row and column, if there is one. field: where its kind of value is kept.
  async function saveCustomValue(node, column, current, field, value) {
    if (state.busy || !memberId()) throw uiError('overview.waitForSave');
    let result, failure;
    await run(async () => {
      const body = current ? { baseEventId: current.headEventId, data: { id: current.id, [field]: value } }
        : { data: { columnId: column.id, rowEntity: node.kind, rowId: node.record.id, [field]: value } };
      result = await api('/api/records', { method: 'POST', body: { entity: 'CustomDateValue', memberId: memberId(),
        titleId: node.titleId, ...body } });
    }, error => { failure = error; });
    if (!failure) return result;
    // Someone else saved a value for the same row and column first: show what is saved now.
    if (failure.status === 409) await run(refreshViews);
    throw failure;
  }
  // Adds, changes or deletes a custom column (constraint custom-date-column); the list is
  // read again, because its columns change. A column for every title has no title of its own.
  async function saveCustomColumn(data, baseEventId) {
    if (state.busy || !memberId()) throw uiError('overview.waitForSave');
    let result, failure;
    await run(async () => {
      result = await api('/api/records', { method: 'POST', body: { entity: 'CustomDateColumn', memberId: memberId(),
        ...(data.titleId ? { titleId: data.titleId } : {}), ...(baseEventId ? { baseEventId } : {}), data } });
    }, error => { failure = error; });
    if (failure) throw failure;
    await run(refreshViews);
    return result;
  }
  async function archiveOverviewRow(node) {
    await saveOverviewField(node, { archivedAt: new Date().toISOString() });
    await run(async () => {
      if (node.kind === 'Title' && titleId() === node.record.id) $('titleSelect').value = '';
      await loadTitles();
      await refreshViews();
      message(t('overview.archived', { name: node.name }));
    });
  }
  // Takes a row out of the archive; the rows below it come back with it (constraint hierarchy-archive).
  async function restoreArchivedRow(node) {
    await saveOverviewField(node, { archivedAt: null });
    await run(async () => {
      await loadTitles();
      await refreshViews();
      message(t('archive.restored', { name: node.name }));
    });
  }
  // Copying and deleting act on a row together with the rows below it, so the server does each in
  // one step (Schema v2 constraints hierarchy-copy and hierarchy-delete).
  async function changeOverviewTree(path, body) {
    if (state.busy || !memberId()) throw uiError('overview.waitForSave');
    let result, failure;
    await run(async () => { result = await api(path, { method: 'POST', body: { ...body, memberId: memberId() } }); },
      error => { failure = error; });
    if (failure) throw failure;
    return result;
  }
  async function copyOverviewRow(node) {
    // A language row keeps its language; the other rows are named as copies.
    const name = node.kind === 'LanguageRow' ? '' : t('overview.copyName', { name: String(node.record.name).slice(0, 150) });
    const copied = await changeOverviewTree('/api/records/copy', { entity: node.kind, id: node.record.id, name });
    await run(async () => {
      // With one title chosen at the top, a copied title would not be listed, so it is chosen instead.
      if (node.kind === 'Title') await loadTitles(titleId() ? copied.record.id : '');
      await refreshViews();
      overview.focusRow(copied.record.id);
      message(t(copied.copiedCount > 1 ? 'overview.copiedWithChildren' : 'overview.copied',
        { name: node.name, count: copied.copiedCount - 1 }));
    });
  }
  // parent: the row it goes under (null for a title). order: the rows under that parent in their new order.
  async function moveOverviewRow(node, parent, order) {
    const moved = await changeOverviewTree('/api/records/move', { entity: node.kind, id: node.record.id, baseEventId: node.headEventId,
      parentId: parent ? parent.record.id : '', orderedIds: order.map(item => item.record.id) });
    await run(async () => {
      if (node.kind === 'Title') await loadTitles(titleId());
      await refreshViews();
      overview.focusRow(node.record.id);
      // A version that changed titles took its custom dates along; say so, and which columns were added for them.
      const carried = !moved.customDateCount ? '' : moved.customColumns?.length
        ? t('overview.movedDatesNewColumns', { count: moved.customDateCount, columns: moved.customColumns.join(t('gantt.milestoneSeparator')) })
        : t('overview.movedDates', { count: moved.customDateCount });
      // A folder of work files that could not go along (a file in it is open) is said too.
      const left = moved.workFolderLeft ? t('workFolder.left', { path: moved.workFolderLeft }) : '';
      message((parent && parent !== node.parent ? t('overview.movedUnder', { name: node.name, parent: parent.name })
        : t('overview.reordered', { name: node.name })) + carried + left, Boolean(left));
    });
  }
  async function deleteOverviewRow(node) {
    const deleted = await changeOverviewTree('/api/records/delete',
      { entity: node.kind, id: node.record.id, baseEventId: node.headEventId });
    await run(async () => {
      if (node.kind === 'Title' && titleId() === node.record.id) $('titleSelect').value = '';
      await loadTitles();
      await refreshViews();
      message(t(deleted.deletedIds.length > 1 ? 'overview.deletedWithChildren' : 'overview.deleted',
        { name: node.name, count: deleted.deletedIds.length - 1 }));
    });
  }
  function fieldLabel(entityName, key) {
    return state.schema?.entities[entityName]?.fields.find(field => field.key === key)?.label || key;
  }
  // Labels marked with data-schema-label are the field names defined in Schema v2.
  function applySchemaLabels() {
    for (const node of document.querySelectorAll('[data-schema-label]')) {
      const [entityName, key] = node.dataset.schemaLabel.split('.');
      const label = fieldLabel(entityName, key);
      node.textContent = 'optional' in node.dataset ? t('format.optional', { label }) : label;
    }
  }
  function formatMinutes(minutes) {
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    if (!hours) return t('time.minutes', { minutes: remainder });
    return remainder ? t('time.hoursMinutes', { hours, minutes: remainder }) : t('time.hours', { hours });
  }
  async function refreshViews() {
    weekly.reset();
    reports.reset();
    try { await loadHierarchy(); }
    finally {
      batch.setContext({ workspaceId: $('workspaceId').textContent, memberId: memberId(), targets: state.createTargets, languages: state.languages });
    }
    void activity.load();
    const view = activeDataView();
    if (view) {
      state.pendingViewLoad = false;
      await view.load();
    }
    // Once the pages are read, the folders that are checked by themselves are looked at
    // (constraint data-import); the import page does it once for each member.
    window.setTimeout(autoImport, 0);
  }
  function autoImport() {
    if (state.busy) { window.setTimeout(autoImport, 1500); return; }
    importer.auto();
  }

  $('workspaceForm').addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
      showWorkspace(await api('/api/workspace', { method: 'POST', body: { path: $('workspacePath').value.trim() } }));
      $('memberSelect').replaceChildren(option('', t('common.choose')));
      $('titleSelect').replaceChildren(option('', t('nav.allVisibleTitles')));
      renderLanguageCatalog([]);
      $('languageOptionName').value = '';
      $('languageOptionName').removeAttribute('aria-invalid');
      $('languageOptionError').hidden = true;
      overview.reset();
      state.roots = [];
      setHierarchyNotice('common.chooseMember');
      daily.reset();
      importer.reset();
      // Another data folder decides for itself who uses it and how.
      if (!await readIdentity()) return;
      await loadMembers(); await preferences.load(); await loadTitles(); await refreshViews();
      message(t('settings.openedWorkspace'));
    });
  });
  $('memberForm').addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
      const name = $('memberName').value.trim();
      if (!name) throw uiError('settings.memberRequired');
      const saved = await api('/api/records', { method: 'POST', body: { entity: 'Member', data: { displayName: name },
        ...(memberId() ? { memberId: memberId() } : {}) } });
      $('memberName').value = '';
      // The first member of a workspace is chosen at once; after that, whoever adds a member stays who they are.
      const first = !memberId();
      await loadMembers(memberId() || saved.record.id);
      // The member chosen just now gets their icon and settings, as when chosen by hand.
      if (first) await preferences.load();
      await loadTitles(); await refreshViews();
      message(t('settings.memberAdded', { name }));
    });
  });
  $('memberSelect').addEventListener('change', () => run(async () => {
    layout.setMember(memberId() ? memberName(memberId()) : '');
    await members.loadAccounts();
    layout.render();
    showMoneyColumns();
    await preferences.load();
    await loadTitles(); await refreshViews();
  }));
  const changeTitle = () => run(refreshViews);
  $('titleSelect').addEventListener('change', changeTitle);
  $('titleNew').addEventListener('click', () => {
    batch.open();
  });
  $('languageOptionName').addEventListener('input', () => {
    $('languageOptionName').removeAttribute('aria-invalid');
    $('languageOptionError').hidden = true;
  });
  $('languageOptionForm').addEventListener('submit', event => {
    event.preventDefault();
    if (!memberId()) return;
    void run(async () => {
      $('languageOptionError').hidden = true;
      const field = $('languageOptionName');
      const name = field.value.trim();
      if (!name) throw uiError('error.required');
      const labelKey = value => value.normalize('NFKC').trim().replace(/[A-Z]/g, letter => letter.toLowerCase());
      if (state.languageCatalog.some(({ record }) => labelKey(record.label) === labelKey(name))) {
        field.setAttribute('aria-invalid', 'true');
        field.focus();
        throw uiError('language.duplicate');
      }
      const saved = await saveLanguageOption('/api/records', {
        entity: 'LanguageOption', memberId: memberId(), data: { label: name, active: true }
      });
      renderLanguageCatalog([...state.languageCatalog, saved]);
      field.value = '';
      await refreshLanguageViews();
    }, languageError);
  });
  $('hierarchyCancel').addEventListener('click', () => $('hierarchyDialog').close());
  $('hierarchyDialog').addEventListener('cancel', event => { if (state.busy) event.preventDefault(); });
  $('hierarchyForm').addEventListener('submit', event => {
    event.preventDefault();
    const draft = state.hierarchyDraft;
    if (!draft || !$('hierarchyDialog').open) return;
    run(async () => {
      $('hierarchyError').hidden = true;
      const { entity: kind, memberId: actor, titleId: scope, parent } = draft;
      const definition = hierarchyForms[kind];
      const name = $('hierarchyName').value.trim();
      const language = $('hierarchyLanguage').value;
      if (kind === 'LanguageRow' ? !language : !name) throw uiError('error.required');
      const data = kind === 'Title' ? { name } : { [definition.parentKey]: parent.id,
          ...(kind === 'LanguageRow' ? { languageOptionId: language } : { name }) };
      const saved = await api('/api/records', { method: 'POST', body: { entity: kind, memberId: actor, titleId: scope, data } });
      state.hierarchyDraft = null;
      $('hierarchyDialog').close();
      if (kind === 'Title') await loadTitles(saved.record.id);
      await refreshViews();
      if (layout.page() === 'titles') overview.focusRow(saved.record.id);
      message(t('hierarchy.saved', { label: definition.label }));
    }, error => {
      if (!$('hierarchyDialog').open) {
        message(t('hierarchy.savedRefreshFailed', { error: describeError(error) }), true);
        return;
      }
      hierarchyError(error);
    });
  });

  const layout = window.createFlowDeskLayout({ t, onTitleSelect: id => {
    if (state.busy) return false;
    if (layout.page() !== 'titles') window.location.hash = 'titles';
    $('titleSelect').value = id;
    queueMicrotask(changeTitle);
    return true;
  },
  // The data folder is every member's to see; the other parts of the settings are the
  // administrators' (constraint member-admin).
  canOpenSettings: section => section === 'workspace' || canManage() });
  const finance = window.createFlowDeskFinance({ t, locale, element, run, isBusy: () => state.busy, readRecords,
    hasMember: () => Boolean(memberId()) && canManage(), getTitles: () => sortedRecords(state.titles), localDateKey, describeError, apiError,
    message,
    saveRecord: (entity, data, titleId = '') => api('/api/records', { method: 'POST', body: { entity, data, titleId, memberId: memberId() } }),
    // Several records in one request (constraint bulk-change): the same rate for the chosen titles.
    saveRecords: saves => api('/api/records/batch', { method: 'POST', body: { memberId: memberId(), saves } }),
    refreshOverview: async id => { await loadHierarchy(); overview.focusRow(id); }
  });
  function openOverviewRow(id) {
    // The row can take focus only after the overview page is shown again.
    window.addEventListener('hashchange', () => overview.focusRow(id), { once: true });
    window.location.hash = 'titles';
  }
  const mytasks = window.createFlowDeskMyTasks({ t, element, statusTag, locale, localDateKey, getMemberId: memberId,
    onOpen: openOverviewRow });
  // How a value of a row reads in the list of updates: the name instead of the ID or the code.
  function activityValue(entityName, key, value) {
    if (value === null || value === undefined || value === '') return t('common.dash');
    if (key === 'status') return statuses[value] ?? String(value);
    if (key === 'color') return ['purple', 'orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink'].includes(value) ? t('color.' + value) : String(value);
    if (key === 'visibility') return ['public', 'confidential'].includes(value) ? t('permission.' + value) : String(value);
    if (key.endsWith('MemberId')) return memberName(value);
    if (key === 'languageOptionId') {
      const key2 = String(value).toLowerCase();
      return [...state.languages, ...state.languageCatalog].find(({ record }) => record.id.toLowerCase() === key2)?.record.label || t('common.unset');
    }
    if (typeof value === 'object') return JSON.stringify(value);
    const text = String(value);
    return text.length > 40 ? text.slice(0, 40) + t('activity.more') : text;
  }
  const activity = window.createFlowDeskActivity({ t, element, locale, api, getMemberId: memberId, memberName, fieldLabel,
    formatValue: activityValue, kindLabel: kind => hierarchyForms[kind].label,
    // Already on the overview, the row is shown at once; from another page, after the page changes.
    open: id => { if (layout.page() === 'titles') overview.focusRow(id); else openOverviewRow(id); },
    // The overview marks the rows that have updates the member has not seen.
    onChange: () => overview.refreshUpdates() });
  // Other members save on other PCs, so the bell is read again now and then while the page is in view.
  window.setInterval(() => { if (document.visibilityState === 'visible' && !state.busy) void activity.load(); }, 120000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void activity.load(); });
  const archive = window.createFlowDeskArchive({ t, element, icon, statusTag, locale, kindLabel: kind => hierarchyForms[kind].label,
    getMemberId: memberId, restore: restoreArchivedRow, canRestore: canWrite, message, describeError });
  const overview = window.createFlowDeskOverview({ t, locale, element, icon, memberName, statuses, describeError, uiError, message,
    kindLabel: kind => hierarchyForms[kind].label, openForm: openHierarchyForm, save: saveOverviewField, saveMany: saveOverviewFields,
    archive: archiveOverviewRow,
    updatesOf: id => activity.unreadOf(id), describeUpdate: item => activity.describe(item), updateMoment: item => activity.moment(item),
    copy: copyOverviewRow, remove: deleteOverviewRow, move: moveOverviewRow, formatMinutes, localDateKey, renderFinance: finance.render,
    saveCustomValue, saveCustomColumn, reloadOverview: () => run(refreshViews), canManage, currentMember: memberId,
    // The board adds rows through the same drawer as "new" in the top bar.
    openCreate: () => batch.open(), canWrite, canSeeMoney,
    // The folders for work files (constraint work-folders).
    workFolders: { status: (kind, id) => workFolders.status(kind, id), describe: found => workFolders.describe(found),
      open: node => workFolders.open(node) } });
  const batch = window.createFlowDeskHierarchyBatch({ t, element, icon, forms: hierarchyForms, run, isBusy: () => state.busy,
    createRecord: body => api('/api/records', { method: 'POST', body }),
    findRecord: async (kind, id) => (await readRecords(kind, '', { id })).find(item => item.record.id === id),
    refresh: async () => { await loadTitles(titleId()); await refreshViews(); }, describeError, uiError });
  // A saved daily record changes the hours and the current values the overview shows, so the
  // hierarchy is read again the next time one of its pages is opened.
  // The window that shows a day's records as the text of a mail, to copy from.
  const dailyMail = window.createFlowDeskDailyMail({ t, api, run, message, uiError, element, getMemberId: memberId, canWrite,
    canShare: canManage });
  const daily = window.createFlowDeskDaily({ t, uiError, describeError, message, element, statusTag, run, isBusy: () => state.busy,
    api, readRecords, sortedRecords, fieldLabel, formatMinutes, localDateKey, locale, getMemberId: memberId,
    getMembers: () => state.members, memberName, getTitles: () => state.titles, canWrite,
    onSaved: () => { state.hierarchyStale = true; }, openMail: dailyMail.open });
  // The weekly page lists every visible title; the title selector of the top bar narrows it to one.
  // Its ledger shows the overview's rows and figures, so it is handed the same hierarchy.
  const weekly = window.createWeeklyView({ api, run, element, icon, t, uiError, describeError, locale, formatMinutes, message,
    statusTag, weekMonday, localDateKey, getMemberId: memberId, getTitleId: titleId, getTitles: () => state.titles,
    getRoots: () => state.roots, reloadHierarchy: loadHierarchy, isHierarchyStale: () => state.hierarchyStale,
    onOpenRow: openOverviewRow, canSeeMoney });
  const reports = window.createFlowDeskReports({ t, locale, element, icon, api, run, message, describeError, uiError,
    getMemberId: memberId, getTitles: () => sortedRecords(state.titles), loadRoots: reportRoots, loadSnapshots: reportSnapshots, localDateKey,
    kindLabel: kind => hierarchyForms[kind].label, memberName, fieldLabel, canWrite, canSeeMoney, canSeeConfidential });
  // The settings of each member: the colour of the icon, the theme, how the pages are shown.
  // When the view choices of a member are taken over, the pages read them again.
  const preferences = window.createFlowDeskPreferences({ t, element, api, run, message, describeError, getMemberId: memberId, memberName,
    onViewChange: () => { if (state.schema) overview.configure(state.schema); weekly.readSettings(); },
    onAvatarChange: () => members.render(),
    // The member's own password is changed in the same dialog.
    onOpen: () => account.prepareOwnPassword(members.ownAccount()),
    // So is their own name: the list of members is the administrators' to open.
    canRename: canWrite,
    rename: async name => {
      const mine = state.members.find(({ record }) => record.id === memberId());
      await api('/api/records', { method: 'POST', body: { entity: 'Member', memberId: memberId(), baseEventId: mine.headEventId,
        data: { id: mine.record.id, displayName: name } } });
      await loadMembers(memberId());
    } });
  // Logging in, and the password an administrator enters before using their right.
  const account = window.createFlowDeskAccount({ t, api, uiError, describeError, message, getMemberId: memberId,
    onPasswordChange: () => members.loadAccounts() });
  // Settings > members: the accounts, and whether the workspace requires a login.
  const members = window.createFlowDeskMembers({ t, element, api, run, message, describeError, uiError, getMemberId: memberId,
    getMembers: () => state.members, sortedMembers, getSetting: () => state.workspaceSetting, account,
    avatarClass: id => preferences.classOf(id), reload: () => loadMembers(memberId()) });
  const permissions = window.createFlowDeskPermissions({ t, element, run, api, describeError, apiError, message, sortedRecords,
    getMemberId: memberId, getMembers: () => state.members, getTitles: () => state.titles,
    refresh: async () => { await loadMembers(memberId()); await loadTitles(titleId()); await refreshViews(); } });
  const languageSettings = { load: loadLanguageCatalog };
  // Settings > data of the past (a file picked once: constraint data-import) and > import (what
  // other tools hand over, read by the app itself: constraint data-exchange).
  const importer = window.createFlowDeskImport({ t, element, api, run, message, describeError, uiError, apiReason, locale,
    getMemberId: memberId, memberName, kindLabel: kind => hierarchyForms[kind].label,
    refresh: async () => { await loadTitles(titleId()); await refreshViews(); } });
  const workFolders = window.createFlowDeskWorkFolders({ t, api, run, message, getMemberId: memberId });
  // The data folder settings: the folders that are missing are made again, for every title at once.
  $('workFoldersFill').addEventListener('click', () => { void workFolders.createAll(); });
  // Where the folders of the titles are kept (Schema v2 constraint work-folder-root): in the data
  // folder, or in a place of their own that an administrator names here for every PC.
  function showWorkspace(workspace) {
    $('workspacePath').value = workspace.path;
    $('workspaceId').textContent = workspace.workspaceId;
    $('workFolderRootPath').value = workspace.workFolderRootSet ? workspace.workFolderRoot : '';
    $('workFolderRootPath').placeholder = workspace.path;
    // Where another tool puts its file of each day (Schema v2 constraint data-exchange).
    $('importFolderPath').value = workspace.importFolder || '';
    layout.setWorkspace(workspace.path);
  }
  $('workFolderRootForm').addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
      const setting = state.workspaceSetting;
      const workFolderRoot = $('workFolderRootPath').value.trim() || null;
      const saved = await api('/api/records', { method: 'POST', body: { entity: 'WorkspaceSetting', memberId: memberId(),
        ...(setting ? { baseEventId: setting.headEventId, data: { id: setting.record.id, workFolderRoot } } : { data: { workFolderRoot } }) } });
      const settings = await api('/api/records?entity=WorkspaceSetting');
      state.workspaceSetting = [...settings.records].sort((a, b) => String(a.record.createdAt).localeCompare(String(b.record.createdAt)))[0] || null;
      showWorkspace(await api('/api/workspace'));
      // The folders went along where they could; those that stayed are named, to be moved by hand.
      const folders = saved.workFolders;
      if (folders?.left.length) message(t('workFolder.rootLeft', { moved: folders.moved, left: folders.left.length, paths: folders.left.join(t('format.listSeparator')) }), true);
      else message(t(folders ? 'workFolder.rootMoved' : 'common.saved', { moved: folders?.moved ?? 0 }));
    });
  });
  window.addEventListener('hashchange', () => {
    layout.render(true);
    const view = activeDataView();
    if (!view) {
      if (state.hierarchyStale && ['titles', 'mytasks'].includes(layout.page()) && !state.busy) void run(loadHierarchy);
      return;
    }
    if (state.busy) state.pendingViewLoad = true;
    else void run(view.load);
  });
  layout.render();

  run(async () => {
    const registered = await readIdentity();
    // A copy fixed to a data folder that cannot be used shows why, and reads nothing more.
    if (account.blocked()) return;
    // The data folder of a copy that was handed out is the one its settings file names.
    if (account.fixedWorkspace()) {
      for (const control of $('workspaceForm').querySelectorAll('input, button')) control.disabled = true;
      $('workspaceFixed').hidden = false;
    }
    state.schema = await api('/api/schema');
    overview.configure(state.schema);
    mytasks.configure(state.schema);
    applySchemaLabels();
    showWorkspace(await api('/api/workspace'));
    // Until a member has logged in, nothing more is read.
    if (!registered) return;
    await loadMembers(); await preferences.load(); await loadTitles(); await refreshViews();
    // The data folder opened last could not be opened at this start: the usual one is shown.
    if (account.unavailableWorkspace()) message(t('settings.folderUnavailable', { path: account.unavailableWorkspace() }), true);
    else message(t('startup.connected'));
  });
})().catch(error => console.error(error));
