'use strict';

window.flowDeskI18n = (() => {
  const defaultLanguage = 'ja';
  const languagePattern = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
  const localized = Symbol('localized UI error');
  const textBindings = [
    ['data-i18n', null], ['data-i18n-title', 'title'],
    ['data-i18n-aria-label', 'aria-label'], ['data-i18n-placeholder', 'placeholder']
  ];

  async function readCatalog(language) {
    const response = await fetch(`/locales/${language}.json`);
    if (!response.ok) throw new Error(`Locale ${language}: HTTP ${response.status}`);
    const catalog = await response.json();
    if (!languagePattern.test(catalog.language) || typeof catalog.locale !== 'string' ||
        !catalog.messages || typeof catalog.messages !== 'object' || Array.isArray(catalog.messages)) {
      throw new Error(`Invalid locale catalog: ${language}`);
    }
    Intl.getCanonicalLocales(catalog.locale);
    return catalog;
  }

  async function load() {
    const requested = document.documentElement.lang;
    const fallback = await readCatalog(defaultLanguage);
    let catalog = fallback;
    if (requested && requested !== defaultLanguage && languagePattern.test(requested)) {
      try { catalog = await readCatalog(requested); }
      catch (error) { console.warn(error); }
    }
    const messages = { ...fallback.messages, ...catalog.messages };
    const apiMessages = { ...fallback.apiErrors, ...catalog.apiErrors };

    function t(key, values = {}) {
      const template = messages[key];
      if (!Object.hasOwn(messages, key) || typeof template !== 'string') throw new Error(`Missing UI string: ${key}`);
      return template.replace(/\{([A-Za-z][\w]*)\}/g, (match, name) => {
        if (!Object.hasOwn(values, name)) throw new Error(`Missing parameter ${name} for UI string: ${key}`);
        return String(values[name] ?? '');
      });
    }
    function uiError(key, values, status) {
      const error = new Error(t(key, values));
      error[localized] = true;
      error.status = status;
      return error;
    }
    function describeError(error) {
      if (error?.[localized]) return error.message;
      console.error(error);
      return t('error.unexpected');
    }
    // What the server said, in the words of the screen; nothing when it is not a known reason.
    function apiReason(diagnostic) {
      // The server names the field when a value does not match its Schema v2 type.
      const typed = typeof diagnostic === 'string' && /^Invalid value for ([A-Za-z]\w*) \(.+\)$/.exec(diagnostic);
      if (typed) return t('error.invalidValue', { field: typed[1] });
      return typeof diagnostic === 'string' && Object.hasOwn(apiMessages, diagnostic) ? apiMessages[diagnostic] : '';
    }
    function apiError(status, diagnostic) {
      if (diagnostic) console.warn('FlowDesk API', status, diagnostic);
      const statusKey = `error.http.${status}`;
      const reason = apiReason(diagnostic) || t(Object.hasOwn(messages, statusKey) ? statusKey : 'error.unexpected');
      const error = uiError('error.http', { status, reason }, status);
      // The reason alone, for a screen that says it without the status (the login screen).
      error.reason = reason;
      return error;
    }

    document.documentElement.lang = catalog.language;
    for (const [binding, attribute] of textBindings) {
      for (const node of document.querySelectorAll(`[${binding}]`)) {
        const value = t(node.getAttribute(binding));
        if (attribute) node.setAttribute(attribute, value);
        else node.textContent = value;
      }
    }
    return { t, uiError, describeError, apiError, apiReason, locale: catalog.locale };
  }

  return { load };
})();
