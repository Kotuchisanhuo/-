'use strict';

// Two parts of the settings (Schema v2 constraints data-import and data-exchange).
// "Data of the past": an administrator picks a file (Excel, CSV or JSON), says what it holds -
// rows of the overview, or daily records with their hours - and which column is what, looks at
// what the import would do, and imports. It is done once, for what there was before the app.
// "Import": what other tools hand over from now on is read by the app itself; this part only
// has the files read at once and shows what was read. Reading a file is import-data.js; finding
// and saving the rows is the server's.
window.createFlowDeskImport = function createFlowDeskImport({ t, element, api, run, message, describeError, uiError, apiReason,
  locale, getMemberId, memberName, kindLabel, refresh }) {
  const $ = id => document.getElementById(id);
  const data = window.FlowDeskImportData;
  const xlsx = window.FlowDeskXlsx;
  const moment =new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const count = new Intl.NumberFormat(locale);
  const levels = ['Title', 'Version', 'Task', 'LanguageRow'];
  const fixedInputs = { title: 'importFixedTitle', version: 'importFixedVersion', task: 'importFixedTask', language: 'importFixedLanguage' };
  // What a column of a record of work can be.
  const workFields = ['member', 'date', 'hours', 'minutes', 'indirect', 'proposed', 'progress', 'text', 'blockers', 'plan'];
  // The largest request the server reads is 2 MB; a file that makes a longer one is split by hand.
  const requestLimit = 1900000;
  // The sheet of the template workbook that holds each kind of data.
  const templateSheets = { rows: '総覧', work: '作業' };
  let targets = [];
  let runs = [];
  // The file that is open: its name, its fingerprint, its bytes, and whether it is JSON.
  let file = null;
  let table = { columns: [], records: [] };
  let choices = {};
  // The trial run that was made for the choices as they are now; any change takes it back.
  let checked = false;
  // The member the folders were last checked for: once for each, each time the page is opened.
  let autoFor = '';

  const showIn = id => error => {
    $(id).textContent = error ? describeError(error) : '';
    $(id).hidden = !error;
  };
  const showError = showIn('importError');
  const showExchangeError = showIn('exchangeError');
  const mode = () => $('importMode').value;
  const nameLabels = () => ({ title: kindLabel('Title'), version: kindLabel('Version'), task: kindLabel('Task'), language: t('label.language') });
  const uncheck = () => { checked = false; $('importApply').disabled = true; $('importResult').hidden = true; };
  // A workbook made from the template has a sheet for each kind of data: the one of the kind that is chosen is opened.
  const pickSheet = () => { if (file?.book?.sheets.includes(templateSheets[mode()])) $('importSheet').value = templateSheets[mode()]; };

  // ---- the file -----------------------------------------------------------------------------------
  async function fingerprint(buffer) {
    const digest = await window.crypto.subtle.digest('SHA-256', buffer);
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }
  // The text of a file. Left to itself the encoding is UTF-8 when the bytes are valid UTF-8,
  // and Shift_JIS otherwise (what a sheet saved as CSV on a Japanese PC usually is).
  function decode(buffer, encoding) {
    if (encoding) return new TextDecoder(encoding).decode(buffer);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
    catch { return new TextDecoder('shift_jis').decode(buffer); }
  }
  // The content of a file as import-data reads it: a parsed document for JSON, the text for CSV.
  function contentOf(buffer, json, encoding) {
    const text = decode(buffer, encoding).replace(/^﻿/, '');
    return json || /^\s*[[{]/.test(text) ? { json: JSON.parse(text) } : { text };
  }
  // An Excel workbook (.xlsx) is opened by xlsx-read.js; the old .xls format is told apart by
  // its first bytes and refused with what to do about it.
  async function openBook(buffer) {
    const head = new Uint8Array(buffer.slice(0, 4));
    if (head[0] === 0xD0 && head[1] === 0xCF && head[2] === 0x11 && head[3] === 0xE0) throw uiError('import.oldXls');
    try { return await xlsx.open(buffer); }
    catch (error) { throw error.message === 'not-xlsx' ? uiError('import.badXlsx') : error; }
  }
  async function openFile(picked) {
    const buffer = await picked.arrayBuffer();
    const isBook = /\.xlsx?$/i.test(picked.name) || xlsx.looksLikeXlsx(buffer);
    file = null;
    table = { columns: [], records: [] };
    let book = null;
    try { if (isBook) book = await openBook(buffer); }
    catch (error) { render(); throw error; }
    file = { name: picked.name, hash: await fingerprint(buffer), buffer, json: !book && /\.json$/i.test(picked.name), book };
    if (book) $('importSheet').replaceChildren(...book.sheets.map(name => new Option(name, name)));
    pickSheet();
    await readFile();
  }
  // Reads the open file again with the choices of the screen: the encoding, and for a CSV the
  // separator and the line of the headings, for a JSON where its records are, for an Excel
  // workbook its sheet and the line of the headings.
  async function readFile(keepChoices = false) {
    showError(null);
    if (!file) return;
    try {
      const content = file.book ? { lines: await file.book.lines($('importSheet').value) }
        : contentOf(file.buffer, file.json, $('importEncoding').value);
      file.json = content.json !== undefined;
      if (file.json) {
        const paths = data.recordPaths(content.json);
        if (!paths.length) throw uiError('import.noRecords');
        const before = $('importRecordPath').value;
        $('importRecordPath').replaceChildren(...paths.map(({ path, count: size }) =>
          new Option(t('import.pathOption', { path: path || t('import.pathRoot'), count: count.format(size) }), path)));
        if (paths.some(({ path }) => path === before)) $('importRecordPath').value = before;
      }
      table = data.tableOf(content, { recordPath: $('importRecordPath').value, delimiter: $('importDelimiter').value,
        headerLine: $('importHeaderLine').value });
    } catch (error) {
      table = { columns: [], records: [] };
      showError(error instanceof SyntaxError ? uiError('import.badJson') : error.message === 'not-xlsx' ? uiError('import.badXlsx') : error);
    }
    if (!keepChoices) {
      // A heading that fits a field of several levels is taken for the lowest one: a line of a
      // sheet is most often a language row. A file of work is matched with what a record of work
      // holds instead.
      const workLabels = Object.fromEntries(workFields.map(key => [key, t('import.work.' + key)]));
      choices = data.suggest(table.columns, [...levels].reverse().flatMap(level => targets.filter(item => item.entity === level)), nameLabels(),
        mode() === 'work' ? workLabels : null);
    }
    checked = false;
    render();
  }

  // ---- the screen ---------------------------------------------------------------------------------
  function targetSelect(column) {
    const select = element('select');
    select.setAttribute('aria-label', t('import.targetOf', { name: column }));
    select.append(new Option(t('import.skip'), ''));
    const names = element('optgroup');
    names.label = t('import.names');
    for (const [key, label] of Object.entries(nameLabels())) names.append(new Option(t('import.nameOf', { label }), 'name:' + key));
    select.append(names);
    if (mode() === 'work') {
      const group = element('optgroup');
      group.label = t('import.workGroup');
      for (const key of workFields) group.append(new Option(t('import.work.' + key), 'work:' + key));
      select.append(group);
    } else if (mode() === 'rows') {
      for (const level of levels) {
        const group = element('optgroup');
        group.label = kindLabel(level);
        // The level is part of the name: a closed list shows the choice alone, and several
        // levels have a field of the same name (the status, the dates).
        for (const target of targets.filter(item => item.entity === level)) {
          group.append(new Option(t('import.fieldOf', { level: kindLabel(level), label: target.label }), target.key));
        }
        if (group.children.length) select.append(group);
      }
    }
    select.value = choices[column] || '';
    if (select.value !== (choices[column] || '')) { select.value = ''; delete choices[column]; }
    select.addEventListener('change', () => {
      // A name, and a field, are given by one column each.
      if (select.value) for (const other of Object.keys(choices)) if (other !== column && choices[other] === select.value) delete choices[other];
      if (select.value) choices[column] = select.value; else delete choices[column];
      checked = false;
      render();
    });
    return select;
  }
  function render() {
    const open = Boolean(file) && table.columns.length > 0;
    $('importWork').hidden = !open;
    $('importEncodingField').hidden = Boolean(file?.book);
    $('importSheetField').hidden = !file?.book;
    $('importDelimiterField').hidden = !file || file.json || Boolean(file.book);
    $('importHeaderField').hidden = !file || file.json;
    $('importPathField').hidden = !file || !file.json || $('importRecordPath').options.length < 2;
    $('importRecordCount').textContent = open ? t('import.recordCount', { count: count.format(table.records.length) }) : '';
    $('importColumns').replaceChildren(...table.columns.map(column => {
      const row = element('tr');
      const name = element('th', '', column);
      name.scope = 'row';
      const sample = table.records.map(({ record }) => record[column]).find(value => value !== null && value !== undefined && String(value).trim() !== '');
      const cell = element('td');
      cell.append(targetSelect(column));
      row.append(name, element('td', 'import-sample', sample === undefined ? t('common.dash') : String(sample)), cell);
      return row;
    }));
    // A name that no column gives can be typed once for the whole file.
    const taken = new Set(Object.values(choices));
    for (const [key, id] of Object.entries(fixedInputs)) $(id).disabled = taken.has('name:' + key);
    $('importApply').disabled = !checked;
    if (!checked) $('importResult').hidden = true;
    renderRuns();
  }
  function renderResult(answer) {
    const { result } = answer;
    $('importResult').hidden = false;
    $('importBefore').hidden = !answer.importedBefore;
    if (answer.importedBefore) $('importBefore').textContent = t('import.before', { date: moment.format(new Date(answer.importedBefore)) });
    const line = (label, numbers) => {
      const row = element('tr');
      const head = element('th', '', label);
      head.scope = 'row';
      row.append(head, ...['created', 'updated', 'unchanged'].map(key => element('td', 'is-number', count.format(numbers?.[key] || 0))));
      return row;
    };
    const work = result.work || {};
    $('importCounts').replaceChildren(...levels.map(level => line(kindLabel(level), result.counts[level])),
      ...(mode() === 'work' || work.created || work.updated || work.unchanged ? [line(t('import.workRecords'), work)] : []));
    const added = result.languagesAdded || [];
    $('importLanguages').hidden = !added.length;
    $('importLanguages').textContent = added.length ? t('import.languagesAdded', { names: added.join(t('format.separator')) }) : '';
    const problems = result.problems || [];
    $('importProblemsHead').hidden = !problems.length;
    $('importProblemsHead').textContent = t('import.problems', { count: count.format(result.problemCount) });
    $('importProblems').replaceChildren(...problems.map(({ line: at, reason }) =>
      element('li', '', t('import.problemLine', { line: at, reason: apiReason(reason) || reason }))));
  }
  // The record of one import as a line. byWhom: with the member who imported (a file that the
  // app read by itself was imported by nobody at the screen).
  function runRow(record, byWhom) {
    const row = element('tr');
    const result = record.result || {};
    const sum = key => levels.reduce((total, level) => total + (result.counts?.[level]?.[key] || 0), 0) + (result.work?.[key] || 0);
    const at = new Date(record.createdAt);
    const name = element('th', '', record.fileName);
    name.scope = 'row';
    row.append(element('td', '', Number.isNaN(at.getTime()) ? t('common.dash') : moment.format(at)), name);
    if (byWhom) row.append(element('td', '', memberName(record.createdByMemberId)));
    row.append(element('td', 'is-number', count.format(record.rowCount)));
    // A file that could not be read at all says why in place of its numbers.
    if (result.failure) {
      const failed = element('td', 'import-failure', apiReason(result.failure) || result.failure);
      failed.colSpan = 3;
      row.append(failed);
    } else {
      row.append(element('td', 'is-number', count.format(sum('created'))), element('td', 'is-number', count.format(sum('updated'))), notTaken(result));
    }
    return row;
  }
  // How many lines were not taken; opened, it says which lines and why (the first of them, as
  // the record of the import keeps them).
  function notTaken(result) {
    const cell = element('td', 'is-number');
    const problems = result.problems || [];
    if (!problems.length) { cell.textContent = count.format(result.problemCount || 0); return cell; }
    const details = element('details', 'import-reasons');
    const list = element('ul', 'import-problems');
    list.append(...problems.map(({ line: at, reason }) => element('li', '', t('import.problemLine', { line: at, reason: apiReason(reason) || reason }))));
    details.append(element('summary', '', count.format(result.problemCount || problems.length)), list);
    cell.append(details);
    return cell;
  }
  // The files the app read by itself are named with their folder ("BUG/bug.json"); a file that
  // was picked on this screen has a name without one. Each kind is listed on its own part of the settings.
  function renderRuns() {
    const byItself = ({ record }) => String(record.fileName).includes('/');
    $('importRuns').replaceChildren(...runs.filter(byItself).slice(0, 30).map(({ record }) => runRow(record, false)));
    const byHand = runs.filter(item => !byItself(item)).slice(0, 30);
    $('migrationRunsWrap').hidden = !byHand.length;
    $('migrationRuns').replaceChildren(...byHand.map(({ record }) => runRow(record, true)));
  }

  // ---- the trial run and the import -----------------------------------------------------------------
  function fixedNames() {
    const fixed = {};
    for (const [key, id] of Object.entries(fixedInputs)) if (!$(id).disabled && $(id).value.trim()) fixed[key] = $(id).value.trim();
    return fixed;
  }
  function currentDefinition() {
    return data.definitionOf({ mode: mode(), encoding: $('importEncoding').value, delimiter: $('importDelimiter').value,
      headerLine: Math.max(1, Number($('importHeaderLine').value) || 1), recordPath: $('importRecordPath').value,
      sheet: file?.book ? $('importSheet').value : '', choices, fixed: fixedNames() });
  }
  function bodyOf(payload, { fileName, fileHash, dryRun }) {
    if (!payload.rows.length && !payload.work.length) throw uiError('import.noRows');
    const body = { memberId: getMemberId(), dryRun, fileName, fileHash, rows: payload.rows, work: payload.work };
    if (JSON.stringify(body).length > requestLimit) throw uiError('import.tooLarge');
    return body;
  }
  // How far a trial run or an import is: the lines that are done of all the lines. Without
  // numbers the bar only shows that something is going on.
  function showProgress(done, total) {
    $('importProgress').hidden = done === null;
    const bar = $('importProgressBar');
    if (done === null || done === undefined) { bar.removeAttribute('value'); $('importProgressText').textContent = ''; return; }
    bar.max = total;
    bar.value = done;
    $('importProgressText').textContent = t('import.progress', { done: count.format(done), total: count.format(total) });
  }
  // A file of many lines goes to the server in parts, so that the screen can show how far it is.
  // The server counts on from part to part and records the import once, with the last part
  // (Schema v2 constraint data-import). Each part is saved as a whole or not at all.
  async function send(dryRun) {
    showError(null);
    const definition = currentDefinition();
    const payload = data.payloadOf(table, definition);
    const about = { fileName: file.name, fileHash: file.hash, dryRun };
    const lines = [...payload.rows.map(row => ['rows', row]), ...payload.work.map(item => ['work', item])];
    const size = data.partSize(lines.length);
    try {
      if (lines.length <= size) {
        showProgress(undefined);
        return await api('/api/import', { method: 'POST', body: bodyOf(payload, about) });
      }
      const sequence = globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2);
      let answer = null;
      for (let start = 0; start < lines.length; start += size) {
        showProgress(start, lines.length);
        const part = lines.slice(start, start + size);
        const body = { ...bodyOf({ rows: part.filter(([kind]) => kind === 'rows').map(([, line]) => line),
          work: part.filter(([kind]) => kind === 'work').map(([, line]) => line) }, about), sequence, more: start + size < lines.length };
        try { answer = await api('/api/import', { method: 'POST', body }); }
        catch (error) {
          // What the parts before this one saved stays saved: the import is closed, so that it is
          // on record with what it did. The file can be imported again; lines that are in are left as they are.
          if (start > 0 && !dryRun) {
            try { await api('/api/import', { method: 'POST', direct: true, body: { memberId: getMemberId(), ...about, sequence, more: false, rows: [], work: [] } }); }
            catch { /* the error of the part itself is the one to show */ }
          }
          throw error;
        }
      }
      showProgress(lines.length, lines.length);
      return answer;
    } finally { showProgress(null); }
  }
  $('importCheck').addEventListener('click', () => run(async () => {
    renderResult(await send(true));
    checked = true;
    $('importApply').disabled = false;
  }, showError));
  $('importApply').addEventListener('click', () => run(async () => {
    const answer = await send(false);
    checked = false;
    $('importApply').disabled = true;
    renderResult(answer);
    await loadRuns();
    renderRuns();
    // The imported rows are on every page from now on.
    await refresh();
    message(t('import.done'));
  }, showError));

  // ---- what other tools hand over: read by the app itself ----------------------------------------------
  // Has the server read what is new in the folders for handing files over. quiet: the check that
  // runs by itself when the app is opened - it says nothing when there was nothing new.
  async function checkFolders(quiet) {
    showExchangeError(null);
    const found = await readExchange(quiet);
    if (found.files) {
      await loadRuns();
      renderRuns();
      await refresh();
      message(t('import.autoDone', { files: count.format(found.files), changed: count.format(found.changed),
        problems: count.format(found.problems) }), found.problems > 0);
    } else if (!quiet) message(t('import.autoNone'));
  }
  // What other tools put into the folders for handing files over: read by the server, for
  // whichever member has the app open (Schema v2 constraint data-exchange).
  const readExchange = quiet => api('/api/exchange/import', { method: 'POST', direct: quiet, body: { memberId: getMemberId() } });
  // Once for each member, each time the page is opened: every member's screen has the files of
  // other tools read. A failure is left for the import page to show.
  function auto() {
    const member = getMemberId();
    if (!member || autoFor === member) return;
    autoFor = member;
    run(() => checkFolders(true), error => console.warn(error));
  }
  $('importFolderCheck').addEventListener('click', () => run(() => checkFolders(false), showExchangeError));

  // ---- reading from the server -------------------------------------------------------------------------
  // The records of the imports are the administrators' to read; another member gets none.
  async function loadRuns() {
    const member = encodeURIComponent(getMemberId());
    runs = (await api(`/api/records?entity=ImportRun&memberId=${member}`)).records
      .sort((a, b) => String(b.record.createdAt).localeCompare(String(a.record.createdAt)));
  }
  async function load() {
    showError(null);
    showExchangeError(null);
    if (!targets.length) targets = (await api('/api/import/targets')).targets;
    await loadRuns();
    render();
  }
  function reset() {
    file = null;
    table = { columns: [], records: [] };
    choices = {};
    checked = false;
    runs = [];
    autoFor = '';
    $('importFile').value = '';
    render();
  }

  $('importFile').addEventListener('change', () => {
    const picked = $('importFile').files[0];
    if (picked) void openFile(picked).catch(showError);
  });
  for (const id of ['importEncoding', 'importDelimiter', 'importHeaderLine', 'importRecordPath', 'importSheet']) {
    $(id).addEventListener('change', () => { void readFile(); });
  }
  // Another kind of data: the sheet of the template that holds it, and the columns matched anew.
  $('importMode').addEventListener('change', () => { pickSheet(); void readFile(); });
  for (const id of Object.values(fixedInputs)) $(id).addEventListener('input', uncheck);

  return { load, reset, auto };
};
