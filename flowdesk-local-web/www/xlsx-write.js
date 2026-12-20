'use strict';

// Writing an Excel workbook (.xlsx) without a library (Schema v2 constraint overview-export):
// the counterpart of xlsx-read.js. One sheet, with texts, numbers and real dates, a few styles,
// and rows that fold. Nothing here touches the screen or the server.
window.FlowDeskXlsxWrite = (() => {
  const encoder = new TextEncoder();
  const namespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const packages = 'http://schemas.openxmlformats.org/package/2006';
  const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

  // ---- the XML ----------------------------------------------------------------------------------
  // Characters XML cannot hold are left out, and a text that looks like one of Excel's own
  // escapes (_x0041_) is kept as it is written. A cell holds 32,767 characters.
  const escape = value => String(value).slice(0, 32767).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/_x(?=[0-9A-Fa-f]{4}_)/g, '_x005F_x')
    .replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]));
  // 0 -> "A", 27 -> "AB".
  function columnName(index) {
    let name = '';
    for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) name = String.fromCharCode(65 + (rest - 1) % 26) + name;
    return name;
  }
  // The day Excel counts a date as (1 is 1900-01-01, with the leap day that year did not have);
  // null for what is not a date Excel can hold.
  function serialOf(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
    const day = Math.round(Date.parse(date + 'T00:00:00Z') / 86400000) + 25569;
    return day > 60 ? day : null;
  }
  // Excel allows no : \ / ? * [ ] in the name of a sheet, and 31 characters.
  const sheetName = name => String(name).replace(/[:\\/?*[\]]/g, ' ').slice(0, 31) || 'Sheet1';

  // The styles the cells ask for, each kept once. style: { format, bold, color, fill, align, wrap }.
  function styleBook(font) {
    const fonts = [`<font><sz val="11"/><name val="${escape(font)}"/></font>`];
    const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
    const formats = [];
    const styles = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
    const known = new Map([['{}', 0]]);
    const place = (list, item) => { const at = list.indexOf(item); return at >= 0 ? at : list.push(item) - 1; };
    function of(style = {}) {
      const key = JSON.stringify(style);
      if (known.has(key)) return known.get(key);
      const { format, bold, color, fill, align, wrap } = style;
      const fontId = place(fonts, `<font>${bold ? '<b/>' : ''}<sz val="11"/>${color ? `<color rgb="FF${color}"/>` : ''}<name val="${escape(font)}"/></font>`);
      const fillId = fill ? place(fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
      const formatId = format ? 164 + place(formats, format) : 0;
      const alignment = `<alignment vertical="center"${align ? ` horizontal="${align}"` : ''}${wrap ? ' wrapText="1"' : ''}/>`;
      styles.push(`<xf numFmtId="${formatId}" fontId="${fontId}" fillId="${fillId}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" ` +
        `applyFill="1" applyAlignment="1">${alignment}</xf>`);
      known.set(key, styles.length - 1);
      return styles.length - 1;
    }
    const xml = () => `${declaration}<styleSheet xmlns="${namespace}">` +
      (formats.length ? `<numFmts count="${formats.length}">${formats.map((code, at) => `<numFmt numFmtId="${164 + at}" formatCode="${escape(code)}"/>`).join('')}</numFmts>` : '') +
      `<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills>` +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      `<cellXfs count="${styles.length}">${styles.join('')}</cellXfs>` +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
    return { of, xml };
  }
  function cellXml(cell, reference, styles) {
    if (!cell) return '';
    const style = cell.style ? ` s="${styles.of(cell.style)}"` : '';
    const serial = cell.date ? serialOf(cell.date) : null;
    if (serial != null) return `<c r="${reference}"${style}><v>${serial}</v></c>`;
    if (typeof cell.number === 'number' && Number.isFinite(cell.number)) return `<c r="${reference}"${style}><v>${cell.number}</v></c>`;
    const text = cell.text ?? cell.date;
    if (text == null || text === '') return style ? `<c r="${reference}"${style}/>` : '';
    return `<c r="${reference}"${style} t="inlineStr"><is><t xml:space="preserve">${escape(text)}</t></is></c>`;
  }
  // sheet: { name, widths: [characters], frozen: the columns that stay in view, heading: [cell],
  // rows: [{ cells: [cell], level: how deep the row stands, folded: the rows under it are
  // folded away, hidden: a row above it is folded }] }. A cell: { text | number | date, style }.
  // The first line is the heading: it stays in view, is printed on every page and filters.
  function sheetXml(sheet, styles) {
    const lines = [{ cells: sheet.heading }, ...sheet.rows];
    const last = `${columnName(sheet.heading.length - 1)}${lines.length}`;
    const depth = Math.max(0, ...sheet.rows.map(row => row.level || 0));
    const body = lines.map(({ cells, level, folded, hidden }, at) => `<row r="${at + 1}"${level ? ` outlineLevel="${Math.min(level, 7)}"` : ''}` +
      `${hidden ? ' hidden="1"' : ''}${folded ? ' collapsed="1"' : ''}>` +
      `${cells.map((cell, column) => cellXml(cell, columnName(column) + (at + 1), styles)).join('')}</row>`).join('');
    const corner = `${columnName(sheet.frozen)}2`;
    return `${declaration}<worksheet xmlns="${namespace}"><sheetPr><outlinePr summaryBelow="0"/><pageSetUpPr fitToPage="1"/></sheetPr>` +
      `<dimension ref="A1:${last}"/><sheetViews><sheetView workbookViewId="0">` +
      `<pane${sheet.frozen ? ` xSplit="${sheet.frozen}"` : ''} ySplit="1" topLeftCell="${corner}" activePane="${sheet.frozen ? 'bottomRight' : 'bottomLeft'}" state="frozen"/>` +
      `<selection pane="${sheet.frozen ? 'bottomRight' : 'bottomLeft'}" activeCell="${corner}" sqref="${corner}"/></sheetView></sheetViews>` +
      `<sheetFormatPr defaultRowHeight="18.75"${depth ? ` outlineLevelRow="${Math.min(depth, 7)}"` : ''}/>` +
      `<cols>${sheet.widths.map((width, at) => `<col min="${at + 1}" max="${at + 1}" width="${width}" customWidth="1"/>`).join('')}</cols>` +
      `<sheetData>${body}</sheetData><autoFilter ref="A1:${last}"/>` +
      '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>' +
      '<pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/></worksheet>';
  }

  // ---- the zip ----------------------------------------------------------------------------------
  const crcTable = Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xEDB88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
  });
  function crcOf(bytes) {
    let value = 0xFFFFFFFF;
    for (const byte of bytes) value = crcTable[(value ^ byte) & 0xFF] ^ (value >>> 8);
    return (value ^ 0xFFFFFFFF) >>> 0;
  }
  async function deflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function zip(files, deflate) {
    const parts = [];
    const directory = [];
    let offset = 0;
    const record = (size, fields) => {
      const bytes = new Uint8Array(size);
      const view = new DataView(bytes.buffer);
      for (const [at, value, long] of fields) if (long) view.setUint32(at, value, true); else view.setUint16(at, value, true);
      return bytes;
    };
    for (const [name, text] of files) {
      const nameBytes = encoder.encode(name);
      const raw = encoder.encode(text);
      const data = await deflate(raw);
      // Deflated, names in UTF-8, dated 1980-01-01: the same rows give the same file.
      const shared = at => [[at, 20], [at + 2, 0x0800], [at + 4, 8], [at + 6, 0], [at + 8, 0x21], [at + 10, crcOf(raw), true],
        [at + 14, data.length, true], [at + 18, raw.length, true], [at + 22, nameBytes.length]];
      const local = record(30, [[0, 0x04034b50, true], ...shared(4)]);
      directory.push(record(46, [[0, 0x02014b50, true], [4, 20], ...shared(6), [42, offset, true]]), nameBytes);
      parts.push(local, nameBytes, data);
      offset += local.length + nameBytes.length + data.length;
    }
    const size = directory.reduce((sum, part) => sum + part.length, 0);
    const end = record(22, [[0, 0x06054b50, true], [8, files.length], [10, files.length], [12, size, true], [16, offset, true]]);
    const all = [...parts, ...directory, end];
    const bytes = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of all) { bytes.set(part, at); at += part.length; }
    return bytes;
  }

  // The bytes of a workbook with one sheet (see sheetXml). deflate: what packs a file of the
  // zip; left out, the browser does it.
  async function build(sheet, { deflate = deflateRaw, font = 'Yu Gothic' } = {}) {
    const styles = styleBook(font);
    const name = sheetName(sheet.name);
    const worksheet = sheetXml(sheet, styles);
    const quoted = `'${name.replaceAll("'", "''")}'`;
    const last = `$${columnName(sheet.heading.length - 1)}$${sheet.rows.length + 1}`;
    const type = (path, kind) => `<Override PartName="${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${kind}+xml"/>`;
    return zip([
      ['[Content_Types].xml', `${declaration}<Types xmlns="${packages}/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        `${type('/xl/workbook.xml', 'sheet.main')}${type('/xl/worksheets/sheet1.xml', 'worksheet')}${type('/xl/styles.xml', 'styles')}</Types>`],
      ['_rels/.rels', `${declaration}<Relationships xmlns="${packages}/relationships"><Relationship Id="rId1" Type="${relations}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `${declaration}<workbook xmlns="${namespace}" xmlns:r="${relations}"><sheets><sheet name="${escape(name)}" sheetId="1" r:id="rId1"/></sheets>` +
        `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">${escape(quoted)}!$A$1:${last}</definedName>` +
        `<definedName name="_xlnm.Print_Titles" localSheetId="0">${escape(quoted)}!$1:$1</definedName></definedNames></workbook>`],
      ['xl/_rels/workbook.xml.rels', `${declaration}<Relationships xmlns="${packages}/relationships">` +
        `<Relationship Id="rId1" Type="${relations}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${relations}/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', styles.xml()],
      ['xl/worksheets/sheet1.xml', worksheet]
    ], deflate);
  }
  return { build, columnName, serialOf };
})();
