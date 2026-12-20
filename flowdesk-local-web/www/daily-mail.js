'use strict';

// The window that shows the daily records of one day as the text of a mail (Schema v2 constraint
// daily-mail-template). The text is made from a template; it is copied from here and pasted into
// a mail. Nothing is sent and no mail program is started.
// There are three kinds of text, and the template that is chosen says which one is shown: the
// records of one member, those of everyone, or the hours worked on each title (one text for each
// title, each with its own button to copy it). A template is of the kind its blocks make it
// (daily-mail-data.js, kind); the list of templates has them all, by kind.
window.createFlowDeskDailyMail = function createFlowDeskDailyMail({ t, api, run, message, uiError, element, getMemberId, canWrite, canShare }) {
  const data = window.FlowDeskDailyMail;
  const $ = id => document.getElementById(id);
  const key = id => String(id || '').toLowerCase();
  const dialog = $('dailyMailDialog');
  const picker = $('dailyMailTemplate');
  const editor = $('dailyMailEditor');
  const nameBox = $('dailyMailName');
  const bodyBox = $('dailyMailBody');
  const sharedBox = $('dailyMailShared');
  const output = $('dailyMailText');
  const list = $('dailyMailList');
  // The words a template is written with, by the key each stands for.
  const names = Object.fromEntries([...new Set([...data.teamKeys, ...data.memberKeys, ...data.taskKeys, ...data.rowKeys, ...data.titleKeys,
    ...data.workerKeys, ...data.directKeys, ...data.indirectKeys, ...data.blocks, ...data.teamBlocks, ...data.titleBlocks])]
    .map(name => [name, t(`dailyMail.token.${name}`)]));
  // 'one': one member; 'all': everyone; 'title': one text for each title.
  const kinds = ['one', 'all', 'title'];
  const defaults = { one: 'dailyMail.defaultBody', all: 'dailyMail.defaultBodyAll', title: 'dailyMail.defaultBodyTitle' };
  const kindLabels = { one: 'dailyMail.kindOne', all: 'dailyMail.kindAll', title: 'dailyMail.kindTitle' };
  // The template of a kind that comes with the app is an entry of the list too.
  const standard = kind => `standard:${kind}`;
  let templates = [];
  // What gives the values of the day for each kind (the daily page), and what it gave since the
  // window was opened: { values, context }. For 'title' the values are a list of { label, values }.
  let sources = null;
  let given = {};
  // The kind of text that is shown, and the turn of the last showing (a later one wins).
  let mode = 'one';
  let turn = 0;
  let editing = false;

  const remembered = () => `flowdesk.dailyMailTemplate.${key(getMemberId())}`;
  const chosen = () => templates.find(item => key(item.record.id) === key(picker.value)) || null;
  const chosenKind = () => { const item = chosen(); return item ? data.kind(item.record.body, names) : kinds.find(kind => picker.value === standard(kind)) || 'one'; };
  // A shared template is the administrators' to change, a member's own is theirs.
  const changeable = item => Boolean(item) && canWrite() && (item.record.ownerMemberId ? key(item.record.ownerMemberId) === key(getMemberId()) : canShare());
  const bodyOf = item => item ? item.record.body : t(defaults[chosenKind()]);

  // The list of templates: by kind, the one that comes with the app first, then the shared ones
  // and the member's own (marked as theirs).
  function fillPicker(selected) {
    picker.replaceChildren(...kinds.map(kind => {
      const group = element('optgroup');
      group.label = t(kindLabels[kind]);
      const own = templates.filter(item => data.kind(item.record.body, names) === kind);
      group.append(new Option(t('dailyMail.standard'), standard(kind)),
        ...own.filter(item => !item.record.ownerMemberId).map(item => new Option(item.record.name, item.record.id)),
        ...own.filter(item => item.record.ownerMemberId).map(item => new Option(t('dailyMail.ownName', { name: item.record.name }), item.record.id)));
      return group;
    }));
    picker.value = [...picker.options].some(option => option.value === selected) ? selected : standard('one');
  }
  async function copy(box) {
    try { await navigator.clipboard.writeText(box.value); }
    catch (error) {
      // Without the clipboard of the browser, the text is selected and copied the old way.
      box.focus();
      box.select();
      if (!document.execCommand('copy')) throw uiError('dailyMail.copyFailed');
    }
    message(t('dailyMail.copied'));
  }
  // The text of the chosen template - or, while a template is written, of what is written, so
  // the kind of text follows the blocks that are typed.
  async function show() {
    const mine = ++turn;
    const body = editing ? bodyBox.value : bodyOf(chosen());
    const kind = editing ? data.kind(body, names) : chosenKind();
    if (!given[kind]) given[kind] = await sources[kind]();
    if (mine !== turn) return;
    if (kind !== mode) { mode = kind; showWords(); }
    const { values, context } = given[kind];
    $('dailyMailContext').textContent = context;
    const several = kind === 'title';
    output.hidden = several;
    $('dailyMailCopy').hidden = several;
    list.hidden = !several;
    if (!several) {
      output.value = data.render(body, values, names);
      return;
    }
    // One text for each title, each copied on its own: they go to different people.
    list.replaceChildren(...values.map(item => {
      const box = element('textarea');
      box.rows = 9;
      box.spellcheck = false;
      box.value = data.render(body, item.values, names);
      box.setAttribute('aria-label', t('dailyMail.textOf', { name: item.label }));
      const button = element('button', 'secondary', t('dailyMail.copy'));
      button.type = 'button';
      button.addEventListener('click', () => run(() => copy(box)));
      const head = element('div', 'daily-mail-item-head');
      head.append(element('strong', '', item.label), button);
      const section = element('section', 'daily-mail-item');
      section.append(head, box);
      return section;
    }));
    if (!values.length) list.append(element('p', 'hint', t('dailyMail.noTitles')));
  }
  function showEditor() {
    const item = chosen();
    editor.hidden = !editing;
    $('dailyMailEdit').hidden = editing || !canWrite();
    if (!editing) return;
    nameBox.value = item ? item.record.name : '';
    bodyBox.value = bodyOf(item);
    $('dailyMailSharedLabel').hidden = !canShare();
    sharedBox.checked = Boolean(item) && !item.record.ownerMemberId;
    // What an existing template is - shared or one's own - does not change; the box is for a new one.
    $('dailyMailSave').hidden = !changeable(item);
    $('dailyMailDelete').hidden = !changeable(item);
  }
  async function load(selected) {
    templates = (await api(`/api/records?entity=DailyMailTemplate&memberId=${encodeURIComponent(getMemberId())}`)).records
      .sort((a, b) => String(a.record.name).localeCompare(String(b.record.name)));
    fillPicker(selected);
  }
  function remember() {
    try { localStorage.setItem(remembered(), picker.value); } catch (error) { console.warn(error); }
  }
  // from: { one, all, title }, each giving { values, context } for its kind when it is asked for
  // (values: see daily-mail-data.js; for 'title' a list of { label, values }; context: the line
  // under the heading). The window opens with the template that was used last.
  async function open(from) {
    sources = from;
    given = {};
    editing = false;
    let last = '';
    try { last = localStorage.getItem(remembered()) || ''; } catch (error) { console.warn(error); }
    await load(last);
    showEditor();
    showWords();
    await show();
    if (!dialog.open) dialog.showModal();
    output.scrollTop = 0;
  }
  function draft() {
    const name = nameBox.value.trim();
    if (!name) throw uiError('dailyMail.nameRequired');
    if (!bodyBox.value.trim()) throw uiError('dailyMail.bodyRequired');
    // The blocks of a template make it one of a kind; the blocks of two kinds do not go together.
    if (data.mixed(bodyBox.value, names)) throw uiError('dailyMail.mixedLines', { worker: `{${names.perWorker}}`, member: `{${names.perMember}}` });
    return { name, body: bodyBox.value };
  }
  async function save(body) {
    const saved = await api('/api/records', { method: 'POST', body: { entity: 'DailyMailTemplate', memberId: getMemberId(), ...body } });
    editing = false;
    // A template that was taken away leaves the one of its kind that comes with the app.
    await load(saved.record.deletedAt ? standard(data.kind(saved.record.body, names)) : saved.record.id);
    remember();
    showEditor();
    await show();
  }

  picker.addEventListener('change', () => run(async () => { remember(); showEditor(); await show(); }));
  $('dailyMailEdit').addEventListener('click', () => run(async () => { editing = true; showEditor(); await show(); bodyBox.focus(); }));
  $('dailyMailEditCancel').addEventListener('click', () => run(async () => { editing = false; showEditor(); await show(); }));
  bodyBox.addEventListener('input', () => { show().catch(error => console.warn(error)); });
  $('dailyMailSave').addEventListener('click', () => run(async () => {
    const item = chosen();
    if (!changeable(item)) return;
    await save({ baseEventId: item.headEventId, data: { id: item.record.id, ...draft() } });
    message(t('dailyMail.saved'));
  }));
  $('dailyMailSaveNew').addEventListener('click', () => run(async () => {
    const owner = canShare() && sharedBox.checked ? null : getMemberId();
    await save({ data: { ...draft(), ownerMemberId: owner } });
    message(t('dailyMail.saved'));
  }));
  $('dailyMailDelete').addEventListener('click', () => {
    const item = chosen();
    if (!changeable(item) || !window.confirm(t('dailyMail.confirmDelete', { name: item.record.name }))) return;
    run(async () => {
      await save({ baseEventId: item.headEventId, data: { id: item.record.id, deletedAt: new Date().toISOString() } });
      message(t('dailyMail.deleted'));
    });
  });
  // The words that can be written into a template: pressing one puts it where the cursor is.
  const words = element('div', 'daily-mail-words');
  const insert = word => {
    const start = bodyBox.selectionStart ?? bodyBox.value.length;
    bodyBox.setRangeText(word, start, bodyBox.selectionEnd ?? start, 'end');
    bodyBox.focus();
    show().catch(error => console.warn(error));
  };
  const wordRow = (keys, block) => {
    const row = element('div', 'daily-mail-word-row');
    const marks = block ? [`{${names[block]}}`, `{/${names[block]}}`] : [];
    for (const word of [...marks, ...keys.map(name => `{${names[name]}}`)]) {
      const button = element('button', 'tag', word);
      button.type = 'button';
      button.addEventListener('click', () => insert(word));
      row.append(button);
    }
    return row;
  };
  // The words of the kind of text that is shown. For everyone: the values of everyone, those of
  // a task and of its language rows between their marks, then those of a member between the
  // marks of a member. For a title: the values of the title, those of a worker between the
  // marks of a worker, and the lines of that work.
  function showWords() {
    const direct = wordRow(data.directKeys, 'direct');
    const rows = mode === 'title' ? [wordRow(data.titleKeys), wordRow(data.workerKeys, 'perWorker'), direct]
      : mode === 'all' ? [wordRow(data.teamKeys), wordRow(data.taskKeys, 'perTask'), wordRow(data.rowKeys, 'perRow'),
        wordRow(data.memberKeys, 'perMember'), direct, wordRow(data.indirectKeys, 'indirect')]
        : [wordRow(data.dayKeys), direct, wordRow(data.indirectKeys, 'indirect')];
    words.replaceChildren(...rows);
  }
  $('dailyMailWords').replaceChildren(words);

  $('dailyMailCopy').addEventListener('click', () => run(() => copy(output)));
  $('dailyMailClose').addEventListener('click', () => dialog.close());
  // Like the other drawers, it closes when the page beside it is pressed.
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });

  return { open };
};
