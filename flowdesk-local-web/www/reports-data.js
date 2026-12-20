'use strict';

// Summary reports (Schema v2 constraints summary-report, report-block and report-as-of): the
// parts that work on plain data, so they can be tested without a page. A report is a scope and
// a row of blocks; paginate() turns them into the landscape pages the screen shows and prints.
window.FlowDeskReportData = (() => {
  const kinds = ['title', 'quarter', 'annual', 'meeting'];
  const depths = ['Title', 'Version', 'Task', 'LanguageRow'];
  const columnKeys = ['volume', 'proposed', 'bug', 'opinionCount', 'progressPercent', 'plannedHours', 'actualMinutes',
    'budget', 'actualCost', 'hpSubmitTotal', 'hpFixTotal', 'hpFixRate'];
  const defaultColumns = ['volume', 'proposed', 'progressPercent', 'plannedHours', 'actualMinutes'];
  // The columns that have a figure for a period. Volume, progress, plan and budget are totals only.
  const periodColumns = ['proposed', 'bug', 'opinionCount', 'actualMinutes', 'actualCost', 'hpSubmitTotal', 'hpFixTotal'];
  const defaultPeriodColumns = ['proposed', 'actualMinutes', 'actualCost'];
  const chartKinds = ['progressChart', 'bugChart', 'costChart'];
  // The kinds of block that have no columns: how deep their rows go, and for two of the charts what is drawn of a row.
  const depthKinds = [...chartKinds, 'gantt', 'cards'];
  const cardsPerPage = 6;
  // The parts of a bar of the BUG chart, in the order they are stacked.
  const bugParts = ['bugS', 'bugA', 'bugB', 'bugQ', 'bugV', 'opinionCount'];
  // What a chart draws of a row, and can leave out (constraint report-block): the parts of the
  // bar of the BUG chart, the two halves of the cost chart. The other blocks draw one thing.
  const seriesOf = { bugChart: bugParts, costChart: ['hours', 'money'] };
  // The series a block draws: those that were chosen, in their own order; all while none was.
  function seriesShown(kind, settings) {
    const all = seriesOf[kind];
    if (!all) return null;
    const chosen = all.filter(key => (settings?.series || all).includes(key));
    return chosen.length ? chosen : all;
  }
  // A table of up to this many columns leaves room beside it for its caption.
  const sideCaptionColumns = 5;
  // How many rows of each chart fit on a page. A row of the cost chart holds four bars.
  const chartRowsPerPage = { progressChart: 9, bugChart: 9, costChart: 4 };
  const pad = value => String(value).padStart(2, '0');
  const dateKey = (year, month, day) => `${year}-${pad(month)}-${pad(day)}`;

  // The fiscal year starts in April and is named after the calendar year it starts in:
  // fiscal 2026 runs from 2026-04-01 to 2027-03-31, and its fourth quarter is January to March 2027.
  function fiscalYearOf(date) {
    const [year, month] = date.split('-').map(Number);
    return month >= 4 ? year : year - 1;
  }
  function fiscalQuarterOf(date) {
    const month = Number(date.slice(5, 7));
    return month >= 4 ? Math.floor((month - 4) / 3) + 1 : 4;
  }
  function fiscalYear(year) {
    return { start: dateKey(year, 4, 1), end: dateKey(year + 1, 3, 31) };
  }
  function fiscalQuarter(year, quarter) {
    const startMonth = [4, 7, 10, 1][quarter - 1];
    const calendarYear = quarter === 4 ? year + 1 : year;
    const lastDay = new Date(Date.UTC(calendarYear, startMonth + 2, 0)).getUTCDate();
    return { start: dateKey(calendarYear, startMonth, 1), end: dateKey(calendarYear, startMonth + 2, lastDay) };
  }
  function dayBefore(date) {
    const day = new Date(date + 'T00:00:00Z');
    day.setUTCDate(day.getUTCDate() - 1);
    return day.toISOString().slice(0, 10);
  }

  // The days whose saved state a report reads (constraint report-as-of). asOf: the day of the
  // totals, or null for the figures of the moment (no date, or a date that is not in the past).
  // period: the figures of the period are the state at the end of endDate (null: of the moment)
  // less the state at the end of baseDate, the day before the period starts.
  function figureDates(report, today) {
    const asOf = report.asOfDate && report.asOfDate < today ? report.asOfDate : null;
    const at = asOf || today;
    let period = null;
    if (report.periodStart && report.periodEnd) {
      const end = report.periodEnd < at ? report.periodEnd : at;
      period = { start: report.periodStart, end, started: report.periodStart <= at,
        endDate: end < today ? end : null, baseDate: dayBefore(report.periodStart) };
    }
    return { asOf, at, period };
  }
  // The rows of a hierarchy by their IDs, to find the same row in the state of another day.
  function indexRows(roots) {
    const rows = new Map();
    const walk = node => { rows.set(node.id, node); node.children.forEach(walk); };
    roots.forEach(walk);
    return rows;
  }

  // The titles a block shows (settings.titleIds of constraint report-block): the ones it names,
  // as far as the report covers them. A block without such a list shows the report's own - the
  // title of the report of a title, every title of another report. In the report of a title a
  // list that names nothing says the same; in another report it says that the block shows no
  // title yet.
  const sameId = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  function blockTitles(report, settings) {
    const covered = report.sourceTitleIds || [];
    const named = Array.isArray(settings?.titleIds) ? settings.titleIds.filter(id => covered.some(item => sameId(item, id))) : null;
    if (report.scopeKind === 'title') return named?.length ? named : report.scopeTitleId ? [report.scopeTitleId] : covered;
    return named || covered;
  }
  // The titles in the order a report lists them: as the overview does, with the title of the
  // report of a title before the titles that stand beside it.
  function titleOrder(roots, report) {
    if (report.scopeKind !== 'title' || !report.scopeTitleId) return roots;
    const own = root => sameId(root.record.id, report.scopeTitleId);
    return [...roots.filter(own), ...roots.filter(root => !own(root))];
  }
  // The rows of a table of figures: the rows of the titles of the block, in the order they are
  // given, down to the chosen depth. Archived rows are part of the figures and stay in.
  // hidden: the IDs of the rows a block leaves out (settings.hiddenRows); a row goes with every
  // row below it. The figures of the rows above stay what they are: they are not worked out again.
  function tableRows(roots, titleIds, depth, hidden = []) {
    const wanted = new Set(titleIds.map(id => String(id).toLowerCase()));
    const left = new Set((hidden || []).map(id => String(id).toLowerCase()));
    const limit = Math.max(0, depths.indexOf(depth));
    const rows = [];
    function walk(node, level) {
      if (left.has(String(node.record?.id ?? node.id).toLowerCase())) return;
      rows.push({ node, level });
      if (level < limit) for (const child of node.children) walk(child, level + 1);
    }
    for (const root of roots) if (wanted.has(String(root.record.id).toLowerCase())) walk(root, 0);
    return rows;
  }
  // What a column says for a row, as the overview works it out: a number, a count of finished
  // rows for the progress of a title or version, or nothing when it is not known.
  function cell(node, column) {
    const metrics = node.metrics || {};
    if (column === 'progressPercent') {
      if (node.kind === 'Title' || node.kind === 'Version') {
        return metrics.progressCompletedCount == null ? { number: null }
          : { done: metrics.progressCompletedCount, total: metrics.progressTotalCount };
      }
      return { number: metrics.progressPercent ?? null, percent: true };
    }
    if ((column === 'bug' || column === 'opinionCount') && metrics.breakdownKnown === false) return { number: null };
    if (column === 'actualMinutes') return { number: metrics.actualMinutes == null ? null : metrics.actualMinutes / 60 };
    // The share of what was submitted to HP that was fixed (constraint hp-fix-rate).
    if (column === 'hpFixRate') return { number: metrics.hpFixRate ?? null, percent: true };
    if (column === 'budget') {
      return { number: metrics.budget ?? null, estimate: !!metrics.budgetIsEstimate, partial: !!metrics.budgetIsPartial };
    }
    return { number: metrics[column] ?? null };
  }
  // What a column says for a row within the period of the report: the total at the end of the
  // period less the total on the day before it started. A row that was made within the period
  // starts from nothing; one that was not there at the end of the period has no figure.
  // period: { started, end, base }, the rows of those two days by their IDs.
  function periodCell(node, column, period) {
    const last = period && period.started ? period.end.get(node.id) : null;
    if (!last || !periodColumns.includes(column)) return { number: null };
    const first = period.base.get(node.id);
    const total = cell(last, column).number;
    const before = first ? cell(first, column).number : 0;
    return { number: total == null || before == null ? null : total - before };
  }

  // The rows of a chart: the rows of the titles of the block at the chosen level, one bar (or
  // group of bars) each. A row is named with the rows above it; the title is left out when the
  // block shows one title only and it is clear which (titled: the title is named all the same,
  // as in the report of a title for a block that shows another title).
  function chartRows(roots, titleIds, depth, hidden = [], titled = false) {
    const level = Math.max(0, depths.indexOf(depth));
    const rows = tableRows(roots, titleIds, depth, hidden).filter(row => row.level === level);
    const skip = titled || titleIds.length > 1 || level === 0 ? 0 : 1;
    return rows.map(({ node }) => {
      const names = [];
      for (let row = node; row; row = row.parent) names.unshift(row.name);
      return { node, names: names.slice(skip) };
    });
  }
  // How far a row has come: finished rows out of all for a title or version, the percentage below.
  function progressBar(node) {
    const value = cell(node, 'progressPercent');
    if ('done' in value) return { ratio: value.total ? value.done / value.total : 0, done: value.done, total: value.total };
    return value.number == null ? { ratio: null } : { ratio: Math.min(1, value.number / 100), percent: value.number };
  }
  // The proposed total of a row and what it is made of. When the breakdown does not add up to
  // the total it is not known, and only the total is drawn.
  // series: the parts the chart draws. While some are left out, the total of the bar is that of
  // the parts that are drawn; a row whose breakdown is not known still shows its whole total.
  function bugBar(node, series = bugParts) {
    const metrics = node.metrics || {};
    const known = metrics.breakdownKnown !== false;
    const parts = known ? bugParts.filter(key => series.includes(key)).map(key => ({ key, value: metrics[key] || 0 })) : [];
    const whole = !known || parts.length === bugParts.length;
    return { known, total: whole ? metrics.proposed ?? 0 : parts.reduce((sum, part) => sum + part.value, 0), parts };
  }
  // Planned against actual, in hours and in money.
  function costBars(node) {
    const metrics = node.metrics || {};
    return { plannedHours: metrics.plannedHours ?? 0, actualHours: (metrics.actualMinutes ?? 0) / 60,
      budget: metrics.budget ?? null, budgetIsEstimate: !!metrics.budgetIsEstimate, budgetIsPartial: !!metrics.budgetIsPartial,
      actualCost: metrics.actualCost ?? null };
  }
  // The largest values of the rows of a chart: every page of one chart draws to the same scale.
  function chartScale(kind, rows, series) {
    const largest = values => Math.max(0, ...values.filter(Number.isFinite));
    if (kind === 'bugChart') return { total: largest(rows.map(({ node }) => bugBar(node, series || bugParts).total)) };
    if (kind === 'costChart') {
      const bars = rows.map(({ node }) => costBars(node));
      return { hours: largest(bars.flatMap(bar => [bar.plannedHours, bar.actualHours])),
        money: largest(bars.flatMap(bar => [bar.budget, bar.actualCost])) };
    }
    return {};
  }

  // ---- the gantt ------------------------------------------------------------------------------
  const dayNumber = date => Math.round(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86400000);
  const dayKey = number => new Date(number * 86400000).toISOString().slice(0, 10);
  // The planned period of a row: its own dates - those of a task come from its language rows
  // (constraint task-dates) - or for a row without dates (a title) the span of the rows below
  // it. One date alone stands for both ends.
  function planned(node) {
    const [startDate, dueDate] = ['startDate', 'dueDate'].map(key => window.FlowDeskOverviewData.dateOf(node, key));
    if (startDate || dueDate) return { start: startDate || dueDate, end: dueDate || startDate };
    let span = null;
    for (const child of node.children) {
      const below = planned(child);
      if (!below) continue;
      span = span ? { start: below.start < span.start ? below.start : span.start, end: below.end > span.end ? below.end : span.end } : below;
    }
    return span;
  }
  // The days a gantt shows: the period of the report, or from the first to the last day of its rows.
  function ganttRange(report, rows) {
    if (report.periodStart && report.periodEnd) return { start: report.periodStart, end: report.periodEnd };
    let range = null;
    for (const { node } of rows) {
      const span = planned(node);
      if (!span) continue;
      range = range ? { start: span.start < range.start ? span.start : range.start, end: span.end > range.end ? span.end : range.end } : span;
    }
    return range;
  }
  // The marks of the time axis: every week of a short range, the first of every month of a
  // longer one (only the quarters are named when the months would crowd). at: 0 at the first
  // day, 1 after the last.
  function ganttTicks(range) {
    const first = dayNumber(range.start);
    const days = dayNumber(range.end) - first + 1;
    const ticks = [];
    if (days <= 62) {
      for (let day = first; day < first + days; day += 7) ticks.push({ at: (day - first) / days, label: dayKey(day).slice(5) });
      return ticks;
    }
    const months = (Number(range.end.slice(0, 4)) - Number(range.start.slice(0, 4))) * 12 + Number(range.end.slice(5, 7)) - Number(range.start.slice(5, 7)) + 1;
    let year = Number(range.start.slice(0, 4));
    let month = Number(range.start.slice(5, 7));
    for (let count = 0; count < months; count++) {
      const day = dayNumber(dateKey(year, month, 1));
      if (day >= first) {
        const named = months <= 14 || (month - 1) % 3 === 0;
        ticks.push({ at: (day - first) / days, label: named ? `${year}-${pad(month)}` : '' });
      }
      month++;
      if (month > 12) { month = 1; year++; }
    }
    return ticks;
  }
  // Where a day stands on the axis, and the bar of a period: the part of it that lies within the range.
  function ganttPlace(date, range) {
    const first = dayNumber(range.start);
    return (dayNumber(date) - first) / (dayNumber(range.end) - first + 1);
  }
  function ganttBar(span, range) {
    if (!span) return null;
    const days = dayNumber(range.end) - dayNumber(range.start) + 1;
    const left = Math.max(0, ganttPlace(span.start, range));
    const right = Math.min(1, ganttPlace(span.end, range) + 1 / days);
    return right <= left ? null : { left, width: right - left };
  }

  // Splits a text into pages. A line of the text takes as many lines of the page as it is long.
  function textPages(text, linesPerPage, charsPerLine) {
    const pages = [];
    let current = [];
    let used = 0;
    const flush = () => { if (current.length) pages.push(current.join('\n')); current = []; used = 0; };
    for (let line of String(text || '').split('\n')) {
      let need = Math.max(1, Math.ceil([...line].length / charsPerLine));
      // A line longer than a page is cut where the page ends.
      while (need > linesPerPage) {
        flush();
        const characters = [...line];
        pages.push(characters.slice(0, linesPerPage * charsPerLine).join(''));
        line = characters.slice(linesPerPage * charsPerLine).join('');
        need = Math.max(1, Math.ceil([...line].length / charsPerLine));
      }
      if (used + need > linesPerPage) flush();
      current.push(line);
      used += need;
    }
    flush();
    return pages.length ? pages : [''];
  }

  // The pages of a report: a cover, then the blocks in their order, one block to a page. A table
  // or chart with more rows than fit, and a text longer than a page, continue on pages of their own.
  // hasPeriod: the report has a period, so a table may show the figures of the period.
  function paginate(report, blocks, roots, { rowsPerPage = 11, linesPerPage = 12, charsPerLine = 46 } = {}) {
    const pages = [{ type: 'cover' }];
    const hasPeriod = !!(report.periodStart && report.periodEnd);
    roots = titleOrder(roots, report);
    const ordered = [...blocks].sort((a, b) => a.position - b.position || String(a.id).localeCompare(String(b.id)));
    const chunksOf = (rows, first, later) => {
      const chunks = [rows.slice(0, first)];
      for (let at = first; at < rows.length; at += later) chunks.push(rows.slice(at, at + later));
      return chunks;
    };
    for (const block of ordered) {
      const settings = block.settings || {};
      const hidden = settings.hiddenRows || [];
      const titleIds = blockTitles(report, settings);
      // A chart or the cards of one title say whose rows they are when the report does not: in the
      // report of a title, a block that shows another title; in another report, a block that
      // shows one of the several titles the report covers.
      const titled = titleIds.length === 1 && (report.scopeKind === 'title'
        ? !!report.scopeTitleId && !sameId(titleIds[0], report.scopeTitleId)
        : (report.sourceTitleIds || []).length > 1);
      const caption = block.kind === 'text' ? '' : block.text || '';
      if (block.kind === 'metricTable') {
        // A table set to the figures of the period shows totals while the report has no period.
        const figures = settings.figures === 'period' && hasPeriod ? 'period' : 'total';
        const allowed = figures === 'period' ? periodColumns : columnKeys;
        const chosen = (settings.columns || (figures === 'period' ? defaultPeriodColumns : defaultColumns))
          .filter(key => allowed.includes(key));
        const columns = chosen.length ? chosen : figures === 'period' ? defaultPeriodColumns : defaultColumns;
        const rows = tableRows(roots, titleIds, settings.depth || 'Version', hidden);
        // The caption stands beside a table of few columns. Under a wide table it takes the room of
        // three rows, so the first page holds that many rows fewer.
        const captionPlace = !caption ? '' : columns.length <= sideCaptionColumns ? 'side' : 'below';
        const firstRows = captionPlace === 'below' ? Math.max(1, rowsPerPage - 3) : rowsPerPage;
        const chunks = chunksOf(rows, firstRows, rowsPerPage);
        chunks.forEach((chunk, index) => pages.push({ type: 'table', block, columns, figures, rows: chunk,
          caption: index === 0 ? caption : '', captionPlace: index === 0 ? captionPlace : '',
          part: index + 1, parts: chunks.length }));
      } else if (block.kind === 'gantt') {
        // The rows of the list down to the chosen depth, as in a table; every page shows the same days.
        const rows = tableRows(roots, titleIds, settings.depth || 'Version', hidden);
        const range = ganttRange(report, rows);
        const chunks = chunksOf(rows, rowsPerPage, rowsPerPage);
        chunks.forEach((chunk, index) => pages.push({ type: 'gantt', block, rows: chunk, range,
          caption: index === 0 ? caption : '', part: index + 1, parts: chunks.length }));
      } else if (block.kind === 'cards') {
        const rows = chartRows(roots, titleIds, settings.depth || 'Version', hidden, titled);
        const chunks = chunksOf(rows, cardsPerPage, cardsPerPage);
        chunks.forEach((chunk, index) => pages.push({ type: 'cards', block, rows: chunk,
          caption: index === 0 ? caption : '', part: index + 1, parts: chunks.length }));
      } else if (chartKinds.includes(block.kind)) {
        const rows = chartRows(roots, titleIds, settings.depth || 'Version', hidden, titled);
        const series = seriesShown(block.kind, settings);
        const scale = chartScale(block.kind, rows, series);
        const perPage = chartRowsPerPage[block.kind];
        const chunks = chunksOf(rows, perPage, perPage);
        chunks.forEach((chunk, index) => pages.push({ type: 'chart', chart: block.kind, block, rows: chunk, scale, series,
          caption: index === 0 ? caption : '', part: index + 1, parts: chunks.length }));
      } else {
        const texts = textPages(block.text, linesPerPage, charsPerLine);
        texts.forEach((text, index) => pages.push({ type: 'text', block, text, part: index + 1, parts: texts.length }));
      }
    }
    return pages;
  }

  // The pages with everything worked out and nothing left to look up: the names, the value of
  // every cell, the lengths of every bar. The screen draws these, and finalizing a report saves
  // them as they are (constraint report-version), so a version never changes afterwards.
  // context: { report, scope (the words for what the report covers), at (the day of the
  // figures), period ({ startDay, endDay, started, end, base }, or null) }
  function freeze(pages, { report, scope, at, period }) {
    const bars = { progressChart: progressBar, bugChart: (node, series) => bugBar(node, series || bugParts), costChart: costBars };
    return pages.map(page => {
      if (page.type === 'cover') return { type: 'cover', scopeKind: report.scopeKind, title: report.title, scope, at };
      const plain = { type: page.type, blockId: page.block.id, blockKind: page.block.kind, heading: page.block.heading || '',
        part: page.part, parts: page.parts };
      if (page.type === 'text') return { ...plain, text: page.text };
      if (page.type === 'table') {
        const inPeriod = page.figures === 'period' && !!period;
        return { ...plain, columns: page.columns, figures: inPeriod ? 'period' : 'total',
          periodStart: inPeriod ? period.startDay : null, periodEnd: inPeriod ? period.endDay : null,
          rows: page.rows.map(({ node, level }) => ({ name: node.name, level, archived: node.active === false,
            cells: page.columns.map(key => inPeriod ? periodCell(node, key, period) : cell(node, key)) })),
          caption: page.caption, captionPlace: page.captionPlace };
      }
      if (page.type === 'gantt') {
        // A gantt keeps its days, the marks of its axis, where the day of the figures stands,
        // and for every row its dates, its bar and how far the bar is filled.
        const range = page.range;
        const today = range ? ganttPlace(at, range) : null;
        return { ...plain, caption: page.caption, range, ticks: range ? ganttTicks(range) : [],
          today: today != null && today >= 0 && today < 1 ? today : null,
          rows: page.rows.map(({ node, level }) => {
            const span = planned(node);
            return { name: node.name, level, archived: node.active === false, start: span ? span.start : null,
              end: span ? span.end : null, bar: range ? ganttBar(span, range) : null, fill: progressBar(node).ratio };
          }) };
      }
      if (page.type === 'cards') {
        // A card keeps what the card view of the overview draws for the row.
        return { ...plain, caption: page.caption, rows: page.rows.map(row => {
          const card = window.FlowDeskOverviewData.cardChart(row.node.metrics || {});
          return { names: row.names, card: { known: card.known, volume: card.volume, proposed: card.proposed, bug: card.bug,
            grades: card.grades } };
        }) };
      }
      // series: what the chart draws of a row, for the two charts that can leave something out.
      return { ...plain, chart: page.chart, scale: page.scale, caption: page.caption, ...(page.series ? { series: page.series } : {}),
        rows: page.rows.map(row => ({ names: row.names, bar: bars[page.chart](row.node, page.series) })) };
    });
  }

  return { kinds, depths, columnKeys, defaultColumns, periodColumns, defaultPeriodColumns, chartKinds, depthKinds, bugParts,
    seriesOf, seriesShown, blockTitles, titleOrder,
    fiscalYearOf, fiscalQuarterOf, fiscalYear, fiscalQuarter, dayBefore, figureDates, indexRows, tableRows, cell,
    periodCell, chartRows, progressBar, bugBar, costBars, chartScale, planned, ganttRange, ganttTicks, ganttBar,
    textPages, paginate, freeze };
})();
