'use strict';

// The archive keeps no data of its own. It lists the rows of the overview that were archived
// (archivedAt of Title, Version, Task and LanguageRow) and takes them out again
// (Schema v2 constraint hierarchy-archive).
window.createFlowDeskArchive = function createFlowDeskArchive({ t, element, icon, statusTag, locale, kindLabel, getMemberId,
  restore, canRestore, message, describeError }) {
  const $ = id => document.getElementById(id);
  const titleColors = new Set(['orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink']);
  const day = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit' });
  let roots = [];
  let notice = '';
  let busy = false;
  // Which rows show the rows below them, where that differs from how a row starts.
  const folds = new Map();

  // The archived rows, in the order of the overview list. Only the topmost archived row of a
  // branch is an entry of its own: the rows below it come back with it and are shown under it.
  function archived() {
    const items = [];
    function walk(nodes, path, title) {
      for (const node of nodes) {
        const owner = title || node;
        if (node.record.archivedAt) items.push({ node, path, title: owner });
        else walk(node.children, [...path, node.name], owner);
      }
    }
    walk(roots, [], null);
    return items;
  }
  const countBelow = node => node.children.reduce((sum, child) => sum + 1 + countBelow(child), 0);
  // An archived row starts folded, as it does in the overview. Opening it shows everything below.
  const isOpen = (node, top) => folds.has(node.id) ? folds.get(node.id) : !top;
  function archivedOn(record) {
    const when = new Date(record.archivedAt);
    const date = element('time', '', Number.isNaN(when.getTime()) ? t('common.dash') : day.format(when));
    date.title = t('archive.archivedOn');
    return date;
  }
  // One line: an archived row (top, with the button that takes it out), or a row below one.
  function line(node, depth, entry) {
    const top = !!entry;
    const item = element('li', 'archive-item' + (top ? '' : ' is-below'));
    item.dataset.rowId = node.id;
    item.style.setProperty('--depth', depth);
    const main = element('div', 'archive-main');
    if (node.children.length) {
      const open = isOpen(node, top);
      const toggle = element('button', 'icon-button overview-toggle');
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', t(open ? 'hierarchy.collapse' : 'hierarchy.expand', { name: node.name }));
      toggle.append(icon('chevron'));
      toggle.addEventListener('click', () => {
        folds.set(node.id, !open);
        render();
        $('archiveList').querySelector(`[data-row-id="${node.id}"] .overview-toggle`)?.focus();
      });
      main.append(toggle);
    } else main.append(element('span', 'overview-toggle'));
    if (top) {
      main.append(element('span', 'overview-title-dot' +
        (titleColors.has(entry.title.record.color) ? ' title-color-' + entry.title.record.color : '')));
    }
    const name = element('span', 'archive-name');
    name.append(element('strong', '', node.name));
    if (top && entry.path.length) name.append(element('small', '', entry.path.join(t('format.pathSeparator'))));
    main.append(name);
    const meta = element('span', 'archive-meta');
    meta.append(element('span', 'tag', kindLabel(node.kind)));
    // A title has no status of its own.
    if (node.kind !== 'Title') meta.append(statusTag(node.record.status));
    if (top) {
      // How many rows come back with this one.
      const below = countBelow(node);
      if (below) meta.append(element('span', '', t('archive.below', { count: below })));
    }
    // A row below that was archived on its own shows when: it stays archived when the row
    // above it comes out, and becomes an entry of its own then.
    if (node.record.archivedAt) meta.append(archivedOn(node.record));
    item.append(main, meta);
    // Taking a row out of the archive is editing: not offered to a member who only views.
    if (top && canRestore()) {
      const button = element('button', 'secondary');
      button.type = 'button';
      button.append(icon('undo'), element('span', '', t('archive.restore')));
      button.setAttribute('aria-label', t('archive.restoreRow', { name: node.name }));
      button.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        button.disabled = true;
        try {
          await restore(node);
        } catch (error) {
          message(describeError(error), true);
          button.disabled = false;
        } finally {
          busy = false;
        }
      });
      item.append(button);
    }
    return item;
  }
  function lines(entry) {
    const items = [line(entry.node, 0, entry)];
    function below(node, depth, top) {
      if (!isOpen(node, top)) return;
      for (const child of node.children) {
        items.push(line(child, depth, null));
        below(child, depth + 1, false);
      }
    }
    below(entry.node, 1, true);
    return items;
  }
  function render() {
    const text = getMemberId() ? notice : t('common.chooseMember');
    $('archiveNotice').textContent = text;
    $('archiveNotice').hidden = !text;
    $('archiveContent').hidden = !!text;
    if (text) return;
    const items = archived();
    $('archiveList').replaceChildren(...items.flatMap(lines));
    $('archivePanel').hidden = !items.length;
    $('archiveEmpty').hidden = !!items.length;
  }

  return {
    setRows(next) { roots = next; notice = ''; render(); },
    setNotice(text) { roots = []; notice = text; render(); },
    clear() { roots = []; notice = ''; render(); }
  };
};
