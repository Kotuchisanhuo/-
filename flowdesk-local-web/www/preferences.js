'use strict';

// The settings of each member (Schema v2 constraint member-preference): the colour of the
// member's icon, the theme, and how the pages are shown. They are kept with the data, so they
// are the same on every PC. The theme and the view choices also stay in this browser, where the
// pages read them; this module carries them between the browser and the member's record.
window.createFlowDeskPreferences = function createFlowDeskPreferences({ t, element, api, run, message, describeError,
  getMemberId, memberName, onViewChange, onAvatarChange, onOpen, rename, canRename }) {
  const $ = id => document.getElementById(id);
  const colors = ['purple', 'orange', 'blue', 'green', 'red', 'brown', 'magenta', 'pink'];
  const theme = window.FlowDeskTheme;
  const view = window.FlowDeskViewSettings;
  const dialog = $('preferenceDialog');
  // The settings of every member: the colour of an icon shows on other members' screens too.
  let entries = [];
  let viewTimer = 0;

  const same = (left, right) => String(left || '').toLowerCase() === String(right || '').toLowerCase();
  const entryOf = memberId => memberId ? entries.find(({ record }) => same(record.memberId, memberId)) : null;
  const colorOf = memberId => {
    const color = entryOf(memberId)?.record.avatarColor;
    return colors.includes(color) ? color : '';
  };
  // The class that gives an icon the colour its member chose; nothing for the usual colour.
  const classOf = memberId => colorOf(memberId) ? 'avatar-color-' + colorOf(memberId) : '';
  window.FlowDeskAvatars = { classOf };

  function paint() {
    for (const icon of [$('siderAvatar'), $('railProfile')]) {
      for (const color of colors) icon.classList.remove('avatar-color-' + color);
      if (classOf(getMemberId())) icon.classList.add(classOf(getMemberId()));
    }
    $('siderAvatar').disabled = !getMemberId();
    onAvatarChange();
  }
  // Reads the settings of all members, and takes the theme and the view choices of the chosen
  // member over into this browser. A member who has chosen neither keeps what the browser has.
  async function load() {
    clearTimeout(viewTimer);
    viewTimer = 0;
    const member = getMemberId();
    entries = member ? (await api(`/api/records?entity=MemberPreference&memberId=${encodeURIComponent(member)}`)).records : [];
    const mine = entryOf(member)?.record;
    if (mine?.theme) theme.adopt(mine.theme);
    if (mine?.viewSettings && view.adopt(mine.viewSettings)) onViewChange();
    paint();
  }
  function reset() {
    clearTimeout(viewTimer);
    viewTimer = 0;
    entries = [];
    if (dialog.open) dialog.close();
    paint();
  }
  // Saves a change to the settings of the chosen member. The record is read again first: the
  // bell writes to it too (what was seen), and a member has exactly one.
  async function save(patch) {
    const member = getMemberId();
    if (!member) return;
    const found = (await api(`/api/records?entity=MemberPreference&memberId=${encodeURIComponent(member)}` +
      `&field=memberId&value=${encodeURIComponent(member)}`)).records.find(({ record }) => same(record.memberId, member));
    const saved = await api('/api/records', { method: 'POST', body: { entity: 'MemberPreference', memberId: member,
      ...(found ? { baseEventId: found.headEventId, data: { id: found.record.id, ...patch } } : { data: { memberId: member, ...patch } }) } });
    entries = entries.filter(({ record }) => !same(record.memberId, member)).concat(saved);
  }
  const quietly = action => action().catch(error => message(describeError(error), true));

  // A theme chosen with the buttons, and a choice made on a page, go into the member's settings.
  // Several view choices in a row (hiding a few columns) are saved once, a moment after the last.
  theme.watch(mode => { if (getMemberId()) void quietly(() => save({ theme: mode })); });
  view.watch(() => {
    if (!getMemberId()) return;
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => {
      viewTimer = 0;
      void quietly(() => save({ viewSettings: view.snapshot() }));
    }, 800);
  });

  // ---- the dialog: the colour of the own icon (and, from account.js, the own password) ----------
  function openDialog() {
    if (!getMemberId()) return;
    const chosen = colorOf(getMemberId());
    const badge = $('siderAvatar').textContent;
    const option = color => {
      const label = element('label', 'preference-color');
      const radio = element('input');
      radio.type = 'radio';
      radio.name = 'preferenceColor';
      radio.value = color;
      radio.checked = color === chosen;
      const sample = element('span', ('profile-avatar ' + (color ? 'avatar-color-' + color : '')).trim(), badge);
      sample.setAttribute('aria-hidden', 'true');
      label.append(radio, sample, element('span', '', color ? t('color.' + color) : t('preference.usualColor')));
      return label;
    };
    $('preferenceColors').replaceChildren(element('legend', '', t('preference.avatarColor')), ...['', ...colors].map(option));
    // The member's own name (constraint member-admin): theirs to change, unless they only view.
    $('preferenceMemberName').value = memberName(getMemberId());
    $('preferenceMemberName').disabled = !canRename();
    $('preferenceError').hidden = true;
    onOpen();
    dialog.showModal();
  }
  $('siderAvatar').addEventListener('click', openDialog);
  // The name is saved when the field is left, or on Enter; a name that is refused goes back.
  $('preferenceMemberName').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) event.target.blur(); });
  $('preferenceMemberName').addEventListener('change', event => {
    const field = event.target;
    const name = field.value.trim();
    if (name === memberName(getMemberId())) { field.value = name; return; }
    run(async () => {
      $('preferenceError').hidden = true;
      await rename(name);
      field.value = memberName(getMemberId());
      message(t('common.saved'));
    }, error => {
      field.value = memberName(getMemberId());
      $('preferenceError').textContent = describeError(error);
      $('preferenceError').hidden = false;
    });
  });
  $('preferenceClose').addEventListener('click', () => dialog.close());
  // A colour is saved as soon as it is picked; the icons change at once.
  $('preferenceColors').addEventListener('change', event => {
    if (event.target.name !== 'preferenceColor') return;
    run(async () => {
      await save({ avatarColor: event.target.value || null });
      paint();
    }, error => {
      $('preferenceError').textContent = describeError(error);
      $('preferenceError').hidden = false;
    });
  });

  return { load, reset, classOf };
};
