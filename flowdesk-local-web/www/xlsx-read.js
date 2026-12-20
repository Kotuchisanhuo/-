'use strict';

// Reading an Excel workbook (.xlsx) without a library (Schema v2 constraint data-import). An
// .xlsx file is a zip of XML files; this takes out the names of the sheets and, for one sheet,
// its cells as lines of text - the same shape a CSV has once it is split, so everything that
// reads a CSV reads a sheet. Nothing here touches the screen or the server.
// What a cell becomes: text as it is (without the phonetic guide Japanese Excel keeps beside it),
// a number as Excel stores it, a date as yyyy-MM-dd (with HH:mm:ss when it has a time), TRUE or
// FALSE, and nothing for an error. A formula gives the value Excel saved for it. Every cell of a
// merged range reads as the one value of the range.
// The old .xls format is another format altogether and is not read.
window.FlowDeskXlsx = (() => {
  const u16 = (bytes, at) => bytes[at] | (bytes[at + 1] << 8);
  const u32 = (bytes, at) => (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;
  const utf8 = new TextDecoder('utf-8');
  const fail = () => { throw new Error('not-xlsx'); };

  // ---- the zip ----------------------------------------------------------------------------------
  // The files in the zip by name, from the directory at its end: how each is packed and where.
  function entriesOf(bytes) {
    let end = -1;
    for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65557); at--) {
      if (u32(bytes, at) === 0x06054b50) { end = at; break; }
    }
    if (end < 0) fail();
    const count = u16(bytes, end + 10);
    let at = u32(bytes, end + 16);
    const entries = new Map();
    for (let index = 0; index < count; index++) {
      if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) fail();
      const nameLength = u16(bytes, at + 28);
      entries.set(utf8.decode(bytes.subarray(at + 46, at + 46 + nameLength)),
        { method: u16(bytes, at + 10), packed: u32(bytes, at + 20), local: u32(bytes, at + 42) });
      at += 46 + nameLength + u16(bytes, at + 30) + u16(bytes, at + 32);
    }
    return entries;
  }
  async function inflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  // The text of one file of the zip, or null when the zip has no such file.
  async function textOf(bytes, entries, name, inflate) {
    const entry = entries.get(name);
    if (!entry) return null;
    const at = entry.local;
    if (at + 30 > bytes.length || u32(bytes, at) !== 0x04034b50) fail();
    const start = at + 30 + u16(bytes, at + 26) + u16(bytes, at + 28);
    const packed = bytes.subarray(start, start + entry.packed);
    if (entry.method === 0) return utf8.decode(packed);
    if (entry.method !== 8) fail();
    return utf8.decode(await inflate(packed));
  }

  // ---- the XML ----------------------------------------------------------------------------------
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const decode = text => text.includes('&') ? text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, code) => {
    if (code[0] !== '#') return named[code] ?? whole;
    const point = code[1] === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return point > 0 && point <= 0x10FFFF ? String.fromCodePoint(point) : '';
  }) : text;
  // Walks the tags of an XML text in order. Names are given without their prefix ("x:row" is
  // "row"); the names of attributes keep theirs.
  function walk(xml, { open = () => {}, close = () => {}, text = () => {} }) {
    const tags = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([^\s/>]+)([^>]*?)(\/?)>|([^<]+)/g;
    const pairs = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    for (let found = tags.exec(xml); found; found = tags.exec(xml)) {
      if (found[1] !== undefined) { text(found[1]); continue; }
      if (found[6] !== undefined) { text(decode(found[6])); continue; }
      if (found[3] === undefined) continue;
      const name = found[3].slice(found[3].indexOf(':') + 1);
      if (found[2]) { close(name); continue; }
      const attributes = {};
      pairs.lastIndex = 0;
      for (let pair = pairs.exec(found[4]); pair; pair = pairs.exec(found[4])) attributes[pair[1]] = decode(pair[2] ?? pair[3]);
      open(name, attributes);
      if (found[5]) close(name);
    }
  }

  // ---- the parts of a workbook ------------------------------------------------------------------
  // The texts that the cells share. The phonetic guide of a text (rPh) is not part of it.
  function sharedStrings(xml) {
    const strings = [];
    let current = null;
    let inText = false;
    let guide = 0;
    walk(xml, {
      open(name) {
        if (name === 'si') current = '';
        else if (name === 'rPh') guide++;
        else if (name === 't') inText = true;
      },
      close(name) {
        if (name === 'si') { strings.push(current ?? ''); current = null; }
        else if (name === 'rPh') guide--;
        else if (name === 't') inText = false;
      },
      text(value) { if (inText && !guide && current !== null) current += value; }
    });
    return strings;
  }
  // Whether a number format shows a date or a time: the built-in ones by their number, one of the
  // workbook's own by the letters of its pattern (outside quotes and brackets).
  function isDateFormat(id, code) {
    if ((id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58)) return true;
    if (!code || /^general$/i.test(code)) return false;
    return /[ymdhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\.|E[+-]/g, ''));
  }
  // For each style a cell can name, whether it shows a date.
  function dateStyles(xml) {
    const formats = new Map();
    const styles = [];
    let inCells = false;
    walk(xml, {
      open(name, attributes) {
        if (name === 'numFmt') formats.set(Number(attributes.numFmtId), attributes.formatCode || '');
        else if (name === 'cellXfs') inCells = true;
        else if (name === 'xf' && inCells) {
          const id = Number(attributes.numFmtId) || 0;
          styles.push(isDateFormat(id, formats.get(id)));
        }
      },
      close(name) { if (name === 'cellXfs') inCells = false; }
    });
    return styles;
  }
  const pad = value => String(value).padStart(2, '0');
  // The day (and time) a number stands for in a cell that shows dates.
  function dateText(serial, date1904) {
    const days = Math.floor(serial + 1e-9);
    const seconds = Math.round((serial - days) * 86400);
    const moment = new Date((date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)) + days * 86400000 + seconds * 1000);
    const day = `${moment.getUTCFullYear()}-${pad(moment.getUTCMonth() + 1)}-${pad(moment.getUTCDate())}`;
    const time = `${pad(moment.getUTCHours())}:${pad(moment.getUTCMinutes())}:${pad(moment.getUTCSeconds())}`;
    if (days === 0) return time;
    return seconds ? `${day} ${time}` : day;
  }
  // "BC12" -> [column 54, row 11], counted from 0.
  function placeOf(reference) {
    const match = /^([A-Za-z]+)(\d+)$/.exec(reference || '');
    if (!match) return null;
    let column = 0;
    for (const letter of match[1].toUpperCase()) column = column * 26 + letter.charCodeAt(0) - 64;
    return [column - 1, Number(match[2]) - 1];
  }
  // The cells of a sheet as lines of text; a line of the sheet that has no cell is an empty line.
  function linesOf(xml, strings, styles, date1904) {
    const lines = [];
    const merged = [];
    let row = -1;
    let column = -1;
    let cell = null;
    let reading = '';
    const put = (line, at, value) => {
      while (lines.length <= line) lines.push([]);
      const cells = lines[line];
      while (cells.length < at) cells.push('');
      cells[at] = value;
    };
    walk(xml, {
      open(name, attributes) {
        if (name === 'row') {
          row = attributes.r ? Number(attributes.r) - 1 : row + 1;
          column = -1;
        } else if (name === 'c') {
          const place = placeOf(attributes.r);
          column = place ? place[0] : column + 1;
          if (place) row = place[1];
          cell = { type: attributes.t || 'n', style: Number(attributes.s) || 0, value: '', inline: '' };
        } else if (cell && name === 'v') reading = 'value';
        else if (cell && name === 't') reading = 'inline';
        else if (name === 'mergeCell') {
          const [first, last] = String(attributes.ref || '').split(':').map(placeOf);
          if (first && last) merged.push([first, last]);
        }
      },
      close(name) {
        if (name === 'v' || name === 't') reading = '';
        if (name !== 'c' || !cell) return;
        let value = cell.value;
        if (cell.type === 's') value = strings[Number(value)] ?? '';
        else if (cell.type === 'inlineStr') value = cell.inline;
        else if (cell.type === 'b') value = value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : '';
        else if (cell.type === 'e') value = '';
        else if (cell.type === 'n' && value !== '') {
          const number = Number(value);
          if (Number.isFinite(number)) value = styles[cell.style] ? dateText(number, date1904) : String(number);
        }
        if (value !== '' && row >= 0 && column >= 0) put(row, column, value);
        cell = null;
      },
      text(value) {
        if (!cell || !reading) return;
        if (reading === 'value') cell.value += value; else cell.inline += value;
      }
    });
    // Excel keeps the value of a merged range in its first cell only.
    for (const [[left, top], [right, bottom]] of merged) {
      const value = lines[top]?.[left] ?? '';
      if (value === '') continue;
      for (let line = top; line <= bottom; line++) for (let at = left; at <= right; at++) put(line, at, value);
    }
    return lines;
  }

  // Opens a workbook: { sheets: the names of its sheets in their order, lines(name): the cells
  // of one sheet as lines of text (the first sheet when the name is not one of them) }.
  // inflate: what unpacks a deflated file of the zip; left out, the browser does it.
  async function open(buffer, { inflate = inflateRaw } = {}) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const entries = entriesOf(bytes);
    const read = name => textOf(bytes, entries, name, inflate);
    const workbook = await read('xl/workbook.xml');
    if (workbook === null) fail();
    const targets = new Map();
    walk(await read('xl/_rels/workbook.xml.rels') || '', {
      open(name, attributes) { if (name === 'Relationship') targets.set(attributes.Id, attributes.Target || ''); }
    });
    const sheets = [];
    let date1904 = false;
    walk(workbook, {
      open(name, attributes) {
        if (name === 'workbookPr') date1904 = ['1', 'true'].includes(attributes.date1904);
        if (name !== 'sheet') return;
        const id = Object.entries(attributes).find(([key]) => key === 'id' || key.endsWith(':id'))?.[1];
        const target = targets.get(id) || `worksheets/sheet${sheets.length + 1}.xml`;
        sheets.push({ name: attributes.name || '', path: target.startsWith('/') ? target.slice(1) : `xl/${target}` });
      }
    });
    if (!sheets.length) fail();
    let shared = null;
    const lines = new Map();
    return {
      sheets: sheets.map(sheet => sheet.name),
      async lines(name) {
        const sheet = sheets.find(item => item.name === name) || sheets[0];
        if (!lines.has(sheet.name)) {
          shared ??= { strings: sharedStrings(await read('xl/sharedStrings.xml') || ''), styles: dateStyles(await read('xl/styles.xml') || '') };
          const xml = await read(sheet.path);
          if (xml === null) fail();
          lines.set(sheet.name, linesOf(xml, shared.strings, shared.styles, date1904));
        }
        return lines.get(sheet.name);
      }
    };
  }
  // Whether the bytes are a zip, which is what an .xlsx file is.
  const looksLikeXlsx = buffer => {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04;
  };

  return { open, looksLikeXlsx };
})();
