'use strict';

// The summary report page (Schema v2 constraints summary-report and report-block). A report is
// a scope and a row of blocks; the page lays the blocks out as landscape pages by itself, so
// nobody arranges anything by hand. Reports and blocks are saved through the record routes.
window.createFlowDeskReports = function createFlowDeskReports({ t, locale, element, icon, api, run, message, describeError,
  uiError, getMemberId, getTitles, loadRoots, loadSnapshots, localDateKey, kindLabel, memberName, fieldLabel, canWrite, canSeeMoney, canSeeConfidential }) {
  const $ = id => document.getElementById(id);
  const data = window.FlowDeskReportData;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const day = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const separator = t('format.pathSeparator');
  const pageWidth = 1280;
  // Schema v2 constraint member-money: amounts are for administrators and members who only
  // view. A member who records and edits makes meeting material only, and neither sees nor
  // picks the columns of amounts; a column of amounts someone else chose stays in the table.
  const moneyColumns = ['budget', 'actualCost'];
  const offered = keys => canSeeMoney() ? keys : keys.filter(key => !moneyColumns.includes(key));
  let reports = [];
  let blocks = [];
  // The rows of every title with the figures of the overview; the tables of figures read them.
  let roots = [];
  // The same rows as they were saved at the end of other days, by date (constraint report-as-of).
  let snapshots = new Map();
  // What the open report is drawn from: the rows of its date, the day that is, and for the
  // figures of its period the rows at the end of the period and on the day before it started.
  let figures = { roots: [], at: '', period: null };
  // The finalized versions of the open report, newest first, and the one that is being looked
  // at ('' while the report itself is being edited). Constraint report-version.
  let versions = [];
  let viewing = '';
  let openId = '';
  let chosenBlock = '';
  let textTimer = 0;

  const same = (left, right) => String(left || '').toLowerCase() === String(right || '').toLowerCase();
  const titlesInUse = () => getTitles().filter(({ record }) => !record.archivedAt);
  const titleName = id => getTitles().find(({ record }) => same(record.id, id))?.record.name || t('common.unset');
  const current = () => reports.find(({ record }) => record.id === openId);
  // Public or confidential, as a title is (constraint report-visibility). A report saved before it
  // had the field is public.
  const visibilityOf = record => record.visibility === 'confidential' ? 'confidential' : 'public';
  const blocksOf = id => blocks.filter(({ record }) => same(record.reportId, id))
    .sort((a, b) => a.record.position - b.record.position || a.record.id.localeCompare(b.record.id));

  // The words for the scope of a report: its occasion and what it covers.
  function scopeText(record) {
    const period = record.periodStart ? t('format.range', { start: record.periodStart, end: record.periodEnd }) : '';
    if (record.scopeKind === 'quarter') {
      return t('report.scopeQuarter', { year: data.fiscalYearOf(record.periodStart), quarter: data.fiscalQuarterOf(record.periodStart) });
    }
    if (record.scopeKind === 'annual') return t('report.fiscalYear', { year: data.fiscalYearOf(record.periodStart) });
    // The report of a title is named after that title; the titles its blocks set beside it are not its scope.
    const names = (record.scopeKind === 'title' ? [record.scopeTitleId] : record.sourceTitleIds).map(titleName).join(t('report.titleJoin'));
    // Meeting material covers no title until one of its blocks shows one.
    return [names, period].filter(Boolean).join(t('format.separator'));
  }

  // ---- the list of reports -------------------------------------------------------------------
  function renderHome() {
    const list = $('reportList');
    const sorted = [...reports].sort((a, b) => String(b.record.updatedAt).localeCompare(String(a.record.updatedAt)));
    list.replaceChildren(...sorted.map(({ record }) => {
      const item = element('li');
      const button = element('button', 'report-item');
      button.type = 'button';
      const name = element('span', 'report-item-name');
      name.append(element('strong', '', record.title), element('small', '', scopeText(record)));
      const updated = new Date(record.updatedAt);
      const meta = element('span', 'report-item-meta');
      meta.append(...(visibilityOf(record) === 'confidential' ? [element('span', 'tag', t('permission.confidential'))] : []),
        element('span', 'tag', t('report.kind.' + record.scopeKind)),
        element('time', '', Number.isNaN(updated.getTime()) ? '' : day.format(updated)));
      button.append(name, meta);
      button.addEventListener('click', () => openReport(record.id));
      item.append(button);
      return item;
    }));
    $('reportListPanel').hidden = !reports.length;
    $('reportEmpty').hidden = !!reports.length;
  }
  function show() {
    const member = getMemberId();
    const report = current();
    // The window of daily reports belongs to the report that is open; it goes away with it.
    if (!member || !report) closeDaily();
    $('reportNotice').hidden = !!member;
    // A member who only views reads the reports and starts none (constraint member-role).
    // The button of the list and the bar of an open report sit in the top bar.
    $('reportNew').hidden = !canWrite() || !member || !!report;
    $('reportHome').hidden = !member || !!report;
    $('reportEditor').hidden = !member || !report;
    $('reportBar').hidden = !member || !report;
    if (!member) return;
    if (report) renderEditor(); else renderHome();
  }

  // ---- reading and saving --------------------------------------------------------------------
  async function load() {
    const member = getMemberId();
    if (!member) { reset(); return; }
    const query = entity => `/api/records?entity=${entity}&memberId=${encodeURIComponent(member)}`;
    const [reportReply, blockReply, rows] = await Promise.all([api(query('SummaryReport')), api(query('ReportBlock')),
      loadRoots()]);
    reports = reportReply.records;
    blocks = blockReply.records;
    roots = rows;
    snapshots = new Map();
    daily = null;
    if (!current()) { openId = ''; chosenBlock = ''; }
    else await readFigures();
    show();
    if (current() && dailyOpen()) await openDaily();
  }
  // Reads what the open report needs: its finalized versions, and the saved state of the days
  // its figures are of that has not been read yet.
  async function readFigures() {
    const { record } = current();
    const found = await api(`/api/records?entity=SummaryReportVersion&memberId=${encodeURIComponent(getMemberId())}` +
      `&field=reportId&value=${encodeURIComponent(record.id)}`);
    versions = found.records.filter(entry => same(entry.record.reportId, record.id))
      .sort((a, b) => b.record.versionNo - a.record.versionNo);
    if (!versions.some(entry => entry.record.id === viewing)) viewing = '';
    const today = localDateKey(new Date());
    const dates = data.figureDates(record, today);
    const period = dates.period;
    const wanted = [dates.asOf, ...(period && period.started ? [period.endDate, period.baseDate] : [])]
      .filter(date => date && !snapshots.has(date));
    if (wanted.length) {
      for (const [date, rows] of await loadSnapshots([...new Set(wanted)])) snapshots.set(date, rows);
    }
    const rowsOf = date => date ? snapshots.get(date) || [] : roots;
    const index = date => period.started ? data.indexRows(rowsOf(date)) : new Map();
    figures = { roots: rowsOf(dates.asOf), at: dates.at, period: period && { startDay: period.start, endDay: period.end,
      started: period.started, end: index(period.endDate), base: index(period.baseDate) } };
  }
  function reset() {
    clearTimeout(textTimer);
    textTimer = 0;
    reports = [];
    blocks = [];
    roots = [];
    snapshots = new Map();
    figures = { roots: [], at: '', period: null };
    versions = [];
    viewing = '';
    openId = '';
    chosenBlock = '';
    show();
  }
  async function save(entity, body) {
    const report = entity === 'SummaryReport' ? body.data : current()?.record;
    return api('/api/records', { method: 'POST', body: { entity, memberId: getMemberId(),
      ...(report?.scopeKind === 'title' ? { titleId: report.scopeTitleId } : {}), ...body } });
  }
  function replace(list, saved) {
    const index = list.findIndex(({ record }) => record.id === saved.record.id);
    if (index < 0) list.push(saved); else list[index] = saved;
  }
  async function saveBlock(entry, patch) {
    const saved = await save('ReportBlock', { baseEventId: entry.headEventId, data: { id: entry.record.id, ...patch } });
    if (saved.record.deletedAt) blocks = blocks.filter(({ record }) => record.id !== saved.record.id);
    else replace(blocks, saved);
    return saved;
  }

  // ---- a new report --------------------------------------------------------------------------
  const dialog = $('reportDialog');
  let nameEdited = false;
  const chosenKind = () => dialog.querySelector('input[name="reportKind"]:checked')?.value || 'title';
  function suggestedName() {
    const kind = chosenKind();
    const year = Number($('reportYear').value);
    if (kind === 'quarter') return t('report.nameQuarter', { year, quarter: $('reportQuarter').value });
    if (kind === 'annual') return t('report.nameAnnual', { year });
    if (kind === 'title') return t('report.nameTitle', { title: titleName($('reportTitleSelect').value) });
    return t('report.nameMeeting', { date: localDateKey(new Date()) });
  }
  function syncDialog() {
    const kind = chosenKind();
    $('reportFieldTitle').hidden = kind !== 'title';
    $('reportFieldYear').hidden = kind !== 'quarter' && kind !== 'annual';
    $('reportFieldQuarter').hidden = kind !== 'quarter';
    $('reportFieldPeriod').hidden = kind !== 'meeting' && kind !== 'title';
    if (!nameEdited) $('reportNameInput').value = suggestedName();
    $('reportDialogError').hidden = true;
  }
  function openDialog() {
    const titles = titlesInUse();
    if (!titles.length) { message(t('common.noTitle'), true); return; }
    const today = localDateKey(new Date());
    const year = data.fiscalYearOf(today);
    $('reportTitleSelect').replaceChildren(...titles.map(({ record }) => new Option(record.name, record.id)));
    $('reportYear').replaceChildren(...[year + 1, year, year - 1, year - 2, year - 3].map(value =>
      new Option(t('report.fiscalYear', { year: value }), String(value))));
    $('reportYear').value = String(year);
    $('reportQuarter').value = String(data.fiscalQuarterOf(today));
    $('reportPeriodStart').value = '';
    $('reportPeriodEnd').value = '';
    // The reports of a title, a quarter and a year are reports of budgets and costs.
    for (const radio of dialog.querySelectorAll('input[name="reportKind"]')) {
      radio.closest('label').hidden = !canSeeMoney() && radio.value !== 'meeting';
    }
    dialog.querySelector(`input[name="reportKind"][value="${canSeeMoney() ? 'title' : 'meeting'}"]`).checked = true;
    // Only who sees confidential things chooses: anyone else would lose the report by hiding it.
    $('reportFieldVisibility').hidden = !canSeeConfidential();
    $('reportDialogVisibility').value = 'public';
    nameEdited = false;
    syncDialog();
    dialog.showModal();
  }
  // The scope the dialog describes, as the fields of a SummaryReport.
  function dialogScope() {
    const kind = chosenKind();
    const year = Number($('reportYear').value);
    const all = titlesInUse().map(({ record }) => record.id);
    const period = { periodStart: $('reportPeriodStart').value || null, periodEnd: $('reportPeriodEnd').value || null };
    if (kind === 'title') {
      const id = $('reportTitleSelect').value;
      // Other titles come in block by block, when a block sets them beside this one.
      return { scopeKind: kind, scopeTitleId: id, sourceTitleIds: [id], ...period };
    }
    if (kind === 'quarter' || kind === 'annual') {
      const range = kind === 'quarter' ? data.fiscalQuarter(year, Number($('reportQuarter').value)) : data.fiscalYear(year);
      return { scopeKind: kind, scopeTitleId: null, sourceTitleIds: all, periodStart: range.start, periodEnd: range.end };
    }
    // Meeting material starts without titles: each block chooses its own (constraint summary-report).
    return { scopeKind: kind, scopeTitleId: null, sourceTitleIds: [], ...period };
  }
  async function createReport() {
    const scope = dialogScope();
    const title = $('reportNameInput').value.trim();
    if (!title) throw uiError('report.nameRequired');
    if (!scope.sourceTitleIds.length && scope.scopeKind !== 'meeting') throw uiError('report.titlesRequired');
    if (!!scope.periodStart !== !!scope.periodEnd) throw uiError('report.periodBoth');
    if (scope.periodStart && scope.periodStart > scope.periodEnd) throw uiError('report.periodOrder');
    const saved = await save('SummaryReport', { data: { ...scope, title,
      ...(canSeeConfidential() ? { visibility: $('reportDialogVisibility').value } : {}) } });
    reports.push(saved);
    openId = saved.record.id;
    chosenBlock = '';
    dialog.close();
    // Every report starts with a page of text and a table of figures; both can be changed or removed.
    // The report is saved by now, so it is shown even when one of them could not be added.
    // In the report of a title the table shows that title. In the other reports a block names its
    // titles from the start: every title of a quarter or a year, none yet in meeting material.
    const first = [{ kind: 'text', heading: t('report.startText') },
      { kind: 'metricTable', heading: t('report.start.metricTable'),
        ...(scope.scopeKind === 'title' ? {} : { settings: { titleIds: saved.record.sourceTitleIds } }) }];
    try {
      for (const block of first) blocks.push(await save('ReportBlock', { data: { reportId: saved.record.id, ...block } }));
      await readFigures();
    } catch (error) {
      message(describeError(error), true);
    }
    chosenBlock = blocksOf(openId)[0]?.record.id || '';
    show();
  }

  // ---- the editor: blocks on the left, pages on the right -------------------------------------
  function openReport(id) {
    run(async () => {
      openId = id;
      viewing = '';
      try {
        await readFigures();
      } catch (error) {
        openId = '';
        throw error;
      }
      chosenBlock = blocksOf(id)[0]?.record.id || '';
      show();
      // A window of daily reports that is still open now lists those of this report.
      if (dailyOpen()) await openDaily();
    });
  }
  function blockLabel(record) {
    return record.heading || t('report.block.' + record.kind);
  }
  // The charts, the gantt and the cards: blocks whose only setting is how deep their rows go.
  const isChart = record => data.depthKinds.includes(record.kind);
  const blockIcon = record => record.kind === 'gantt' ? 'calendar' : record.kind === 'cards' ? 'board'
    : isChart(record) ? 'chart' : record.kind === 'metricTable' ? 'grid' : 'list';
  const hasPeriod = () => !!current()?.record.periodStart;
  function renderBlocks() {
    const entries = blocksOf(openId);
    $('reportBlocks').replaceChildren(...entries.map((entry, index) => {
      const { record } = entry;
      const item = element('li', 'report-block' + (record.id === chosenBlock ? ' is-chosen' : ''));
      const pick = element('button', 'report-block-pick');
      pick.type = 'button';
      pick.append(icon(blockIcon(record)), element('span', '', blockLabel(record)));
      pick.setAttribute('aria-pressed', String(record.id === chosenBlock));
      pick.addEventListener('click', async () => {
        await settle();
        chosenBlock = record.id;
        renderEditor();
        showPageOf(record.id);
      });
      const step = (direction, label) => {
        const button = element('button', 'icon-button report-block-step' + (direction < 0 ? ' is-up' : ''));
        button.type = 'button';
        button.append(icon('chevron'));
        button.title = t(label);
        button.setAttribute('aria-label', t(label + 'Of', { name: blockLabel(record) }));
        button.disabled = direction < 0 ? index === 0 : index === entries.length - 1;
        button.addEventListener('click', () => run(() => moveBlock(record.id, direction)));
        return button;
      };
      item.append(pick, step(-1, 'report.moveUp'), step(1, 'report.moveDown'));
      return item;
    }));
  }
  // A block moves by taking a place between its new neighbours, so only it is saved.
  async function moveBlock(id, direction) {
    await settle();
    const entries = blocksOf(openId);
    const index = entries.findIndex(({ record }) => record.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= entries.length) return;
    const beyond = entries[target + direction];
    const near = entries[target].record.position;
    const position = beyond ? (near + beyond.record.position) / 2 : near + direction;
    if (!beyond || beyond.record.position !== near) {
      await saveBlock(entries[index], { position });
    } else {
      // Two members can add a block at the same moment and give both the same place. There is
      // no place between such neighbours, so the blocks are numbered afresh in the new order.
      const order = [...entries];
      order.splice(target, 0, ...order.splice(index, 1));
      for (const [at, entry] of order.entries()) {
        if (entry.record.position !== at + 1) await saveBlock(entry, { position: at + 1 });
      }
    }
    renderEditor();
  }
  // A new block of a report that is not of one title starts with the titles the blocks of the
  // report show by now - none while none was chosen - and names them, so that it keeps them when
  // the report takes in a title for another block. (Without a block that shows rows: the titles
  // the report covers.)
  function titlesInBlocks(record) {
    const showing = blocksOf(record.id).filter(({ record: block }) => block.kind !== 'text');
    if (!showing.length) return [...record.sourceTitleIds];
    const shown = showing.flatMap(({ record: block }) => titlesShown(record, block.settings || {}));
    return record.sourceTitleIds.filter(id => shown.some(item => same(item, id)));
  }
  async function addBlock(kind) {
    await settle();
    const { record } = current();
    const titles = kind === 'text' || record.scopeKind === 'title' ? {} : { settings: { titleIds: titlesInBlocks(record) } };
    const saved = await save('ReportBlock', { data: { reportId: openId, kind,
      heading: kind === 'text' ? null : t('report.start.' + kind), ...titles } });
    blocks.push(saved);
    chosenBlock = saved.record.id;
    renderEditor();
  }
  // The settings of a block as they are saved: every save sends them whole. changes: what is being set.
  function settingsWith(record, changes = {}) {
    const now = { ...(record.settings || {}), ...changes };
    const kept = { depth: now.depth || 'Version' };
    if (now.hiddenRows?.length) kept.hiddenRows = now.hiddenRows;
    // A block of the report of a title names titles only when they are not that title alone; a
    // block of another report keeps its list also when it names no title (constraint report-block).
    if (Array.isArray(now.titleIds) && (now.titleIds.length || current().record.scopeKind !== 'title')) kept.titleIds = now.titleIds;
    if (record.kind === 'metricTable') {
      if (now.columns) kept.columns = now.columns;
      kept.figures = now.figures || 'total';
    } else if (data.seriesOf[record.kind] && now.series) kept.series = now.series;
    return kept;
  }
  // The titles a block shows: those it names, or the report's own (settings.titleIds of
  // constraint report-block) - less a title that was left out as a row before titles were named.
  function titlesShown(report, settings) {
    const left = settings.hiddenRows || [];
    return data.blockTitles(report, settings).filter(id => !left.some(item => same(item, id)));
  }
  // The rows a block shows (settings.hiddenRows of constraint report-block): every row down to
  // the depth of the block has a box, in the order of the pages. A row that is left out takes
  // the rows below it along, and their boxes wait until it is back.
  // The titles are chosen block by block, in every kind of report: a title the block shows is
  // listed with its rows, every other title with an empty box. Ticking one sets that title in
  // this block only, and unticking a title takes it out of this block only (settings.titleIds).
  function renderRows(record) {
    const report = current().record;
    const settings = record.settings || {};
    const hidden = new Set((settings.hiddenRows || []).map(id => String(id).toLowerCase()));
    const shownTitles = titlesShown(report, settings);
    const inBlock = id => shownTitles.some(item => same(item, id));
    const rows = data.titleOrder(figures.roots, report).flatMap(root => inBlock(root.record.id)
      ? data.tableRows([root], [root.record.id], settings.depth || 'Version')
      : root.active === false ? [] : [{ node: root, level: 0, offered: true }]);
    let leftAt = Infinity;
    let some = false;
    $('reportRows').replaceChildren(...rows.map(({ node, level, offered }) => {
      if (level <= leftAt) leftAt = Infinity;
      const id = String(node.record.id);
      const own = offered || hidden.has(id.toLowerCase());
      const below = leftAt < level;
      if (own && !below) leftAt = level;
      if (!offered && (own || below)) some = true;
      const label = element('label', 'custom-check' + (own || below ? ' is-off' : ''));
      label.style.setProperty('--level', String(level));
      label.title = node.name;
      const box = element('input');
      box.type = 'checkbox';
      box.value = id;
      box.checked = !own && !below;
      box.disabled = below;
      const isTitle = level === 0;
      box.addEventListener('change', () => run(() => isTitle ? showTitle(id, box.checked) : showRow(id, box.checked),
        error => { message(describeError(error), true); renderRows(chosenEntry().record); }));
      label.append(box, element('span', '', node.name));
      return label;
    }));
    $('reportRowsField').hidden = !rows.length;
    $('reportRowsAll').hidden = !some;
  }
  // The titles a report covers follow its blocks (constraints summary-report and
  // title-report-scope): every title a block shows, and in the report of a title its own.
  // added: a title a block is about to show. A title leaves the report when no block shows it
  // any more - but a report that was finalized keeps the titles it has (constraint
  // report-version), and so does a report in which no block shows rows.
  async function coverTitles(added = []) {
    const entry = current();
    const { record } = entry;
    const has = (list, id) => list.some(item => same(item, id));
    const showing = blocksOf(record.id).filter(({ record: block }) => block.kind !== 'text');
    const own = record.scopeKind === 'title' ? [record.scopeTitleId] : [];
    const used = [...own, ...showing.flatMap(({ record: block }) => data.blockTitles(record, block.settings || {})), ...added];
    const keeps = versions.length > 0 || !(own.length || showing.length);
    const kept = record.sourceTitleIds.filter(id => keeps || has(used, id));
    const fresh = used.filter((id, at) => !has(record.sourceTitleIds, id) && used.findIndex(item => same(item, id)) === at);
    if (!fresh.length && kept.length === record.sourceTitleIds.length) return;
    // Only meeting material covers no title at all, while none of its blocks shows one.
    if (!(kept.length + fresh.length) && record.scopeKind !== 'meeting') return;
    const saved = await save('SummaryReport', { baseEventId: entry.headEventId, data: { id: record.id, sourceTitleIds: [...kept, ...fresh] } });
    replace(reports, saved);
    $('reportScope').textContent = scopeText(saved.record);
    if (dailyOpen()) await openDaily();
  }
  // A block that names no titles shows every title of its report (not in the report of a title,
  // where it shows that title). Before such a report takes in a title for one block, the other
  // blocks are given the titles they show now, so that the new one comes to that block only.
  async function keepTitles(exceptId) {
    const { record } = current();
    if (record.scopeKind === 'title') return;
    for (const entry of blocksOf(record.id)) {
      if (entry.record.id === exceptId || entry.record.kind === 'text' || entry.record.settings?.titleIds?.length) continue;
      await saveBlock(entry, { settings: settingsWith(entry.record, { titleIds: [...record.sourceTitleIds] }) });
    }
  }
  async function showTitle(id, shown) {
    await settle();
    const entry = chosenEntry();
    if (!entry) return;
    const report = current().record;
    const settings = entry.record.settings || {};
    const before = titlesShown(report, settings);
    const titleIds = shown ? [...before.filter(item => !same(item, id)), id] : before.filter(item => !same(item, id));
    // A block of the report of a title keeps a title; a block of another report may show none.
    if (!titleIds.length && report.scopeKind === 'title') throw uiError('report.titlesRequired');
    // In the report of a title the block names its titles only when they are not that title alone.
    // A title that comes back comes back whole: it is no longer among the rows that are left out.
    const own = titleIds.length === 1 && same(titleIds[0], report.scopeTitleId);
    const hiddenRows = (settings.hiddenRows || []).filter(item => !same(item, id));
    // The report covers a title before a block shows it, and lets go of it after the last block did.
    if (shown && !report.sourceTitleIds.some(item => same(item, id))) {
      await keepTitles(entry.record.id);
      await coverTitles([id]);
    }
    await saveBlock(chosenEntry(), { settings: settingsWith(entry.record, { titleIds: own ? [] : titleIds, hiddenRows }) });
    if (!shown) await coverTitles();
    renderRows(chosenEntry().record);
    renderPages();
    $('reportRows').querySelector(`input[value="${id}"]`)?.focus();
  }
  async function showRow(id, shown) {
    await settle();
    const entry = chosenEntry();
    if (!entry) return;
    const before = (entry.record.settings || {}).hiddenRows || [];
    // id: one row, or nothing for every row.
    const hiddenRows = !id ? [] : shown ? before.filter(item => !same(item, id)) : [...before.filter(item => !same(item, id)), id];
    await saveBlock(entry, { settings: settingsWith(entry.record, { hiddenRows }) });
    renderRows(chosenEntry().record);
    renderPages();
    (id ? $('reportRows').querySelector(`input[value="${id}"]`) : $('reportRows').querySelector('input'))?.focus();
  }
  function renderForm() {
    const entry = blocksOf(openId).find(({ record }) => record.id === chosenBlock);
    $('reportBlockForm').hidden = !entry;
    if (!entry) return;
    const { record } = entry;
    $('reportBlockHeading').value = record.heading || '';
    $('reportBlockText').value = record.text || '';
    const table = record.kind === 'metricTable';
    $('reportBlockTextLabel').textContent = t(record.kind === 'text' ? 'report.text' : 'report.caption');
    $('reportTableSettings').hidden = record.kind === 'text';
    // Only a table chooses its columns, and only in a report with a period can it show the figures of the period.
    $('reportColumnsField').hidden = !table;
    $('reportFiguresField').hidden = !table || !hasPeriod();
    // Two of the charts choose what they draw of a row. The halves of the cost chart are a choice
    // for those who read amounts; the others see the hours whatever was chosen.
    const series = data.seriesOf[record.kind];
    $('reportSeriesField').hidden = !series || (record.kind === 'costChart' && !canSeeMoney());
    disarm($('reportBlockDelete'));
    if (record.kind === 'text') return;
    const settings = record.settings || {};
    $('reportDepth').value = settings.depth || 'Version';
    renderRows(record);
    if (series) {
      const drawn = data.seriesShown(record.kind, settings);
      $('reportSeriesLegend').textContent = t('report.series.' + record.kind);
      $('reportSeries').replaceChildren(...series.map(key => {
        const label = element('label', 'custom-check');
        const box = element('input');
        box.type = 'checkbox';
        box.value = key;
        box.checked = drawn.includes(key);
        box.addEventListener('change', () => run(saveTableSettings));
        label.append(box, element('span', '', t(record.kind === 'costChart' ? 'report.cost.' + key : 'report.part.' + key)));
        return label;
      }));
    }
    if (!table) return;
    const period = tableFigures(settings) === 'period';
    for (const radio of $('reportFigures').querySelectorAll('input')) radio.checked = radio.value === (period ? 'period' : 'total');
    const chosen = settings.columns || (period ? data.defaultPeriodColumns : data.defaultColumns);
    $('reportColumns').replaceChildren(...offered(period ? data.periodColumns : data.columnKeys).map(key => {
      const label = element('label', 'custom-check');
      const box = element('input');
      box.type = 'checkbox';
      box.value = key;
      box.checked = chosen.includes(key);
      box.addEventListener('change', () => run(saveTableSettings));
      label.append(box, element('span', '', t('report.column.' + key)));
      return label;
    }));
  }
  const chosenEntry = () => blocks.find(({ record }) => record.id === chosenBlock);
  // A table shows the figures of the period only while its report has one.
  const tableFigures = settings => settings.figures === 'period' && hasPeriod() ? 'period' : 'total';
  async function saveTableSettings() {
    await settle();
    const entry = chosenEntry();
    if (!entry) return;
    const depth = $('reportDepth').value;
    if (isChart(entry.record)) {
      const changes = { depth };
      const all = data.seriesOf[entry.record.kind];
      if (all && !$('reportSeriesField').hidden) {
        changes.series = all.filter(key => $('reportSeries').querySelector(`input[value="${key}"]`)?.checked);
        if (!changes.series.length) { renderForm(); throw uiError('report.seriesRequired'); }
      }
      await saveBlock(entry, { settings: settingsWith(entry.record, changes) });
    } else {
      const figuresOf = tableFigures(entry.record.settings || {});
      // A column that is not offered to this member keeps the choice it had.
      const before = (entry.record.settings || {}).columns || [];
      const columns = (figuresOf === 'period' ? data.periodColumns : data.columnKeys)
        .filter(key => $('reportColumns').querySelector(`input[value="${key}"]`)?.checked ??
          (!canSeeMoney() && moneyColumns.includes(key) && before.includes(key)));
      if (!columns.length) { renderForm(); throw uiError('report.columnsRequired'); }
      await saveBlock(entry, { settings: settingsWith(entry.record, { depth, columns, figures: figuresOf }) });
    }
    // Another depth has other rows to choose from.
    renderRows(chosenEntry().record);
    renderPages();
  }
  // Totals or the figures of the period: the columns that have no figure for a period drop out,
  // and a table left without columns gets the usual ones of its kind.
  async function switchFigures(value) {
    await settle();
    const entry = chosenEntry();
    if (!entry) return;
    const settings = entry.record.settings || {};
    const allowed = value === 'period' ? data.periodColumns : data.columnKeys;
    const kept = (settings.columns || []).filter(key => allowed.includes(key));
    const columns = kept.length ? kept : value === 'period' ? data.defaultPeriodColumns : data.defaultColumns;
    await saveBlock(entry, { settings: settingsWith(entry.record, { columns, figures: value }) });
    renderForm();
    renderPages();
  }
  // What is typed shows on the pages at once and is saved a moment after the typing stops.
  function typed(field, input) {
    const entry = chosenEntry();
    if (!entry) return;
    entry.record = { ...entry.record, [field]: input.value };
    renderPages();
    if (field === 'heading') renderBlocks();
    clearTimeout(textTimer);
    textTimer = setTimeout(flushTyped, 900);
  }
  // The saves of one report go one after another: each is based on the version the last one left.
  let saving = Promise.resolve();
  function flushTyped() {
    clearTimeout(textTimer);
    textTimer = 0;
    const id = chosenBlock;
    const patch = { heading: $('reportBlockHeading').value.trim() || null, text: $('reportBlockText').value || null };
    saving = saving.then(async () => {
      const entry = blocks.find(({ record }) => record.id === id);
      if (!entry) return;
      try {
        await saveBlock(entry, patch);
      } catch (error) {
        message(describeError(error), true);
      }
    });
    return saving;
  }
  // What was typed and not saved yet is saved before anything else is done with the blocks.
  async function settle() {
    if (textTimer) flushTyped();
    await saving;
  }
  // Deleting and finalizing cannot be undone, so the button asks once more in its own place
  // before it acts: the first press says what the second will do.
  function armed(button, action, hint = t('report.deleteAgain'), look = 'danger') {
    if (button.dataset.armed) { disarm(button); action(); return; }
    button.dataset.armed = look;
    button.dataset.restTitle = button.title;
    button.classList.add(look);
    button.title = hint;
    message(hint);
    setTimeout(() => disarm(button), 5000);
  }
  function disarm(button) {
    if (!button.dataset.armed) return;
    button.classList.remove(button.dataset.armed);
    button.title = button.dataset.restTitle;
    if (!button.title) button.removeAttribute('title');
    delete button.dataset.armed;
    delete button.dataset.restTitle;
  }

  // ---- the pages -----------------------------------------------------------------------------
  function valueText(value) {
    if ('done' in value) return t('overview.completedCount', { done: value.done, total: value.total });
    if (value.number == null) return t('common.dash');
    const text = value.percent ? t('format.percent', { value: number.format(value.number) }) : number.format(value.number);
    if (value.partial) return t(value.estimate ? 'overview.budgetPartialEstimate' : 'overview.budgetPartial', { amount: text });
    return value.estimate ? t('overview.budgetEstimate', { amount: text }) : text;
  }
  // The width a chart has on a page, and what a caption beside it takes away (the page is 1280
  // wide with 72 of margin on each side; the caption column is 280 with a gap of 40).
  const chartRoom = 1136;
  const captionRoom = 320;
  function legend(items) {
    const list = element('div', 'report-chart-legend');
    for (const [kind, label] of items) {
      const item = element('span', 'report-chart-key');
      item.append(element('i', 'report-chart-swatch is-' + kind), element('span', '', label));
      list.append(item);
    }
    return list;
  }
  // The charts are drawn with plain boxes, so they print as they show. Every bar carries its
  // value as text; a legend names the colours, and the parts of a stacked bar keep one order.
  function chartElement(page, room) {
    const chart = element('div', 'report-chart is-' + page.chart);
    // The name of the row itself is what tells the bars apart, so it gets a line of its own
    // under the rows above it and is never the part that is cut short.
    const nameOf = row => {
      const name = element('span', 'report-chart-name');
      if (row.names.length > 1) name.append(element('small', '', row.names.slice(0, -1).join(separator)));
      name.append(element('span', '', row.names[row.names.length - 1]));
      return name;
    };
    if (page.chart === 'progressChart') {
      for (const row of page.rows) {
        const bar = row.bar;
        const track = element('span', 'report-chart-track');
        const fill = element('span', 'report-chart-fill');
        fill.style.width = (bar.ratio || 0) * 100 + '%';
        track.append(fill);
        const text = bar.ratio == null ? t('common.dash')
          : 'done' in bar ? t('overview.completedCount', { done: bar.done, total: bar.total })
            : t('format.percent', { value: number.format(bar.percent) });
        const line = element('div', 'report-chart-row');
        line.append(nameOf(row), track, element('span', 'report-chart-value', text));
        chart.append(line);
      }
      return chart;
    }
    if (page.chart === 'bugChart') {
      const bars = page.rows.map(row => row.bar);
      chart.append(legend([...(page.series || data.bugParts).map(key => [key, t('report.part.' + key)]),
        ...(bars.some(bar => !bar.known && bar.total > 0) ? [['unknown', t('report.unknownBreakdown')]] : [])]));
      // The room of the bars: the row less the name, the total and the two gaps between them.
      const barRoom = room - 300 - 96 - 32;
      page.rows.forEach((row, index) => {
        const bar = bars[index];
        const area = element('span', 'report-chart-area');
        if (bar.total > 0 && page.scale.total > 0) {
          const stack = element('span', 'report-chart-stack');
          stack.style.width = bar.total / page.scale.total * 100 + '%';
          const parts = bar.known ? bar.parts.filter(part => part.value > 0) : [{ key: 'unknown', value: bar.total }];
          for (const part of parts) {
            const piece = element('span', 'report-chart-part is-' + part.key);
            piece.style.flexGrow = String(part.value);
            const label = part.key === 'unknown' ? t('report.unknownBreakdown') : t('report.part.' + part.key);
            piece.title = t('format.labelValue', { label, value: number.format(part.value) });
            // A part says what it is and how many where it is wide enough, the number alone where it is not.
            const width = barRoom * part.value / page.scale.total;
            if (part.key !== 'unknown' && width >= 64) piece.textContent = label + ' ' + number.format(part.value);
            else if (part.key !== 'unknown' && width >= 26) piece.textContent = number.format(part.value);
            stack.append(piece);
          }
          area.append(stack);
        }
        const line = element('div', 'report-chart-row');
        line.append(nameOf(row), area,
          element('span', 'report-chart-value', number.format(bar.total)));
        chart.append(line);
      });
      return chart;
    }
    // Hours and money have scales of their own, so each has its own half of the row.
    // The half of money is drawn for those who read amounts; the others see the hours alone.
    // A chart may draw one half only (settings.series); the hours stay when nothing else could be drawn.
    const halves = page.series || data.seriesOf.costChart;
    const withMoney = canSeeMoney() && halves.includes('money');
    const withHours = halves.includes('hours') || !withMoney;
    chart.classList.toggle('is-hours-only', !withMoney || !withHours);
    chart.append(legend([['plan', t('report.cost.plan')], ['actual', t('report.cost.actual')]]));
    const head = element('div', 'report-chart-row report-chart-head');
    head.append(element('span', '', ''));
    if (withHours) head.append(element('span', '', t('report.cost.hours')));
    if (withMoney) head.append(element('span', '', t('report.cost.money')));
    chart.append(head);
    const barLine = (kind, amount, largest, text) => {
      const line = element('span', 'report-chart-line');
      // An amount that is not known has no bar at all; nothing is drawn as a bar of the least width.
      if (amount != null) {
        const bar = element('span', 'report-chart-bar is-' + kind);
        bar.style.setProperty('--share', String(largest > 0 ? amount / largest : 0));
        line.append(bar);
      }
      line.append(element('span', '', text));
      return line;
    };
    for (const row of page.rows) {
      const bars = row.bar;
      const hours = element('span', 'report-chart-group');
      hours.append(barLine('plan', bars.plannedHours, page.scale.hours, number.format(bars.plannedHours)),
        barLine('actual', bars.actualHours, page.scale.hours, number.format(bars.actualHours)));
      const money = element('span', 'report-chart-group');
      money.append(barLine('plan', bars.budget, page.scale.money,
        valueText({ number: bars.budget, estimate: bars.budgetIsEstimate, partial: bars.budgetIsPartial })),
      barLine('actual', bars.actualCost, page.scale.money, valueText({ number: bars.actualCost })));
      const line = element('div', 'report-chart-row');
      line.append(nameOf(row));
      if (withHours) line.append(hours);
      if (withMoney) line.append(money);
      chart.append(line);
    }
    return chart;
  }
  // The gantt: the rows of the list with the bar of their planned period over one time axis. The
  // bar is filled as far as the row has progressed, and the dates stand beside it as text.
  function ganttElement(page) {
    const chart = element('div', 'report-chart report-gantt');
    chart.append(legend([['plan', t('report.gantt.plan')], ['actual', t('report.gantt.done')]]));
    const percent = share => share * 100 + '%';
    const marks = lane => {
      for (const tick of page.ticks) {
        const line = element('i', 'report-gantt-tick');
        line.style.left = percent(tick.at);
        lane.append(line);
      }
      if (page.today != null) {
        const line = element('i', 'report-gantt-today');
        line.style.left = percent(page.today);
        lane.append(line);
      }
    };
    const head = element('div', 'report-gantt-row report-gantt-head');
    const axis = element('span', 'report-gantt-lane');
    for (const tick of page.ticks) {
      if (!tick.label) continue;
      const label = element('span', 'report-gantt-label', tick.label);
      label.style.left = percent(tick.at);
      axis.append(label);
    }
    head.append(element('span', '', ''), axis, element('span', '', ''));
    chart.append(head);
    // Within one year the dates of the rows are written without the year.
    const short = page.range.start.slice(0, 4) === page.range.end.slice(0, 4);
    const dateText = date => short ? date.slice(5) : date;
    for (const row of page.rows) {
      const line = element('div', 'report-gantt-row is-level-' + row.level + (row.archived ? ' is-archived' : ''));
      const name = element('span', 'report-gantt-name', row.name);
      name.style.setProperty('--level', row.level);
      const lane = element('span', 'report-gantt-lane');
      marks(lane);
      if (row.bar) {
        const bar = element('span', 'report-gantt-bar');
        bar.style.left = percent(row.bar.left);
        bar.style.width = percent(row.bar.width);
        const fill = element('span', 'report-gantt-fill');
        fill.style.width = percent(row.fill || 0);
        bar.append(fill);
        lane.append(bar);
      }
      line.append(name, lane, element('span', 'report-gantt-dates',
        row.start ? t('format.range', { start: dateText(row.start), end: dateText(row.end) }) : t('common.dash')));
      chart.append(line);
    }
    return chart;
  }
  // The cards: what the card view of the overview shows for a row, six to a page.
  function cardsElement(page) {
    const grid = element('div', 'report-chart report-cards');
    for (const row of page.rows) {
      const { card } = row;
      const box = element('article', 'report-card');
      if (row.names.length > 1) box.append(element('small', '', row.names.slice(0, -1).join(separator)));
      box.append(element('strong', '', row.names[row.names.length - 1]));
      const summary = element('p', 'report-card-summary');
      summary.append(element('b', '', t('overview.cardBugCount', { bug: card.known ? number.format(card.bug) : t('common.dash') })),
        element('span', '', t('overview.cardProposedOfVolume', { proposed: number.format(card.proposed), volume: number.format(card.volume) })));
      box.append(summary);
      const largest = Math.max(1, ...card.grades);
      const grades = element('div', 'report-card-grades');
      data.bugParts.slice(0, card.grades.length).forEach((key, index) => {
        const track = element('span', 'report-chart-track');
        const fill = element('span', 'report-chart-fill is-' + key);
        fill.style.width = (card.known ? card.grades[index] / largest * 100 : 0) + '%';
        track.append(fill);
        grades.append(element('b', '', t('report.part.' + key)), track,
          element('span', '', card.known ? number.format(card.grades[index]) : t('common.dash')));
      });
      box.append(grades);
      // A total whose breakdown was never recorded has no grades to show.
      if (!card.known) box.append(element('p', 'report-card-note', t('overview.cardTotalOnly')));
      grid.append(box);
    }
    return grid;
  }
  // Draws one page from its worked-out form (FlowDeskReportData.freeze): the pages of the report
  // being edited and the pages of a finalized version are the same kind of thing.
  function pageElement(page, index, total, title) {
    const sheet = element('article', 'report-page is-' + page.type);
    if (page.type === 'cover') {
      // The cover names the day the figures are of: the date of the report, or the day it was opened.
      sheet.append(element('p', 'report-cover-kind', t('report.kind.' + page.scopeKind)),
        element('h3', 'report-cover-title', page.title), element('p', 'report-cover-scope', page.scope),
        element('p', 'report-cover-date', t('report.asOfLine', { date: page.at })));
      return sheet;
    }
    const head = element('header', 'report-page-head');
    const continued = page.parts > 1 ? t('report.part', { part: page.part, parts: page.parts }) : '';
    head.append(element('h3', '', (page.heading || t('report.block.' + page.blockKind)) + continued));
    const body = element('div', 'report-page-body');
    if (page.type === 'text') {
      body.append(element('p', 'report-page-text', page.text));
    } else if (['chart', 'gantt', 'cards'].includes(page.type)) {
      if (!page.rows.length) body.append(element('p', 'report-page-empty', t('report.noRows')));
      else if (page.type === 'gantt' && !page.range) body.append(element('p', 'report-page-empty', t('report.noDates')));
      else if (page.type === 'gantt') body.append(ganttElement(page));
      else if (page.type === 'cards') body.append(cardsElement(page));
      else body.append(chartElement(page, page.caption ? chartRoom - captionRoom : chartRoom));
      if (page.caption) {
        body.classList.add('has-caption-side');
        body.append(element('p', 'report-page-caption', page.caption));
      }
    } else {
      // Many columns leave less room for each: the figures are set smaller.
      const table = element('table', 'report-table' + (page.columns.length > 6 ? ' is-dense' : ''));
      const headRow = element('tr');
      // A table of the figures of the period says so, with the days it counts, above the names.
      const corner = page.figures === 'period' ? t('report.periodHead', { start: page.periodStart, end: page.periodEnd }) : '';
      headRow.append(element('th', 'report-table-corner', corner),
        ...page.columns.map(key => element('th', '', t('report.column.' + key))));
      const tableHead = element('thead');
      tableHead.append(headRow);
      const tableBody = element('tbody');
      for (const line of page.rows) {
        const row = element('tr', 'is-level-' + line.level + (line.archived ? ' is-archived' : ''));
        const name = element('th', '', line.name);
        name.scope = 'row';
        name.style.setProperty('--level', line.level);
        row.append(name, ...line.cells.map(value => element('td', '', valueText(value))));
        tableBody.append(row);
      }
      table.append(tableHead, tableBody);
      if (!page.rows.length) body.append(element('p', 'report-page-empty', t('report.noRows')));
      else body.append(table);
      if (page.caption) {
        body.classList.add('has-caption-' + page.captionPlace);
        body.append(element('p', 'report-page-caption', page.caption));
      }
    }
    const foot = element('footer', 'report-page-foot');
    foot.append(element('span', '', title), element('span', '', t('report.pageOf', { page: index + 1, total })));
    sheet.append(head, body, foot);
    return sheet;
  }
  // The pages of the report as it is being edited, worked out from the rows of its date.
  function livePages() {
    const { record } = current();
    // For a member who does not read amounts, a table is laid out without its columns of amounts.
    const shown = block => {
      if (canSeeMoney() || block.kind !== 'metricTable') return block;
      const settings = block.settings || {};
      const period = settings.figures === 'period' && hasPeriod();
      const columns = offered(settings.columns || (period ? data.defaultPeriodColumns : data.defaultColumns));
      return { ...block, settings: { ...settings, columns: columns.length ? columns : offered(period ? data.defaultPeriodColumns : data.defaultColumns) } };
    };
    const list = data.paginate(record, blocksOf(openId).map(entry => shown(entry.record)), figures.roots);
    return data.freeze(list, { report: record, scope: scopeText(record), at: figures.at, period: figures.period });
  }
  // What is on screen: the report being edited, or the finalized version that was chosen.
  const viewedVersion = () => versions.find(({ record }) => record.id === viewing);
  function pages() {
    const list = viewedVersion()?.record.pages || livePages();
    return list.map((page, index) => {
      const sheet = pageElement(page, index, list.length, list[0].title);
      if (page.blockId) sheet.dataset.block = page.blockId;
      return sheet;
    });
  }
  function renderPages() {
    if (!current()) return;
    const host = $('reportPages');
    host.replaceChildren(...pages().map(sheet => {
      const frame = element('div', 'report-page-frame report-paper');
      frame.append(sheet);
      return frame;
    }));
    fitPages();
  }
  // Choosing a block brings its first page into view.
  function showPageOf(blockId) {
    const sheet = [...$('reportPages').querySelectorAll('.report-page')].find(page => page.dataset.block === blockId);
    sheet?.parentElement.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  // A page is drawn at its full size and scaled to the width it has on screen.
  function fitPages() {
    const frame = $('reportPages').firstElementChild;
    if (frame) $('reportPages').style.setProperty('--page-scale', String(frame.clientWidth / pageWidth));
  }
  function renderEditor() {
    const { record } = current();
    const version = viewedVersion();
    // A finalized version is only looked at: its name and scope are those it was finalized with,
    // and the blocks, the date and the buttons that change the report are put away.
    const cover = version ? version.record.pages[0] : null;
    // A member who only views looks at the report as it is now the same way: the pages, without
    // the blocks, the date and the buttons that change it (constraint member-role).
    const locked = !!version || !canWrite();
    $('reportEditor').classList.toggle('is-viewing', locked);
    $('reportBar').classList.toggle('is-viewing', locked);
    $('reportTitle').value = cover ? cover.title : record.title;
    $('reportTitle').readOnly = locked;
    // The titles are not chosen here: every block chooses its own (renderRows).
    $('reportScope').textContent = cover ? cover.scope : scopeText(record);
    $('reportVisibility').hidden = locked || !canSeeConfidential();
    $('reportVisibility').value = visibilityOf(record);
    $('reportAsOf').value = record.asOfDate || '';
    $('reportAsOfField').hidden = locked;
    $('reportFinalize').hidden = locked;
    $('reportDaily').hidden = locked;
    // A report that was finalized cannot be deleted (constraint report-version).
    $('reportDelete').hidden = versions.length > 0 || !canWrite();
    $('reportVersion').hidden = !versions.length;
    $('reportVersion').replaceChildren(new Option(t('report.editing'), ''), ...versions.map(({ record: saved }) => {
      const at = new Date(saved.createdAt);
      return new Option(t('report.versionOption', { version: saved.versionNo,
        date: Number.isNaN(at.getTime()) ? '' : day.format(at), name: memberName(saved.createdByMemberId) }), saved.id);
    }));
    $('reportVersion').value = viewing;
    disarm($('reportDelete'));
    disarm($('reportFinalize'));
    if (!version) {
      renderBlocks();
      renderForm();
    }
    renderPages();
  }
  // The print dialog of the browser makes the PDF: each page of the report is one landscape sheet.
  function print() {
    const area = $('reportPrintArea');
    area.replaceChildren(...pages());
    document.documentElement.classList.add('is-printing-report');
    const done = () => {
      document.documentElement.classList.remove('is-printing-report');
      area.replaceChildren();
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    window.print();
  }

  // ---- the daily reports, to read while writing -------------------------------------------------
  // A window of its own lists the submitted daily reports of the titles of the report (within its
  // period, when it has one), so it can stand beside the report or on another screen while the
  // text of a block is written. It only shows them: nothing is taken into the report. The window
  // has no page of its own: this page fills it, so it follows the report that is open here.
  let dailyWindow = null;
  let daily = null;
  const dailyOpen = () => !!dailyWindow && !dailyWindow.closed;
  const part = id => dailyWindow.document.getElementById(id);
  function closeDaily() {
    if (dailyOpen()) dailyWindow.close();
    dailyWindow = null;
  }
  // Opening a window is only allowed straight from a click, so the window is made first and filled after.
  function makeDailyWindow() {
    dailyWindow = window.open('', 'flowdeskReportDaily', 'popup,width=520,height=820');
    if (!dailyWindow) return false;
    const page = dailyWindow.document;
    page.open();
    page.write('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<title></title></head><body class="report-daily-window"><header class="report-daily-top"><h1 id="reportDailyHeading"></h1>' +
      '<p id="reportDailyRange"></p><div class="report-daily-filters"><select id="reportDailyTitle"></select>' +
      '<select id="reportDailyMember"></select></div></header><main id="reportDailyList" class="report-daily-list"></main></body></html>');
    page.close();
    // The window looks like this page: the same stylesheet, language and theme.
    const sheet = page.createElement('link');
    sheet.rel = 'stylesheet';
    sheet.href = new URL('/styles.css', window.location.href).href;
    page.head.append(sheet);
    page.documentElement.lang = document.documentElement.lang;
    if (document.documentElement.dataset.theme) page.documentElement.dataset.theme = document.documentElement.dataset.theme;
    part('reportDailyTitle').setAttribute('aria-label', t('label.title'));
    part('reportDailyMember').setAttribute('aria-label', t('report.dailyMember'));
    part('reportDailyTitle').addEventListener('change', renderDaily);
    part('reportDailyMember').addEventListener('change', renderDaily);
    return true;
  }
  async function openDaily() {
    if (!daily) {
      const reply = await api(`/api/records?entity=DailyWorkEntry&memberId=${encodeURIComponent(getMemberId())}`);
      daily = reply.records.map(entry => entry.record)
        .filter(record => record.kind === 'direct' && record.status === 'submitted' && !record.voidedAt);
    }
    // The window may have been closed while the daily reports were being read.
    if (!dailyOpen() || !current()) return;
    const { record } = current();
    const names = [...new Set(dailyInScope().map(item => item.memberMemberId))]
      .map(id => [id, memberName(id)]).sort((a, b) => a[1].localeCompare(b[1], locale));
    part('reportDailyTitle').replaceChildren(new Option(t('nav.allTitles'), ''),
      ...record.sourceTitleIds.map(id => new Option(titleName(id), id)));
    part('reportDailyTitle').hidden = record.sourceTitleIds.length < 2;
    part('reportDailyMember').replaceChildren(new Option(t('report.dailyAllMembers'), ''), ...names.map(([id, name]) => new Option(name, id)));
    // The window is named after the report it belongs to, with the days it lists.
    dailyWindow.document.title = t('format.labelValue', { label: t('report.daily'), value: record.title });
    part('reportDailyHeading').textContent = record.title;
    part('reportDailyRange').textContent = record.periodStart ? t('format.range', { start: record.periodStart, end: record.periodEnd }) : '';
    part('reportDailyRange').hidden = !record.periodStart;
    renderDaily();
  }
  function dailyInScope() {
    const { record } = current();
    const covered = new Set(record.sourceTitleIds.map(id => String(id).toLowerCase()));
    return daily.filter(item => covered.has(String(item.titleId).toLowerCase()) &&
      (!record.periodStart || (item.workDate >= record.periodStart && item.workDate <= record.periodEnd)));
  }
  function renderDaily() {
    if (!dailyOpen() || !current()) return;
    const title = part('reportDailyTitle').value;
    const member = part('reportDailyMember').value;
    const rows = data.indexRows(roots);
    const shown = dailyInScope().filter(item => (!title || same(item.titleId, title)) && (!member || same(item.memberMemberId, member)))
      .sort((a, b) => b.workDate.localeCompare(a.workDate) || memberName(a.memberMemberId).localeCompare(memberName(b.memberMemberId), locale));
    const list = part('reportDailyList');
    list.replaceChildren();
    if (!shown.length) list.append(element('p', 'hint', t('report.dailyNone')));
    let date = '';
    for (const item of shown) {
      if (item.workDate !== date) {
        date = item.workDate;
        list.append(element('h3', '', date));
      }
      const names = [];
      for (let row = rows.get(String(item.languageRowId).toLowerCase()); row; row = row.parent) names.unshift(row.name);
      const entry = element('article', 'report-daily-item');
      const head = element('p', 'report-daily-head');
      head.append(element('strong', '', memberName(item.memberMemberId)),
        element('span', '', names.length ? names.join(separator) : t('common.unset')),
        element('span', 'report-daily-hours', t('report.dailyHours', { hours: number.format(item.minutes / 60) })));
      entry.append(head, element('p', 'report-daily-text', item.completedToday || ''));
      for (const key of ['blockers', 'tomorrowPlan']) {
        if (!item[key]) continue;
        const more = element('p', 'report-daily-more');
        more.append(element('span', '', fieldLabel('DailyWorkEntry', key)), element('span', '', item[key]));
        entry.append(more);
      }
      list.append(entry);
    }
  }
  $('reportDaily').addEventListener('click', () => {
    // Pressed again while the window is open, the button brings the window to the front.
    if (dailyOpen()) { dailyWindow.focus(); return; }
    if (!makeDailyWindow()) { message(t('report.dailyBlocked'), true); return; }
    run(openDaily);
  });
  // The window is filled by this page; when this page goes, it would only be a dead picture.
  window.addEventListener('pagehide', closeDaily);

  $('reportRowsAll').addEventListener('click', () => run(() => showRow('', true)));

  // ---- wiring --------------------------------------------------------------------------------
  $('reportPeriodLegend').textContent = t('format.optional', { label: t('report.period') });
  $('reportDepth').replaceChildren(...data.depths.map(kind => new Option(kindLabel(kind), kind)));
  $('reportQuarter').replaceChildren(...[1, 2, 3, 4].map(quarter =>
    new Option(t('report.quarterOf', { quarter }), String(quarter))));
  for (const id of ['reportDialogVisibility', 'reportVisibility']) {
    $(id).replaceChildren(new Option(t('permission.public'), 'public'), new Option(t('permission.confidential'), 'confidential'));
  }
  $('reportNew').addEventListener('click', openDialog);
  dialog.addEventListener('change', event => {
    if (event.target === $('reportNameInput')) return;
    syncDialog();
  });
  $('reportNameInput').addEventListener('input', () => { nameEdited = true; });
  $('reportDialogCancel').addEventListener('click', () => dialog.close());
  $('reportDialogForm').addEventListener('submit', event => {
    event.preventDefault();
    run(createReport, error => {
      $('reportDialogError').textContent = describeError(error);
      $('reportDialogError').hidden = false;
    });
  });
  $('reportBack').addEventListener('click', async () => {
    await settle();
    openId = '';
    chosenBlock = '';
    viewing = '';
    show();
  });
  $('reportTitle').addEventListener('change', () => run(async () => {
    const entry = current();
    const title = $('reportTitle').value.trim();
    if (!title) { $('reportTitle').value = entry.record.title; throw uiError('report.nameRequired'); }
    replace(reports, await save('SummaryReport', { baseEventId: entry.headEventId, data: { id: entry.record.id, title } }));
    renderEditor();
  }));
  $('reportDelete').addEventListener('click', () => armed($('reportDelete'), () => run(async () => {
    const entry = current();
    await save('SummaryReport', { baseEventId: entry.headEventId,
      data: { id: entry.record.id, deletedAt: new Date().toISOString() } });
    reports = reports.filter(({ record }) => record.id !== entry.record.id);
    blocks = blocks.filter(({ record }) => !same(record.reportId, entry.record.id));
    openId = '';
    chosenBlock = '';
    show();
    message(t('report.deleted', { name: entry.record.title }));
  })));
  // Public or confidential. The list shows what is saved, also when the save was refused.
  $('reportVisibility').addEventListener('change', () => run(async () => {
    await settle();
    const entry = current();
    try {
      replace(reports, await save('SummaryReport', { baseEventId: entry.headEventId,
        data: { id: entry.record.id, visibility: $('reportVisibility').value } }));
    } finally {
      $('reportVisibility').value = visibilityOf(current().record);
    }
  }));
  // The day the figures are of. Empty: the figures of the moment.
  $('reportAsOf').addEventListener('change', () => run(async () => {
    await settle();
    const entry = current();
    replace(reports, await save('SummaryReport', { baseEventId: entry.headEventId,
      data: { id: entry.record.id, asOfDate: $('reportAsOf').value || null } }));
    await readFigures();
    renderEditor();
  }));
  // Finalizing keeps the pages as they are now as the next version; the report stays open for editing.
  $('reportFinalize').addEventListener('click', () => armed($('reportFinalize'), () => run(async () => {
    await settle();
    const saved = await save('SummaryReportVersion', { data: { reportId: openId, asOfDate: figures.at, pages: livePages() } });
    versions.unshift(saved);
    renderEditor();
    message(t('report.finalized', { version: saved.record.versionNo }));
  }), t('report.finalizeAgain', { version: (versions[0]?.record.versionNo || 0) + 1 }), 'is-armed'));
  $('reportVersion').addEventListener('change', async () => {
    await settle();
    viewing = $('reportVersion').value;
    renderEditor();
    window.scrollTo({ top: 0 });
  });
  for (const button of document.querySelectorAll('[data-report-add]')) {
    button.addEventListener('click', () => run(() => addBlock(button.dataset.reportAdd)));
  }
  for (const radio of $('reportFigures').querySelectorAll('input')) {
    radio.addEventListener('change', () => run(() => switchFigures(radio.value)));
  }
  $('reportBlockHeading').addEventListener('input', () => typed('heading', $('reportBlockHeading')));
  $('reportBlockText').addEventListener('input', () => typed('text', $('reportBlockText')));
  $('reportBlockHeading').addEventListener('blur', () => { if (textTimer) void flushTyped(); });
  $('reportBlockText').addEventListener('blur', () => { if (textTimer) void flushTyped(); });
  $('reportDepth').addEventListener('change', () => run(saveTableSettings));
  $('reportBlockForm').addEventListener('submit', event => event.preventDefault());
  $('reportBlockDelete').addEventListener('click', () => armed($('reportBlockDelete'), () => run(async () => {
    await settle();
    const entry = chosenEntry();
    if (!entry) return;
    await saveBlock(entry, { deletedAt: new Date().toISOString() });
    chosenBlock = blocksOf(openId)[0]?.record.id || '';
    await coverTitles();
    renderEditor();
  })));
  $('reportPrint').addEventListener('click', print);
  if (window.ResizeObserver) new ResizeObserver(fitPages).observe($('reportPages'));
  else window.addEventListener('resize', fitPages);

  return { load, reset };
};
