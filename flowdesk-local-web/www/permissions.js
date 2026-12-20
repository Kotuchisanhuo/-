'use strict';

// Settings > permissions (Schema v2 constraints member-role, member-admin and title-visibility):
// the role of each member, who may see confidential titles, and which titles are confidential.
window.createFlowDeskPermissions = function createFlowDeskPermissions({ t, element, run, api, describeError, apiError, message,
  getMemberId, getMembers, getTitles, sortedRecords, refresh }) {
  const $ = id => document.getElementById(id);
  const sameId = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  const number = new Intl.NumberFormat(document.documentElement.lang || undefined);

  function showError(error) {
    $('permissionError').textContent = describeError(error);
    $('permissionError').hidden = false;
    // The control goes back to what is on record.
    render();
  }
  // Several members, or several titles, at once (Schema v2 constraint bulk-change). Rows are
  // chosen with Ctrl and a click (one more, or one less) or with Shift and a click (every row
  // from the one chosen last to this one). What is then set in one of the chosen rows is set in
  // all of them, in one request; a row that is refused stays as it is and is counted.
  const chosen = { Member: new Set(), Title: new Set() };
  const chosenLast = { Member: null, Title: null };
  const shownRows = { Member: new Map(), Title: new Map() };
  const keyOf = entry => String(entry.record.id).toLowerCase();
  function paintChosen(kind) {
    for (const [key, row] of shownRows[kind]) row.classList.toggle('is-chosen', chosen[kind].has(key));
  }
  function choose(kind, key, range) {
    const ordered = [...shownRows[kind].keys()];
    const from = ordered.indexOf(chosenLast[kind]);
    const to = ordered.indexOf(key);
    if (range && from >= 0 && to >= 0) {
      chosen[kind].clear();
      for (const item of ordered.slice(Math.min(from, to), Math.max(from, to) + 1)) chosen[kind].add(item);
    } else {
      chosen[kind][chosen[kind].has(key) ? 'delete' : 'add'](key);
      chosenLast[kind] = key;
    }
    paintChosen(kind);
  }
  const choosing = event => event.button === 0 && (event.ctrlKey || event.metaKey || event.shiftKey);
  function rowFor(kind, entry) {
    const key = keyOf(entry);
    const row = element('tr', chosen[kind].has(key) ? 'is-chosen' : '');
    // Not into the control under the pointer, and no text marked from the last click to this one.
    row.addEventListener('mousedown', event => { if (choosing(event)) event.preventDefault(); }, true);
    row.addEventListener('click', event => {
      if (choosing(event)) {
        event.preventDefault();
        event.stopPropagation();
        choose(kind, key, event.shiftKey);
      } else if (chosen[kind].size && !chosen[kind].has(key)) {
        // A plain click on another row lets the choice go.
        chosen[kind].clear();
        chosenLast[kind] = null;
        paintChosen(kind);
      }
    }, true);
    shownRows[kind].set(key, row);
    return row;
  }
  // entry: the row the control stands in. data: what is set (the fields, without the id).
  function change(kind, entry, data) {
    const entries = kind === 'Member' ? getMembers() : getTitles();
    const targets = chosen[kind].has(keyOf(entry)) && chosen[kind].size > 1 ? entries.filter(item => chosen[kind].has(keyOf(item))) : [entry];
    const body = item => ({ entity: kind, ...(kind === 'Title' ? { titleId: item.record.id } : {}), baseEventId: item.headEventId,
      data: { id: item.record.id, ...data } });
    $('permissionError').hidden = true;
    run(async () => {
      if (targets.length === 1) {
        await api('/api/records', { method: 'POST', body: { memberId: getMemberId(), ...body(entry) } });
        await refresh();
        message(t('common.saved'));
        return;
      }
      const reply = await api('/api/records/batch', { method: 'POST', body: { memberId: getMemberId(), saves: targets.map(body) } });
      await refresh();
      const refused = reply.results.filter(result => !result.ok);
      const saved = number.format(reply.results.length - refused.length);
      if (!refused.length) { message(t('common.manySaved', { count: saved })); return; }
      $('permissionError').textContent = t('common.manyPartial', { saved, refused: number.format(refused.length),
        reason: describeError(apiError(refused[0].status, refused[0].error)) });
      $('permissionError').hidden = false;
    }, showError);
  }
  function checkbox(entry, field, enabled, labelKey) {
    const cell = element('td');
    const box = element('input');
    box.type = 'checkbox';
    box.checked = entry.record[field] === true;
    box.disabled = !enabled;
    box.setAttribute('aria-label', t(labelKey, { name: entry.record.displayName }));
    box.addEventListener('change', () => change('Member', entry, { [field]: box.checked }));
    cell.append(box);
    return cell;
  }
  // The role of a member (constraint member-role): an administrator, a member who records and
  // edits, or one who only views. A member saved before roles existed is an administrator or not.
  const roles = ['admin', 'member', 'viewer'];
  const roleOf = record => roles.includes(record.role) ? record.role : record.isAdmin === true ? 'admin' : 'member';
  function roleCell(entry, enabled) {
    const cell = element('td');
    const select = element('select');
    for (const role of roles) select.append(new Option(t('role.' + role), role));
    select.value = roleOf(entry.record);
    select.disabled = !enabled;
    select.setAttribute('aria-label', t('permission.roleOf', { name: entry.record.displayName }));
    select.addEventListener('change', () => change('Member', entry, { role: select.value }));
    cell.append(select);
    return cell;
  }
  function render() {
    const actor = getMemberId();
    const members = sortedRecords(getMembers(), 'displayName');
    const admin = members.some(({ record }) => sameId(record.id, actor) && record.isAdmin === true);
    const anyAdmin = members.some(({ record }) => record.isAdmin === true);
    $('permissionNotice').textContent = !actor ? t('common.chooseMemberBelow')
      : admin ? '' : anyAdmin ? t('permission.viewOnly') : t('permission.noAdmin');
    shownRows.Member.clear();
    shownRows.Title.clear();
    $('permissionMembers').replaceChildren(...members.map(entry => {
      const row = rowFor('Member', entry);
      const name = element('th', '', entry.record.displayName);
      name.scope = 'row';
      // While nobody is an administrator, any member may appoint the first one.
      row.append(name, roleCell(entry, admin || (Boolean(actor) && !anyAdmin)),
        checkbox(entry, 'canViewConfidential', admin, 'permission.confidentialOf'));
      return row;
    }));
    const titles = sortedRecords(getTitles());
    $('permissionTitles').replaceChildren(...titles.map(entry => {
      const row = rowFor('Title', entry);
      const name = element('th', '', entry.record.name);
      name.scope = 'row';
      const cell = element('td');
      const select = element('select');
      select.append(new Option(t('permission.public'), 'public'), new Option(t('permission.confidential'), 'confidential'));
      // A title saved before the setting existed is public.
      select.value = entry.record.visibility === 'confidential' ? 'confidential' : 'public';
      select.disabled = !admin;
      select.setAttribute('aria-label', t('permission.visibilityOf', { name: entry.record.name }));
      select.addEventListener('change', () => change('Title', entry, { visibility: select.value }));
      cell.append(select);
      row.append(name, cell);
      return row;
    }));
    $('permissionTitlesEmpty').hidden = titles.length > 0;
    // A member or a title that is no longer listed is no longer chosen.
    for (const kind of ['Member', 'Title']) for (const key of [...chosen[kind]]) if (!shownRows[kind].has(key)) chosen[kind].delete(key);
  }
  // The members and titles are the ones the app already holds; it reads them again after every save.
  async function load() {
    $('permissionError').hidden = true;
    render();
  }
  return { load };
};
