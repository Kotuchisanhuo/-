'use strict';

// The text of a mail made from the daily records of one member and one day (Schema v2 constraint
// daily-mail-template). Nothing here touches the screen or the server: a template and the values
// of a day become the lines of the mail.
//
// A template is plain text. {name} is replaced by a value. The lines between {direct} and
// {/direct}, and between {indirect} and {/indirect}, are written once for each piece of work of
// that kind. The names themselves are given by the caller (they are words of the screen's
// language), as a map from the key used here to the word written in the template.
//
// A text for everyone (the daily records of all the members of one day) is made the same way.
// Its template has the lines between {perMember} and {/perMember}, which are written once for
// each member: there the values of the day are that member's, and the lines of direct and
// indirect work in between are that member's work. Outside them the values are those of
// everyone, and the name is that of the member who makes the mail. The lines between {perTask}
// and {/perTask} are written once for each task that has language rows to report on, and inside
// them the lines between {perRow} and {/perRow} once for each of those rows, with what the row
// stood at that day. A block may be written more than once.
//
// A third kind of text is the one of a title: the hours that were worked on one title in a day,
// one text for each title, to be sent to the people of that title. Its template has the lines
// between {perWorker} and {/perWorker}, written once for each member who worked on the title.
window.FlowDeskDailyMail = (() => {
  // The keys of the values: of the day, of a piece of direct work, of a piece of indirect work.
  const dayKeys = ['date', 'name', 'totalHours', 'directHours', 'indirectHours', 'directCount', 'indirectCount'];
  const directKeys = ['target', 'title', 'version', 'task', 'language', 'hours', 'progress', 'progressChange', 'proposed', 'proposedChange',
    'bugTotal', 'bugTotalChange', 'parts', 'bugS', 'bugA', 'bugB', 'bugQ', 'bugV', 'opinionCount', 'completed', 'blockers', 'plan'];
  const indirectKeys = ['work', 'hours', 'completed', 'blockers', 'plan'];
  const blocks = ['direct', 'indirect'];
  // Of a text for everyone: the values outside the lines of a member, those only a member has
  // there, those of a task and of a language row of the status, and the blocks only it has.
  const teamKeys = [...dayKeys, 'memberCount'];
  const memberKeys = [...dayKeys.filter(key => key !== 'date'), 'reportState'];
  const taskKeys = ['title', 'version', 'task'];
  const rowKeys = ['language', 'volume', 'checkVolume', 'attainmentLine', 'progress', 'progressBefore', 'progressTrend', 'progressChange',
    'proposed', 'proposedBefore', 'proposedTrend', 'proposedChange', 'progressTarget'];
  const teamBlocks = ['perMember', 'perTask', 'perRow'];
  // Of a text for one title (the hours worked on a title in a day, one text for each title):
  // the values of the title, and the block written once for each member who worked on it,
  // with that member's hours on the title and, inside it, the lines of that work.
  const titleKeys = ['date', 'name', 'title', 'memberCount', 'totalHours'];
  const workerKeys = ['name', 'hours'];
  const titleBlocks = ['perWorker'];

  const text = value => value == null ? '' : String(value);
  const indentOf = line => /^[ \t　]*/.exec(line)[0];

  // The lines one line of a template becomes with these values: none when every value it names
  // is empty, several when a value has lines of its own (they keep the indent of the line).
  function fill(line, values, words) {
    let named = 0;
    let filled = 0;
    const written = line.replace(/\{([^{}\r\n]+)\}/g, (whole, word) => {
      const key = words.get(word.trim());
      // The name of a block is not a value: written inside a line, it stays as it was written.
      if (!key || !(key in values) || Array.isArray(values[key])) return whole;
      named++;
      const value = text(values[key]).trim();
      if (value) filled++;
      return value;
    });
    if (named && !filled) return [];
    const indent = indentOf(line);
    return written.split(/\r?\n/).map((part, index) => index ? indent + part : part);
  }

  // names: { date: '日付', ..., direct: '直接作業', indirect: '間接作業' }. day: the values of the
  // day, with day.direct and day.indirect as lists of the values of each piece of work.
  // The lines these lines of a template become. The lines of a block are written once for each
  // item of its list, with the values of the item over those around it; a block inside them is
  // written from the list the item has (the work of a member inside the lines of that member).
  function write(lines, values, words, opens, names) {
    const out = [];
    for (let index = 0; index < lines.length; index++) {
      const block = opens.get(lines[index].trim());
      if (!block) { out.push(...fill(lines[index], values, words)); continue; }
      const closing = `{/${names[block]}}`;
      let end = index + 1;
      while (end < lines.length && lines[end].trim() !== closing) end++;
      const body = lines.slice(index + 1, end);
      for (const item of values[block] || []) out.push(...write(body, { ...values, ...item }, words, opens, names));
      index = end;
    }
    return out;
  }
  const opening = (list, names) => new Map(list.filter(key => names[key]).map(key => [`{${names[key]}}`, key]));
  // What a template is for, told by the blocks it has: 'title' with the lines of a worker (a
  // text for each title), 'all' with a block only a text for everyone has, else 'one' (one member).
  function kind(template, names) {
    const lines = text(template).split(/\r?\n/).map(line => line.trim());
    const has = list => { const opens = opening(list, names); return lines.some(line => opens.has(line)); };
    return has(titleBlocks) ? 'title' : has(teamBlocks) ? 'all' : 'one';
  }
  const forTeam = (template, names) => kind(template, names) === 'all';
  // Whether a template has the blocks of two kinds: those of a title and those of everyone do not go together.
  function mixed(template, names) {
    const lines = text(template).split(/\r?\n/).map(line => line.trim());
    const has = list => { const opens = opening(list, names); return lines.some(line => opens.has(line)); };
    return has(titleBlocks) && has(teamBlocks);
  }
  function render(template, day, names) {
    const words = new Map(Object.entries(names).map(([key, word]) => [word, key]));
    const out = write(text(template).split(/\r?\n/), day, words, opening([...titleBlocks, ...teamBlocks, ...blocks], names), names);
    // A block without work leaves empty lines side by side: runs of them become one, and the ends are trimmed.
    const tidy = [];
    for (const line of out) {
      if (!line.trim() && (!tidy.length || !tidy[tidy.length - 1].trim())) continue;
      tidy.push(line.replace(/[ \t]+$/, ''));
    }
    while (tidy.length && !tidy[tidy.length - 1].trim()) tidy.pop();
    return tidy.join('\n');
  }

  // What a language row moved by, as the text of a mail says it: from the value before to the
  // value now, with the difference. Without a value before, the value now alone; without a
  // value, nothing. unit is written after the value now and after the difference (％).
  function trend(before, now, unit = '') {
    if (now == null || now === '') return '';
    if (before == null || before === '') return `${now}${unit}`;
    const moved = Math.round((Number(now) - Number(before)) * 10) / 10;
    const sign = moved > 0 ? '＋' : moved < 0 ? '－' : '±';
    return `${before} → ${now}${unit}（${sign}${Math.abs(moved)}${unit}）`;
  }

  return { dayKeys, directKeys, indirectKeys, blocks, teamKeys, memberKeys, taskKeys, rowKeys, teamBlocks, titleKeys, workerKeys, titleBlocks,
    kind, mixed, forTeam, trend, render };
})();
