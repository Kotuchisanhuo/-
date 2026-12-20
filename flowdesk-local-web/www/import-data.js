'use strict';

// Reading a file from outside (Schema v2 constraint data-import). Nothing here touches the
// screen or the server: a CSV or JSON text becomes a table of records with named columns, and a
// table with the choices made for it becomes the plain rows the server takes - the names of a
// title, a version, a task and a language, and values for their fields.
window.FlowDeskImportData = (() => {
  const nameKeys = ['title', 'version', 'task', 'language'];

  // ---- CSV --------------------------------------------------------------------------------------
  // The separator that splits the first lines into the most columns, the same number each time.
  function detectDelimiter(text) {
    const sample = text.split(/\r?\n/).filter(line => line.trim()).slice(0, 10);
    let best = ',';
    let score = 0;
    for (const candidate of [',', '\t', ';']) {
      const counts = sample.map(line => parseCsv(line, candidate)[0]?.length || 0);
      const steady = counts.length && counts.every(count => count === counts[0]);
      const value = (counts[0] || 0) * (steady ? 2 : 1);
      if ((counts[0] || 0) > 1 && value > score) { best = candidate; score = value; }
    }
    return best;
  }
  // The cells of a CSV text, line by line. A cell in double quotes keeps its separators and line
  // breaks; two double quotes inside one stand for one.
  function parseCsv(text, delimiter = ',') {
    const source = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
    const lines = [];
    let line = [];
    let cell = '';
    let quoted = false;
    let wasQuoted = false;
    const endCell = () => { line.push(wasQuoted ? cell : cell.trim()); cell = ''; wasQuoted = false; };
    for (let at = 0; at < source.length; at++) {
      const char = source[at];
      if (quoted) {
        if (char === '"') {
          if (source[at + 1] === '"') { cell += '"'; at++; } else quoted = false;
        } else cell += char;
      } else if (char === '"' && !cell.trim()) { quoted = true; wasQuoted = true; cell = ''; }
      else if (char === delimiter) endCell();
      else if (char === '\n' || char === '\r') {
        if (char === '\r' && source[at + 1] === '\n') at++;
        endCell();
        lines.push(line);
        line = [];
      } else cell += char;
    }
    if (cell || wasQuoted || line.length) { endCell(); lines.push(line); }
    return lines;
  }
  // A table from the lines of a CSV: the line of the headings names the columns, every line
  // after it that is not empty is a record. A heading that is empty or repeated gets a name.
  function tableFromCsv(text, { delimiter = '', headerLine = 1 } = {}) {
    return tableFromLines(parseCsv(text, delimiter || detectDelimiter(text)), headerLine);
  }
  // The same for lines that are already split into cells: those of a CSV, or of a sheet of an
  // Excel workbook (xlsx-read.js).
  function tableFromLines(lines, headerLine = 1) {
    const head = lines[headerLine - 1] || [];
    const width = Math.max(head.length, ...lines.slice(headerLine).map(line => line.length), 0);
    const columns = [];
    for (let index = 0; index < width; index++) {
      const base = String(head[index] ?? '').trim() || `#${index + 1}`;
      let name = base;
      for (let copy = 2; columns.includes(name); copy++) name = `${base} (${copy})`;
      columns.push(name);
    }
    const records = [];
    lines.slice(headerLine).forEach((line, offset) => {
      if (!line.some(cell => String(cell).trim() !== '')) return;
      const record = {};
      columns.forEach((name, index) => { record[name] = line[index] ?? ''; });
      records.push({ line: headerLine + offset + 1, record });
    });
    return { columns, records };
  }

  // ---- JSON -------------------------------------------------------------------------------------
  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  // Where the records of a JSON document may be: every list of objects in it, by its path
  // ('' for a document that is such a list itself), the longest first.
  function recordPaths(document) {
    const found = [];
    const walk = (value, path, depth) => {
      if (Array.isArray(value)) {
        if (value.length && value.every(isRecord)) found.push({ path, count: value.length });
        return;
      }
      if (!isRecord(value) || depth > 6) return;
      for (const [key, inner] of Object.entries(value)) walk(inner, path ? `${path}.${key}` : key, depth + 1);
    };
    walk(document, '', 0);
    return found.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
  }
  function valueAt(document, path) {
    return path ? path.split('.').reduce((value, key) => (isRecord(value) ? value[key] : undefined), document) : document;
  }
  // One level of names for a record that holds objects inside: { a: { b: 1 } } reads as "a.b".
  function flatten(record, prefix = '', depth = 0, out = {}) {
    for (const [key, value] of Object.entries(record)) {
      const name = prefix ? `${prefix}.${key}` : key;
      if (isRecord(value) && depth < 3) flatten(value, name, depth + 1, out);
      else if (Array.isArray(value)) out[name] = value.every(item => !isRecord(item) && !Array.isArray(item)) ? value.join(', ') : JSON.stringify(value);
      else out[name] = value;
    }
    return out;
  }
  function tableFromJson(document, path = '') {
    const list = valueAt(document, path);
    const records = (Array.isArray(list) ? list : []).filter(isRecord).map((item, index) => ({ line: index + 1, record: flatten(item) }));
    const columns = [];
    for (const { record } of records) for (const key of Object.keys(record)) if (!columns.includes(key)) columns.push(key);
    return { columns, records };
  }

  // ---- from a table to rows ------------------------------------------------------------------------
  const plain = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
  // How many lines of a file go to the server at a time: about a twentieth of the file, so that
  // the progress moves in steps one can see, but never so few that a large file takes hundreds
  // of requests, nor so many that a step takes minutes. A file up to that many lines goes at once.
  function partSize(total) {
    return Math.min(500, Math.max(50, Math.ceil(total / 20)));
  }

  // Other words people write over a column, besides the label the app has for it: for a field
  // of a row, and for what a record of work holds (the keys of workKeys below).
  const fieldWords = { ownerMemberId: ['担当者'] };
  const workWords = { member: ['利用者', '氏名', '名前', '作業者', 'member'], date: ['日付', 'date'], hours: ['時間', '工数', '作業時間', 'hours'],
    minutes: ['分', 'minutes'], indirect: ['間接作業'], proposed: ['累計NG', 'NG数', 'NG'], progress: ['進捗率', 'progress'],
    text: ['内容', '本日の完了内容'], blockers: ['課題'], plan: ['予定', '明日の予定'] };
  // A first guess at which column is what, from the words of the headings: the four names by
  // the words people use for them, a field by its label or its key. workLabels: for a file whose
  // records are work, the label of each thing a record holds ({ member: '利用者名', ... }); the
  // columns are then matched with those instead of with the fields of the rows.
  function suggest(columns, targets, labels, workLabels = null) {
    const choices = {};
    const taken = new Set();
    const words = { title: [labels.title, 'title', 'タイトル名'], version: [labels.version, 'version', 'ver', 'バージョン名'],
      task: [labels.task, 'task', 'タスク名'], language: [labels.language, 'language', 'lang', '言語名'] };
    const short = label => String(label).replace(/[（(].*$/, '');
    for (const column of columns) {
      const text = plain(column);
      const name = nameKeys.find(key => !taken.has('name:' + key) && words[key].some(word => plain(word) === text));
      if (name) { choices[column] = 'name:' + name; taken.add('name:' + name); continue; }
      if (workLabels) {
        const kind = Object.keys(workLabels).find(key => !taken.has('work:' + key) &&
          [workLabels[key], short(workLabels[key]), ...(workWords[key] || [])].some(word => plain(word) === text));
        if (kind) { choices[column] = 'work:' + kind; taken.add('work:' + kind); }
        continue;
      }
      const target = targets.find(item => !taken.has(item.key) &&
        [item.label, item.field, item.key, short(item.label), ...(fieldWords[item.field] || [])].some(word => plain(word) === text));
      if (target) { choices[column] = target.key; taken.add(target.key); }
    }
    return choices;
  }
  // The rows for the server. choices: for each column 'name:title' (version, task, language),
  // a field ("LanguageRow.volume"), or nothing. fixed: a name that is the same for every line
  // when no column gives it. A line without any name is left out and counted.
  function toRows(table, { choices = {}, fixed = {} } = {}) {
    const nameColumn = {};
    const fieldColumns = [];
    for (const [column, choice] of Object.entries(choices)) {
      if (!choice || !table.columns.includes(column)) continue;
      if (choice.startsWith('name:')) nameColumn[choice.slice(5)] = column;
      else fieldColumns.push([column, choice]);
    }
    const rows = [];
    let empty = 0;
    for (const { line, record } of table.records) {
      const row = { line, values: {} };
      for (const key of nameKeys) {
        const value = nameColumn[key] ? record[nameColumn[key]] : fixed[key];
        row[key] = value === null || value === undefined ? '' : String(value).trim();
      }
      if (!nameKeys.some(key => row[key])) { empty++; continue; }
      for (const [column, target] of fieldColumns) {
        const value = record[column];
        if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) continue;
        row.values[target] = typeof value === 'number' ? value : String(value);
      }
      rows.push(row);
    }
    return { rows, empty };
  }
  // The names of a line: from the columns chosen for them, or the same for every line.
  function namesOf(record, nameColumn, fixed) {
    const names = {};
    for (const key of nameKeys) {
      const value = nameColumn[key] ? record[nameColumn[key]] : fixed[key];
      names[key] = value === null || value === undefined ? '' : String(value).trim();
    }
    return names;
  }
  const nameColumns = (table, choices) => Object.fromEntries(Object.entries(choices)
    .filter(([column, choice]) => choice?.startsWith('name:') && table.columns.includes(column)).map(([column, choice]) => [choice.slice(5), column]));

  // ---- work: a file whose every record is what one member did on one day ---------------------------
  const workKeys = { member: 'member', date: 'date', hours: 'hours', minutes: 'minutes', proposed: 'proposedTotal', progress: 'progress', text: 'completedToday',
    blockers: 'blockers', plan: 'tomorrowPlan', indirect: 'indirectWorkName' };
  function toWork(table, { choices = {}, fixed = {} } = {}) {
    const columns = nameColumns(table, choices);
    const fields = Object.entries(choices).filter(([column, choice]) => choice?.startsWith('work:') && table.columns.includes(column) &&
      Object.hasOwn(workKeys, choice.slice(5))).map(([column, choice]) => [column, workKeys[choice.slice(5)]]);
    const work = [];
    let empty = 0;
    for (const { line, record } of table.records) {
      const given = {};
      for (const [column, key] of fields) {
        const value = record[column];
        if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) continue;
        given[key] = typeof value === 'number' ? value : String(value);
      }
      // A line that says what indirect work it was belongs to no row: the names that are the same
      // for every line are not put on it (names in its own columns are, and the server refuses them).
      const names = namesOf(record, columns, given.indirectWorkName ? {} : fixed);
      if (!given.indirectWorkName && !nameKeys.some(key => names[key])) { empty++; continue; }
      work.push({ line, ...names, ...given });
    }
    return { work, empty };
  }

  // The way a file is read, and nothing else. mode: rows (a record is a language row with its
  // values) or work (a record is the work of one member on one day).
  function definitionOf({ mode = 'rows', encoding = '', delimiter = '', headerLine = 1, recordPath = '', sheet = '', choices = {}, fixed = {} }) {
    const definition = { mode: mode === 'work' ? 'work' : 'rows', encoding, delimiter, headerLine, recordPath,
      choices: { ...choices }, fixed: { ...fixed } };
    // The sheet of an Excel workbook; a CSV or JSON file has none.
    if (sheet) definition.sheet = sheet;
    return definition;
  }
  // The table of a file read the way a definition says. json: the parsed document; text: a CSV;
  // lines: the cells of the sheet of an Excel workbook that the definition names.
  function tableOf({ json, text, lines }, definition = {}) {
    if (lines !== undefined) return tableFromLines(lines, Math.max(1, Number(definition.headerLine) || 1));
    if (json !== undefined) {
      const paths = recordPaths(json);
      const path = paths.some(item => item.path === definition.recordPath) ? definition.recordPath : paths[0]?.path ?? '';
      return tableFromJson(json, path);
    }
    return tableFromCsv(text, { delimiter: definition.delimiter || '', headerLine: Math.max(1, Number(definition.headerLine) || 1) });
  }
  // What goes to the server for a table read by a definition: rows, or records of work.
  function payloadOf(table, definition = {}) {
    if (definition.mode === 'work') { const { work, empty } = toWork(table, definition); return { rows: [], work, empty }; }
    const { rows, empty } = toRows(table, definition);
    return { rows, work: [], empty };
  }

  return { nameKeys, detectDelimiter, parseCsv, tableFromCsv, tableFromLines, recordPaths, valueAt, flatten, tableFromJson, suggest, toRows,
    toWork, definitionOf, tableOf, payloadOf, partSize };
})();
