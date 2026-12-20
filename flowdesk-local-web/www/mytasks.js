'use strict';

// "My tasks" keeps no data of its own. It reads the same hierarchy the overview shows, so
// ownership (ownerMemberId), status and due date are the Task and LanguageRow fields of Schema v2.
window.createFlowDeskMyTasks = function createFlowDeskMyTasks({ t, element, statusTag, locale, localDateKey, getMemberId, onOpen }) {
  const $ = id => document.getElementById(id);
  const day = 86400000;
  const soonDays = 7;
  const ownedKinds = ['Task', 'LanguageRow'];
  const shortDate = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const timestamp = date => Date.parse(date + 'T00:00:00Z');
  let roots = [];
  let notice = '';
  let kindLabels = {};

  function configure(schema) {
    kindLabels = Object.fromEntries(ownedKinds.map(kind => [kind, schema.entities[kind].label]));
  }
  function ownedBy(member) {
    const items = [];
    function walk(nodes, path) {
      for (const node of nodes) {
        const next = [...path, node.name];
        if (ownedKinds.includes(node.kind) && node.active &&
            String(node.record.ownerMemberId || '').toLowerCase() === member) {
          items.push({ node, path: next });
        }
        walk(node.children, next);
      }
    }
    walk(roots, []);
    return items;
  }
  // The due date of a task is the last one of its language rows, when they have any (constraint task-dates).
  const dueOf = node => window.FlowDeskOverviewData.dateOf(node, 'dueDate');
  function daysLeft(node, today) {
    const due = timestamp(String(dueOf(node) || ''));
    return Number.isFinite(due) ? Math.round((due - timestamp(today)) / day) : null;
  }
  function dueLabel(left, node) {
    if (left == null) return element('span', '', t('mytasks.noDue'));
    if (left < 0) return element('span', 'tag tag-error', t('mytasks.overdue', { days: -left }));
    if (left === 0) return element('span', 'tag tag-warning', t('mytasks.dueToday'));
    return element('span', '', shortDate.format(new Date(timestamp(dueOf(node)))));
  }
  function row({ node, path, left }) {
    const record = node.record;
    const button = element('button', 'mytasks-item');
    button.type = 'button';
    const name = element('span', 'mytasks-name');
    name.append(element('strong', '', node.name), element('small', '', path.slice(0, -1).join(t('format.pathSeparator'))));
    const meta = element('span', 'mytasks-meta');
    meta.append(element('span', 'tag', kindLabels[node.kind]), statusTag(record.status), dueLabel(left, node));
    button.append(name, meta);
    button.addEventListener('click', () => onOpen(record.id));
    return button;
  }
  function fill(host, counter, items, emptyKey) {
    counter.textContent = t('common.count', { count: items.length });
    host.replaceChildren(...(items.length ? items.map(row) : [element('p', 'empty', t(emptyKey))]));
  }
  function render() {
    const member = String(getMemberId() || '').toLowerCase();
    const text = member ? notice : t('common.chooseMember');
    $('mytasksNotice').textContent = text;
    $('mytasksNotice').hidden = !text;
    $('mytasksContent').hidden = !!text;
    if (text) return;
    const today = localDateKey(new Date());
    const items = ownedBy(member).map(item => ({ ...item, left: daysLeft(item.node, today) }));
    const count = status => items.filter(({ node }) => node.record.status === status).length;
    $('mytasksTitleCount').textContent = new Set(items.map(({ node }) => node.titleId)).size;
    $('mytasksTodo').textContent = count('todo');
    $('mytasksProgress').textContent = count('progress');
    $('mytasksHold').textContent = count('hold');
    $('mytasksDone').textContent = count('done');
    const open = items.filter(({ node }) => node.record.status !== 'done')
      .sort((a, b) => (a.left ?? Infinity) - (b.left ?? Infinity) ||
        a.path.join('/').localeCompare(b.path.join('/'), locale));
    fill($('mytasksOwned'), $('mytasksOwnedCount'), open, 'mytasks.none');
    fill($('mytasksUpcoming'), $('mytasksUpcomingCount'), open.filter(({ left }) => left != null && left <= soonDays),
      'mytasks.noneUpcoming');
  }

  return {
    configure,
    setRows(next) { roots = next; notice = ''; render(); },
    setNotice(text) { roots = []; notice = text; render(); },
    clear() { roots = []; notice = ''; render(); }
  };
};
