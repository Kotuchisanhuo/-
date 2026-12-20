'use strict';

// The bell of the rail: what other members changed on the rows of the overview
// (Schema v2 constraint activity-feed). The list is read from the server; the only thing saved is
// the moment up to which the member has seen it (constraint member-preference).
window.createFlowDeskActivity = function createFlowDeskActivity({ t, element, locale, api, getMemberId, memberName,
  fieldLabel, formatValue, kindLabel, open, onChange }) {
  const $ = id => document.getElementById(id);
  const bell = $('railNotice');
  const badge = $('activityBadge');
  const panel = $('activityPanel');
  const list = $('activityList');
  const readAll = $('activityReadAll');
  const empty = $('activityEmpty');
  const when = new Intl.DateTimeFormat(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  let events = [];
  let seenThrough = null;
  let loadedFor = '';
  let request = 0;
  let ready = false;

  const time = value => { const stamp = Date.parse(value); return Number.isNaN(stamp) ? 0 : stamp; };
  const isUnread = item => time(item.at) > time(seenThrough);
  const unreadCount = () => events.filter(isUnread).length;

  // What happened, in a few words: a new row, a change of one field, or one of the row actions.
  function describe(item) {
    if (item.kind === 'changed') {
      return t('activity.changed', { label: fieldLabel(item.entity, item.field),
        before: formatValue(item.entity, item.field, item.before), after: formatValue(item.entity, item.field, item.after) });
    }
    return t('activity.' + item.kind, { kind: kindLabel(item.entity) });
  }
  function moment(item) {
    const stamp = new Date(item.at);
    return Number.isNaN(stamp.getTime()) ? '' : when.format(stamp);
  }
  // The updates of one row that the member has not seen yet, newest first. The overview marks
  // such a row with a dot and lists them at the top of its detail.
  function unreadOf(recordId) {
    const key = String(recordId || '').toLowerCase();
    return events.filter(item => item.recordId.toLowerCase() === key && isUnread(item));
  }
  function line(item) {
    const row = element('li');
    const button = element('button', 'activity-item' + (isUnread(item) ? ' is-unread' : ''));
    button.type = 'button';
    // A row that was deleted since cannot be opened.
    button.disabled = !item.exists;
    const top = element('span', 'activity-top');
    top.append(element('strong', '', memberName(item.actorMemberId)), element('time', '', moment(item)));
    const place = element('span', 'activity-place');
    place.append(element('span', '', item.name || t('common.unset')));
    if (item.path.length) place.append(element('small', '', item.path.join(t('format.pathSeparator'))));
    button.append(top, place, element('span', 'activity-what', describe(item)));
    button.addEventListener('click', () => {
      setOpen(false);
      open(item.recordId);
    });
    row.append(button);
    return row;
  }
  function render() {
    const member = getMemberId();
    const count = unreadCount();
    bell.disabled = !member;
    badge.hidden = !count;
    badge.textContent = count > 99 ? t('activity.badgeMany') : String(count);
    const label = count ? t('activity.bellUnread', { count }) : t('activity.bell');
    bell.setAttribute('aria-label', label);
    bell.title = label;
    if (!member) setOpen(false);
    // What counts as unread may have changed: the rows of the overview follow. Not on the first
    // drawing, when nothing has been read yet and the overview may not exist yet.
    if (ready) onChange?.();
    if (panel.hidden) return;
    list.replaceChildren(...events.map(line));
    list.hidden = !events.length;
    empty.hidden = !!events.length;
    readAll.hidden = !count;
  }
  function setOpen(next) {
    if (panel.hidden === !next) return;
    panel.hidden = !next;
    bell.setAttribute('aria-expanded', String(next));
    if (next) {
      render();
      void load();
    }
  }
  // Reads the list again. It runs in the background, so a failure is not announced: the bell
  // keeps what it showed, and the next reading tries again.
  async function load() {
    const member = getMemberId();
    if (!member) { clear(); return; }
    const mine = ++request;
    try {
      const result = await api('/api/activity?memberId=' + encodeURIComponent(member));
      if (mine !== request || member !== getMemberId()) return;
      // Just after a start the server is still reading the earlier versions: asked again soon.
      if (result.pending) {
        window.setTimeout(() => { if (mine === request) void load(); }, 3000);
        return;
      }
      events = result.events || [];
      seenThrough = result.seenThrough || null;
      loadedFor = member;
      render();
    } catch (error) {
      console.error(error);
    }
  }
  function clear() {
    request++;
    events = [];
    seenThrough = null;
    loadedFor = '';
    render();
  }
  readAll.addEventListener('click', async () => {
    const member = getMemberId();
    if (!member || !events.length || member !== loadedFor) return;
    readAll.disabled = true;
    try {
      const result = await api('/api/activity/seen', { method: 'POST', body: { memberId: member, seenThrough: events[0].at } });
      if (member === getMemberId()) seenThrough = result.seenThrough;
      render();
    } catch (error) {
      console.error(error);
      void load();
    } finally {
      readAll.disabled = false;
    }
  });
  bell.addEventListener('click', () => setOpen(panel.hidden));
  document.addEventListener('pointerdown', event => {
    if (!panel.hidden && !panel.contains(event.target) && !bell.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || panel.hidden) return;
    setOpen(false);
    bell.focus();
  });
  render();
  ready = true;

  return { load, clear, unreadOf, describe, moment };
};
