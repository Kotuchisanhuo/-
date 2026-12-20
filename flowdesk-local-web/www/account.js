'use strict';

// Logging in (Schema v2 constraints workspace-identity and member-login). Where the workspace
// requires a login, the page shows the login screen until a member has logged in, by login name
// and password or as the Windows user of this PC. The login is kept in this browser until the
// member logs out. This module also asks an administrator for their password when the server
// wants it before a change, and changes the member's own password.
window.createFlowDeskAccount = function createFlowDeskAccount({ t, api, uiError, describeError, message, getMemberId, onPasswordChange }) {
  const $ = id => document.getElementById(id);
  const storageKey = 'flowdesk.session';
  // What the server said at the start: how members are decided here, and who is logged in.
  let info = { identityMode: 'choose', recovery: false, windowsUserName: '', memberId: '', loginMethod: '',
    mustChangePassword: false, windowsLogin: false };
  // The password typed at the login, kept only to change an initial password right after it.
  let typed = '';
  let leaving = false;
  let unavailable = '';
  // Whether this copy is fixed to the data folder of its settings file, and why that folder cannot be used ('' when it can).
  let fixed = false;
  let blocked = '';

  function token() {
    try { return window.localStorage.getItem(storageKey) || ''; } catch { return ''; }
  }
  function keep(value) {
    try {
      if (value) window.localStorage.setItem(storageKey, value);
      else window.localStorage.removeItem(storageKey);
    } catch { /* the login then lasts until the page is closed or read again */ }
  }
  function show(node, error) {
    // What the server refused is said as it is, without the status in front.
    node.textContent = error ? error.reason || describeError(error) : '';
    node.hidden = !error;
  }
  // One form at a time is sent; its controls are off until the server has answered.
  async function send(form, errorNode, action) {
    const controls = [...form.querySelectorAll('button, input')].filter(control => !control.disabled);
    controls.forEach(control => { control.disabled = true; });
    show(errorNode, null);
    let done = false;
    try { await action(); done = true; }
    catch (error) { show(errorNode, error); }
    finally { if (!leaving) controls.forEach(control => { control.disabled = false; }); }
    // The field to correct takes the focus once it can.
    if (wrongField && !done) wrongField.focus();
    wrongField = null;
    return done;
  }
  let wrongField = null;
  function refuse(field, key) {
    wrongField = field;
    return uiError(key);
  }
  function restart() {
    leaving = true;
    window.location.reload();
  }
  function newPassword(first, second) {
    if (first.value.length < 8 || first.value.length > 128) throw refuse(first, 'account.passwordLength');
    if (first.value !== second.value) throw refuse(second, 'account.passwordMismatch');
    return first.value;
  }

  // ---- the login screen -------------------------------------------------------------------------
  function showScreen(step) {
    document.body.classList.add('is-login');
    $('loginScreen').hidden = false;
    $('loginForm').hidden = step !== 'login';
    $('loginChangeForm').hidden = step !== 'change';
    $('setupForm').hidden = step !== 'setup';
    $('workspaceBlocked').hidden = step !== 'blocked';
    // The data folder can be pointed elsewhere before logging in and before the first member -
    // not in a copy that was handed out, whose folder its settings file names.
    $('loginFolderForm').hidden = step === 'change' || step === 'blocked' || fixed;
    if (step === 'blocked') $('workspaceRetry').focus();
    else if (step === 'setup') $('setupName').focus();
    else if (step === 'login') {
      $('loginWindows').hidden = !info.windowsLogin;
      $('loginWindows').textContent = t('login.windows', { name: info.windowsUserName });
      $('loginName').focus();
    } else {
      // The initial password was typed a moment ago; asked again only after the page was read again.
      $('loginCurrentField').hidden = Boolean(typed);
      (typed ? $('loginNew') : $('loginCurrent')).focus();
    }
  }
  // Reads how this data folder decides who is using the screen. Says whether the screen can go
  // on: where a login is required and nobody is logged in, only the login screen is shown.
  async function start() {
    const bootstrap = await api('/api/bootstrap');
    info = { identityMode: bootstrap.identityMode === 'login' ? 'login' : 'choose', recovery: bootstrap.recovery === true,
      windowsUserName: bootstrap.windowsUserName || '', memberId: bootstrap.memberId || '', loginMethod: bootstrap.loginMethod || '',
      mustChangePassword: bootstrap.mustChangePassword === true, windowsLogin: bootstrap.windowsLogin === true };
    // A copy that was handed out works in the folder its settings file names. When that folder
    // cannot be used, the screen says why and offers to try again; nothing else is read.
    fixed = bootstrap.fixedWorkspace === true;
    blocked = typeof bootstrap.workspaceProblem === 'string' && bootstrap.workspaceProblem ? bootstrap.workspaceProblem : '';
    if (blocked) {
      const reasons = { unreachable: 'workspace.unreachable', missing: 'workspace.missing', config: 'workspace.badConfig', empty: 'workspace.noAdmin' };
      $('workspaceBlockedMessage').textContent = t(reasons[blocked] || 'workspace.unreachable');
      $('workspaceBlockedPath').textContent = bootstrap.workspacePath || '';
      $('workspaceBlockedPath').hidden = !bootstrap.workspacePath;
      showScreen('blocked');
      return { ready: false, bootstrap };
    }
    $('loginFolderPath').value = bootstrap.workspacePath || '';
    // The data folders this PC used before are offered wherever another one is asked for.
    const recent = Array.isArray(bootstrap.recentWorkspaces) ? bootstrap.recentWorkspaces : bootstrap.recentWorkspaces ? [bootstrap.recentWorkspaces] : [];
    $('workspaceRecent').replaceChildren(...recent.filter(path => typeof path === 'string' && path !== bootstrap.workspacePath).map(path => new Option(path, path)));
    // The folder opened last could not be opened at this start: the usual one is open instead.
    unavailable = typeof bootstrap.unavailableWorkspace === 'string' ? bootstrap.unavailableWorkspace : '';
    $('recoveryBanner').hidden = !info.recovery;
    const loggedIn = info.identityMode === 'login' && Boolean(info.memberId);
    $('logoutButton').hidden = !loggedIn;
    // A data folder without any member asks for its first administrator before anything else.
    const setup = bootstrap.setup === true;
    const ready = !setup && (info.identityMode !== 'login' || (loggedIn && !info.mustChangePassword));
    if (ready) {
      document.body.classList.remove('is-login');
      $('loginScreen').hidden = true;
    } else {
      showScreen(setup ? 'setup' : loggedIn ? 'change' : 'login');
      // Before anyone is in, the screen that is shown says so itself.
      if (unavailable && !loggedIn) {
        const note = $(setup ? 'setupError' : 'loginError');
        note.textContent = t('settings.folderUnavailable', { path: unavailable });
        note.hidden = false;
      }
    }
    return { ready, bootstrap };
  }
  // The first administrator: made, given the password, and logged in at once; from then on the
  // data folder requires a login (constraints member-login and workspace-identity).
  $('setupForm').addEventListener('submit', event => {
    event.preventDefault();
    void send($('setupForm'), $('setupError'), async () => {
      const displayName = $('setupName').value.trim();
      const loginName = $('setupLogin').value.trim();
      if (!displayName) throw refuse($('setupName'), 'error.required');
      if (!loginName) throw refuse($('setupLogin'), 'error.required');
      const result = await api('/api/setup', { method: 'POST',
        body: { displayName, loginName, password: newPassword($('setupPassword'), $('setupConfirm')) } });
      keep(result.token);
      restart();
    });
  });
  $('loginForm').addEventListener('submit', event => {
    event.preventDefault();
    void send($('loginForm'), $('loginError'), async () => {
      const loginName = $('loginName').value.trim();
      const password = $('loginPassword').value;
      if (!loginName || !password) throw uiError('error.required');
      const result = await api('/api/session/login', { method: 'POST', body: { loginName, password } });
      keep(result.token);
      if (!result.mustChangePassword) { restart(); return; }
      typed = password;
      info.memberId = result.memberId;
      $('loginPassword').value = '';
      showScreen('change');
    });
  });
  $('loginWindows').addEventListener('click', () => {
    void send($('loginForm'), $('loginError'), async () => {
      const result = await api('/api/session/windows', { method: 'POST', body: {} });
      keep(result.token);
      restart();
    });
  });
  // The first login with an initial password: the member sets their own before anything else.
  $('loginChangeForm').addEventListener('submit', event => {
    event.preventDefault();
    void send($('loginChangeForm'), $('loginChangeError'), async () => {
      const currentPassword = typed || $('loginCurrent').value;
      if (!currentPassword) throw refuse($('loginCurrent'), 'error.required');
      const result = await api('/api/account/password', { method: 'POST',
        body: { memberId: info.memberId, currentPassword, newPassword: newPassword($('loginNew'), $('loginConfirm')) } });
      keep(result.token || '');
      restart();
    });
  });
  // Another data folder decides for itself who uses it and how, so the page starts again.
  $('loginFolderForm').addEventListener('submit', event => {
    event.preventDefault();
    void send($('loginFolderForm'), $('setupForm').hidden ? $('loginError') : $('setupError'), async () => {
      const path = $('loginFolderPath').value.trim();
      if (!path) throw uiError('error.required');
      await api('/api/workspace', { method: 'POST', body: { path } });
      restart();
    });
  });
  async function logout() {
    try { await api('/api/session/logout', { method: 'POST', body: {} }); }
    catch (error) { console.warn(error); }
    keep('');
    restart();
  }
  $('logoutButton').addEventListener('click', () => { void logout(); });
  $('loginChangeLogout').addEventListener('click', () => { void logout(); });
  // The page starts again, and the server tries the folder once more.
  $('workspaceRetry').addEventListener('click', () => window.location.reload());
  // The server no longer knows the login this browser kept (the password was changed, the member
  // was stopped, the data folder is another one): the page starts again at the login screen.
  function expired() {
    if (leaving || !$('loginScreen').hidden) return;
    keep('');
    restart();
  }

  // ---- an administrator's password before using their right ---------------------------------------
  // An administrator who logged in as the Windows user enters their password before a change only
  // administrators make. Resolves to whether the password was accepted.
  let settle = null;
  function elevate() {
    const dialog = $('elevateDialog');
    if (settle) return Promise.resolve(false);
    $('elevatePassword').value = '';
    show($('elevateError'), null);
    dialog.showModal();
    $('elevatePassword').focus();
    return new Promise(resolve => { settle = resolve; });
  }
  function closeElevate(accepted) {
    const resolve = settle;
    settle = null;
    if ($('elevateDialog').open) $('elevateDialog').close();
    if (resolve) resolve(accepted);
  }
  $('elevateForm').addEventListener('submit', event => {
    event.preventDefault();
    void send($('elevateForm'), $('elevateError'), async () => {
      const password = $('elevatePassword').value;
      wrongField = $('elevatePassword');
      if (!password) throw uiError('error.required');
      await api('/api/session/elevate', { method: 'POST', body: { password }, direct: true });
      closeElevate(true);
    });
  });
  $('elevateCancel').addEventListener('click', () => closeElevate(false));
  $('elevateDialog').addEventListener('close', () => closeElevate(false));

  // ---- the member's own password, in their settings -----------------------------------------------
  // account: what the server says about the member's own password (members.js reads it).
  function prepareOwnPassword(account) {
    const form = $('preferencePasswordForm');
    const has = account?.hasPassword === true;
    // Where a login is required, a member without a password is given an initial one by an
    // administrator; while members are chosen on the screen, they set their first one themselves.
    form.hidden = !getMemberId() || (!has && info.identityMode === 'login');
    form.reset();
    $('preferenceCurrentField').hidden = !has;
    $('preferencePasswordTitle').textContent = t(has ? 'account.changePassword' : 'account.setPassword');
    show($('preferencePasswordError'), null);
  }
  $('preferencePasswordForm').addEventListener('submit', event => {
    event.preventDefault();
    const form = $('preferencePasswordForm');
    void send(form, $('preferencePasswordError'), async () => {
      const current = $('preferenceCurrentField').hidden ? '' : $('preferenceCurrent').value;
      if (!$('preferenceCurrentField').hidden && !current) throw refuse($('preferenceCurrent'), 'error.required');
      const result = await api('/api/account/password', { method: 'POST',
        body: { memberId: getMemberId(), currentPassword: current, newPassword: newPassword($('preferenceNew'), $('preferenceConfirm')) } });
      // The login this browser kept was made with the old password; the server gave a new one.
      if (result.token) keep(result.token);
      prepareOwnPassword(await onPasswordChange());
      message(t('account.passwordChanged'));
    });
  });

  return { token, start, expired, elevate, prepareOwnPassword,
    mode: () => info.identityMode, recovery: () => info.recovery, unavailableWorkspace: () => unavailable, fixedWorkspace: () => fixed, blocked: () => Boolean(blocked),windowsUserName: () => info.windowsUserName,
    fixedMemberId: () => info.identityMode === 'login' ? info.memberId : '' };
};
