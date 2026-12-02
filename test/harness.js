'use strict';
/**
 * Runs src/*.js the way Apps Script does (one shared global scope) inside a
 * node:vm context whose SpreadsheetApp / UrlFetchApp / PropertiesService /
 * Utilities / CardService / GmailApp are in-memory fakes.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class FakeRange {
  constructor(sheet, row, col, rows, cols) {
    Object.assign(this, { sheet, row, col, rows, cols });
  }
  setValues(values) {
    if (values.length !== this.rows || values.some((r) => r.length !== this.cols)) {
      throw new Error('setValues: dimensions do not match the range');
    }
    values.forEach((r, i) =>
      r.forEach((v, j) => {
        const rr = this.row - 1 + i;
        while (this.sheet.cells.length <= rr) this.sheet.cells.push([]);
        // Sheets turns numeric-looking text into numbers, except in '@' (text) columns.
        const textCol = this.sheet.textCols.has(this.col + j);
        this.sheet.cells[rr][this.col - 1 + j] = !textCol && typeof v === 'string' && v !== '' && !isNaN(Number(v)) ? Number(v) : v;
      }),
    );
    return this;
  }
  setNumberFormat(f) {
    if (f === '@') for (let c = this.col; c < this.col + this.cols; c += 1) this.sheet.textCols.add(c);
    return this;
  }
  setFontWeight() {
    return this;
  }
  setBackground() {
    return this;
  }
  setNote() {
    return this;
  }
  getValues() {
    const width = Math.max(0, ...this.sheet.cells.map((r) => r.length));
    return this.sheet.cells.map((r) => Array.from({ length: width }, (_, i) => (r[i] === undefined ? '' : r[i])));
  }
}

class FakeSheet {
  constructor(name) {
    this.name = name;
    this.cells = [];
    this.textCols = new Set();
    this.hidden = false;
  }
  getRange(row, col, rows = 1, cols = 1) {
    return new FakeRange(this, row, col, rows, cols);
  }
  getDataRange() {
    return new FakeRange(this, 1, 1, this.cells.length, 0);
  }
  clearContents() {
    this.cells = [];
    return this;
  }
  setFrozenRows() {}
  hideSheet() {
    this.hidden = true;
  }
}

/**
 * CardService fake: every `newX()` returns a node that records each builder
 * call and returns itself, so a card is a tree of { kind, calls } that tests
 * can search for text and actions. Enums (CardService.TextButtonStyle.FILLED…)
 * resolve to their own names.
 */
function makeCardService() {
  const node = (kind) => {
    const target = { kind, calls: [] };
    const proxy = new Proxy(target, {
      get(t, prop) {
        if (prop in t || typeof prop === 'symbol') return t[prop];
        return (...args) => {
          t.calls.push([prop, args]);
          return proxy;
        };
      },
    });
    return proxy;
  };
  const enumOf = (name) => new Proxy({}, { get: (t, k) => name + '.' + String(k) });
  return new Proxy(
    {},
    {
      get(t, prop) {
        if (typeof prop === 'string' && prop.startsWith('new')) return () => node(prop.slice(3));
        return enumOf(prop);
      },
    },
  );
}

/** Every string anywhere in a card tree (titles, texts, labels, parameters). */
function cardText(n, out = []) {
  if (n === null || n === undefined) return out;
  if (typeof n === 'string') out.push(n);
  else if (Array.isArray(n)) n.forEach((x) => cardText(x, out));
  else if (typeof n === 'object' && n.calls) n.calls.forEach(([, args]) => cardText(args, out));
  else if (typeof n === 'object') Object.values(n).forEach((x) => cardText(x, out));
  return out.filter(Boolean);
}

/** Every Action in a card tree: [{ fn, params }]. */
function cardActions(n, out = []) {
  if (!n || typeof n !== 'object') return out;
  if (Array.isArray(n)) {
    n.forEach((x) => cardActions(x, out));
    return out;
  }
  if (n.calls) {
    if (n.kind === 'Action') {
      const fn = n.calls.find((c) => c[0] === 'setFunctionName');
      const params = n.calls.find((c) => c[0] === 'setParameters');
      out.push({ fn: fn && fn[1][0], params: (params && params[1][0]) || {} });
    }
    n.calls.forEach(([, args]) => cardActions(args, out));
  }
  return out;
}

/** A Workspace add-on event object with form inputs and parameters. */
function addonEvent({ params = {}, inputs = {}, gmail, drive, timeZone } = {}) {
  const formInputs = {};
  for (const [k, v] of Object.entries(inputs)) formInputs[k] = { stringInputs: { value: [String(v)] } };
  return { commonEventObject: { parameters: params, formInputs, timeZone }, gmail, drive };
}

function makeEnv({ routes = [], token, scriptProps = {}, message, globals = {} } = {}) {
  const sheets = new Map();
  const props = new Map();
  if (token) props.set('CROSSLY_PAT', token);
  const sprops = new Map(Object.entries(scriptProps));
  const calls = [];
  const sleeps = [];
  const alerts = [];
  const toasts = [];
  const prompts = [];
  const menu = [];

  const spreadsheet = {
    getSheetByName: (n) => sheets.get(n) || null,
    insertSheet: (n) => {
      const s = new FakeSheet(n);
      sheets.set(n, s);
      return s;
    },
    toast: (m) => toasts.push(m),
  };
  const ui = {
    ButtonSet: { OK: 'OK', OK_CANCEL: 'OK_CANCEL' },
    Button: { OK: 'OK', CANCEL: 'CANCEL' },
    alert: (...a) => alerts.push(a.length === 1 ? a[0] : a[1]),
    prompt: () => prompts.shift() || { getSelectedButton: () => 'CANCEL', getResponseText: () => '' },
    createAddonMenu: () => {
      const m = {
        addItem: (label, fn) => {
          menu.push([label, fn]);
          return m;
        },
        addSeparator: () => m,
        addToUi: () => undefined,
      };
      return m;
    },
  };

  /** routes: [{ method, match: RegExp|string, respond: (url, params, n) => ({ status, body, headers }) }] */
  const UrlFetchApp = {
    fetch(url, params) {
      calls.push({ url, method: params.method, headers: params.headers, body: typeof params.payload === 'string' ? JSON.parse(params.payload) : params.payload });
      const route = routes.find((r) => r.method === params.method && (typeof r.match === 'string' ? url === r.match : r.match.test(url)));
      if (!route) throw new Error('unrouted ' + params.method + ' ' + url);
      route.n = (route.n || 0) + 1;
      const out = route.respond(url, params, route.n);
      const text = out.body === undefined ? '' : typeof out.body === 'string' ? out.body : JSON.stringify(out.body);
      return {
        getResponseCode: () => out.status || 200,
        getAllHeaders: () => out.headers || {},
        getContentText: () => text,
      };
    },
  };

  const store = (map) => ({
    getProperty: (k) => (map.has(k) ? map.get(k) : null),
    setProperty: (k, v) => map.set(k, v),
    deleteProperty: (k) => map.delete(k),
  });
  const gmailCalls = [];
  const GmailApp = {
    setCurrentMessageAccessToken: (t) => gmailCalls.push(['token', t]),
    getMessageById: (id) => {
      gmailCalls.push(['get', id]);
      const m = message || { from: '', subject: '', body: '' };
      return { getFrom: () => m.from, getSubject: () => m.subject, getPlainBody: () => m.body };
    },
  };

  const context = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => spreadsheet, getUi: () => ui },
    UrlFetchApp,
    PropertiesService: { getUserProperties: () => store(props), getScriptProperties: () => store(sprops) },
    Utilities: {
      sleep: (ms) => sleeps.push(ms),
      formatDate: (d, tz, fmt) => new Date(d).toISOString(),
      base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
    },
    CardService: makeCardService(),
    GmailApp,
    console,
    ...globals,
  });
  for (const f of ['core.js', 'detect.js', 'main.js', 'auth.js', 'cards.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'), context, { filename: f });
  }
  return { context, sheets, props, sprops, calls, sleeps, alerts, toasts, prompts, menu, gmailCalls };
}

/** Cross-realm safe copy for deepStrictEqual. */
const plain = (v) => JSON.parse(JSON.stringify(v));

module.exports = { makeEnv, plain, cardText, cardActions, addonEvent };
