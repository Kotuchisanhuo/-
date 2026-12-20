'use strict';

// Settings > members (Schema v2 constraints member-admin, member-login, member-windows-user and
// workspace-identity): the account of each member - the name, the login name, the Windows user, whether
// the account is in use or locked, the initial password - and whether the workspace requires a
// login. Once the workspace has an administrator, only administrators change these.
window.createFlowDeskMembers = function createFlowDeskMembers({ t, element, api, run, message, describeError, uiError,
  getMemberId, getMembers, sortedMembers, getSetting, account, avatarClass, reload }) {
  const $ = id => document.getElementById(id);
  const dialog = $('initialPasswordDialog');
  const sameId = (left, right) => String(left || '').toLowerCase() === String(right || '').toLowerCase();
  const sameName = (left, right) => String(left || '').trim().toLowerCase() === String(right || '').trim().toLowerCase();
  // What the server says about the passwords: of every member for an administrator, of the
  // member alone for anyone else.
  let accounts = [];
  let target = null;
  const accountOf = id => accounts.find(item => sameId(item.memberId, id)) || null;

  async function loadAccounts() {
    const member = getMemberId();
    const list = member ? (await api(`/api/account/states?memberId=${encodeURIComponent(member)}`)).accounts : [];
    accounts = Array.isArray(list) ? list : list ? [list] : [];
    render();
    return accountOf(member);
  }
  function reset() {
    accounts = [];
    if (dialog.open) dialog.close();
  }
  function textInput(value, label, enabled, maxLength) {
    const input = element('input');
    input.type = 'text';
    input.maxLength = maxLength;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.value = value || '';
    input.disabled = !enabled;
    input.setAttribute('aria-label', label);
    return input;
  }
  function textButton(label, action, className = 'text-button') {
    const button = element('button', className, label);
    button.type = 'button';
    button.addEventListener('click', action);
    return button;
  }
  function render() {
    const actor = getMemberId();
    const members = getMembers();
    const isAdmin = members.some(({ record }) => sameId(record.id, actor) && record.isAdmin === true);
    const anyAdmin = members.some(({ record }) => record.isAdmin === true);
    const manages = isAdmin || !anyAdmin;
    const pcUser = account.windowsUserName();
    $('memberForm').hidden = !manages;
    $('memberLinksWrap').hidden = !members.length;
    // Whether the workspace requires a login. The setting on record is shown: while the app runs
    // in recovery mode it is not followed, and an administrator can take it back here.
    const mode = getSetting()?.record.identityMode;
    $('identityField').hidden = !anyAdmin;
    $('requireLogin').checked = mode === 'login' || mode === 'windows';
    $('requireLogin').disabled = !isAdmin;
    $('memberLinks').replaceChildren(...sortedMembers().map(({ record, headEventId }) => {
      const name = record.displayName || record.id;
      const own = sameId(record.id, actor);
      const state = accountOf(record.id);
      const stopped = record.active === false;
      const row = element('tr', stopped ? 'is-stopped' : '');
      const change = (data, undo) => run(async () => {
        await api('/api/records', { method: 'POST', body: { entity: 'Member', memberId: getMemberId(), baseEventId: headEventId,
          data: { id: record.id, ...data } } });
        await reload();
        message(t('common.saved'));
      }, error => {
        undo();
        message(describeError(error), true);
      });
      // A text field saves when it is left, or on Enter.
      // blank: what an emptied field is saved as (a name cannot be empty, so the server says so).
      const field = (key, label, maxLength, enabled = manages, blank = null) => {
        const input = textInput(record[key], label, enabled, maxLength);
        const save = value => change({ [key]: value.trim() || blank }, () => { input.value = record[key] || ''; });
        input.addEventListener('change', () => { if (input.value.trim() !== (record[key] || '')) save(input.value); });
        input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) input.blur(); });
        return { input, save };
      };

      const who = element('th');
      who.scope = 'row';
      const label = element('span', 'member-name');
      // The icon of the member, in the colour the member chose (constraint member-preference).
      const avatar = element('span', ('profile-avatar ' + avatarClass(record.id)).trim(),
        [...String(record.displayName || '').trim()].slice(0, 2).join('').toUpperCase() || t('common.dash'));
      avatar.setAttribute('aria-hidden', 'true');
      // The name is changed here: by an administrator for anyone, by a member for themselves
      // (constraint member-admin). Others read it.
      label.append(avatar, manages || own ? field('displayName', t('account.nameOf', { name }), 120, true, '').input : element('span', '', name));
      who.append(label);

      const login = element('td', 'member-link');
      login.append(field('loginName', t('account.loginNameOf', { name }), 32).input);

      const windows = element('td', 'member-link');
      const link = field('windowsUserName', t('settings.windowsUserOf', { name }), 120);
      windows.append(link.input);
      // The row of the member using the screen offers the name this PC is logged in under.
      if (manages && pcUser && own && !sameName(record.windowsUserName, pcUser)) {
        windows.append(textButton(t('settings.usePcUser', { name: pcUser }), () => link.save(pcUser)));
      }

      // In use, locked after wrong passwords, or stopped; and what stands in the way of a login.
      const status = element('td');
      const tags = element('span', 'account-tags');
      tags.append(element('span', stopped ? 'tag' : state?.locked ? 'tag tag-error' : 'tag tag-success',
        t(stopped ? 'account.stopped' : state?.locked ? 'account.locked' : 'account.active')));
      if (state && !state.hasPassword) tags.append(element('span', 'tag', t('account.noPassword')));
      else if (state?.mustChangePassword) tags.append(element('span', 'tag tag-warning', t('account.initialPassword')));
      status.append(tags);

      const actions = element('td');
      const buttons = element('span', 'actions');
      // An administrator changes their own password in their own settings; in recovery mode,
      // the one who forgot theirs is given a new initial one here.
      if (isAdmin && (!own || account.recovery())) buttons.append(textButton(t('account.setInitial'), () => openInitial(record)));
      if (isAdmin && state?.locked) {
        buttons.append(textButton(t('account.unlock'), () => run(async () => {
          await api('/api/account/unlock', { method: 'POST', body: { memberId: getMemberId(), targetMemberId: record.id } });
          await loadAccounts();
          message(t('account.unlocked', { name }));
        })));
      }
      if (manages) buttons.append(textButton(t(stopped ? 'account.resume' : 'account.stop'), () => change({ active: stopped }, () => {})));
      actions.append(buttons);
      row.append(who, login, windows, status, actions);
      return row;
    }));
  }

  // ---- the initial password of a member -----------------------------------------------------------
  // Letters and digits that are not mistaken for each other when read aloud or copied by hand.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  function generate() {
    let text = '';
    const limit = 256 - 256 % alphabet.length;
    while (text.length < 12) {
      for (const value of window.crypto.getRandomValues(new Uint8Array(24))) {
        if (value < limit && text.length < 12) text += alphabet[value % alphabet.length];
      }
    }
    return text;
  }
  function openInitial(record) {
    target = record;
    $('initialPasswordName').textContent = record.displayName || record.id;
    $('initialPasswordValue').value = '';
    $('initialPasswordError').hidden = true;
    dialog.showModal();
    $('initialPasswordValue').focus();
  }
  $('initialPasswordGenerate').addEventListener('click', () => {
    $('initialPasswordValue').value = generate();
    $('initialPasswordValue').select();
  });
  $('initialPasswordCancel').addEventListener('click', () => dialog.close());
  $('initialPasswordForm').addEventListener('submit', event => {
    event.preventDefault();
    if (!target) return;
    const record = target;
    run(async () => {
      $('initialPasswordError').hidden = true;
      const password = $('initialPasswordValue').value;
      if (password.length < 8 || password.length > 128) throw uiError('account.passwordLength');
      await api('/api/account/reset', { method: 'POST',
        body: { memberId: getMemberId(), targetMemberId: record.id, newPassword: password } });
      dialog.close();
      await loadAccounts();
      message(t('account.initialSaved', { name: record.displayName || record.id }));
    }, error => {
      if (!dialog.open) { message(describeError(error), true); return; }
      $('initialPasswordError').textContent = describeError(error);
      $('initialPasswordError').hidden = false;
    });
  });

  // Requiring a login, or going back to choosing the member on the screen: the page starts
  // again, since who is using it is decided differently from then on.
  $('requireLogin').addEventListener('change', () => {
    const login = $('requireLogin').checked;
    run(async () => {
      const setting = getSetting();
      const identityMode = login ? 'login' : 'choose';
      await api('/api/records', { method: 'POST', body: { entity: 'WorkspaceSetting', memberId: getMemberId(),
        ...(setting ? { baseEventId: setting.headEventId, data: { id: setting.record.id, identityMode } } : { data: { identityMode } }) } });
      window.location.reload();
    }, error => {
      $('requireLogin').checked = !login;
      message(describeError(error), true);
    });
  });

  return { render, loadAccounts, reset, ownAccount: () => accountOf(getMemberId()) };
};
