'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const crypto = require('crypto');

const ROOT_DIR = path.join(__dirname, '..');

function readSource(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

function plain(val) {
  return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
}

/* ==================== 轻量级 DOM / 浏览器沙箱 ==================== */

function splitTopLevel(str, sepRe) {
  const out = [];
  let cur = '';
  let bracket = 0;
  let paren = 0;
  let quote = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < str.length) {
        cur += str[++i];
      } else if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    if (bracket === 0 && paren === 0 && sepRe.test(ch)) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function tokenizeSelectorParts(sel) {
  const parts = [];
  let cur = '';
  let bracket = 0;
  let paren = 0;
  let quote = '';
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < sel.length) cur += sel[++i];
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    if (bracket === 0 && paren === 0) {
      if (ch === '>') {
        if (cur.trim()) parts.push(cur.trim());
        parts.push('>');
        cur = '';
        continue;
      }
      if (/\s/.test(ch)) {
        if (cur.trim()) parts.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function matchesCompound(el, compound) {
  if (!el || el.nodeType !== 1) return false;
  let rest = String(compound || '').trim();
  if (!rest) return false;

  // 提取 :not(...)
  const notList = [];
  rest = rest.replace(/:not\(([^()]+)\)/g, function (_m, inner) {
    notList.push(inner.trim());
    return '';
  });
  for (let i = 0; i < notList.length; i++) {
    if (matchesSelector(el, notList[i])) return false;
  }

  // 提取伪类（仅常见只读结构伪类容错）
  rest = rest.replace(/:(?:focus-visible|hover|active|checked|disabled|enabled)/g, function (ps) {
    if (ps === ':disabled' && !el.disabled) return '__FAIL__';
    if (ps === ':checked' && !el.checked) return '__FAIL__';
    return '';
  });
  if (rest.indexOf('__FAIL__') >= 0) return false;

  // 提取属性选择器 [...]
  const attrs = [];
  rest = rest.replace(/\[([^\]]+)\]/g, function (_m, inner) {
    attrs.push(inner.trim());
    return '';
  });

  // 标签名
  const tagMatch = rest.match(/^(\*|[a-zA-Z][a-zA-Z0-9_-]*)/);
  if (tagMatch) {
    const t = tagMatch[1];
    rest = rest.slice(t.length);
    if (t !== '*' && String(el.tagName || '').toUpperCase() !== t.toUpperCase()) return false;
  }

  // #id 与 .class
  const idRe = /#([a-zA-Z0-9_-]+)/g;
  let m;
  while ((m = idRe.exec(rest)) !== null) {
    if (String(el.id || '') !== m[1]) return false;
  }
  const clsRe = /\.([a-zA-Z0-9_-]+)/g;
  while ((m = clsRe.exec(rest)) !== null) {
    const cls = String(el.className || '').split(/\s+/).filter(Boolean);
    if (cls.indexOf(m[1]) < 0) return false;
  }

  for (let i = 0; i < attrs.length; i++) {
    const expr = attrs[i];
    const am = expr.match(/^([a-zA-Z0-9_:-]+)\s*(?:([*^$|~]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?$/);
    if (!am) continue;
    const attrName = am[1];
    const op = am[2] || '';
    const expected = am[3] !== undefined ? am[3] : (am[4] !== undefined ? am[4] : (am[5] || ''));
    let actual = null;
    if (attrName === 'class') actual = el.className || '';
    else if (attrName === 'id') actual = el.id || '';
    else if (el.hasAttribute(attrName)) actual = el.getAttribute(attrName);
    else if (attrName === 'disabled' && el.disabled) actual = '';
    else if (attrName === 'type' && el.type) actual = el.type;
    else if (attrName === 'value' && el.value !== undefined) actual = String(el.value);

    if (!op) {
      if (actual === null || actual === undefined) return false;
    } else {
      if (actual === null || actual === undefined) return false;
      const a = String(actual);
      if (op === '=' && a !== expected) return false;
      if (op === '*=' && a.indexOf(expected) < 0) return false;
      if (op === '^=' && a.indexOf(expected) !== 0) return false;
      if (op === '$=' && a.slice(Math.max(0, a.length - expected.length)) !== expected) return false;
    }
  }
  return true;
}

function matchesSelector(el, selector) {
  if (!el || el.nodeType !== 1 || !selector) return false;
  const groups = splitTopLevel(String(selector), /,/);
  for (let g = 0; g < groups.length; g++) {
    const tokens = tokenizeSelectorParts(groups[g]);
    if (!tokens.length) continue;
    let ti = tokens.length - 1;
    if (!matchesCompound(el, tokens[ti])) continue;
    ti--;
    let cur = el;
    let ok = true;
    while (ti >= 0) {
      if (tokens[ti] === '>') {
        ti--;
        if (ti < 0) { ok = false; break; }
        cur = cur.parentElement;
        if (!cur || !matchesCompound(cur, tokens[ti])) { ok = false; break; }
        ti--;
      } else {
        let p = cur.parentElement;
        let found = false;
        while (p) {
          if (matchesCompound(p, tokens[ti])) {
            found = true;
            cur = p;
            break;
          }
          p = p.parentElement;
        }
        if (!found) { ok = false; break; }
        ti--;
      }
    }
    if (ok) return true;
  }
  return false;
}

function createStyleObj() {
  const props = Object.create(null);
  return new Proxy({
    setProperty: function (k, v) { props[k] = String(v == null ? '' : v); },
    getPropertyValue: function (k) { return props[k] || ''; },
    removeProperty: function (k) { delete props[k]; }
  }, {
    get: function (target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'cssText') {
        return Object.keys(props).map(function (k) { return k + ':' + props[k]; }).join(';');
      }
      return props[prop] || '';
    },
    set: function (target, prop, val) {
      if (prop === 'cssText') {
        Object.keys(props).forEach(function (k) { delete props[k]; });
        String(val || '').split(';').forEach(function (pair) {
          const idx = pair.indexOf(':');
          if (idx > 0) {
            const k = pair.slice(0, idx).trim();
            const v = pair.slice(idx + 1).trim();
            props[k] = v;
            const camel = k.replace(/-([a-z])/g, function (_m, c) { return c.toUpperCase(); });
            props[camel] = v;
          }
        });
        return true;
      }
      props[prop] = val == null ? '' : String(val);
      return true;
    }
  });
}

function createMockDom(opts) {
  const o = opts || {};
  const listenersByTarget = new WeakMap();

  class MockNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.parentNode = null;
      this.childNodes = [];
    }
    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
  }

  class MockTextNode extends MockNode {
    constructor(text) {
      super(3);
      this.nodeValue = String(text == null ? '' : text);
    }
    get textContent() { return this.nodeValue; }
    set textContent(v) { this.nodeValue = String(v == null ? '' : v); }
    cloneNode() { return new MockTextNode(this.nodeValue); }
  }

  class MockElement extends MockNode {
    constructor(tagName, docRef) {
      super(1);
      this.tagName = String(tagName || 'DIV').toUpperCase();
      this.ownerDocument = docRef;
      this._attrs = Object.create(null);
      this.style = createStyleObj();
      this.dataset = Object.create(null);
      this.disabled = false;
      this.readOnly = false;
      this.hidden = false;
      this.checked = false;
      this.selected = false;
      this.value = '';
      this.type = '';
      this.name = '';
      this.title = '';
      this.open = false;
      this.returnValue = '';
      this._rect = { left: 100, top: 100, width: 120, height: 40, right: 220, bottom: 140 };
      this._shadow = null;
      this.classList = {
        add: (...names) => {
          const cur = String(this.className || '').split(/\s+/).filter(Boolean);
          names.forEach((n) => { if (n && cur.indexOf(n) < 0) cur.push(n); });
          this.className = cur.join(' ');
        },
        remove: (...names) => {
          const cur = String(this.className || '').split(/\s+/).filter(Boolean);
          this.className = cur.filter((n) => names.indexOf(n) < 0).join(' ');
        },
        toggle: (n, force) => {
          const has = this.classList.contains(n);
          const next = force !== undefined ? !!force : !has;
          if (next && !has) this.classList.add(n);
          if (!next && has) this.classList.remove(n);
          return next;
        },
        contains: (n) => String(this.className || '').split(/\s+/).filter(Boolean).indexOf(n) >= 0
      };
    }
    get id() { return this._attrs.id || ''; }
    set id(v) { this._attrs.id = String(v == null ? '' : v); }
    get className() { return this._attrs.class || ''; }
    set className(v) { this._attrs.class = String(v == null ? '' : v); }
    get src() { return this._attrs.src || ''; }
    set src(v) { this._attrs.src = String(v == null ? '' : v); }
    get alt() { return this._attrs.alt || ''; }
    set alt(v) { this._attrs.alt = String(v == null ? '' : v); }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
    get firstChild() { return this.childNodes[0] || null; }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] || null) : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx > 0 ? this.parentNode.childNodes[idx - 1] : null;
    }
    get textContent() {
      return this.childNodes.map((n) => n.textContent || '').join('');
    }
    set textContent(v) {
      this.childNodes = [];
      const s = String(v == null ? '' : v);
      if (s) this.appendChild(new MockTextNode(s));
    }
    get innerText() { return this.textContent; }
    set innerText(v) { this.textContent = v; }
    get innerHTML() { return this.textContent; }
    set innerHTML(v) {
      this.childNodes = [];
      const s = String(v == null ? '' : v);
      if (s && s.indexOf('<') < 0) this.appendChild(new MockTextNode(s));
    }
    get options() {
      return this.tagName === 'SELECT' ? this.querySelectorAll('option') : [];
    }
    setAttribute(k, v) {
      const key = String(k);
      const val = String(v == null ? '' : v);
      this._attrs[key] = val;
      if (key === 'disabled') this.disabled = true;
      if (key === 'hidden') this.hidden = true;
      if (key === 'type') this.type = val;
      if (key === 'name') this.name = val;
      if (key === 'title') this.title = val;
      if (key.indexOf('data-') === 0) {
        const camel = key.slice(5).replace(/-([a-z])/g, function (_m, c) { return c.toUpperCase(); });
        this.dataset[camel] = val;
      }
    }
    getAttribute(k) {
      const key = String(k);
      if (Object.prototype.hasOwnProperty.call(this._attrs, key)) return this._attrs[key];
      if (key === 'title' && this.title) return this.title;
      return null;
    }
    hasAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this._attrs, String(k));
    }
    removeAttribute(k) {
      const key = String(k);
      delete this._attrs[key];
      if (key === 'disabled') this.disabled = false;
      if (key === 'hidden') this.hidden = false;
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
      const idx = this.childNodes.indexOf(refNode);
      if (idx < 0) return this.appendChild(newNode);
      newNode.parentNode = this;
      this.childNodes.splice(idx, 0, newNode);
      return newNode;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    replaceChild(newChild, oldChild) {
      const idx = this.childNodes.indexOf(oldChild);
      if (idx < 0) return oldChild;
      if (newChild.parentNode) newChild.parentNode.removeChild(newChild);
      oldChild.parentNode = null;
      newChild.parentNode = this;
      this.childNodes[idx] = newChild;
      return oldChild;
    }
    cloneNode(deep) {
      const c = new MockElement(this.tagName, this.ownerDocument);
      c._attrs = Object.assign(Object.create(null), this._attrs);
      c.dataset = Object.assign(Object.create(null), this.dataset);
      c.disabled = this.disabled;
      c.readOnly = this.readOnly;
      c.hidden = this.hidden;
      c.checked = this.checked;
      c.selected = this.selected;
      c.value = this.value;
      c.type = this.type;
      c.name = this.name;
      c.title = this.title;
      c._rect = Object.assign({}, this._rect);
      if (deep) {
        for (let i = 0; i < this.childNodes.length; i++) {
          c.appendChild(this.childNodes[i].cloneNode(true));
        }
      }
      return c;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    matches(sel) { return matchesSelector(this, sel); }
    closest(sel) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(sel) {
      const res = [];
      const walk = (node) => {
        for (let i = 0; i < node.childNodes.length; i++) {
          const ch = node.childNodes[i];
          if (ch.nodeType === 1) {
            if (matchesSelector(ch, sel)) res.push(ch);
            walk(ch);
          }
        }
      };
      walk(this);
      return res;
    }
    querySelector(sel) {
      const list = this.querySelectorAll(sel);
      return list[0] || null;
    }
    getBoundingClientRect() {
      const r = this._rect || { left: 100, top: 100, width: 120, height: 40 };
      const sw = parseFloat(this.style.width);
      const w = isFinite(sw) && sw > 0 ? sw : r.width;
      const sh = parseFloat(this.style.height);
      const h = isFinite(sh) && sh > 0 ? sh : r.height;
      return { left: r.left, top: r.top, width: w, height: h, right: r.left + w, bottom: r.top + h };
    }
    getClientRects() {
      if (this.hidden || this.style.display === 'none') return [];
      const r = this.getBoundingClientRect();
      return (r.width > 0 || r.height > 0) ? [r] : [];
    }
    attachShadow() {
      if (!this._shadow) {
        const sr = new MockElement('SHADOW-ROOT', this.ownerDocument);
        sr.host = this;
        sr.getElementById = (id) => sr.querySelector('#' + id);
        this._shadow = sr;
      }
      return this._shadow;
    }
    addEventListener(type, fn) {
      let map = listenersByTarget.get(this);
      if (!map) { map = Object.create(null); listenersByTarget.set(this, map); }
      if (!map[type]) map[type] = [];
      if (map[type].indexOf(fn) < 0) map[type].push(fn);
    }
    removeEventListener(type, fn) {
      const map = listenersByTarget.get(this);
      if (!map || !map[type]) return;
      map[type] = map[type].filter((f) => f !== fn);
    }
    dispatchEvent(ev) {
      const evt = ev && typeof ev === 'object' ? ev : { type: String(ev || '') };
      let propagationStopped = false;
      if (!evt.target) evt.target = this;
      if (typeof evt.preventDefault !== 'function') evt.preventDefault = () => {};
      if (typeof evt.stopPropagation !== 'function') {
        evt.stopPropagation = () => { propagationStopped = true; };
      } else {
        const origStop = evt.stopPropagation;
        evt.stopPropagation = function () { propagationStopped = true; return origStop.apply(this, arguments); };
      }
      let cur = this;
      while (cur) {
        evt.currentTarget = cur;
        const map = listenersByTarget.get(cur);
        const list = map && map[evt.type] ? map[evt.type].slice() : [];
        for (let i = 0; i < list.length; i++) list[i].call(cur, evt);
        if (propagationStopped) break;
        cur = cur.parentNode;
      }
      return true;
    }
    click() {
      this.dispatchEvent({ type: 'click', target: this });
    }
    focus() {}
    scrollIntoView() {}
    setPointerCapture() {}
    releasePointerCapture() {}
    hasPointerCapture() { return false; }
    showModal() { this.open = true; }
    close(val) {
      this.open = false;
      this.returnValue = val || '';
      this.dispatchEvent({ type: 'close', target: this });
    }
    getContext() {
      return {
        setTransform() {},
        clearRect() {},
        drawImage() {},
        imageSmoothingEnabled: true,
        imageSmoothingQuality: 'high'
      };
    }
  }

  const doc = {
    nodeType: 9,
    readyState: 'complete',
    visibilityState: 'visible',
    title: o.title || 'Unipus',
    documentElement: null,
    head: null,
    body: null,
    createElement(tag) { return new MockElement(tag, doc); },
    createTextNode(txt) { return new MockTextNode(txt); },
    getElementById(id) {
      const found = doc.querySelector('#' + id);
      return found || null;
    },
    elementFromPoint() { return null; },
    querySelector(sel) {
      return doc.documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.documentElement.querySelectorAll(sel);
    },
    addEventListener(type, fn) { doc.documentElement.addEventListener(type, fn); },
    removeEventListener(type, fn) { doc.documentElement.removeEventListener(type, fn); },
    dispatchEvent(ev) { return doc.documentElement.dispatchEvent(ev); }
  };
  doc.documentElement = new MockElement('HTML', doc);
  doc.head = new MockElement('HEAD', doc);
  doc.body = new MockElement('BODY', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  function h(tag, attrs, children) {
    const el = doc.createElement(tag);
    if (attrs && typeof attrs === 'object') {
      Object.keys(attrs).forEach((k) => {
        if (k === 'className' || k === 'class') el.className = attrs[k];
        else if (k === 'text') el.textContent = attrs[k];
        else if (k === 'rect') el._rect = Object.assign({}, el._rect, attrs[k]);
        else if (k === 'style' && typeof attrs[k] === 'object') Object.assign(el.style, attrs[k]);
        else if (k === 'value') el.value = attrs[k];
        else if (k === 'checked') el.checked = !!attrs[k];
        else if (k === 'disabled') el.disabled = !!attrs[k];
        else if (k === 'hidden') el.hidden = !!attrs[k];
        else el.setAttribute(k, attrs[k]);
      });
    }
    if (Array.isArray(children)) {
      children.forEach((ch) => {
        if (typeof ch === 'string') el.appendChild(doc.createTextNode(ch));
        else if (ch) el.appendChild(ch);
      });
    } else if (typeof children === 'string') {
      el.appendChild(doc.createTextNode(children));
    }
    return el;
  }

  function createStorage() {
    const map = new Map();
    return {
      getItem(k) { return map.has(String(k)) ? map.get(String(k)) : null; },
      setItem(k, v) { map.set(String(k), String(v)); },
      removeItem(k) { map.delete(String(k)); },
      clear() { map.clear(); },
      get length() { return map.size; },
      key(i) { return Array.from(map.keys())[i] || null; }
    };
  }

  return { doc, h, MockElement, MockTextNode, createStorage };
}

function createFakeTimers(startNow) {
  let now = Number(startNow) || 1700000000000;
  let nextId = 1;
  const tasks = new Map();
  const DateProxy = class extends Date {
    constructor(...args) {
      if (args.length === 0) super(now);
      else super(...args);
    }
    static now() { return now; }
  };
  function setTimeoutFn(fn, ms) {
    const id = nextId++;
    tasks.set(id, { fn, runAt: now + Math.max(0, Number(ms) || 0), interval: null });
    return id;
  }
  function clearTimeoutFn(id) { tasks.delete(id); }
  function setIntervalFn(fn, ms) {
    const id = nextId++;
    const period = Math.max(1, Number(ms) || 1);
    tasks.set(id, { fn, runAt: now + period, interval: period });
    return id;
  }
  function clearIntervalFn(id) { tasks.delete(id); }
  function advance(ms) {
    const target = now + Math.max(0, Number(ms) || 0);
    for (let guard = 0; guard < 10000; guard++) {
      let earliestId = null;
      let earliestAt = Infinity;
      tasks.forEach((t, id) => {
        if (t.runAt <= target && t.runAt < earliestAt) {
          earliestAt = t.runAt;
          earliestId = id;
        }
      });
      if (earliestId === null) break;
      const task = tasks.get(earliestId);
      now = task.runAt;
      if (task.interval !== null) {
        task.runAt = now + task.interval;
      } else {
        tasks.delete(earliestId);
      }
      task.fn();
    }
    now = target;
  }
  return { DateProxy, setTimeoutFn, clearTimeoutFn, setIntervalFn, clearIntervalFn, advance, getNow: () => now };
}

function createMemoryCaches(opts) {
  const o = opts || {};
  const buckets = new Map();
  return {
    async delete(name) { return buckets.delete(name); },
    async open(name) {
      if (!buckets.has(name)) buckets.set(name, new Map());
      const store = buckets.get(name);
      return {
        async match(url) {
          if (typeof o.onMatch === 'function') await o.onMatch(name, url);
          return store.has(url) ? store.get(url) : undefined;
        },
        async put(url, resp) {
          if (o.failPut) throw new Error('mock-put-failed');
          store.set(url, resp);
        },
        async delete(url) {
          if (o.failDelete) return false;
          return store.delete(url);
        }
      };
    }
  };
}

function createMemoryConfigStorage(opts = {}) {
  const records = structuredClone(opts.records || {});
  let accessLevel = '';
  return {
    async setAccessLevel({ accessLevel: level }) {
      if (opts.onAccess) await opts.onAccess(level);
      accessLevel = level;
    },
    async get(keys) {
      assert.strictEqual(accessLevel, 'TRUSTED_CONTEXTS', '读取配置前须限制内容脚本访问');
      const snapshot = {};
      for (const key of [].concat(keys)) {
        if (Object.hasOwn(records, key)) snapshot[key] = structuredClone(records[key]);
      }
      if (opts.onGet) await opts.onGet(keys, snapshot);
      return snapshot;
    },
    async set(patch) {
      assert.strictEqual(accessLevel, 'TRUSTED_CONTEXTS', '写入密钥前须限制内容脚本访问');
      if (opts.onSet) await opts.onSet(patch);
      Object.assign(records, structuredClone(patch));
    },
    async remove(keys) {
      assert.strictEqual(accessLevel, 'TRUSTED_CONTEXTS');
      for (const key of [].concat(keys)) delete records[key];
    }
  };
}

class MockResponse {
  constructor(body, init) {
    this._body = typeof body === 'string' ? body : JSON.stringify(body);
    this.status = (init && init.status) || 200;
    this.ok = this.status >= 200 && this.status < 300;
    if (init && init.url !== undefined) this.url = init.url;
  }
  async json() { return JSON.parse(this._body); }
  async text() { return this._body; }
  async arrayBuffer() {
    const buf = Buffer.from(this._body, 'utf8');
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
}

function mockMediaStream(chunks, hooks = {}) {
  let index = 0;
  return {
    getReader() {
      return {
        async read() {
          if (hooks.onRead) hooks.onRead();
          return index < chunks.length ? { done: false, value: chunks[index++] } : { done: true };
        },
        async cancel() { if (hooks.onCancel) hooks.onCancel(); },
        releaseLock() {},
      };
    },
  };
}

function mockFinalSubmitReceipt(clickTime, details) {
  return Object.assign({
    requestId: 'mock-final-submit', startedAt: clickTime + 1, t: clickTime + 2,
    receiptKind: 'submit', isSubmitLike: true, method: 'POST', ok: true, statusCode: 200
  }, details);
}

function mockSaveReceipt(fillTime, details) {
  return Object.assign({ requestId: details.path, startedAt: fillTime + 1, t: fillTime + 2,
    receiptKind: 'save', method: 'POST', ok: true, statusCode: 200 }, details);
}

/* ==================== 沙箱加载器 ==================== */

function loadBackgroundSandbox(opts) {
  const o = opts || {};
  const src = readSource('background.js');
  const listeners = {
    onMessage: null,
    onInstalled: null,
    onBeforeRequest: null,
    onCompleted: null,
    onErrorOccurred: null,
    onTabRemoved: null,
    onTabUpdated: null
  };
  const debuggerCalls = [];
  const debuggerLifecycleCalls = [];
  const grantedOrigins = new Set(o.grantedOrigins || ['https://api.openai.com/*']);

  const chromeMock = {
    runtime: {
      id: 'ext-test-id',
      lastError: null,
      getManifest: () => ({ version: '3.6.0' }),
      getURL: (p) => 'chrome-extension://ext-test-id/' + String(p || ''),
      onMessage: { addListener: (fn) => { listeners.onMessage = fn; } },
      onInstalled: { addListener: (fn) => { listeners.onInstalled = fn; } }
    },
    action: { onClicked: { addListener: () => {} } },
    tabs: {
      query: (_q, cb) => { if (cb) cb([]); return Promise.resolve([]); },
      sendMessage: () => Promise.resolve(),
      onRemoved: { addListener: (fn) => { listeners.onTabRemoved = fn; } },
      onUpdated: { addListener: (fn) => { listeners.onTabUpdated = fn; } }
    },
    webRequest: {
      onBeforeRequest: { addListener: (fn) => { listeners.onBeforeRequest = fn; } },
      onCompleted: { addListener: (fn) => { listeners.onCompleted = fn; } },
      onErrorOccurred: { addListener: (fn) => { listeners.onErrorOccurred = fn; } }
    },
    debugger: {
      attach: (target, ver, cb) => {
        debuggerLifecycleCalls.push({ target, method: 'attach', params: ver });
        if (typeof o.onDebuggerAttach === 'function') return o.onDebuggerAttach(target, ver, cb);
        if (cb) cb();
      },
      detach: (target, cb) => {
        debuggerLifecycleCalls.push({ target, method: 'detach', params: null });
        if (typeof o.onDebuggerDetach === 'function') return o.onDebuggerDetach(target, cb);
        if (cb) cb();
      },
      sendCommand: (target, method, params, cb) => {
        debuggerCalls.push({ target, method, params });
        const res = o.onDebugger ? o.onDebugger(method, params) : { data: 'QUJD' };
        if (cb) cb(res);
      },
      onDetach: { addListener: () => {} }
    },
    permissions: {
      contains: (perm, cb) => {
        const list = (perm && perm.origins) || [];
        const ok = list.every((origin) => grantedOrigins.has(origin));
        if (cb) cb(ok);
        return Promise.resolve(ok);
      }
    },
    storage: {
      local: o.configStorage || createMemoryConfigStorage()
    }
  };

  const ctx = vm.createContext({
    console,
    Date: o.Date || Date,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    Uint8Array,
    crypto: crypto.webcrypto,
    Response: MockResponse,
    caches: o.caches || createMemoryCaches(),
    chrome: chromeMock,
    fetch: o.fetch || (async () => new MockResponse({ choices: [{ message: { content: '{}' } }] }))
  });
  vm.runInContext(src, ctx, { filename: 'background.js' });
  const exportsObj = vm.runInContext(`({
    extractBalancedJsonDetailed,
    parseAiStructuredOutput,
    inspectAnswerCompleteness,
    validateObjectiveChoiceEntry,
    countCoveredTargets,
    isTrueFalseOptionSet,
    scoreStructuredCandidate,
    isBetterRepairCandidate,
    mergeStructuredRepairByQuestion,
    buildVerifiedAnswers,
    isSingleImagePayloadError,
    isVisionUnsupportedError,
    visionUnsupportedCache,
    handleAiChat,
    saveAiConfig,
    loadAiConfig,
    snapshotAiConfig,
    buildPublicAiConfig,
    recordSubmitReceipt,
    submitReceiptsByTab,
    submitRequestStarts,
    capturePageScreenshot,
    getCompactAxTree,
    saveArchiveBucket,
    loadArchiveBucket,
    loadArchiveMeta,
    loadArchiveMetaWithStatus,
    buildAiMessages,
    archiveMem,
    archiveMetaMem,
    archiveOpSeq,
    extractUsageCacheStats,
    isExtensionSender,
    loadOnboardState,
    saveOnboardState,
    ensureAttach,
    detach,
    attachedTabs,
    debuggerSeqByTab,
    bumpDebuggerSeq,
    loadArchiveSnapshot,
    countSpeakingWords,
    inferSpeakingWordBudget,
    trimSpeakingAnswerToBudget,
    DEFAULT_AI_CONFIG: typeof DEFAULT_AI_CONFIG !== 'undefined' ? DEFAULT_AI_CONFIG : undefined,
    sanitizeAiConfig: typeof sanitizeAiConfig !== 'undefined' ? sanitizeAiConfig : undefined,
    normalizeSttEndpoint: typeof normalizeSttEndpoint !== 'undefined' ? normalizeSttEndpoint : undefined,
    buildSilentTestWavBytes: typeof buildSilentTestWavBytes !== 'undefined' ? buildSilentTestWavBytes : undefined,
    validateSttConfigForRequest: typeof validateSttConfigForRequest !== 'undefined' ? validateSttConfigForRequest : undefined,
    requestAudioTranscription: typeof requestAudioTranscription !== 'undefined' ? requestAudioTranscription : undefined,
    handleAiSttTest: typeof handleAiSttTest !== 'undefined' ? handleAiSttTest : undefined,
    handleTranscribeAudio: typeof handleTranscribeAudio !== 'undefined' ? handleTranscribeAudio : undefined,
    readAudioTransferStream,
    extractMultiChoiceLetters: typeof extractMultiChoiceLetters !== 'undefined' ? extractMultiChoiceLetters : undefined,
    getAiCfgVersion: () => aiCfgVersion,
    getAiReqCfgVersion: () => aiReqCfgVersion
  })`, ctx);
  return { ctx, exportsObj, listeners, debuggerCalls, debuggerLifecycleCalls, chromeMock };
}

function loadAiSettingsSandbox(opts) {
  const o = opts || {};
  const src = readSource('ai-settings.js');
  const { doc, h, createStorage } = createMockDom();
  const root = doc.body;
  const presetGrid = h('div', { id: 'preset-grid' }, [
    h('button', { class: 'preset-chip', 'data-preset': 'deepseek', type: 'button', text: 'DeepSeek' }),
    h('button', { class: 'preset-chip', 'data-preset': 'openai', type: 'button', text: 'OpenAI' })
  ]);
  const elements = {
    versionBadge: h('span', { id: 'version-badge' }),
    btnThemeToggle: h('button', { id: 'btn-theme-toggle', type: 'button' }),
    btnVoiceClone: h('button', { id: 'btn-voice-clone', type: 'button' }),
    presetGrid,
    inputBaseUrl: h('input', { id: 'input-base-url', type: 'text' }),
    inputApiKey: h('input', { id: 'input-api-key', type: 'password' }),
    btnToggleKey: h('button', { id: 'btn-toggle-key', type: 'button', text: '显示' }),
    inputModel: h('input', { id: 'input-model', type: 'text' }),
    inputTemperature: h('input', { id: 'input-temperature', type: 'text', value: '0.4' }),
    inputCustomPrompt: h('textarea', { id: 'input-custom-prompt' }),
    permBadge: h('span', { id: 'perm-badge' }),
    modelPill: h('span', { id: 'model-pill' }),
    modelDetectPanel: h('div', { id: 'model-detect-panel' }),
    modelDetectHint: h('div', { id: 'modelDetectHint' }),
    advancedDetails: h('details', { id: 'advanced-details' }),
    localNote: h('div', { id: 'local-note' }),
    keyHint: h('div', { id: 'key-hint' }),
    statusBox: h('div', { id: 'status-box', hidden: true }),
    aiForm: h('form', { id: 'ai-form' }),
    btnSave: h('button', { id: 'btn-save', type: 'button' }),
    btnTest: h('button', { id: 'btn-test', type: 'button' }),
    btnReloadConfig: h('button', { id: 'btn-reload-config', type: 'button', hidden: true }),
    btnClear: h('button', { id: 'btn-clear', type: 'button' }),
    clearConfirmModal: h('dialog', { id: 'clear-confirm-modal' }),
    ...(o.withSttElements ? {
      sttDetails: h('details', { id: 'stt-details' }),
      sttStatusHint: h('div', { id: 'stt-status-hint' }),
      inputSttEnabled: h('input', { id: 'input-stt-enabled', type: 'checkbox' }),
      sttPresetGrid: h('div', { id: 'stt-preset-grid' }, [
        h('button', { class: 'preset-chip', 'data-stt-preset': 'siliconflow', type: 'button', text: '硅基流动' }),
        h('button', { class: 'preset-chip', 'data-stt-preset': 'groq', type: 'button', text: 'Groq' }),
        h('button', { class: 'preset-chip', 'data-stt-preset': 'reuse_main', type: 'button', text: '复用主 AI' }),
        h('button', { class: 'preset-chip', 'data-stt-preset': 'openai_stt', type: 'button', text: 'OpenAI Whisper' }),
        h('button', { class: 'preset-chip', 'data-stt-preset': 'qwen_stt', type: 'button', text: 'Qwen ASR' }),
        h('button', { class: 'preset-chip', 'data-stt-preset': 'local_whisper', type: 'button', text: '本机 Whisper' }),
        h('button', { class: 'preset-chip', 'data-stt-preset': 'custom', type: 'button', text: '自定义' })
      ]),
      inputSttBaseUrl: h('input', { id: 'input-stt-base-url', type: 'text' }),
      inputSttModel: h('input', { id: 'input-stt-model', type: 'text' }),
      inputSttApiKey: h('input', { id: 'input-stt-api-key', type: 'password' }),
      btnToggleSttKey: h('button', { id: 'btn-toggle-stt-key', type: 'button', text: '显示' }),
      sttPermBadge: h('span', { id: 'stt-perm-badge' }),
      sttLocalNote: h('div', { id: 'stt-local-note' }),
      sttKeyHint: h('div', { id: 'stt-key-hint' }),
      sttModeNote: h('div', { id: 'stt-mode-note' }),
      btnTestStt: h('button', { id: 'btn-test-stt', type: 'button' })
    } : {})
  };
  Object.keys(elements).forEach((k) => root.appendChild(elements[k]));

  const sentMessages = [];
  const runtimeListeners = [];
  const runtimeHandler = o.onRuntimeMessage || (async (msg) => {
    if (msg.type === 'GET_AI_CONFIG') return { ok: false };
    if (msg.type === 'GET_THEME_PREF') return { ok: true, theme: 'light' };
    return { ok: true, reply: 'OK', latencyMs: 12 };
  });

  const grantedSet = Array.isArray(o.grantedOrigins) ? new Set(o.grantedOrigins) : null;
  const removedOrigins = new Set();
  const winListeners = Object.create(null);

  const chromeMock = {
    runtime: {
      lastError: null,
      getManifest: () => ({ version: '3.6.0' }),
      getURL: (path) => 'chrome-extension://ext-test-id/' + path,
      sendMessage: (msg, cb) => {
        sentMessages.push(msg);
        Promise.resolve(runtimeHandler(msg)).then((res) => { if (cb) cb(res); });
      },
      onMessage: { addListener: (fn) => { if (typeof fn === 'function') runtimeListeners.push(fn); } }
    },
    tabs: { create: async ({ url }) => { if (o.onOpenTab) o.onOpenTab(url); } },
    permissions: {
      contains: (p, cb) => {
        const list = (p && Array.isArray(p.origins)) ? p.origins : [];
        let ok = true;
        if (grantedSet) {
          ok = list.every((origin) => grantedSet.has(origin));
        } else if (removedOrigins.size && list.length) {
          ok = list.every((origin) => !removedOrigins.has(origin));
        }
        if (cb) cb(ok);
        return Promise.resolve(ok);
      },
      request: (p, cb) => {
        const origins = (p && Array.isArray(p.origins)) ? p.origins : [];
        if (typeof o.onPermissionRequest === 'function') {
          Promise.resolve(o.onPermissionRequest(p)).then((ok) => {
            if (ok) {
              origins.forEach((orig) => {
                removedOrigins.delete(orig);
                if (grantedSet) grantedSet.add(orig);
              });
            }
            if (cb) cb(!!ok);
          });
          return;
        }
        origins.forEach((orig) => {
          removedOrigins.delete(orig);
          if (grantedSet) grantedSet.add(orig);
        });
        if (cb) cb(true);
      },
      getAll: (cb) => {
        let origins = [];
        if (typeof o.permissionsGetAll === 'function') {
          const custom = o.permissionsGetAll();
          origins = Array.isArray(custom && custom.origins) ? custom.origins.filter((orig) => !removedOrigins.has(orig)) : [];
        } else if (grantedSet) {
          origins = Array.from(grantedSet);
        }
        const res = { origins };
        if (cb) cb(res);
        return Promise.resolve(res);
      },
      remove: (p, cb) => {
        const origins = (p && Array.isArray(p.origins)) ? p.origins.slice() : [];
        origins.forEach((orig) => {
          removedOrigins.add(orig);
          if (grantedSet) grantedSet.delete(orig);
        });
        const customRes = typeof o.onPermissionRemove === 'function' ? o.onPermissionRemove(p) : true;
        const ok = customRes !== false;
        if (cb) cb(ok);
        return Promise.resolve(ok);
      }
    }
  };

  const win = {
    location: { search: '' },
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    addEventListener: (type, fn) => {
      const t = String(type || '');
      if (!winListeners[t]) winListeners[t] = [];
      if (typeof fn === 'function' && winListeners[t].indexOf(fn) < 0) winListeners[t].push(fn);
    },
    removeEventListener: (type, fn) => {
      const t = String(type || '');
      if (!winListeners[t]) return;
      winListeners[t] = winListeners[t].filter((f) => f !== fn);
    },
    dispatchEvent: (ev) => {
      const evt = ev && typeof ev === 'object' ? ev : { type: String(ev || '') };
      const list = winListeners[String(evt.type || '')];
      if (Array.isArray(list)) list.slice().forEach((fn) => fn.call(win, evt));
      return true;
    },
    setTimeout,
    clearTimeout
  };
  const ctx = vm.createContext({
    console,
    window: win,
    document: doc,
    localStorage: createStorage(),
    chrome: chromeMock,
    URL,
    Event: typeof Event !== 'undefined' ? Event : class { constructor(t, p) { Object.assign(this, { type: t }, p); } },
    atob: typeof atob === 'function' ? atob : ((s) => Buffer.from(String(s || ''), 'base64').toString('binary')),
    btoa: typeof btoa === 'function' ? btoa : ((s) => Buffer.from(String(s || ''), 'binary').toString('base64')),
    crypto: crypto.webcrypto,
    AbortController,
    Blob: typeof Blob !== 'undefined' ? Blob : undefined,
    FormData: typeof FormData !== 'undefined' ? FormData : undefined,
    fetch: o.fetch || (async () => new MockResponse({}, { status: 404 })),
    Promise,
    Set,
    setTimeout,
    clearTimeout
  });
  vm.runInContext(src, ctx, { filename: 'ai-settings.js' });
  return {
    elements,
    sentMessages,
    doc,
    win,
    emitRuntimeMessage: (msg) => {
      runtimeListeners.forEach((fn) => fn(msg));
    }
  };
}

function loadOnboardingSandbox(opts) {
  const o = opts || {};
  const src = readSource('onboarding.js');
  const { doc, h, createStorage } = createMockDom();
  const root = doc.body;
  const elements = {
    headIcon: h('div', { id: 'head-icon' }),
    headTitle: h('h1', { id: 'head-title' }),
    headSub: h('p', { id: 'head-sub' }),
    btnThemeToggle: h('button', { id: 'btn-theme-toggle', type: 'button' }),
    versionBadge: h('span', { id: 'version-badge' }),
    iconShield: h('span', { id: 'icon-shield' }),
    iconBook: h('span', { id: 'icon-book' }),
    iconCheck: h('span', { id: 'icon-check' }),
    stepDisclaimer: h('section', { id: 'step-disclaimer', hidden: true }),
    stepGuide: h('section', { id: 'step-guide', hidden: true }),
    stepDone: h('section', { id: 'step-done', hidden: true }),
    btnAck: h('button', { id: 'btn-ack', type: 'button' }),
    btnBack: h('button', { id: 'btn-back', type: 'button' }),
    btnDone: h('button', { id: 'btn-done', type: 'button' }),
    btnClose: h('button', { id: 'btn-close', type: 'button' }),
    btnReviewGuide: h('button', { id: 'btn-review-guide', type: 'button' }),
    btnReviewDisclaimer: h('button', { id: 'btn-review-disclaimer', type: 'button' })
  };
  Object.keys(elements).forEach((k) => root.appendChild(elements[k]));

  const sentMessages = [];
  const runtimeHandler = o.onRuntimeMessage || (async (msg) => {
    if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: !!o.ack, guide: !!o.guide };
    if (msg.type === 'GET_THEME_PREF') return { ok: true, theme: 'light' };
    return { ok: true };
  });
  const chromeMock = {
    runtime: {
      lastError: null,
      getManifest: () => ({ version: '3.6.0' }),
      sendMessage: (msg, cb) => {
        sentMessages.push(msg);
        Promise.resolve(runtimeHandler(msg)).then((res) => { if (cb) cb(res); });
      },
      onMessage: { addListener: () => {} }
    }
  };
  const loc = { search: o.search || '' };
  const win = {
    location: loc,
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
    scrollTo: () => {},
    close: () => {},
    setTimeout,
    clearTimeout
  };
  const ctx = vm.createContext({
    console,
    window: win,
    document: doc,
    location: loc,
    localStorage: createStorage(),
    chrome: chromeMock,
    URL,
    URLSearchParams,
    Promise,
    Date,
    setTimeout,
    clearTimeout
  });
  vm.runInContext(src, ctx, { filename: 'onboarding.js' });
  return { elements, sentMessages, doc, win };
}

function loadContentSandbox(opts) {
  const o = opts || {};
  let src = readSource('content.js');
  const { doc, h, createStorage } = createMockDom();
  const localStore = o.localStore || createStorage();
  const sessionStore = o.sessionStore || createStorage();

  const runtimeCalls = [];
  const runtimeListeners = [];
  const runtimeHandler = o.onRuntimeMessage || (async (msg) => {
    if (msg.type === 'GET_AI_CONFIG') {
      return {
        ok: true,
        configured: true,
        hostGranted: true,
        model: 'gpt-4o-mini',
        originPattern: 'https://api.openai.com/*',
        exactOrigin: 'https://api.openai.com',
        serviceSig: 'svc:' + 'a'.repeat(64),
        configStamp: 'v1'
      };
    }
    if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
    if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: [] };
    if (msg.type === 'CDP_ATTACH') return { ok: true };
    if (msg.type === 'CDP_SCREENSHOT') return { ok: true, dataUrl: 'data:image/jpeg;base64,QUJD' };
    if (msg.type === 'CDP_AX_TREE') return { ok: true, nodes: [] };
    return { ok: true };
  });

  // 仅在测试内存中于 IIFE 尾部挂出内部方法，绝不修改磁盘源文件
  const exportBridge = `
    globalThis.__uhTest = {
      get normalizeExactCacheText() { return typeof normalizeExactCacheText !== 'undefined' ? normalizeExactCacheText : undefined; },
      get normalizeCacheText() { return typeof normalizeCacheText !== 'undefined' ? normalizeCacheText : undefined; },
      get cleanExtractText() { return typeof cleanExtractText !== 'undefined' ? cleanExtractText : undefined; },
      get isTrueFalseOptionSet() { return typeof isTrueFalseOptionSet !== 'undefined' ? isTrueFalseOptionSet : undefined; },
      get resolveChoiceOptionDisplayText() { return typeof resolveChoiceOptionDisplayText !== 'undefined' ? resolveChoiceOptionDisplayText : undefined; },
      get normalizeChoiceToken() { return typeof normalizeChoiceToken !== 'undefined' ? normalizeChoiceToken : undefined; },
      get matchDropdownOptionEl() { return typeof matchDropdownOptionEl !== 'undefined' ? matchDropdownOptionEl : undefined; },
      get detectAutoSavedState() { return typeof detectAutoSavedState !== 'undefined' ? detectAutoSavedState : undefined; },
      get collectMaterialReviewWarnings() { return typeof collectMaterialReviewWarnings !== 'undefined' ? collectMaterialReviewWarnings : undefined; },
      get buildAiContentHash() { return typeof buildAiContentHash !== 'undefined' ? buildAiContentHash : undefined; },
      get getCachedAiEntry() { return typeof getCachedAiEntry !== 'undefined' ? getCachedAiEntry : undefined; },
      get refreshAiConfigState() { return refreshAiConfigState; },
      get setCachedAiEntry() { return typeof setCachedAiEntry !== 'undefined' ? setCachedAiEntry : undefined; },
      get clearAiResultCache() { return typeof clearAiResultCache !== 'undefined' ? clearAiResultCache : undefined; },
      get extractPageForAi() { return typeof extractPageForAi !== 'undefined' ? extractPageForAi : undefined; },
      get extractObjectiveChoiceContext() { return typeof extractObjectiveChoiceContext !== 'undefined' ? extractObjectiveChoiceContext : undefined; },
      get extractGenericExerciseForAi() { return typeof extractGenericExerciseForAi !== 'undefined' ? extractGenericExerciseForAi : undefined; },
      get buildGenericVisualTextTree() { return typeof buildGenericVisualTextTree !== 'undefined' ? buildGenericVisualTextTree : undefined; },
      get captureSetOfMarkScreenshot() { return typeof captureSetOfMarkScreenshot !== 'undefined' ? captureSetOfMarkScreenshot : undefined; },
      get peekDropdownSelectOptions() { return typeof peekDropdownSelectOptions !== 'undefined' ? peekDropdownSelectOptions : undefined; },
      get readOpenDropdownOptionEls() { return typeof readOpenDropdownOptionEls !== 'undefined' ? readOpenDropdownOptionEls : undefined; },
      get detectPageProfile() { return typeof detectPageProfile !== 'undefined' ? detectPageProfile : undefined; },
      get renderAiResult() { return typeof renderAiResult !== 'undefined' ? renderAiResult : undefined; },
      get renderAiCardState() { return typeof renderAiCardState !== 'undefined' ? renderAiCardState : undefined; },
      get runAiAssist() { return typeof runAiAssist !== 'undefined' ? runAiAssist : undefined; },
      get runAiFlowFromMainBtn() { return typeof runAiFlowFromMainBtn !== 'undefined' ? runAiFlowFromMainBtn : undefined; },
      get submitAiPage() { return typeof submitAiPage !== 'undefined' ? submitAiPage : undefined; },
      get applySpeakingOpenToPage() { return typeof applySpeakingOpenToPage !== 'undefined' ? applySpeakingOpenToPage : undefined; },
      get readResult() { return typeof readResult !== 'undefined' ? readResult : undefined; },
      get readCurrentDomScore() { return readCurrentDomScore; },
      get hasReviewDomEvidence() { return typeof hasReviewDomEvidence !== 'undefined' ? hasReviewDomEvidence : undefined; },
      get isInReviewPage() { return isInReviewPage; },
      get doesReceiptMatchCurrentGroup() { return typeof doesReceiptMatchCurrentGroup !== 'undefined' ? doesReceiptMatchCurrentGroup : undefined; },
      get collectCourseSections() { return collectCourseSections; },
      get jumpToCourseLeaf() { return jumpToCourseLeaf; },
      get findSpeakingOpenNextBtn() { return typeof findSpeakingOpenNextBtn !== 'undefined' ? findSpeakingOpenNextBtn : undefined; },
      get getAiPendingReviewReasons() { return typeof getAiPendingReviewReasons !== 'undefined' ? getAiPendingReviewReasons : undefined; },
      get captureAutoSavedDraftSnapshot() { return typeof captureAutoSavedDraftSnapshot !== 'undefined' ? captureAutoSavedDraftSnapshot : undefined; },
      get captureDomResultSnapshot() { return typeof captureDomResultSnapshot !== 'undefined' ? captureDomResultSnapshot : undefined; },
      get readPageStepInfo() { return typeof readPageStepInfo !== 'undefined' ? readPageStepInfo : undefined; },
      get findBestQuizContainer() { return typeof findBestQuizContainer !== 'undefined' ? findBestQuizContainer : undefined; },
       get pickNextSequentialUnlockedLeaf() { return pickNextSequentialUnlockedLeaf; },
       get seekCourseVideoToEnd() { return seekCourseVideoToEnd; },
      get syncCourseScanIncremental() { return typeof syncCourseScanIncremental !== 'undefined' ? syncCourseScanIncremental : undefined; },
      get writeCourseScanCache() { return typeof writeCourseScanCache !== 'undefined' ? writeCourseScanCache : undefined; },
      get readCourseScanCache() { return typeof readCourseScanCache !== 'undefined' ? readCourseScanCache : undefined; },
      get renderCourseScanUI() { return typeof renderCourseScanUI !== 'undefined' ? renderCourseScanUI : undefined; },
      get uiScanList() { return typeof uiScanList !== 'undefined' ? uiScanList : undefined; },
      get uiScanSummary() { return typeof uiScanSummary !== 'undefined' ? uiScanSummary : undefined; },
      get pushChatArchiveToBg() { return typeof pushChatArchiveToBg !== 'undefined' ? pushChatArchiveToBg : undefined; },
      get pushLogArchiveToBg() { return typeof pushLogArchiveToBg !== 'undefined' ? pushLogArchiveToBg : undefined; },
      get boot() { return typeof boot !== 'undefined' ? boot : undefined; },
      get aiResultCache() { return typeof aiResultCache !== 'undefined' ? aiResultCache : undefined; },
      get aiConfigState() { return typeof aiConfigState !== 'undefined' ? aiConfigState : undefined; },
      get aiLastError() { return typeof aiLastError !== 'undefined' ? aiLastError : undefined; },
      get uiAiBody() { return typeof uiAiBody !== 'undefined' ? uiAiBody : undefined; },
      get uiAiCard() { return typeof uiAiCard !== 'undefined' ? uiAiCard : undefined; },
      get uiAiModeSeg() { return typeof uiAiModeSeg !== 'undefined' ? uiAiModeSeg : undefined; },
      get uiAiSmartPill() { return typeof uiAiSmartPill !== 'undefined' ? uiAiSmartPill : undefined; },
      get uiSeg() { return typeof uiSeg !== 'undefined' ? uiSeg : undefined; },
      get uiRowRecWarn() { return typeof uiRowRecWarn !== 'undefined' ? uiRowRecWarn : undefined; },
      get uiSettingsRecWarn() { return typeof uiSettingsRecWarn !== 'undefined' ? uiSettingsRecWarn : undefined; },
      get uiMode() { return typeof uiMode !== 'undefined' ? uiMode : undefined; },
      get uiContPill() { return typeof uiContPill !== 'undefined' ? uiContPill : undefined; },
      get uiAiBaseInfo() { return typeof uiAiBaseInfo !== 'undefined' ? uiAiBaseInfo : undefined; },
      get uiAiChatToast() { return typeof uiAiChatToast !== 'undefined' ? uiAiChatToast : undefined; },
      get uiRowVoice() { return typeof uiRowVoice !== 'undefined' ? uiRowVoice : undefined; },
      get uiRowTune() { return typeof uiRowTune !== 'undefined' ? uiRowTune : undefined; },
      get uiRowRetryMin() { return typeof uiRowRetryMin !== 'undefined' ? uiRowRetryMin : undefined; },
      get uiRetryMin() { return typeof uiRetryMin !== 'undefined' ? uiRetryMin : undefined; },
      get uiRetryMaxCount() { return typeof uiRetryMaxCount !== 'undefined' ? uiRetryMaxCount : undefined; },
      get uiRowTarget() { return typeof uiRowTarget !== 'undefined' ? uiRowTarget : undefined; },
      get uiInput() { return typeof uiInput !== 'undefined' ? uiInput : undefined; },
      get openSubpage() { return typeof openSubpage !== 'undefined' ? openSubpage : undefined; },
      get closeSubpage() { return typeof closeSubpage !== 'undefined' ? closeSubpage : undefined; },
      get toast() { return typeof toast !== 'undefined' ? toast : undefined; },
      get lockUI() { return typeof lockUI !== 'undefined' ? lockUI : undefined; },
      get sendAiChatWithAbort() { return typeof sendAiChatWithAbort !== 'undefined' ? sendAiChatWithAbort : undefined; },
      get parseBankedClozeAnswers() { return typeof parseBankedClozeAnswers !== 'undefined' ? parseBankedClozeAnswers : undefined; },
      get applyGenericExerciseActions() { return applyGenericExerciseActions; },
      get executeGenericActionBatch() { return typeof executeGenericActionBatch !== 'undefined' ? executeGenericActionBatch : undefined; },
      get uiAiPersonaBtn() { return typeof uiAiPersonaBtn !== 'undefined' ? uiAiPersonaBtn : undefined; },
      get uiSegBtns() { return typeof uiSegBtns !== 'undefined' ? uiSegBtns : undefined; },
      get uiMsg() { return typeof uiMsg !== 'undefined' ? uiMsg : undefined; },
      get uiNextSecBtn() { return uiNextSecBtn; },
      get uiBtn() { return typeof uiBtn !== 'undefined' ? uiBtn : undefined; },
      get runStageA() { return typeof runStageA !== 'undefined' ? runStageA : undefined; },
      get scoresFor() { return typeof scoresFor !== 'undefined' ? scoresFor : undefined; },
      get runDirectScoreSpeakingOpen() { return typeof runDirectScoreSpeakingOpen !== 'undefined' ? runDirectScoreSpeakingOpen : undefined; },
      get extractReviewFeedbackFromDom() { return typeof extractReviewFeedbackFromDom !== 'undefined' ? extractReviewFeedbackFromDom : undefined; },
      get uiHint() { return typeof uiHint !== 'undefined' ? uiHint : undefined; },
      get runOrigAudioMode() { return typeof runOrigAudioMode !== 'undefined' ? runOrigAudioMode : undefined; },
      get runSynthApi() { return typeof runSynthApi !== 'undefined' ? runSynthApi : undefined; },
      get cloneApprovalForClick() { return cloneApprovalForClick; },
      get pickRetryVoiceProfile() { return typeof pickRetryVoiceProfile !== 'undefined' ? pickRetryVoiceProfile : undefined; },
      get retestSingleQuestion() { return typeof retestSingleQuestion !== 'undefined' ? retestSingleQuestion : undefined; },
      get runAuditCheck() { return typeof runAuditCheck !== 'undefined' ? runAuditCheck : undefined; },
      get auditPlayback() { return typeof auditPlayback !== 'undefined' ? auditPlayback : undefined; },
      get hasOrigAudioBtn() { return typeof hasOrigAudioBtn !== 'undefined' ? hasOrigAudioBtn : undefined; },
      get probeReactMeta() { return typeof probeReactMeta !== 'undefined' ? probeReactMeta : undefined; },
      get injectSpeakingOpenAnswers() { return typeof injectSpeakingOpenAnswers !== 'undefined' ? injectSpeakingOpenAnswers : undefined; },
      get closeDialogs() { return typeof closeDialogs !== 'undefined' ? closeDialogs : undefined; },
      get injectAnswers() { return typeof injectAnswers !== 'undefined' ? injectAnswers : undefined; },
      get injectMultiPageSpeakingBatch() { return typeof injectMultiPageSpeakingBatch !== 'undefined' ? injectMultiPageSpeakingBatch : undefined; },
      get healReviewSpeakingReplayIfNeeded() { return typeof healReviewSpeakingReplayIfNeeded !== 'undefined' ? healReviewSpeakingReplayIfNeeded : undefined; },
      get tryRefreshProgressAndJumpNextSection() { return typeof tryRefreshProgressAndJumpNextSection !== 'undefined' ? tryRefreshProgressAndJumpNextSection : undefined; },
      get tryAdvanceViaBottomNextArrow() { return typeof tryAdvanceViaBottomNextArrow !== 'undefined' ? tryAdvanceViaBottomNextArrow : undefined; },
      get startContinuousRunSession() { return typeof startContinuousRunSession !== 'undefined' ? startContinuousRunSession : undefined; },
      get scheduleContinuousNextExercise() { return typeof scheduleContinuousNextExercise !== 'undefined' ? scheduleContinuousNextExercise : undefined; },
      get continuousRunActive() { return typeof continuousRunActive !== 'undefined' ? continuousRunActive : undefined; },
      get continuousRunEpoch() { return typeof continuousRunEpoch !== 'undefined' ? continuousRunEpoch : undefined; },
      get continuousBypassedVisitedSecs() { return typeof continuousBypassedVisitedSecs !== 'undefined' ? continuousBypassedVisitedSecs : undefined; },
      clearGroupSummaryCache() { if (typeof groupSummarySchemaCache !== 'undefined') groupSummarySchemaCache.clear(); },
      get goNextQuestionOrSection() { return typeof goNextQuestionOrSection !== 'undefined' ? goNextQuestionOrSection : undefined; },
      get clearAiChatHistory() { return typeof clearAiChatHistory !== 'undefined' ? clearAiChatHistory : undefined; },
      get clearPersistedLogs() { return typeof clearPersistedLogs !== 'undefined' ? clearPersistedLogs : undefined; },
      get persistAiChatHistory() { return typeof persistAiChatHistory !== 'undefined' ? persistAiChatHistory : undefined; },
      get logEvent() { return typeof logEvent !== 'undefined' ? logEvent : undefined; },
      getArchiveDebugState() {
        return {
          chatMsgs: typeof aiChatMessages !== 'undefined' ? aiChatMessages.slice() : [],
          chatEpoch: typeof chatArchiveEpoch !== 'undefined' ? chatArchiveEpoch : null,
          logEpoch: typeof logArchiveEpoch !== 'undefined' ? logArchiveEpoch : null,
          logs: typeof readPersistedLogs === 'function' ? readPersistedLogs(false) : []
        };
      },
      pushChatMessageForTest(m) {
        if (typeof aiChatMessages !== 'undefined' && Array.isArray(aiChatMessages)) aiChatMessages.push(m);
      },
      setAiChatMessagesForTest(v) {
        if (typeof aiChatMessages !== 'undefined') aiChatMessages = Array.isArray(v) ? v : [];
      },
      get pushLogsArchiveToBg() { return typeof pushLogsArchiveToBg !== 'undefined' ? pushLogsArchiveToBg : undefined; },
      get probeMultiPagePrevDone() { return typeof probeMultiPagePrevDone !== 'undefined' ? probeMultiPagePrevDone : undefined; },
      get navigateExerciseToPage() { return typeof navigateExerciseToPage !== 'undefined' ? navigateExerciseToPage : undefined; },
      get ensureMultiPagePrevPagesCompleted() { return typeof ensureMultiPagePrevPagesCompleted !== 'undefined' ? ensureMultiPagePrevPagesCompleted : undefined; },
      get buildContinuousVisitKey() { return typeof buildContinuousVisitKey !== 'undefined' ? buildContinuousVisitKey : undefined; },
      get continuousVisitedSecs() { return typeof continuousVisitedSecs !== 'undefined' ? continuousVisitedSecs : undefined; },
      get syncMode() { return typeof syncMode !== 'undefined' ? syncMode : undefined; },
      get isEffectiveAutoNext() { return typeof isEffectiveAutoNext !== 'undefined' ? isEffectiveAutoNext : undefined; },
      get refreshProfileBar() { return typeof refreshProfileBar !== 'undefined' ? refreshProfileBar : undefined; },
      get syncWorkModeUI() { return typeof syncWorkModeUI !== 'undefined' ? syncWorkModeUI : undefined; },
      get hydrateArchivesFromBg() { return typeof hydrateArchivesFromBg !== 'undefined' ? hydrateArchivesFromBg : undefined; },
      get hydrateAiChatHistory() { return typeof hydrateAiChatHistory !== 'undefined' ? hydrateAiChatHistory : undefined; },
      get syncAiChatServiceIsolation() { return typeof syncAiChatServiceIsolation !== 'undefined' ? syncAiChatServiceIsolation : undefined; },
      get readPersistedLogs() { return typeof readPersistedLogs !== 'undefined' ? readPersistedLogs : undefined; },
      get writePersistedLogs() { return typeof writePersistedLogs !== 'undefined' ? writePersistedLogs : undefined; },
      get renderPersistedLogs() { return typeof renderPersistedLogs !== 'undefined' ? renderPersistedLogs : undefined; },
      get renderAiChatMessages() { return typeof renderAiChatMessages !== 'undefined' ? renderAiChatMessages : undefined; },
      get getActiveChatAccountSig() { return typeof getActiveChatAccountSig !== 'undefined' ? getActiveChatAccountSig : undefined; },
      get uiLogs() { return typeof uiLogs !== 'undefined' ? uiLogs : undefined; },
      get uiAiChatMsgs() { return typeof uiAiChatMsgs !== 'undefined' ? uiAiChatMsgs : undefined; },
      get applyAiResultToPage() { return typeof applyAiResultToPage !== 'undefined' ? applyAiResultToPage : undefined; },
      get applyObjectiveChoice() { return typeof applyObjectiveChoice !== 'undefined' ? applyObjectiveChoice : undefined; },
      get applyBankedCloze() { return typeof applyBankedCloze !== 'undefined' ? applyBankedCloze : undefined; },
      get submitAndEnterDetail() { return typeof submitAndEnterDetail !== 'undefined' ? submitAndEnterDetail : undefined; },
      get getOpenId() { return typeof getOpenId !== 'undefined' ? getOpenId : undefined; },
      get openIdFromStorage() { return typeof openIdFromStorage !== 'undefined' ? openIdFromStorage : undefined; },
      get isChoiceOptSelected() { return typeof isChoiceOptSelected !== 'undefined' ? isChoiceOptSelected : undefined; },
      get parseObjectiveChoiceAnswers() { return typeof parseObjectiveChoiceAnswers !== 'undefined' ? parseObjectiveChoiceAnswers : undefined; },
      get parseShortAnswerDrafts() { return typeof parseShortAnswerDrafts !== 'undefined' ? parseShortAnswerDrafts : undefined; },
      get qCacheKey() { return typeof qCacheKey !== 'undefined' ? qCacheKey : undefined; },
      get findSpeakingOpenPrevBtn() { return typeof findSpeakingOpenPrevBtn !== 'undefined' ? findSpeakingOpenPrevBtn : undefined; },
      get returnToAnswerStateForSubmit() { return typeof returnToAnswerStateForSubmit !== 'undefined' ? returnToAnswerStateForSubmit : undefined; },
      get isValidSpeakingItemText() { return typeof isValidSpeakingItemText !== 'undefined' ? isValidSpeakingItemText : undefined; },
      get sentenceText() { return typeof sentenceText !== 'undefined' ? sentenceText : undefined; },
      get cleanReviewText() { return typeof cleanReviewText !== 'undefined' ? cleanReviewText : undefined; },
      get readCleanReactSpeakingTexts() { return typeof readCleanReactSpeakingTexts !== 'undefined' ? readCleanReactSpeakingTexts : undefined; },
      get normalizeWordDetails() { return typeof normalizeWordDetails !== 'undefined' ? normalizeWordDetails : undefined; },
      get retryMinGet() { return typeof retryMinGet !== 'undefined' ? retryMinGet : undefined; },
      get retryMaxCountGet() { return typeof retryMaxCountGet !== 'undefined' ? retryMaxCountGet : undefined; },
      get requestAbort() { return typeof requestAbort !== 'undefined' ? requestAbort : undefined; },
      get sleep() { return typeof sleep !== 'undefined' ? sleep : undefined; },
      get waitQuestionsReady() { return typeof waitQuestionsReady !== 'undefined' ? waitQuestionsReady : undefined; },
      get fetchUnitProgressLeafMap() { return typeof fetchUnitProgressLeafMap !== 'undefined' ? fetchUnitProgressLeafMap : undefined; },
      get clickNavElWithRetry() { return typeof clickNavElWithRetry !== 'undefined' ? clickNavElWithRetry : undefined; },
      get getAudioB64() { return typeof getAudioB64 !== 'undefined' ? getAudioB64 : undefined; },
      get readOriginalAudioResponse() { return readOriginalAudioResponse; },
      get validateDecodedAudioDuration() { return validateDecodedAudioDuration; },
      get continuousCompletedCount() { return typeof continuousCompletedCount !== 'undefined' ? continuousCompletedCount : undefined; },
      get maybeAttachListeningTranscript() { return typeof maybeAttachListeningTranscript !== 'undefined' ? maybeAttachListeningTranscript : undefined; },
      get captureExerciseMaterialScreenshot() { return typeof captureExerciseMaterialScreenshot !== 'undefined' ? captureExerciseMaterialScreenshot : undefined; },
      get enrichAiPayloadMedia() { return typeof enrichAiPayloadMedia !== 'undefined' ? enrichAiPayloadMedia : undefined; },
      get applyVisionVerificationResultToPayload() { return typeof applyVisionVerificationResultToPayload !== 'undefined' ? applyVisionVerificationResultToPayload : undefined; },
      get resolveEffectiveMaterialState() { return typeof resolveEffectiveMaterialState !== 'undefined' ? resolveEffectiveMaterialState : undefined; },
      get collectObjectiveChoiceBlocks() { return typeof collectObjectiveChoiceBlocks !== 'undefined' ? collectObjectiveChoiceBlocks : undefined; },
      get evalAndInjectSpeakingOpenPage() { return typeof evalAndInjectSpeakingOpenPage !== 'undefined' ? evalAndInjectSpeakingOpenPage : undefined; },
      get applySpeakingOpenToPage() { return typeof applySpeakingOpenToPage !== 'undefined' ? applySpeakingOpenToPage : undefined; },
      get aiConfigState() { return typeof aiConfigState !== 'undefined' ? aiConfigState : undefined; },
      get uiVoice() { return typeof uiVoice !== 'undefined' ? uiVoice : undefined; },
      get uiRate() { return typeof uiRate !== 'undefined' ? uiRate : undefined; },
      get uiPitch() { return typeof uiPitch !== 'undefined' ? uiPitch : undefined; },
      get uiVoiceCloneHint() { return typeof uiVoiceCloneHint !== 'undefined' ? uiVoiceCloneHint : undefined; },
      get VOICES() { return typeof VOICES !== 'undefined' ? VOICES : undefined; },
      get voiceGet() { return typeof voiceGet !== 'undefined' ? voiceGet : undefined; },
      get voiceSet() { return typeof voiceSet !== 'undefined' ? voiceSet : undefined; },
      get getRunVoiceProfile() { return typeof getRunVoiceProfile !== 'undefined' ? getRunVoiceProfile : undefined; },
      get pickRetryVoiceProfile() { return typeof pickRetryVoiceProfile !== 'undefined' ? pickRetryVoiceProfile : undefined; },
      get refreshVoiceCloneState() { return typeof refreshVoiceCloneState !== 'undefined' ? refreshVoiceCloneState : undefined; },
      get resolveBasicMode() { return typeof resolveBasicMode !== 'undefined' ? resolveBasicMode : undefined; },
      get syncAiBaseInfo() { return typeof syncAiBaseInfo !== 'undefined' ? syncAiBaseInfo : undefined; },
      get ttsRequest() { return typeof ttsRequest !== 'undefined' ? ttsRequest : undefined; },
      resetArchiveRestoreForTest() { if (typeof archiveRestoredOnce !== 'undefined') archiveRestoredOnce = false; },
      get lastPeekedDropdownOptions() { return typeof lastPeekedDropdownOptions !== 'undefined' ? lastPeekedDropdownOptions : undefined; },
      setLastPeekedDropdownOptions(v) { if (typeof lastPeekedDropdownOptions !== 'undefined') lastPeekedDropdownOptions = v; },
      setAiSessionDisplayEntry(v) { if (typeof aiSessionDisplayEntry !== 'undefined') aiSessionDisplayEntry = v; },
      getAiSessionDisplayEntry() { return typeof aiSessionDisplayEntry !== 'undefined' ? aiSessionDisplayEntry : undefined; },
      setWorkMode(v) {
        if (typeof workModeSet === 'function') workModeSet(v);
        if (typeof syncWorkModeUI === 'function') syncWorkModeUI();
      },
      setAiActionMode(v) { if (typeof aiActionModeSet === 'function') aiActionModeSet(v); },
      setAutoNext(v) { if (typeof autoNextSet === 'function') autoNextSet(v); },
      setDisclaimerAcked(v) {
        if (typeof localStorage !== 'undefined' && localStorage) {
          if (v) localStorage.setItem('unipusHelperDisclaimerAcked', '1');
          else localStorage.removeItem('unipusHelperDisclaimerAcked');
        }
      },
      get ctx() { return typeof ctx !== 'undefined' ? ctx : undefined; },
      get resolveCurrentSpeakingPageHint() { return typeof resolveCurrentSpeakingPageHint !== 'undefined' ? resolveCurrentSpeakingPageHint : undefined; },
      get ensureUnipusSubmitStateReady() { return typeof ensureUnipusSubmitStateReady !== 'undefined' ? ensureUnipusSubmitStateReady : undefined; },
      get readVisibleUnipusSubmitAlert() { return typeof readVisibleUnipusSubmitAlert !== 'undefined' ? readVisibleUnipusSubmitAlert : undefined; },
      get classifyReceiptKind() { return typeof classifyReceiptKind !== 'undefined' ? classifyReceiptKind : undefined; },
      get probeCourseTreeFromDom() { return typeof probeCourseTreeFromDom !== 'undefined' ? probeCourseTreeFromDom : undefined; },
      get runCourseProgressScan() { return typeof runCourseProgressScan !== 'undefined' ? runCourseProgressScan : undefined; },
      get getPendingScannedItems() { return typeof getPendingScannedItems !== 'undefined' ? getPendingScannedItems : undefined; },
      get stopContinuousRun() { return typeof stopContinuousRun !== 'undefined' ? stopContinuousRun : undefined; },
      get finalizeSpeakingRecordMultiPageAndSubmit() { return typeof finalizeSpeakingRecordMultiPageAndSubmit !== 'undefined' ? finalizeSpeakingRecordMultiPageAndSubmit : undefined; },
      setSpeakingPageFixture(assessPage, writePages) {
        runSynthApi = assessPage;
        injectMultiPageSpeakingBatch = writePages;
      },
      markAssessedPage(batch) { markMultiPageStepCompleted(batch.pageNum, null, batch); },
      get enterReviewForOrigAudio() { return typeof enterReviewForOrigAudio !== 'undefined' ? enterReviewForOrigAudio : undefined; },
      get sendAiFreeChat() { return typeof sendAiFreeChat !== 'undefined' ? sendAiFreeChat : undefined; },
      get isPanelHiddenForIdleScan() { return typeof isPanelHiddenForIdleScan !== 'undefined' ? isPanelHiddenForIdleScan : undefined; },
      get refreshPanelOnShow() { return typeof refreshPanelOnShow !== 'undefined' ? refreshPanelOnShow : undefined; },
      get completeCurrentPageWithoutFinalSubmit() { return typeof completeCurrentPageWithoutFinalSubmit !== 'undefined' ? completeCurrentPageWithoutFinalSubmit : undefined; },
      get userHidden() { return typeof userHidden !== 'undefined' ? userHidden : undefined; },
      setUserHidden(v) { if (typeof userHidden !== 'undefined') userHidden = !!v; },
      get uiBox() { return typeof uiBox !== 'undefined' ? uiBox : undefined; },
      get uiProfileTxt() { return typeof uiProfileTxt !== 'undefined' ? uiProfileTxt : undefined; },
      get uiMsg() { return uiMsg; },
      get uiBtnText() { return typeof uiBtnText !== 'undefined' ? uiBtnText : undefined; },
      get uiActionConfirmModal() { return typeof uiActionConfirmModal !== 'undefined' ? uiActionConfirmModal : undefined; },
      get uiAiChatThread() { return typeof uiAiChatThread !== 'undefined' ? uiAiChatThread : undefined; },
      get lastRunAutoEmptySubmitted() { return typeof lastRunAutoEmptySubmitted !== 'undefined' ? lastRunAutoEmptySubmitted : undefined; },
      setLastRunAutoEmptySubmitted(v) { if (typeof lastRunAutoEmptySubmitted !== 'undefined') lastRunAutoEmptySubmitted = !!v; },
      get continuousAutoEmptySubmitCount() { return typeof continuousAutoEmptySubmitCount !== 'undefined' ? continuousAutoEmptySubmitCount : undefined; },
      setContinuousAutoEmptySubmitCount(v) { if (typeof continuousAutoEmptySubmitCount !== 'undefined') continuousAutoEmptySubmitCount = Number(v) || 0; },
      get aiChatMessages() { return typeof aiChatMessages !== 'undefined' ? aiChatMessages : undefined; },
      get lastWatchKey() { return typeof lastWatchKey !== 'undefined' ? lastWatchKey : undefined; },
      setLastWatchKeyForTest(v) { if (typeof lastWatchKey !== 'undefined') lastWatchKey = String(v || ''); },
      get courseScanEpoch() { return typeof courseScanEpoch !== 'undefined' ? courseScanEpoch : undefined; },
      cancelCourseScanForTest() { if (typeof courseScanEpoch !== 'undefined') courseScanEpoch++; },
      get aborted() { return typeof aborted !== 'undefined' ? aborted : undefined; },
      setAbortedForTest(v) { if (typeof aborted !== 'undefined') aborted = !!v; },
      getStepText() { return typeof uiStepLabel !== 'undefined' && uiStepLabel ? uiStepLabel.textContent : ''; },
      getCurSecKey() { return typeof curSecKey === 'function' ? curSecKey() : ''; },
      get effectiveSpeakingRetryMin() { return typeof effectiveSpeakingRetryMin !== 'undefined' ? effectiveSpeakingRetryMin : undefined; },
      get qSignature() { return typeof qSignature !== 'undefined' ? qSignature : undefined; },
      get ttsCacheKey() { return typeof ttsCacheKey !== 'undefined' ? ttsCacheKey : undefined; },
      get synthAndDecodeQuestion() { return typeof synthAndDecodeQuestion !== 'undefined' ? synthAndDecodeQuestion : undefined; },
      get clearAllHelperLocalData() { return typeof clearAllHelperLocalData !== 'undefined' ? clearAllHelperLocalData : undefined; },
      get resetAllHelperData() { return typeof clearAllHelperLocalData !== 'undefined' ? clearAllHelperLocalData : undefined; },
      get readQCache() { return typeof readQCache !== 'undefined' ? readQCache : undefined; },
      get writeQCacheItem() { return typeof writeQCacheItem !== 'undefined' ? writeQCacheItem : undefined; },
      get doesQCacheItemMatchDomLi() { return typeof doesQCacheItemMatchDomLi !== 'undefined' ? doesQCacheItemMatchDomLi : undefined; },
      get getSpeakingDomStemKey() { return typeof getSpeakingDomStemKey !== 'undefined' ? getSpeakingDomStemKey : undefined; },
      get uiProfileCache() { return typeof uiProfileCache !== 'undefined' ? uiProfileCache : undefined; },
      get uiAiCfgFrame() { return typeof uiAiCfgFrame !== 'undefined' ? uiAiCfgFrame : undefined; },
      get aiCfgPopoutBtn() { return typeof aiCfgPopoutBtn !== 'undefined' ? aiCfgPopoutBtn : undefined; },
      get openVoiceClonePage() { return typeof openVoiceClonePage !== 'undefined' ? openVoiceClonePage : undefined; },
      get openAiSettingsPage() { return typeof openAiSettingsPage !== 'undefined' ? openAiSettingsPage : undefined; },
      get voiceCloneState() { return typeof voiceCloneState !== 'undefined' ? voiceCloneState : undefined; },
      ttsAudioCacheSize() { return typeof ttsAudioCache !== 'undefined' ? ttsAudioCache.size : 0; },
      ttsAudioCacheKeys() { return typeof ttsAudioCache !== 'undefined' ? Array.from(ttsAudioCache.keys()) : []; }
    };
  `;
  const lastEndIdx = src.lastIndexOf('})();');
  assert.ok(lastEndIdx > 0, 'content.js IIFE 结尾未找到');
  src = src.slice(0, lastEndIdx) + '\n' + exportBridge + '\n})();\n';

  // 预设已同意免责声明与登录 token，避免阻塞 AI 辅助与 scope 计算
  if (!o.skipDefaultStorage) {
    if (localStore.getItem('unipusHelperDisclaimerAcked') === null) localStore.setItem('unipusHelperDisclaimerAcked', '1');
    if (localStore.getItem('unipusHelperWorkMode') === null) localStore.setItem('unipusHelperWorkMode', 'ai');
    if (localStore.getItem('jwtToken') === null) localStore.setItem('jwtToken', 'test-jwt-token');
  }

  const chromeMock = {
    runtime: {
      id: 'ext-test-id',
      lastError: null,
      getManifest: () => ({ version: '3.6.0' }),
      getURL: (p) => 'chrome-extension://ext-test-id/' + String(p || ''),
      sendMessage: (msg, cb) => {
        runtimeCalls.push(msg);
        const p = Promise.resolve(runtimeHandler(msg));
        if (typeof cb === 'function') {
          p.then((res) => cb(res));
          return undefined;
        }
        return p;
      },
      onMessage: { addListener: (fn) => { if (typeof fn === 'function') runtimeListeners.push(fn); } }
    }
  };

  const openIntervals = new Set();
  const openTimeouts = new Set();
  const winListeners = Object.create(null);
  const sandboxSetTimeout = (fn, ms) => {
    // 跳过 boot 1500ms 自动定时器，由测试主动调用 boot()
    if (ms === 1500 && typeof fn === 'function' && fn.name === 'boot') return 0;
    const delayMs = (o.fastTimers && Number(ms) < 12000) ? Math.min(Math.max(0, Number(ms) || 0), Number(o.fastTimerCapMs || 8)) : ms;
    const id = setTimeout(() => { openTimeouts.delete(id); fn(); }, delayMs);
    openTimeouts.add(id);
    return id;
  };
  const sandboxClearTimeout = (id) => { openTimeouts.delete(id); clearTimeout(id); };
  const sandboxSetInterval = (fn, ms) => {
    const id = setInterval(fn, ms);
    openIntervals.add(id);
    return id;
  };
  const sandboxClearInterval = (id) => { openIntervals.delete(id); clearInterval(id); };

  let curHash = o.hash || '#/course-v1:Test+T1+2025/u1/u1g1/p_1';
  const win = {
    location: {
      href: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' + curHash,
      get hash() { return curHash; },
      set hash(v) { curHash = v; win.location.href = 'https://ucontent.unipus.cn/_utalk2_default/pc.html' + v; }
    },
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: (el) => ({
      display: (el && el.style && el.style.display) || 'block',
      visibility: (el && el.style && el.style.visibility) || 'visible',
      opacity: (el && el.style && el.style.opacity) || '1',
      color: (el && el.style && el.style.color) || '',
      backgroundColor: (el && el.style && el.style.backgroundColor) || '',
      borderColor: (el && el.style && el.style.borderColor) || ''
    }),
    addEventListener: (type, fn) => {
      const t = String(type || '');
      if (!winListeners[t]) winListeners[t] = [];
      if (typeof fn === 'function' && winListeners[t].indexOf(fn) < 0) winListeners[t].push(fn);
    },
    removeEventListener: (type, fn) => {
      const t = String(type || '');
      if (!winListeners[t]) return;
      winListeners[t] = winListeners[t].filter((f) => f !== fn);
    },
    dispatchEvent: (ev) => {
      const evt = ev && typeof ev === 'object' ? ev : { type: String(ev || '') };
      const list = winListeners[String(evt.type || '')];
      if (Array.isArray(list)) {
        list.slice().forEach((fn) => fn.call(win, evt));
      }
      return true;
    },
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    setTimeout: sandboxSetTimeout,
    clearTimeout: sandboxClearTimeout,
    setInterval: sandboxSetInterval,
    clearInterval: sandboxClearInterval
  };
  win.window = win;
  win.top = win;

  const ctx = vm.createContext({
    console,
    Date: o.Date || Date,
    window: win,
    self: win,
    top: win,
    document: doc,
    location: win.location,
    localStorage: localStore,
    sessionStorage: sessionStore,
    chrome: chromeMock,
    getComputedStyle: win.getComputedStyle,
    NodeFilter: { SHOW_TEXT: 4 },
    MouseEvent: class { constructor(t, p) { Object.assign(this, { type: t }, p); } },
    KeyboardEvent: class { constructor(t, p) { Object.assign(this, { type: t }, p); } },
    Event: class { constructor(t, p) { Object.assign(this, { type: t }, p); } },
    URL: class SandboxURL extends URL {
      get origin() {
        const base = super.origin;
        if ((!base || base === 'null') && (this.protocol === 'chrome-extension:' || this.protocol === 'extension:') && this.host) {
          return this.protocol + '//' + this.host;
        }
        return base;
      }
    },
    atob: typeof atob === 'function' ? atob : ((s) => Buffer.from(String(s || ''), 'base64').toString('binary')),
    btoa: typeof btoa === 'function' ? btoa : ((s) => Buffer.from(String(s || ''), 'binary').toString('base64')),
    crypto: crypto.webcrypto,
    AbortController,
    Blob: typeof Blob !== 'undefined' ? Blob : undefined,
    FormData: typeof FormData !== 'undefined' ? FormData : undefined,
    fetch: o.fetch || (async () => new MockResponse({}, { status: 404 })),
    Promise,
    Set,
    Map,
    setTimeout: sandboxSetTimeout,
    clearTimeout: sandboxClearTimeout,
    setInterval: sandboxSetInterval,
    clearInterval: sandboxClearInterval
  });
  vm.runInContext(src, ctx, { filename: 'content.js' });
  const api = ctx.__uhTest;
  const cleanup = () => {
    openIntervals.forEach((id) => clearInterval(id));
    openIntervals.clear();
    openTimeouts.forEach((id) => clearTimeout(id));
    openTimeouts.clear();
    Object.keys(winListeners).forEach((k) => { delete winListeners[k]; });
  };
  const emitRuntimeMessage = (msg, sender, sendResponse) => {
    runtimeListeners.forEach((fn) => fn(msg, sender || {}, sendResponse || (() => {})));
  };
  return { api, doc, h, win, ctx, localStore, sessionStore, runtimeCalls, emitRuntimeMessage, cleanup };
}

function loadVioletPetSandbox(opts) {
  const o = opts || {};
  const src = readSource('violet-pet.js');
  const { doc, h, createStorage } = createMockDom();
  const timers = createFakeTimers(1700000000000);
  const localStore = createStorage();

  const host = h('div', { id: 'unipus-helper-root', rect: { left: 840, top: 80, width: 416, height: 540 } });
  const shadow = host.attachShadow({ mode: 'open' });
  const card = h('div', { class: 'uh-card', rect: { left: 840, top: 80, width: 416, height: 540 } });
  const petSlot = h('div', { class: 'uh-hero-pet-slot', rect: { left: 1114, top: 130, width: 126, height: 106 } });
  card.appendChild(petSlot);
  shadow.appendChild(card);
  doc.body.appendChild(host);

  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: timers.setTimeoutFn,
    clearTimeout: timers.clearTimeoutFn,
    setInterval: timers.setIntervalFn,
    clearInterval: timers.clearIntervalFn
  };

  const ctx = vm.createContext({
    console,
    window: win,
    document: doc,
    localStorage: localStore,
    Date: timers.DateProxy,
    setTimeout: timers.setTimeoutFn,
    clearTimeout: timers.clearTimeoutFn,
    setInterval: timers.setIntervalFn,
    clearInterval: timers.clearIntervalFn,
    Math,
    Promise,
    Set,
    Map
  });
  vm.runInContext(src, ctx, { filename: 'violet-pet.js' });
  const pet = ctx.__createUnipusVioletPet(Object.assign({
    host,
    shadow,
    card,
    petSlot,
    spriteUrl: ''
  }, o.petConfig || {}));

  return { pet, host, shadow, card, petSlot, doc, timers, localStore };
}

/* ==================== 13 组完整行为用例 ==================== */

const TESTS = [];
function test(name, fn) {
  TESTS.push({ name, fn });
}

// 1. 下拉未展开空哈希、换序失效、实时选项优先、DOM 重渲染失效、Q1=Q2 时 Q3 独立探测、结果卡字母+原文
test('1.objective_choice: 下拉未展开空哈希、换序失效、实时优先、节点重渲染失效、Q3独立探测与结果卡展示', async () => {
  const { api, doc, h } = loadContentSandbox();
  assert.strictEqual(
    api.buildAiContentHash('objective_choice', {
      isDropdownSelect: true,
      items: [{ index: 1, stem: 'Q1', options: [] }]
    }),
    '',
    '下拉选项为空时哈希必须返回空字符串'
  );

  const hA = api.buildAiContentHash('objective_choice', {
    isDropdownSelect: true,
    items: [{ index: 1, stem: 'Q1', options: ['A. apple', 'B. banana'] }]
  });
  const hB = api.buildAiContentHash('objective_choice', {
    isDropdownSelect: true,
    items: [{ index: 1, stem: 'Q1', options: ['A. banana', 'B. apple'] }]
  });
  assert.ok(hA && hB && hA !== hB, '选项换序后哈希必须改变以失效同节和跨节缓存');

  // 构造下拉题 DOM
  function buildDropdownNode(stemTxt, openOptTexts) {
    const sel = h('div', { class: 'Select dropdown-select' + (openOptTexts ? ' is-open' : '') });
    const ctrl = h('div', { class: 'Select-control' });
    sel.appendChild(ctrl);
    if (openOptTexts && openOptTexts.length) {
      const menu = h('div', { class: 'Select-menu-outer' });
      openOptTexts.forEach((t) => menu.appendChild(h('div', { class: 'Select-option', role: 'option', text: t })));
      sel.appendChild(menu);
    }
    const blk = h('div', { class: 'question-item' }, [
      h('span', { text: stemTxt }),
      sel
    ]);
    return { blk, sel };
  }

  const main = h('div', { class: 'pclayout--main' });
  const q1 = buildDropdownNode('1. Choose fruit', ['live1', 'live2']);
  main.appendChild(q1.blk);
  doc.body.appendChild(main);

  // 同节存有旧快照，但 Q1 当前已展开实时选项 -> 实时优先
  api.setLastPeekedDropdownOptions({
    secKey: api.getCurSecKey(),
    key: '1::1. choose fruit',
    optionsByIndex: [['A. old1', 'B. old2']],
    selectEls: [q1.sel]
  });
  const livePayload = api.extractPageForAi('objective_choice');
  assert.deepStrictEqual(plain(livePayload.items[0].options), ['A. live1', 'B. live2'], '同节实时展开选项必须优先于旧快照');

  // 页面重渲染替换为新的 selectEl（未展开），不得复用旧节点快照
  const q1Re = buildDropdownNode('1. Choose fruit', null);
  main.replaceChild(q1Re.blk, q1.blk);
  const afterRerender = api.extractPageForAi('objective_choice');
  assert.deepStrictEqual(plain(afterRerender.items[0].options), [], 'DOM 重渲染替换节点后旧快照必须失效');

  // Q1 = Q2 时 Q3 仍独立探测
  main.innerHTML = '';
  const dd1 = buildDropdownNode('1. Same A', null);
  const dd2 = buildDropdownNode('2. Same B', null);
  const dd3 = buildDropdownNode('3. Third', null);
  const attachDynamicOpen = (sel, opts) => {
    const ctrl = sel.querySelector('.Select-control');
    ctrl.addEventListener('mousedown', () => {
      if (!sel.classList.contains('is-open')) {
        sel.classList.add('is-open');
        const m = h('div', { class: 'Select-menu-outer' });
        opts.forEach((t) => m.appendChild(h('div', { class: 'Select-option', role: 'option', text: t })));
        sel.appendChild(m);
      }
    });
  };
  attachDynamicOpen(dd1.sel, ['Alpha', 'Beta']);
  attachDynamicOpen(dd2.sel, ['Alpha', 'Beta']);
  attachDynamicOpen(dd3.sel, ['Gamma', 'Delta']);
  main.appendChild(dd1.blk);
  main.appendChild(dd2.blk);
  main.appendChild(dd3.blk);
  const peeked = await api.peekDropdownSelectOptions();
  assert.deepStrictEqual(plain(peeked[2]), ['A. Gamma', 'B. Delta'], 'Q1=Q2 时 Q3 仍必须独立打开探测');

  // 结果卡同时展示字母与原文
  const box = doc.createElement('div');
  api.renderAiResult(box, 'objective_choice', {
    ok: true,
    structured: { answers: [{ index: 1, choice: 'B', reason: 'test' }] }
  }, {
    itemsSnapshot: [{ index: 1, stem: 'Q1', options: ['A. apple', 'B. banana'] }]
  });
  assert.ok(box.textContent.includes('B') && box.textContent.includes('banana'), '结果卡必须同时展示字母与原文');
});

// 2. 大小写敏感缓存指纹
test('2.cache_case_sensitive: US 与 us 对调不得误命中缓存', () => {
  const { api, localStore } = loadContentSandbox();
  const hUpper = api.buildAiContentHash('objective_choice', {
    items: [{ index: 1, stem: 'Which country?', options: ['A. US', 'B. UK'] }]
  });
  const hLower = api.buildAiContentHash('objective_choice', {
    items: [{ index: 1, stem: 'Which country?', options: ['A. us', 'B. uk'] }]
  });
  assert.notStrictEqual(hUpper, hLower, '大小写差异必须产生不同缓存指纹');

  const hCloze1 = api.buildAiContentHash('banked_cloze', { passage: 'He lives in the US.', wordBank: ['A. US', 'B. us'] });
  const hCloze2 = api.buildAiContentHash('banked_cloze', { passage: 'He lives in the us.', wordBank: ['A. us', 'B. US'] });
  assert.notStrictEqual(hCloze1, hCloze2, '选词填空指纹必须保留大小写');
  assert.ok(localStore);
});

// 3. 单选题干关键词保留+零 DOM 变更；材料/图片/音频/嵌内转写提取；>160 字普通说明不压掉听力原文提示
test('3.objective_choice_extract: 题干保留 happy 零 DOM 变更、嵌内转写提取、>160 字普通说明保留缺听力原文提示', () => {
  const { api, doc, h } = loadContentSandbox();
  const main = h('div', { class: 'pclayout--main' });
  const blk = h('div', { class: 'questions--question single-choice--wrap' });
  const stemSpan = h('span', { text: '1. I feel happy when my friend is happy.' });
  const optList = h('div', { class: 'single-choice--options' }, [
    h('div', { class: 'single-choice--option', text: 'A. happy' }),
    h('div', { class: 'single-choice--option', text: 'B. sad' })
  ]);
  const innerTranscript = h('div', { class: 'listening-transcript', text: 'M: Hello there, welcome to the library tour.' });
  blk.appendChild(stemSpan);
  blk.appendChild(optList);
  blk.appendChild(innerTranscript);

  const reading = h('div', { class: 'reading-material', text: 'A'.repeat(200) + ' Background directions only, please read carefully and answer the questions below.' });
  const imgWithAlt = h('img', { src: 'https://ucontent.unipus.cn/a.png', alt: 'Chart of 2024', rect: { width: 120, height: 120 } });
  const imgNoAlt = h('img', { src: 'https://ucontent.unipus.cn/b.png', rect: { width: 120, height: 120 } });
  const audioEl = h('audio', { src: 'https://ucontent.unipus.cn/a.mp3' });

  main.appendChild(reading);
  main.appendChild(imgWithAlt);
  main.appendChild(imgNoAlt);
  main.appendChild(audioEl);
  main.appendChild(blk);
  doc.body.appendChild(main);

  const beforeChildCount = blk.childNodes.length;
  const beforeText = blk.textContent;
  const extracted = api.extractPageForAi('objective_choice');

  assert.strictEqual(blk.childNodes.length, beforeChildCount, '提取不能修改原 DOM 节点数');
  assert.strictEqual(blk.textContent, beforeText, '提取不能修改原 DOM 文本');
  assert.ok(extracted.items[0].stem.includes('happy'), '题干中的 happy 关键词必须完整保留');
  assert.ok(!extracted.items[0].stem.includes('library tour'), '嵌在题块里的转写不应混入单题 stem');
  assert.ok(extracted.materialText.includes('library tour'), '嵌在题块里的转写仍须提取到 materialText');
  assert.deepStrictEqual(plain(extracted.imageHints), ['Chart of 2024'], '有 alt 的图片应提取进 imageHints');
  assert.ok(extracted.missingMaterials.some((m) => m.includes('无文字说明的图片')), '无说明图片应触发缺失提示');

  // 去掉显式转写节点，仅留 >160 字普通作答说明 + audio 播放器
  innerTranscript.remove();
  const ctxNoTr = api.extractObjectiveChoiceContext([blk]);
  assert.ok(ctxNoTr.materialText.length > 160, '测试前置条件：普通说明超过 160 字');
  assert.ok(
    ctxNoTr.missingMaterials.some((m) => m.includes('听力原文')),
    '超过 160 字的普通说明绝不能压掉缺少听力原文提示'
  );
});

// 4. 通用题 1500 字后改动/换图/跨节视觉保护/生成与展示一致/无提交按钮识别
test('4.generic_exercise: 1500字后改动与换图改哈希、未核验视觉禁用跨节复用、填入后哈希一致、无提交按钮识别', async () => {
  const { api, doc, h, win, cleanup } = loadContentSandbox();
  const longBase = 'Intro '.repeat(300) + 'TAIL_ALPHA'; // > 1800 字
  const longChanged = 'Intro '.repeat(300) + 'TAIL_BETA';
  const h1 = api.buildAiContentHash('generic_exercise', { visualTree: longBase, controls: [], mediaSig: 'img:a.png' });
  const h2 = api.buildAiContentHash('generic_exercise', { visualTree: longChanged, controls: [], mediaSig: 'img:a.png' });
  const h3 = api.buildAiContentHash('generic_exercise', { visualTree: longBase, controls: [], mediaSig: 'img:b.png' });
  assert.notStrictEqual(h1, h2, '1500 字之后的材料改动必须改变哈希');
  assert.notStrictEqual(h1, h3, '更换图片 src 必须改变哈希');

  // 控件填入值后（当前="..." 变化），哈希必须保持一致
  const hBeforeFill = api.buildAiContentHash('generic_exercise', {
    visualTree: 'Question 1 [C1:text_input]',
    controls: [{ id: 'C1', controlType: 'text_input', stem: 'Q1', currentValue: '', options: [] }]
  });
  const hAfterFill = api.buildAiContentHash('generic_exercise', {
    visualTree: 'Question 1 [C1:text_input 当前="hello"]',
    controls: [{ id: 'C1', controlType: 'text_input', stem: 'Q1', currentValue: 'hello', options: [] }]
  });
  assert.strictEqual(hBeforeFill, hAfterFill, '填入控件导致 当前="..." 变化时哈希必须保持一致');

  // 无法确认视觉材料一致（含 canvas）时，跨小节禁用缓存复用
  await api.boot();
  const main = h('div', { class: 'pclayout--main' });
  const input1 = h('input', { type: 'text', rect: { width: 120, height: 30 } });
  const cvs = h('canvas', { rect: { width: 200, height: 150 } });
  main.appendChild(h('p', { text: 'Describe the diagram' }));
  main.appendChild(input1);
  main.appendChild(cvs);
  doc.body.appendChild(main);

  win.location.hash = '#/course-v1:Test+T1+2025/u1/u1g1/p_1';
  const secA = api.getCurSecKey();
  const payA = await api.extractGenericExerciseForAi();
  assert.strictEqual(payA.hasUnverifiedMedia, true, '存在 canvas 时应标记 hasUnverifiedMedia=true');
  const hashA = api.buildAiContentHash('generic_exercise', payA);
  api.setCachedAiEntry(secA + '|generic_exercise|main', {
    res: { ok: true, structured: { actions: [{ id: 'C1', op: 'type', value: 'hi' }] } },
    pageKind: 'generic_exercise',
    contentHash: hashA,
    hasUnverifiedMedia: true
  });
  assert.ok(api.getCachedAiEntry(secA, 'generic_exercise'), '同小节应能命中缓存');
  win.location.hash = '#/course-v1:Test+T1+2025/u1/u1g2/p_1';
  assert.strictEqual(api.getCachedAiEntry(api.getCurSecKey(), 'generic_exercise'), null, '无法确认视觉一致时跨小节禁用缓存复用');

  // 无提交按钮带视频/音频通用题识别，vs 纯视频课
  main.innerHTML = '';
  main.appendChild(h('div', { class: 'ucp-video-box', rect: { width: 400, height: 240 } }, [
    h('video', { src: 'https://ucontent.unipus.cn/v.mp4' })
  ]));
  assert.strictEqual(api.detectPageProfile().pageKind, 'video_course', '纯视频页应保持 video_course');
  main.appendChild(h('input', { type: 'text', rect: { width: 140, height: 32 } }));
  assert.strictEqual(api.detectPageProfile().pageKind, 'generic_exercise', '无提交按钮但视频外有作答控件应识别为 generic_exercise');
  cleanup();
});

// 5. 下拉选项缺齐前置拦截 + 无持久缓存哈希时会话状态仍展示结果卡
test('5.dropdown_guard_and_session_display: 下拉缺选项不发请求、无持久哈希时通过会话状态仍展示结果卡', async () => {
  let aiChatCount = 0;
  const { api, doc, h, cleanup } = loadContentSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true,
          configured: true,
          hostGranted: true,
          model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*',
          exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'a'.repeat(64),
          configStamp: 'v1'
        };
      }
      if (msg.type === 'AI_CHAT') {
        aiChatCount++;
        return { ok: true, taskType: 'speaking_open', structured: { answer: 'Sample speaking answer with enough words.' } };
      }
      return { ok: true };
    }
  });
  await api.boot();

  const main = h('div', { class: 'pclayout--main' });
  const dd = h('div', { class: 'Select dropdown-select' }, [h('div', { class: 'Select-control' })]);
  main.appendChild(h('div', { class: 'question-item' }, [h('span', { text: '1. Blank' }), dd]));
  doc.body.appendChild(main);

  const res = await api.runAiAssist('objective_choice');
  assert.strictEqual(res, null, '下拉选项缺齐时必须前置返回 null');
  assert.strictEqual(aiChatCount, 0, '下拉选项缺齐时绝不能发送 AI_CHAT 请求');
  assert.strictEqual(api.aiLastError && api.aiLastError.code, 'DROPDOWN_OPTIONS_MISSING');

  // 无持久缓存哈希场景：即使持久缓存未命中，通过 aiSessionDisplayEntry 仍可展示刚生成的结果卡
  main.innerHTML = '';
  const wrap = h('div', { class: 'individual-presentation' }, [
    h('div', { class: 'individual-presentation--_text', text: 'Talk about travel.' })
  ]);
  main.appendChild(wrap);
  const res2 = await api.runAiAssist('speaking_open');
  assert.ok(res2 && res2.ok);
  const sessSnap = api.getAiSessionDisplayEntry();
  assert.ok(sessSnap && sessSnap.entry && sessSnap.entry.res, 'runAiAssist 成功后应写入 aiSessionDisplayEntry');
  api.aiResultCache.clear();
  api.renderAiCardState({ pageKind: 'speaking_open', modeLabel: '口语', kind: 'ai_speaking' });
  const ta = api.uiAiBody.querySelector('textarea');
  assert.ok(ta && ta.value.includes('Sample speaking answer'), '无持久缓存命中时应回退会话状态展示结果卡');
  cleanup();
});

// 6. inspectAnswerCompleteness + .uh-ai-warn-box
test('6.completeness_and_warn_box: 拦截重号漏题与词库冲突，结果卡持久展示 .uh-ai-warn-box', () => {
  const { exportsObj } = loadBackgroundSandbox();
  const scIssues = exportsObj.inspectAnswerCompleteness(
    { answers: [{ index: 1, choice: 'A' }, { index: 1, choice: 'B' }] },
    'objective_choice',
    { items: [{ index: 1, options: ['A. a', 'B. b'] }, { index: 2, options: ['A. a', 'B. b'] }] }
  );
  assert.ok(scIssues.some((s) => s.includes('重复')) && scIssues.some((s) => s.includes('漏答')));

  const bcIssues = exportsObj.inspectAnswerCompleteness(
    {
      answers: [
        { blank: 1, letter: 'A', word: 'banana' },
        { blank: 1, letter: 'B', word: 'banana' }
      ]
    },
    'banked_cloze',
    { blankCount: 2, wordBank: ['A. apple', 'B. banana'] }
  );
  assert.ok(bcIssues.some((s) => s.includes('重复')), '选词填空应拦截重复空号');
  assert.ok(bcIssues.some((s) => s.includes('漏答')), '选词填空应拦截漏空');
  assert.ok(bcIssues.some((s) => s.includes('冲突') || s.includes('不匹配')), '选词填空应拦截 letter 与 word 冲突');

  const saIssues = exportsObj.inspectAnswerCompleteness(
    { drafts: [{ index: 1, draft: 'ok' }, { index: 1, draft: 'ok2' }] },
    'short_answer',
    { items: [{ index: 1 }, { index: 2 }] }
  );
  assert.ok(saIssues.some((s) => s.includes('重复')) && saIssues.some((s) => s.includes('漏答')));

  const { api, doc } = loadContentSandbox();
  const box = doc.createElement('div');
  api.renderAiResult(box, 'objective_choice', {
    ok: true,
    truncated: true,
    completenessIssues: ['漏答第 2 题'],
    structured: { answers: [{ index: 1, choice: 'A' }] }
  }, {});
  assert.ok(box.querySelector('.uh-ai-warn-box'), '结果卡必须持久渲染 .uh-ai-warn-box');
});

// 7. background.js 回复解析
test('7.bg_parser: 双围栏/裸JSON取最终A跳过示例B、外层截断拒捡内部、显式空答案不回退示例', () => {
  const { exportsObj } = loadBackgroundSandbox();
  const twoFences = '示例：\n```json\n{"answers":[{"index":1,"choice":"B"}]}\n```\n最终：\n```json\n{"answers":[{"index":1,"choice":"A"}]}\n```';
  assert.strictEqual(exportsObj.parseAiStructuredOutput(twoFences, 'objective_choice').structured.answers[0].choice, 'A');

  const fenceThenBare = '```json\n{"answers":[{"index":1,"choice":"B"}]}\n```\n修正：\n{"answers":[{"index":1,"choice":"A"}]}';
  assert.strictEqual(exportsObj.parseAiStructuredOutput(fenceThenBare, 'objective_choice').structured.answers[0].choice, 'A');

  const outerTruncated = '外层：\n{"note":"ok","meta":{"answers":[{"index":1,"choice":"B"}]},"tail":"未闭合';
  const trRes = exportsObj.parseAiStructuredOutput(outerTruncated, 'objective_choice');
  assert.strictEqual(trRes.truncatedJson, true, '外层截断必须标记 truncatedJson=true');
  assert.strictEqual(trRes.structured, null, '外层截断严禁捡取内部嵌套片段');

  const exampleThenEmpty = '示例：\n{"answers":[{"index":1,"choice":"B"}]}\n实际无法作答：\n{"answers":[]}';
  const emptyRes = exportsObj.parseAiStructuredOutput(exampleThenEmpty, 'objective_choice');
  assert.deepStrictEqual(plain(emptyRes.structured), { answers: [] }, '后出现的显式空答案不得回退前面的示例');
});

// 8. background.js 纠错选优
test('8.bg_repair_selection: 首轮2/2仅截断而二轮反降级时保留首轮；首轮缺字段或二轮更好时采纳二轮', async () => {
  let round = 0;
  const { exportsObj } = loadBackgroundSandbox({
    fetch: async () => {
      round++;
      if (round === 1) {
        return new MockResponse({
          choices: [{
            finish_reason: 'length',
            message: { content: JSON.stringify({ answers: [{ index: 1, choice: 'A' }, { index: 2, choice: 'B' }] }) }
          }]
        });
      }
      return new MockResponse({
        choices: [{
          finish_reason: 'stop',
          message: { content: JSON.stringify({ answers: [{ index: 1, choice: 'A' }, { index: 1, choice: 'B' }] }) }
        }]
      });
    }
  });

  const cfg = { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini' };
  const saved1 = await exportsObj.saveAiConfig(cfg, false);
  const payload = { items: [{ index: 1, options: ['A. 1', 'B. 2'] }, { index: 2, options: ['A. 1', 'B. 2'] }] };
  const res1 = await exportsObj.handleAiChat({
    taskType: 'objective_choice',
    configStamp: saved1.revision,
    payload
  }, { id: 'ext-test-id', tab: { id: 1, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } });
  assert.strictEqual(res1.ok, true);
  assert.strictEqual(res1.repaired, false, '二轮重复/漏题降级时必须保留首轮不降级');
  assert.strictEqual(res1.structured.answers[1].index, 2);

  // 首轮缺字段，二轮完整 -> 采纳二轮
  let round2 = 0;
  const sb2 = loadBackgroundSandbox({
    fetch: async () => {
      round2++;
      if (round2 === 1) {
        return new MockResponse({ choices: [{ finish_reason: 'stop', message: { content: '{"note":"missing"}' } }] });
      }
      return new MockResponse({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers: [{ index: 1, choice: 'A' }, { index: 2, choice: 'B' }] }) } }]
      });
    }
  });
  const saved2 = await sb2.exportsObj.saveAiConfig(cfg, false);
  const res2 = await sb2.exportsObj.handleAiChat({
    taskType: 'objective_choice',
    configStamp: saved2.revision,
    payload
  }, { id: 'ext-test-id', tab: { id: 1, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } });
  assert.strictEqual(res2.ok, true);
  assert.strictEqual(res2.repaired, true, '首轮缺失必需字段时应正常采纳有效二轮结果');
});

// 9. 提交回执过滤、无回执无DOM变更待核对、DOM复习态确认、待核对拦截自动应用/提交
test('9.submit_receipt_and_pending_review: 埋点过滤、失败不被200覆盖、无回执无变更不跳节、待核对拦停自动应用', async () => {
  const bg = loadBackgroundSandbox();
  bg.exportsObj.recordSubmitReceipt({ tabId: 9, url: 'https://ucontent.unipus.cn/analytics/track', method: 'POST', statusCode: 200 }, '');
  bg.exportsObj.recordSubmitReceipt({ tabId: 9, url: 'https://ucontent.unipus.cn/api/heartbeat', method: 'POST', statusCode: 200 }, '');
  bg.exportsObj.recordSubmitReceipt({ tabId: 9, url: 'https://ucontent.unipus.cn/api/other/update', method: 'POST', statusCode: 200 }, '');
  bg.exportsObj.recordSubmitReceipt({ tabId: 9, url: 'https://ucontent.unipus.cn/api/exercise/submit', method: 'POST', statusCode: 500 }, '');
  const recs = bg.exportsObj.submitReceiptsByTab.get(9) || [];
  assert.strictEqual(recs.length, 2, '埋点与心跳 POST 必须被过滤');
  assert.strictEqual(recs[0].isSubmitLike, false);
  assert.strictEqual(recs[1].isSubmitLike, true);

  // 无关 200 与失败提交并存时不判成功
  let curReceipts = recs;
  const ct1 = loadContentSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: curReceipts };
      return { ok: true };
    }
  });
  const submitBtn = ct1.h('button', { type: 'button', text: '提交' });
  ct1.doc.body.appendChild(submitBtn);
  const okWithErr = await ct1.api.submitAiPage(submitBtn, 'objective_choice');
  assert.strictEqual(okWithErr, false, '无关 200 与失败提交并存时严禁判成功');

  // 既无回执又无 DOM 变更时停在待核对
  curReceipts = [];
  const okNone = await ct1.api.submitAiPage(submitBtn, 'objective_choice');
  assert.strictEqual(okNone, false, '既无回执又无 DOM 变更时必须停在待核对返回 false');

  // DOM 点击前已有旧分数不能确认本次提交；点击后才出现新分数/复习态才正常确认
  const oldScoreEl = ct1.h('div', { text: '本次得分：90分 历史最高：90分' });
  ct1.doc.body.appendChild(oldScoreEl);
  const submitBtnOldScore = ct1.h('button', { type: 'button', text: '提交' });
  ct1.doc.body.appendChild(submitBtnOldScore);
  const okOldScoreOnly = await ct1.api.submitAiPage(submitBtnOldScore, 'objective_choice');
  assert.strictEqual(okOldScoreOnly, false, '点击前已存在的旧分数绝不能用来确认本次提交');

  submitBtnOldScore.addEventListener('click', () => {
    oldScoreEl.textContent = '本次得分：95分 历史最高：95分';
  });
  const okReview = await ct1.api.submitAiPage(submitBtnOldScore, 'objective_choice');
  assert.strictEqual(okReview, true, '点击后新出分/进入复习态时应正常确认提交成功');

  // 答案标为截断/待核对时自动应用/提交被拦截
  let ct2ChatCount = 0;
  const ct2 = loadContentSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true,
          configured: true,
          hostGranted: true,
          model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*',
          exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'a'.repeat(64),
          configStamp: 'v1'
        };
      }
      if (msg.type === 'AI_CHAT') {
        ct2ChatCount++;
        return {
          ok: true,
          taskType: 'objective_choice',
          truncated: true,
          completenessIssues: ['漏答第 2 题'],
          structured: { answers: [{ index: 1, choice: 'A' }] }
        };
      }
      return { ok: true };
    }
  });
  await ct2.api.boot();
  const main2 = ct2.h('div', { class: 'pclayout--main' });
  const radio1 = ct2.h('div', { class: 'single-choice--option', role: 'radio', text: 'A. yes' });
  const blk = ct2.h('div', { class: 'questions--question single-choice--wrap' }, [
    ct2.h('span', { text: '1. Question' }),
    ct2.h('div', { class: 'single-choice--options' }, [radio1])
  ]);
  main2.appendChild(blk);
  ct2.doc.body.appendChild(main2);
  const autoRes = await ct2.api.runAiAssist('objective_choice', { autoAction: 'submit' });
  assert.strictEqual(ct2ChatCount, 1, '应真实完成 AI_CHAT 生成后再在自动应用前拦截');
  assert.strictEqual(autoRes, null, '答案含截断/待核对问题时自动应用与提交必须被拦截');
  assert.ok(ct2.api.getStepText().includes('待人工核对'), '状态栏必须提示待人工核对（已暂停自动应用）');
  ct1.cleanup();
  ct2.cleanup();
});

// 10. ai-settings.js 锁定与快照发送
test('10.ai_settings_race: setBusy(true) 锁定表单与预设按钮；btnTest 发送点击时冻结的快照配置', async () => {
  let releasePerm;
  const permGate = new Promise((r) => { releasePerm = r; });
  const sb = loadAiSettingsSandbox({
    onPermissionRequest: () => permGate
  });
  const el = sb.elements;
  el.inputBaseUrl.value = 'https://api.openai.com/v1';
  el.inputApiKey.value = 'sk-initial-openai';
  el.inputModel.value = 'gpt-4o-mini';

  el.btnTest.click();
  // 等待到 permission request 挂起
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(el.inputBaseUrl.disabled, true, 'setBusy(true) 必须禁用 Base URL 输入框');
  assert.strictEqual(el.inputApiKey.disabled, true, 'setBusy(true) 必须禁用 API Key 输入框');
  assert.strictEqual(el.inputModel.disabled, true, 'setBusy(true) 必须禁用 Model 输入框');
  assert.strictEqual(el.btnToggleKey.disabled, true, 'setBusy(true) 必须禁用显隐密钥按钮');
  el.presetGrid.querySelectorAll('.preset-chip').forEach((btn) => {
    assert.strictEqual(btn.disabled, true, 'setBusy(true) 必须禁用所有预设按钮');
  });

  // 模拟 await 期间表单值被恶意或自动填充改写
  el.inputBaseUrl.value = 'https://evil.example.com/v1';
  el.inputApiKey.value = 'sk-mutated-key';
  releasePerm(true);
  await new Promise((r) => setTimeout(r, 20));

  const testMsg = sb.sentMessages.find((m) => m.type === 'AI_TEST');
  assert.ok(testMsg, '应发出 AI_TEST 请求');
  assert.strictEqual(testMsg.config.baseUrl, 'https://api.openai.com/v1', '必须发送冻结的 baseUrl 快照');
  assert.strictEqual(testMsg.config.apiKey, 'sk-initial-openai', '必须发送冻结的 apiKey 快照，杜绝错配');
  assert.strictEqual(el.inputBaseUrl.disabled, false, '结束后必须恢复表单可用');
});

// 11. background.js 归档合并去重与清空失败防反弹
test('11.bg_archive: 多标签增量写入合并去重不覆盖；clear 失败时不误清内存', async () => {
  const sb1 = loadBackgroundSandbox();
  await sb1.exportsObj.saveArchiveBucket('logs', [{ id: 'l1', t: 100, text: 'tab1' }]);
  await sb1.exportsObj.saveArchiveBucket('logs', [{ id: 'l2', t: 200, text: 'tab2' }]);
  const mergedLogs = await sb1.exportsObj.loadArchiveBucket('logs');
  assert.strictEqual(mergedLogs.length, 2, '多标签写入必须合并保留两份日志而不整桶覆盖');

  const failingPutCaches = createMemoryCaches({ failPut: true });
  const sb2 = loadBackgroundSandbox({ caches: failingPutCaches });
  sb2.exportsObj.archiveMem.chat = [{ id: 'c1', ts: 100, role: 'user', content: 'hi' }];
  const clearRes = await sb2.exportsObj.saveArchiveBucket('chat', [], { clear: true });
  assert.strictEqual(clearRes.ok, false, '单记录原子清空 cache.put 失败时 clear 必须返回 ok: false');
  assert.strictEqual(sb2.exportsObj.archiveMem.chat.length, 1, '清空失败时严禁误清内存防止重启反弹');
});

// 12. background.js 截图裁剪
test('12.bg_screenshot_clip: clip 缺失或小于 40px 直接返回空串，绝不抓整页', async () => {
  const sb = loadBackgroundSandbox();
  assert.strictEqual(await sb.exportsObj.capturePageScreenshot(1, null), '');
  assert.strictEqual(await sb.exportsObj.capturePageScreenshot(1, { x: 0, y: 0, width: 39, height: 100 }), '');
  assert.strictEqual(await sb.exportsObj.capturePageScreenshot(1, { x: 0, y: 0, width: 100, height: 30 }), '');
  assert.strictEqual(sb.debuggerCalls.length, 0, '非法或过小 clip 绝不能触发 Page.captureScreenshot');

  const validShot = await sb.exportsObj.capturePageScreenshot(1, { x: 10, y: 10, width: 120, height: 80 });
  assert.ok(validShot.startsWith('data:image/jpeg;base64,'));
  assert.strictEqual(sb.debuggerCalls.length, 1);
});

// 13. violet-pet.js 水平居中、回中、拖拽移动行走动画
test('13.violet_pet: 初始/宽面板水平居中、舞台散步自动回中、拖拽左右行走与停顿松手回正', () => {
  const sb = loadVioletPetSandbox();
  const { pet, card, shadow, timers } = sb;

  // 13a. 初始 416px 水平居中于槽位内容区 (slotW - 12)
  const st1 = pet.getDebugState();
  assert.strictEqual(st1.placement, 'hero-slot');
  assert.strictEqual(st1.heroInnerWidth, st1.heroSlotWidth - 12, '内容宽度应扣除左右 12px 内边距');
  const expectedCenter1 = Math.round((st1.heroInnerWidth - st1.heroWidth) / 2);
  assert.strictEqual(st1.heroWalkX, expectedCenter1, '初始展开态角色必须水平居中于内容区');

  const stage = shadow.querySelector('.uh-violet-stage');
  assert.strictEqual(stage.style.width, st1.heroInnerWidth + 'px');
  assert.strictEqual(stage.style.getPropertyValue('--hero-slot-w'), st1.heroInnerWidth + 'px');
  assert.strictEqual(
    stage.style.getPropertyValue('--hero-bubble-right'),
    Math.round((st1.heroWalkX + st1.heroWidth) - st1.heroInnerWidth) + 'px'
  );

  // 宽面板缩放后重新居中
  card._rect.width = 680;
  pet.syncLayout();
  const st2 = pet.getDebugState();
  assert.ok(st2.heroSlotWidth > st1.heroSlotWidth);
  assert.strictEqual(st2.heroInnerWidth, st2.heroSlotWidth - 12);
  assert.strictEqual(st2.heroWalkX, Math.round((st2.heroInnerWidth - st2.heroWidth) / 2), '宽面板缩放后必须重新对齐到新中央');

  // 13b. 舞台自动散步结束后走回中央
  // 通过足够长时间推进直到一次自动散步触发并走完回中
  let sawWalking = false;
  let returnedToCenter = false;
  for (let i = 0; i < 200; i++) {
    timers.advance(110);
    const s = pet.getDebugState();
    if (s.mode === 'walk') sawWalking = true;
    if (sawWalking && s.mode === 'idle') {
      assert.strictEqual(s.heroWalkX, Math.round((s.heroInnerWidth - s.heroWidth) / 2), '舞台散步结束后必须走回中央停下');
      assert.strictEqual(s.row, 0);
      returnedToCenter = true;
      break;
    }
  }
  assert.ok(sawWalking && returnedToCenter, '应完成一次自动散步并走回中央');

  // 13c. 卡片拖出移动行走动画 + 停顿回正 + 松手恢复
  const actor = shadow.querySelector('.uh-violet-actor');
  actor.dispatchEvent({ type: 'pointerdown', clientX: 500, clientY: 200, pointerId: 1, pointerType: 'mouse', button: 0 });
  // 向右拖出 >= 18px 触发 detach drag
  sb.doc.dispatchEvent({ type: 'pointermove', clientX: 525, clientY: 200, pointerId: 1 });
  let d1 = pet.getDebugState();
  assert.strictEqual(d1.detached, true);
  assert.strictEqual(d1.dragging, true);
  assert.strictEqual(d1.row, 1, '向右拖拽必须切换 row=1（向右行走）');

  // 继续向右快速连发拖动（<120ms 内快速扫过 100px）：必须限速节流，不得一瞬间狂跳多帧
  const fStart = d1.frame;
  sb.doc.dispatchEvent({ type: 'pointermove', clientX: 545, clientY: 200, pointerId: 1 });
  sb.doc.dispatchEvent({ type: 'pointermove', clientX: 575, clientY: 200, pointerId: 1 });
  sb.doc.dispatchEvent({ type: 'pointermove', clientX: 605, clientY: 200, pointerId: 1 });
  sb.doc.dispatchEvent({ type: 'pointermove', clientX: 625, clientY: 200, pointerId: 1 });
  const dBurst = pet.getDebugState();
  assert.strictEqual(dBurst.row, 1);
  assert.strictEqual(dBurst.frame, fStart, '120ms 步频窗口内快速拖动不得跳帧过快');

  // 经过一个自然步频间隔（>=120ms）后继续向右拖动：每次步频间隔严格只步进 +1 帧
  timers.advance(125);
  assert.strictEqual(pet.getDebugState().row, 1, '拖拽移动后 <200ms 内不得打断行走方向');
  const fBeforeStep = pet.getDebugState().frame;
  sb.doc.dispatchEvent({ type: 'pointermove', clientX: 650, clientY: 200, pointerId: 1 });
  const dStep1 = pet.getDebugState();
  assert.strictEqual(dStep1.frame, (fBeforeStep + 1) % 8, '第 1 个步频间隔应严格步进 +1 帧');
  timers.advance(125);
  sb.doc.dispatchEvent({ type: 'pointermove', clientX: 675, clientY: 200, pointerId: 1 });
  const dRight = pet.getDebugState();
  assert.strictEqual(dRight.row, 1);
  assert.strictEqual(dRight.frame, (dStep1.frame + 1) % 8, '第 2 个步频间隔应严格再步进 +1 帧');

  // 向左拖动切 row=2 且按自然步频推进帧
  timers.advance(125);
  sb.doc.dispatchEvent({ type: 'pointermove', clientX: 640, clientY: 200, pointerId: 1 });
  const dLeft1 = pet.getDebugState();
  assert.strictEqual(dLeft1.row, 2, '向左拖拽必须切换 row=2（向左行走）');
  const fLeftStart = dLeft1.frame;
  timers.advance(125);
  sb.doc.dispatchEvent({ type: 'pointermove', clientX: 610, clientY: 200, pointerId: 1 });
  assert.strictEqual(pet.getDebugState().frame, (fLeftStart + 1) % 8, '持续向左拖拽应按自然步频严格推进 +1 帧');

  // 停顿超过 200ms 自动回正面待机
  timers.advance(220);
  const dPause = pet.getDebugState();
  assert.strictEqual(dPause.dragging, true);
  assert.strictEqual(dPause.row, 0, '拖拽停顿 >200ms 后应自动切回正面待机 row=0');
  assert.strictEqual(dPause.frame, 0);

  // 停顿后再次向右移动又立即走起来
  sb.doc.dispatchEvent({ type: 'pointermove', clientX: 635, clientY: 200, pointerId: 1 });
  assert.strictEqual(pet.getDebugState().row, 1);

  // 松手恢复 row=0
  sb.doc.dispatchEvent({ type: 'pointerup', clientX: 635, clientY: 200, pointerId: 1 });
  const dDrop = pet.getDebugState();
  assert.strictEqual(dDrop.dragging, false);
  assert.strictEqual(dDrop.row, 0, '松手后应恢复 row=0 待机');

  // 自由悬浮态再次拖动（roamer）：右移 row=1、左移 row=2、松手 row=0
  const roamer = shadow.querySelector('.uh-violet-roamer');
  roamer.dispatchEvent({ type: 'pointerdown', clientX: 635, clientY: 200, pointerId: 2, pointerType: 'mouse', button: 0 });
  sb.doc.dispatchEvent({ type: 'pointermove', clientX: 660, clientY: 200, pointerId: 2 });
  assert.strictEqual(pet.getDebugState().dragging, true);
  assert.strictEqual(pet.getDebugState().row, 1);
  sb.doc.dispatchEvent({ type: 'pointermove', clientX: 620, clientY: 200, pointerId: 2 });
  assert.strictEqual(pet.getDebugState().row, 2);
  sb.doc.dispatchEvent({ type: 'pointerup', clientX: 620, clientY: 200, pointerId: 2 });
  assert.strictEqual(pet.getDebugState().dragging, false);
  assert.strictEqual(pet.getDebugState().row, 0);

  // 磁吸回家及单击不破坏
  pet.attachToPanel({ silent: true });
  assert.strictEqual(pet.getDebugState().detached, false);
  actor.click();
  assert.ok(pet.getDebugState().bubbleText.length > 0, '普通单击交互不得被破坏');

  pet.destroy();
});

// 14. AI 模式 UI：全页面隐藏基础 4 格、独立双按钮挂载在 uiAiCard 外部且常驻、跟读页显示简洁「智能模式」
test('14.ai_mode_hides_basic_seg: AI 模式全页面隐藏基础4格并常驻外部双按钮，基础模式反向显隐', async () => {
  const sb = loadContentSandbox();
  const { h, doc, api, cleanup } = sb;
  try {
    const main = h('div', { class: 'pclayout--main' });
    doc.body.appendChild(main);
    await api.boot();

    assert.ok(api.uiAiModeSeg, '必须创建 uiAiModeSeg 双按钮组');
    assert.ok(api.uiAiCard, '必须存在 uiAiCard');
    assert.ok(!api.uiAiCard.contains(api.uiAiModeSeg), 'uiAiModeSeg 必须直接挂载在 uiAiCard 外部');
    assert.strictEqual(api.uiAiModeSeg.parentNode, api.uiSeg.parentNode, 'uiAiModeSeg 应与 uiSeg 同级挂载在主面板 body');

    const segBtns = api.uiAiModeSeg.querySelectorAll('button');
    assert.strictEqual(segBtns.length, 2, 'uiAiModeSeg 应包含「智能模式 / 全托管」双按钮');
    assert.ok(segBtns.some((b) => b.textContent.includes('智能模式')));
    assert.ok(segBtns.some((b) => b.textContent.includes('全托管')));

    // 1) speaking_record 页 + AI 模式 + record
    main.appendChild(h('div', { class: 'sentencesToRead--item' }, [
      h('span', { text: 'Hello world, practice speaking sentence.' })
    ]));
    api.setWorkMode('ai');
    if (api.uiMode) api.uiMode.value = 'record';
    api.syncWorkModeUI();
    api.refreshProfileBar();
    assert.strictEqual(api.detectPageProfile().pageKind, 'speaking_record');
    assert.strictEqual(api.uiSeg.style.display, 'none', 'speaking_record AI 模式下基础 4 格必须隐藏');
    assert.notStrictEqual(api.uiAiModeSeg.style.display, 'none', 'speaking_record AI 模式下双按钮必须可见');
    assert.strictEqual(api.uiAiSmartPill.textContent, '智能模式', 'speaking_record 页智能模式文案必须简洁为「智能模式」');
    assert.ok(!api.uiAiSmartPill.textContent.includes('仅看参考'), 'speaking_record 页不得显示「仅看参考」');
    assert.strictEqual(api.uiRowRecWarn.style.display, 'none', 'AI 模式下直接写分风险条必须隐藏');
    if (api.uiSettingsRecWarn) {
      assert.strictEqual(api.uiSettingsRecWarn.style.display, 'none', 'AI 模式下设置内风险条必须隐藏');
    }

    // 2) objective_choice 页 + AI 模式
    main.innerHTML = '';
    main.appendChild(h('div', { class: 'questions--question single-choice--wrap' }, [
      h('span', { text: '1. Choose one.' }),
      h('div', { class: 'single-choice--options' }, [
        h('div', { class: 'single-choice--option', role: 'radio', text: 'A. yes' }),
        h('div', { class: 'single-choice--option', role: 'radio', text: 'B. no' })
      ])
    ]));
    api.syncWorkModeUI();
    api.refreshProfileBar();
    assert.strictEqual(api.detectPageProfile().pageKind, 'objective_choice');
    assert.strictEqual(api.uiSeg.style.display, 'none', 'objective_choice AI 模式下基础 4 格必须隐藏');
    assert.notStrictEqual(api.uiAiModeSeg.style.display, 'none', 'objective_choice AI 模式下双按钮必须可见');

    // 3) video_course 页 + AI 模式
    main.innerHTML = '';
    main.appendChild(h('div', { class: 'ucp-video-box', rect: { width: 400, height: 240 } }, [
      h('video', { src: 'https://ucontent.unipus.cn/v.mp4' })
    ]));
    api.syncWorkModeUI();
    api.refreshProfileBar();
    assert.strictEqual(api.detectPageProfile().pageKind, 'video_course');
    assert.strictEqual(api.uiSeg.style.display, 'none', 'video_course AI 模式下基础 4 格必须隐藏');
    assert.notStrictEqual(api.uiAiModeSeg.style.display, 'none', 'video_course AI 模式下双按钮必须可见');

    // 4) loading 页 + AI 模式
    main.innerHTML = '';
    api.syncWorkModeUI();
    api.refreshProfileBar();
    assert.strictEqual(api.detectPageProfile().pageKind, 'loading');
    assert.strictEqual(api.uiSeg.style.display, 'none', 'loading AI 模式下基础 4 格必须隐藏');
    assert.notStrictEqual(api.uiAiModeSeg.style.display, 'none', 'loading AI 模式下双按钮必须可见');

    // 5) 切回基础模式（在 speaking_record 页）：基础 4 格与风险条显示、uiAiModeSeg 隐藏
    main.appendChild(h('div', { class: 'sentencesToRead--item' }, [
      h('span', { text: 'Back to basic mode sentence.' })
    ]));
    api.setWorkMode('basic');
    api.syncWorkModeUI();
    api.refreshProfileBar();
    assert.notStrictEqual(api.uiSeg.style.display, 'none', '基础模式下基础 4 格应正常显示');
    assert.strictEqual(api.uiAiModeSeg.style.display, 'none', '基础模式下 uiAiModeSeg 必须隐藏');
    assert.strictEqual(api.uiRowRecWarn.style.display, 'flex', '基础模式 + 直接写分时风险条应显示');
  } finally {
    cleanup();
  }
});

// 15. background.js extractUsageCacheStats 缓存命中与多模型口径兼容
test('15.bg_usage_cache_stats: 占位0不短路、OpenAI/DeepSeek/Responses/Gemini/Anthropic 多口径兼容', () => {
  const { exportsObj } = loadBackgroundSandbox();
  const extract = exportsObj.extractUsageCacheStats;

  // 1) prompt_tokens_details.cached_tokens: 0 不短路 prompt_cache_hit_tokens: 256
  const zeroPlaceholder = extract({
    usage: {
      prompt_tokens: 1000,
      completion_tokens: 100,
      total_tokens: 1100,
      prompt_tokens_details: { cached_tokens: 0 },
      prompt_cache_hit_tokens: 256
    }
  });
  assert.deepStrictEqual(plain(zeroPlaceholder), {
    promptTokens: 1000,
    completionTokens: 100,
    totalTokens: 1100,
    cachedTokens: 256,
    cacheHitRate: 26
  });

  // 2) OpenAI Chat Completions prompt_tokens_details.cached_tokens（不重复累加进 promptTokens）
  const openaiChat = extract({
    usage: {
      prompt_tokens: 800,
      completion_tokens: 120,
      prompt_tokens_details: { cached_tokens: 400 }
    }
  });
  assert.deepStrictEqual(plain(openaiChat), {
    promptTokens: 800,
    completionTokens: 120,
    totalTokens: 920,
    cachedTokens: 400,
    cacheHitRate: 50
  });

  // 3) OpenAI Responses API input_tokens_details.cached_tokens + output_tokens
  const responsesApi = extract({
    usage: {
      input_tokens: 500,
      output_tokens: 80,
      input_tokens_details: { cached_tokens: 250 }
    }
  });
  assert.deepStrictEqual(plain(responsesApi), {
    promptTokens: 500,
    completionTokens: 80,
    totalTokens: 580,
    cachedTokens: 250,
    cacheHitRate: 50
  });

  // 4) Gemini cached_content_token_count / usageMetadata 驼峰与蛇形字段
  const geminiSnake = extract({
    usage: {
      promptTokenCount: 1000,
      candidatesTokenCount: 200,
      totalTokenCount: 1200,
      cached_content_token_count: 300
    }
  });
  assert.deepStrictEqual(plain(geminiSnake), {
    promptTokens: 1000,
    completionTokens: 200,
    totalTokens: 1200,
    cachedTokens: 300,
    cacheHitRate: 30
  });
  const geminiCamel = extract({
    usageMetadata: {
      promptTokenCount: 600,
      candidatesTokenCount: 60,
      totalTokenCount: 660,
      cachedContentTokenCount: 300
    }
  });
  assert.deepStrictEqual(plain(geminiCamel), {
    promptTokens: 600,
    completionTokens: 60,
    totalTokens: 660,
    cachedTokens: 300,
    cacheHitRate: 50
  });

  // 5) 顶层直接传入 usage 对象且含 cached_tokens
  const topLevelCached = extract({
    prompt_tokens: 400,
    completion_tokens: 50,
    cached_tokens: 100
  });
  assert.deepStrictEqual(plain(topLevelCached), {
    promptTokens: 400,
    completionTokens: 50,
    totalTokens: 450,
    cachedTokens: 100,
    cacheHitRate: 25
  });

  // 6) Anthropic 原生口径：input_tokens + cache_read_input_tokens + cache_creation_input_tokens
  const anthropicNative = extract({
    usage: {
      input_tokens: 100,
      output_tokens: 40,
      cache_read_input_tokens: 200,
      cache_creation_input_tokens: 50
    }
  });
  assert.deepStrictEqual(plain(anthropicNative), {
    promptTokens: 350,
    completionTokens: 40,
    totalTokens: 390,
    cachedTokens: 200,
    cacheHitRate: 57
  });

  // 7) 占位 0 + cache_read_input_tokens 与 prompt_tokens 并存时不重复相加 promptTokens
  const proxyWithPromptTokens = extract({
    usage: {
      prompt_tokens: 1000,
      completion_tokens: 100,
      prompt_tokens_details: { cached_tokens: 0 },
      cache_read_input_tokens: 500
    }
  });
  assert.deepStrictEqual(plain(proxyWithPromptTokens), {
    promptTokens: 1000,
    completionTokens: 100,
    totalTokens: 1100,
    cachedTokens: 500,
    cacheHitRate: 50
  });

  assert.strictEqual(extract({}), null, '无 usage 字段时应返回 null');
});

// 16. 复合多页无提交按钮简答题（如 1/2 左右分屏 4 个 textarea + 外部 .up-down .ant-btn.next）：提取、填入、不误报失败并自动翻页
test('16.short_answer_multipage_nosubmit: 1/2 无提交按钮分屏简答题完整提取、填入、识别外部翻页钮并自动翻页', async () => {
  let nextClicked = false;
  const sb = loadContentSandbox({
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g72/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true,
          configured: true,
          hostGranted: true,
          model: 'test-model',
          originPattern: 'https://api.example.com/*',
          exactOrigin: 'https://api.example.com',
          serviceSig: 'svc:' + 'b'.repeat(64),
          configStamp: 'v1'
        };
      }
      if (msg.type === 'AI_CHAT') {
        return {
          ok: true,
          taskType: 'short_answer',
          structured: {
            drafts: [
              { index: 1, draft: 'Air travel is faster and saves time; trains are slower and less convenient for long trips.' },
              { index: 2, draft: 'Flying is fast, comfortable on long routes, and offers frequent direct flights.' },
              { index: 3, draft: 'Trains are affordable and scenic; flying has long security queues.' },
              { index: 4, draft: 'Air travel helps in emergencies, while trains are cheaper, relaxed, and closer to city centers.' }
            ]
          },
          rawText: '{}'
        };
      }
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: [] };
      if (msg.type === 'EVAL') return { ok: true, value: JSON.stringify({ ok: true }) };
      return { ok: true };
    }
  });
  const { h, doc, api, cleanup } = sb;
  try {
    const rootCont = h('div', { id: 'rootContainer' });
    const upDown = h('div', { class: 'up-down' });
    const prevBtn = h('button', { type: 'button', class: 'ant-btn prev ant-btn-primary', rect: { left: 100, top: 10, width: 40, height: 24 } });
    const nextBtn = h('button', { type: 'button', class: 'ant-btn next', rect: { left: 100, top: 760, width: 40, height: 24 } });
    nextBtn.addEventListener('click', () => { nextClicked = true; });
    upDown.appendChild(prevBtn);
    upDown.appendChild(nextBtn);

    const lr = h('div', { class: 'pclayout--main-lr-ucaVP' });
    const leftPane = h('div', { class: 'undefined left' }, [
      h('div', { class: 'questions--combinationWrap-2HUEr' }, [
        h('div', { class: 'questions--component-1ii4T' }, [
          h('div', { class: 'html-view', text: 'Question: Do you prefer to travel by air or by train?\nA: travel by air\nB: travel by train' })
        ])
      ])
    ]);
    const stems = [
      '1. You prefer A. Write down two advantages of A and two disadvantages of B.',
      '2. You prefer A. Write down three advantages of A.',
      '3. You prefer B. Write down two advantages of B and one disadvantage of A.',
      '4. You prefer B. Write down one advantage of A and three advantages of B.'
    ];
    const tas = [];
    const qWrap = h('div', { class: 'questions--questionDefault-2XLzl' });
    stems.forEach((st) => {
      const ta = h('textarea', { class: 'writing--textarea-36VPs scoopFill_textarea', placeholder: '请输入...' });
      tas.push(ta);
      qWrap.appendChild(h('div', { class: 'questions--questionDefault-2XLzl undefined' }, [
        h('div', { text: st }),
        h('div', { class: 'writing--half-bottom-i_rMd' }, [
          h('div', { class: 'writing--writing-margin-bshnP' }, [ta])
        ])
      ]));
    });
    const rightPane = h('div', { id: 'mainLrRight', class: 'undefined right' }, [
      h('div', { class: 'questions' }, [
        h('div', { class: 'questions--question-3Yw9p' }, [qWrap])
      ])
    ]);
    lr.appendChild(leftPane);
    lr.appendChild(rightPane);

    const mainContent = h('div', { class: 'mainContent-3AqDp' }, [
      h('div', { class: 'backward-3Azjb' }, [lr]),
      h('div', { class: 'pclayout--submitContainer-3wB2J' }),
      h('div', { id: 'directionPanel', class: 'pclayout--directionPanel-hiMW-' }, [
        h('div', { class: 'pclayout--step-fDVTV', text: '1/2' })
      ])
    ]);
    rootCont.appendChild(upDown);
    rootCont.appendChild(mainContent);
    doc.body.appendChild(rootCont);

    await api.boot();
    api.setWorkMode('ai');
    api.setAiActionMode('smart');
    api.setAutoNext(true);

    // 1) 准确识别为 4 题主观简答题
    const prof = api.detectPageProfile();
    assert.strictEqual(prof.pageKind, 'short_answer');
    assert.strictEqual(prof.subCount, 4);

    // 2) 准确提取左栏主题干与右栏 4 道小题
    const payload = api.extractPageForAi('short_answer');
    assert.ok(payload.question.includes('travel by air or by train'), '应提取左栏共享题干');
    assert.strictEqual(payload.items.length, 4, '应提取右栏 4 道小题');
    assert.ok(payload.items[0].text.includes('two advantages of A'));
    assert.ok(payload.items[3].text.includes('three advantages of B'));

    // 3) 准确找到位于 .pclayout 外部 #rootContainer > .up-down 的下一页按钮
    const foundNext = api.findSpeakingOpenNextBtn();
    assert.strictEqual(foundNext, nextBtn, '必须定位到 .pclayout 外部的 .up-down > button.ant-btn.next');

    // 4) 无提交按钮的 1/2 页执行主流程：4 框均成功填入、返回 true、且自动点击下一页按钮翻至 2/2
    const ok = await api.runAiFlowFromMainBtn('short_answer', true);
    assert.strictEqual(ok, true, '1/2 无提交按钮多页简答题填入后必须返回 true 而非报未找到提交按钮');
    assert.ok(tas.every((ta) => String(ta.value || '').trim().length > 10), '4 个 textarea 必须全部填入草稿');
    assert.strictEqual(nextClicked, true, '开启连做后应自动点击外部 .ant-btn.next 翻至 2/2');
  } finally {
    cleanup();
  }
});

// 17. v3.5.1 提交确认三态边界：无关 HTTP 200 不判成功、按钮消失无回执无强结果停在待核对、4 题无提交页仅 1 条草稿停在待核对
test('17.submit_confirm_three_states: 无关200不判成功、按钮消失无结果停在待核对、4题无提交页仅1草稿停在待核对', async () => {
  let curReceipts = [];
  const sb = loadContentSandbox({
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1'
        };
      }
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: curReceipts };
      return { ok: true };
    }
  });
  const { h, doc, api, localStore, cleanup } = sb;
  try {
    await api.boot();

    // 1) 仅有无关 HTTP 200（isSubmitLike: false）时绝不判成功
    curReceipts = [{ isSubmitLike: false, ok: true, statusCode: 200, path: '/api/other/update', t: Date.now() }];
    const submitBtn1 = h('button', { type: 'button', text: '提交' });
    doc.body.appendChild(submitBtn1);
    const okNoiseOnly = await api.submitAiPage(submitBtn1, 'objective_choice');
    assert.strictEqual(okNoiseOnly, false, '仅有无关 HTTP 200 不得判提交成功');
    assert.ok(api.getStepText().includes('待核对'), '仅有无关 HTTP 200 应停在待核对');

    // 2) 提交按钮消失但无复习态/分数且无提交回执 -> 停在待核对
    curReceipts = [];
    submitBtn1.addEventListener('click', () => {
      if (submitBtn1.parentNode) submitBtn1.parentNode.removeChild(submitBtn1);
    });
    const okBtnGone = await api.submitAiPage(submitBtn1, 'objective_choice');
    assert.strictEqual(okBtnGone, false, '提交按钮消失但无复习态/分数且无提交回执时必须停在待核对');
    assert.ok(api.getStepText().includes('待核对') && api.getStepText().includes('提交按钮已隐藏'), '应提示按钮已隐藏并停在待核对');

    // 3) 4 题无提交页仅新写入 1 条草稿且无保存回执 -> 停在待核对
    doc.body.innerHTML = '';
    const main = h('div', { class: 'pclayout--main' });
    for (let i = 1; i <= 4; i++) {
      main.appendChild(h('textarea', { class: 'writing--textarea scoopFill_textarea', value: 'draft ' + i }));
    }
    doc.body.appendChild(main);
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu1' }));
    const emptyDraftSnap = api.captureAutoSavedDraftSnapshot();
    localStore.setItem('course-v1:Test+T1+2025-stu1-userstate.u1g1', JSON.stringify({
      p_1: { c_1: 'only-one-saved' }
    }));
    const okPartialDraft = await api.submitAiPage(null, 'short_answer', { expectedCount: 4, appliedCount: 4, preDraftSnap: emptyDraftSnap });
    assert.strictEqual(okPartialDraft, false, '4 题无提交页仅 1 条新草稿且无保存回执必须停在待核对');
    assert.ok(api.getStepText().includes('待核对') && api.getStepText().includes('1/4'), '应明确提示仅检出 1/4 题新草稿并停在待核对');

    // 即使本地 4 条草稿齐全，末页仍需平台确认。
    localStore.setItem('course-v1:Test+T1+2025-stu1-userstate.u1g1', JSON.stringify({
      p_1: { c_1: 'd1', c_2: 'd2', c_3: 'd3', c_4: 'd4' }
    }));
    const okAllDrafts = await api.submitAiPage(null, 'short_answer', { expectedCount: 4, appliedCount: 4, preDraftSnap: emptyDraftSnap });
    assert.strictEqual(okAllDrafts, false);
    assert.match(api.getStepText(), /待核对.*草稿 4\/4.*回执/);
  } finally {
    cleanup();
  }
});

// 18. v3.5.1 同页换题临时展示失效（天气→乐器）+ 题干分数 1/2 vs 1/3 算出不同哈希
test('18.session_display_and_fraction_stem: 同页换题临时展示立即失效，题干分数1/2与1/3保留且哈希不同', async () => {
  let topicMode = 'weather';
  const sb = loadContentSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1'
        };
      }
      if (msg.type === 'AI_CHAT') {
        return {
          ok: true,
          taskType: 'speaking_open',
          structured: { answer: topicMode === 'weather' ? 'Weather answer: Sunny days make me happy.' : 'Instrument answer: Piano is great.' }
        };
      }
      return { ok: true };
    }
  });
  const { h, doc, api, cleanup } = sb;
  try {
    await api.boot();
    const main = h('div', { class: 'pclayout--main' });
    const qText = h('div', { class: 'individual-presentation--_text', text: 'Describe your favorite weather in your hometown.' });
    main.appendChild(h('div', { class: 'individual-presentation' }, [qText]));
    doc.body.appendChild(main);

    const res1 = await api.runAiAssist('speaking_open');
    assert.ok(res1 && res1.ok);
    api.aiResultCache.clear();
    api.renderAiCardState({ pageKind: 'speaking_open', modeLabel: '口语', kind: 'ai_speaking' });
    const ta1 = api.uiAiBody.querySelector('textarea');
    assert.ok(ta1 && ta1.value.includes('Weather answer'), '同题面下即使无持久缓存仍可通过临时会话状态展示');

    // 同页同 URL/pageStep 下把题面从天气换成乐器 -> 旧临时展示必须失效
    topicMode = 'instrument';
    qText.textContent = 'Describe a musical instrument you would like to learn.';
    api.renderAiCardState({ pageKind: 'speaking_open', modeLabel: '口语', kind: 'ai_speaking' });
    const ta2 = api.uiAiBody.querySelector('textarea');
    assert.strictEqual(ta2, null, '同页换题后旧临时展示结果必须立即失效，绝不串出旧天气答案');
    assert.strictEqual(api.getAiSessionDisplayEntry(), null, '失效后应清空过期的 aiSessionDisplayEntry');

    // 题干分数 1/2 vs 1/3 保留，且 DOM 中的页码节点 (.pclayout--step) 在提取阶段被剥离
    const stemWrap1 = h('div', {}, [
      h('span', { text: '1. What fraction equals 1/2 of the pie?' }),
      h('div', { class: 'pclayout--step', text: '1/2' })
    ]);
    const stemWrap2 = h('div', {}, [
      h('span', { text: '1. What fraction equals 1/3 of the pie?' }),
      h('div', { class: 'pclayout--step', text: '1/2' })
    ]);
    const clean1 = api.cleanExtractText(stemWrap1);
    const clean2 = api.cleanExtractText(stemWrap2);
    assert.ok(clean1.includes('1/2') && !clean1.endsWith('1/2 1/2'), '提取阶段应剥离 .pclayout--step 页码节点而保留题干分数 1/2');
    assert.ok(clean2.includes('1/3'), '提取阶段应保留题干分数 1/3');

    const hHalf = api.buildAiContentHash('objective_choice', {
      items: [{ index: 1, stem: clean1, options: ['A. 0.5', 'B. 0.33'] }]
    });
    const hThird = api.buildAiContentHash('objective_choice', {
      items: [{ index: 1, stem: clean2, options: ['A. 0.5', 'B. 0.33'] }]
    });
    assert.notStrictEqual(hHalf, hThird, '题干分数 1/2 与 1/3 必须算出不同缓存哈希');
  } finally {
    cleanup();
  }
});

// 19. v3.5.1 纠错选优严格按真实有效覆盖数优先 + 前后端共用严格判断题规则
test('19.repair_coverage_and_strict_tf_rules: 有效覆盖数优先防重试降级；普通二选一拒True；No/Yes绝不反显', async () => {
  // 1) 纠错选优：首轮 2 题有效（虽截断）vs 重试第 2 题给出普通二选一无效 True（仅 1 题有效，即使非截断且无 finish_reason=length）-> 必须保留首轮
  let round = 0;
  const bg = loadBackgroundSandbox({
    fetch: async () => {
      round++;
      if (round === 1) {
        return new MockResponse({
          choices: [{
            finish_reason: 'length',
            message: { content: JSON.stringify({ answers: [{ index: 1, choice: 'A' }, { index: 2, choice: 'B' }] }) }
          }]
        });
      }
      return new MockResponse({
        choices: [{
          finish_reason: 'stop',
          message: { content: JSON.stringify({ answers: [{ index: 1, choice: 'A' }, { index: 2, choice: 'True' }] }) }
        }]
      });
    }
  });
  const saved = await bg.exportsObj.saveAiConfig({ baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini' }, false);
  const payload = {
    items: [
      { index: 1, options: ['A. Apple', 'B. Banana'] },
      { index: 2, options: ['A. Cat', 'B. Dog'] }
    ]
  };
  const chatRes = await bg.exportsObj.handleAiChat({
    taskType: 'objective_choice',
    configStamp: saved.revision,
    payload
  }, { id: 'ext-test-id', tab: { id: 1, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } });
  assert.strictEqual(chatRes.ok, true);
  assert.strictEqual(chatRes.repaired, false, '重试有效覆盖数从 2 降为 1 时必须保留首轮不降级');
  assert.strictEqual(chatRes.structured.answers[1].choice, 'B');

  // 直接校验 isBetterRepairCandidate：即使重试非截断告警更少，只要 coveredCount 更小就绝不采纳
  assert.strictEqual(
    bg.exportsObj.isBetterRepairCandidate(
      { valid: true, coveredCount: 2, nonTruncatedErrorCount: 1, isTruncated: true },
      { valid: true, coveredCount: 1, nonTruncatedErrorCount: 0, isTruncated: false },
      false,
      true
    ),
    false,
    'coveredCount 下降时即使重试告警更少且无截断也绝不能替代首轮'
  );

  // 2) 后端严格判断题规则：Apple/Banana 返回 True 判无效；No/Yes 返回 True 判有效
  assert.strictEqual(bg.exportsObj.isTrueFalseOptionSet(['A. Apple', 'B. Banana']), false);
  assert.strictEqual(bg.exportsObj.isTrueFalseOptionSet(['A. No', 'B. Yes']), true);
  const invalidApple = bg.exportsObj.inspectAnswerCompleteness(
    { answers: [{ index: 1, choice: 'True' }] },
    'objective_choice',
    { items: [{ index: 1, options: ['A. Apple', 'B. Banana'] }] }
  );
  assert.ok(invalidApple.length > 0 && invalidApple[0].includes('非判断题'), '普通二选一返回 True 必须判无效');
  assert.strictEqual(
    bg.exportsObj.countCoveredTargets(
      { answers: [{ index: 1, choice: 'True' }] },
      'objective_choice',
      { items: [{ index: 1, options: ['A. Apple', 'B. Banana'] }] }
    ),
    0,
    '普通二选一返回 True 不得计入有效覆盖题数'
  );

  // 3) 前端严格判断题规则：Apple/Banana 拒 True；["A. No", "B. Yes"] 返回 True 准确显示 Yes 而非 No
  const ct = loadContentSandbox();
  try {
    assert.strictEqual(ct.api.isTrueFalseOptionSet(['A. Apple', 'B. Banana']), false);
    assert.strictEqual(ct.api.isTrueFalseOptionSet(['A. No', 'B. Yes']), true);
    assert.deepStrictEqual(
      plain(ct.api.resolveChoiceOptionDisplayText('True', { options: ['A. Apple', 'B. Banana'] })),
      { text: '', matched: false },
      '普通二选一收到 True 严禁误映射第一项'
    );
    assert.strictEqual(ct.api.normalizeChoiceToken('True', 2, ['A. Apple', 'B. Banana']), '');
    assert.deepStrictEqual(
      plain(ct.api.resolveChoiceOptionDisplayText('True', { options: ['A. No', 'B. Yes'] })),
      { text: 'Yes', matched: true },
      '["A. No", "B. Yes"] 收到 True 必须准确匹配 Yes 而非反显 No'
    );
    assert.strictEqual(ct.api.normalizeChoiceToken('True', 2, ['A. No', 'B. Yes']), 'True');

    const box = ct.doc.createElement('div');
    ct.api.renderAiResult(box, 'objective_choice', {
      ok: true,
      structured: { answers: [{ index: 1, choice: 'True', reason: 'tf' }] }
    }, {
      itemsSnapshot: [{ index: 1, stem: 'Q1', options: ['A. No', 'B. Yes'] }]
    });
    assert.ok(box.textContent.includes('Yes') && !box.textContent.includes('No'), '结果卡必须准确显示 Yes 且绝不反显 No');
  } finally {
    ct.cleanup();
  }
});

// 20. v3.5.1 材料状态分级（heading_only / missing）与无文字题图、缺听力提醒并拦截自动提交
test('20.material_status_heading_only_and_images: 空Transcript标题判heading_only且与无文字题图均在结果卡提醒并拦停自动提交', async () => {
  let chatCalls = 0;
  const sb = loadContentSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1'
        };
      }
      if (msg.type === 'AI_CHAT') {
        chatCalls++;
        return { ok: true, taskType: 'objective_choice', structured: { answers: [{ index: 1, choice: 'A' }] } };
      }
      return { ok: true };
    }
  });
  const { h, doc, api, cleanup } = sb;
  try {
    await api.boot();
    const main = h('div', { class: 'pclayout--main' });
    const audioEl = h('audio', { src: 'https://ucontent.unipus.cn/listen.mp3' });
    const emptyTr = h('div', { class: 'listening-transcript', text: 'Transcript:' });
    const blk = h('div', { class: 'questions--question single-choice--wrap' }, [
      h('span', { text: '1. What does the speaker mean?' }),
      h('div', { class: 'single-choice--options' }, [
        h('div', { class: 'single-choice--option', role: 'radio', text: 'A. Agree' }),
        h('div', { class: 'single-choice--option', role: 'radio', text: 'B. Disagree' })
      ])
    ]);
    main.appendChild(audioEl);
    main.appendChild(emptyTr);
    main.appendChild(blk);
    doc.body.appendChild(main);

    const payloadHeadingOnly = api.extractPageForAi('objective_choice');
    assert.strictEqual(payloadHeadingOnly.materialStatus.listening, 'heading_only', '仅有 Transcript 标题无正文必须判为 heading_only');
    assert.ok(payloadHeadingOnly.missingMaterials.some((m) => m.includes('标题但正文为空')), 'heading_only 必须给出缺正文提示');

    const box1 = doc.createElement('div');
    api.renderAiResult(box1, 'objective_choice', {
      ok: true,
      structured: { answers: [{ index: 1, choice: 'A' }] }
    }, {
      materialStatus: payloadHeadingOnly.materialStatus,
      missingMaterials: payloadHeadingOnly.missingMaterials
    });
    assert.ok(box1.querySelector('.uh-ai-warn-box'), 'heading_only 必须在结果卡展示 .uh-ai-warn-box 提醒');

    const autoResHeadingOnly = await api.runAiAssist('objective_choice', { autoAction: 'submit' });
    assert.strictEqual(chatCalls, 1);
    assert.strictEqual(autoResHeadingOnly, null, 'heading_only 自动提交必须被拦截');
    assert.ok(api.getStepText().includes('待人工核对'), 'heading_only 拦截后必须停在待人工核对');

    // 场景 2：移除音频与空 Transcript，保留无文字说明题图 -> images: 'missing'
    audioEl.remove();
    emptyTr.remove();
    main.appendChild(h('img', { src: 'https://ucontent.unipus.cn/diagram.png', rect: { width: 160, height: 120 } }));
    const payloadImg = api.extractPageForAi('objective_choice');
    assert.strictEqual(payloadImg.materialStatus.listening, 'none');
    assert.strictEqual(payloadImg.materialStatus.images, 'missing', '无文字说明题图必须判为 images: missing');
    assert.strictEqual(payloadImg.materialStatus.uncaptionedImgCount, 1);

    const box2 = doc.createElement('div');
    api.renderAiResult(box2, 'objective_choice', {
      ok: true,
      structured: { answers: [{ index: 1, choice: 'A' }] }
    }, {
      materialStatus: payloadImg.materialStatus,
      missingMaterials: payloadImg.missingMaterials
    });
    assert.ok(box2.querySelector('.uh-ai-warn-box') && box2.textContent.includes('无文字说明的图片'), '无文字题图必须在结果卡提醒');

    api.aiResultCache.clear();
    const autoResImg = await api.runAiAssist('objective_choice', { autoAction: 'submit' });
    assert.strictEqual(autoResImg, null, '存在无文字题图时自动提交必须被拦截');
  } finally {
    cleanup();
  }
});

// 21. v3.5.1 设置页保存乐观锁（CONFIG_CONFLICT 防旧页覆盖新密钥）
test('21.config_optimistic_lock: 旧页携带过期 expectedRevision 被 SET_AI_CONFIG 拒绝且不覆盖新密钥', async () => {
  const bg = loadBackgroundSandbox();
  const extSender = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/ai-settings.html' };
  const sendBgMsg = (msg) => new Promise((resolve) => {
    bg.listeners.onMessage(msg, extSender, resolve);
  });

  // 1) 页 A 保存第 1 份配置 -> revision = 1
  const save1 = await sendBgMsg({
    type: 'SET_AI_CONFIG',
    config: { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-old-secret-1111', model: 'gpt-4o-mini' }
  });
  assert.strictEqual(save1.ok, true);
  assert.strictEqual(save1.revision, 1);

  // 2) 页 B 加载读取到 revision = 1；随后页 A 保存新密钥 -> revision = 2
  const getB = await sendBgMsg({ type: 'GET_AI_CONFIG' });
  assert.strictEqual(getB.revision, 1);
  const save2 = await sendBgMsg({
    type: 'SET_AI_CONFIG',
    expectedRevision: 1,
    config: { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-new-secret-2222', model: 'gpt-4o' }
  });
  assert.strictEqual(save2.ok, true);
  assert.strictEqual(save2.revision, 2);

  // 3) 旧页 B 携带过期的 expectedRevision: 1 尝试保存旧密钥 -> 必须返回 CONFIG_CONFLICT 且绝不写回旧密钥
  const staleSave = await sendBgMsg({
    type: 'SET_AI_CONFIG',
    expectedRevision: 1,
    config: { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-old-secret-1111', model: 'gpt-4o-mini' }
  });
  assert.strictEqual(staleSave.ok, false);
  assert.strictEqual(staleSave.code, 'CONFIG_CONFLICT');
  assert.strictEqual(staleSave.currentRevision, 2);

  const curCfg = await bg.exportsObj.loadAiConfig();
  assert.strictEqual(curCfg.apiKey, 'sk-new-secret-2222', '冲突拒绝后后台必须保持新密钥不被旧页覆盖');
  assert.strictEqual(curCfg.model, 'gpt-4o');

  // 4) ai-settings.js 端到端验证：携带 loadedRevision 并在收到 CONFIG_CONFLICT 时报错
  const sbSet = loadAiSettingsSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, revision: 1,
          baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', keyMask: 'sk-****1111'
        };
      }
      if (msg.type === 'GET_THEME_PREF') return { ok: true, theme: 'light' };
      if (msg.type === 'SET_AI_CONFIG') {
        return { ok: false, code: 'CONFIG_CONFLICT', currentRevision: 2, err: '配置已在其他页面被修改或清空，请刷新当前设置页后再保存' };
      }
      return { ok: true };
    }
  });
  await new Promise((r) => setTimeout(r, 20));
  sbSet.elements.inputApiKey.value = 'sk-stale-tab-key';
  sbSet.elements.btnSave.click();
  await new Promise((r) => setTimeout(r, 20));
  const saveReq = sbSet.sentMessages.find((m) => m.type === 'SET_AI_CONFIG');
  assert.ok(saveReq && saveReq.expectedRevision === 1, 'ai-settings.js 保存请求必须携带 loadedRevision=1');
  assert.ok(sbSet.elements.statusBox.textContent.includes('其他页面'), '收到 CONFIG_CONFLICT 时必须在状态框明确提示冲突');
});

// 22. v3.5.1 归档持久化清空世代号防复活
test('22.archive_clear_epoch_anti_resurrection: 清空后迟到旧快照（旧epoch或ts<=clearedAt）被拒收不复活，新记录正常写入', async () => {
  const bg = loadBackgroundSandbox();
  const extSender = { id: 'ext-test-id', tab: { id: 1, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } };
  const sendBgMsg = (msg) => new Promise((resolve) => {
    bg.listeners.onMessage(msg, extSender, resolve);
  });

  // 1) 清空前写入旧记录
  const initWrite = await bg.exportsObj.saveArchiveBucket('chat', [{ id: 'c_old', ts: 1000, role: 'user', content: 'old question' }]);
  assert.strictEqual(initWrite.ok, true);
  const oldEpoch = initWrite.epoch;

  // 2) 执行清空：epoch 递增，记录 clearedAt
  const clearRes = await bg.exportsObj.saveArchiveBucket('chat', [], { clear: true });
  assert.strictEqual(clearRes.ok, true);
  assert.strictEqual(clearRes.epoch, oldEpoch + 1);
  assert.ok(clearRes.clearedAt > 0);
  assert.deepStrictEqual(plain(await bg.exportsObj.loadArchiveBucket('chat')), []);

  // 3) 模拟旧标签页携带过期 epoch 迟到写入 -> 拒收且不复活
  const staleByEpoch = await sendBgMsg({
    type: 'SAVE_ARCHIVE_DATA',
    bucket: 'chat',
    epoch: oldEpoch,
    items: [{ id: 'c_resurrect_1', ts: clearRes.clearedAt + 5000, role: 'user', content: 'zombie by old epoch' }]
  });
  assert.strictEqual(staleByEpoch.ok, true);
  assert.strictEqual(staleByEpoch.staleIgnored, true);
  assert.deepStrictEqual(plain(await bg.exportsObj.loadArchiveBucket('chat')), [], '旧 epoch 快照绝不能复活已清空归档');

  // 4) 模拟未传 epoch 但条目时间戳 <= clearedAt 的迟到快照 -> 过滤丢弃不复活
  const staleByTs = await bg.exportsObj.saveArchiveBucket('chat', [
    { id: 'c_resurrect_2', ts: clearRes.clearedAt, role: 'user', content: 'zombie by old ts' }
  ]);
  assert.strictEqual(staleByTs.ok, true);
  assert.deepStrictEqual(plain(await bg.exportsObj.loadArchiveBucket('chat')), [], 'ts <= clearedAt 的旧条目绝不能复活');

  // 5) 清空后的新记录（新 epoch 且 ts > clearedAt）正常写入
  const newTs = clearRes.clearedAt + 100;
  const freshWrite = await sendBgMsg({
    type: 'SAVE_ARCHIVE_DATA',
    bucket: 'chat',
    epoch: clearRes.epoch,
    items: [{ id: 'c_fresh', ts: newTs, role: 'user', content: 'fresh question after clear' }]
  });
  assert.strictEqual(freshWrite.ok, true);
  assert.strictEqual(freshWrite.count, 1);
  const loaded = await sendBgMsg({ type: 'LOAD_ARCHIVE_DATA', bucket: 'chat' });
  assert.strictEqual(loaded.ok, true);
  assert.strictEqual(loaded.epoch, clearRes.epoch);
  assert.strictEqual(loaded.items.length, 1);
  assert.strictEqual(loaded.items[0].id, 'c_fresh');
});

// 23. v3.5.1 截图拒绝回退 document.body & 无障碍树限定题区子树采集
test('23.screenshot_and_ax_subtree: 无题区容器截图直接返回空串不回退body；getCompactAxTree仅采集题区子树', async () => {
  // 1) content.js captureSetOfMarkScreenshot：无明确题区容器时直接返回 ''，不发 CDP_ATTACH / CDP_SCREENSHOT
  const ct = loadContentSandbox();
  try {
    ct.doc.body.appendChild(ct.h('div', { class: 'plain-wrapper', rect: { width: 800, height: 600 }, text: 'not a quiz container' }));
    const shotNoContainer = await ct.api.captureSetOfMarkScreenshot([{ id: 'C1', el: ct.doc.body }]);
    assert.strictEqual(shotNoContainer, '', '无明确题区容器时绝不能回退 document.body，必须直接返回空串');
    assert.strictEqual(
      ct.runtimeCalls.some((m) => m.type === 'CDP_ATTACH' || m.type === 'CDP_SCREENSHOT'),
      false,
      '无明确题区容器时不得触发 CDP_ATTACH 或 CDP_SCREENSHOT'
    );
  } finally {
    ct.cleanup();
  }

  // 2) background.js getCompactAxTree：无题区容器返回 []，不调用 getPartialAXTree / getFullAXTree
  const bgNoQuiz = loadBackgroundSandbox({
    onDebugger: (method) => {
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelector') return { nodeId: 0 };
      return {};
    }
  });
  const axEmpty = await bgNoQuiz.exportsObj.getCompactAxTree(1);
  assert.deepStrictEqual(plain(axEmpty), [], '无明确题区容器时 getCompactAxTree 必须直接返回空数组');
  assert.strictEqual(
    bgNoQuiz.debuggerCalls.some((c) => c.method === 'Accessibility.getPartialAXTree' || c.method === 'Accessibility.getFullAXTree'),
    false,
    '无题区容器时不得调用 getPartialAXTree 或 getFullAXTree'
  );

  // 3) background.js getCompactAxTree：命中题区容器时调用 Accessibility.getPartialAXTree 采集题区子树而非抓全页
  const bgWithQuiz = loadBackgroundSandbox({
    onDebugger: (method, params) => {
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelector') {
        if (params && params.selector && params.selector.includes('pclayout--main')) return { nodeId: 42 };
        return { nodeId: 0 };
      }
      if (method === 'Accessibility.getPartialAXTree') {
        return {
          nodes: [
            { nodeId: 'ax1', backendDOMNodeId: 100, role: { value: 'generic' }, name: { value: '' } },
            { nodeId: 'ax2', backendDOMNodeId: 101, role: { value: 'textbox' }, name: { value: 'Answer input' }, value: { value: '' } }
          ]
        };
      }
      return {};
    }
  });
  const axItems = await bgWithQuiz.exportsObj.getCompactAxTree(1);
  assert.strictEqual(axItems.length, 1);
  assert.strictEqual(axItems[0].role, 'textbox');
  assert.strictEqual(axItems[0].name, 'Answer input');
  const partialCall = bgWithQuiz.debuggerCalls.find((c) => c.method === 'Accessibility.getPartialAXTree');
  assert.ok(partialCall && partialCall.params && partialCall.params.nodeId === 42, '必须针对题区节点调用 Accessibility.getPartialAXTree');
  assert.strictEqual(
    bgWithQuiz.debuggerCalls.some((c) => c.method === 'Accessibility.getFullAXTree'),
    false,
    '题区子树已命中时绝不应调用 Accessibility.getFullAXTree 抓全页'
  );
});

// 24. 版本号一致性校验
test('24.version_360_consistency: manifest.json 与 package.json 版本号均为 3.6.0 且文档同步', () => {
  const manifest = JSON.parse(readSource('manifest.json'));
  const pkg = JSON.parse(readSource('package.json'));
  assert.strictEqual(manifest.version, '3.6.0');
  assert.strictEqual(pkg.version, manifest.version);
  for (const filename of ['README.md', 'onboarding.html', 'onboarding.js', 'ai-settings.html', 'ai-settings.js', 'content.js']) {
    assert.ok(readSource(filename).includes('v' + manifest.version), filename + ' 版本号必须同步');
  }
});

// 25. v3.5.2 提交确认四场景：旧草稿不报已保存、只读GET200不入队/不确认、旧分数不确认本次提交、多页失败停待核对
test('25.submit_confirm_v352_four_scenarios: 旧草稿/GET200/旧分数均不确认提交，多页保存失败停待核对不翻页', async () => {
  // 1) 后台 recordSubmitReceipt 严格过滤只读 GET 200
  const bg = loadBackgroundSandbox();
  bg.exportsObj.recordSubmitReceipt({ tabId: 11, url: 'https://ucontent.unipus.cn/api/exercise/submit', method: 'GET', statusCode: 200 }, '');
  bg.exportsObj.recordSubmitReceipt({ tabId: 11, url: 'https://ucontent.unipus.cn/api/userstate', method: 'GET', statusCode: 200 }, '');
  assert.strictEqual((bg.exportsObj.submitReceiptsByTab.get(11) || []).length, 0, '只读 GET 200 绝不能入队或标为提交回执');

  // 2) 前端提交四场景
  let curReceipts = [];
  const sb = loadContentSandbox({
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1'
        };
      }
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: curReceipts };
      return { ok: true };
    }
  });
  const { h, doc, api, localStore, cleanup } = sb;
  try {
    await api.boot();
    api.setWorkMode('ai');
    api.setAutoNext(true);

    // 场景 A：4 条旧草稿在操作前已存在且无保存回执 -> 不得报「平台已保存」
    const main = h('div', { class: 'pclayout--main' });
    for (let i = 1; i <= 4; i++) {
      main.appendChild(h('textarea', { class: 'writing--textarea scoopFill_textarea', value: 'old draft ' + i }));
    }
    doc.body.appendChild(main);
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_v352' }));
    localStore.setItem('course-v1:Test+T1+2025-stu_v352-userstate.u1g1', JSON.stringify({
      p_1: { c_1: 'old1', c_2: 'old2', c_3: 'old3', c_4: 'old4' }
    }));
    curReceipts = [];
    const okOldDrafts = await api.submitAiPage(null, 'short_answer', { expectedCount: 4, appliedCount: 4 });
    assert.strictEqual(okOldDrafts, false, '4 条旧草稿无保存回执时绝不能返回成功');
    assert.ok(!api.getStepText().includes('平台已保存'), '4 条旧草稿无保存回执绝不得报「平台已保存」');
    assert.ok(api.getStepText().includes('待核对'), '应停在待核对');

    // 场景 B：即使收到 method=GET 且 isSubmitLike=true 的异常回执也绝不确认提交
    doc.body.innerHTML = '';
    const submitBtnGet = h('button', { type: 'button', text: '提交' });
    doc.body.appendChild(submitBtnGet);
    curReceipts = [{ isSubmitLike: true, method: 'GET', ok: true, statusCode: 200, path: '/api/exercise/submit', t: Date.now() }];
    const okGetOnly = await api.submitAiPage(submitBtnGet, 'objective_choice');
    assert.strictEqual(okGetOnly, false, '只读 GET 回执绝不能确认本次提交');

    // 场景 C：点击前已有旧分数（88分）不能确认本次提交；点击后新出现 96 分才确认
    curReceipts = [];
    const scoreBox = h('div', { text: '本次得分：88分 历史最高：88分' });
    doc.body.appendChild(scoreBox);
    const okOldScore = await api.submitAiPage(submitBtnGet, 'objective_choice');
    assert.strictEqual(okOldScore, false, '点击前已存在的旧分数不能确认本次提交');

    submitBtnGet.addEventListener('click', () => {
      scoreBox.textContent = '本次得分：96分 历史最高：96分';
    });
    const okNewScore = await api.submitAiPage(submitBtnGet, 'objective_choice');
    assert.strictEqual(okNewScore, true, '点击后新出现的分数必须正常确认提交');

    // 场景 D：多页 1/2 收到明确保存失败回执（POST 500）即使有下一页也必须停在待核对不翻页
    doc.body.innerHTML = '';
    let nextClicked = false;
    const rootCont = h('div', { id: 'rootContainer' });
    const upDown = h('div', { class: 'up-down' });
    const nextBtn = h('button', { type: 'button', class: 'ant-btn next', rect: { left: 100, top: 760, width: 40, height: 24 } });
    nextBtn.addEventListener('click', () => { nextClicked = true; });
    upDown.appendChild(nextBtn);
    const mainMulti = h('div', { class: 'pclayout--main' });
    for (let i = 1; i <= 4; i++) {
      mainMulti.appendChild(h('textarea', { class: 'writing--textarea scoopFill_textarea', value: 'filled ' + i }));
    }
    const stepEl = h('div', { class: 'pclayout--step', text: '1/2' });
    rootCont.appendChild(upDown);
    rootCont.appendChild(mainMulti);
    rootCont.appendChild(stepEl);
    doc.body.appendChild(rootCont);

    const fillStartTs = Date.now();
    curReceipts = [mockSaveReceipt(fillStartTs, { ok: false, statusCode: 500, path: '/api/exercise/save' })];
    const okMultiErr = await api.submitAiPage(null, 'short_answer', { expectedCount: 4, appliedCount: 4, fillStartTs });
    assert.strictEqual(okMultiErr, false, '多页 1/2 收到明确保存失败回执必须停在待核对返回 false');
    assert.ok(api.getStepText().includes('待核对'), '状态栏必须提示待核对');
    assert.strictEqual(nextClicked, false, '保存失败回执下绝不能触发多页自动翻页');
  } finally {
    cleanup();
  }
});

// 26. v3.5.2 AI 请求身份冻结与可控延迟回复 + 同页换题不复用在途 Promise + 页码仅读分页控件
test('26.ai_request_identity_and_delayed_reply: 第1页延迟回复不覆盖第2页缓存与界面，同页换题不复用在途请求', async () => {
  const pendingChats = [];
  let chatSeq = 0;
  const sb = loadContentSandbox({
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
    onRuntimeMessage: (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return Promise.resolve({ ok: true, ack: true, guide: true });
      if (msg.type === 'GET_AI_CONFIG') {
        return Promise.resolve({
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1'
        });
      }
      if (msg.type === 'AI_CHAT') {
        chatSeq++;
        return new Promise((resolve) => {
          pendingChats.push({ seq: chatSeq, msg, resolve });
        });
      }
      return Promise.resolve({ ok: true });
    }
  });
  const { h, doc, api, cleanup } = sb;
  try {
    await api.boot();
    api.setWorkMode('ai');

    // 1) readPageStepInfo 绝不从正文题干中误读 1/2
    const stemOnlyWrap = h('div', { class: 'individual-presentation' }, [
      h('div', { class: 'individual-presentation--_text', text: '1/2 of the students prefer reading.' })
    ]);
    doc.body.appendChild(stemOnlyWrap);
    assert.strictEqual(api.readPageStepInfo(stemOnlyWrap), '', '无分页控件时不得把题干 1/2 误读为页码');
    const stepNode = h('div', { class: 'pclayout--step', text: '2/2' });
    doc.body.appendChild(stepNode);
    assert.strictEqual(api.readPageStepInfo(stemOnlyWrap), '2/2', '存在 .pclayout--step 时应准确读取分页页码');

    // 2) 先生成并缓存第 2 页结果
    const qText = stemOnlyWrap.querySelector('.individual-presentation--_text');
    qText.textContent = 'Page 2 topic: Describe your favorite book.';
    const p2Promise = api.runAiAssist('speaking_open');
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(pendingChats.length, 1);
    pendingChats[0].resolve({
      ok: true,
      taskType: 'speaking_open',
      structured: { answer: 'Page 2 cached book answer.' }
    });
    const p2Res = await p2Promise;
    assert.ok(p2Res && p2Res.ok);

    // 3) 切到第 1 页发起延迟请求 -> 切回第 2 页并渲染 -> 释放第 1 页旧回复
    stepNode.textContent = '1/2';
    qText.textContent = 'Page 1 topic: Describe a memorable trip.';
    const p1DelayedPromise = api.runAiAssist('speaking_open');
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(pendingChats.length, 2);

    // 在第 1 页请求未返回前切回第 2 页并刷新卡片展示第 2 页原有缓存
    stepNode.textContent = '2/2';
    qText.textContent = 'Page 2 topic: Describe your favorite book.';
    api.renderAiCardState({ pageKind: 'speaking_open', modeLabel: '口语', kind: 'ai_speaking' });
    const taBeforeRelease = api.uiAiBody.querySelector('textarea');
    assert.ok(taBeforeRelease && taBeforeRelease.value.includes('Page 2 cached book answer'), '切回第 2 页应展示第 2 页原有缓存');

    // 释放第 1 页延迟旧回复
    pendingChats[1].resolve({
      ok: true,
      taskType: 'speaking_open',
      structured: { answer: 'Page 1 delayed trip answer.' }
    });
    const p1DelayedRes = await p1DelayedPromise;
    assert.strictEqual(p1DelayedRes, null, '切页后旧请求返回必须被拦截并返回 null');

    const taAfterRelease = api.uiAiBody.querySelector('textarea');
    assert.ok(taAfterRelease && taAfterRelease.value.includes('Page 2 cached book answer'), '第 1 页延迟回复绝不能覆盖第 2 页界面');

    // 校验第 2 页缓存未被污染，且第 1 页回复按原身份写入了第 1 页缓存
    const curCache2 = api.getCachedAiEntry(api.getCurSecKey(), 'speaking_open');
    assert.ok(curCache2 && curCache2.res.structured.answer.includes('Page 2 cached book answer'), '第 2 页缓存绝不能被第 1 页旧回复覆盖');
    stepNode.textContent = '1/2';
    qText.textContent = 'Page 1 topic: Describe a memorable trip.';
    const curCache1 = api.getCachedAiEntry(api.getCurSecKey(), 'speaking_open');
    assert.ok(curCache1 && curCache1.res.structured.answer.includes('Page 1 delayed trip answer'), '第 1 页回复应按冻结身份正确回写到第 1 页缓存');

    // 4) 同页换题（天气 -> 乐器）再次生成，绝不复用第 1 题在途 Promise
    api.aiResultCache.clear();
    qText.textContent = 'Weather topic: Talk about sunny weather.';
    const weatherPromise = api.runAiAssist('speaking_open');
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(pendingChats.length, 3);

    // 未等天气回复即在同页同 step 下换题为乐器
    qText.textContent = 'Instrument topic: Talk about playing piano.';
    const instPromise = api.runAiAssist('speaking_open');
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(pendingChats.length, 4, '同页换题再次生成绝不能复用上一题的在途 Promise');

    pendingChats[3].resolve({
      ok: true,
      taskType: 'speaking_open',
      structured: { answer: 'Instrument fresh answer.' }
    });
    const instRes = await instPromise;
    assert.ok(instRes && instRes.structured.answer.includes('Instrument fresh answer'));

    pendingChats[2].resolve({
      ok: true,
      taskType: 'speaking_open',
      structured: { answer: 'Weather stale answer.' }
    });
    const weatherRes = await weatherPromise;
    assert.strictEqual(weatherRes, null, '同页换题后第 1 题延迟回复必须失效返回 null');
    const taFinal = api.uiAiBody.querySelector('textarea');
    assert.ok(taFinal && taFinal.value.includes('Instrument fresh answer'), '界面必须保持新题乐器答案不被旧天气答案覆盖');
  } finally {
    cleanup();
  }
});

// 27. v3.5.2 归档冷读交错清空防复活
test('27.archive_cold_read_interleave_clear: 冷读挂起→清空成功→旧读返回→写新消息→模拟重启，绝不复活旧记录', async () => {
  let holdFirstChatMatch = false;
  let signalMatchStarted;
  const matchStartedPromise = new Promise((r) => { signalMatchStarted = r; });
  let releaseColdMatch;
  const coldMatchGate = new Promise((r) => { releaseColdMatch = r; });

  const sharedCaches = createMemoryCaches({
    onMatch: async (cacheName, url) => {
      if (holdFirstChatMatch && cacheName === 'unipus-helper-archive-v1' && String(url).includes('chat')) {
        holdFirstChatMatch = false;
        signalMatchStarted();
        await coldMatchGate;
      }
    }
  });

  // 预置重启前持久化的旧归档记录
  const bgSeed = loadBackgroundSandbox({ caches: sharedCaches });
  await bgSeed.exportsObj.saveArchiveBucket('chat', [{ id: 'c_old_before_clear', ts: 1000, role: 'user', content: 'stale message' }]);

  // 模拟重启后的冷启动实例 bg1（archiveMem.chat === null）
  const bg1 = loadBackgroundSandbox({ caches: sharedCaches });
  assert.strictEqual(bg1.exportsObj.archiveMem.chat, null);
  holdFirstChatMatch = true;

  // 1) 冷读开始并挂起在 cache.match
  const coldReadPromise = bg1.exportsObj.loadArchiveBucket('chat');
  await matchStartedPromise;

  // 2) 冷读挂起期间执行清空并成功完成
  const clearRes = await bg1.exportsObj.saveArchiveBucket('chat', [], { clear: true });
  assert.strictEqual(clearRes.ok, true);
  assert.strictEqual(clearRes.epoch, 1);

  // 3) 释放挂起的旧 cache.match 返回旧数据
  releaseColdMatch();
  const coldReadResult = await coldReadPromise;
  assert.deepStrictEqual(plain(coldReadResult), [], '交错清空后的过期冷读绝不能返回或写回旧记录');
  assert.deepStrictEqual(plain(bg1.exportsObj.archiveMem.chat), [], 'archiveMem.chat 必须保持为空');

  // 4) 清空后写入新消息
  const newWrite = await bg1.exportsObj.saveArchiveBucket('chat', [
    { id: 'c_new_after_clear', ts: clearRes.clearedAt + 100, role: 'user', content: 'fresh message' }
  ]);
  assert.strictEqual(newWrite.ok, true);

  // 5) 模拟再次重启（全新 bg2 共享同一持久化 sharedCaches）
  const bg2 = loadBackgroundSandbox({ caches: sharedCaches });
  const reloaded = await bg2.exportsObj.loadArchiveBucket('chat');
  assert.strictEqual(reloaded.length, 1, '重启后只应保留新写入的 1 条消息');
  assert.strictEqual(reloaded[0].id, 'c_new_after_clear', '绝不允许旧记录 c_old_before_clear 复活');
});

// 28. v3.5.2 按题号纠错合并与选项文本冲突拦截
test('28.repair_merge_by_question_and_option_conflict: 按题号合并保住第2/3题；A.Green vs A.Blue 标冲突不盲显', async () => {
  // 1) 首轮仅第 2 题有效（第 1 题越界 + 漏第 3 题），纠错轮仅第 3 题有效且告警较少 -> 合并后同时保住第 2 题与第 3 题
  let round = 0;
  const bg = loadBackgroundSandbox({
    fetch: async () => {
      round++;
      if (round === 1) {
        return new MockResponse({
          choices: [{
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                answers: [
                  { index: 1, choice: 'Z', reason: 'r1' },
                  { index: 2, choice: 'B', reason: 'r2' }
                ]
              })
            }
          }]
        });
      }
      return new MockResponse({
        choices: [{
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              answers: [
                { index: 3, choice: 'A', reason: 'r3' }
              ]
            })
          }
        }]
      });
    }
  });
  const saved = await bg.exportsObj.saveAiConfig({ baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini' }, false);
  const payload3 = {
    items: [
      { index: 1, options: ['A. One', 'B. Two'] },
      { index: 2, options: ['A. Three', 'B. Four'] },
      { index: 3, options: ['A. Five', 'B. Six'] }
    ]
  };
  const mergedChatRes = await bg.exportsObj.handleAiChat({
    taskType: 'objective_choice',
    configStamp: saved.revision,
    payload: payload3
  }, { id: 'ext-test-id', tab: { id: 1, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } });
  assert.strictEqual(mergedChatRes.ok, true);
  assert.strictEqual(mergedChatRes.repaired, true);
  const byIdx = new Map(mergedChatRes.structured.answers.map((a) => [a.index, a.choice]));
  assert.strictEqual(byIdx.get(2), 'B', '合并结果必须保留首轮唯一有效的第 2 题答案 B');
  assert.strictEqual(byIdx.get(3), 'A', '合并结果必须合并二轮新补有效的第 3 题答案 A');

  // 2) 选项字母与文本矛盾（A. Green vs 页面 A. Blue）
  const bgConflict = loadBackgroundSandbox({
    fetch: async () => new MockResponse({
      choices: [{
        finish_reason: 'stop',
        message: { content: JSON.stringify({ answers: [{ index: 1, choice: 'A. Green', reason: 'color' }] }) }
      }]
    })
  });
  const savedC = await bgConflict.exportsObj.saveAiConfig({ baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini' }, false);
  const conflictPayload = { items: [{ index: 1, options: ['A. Blue', 'B. Red'] }] };
  const conflictChatRes = await bgConflict.exportsObj.handleAiChat({
    taskType: 'objective_choice',
    configStamp: savedC.revision,
    allowFallback: false,
    payload: conflictPayload
  }, { id: 'ext-test-id', tab: { id: 1, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } });

  assert.strictEqual(conflictChatRes.ok, true);
  assert.ok(Array.isArray(conflictChatRes.verifiedAnswers) && conflictChatRes.verifiedAnswers.length === 1);
  const va1 = conflictChatRes.verifiedAnswers[0];
  assert.strictEqual(va1.valid, false, 'A. Green 与页面 A. Blue 矛盾必须标为 valid=false');
  assert.ok(va1.conflictReason.includes('Green') && va1.conflictReason.includes('Blue'));
  assert.strictEqual(
    bgConflict.exportsObj.countCoveredTargets(conflictChatRes.structured, 'objective_choice', conflictPayload),
    0,
    '冲突条目不得计入有效覆盖数'
  );

  // 前端复用 verifiedAnswers 拦截冲突，绝不盲显 A. Green（Blue）
  const ct = loadContentSandbox();
  try {
    const resolved = ct.api.resolveChoiceOptionDisplayText('A. Green', conflictPayload.items[0], va1);
    assert.strictEqual(resolved.matched, false);
    assert.strictEqual(resolved.conflict, true);

    const box = ct.doc.createElement('div');
    ct.api.renderAiResult(box, 'objective_choice', conflictChatRes, { itemsSnapshot: conflictPayload.items });
    assert.ok(box.querySelector('.uh-ai-warn-box'), '选项冲突必须在结果卡顶部渲染待核对告警框');
    assert.ok(box.textContent.includes('选项文本冲突'), '结果卡必须明确标示选项文本冲突待核对');
    assert.ok(!box.textContent.includes('A. Green（Blue）'), '严禁盲显为 A. Green（Blue）');
  } finally {
    ct.cleanup();
  }
});

// 29. v3.5.2 配置单记录原子持久化与设置页掩码安全加载
test('29.config_single_record_and_settings_mask: 单记录清空失败不假清空、重启后旧表单仍被拒、加载前锁定保存且默认仅回显掩码', async () => {
  // 1) 本地存储写入失败时保留已有清空错误码。
  const bgFailClear = loadBackgroundSandbox({
    configStorage: createMemoryConfigStorage({ onSet() { throw new Error('mock-set-failed'); } })
  });
  const failClearRes = await bgFailClear.exportsObj.saveAiConfig({}, true);
  assert.strictEqual(failClearRes.ok, false);
  assert.strictEqual(failClearRes.code, 'CACHE_CLEAR_FAILED', '单记录清空写失败必须返回 CACHE_CLEAR_FAILED');

  // 2) 单记录持久化：保存 rev=1 -> 更新 rev=2 -> 模拟重启 -> 旧页 rev=1 保存/清空/复用密钥测连全被拒
  const configStorage = createMemoryConfigStorage();
  const extSender = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/ai-settings.html' };
  const bg1 = loadBackgroundSandbox({ configStorage });
  const sendBg1 = (msg) => new Promise((r) => bg1.listeners.onMessage(msg, extSender, r));

  const s1 = await sendBg1({
    type: 'SET_AI_CONFIG',
    config: { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-first-secret-1111', model: 'gpt-4o-mini' }
  });
  assert.strictEqual(s1.revision, 1);
  const s2 = await sendBg1({
    type: 'SET_AI_CONFIG',
    expectedRevision: 1,
    config: { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-second-secret-2222', model: 'gpt-4o' }
  });
  assert.strictEqual(s2.revision, 2);

  // 模拟后台重启
  const bg2 = loadBackgroundSandbox({ configStorage });
  const sendBg2 = (msg) => new Promise((r) => bg2.listeners.onMessage(msg, extSender, r));
  const afterRestart = await bg2.exportsObj.loadAiConfig();
  assert.strictEqual(afterRestart.revision, 2);
  assert.strictEqual(afterRestart.apiKey, 'sk-second-secret-2222');

  const staleSave = await sendBg2({
    type: 'SET_AI_CONFIG',
    expectedRevision: 1,
    config: { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-stale-overwrite', model: 'gpt-4o-mini' }
  });
  assert.strictEqual(staleSave.ok, false);
  assert.strictEqual(staleSave.code, 'CONFIG_CONFLICT');

  const staleClear = await sendBg2({ type: 'SET_AI_CONFIG', clear: true, expectedRevision: 1 });
  assert.strictEqual(staleClear.ok, false);
  assert.strictEqual(staleClear.code, 'CONFIG_CONFLICT');

  const staleReuseTest = await sendBg2({
    type: 'AI_TEST',
    expectedRevision: 1,
    config: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' }
  });
  assert.strictEqual(staleReuseTest.ok, false);
  assert.strictEqual(staleReuseTest.code, 'CONFIG_CONFLICT', '复用已保存密钥测连携带过期 expectedRevision 同样必须拒绝');

  // 3) ai-settings.js 加载完成前锁定保存、加载后默认回显掩码不回填明文、保存/测连/清空均携带 expectedRevision
  let releaseInitCfg;
  const initCfgGate = new Promise((r) => { releaseInitCfg = r; });
  const sbSet = loadAiSettingsSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_THEME_PREF') return { ok: true, theme: 'light' };
      if (msg.type === 'GET_AI_CONFIG') return await initCfgGate;
      if (msg.type === 'SET_AI_CONFIG') return { ok: true, revision: msg.clear ? 5 : 4 };
      if (msg.type === 'AI_TEST') return { ok: true, reply: 'OK', model: 'gpt-4o-mini', latencyMs: 10 };
      return { ok: true };
    }
  });
  await new Promise((r) => setTimeout(r, 10));

  // 加载完成前锁定按钮并拦截强制点击
  assert.strictEqual(sbSet.elements.btnSave.disabled, true, '读完配置版本前必须禁用 btnSave');
  assert.strictEqual(sbSet.elements.btnClear.disabled, true, '读完配置版本前必须禁用 btnClear');
  assert.strictEqual(sbSet.elements.btnTest.disabled, true, '无草稿密钥且未读完版本前必须禁用 btnTest');
  sbSet.elements.btnSave.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(sbSet.sentMessages.some((m) => m.type === 'SET_AI_CONFIG'), false, '读完版本前点击保存绝不能发出 SET_AI_CONFIG');

  // 释放 GET_AI_CONFIG（确认请求带 includeSecret: false）
  const getReq = sbSet.sentMessages.find((m) => m.type === 'GET_AI_CONFIG');
  assert.ok(getReq && getReq.includeSecret === false, '设置页初始化必须请求 includeSecret: false');
  releaseInitCfg({
    ok: true,
    configured: true,
    hasKey: true,
    keyMask: 'sk-****9999',
    revision: 3,
    baseUrl: 'https://api.openai.com/v1',
    exactOrigin: 'https://api.openai.com',
    model: 'gpt-4o-mini'
  });
  await new Promise((r) => setTimeout(r, 20));

  assert.strictEqual(sbSet.elements.inputApiKey.value, '', '设置页默认绝不回填明文密钥');
  assert.ok(sbSet.elements.inputApiKey.placeholder.includes('sk-****9999'), '设置页必须回显密钥掩码占位');
  assert.strictEqual(sbSet.elements.btnSave.disabled, false);
  assert.strictEqual(sbSet.elements.btnClear.disabled, false);

  // 复用掩码密钥测连 -> 携带 expectedRevision: 3 且不带 apiKey
  sbSet.elements.btnTest.click();
  await new Promise((r) => setTimeout(r, 20));
  const testReq = sbSet.sentMessages.find((m) => m.type === 'AI_TEST');
  assert.ok(testReq && testReq.expectedRevision === 3, '复用密钥测连必须携带 expectedRevision=3');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(testReq.config, 'apiKey'), false);

  // 保存 -> 携带 expectedRevision: 3，返回 revision: 4
  sbSet.elements.btnSave.click();
  await new Promise((r) => setTimeout(r, 20));
  const saveReq = sbSet.sentMessages.find((m) => m.type === 'SET_AI_CONFIG' && !m.clear);
  assert.ok(saveReq && saveReq.expectedRevision === 3, '保存必须携带 expectedRevision=3');

  // 清空 -> 携带最新 expectedRevision: 4
  sbSet.elements.btnClear.click();
  await new Promise((r) => setTimeout(r, 10));
  sbSet.elements.clearConfirmModal.close('confirm');
  await new Promise((r) => setTimeout(r, 20));
  const clearReq = sbSet.sentMessages.find((m) => m.type === 'SET_AI_CONFIG' && m.clear === true);
  assert.ok(clearReq && clearReq.expectedRevision === 4, '清空必须携带更新后的 expectedRevision=4');
});

// 30. v3.5.2 最小题区容器 + 空截图 CDP_DETACH + 单图错误隔离与视觉降级开关
test('30.min_quiz_container_cdp_detach_and_vision_fallback: 必选500x400内层容器、空截图可靠DETACH、单图错误隔离与allowFallback=false', async () => {
  // 1) 500x400 内层与 1000x800 外层共存必选 500x400；空截图仍发送 CDP_DETACH
  const ct = loadContentSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'CDP_ATTACH') return { ok: true };
      if (msg.type === 'CDP_SCREENSHOT') return { ok: true, dataUrl: '' };
      return { ok: true };
    }
  });
  try {
    const outer = ct.h('div', { class: 'pclayout', rect: { left: 0, top: 0, width: 1000, height: 800 } });
    const inner = ct.h('div', { class: 'pclayout--main', rect: { left: 100, top: 80, width: 500, height: 400 } });
    const ctrl = ct.h('input', { type: 'text', rect: { left: 150, top: 150, width: 180, height: 32 } });
    inner.appendChild(ctrl);
    outer.appendChild(inner);
    ct.doc.body.appendChild(outer);

    const best = ct.api.findBestQuizContainer([{ id: 'C1', el: ctrl }]);
    assert.strictEqual(best, inner, '500x400 内层题区与 1000x800 外层并存时必选 500x400 内层容器');

    const emptyShot = await ct.api.captureSetOfMarkScreenshot([{ id: 'C1', el: ctrl }]);
    assert.strictEqual(emptyShot, '');
    assert.ok(ct.runtimeCalls.some((m) => m.type === 'CDP_ATTACH'), '应先发送 CDP_ATTACH');
    assert.ok(ct.runtimeCalls.some((m) => m.type === 'CDP_DETACH'), '截图为空时也必须可靠发送 CDP_DETACH 释放调试器');
  } finally {
    ct.cleanup();
  }

  // 2) 单图 invalid image 不写入 visionUnsupportedCache；allowFallback: false 不跳过视觉且不降级纯文本
  let fetchBodies = [];
  let mode = 'invalid_image';
  const bg = loadBackgroundSandbox({
    fetch: async (_url, init) => {
      fetchBodies.push(JSON.parse(init.body));
      if (mode === 'invalid_image') {
        return new MockResponse({ error: { message: 'Invalid image format or cannot be decoded' } }, { status: 400 });
      }
      if (mode === 'vision_unsupported') {
        if (fetchBodies.length === 1 || JSON.stringify(fetchBodies[fetchBodies.length - 1]).includes('image_url')) {
          return new MockResponse({ error: { message: 'Model does not support image input' } }, { status: 400 });
        }
        return new MockResponse({
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ actions: [{ id: 'C1', op: 'type', value: 'ok' }] }) } }]
        });
      }
      return new MockResponse({ choices: [{ message: { content: '{}' } }] });
    }
  });

  assert.strictEqual(bg.exportsObj.isSingleImagePayloadError(400, 'invalid image format'), true);
  assert.strictEqual(bg.exportsObj.isVisionUnsupportedError(400, 'invalid image format'), false);

  const saved = await bg.exportsObj.saveAiConfig({ baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-vision', model: 'gpt-4o-mini' }, false);
  const genericPayload = {
    visualTree: 'Question 1 [C1:text_input]',
    controls: [{ id: 'C1', controlType: 'text_input', stem: 'Q1', currentValue: '', options: [] }],
    screenshotDataUrl: 'data:image/jpeg;base64,QUJD'
  };
  const sender = { id: 'ext-test-id', tab: { id: 1, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } };

  // 单图错误：不入缓存、不降级
  const resImgErr = await bg.exportsObj.handleAiChat({
    taskType: 'generic_exercise',
    configStamp: saved.revision,
    allowFallback: true,
    retryCount: 0,
    payload: genericPayload
  }, sender);
  assert.strictEqual(resImgErr.ok, false);
  assert.strictEqual(fetchBodies.length, 1, '单图载荷错误不应降级纯文本重试');
  assert.strictEqual(bg.exportsObj.visionUnsupportedCache.size, 0, '单图 invalid image 绝不能写入 visionUnsupportedCache');

  // allowFallback: false：即使缓存已有不支持记录，也不跳过视觉且报错后不自动降级
  mode = 'vision_unsupported';
  fetchBodies = [];
  // 先用 allowFallback: true 触发一次模型不支持视觉，写入 visionUnsupportedCache
  const resAllowTrue = await bg.exportsObj.handleAiChat({
    taskType: 'generic_exercise',
    configStamp: saved.revision,
    allowFallback: true,
    retryCount: 0,
    payload: genericPayload
  }, sender);
  assert.strictEqual(resAllowTrue.ok, true);
  assert.strictEqual(resAllowTrue.visionFallback, true);
  assert.strictEqual(bg.exportsObj.visionUnsupportedCache.size, 1);

  // 现在设 allowFallback: false：必须依然带图发请求，且失败后不降级纯文本
  fetchBodies = [];
  const resAllowFalse = await bg.exportsObj.handleAiChat({
    taskType: 'generic_exercise',
    configStamp: saved.revision,
    allowFallback: false,
    retryCount: 0,
    payload: genericPayload
  }, sender);
  assert.strictEqual(resAllowFalse.ok, false, 'allowFallback=false 时模型报不支持视觉必须直接返回错误');
  assert.strictEqual(fetchBodies.length, 1, 'allowFallback=false 时绝不能自动降级纯文本重试');
  assert.ok(JSON.stringify(fetchBodies[0]).includes('image_url'), 'allowFallback=false 时绝不能读取 visionUnsupportedCache 跳过视觉');
});

// 31. v3.5.2 课程进度 lastVerifiedAt：失败或响应缺分保留旧分并标「上次记录 · 待核实」
test('31.course_progress_last_verified_at: 请求失败或响应缺分保留旧分并标 staleUnverified，不伪造更新 lastVerifiedAt', async () => {
  let g1Mode = 'fail';
  const sb = loadContentSandbox({
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
    fetch: async (url) => {
      const u = String(url || '');
      if (u.includes('u1g1')) {
        if (g1Mode === 'fail') return new MockResponse({}, { status: 500 });
        return new MockResponse({ data: { state: { state: 1, score_pct: 0.96 } } });
      }
      if (u.includes('u1g2')) {
        // 已做但响应缺分
        return new MockResponse({ data: { state: { state: 1 } } });
      }
      return new MockResponse({}, { status: 404 });
    }
  });
  const { api, cleanup } = sb;
  try {
    await api.boot();
    const initTs = Date.now() - 15000;
    const written = api.writeCourseScanCache({
      course: 'course-v1:Test+T1+2025',
      ts: initTs,
      source: 'server',
      items: [
        { leaf: 'u1g1', unitTitle: 'Unit 1', title: 'Task 1', done: true, score: 88, lastVerifiedAt: initTs },
        { leaf: 'u1g2', unitTitle: 'Unit 1', title: 'Task 2', done: true, score: 92, lastVerifiedAt: initTs }
      ]
    });
    assert.strictEqual(written, true);

    await api.syncCourseScanIncremental({ leaves: ['u1g1', 'u1g2'], reason: 'periodic' });
    const afterFail = api.readCourseScanCache('course-v1:Test+T1+2025');
    const it1 = afterFail.items.find((x) => x.leaf === 'u1g1');
    const it2 = afterFail.items.find((x) => x.leaf === 'u1g2');
    assert.strictEqual(it1.score, 88, '请求失败时必须保留旧分 88');
    assert.strictEqual(it1.staleUnverified, true, '请求失败时必须标记 staleUnverified=true');
    assert.strictEqual(it1.lastVerifiedAt, initTs, '请求失败时绝不能伪造更新 lastVerifiedAt');
    assert.strictEqual(it2.score, 92, '响应缺分时必须保留旧分 92');
    assert.strictEqual(it2.staleUnverified, true, '响应缺分时必须标记 staleUnverified=true');
    assert.strictEqual(it2.lastVerifiedAt, initTs, '响应缺分时绝不能伪造更新 lastVerifiedAt');
    assert.strictEqual(afterFail.ts, initTs, '全未核实成功时整体缓存 ts 不得推进');
    assert.ok(afterFail.lastAttemptTs >= initTs, '应单独记录 lastAttemptTs');

    api.renderCourseScanUI();
    assert.ok(api.uiScanList.textContent.includes('上次记录 · 待核实'), '进度列表 UI 必须明确标注「上次记录 · 待核实」');

    // 恢复正常后再同步 u1g1 -> 更新分数、清除 staleUnverified 并推进 lastVerifiedAt
    g1Mode = 'ok';
    await api.syncCourseScanIncremental({ leaves: ['u1g1'], reason: 'periodic' });
    const afterOk = api.readCourseScanCache('course-v1:Test+T1+2025');
    const it1Ok = afterOk.items.find((x) => x.leaf === 'u1g1');
    assert.strictEqual(it1Ok.score, 96);
    assert.strictEqual(it1Ok.staleUnverified, false);
    assert.ok(it1Ok.lastVerifiedAt > initTs, '核实成功后应更新该节 lastVerifiedAt');
    assert.ok(afterOk.ts > initTs, '存在核实成功节时应推进整体缓存 ts');
  } finally {
    cleanup();
  }
});

// 32. v3.5.2 前端面板交互：卡片重新生成仅预览不误交、全托管联动连做胶囊、问答页 toast 可见、精简重复信息、目标分持久化
test('32.frontend_panel_interactions_v352: 卡片重新生成仅预览不误交、全托管联动连做胶囊、问答页toast可见、精简重复信息与目标分持久化', async () => {
  let chatCount = 0;
  const sb = loadContentSandbox({
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1'
        };
      }
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: [] };
      if (msg.type === 'AI_CHAT') {
        chatCount++;
        return {
          ok: true,
          taskType: 'objective_choice',
          structured: { answers: [{ index: 1, choice: 'A', reason: 'because yes' }] }
        };
      }
      return { ok: true };
    }
  });
  const { h, doc, api, localStore, cleanup } = sb;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const main = h('div', { class: 'pclayout--main' });
    doc.body.appendChild(main);
    await api.boot();
    await wait(20);
    api.setWorkMode('ai');
    api.setAiActionMode('smart');
    api.setAutoNext(false);
    api.syncWorkModeUI();

    // 1) 常规有提交按钮的 objective_choice 页：卡片「生成/重新生成」只预览，绝不自动点选项或提交
    let optClicks = 0;
    let submitClicks = 0;
    const optA = h('div', { class: 'single-choice--option', role: 'radio', text: 'A. yes' });
    const optB = h('div', { class: 'single-choice--option', role: 'radio', text: 'B. no' });
    optA.addEventListener('click', () => { optClicks++; });
    optB.addEventListener('click', () => { optClicks++; });
    const submitBtn = h('button', { type: 'button', text: '提交' });
    submitBtn.addEventListener('click', () => { submitClicks++; });
    main.appendChild(h('div', { class: 'questions--question single-choice--wrap' }, [
      h('span', { text: '1. Choose one.' }),
      h('div', { class: 'single-choice--options' }, [optA, optB])
    ]));
    main.appendChild(submitBtn);
    api.refreshProfileBar();
    api.renderAiCardState();
    assert.strictEqual(api.detectPageProfile().pageKind, 'objective_choice', '测试前置条件：应识别为 objective_choice');

    const runBtn = api.uiAiBody.querySelector('.uh-ai-act-bar button');
    assert.ok(runBtn, 'AI 卡片内必须存在「生成 AI 辅助」按钮');
    runBtn.click();
    await wait(80);
    assert.strictEqual(chatCount, 1, '点击卡片按钮应调用一次 AI 更新结果卡');
    assert.strictEqual(optClicks, 0, '卡片按钮绝不能自动点击页面选项');
    assert.strictEqual(submitClicks, 0, '卡片按钮绝不能自动点击提交');

    api.renderAiCardState();
    const reBtn = api.uiAiBody.querySelector('.uh-ai-act-bar button');
    assert.ok(reBtn && reBtn.textContent.includes('重新生成'), '已有结果后按钮应显示「重新生成」');
    reBtn.click();
    await wait(80);
    assert.strictEqual(optClicks, 0, '「重新生成」绝不能自动点击页面选项');
    assert.strictEqual(submitClicks, 0, '「重新生成」绝不能自动点击提交');

    // 2) 原 autoNext=false 时切全托管自动开启连做；点击胶囊退回智能模式并关闭连做
    api.setAutoNext(false);
    assert.strictEqual(api.isEffectiveAutoNext(), false, '全托管前 autoNext=false 时有效连做应为 false');
    api.setAiActionMode('auto');
    assert.strictEqual(api.isEffectiveAutoNext(), true, '切全托管必须联动开启有效连做');
    assert.strictEqual(api.uiContPill.textContent, '连做：全托管');
    api.uiContPill.click();
    assert.strictEqual(localStore.getItem('unipusHelperAiActionMode'), 'smart', '点击全托管胶囊应退回智能模式');
    assert.strictEqual(api.isEffectiveAutoNext(), false, '退回智能模式后连做必须关闭');
    assert.strictEqual(api.uiContPill.textContent, '连做：关');

    // 3) objective_choice 隐藏冗余重复策略条；speaking_open 保留 Edge TTS 信息
    api.refreshProfileBar();
    api.renderAiCardState();
    assert.strictEqual(api.uiAiBaseInfo.style.display, 'none', 'objective_choice 必须隐藏冗余重复策略条');
    main.innerHTML = '';
    main.appendChild(h('div', { class: 'individual-presentation' }, [
      h('div', { class: 'individual-presentation--_text', text: 'Talk about your hometown.' })
    ]));
    api.refreshProfileBar();
    api.renderAiCardState();
    assert.strictEqual(api.detectPageProfile().pageKind, 'speaking_open');
    assert.notStrictEqual(api.uiAiBaseInfo.style.display, 'none', 'speaking_open 应展示底层信息条');
    assert.ok(api.uiAiBaseInfo.textContent.includes('Edge TTS'), 'speaking_open 信息条必须包含 Edge TTS');

    // 4) AI 模式下即使 uiMode=record：音色行仍可见、直接写分目标分行隐藏
    api.uiMode.value = 'record';
    if (typeof api.syncMode === 'function') {
      api.syncMode(false);
    } else {
      // syncMode 位于 buildUI 闭包内无法被桥接时，经 change 监听器触发等价联动
      api.uiMode.dispatchEvent({ type: 'change' });
    }
    assert.strictEqual(api.uiRowVoice.style.display, 'flex', 'AI 模式下音色行必须保持可见');
    assert.strictEqual(api.uiRowTarget.style.display, 'none', 'AI 模式下直接写分目标分行必须隐藏');

    // 5) 手输目标分持久化与越界夹紧
    api.uiInput.value = '97';
    api.uiInput.dispatchEvent(new sb.ctx.Event('change'));
    assert.strictEqual(localStore.getItem('unipusHelperTarget'), '97', '手输 97 必须持久化');
    api.uiInput.value = '120';
    api.uiInput.dispatchEvent(new sb.ctx.Event('change'));
    assert.strictEqual(localStore.getItem('unipusHelperTarget'), '100', '越界 120 必须夹紧为 100 并持久化');
    assert.strictEqual(String(api.uiInput.value), '100', '输入框应回写夹紧后的 100');

    // 6) 进入 AI 问答二级页后 toast 在问答页内可见
    api.openSubpage('chat');
    api.toast('大肥鱼模式测试提示', true);
    assert.ok(api.uiAiChatToast, '问答页必须存在专属 toast 元素');
    assert.ok(api.uiAiChatToast.classList.contains('show'), '问答页 toast 必须带 show 类');
    assert.strictEqual(api.uiAiChatToast.textContent, '大肥鱼模式测试提示');
  } finally {
    cleanup();
  }
});

// 33. v3.5.2 设置页与引导页体验：掩码密钥打字删空自动恢复、加载失败一键重载、引导页回看与 view=guide 直达
test('33.ai_settings_and_onboarding_ux_v352: 掩码密钥打字删空自动恢复、加载失败与冲突一键重载、引导页回看与view=guide直达', async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // 1) 已保存掩码密钥：输入 'a' 再删空 -> 恢复掩码占位，测连/保存复用已保存密钥且携带 expectedRevision: 3
  const sb1 = loadAiSettingsSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_THEME_PREF') return { ok: true, theme: 'light' };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hasKey: true, keyMask: 'sk-****9999', revision: 3,
          baseUrl: 'https://api.openai.com/v1', exactOrigin: 'https://api.openai.com', model: 'gpt-4o-mini'
        };
      }
      if (msg.type === 'SET_AI_CONFIG') return { ok: true, revision: 4 };
      if (msg.type === 'AI_TEST') return { ok: true, reply: 'OK', model: 'gpt-4o-mini', latencyMs: 10 };
      return { ok: true };
    }
  });
  await wait(30);
  const keyInput = sb1.elements.inputApiKey;
  assert.ok(keyInput.placeholder.includes('sk-****9999'), '加载后应回显掩码占位');
  keyInput.value = 'a';
  keyInput.dispatchEvent({ type: 'input' });
  keyInput.value = '';
  keyInput.dispatchEvent({ type: 'input' });
  assert.ok(keyInput.placeholder.includes('sk-****9999'), '输入后删空必须自动恢复掩码占位');

  sb1.sentMessages.length = 0;
  sb1.elements.btnTest.click();
  await wait(30);
  const testReq = sb1.sentMessages.find((m) => m.type === 'AI_TEST');
  assert.ok(testReq, '删空后点击测连必须正常发出 AI_TEST 而非报「请填写 API Key」');
  assert.strictEqual(testReq.expectedRevision, 3);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(testReq.config, 'apiKey'), false, '复用已保存密钥时不得携带 apiKey');
  assert.ok(!String(sb1.elements.statusBox.textContent || '').includes('请填写 API Key'), '测连不得提示请填写 API Key');

  sb1.elements.btnSave.click();
  await wait(30);
  const saveReq = sb1.sentMessages.find((m) => m.type === 'SET_AI_CONFIG' && !m.clear);
  assert.ok(saveReq, '删空后点击保存必须正常发出 SET_AI_CONFIG');
  assert.strictEqual(saveReq.expectedRevision, 3);
  assert.ok(!String(sb1.elements.statusBox.textContent || '').includes('请填写 API Key'), '保存不得提示请填写 API Key');

  // 2) 初始 GET_AI_CONFIG 失败 -> 显示错误与「重新加载」，成功重载后恢复可保存
  let cfgMode = 'fail';
  const sb2 = loadAiSettingsSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_THEME_PREF') return { ok: true, theme: 'light' };
      if (msg.type === 'GET_AI_CONFIG') {
        if (cfgMode === 'fail') return { ok: false, err: '休眠超时' };
        return {
          ok: true, revision: 6, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash',
          hasKey: true, keyMask: 'sk-****1234'
        };
      }
      return { ok: true };
    }
  });
  await wait(30);
  assert.strictEqual(sb2.elements.statusBox.hidden, false, '加载失败必须展示状态框');
  assert.strictEqual(sb2.elements.btnReloadConfig.hidden, false, '加载失败必须展示「重新加载」按钮');
  assert.strictEqual(sb2.elements.btnSave.disabled, true, '加载失败时保存仍应保持锁定');
  cfgMode = 'ok';
  sb2.elements.btnReloadConfig.click();
  await wait(40);
  assert.strictEqual(sb2.elements.btnSave.disabled, false, '重载成功后必须解锁保存');
  assert.strictEqual(sb2.elements.btnReloadConfig.hidden, true, '重载成功后必须隐藏「重新加载」按钮');
  assert.ok(sb2.elements.inputApiKey.placeholder.includes('sk-****1234'), '重载成功后应回显新掩码');

  // 3) 引导页：已完成时默认 done，可回看 guide / disclaimer；?view=guide 直达 guide
  const ob1 = loadOnboardingSandbox({ ack: true, guide: true });
  await wait(30);
  assert.strictEqual(ob1.elements.stepDone.hidden, false, 'ack+guide 时默认进入 #step-done');
  assert.strictEqual(ob1.elements.stepGuide.hidden, true);
  ob1.elements.btnReviewGuide.click();
  assert.strictEqual(ob1.elements.stepGuide.hidden, false, '点击回看使用说明应切回 #step-guide');
  assert.strictEqual(ob1.elements.stepDone.hidden, true);
  ob1.elements.btnReviewDisclaimer.click();
  assert.strictEqual(ob1.elements.stepDisclaimer.hidden, false, '点击回看免责声明应切回 #step-disclaimer');
  assert.strictEqual(ob1.elements.stepGuide.hidden, true);

  const ob2 = loadOnboardingSandbox({ ack: true, guide: true, search: '?view=guide' });
  await wait(30);
  assert.strictEqual(ob2.elements.stepGuide.hidden, false, '?view=guide 时即使已完成也必须直达 #step-guide');
  assert.strictEqual(ob2.elements.stepDone.hidden, true, '?view=guide 时不得被异步状态覆盖为 #step-done');
});

test('34.visible_question_reference: 题面和单选题数忽略隐藏的上一题', () => {
  const { api, doc, h, cleanup } = loadContentSandbox();
  try {
    const speaking = (question) => h('div', { class: 'individual-presentation' }, [
      h('div', { class: 'individual-presentation--_text', text: question })
    ]);
    const oldSpeaking = h('div', {}, [speaking('Old question about weather.')]);
    oldSpeaking.style.display = 'none';
    const speakingMain = h('div', { class: 'pclayout--main' }, [oldSpeaking, speaking('Current question about music.')]);
    doc.body.appendChild(speakingMain);
    assert.strictEqual(api.extractPageForAi('speaking_open').question, 'Current question about music.');
    speakingMain.remove();

    const choice = (question) => h('div', { class: 'questions--question single-choice--wrap' }, [
      h('span', { text: question }),
      h('div', { class: 'single-choice--options' }, [
        h('div', { class: 'single-choice--option', text: 'A. Blue' }),
        h('div', { class: 'single-choice--option', text: 'B. Green' })
      ])
    ]);
    const oldChoice = h('div', {}, [choice('Old choice question.')]);
    oldChoice.hidden = true;
    doc.body.appendChild(h('div', { class: 'pclayout--main' }, [oldChoice, choice('Current choice question.')]));
    const payload = api.extractPageForAi('objective_choice');
    assert.strictEqual(payload.items.length, 1);
    assert.strictEqual(payload.items[0].stem, 'Current choice question.');
    assert.strictEqual(api.detectPageProfile().subCount, 1);
  } finally {
    cleanup();
  }
});

test('35.course_catalog_respects_csp: 共享页面的课程目录只读路径不插入脚本', async () => {
  const runtimeCalls = [];
  let catalogAvailable = true;
  const { api, doc, h, cleanup } = loadContentSandbox({
    fetch: async () => catalogAvailable
      ? new MockResponse({ units: [{ id: 'u1', name: 'Unit 1', children: [
        { id: 'u1g1', role: 'group', name: 'Example exercise' }
      ] }] })
      : new MockResponse({}, { status: 503 }),
    onRuntimeMessage: async (msg) => {
      runtimeCalls.push(msg.type);
      return { ok: false };
    }
  });
  const originalCreate = doc.createElement.bind(doc);
  let inlineScripts = 0;
  doc.createElement = (tag) => {
    if (tag.toLowerCase() === 'script') inlineScripts++;
    return originalCreate(tag);
  };
  try {
    const result = await api.collectCourseSections('course-v1:local-fixture', { forceRefresh: true });
    assert.strictEqual(result.treeSource, 'api');
    assert.strictEqual(result.items[0].leaf, 'u1g1');

    catalogAvailable = false;
    doc.body.appendChild(h('a', {
      href: '#/course-v1:local-fixture/courseware/u1/u1g2/p_1',
      text: 'Visible exercise'
    }));
    const fallback = await api.collectCourseSections('course-v1:local-fixture', { forceRefresh: true });
    assert.strictEqual(fallback.treeSource, 'dom');
    assert.strictEqual(fallback.items[0].leaf, 'u1g2');

    assert.strictEqual(inlineScripts, 0);
    assert.strictEqual(runtimeCalls.filter((type) => type === 'EVAL' || type === 'CDP_ATTACH').length, 0);
  } finally {
    cleanup();
  }
});

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test('36.bg_security_cache_and_pack: AI_TEST发送方门禁、视觉不支持跨休眠持久化、引导锁链与白名单打包校验', async () => {
  const sharedCaches = createMemoryCaches();
  const configStorage = createMemoryConfigStorage();
  let fetchCalls = 0;

  // 1) AI_TEST 必须拦截非扩展页发送方，并兼容静态与动态扩展页 origin
  const bg1 = loadBackgroundSandbox({
    caches: sharedCaches,
    configStorage,
    grantedOrigins: ['https://api.openai.com/*'],
    fetch: async (_url, init) => {
      fetchCalls++;
      const body = JSON.parse(init.body || '{}');
      const hasImg = JSON.stringify(body.messages || []).includes('image_url');
      if (hasImg) {
        return new MockResponse(
          { error: { message: 'This model does not support image_url multimodal input' } },
          { status: 400 }
        );
      }
      return new MockResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"done":true,"actions":[{"id":"C1","op":"type","value":"ok"}]}' } }]
      });
    }
  });
  await bg1.exportsObj.saveAiConfig({
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-1234567890abcdef',
    model: 'text-only-model',
    expectedRevision: 0
  }, false);

  const callOnMessage = (sb, msg, sender) => new Promise((resolve) => {
    sb.listeners.onMessage(msg, sender, resolve);
  });

  const blockedRes = await callOnMessage(
    bg1,
    { type: 'AI_TEST' },
    { id: 'ext-test-id', url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html', tab: { id: 9 } }
  );
  assert.strictEqual(blockedRes.ok, false, '非扩展页触发 AI_TEST 必须被拦截');
  assert.strictEqual(blockedRes.err, 'forbidden-sender');
  assert.strictEqual(fetchCalls, 0, '被拦截的 AI_TEST 绝不能发出真实外部请求');

  bg1.chromeMock.runtime.getURL = (p) => (
    p === 'ai-settings.html'
      ? 'chrome-extension://dyn-guid-1234/ai-settings.html'
      : 'chrome-extension://ext-test-id/' + String(p || '')
  );
  assert.strictEqual(
    bg1.exportsObj.isExtensionSender({
      id: 'ext-test-id',
      url: 'chrome-extension://dyn-guid-1234/ai-settings.html?embedded=1',
      origin: 'chrome-extension://dyn-guid-1234'
    }),
    true,
    '开启 use_dynamic_url 后的内嵌设置页动态 origin 必须通过校验'
  );

  // 2) visionUnsupportedCache 跨 Service Worker 休眠重启持久化与清空联动
  const snap1 = await bg1.exportsObj.loadAiConfig();
  const stampRes = await callOnMessage(
    bg1,
    { type: 'GET_AI_CONFIG' },
    { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/ai-settings.html' }
  );
  assert.ok(snap1 && stampRes.configStamp);
  fetchCalls = 0;
  const r1 = await bg1.exportsObj.handleAiChat({
    taskType: 'generic_exercise',
    configStamp: stampRes.configStamp,
    allowFallback: true,
    payload: {
      controls: [{ id: 'C1', controlType: 'text_input', stem: 'Fill' }],
      screenshotDataUrl: 'data:image/jpeg;base64,QUJD'
    }
  }, { tab: { id: 1 } });
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.visionFallback, true);
  assert.strictEqual(fetchCalls, 2, '首次遇到不支持视觉的模型应先试视觉再自动降级纯文本');
  await delay(20);

  // 模拟 SW 休眠后冷启动新实例（共享底层 Cache API）
  let sawImageInColdStart = false;
  let coldFetchCalls = 0;
  const bg2 = loadBackgroundSandbox({
    caches: sharedCaches,
    configStorage,
    grantedOrigins: ['https://api.openai.com/*'],
    fetch: async (_url, init) => {
      coldFetchCalls++;
      const body = JSON.parse(init.body || '{}');
      if (JSON.stringify(body.messages || []).includes('image_url')) {
        sawImageInColdStart = true;
      }
      return new MockResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"done":true,"actions":[{"id":"C1","op":"type","value":"ok"}]}' } }]
      });
    }
  });
  assert.strictEqual(bg2.exportsObj.visionUnsupportedCache.size, 0, '冷启动初始内存 Set 为空');
  const stampRes2 = await callOnMessage(
    bg2,
    { type: 'GET_AI_CONFIG' },
    { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/ai-settings.html' }
  );
  const r2 = await bg2.exportsObj.handleAiChat({
    taskType: 'generic_exercise',
    configStamp: stampRes2.configStamp,
    allowFallback: true,
    payload: {
      controls: [{ id: 'C1', controlType: 'text_input', stem: 'Fill' }],
      screenshotDataUrl: 'data:image/jpeg;base64,QUJD'
    }
  }, { tab: { id: 1 } });
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.visionFallback, true);
  assert.strictEqual(sawImageInColdStart, false, 'SW 重启后应从持久化缓存恢复，跳过无效图片发送');
  assert.strictEqual(coldFetchCalls, 1, 'SW 重启后只需 1 次纯文本请求');

  await bg2.exportsObj.saveAiConfig({ expectedRevision: stampRes2.revision }, true);
  assert.strictEqual(bg2.exportsObj.visionUnsupportedCache.size, 0, '清空配置后视觉降级缓存应同步清空');

  // 3) loadOnboardState 并发等待写锁链且不死锁
  const pSave = bg2.exportsObj.saveOnboardState({ ack: true, guide: true });
  const pLoad = bg2.exportsObj.loadOnboardState();
  const [, loadedOnboard] = await Promise.all([pSave, pLoad]);
  assert.deepStrictEqual(plain(loadedOnboard), { ack: true, guide: true });

  // 4) manifest use_dynamic_url 与白名单打包器校验
  const manifestJson = JSON.parse(readSource('manifest.json'));
  assert.strictEqual(
    manifestJson.web_accessible_resources[0].use_dynamic_url,
    true,
    'web_accessible_resources 必须开启 use_dynamic_url 防指纹探测'
  );
  const packMod = require(path.join(ROOT_DIR, 'scripts', 'pack.js'));
  assert.ok(!packMod.WHITELIST_FILES.some((f) => /逆向|test|package\.json|scripts/i.test(f)), '白名单严禁包含内部留档与测试文件');
  const zipBuf = packMod.buildZipBuffer(
    packMod.WHITELIST_FILES.map((name) => ({
      name,
      data: fs.readFileSync(path.join(ROOT_DIR, name)),
      mtime: new Date(1700000000000)
    }))
  );
  const entryNames = packMod.readZipEntryNames(zipBuf);
  assert.deepStrictEqual(entryNames, packMod.WHITELIST_FILES, '生成的 ZIP 中央目录条目必须与运行白名单完全一致');
});

test('37.ai_settings_save_clears_plaintext_and_unifies_mask: 保存密钥后清空明文、复位密码框并统一前4后4掩码', async () => {
  let savedRev = 1;
  const sb = loadAiSettingsSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_THEME_PREF') return { ok: true, theme: 'light' };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true,
          revision: savedRev,
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-flash',
          hasKey: false,
          keyMask: ''
        };
      }
      if (msg.type === 'SET_AI_CONFIG') {
        savedRev = 2;
        return {
          ok: true,
          revision: savedRev,
          hasKey: true,
          keyMask: 'sk-a****7890'
        };
      }
      if (msg.type === 'AI_TEST') {
        return { ok: true, reply: 'OK', latencyMs: 18 };
      }
      return { ok: true };
    }
  });
  await delay(30);

  // 模拟用户点「显示」明文输入 API Key 后保存
  sb.elements.btnToggleKey.click();
  assert.strictEqual(sb.elements.inputApiKey.type, 'text');
  sb.elements.inputApiKey.value = 'sk-abcdef1234567890';
  sb.elements.inputApiKey.dispatchEvent({ type: 'input' });
  sb.elements.btnSave.click();
  await delay(40);

  assert.strictEqual(sb.elements.inputApiKey.value, '', '保存成功后独立页输入框必须清空明文 API Key');
  assert.strictEqual(sb.elements.inputApiKey.type, 'password', '保存成功后密码框必须重置回隐藏态');
  assert.strictEqual(sb.elements.btnToggleKey.getAttribute('aria-pressed'), 'false');
  assert.ok(sb.elements.inputApiKey.placeholder.includes('sk-a****7890'), '占位符应统一回显前 4 后 4 掩码');

  // 保存后直接点「测试连接」应复用已保存密钥 + 新版本号
  sb.sentMessages.length = 0;
  sb.elements.btnTest.click();
  await delay(30);
  const testMsg = sb.sentMessages.find((m) => m.type === 'AI_TEST');
  assert.ok(testMsg, '保存后直接测连应正常发出 AI_TEST');
  assert.strictEqual(testMsg.expectedRevision, 2);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(testMsg.config, 'apiKey'), false);
});

test('38.frontend_ui_a11y_and_dom_fixes: 问答Toast隔离、锁态与方向键、选词兜底、复选退选、滚屏截图与桌宠二级页休眠', async () => {
  const cdpShots = [];
  const abortedReqs = [];
  const { api, doc, h, win, cleanup } = loadContentSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true,
          configured: true,
          hostGranted: true,
          model: 'deepseek-chat',
          originPattern: 'https://api.deepseek.com/*',
          exactOrigin: 'https://api.deepseek.com',
          serviceSig: 'svc:' + 'd'.repeat(64),
          configStamp: 'v1',
          personaAvailable: true,
          personaLoaded: false
        };
      }
      if (msg.type === 'CDP_ATTACH' || msg.type === 'CDP_DETACH') return { ok: true };
      if (msg.type === 'CDP_SCREENSHOT') {
        cdpShots.push(msg.clip);
        return { ok: true, dataUrl: 'data:image/jpeg;base64,QUJD' };
      }
      if (msg.type === 'AI_ABORT') {
        abortedReqs.push(msg.reqId);
        return { ok: true };
      }
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      return { ok: true };
    }
  });

  try {
    api.boot();
    await delay(30);

    // 1) 主面板常驻 toast 不污染后续打开的 AI 问答页横幅
    api.closeSubpage();
    api.toast('主面板跟读已完成：98 分', true);
    assert.strictEqual(api.uiMsg.classList.contains('show'), true);
    api.openSubpage('chat');
    assert.strictEqual(api.uiAiChatToast.classList.contains('show'), false, '主面板遗留提示不得带入新打开的问答页');
    assert.strictEqual(api.uiAiChatToast.textContent, '');
    api.toast('问答页当前提示', true);
    assert.strictEqual(api.uiAiChatToast.classList.contains('show'), true, '问答页内产生的提示应正常展示');
    api.closeSubpage();
    api.openSubpage('chat');
    assert.strictEqual(api.uiAiChatToast.classList.contains('show'), false, '重进问答页应清除上一次会话提示');
    api.closeSubpage();

    // 2) lockUI 同步禁用对话人设按钮，解锁后四格分段栏支持键盘方向键导航
    api.lockUI(true, '评测中…');
    assert.strictEqual(api.uiAiPersonaBtn.disabled, true, '运行锁定期间 uiAiPersonaBtn 必须禁用');
    api.setWorkMode('basic');
    api.syncWorkModeUI();
    const beforeMode = api.uiMode.value;
    api.uiSegBtns[1].click();
    assert.strictEqual(api.uiMode.value, beforeMode, '运行锁定期间点击分段栏不得切换模式');

    api.lockUI(false);
    assert.strictEqual(api.uiAiPersonaBtn.disabled, false, '解锁后已配置状态下 uiAiPersonaBtn 应恢复可用');
    api.uiMode.value = 'auto';
    api.uiMode.dispatchEvent({ type: 'change' });
    assert.strictEqual(api.uiSegBtns[0].tabIndex, 0);
    assert.strictEqual(api.uiSegBtns[1].tabIndex, -1);
    api.uiSeg.dispatchEvent({ type: 'keydown', key: 'ArrowRight', target: api.uiSegBtns[0], preventDefault() {} });
    assert.strictEqual(api.uiMode.value, 'synthapi', '按右方向键应切换到第 2 格「免录音」');
    assert.strictEqual(api.uiSegBtns[1].tabIndex, 0);

    // 3) 选词填空 rawText 纯文本兜底必须映射还原词库原词（而非填入单字母）
    const clozeWords = api.parseBankedClozeAnswers(
      { rawText: '1. B\n2. C (sustainable)' },
      2,
      ['A. abandon', 'B. benefit', 'C. sustainable']
    );
    assert.deepStrictEqual(plain(clozeWords), ['benefit', 'sustainable']);

    // 4) 通用题型 checkbox_group 执行 check 时自动取消未在目标内的错误预勾选
    const mkCb = (label, checked) => {
      const inp = h('input', { type: 'checkbox' });
      inp.checked = !!checked;
      inp.addEventListener('click', () => { inp.checked = !inp.checked; });
      const wrap = h('label', { text: label }, [inp]);
      doc.body.appendChild(wrap);
      return inp;
    };
    const cbA = mkCb('A. First', false);
    const cbB = mkCb('B. Second', false);
    const cbC = mkCb('C. WrongPrechecked', true);
    const batchRes = await api.executeGenericActionBatch(
      [{ id: 'G1', op: 'check', values: ['A', 'B'] }],
      [{ id: 'G1', controlType: 'checkbox_group', el: cbA, optionEls: [cbA, cbB, cbC] }],
      { usedEval: false, cdpAttached: false }
    );
    assert.ok(batchRes.applied > 0);
    assert.strictEqual(cbA.checked, true, '目标项 A 应被勾选');
    assert.strictEqual(cbB.checked, true, '目标项 B 应被勾选');
    assert.strictEqual(cbC.checked, false, '非目标预勾选项 C 必须被取消勾选');
    const invalidBatch = await api.executeGenericActionBatch(
      [{ id: 'G1', op: 'check', values: ['A', 'Z'] }],
      [{ id: 'G1', controlType: 'checkbox_group', el: cbA, optionEls: [cbA, cbB, cbC] }],
      { usedEval: false, cdpAttached: false }
    );
    assert.strictEqual(invalidBatch.applied, 0);
    assert.deepStrictEqual([cbA.checked, cbB.checked, cbC.checked], [true, true, false], '非法项应拒绝整组，不改已有勾选');

    // 5) Set-of-Mark 截图在外层窗口发生文档滚动时叠加 scrollX / scrollY
    win.scrollX = 45;
    win.scrollY = 180;
    const quizBox = h('div', {
      class: 'pclayout--main',
      rect: { left: 60, top: 90, width: 500, height: 320 }
    });
    const ctrlEl = h('input', { type: 'text', rect: { left: 80, top: 120, width: 160, height: 32 } });
    quizBox.appendChild(ctrlEl);
    doc.body.appendChild(quizBox);
    const shotUrl = await api.captureSetOfMarkScreenshot(
      [{ id: 'C1', el: ctrlEl }],
      { keepCdpAttached: true, containerEl: quizBox }
    );
    assert.ok(shotUrl.startsWith('data:image/'));
    assert.strictEqual(cdpShots.length, 1);
    assert.strictEqual(cdpShots[0].x, 60 + 45, 'clip.x 必须叠加 window.scrollX');
    assert.strictEqual(cdpShots[0].y, 90 + 180, 'clip.y 必须叠加 window.scrollY');

    // 6) 伴读桌宠在打开二级页（.is-subpage-open）隐藏舞台时暂停 110ms 空转追踪
    const petSb = loadVioletPetSandbox({ petConfig: { initialEnabled: true, initialWalk: true } });
    petSb.card.classList.add('is-subpage-open');
    doc.dispatchEvent({ type: 'mousemove', clientX: 200, clientY: 200 });
    petSb.timers.advance(1100);
    assert.strictEqual(petSb.pet.getState().mode, 'idle', '二级页隐藏舞台期间桌宠不应触发视线追踪或散步');
    petSb.card.classList.remove('is-subpage-open');
    petSb.pet.syncLayout();
    petSb.pet.destroy();
  } finally {
    cleanup();
  }
});

test('39.universal_multipage_mixed_types_and_mode_guards: 跨题型多页泛化探测与回跳补做、同节多子标签连做防误停、基础模式精准提示与掩码按钮禁用', async () => {
  // 1) 非口语前置页完成度探测与同节多子标签 visitKey 区分
  const sbA = loadContentSandbox({
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g72/p_1'
  });
  try {
    await sbA.api.boot();
    const { h, doc, api, localStore } = sbA;
    // 无任何记录时，第 1 页应识别为未完成
    const resEmpty = await api.probeMultiPagePrevDone(1);
    assert.deepStrictEqual(plain(resEmpty.missingPages), [1], '无作答记录时第 1 页必须识别为缺失');

    // localStorage userstate.p_1 仅含文本答案（无 recordUrl）时也应识别为已完成
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_multi' }));
    localStore.setItem('course-v1:Test+Speaking6+2020_09-stu_multi-userstate.u5g72', JSON.stringify({
      p_1: { c_1_0: { text: 'Air travel saves time on long journeys.' } }
    }));
    const resTextDone = await api.probeMultiPagePrevDone(1);
    assert.deepStrictEqual(plain(resTextDone.missingPages), [], '仅含文本答案的前置页不应被误判为缺页');

    // 同小节子标签 + 页码 visitKey 区分（练习1 p_1 1/2 -> 练习1 p_1 2/2 -> 练习2 p_1 1/2）
    const tab1 = h('div', { class: 'circleTabItem active', text: '练习1', rect: { left: 10, top: 10, width: 60, height: 24 } });
    const tab2 = h('div', { class: 'circleTabItem', text: '练习2', rect: { left: 80, top: 10, width: 60, height: 24 } });
    const stepEl = h('div', { class: 'pclayout--step-fDVTV', text: '1/2', rect: { left: 10, top: 50, width: 40, height: 20 } });
    doc.body.appendChild(tab1);
    doc.body.appendChild(tab2);
    doc.body.appendChild(stepEl);

    const k1 = api.buildContinuousVisitKey();
    stepEl.textContent = '2/2';
    const k2 = api.buildContinuousVisitKey();
    tab1.className = 'circleTabItem';
    tab2.className = 'circleTabItem active';
    stepEl.textContent = '1/2';
    const k3 = api.buildContinuousVisitKey();
    assert.notStrictEqual(k1, k2, '同节不同页 visitKey 必须不同');
    assert.notStrictEqual(k1, k3, '同节不同子练习标签 visitKey 必须不同');
  } finally {
    sbA.cleanup();
  }

  // 2) 直接停在末页 2/2（单选+提交按钮）时，自动跳回 1/2 识别并填完简答题，再回到 2/2 选单选并成功提交
  let submitClicked = false;
  let aiChatCount = 0;
  let curPage = 2;
  const sbB = loadContentSandbox({
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g72/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'test-model',
          originPattern: 'https://api.example.com/*', exactOrigin: 'https://api.example.com',
          serviceSig: 'svc:' + 'e'.repeat(64), configStamp: 'v1'
        };
      }
      if (msg.type === 'EVAL') return { ok: true, value: JSON.stringify({ ok: true }) };
      if (msg.type === 'GET_SUBMIT_RECEIPT') {
        return submitClicked
          ? { ok: true, receipts: [mockFinalSubmitReceipt(msg.t, { path: '/course/api/v3/submit/u5g72/' })] }
          : { ok: true, receipts: [] };
      }
      if (msg.type === 'AI_CHAT') {
        aiChatCount++;
        if (msg.taskType === 'objective_choice') {
          return {
            ok: true,
            taskType: 'objective_choice',
            structured: { answers: [{ index: 1, choice: 'A' }] },
            rawText: '{}'
          };
        }
        if (msg.taskType === 'short_answer') {
          return {
            ok: true,
            taskType: 'short_answer',
            structured: {
              drafts: [
                { index: 1, draft: 'Air travel saves hours across long distances.' },
                { index: 2, draft: 'Direct flights are comfortable.' },
                { index: 3, draft: 'Trains reach city centers directly.' },
                { index: 4, draft: 'Trains stay calm and affordable.' }
              ]
            },
            rawText: '{}'
          };
        }
      }
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sbB;
    const rootCont = h('div', { id: 'rootContainer' });
    const prevBtn = h('button', { type: 'button', class: 'ant-btn prev', rect: { left: 100, top: 10, width: 40, height: 24 } });
    const nextBtn = h('button', { type: 'button', class: 'ant-btn next', rect: { left: 160, top: 10, width: 40, height: 24 } });
    rootCont.appendChild(h('div', { class: 'up-down' }, [prevBtn, nextBtn]));

    const stageHost = h('div', { class: 'mainContent-3AqDp' });
    rootCont.appendChild(stageHost);
    doc.body.appendChild(rootCont);

    // 创建第 1/2 页（4 题简答）和第 2/2 页（单选+提交按钮）节点并随 .prev/.next 动态挂载
    const saTas = [0, 1, 2, 3].map((idx) =>
      h('textarea', { class: 'writing--textarea-36VPs scoopFill_textarea', rect: { left: 420, top: 120 + idx * 50, width: 220, height: 38 } })
    );
    const page1Node = h('div', { class: 'pclayout--main-lr-ucaVP' }, [
      h('div', { class: 'undefined left' }, [
        h('div', { class: 'html-view', text: 'Question: Do you prefer to travel by air or by train?' })
      ]),
      h('div', { id: 'mainLrRight', class: 'undefined right' }, saTas.map((ta, i) =>
        h('div', { class: 'questions--questionDefault-2XLzl' }, [
          h('div', { text: (i + 1) + '. Write advantages.' }),
          ta
        ])
      )),
      h('div', { class: 'pclayout--step-fDVTV', text: '1/2' })
    ]);

    const optA = h('div', { class: 'single-choice--option', text: 'A. Air travel', rect: { left: 120, top: 220, width: 200, height: 32 } });
    const optB = h('div', { class: 'single-choice--option', text: 'B. Train travel', rect: { left: 120, top: 260, width: 200, height: 32 } });
    optA.addEventListener('click', () => { optA.classList.add('selected'); optB.classList.remove('selected'); });
    optB.addEventListener('click', () => { optB.classList.add('selected'); optA.classList.remove('selected'); });
    const submitBtn = h('button', { type: 'button', text: '提交', rect: { left: 320, top: 420, width: 80, height: 34 } });
    submitBtn.addEventListener('click', () => { submitClicked = true; });
    const page2Node = h('div', { class: 'pclayout--main' }, [
      h('div', { class: 'questions--question single-choice--wrap' }, [
        h('span', { text: 'Which is faster for international travel?' }),
        h('div', { class: 'single-choice--options' }, [optA, optB])
      ]),
      submitBtn,
      h('div', { class: 'pclayout--step-fDVTV', text: '2/2' })
    ]);

    const mountPage = (num) => {
      curPage = num;
      Array.from(stageHost.childNodes).forEach((ch) => stageHost.removeChild(ch));
      stageHost.appendChild(num === 1 ? page1Node : page2Node);
    };
    prevBtn.addEventListener('click', () => { if (curPage > 1) mountPage(curPage - 1); });
    nextBtn.addEventListener('click', () => { if (curPage < 2) mountPage(curPage + 1); });

    mountPage(2); // 初始直接停在 2/2 末页且第 1 页尚未做
    await api.boot();
    api.setWorkMode('ai');
    api.setAiActionMode('smart');
    api.setAutoNext(false);

    const mixedOk = await api.runAiFlowFromMainBtn('objective_choice', true);
    assert.strictEqual(mixedOk, true, '跨题型混合双页从 2/2 启动必须回跳补完 1/2 再提交成功');
    assert.strictEqual(curPage, 2, '补做完成后必须回到第 2/2 末页');
    assert.strictEqual(aiChatCount, 2, '第 1 页简答与第 2 页单选必须各自识别题型完成 AI 作答');
    assert.ok(saTas.every((ta) => String(ta.value || '').trim().length > 10), '第 1/2 页 4 个简答框必须全部自动补填');
    assert.strictEqual(optA.classList.contains('selected'), true, '第 2/2 页单选题目标选项 A 必须被选中');
    assert.strictEqual(submitClicked, true, '前置页补齐并回到末页后必须点击提交按钮');

    // 3) 基础模式遇到自由口语页面时精准拦截并引导 AI 模式，绝不误报「未识别到题目」
    Array.from(stageHost.childNodes).forEach((ch) => stageHost.removeChild(ch));
    stageHost.appendChild(h('div', { class: 'individual-presentation' }, [
      h('div', { class: 'individual-presentation--_text', text: 'Do you prefer to travel by air or by train?' })
    ]));
    api.setWorkMode('basic');
    api.syncWorkModeUI();
    api.uiBtn.click();
    await delay(20);
    const tipMsg = String((api.uiMsg && api.uiMsg.textContent) || '');
    assert.ok(tipMsg.includes('AI 模式'), '基础模式遇 AI 题型应引导切换 AI 模式');
    assert.strictEqual(tipMsg.includes('未识别到题目'), false, '基础模式遇自由口语绝不能误报「未识别到题目」');
  } finally {
    sbB.cleanup();
  }

  // 4) 设置页已保存密钥处于空掩码占位态时禁用切换按钮为「已掩码」，输入新密钥后恢复可用「显示」
  const sbSet = loadAiSettingsSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_THEME_PREF') return { ok: true, theme: 'light' };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true,
          revision: 4,
          baseUrl: 'http://127.0.0.1:3425/v1',
          model: 'deepseek-flash',
          hasKey: true,
          keyMask: '****'
        };
      }
      return { ok: true };
    }
  });
  await delay(30);
  assert.strictEqual(sbSet.elements.btnToggleKey.disabled, true, '空输入框回显掩码占位时切换按钮必须禁用');
  assert.strictEqual(sbSet.elements.btnToggleKey.textContent, '已掩码', '禁用态文案应明确提示「已掩码」');
  sbSet.elements.btnToggleKey.click();
  assert.strictEqual(sbSet.elements.inputApiKey.type, 'password', '掩码占位态绝不可切换为明文 text 输入框');

  sbSet.elements.inputApiKey.value = 'sk-new-secret-1234';
  sbSet.elements.inputApiKey.dispatchEvent({ type: 'input' });
  assert.strictEqual(sbSet.elements.btnToggleKey.disabled, false, '输入新密钥后切换按钮必须恢复可用');
  assert.strictEqual(sbSet.elements.btnToggleKey.textContent, '显示', '输入新密钥后按钮应恢复为「显示」');

  sbSet.elements.inputApiKey.value = '';
  sbSet.elements.inputApiKey.dispatchEvent({ type: 'input' });
  assert.strictEqual(sbSet.elements.btnToggleKey.disabled, true, '删空恢复掩码占位时按钮应再次禁用为「已掩码」');
  assert.strictEqual(sbSet.elements.btnToggleKey.textContent, '已掩码');
});

// 40. 多页句子跟读（.stepInfo 1/4 + button.next 写着下一节 + indexMap offset/c_1 + 全模式/全托管连做 + 复习态防空转与锁定目录拦截）
test('40.multipage_speaking_record_stepinfo_offsets_and_continuous', async () => {
  const pageSentences = {
    1: [
      'Do you prefer public transport or private transport?',
      'I prefer public transport because it is affordable.'
    ],
    2: [
      'Buses and subways reduce traffic congestion.',
      'Private cars are convenient for family trips.',
      'However, parking in downtown areas costs a lot more.',
      'Subways are usually much faster during rush hours.'
    ],
    3: [
      'Cycling is also becoming popular among young commuters.',
      'Clean energy buses help improve urban air quality.',
      'Overall, public transport saves both money and energy.'
    ],
    4: [
      'In the future, high-speed trains will connect more cities.',
      'People can read books while commuting by subway.',
      'That is why I choose public transport most of the time.'
    ]
  };

  let curPage = 1;
  let inReviewDom = false;
  let submittedCount = 0;
  let tab2Clicked = false;
  let activeTabIdx = 1;
  let mediaSeq = 0;
  let summaryApiEnabled = false;
  let sb = null;
  let answerList = {};
  let userstate = { p_1: { c_1: {} } };

  const indexMap = {
    p_1: { c_1: { offset: 0, rules: ['subjective_with_score', 'subjective_with_score'] } },
    p_2: { c_1: { offset: 2, rules: ['subjective_with_score', 'subjective_with_score', 'subjective_with_score', 'subjective_with_score'] } },
    p_3: { c_1: { offset: 6, rules: ['subjective_with_score', 'subjective_with_score', 'subjective_with_score'] } },
    p_4: { c_1: { offset: 9, rules: ['subjective_with_score', 'subjective_with_score', 'subjective_with_score'] } }
  };

  // 真实 Unipus 内层组件不直接挂载 indexMap，测试严格不从 props.courseSummary.summary 暴露 indexMap
  const reactProps = {
    get userstate() { return userstate; },
    courseSummary: { summary: { get answerList() { return answerList; } } },
    courseSummaryActions: {
      setUserAnswer: (idx, obj) => { answerList[idx] = obj; answerList[String(idx)] = obj; }
    },
    userstateActions: { saveData: (nextUs) => { if (nextUs && typeof nextUs === 'object') userstate = nextUs; } }
  };

  sb = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g231/p_1',
    fetch: async (url) => {
      if (summaryApiEnabled && String(url).includes('/course/api/pc/summary/') && String(url).includes('/u5g231/')) {
        return new MockResponse({ indexMap, questionsList: [] }, { status: 200 });
      }
      if (String(url).includes('/course/api/v3/clio/sig')) {
        return new MockResponse({ timestamp: '1700000000', sig: 'sig-test', appKey: 'ak-test' }, { status: 200 });
      }
      if (String(url).includes('/media/user_resource/cms/token')) {
        return new MockResponse({
          upToken: 'utok-test',
          fileKey: 'u5g231/audio_' + Math.random().toString(36).slice(2, 7) + '.wav',
          domain: 'https://cdn.example.com',
          zone: 'z0'
        }, { status: 200 });
      }
      if (String(url).includes('upload.qiniup.com')) {
        return new MockResponse({ ok: true }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_MEDIA_SINCE') {
        return { urls: ['https://ucontent.unipus.cn/test-fixtures/orig_' + (++mediaSeq) + '.mp3'] };
      }
      if (msg.type === 'GET_AUDIO') {
        return { ok: true, b64: Buffer.from('RIFF_TEST_AUDIO').toString('base64') };
      }
      if (msg.type === 'EVAL') {
        const val = vm.runInContext(msg.expr, sb.ctx);
        return { ok: true, value: String(val) };
      }
      return { ok: true };
    }
  });

  try {
    const { h, doc, win, localStore, api } = sb;
    doc.cookie = 'csrftoken=test-csrf';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_u5g231' }));
    localStore.setItem('unipusHelperSafePause', 'off');
    win.withOpen_id = (cb) => () => (typeof cb === 'function' ? cb('oid_u5g231') : 'oid_u5g231');
    win.AudioContext = class {
      async decodeAudioData() { return { duration: 0.2 }; }
      close() { return Promise.resolve(); }
    };
    win.OfflineAudioContext = class {
      constructor(ch, len) { this._len = Math.max(1, len || 3200); }
      createBufferSource() { return { buffer: null, playbackRate: { value: 1 }, connect: () => {}, start: () => {} }; }
      get destination() { return {}; }
      async startRendering() {
        const len = this._len;
        return { getChannelData: () => new Float32Array(len) };
      }
    };
    sb.ctx.WebSocket = class {
      constructor() {
        this.readyState = 1;
        this.binaryType = 'arraybuffer';
        setTimeout(() => { if (this.onopen) this.onopen(); }, 0);
      }
      send(data) {
        if ((typeof data === 'string' && data.includes('"stop"')) || (data && data.byteLength === 0)) {
          setTimeout(() => {
            if (this.onmessage) {
              this.onmessage({
                data: JSON.stringify({
                  code: 0,
                  finalResult: {
                    url: 'https://clio.example.com/eval_' + (++mediaSeq) + '.mp3',
                    result: { total: 96, accuracy: 96, fluency: 96, completeness: 100, details: [] }
                  }
                })
              });
            }
          }, 0);
        }
      }
      close() { this.readyState = 3; }
    };

    // 构造 Unipus 顶部子标签、右上角 .stepInfo、上下翻页、主内容区及右侧目录（含 5.3 无 <a> 锁定节点）
    const tab1Btn = h('div', { class: 'circleTabItem-2Nvif selected', text: '练习1', rect: { left: 10, top: 10, width: 60, height: 24 } });
    const tab2Btn = h('div', { class: 'circleTabItem-2Nvif', text: '练习2', rect: { left: 80, top: 10, width: 60, height: 24 } });
    doc.body.appendChild(h('div', { class: 'circleTabsBox-1PCCo' }, [tab1Btn, tab2Btn]));

    const stepCurSpan = h('span', { class: 'step-current', text: '1' });
    const stepDivSpan = h('span', { class: 'step-divider', text: '/' });
    const stepTotSpan = h('span', { class: 'step-count', text: '4' });
    const stepInfoBox = h('div', { class: 'stepInfo-1od1t stepInfo-116Xy', rect: { left: 720, top: 60, width: 40, height: 20 } }, [
      stepCurSpan, stepDivSpan, stepTotSpan
    ]);
    doc.body.appendChild(stepInfoBox);

    const prevBtn = h('button', { type: 'button', class: 'ant-btn prev ant-btn-primary', rect: { left: 700, top: 700, width: 32, height: 28 } });
    const nextBtn = h('button', { type: 'button', class: 'ant-btn next', rect: { left: 700, top: 740, width: 52, height: 28 } });
    doc.body.appendChild(h('div', { class: 'up-down' }, [prevBtn, nextBtn]));

    const mainTop = h('div', { id: 'main-top', class: 'pclayout--main-top-xcg9I' });
    const submitHost = h('div', { class: 'pclayout--submitContainer-3wB2J' });
    submitHost['__reactInternalInstance$40'] = {
      _currentElement: { _owner: null },
      _renderedChildren: {
        '.0': {
          _instance: {
            props: { courseId: 'course-v1:Test+Speaking6+2020_09', groupId: 'u5g231' },
            state: { state: { state: 1 } },
            loadFirstPassInfo() {},
            updateFlowState() {}
          }
        }
      }
    };
    doc.body.appendChild(mainTop);
    doc.body.appendChild(submitHost);

    const reviewResultBox = h('div', { class: 'uh-review-res', rect: { left: 200, top: 200, width: 200, height: 40 } });

    const sideLiCur = h('li', { class: 'menuline-item menuline-item-group active', rect: { left: 820, top: 200, width: 140, height: 24 } }, [
      h('a', { href: 'javascript:void(0)', title: 'Part 1 偏好类题型讲解', text: 'Part 1 偏好类题型讲解' })
    ]);
    const sideLiLocked = h('li', { class: 'menuline-item menuline-item-group', text: 'Part 1 观点类题型讲解', rect: { left: 820, top: 230, width: 140, height: 24 } });
    const sideMenu = h('div', { id: 'sidemenu', class: 'menu--menu-1yIDx' }, [
      h('div', { class: 'menuline' }, [h('ul', {}, [sideLiCur, sideLiLocked])])
    ]);
    doc.body.appendChild(sideMenu);

    const mountPage = (pageNum, optsMount) => {
      const mo = optsMount || {};
      curPage = pageNum;
      inReviewDom = !!mo.review;
      Array.from(mainTop.childNodes).forEach((ch) => mainTop.removeChild(ch));
      Array.from(submitHost.childNodes).forEach((ch) => submitHost.removeChild(ch));
      if (reviewResultBox.parentNode) reviewResultBox.parentNode.removeChild(reviewResultBox);

      stepCurSpan.textContent = String(pageNum);
      stepTotSpan.textContent = '4';
      stepInfoBox.style.display = 'block';
      // 真实页面 2/4、3/4、4/4 上 .next 按钮内部文本就是「下一节」
      nextBtn.textContent = pageNum >= 2 ? '下一节' : '';

      const sents = pageSentences[pageNum] || [];
      const ol = h('ol', { class: 'sentencesToRead--wrapper-1rriJ' });
      ol['__reactInternalInstance$test'] = {
        _currentElement: { _owner: { _instance: { props: reactProps }, _currentElement: { _owner: null } } }
      };
      sents.forEach((txt, idx) => {
        ol.appendChild(h('li', { class: 'sentencesToRead--item-MA7ZO' }, [
          h('span', { class: 'sentencesToRead--score-wrap-2bJci' }),
          h('div', { class: 'sentencesToRead--html-view-class-1V6QK', text: txt }),
          h('div', { class: 'sentencesToRead--record-pos-q4YSV' }, [
            h('div', { class: 'sentencesToRead--circle-player-wrap-1hD7Z' }, [
              h('svg', { class: 'audio--circle-player-1X3DV audio--icon-1qTdN' })
            ]),
            h('svg', { class: 'sentencesToRead--record-circle-player-1ADLj audio--circle-player-1X3DV audio--icon-1qTdN' }),
            h('svg', { class: 'sentencesToRead--record-circle-player-right-1w7mq audio--circle-player-1X3DV audio--icon-1qTdN' })
          ])
        ]));
      });
      mainTop.appendChild(ol);

      if (mo.review) {
        reviewResultBox.textContent = '本次得分：96分 历史最高：96分';
        doc.body.appendChild(reviewResultBox);
      } else if (pageNum === 4) {
        const sBtn = h('button', { type: 'button', class: 'ant-btn dragon-btn-huge ant-btn-primary', text: '提 交', rect: { left: 320, top: 640, width: 90, height: 36 } });
        sBtn.addEventListener('click', () => {
          submittedCount++;
          win.location.hash = '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g231/p_1?sequence=review';
          mountPage(1, { review: true });
        });
        submitHost.appendChild(sBtn);
      }
    };

    const mountTab2PureContent = () => {
      activeTabIdx = 2;
      tab1Btn.className = 'circleTabItem-2Nvif';
      tab2Btn.className = 'circleTabItem-2Nvif selected';
      Array.from(mainTop.childNodes).forEach((ch) => mainTop.removeChild(ch));
      Array.from(submitHost.childNodes).forEach((ch) => submitHost.removeChild(ch));
      if (reviewResultBox.parentNode) reviewResultBox.parentNode.removeChild(reviewResultBox);
      stepInfoBox.style.display = 'none';
      nextBtn.textContent = '下一节';
      win.location.hash = '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g232/p_1';
      mainTop.appendChild(h('div', { class: 'html-view', text: 'Tab 2 pure presentation content finished' }));
    };

    prevBtn.addEventListener('click', () => {
      if (activeTabIdx === 1 && curPage > 1) mountPage(curPage - 1, { review: inReviewDom });
    });
    nextBtn.addEventListener('click', () => {
      if (activeTabIdx === 1 && curPage < 4) mountPage(curPage + 1, { review: inReviewDom });
    });
    tab2Btn.addEventListener('click', () => {
      tab2Clicked = true;
      mountTab2PureContent();
    });

    // 1) 验证右上角 .stepInfo 解析，以及无 AI 配置下基础模式从 4/4 回跳补完 1..3/4 并全偏移提交
    mountPage(4, { review: false });
    await api.boot();
    api.setWorkMode('basic');
    api.setAutoNext(false);
    assert.strictEqual(api.readPageStepInfo(), '4/4', '必须识别右上角 .stepInfo-1od1t 页码为 4/4');
    api.refreshProfileBar();
    assert.ok(api.uiBtn.textContent.includes('4/4'), '多页跟读主按钮文案应展示当前分页进度 4/4');

    const okFromLast = await api.runStageA(96);
    assert.strictEqual(okFromLast, true, '基础模式从 4/4 启动并补齐前页：' + api.getStepText() + ' ' + api.uiMsg.textContent);
    assert.strictEqual(submittedCount, 1, '必须点击 4/4 提交按钮完成提交');
    for (let slot = 0; slot < 12; slot++) {
      assert.ok(answerList[slot] && answerList[slot].isDone, 'answerList[' + slot + '] 必须完整写入，不得错位或漏题');
    }
    assert.strictEqual(Object.keys(userstate.p_1.c_1).length, 2, '离线 404 下也应继承 c_1 并在 p_1.c_1 完整写入 2 题');
    assert.strictEqual(Object.keys(userstate.p_2.c_1).length, 4, '离线 404 下 p_2.c_1 应完整写入 4 题');
    assert.strictEqual(Object.keys(userstate.p_3.c_1).length, 3, '离线 404 下 p_3.c_1 应完整写入 3 题');
    assert.strictEqual(Object.keys(userstate.p_4.c_1).length, 3, '离线 404 下 p_4.c_1 应完整写入 3 题');
    const uniqueOfflineUrls = new Set(Array.from({ length: 12 }, (_, idx) => answerList[idx] && answerList[idx].recordUrl));
    assert.strictEqual(uniqueOfflineUrls.size, 12, '4 页 12 题 audioUrl 不得相互覆盖串音');
    assert.notStrictEqual(userstate.p_1.c_1[0].recordUrl, userstate.p_4.c_1[0].recordUrl, 'p_4 不得覆盖 p_1 槽位');

    // 2) 重置为 1/4 + 启用只读 /summary/ 接口 + AI 全托管模式：即使 2/4、3/4 翻页按钮写「下一节」仍需正向连评 1->4 并交卷，交卷进入 ?sequence=review 后自动跳练习2，并在锁定 5.3 处准确停机
    answerList = {};
    userstate = { p_1: { c_1: {} } };
    summaryApiEnabled = true;
    api.clearGroupSummaryCache();
    submittedCount = 0;
    tab2Clicked = false;
    activeTabIdx = 1;
    tab1Btn.className = 'circleTabItem-2Nvif selected';
    tab2Btn.className = 'circleTabItem-2Nvif';
    win.location.hash = '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g231/p_1';
    mountPage(1, { review: false });
    api.setWorkMode('ai');
    api.setAiActionMode('auto');
    api.setAutoNext(true);
    api.refreshProfileBar();
    assert.strictEqual(api.readPageStepInfo(), '1/4');
    assert.ok(api.uiBtn.textContent.includes('1/4'), 'AI 全托管下 1/4 主按钮应展示多页提示');

    api.uiBtn.click();
    const waitEnd = Date.now() + 40000;
    while (Date.now() < waitEnd && (!tab2Clicked || !(api.uiMsg && api.uiMsg.textContent.includes('锁定')))) {
      await delay(80);
    }
    assert.strictEqual(submittedCount, 1, 'AI 全托管从 1/4 启动必须自动翻完 1..4/4 并触发末页提交');
    assert.strictEqual(tab2Clicked, true, '提交进入 ?sequence=review (1/4) 后不得在复习态空转 2/4，必须直接切向练习2');
    for (let slot = 0; slot < 12; slot++) {
      assert.ok(answerList[slot] && answerList[slot].isDone, '全托管连评后 answerList[' + slot + '] 必须全满 12 题');
    }
    const uniqueFullUrls = new Set(Array.from({ length: 12 }, (_, idx) => answerList[idx] && answerList[idx].recordUrl));
    assert.strictEqual(uniqueFullUrls.size, 12, '全托管提交后 12 题音频必须独立对位');
    assert.strictEqual(Object.keys(userstate.p_2.c_1).length, 4, 'p_2.c_1 必须按 c_1 完整保留 4 题');
    const lastLockMsg = String((api.uiMsg && api.uiMsg.textContent) || '');
    assert.ok(lastLockMsg.includes('锁定'), '遇到无 <a> 子节点的未解锁 li.menuline-item-group 时必须准确识别为平台锁定并停止');
  } finally {
    sb.cleanup();
  }
});

// 41. P1 保存回执需全题项与本组校验防部分覆盖翻页 + P2 归档异步加载与清空竞态防复活及代次单调
test('41.save_receipt_all_targets_and_archive_hydrate_clear_race', async () => {
  // 1) [P1] 无提交按钮多题页回执部分覆盖与跨组串扰防御
  let curReceipts = [];
  const sb1 = loadContentSandbox({
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g72/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'test-model' };
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: curReceipts.map((receipt) => mockSaveReceipt(msg.t, receipt)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sb1;
    await api.boot();
    api.setWorkMode('ai');
    api.setAiActionMode('smart');
    api.setAutoNext(true);

    let nextClicked = false;
    const nextBtn = h('button', { type: 'button', class: 'ant-btn next', rect: { left: 500, top: 400, width: 40, height: 24 } });
    nextBtn.addEventListener('click', () => { nextClicked = true; });
    doc.body.appendChild(h('div', { class: 'up-down' }, [nextBtn]));
    const stepBox = h('div', { class: 'stepInfo-1od1t', text: '1/2' });
    doc.body.appendChild(stepBox);

    const saWrap = h('div', { class: 'pclayout--main' });
    const tas = [1, 2, 3, 4].map(() => h('textarea', { class: 'writing--textarea scoopFill_textarea' }));
    tas.forEach((ta) => saWrap.appendChild(ta));
    doc.body.appendChild(saWrap);

    // 1a) 4 题仅填 1 题 + 1 条成功 POST 回执 -> 绝不能判平台已保存，也不得翻页
    tas[0].value = 'only-first-answered';
    curReceipts = [{ path: '/course/api/pc/userstate/u5g72/' }];
    const p1a = await api.submitAiPage(null, 'short_answer');
    assert.strictEqual(p1a, false, '4 题仅填 1 题且仅 1 条 POST 回执时 submitAiPage 必须返回 false');
    assert.ok(api.getStepText().includes('待核对'), '状态栏必须停留在待核对');
    assert.strictEqual(nextClicked, false, '仅填 1 题+1 条回执时绝不能翻页');

    // 1b) 4 题均填入但多页场景仅收到 1 条 POST 回执（无 4 条新草稿） -> 仍必须停在待核对不得翻页
    tas.forEach((ta, i) => { ta.value = 'filled-' + (i + 1); });
    const p1b = await api.submitAiPage(null, 'short_answer', { expectedCount: 4, appliedCount: 4 });
    assert.strictEqual(p1b, false, '4 题仅 1 条成功 POST 回执且无 4 条新草稿时不得判为整页成功');
    assert.strictEqual(nextClicked, false, '部分回执未达全题数时绝不能自动翻页');

    // 1c) 收到 4 条其他题组 (/u5g65/) 残留 POST 回执 -> 必须按当前 group (u5g72) 过滤不误认
    stepBox.style.display = 'none';
    curReceipts = [1, 2, 3, 4].map((idx) => ({
      path: '/course/api/pc/userstate/u5g65/?q=' + idx
    }));
    const p1c = await api.submitAiPage(null, 'short_answer', { expectedCount: 4, appliedCount: 4 });
    assert.strictEqual(p1c, false, '非当前题组 u5g65 的成功回执不得误认为 u5g72 保存确认');

    // 1d) 收到 4 条当前题组 (/u5g72/) 成功 POST 回执且全部题已填 -> 确认为平台已保存并允许后续连做翻页
    curReceipts = [1, 2, 3, 4].map((idx) => ({
      path: '/course/api/pc/userstate/u5g72/?q=' + idx
    }));
    const p1d = await api.submitAiPage(null, 'short_answer', { expectedCount: 4, appliedCount: 4 });
    assert.strictEqual(p1d, true, '集齐 4 条本组成功 POST 回执后应确认平台已保存');
    assert.strictEqual(nextClicked, true, '确认全部 4/4 回执后应允许继续自动翻页');
    assert.ok(api.getArchiveDebugState().logs.some((l) => String((l && l.text) || '').includes('回执确认 4/4 题')), '日志必须明确记录回执确认 4/4 题');

    api.setAutoNext(false);
    for (const ta of tas.slice(1)) ta.remove();
    for (const ok of [true, false]) {
      const fillStartTs = Date.now();
      curReceipts = [{ path: '/course/api/pc/userstate/u5g72/', ok, statusCode: ok ? 200 : 500, startedAt: fillStartTs - 3000 }];
      const saved = await api.submitAiPage(null, 'short_answer', { expectedCount: 1, appliedCount: 1, fillStartTs });
      assert.strictEqual(saved, false, '迟到的成功不能证明本次保存，迟到的失败也不能归到本次');
      assert.doesNotMatch(api.getStepText(), /保存回执异常/);
    }
  } finally {
    sb1.cleanup();
  }

  // 2) [P2] 后台归档 LOAD_ARCHIVE_DATA 挂起期间执行清空 -> 迟到旧负载返回时绝不复活旧消息且 epoch 绝不回退
  const bg = loadBackgroundSandbox();
  const extSender = { id: 'ext-test-id', tab: { id: 1, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } };
  const sendBgMsg = (msg) => new Promise((resolve) => {
    bg.listeners.onMessage(msg, extSender, resolve);
  });

  // 预置 epoch=1 的旧聊天记录与旧日志
  const clrChat1 = await bg.exportsObj.saveArchiveBucket('chat', [], { clear: true });
  const clrLogs1 = await bg.exportsObj.saveArchiveBucket('logs', [], { clear: true });
  await bg.exportsObj.saveArchiveBucket('chat', [{
    id: 'c_stale',
    ts: clrChat1.clearedAt + 50,
    role: 'user',
    content: 'stale-message',
    serviceSig: 'svc:' + 'e'.repeat(64),
    accountSig: 'stu_race'
  }]);
  await bg.exportsObj.saveArchiveBucket('logs', [{
    t: clrLogs1.clearedAt + 50,
    ts: '12:00:00',
    tone: 'info',
    text: 'stale-log-entry'
  }]);

  let chatLoadStartedResolve;
  let logLoadStartedResolve;
  const chatLoadStarted = new Promise((r) => { chatLoadStartedResolve = r; });
  const logLoadStarted = new Promise((r) => { logLoadStartedResolve = r; });
  let releaseChatLoad;
  let releaseLogLoad;
  const chatLoadGate = new Promise((r) => { releaseChatLoad = r; });
  const logLoadGate = new Promise((r) => { releaseLogLoad = r; });
  let holdInitialChatLoad = true;
  let holdInitialLogLoad = true;

  const sb2 = loadContentSandbox({
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g72/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'test-model',
          originPattern: 'https://api.example.com/*', exactOrigin: 'https://api.example.com',
          serviceSig: 'svc:' + 'e'.repeat(64), configStamp: 'v1'
        };
      }
      if (msg.type === 'LOAD_ARCHIVE_DATA') {
        const res = await sendBgMsg(msg);
        if (msg.bucket === 'chat' && holdInitialChatLoad) {
          holdInitialChatLoad = false;
          chatLoadStartedResolve();
          await chatLoadGate;
        } else if (msg.bucket === 'logs' && holdInitialLogLoad) {
          holdInitialLogLoad = false;
          logLoadStartedResolve();
          await logLoadGate;
        }
        return res;
      }
      if (msg.type === 'SAVE_ARCHIVE_DATA') {
        return await sendBgMsg(msg);
      }
      return { ok: true };
    }
  });

  try {
    sb2.localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_race' }));
    const bootP = sb2.api.boot();
    await Promise.all([chatLoadStarted, logLoadStarted]);

    // 在旧 LOAD 尚未返回前触发清空，使后台与前台均推进到 epoch=2
    sb2.api.clearAiChatHistory();
    sb2.api.clearPersistedLogs();
    await delay(30);
    const midSt = sb2.api.getArchiveDebugState();
    assert.strictEqual(midSt.chatEpoch, 2, '清空后 chatArchiveEpoch 应已推进至 2');
    assert.strictEqual(midSt.logEpoch, 2, '清空后 logArchiveEpoch 应已推进至 2');

    // 放行携带着旧 epoch=1 与 stale-message/stale-log-entry 的迟到 LOAD 响应
    releaseChatLoad();
    releaseLogLoad();
    await bootP;
    await delay(30);

    const afterSt = sb2.api.getArchiveDebugState();
    assert.strictEqual(afterSt.chatMsgs.some((m) => m && m.content === 'stale-message'), false, '迟到旧 chat 快照绝不能复活 stale-message');
    assert.strictEqual(afterSt.logs.some((l) => l && l.text === 'stale-log-entry'), false, '迟到旧 logs 快照绝不能复活 stale-log-entry');
    assert.strictEqual(afterSt.chatEpoch, 2, '迟到 LOAD 绝不能把 chatArchiveEpoch 从 2 回退为 1');
    assert.strictEqual(afterSt.logEpoch, 2, '迟到 LOAD 绝不能把 logArchiveEpoch 从 2 回退为 1');

    // 清空并遭遇迟到 LOAD 后写入一条新消息，必须携带新 epoch=2 正常持久化进后台
    sb2.api.pushChatMessageForTest({
      id: 'c_fresh_msg',
      ts: Date.now() + 80,
      role: 'user',
      content: 'fresh-message-after-clear',
      serviceSig: 'svc:' + 'e'.repeat(64),
      accountSig: 'stu_race'
    });
    sb2.api.persistAiChatHistory();
    await delay(260);
    const bgChatAfter = await sendBgMsg({ type: 'LOAD_ARCHIVE_DATA', bucket: 'chat' });
    assert.strictEqual(bgChatAfter.ok, true);
    assert.strictEqual(bgChatAfter.epoch, 2);
    assert.strictEqual(bgChatAfter.items.length, 1, '清空后的新消息不得因旧 epoch 回退而被后台静默拒收');
    assert.strictEqual(bgChatAfter.items[0].content, 'fresh-message-after-clear');
  } finally {
    sb2.cleanup();
  }
});

// 42. 防原音串音、游离Audio回放校对、复习态2SVG识别、1/4跳末页再做一次、31.7D真分告警与4项泛化升级
test('41a.save_receipt_missing_request_start: 未配对的回执只按相关失败保守拦截', async () => {
  const path = '/course/api/save/u1g1';
  const cases = [
    { name: 'missing-start-error', receipt: { path, ok: false, statusCode: 500, startedAt: null }, draft: true, error: true },
    { name: 'missing-start-success', receipt: { path, startedAt: null } },
    { name: 'stale-error-without-request-id', receipt: { path, ok: false, statusCode: 500, requestId: '' }, stale: true, draft: true },
    { name: 'other-group-error', receipt: { path: '/course/api/save/u1g2', ok: false, statusCode: 500, startedAt: null }, draft: true }
  ];
  for (const scenario of cases) {
    const sb = loadContentSandbox({
      fastTimers: true,
      onRuntimeMessage: (msg) => {
        if (msg.type !== 'GET_SUBMIT_RECEIPT') return { ok: true, ack: true, guide: true };
        const details = scenario.stale ? { ...scenario.receipt, startedAt: msg.t - 3000 } : scenario.receipt;
        const receipts = [mockSaveReceipt(msg.t, details)];
        if (scenario.draft && !scenario.error) receipts.push(mockSaveReceipt(msg.t, { path, requestId: 'current' }));
        return { ok: true, receipts };
      }
    });
    try {
      const { api, doc, h, localStore } = sb;
      localStore.setItem('userInfo', JSON.stringify({ userId: 'stu1' }));
      await api.boot();
      const preDraftSnap = api.captureAutoSavedDraftSnapshot();
      const fillStartTs = Date.now();
      if (scenario.draft) {
        localStore.setItem('course-v1:Test+T1+2025-stu1-userstate.u1g1', JSON.stringify({ p_1: { c_1: 'new draft' } }));
      }
      doc.body.appendChild(h('div', { class: 'pclayout--main' }, [
        h('textarea', { class: 'writing--textarea', value: 'new draft' })
      ]));
      const saved = await api.submitAiPage(null, 'short_answer', { expectedCount: 1, appliedCount: 1, preDraftSnap, fillStartTs });
      const shouldConfirm = !!scenario.draft && !scenario.error;
      assert.strictEqual(saved, shouldConfirm, scenario.name + ' ' + api.getStepText());
      assert.strictEqual(/保存回执异常/.test(api.getStepText()), !!scenario.error, scenario.name);
      assert.strictEqual(!!localStore.getItem('unipusHelperLastSubmitMap'), shouldConfirm, scenario.name);
    } finally {
      sb.cleanup();
    }
  }
});

test('42.speaking_multipage_antibleed_audit_review_and_generalization', async () => {
  // === A) 防原音分片残留串音 + 游离 Audio（无 DOM <audio>）回放校对与串音检出 ===
  let recentMedia = [];
  let uploadSeq = 0;
  let answerListA = {};
  let userstateA = { p_1: { c_1: {} } };
  const reactPropsA = {
    get userstate() { return userstateA; },
    courseSummaryActions: { setUserAnswer: (idx, obj) => { answerListA[idx] = obj; } },
    userstateActions: { saveData: (n) => { if (n) userstateA = n; } }
  };
  const sbA = loadContentSandbox({
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g901/p_1',
    fetch: async (url) => {
      if (String(url).includes('/course/api/v3/clio/sig')) {
        return new MockResponse({ timestamp: '1700000000', sig: 'sig-a' }, { status: 200 });
      }
      if (String(url).includes('/media/user_resource/cms/token')) {
        uploadSeq++;
        return new MockResponse({
          upToken: 'utok',
          fileKey: 'u5g901/q' + uploadSeq + '_hosted.wav',
          domain: 'https://cdn.example.com',
          zone: 'z0'
        }, { status: 200 });
      }
      if (String(url).includes('upload.qiniup.com')) {
        return new MockResponse({ ok: true }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_MEDIA_SINCE') return { urls: recentMedia.slice() };
      if (msg.type === 'GET_AUDIO') return { ok: true, b64: Buffer.from('RIFF_A_' + msg.url).toString('base64') };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbA.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, localStore, api } = sbA;
    doc.cookie = 'csrftoken=csrf-a';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_a' }));
    win.withOpen_id = (cb) => () => (typeof cb === 'function' ? cb('oid_a') : 'oid_a');
    win.AudioContext = class {
      async decodeAudioData() { return { duration: 0.2 }; }
      close() { return Promise.resolve(); }
    };
    win.OfflineAudioContext = class {
      constructor(_c, l) { this._len = Math.max(1, l || 1600); }
      createBufferSource() { return { playbackRate: { value: 1 }, connect: () => {}, start: () => {} }; }
      get destination() { return {}; }
      async startRendering() { return { getChannelData: () => new Float32Array(this._len) }; }
    };
    const downloadedOrigUrls = [];
    sbA.ctx.WebSocket = class {
      constructor() {
        this.readyState = 1;
        setTimeout(() => { if (this.onopen) this.onopen(); }, 0);
      }
      send(data) {
        if (typeof data === 'string' && data.includes('"stop"')) {
          setTimeout(() => {
            if (this.onmessage) {
              this.onmessage({
                data: JSON.stringify({
                  code: 0,
                  finalResult: { url: '', result: { total: 96, accuracy: 96, fluency: 96, completeness: 100, details: [] } }
                })
              });
            }
          }, 0);
        }
      }
      close() {}
    };

    const ol = h('ol', { class: 'sentencesToRead--wrapper-1rriJ' });
    ol['__reactInternalInstance$a'] = {
      _currentElement: { _owner: { _instance: { props: reactPropsA }, _currentElement: { _owner: null } } }
    };
    const q1Demo = h('svg', { class: 'audio--circle-player-1X3DV' });
    const q1Replay = h('svg', { class: 'sentencesToRead--record-circle-player-right-1w7mq' });
    const q2Demo = h('svg', { class: 'audio--circle-player-1X3DV' });
    const q2Replay = h('svg', { class: 'sentencesToRead--record-circle-player-right-1w7mq' });

    q1Demo.addEventListener('click', () => {
      recentMedia = ['https://ucontent.unipus.cn/test-fixtures/q1_transport.mp3'];
      downloadedOrigUrls.push('click1');
    });
    q2Demo.addEventListener('click', () => {
      // 模拟上一题 HTTP 206 残留仍在 mediaSince 列表前部
      recentMedia = ['https://ucontent.unipus.cn/test-fixtures/q1_transport.mp3', 'https://ucontent.unipus.cn/test-fixtures/q2_study_morning.mp3'];
      downloadedOrigUrls.push('click2');
    });

    ol.appendChild(h('li', { class: 'sentencesToRead--item-MA7ZO' }, [
      h('div', { class: 'sentencesToRead--html-view-class', text: 'Do you prefer public transport or private transport?' }),
      h('div', { class: 'sentencesToRead--record-pos-q4YSV' }, [
        h('div', { class: 'sentencesToRead--circle-player-wrap-1hD7Z' }, [q1Demo]),
        h('svg', { class: 'sentencesToRead--record-circle-player-1ADLj' }),
        q1Replay
      ])
    ]));
    ol.appendChild(h('li', { class: 'sentencesToRead--item-MA7ZO' }, [
      h('div', { class: 'sentencesToRead--html-view-class', text: 'Do you prefer to study in the morning or evening?' }),
      h('div', { class: 'sentencesToRead--record-pos-q4YSV' }, [
        h('div', { class: 'sentencesToRead--circle-player-wrap-1hD7Z' }, [q2Demo]),
        h('svg', { class: 'sentencesToRead--record-circle-player-1ADLj' }),
        q2Replay
      ])
    ]));
    const subA = h('button', { type: 'button', text: '提 交', rect: { left: 200, top: 400, width: 80, height: 32 } });
    const resBannerA = h('div', { class: 'score-banner', text: '本次得分：96分' });
    subA.addEventListener('click', () => {
      subA.remove();
      doc.body.appendChild(resBannerA);
    });
    doc.body.appendChild(ol);
    doc.body.appendChild(subA);

    await api.boot();
    api.setWorkMode('basic');
    api.setAutoNext(false);

    const okClio = await api.runOrigAudioMode(true);
    assert.strictEqual(okClio, true, '第 2 题面对第 1 题残留 URL 仍须防串音去重后顺利抓全 2 题并提交');
    assert.notStrictEqual(answerListA[0].recordUrl, answerListA[1].recordUrl, '两题提交的音频不得重复');
    const hasGetAudioQ2 = sbA.runtimeCalls.some((m) => m.type === 'GET_AUDIO' && String(m.url).includes('q2_study_morning.mp3'));
    assert.strictEqual(hasGetAudioQ2, true, '第 2 题必须避开第 1 题残留原音并真实抓取第 2 题原音');

    // 无任何 DOM <audio> 元素，仅靠后台媒体记录验证回放校对（对位 vs 人为串音）
    assert.strictEqual(doc.querySelectorAll('audio').length, 0, '确认 DOM 中无 <audio> 标签（模拟 new Audio() 游离播放）');
    q1Replay.addEventListener('click', () => { recentMedia = [answerListA[0].recordUrl]; });
    q2Replay.addEventListener('click', () => { recentMedia = [answerListA[1].recordUrl]; });
    await api.runAuditCheck();
    assert.ok(api.uiMsg.textContent.includes('2/2 题全部对位正常'), '游离 Audio 回放校对应报 2/2 全部对位正常，而非未起播');

    // 人为制造第 1 题喇叭错播第 2 题音频
    const swappedQ1 = h('svg', { class: 'sentencesToRead--record-circle-player-right-1w7mq' });
    swappedQ1.addEventListener('click', () => { recentMedia = [answerListA[1].recordUrl]; });
    q1Replay.parentNode.replaceChild(swappedQ1, q1Replay);
    const badAudit = await api.auditPlayback(2, [answerListA[0].recordUrl, answerListA[1].recordUrl]);
    assert.ok(badAudit.mismatched.some((x) => x.includes('1号播成2号')), '串音场景下 auditPlayback 必须检出「1号播成2号」');
  } finally {
    sbA.cleanup();
  }

  // === B) 复习态 2-SVG 有原音识别 + 1/2 复习态自动翻末页点「再做一次」回第 1 页重刷 + 31.7 分核验告警 ===
  let pageB = 1;
  let reviewB = true;
  let submitScoreText = '本次得分：31.7';
  let nextAutoClickedB = false;
  let answerListB = {};
  let userstateB = { p_1: { c_1: {} } };
  const reactPropsB = {
    get userstate() { return userstateB; },
    courseSummaryActions: { setUserAnswer: (idx, obj) => { answerListB[idx] = obj; } },
    userstateActions: { saveData: (n) => { if (n) userstateB = n; } }
  };
  const sbB = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g902/p_1',
    fetch: async (url) => {
      if (String(url).includes('/media/user_resource/cms/token')) {
        return new MockResponse({
          upToken: 'utok-b',
          fileKey: 'u5g902/q_' + Math.random().toString(36).slice(2, 6) + '.wav',
          domain: 'https://cdn.example.com',
          zone: 'z0'
        }, { status: 200 });
      }
      if (String(url).includes('upload.qiniup.com')) return new MockResponse({ ok: true }, { status: 200 });
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbB.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, localStore, api } = sbB;
    doc.cookie = 'csrftoken=csrf-b';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_b' }));
    win.withOpen_id = (cb) => () => (typeof cb === 'function' ? cb('oid_b') : 'oid_b');

    const stepCurB = h('span', { class: 'step-current', text: '1' });
    doc.body.appendChild(h('div', { class: 'stepInfo-1od1t' }, [stepCurB, h('span', { text: '/2' })]));
    const prevBtnB = h('button', { type: 'button', class: 'ant-btn prev' });
    const nextBtnB = h('button', { type: 'button', class: 'ant-btn next' });
    doc.body.appendChild(h('div', { class: 'up-down' }, [prevBtnB, nextBtnB]));
    const stageB = h('div', { id: 'main-top' });
    const footB = h('div', { class: 'pclayout--submitContainer' });
    footB['__reactInternalInstance$42b'] = {
      _currentElement: { _owner: null },
      _renderedChildren: {
        '.0': {
          _instance: {
            props: { courseId: 'course-v1:Test+Speaking6+2020_09', groupId: 'u5g902' },
            state: { state: { state: 1 } },
            loadFirstPassInfo() {},
            updateFlowState() {}
          }
        }
      }
    };
    const sideCurB = h('li', { class: 'menuline-item menuline-item-group active' }, [h('a', { href: '#/course-v1:Test+Speaking6+2020_09/u5/u5g902', text: 'cur' })]);
    const sideNextB = h('li', { class: 'menuline-item menuline-item-group' }, [h('a', { href: '#/course-v1:Test+Speaking6+2020_09/u5/u5g903', text: 'next' })]);
    sideNextB.addEventListener('click', () => { nextAutoClickedB = true; });
    doc.body.appendChild(h('div', { id: 'sidemenu', class: 'menuline' }, [h('ul', {}, [sideCurB, sideNextB])]));
    doc.body.appendChild(stageB);
    doc.body.appendChild(footB);

    const mountB = (p, rev) => {
      pageB = p;
      reviewB = rev;
      stepCurB.textContent = String(p);
      Array.from(stageB.childNodes).forEach((c) => stageB.removeChild(c));
      Array.from(footB.childNodes).forEach((c) => footB.removeChild(c));
      const ol = h('ol', { class: 'sentencesToRead--wrapper' });
      ol['__reactInternalInstance$b'] = {
        _currentElement: { _owner: { _instance: { props: reactPropsB }, _currentElement: { _owner: null } } }
      };
      const controls = rev
        ? [
          h('div', { class: 'sentencesToRead--circle-player-wrap' }, [h('svg', { class: 'audio--circle-player' })]),
          h('svg', { class: 'sentencesToRead--record-circle-player-right' })
        ]
        : [
          h('div', { class: 'sentencesToRead--circle-player-wrap' }, [h('svg', { class: 'audio--circle-player' })]),
          h('svg', { class: 'sentencesToRead--record-circle-player' }),
          h('svg', { class: 'sentencesToRead--record-circle-player-right' })
        ];
      ol.appendChild(h('li', { class: 'sentencesToRead--item' }, [
        h('div', { class: 'sentencesToRead--html-view-class', text: p === 1 ? 'Sentence one in practice page one.' : 'Sentence two in practice page two.' }),
        h('div', { class: 'sentencesToRead--record-pos' }, controls)
      ]));
      stageB.appendChild(ol);
      if (rev) {
        stageB.appendChild(h('div', { class: 'score-banner', text: submitScoreText }));
        if (p === 2) {
          const agBtn = h('button', { type: 'button', text: '再做一次', rect: { left: 100, top: 400, width: 80, height: 32 } });
          agBtn.addEventListener('click', () => mountB(2, false));
          footB.appendChild(agBtn);
        }
      } else if (p === 2) {
        const subBtn = h('button', { type: 'button', text: '提 交', rect: { left: 100, top: 400, width: 80, height: 32 } });
        subBtn.addEventListener('click', () => {
          submitScoreText = '本次得分：31.7';
          mountB(1, true);
        });
        footB.appendChild(subBtn);
      }
    };
    prevBtnB.addEventListener('click', () => { if (pageB > 1) mountB(pageB - 1, reviewB); });
    nextBtnB.addEventListener('click', () => { if (pageB < 2) mountB(pageB + 1, reviewB); });

    mountB(1, true);
    await api.boot();
    api.setWorkMode('basic');
    api.setAutoNext(true);

    // 校验复习态 2 个 SVG 有原音识别 vs 无原音 2-SVG 识别
    const revLi = stageB.querySelector('li');
    assert.strictEqual(api.hasOrigAudioBtn(revLi), true, '复习态含 circle-player-wrap 的 2-SVG 题项必须识别为有原音');
    const noOrigLi = h('li', { class: 'sentencesToRead--item' }, [
      h('div', { class: 'sentencesToRead--record-pos-no-tone' }, [
        h('svg', { class: 'sentencesToRead--record-circle-player' }),
        h('svg', { class: 'sentencesToRead--record-circle-player-right' })
      ])
    ]);
    assert.strictEqual(api.hasOrigAudioBtn(noOrigLi), false, '无示范原音容器的 2-SVG 题项仍应识别为无原音');

    // 从 1/2 复习态（无 ?sequence=review，且仅 2/2 有「再做一次」）启动写分，并模拟提交后页面仅渲染 31.7 分
    const runLowRes = await api.runStageA(96);
    assert.strictEqual(runLowRes, false, '交卷后画面真分 31.7 显著低于 96 时必须触发真分核验告警并返回 false');
    assert.strictEqual(Object.keys(answerListB).length >= 2, true, '必须已跳转 2/2 点再做一次并回到 1/2 完成两页重刷');
    assert.ok(api.getStepText().includes('31.7'), '状态栏必须明确显示页面异常真分 31.7：' + api.getStepText() + ' ' + api.uiMsg.textContent);
    assert.ok(api.uiMsg.textContent.includes('告警'), '必须弹窗告警部分分页可能未入库');
    assert.strictEqual(nextAutoClickedB, false, '画面真分异常告警后绝不能自动跳下一节');
  } finally {
    sbB.cleanup();
  }

  // === C) 4 项泛化升级独立验证 ===
  const sbC = loadContentSandbox({
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u6/u6g1/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbC.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sbC;
    await api.boot();

    // C1) 同页多题型混排（单选 + 简答） -> 自动路由 generic_exercise
    const mixWrap = h('div', { class: 'pclayout--main' }, [
      h('ul', { class: 'single-choice--options' }, [
        h('li', { class: 'single-choice--option' }, [h('input', { type: 'radio', name: 'm1' }), h('span', { text: 'A. Yes' })]),
        h('li', { class: 'single-choice--option' }, [h('input', { type: 'radio', name: 'm1' }), h('span', { text: 'B. No' })])
      ]),
      h('textarea', { class: 'writing--textarea scoopFill_textarea' }),
      h('button', { type: 'button', text: '提 交' })
    ]);
    doc.body.appendChild(mixWrap);
    const profMix = api.detectPageProfile();
    assert.strictEqual(profMix.pageKind, 'generic_exercise', '同页同时出现单选与简答框必须自动路由至 generic_exercise');
    assert.ok(profMix.pageLabel.includes('复合混排'), '混排画像标题应标明复合混排题型');
    mixWrap.remove();

    // C2) 纯 React 18 __reactFiber$ 树下的状态读取与注入
    let alFib = {};
    let usFib = { p_1: { c_1: {} } };
    const fibRootProps = {
      get userstate() { return usFib; },
      courseSummary: { summary: { indexMap: { p_1: { c_1: { offset: 0, rules: ['subjective_with_score'] } } }, answerList: alFib } },
      courseSummaryActions: { setUserAnswer: (idx, obj) => { alFib[idx] = obj; } },
      userstateActions: { saveData: (n) => { if (n) usFib = n; } }
    };
    const olFib = h('ol', { class: 'sentencesToRead--wrapper' }, [
      h('li', { class: 'sentencesToRead--item' }, [h('div', { class: 'sentencesToRead--html-view-class', text: 'Fiber speaking sentence test.' })])
    ]);
    olFib['__reactFiber$v18'] = {
      return: {
        memoizedProps: {},
        return: { memoizedProps: fibRootProps, return: null }
      }
    };
    doc.body.appendChild(olFib);
    const metaFib = await api.probeReactMeta(1);
    assert.strictEqual(metaFib.ok, true, '纯 React 18 __reactFiber$ 必须成功探测元数据');
    assert.strictEqual(metaFib.compKey, 'c_1');
    const injFibOk = await api.injectAnswers(
      [{ total: 96, accuracy: 96, fluency: 96, completeness: 100, details: [] }],
      ['https://cdn.example.com/fib.wav'],
      metaFib
    );
    assert.strictEqual(injFibOk, true, '纯 React 18 __reactFiber$ 必须注入成功');
    assert.strictEqual(alFib[0].isDone, true);
    assert.strictEqual(usFib.p_1.c_1[0].score, 96);
    olFib.remove();

    // C3) 泛化角色扮演主观口语（无 individual-presentation 类名） + 数字步进分页器
    const roleBox = h('div', { class: 'role-play-container' }, [
      h('div', { class: 'html-view', text: 'Act as a travel agent and answer.' }),
      h('svg', { class: 'sentencesToRead--record-circle-player' })
    ]);
    const stepsEl = h('ul', { class: 'ant-steps' }, [
      h('li', { class: 'ant-steps-item', text: '1' }),
      h('li', { class: 'ant-steps-item ant-steps-item-active', text: '2' }),
      h('li', { class: 'ant-steps-item', text: '3' })
    ]);
    doc.body.appendChild(roleBox);
    doc.body.appendChild(stepsEl);
    assert.strictEqual(api.detectPageProfile().pageKind, 'speaking_open', '无 individual-presentation 类名的 role-play 录音页应泛化识别为 speaking_open');
    assert.strictEqual(api.readPageStepInfo(), '2/3', '无斜杠页码时应识别数字步进分页器为 2/3');
    roleBox.remove();
    stepsEl.remove();

    // C4) 窄屏溢出子标签先点击 .rightTabBtn 再切换溢出子标签
    let rightArrowClicked = false;
    let overflowTab2Clicked = false;
    const arrowRight = h('div', { class: 'tabBtn-1 rightTabBtn-2', text: '>', rect: { left: 95, top: 0, width: 15, height: 24 } });
    const t1 = h('div', { class: 'circleTabItem-2Nvif selected', text: '练习1', rect: { left: 0, top: 0, width: 60, height: 24 } });
    const t2 = h('div', { class: 'circleTabItem-2Nvif', text: '练习2', rect: { left: 140, top: 0, width: 60, height: 24 } });
    arrowRight.addEventListener('click', () => { rightArrowClicked = true; });
    t2.addEventListener('click', () => { overflowTab2Clicked = true; });
    const vp = h('div', { class: 'contentTabs-1YCzU', rect: { left: 0, top: 0, width: 100, height: 24 } }, [
      h('div', { class: 'circleTabsBox-1PCCo' }, [t1, t2]),
      arrowRight
    ]);
    doc.body.appendChild(vp);
    const jumpedTab = api.goNextQuestionOrSection({ auto: true });
    assert.strictEqual(jumpedTab, true);
    assert.strictEqual(rightArrowClicked, true, '目标子标签溢出右边界时必须先点击 rightTabBtn 滚入');
    assert.strictEqual(overflowTab2Clicked, true, '滚入后必须点击目标子标签');
  } finally {
    sbC.cleanup();
  }
});

test('43a.review_replay_preserves_sparse_slots_scores_and_page_identity', async () => {
  const course = 'course-v1:Test+Speaking6+2020_09';
  const review = '#/' + course + '/courseware/u5/u5g231/p_1?sequence=review';
  const url = name => 'https://clio.example.com/' + name + '.wav';
  const rules = Array(4).fill('subjective_with_score');
  const indexMap = { p_1: { c_1: { offset: 0, rules } } };
  for (const scenario of ['scores', 'route-during-read', 'account-before-write', 'step-before-write']) {
    const initialState = { p_1: { c_1: {} } };
    let state = plain(initialState);
    const answerList = {
      1: { recordUrl: url('zero'), score: 0, recordDetail: { score: 0, correctness: 0, smooth: 0, completed: 0 } },
      2: { recordUrl: url('unscored') },
      3: { recordUrl: url('scored'), pct: 0.82 }
    };
    let signalPending, resume;
    const pending = new Promise(resolve => { signalPending = resolve; });
    const hold = new Promise(resolve => { resume = resolve; });
    const sb = loadContentSandbox({
      hash: review, fastTimers: true,
      fetch: async () => {
        if (scenario === 'route-during-read') { signalPending(); await hold; }
        return new MockResponse({ code: 0, summary: { indexMap } });
      },
      onRuntimeMessage: async msg => {
        if (msg.type !== 'EVAL') return { ok: true };
        if (scenario.endsWith('before-write') && msg.expr.includes('healed:0')) { signalPending(); await hold; }
        return { ok: true, value: String(vm.runInContext(msg.expr, sb.ctx)) };
      }
    });
    try {
      const { api, doc, h, win, localStore } = sb;
      const oldKey = course + '-stu_replay_a-userstate.u5g231';
      const otherKey = scenario === 'account-before-write'
        ? course + '-stu_replay_b-userstate.u5g231' : course + '-stu_replay_a-userstate.u5g232';
      localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_replay_a' }));
      localStore.setItem(oldKey, JSON.stringify(initialState));
      localStore.setItem(otherKey, JSON.stringify(initialState));
      const step = h('div', { class: 'stepInfo', text: '1/2' });
      doc.body.appendChild(step);
      doc.body.appendChild(h('div', { class: 'score-banner', text: '本次得分：82' }));
      const wrapper = h('ol', { class: 'sentencesToRead--wrapper' }, [
        h('li', { class: 'sentencesToRead--item', text: 'A review sentence.' })
      ]);
      wrapper['__reactInternalInstance$replay'] = {
        _currentElement: { _owner: { _instance: { props: {
          get userstate() { return state; },
          courseSummary: { summary: { indexMap, answerList } },
          courseSummaryActions: { setUserAnswer() { throw new Error('回放修复不应更改答案汇总'); } },
          userstateActions: { saveData: next => { state = next; } }
        } }, _currentElement: { _owner: null } } }
      };
      doc.body.appendChild(wrapper);
      const healing = api.healReviewSpeakingReplayIfNeeded(true);
      if (scenario === 'scores') {
        assert.strictEqual(await healing, true);
        for (const stored of [state, JSON.parse(localStore.getItem(oldKey))]) {
          for (const entries of [stored.p_1.c_1, stored.p_1.c_1_0]) {
            assert.deepStrictEqual(Object.keys(entries), ['1', '2', '3']);
            assert.strictEqual(entries[1].recordUrl, url('zero'));
            for (const field of ['score', 'correctness', 'smooth', 'completed']) assert.strictEqual(entries[1][field], 0);
            assert.strictEqual(entries[2].recordUrl, url('unscored'));
            assert.strictEqual(entries[2].score, undefined);
            assert.strictEqual(entries[3].recordUrl, url('scored'));
            assert.strictEqual(entries[3].score, 82);
          }
        }
      } else {
        if (await Promise.race([pending.then(() => true), healing.then(() => false)]) !== true) {
          assert.fail('回放修复应已进入异步读取或排队写入');
        }
        if (scenario === 'route-during-read') win.location.hash = review.replace('u5g231', 'u5g232');
        if (scenario === 'account-before-write') localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_replay_b' }));
        if (scenario === 'step-before-write') step.textContent = '2/2';
        resume();
        assert.strictEqual(await healing, false);
        assert.deepStrictEqual(plain(state), initialState);
        assert.deepStrictEqual(JSON.parse(localStore.getItem(oldKey)), initialState);
        assert.deepStrictEqual(JSON.parse(localStore.getItem(otherKey)), initialState);
      }
    } finally { resume(); sb.cleanup(); }
  }
});

test('43.multipage_c1_0_replay_heal_and_post_submit_unlock_autonext', async () => {
  // === A) c_1 / c_1_0 双键原子批量写回 + localStorage 同步 + 历史复习态 3/4 回放自愈 ===
  let answerListA = {
    2: {
      recordUrl: 'https://clio.example.com/hist_p3_0.wav',
      score: 0.94,
      pct: 0.94,
      isDone: true,
      recordDetail: {
        recordUrl: 'https://clio.example.com/hist_p3_0.wav',
        score: 94,
        correctness: 95,
        smooth: 93,
        completed: 100
      }
    }
  };
  let userstateA = {
    p_1: { c_1: {} },
    p_2: { c_1: {} },
    p_3: { c_1: { 0: { recordUrl: 'https://clio.example.com/hist_p3_0.wav', score: 94, fluency: 93, accuracy: 95, completed: 100 } } }
  };
  const reactPropsA = {
    get userstate() { return userstateA; },
    courseSummary: {
      summary: {
        indexMap: {
          p_1: { c_1: { offset: 0, rules: ['subjective_with_score'] } },
          p_2: { c_1: { offset: 1, rules: ['subjective_with_score'] } },
          p_3: { c_1: { offset: 2, rules: ['subjective_with_score'] } }
        },
        answerList: answerListA
      }
    },
    courseSummaryActions: { setUserAnswer: (idx, obj) => { answerListA[idx] = obj; } },
    userstateActions: { saveData: (n) => { if (n) userstateA = n; } }
  };
  const sbA = loadContentSandbox({
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g231/p_1',
    fetch: async (url) => {
      if (String(url).includes('/course/api/pc/summary/')) {
        return new MockResponse({
          code: 0,
          summary: {
            indexMap: {
              p_1: { c_1: { offset: 0, rules: ['subjective_with_score'] } },
              p_2: { c_1: { offset: 1, rules: ['subjective_with_score'] } },
              p_3: { c_1: { offset: 2, rules: ['subjective_with_score'] } }
            }
          }
        }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbA.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, localStore, api } = sbA;
    const usKey = 'course-v1:Test+Speaking6+2020_09-stu_43-userstate.u5g231';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_43' }));
    localStore.setItem(usKey, JSON.stringify(userstateA));

    const stepBox = h('div', { class: 'stepInfo-1od1t', text: '1/4' });
    const ol = h('ol', { class: 'sentencesToRead--wrapper' }, [
      h('li', { class: 'sentencesToRead--item' }, [
        h('span', { class: 'sentencesToRead--score-wrap' }, [h('div', {}, [h('span')])]),
        h('div', { class: 'sentencesToRead--html-view-class', text: 'Question in page one.' })
      ])
    ]);
    ol['__reactInternalInstance$43'] = {
      _currentElement: { _owner: { _instance: { props: reactPropsA }, _currentElement: { _owner: null } } }
    };
    doc.body.appendChild(stepBox);
    doc.body.appendChild(ol);
    await api.boot();

    const batchOk = await api.injectMultiPageSpeakingBatch([
      {
        results: [{ total: 96, accuracy: 96, fluency: 95, completeness: 100, details: [] }],
        audioUrls: ['https://clio.example.com/p1_0.wav'],
        meta: { pageKey: 'p_1', compKey: 'c_1', baseOffset: 0 }
      },
      {
        results: [{ total: 95, accuracy: 94, fluency: 95, completeness: 100, details: [] }],
        audioUrls: ['https://clio.example.com/p2_0.wav'],
        meta: { pageKey: 'p_2', compKey: 'c_1', baseOffset: 1 }
      }
    ]);
    assert.strictEqual(batchOk, true, '多页原子批量写回必须成功');
    assert.strictEqual(userstateA.p_1.c_1_0[0].recordUrl, 'https://clio.example.com/p1_0.wav', 'p_1.c_1_0 必须同步写入音频链接');
    assert.strictEqual(userstateA.p_1.c_1[0].score, 96, 'p_1.c_1 必须同时写入分值');
    assert.strictEqual(userstateA.p_2.c_1_0[0].recordUrl, 'https://clio.example.com/p2_0.wav', 'p_2.c_1_0 必须同步写入音频链接');
    assert.strictEqual(userstateA.p_2.c_1[0].score, 95, 'p_2.c_1 必须同时写入分值');
    const savedLs1 = JSON.parse(localStore.getItem(usKey));
    assert.strictEqual(savedLs1.p_2.c_1_0[0].recordUrl, 'https://clio.example.com/p2_0.wav', 'localStorage 必须同步写入 p_2.c_1_0');

    // 切到历史 3/4 复习态（仅有 c_1 / answerList，缺失 c_1_0 导致喇叭灰显与无小分），验证自愈补齐
    delete userstateA.p_3.c_1_0;
    win.location.hash = '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g231/p_3?sequence=review';
    stepBox.textContent = '3/4';
    doc.body.appendChild(h('div', { class: 'score-banner', text: '本次得分：95.2' }));
    const healed = await api.healReviewSpeakingReplayIfNeeded(true);
    assert.strictEqual(healed, true, '历史复习态缺失 c_1_0 时必须触发自愈补齐');
    assert.strictEqual(userstateA.p_3.c_1_0[0].recordUrl, 'https://clio.example.com/hist_p3_0.wav', '自愈后 p_3.c_1_0 必须补齐音频链接');
    assert.strictEqual(userstateA.p_3.c_1_0[0].score, 94, '自愈后 p_3.c_1_0 必须补齐小分');
    const savedLs2 = JSON.parse(localStore.getItem(usKey));
    assert.strictEqual(savedLs2.p_3.c_1_0[0].recordUrl, 'https://clio.example.com/hist_p3_0.wav', '自愈后必须回落 localStorage p_3.c_1_0');
  } finally {
    sbA.cleanup();
  }

  // === B) 未提前扫描进度 + #sidemenu DOM 保持禁用未重绘时，交卷后自动重扫服务端 perm:1 并直跳 5.3 ===
  let submittedB = false;
  let courseProgressRequested = false;
  let answerListB = {};
  let userstateB = { p_1: { c_1: {} } };
  const reactPropsB = {
    get userstate() { return userstateB; },
    courseSummary: {
      summary: {
        indexMap: { p_1: { c_1: { offset: 0, rules: ['subjective_with_score'] } } },
        answerList: answerListB
      }
    },
    courseSummaryActions: { setUserAnswer: (idx, obj) => { answerListB[idx] = obj; } },
    userstateActions: { saveData: (n) => { if (n) userstateB = n; } }
  };
  const sbB = loadContentSandbox({
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g231/p_1',
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/media/user_resource/cms/token')) {
        return new MockResponse({
          upToken: 'utok-43',
          fileKey: 'u5g231/q1_43.wav',
          domain: 'https://cdn.example.com',
          zone: 'z0'
        }, { status: 200 });
      }
      if (u.includes('upload.qiniup.com')) return new MockResponse({ ok: true }, { status: 200 });
      if (u.includes('/course/api/course/')) {
        return new MockResponse({
          units: [{
            id: 'u5',
            caption: '5',
            name: 'Part 1 题型讲解',
            children: [
              {
                id: 'u5g68',
                name: 'Part 1 偏好类题型讲解',
                children: [
                  { id: 'u5g231', role: 'group', tab_type: 'task', name: '练习2' }
                ]
              },
              {
                id: 'u5g73',
                name: 'Part 1 观点类题型讲解',
                children: [
                  { id: 'u5g74', role: 'group', tab_type: 'task', name: '观点类练习1' }
                ]
              }
            ]
          }]
        }, { status: 200 });
      }
      if (u.includes('/course/api/v2/course_progress/')) {
        courseProgressRequested = true;
        assert.ok(u.includes('/419eb1d15e1b46d6a32ddee2a3f14ce8/'), '必须复用主世界 open_id 查询服务端单元解锁进度');
        return new MockResponse({
          code: 0,
          rt: {
            leafs: {
              u5g231: { state: { perm: 1, pass: submittedB ? 1 : 0 }, tab_type: 'task' },
              u5g74: { state: { perm: submittedB ? 1 : 0, pass: 0 }, tab_type: 'task' }
            }
          }
        }, { status: 200 });
      }
      if (u.includes('/progress/v2/')) {
        return new MockResponse({
          code: 0,
          data: { state: { state: submittedB ? 1 : 0, score_pct: submittedB ? 0.96 : 0 } }
        }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbB.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, localStore, api } = sbB;
    doc.cookie = 'csrftoken=csrf-43b';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_43b' }));
    win.withOpen_id = (cb) => () => (typeof cb === 'function' ? cb('419eb1d15e1b46d6a32ddee2a3f14ce8') : '419eb1d15e1b46d6a32ddee2a3f14ce8');

    // 模拟 Unipus 真实双层 div > div > li.menuline-item-group 目录，且 5.3 在 DOM 中始终保持 disabled 未局部重绘
    const li52 = h('li', { class: 'menuline-item menuline-item-group menuline-item-active' }, [
      h('div', { class: 'menuline-item-content' }, [
        h('a', { href: 'javascript:void(0)', title: 'Part 1 偏好类题型讲解', text: 'Part 1 偏好类题型讲解' }),
        h('div', { class: 'menu--menuState-oG1oa', text: '进行中' })
      ])
    ]);
    const li53 = h('li', { class: 'menuline-item menuline-item-group menuline-item-hover menuline-item-disabled' }, [
      h('div', { class: 'menuline-item-content' }, [
        h('span', { title: 'Part 1 观点类题型讲解', text: 'Part 1 观点类题型讲解' })
      ])
    ]);
    doc.body.appendChild(h('div', { id: 'sidemenu' }, [
      h('div', { class: 'menuline' }, [
        h('ul', {}, [
          h('div', { class: 'unit-wrapper' }, [
            h('div', {}, [h('div', {}, [li52])]),
            h('div', {}, [h('div', {}, [li53])])
          ])
        ])
      ])
    ]));

    const stageB = h('div', { id: 'main-top' });
    const olB = h('ol', { class: 'sentencesToRead--wrapper' }, [
      h('li', { class: 'sentencesToRead--item' }, [
        h('div', { class: 'sentencesToRead--html-view-class', text: 'Speaking unlock jump test sentence.' }),
        h('div', { class: 'sentencesToRead--record-pos' }, [
          h('svg', { class: 'sentencesToRead--record-circle-player' }),
          h('svg', { class: 'sentencesToRead--record-circle-player-right' })
        ])
      ])
    ]);
    olB['__reactInternalInstance$43b'] = {
      _currentElement: { _owner: { _instance: { props: reactPropsB }, _currentElement: { _owner: null } } }
    };
    const subBtnB = h('button', { type: 'button', text: '提 交', rect: { left: 100, top: 400, width: 80, height: 32 } });
    subBtnB.addEventListener('click', () => {
      submittedB = true;
      subBtnB.remove();
      stageB.appendChild(h('div', { class: 'score-banner', text: '本次得分：96' }));
      win.location.hash = '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g231/p_1?sequence=review';
    });
    stageB.appendChild(olB);
    doc.body.appendChild(stageB);
    const submitContainer43 = h('div', { class: 'pclayout--submitContainer' }, [subBtnB]);
    submitContainer43['__reactInternalInstance$43sc'] = {
      _currentElement: { _owner: null },
      _renderedChildren: {
        '.0': {
          _instance: {
            props: { courseId: 'course-v1:Test+Speaking6+2020_09', groupId: 'u5g231' },
            state: { state: { state: 1 } },
            loadFirstPassInfo() {},
            updateFlowState() {}
          }
        }
      }
    };
    doc.body.appendChild(submitContainer43);

    await api.boot();
    assert.strictEqual(api.readCourseScanCache('course-v1:Test+Speaking6+2020_09'), null, '提交前应处于未扫描课程进度状态');
    api.setWorkMode('basic');
    api.setAutoNext(true);

    const okB = await api.runStageA(96);
    api.setAutoNext(false);
    assert.strictEqual(okB, true, '提交与自动重扫跳转必须执行成功');
    assert.strictEqual(submittedB, true, '必须已触发提交');
    assert.strictEqual(courseProgressRequested, true, '未扫描进度时交卷后必须自动请求 course_progress 获取解锁状态');
    const cachedAfter = api.readCourseScanCache('course-v1:Test+Speaking6+2020_09');
    assert.ok(cachedAfter && Array.isArray(cachedAfter.items), '交卷后必须自动初始化课程进度缓存');
    const nextItem = cachedAfter.items.find((it) => it.leaf === 'u5g74');
    assert.ok(nextItem && !nextItem.locked, '5.3 必须依据服务端 perm:1 标记为已解锁');
    assert.strictEqual(
      win.location.hash,
      '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g73/u5g74/__main',
      '即便目录未重绘，仍须进入下一节 5.3 的网站默认入口'
    );
  } finally {
    sbB.cleanup();
  }
});

// 44. 官方 Redux(USERSTATE_REPLACE_DATA/SAVE_DATA + $ref + 双层 data-refContents/questionOffset) + 同节学习目标回补与底部蓝色箭头跨节续连
test('44.unipus_official_redux_userstate_wrapped_props_and_bottom_arrow_sibling_loop', async () => {
  // ---- 子用例 A：双层 React Fiber（innerProps 带 data-refContents/questionOffset + 只读 saveData）与 Redux store/$ref + p_1 脏嵌套自愈 ----
  let answerList = {};
  let summaryIndexMap = {};
  const reduxDispatches = [];
  const reduxState = {
    userstate: {
      'u5g69-review-version': { $ref: 'u5g69-v1' },
      'u5g69-v1': {
        p_1: { c_1_0: { p_1: { c_1_0: { 0: { score: 11 } } } } },
        p_2: { c_1_0: {} },
        p_3: { c_1_0: {} }
      },
      u5g69: {
        p_1: { c_1_0: { p_1: { c_1_0: { 0: { score: 11 } } } } },
        p_2: { c_1_0: {} },
        p_3: { c_1_0: {} }
      }
    },
    courseSummary: {
      u5g69: {
        get summary() {
          return { indexMap: summaryIndexMap, answerList };
        }
      }
    }
  };
  const reduxStore = {
    getState: () => reduxState,
    dispatch: (act) => {
      reduxDispatches.push(act);
      if (!act || !act.type) return act;
      if (act.type === 'USERSTATE_REPLACE_DATA' || act.type === 'USERSTATE_SAVE_DATA') {
        const g = String(act.groupId || '');
        const p = String(act.pageId || '');
        const c = String(act.comId || '');
        if (g && p && c) {
          reduxState.userstate[g] = reduxState.userstate[g] || {};
          reduxState.userstate[g][p] = Object.assign({}, reduxState.userstate[g][p]);
          reduxState.userstate[g][p][c] = Object.assign({}, act.payload || {});
        }
      }
      return act;
    }
  };
  const innerProps = {
    'data-refContents': [
      'Sentence six for page three test.',
      'Sentence seven for page three test.',
      'Sentence eight for page three test.'
    ],
    questionOffset: 5,
    get userstate() { return reduxState.userstate['u5g69-v1'].p_3.c_1_0; },
    userstateActions: { saveData: () => {} },
    courseSummaryActions: {
      setUserAnswer: (relIdx, val) => {
        // 模拟官方内层组件自动叠加 +questionOffset：若错误命中 innerProps 会导致跨页错位
        answerList[relIdx + 5] = val;
      }
    }
  };
  const outerProps = {
    realGroupId: 'u5g69',
    userstateDataId: 'u5g69-v1',
    store: reduxStore,
    get userstate() { return reduxState.userstate['u5g69-v1']; },
    courseSummary: {
      get summary() { return { indexMap: summaryIndexMap, answerList }; }
    },
    userstateActions: { saveData: () => {} },
    courseSummaryActions: {
      setUserAnswer: (slot, val) => {
        answerList[slot] = val;
      }
    }
  };

  let summaryApiOn = false;
  const sbA = loadContentSandbox({
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g69/p_3',
    fetch: async (url) => {
      const u = String(url);
      if (summaryApiOn && u.includes('/summary/')) {
        return new MockResponse({ code: 0, rt: { indexMap: summaryIndexMap, answerList } }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbA.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, api } = sbA;
    doc.body.appendChild(h('div', { class: 'stepInfo-1od1t' }, [
      h('span', { class: 'step-current', text: '3' }),
      h('span', { text: '/' }),
      h('span', { class: 'step-count', text: '3' })
    ]));
    const olA = h('ol', { class: 'sentencesToRead--wrapper' }, [
      h('li', { class: 'sentencesToRead--item' }, [h('div', { class: 'sentencesToRead--html-view-class', text: 'Sentence six for page three test.' })]),
      h('li', { class: 'sentencesToRead--item' }, [h('div', { class: 'sentencesToRead--html-view-class', text: 'Sentence seven for page three test.' })]),
      h('li', { class: 'sentencesToRead--item' }, [h('div', { class: 'sentencesToRead--html-view-class', text: 'Sentence eight for page three test.' })])
    ]);
    olA['__reactFiber$44'] = {
      memoizedProps: innerProps,
      return: {
        memoizedProps: outerProps,
        stateNode: { store: reduxStore },
        return: null
      }
    };
    doc.body.appendChild(olA);
    await api.boot();

    // 1) 离线无 /summary/ 时也能穿过 outerProps 读取 innerProps 的 data-refContents 与 questionOffset
    const meta3 = await api.probeReactMeta(3);
    assert.strictEqual(meta3.ok, true, 'probeReactMeta 必须成功');
    assert.strictEqual(meta3.baseOffset, 5, '离线无 indexMap 时应从 innerProps.questionOffset 读取真实页偏移 5');
    assert.strictEqual(meta3.hasVerifiedOffset, true, '命中 innerProps.questionOffset 应标记 hasVerifiedOffset=true');
    assert.deepStrictEqual(Array.from(meta3.refTexts || []), innerProps['data-refContents'], '双层包装下仍需从 innerProps 提取 data-refContents 文本');

    // 2) 全分页批量注入：验证未重复叠加 +5，且通过 Redux action 写入 $ref 目标 u5g69-v1 与 u5g69 并清除脏 p_1 键
    const batches = [
      {
        meta: { pageKey: 'p_1', compKey: 'c_1_0', baseOffset: 0 },
        audioUrls: ['https://cdn.example.com/p1_0.mp3', 'https://cdn.example.com/p1_1.mp3'],
        results: [
          { total: 95, accuracy: 95, fluency: 95, completeness: 100, details: [] },
          { total: 94, accuracy: 94, fluency: 94, completeness: 100, details: [] }
        ]
      },
      {
        meta: { pageKey: 'p_2', compKey: 'c_1_0', baseOffset: 2 },
        audioUrls: ['https://cdn.example.com/p2_0.mp3', 'https://cdn.example.com/p2_1.mp3', 'https://cdn.example.com/p2_2.mp3'],
        results: [
          { total: 96, accuracy: 96, fluency: 96, completeness: 100, details: [] },
          { total: 95, accuracy: 95, fluency: 95, completeness: 100, details: [] },
          { total: 93, accuracy: 93, fluency: 93, completeness: 100, details: [] }
        ]
      },
      {
        meta: { pageKey: 'p_3', compKey: 'c_1_0', baseOffset: 5 },
        audioUrls: ['https://cdn.example.com/p3_0.mp3', 'https://cdn.example.com/p3_1.mp3', 'https://cdn.example.com/p3_2.mp3'],
        results: [
          { total: 94, accuracy: 94, fluency: 94, completeness: 100, details: [] },
          { total: 95, accuracy: 95, fluency: 95, completeness: 100, details: [] },
          { total: 94, accuracy: 94, fluency: 94, completeness: 100, details: [] }
        ]
      }
    ];
    const okBatch = await api.injectMultiPageSpeakingBatch(batches, null);
    assert.strictEqual(okBatch, true, 'saveData 为只读空函数时，Redux 注入通道也必须返回成功');
    for (let slot = 0; slot < 8; slot++) {
      assert.ok(answerList[slot] && answerList[slot].isDone, 'answerList[' + slot + '] 必须精确落位，不能叠加 innerProps.questionOffset');
    }
    assert.ok(reduxDispatches.some((a) => a.type === 'USERSTATE_REPLACE_DATA'), '必须派发官方 USERSTATE_REPLACE_DATA');
    assert.ok(reduxDispatches.some((a) => a.type === 'USERSTATE_SAVE_DATA'), '必须派发官方 USERSTATE_SAVE_DATA');
    assert.ok(!('p_1' in reduxState.userstate['u5g69-v1'].p_1.c_1_0), 'u5g69-v1.p_1.c_1_0 中的非数字脏键 p_1 必须被清洗');
    assert.ok(!('p_1' in reduxState.userstate.u5g69.p_1.c_1_0), 'u5g69.p_1.c_1_0 中的非数字脏键 p_1 必须被清洗');
    assert.strictEqual(reduxState.userstate['u5g69-v1'].p_1.c_1_0[1].recordUrl, 'https://cdn.example.com/p1_1.mp3');
    assert.strictEqual(reduxState.userstate['u5g69-v1'].p_3.c_1_0[2].recordUrl, 'https://cdn.example.com/p3_2.mp3');

    // 3) 复习态残损恢复：人为破坏为仅剩嵌套 p_1 脏结构，调用 healReviewSpeakingReplayIfNeeded 自愈并通过 Redux 重写
    summaryApiOn = true;
    summaryIndexMap = {
      p_1: { c_1_0: { offset: 0, rules: [{}, {}] } },
      p_2: { c_1_0: { offset: 2, rules: [{}, {}, {}] } },
      p_3: { c_1_0: { offset: 5, rules: [{}, {}, {}] } }
    };
    win.location.hash = '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g69/p_1?sequence=review';
    doc.body.appendChild(h('div', { class: 'score-banner', text: '本次得分：94.4' }));
    reduxState.userstate['u5g69-v1'].p_1.c_1_0 = { p_1: { c_1_0: { 0: { recordUrl: 'https://cdn.example.com/p1_0.mp3', score: 95 } } } };
    reduxState.userstate.u5g69.p_1.c_1_0 = { p_1: { c_1_0: { 0: { recordUrl: 'https://cdn.example.com/p1_0.mp3', score: 95 } } } };

    const healed = await api.healReviewSpeakingReplayIfNeeded(true);
    assert.strictEqual(healed, true, '复习态检测到脏嵌套与缺失数字槽位时必须执行自愈并派发 Redux 更新');
    assert.ok(!('p_1' in reduxState.userstate['u5g69-v1'].p_1.c_1_0), '自愈后必须清除 p_1 脏键');
    assert.strictEqual(reduxState.userstate['u5g69-v1'].p_1.c_1_0[0].recordUrl, 'https://cdn.example.com/p1_0.mp3', '自愈必须恢复第 1 题音频 URL');
    assert.strictEqual(reduxState.userstate['u5g69-v1'].p_1.c_1_0[0].score, 95, '自愈必须恢复第 1 题得分');
    assert.strictEqual(reduxState.userstate['u5g69-v1'].p_1.c_1_0[1].recordUrl, 'https://cdn.example.com/p1_1.mp3', '自愈必须从 answerList 补回第 2 题音频 URL');
  } finally {
    sbA.cleanup();
  }

  // ---- 子用例 B：同节未完成学习目标自动补做 + 回到已做页通过 isVisitedLoop 与底部 .up-down button.next 跨节续连 ----
  let arrowClicks = 0;
  const sbB = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g71/u5g231/p_1',
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/course/api/course/')) {
        return new MockResponse({
          units: [{
            id: 'u5',
            caption: '5',
            name: 'Part 1 题型讲解',
            children: [
              {
                id: 'u5g71',
                name: 'Part 1 观点类题型讲解',
                children: [
                  { id: 'u5g229', role: 'group', tab_type: 'purecontent', name: '学习目标' },
                  { id: 'u5g231', role: 'group', tab_type: 'task', name: '练一练' }
                ]
              },
              {
                id: 'u5g73',
                name: 'Part 1 解释类题型讲解',
                children: [
                  { id: 'u5g74', role: 'group', tab_type: 'purecontent', name: '解释类学习目标' }
                ]
              }
            ]
          }]
        }, { status: 200 });
      }
      if (u.includes('/course/api/v2/course_progress/')) {
        return new MockResponse({
          code: 0,
          rt: {
            leafs: {
              u5g229: { state: { perm: 1, pass: 0 }, tab_type: 'purecontent' },
              u5g231: { state: { perm: 1, pass: 1 }, tab_type: 'task' },
              u5g74: { state: { perm: 0, pass: 0 }, tab_type: 'purecontent' }
            }
          }
        }, { status: 200 });
      }
      if (u.includes('/progress/v2/')) {
        return new MockResponse({ code: 0, data: { state: { state: 0 } } }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini', originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com', serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1' };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, localStore, api } = sbB;
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_44b' }));
    localStore.setItem('unipusHelperSafePause', 'off');
    win.withOpen_id = (cb) => () => (typeof cb === 'function' ? cb('419eb1d15e1b46d6a32ddee2a3f14ce8') : '419eb1d15e1b46d6a32ddee2a3f14ce8');

    const liCur = h('li', { class: 'menuline-item menuline-item-group menuline-item-active' }, [
      h('a', { href: 'javascript:void(0)', title: 'Part 1 观点类题型讲解', text: 'Part 1 观点类题型讲解' })
    ]);
    const liLockedNext = h('li', { class: 'menuline-item menuline-item-group menuline-item-disabled' }, [
      h('span', { title: 'Part 1 解释类题型讲解', text: 'Part 1 解释类题型讲解' })
    ]);
    doc.body.appendChild(h('div', { id: 'sidemenu' }, [h('ul', {}, [liCur, liLockedNext])]));

    const mainTopB = h('div', { id: 'main-top' }, [
      h('ol', { class: 'sentencesToRead--wrapper' }, [
        h('li', { class: 'sentencesToRead--item' }, [h('div', { class: 'sentencesToRead--html-view-class', text: 'Speaking sentence in u5g231.' })])
      ])
    ]);
    doc.body.appendChild(mainTopB);

    const arrowBtn = h('button', { type: 'button', class: 'ant-btn next', rect: { left: 236, top: 870, width: 52, height: 26 } }, [
      h('i', { class: 'iconfont icon-shouqijiexi' })
    ]);
    const upDownBox = h('div', { class: 'up-down' }, [arrowBtn]);
    doc.body.appendChild(upDownBox);

    arrowBtn.addEventListener('click', () => {
      arrowClicks++;
      win.location.hash = '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g73/u5g74/p_1';
      Array.from(mainTopB.childNodes).forEach((ch) => mainTopB.removeChild(ch));
      mainTopB.appendChild(h('div', { class: 'html-view', text: 'Unlocked u5g74 content rendered after clicking bottom arrow' }));
      arrowBtn.disabled = true;
    });

    await api.boot();
    api.setWorkMode('ai');
    api.setAiActionMode('auto');
    api.setAutoNext(true);
    api.startContinuousRunSession();

    // 1) 在 u5g231（练一练）完成且下一节 u5g74 锁定时，先自动跳往同节未完成模块 u5g229（学习目标）而非原地报错停止
    const sibJumpRes = await api.tryRefreshProgressAndJumpNextSection({ afterSubmit: true, silentToast: true });
    assert.strictEqual(sibJumpRes.jumped, true, '存在未访问的同节学习目标时必须自动跳转补做');
    assert.strictEqual(
      win.location.hash,
      '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g71/u5g229/__main',
      '必须进入同节学习目标 u5g229 的网站默认入口'
    );

    // 2) 模拟补完 u5g229 后折返已做过的 u5g231 触发 isVisitedLoop：不得停机，必须透出并点击 .up-down button.next 进入锁定下一节 u5g74
    const visit229 = api.buildContinuousVisitKey();
    if (visit229) api.continuousVisitedSecs.add(visit229);
    win.location.hash = '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g71/u5g231/p_1';
    const visit231 = api.buildContinuousVisitKey();
    if (visit231) api.continuousVisitedSecs.add(visit231);

    api.scheduleContinuousNextExercise('course-v1:Test+Speaking6+2020_09|u5g229|p_1', api.continuousRunEpoch, '');
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline && (api.continuousRunActive || arrowClicks === 0)) {
      await delay(60);
    }
    assert.strictEqual(arrowClicks, 1, '折返已做模块且目录仍锁定时必须通过底部 .up-down button.next 箭头推进');
    assert.strictEqual(
      win.location.hash,
      '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g73/u5g74/p_1',
      '点击底部浅蓝箭头后路由必须进入下一节 u5g74'
    );
    assert.ok(
      Array.from(api.continuousVisitedSecs).some((k) => k.includes('|u5g74|')),
      '连续作答引擎必须继续接管新进入的 u5g74 小节'
    );
  } finally {
    sbB.cleanup();
  }
});

// 45. 归档作用域清理、聊天无本地明文镜像、日志账号隔离与清空失败回滚（问题 1、10、11）
test('45.archive_scope_clear_no_chat_mirror_account_logs_and_rollback', async () => {
  const SVC1 = 'svc:' + '1'.repeat(64);
  const SVC2 = 'svc:' + '2'.repeat(64);
  const bg = loadBackgroundSandbox();
  const extSender = { id: 'ext-test-id', tab: { id: 1, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } };
  const sendBgMsg = (msg) => new Promise((resolve) => {
    bg.listeners.onMessage(msg, extSender, resolve);
  });

  const baseTs = Date.now() - 5000;
  await bg.exportsObj.saveArchiveBucket('chat', [
    { id: 'c_a_s1', ts: baseTs + 10, role: 'user', content: 'A-S1 private chat', serviceSig: SVC1, accountSig: 'uid:stu_45a' },
    { id: 'c_a_s2', ts: baseTs + 20, role: 'user', content: 'A-S2 private chat', serviceSig: SVC2, accountSig: 'uid:stu_45a' },
    { id: 'c_b_s1', ts: baseTs + 30, role: 'user', content: 'B-S1 private chat', serviceSig: SVC1, accountSig: 'uid:stu_45b' }
  ]);
  await bg.exportsObj.saveArchiveBucket('logs', [
    { id: 'l_a_1', t: baseTs + 40, ts: '10:00:01', tone: 'ok', text: '学生A题干：What is climate change? 得分：96分', accountSig: 'uid:stu_45a' },
    { id: 'l_b_1', t: baseTs + 50, ts: '10:00:02', tone: 'ok', text: '学生B正常日志', accountSig: 'uid:stu_45b' }
  ]);

  const { createStorage } = createMockDom();
  const sharedStore = createStorage();
  sharedStore.setItem('userInfo', JSON.stringify({ userId: 'stu_45a' }));

  const sbA = loadContentSandbox({
    localStore: sharedStore,
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: SVC1, configStamp: 'v1'
        };
      }
      if (msg.type === 'LOAD_ARCHIVE_DATA' || msg.type === 'SAVE_ARCHIVE_DATA') {
        return await sendBgMsg(msg);
      }
      return { ok: true };
    }
  });
  try {
    await sbA.api.boot();
    await delay(40);
    sbA.api.openSubpage('chat');
    assert.ok(sbA.api.getArchiveDebugState().chatMsgs.some((m) => m.content === 'A-S1 private chat'));

    // 1) 点击「清空对话」并通过确认弹窗触发清理：验证仅删除 A+S1，保留 A+S2 与 B+S1
    const shadowRoot = sbA.doc.getElementById('unipus-helper-root')._shadow;
    const clearBtn = shadowRoot.querySelector('.uh-chat-thread .uh-clear-btn');
    assert.ok(clearBtn, 'AI 对话页必须存在清空对话按钮');
    clearBtn.click();
    const confirmDlg = shadowRoot.getElementById('uh-action-confirm-modal');
    assert.ok(confirmDlg && confirmDlg.open, '点击清空对话必须打开确认弹窗');
    assert.ok(confirmDlg.textContent.includes('当前账号与当前 AI 服务'), '确认文案必须明确说明仅删除当前账号与当前 AI 服务');
    confirmDlg.close('confirm');
    await delay(50);

    const chatAfterClear = await bg.exportsObj.loadArchiveBucket('chat');
    assert.strictEqual(chatAfterClear.some((m) => m.id === 'c_a_s1'), false, 'A+S1 对话必须被精准删除');
    assert.strictEqual(chatAfterClear.some((m) => m.id === 'c_a_s2'), true, 'A+S2 对话必须原样保留');
    assert.strictEqual(chatAfterClear.some((m) => m.id === 'c_b_s1'), true, 'B+S1 对话必须原样保留');

    // 2) persistAiChatHistory 后页面 localStorage 不写明文聊天镜像
    sbA.api.pushChatMessageForTest({
      id: 'c_a_s1_fresh',
      ts: Date.now() + 200,
      role: 'user',
      content: 'Fresh A-S1 chat',
      serviceSig: SVC1,
      accountSig: 'uid:stu_45a'
    });
    sbA.api.persistAiChatHistory();
    await delay(230);
    assert.strictEqual(sharedStore.getItem('unipusHelperAiChat_v1'), null, 'persistAiChatHistory 绝不在 localStorage 写明文聊天镜像');
    assert.strictEqual(sbA.sessionStore.getItem('unipusHelperAiChat_v1'), null, 'sessionStorage 也不得残留聊天镜像');

    // 写入一条账号 A 的本地+后台日志
    sbA.api.logEvent('学生A实时题干：Describe your city 得分：98分', 'ok');
    await delay(260);
  } finally {
    sbA.cleanup();
  }

  // 验证 logs 桶作用域清理：账号 A 清空日志仅删除账号 A 日志，保留账号 B 日志
  const logsBeforeScopedClear = await bg.exportsObj.loadArchiveBucket('logs');
  assert.strictEqual(logsBeforeScopedClear.some((l) => l.accountSig === 'uid:stu_45a'), true);
  assert.strictEqual(logsBeforeScopedClear.some((l) => l.accountSig === 'uid:stu_45b'), true);

  // 旧版页面 localStorage 遗留聊天数据在 hydrate 后也必须被清理
  const sbLegacy = loadContentSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: SVC1, configStamp: 'v1'
        };
      }
      if (msg.type === 'SAVE_ARCHIVE_DATA') return await sendBgMsg(msg);
      return { ok: true };
    }
  });
  try {
    sbLegacy.localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_45leg' }));
    sbLegacy.localStore.setItem('unipusHelperAiChat_v1', JSON.stringify([
      { id: 'c_leg', ts: Date.now(), role: 'user', content: 'legacy chat', serviceSig: SVC1, accountSig: 'uid:stu_45leg' }
    ]));
    await sbLegacy.api.boot();
    sbLegacy.api.hydrateAiChatHistory(true);
    await delay(30);
    assert.strictEqual(sbLegacy.localStore.getItem('unipusHelperAiChat_v1'), null, '迁移旧版 localStorage 聊天记录后必须立即移除本地明文镜像');
  } finally {
    sbLegacy.cleanup();
  }

  // 3) 切换为账号 B：hydrateArchivesFromBg / readPersistedLogs 绝不展示账号 A 的日志与聊天
  sharedStore.setItem('userInfo', JSON.stringify({ userId: 'stu_45b' }));
  const sbB = loadContentSandbox({
    localStore: sharedStore,
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: SVC1, configStamp: 'v1'
        };
      }
      if (msg.type === 'LOAD_ARCHIVE_DATA' || msg.type === 'SAVE_ARCHIVE_DATA') {
        return await sendBgMsg(msg);
      }
      return { ok: true };
    }
  });
  try {
    await sbB.api.boot();
    await delay(50);
    const bLogs = sbB.api.readPersistedLogs(false);
    assert.strictEqual(bLogs.some((l) => String(l.text || '').includes('What is climate change') || String(l.text || '').includes('Describe your city')), false, '账号 B 的 readPersistedLogs 绝不能包含账号 A 的日志');
    assert.strictEqual(sbB.api.uiLogs.textContent.includes('What is climate change'), false, '账号 B 界面日志绝不能展示账号 A 的题干');
    assert.strictEqual(sbB.api.uiLogs.textContent.includes('Describe your city'), false, '账号 B 界面日志绝不能展示账号 A 的实时题干');
    assert.strictEqual(bLogs.some((l) => String(l.text || '').includes('学生B正常日志')), true, '账号 B 自身日志必须正常恢复展示');
    assert.strictEqual(sbB.api.getArchiveDebugState().chatMsgs.some((m) => String(m.content || '').includes('Fresh A-S1')), false, '账号 B 绝不能恢复账号 A 的对话');
  } finally {
    sbB.cleanup();
  }

  // 账号 A 清空自身日志时，后台 logs 桶仅删除 A 日志，严格保留账号 B 日志
  sharedStore.setItem('userInfo', JSON.stringify({ userId: 'stu_45a' }));
  const sbA2 = loadContentSandbox({
    localStore: sharedStore,
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: SVC1, configStamp: 'v1'
        };
      }
      if (msg.type === 'LOAD_ARCHIVE_DATA' || msg.type === 'SAVE_ARCHIVE_DATA') {
        return await sendBgMsg(msg);
      }
      return { ok: true };
    }
  });
  try {
    await sbA2.api.boot();
    await delay(40);
    sbA2.api.clearPersistedLogs();
    await delay(40);
    const logsAfterAClear = await bg.exportsObj.loadArchiveBucket('logs');
    assert.strictEqual(logsAfterAClear.some((l) => l.accountSig === 'uid:stu_45a'), false, '账号 A 清空日志后其后台日志必须被精准清除');
    assert.strictEqual(logsAfterAClear.some((l) => l.accountSig === 'uid:stu_45b'), true, '账号 A 清空日志绝不可误删账号 B 的后台日志');
  } finally {
    sbA2.cleanup();
  }

  // 4) 后台 SAVE_ARCHIVE_DATA clear:true 返回 { ok: false, err: 'cache-clear-failed' } 时，聊天与日志均回滚恢复并给出明确提示
  const sbFail = loadContentSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: SVC1, configStamp: 'v1'
        };
      }
      if (msg.type === 'LOAD_ARCHIVE_DATA') {
        if (msg.bucket === 'chat') {
          return {
            ok: true,
            epoch: 1,
            items: [{ id: 'c_keep', ts: Date.now() - 500, role: 'user', content: '待保留对话内容', serviceSig: SVC1, accountSig: 'uid:stu_45fail' }]
          };
        }
        return {
          ok: true,
          epoch: 1,
          items: [{ id: 'l_keep', t: Date.now() - 500, ts: '10:01:00', tone: 'ok', text: '待保留运行日志', accountSig: 'uid:stu_45fail' }]
        };
      }
      if (msg.type === 'SAVE_ARCHIVE_DATA') {
        if (msg.clear) return { ok: false, err: 'cache-clear-failed' };
        return { ok: true, epoch: 1 };
      }
      return { ok: true };
    }
  });
  try {
    sbFail.localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_45fail' }));
    await sbFail.api.boot();
    await delay(40);
    sbFail.api.openSubpage('chat');
    assert.ok(sbFail.api.uiAiChatMsgs.textContent.includes('待保留对话内容'));

    sbFail.api.clearAiChatHistory();
    await delay(40);
    assert.strictEqual(sbFail.api.getArchiveDebugState().chatMsgs.some((m) => m.content === '待保留对话内容'), true, '聊天清空失败必须回滚恢复原对话数据');
    assert.ok(sbFail.api.uiAiChatMsgs.textContent.includes('待保留对话内容'), '聊天界面必须回滚重绘原对话内容');
    const chatFailNotice = String((sbFail.api.uiAiChatToast && sbFail.api.uiAiChatToast.textContent) || '') + ' ' + String((sbFail.api.uiMsg && sbFail.api.uiMsg.textContent) || '');
    assert.ok(/失败|未生效|已恢复|回滚/.test(chatFailNotice), '聊天清空失败必须给出明确失败提示');

    sbFail.api.closeSubpage();
    sbFail.api.clearPersistedLogs();
    await delay(40);
    assert.strictEqual(sbFail.api.readPersistedLogs(false).some((l) => l.text === '待保留运行日志'), true, '日志清空失败必须回滚恢复原日志数据');
    assert.ok(sbFail.api.uiLogs.textContent.includes('待保留运行日志'), '日志界面必须回滚重绘原日志内容');
    const logFailNotice = String((sbFail.api.uiMsg && sbFail.api.uiMsg.textContent) || '') + ' ' + String((sbFail.api.uiAiChatToast && sbFail.api.uiAiChatToast.textContent) || '');
    assert.ok(/失败|未生效|已恢复|回滚/.test(logFailNotice), '日志清空失败必须给出明确失败提示');
  } finally {
    sbFail.cleanup();
  }
});

// 46. 漏题拦截提交、单选未选中拒计数与多页多组件全完成判定（问题 2）
test('46.partial_fill_blocks_submit_unselected_radio_and_multicomp_prev', async () => {
  // 1) 有提交按钮的 4 题单选/选词页面：仅填 1 题严禁提交；4 题全填正常点击提交
  const sb1 = loadContentSandbox({
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1'
        };
      }
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sb1.ctx)) };
      if (msg.type === 'GET_SUBMIT_RECEIPT') {
        return { ok: true, receipts: [mockFinalSubmitReceipt(msg.t, { path: '/course/api/submit/u1g1' })] };
      }
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sb1;
    await api.boot();
    api.setWorkMode('ai');

    // 1a) 4 题单选题
    let scSubmitClicks = 0;
    const scMain = h('div', { class: 'pclayout--main' });
    for (let q = 1; q <= 4; q++) {
      const optA = h('div', { class: 'single-choice--option', role: 'radio', text: 'A. yes ' + q });
      const optB = h('div', { class: 'single-choice--option', role: 'radio', text: 'B. no ' + q });
      optA.addEventListener('click', () => { optA.classList.add('selected'); optB.classList.remove('selected'); });
      optB.addEventListener('click', () => { optB.classList.add('selected'); optA.classList.remove('selected'); });
      scMain.appendChild(h('div', { class: 'questions--question single-choice--wrap' }, [
        h('span', { text: q + '. Question ' + q }),
        h('div', { class: 'single-choice--options' }, [optA, optB])
      ]));
    }
    const scSubmitBtn = h('button', { type: 'button', text: '提交' });
    scSubmitBtn.addEventListener('click', () => { scSubmitClicks++; });
    scMain.appendChild(scSubmitBtn);
    doc.body.appendChild(scMain);

    const scPartialOk = await api.applyAiResultToPage('objective_choice', {
      structured: { answers: [{ index: 1, choice: 'A' }] }
    }, true);
    assert.strictEqual(scPartialOk, false, '4 题单选仅填 1 题时 applyAiResultToPage(..., true) 必须返回 false');
    assert.strictEqual(scSubmitClicks, 0, '4 题单选仅填 1 题时绝不能点击提交按钮');
    assert.ok(api.getStepText().includes('待核对'), '4 题单选仅填 1 题时必须停在待核对');

    const scFullOk = await api.applyAiResultToPage('objective_choice', {
      structured: { answers: [1, 2, 3, 4].map((idx) => ({ index: idx, choice: 'A' })) }
    }, true);
    assert.strictEqual(scFullOk, true, '4 题单选全部填入后必须正常提交成功');
    assert.strictEqual(scSubmitClicks, 1, '4 题单选全填后必须点击提交按钮');
    scMain.remove();

    // 1b) 4 空选词填空
    let bcSubmitClicks = 0;
    const bcWrap = h('div', { class: 'banked-cloze-wrap' });
    bcWrap.appendChild(h('div', { class: 'bc-options' }, [
      h('span', { text: 'A. alpha' }),
      h('span', { text: 'B. beta' }),
      h('span', { text: 'C. gamma' }),
      h('span', { text: 'D. delta' })
    ]));
    const bcInputs = [1, 2, 3, 4].map((idx) => h('input', { type: 'text', class: 'bc-input', 'data-idx': String(idx) }));
    const bcSubmitBtn = h('button', { type: 'button', text: '提交' });
    bcSubmitBtn.addEventListener('click', () => { bcSubmitClicks++; });
    bcWrap.appendChild(h('div', { class: 'bc-passage' }, bcInputs));
    bcWrap.appendChild(bcSubmitBtn);
    doc.body.appendChild(bcWrap);

    const bcPartialOk = await api.applyAiResultToPage('banked_cloze', {
      structured: { answers: [{ blank: 1, letter: 'A', word: 'alpha' }] }
    }, true);
    assert.strictEqual(bcPartialOk, false, '4 空选词仅填 1 空时 applyAiResultToPage(..., true) 必须返回 false');
    assert.strictEqual(bcSubmitClicks, 0, '4 空选词仅填 1 空时绝不能点击提交按钮');
    assert.ok(api.getStepText().includes('待核对'), '4 空选词漏填时必须停在待核对');

    const bcFullOk = await api.applyAiResultToPage('banked_cloze', {
      structured: {
        answers: [
          { blank: 1, letter: 'A', word: 'alpha' },
          { blank: 2, letter: 'B', word: 'beta' },
          { blank: 3, letter: 'C', word: 'gamma' },
          { blank: 4, letter: 'D', word: 'delta' }
        ]
      }
    }, true);
    assert.strictEqual(bcFullOk, true, '4 空选词全部填入后必须正常提交成功');
    assert.strictEqual(bcSubmitClicks, 1, '4 空选词全填后必须点击提交按钮');
    bcWrap.remove();

    // 2) 单选题点击后若所有选项仍未进入选中态，applyObjectiveChoice 必须返回 0
    const deadOptA = h('div', { class: 'single-choice--option', role: 'radio', text: 'A. dead option' });
    const deadOptB = h('div', { class: 'single-choice--option', role: 'radio', text: 'B. other option' });
    const deadSc = h('div', { class: 'questions--question single-choice--wrap' }, [
      h('span', { text: '1. Unselectable question' }),
      h('div', { class: 'single-choice--options' }, [deadOptA, deadOptB])
    ]);
    doc.body.appendChild(deadSc);
    const zeroApplied = await api.applyObjectiveChoice({ structured: { answers: [{ index: 1, choice: 'A' }] } });
    assert.strictEqual(zeroApplied, 0, '点击后未进入选中态时 applyObjectiveChoice 必须返回 0 而非误计为 1');

    deadOptA.addEventListener('click', () => { deadOptA.classList.add('selected'); });
    const oneApplied = await api.applyObjectiveChoice({ structured: { answers: [{ index: 1, choice: 'A' }] } });
    assert.strictEqual(oneApplied, 1, '正常进入选中态时 applyObjectiveChoice 应返回 1');
  } finally {
    sb1.cleanup();
  }

  // 3) 多页练习第 1 页含 c_1 与 c_2 两个作答组件：仅填 c_1 判缺失，两者都填判完成；单组件 c_1 + c_1_0 双键仍判完成
  const sb2 = loadContentSandbox({
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g72/p_2',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sb2.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, localStore, api } = sb2;
    await api.boot();
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_46_prev' }));
    const usKey = 'course-v1:Test+Speaking6+2020_09-stu_46_prev-userstate.u5g72';

    // 3a) 本地 userstate 兜底路径：c_1 已填而 c_2 为空
    localStore.setItem(usKey, JSON.stringify({
      __EXTEND_DATA__: {
        __SUMMARY__: {
          indexMap: {
            p_1: {
              c_1: { offset: 0, rules: [{}] },
              c_2: { offset: 1, rules: [{}] }
            }
          },
          answerList: {
            0: { isDone: true, text: 'answer for c1' }
          }
        }
      },
      p_1: {
        c_1: { 0: { text: 'answer for c1' } },
        c_2: {}
      }
    }));
    const onlyC1 = await api.probeMultiPagePrevDone(1);
    assert.deepStrictEqual(plain(onlyC1.missingPages), [1], '仅填 c_1 而漏填 c_2 时必须判定第 1 页未完成');

    localStore.setItem(usKey, JSON.stringify({
      __EXTEND_DATA__: {
        __SUMMARY__: {
          indexMap: {
            p_1: {
              c_1: { offset: 0, rules: [{}] },
              c_2: { offset: 1, rules: [{}] }
            }
          },
          answerList: {
            0: { isDone: true, text: 'answer for c1' },
            1: { isDone: true, text: 'answer for c2' }
          }
        }
      },
      p_1: {
        c_1: { 0: { text: 'answer for c1' } },
        c_2: { 0: { text: 'answer for c2' } }
      }
    }));
    const bothC1C2 = await api.probeMultiPagePrevDone(1);
    assert.deepStrictEqual(plain(bothC1C2.missingPages), [], 'c_1 与 c_2 均完成时应返回 missingPages: []');

    // 3b) 单组件 c_1 + c_1_0 双键镜像仍正常判完成
    localStore.setItem(usKey, JSON.stringify({
      p_1: {
        c_1: { 0: { recordUrl: 'https://cdn.example.com/c1.wav', score: 96 } },
        c_1_0: {}
      }
    }));
    const dualKeyDone = await api.probeMultiPagePrevDone(1);
    assert.deepStrictEqual(plain(dualKeyDone.missingPages), [], '单组件 c_1 + c_1_0 双键镜像时应正常判完成');

    // 3c) 主世界 React Fiber EVAL 路径：c_1 + c_2
    let fiberAnswerList = { 0: { isDone: true, text: 'fiber c1' } };
    const fiberUserstate = { p_1: { c_1: { 0: { text: 'fiber c1' } }, c_2: {} } };
    const fiberWrap = h('div', { class: 'pclayout--main' });
    fiberWrap['__reactFiber$46'] = {
      memoizedProps: {
        userstate: fiberUserstate,
        courseSummary: {
          summary: {
            indexMap: {
              p_1: {
                c_1: { offset: 0, rules: [{}] },
                c_2: { offset: 1, rules: [{}] }
              }
            },
            answerList: fiberAnswerList
          }
        }
      },
      return: null
    };
    doc.body.appendChild(fiberWrap);

    const fiberPartial = await api.probeMultiPagePrevDone(1);
    assert.deepStrictEqual(plain(fiberPartial.missingPages), [1], '主世界多组件仅完成 c_1 时必须返回 missingPages: [1]');
    fiberAnswerList[1] = { isDone: true, text: 'fiber c2' };
    fiberUserstate.p_1.c_2 = { 0: { text: 'fiber c2' } };
    const fiberComplete = await api.probeMultiPagePrevDone(1);
    assert.deepStrictEqual(plain(fiberComplete.missingPages), [], '主世界 c_1 与 c_2 全部完成时应返回 missingPages: []');
  } finally {
    sb2.cleanup();
  }
});

// 47. 提交回执小节过滤、跟读无响应防误报与“待人工核对”拦停连做（问题 3、4）
test('47.receipt_group_filter_speaking_no_response_and_pending_stops_continuous', async () => {
  // 1) 后台回执保留 urlPathAndQuery；当前小节 u1g2 仅收到 u1g1 的 POST 200 时不确认，收到 u1g2 才确认
  const bg = loadBackgroundSandbox();
  bg.exportsObj.recordSubmitReceipt({
    tabId: 47,
    url: 'https://ucontent.unipus.cn/course/api/pc/save?group=u1g2&step=1',
    method: 'POST',
    statusCode: 200
  }, '');
  const bgRecs = bg.exportsObj.submitReceiptsByTab.get(47) || [];
  assert.strictEqual(bgRecs.length, 1);
  assert.ok(String(bgRecs[0].urlPathAndQuery || '').includes('u1g2'), 'recordSubmitReceipt 必须保留含查询参数小节 ID 的 urlPathAndQuery');

  let curReceipts = [];
  const sb1 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g2/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini', serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1' };
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: curReceipts.map((receipt) => mockFinalSubmitReceipt(msg.t, receipt)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sb1;
    await api.boot();
    const sbtn = h('button', { type: 'button', text: '提交' });
    doc.body.appendChild(sbtn);

    curReceipts = [{
      isSubmitLike: true,
      method: 'POST',
      ok: true,
      statusCode: 200,
      path: '/course/api/pc/userstate/u1g1/',
      urlPathAndQuery: '/course/api/pc/userstate/u1g1/',
      t: Date.now() + 50
    }];
    const crossGroupOk = await api.submitAiPage(sbtn, 'objective_choice');
    assert.strictEqual(crossGroupOk, false, '当前小节 u1g2 仅收到 u1g1 的 POST 200 时绝不能判为提交确认');
    assert.ok(api.getStepText().includes('待核对'), '跨小节误回执时必须停在待核对');

    curReceipts = [{
      isSubmitLike: true,
      method: 'POST',
      ok: true,
      statusCode: 200,
      path: '/course/api/pc/submit',
      urlPathAndQuery: '/course/api/pc/submit?groupId=u1g2',
      t: Date.now() + 100
    }];
    const sameGroupOk = await api.submitAiPage(sbtn, 'objective_choice');
    assert.strictEqual(sameGroupOk, true, '收到当前小节 u1g2 的写回执后必须正常确认提交');
    assert.ok(api.getStepText().includes('回执确认'), '状态栏应显示回执确认');
  } finally {
    sb1.cleanup();
  }

  // 2) 跟读题提交按钮无响应、无弹窗、无分数，切入 reviewHash 后仍无成绩与复习态 DOM 及回执时，submitAndEnterDetail 返回 false
  const sb2 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g231/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: [] };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, api } = sb2;
    await api.boot();
    doc.body.appendChild(h('ol', { class: 'sentencesToRead--wrapper' }, [
      h('li', { class: 'sentencesToRead--item' }, [
        h('div', { class: 'sentencesToRead--html-view-class', text: 'Sentence for dead submit test.' })
      ])
    ]));
    const deadSubmit = h('button', { type: 'button', text: '提 交', rect: { left: 200, top: 400, width: 80, height: 34 } });
    doc.body.appendChild(deadSubmit);

    const origHash = win.location.hash;
    const enterOk = await api.submitAndEnterDetail(deadSubmit);
    assert.strictEqual(enterOk, false, '跟读按钮无响应且无成绩/复习态/回执时 submitAndEnterDetail 必须返回 false');
    assert.strictEqual(win.location.hash, origHash, '未确认提交时不得停留在伪造的 reviewHash 态');
    assert.strictEqual(api.getStepText().includes('已完成提交'), false, '绝不可虚报已完成提交');
  } finally {
    sb2.cleanup();
  }

  // 3) 连做推进至第 2 节时 AI 返回缺题触发「待人工核对」，连做立即停止，绝不跳往第 3 节；且无法跳节时绝不误报「连续作答已完成（共处理 0 节）」
  const sb3 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1'
        };
      }
      if (msg.type === 'GET_SUBMIT_RECEIPT') {
        const g = (sb3.win.location.hash.match(/(u\dg\d+)/) || ['', 'u1g1'])[1];
        return { ok: true, receipts: [mockFinalSubmitReceipt(msg.t, { path: '/course/api/submit/' + g })] };
      }
      if (msg.type === 'AI_CHAT') {
        const curG = (sb3.win.location.hash.match(/(u\dg\d+)/) || ['', 'u1g1'])[1];
        if (curG === 'u1g1') {
          return {
            ok: true,
            taskType: 'objective_choice',
            structured: { answers: [{ index: 1, choice: 'A' }] }
          };
        }
        return {
          ok: true,
          taskType: 'objective_choice',
          completenessIssues: ['漏答第 2 题（共 2 题）'],
          structured: { answers: [{ index: 1, choice: 'A' }] }
        };
      }
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, localStore, api } = sb3;
    localStore.setItem('unipusHelperSafePause', 'off');
    const stage = h('div', { class: 'pclayout--main' });
    doc.body.appendChild(stage);

    const mountSection = (gid) => {
      win.location.hash = '#/course-v1:Test+T1+2025/u1/' + gid + '/p_1';
      Array.from(stage.childNodes).forEach((ch) => stage.removeChild(ch));
      const qCount = gid === 'u1g2' ? 2 : 1;
      for (let q = 1; q <= qCount; q++) {
        const optA = h('div', { class: 'single-choice--option', role: 'radio', text: 'A. yes ' + gid + ' q' + q });
        const optB = h('div', { class: 'single-choice--option', role: 'radio', text: 'B. no ' + gid + ' q' + q });
        optA.addEventListener('click', () => { optA.classList.add('selected'); optB.classList.remove('selected'); });
        optB.addEventListener('click', () => { optB.classList.add('selected'); optA.classList.remove('selected'); });
        stage.appendChild(h('div', { class: 'questions--question single-choice--wrap' }, [
          h('span', { text: q + '. Question in ' + gid + ' #' + q }),
          h('div', { class: 'single-choice--options' }, [optA, optB])
        ]));
      }
      const sbtn = h('button', { type: 'button', text: '提交' });
      sbtn.addEventListener('click', () => {
        stage.appendChild(h('div', { class: 'score-banner', text: '本次得分：100分' }));
      });
      stage.appendChild(sbtn);
    };

    const li1 = h('li', { class: 'menuline-item menuline-item-group active' }, [h('a', { href: '#/course-v1:Test+T1+2025/u1/u1g1/p_1', text: '1.1' })]);
    const li2 = h('li', { class: 'menuline-item menuline-item-group' }, [h('a', { href: '#/course-v1:Test+T1+2025/u1/u1g2/p_1', text: '1.2' })]);
    const li3 = h('li', { class: 'menuline-item menuline-item-group' }, [h('a', { href: '#/course-v1:Test+T1+2025/u1/u1g3/p_1', text: '1.3' })]);
    li2.querySelector('a').addEventListener('click', () => {
      li1.className = 'menuline-item menuline-item-group';
      li2.className = 'menuline-item menuline-item-group active';
      mountSection('u1g2');
    });
    li3.querySelector('a').addEventListener('click', () => {
      li2.className = 'menuline-item menuline-item-group';
      li3.className = 'menuline-item menuline-item-group active';
      mountSection('u1g3');
    });
    doc.body.appendChild(h('div', { id: 'sidemenu', class: 'menuline' }, [h('ul', {}, [li1, li2, li3])]));

    mountSection('u1g1');
    await api.boot();
    api.setWorkMode('ai');
    api.setAiActionMode('auto');
    api.setAutoNext(true);

    api.uiBtn.click();
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline && (api.continuousRunActive || !win.location.hash.includes('u1g2'))) {
      await delay(15);
    }
    await delay(40);
    assert.strictEqual(api.continuousRunActive, false, '第 2 节触发待人工核对时必须立即停止连做');
    assert.ok(win.location.hash.includes('u1g2'), '连做应停留在第 2 节 u1g2');
    assert.strictEqual(win.location.hash.includes('u1g3'), false, '待人工核对拦停后绝不能继续跳往第 3 节 u1g3');
    assert.ok(api.getStepText().includes('待人工核对') || String(api.uiMsg.textContent || '').includes('待人工核对'));
  } finally {
    sb3.cleanup();
  }

  // 3b) 最后一节无法跳节且当前小节未完成时，绝不误报「连续作答已完成（共处理 0 节）」
  const sb4 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g9/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1'
        };
      }
      if (msg.type === 'AI_CHAT') return { ok: false, err: 'network-timeout' };
      return { ok: true };
    }
  });
  try {
    const { h, doc, localStore, api } = sb4;
    localStore.setItem('unipusHelperSafePause', 'off');
    doc.body.appendChild(h('div', { id: 'sidemenu', class: 'menuline' }, [
      h('ul', {}, [
        h('li', { class: 'menuline-item menuline-item-group active' }, [h('a', { href: '#/course-v1:Test+T1+2025/u1/u1g9/p_1', text: '1.9' })])
      ])
    ]));
    doc.body.appendChild(h('div', { class: 'pclayout--main' }, [
      h('div', { class: 'questions--question single-choice--wrap' }, [
        h('span', { text: '1. Final section question' }),
        h('div', { class: 'single-choice--options' }, [
          h('div', { class: 'single-choice--option', text: 'A. Opt1' }),
          h('div', { class: 'single-choice--option', text: 'B. Opt2' })
        ])
      ])
    ]));
    await api.boot();
    api.setWorkMode('ai');
    api.setAiActionMode('auto');
    api.setAutoNext(true);
    api.startContinuousRunSession();
    api.scheduleContinuousNextExercise('course-v1:Test+T1+2025|u1g8|p_1', api.continuousRunEpoch, '');
    const dl4 = Date.now() + 4000;
    while (Date.now() < dl4 && api.continuousRunActive) {
      await delay(15);
    }
    await delay(30);
    assert.strictEqual(api.continuousRunActive, false);
    const stopNotice = String((api.uiMsg && api.uiMsg.textContent) || '') + ' ' + api.getStepText();
    assert.strictEqual(stopNotice.includes('连续作答已完成（共处理 0 节）'), false, '无法跳节且当前小节未完成时绝不可误报「连续作答已完成（共处理 0 节）」');
    assert.ok(stopNotice.includes('未完成') || stopNotice.includes('停止'), '应准确提示当前小节未完成或已停止');
  } finally {
    sb4.cleanup();
  }
});

// 48. 隐藏旧页隔离与跨标签换号 Open ID 实时更新（问题 5、6）
test('48.hidden_old_page_isolation_and_cross_tab_openid_refresh', async () => {
  // 1) display: none 隐藏旧页不混入当前可见选词/简答题提取
  const sb1 = loadContentSandbox();
  try {
    const { h, doc, api } = sb1;
    const oldHiddenBc = h('div', { style: { display: 'none' } }, [
      h('div', { class: 'banked-cloze-wrap' }, [
        h('div', { class: 'bc-options' }, [h('span', { text: 'A. oldAlpha' }), h('span', { text: 'B. oldBeta' })]),
        h('div', { class: 'bc-passage' }, [
          'Old hidden passage ',
          h('input', { type: 'text', class: 'bc-input' }),
          ' and ',
          h('input', { type: 'text', class: 'bc-input' }),
          '.'
        ])
      ])
    ]);
    const newVisibleBc = h('div', { class: 'pclayout--main' }, [
      h('div', { class: 'banked-cloze-wrap' }, [
        h('div', { class: 'bc-options' }, [h('span', { text: 'A. freshOne' }), h('span', { text: 'B. freshTwo' })]),
        h('div', { class: 'bc-passage' }, [
          'Current visible passage ',
          h('input', { type: 'text', class: 'bc-input' }),
          '.'
        ])
      ])
    ]);
    doc.body.appendChild(oldHiddenBc);
    doc.body.appendChild(newVisibleBc);

    const bcPayload = api.extractPageForAi('banked_cloze');
    assert.strictEqual(bcPayload.blankCount, 1, '选词题提取必须忽略 display:none 隐藏旧页的空格');
    assert.deepStrictEqual(plain(bcPayload.wordBank), ['A. freshOne', 'B. freshTwo'], '词库不得混入隐藏旧页词汇');
    assert.ok(bcPayload.passage.includes('Current visible passage'), '文章应仅包含当前可见页内容');
    assert.strictEqual(bcPayload.passage.includes('Old hidden passage'), false, '文章不得混入隐藏旧页文本');

    oldHiddenBc.remove();
    newVisibleBc.remove();

    const oldHiddenSa = h('div', { style: { display: 'none' } }, [
      h('div', { class: 'pclayout--main-lr' }, [
        h('div', { class: 'writing--left', text: 'Old hidden essay prompt.' }),
        h('div', { class: 'right' }, [
          h('textarea', { class: 'writing--textarea scoopFill_textarea' }),
          h('textarea', { class: 'writing--textarea scoopFill_textarea' })
        ])
      ])
    ]);
    const newVisibleSa = h('div', { class: 'pclayout--main-lr' }, [
      h('div', { class: 'writing--left', text: 'Current visible short answer prompt.' }),
      h('div', { class: 'right' }, [
        h('textarea', { class: 'writing--textarea scoopFill_textarea' })
      ])
    ]);
    doc.body.appendChild(oldHiddenSa);
    doc.body.appendChild(newVisibleSa);

    const saPayload = api.extractPageForAi('short_answer');
    assert.strictEqual(saPayload.items.length, 1, '简答题提取必须忽略 display:none 隐藏旧页文本框');
    assert.ok(saPayload.question.includes('Current visible short answer prompt'), '简答题干应来自当前可见页');
    assert.strictEqual(saPayload.question.includes('Old hidden essay prompt'), false, '简答题干不得混入隐藏旧页题干');
  } finally {
    sb1.cleanup();
  }

  // 2) 跨标签换号后，旧标签调用 getOpenId() 与 fetchUnitProgressLeafMap() 立即失效旧 open_id
  const makeJwt = (payload) => 'eyJhbGciOiJIUzI1NiJ9.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sig';
  const oidA = '11111111111111111111111111111111';
  const oidB = '22222222222222222222222222222222';
  const fetchedProgressUrls = [];

  const sb2 = loadContentSandbox({
    skipDefaultStorage: true,
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/course/api/v2/course_progress/')) {
        fetchedProgressUrls.push(u);
        return new MockResponse({
          code: 0,
          rt: { leafs: { u1g1: { state: { perm: 1, pass: 0 }, tab_type: 'task' } } }
        }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    }
  });
  try {
    const { localStore, api } = sb2;
    localStore.setItem('unipusHelperDisclaimerAcked', '1');
    localStore.setItem('unipusHelperWorkMode', 'ai');
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_tab_a', open_id: oidA }));
    localStore.setItem('jwtToke', makeJwt({ uid: 'stu_tab_a', open_id: oidA }));

    assert.strictEqual(await api.getOpenId(), oidA, '初始应读取并缓存账号 A 的 open_id');
    await api.fetchUnitProgressLeafMap('course-v1:Test+T1+2025', [{ leaf: 'u1g1', path: 'u1/u1g1' }]);
    assert.ok(fetchedProgressUrls[0].includes('/' + oidA + '/'), '首次查询应使用账号 A 的 open_id');

    // 模拟另一标签换号改写共享 localStorage
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_tab_b', open_id: oidB }));
    localStore.setItem('jwtToke', makeJwt({ uid: 'stu_tab_b', open_id: oidB }));

    assert.strictEqual(await api.getOpenId(), oidB, '换号后旧标签调用 getOpenId() 必须立即失效旧缓存并返回账号 B 的 open_id');
    await api.fetchUnitProgressLeafMap('course-v1:Test+T1+2025', [{ leaf: 'u1g1', path: 'u1/u1g1' }]);
    assert.ok(fetchedProgressUrls[1].includes('/' + oidB + '/'), '换号后 fetchUnitProgressLeafMap 必须使用新账号 B 的 open_id 发起请求');
    assert.strictEqual(fetchedProgressUrls[1].includes(oidA), false, '换号后绝不能继续使用旧账号 A 的 open_id');
  } finally {
    sb2.cleanup();
  }
});

// 49. 翻页防双击与防误点父容器、选词 index 倒序对位及单选包含冲突拦截（问题 7、8）
test('49.paging_no_double_click_leaf_button_banked_index_and_choice_overlap', async () => {
  // 1) 网址不变的 1/3 翻页：只点一次不双击跳 3/3；精准点中内层 <button>；死容器不虚报成功
  const sb1 = loadContentSandbox({
    hash: '#/course-v1:Test+T1+2025/u1/u1g1'
  });
  try {
    const { h, doc, api } = sb1;
    let pageNum = 1;
    let btnClicks = 0;
    let outerDivClicks = 0;
    const stepBox = h('div', { class: 'stepInfo-1od1t', text: '1/3' });
    const innerBtn = h('button', { type: 'button', text: '下一页', rect: { left: 200, top: 500, width: 64, height: 28 } });
    innerBtn.addEventListener('click', (ev) => {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      btnClicks++;
      if (pageNum < 3) {
        pageNum++;
        stepBox.textContent = pageNum + '/3';
      }
    });
    const outerPager = h('div', { class: 'pager', rect: { left: 180, top: 490, width: 120, height: 48 } }, [innerBtn]);
    outerPager.addEventListener('click', () => { outerDivClicks++; });
    doc.body.appendChild(stepBox);
    doc.body.appendChild(outerPager);

    const foundBtn = api.findSpeakingOpenNextBtn();
    assert.strictEqual(foundBtn, innerBtn, 'findSpeakingOpenNextBtn 必须精准选中内层 <button> 而非外层 <div class="pager">');

    const pageOk = api.goNextQuestionOrSection({ auto: true });
    assert.strictEqual(pageOk, true);
    assert.strictEqual(pageNum, 2, '首次翻页应到达 2/3');
    await delay(220);
    assert.strictEqual(btnClicks, 1, '等待 >160ms 后不得触发二次重试点击');
    assert.strictEqual(pageNum, 2, '等待 >160ms 后仍必须停在 2/3，绝不双击跳到 3/3');
    assert.strictEqual(outerDivClicks, 0, '精准点击内层按钮不得误触发外层容器点击');

    // 无响应死容器不得虚报翻页成功
    outerPager.remove();
    pageNum = 1;
    stepBox.textContent = '1/3';
    const deadPager = h('div', { class: 'pager-dead', rect: { left: 180, top: 490, width: 120, height: 48 } }, [
      h('span', { text: '下一页', rect: { left: 190, top: 500, width: 60, height: 24 } })
    ]);
    doc.body.appendChild(deadPager);
    const deadOk = api.goNextQuestionOrSection({ auto: true });
    assert.strictEqual(deadOk, false, '仅有无响应死容器且页码与路由未变化时绝不能虚报翻页成功');
    assert.strictEqual(stepBox.textContent, '1/3');
  } finally {
    sb1.cleanup();
  }

  // 2) 选词题返回倒序 index 时，后台校验通过且前台精确对位第 1 空 alpha、第 2 空 beta
  const bg = loadBackgroundSandbox();
  const bcStructured = {
    answers: [
      { index: 2, letter: 'B', word: 'beta' },
      { index: 1, letter: 'A', word: 'alpha' }
    ]
  };
  const bcPayload = { blankCount: 2, wordBank: ['A. alpha', 'B. beta'] };
  const bcIssues = bg.exportsObj.inspectAnswerCompleteness(bcStructured, 'banked_cloze', bcPayload);
  assert.deepStrictEqual(plain(bcIssues), [], '合法倒序 index 选词结果后台校验必须通过');

  const sb2 = loadContentSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sb2.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sb2;
    const inp1 = h('input', { type: 'text', class: 'bc-input' });
    const inp2 = h('input', { type: 'text', class: 'bc-input' });
    doc.body.appendChild(h('div', { class: 'banked-cloze-wrap' }, [
      h('div', { class: 'bc-options' }, [h('span', { text: 'A. alpha' }), h('span', { text: 'B. beta' })]),
      h('div', { class: 'bc-passage' }, ['Blank 1: ', inp1, ' Blank 2: ', inp2])
    ]));
    const appliedBc = await api.applyBankedCloze({ structured: bcStructured });
    assert.strictEqual(appliedBc, 2);
    assert.strictEqual(inp1.value, 'alpha', '第 1 空必须填入 index:1 对应的 alpha');
    assert.strictEqual(inp2.value, 'beta', '第 2 空必须填入 index:2 对应的 beta');
  } finally {
    sb2.cleanup();
  }

  // 3) 单选题 A='art', B='modern art' 时，'A. modern art' 必须被判冲突拦截，'B. modern art' 正常通过
  const overlapItem = { index: 1, options: ['A. art', 'B. modern art'] };
  const badEntry = bg.exportsObj.validateObjectiveChoiceEntry('A. modern art', overlapItem, 1);
  assert.strictEqual(badEntry.valid, false, '当 B 包含 A 时，A. modern art 必须被判为选项字母与文本冲突');
  const badIssues = bg.exportsObj.inspectAnswerCompleteness(
    { answers: [{ index: 1, choice: 'A. modern art' }] },
    'objective_choice',
    { items: [overlapItem] }
  );
  assert.ok(badIssues.length > 0, 'inspectAnswerCompleteness 必须拦截 A. modern art 冲突');

  const goodEntry = bg.exportsObj.validateObjectiveChoiceEntry('B. modern art', overlapItem, 1);
  assert.strictEqual(goodEntry.valid, true, '合法 B. modern art 必须正常通过校验');
  const goodIssues = bg.exportsObj.inspectAnswerCompleteness(
    { answers: [{ index: 1, choice: 'B. modern art' }] },
    'objective_choice',
    { items: [overlapItem] }
  );
  assert.deepStrictEqual(plain(goodIssues), [], '合法 B. modern art 不应产生告警');
});

// 50. 答案缓存“分钟”数值防碰撞、多标签并发合并防复活与音频域名拦截（问题 9、12）
test('50.cache_minute_collision_multitab_merge_and_audio_blocked_host', async () => {
  const SVC = 'svc:' + 'a'.repeat(64);
  const { createStorage } = createMockDom();
  const sharedStore = createStorage();
  sharedStore.setItem('userInfo', JSON.stringify({ userId: 'stu_50' }));

  const makeChoiceDom = (sb, stemText) => {
    Array.from(sb.doc.body.childNodes).forEach((ch) => sb.doc.body.removeChild(ch));
    sb.doc.body.appendChild(sb.h('div', { class: 'pclayout--main' }, [
      sb.h('div', { class: 'questions--question single-choice--wrap' }, [
        sb.h('span', { text: stemText }),
        sb.h('div', { class: 'single-choice--options' }, [
          sb.h('div', { class: 'single-choice--option', text: 'A. 1小时' }),
          sb.h('div', { class: 'single-choice--option', text: 'B. 2小时' })
        ])
      ])
    ]));
  };

  let pageFetchCount = 0;
  const tabA = loadContentSandbox({
    localStore: sharedStore,
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
    fetch: async () => { pageFetchCount++; return new MockResponse({}, { status: 404 }); },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: SVC, configStamp: 'v1'
        };
      }
      if (msg.type === 'GET_AUDIO') return { ok: false, err: 'blocked-host' };
      return { ok: true };
    }
  });
  const tabB = loadContentSandbox({
    localStore: sharedStore,
    hash: '#/course-v1:Test+T1+2025/u1/u1g2/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: SVC, configStamp: 'v1'
        };
      }
      return { ok: true };
    }
  });
  try {
    await tabA.api.boot();
    await tabB.api.boot();

    // 1) 「把 60 分钟换算成小时」与「把 120 分钟换算成小时」不得串用缓存
    const p60 = { items: [{ index: 1, stem: '把 60 分钟换算成小时', options: ['A. 1小时', 'B. 2小时'] }] };
    const p120 = { items: [{ index: 1, stem: '把 120 分钟换算成小时', options: ['A. 1小时', 'B. 2小时'] }] };
    const h60 = tabA.api.buildAiContentHash('objective_choice', p60);
    const h120 = tabA.api.buildAiContentHash('objective_choice', p120);
    assert.notStrictEqual(h60, h120, '60 分钟与 120 分钟的 buildAiContentHash 必须不同');

    const sec1 = 'course-v1:Test+T1+2025|u1g1|p_1';
    makeChoiceDom(tabA, '把 60 分钟换算成小时');
    tabA.api.setCachedAiEntry(sec1 + '|objective_choice|main', {
      pageKind: 'objective_choice',
      contentHash: h60,
      res: { ok: true, structured: { answers: [{ index: 1, choice: 'A' }] } }
    });
    makeChoiceDom(tabA, '把 120 分钟换算成小时');
    assert.strictEqual(tabA.api.getCachedAiEntry(sec1 + '', 'objective_choice'), null, '120 分钟题目绝不能命中 60 分钟缓存');

    // 2) 多标签并发写入不互相覆盖丢失；一方清空后另一方再写绝不复活旧缓存
    const sec2 = 'course-v1:Test+T1+2025|u1g2|p_1';
    const pTabB = { items: [{ index: 1, stem: 'Tab B question', options: ['A. 1小时', 'B. 2小时'] }] };
    const hTabB = tabB.api.buildAiContentHash('objective_choice', pTabB);
    makeChoiceDom(tabB, 'Tab B question');
    tabB.api.setCachedAiEntry(sec2 + '|objective_choice|main', {
      pageKind: 'objective_choice',
      contentHash: hTabB,
      res: { ok: true, structured: { answers: [{ index: 1, choice: 'B' }] } }
    });

    const rawAfterBoth = JSON.parse(sharedStore.getItem('unipusHelperAiCache_v1') || '[]');
    const keysAfterBoth = rawAfterBoth.map((row) => row[0]);
    assert.ok(keysAfterBoth.some((k) => k.startsWith(sec1 + '|')), '多标签写入后必须保留 tabA 的缓存记录');
    assert.ok(keysAfterBoth.some((k) => k.startsWith(sec2 + '|')), '多标签写入后必须保留 tabB 的缓存记录');

    // tabB 清空缓存
    tabB.api.clearAiResultCache();
    assert.strictEqual(sharedStore.getItem('unipusHelperAiCache_v1'), null, '清空后磁盘缓存必须为 null');

    // tabA 再写新题 sec3，不得把已清空的 sec1 复活写回 localStore
    const sec3 = 'course-v1:Test+T1+2025|u1g3|p_1';
    const p3 = { items: [{ index: 1, stem: 'Fresh Q3 after clear', options: ['A. 1小时', 'B. 2小时'] }] };
    const h3 = tabA.api.buildAiContentHash('objective_choice', p3);
    tabA.api.setCachedAiEntry(sec3 + '|objective_choice|main', {
      pageKind: 'objective_choice',
      contentHash: h3,
      res: { ok: true, structured: { answers: [{ index: 1, choice: 'A' }] } }
    });
    const rawAfterClearAndWrite = JSON.parse(sharedStore.getItem('unipusHelperAiCache_v1') || '[]');
    const keysAfterClearAndWrite = rawAfterClearAndWrite.map((row) => row[0]);
    assert.strictEqual(keysAfterClearAndWrite.some((k) => k.startsWith(sec1 + '|')), false, 'tabB 清空后 tabA 写新题绝不可将已清空的旧记录复活写回');
    assert.strictEqual(keysAfterClearAndWrite.some((k) => k.startsWith(sec2 + '|')), false, '已被清空的 tabB 记录绝不可复活');
    assert.strictEqual(keysAfterClearAndWrite.some((k) => k.startsWith(sec3 + '|')), true, '新写入的 sec3 必须正常持久化');

    // 3) 后台 GET_AUDIO 返回 blocked-host 时立即抛错且页面 fetch 为 0
    await assert.rejects(
      () => tabA.api.getAudioB64('https://evil.example.com/audio.mp3'),
      /blocked-host/,
      '后台返回 blocked-host 时 getAudioB64 必须立即抛错'
    );
    assert.strictEqual(pageFetchCount, 0, 'blocked-host 时绝不允许页面 fetch 重试');
  } finally {
    tabA.cleanup();
    tabB.cleanup();
  }
});

// 51. 自由口语真实 Unipus 浅覆盖 Reducer 防 601（保留 version/commit + c_1/c_1_0 双键点亮回放 + 0 分值题 subjective 规则 + 残留错误弹窗清理）
test('51.speaking_open_real_unipus_reducer_preserve_version_commit_dual_keys_and_zero_score_rule', async () => {
  let answerList = {};
  const reduxDispatches = [];
  const deepMergeObj = (dst, src) => {
    const out = Object.assign({}, dst || {});
    if (!src || typeof src !== 'object') return out;
    Object.keys(src).forEach((k) => {
      const sv = src[k];
      const dv = out[k];
      if (sv && typeof sv === 'object' && !Array.isArray(sv) && dv && typeof dv === 'object' && !Array.isArray(dv)) {
        out[k] = deepMergeObj(dv, sv);
      } else if (sv && typeof sv === 'object' && !Array.isArray(sv)) {
        out[k] = deepMergeObj({}, sv);
      } else {
        out[k] = Array.isArray(sv) ? sv.slice() : sv;
      }
    });
    return out;
  };

  const reduxState = {
    userstate: {
      u5g86: {
        version: '1795529001',
        __EXTEND_DATA__: { base: 'base_hash_1', commit: 'commit_hash_1', extraTag: 'keep_me' }
      }
    },
    courseSummary: {
      u5g86: {
        get summary() {
          return {
            indexMap: { p_1: { c_1: { offset: 0, qid: '5f508cbcfd6fd1e485a5e082', rules: ['subjective_with_score'] } } },
            questionsList: [{ path: [['u5g86', 'p_1', 0], ['u5', 'u5g82', 'u5g85']], score: 0 }],
            answerList
          };
        }
      }
    }
  };

  // 严格复刻真实 pc-utalk2-release 的 userstate reducer：
  // USERSTATE_REPLACE_DATA 在顶层使用浅 Object.assign 整组覆盖 state[groupId]（会抹除 version/__EXTEND_DATA__/其他分页）
  // USERSTATE_SAVE_DATA 使用深合并保留组级元数据与兄弟节点
  const reduxStore = {
    getState: () => reduxState,
    dispatch: (act) => {
      reduxDispatches.push(act);
      if (!act || !act.type) return act;
      const g = String(act.groupId || '');
      if (act.type === 'USERSTATE_REPLACE_DATA') {
        const p = String(act.pageId || '');
        const c = String(act.comId || '');
        reduxState.userstate = Object.assign({}, reduxState.userstate, {
          [g]: { [p]: { [c]: deepMergeObj({}, act.payload || {}) } }
        });
      } else if (act.type === 'USERSTATE_SAVE_DATA') {
        const p = String(act.pageId || '');
        const c = String(act.comId || '');
        reduxState.userstate = deepMergeObj(reduxState.userstate, {
          [g]: { [p]: { [c]: act.payload || {} } }
        });
      } else if (act.type === 'USERSTATE_INIT_VERSION') {
        reduxState.userstate = Object.assign({}, reduxState.userstate, {
          [g]: Object.assign({}, reduxState.userstate[g] || {}, { version: act.version })
        });
      } else if (act.type === 'USERSTATE_PUT_BASE') {
        const prevGrp = reduxState.userstate[g] || {};
        const prevExt = prevGrp.__EXTEND_DATA__ || {};
        reduxState.userstate = Object.assign({}, reduxState.userstate, {
          [g]: Object.assign({}, prevGrp, {
            __EXTEND_DATA__: Object.assign({}, prevExt, { base: act.base, commit: act.commit })
          })
        });
      } else if (act.type === 'USERSTATE_PUT_EXTEND_DATA') {
        const prevGrp = reduxState.userstate[g] || {};
        const prevExt = prevGrp.__EXTEND_DATA__ || {};
        reduxState.userstate = Object.assign({}, reduxState.userstate, {
          [g]: Object.assign({}, prevGrp, {
            __EXTEND_DATA__: Object.assign({}, prevExt, { [act.prefix]: act.value })
          })
        });
      }
      return act;
    }
  };

  const outerProps = {
    realGroupId: 'u5g86',
    store: reduxStore,
    get userstate() { return reduxState.userstate.u5g86; },
    courseSummary: {
      get summary() { return reduxState.courseSummary.u5g86.summary; }
    },
    userstateActions: { saveData: () => {} },
    courseSummaryActions: {
      setUserAnswer: (slot, val) => {
        answerList[slot] = val;
      }
    }
  };

  const cid = 'course-v1:6b2a2cb8e00037f+sx_ielts_speaking6+2020_09';
  const lsKey = cid + '-uid_open_51-userstate.u5g86';

  const sb = loadContentSandbox({
    hash: '#/' + cid + '/courseware/u5/u5g82/u5g85/u5g86/p_1',
    fetch: async (url) => {
      if (String(url).includes('/summary/')) {
        return new MockResponse({
          indexMap: { p_1: { c_1: { offset: 0, qid: '5f508cbcfd6fd1e485a5e082', rules: ['subjective_with_score'] } } },
          questionsList: [{ path: [['u5g86', 'p_1', 0], ['u5', 'u5g82', 'u5g85']], score: 0 }]
        }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sb.ctx)) };
      return { ok: true };
    }
  });

  try {
    const { h, doc, localStore, api } = sb;
    // 设置当前登录用户标识与本地 userstate 初始镜像
    localStore.setItem('open_id', 'uid_open_51');
    localStore.setItem(lsKey, JSON.stringify({
      version: '1795529001',
      __EXTEND_DATA__: { base: 'base_hash_1', commit: 'commit_hash_1' }
    }));

    const presRoot = h('div', { class: 'individual-presentation--individualContainer-1s98_' }, [
      h('span', { class: 'individual-presentation--score-wrap-2mXTM', text: '' }),
      h('div', { class: 'individual-presentation--_text-3abc', text: 'Question: Why do people keep pets?' })
    ]);
    presRoot['__reactFiber$51'] = {
      memoizedProps: {
        get userstate() { return (reduxState.userstate.u5g86.p_1 || {}).c_1_0 || {}; },
        userstateActions: { saveData: () => {} },
        courseSummaryActions: outerProps.courseSummaryActions
      },
      return: {
        memoizedProps: outerProps,
        stateNode: { store: reduxStore },
        return: null
      }
    };
    doc.body.appendChild(presRoot);
    await api.boot();

    // 1) 正常无脏键自由口语写入：严禁派发 USERSTATE_REPLACE_DATA，保护 version 与 __EXTEND_DATA__.commit，且同时写满 c_1 与 c_1_0
    const inj1 = await api.injectSpeakingOpenAnswers(
      { total: 93, accuracy: 92, fluency: 94, completeness: 100, details: [] },
      'https://cdn.example.com/u5g86_a1.mp3',
      'p_1'
    );
    assert.strictEqual(inj1, true, 'injectSpeakingOpenAnswers 必须写入成功');
    assert.strictEqual(
      reduxDispatches.some((a) => a.type === 'USERSTATE_REPLACE_DATA'),
      false,
      '干净 userstate 下严禁派发会抹除 version/commit 的 USERSTATE_REPLACE_DATA'
    );
    const saveActions1 = reduxDispatches.filter((a) => a.type === 'USERSTATE_SAVE_DATA');
    assert.ok(saveActions1.length >= 2, '必须通过 USERSTATE_SAVE_DATA 写入 c_1 与 c_1_0');
    assert.ok(saveActions1.every((a) => a.changeLocal === false), 'USERSTATE_SAVE_DATA 的 changeLocal 必须为 false 以免抢跑覆盖服务端 commit');
    assert.strictEqual(reduxState.userstate.u5g86.version, '1795529001', 'Redux 中的 record_version(version) 必须完好保留');
    assert.strictEqual(reduxState.userstate.u5g86.__EXTEND_DATA__.commit, 'commit_hash_1', 'Redux 中的乐观锁 commit 必须完好保留');
    assert.strictEqual(reduxState.userstate.u5g86.p_1.c_1[0].recordUrl, 'https://cdn.example.com/u5g86_a1.mp3', 'p_1.c_1[0] 必须写入音频地址');
    assert.strictEqual(reduxState.userstate.u5g86.p_1.c_1_0[0].recordUrl, 'https://cdn.example.com/u5g86_a1.mp3', 'p_1.c_1_0[0] 必须同步写入音频地址以点亮回放喇叭');
    assert.strictEqual('c' in reduxState.userstate.u5g86.p_1, false, 'c_1 提取基键时绝不能误截断出裸键 c');
    assert.strictEqual(reduxState.userstate.u5g86.p_1.c_1_0[0].score, 93, 'p_1.c_1_0[0].score 必须写入评测分数以驱动页面显示 Done');
    assert.strictEqual(answerList[0].score, 0, 'questionsList[0].score === 0 时提交摘要 score 必须为 0');
    assert.strictEqual(answerList[0].pct, 1, 'questionsList[0].score === 0 时提交摘要 pct 必须为 1');
    assert.strictEqual(answerList[0].rule, 'subjective', 'questionsList[0].score === 0 时 rule 必须对齐官方转为 subjective');
    assert.strictEqual(answerList[0].specific_scores.total, 0.93, 'specific_scores.total 仍应保留真实评测得分比');

    const lsMirror1 = JSON.parse(localStore.getItem(lsKey) || '{}');
    assert.strictEqual(lsMirror1.version, '1795529001', 'localStorage 镜像不得丢失 version');
    assert.strictEqual(lsMirror1.__EXTEND_DATA__.commit, 'commit_hash_1', 'localStorage 镜像不得丢失 commit');
    assert.strictEqual(lsMirror1.p_1.c_1_0[0].recordUrl, 'https://cdn.example.com/u5g86_a1.mp3', 'localStorage 镜像必须同步包含 c_1_0');

    // 2) 当存在历史脏嵌套键必须触发 USERSTATE_REPLACE_DATA 时，在浅覆盖 Reducer 下仍能完整恢复 version/commit/extraTag 与兄弟页 p_2
    reduxDispatches.length = 0;
    reduxState.userstate.u5g86.p_1.c_1_0 = { p_1: { c_1_0: { 0: { score: 10 } } } };
    reduxState.userstate.u5g86.p_2 = { c_1_0: { 0: { recordUrl: 'https://cdn.example.com/u5g86_p2.mp3', score: 91 } } };

    const inj2 = await api.injectSpeakingOpenAnswers(
      { total: 95, accuracy: 95, fluency: 95, completeness: 100, details: [] },
      'https://cdn.example.com/u5g86_a2.mp3',
      'p_1'
    );
    assert.strictEqual(inj2, true);
    assert.strictEqual(reduxDispatches.some((a) => a.type === 'USERSTATE_REPLACE_DATA'), true, '存在非数字脏键时应派发 USERSTATE_REPLACE_DATA 清洗');
    assert.ok(!('p_1' in reduxState.userstate.u5g86.p_1.c_1_0), '脏键 p_1 必须被彻底移除');
    assert.strictEqual(reduxState.userstate.u5g86.version, '1795529001', '浅覆盖清洗后必须立即恢复 version');
    assert.strictEqual(reduxState.userstate.u5g86.__EXTEND_DATA__.commit, 'commit_hash_1', '浅覆盖清洗后必须立即恢复 __EXTEND_DATA__.commit');
    assert.strictEqual(reduxState.userstate.u5g86.__EXTEND_DATA__.extraTag, 'keep_me', '浅覆盖清洗后必须保留 __EXTEND_DATA__ 其他扩展字段');
    assert.strictEqual(reduxState.userstate.u5g86.p_2.c_1_0[0].recordUrl, 'https://cdn.example.com/u5g86_p2.mp3', '浅覆盖清洗 p_1 后绝不能冲掉已写入的 p_2 数据');
    assert.strictEqual(reduxState.userstate.u5g86.p_1.c_1_0[0].recordUrl, 'https://cdn.example.com/u5g86_a2.mp3');

    // 3) closeDialogs 仅清理残留的 Ant Design 错误/警告弹窗（如「提交失败：undefined」的 OK 按钮），绝不误点普通页面 OK 按钮
    let errModalOkClicked = 0;
    let normalOkClicked = 0;
    const normalOkBtn = h('button', { type: 'button', text: 'OK', rect: { left: 120, top: 220, width: 64, height: 32 } });
    normalOkBtn.addEventListener('click', () => { normalOkClicked++; });
    const errOkBtn = h('button', { type: 'button', text: 'OK', rect: { left: 420, top: 320, width: 64, height: 32 } });
    const errModal = h('div', { class: 'ant-modal-confirm ant-modal-confirm-error' }, [
      h('p', { text: '提交失败：undefined' }),
      errOkBtn
    ]);
    errOkBtn.addEventListener('click', () => {
      errModalOkClicked++;
      errModal.remove();
    });
    doc.body.appendChild(normalOkBtn);
    doc.body.appendChild(errModal);

    await api.closeDialogs();
    assert.strictEqual(errModalOkClicked, 1, 'closeDialogs 应自动关闭残留的 Ant Design 提交错误弹窗');
    assert.strictEqual(normalOkClicked, 0, 'closeDialogs 绝不能误点非弹窗内的普通 OK 按钮');
  } finally {
    sb.cleanup();
  }
});

// 52. 后台归档分域清空隔离、debugger 并发分离竞态、二轮修复中止透传、非法 URL 保活与音频重定向白名单校验
test('52.bg_scoped_epoch_debugger_race_abort_propagation_and_redirect_guard', async () => {
  // 1) 局部清空归档：标签 A 清空自身账号+服务时，不得静默丢弃持旧 epoch 的标签 B（另一账号）新增记录，同时仍拦截标签 A 迟到旧数据
  const sbArch = loadBackgroundSandbox();
  const svc1 = 'svc:' + '1'.repeat(64);
  const svc2 = 'svc:' + '2'.repeat(64);
  const initSave = await sbArch.exportsObj.saveArchiveBucket('chat', [
    { id: 'a1', ts: 1000, role: 'user', content: 'tabA-msg1', accountSig: 'uid:u1', serviceSig: svc1 },
    { id: 'b1', ts: 1010, role: 'user', content: 'tabB-msg1', accountSig: 'uid:u2', serviceSig: svc2 }
  ], { epoch: 0 });
  assert.strictEqual(initSave.ok, true);
  assert.strictEqual(initSave.epoch, 0);

  const scopedClearRes = await sbArch.exportsObj.saveArchiveBucket('chat', [], {
    clear: true,
    clearScope: { accountSig: 'uid:u1', serviceSig: svc1 }
  });
  assert.strictEqual(scopedClearRes.ok, true);
  assert.strictEqual(scopedClearRes.epoch, 1, '局部清空应推进桶级 epoch');
  assert.strictEqual(scopedClearRes.count, 1, '局部清空应仅删除 uid:u1 的记录并保留 uid:u2');

  // 标签 B 仍持旧 epoch=0 提交新消息，因 globalEpoch 仍为 0 且不属于被清作用域，必须成功落盘
  const tabBSave = await sbArch.exportsObj.saveArchiveBucket('chat', [
    { id: 'b2', ts: 2000, role: 'assistant', content: 'tabB-msg2', accountSig: 'uid:u2', serviceSig: svc2 }
  ], { epoch: 0 });
  assert.strictEqual(tabBSave.ok, true);
  assert.ok(!tabBSave.staleIgnored, '局部清空不得误杀其他账号持旧 epoch 的增量保存');
  assert.strictEqual(tabBSave.count, 2);

  // 标签 A 迟到的旧快照（epoch=0，时间戳虽新但命中已清作用域的 scopedClearedEpoch）必须被拒收防复活
  const staleTabASave = await sbArch.exportsObj.saveArchiveBucket('chat', [
    { id: 'a_stale', ts: Date.now() + 5000, role: 'user', content: 'tabA-stale', accountSig: 'uid:u1', serviceSig: svc1 }
  ], { epoch: 0 });
  assert.strictEqual(staleTabASave.ok, true);
  assert.strictEqual(staleTabASave.staleIgnored, true, '已被局部清空作用域的旧 epoch 迟到写入必须被拦截');
  const snap = await sbArch.exportsObj.loadArchiveSnapshot('chat');
  assert.strictEqual(snap.items.length, 2);
  assert.strictEqual(snap.meta.epoch, 1);

  // 2) chrome.debugger 并发 ensureAttach 与 detach 竞态防护 + 跨文档刷新自动回收
  let pendingAttachCb = null;
  const sbDbg = loadBackgroundSandbox({
    onDebuggerAttach: (_target, _ver, cb) => {
      pendingAttachCb = cb;
    }
  });
  const attachPromise = sbDbg.exportsObj.ensureAttach(77);
  assert.ok(typeof pendingAttachCb === 'function', 'attach 应处于在途挂起态');
  const detachPromise = sbDbg.exportsObj.detach(77);
  pendingAttachCb();
  const attachOk = await attachPromise;
  await detachPromise;
  assert.strictEqual(attachOk, false, 'ensureAttach 在途期间并发调用 detach 后必须返回 false');
  assert.strictEqual(sbDbg.exportsObj.attachedTabs.has(77), false, '迟到 attach 绝不能泄漏残留于 attachedTabs');
  assert.ok(
    sbDbg.debuggerLifecycleCalls.some((c) => c.method === 'detach' && c.target && c.target.tabId === 77),
    '迟到 attach 完成后必须主动触发 chrome.debugger.detach 释放调试横幅'
  );

  // 模拟正常附着后触发跨文档刷新（status === 'loading'）
  const sbDbgNav = loadBackgroundSandbox();
  assert.strictEqual(await sbDbgNav.exportsObj.ensureAttach(88), true);
  assert.strictEqual(sbDbgNav.exportsObj.attachedTabs.has(88), true);
  assert.ok(typeof sbDbgNav.listeners.onTabUpdated === 'function', '必须注册 tabs.onUpdated 跨文档清理监听');
  sbDbgNav.listeners.onTabUpdated(88, { status: 'loading' }, { id: 88, url: 'https://example.com/' });
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(sbDbgNav.exportsObj.attachedTabs.has(88), false, '跨文档刷新或离站后必须回收 attachedTabs');

  // 3) saveAiConfig 输入非法 URL 时不得提前递增 aiCfgVersion 中断在途请求
  const vBefore = sbDbgNav.exportsObj.getAiCfgVersion();
  const invalidSave = await sbDbgNav.exportsObj.saveAiConfig(
    { baseUrl: 'ftp://invalid.example.com/v1', apiKey: 'sk-12345678', model: 'gpt-4o-mini' },
    false
  );
  assert.strictEqual(invalidSave.ok, false);
  assert.strictEqual(invalidSave.code, 'INVALID_URL');
  assert.strictEqual(sbDbgNav.exportsObj.getAiCfgVersion(), vBefore, '非法 URL 校验失败时严禁递增 aiCfgVersion');

  // 4) 二轮 JSON 修复期间配置变更（CONFIG_CHANGED）或关页中止（ABORTED）必须透传失败，严禁回退首轮半成品
  let aiRound = 0;
  let sbRepairRef = null;
  const sbRepair = loadBackgroundSandbox({
    fetch: async (_url, init) => {
      aiRound++;
      if (aiRound === 1) {
        // 首轮仅答出第 1 题（共 2 题），触发二轮补全修复
        return new MockResponse({
          choices: [{ finish_reason: 'length', message: { content: JSON.stringify({ answers: [{ index: 1, choice: 'A' }] }) } }]
        });
      }
      // 二轮请求中途修改合法 AI 配置，触发 CONFIG_CHANGED 并中断 signal
      await sbRepairRef.exportsObj.saveAiConfig(
        { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-new-key-9999', model: 'gpt-4o-mini' },
        false
      );
      if (init && init.signal && init.signal.aborted) {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      }
      return new MockResponse({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] });
    }
  });
  sbRepairRef = sbRepair;
  const initCfg = await sbRepair.exportsObj.saveAiConfig(
    { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-init-key-1111', model: 'gpt-4o-mini' },
    false
  );
  const repairRes = await sbRepair.exportsObj.handleAiChat({
    taskType: 'objective_choice',
    configStamp: initCfg.revision,
    payload: { items: [{ index: 1, options: ['A. 1', 'B. 2'] }, { index: 2, options: ['A. 1', 'B. 2'] }] }
  }, { id: 'ext-test-id', tab: { id: 52, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } });
  assert.strictEqual(repairRes.ok, false, '二轮修复期间触发配置变更时不得把首轮残缺结果当成功返回');
  assert.strictEqual(repairRes.code, 'CONFIG_CHANGED', '二轮修复期间触发配置变更必须准确返回 CONFIG_CHANGED');

  // 5) GET_AUDIO 重定向后落地到非白名单域名必须拦截返回 blocked-host
  const sbAudio = loadBackgroundSandbox({
    fetch: async () => new MockResponse('FAKE_MP3', {
      status: 200,
      url: 'https://evil-redirect.example.org/steal.mp3'
    })
  });
  const audioRes = await new Promise((resolve) => {
    sbAudio.listeners.onMessage(
      { type: 'GET_AUDIO', url: 'https://ucontent.unipus.cn/course/audio/ok.mp3' },
      { id: 'ext-test-id', tab: { id: 12, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } },
      resolve
    );
  });
  assert.strictEqual(audioRes.ok, false);
  assert.strictEqual(audioRes.err, 'blocked-host', 'GET_AUDIO 遇到跨源重定向至非白名单域名时必须拦截');

  // 6) ai-settings.js 清空确认弹窗开启期间重入点击 btnClear 互斥保护
  const uiSb = loadAiSettingsSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_AI_CONFIG') {
        return { ok: true, configured: true, revision: 1, baseUrl: 'https://api.openai.com/v1', maskedKey: 'sk-1****9999', model: 'gpt-4o-mini' };
      }
      if (msg.type === 'GET_THEME_PREF') return { ok: true, theme: 'light' };
      if (msg.type === 'SET_AI_CONFIG') return { ok: true, revision: 2 };
      return { ok: true };
    }
  });
  await new Promise((r) => setTimeout(r, 20));
  uiSb.sentMessages.length = 0;
  uiSb.elements.btnClear.click();
  uiSb.elements.btnClear.click();
  assert.strictEqual(uiSb.elements.clearConfirmModal.open, true, '点击清空按钮应打开确认弹窗');
  uiSb.elements.clearConfirmModal.close('confirm');
  await new Promise((r) => setTimeout(r, 20));
  const clearSetMsgs = uiSb.sentMessages.filter((m) => m.type === 'SET_AI_CONFIG');
  assert.strictEqual(clearSetMsgs.length, 1, '确认弹窗重入点击后关闭时仅能派发一次 SET_AI_CONFIG 清空请求');
});

// 53. 前台跨节按钮误判防护、否定选中类名、连字符 OpenID 与登出 Fail-Closed、显式重号防顺位错填与桌宠遮罩配对
test('52a.original_audio_bounded_download: 原音下载和页内回退采用相同限制并可中止', async () => {
  const url = 'https://ucontent.unipus.cn/test-fixtures/original.wav';
  const sender = { id: 'ext-test-id', frameId: 0, tab: { id: 12, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } };
  const bgCalls = [];
  const pageCalls = [];
  let respondBackground;
  let respondPage;
  const bg = loadBackgroundSandbox({ fetch: async (_url, options) => { bgCalls.push(options); return respondBackground(options); } });
  const invokeBg = msg => new Promise(resolve => bg.listeners.onMessage(msg, sender, resolve));
  const sb = loadContentSandbox({
    fetch: async (_url, options) => { pageCalls.push(options); return respondPage(options); },
    onRuntimeMessage: msg => /^GET_AUDIO/.test(msg.type) ? invokeBg(msg) : { ok: true },
  });
  const wav = Buffer.from(bg.exportsObj.buildSilentTestWavBytes());
  const fixture = ({ mime = 'application/octet-stream', chunks = [wav], size, hooks = {} } = {}) => ({
    ok: true, status: 200, url,
    headers: { get: name => name === 'content-type' ? mime : (name === 'content-length' ? size ?? null : null) },
    body: Object.assign(mockMediaStream(chunks, hooks), { cancel: hooks.onCancel }),
  });
  try {
    respondBackground = () => fixture();
    assert.strictEqual(await sb.api.getAudioB64(url), wav.toString('base64'));
    assert.strictEqual(bgCalls.at(-1).redirect, 'manual');
    assert.strictEqual(pageCalls.length, 0);

    let cancelled = 0;
    respondBackground = () => ({ ok: false, status: 0, type: 'opaqueredirect', body: { cancel() { cancelled++; } } });
    await assert.rejects(sb.api.getAudioB64(url), /audio-redirect/);
    assert.strictEqual(cancelled, 1);
    assert.strictEqual(pageCalls.length, 0, '后台拒绝重定向后无需回退');

    for (const media of [
      { mime: 'text/html', chunks: [Buffer.from('<html>not media</html>')] },
      { mime: 'audio/wav', chunks: [] },
      { mime: 'application/octet-stream', chunks: [Buffer.from('not media')] },
      { size: 25 * 1024 * 1024 + 1 },
    ]) {
      respondBackground = () => fixture(media);
      await assert.rejects(sb.api.getAudioB64(url), /invalid-audio|audio-too-large/);
    }
    assert.strictEqual(pageCalls.length, 0, '后台拒绝类型和大小后无需回退');

    respondBackground = () => ({ ok: false, status: 503 });
    respondPage = () => fixture({ mime: null });
    assert.strictEqual(await sb.api.getAudioB64(url), wav.toString('base64'));
    assert.strictEqual(pageCalls.at(-1).redirect, 'manual');
    for (const response of [
      () => ({ ok: false, status: 0, type: 'opaqueredirect' }),
      () => ({ ...fixture(), redirected: true }),
      () => fixture({ mime: 'text/html' }),
    ]) {
      respondPage = response;
      const before = pageCalls.length;
      await assert.rejects(sb.api.getAudioB64(url), /audio-redirect|invalid-audio/);
      assert.strictEqual(pageCalls.length, before + 1, '页内明确拒绝时无需再试另一种凭证模式');
    }

    const MiB = 1024 * 1024;
    const block = Buffer.alloc(MiB);
    wav.copy(block);
    for (const reader of [bg.exportsObj.readAudioTransferStream, sb.api.readOriginalAudioResponse]) {
      const accepted = await reader(fixture({ chunks: Array(25).fill(block) }));
      assert.strictEqual(accepted.bytes.byteLength, 25 * MiB, '无 Content-Length 仍可接受等于上限的合法媒体');
      let stops = 0;
      const denied = await reader(fixture({
        chunks: [...Array(25).fill(block), Buffer.from([0])], hooks: { onCancel: () => { stops++; } }
      }));
      assert.strictEqual(denied.ok, false);
      assert.strictEqual(stops, 1, '实际字节超限时立即取消读取');
    }
    assert.doesNotThrow(() => sb.api.validateDecodedAudioDuration({ duration: 300 }, 300));
    assert.throws(() => sb.api.validateDecodedAudioDuration({ duration: 301 }, 300), /时长超过/);

    let started;
    respondBackground = options => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('download cancelled')), { once: true });
      started(options.signal);
    });
    const waiting = new Promise(resolve => { started = resolve; });
    const downloading = sb.api.getAudioB64(url);
    const outcome = assert.rejects(downloading, /已中止/);
    const signal = await waiting;
    sb.api.requestAbort();
    await outcome;
    assert.strictEqual(signal.aborted, true, '用户中止会取消已发出的后台下载');

    const waitingTab = new Promise(resolve => { started = resolve; });
    const closing = invokeBg({ type: 'GET_AUDIO', url, reqId: 'tab-closing' });
    const closingSignal = await waitingTab;
    bg.listeners.onTabRemoved(sender.tab.id);
    assert.strictEqual((await closing).err, 'audio-aborted');
    assert.strictEqual(closingSignal.aborted, true, '标签关闭会取消本标签下载');
  } finally {
    sb.cleanup();
  }
});

test('53.fe_cross_sec_nav_unchecked_class_generic_cov_openid_hyphen_and_pet_shield', async () => {
  const sb = loadContentSandbox({
    hash: '#/course-v1:Org+Course+2025/courseware/u5/u5g82/u5g85/u5g86/p_1'
  });
  try {
    const { h, doc, localStore, api } = sb;

    // 1) findSpeakingOpenNextBtn：单页无 stepInfo 或末页（2/2）遇到 .up-down button.next「下一节」必须忽略；中间页（1/2 或 2/4）正常放行
    const stepCur = h('span', { class: 'step-current', text: '' });
    const stepDiv = h('span', { class: 'step-divider', text: '/' });
    const stepTot = h('span', { class: 'step-count', text: '' });
    const stepBox = h('div', { class: 'stepInfo-1od1t', style: { display: 'none' }, rect: { left: 700, top: 40, width: 40, height: 20 } }, [
      stepCur, stepDiv, stepTot
    ]);
    const upDownNext = h('button', { type: 'button', class: 'ant-btn next', text: '下一节', rect: { left: 700, top: 620, width: 64, height: 28 } });
    doc.body.appendChild(stepBox);
    doc.body.appendChild(h('div', { class: 'up-down' }, [upDownNext]));

    assert.strictEqual(api.findSpeakingOpenNextBtn(), null, '单页无分页指示时严禁将「下一节」跨节按钮识别为题内下一题');

    stepBox.style.display = 'block';
    stepCur.textContent = '2';
    stepTot.textContent = '2';
    assert.strictEqual(api.findSpeakingOpenNextBtn(), null, '末页 2/2 时严禁将「下一节」跨节按钮识别为题内下一页');

    stepCur.textContent = '1';
    stepTot.textContent = '2';
    upDownNext.textContent = '';
    assert.strictEqual(api.findSpeakingOpenNextBtn(), upDownNext, '中间页 1/2 纯图标 .next 按钮必须正常识别');

    stepCur.textContent = '2';
    stepTot.textContent = '4';
    upDownNext.textContent = '下一节';
    assert.strictEqual(api.findSpeakingOpenNextBtn(), upDownNext, '中间页 2/4 遇到 Unipus 渲染为「下一节」的 .next 按钮仍应兼容题内推进');

    // 2) isChoiceOptSelected：必须剔除 unchecked / unselected / inactive / interactive 等含正向子串的否定或交互类名
    assert.strictEqual(api.isChoiceOptSelected(h('div', { class: 'checkbox--unchecked-1a2b' })), false);
    assert.strictEqual(api.isChoiceOptSelected(h('div', { class: 'option--unselected' })), false);
    assert.strictEqual(api.isChoiceOptSelected(h('div', { class: 'btn-inactive' })), false);
    assert.strictEqual(api.isChoiceOptSelected(h('div', { class: 'choice-interactive' })), false);
    assert.strictEqual(api.isChoiceOptSelected(h('div', { class: 'single-choice--selected-1a2b' })), true);
    assert.strictEqual(api.isChoiceOptSelected(h('div', { class: 'option-active' })), true);

    // 3) openIdFromStorage：含连字符 `-` 的账号名精确匹配自身 userstate（不误判异号冲突），且登出匿名态严格 Fail-Closed 返回空串
    const validHexOid = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    localStore.removeItem('open_id');
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu-tab-a' }));
    localStore.setItem('jwtToken', 'active-jwt-token');
    localStore.setItem(
      'course-v1:Org+Course+2025-stu-tab-a-userstate.u5g86',
      JSON.stringify({ __EXTEND_DATA__: { __SUMMARY__: { open_id: validHexOid } } })
    );
    assert.strictEqual(api.openIdFromStorage(), validHexOid, '含连字符 userId 必须准确匹配自身 userstate 并提取 32 位 hex open_id');

    // 模拟退出登录（清空 token 与 userInfo），但浏览器残留上一账号的 userstate 缓存
    localStore.removeItem('jwtToken');
    localStore.removeItem('token');
    localStore.removeItem('userInfo');
    assert.strictEqual(api.openIdFromStorage(), '', '登出后无当前用户标识时严禁回退读取残留账号的 open_id');

    // 4) 结构化答案解析器：显式重号或越界题号/空号直接跳过，严禁回退顺位 i 造成后续题位整体错移
    const dupCloze = api.parseBankedClozeAnswers(
      { structured: { answers: [{ blank: 1, word: 'alpha' }, { blank: 1, word: 'beta' }] } },
      2
    );
    assert.deepStrictEqual(plain(dupCloze), ['alpha', ''], '选词填空显式重复 blank:1 时绝不能顺位填入第 2 空');

    const oobShort = api.parseShortAnswerDrafts(
      { structured: { drafts: [{ index: 9, draft: 'out-of-range' }, { index: 2, draft: 'second-ans' }] } },
      2
    );
    assert.deepStrictEqual(plain(oobShort), ['', 'second-ans'], '简答题显式越界 index:9 时绝不能顺位填入第 1 题');

    const dupChoice = api.parseObjectiveChoiceAnswers(
      { structured: { answers: [{ index: 1, choice: 'A' }, { index: 1, choice: 'B' }] } },
      2
    );
    assert.deepStrictEqual(plain(dupChoice), ['A', ''], '客观单选显式重复 index:1 时绝不能顺位污染第 2 题');

    // 5) qCacheKey：同一路由下不同激活 circleTabItem 子标签必须隔离缓存键，且保持 unipusHelperQCache. 前缀兼容清理
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu-tab-a' }));
    localStore.setItem('jwtToken', 'active-jwt-token');
    const subTab1 = h('div', { class: 'circleTabItem-2Nvif selected', text: '练习1', rect: { left: 10, top: 10, width: 60, height: 24 } });
    const subTab2 = h('div', { class: 'circleTabItem-2Nvif', text: '练习2', rect: { left: 80, top: 10, width: 60, height: 24 } });
    doc.body.appendChild(h('div', { class: 'circleTabsBox-1PCCo' }, [subTab1, subTab2]));
    const qkTab1 = api.qCacheKey('orig');
    subTab1.className = 'circleTabItem-2Nvif';
    subTab2.className = 'circleTabItem-2Nvif selected';
    const qkTab2 = api.qCacheKey('orig');
    assert.ok(qkTab1.startsWith('unipusHelperQCache.') && qkTab2.startsWith('unipusHelperQCache.'), 'qCacheKey 必须保持 unipusHelperQCache. 前缀');
    assert.notStrictEqual(qkTab1, qkTab2, '同组不同子标签下的原音评测缓存键必须相互隔离防串题');
  } finally {
    sb.cleanup();
  }

  // 6) violet-pet.js：拖出变身时拖拽遮罩 1:1 配对获取与释放，且 setVisible(false) 立即清理气泡与庆祝态
  let shieldAcquires = 0;
  let shieldReleases = 0;
  const petSb = loadVioletPetSandbox({
    petConfig: {
      onAcquireDragShield: () => { shieldAcquires++; },
      onReleaseDragShield: () => { shieldReleases++; }
    }
  });
  const { pet, shadow, doc: petDoc } = petSb;
  const actor = shadow.querySelector('.uh-violet-actor');
  actor.dispatchEvent({ type: 'pointerdown', clientX: 500, clientY: 200, pointerId: 11, pointerType: 'mouse', button: 0 });
  petDoc.dispatchEvent({ type: 'pointermove', clientX: 530, clientY: 200, pointerId: 11 });
  assert.strictEqual(shieldAcquires, 1, '展开态拖出变身进入 roam-drag 时必须申请宿主拖拽遮罩');
  assert.strictEqual(shieldReleases, 0);
  petDoc.dispatchEvent({ type: 'pointerup', clientX: 530, clientY: 200, pointerId: 11 });
  assert.strictEqual(shieldReleases, 1, '松手结束拖拽时必须 1:1 释放宿主拖拽遮罩');

  pet.attachToPanel({ silent: true });
  pet.celebrate(96);
  assert.strictEqual(pet.getDebugState().celebrating, true);
  assert.ok(pet.getDebugState().bubbleText.length > 0);
  pet.setVisible(false);
  assert.strictEqual(pet.getDebugState().celebrating, false, 'setVisible(false) 必须清理庆祝状态与定时器');
  assert.strictEqual(pet.getDebugState().bubbleText, '', 'setVisible(false) 必须立即隐藏并清空残留气泡');
  pet.destroy();
});

// 54. 词汇短词跟读（如 11. mean / 12. tart / 13. bossy 等 <6 字母单词）：原音抓评、TTS 免录音与就绪检测全链路通过
test('54.short_vocab_words_speaking_orig_and_synth_mean_tart_bossy', async () => {
  let uploadSeq = 0;
  let recentMedia = [];
  let answerList = {};
  let userstate = { p_1: { c_1: {} } };
  const evaluatedTranscripts = [];
  const reactProps = {
    get userstate() { return userstate; },
    courseSummaryActions: { setUserAnswer: (idx, obj) => { answerList[idx] = obj; } },
    userstateActions: { saveData: (n) => { if (n) userstate = n; } }
  };

  const sb = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:6b2a2cb8e00037f+sx_ielts_speaking6+2020_09/courseware/u6/u6g1/u6g2/u6g3/p_1',
    fetch: async (url) => {
      if (String(url).includes('/course/api/v3/clio/sig')) {
        return new MockResponse({ timestamp: '1700000000', sig: 'sig-vocab' }, { status: 200 });
      }
      if (String(url).includes('/media/user_resource/cms/token')) {
        uploadSeq++;
        return new MockResponse({
          upToken: 'utok',
          fileKey: 'u6g3/q' + uploadSeq + '_vocab.wav',
          domain: 'https://cdn.example.com',
          zone: 'z0'
        }, { status: 200 });
      }
      if (String(url).includes('upload.qiniup.com')) {
        return new MockResponse({ ok: true }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_MEDIA_SINCE') return { urls: recentMedia.slice() };
      if (msg.type === 'GET_AUDIO') return { ok: true, b64: Buffer.from('RIFF_VOCAB_' + msg.url).toString('base64') };
      if (msg.type === 'TTS') return { ok: true, b64: Buffer.from('TTS_VOCAB_' + msg.text).toString('base64') };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sb.ctx)) };
      return { ok: true };
    }
  });

  try {
    const { h, doc, win, localStore, api } = sb;
    doc.cookie = 'csrftoken=csrf-vocab';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_vocab' }));
    localStore.setItem('open_id', 'a1b2c3d4e5f60718293a4b5c6d7e8f90');
    win.AudioContext = class {
      async decodeAudioData() { return { duration: 0.35 }; }
      close() { return Promise.resolve(); }
    };
    win.OfflineAudioContext = class {
      constructor(_c, l) { this._len = Math.max(1, l || 1600); }
      createBufferSource() { return { playbackRate: { value: 1 }, connect: () => {}, start: () => {} }; }
      get destination() { return {}; }
      async startRendering() { return { getChannelData: () => new Float32Array(this._len) }; }
    };
    sb.ctx.WebSocket = class {
      constructor() {
        this.readyState = 1;
        setTimeout(() => { if (this.onopen) this.onopen(); }, 0);
      }
      send(data) {
        if (typeof data === 'string') {
          try {
            const parsed = JSON.parse(data);
            if (parsed && parsed.request && parsed.request.transcript) {
              evaluatedTranscripts.push(parsed.request.transcript);
            }
          } catch (e) { /* ignore */ }
          if (data.includes('"stop"')) {
            setTimeout(() => {
              if (this.onmessage) {
                this.onmessage({
                  data: JSON.stringify({
                    code: 0,
                    finalResult: { url: '', result: { total: 96, accuracy: 96, fluency: 95, completeness: 100, details: [] } }
                  })
                });
              }
            }, 0);
          }
        }
      }
      close() {}
    };

    // 1) 直接断言短词判定与说话人残片/挖空降级保护边界
    assert.strictEqual(api.isValidSpeakingItemText('mean', false), true, '4 字母单词 mean 必须判定有效');
    assert.strictEqual(api.isValidSpeakingItemText('tart', false), true, '4 字母单词 tart 必须判定有效');
    assert.strictEqual(api.isValidSpeakingItemText('bossy', false), true, '5 字母单词 bossy 必须判定有效');
    assert.strictEqual(api.isValidSpeakingItemText('shy', false), true, '3 字母单词 shy 必须判定有效');
    assert.strictEqual(api.isValidSpeakingItemText('go', false), true, '2 字母单词 go 必须判定有效');
    assert.strictEqual(api.isValidSpeakingItemText('', false), false, '空文本必须拒绝');
    assert.strictEqual(api.isValidSpeakingItemText('M:', false), false, '单字母说话人前缀残片 M: 必须拒绝');
    assert.strictEqual(api.isValidSpeakingItemText('mean', true), false, '硬挖空残缺题干原句降级仍须保持 >=6 字母门槛');

    // 2) 复现真实页面「Part 2 人物类话题常见问答方式 -> 练习3」短词跟读（含 mean / tart / bossy / stingy / shy）
    const vocabItems = [
      '10. with deadpan humor',
      '11. mean',
      '12. tart',
      '13. bossy',
      '14. stingy',
      '15. shy'
    ];
    const ol = h('ol', { class: 'sentencesToRead--wrapper-1rriJ' });
    ol['__reactInternalInstance$vocab'] = {
      _currentElement: { _owner: { _instance: { props: reactProps }, _currentElement: { _owner: null } } }
    };
    vocabItems.forEach((txt, idx) => {
      const demoBtn = h('svg', { class: 'audio--circle-player-1X3DV' });
      demoBtn.addEventListener('click', () => {
        recentMedia = ['https://ucontent.unipus.cn/vocab/word_' + (idx + 1) + '.mp3'];
      });
      ol.appendChild(h('li', { class: 'sentencesToRead--item-MA7ZO' }, [
        h('div', { class: 'sentencesToRead--html-view-class', text: txt }),
        h('div', { class: 'sentencesToRead--record-pos-q4YSV' }, [
          h('div', { class: 'sentencesToRead--circle-player-wrap-1hD7Z' }, [demoBtn]),
          h('svg', { class: 'sentencesToRead--record-circle-player-1ADLj' }),
          h('svg', { class: 'sentencesToRead--record-circle-player-right-1w7mq' })
        ])
      ]));
    });
    let submitBtn = null;
    const mountSubmitBtn = () => {
      if (submitBtn && submitBtn.parentNode) submitBtn.parentNode.removeChild(submitBtn);
      submitBtn = h('button', { type: 'button', text: '提 交', rect: { left: 200, top: 500, width: 80, height: 32 } });
      submitBtn.addEventListener('click', () => {
        submitBtn.remove();
        const oldBanner = doc.querySelector('.vocab-score-banner');
        if (oldBanner) oldBanner.remove();
        doc.body.appendChild(h('div', { class: 'vocab-score-banner', text: '本次得分：96分' }));
      });
      doc.body.appendChild(submitBtn);
    };
    doc.body.appendChild(ol);
    mountSubmitBtn();

    await api.boot();
    api.setWorkMode('basic');
    api.setAutoNext(false);

    // 2a) waitQuestionsReady 在短词占比 >80% 的词汇列表上必须立即返回 true
    assert.strictEqual(await api.waitQuestionsReady(vocabItems.length), true, '短词列表 waitQuestionsReady 不得超时失败');

    // 2b) 原音抓评模式（runOrigAudioMode）：mean / tart / bossy / shy 全部成功抓音评测并提交
    const okOrig = await api.runOrigAudioMode(true);
    assert.strictEqual(okOrig, true, '含 mean/tart/bossy 的词汇跟读必须全题抓原音评测并提交成功');
    assert.deepStrictEqual(
      evaluatedTranscripts,
      ['with deadpan humor', 'mean', 'tart', 'bossy', 'stingy', 'shy'],
      '送入语音评测的文本必须准确剥离题号并保留全部短单词'
    );
    assert.strictEqual(Object.keys(answerList).length, 6, '6 道词汇跟读必须全部写入 answerList');

    // 2c) 接口合成免录音模式（runSynthApi）：重置页面后同样完整支持短单词合成与评测
    const oldBanner = doc.querySelector('.vocab-score-banner');
    if (oldBanner) oldBanner.remove();
    mountSubmitBtn();
    evaluatedTranscripts.length = 0;
    answerList = {};
    userstate = { p_1: { c_1: {} } };
    const okSynth = await api.runSynthApi();
    assert.strictEqual(okSynth, true, 'TTS 免录音模式对 mean/tart/bossy 等短单词也必须合成评测并提交成功');
    assert.deepStrictEqual(
      evaluatedTranscripts,
      ['with deadpan humor', 'mean', 'tart', 'bossy', 'stingy', 'shy']
    );
  } finally {
    sb.cleanup();
  }
});

// 55. 自由口语（speaking_open）动态字数与时长预算：单问句短答 vs 话题卡长答、句界硬上限截断与实时字数时长展示
test('55.speaking_open_word_budget_short_qa_vs_cue_card_and_hard_cap', async () => {
  const sentBodies = [];
  const bg = loadBackgroundSandbox({
    fetch: async (_url, init) => {
      sentBodies.push(JSON.parse(String((init && init.body) || '{}')));
      // 模拟大模型无视提示词硬吐出 110+ 词的长篇大论，验证后台句界硬截断不超时且不切断半句
      const ramblingAnswer = [
        'Personally, I think studying on weekends is fine as long as it stays balanced.',
        'A couple of focused hours in the morning helps me review difficult vocabulary without ruining my rest.',
        'However, spending the entire weekend at a desk makes students exhausted and less productive on Monday.',
        'Moreover, people also need spare time to exercise, hang out with friends, and recharge their batteries.',
        'For example, last semester I studied twelve hours every Sunday and ended up burning out before finals.',
        'Therefore, combining a short morning study session with a relaxing afternoon is definitely the smartest approach for me.'
      ].join(' ');
      return new MockResponse({
        choices: [{
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              ideas: ['周末适度学习即可，注意劳逸结合', '早上短时高效复习，下午放松休息'],
              answer: ramblingAnswer,
              keyPhrases: ['as long as it stays balanced', 'focused hours'],
              tips: '注意重读连词与句尾降调。'
            })
          }
        }]
      }, { status: 200 });
    }
  });
  const savedCfg = await bg.exportsObj.saveAiConfig({
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-test-12345678',
    model: 'gpt-4o-mini',
    temperature: 0.4
  }, false);

  // 1) 预算推断：单问句默认 short_qa（18–28 词，硬上限 34 词）；Part 2 话题卡 long_turn（35–50 词，硬上限 60 词）；限时 30 秒为 timed_short
  const shortBudget = bg.exportsObj.inferSpeakingWordBudget({
    question: 'Question: What do you think of studying on weekends?'
  });
  assert.strictEqual(shortBudget.kind, 'short_qa', '单问句必须归类为 short_qa 短答');
  assert.strictEqual(shortBudget.minWords, 18);
  assert.strictEqual(shortBudget.maxWords, 28);
  assert.strictEqual(shortBudget.hardCapWords, 34);

  const cueCardBudget = bg.exportsObj.inferSpeakingWordBudget({
    question: 'Describe a person who helped you a lot.\nYou should say:\n- who this person is\n- how they helped you\n- and explain why you feel grateful.'
  });
  assert.strictEqual(cueCardBudget.kind, 'long_turn', '含 You should say 的话题卡必须归类为 long_turn');
  assert.strictEqual(cueCardBudget.minWords, 35);
  assert.strictEqual(cueCardBudget.maxWords, 50);
  assert.strictEqual(cueCardBudget.hardCapWords, 60);

  const timedBudget = bg.exportsObj.inferSpeakingWordBudget({
    question: 'What is your favorite season?',
    maxRecordSeconds: 30
  });
  assert.strictEqual(timedBudget.kind, 'timed_short', '页面录音上限 30 秒时必须收紧为 timed_short');
  assert.ok(timedBudget.hardCapWords <= 28);

  // 2) 21 词精炼口语稿在完备性检查中不得被误报“偏短”
  const concise21 = 'Personally, I think studying on weekends is fine as long as I leave enough free time to relax and recharge.';
  const conciseWords = bg.exportsObj.countSpeakingWords(concise21);
  assert.ok(conciseWords >= 18 && conciseWords <= 28, '示例短答词数应在 18–28 词之间');
  const shortIssues = bg.exportsObj.inspectAnswerCompleteness(
    { ideas: ['劳逸结合'], answer: concise21, keyPhrases: ['as long as'] },
    'speaking_open',
    { question: 'Question: What do you think of studying on weekends?' }
  );
  assert.deepStrictEqual(plain(shortIssues), [], '21 词单问句口语稿不得误触发偏短告警');

  // 3) handleAiChat 端到端：提示词注入【字数与时长硬约束】，且模型超长输出按完整句硬截断在 <= 34 词以内
  const chatRes = await bg.exportsObj.handleAiChat({
    taskType: 'speaking_open',
    configStamp: savedCfg.revision,
    payload: { question: 'Question: What do you think of studying on weekends?' }
  }, { id: 'ext-test-id', tab: { id: 1, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } });
  assert.strictEqual(chatRes.ok, true);
  const userMsgSent = String(sentBodies[0].messages[1].content || '');
  assert.ok(userMsgSent.includes('18–28 个英文单词') && userMsgSent.includes('绝不超过 34 词'), '用户消息必须注入减半后的字数与硬上限约束');
  const finalAns = chatRes.structured.answer;
  const finalWords = bg.exportsObj.countSpeakingWords(finalAns);
  assert.ok(finalWords >= 14 && finalWords <= 34, '截断后词数必须严格落在 14–34 词内，实际=' + finalWords);
  assert.ok(/[.!?]$/.test(finalAns), '句界截断后末尾必须保持完整句号结尾，不得半句腰斩');

  // 4) 前台缓存哈希升级为 so-v3（淘汰旧缓存），且结果卡实时显示词数与预估朗读秒数
  const sb = loadContentSandbox();
  try {
    const { api } = sb;
    await api.boot();
    const hVal = api.buildAiContentHash('speaking_open', { question: 'Question: What do you think of studying on weekends?' });
    assert.ok(String(hVal).startsWith('speaking_open:'), '自由口语哈希格式正常');
    api.renderAiResult(api.uiAiBody, 'speaking_open', {
      model: 'deepseek-chat',
      latencyMs: 500,
      structured: chatRes.structured,
      rawText: JSON.stringify(chatRes.structured)
    }, null);
    const labelText = api.uiAiBody.textContent || '';
    assert.ok(/英文口语示范稿（可编辑 · \d+ 词 ≈ \d+s）/.test(labelText), '结果卡必须实时显示英文示范稿词数与预估秒数：' + labelText);
  } finally {
    sb.cleanup();
  }
});

// 56. 选词填空 InputTd 截断修护、口语红字粘连自愈、双层低分重做与严格次数上限及秒级中止响应
test('56.banked_cloze_uexwords_caption_speaking_lowercase_selfheal_and_bounded_lowscore_redo', async () => {
  // -------- Part A: Unipus InputTd (uexWords 仅保留末字母) 选词填空自动识别选项标识 B / A / C --------
  const sbCloze = loadContentSandbox({
    url: 'https://ucontent.unipus.cn/_utalk_default/pc.html#/cid/u6/u6g113/u6g118/u6g147/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbCloze.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sbCloze;
    await api.boot();

    // 模拟真实 Unipus 16-*.js InputTd 组件：uexWords 只保留输入末尾 1 个字母（导致填 doing 变 g、time 变 e、her 变 r）
    const attachUnipusInputTd = (inp) => {
      const uexWords = (val) => (/.*[A-Za-z]$/.test(val) ? val.substr(val.length - 1, 1) : '');
      inp['__reactInternalInstance$utalk2'] = {
        _currentElement: {
          _owner: {
            _instance: {
              uexWords,
              state: { opsArr: ['A', 'B', 'C'] }
            }
          }
        }
      };
      inp.addEventListener('input', () => {
        inp.value = uexWords(inp.value);
      });
      return inp;
    };

    const inp1 = attachUnipusInputTd(h('input', { type: 'text', class: 'bc-input' }));
    const inp2 = attachUnipusInputTd(h('input', { type: 'text', class: 'bc-input' }));
    const inp3 = attachUnipusInputTd(h('input', { type: 'text', class: 'bc-input' }));
    doc.body.appendChild(h('div', { class: 'pclayout--main' }, [
      h('div', { class: 'bc-options' }, [
        h('div', { text: 'A. Talking about a person who helps me out in difficult time' }),
        h('div', { text: 'B. When it comes to what he likes doing' }),
        h('div', { text: 'C. I love to share my time with her' })
      ]),
      h('div', { class: 'bc-passage' }, [
        '(1) ', inp1, ', I think he is a big fan of horse-riding. ',
        '(2) ', inp2, ', it has to be my mentor. ',
        '(3) ', inp3, ' because she is very kind-hearted.'
      ])
    ]));

    const applied = await api.applyBankedCloze({
      structured: {
        answers: [
          { index: 1, letter: 'B', word: 'When it comes to what he likes doing' },
          { index: 2, letter: 'A', word: 'Talking about a person who helps me out in difficult time' },
          { index: 3, letter: 'C', word: 'I love to share my time with her' }
        ]
      }
    });
    assert.strictEqual(applied, 3, '3 个选词空格必须全部成功填入');
    assert.deepStrictEqual(
      [inp1.value, inp2.value, inp3.value],
      ['B', 'A', 'C'],
      'Unipus InputTd 选词填空必须填入选项标识 B/A/C，绝不能被 uexWords 截断成 g/e/r'
    );
  } finally {
    sbCloze.cleanup();
  }

  // -------- Part B: 口语跟读全红与单词粘连（Whydopeoplereadnews?）根治 + 已污染 DOM 自愈 --------
  const sbRed = loadContentSandbox({
    url: 'https://ucontent.unipus.cn/_utalk_default/pc.html#/cid/u5/u5g1/u5g2/p_1'
  });
  try {
    const { h, doc, api } = sbRed;
    await api.boot();

    // 1) normalizeWordDetails 必须输出纯小写词元，且在粘连/稀疏 details 时按参考句重建逐词高分数组
    const normUpper = api.normalizeWordDetails(
      [
        { char: 'Why', score: 92 },
        { char: 'Do', score: 88 },
        { char: 'People', score: 95 },
        { char: 'Read', score: 90 },
        { char: 'News?', score: 91 }
      ],
      'Why do people read news?',
      91
    );
    assert.deepStrictEqual(
      plain(normUpper.map((d) => d.char)),
      ['why', 'do', 'people', 'read', 'news'],
      'scoreDetails.char 必须统一转为去标点小写词元，匹配 Unipus S.a 小写比对逻辑'
    );

    const normGlued = api.normalizeWordDetails(
      [{ char: 'Whydopeoplereadnews?', score: 54 }],
      'Why do people read news?',
      86
    );
    assert.deepStrictEqual(
      plain(normGlued.map((d) => d.char)),
      ['why', 'do', 'people', 'read', 'news'],
      '当评测返回整句粘连单 token 时必须按参考句重建逐词数组，防止 S.a 判定 isPartWord 吞掉全部空格'
    );
    assert.ok(normGlued.every((d) => d.score >= 80), '重建词元分数必须与总分对齐而不触发 <60 标红');

    // 2) 已污染页面（83分 + 3. + 无空格相连的 <span class="color_0"> 词片）自愈提取
    const pollutedLi = h('li', { class: 'sentencesToRead--item-MA7ZO' }, [
      h('span', { class: 'sentencesToRead--score-num', text: '83分' }),
      h('div', { class: 'sentencesToRead--html-view-class' }, [
        '3. ',
        h('span', { class: 'color_0', text: 'Why' }),
        h('span', { class: 'color_0', text: 'do' }),
        h('span', { class: 'color_0', text: 'people' }),
        h('span', { class: 'color_0', text: 'read' }),
        h('span', { class: 'color_0', text: 'news?' })
      ])
    ]);
    assert.strictEqual(
      api.sentenceText(pollutedLi),
      'Why do people read news?',
      'sentenceText 必须同时剥离 83分 与紧随的 3. 题号，并在相邻逐词着色 span 间恢复空格'
    );
    assert.strictEqual(
      api.cleanReviewText('91分 4. Therearemanyreasons.Thefirstissimplythattheyuseit.Also,alotofpeople.'),
      'Therearemanyreasons. Thefirstissimplythattheyuseit. Also, alotofpeople.',
      'cleanReviewText 必须剥离分数后的题号并修复句点/逗号后粘连缺失的空格'
    );

    // 3) React 实例存在原始干净 html 时，readCleanReactSpeakingTexts 彻底还原即使单 span 已被压扁的句子
    const ol = h('ol', { class: 'sentencesToRead--wrapper-1rriJ' });
    const completelyGluedLi = h('li', { class: 'sentencesToRead--item-MA7ZO' }, [
      h('span', { text: '83分' }),
      h('div', { class: 'sentencesToRead--html-view-class', text: '3. Whydopeoplereadnews?' })
    ]);
    completelyGluedLi['__reactInternalInstance$utalk'] = {
      _currentElement: {
        _owner: {
          _instance: {
            props: { item: { html: '<p>3. Why do people read news?</p>' } }
          }
        }
      }
    };
    ol.appendChild(completelyGluedLi);
    doc.body.appendChild(ol);
    const cleanFromReact = await api.readCleanReactSpeakingTexts(1);
    assert.deepStrictEqual(
      plain(cleanFromReact),
      ['Why do people read news?'],
      'readCleanReactSpeakingTexts 必须从 React 原始 props.item.html 恢复出干净带空格的题干'
    );

    // 4) 中止按钮秒级唤醒长睡眠并将残留“正在停止当前任务…”收口为“已中止当前任务”
    api.lockUI(true, '抓原音中…');
    api.toast('已请求中止，正在停止当前任务…');
    let sleepElapsed = false;
    const sleepPromise = api.sleep(10000).then(() => { sleepElapsed = true; });
    api.requestAbort();
    await sleepPromise;
    assert.strictEqual(sleepElapsed, true, 'requestAbort 必须立即唤醒运行锁期间的 sleep 等待');
    api.lockUI(false, '一键提交');
    assert.strictEqual(api.uiMsg.textContent, '已中止当前任务', '解锁界面后残留停止提示必须收口为“已中止当前任务”');
  } finally {
    sbRed.cleanup();
  }

  // -------- Part C: 原音模式（runOrigAudioMode）低分重做生效 + 严格受重做次数上限约束 --------
  let evalCallCount = 0;
  let uploadSeq = 0;
  let scoreSequence = [72, 68, 94]; // 第 1 次 72 (<85)，重做第 1 次 68 (<85)，重做第 2 次 94 (>=85 达标停止)
  let answerList = {};
  let userstate = { p_1: { c_1: {} } };
  let recentMedia = [];
  const reactProps = {
    get userstate() { return userstate; },
    courseSummaryActions: { setUserAnswer: (idx, obj) => { answerList[idx] = plain(obj); } },
    userstateActions: { saveData: (n) => { if (n) userstate = plain(n); } }
  };

  const sbOrigRetry = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:6b2a2cb8e00037f+sx_ielts_speaking6+2020_09/courseware/u5/u5g10/u5g11/u5g12/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_MEDIA_SINCE') return { urls: recentMedia.slice() };
      if (msg.type === 'GET_AUDIO') return { ok: true, b64: Buffer.from('RIFF_RETRY_' + msg.url).toString('base64') };
      if (msg.type === 'CDP_ATTACH' || msg.type === 'CDP_DETACH') return { ok: true };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbOrigRetry.ctx)) };
      return { ok: true };
    },
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/course/api/v3/clio/sig')) return new MockResponse({ timestamp: '1700000000', sig: 'sig-retry' }, { status: 200 });
      if (u.includes('/media/user_resource/cms/token')) {
        uploadSeq++;
        return new MockResponse({
          upToken: 'utok',
          fileKey: 'u5g12/q' + uploadSeq + '_retry.wav',
          domain: 'https://cdn.example.com',
          zone: 'z0'
        }, { status: 200 });
      }
      if (u.includes('upload.qiniup.com')) return new MockResponse({ ok: true }, { status: 200 });
      return new MockResponse({}, { status: 404 });
    }
  });
  try {
    const { h, doc, win, localStore, sessionStore, api } = sbOrigRetry;
    doc.cookie = 'csrftoken=csrf-retry';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_retry', open_id: '33333333333333333333333333333333' }));
    localStore.setItem('unipusHelperRetryLow', '1');
    localStore.setItem('unipusHelperRetryMin', '85');
    localStore.setItem('unipusHelperRetryMaxCount', '2');

    win.AudioContext = class {
      async decodeAudioData() { return { duration: 1.5, numberOfChannels: 1, sampleRate: 16000, getChannelData: () => new Float32Array(2400) }; }
      async close() {}
    };
    win.OfflineAudioContext = class {
      constructor(_c, l) { this._len = Math.max(1, l || 2400); }
      createBufferSource() { return { playbackRate: { value: 1 }, connect: () => {}, start: () => {} }; }
      get destination() { return {}; }
      async startRendering() { return { getChannelData: () => new Float32Array(this._len) }; }
    };
    sbOrigRetry.ctx.WebSocket = class {
      constructor() {
        this.readyState = 1;
        setTimeout(() => { if (this.onopen) this.onopen(); }, 0);
      }
      send(data) {
        if (typeof data === 'string' && data.includes('"stop"')) {
          const sc = scoreSequence[Math.min(evalCallCount, scoreSequence.length - 1)];
          evalCallCount++;
          setTimeout(() => {
            if (this.onmessage) {
              this.onmessage({
                data: JSON.stringify({
                  code: 0,
                  finalResult: { url: '', result: { total: sc, accuracy: sc, fluency: sc, completeness: 100, details: [] } }
                })
              });
            }
          }, 0);
        }
      }
      close() {}
    };

    const demoBtn = h('svg', { class: 'audio--circle-player-1X3DV' });
    demoBtn.addEventListener('click', () => { recentMedia = ['https://ucontent.unipus.cn/audio/q1.mp3']; });
    const ol = h('ol', { class: 'sentencesToRead--wrapper-1rriJ' }, [
      h('li', { class: 'sentencesToRead--item-MA7ZO' }, [
        h('div', { class: 'sentencesToRead--html-view-class', text: '1. Why do people read news?' }),
        h('div', { class: 'sentencesToRead--record-pos-q4YSV' }, [
          h('div', { class: 'sentencesToRead--circle-player-wrap-1hD7Z' }, [demoBtn]),
          h('svg', { class: 'sentencesToRead--record-circle-player-1ADLj' }),
          h('svg', { class: 'sentencesToRead--record-circle-player-right-1w7mq' })
        ])
      ])
    ]);
    ol['__reactInternalInstance$r'] = {
      _currentElement: { _owner: { _instance: { props: reactProps }, _currentElement: { _owner: null } } }
    };
    let submitBtn = null;
    const mountSub = () => {
      if (submitBtn && submitBtn.parentNode) submitBtn.remove();
      submitBtn = h('button', { type: 'button', text: '提 交', rect: { left: 200, top: 420, width: 80, height: 32 } });
      submitBtn.addEventListener('click', () => {
        submitBtn.remove();
        doc.body.appendChild(h('div', { class: 'res-banner', text: '本次得分：94分' }));
      });
      doc.body.appendChild(submitBtn);
    };
    doc.body.appendChild(ol);
    mountSub();

    await api.boot();
    api.setWorkMode('basic');
    api.setAutoNext(false);
    assert.strictEqual(api.retryMaxCountGet(), 2, '低分重做次数上限应读取为 2');

    // 场景 1：初评 72 -> 重做 1 次 68 -> 重做 2 次 94（达标采纳 94 分，总计调用评测 3 次）
    const ok1 = await api.runOrigAudioMode(true);
    assert.strictEqual(ok1, true);
    assert.strictEqual(evalCallCount, 3, '初评 1 次 + 最多重做 2 次 = 共调用 3 次评测');
    assert.strictEqual(userstate.p_1.c_1[0].score, 94, '重做达标后必须采纳最高分 94');

    // 场景 2：所有重做始终低于阈值（60 -> 65 -> 99），严格停在上限 1 次（当设为 1 时仅重做 1 次，绝不死循环）
    sessionStore.clear();
    localStore.setItem('unipusHelperRetryMaxCount', '1');
    assert.strictEqual(api.retryMaxCountGet(), 1);
    evalCallCount = 0;
    scoreSequence = [60, 65, 99];
    answerList = {};
    userstate = { p_1: { c_1: {} } };
    const oldBanner = doc.querySelector('.res-banner');
    if (oldBanner) oldBanner.remove();
    mountSub();
    const ok2 = await api.runOrigAudioMode(true);
    assert.strictEqual(ok2, false, '重评达上限后整节均分 65 仍低于阈值 85 时必须暂停不提交');
    assert.strictEqual(evalCallCount, 2, '上限设为 1 次时，初评 60 后仅重做 1 次（65），绝不触发第 2 次重做');
    assert.strictEqual(userstate.p_1.c_1[0].score, 65, '未达阈值但高于初评时保留较优分 65 写入页面以便手动提交或单题重测');
    assert.ok(api.getStepText().includes('暂停提交'), '整节均分低于阈值时状态提示必须明确标明暂停提交：' + api.getStepText());
  } finally {
    sbOrigRetry.cleanup();
  }

  // -------- Part D: AI 客观题/选词题交卷后 0 分触发自动“再做一次”重做，且达上限后停止连做不乱跳下一节 --------
  let aiCallSeq = 0;
  let redoClickCount = 0;
  let scoreAfterSubmitSeq = [0, 0, 0]; // 始终 0 分，验证最多重做 maxRedos=2 次后停止并阻断连做跳节
  let submitSeq = 0;
  const sbAiRedo = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:6b2a2cb8e00037f+sx_ielts_speaking6+2020_09/courseware/u6/u6g113/u6g118/u6g147/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true,
          configured: true,
          hostGranted: true,
          model: 'deepseek-chat',
          originPattern: 'https://api.openai.com/*',
          exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'b'.repeat(64),
          configStamp: 'v1'
        };
      }
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: [] };
      if (msg.type === 'AI_CHAT') {
        aiCallSeq++;
        return {
          ok: true,
          model: 'deepseek-chat',
          latencyMs: 120,
          structured: {
            answers: [
              { index: 1, letter: 'B', word: 'beta' }
            ]
          },
          rawText: '{"answers":[{"index":1,"letter":"B","word":"beta"}]}'
        };
      }
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbAiRedo.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, localStore, api } = sbAiRedo;
    localStore.setItem('unipusHelperRetryLow', '1');
    localStore.setItem('unipusHelperRetryMin', '85');
    localStore.setItem('unipusHelperRetryMaxCount', '2');

    const mainWrap = h('div', { class: 'pclayout--main', rect: { left: 40, top: 60, width: 800, height: 500 } });
    doc.body.appendChild(mainWrap);

    const mountAnswerView = () => {
      mainWrap.innerHTML = '';
      const inp = h('input', { type: 'text', class: 'bc-input', rect: { left: 80, top: 140, width: 120, height: 28 } });
      const subBtn = h('button', { type: 'button', text: '提交', rect: { left: 300, top: 360, width: 88, height: 34 } });
      subBtn.addEventListener('click', () => {
        const sc = scoreAfterSubmitSeq[Math.min(submitSeq, scoreAfterSubmitSeq.length - 1)];
        submitSeq++;
        mountResultView(sc);
      });
      mainWrap.appendChild(h('div', { class: 'bc-options' }, [
        h('span', { text: 'A. alpha' }),
        h('span', { text: 'B. beta' })
      ]));
      mainWrap.appendChild(h('div', { class: 'bc-passage' }, ['(1) ', inp, ' is tested here.']));
      mainWrap.appendChild(subBtn);
    };

    const mountResultView = (sc) => {
      mainWrap.innerHTML = '';
      const redoBtn = h('button', { type: 'button', text: '再做一次', rect: { left: 420, top: 380, width: 96, height: 34 } });
      redoBtn.addEventListener('click', () => {
        redoClickCount++;
        mountAnswerView();
      });
      mainWrap.appendChild(h('div', { class: 'score-panel', text: '本次得分 ' + sc + ' D' }));
      mainWrap.appendChild(redoBtn);
    };

    mountAnswerView();
    await api.boot();
    api.setWorkMode('ai');
    api.setAiActionMode('auto');
    api.setAutoNext(true);

    await api.runAiFlowFromMainBtn('banked_cloze', true);

    assert.strictEqual(redoClickCount, 2, '0 分低于 85 分时必须自动点击“再做一次”重做，且严格受上限 2 次封顶');
    assert.strictEqual(aiCallSeq, 3, '初做 1 次 + 清缓存重做 2 次 = AI 必须重新推理 3 次而非死读旧缓存');
    assert.strictEqual(submitSeq, 3, '初交 1 次 + 重交 2 次 = 共提交 3 次');
    assert.strictEqual(api.continuousRunActive, false, '重做达上限仍为 0 分低分时必须暂停连做，绝不能带着 0 分自动跳往练习2');
  } finally {
    sbAiRedo.cleanup();
  }
});

// 57. 归档保存被后台以 staleIgnored 拒收时（世代号落后），页面脚本必须改用最新世代号补发一次，不得当成功
test('57.archive_stale_resave_cross_tab_clear_chat_logs_and_same_tab_no_resurrection', async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const PAGE = 'https://ucontent.unipus.cn/_utalk2_default/pc.html#/course-v1:Test+T1+2025/u1/u1g1/p_1';
  const SVC = 'svc:' + 'a'.repeat(64);
  // 两个内容脚本标签页（A=tab 1，B=tab 2）共用同一个后台沙箱；saveLog 记录每次归档保存，并可按需暂扣 A 的某条消息
  const mkHarness = () => {
    const bg = loadBackgroundSandbox({});
    const saveLog = [];
    let holdNextA = null;
    const route = (tag, tabId) => async (msg) => {
      const deliver = () => new Promise((resolve) => {
        bg.listeners.onMessage(msg, { id: 'ext-test-id', tab: { id: tabId, url: PAGE }, url: PAGE, frameId: 0, origin: 'https://ucontent.unipus.cn' }, resolve);
      });
      if (msg.type === 'SAVE_ARCHIVE_DATA') {
        saveLog.push({ tab: tag, bucket: msg.bucket, clear: !!msg.clear, epoch: msg.epoch === undefined ? null : msg.epoch });
        if (tag === 'A' && holdNextA) {
          const hold = holdNextA;
          holdNextA = null;
          return await hold(deliver);
        }
      }
      return await deliver();
    };
    return { bg, saveLog, route, holdNext: (fn) => { holdNextA = fn; } };
  };
  // plain()：后台沙箱返回的数组来自另一个 realm，严格比较前先做一次纯数据转换
  const chatTexts = async (bg) => plain((await bg.exportsObj.loadArchiveBucket('chat')).map((m) => m.content));
  const logTexts = async (bg) => plain((await bg.exportsObj.loadArchiveBucket('logs')).map((m) => m.text));
  const tabASaves = (h, from, bucket) => h.saveLog.slice(from).filter((s) => s.tab === 'A' && s.bucket === bucket && !s.clear);

  // 1) 跨标签页清空对话：A 页仍持旧世代号，保存被拒收后必须当场补发，新消息不得等到下一次保存才落盘
  const h1 = mkHarness();
  const A1 = loadContentSandbox({ onRuntimeMessage: h1.route('A', 1), fastTimers: true });
  const B1 = loadContentSandbox({ onRuntimeMessage: h1.route('B', 2), fastTimers: true });
  try {
    for (const sb of [A1, B1]) {
      sb.api.aiConfigState.serviceSig = SVC;
      sb.api.syncAiChatServiceIsolation(SVC);
      sb.api.hydrateArchivesFromBg(true);
    }
    await sleep(60);
    const acct1 = A1.api.getActiveChatAccountSig();
    const old1 = { id: 'c-old', ts: Date.now() - 5000, role: 'user', content: 'chat-before-clear', accountSig: acct1, serviceSig: SVC };
    const new1 = { id: 'c-new', ts: 0, role: 'user', content: 'chat-after-clear', accountSig: acct1, serviceSig: SVC };
    A1.api.setAiChatMessagesForTest([old1]);
    A1.api.persistAiChatHistory();
    await sleep(60);
    assert.deepStrictEqual(await chatTexts(h1.bg), ['chat-before-clear'], '前置：首条消息应已落盘');

    B1.api.clearAiChatHistory();
    await sleep(60);
    assert.deepStrictEqual(await chatTexts(h1.bg), [], '前置：B 页清空后对话归档应为空');

    const savesBefore1 = h1.saveLog.length;
    new1.ts = Date.now();
    A1.api.setAiChatMessagesForTest([old1, new1]);
    A1.api.persistAiChatHistory();
    await sleep(80);
    assert.deepStrictEqual(await chatTexts(h1.bg), ['chat-after-clear'], '跨标签页清空后，A 页的新消息必须当场落盘，已清空的旧消息不得复活');
    const aSaves1 = tabASaves(h1, savesBefore1, 'chat');
    assert.strictEqual(aSaves1.length, 2, '被拒收后必须且只能补发一次');
    assert.ok(
      Number.isInteger(aSaves1[0].epoch) && Number.isInteger(aSaves1[1].epoch) && aSaves1[1].epoch > aSaves1[0].epoch,
      '补发必须改用后台返回的最新世代号'
    );
  } finally {
    A1.cleanup();
    B1.cleanup();
  }

  // 2) 同标签页：清空前已在途的旧快照在清空后才到达后台，被拒收并补发后也不得让已删消息复活
  const h2 = mkHarness();
  const A2 = loadContentSandbox({ onRuntimeMessage: h2.route('A', 1), fastTimers: true });
  try {
    A2.api.hydrateArchivesFromBg(true);
    await sleep(60);
    const acct2 = A2.api.getActiveChatAccountSig();
    const m1 = { id: 's-1', ts: Date.now() - 5000, role: 'user', content: 'same-tab-1', accountSig: acct2, serviceSig: SVC };
    const m2 = { id: 's-2', ts: Date.now() - 4000, role: 'user', content: 'same-tab-2', accountSig: acct2, serviceSig: SVC };
    A2.api.setAiChatMessagesForTest([m1]);
    A2.api.persistAiChatHistory();
    await sleep(60);
    assert.deepStrictEqual(await chatTexts(h2.bg), ['same-tab-1'], '前置：首条消息应已落盘');

    let releaseSave;
    const gate = new Promise((r) => { releaseSave = r; });
    h2.holdNext(async (deliver) => { await gate; return await deliver(); });
    const savesBefore2 = h2.saveLog.length;
    A2.api.setAiChatMessagesForTest([m1, m2]);
    A2.api.persistAiChatHistory();   // 这条保存在途中被暂扣，尚未到达后台
    await sleep(40);
    A2.api.clearAiChatHistory();     // 用户在本页清空
    await sleep(60);
    releaseSave();                   // 在途保存此刻才到达后台
    await sleep(80);
    assert.deepStrictEqual(await chatTexts(h2.bg), [], '同标签页在途旧快照被拒收并补发后，不得复活已清空的对话');
    assert.strictEqual(tabASaves(h2, savesBefore2, 'chat').length, 2, '在途旧快照被拒收后补发一次');
  } finally {
    A2.cleanup();
  }

  // 3) 日志归档同理：跨标签页清空后，A 页的新日志被拒收时必须当场补发
  const h3 = mkHarness();
  const A3 = loadContentSandbox({ onRuntimeMessage: h3.route('A', 1), fastTimers: true });
  const B3 = loadContentSandbox({ onRuntimeMessage: h3.route('B', 2), fastTimers: true });
  try {
    A3.api.hydrateArchivesFromBg(true);
    B3.api.hydrateArchivesFromBg(true);
    await sleep(60);
    const oldLog = { ts: Date.now() - 5000, level: 'info', text: 'log-before-clear' };
    const newLog = { ts: 0, level: 'info', text: 'log-after-clear' };
    A3.api.writePersistedLogs([oldLog]);
    await sleep(60);
    assert.deepStrictEqual(await logTexts(h3.bg), ['log-before-clear'], '前置：首条日志应已落盘');

    B3.api.clearPersistedLogs();
    await sleep(60);
    assert.deepStrictEqual(await logTexts(h3.bg), [], '前置：B 页清空后日志归档应为空');

    const savesBefore3 = h3.saveLog.length;
    newLog.ts = Date.now();
    A3.api.writePersistedLogs([oldLog, newLog]);
    await sleep(80);
    assert.deepStrictEqual(await logTexts(h3.bg), ['log-after-clear'], '跨标签页清空后，A 页的新日志必须当场落盘，已清空的旧日志不得复活');
    assert.strictEqual(tabASaves(h3, savesBefore3, 'logs').length, 2, '日志被拒收后必须且只能补发一次');
  } finally {
    A3.cleanup();
    B3.cleanup();
  }

  // 4) 混合作用域部分拒收：同批日志同时含未被清空的 anon 日志与按账号清空后被旧 epoch 筛除的当前账号新日志时，仍必须回传 staleIgnored 并触发补发
  const h4 = mkHarness();
  const A4 = loadContentSandbox({ onRuntimeMessage: h4.route('A', 1), fastTimers: true });
  const B4 = loadContentSandbox({ onRuntimeMessage: h4.route('B', 2), fastTimers: true });
  try {
    A4.api.hydrateArchivesFromBg(true);
    B4.api.hydrateArchivesFromBg(true);
    await sleep(60);
    const acct4 = A4.api.getActiveChatAccountSig();
    const oldAcctLog = { t: Date.now() - 5000, ts: '00:00:01', tone: 'info', text: 'acct-log-before-clear', accountSig: acct4 };
    A4.api.writePersistedLogs([oldAcctLog]);
    await sleep(60);
    assert.deepStrictEqual(await logTexts(h4.bg), ['acct-log-before-clear'], '前置：账号日志应已落盘');

    // B 页仅清空当前账号日志（不清空 anon 作用域），使 scopedClearedEpoch[acct4] 推进而 anon 保留
    B4.api.clearPersistedLogs();
    await sleep(60);
    assert.deepStrictEqual(await logTexts(h4.bg), [], '前置：当前账号清空后归档应为空');

    const nowTs = Date.now();
    const anonLog = { t: nowTs - 100, ts: '00:00:02', tone: 'info', text: 'anon-mixed-log', accountSig: 'anon' };
    const newAcctLog = { t: nowTs, ts: '00:00:03', tone: 'info', text: 'acct-log-after-clear', accountSig: acct4 };
    const savesBefore4 = h4.saveLog.length;
    A4.api.pushLogsArchiveToBg([anonLog, oldAcctLog, newAcctLog], true, false);
    await sleep(80);
    assert.deepStrictEqual(
      await logTexts(h4.bg),
      ['acct-log-after-clear', 'anon-mixed-log'],
      '混合批次中 anon 日志入库且当前账号新日志被旧 epoch 部分拒收时，必须触发补发让两者都落盘，且旧账号日志不得复活'
    );
    assert.strictEqual(tabASaves(h4, savesBefore4, 'logs').length, 2, '部分拒收时后台仍必须回传 staleIgnored 触发一次补发');
  } finally {
    A4.cleanup();
    B4.cleanup();
  }
});

// 58. 仅切换人设模式（大肥鱼模式）不得中止其它标签页的在途 AI 请求；请求相关配置变化仍必须使其失效
test('58.persona_toggle_keeps_inflight_ai_request_but_request_relevant_change_still_invalidates', async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const PAGE = 'https://ucontent.unipus.cn/_utalk2_default/pc.html#/course-v1:Test+T1+2025/u1/u1g1/p_1';
  const mkSender = (tabId) => ({ id: 'ext-test-id', tab: { id: tabId, url: PAGE }, url: PAGE, frameId: 0, origin: 'https://ucontent.unipus.cn' });
  // 可控 fetch：由测试决定何时返回；signal 被中止时按 AbortError 拒绝
  const mkBg = () => {
    const st = { calls: 0, aborted: 0, pend: [], stacks: [] };
    const bg = loadBackgroundSandbox({
      grantedOrigins: ['https://api.deepseek.com/*'],
      fetch: (_url, init) => new Promise((resolve, reject) => {
        st.calls++;
        st.pend.push({ resolve, reject });
        if (init && init.signal) {
          init.signal.addEventListener('abort', () => {
            st.aborted++;
            st.stacks.push(new Error('abort-trace').stack);
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }
      })
    });
    return { bg, st };
  };
  const okChat = () => new MockResponse({ choices: [{ finish_reason: 'stop', message: { content: 'pong' } }] });
  // 在 tab 1 发起一条在途自由问答请求，等到它真正发出 fetch 为止。
  // 注意返回的是 { pending } 而不是直接 return pending：异步函数直接返回 Promise 会被调用方的 await 一路等到请求结束
  const startInflight = async (h) => {
    const cfg = await h.bg.exportsObj.saveAiConfig(
      { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-init-key-1111', model: 'deepseek-chat' },
      false
    );
    // 保存成功时后台返回配置对象本身（不带 ok 字段），失败才返回 ok:false
    assert.ok(cfg && cfg.ok !== false && Number.isInteger(cfg.revision), '前置：初始配置应保存成功');
    const pending = h.bg.exportsObj.handleAiChat({
      taskType: 'free_chat',
      configStamp: String(cfg.revision),
      payload: { text: 'ping', history: [] }
    }, mkSender(1));
    for (let i = 0; i < 100 && h.st.calls === 0; i++) await sleep(5);
    assert.strictEqual(h.st.calls, 1, '前置：在途请求应已发出一次 fetch');
    return { pending: pending, cfg: cfg };
  };
  const sendAsTab = (h, msg, tabId) => new Promise((resolve) => h.bg.listeners.onMessage(msg, mkSender(tabId), resolve));
  const extSender = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/ai-settings.html' };
  const sendAsExt = (h, msg) => new Promise((resolve) => h.bg.listeners.onMessage(msg, extSender, resolve));

  // 1) tab 2 切换人设模式：不得中止、不得推进请求相关版本号与 revision；tab 1 后续带原 configStamp 的下一跳请求和设置页旧 expectedRevision 均正常通过
  const h1 = mkBg();
  const s1 = await startInflight(h1);
  const p1 = s1.pending;
  const initRev1 = s1.cfg.revision;
  const cfgVerBefore1 = h1.bg.exportsObj.getAiCfgVersion();
  const reqVerBefore1 = h1.bg.exportsObj.getAiReqCfgVersion();
  const persona = await sendAsTab(h1, { type: 'SET_AI_PERSONA_MODE', personaMode: 'on' }, 2);
  assert.strictEqual(persona.ok, true, '切换人设模式应成功');
  assert.strictEqual(persona.personaMode, 'on', '切换后人设模式应为 on');
  assert.strictEqual(persona.revision, initRev1, '仅切换人设模式不得递增 revision（防止设置页与他页下一跳误报冲突）');
  assert.strictEqual(h1.st.aborted, 0, '仅切换人设模式不得中止在途请求（calls=' + h1.st.calls + '）\n' + h1.st.stacks.join('\n---\n'));
  assert.strictEqual(h1.bg.exportsObj.getAiReqCfgVersion(), reqVerBefore1, '仅切换人设模式不得递增请求相关版本号');
  assert.ok(h1.bg.exportsObj.getAiCfgVersion() > cfgVerBefore1, '配置版本号照常递增，读取完整性保护不变');
  h1.st.pend[0].resolve(okChat());
  const r1 = await p1;
  assert.strictEqual(r1.ok, true, '切换人设模式后，其它标签页的在途请求必须正常完成，不得返回 CONFIG_CHANGED');
  assert.strictEqual(String(r1.rawText || ''), 'pong');
  assert.strictEqual(h1.st.calls, 1, '在途请求不得被重试');

  // 1b) tab 1 尚未刷新 configStamp 时发起下一跳多轮请求，不得被后台误判 CONFIG_CHANGED
  const nextHopPending = h1.bg.exportsObj.handleAiChat({
    taskType: 'free_chat',
    configStamp: String(initRev1),
    payload: { text: 'next-hop', history: [] }
  }, mkSender(1));
  for (let i = 0; i < 100 && h1.st.calls < 2; i++) await sleep(5);
  assert.strictEqual(h1.st.calls, 2, '携带原 configStamp 的下一跳请求不得被拒绝，必须正常发出第 2 次 fetch');
  h1.st.pend[1].resolve(okChat());
  assert.strictEqual((await nextHopPending).ok, true, '下一跳请求应成功完成');

  // 1c) 已打开的 AI 设置页携带切换人设前的 expectedRevision 测连或保存，不得误报 CONFIG_CONFLICT
  const testAfterPersonaP = sendAsExt(h1, {
    type: 'AI_TEST',
    expectedRevision: initRev1,
    config: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }
  });
  for (let i = 0; i < 100 && h1.st.calls < 3; i++) await sleep(5);
  h1.st.pend[2].resolve(okChat());
  const testAfterPersona = await testAfterPersonaP;
  assert.strictEqual(testAfterPersona.ok, true, '切换人设后设置页复用密钥测连不得误报 CONFIG_CONFLICT');
  const saveAfterPersona = await sendAsExt(h1, {
    type: 'SET_AI_CONFIG',
    expectedRevision: initRev1,
    config: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', temperature: 0.6 }
  });
  assert.strictEqual(saveAfterPersona.ok, true, '切换人设后设置页携带原 expectedRevision 保存不得误报 CONFIG_CONFLICT');
  assert.strictEqual(saveAfterPersona.revision, initRev1 + 1, '修改 temperature 后 revision 应正常递增');

  // 2) 原样保存同一份配置：同样不得打断在途请求
  const h2 = mkBg();
  const p2 = (await startInflight(h2)).pending;
  const same = await h2.bg.exportsObj.saveAiConfig(
    { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-init-key-1111', model: 'deepseek-chat' },
    false
  );
  assert.ok(same && same.ok !== false, '原样保存应成功');
  assert.strictEqual(h2.st.aborted, 0, '原样保存不得中止在途请求');
  h2.st.pend[0].resolve(okChat());
  assert.strictEqual((await p2).ok, true, '原样保存后，在途请求必须正常完成');

  // 3) 更换模型属于请求相关变更：在途请求必须失效并返回 CONFIG_CHANGED
  const h3 = mkBg();
  const p3 = (await startInflight(h3)).pending;
  const swapped = await h3.bg.exportsObj.saveAiConfig(
    { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-init-key-1111', model: 'deepseek-reasoner' },
    false
  );
  assert.ok(swapped && swapped.ok !== false, '更换模型应保存成功');
  const r3 = await p3;
  assert.strictEqual(r3.ok, false, '更换模型后不得把按旧模型发出的在途请求当成功返回');
  assert.strictEqual(r3.code, 'CONFIG_CHANGED', '更换模型必须在途请求准确返回 CONFIG_CHANGED');

  // 4) 清空配置同理：在途请求必须失效
  const h4 = mkBg();
  const p4 = (await startInflight(h4)).pending;
  const cleared = await h4.bg.exportsObj.saveAiConfig({}, true);
  assert.ok(cleared && cleared.ok !== false, '清空配置应成功');
  const r4 = await p4;
  assert.strictEqual(r4.ok, false, '清空配置后不得把在途请求当成功返回');
  assert.strictEqual(r4.code, 'CONFIG_CHANGED', '清空配置必须在途请求准确返回 CONFIG_CHANGED');

  // 5) 页面脚本侧：在途 AI 请求期间仅修订号/人设变化（含 anon 匿名态） → 结果照常交付；模型、同源更换 API Key 或账号变化 → 仍判 CONFIG_CHANGED
  const mkContentCase = async (mutate, preSetup) => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const sb = loadContentSandbox({
      onRuntimeMessage: async (msg) => {
        if (msg.type === 'AI_CHAT') {
          await gate;
          return { ok: true, rawText: 'pong' };
        }
        return { ok: true };
      }
    });
    try {
      Object.assign(sb.api.aiConfigState, {
        configured: true,
        model: 'gpt-4o-mini',
        temperature: 0.4,
        customPromptHash: '',
        keyMask: 'sk-****1111',
        keySig: 'k:1111111111111111',
        serviceSig: 'svc:' + 'a'.repeat(64),
        configStamp: '1'
      });
      if (typeof preSetup === 'function') preSetup(sb);
      const pending = sb.api.sendAiChatWithAbort(
        { type: 'AI_CHAT', reqId: 'r-58', taskType: 'free_chat', payload: { text: 'ping' } },
        3000
      );
      await sleep(10);
      mutate(sb);
      release();
      return await pending;
    } finally {
      sb.cleanup();
    }
  };
  const onlyRevisionOrPersona = await mkContentCase((sb) => {
    sb.api.aiConfigState.configStamp = '2';
    sb.api.aiConfigState.personaMode = 'on';
  });
  assert.strictEqual(onlyRevisionOrPersona.ok, true, '仅修订号或人设变化不得把在途结果改判为 CONFIG_CHANGED');
  const anonPersonaSwitch = await mkContentCase(
    (sb) => {
      sb.api.aiConfigState.configStamp = '2';
      sb.api.aiConfigState.personaMode = 'on';
    },
    (sb) => {
      sb.localStore.removeItem('jwtToken');
    }
  );
  assert.strictEqual(anonPersonaSwitch.ok, true, '匿名态下仅切换人设模式同样不得误杀在途回包');
  const sameOriginKeyChanged = await mkContentCase((sb) => {
    sb.api.aiConfigState.keySig = 'k:2222222222222222';
    sb.api.aiConfigState.keyMask = 'sk-****2222';
    sb.api.aiConfigState.configStamp = '2';
  });
  assert.strictEqual(sameOriginKeyChanged.ok, false);
  assert.strictEqual(sameOriginKeyChanged.code, 'CONFIG_CHANGED', '同源仅更换 API Key 必须触发 CONFIG_CHANGED');
  const modelChanged = await mkContentCase((sb) => {
    sb.api.aiConfigState.model = 'gpt-4o';
    sb.api.aiConfigState.configStamp = '3';
  });
  assert.strictEqual(modelChanged.ok, false);
  assert.strictEqual(modelChanged.code, 'CONFIG_CHANGED', '模型变化仍必须判为配置变化');
  const accountChanged = await mkContentCase((sb) => {
    sb.localStore.setItem('jwtToken', 'another-account-token');
  });
  assert.strictEqual(accountChanged.ok, false);
  assert.strictEqual(accountChanged.code, 'CONFIG_CHANGED', '账号变化仍必须判为配置变化');
});

// 59. 低分重做全模式显隐与关闭门禁、多页重做闭环、选词隐节点探测隔离与设置页同步及 debuggerSeq 上限
test('59.lowscore_redo_ui_visibility_off_guard_multipage_redo_bc_probe_and_settings_sync', async () => {
  // 1) 参数页低分重做全模式显隐 + 关闭门禁联动禁用
  const sbUi = loadContentSandbox({ fastTimers: true });
  try {
    const { localStore, api } = sbUi;
    await api.boot();
    api.setWorkMode('basic');
    api.uiMode.value = 'clio';
    api.uiMode.dispatchEvent({ type: 'change' });
    assert.strictEqual(api.uiRowRetryMin.style.display, 'flex', '抓原音模式下低分重做设置行必须可见');

    api.uiMode.value = 'record';
    api.uiMode.dispatchEvent({ type: 'change' });
    assert.strictEqual(api.uiRowRetryMin.style.display, 'none', '直接写分基础模式下低分重做设置行应隐藏');

    api.setWorkMode('ai');
    assert.strictEqual(api.uiRowRetryMin.style.display, 'flex', '切换至 AI 模式后即便原基础模式为 direct record，低分重做行仍必须可见');

    api.uiRetryMin.value = '0';
    api.uiRetryMin.dispatchEvent({ type: 'change' });
    assert.strictEqual(localStore.getItem('unipusHelperRetryMin'), '0');
    assert.strictEqual(api.uiRetryMaxCount.disabled, true, '低分重做设为关闭时，次数上限下拉框必须同步禁用');

    api.uiRetryMin.value = '85';
    api.uiRetryMin.dispatchEvent({ type: 'change' });
    assert.strictEqual(api.uiRetryMaxCount.disabled, false, '恢复低分阈值后，次数上限下拉框必须解除禁用');
  } finally {
    sbUi.cleanup();
  }

  // 2) 低分重做设为“关闭 (0)”时，即使开启连做也不得触发交卷重做或拦截连做
  let offRedoClicks = 0;
  let offSubmits = 0;
  const sbOff = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u6/u6g11/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'deepseek-chat',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'c'.repeat(64), configStamp: 'v1'
        };
      }
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: [] };
      if (msg.type === 'AI_CHAT') {
        return {
          ok: true, model: 'deepseek-chat', latencyMs: 60,
          structured: { answers: [{ index: 1, letter: 'A', word: 'alpha' }] },
          rawText: '{"answers":[{"index":1,"letter":"A","word":"alpha"}]}'
        };
      }
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbOff.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, localStore, api } = sbOff;
    localStore.setItem('unipusHelperRetryMin', '0');
    const wrap = h('div', { class: 'pclayout--main', rect: { left: 20, top: 40, width: 760, height: 480 } });
    doc.body.appendChild(wrap);
    const mountAnsOff = () => {
      wrap.innerHTML = '';
      const inp = h('input', { type: 'text', class: 'bc-input', rect: { left: 60, top: 120, width: 100, height: 28 } });
      const subBtn = h('button', { type: 'button', text: '提交', rect: { left: 260, top: 340, width: 88, height: 34 } });
      subBtn.addEventListener('click', () => {
        offSubmits++;
        wrap.innerHTML = '';
        const ag = h('button', { type: 'button', text: '再做一次', rect: { left: 320, top: 360, width: 92, height: 34 } });
        ag.addEventListener('click', () => { offRedoClicks++; mountAnsOff(); });
        wrap.appendChild(h('div', { class: 'score-panel', text: '本次得分 0 D' }));
        wrap.appendChild(ag);
      });
      wrap.appendChild(h('div', { class: 'bc-options' }, [h('span', { text: 'A. alpha' }), h('span', { text: 'B. beta' })]));
      wrap.appendChild(h('div', { class: 'bc-passage' }, ['(1) ', inp, ' end.']));
      wrap.appendChild(subBtn);
    };
    mountAnsOff();
    await api.boot();
    api.setWorkMode('ai');
    api.setAiActionMode('auto');
    api.setAutoNext(true);
    const offOk = await api.runAiFlowFromMainBtn('banked_cloze', true);
    assert.strictEqual(offOk, true, '关闭低分重做时 0 分交卷应直接按正常提交返回');
    assert.strictEqual(offSubmits, 1);
    assert.strictEqual(offRedoClicks, 0, '设为关闭时即使开启连做也绝不能自动触发重做');
  } finally {
    sbOff.cleanup();
  }

  // 3) 多页选词练习 (1/2 -> 2/2) 末页低分重做闭环：整节清缓存 + 回 1/2 重填并自动翻到 2/2 重交拿 95 分
  let mpAiCalls = 0;
  let mpRedos = 0;
  let mpSubmits = 0;
  const sbMpRedo = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u6/u6g20/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, hostGranted: true, model: 'deepseek-chat',
          originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
          serviceSig: 'svc:' + 'd'.repeat(64), configStamp: 'v1'
        };
      }
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: [] };
      if (msg.type === 'AI_CHAT') {
        mpAiCalls++;
        const passage = String((msg.payload && msg.payload.passage) || '');
        const isPage2 = passage.includes('PageTwo');
        const word = mpSubmits === 0
          ? (isPage2 ? 'alpha' : 'alpha')
          : (isPage2 ? 'beta' : 'alpha');
        const letCode = word === 'beta' ? 'B' : 'A';
        return {
          ok: true, model: 'deepseek-chat', latencyMs: 50,
          structured: { answers: [{ index: 1, letter: letCode, word }] },
          rawText: JSON.stringify({ answers: [{ index: 1, letter: letCode, word }] })
        };
      }
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbMpRedo.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, localStore, api } = sbMpRedo;
    localStore.setItem('unipusHelperRetryMin', '85');
    localStore.setItem('unipusHelperRetryMaxCount', '2');

    let curP = 1;
    let inRev = false;
    let page1Val = '';
    let page2Val = '';
    const stepBox = h('div', { class: 'stepInfo-1od1t', rect: { left: 700, top: 40, width: 40, height: 20 } });
    const wrap = h('div', { class: 'pclayout--main', rect: { left: 20, top: 60, width: 780, height: 480 } });
    const prevBtn = h('button', { type: 'button', class: 'ant-btn prev', rect: { left: 680, top: 580, width: 32, height: 28 } });
    const nextBtn = h('button', { type: 'button', class: 'ant-btn next', rect: { left: 720, top: 580, width: 52, height: 28 } });
    const navWrap = h('div', { class: 'up-down' }, [prevBtn, nextBtn]);
    doc.body.appendChild(stepBox);
    doc.body.appendChild(wrap);
    doc.body.appendChild(navWrap);

    const mountMp = (pNum, rev) => {
      curP = pNum;
      inRev = rev;
      stepBox.textContent = curP + '/2';
      win.location.hash = '#/course-v1:Test+T1+2025/u6/u6g20/p_' + curP + (rev ? '?sequence=review' : '');
      wrap.innerHTML = '';
      if (rev) {
        const sc = mpSubmits === 1 ? 40 : 95;
        const agBtn = h('button', { type: 'button', text: '再做一次', rect: { left: 320, top: 360, width: 96, height: 34 } });
        agBtn.addEventListener('click', () => {
          mpRedos++;
          page1Val = '';
          page2Val = '';
          mountMp(1, false);
        });
        wrap.appendChild(h('div', { class: 'score-panel', text: '本次得分 ' + sc + (sc < 85 ? ' D' : ' A') }));
        wrap.appendChild(agBtn);
        return;
      }
      const inp = h('input', { type: 'text', class: 'bc-input', rect: { left: 60, top: 130, width: 120, height: 28 } });
      inp.value = curP === 1 ? page1Val : page2Val;
      inp.addEventListener('input', () => {
        if (curP === 1) page1Val = inp.value;
        else page2Val = inp.value;
      });
      wrap.appendChild(h('div', { class: 'bc-options' }, [h('span', { text: 'A. alpha' }), h('span', { text: 'B. beta' })]));
      wrap.appendChild(h('div', { class: 'bc-passage' }, [(curP === 1 ? 'PageOne (1) ' : 'PageTwo (1) '), inp, ' end.']));
      if (curP === 2) {
        const sBtn = h('button', { type: 'button', text: '提交', rect: { left: 260, top: 350, width: 88, height: 34 } });
        sBtn.addEventListener('click', () => {
          mpSubmits++;
          mountMp(2, true);
        });
        wrap.appendChild(sBtn);
      }
    };
    prevBtn.addEventListener('click', () => { if (!inRev && curP > 1) mountMp(curP - 1, false); });
    nextBtn.addEventListener('click', () => { if (!inRev && curP < 2) mountMp(curP + 1, false); });

    mountMp(1, false);
    await api.boot();
    api.setWorkMode('ai');
    api.setAiActionMode('smart');
    api.setAutoNext(false);

    // 预塞入第 1 页和第 2 页坏缓存，确认低分重做会整节清空两页缓存并重新生成拿 95 分
    const badRes = { model: 'm', structured: { answers: [{ index: 1, letter: 'A', word: 'alpha' }] }, rawText: '{}' };
    mountMp(1, false);
    const p1Hash = api.buildAiContentHash('banked_cloze', api.extractPageForAi('banked_cloze'));
    api.setCachedAiEntry('course-v1:Test+T1+2025|u6g20|banked_cloze|1/2', { res: badRes, pageKind: 'banked_cloze', pageInfo: '1/2', contentHash: p1Hash });
    mountMp(2, false);
    const p2Hash = api.buildAiContentHash('banked_cloze', api.extractPageForAi('banked_cloze'));
    api.setCachedAiEntry('course-v1:Test+T1+2025|u6g20|banked_cloze|2/2', { res: badRes, pageKind: 'banked_cloze', pageInfo: '2/2', contentHash: p2Hash });

    // 从第 2 页交卷得 40 分 -> 自动整节清缓存、点再做一次回 1/2、重做第 1 页 -> 自动翻到 2/2 重做并交卷得 95 分
    const mpOk = await api.runAiFlowFromMainBtn('banked_cloze', true);
    assert.strictEqual(mpOk, true, '多页练习末页低分重做后应回到 1/2 并自动翻完 2/2 重交拿 95 分');
    assert.strictEqual(mpRedos, 1, '应点击再做一次 1 次');
    assert.strictEqual(mpSubmits, 2, '初交 40 分 + 重交 95 分 = 共提交 2 次');
    assert.strictEqual(mpAiCalls, 3, '第 1 轮第 1 页(1次, 因第2页直接命中坏缓存并交出40分) + 第 2 轮清空整节缓存重做第1/2页(2次) = 3 次 AI 调用');
    assert.strictEqual(page1Val, 'alpha');
    assert.strictEqual(page2Val, 'beta');
  } finally {
    sbMpRedo.cleanup();
  }

  // 4) detectBankedClozeCaptionMode 隐藏旧页隔离 + 16 选词（A–P）纯文本兜底填入 P
  const sbCap = loadContentSandbox({
    fastTimers: true,
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'EVAL') {
        return { ok: true, value: String(vm.runInContext(msg.expr, sbCap.ctx)) };
      }
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, api } = sbCap;
    await api.boot();
    // 禁用内联 <script> 执行以强制走到 runMainWorld -> EVAL 路径，并在前置隐藏旧页挂载无 React 实例的普通 bc-input
    doc._origCreateElement = doc.createElement.bind(doc);
    doc.createElement = (tag) => {
      const el = doc._origCreateElement(tag);
      if (String(tag).toLowerCase() === 'script') {
        Object.defineProperty(el, 'textContent', { set() {}, get() { return ''; } });
      }
      return el;
    };
    const hiddenOldInp = h('input', { type: 'text', class: 'bc-input' });
    doc.body.appendChild(h('div', { style: { display: 'none' } }, [hiddenOldInp]));

    const visibleInp = h('input', { type: 'text', class: 'bc-input', rect: { left: 80, top: 150, width: 80, height: 26 } });
    visibleInp['__reactInternalInstance$cap'] = {
      _currentElement: { _owner: { _instance: { state: { opsArr: ['A', 'P'] } } } }
    };
    const bank16 = [];
    for (let i = 0; i < 16; i++) {
      const ch = String.fromCharCode(65 + i);
      bank16.push(h('span', { text: ch + '. word' + ch.toLowerCase() }));
    }
    doc.body.appendChild(h('div', { class: 'pclayout--main', rect: { left: 10, top: 40, width: 700, height: 400 } }, [
      h('div', { class: 'bc-options' }, bank16),
      h('div', { class: 'bc-passage' }, ['(1) ', visibleInp, ' here.'])
    ]));
    // 验证即使只走 rawText 兜底且答案为第 16 项 P（超出旧版 A–O 限制），仍必须正确填入 'P'
    const appliedP = await api.applyBankedCloze({
      structured: null,
      rawText: '(1) -> P'
    });
    assert.strictEqual(appliedP, 1);
    assert.strictEqual(visibleInp.value, 'P', '必须精确探测当前可见输入框而非前置隐藏节点，并兼容 A–Z 第 16 项 P');
  } finally {
    sbCap.cleanup();
  }

  // 5) 多开 AI 设置页监听 AI_CONFIG_CHANGED：未编辑自动同步；已编辑提示重载不覆盖；以及 debuggerSeqByTab 128 上限
  let bgRev = 1;
  let bgModel = 'deepseek-chat';
  const sbSet = loadAiSettingsSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_THEME_PREF') return { ok: true, theme: 'light' };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true, configured: true, revision: bgRev,
          baseUrl: 'https://api.deepseek.com/v1', exactOrigin: 'https://api.deepseek.com',
          model: bgModel, hasKey: true, keyMask: 'sk-****1111'
        };
      }
      return { ok: true };
    }
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.strictEqual(sbSet.elements.inputModel.value, 'deepseek-chat');

  // 未编辑状态下收到广播：自动同步新版本和模型
  bgRev = 2;
  bgModel = 'deepseek-reasoner';
  sbSet.emitRuntimeMessage({ type: 'AI_CONFIG_CHANGED' });
  await new Promise((r) => setTimeout(r, 25));
  assert.strictEqual(sbSet.elements.inputModel.value, 'deepseek-reasoner', '未编辑态收到 AI_CONFIG_CHANGED 必须无感自动同步最新模型');

  // 已编辑状态下收到广播：不覆盖用户刚输入的内容，显示提醒与「重新加载」按钮
  sbSet.elements.inputModel.value = 'my-custom-draft';
  sbSet.elements.inputModel.dispatchEvent({ type: 'input' });
  bgRev = 3;
  bgModel = 'gpt-4o';
  sbSet.emitRuntimeMessage({ type: 'AI_CONFIG_CHANGED' });
  await new Promise((r) => setTimeout(r, 25));
  assert.strictEqual(sbSet.elements.inputModel.value, 'my-custom-draft', '已编辑态不得覆盖用户输入');
  assert.strictEqual(sbSet.elements.btnReloadConfig.hidden, false, '已编辑态收到配置更新广播必须显示重新加载按钮');
  assert.ok(String(sbSet.elements.statusBox.textContent || '').includes('其他页面刚更新'), '应温和提醒其他页面已更新配置');

  // debuggerSeqByTab 超过 128 个 tab 时 LRU 自动淘汰
  const bgSeq = loadBackgroundSandbox();
  for (let tid = 1; tid <= 200; tid++) {
    bgSeq.exportsObj.bumpDebuggerSeq(tid);
  }
  assert.strictEqual(bgSeq.exportsObj.debuggerSeqByTab.size, 128, 'debuggerSeqByTab 必须严格封顶 128 个标签桶');
});



// 60. 命名路由分页（u6g234 oral_presentation / shortanswer）、SubmitV3 FLOW_LOAD 漏收自愈与自由口语首行右侧按钮布局
test('60.part2_named_sequence_speaking_submitv3_flow_heal_and_btn_row', async () => {
  // 1) SubmitV3 漏收 FLOW_LOAD（state.state === null）：
  // 1a) /progress/v2/ 成功返回时自动恢复 state 并提交通过（无「糟糕，网络不太好>_<」弹窗）
  const progressUrls = [];
  let submitOkPosted = false;
  const sbHealOk = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u6/u6g234/oral_presentation',
    fetch: async (url) => {
      const u = String(url || '');
      if (u.includes('/progress/v2/')) {
        progressUrls.push(u);
        return new MockResponse({
          code: 0,
          success: true,
          data: { state: { state: 1, pass: 0 } },
          msg: ''
        }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_SUBMIT_RECEIPT') {
        return submitOkPosted
          ? { ok: true, receipts: [mockFinalSubmitReceipt(msg.t, { path: '/u6g234/submit' })] }
          : { ok: true, receipts: [] };
      }
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbHealOk.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sbHealOk;
    let sawAlertModal = false;
    const submitV3Ok = {
      props: { courseId: 'course-v1:Test+T1+2025', groupId: 'u6g234' },
      state: { state: null },
      loadCalls: 0,
      updateCalls: 0,
      loadFirstPassInfo() { this.loadCalls++; },
      updateFlowState(isErr, flowData) {
        this.updateCalls++;
        if (!isErr && flowData && flowData.state) {
          this.state.state = flowData.state;
        }
      }
    };
    const subWrap = h('div', { class: 'submitContainer--wrap' });
    const subBtn = h('button', { type: 'button', text: '提交', rect: { left: 260, top: 340, width: 88, height: 34 } });
    subBtn['__reactFiber$60'] = {
      stateNode: null,
      return: { stateNode: submitV3Ok, return: null }
    };
    subBtn.addEventListener('click', () => {
      if (!submitV3Ok.state.state) {
        sawAlertModal = true;
        const okB = h('button', { type: 'button', text: 'OK', rect: { left: 420, top: 320, width: 64, height: 32 } });
        const modal = h('div', { class: 'ant-modal-confirm ant-modal-confirm-warning' }, [
          h('div', { text: '糟糕，网络不太好>_<' }),
          okB
        ]);
        okB.addEventListener('click', () => modal.remove());
        doc.body.appendChild(modal);
        return;
      }
      submitOkPosted = true;
      subWrap.remove();
      doc.body.appendChild(h('button', { type: 'button', text: '再做一次', rect: { left: 320, top: 340, width: 92, height: 34 } }));
    });
    subWrap.appendChild(subBtn);
    doc.body.appendChild(h('div', { class: 'individual-presentation oral_presentation' }, [
      h('div', { class: 'individual-presentation--_text', text: 'Talk about your study plan.' })
    ]));
    doc.body.appendChild(subWrap);

    await api.boot();
    const okSubmitted = await api.submitAiPage(subBtn, 'speaking_open');
    assert.strictEqual(okSubmitted, true, 'FLOW_LOAD 漏收时应通过 /progress/v2/ 恢复 state 后一次提交成功');
    assert.strictEqual(sawAlertModal, false, '提交前完成自愈后不得触发「糟糕，网络不太好>_<」弹窗');
    assert.strictEqual(submitV3Ok.loadCalls >= 1, true, '应先尝试调用 SubmitV3.loadFirstPassInfo()');
    assert.strictEqual(submitV3Ok.updateCalls, 1, 'saga 未就绪时应调用 SubmitV3.updateFlowState() 注入状态');
    assert.ok(submitV3Ok.state.state && submitV3Ok.state.state.state === 1, 'SubmitV3.state.state 必须恢复为真实返回对象');
    assert.strictEqual(progressUrls.length, 1);
    assert.strictEqual(
      progressUrls[0],
      '/api/mobile/user_module/course-v1:Test+T1+2025/u6g234/progress/v2/',
      'progress/v2 请求必须保留 courseId 字面量 : 与 +'
    );

    // 健康页面（state.state 已存在）零延迟放行，不再请求 progress/v2
    const healthyProbe = await api.ensureUnipusSubmitStateReady(subBtn, false);
    assert.deepStrictEqual(plain(healthyProbe), { ok: true, ready: true, needed: false });
    assert.strictEqual(progressUrls.length, 1);

    // 1a-2) 方案 A（报错严格零重提）：点击瞬间弹出「糟糕，网络不太好>_<」时只关窗并停在待核对，绝不二次点击提交
    submitOkPosted = false;
    let firstClickSimulatedRace = true;
    let retryClickCount = 0;
    const retryV3 = {
      props: { courseId: 'course-v1:Test+T1+2025', groupId: 'u6g234' },
      state: { state: { state: 1 } },
      loadFirstPassInfo() {},
      updateFlowState(isErr, flowData) {
        if (!isErr && flowData && flowData.state) this.state.state = flowData.state;
      }
    };
    const retryBtn = h('button', { type: 'button', text: '提交', rect: { left: 260, top: 340, width: 88, height: 34 } });
    retryBtn['__reactFiber$60'] = { stateNode: null, return: { stateNode: retryV3, return: null } };
    let raceModalClosed = 0;
    retryBtn.addEventListener('click', () => {
      retryClickCount++;
      if (firstClickSimulatedRace) {
        firstClickSimulatedRace = false;
        retryV3.state.state = null;
        const okB = h('button', { type: 'button', text: '知道了', rect: { left: 420, top: 320, width: 64, height: 32 } });
        const modal = h('div', { class: 'ant-modal-confirm ant-modal-confirm-warning' }, [
          h('div', { text: '糟糕，网络不太好>_<' }),
          okB
        ]);
        okB.addEventListener('click', () => {
          raceModalClosed++;
          modal.remove();
        });
        doc.body.appendChild(modal);
        return;
      }
      if (retryV3.state.state) {
        submitOkPosted = true;
        retryBtn.remove();
      }
    });
    doc.body.appendChild(retryBtn);
    const retryOk = await api.submitAiPage(retryBtn, 'speaking_open');
    assert.strictEqual(retryOk, false, '方案 A：点击后若弹出糟糕网络提示，必须关窗停在待核对并返回 false');
    assert.strictEqual(raceModalClosed, 1, '应自动关闭弹出的警告框');
    assert.strictEqual(retryClickCount, 1, '方案 A：弹窗报错后严禁自动补点第二次提交，最终点击次数必须严格为 1');
    assert.strictEqual(progressUrls.length, 1, '方案 A：报错停待核对后不应再次强拉 /progress/v2/ 触发重提');
    assert.ok(api.getStepText().includes('提交结果待核对，请先查看平台记录') && api.getStepText().includes('糟糕，网络不太好'), '步骤栏必须明确显示待核对与弹窗报错：' + api.getStepText());
  } finally {
    sbHealOk.cleanup();
  }

  // 1b) /progress/v2/ 返回 HTTP 500 或 HTTP 200 业务失败（{ code: -1, success: false, data: {} }）时：严禁伪造 state.state
  let failProgressStatus = 500;
  let failProgressBody = { code: -1, msg: 'server error' };
  const sbHealFail = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u6/u6g234/oral_presentation',
    fetch: async (url) => {
      if (String(url || '').includes('/progress/v2/')) {
        return new MockResponse(failProgressBody, { status: failProgressStatus });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: [] };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbHealFail.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, api } = sbHealFail;
    const submitV3Fail = {
      props: { courseId: 'course-v1:Test+T1+2025', groupId: 'u6g234' },
      state: { state: null },
      loadFirstPassInfo() {},
      updateFlowState(isErr, flowData) {
        if (!isErr && flowData && flowData.state) this.state.state = flowData.state;
      }
    };
    const subBtnFail = h('button', { type: 'button', class: 'ant-btn-primary', text: '提交', rect: { left: 260, top: 340, width: 88, height: 34 } });
    // 同时验证 React 15 __reactInternalInstance._currentElement._owner._instance 链路
    subBtnFail['__reactInternalInstance$60'] = {
      _currentElement: { _owner: { _instance: submitV3Fail, _currentElement: { _owner: null } } }
    };
    let failBtnClicks = 0;
    let simulateRaceDrop = false;
    let modalClosedCount = 0;
    subBtnFail.addEventListener('click', () => {
      failBtnClicks++;
      if (simulateRaceDrop) submitV3Fail.state.state = null;
      if (!submitV3Fail.state.state) {
        const okBtn = h('button', { type: 'button', text: 'OK', rect: { left: 420, top: 320, width: 64, height: 32 } });
        const errBox = h('div', { class: 'ant-modal-confirm ant-modal-confirm-warning' }, [
          h('div', { text: '糟糕，网络不太好>_<' }),
          okBtn
        ]);
        okBtn.addEventListener('click', () => {
          modalClosedCount++;
          errBox.remove();
        });
        doc.body.appendChild(errBox);
      }
    });
    doc.body.appendChild(h('div', { class: 'individual-presentation' }, [
      h('div', { class: 'individual-presentation--_text', text: 'Talk about your hobbies.' })
    ]));
    doc.body.appendChild(subBtnFail);
    await api.boot();

    const failProbe = await api.ensureUnipusSubmitStateReady(subBtnFail, false);
    assert.deepStrictEqual(plain(failProbe), { ok: false, ready: false, needed: true, reason: 'http-500' }, 'HTTP 500 失败必须如实返回 ready: false 与 reason: http-500');
    assert.strictEqual(submitV3Fail.state.state, null, 'HTTP 500 失败时严禁伪造 SubmitV3.state.state');

    // 提交前门禁：state.state === null 且 /progress/v2/ 失败时，submitAiPage 与 submitAndEnterDetail 均不得点击提交按钮
    const aiFailOk = await api.submitAiPage(subBtnFail, 'speaking_open');
    assert.strictEqual(aiFailOk, false, '预检返回 ready: false 时 submitAiPage 必须返回 false');
    assert.strictEqual(failBtnClicks, 0, '预检未就绪时 submitAiPage 严禁盲点提交按钮');
    assert.strictEqual(submitV3Fail.state.state, null, '预检失败后仍不得伪造 SubmitV3.state.state');
    const aiFailStep = api.getStepText();
    assert.ok(aiFailStep.includes('待核对') && aiFailStep.includes('提交组件状态未就绪') && aiFailStep.includes('http-500'), 'submitAiPage 步骤提示应保留待核对与失败原因：' + aiFailStep);

    const prevHash = win.location.hash;
    const basicFailOk = await api.submitAndEnterDetail(subBtnFail);
    assert.strictEqual(basicFailOk, false, '预检返回 ready: false 时基础模式 submitAndEnterDetail 必须返回 false');
    assert.strictEqual(failBtnClicks, 0, '预检未就绪时基础模式 submitAndEnterDetail 严禁盲点提交按钮');
    assert.strictEqual(win.location.hash, prevHash, '预检拦停后严禁切去 ?sequence=review');
    const basicFailStep = api.getStepText();
    assert.ok(basicFailStep.includes('待核对') && basicFailStep.includes('提交组件状态未就绪') && basicFailStep.includes('http-500'), 'submitAndEnterDetail 步骤提示应保留待核对与失败原因：' + basicFailStep);

    // 运行期竞态保护：初始 state 正常通过预检，点击瞬间被置空并弹出「糟糕，网络不太好>_<」且重拉 /progress/v2/ 仍 500
    simulateRaceDrop = true;
    submitV3Fail.state.state = { state: 1 };
    const aiRaceFailOk = await api.submitAiPage(subBtnFail, 'speaking_open');
    assert.strictEqual(aiRaceFailOk, false, '运行期竞态弹出报错弹窗且治愈失败时 submitAiPage 必须返回 false');
    assert.ok(failBtnClicks >= 1, '通过预检后的运行期竞态才应真正触发提交点击');
    assert.strictEqual(modalClosedCount, 1, '运行期竞态必须自动关闭「糟糕，网络不太好>_<」错误弹窗');
    assert.ok(api.getStepText().includes('待核对') && api.getStepText().includes('糟糕，网络不太好'), '运行期报错应保留待核对并带出弹窗报错：' + api.getStepText());

    submitV3Fail.state.state = { state: 1 };
    const basicRaceFailOk = await api.submitAndEnterDetail(subBtnFail);
    assert.strictEqual(basicRaceFailOk, false, '基础模式运行期竞态捕获提交报错弹窗后必须返回 false');
    assert.strictEqual(modalClosedCount, 2, '基础模式运行期竞态同样必须自动关闭报错弹窗');
    assert.strictEqual(win.location.hash, prevHash, '捕获提交报错弹窗后严禁切去 ?sequence=review 假装进入复习态');
    assert.ok(api.getStepText().includes('待核对') && api.getStepText().includes('糟糕，网络不太好'), 'submitAndEnterDetail 运行期报错提示应带出报错：' + api.getStepText());
    simulateRaceDrop = false;

    // HTTP 200 但业务体明确失败（{ code: -1, success: false, data: {}, msg: 'expired' }）：严禁把空 data {} 当成功
    submitV3Fail.state.state = null;
    failProgressStatus = 200;
    failProgressBody = { code: -1, success: false, data: {}, msg: 'expired' };
    const bizFailProbe = await api.ensureUnipusSubmitStateReady(subBtnFail, false);
    assert.deepStrictEqual(plain(bizFailProbe), { ok: false, ready: false, needed: true, reason: 'biz-fail(code=-1)' }, 'HTTP 200 业务失败必须如实返回 ready: false 与 biz-fail');
    assert.strictEqual(submitV3Fail.state.state, null, 'HTTP 200 业务失败时绝不能修改 SubmitV3.state.state');
  } finally {
    sbHealFail.cleanup();
  }

  // 1c) u6g234/oral_presentation 双 React 15 实例 + Ant Design v2/v3 .ant-confirm-warning 弹窗漏检与自愈回归：
  const dualProgressUrls = [];
  let dualSubmitOkPosted = false;
  const sbDual = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u6/u6g234/oral_presentation',
    fetch: async (url) => {
      const u = String(url || '');
      if (u.includes('/progress/v2/')) {
        dualProgressUrls.push(u);
        return new MockResponse({
          code: 0,
          success: true,
          data: {
            state: { state: 1, pass: 0 },
            strategy: { mode: 'highest', maxTries: 3 },
            flowStrategy: { allowRetry: true },
            first_pass: null,
            last_pass: null
          },
          msg: 'ok'
        }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_SUBMIT_RECEIPT') {
        return dualSubmitOkPosted
          ? { ok: true, receipts: [mockFinalSubmitReceipt(msg.t, { path: '/u6g234/submit' })] }
          : { ok: true, receipts: [] };
      }
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbDual.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sbDual;
    const reduxStateDual = { userstate: {} };
    const reduxDispatchesDual = [];
    const reduxStoreDual = {
      getState: () => reduxStateDual,
      dispatch: (act) => {
        reduxDispatchesDual.push(act);
        if (act && act.type === 'USERSTATE_INIT_VERSION') {
          const g = String(act.groupId || '');
          reduxStateDual.userstate[g] = Object.assign({}, reduxStateDual.userstate[g] || {}, { version: act.version });
        }
        return act;
      }
    };
    const submitV3Dual = {
      props: { courseId: 'course-v1:Test+T1+2025', groupId: 'u6g234', store: reduxStoreDual },
      state: { state: null },
      loadCalls: 0,
      updateCalls: 0,
      loadFirstPassInfo() { this.loadCalls++; },
      updateFlowState(isErr, flowData) {
        this.updateCalls++;
        // 严格复刻线上回调：若缺失 flowData.first_pass 直接抛 TypeError
        void flowData.first_pass.score_pct;
        if (!isErr && flowData && flowData.state) {
          this.state.state = flowData.state;
          this.state.strategy = flowData.strategy;
          this.state.flowStrategy = flowData.flowStrategy;
          this.state.first_pass = flowData.first_pass;
          this.state.last_pass = flowData.last_pass;
        }
      }
    };

    const spanDual = h('span', { text: '提 交', rect: { left: 264, top: 344, width: 80, height: 26 } });
    const btnDual = h('button', {
      type: 'button',
      class: 'ant-btn dragon-btn-huge ant-btn-primary',
      rect: { left: 260, top: 340, width: 88, height: 34 }
    }, [spanDual]);
    const innerDivDual = h('div', { rect: { left: 250, top: 335, width: 108, height: 44 } }, [btnDual]);
    const containerDual = h('div', {
      class: 'pclayout--submitContainer-3wB2J',
      rect: { left: 240, top: 330, width: 128, height: 54 }
    }, [innerDivDual]);

    const containerInstDual = {
      _currentElement: { _owner: null },
      _renderedChildren: {
        '.0': {
          _renderedComponent: {
            _instance: submitV3Dual
          }
        }
      }
    };
    const innerInstDual = {
      _currentElement: { _owner: null },
      _hostParent: containerInstDual
    };
    const btnInstDual = {
      _currentElement: { _owner: null },
      _hostParent: innerInstDual
    };
    containerDual['__reactInternalInstance$dual'] = containerInstDual;
    innerDivDual['__reactInternalInstance$dual'] = innerInstDual;
    btnDual['__reactInternalInstance$dual'] = btnInstDual;

    let sawDualAlertModal = false;
    let dualAgainBtn = null;
    btnDual.addEventListener('click', () => {
      if (!submitV3Dual.state.state) {
        sawDualAlertModal = true;
        const okV2 = h('button', { type: 'button', class: 'ant-btn ant-btn-primary', text: 'OK', rect: { left: 420, top: 320, width: 64, height: 32 } });
        const modalV2 = h('div', { class: 'ant-modal ant-confirm ant-confirm-warning' }, [
          h('div', { class: 'ant-confirm-body', text: '糟糕，网络不太好>_<' }),
          h('div', { class: 'ant-confirm-btns' }, [okV2])
        ]);
        okV2.addEventListener('click', () => modalV2.remove());
        doc.body.appendChild(modalV2);
        return;
      }
      dualSubmitOkPosted = true;
      containerDual.remove();
      dualAgainBtn = h('button', { type: 'button', text: '再做一次', rect: { left: 320, top: 340, width: 92, height: 34 } });
      doc.body.appendChild(dualAgainBtn);
    });

    doc.body.appendChild(h('div', { class: 'individual-presentation oral_presentation' }, [
      h('div', { class: 'individual-presentation--_text', text: 'Talk about teamwork.' })
    ]));
    doc.body.appendChild(containerDual);

    await api.boot();

    // ① 预检跨过 _owner === null 命中 submitV3Dual，补全 first_pass/last_pass、保留 strategy/flowStrategy、初始化 version，一次提交零弹窗成功
    const okDualFirst = await api.submitAiPage(btnDual, 'speaking_open');
    assert.strictEqual(okDualFirst, true, '双 React 15 实例下预检命中 submitV3Dual 补全 first_pass 后应一次提交成功');
    assert.strictEqual(sawDualAlertModal, false, '双 React 15 实例提交前治愈后不得触发错误弹窗');
    assert.strictEqual(submitV3Dual.loadCalls >= 1, true, '应先触发 loadFirstPassInfo');
    assert.strictEqual(submitV3Dual.updateCalls, 1, '应通过 updateFlowState 注入状态');
    assert.deepStrictEqual(plain(submitV3Dual.state.state), { state: 1, pass: 0 });
    assert.deepStrictEqual(plain(submitV3Dual.state.strategy), { mode: 'highest', maxTries: 3 });
    assert.deepStrictEqual(plain(submitV3Dual.state.flowStrategy), { allowRetry: true });
    assert.deepStrictEqual(plain(submitV3Dual.state.first_pass), { score_pct: null, datetime: null });
    assert.deepStrictEqual(plain(submitV3Dual.state.last_pass), { state: 1, pass: 0 });
    assert.ok(
      reduxDispatchesDual.some((a) => a.type === 'USERSTATE_INIT_VERSION' && a.groupId === 'u6g234'),
      '双 React 15 治愈时应派发 USERSTATE_INIT_VERSION'
    );
    assert.ok(/^\d{10,}$/.test(String(reduxStateDual.userstate.u6g234.version || '')), 'reduxState.userstate.u6g234.version 必须自动初始化');
    assert.strictEqual(dualProgressUrls.length, 1);

    // 补充验证：当外层宿主容器相隔 >6 层 DOM 且无 submitContainer 类名（不在 cands 中）时，仍可经 _hostParent -> _renderedChildren 命中
    const deepHostV3 = {
      props: { courseId: 'course-v1:Test+T1+2025', groupId: 'u6g234' },
      state: { state: null },
      loadFirstPassInfo() {},
      updateFlowState(isErr, flowData) {
        void flowData.first_pass.score_pct;
        if (!isErr && flowData && flowData.state) this.state.state = flowData.state;
      }
    };
    const deepHostBtn = h('button', { type: 'button', text: '提 交', rect: { left: 260, top: 340, width: 88, height: 34 } });
    let deepWrap = deepHostBtn;
    for (let d = 0; d < 7; d++) deepWrap = h('div', {}, [deepWrap]);
    const deepHostRoot = h('div', { class: 'plain-host-shell' }, [deepWrap]);
    const deepHostInst = {
      _currentElement: { _owner: null },
      _renderedChildren: { '.0': { _instance: deepHostV3 } }
    };
    deepHostRoot['__reactInternalInstance$deep'] = deepHostInst;
    deepHostBtn['__reactInternalInstance$deep'] = {
      _currentElement: { _owner: null },
      _hostParent: deepHostInst
    };
    containerDual.remove();
    doc.body.appendChild(deepHostRoot);
    const deepProbe = await api.ensureUnipusSubmitStateReady(deepHostBtn, false);
    assert.deepStrictEqual(plain(deepProbe), { ok: true, ready: true, needed: true, via: 'api' }, '跨 >6 层 DOM 仅靠 _hostParent 链路也必须命中 SubmitV3');
    assert.deepStrictEqual(plain(deepHostV3.state.state), { state: 1, pass: 0 });
    deepHostRoot.remove();
    doc.body.appendChild(containerDual);

    // ② 模拟运行期竞态弹出 Antd v2/v3 .ant-modal.ant-confirm.ant-confirm-warning：
    // 验证 readVisibleUnipusSubmitAlert 与 closeDialogs 识别并关闭弹窗，随后 ensureUnipusSubmitStateReady(btn, true) 强刷并二次提交成功
    if (dualAgainBtn) dualAgainBtn.remove();
    dualSubmitOkPosted = false;
    let v2ModalClosed = 0;
    const okV2Standalone = h('button', { type: 'button', class: 'ant-btn ant-btn-primary', text: 'OK', rect: { left: 420, top: 320, width: 64, height: 32 } });
    const modalV2Standalone = h('div', { class: 'ant-modal ant-confirm ant-confirm-warning' }, [
      h('div', { class: 'ant-confirm-body', text: '糟糕，网络不太好>_<' }),
      h('div', { class: 'ant-confirm-btns' }, [okV2Standalone])
    ]);
    okV2Standalone.addEventListener('click', () => {
      v2ModalClosed++;
      modalV2Standalone.remove();
    });
    doc.body.appendChild(modalV2Standalone);

    const detectedV2Alert = api.readVisibleUnipusSubmitAlert();
    assert.ok(detectedV2Alert.includes('糟糕，网络不太好'), 'readVisibleUnipusSubmitAlert 必须识别 Antd v2/v3 .ant-confirm-warning/.ant-confirm-body 提示：' + detectedV2Alert);
    await api.closeDialogs();
    assert.strictEqual(v2ModalClosed, 1, 'closeDialogs 必须识别 .ant-confirm-warning 并点击 OK 关闭弹窗');
    assert.strictEqual(doc.body.contains(modalV2Standalone), false, '点击 OK 后 Antd v2/v3 弹窗必须从 DOM 移除');
    assert.strictEqual(api.readVisibleUnipusSubmitAlert(), '', '关闭弹窗后提示检测必须清空');

    // 即使 submitV3Dual.state.state 仍非空，forceApiOpt=true 也必须强拉 /progress/v2/
    doc.body.appendChild(containerDual);
    const forceHealRes = await api.ensureUnipusSubmitStateReady(btnDual, true);
    assert.deepStrictEqual(plain(forceHealRes), { ok: true, ready: true, needed: true, via: 'api' }, 'forceApiOpt=true 必须强拉 /progress/v2/ 刷新状态');
    assert.strictEqual(dualProgressUrls.length, 3, '强刷必须触发 /progress/v2/ 请求');

    // 方案 A（报错严格零重提）：双 React 15 运行期弹出 .ant-confirm-warning 时只关窗停在待核对，严禁二次点击提交
    let dualRaceArmed = true;
    let dualRetryClicks = 0;
    let dualRaceClosed = 0;
    const raceBtnDual = h('button', {
      type: 'button',
      class: 'ant-btn dragon-btn-huge ant-btn-primary',
      rect: { left: 260, top: 340, width: 88, height: 34 }
    }, [h('span', { text: '提 交', rect: { left: 264, top: 344, width: 80, height: 26 } })]);
    const raceBtnInstDual = { _currentElement: { _owner: null }, _hostParent: innerInstDual };
    raceBtnDual['__reactInternalInstance$dual'] = raceBtnInstDual;
    innerDivDual.replaceChild(raceBtnDual, btnDual);
    raceBtnDual.addEventListener('click', () => {
      dualRetryClicks++;
      if (dualRaceArmed) {
        dualRaceArmed = false;
        submitV3Dual.state.state = null;
        const okRace = h('button', { type: 'button', class: 'ant-btn ant-btn-primary', text: 'OK', rect: { left: 420, top: 320, width: 64, height: 32 } });
        const modalRace = h('div', { class: 'ant-modal ant-confirm ant-confirm-warning' }, [
          h('div', { class: 'ant-confirm-body', text: '糟糕，网络不太好>_<' }),
          h('div', { class: 'ant-confirm-btns' }, [okRace])
        ]);
        okRace.addEventListener('click', () => {
          dualRaceClosed++;
          modalRace.remove();
        });
        doc.body.appendChild(modalRace);
        return;
      }
      if (submitV3Dual.state.state) {
        dualSubmitOkPosted = true;
        containerDual.remove();
        doc.body.appendChild(h('button', { type: 'button', text: '再做一次', rect: { left: 320, top: 340, width: 92, height: 34 } }));
      }
    });

    const okDualRetry = await api.submitAiPage(raceBtnDual, 'speaking_open');
    assert.strictEqual(okDualRetry, false, '方案 A：运行期竞态弹出 Antd v2/v3 警告框后应仅关窗停在待核对并返回 false');
    assert.strictEqual(dualRaceClosed, 1, '运行期竞态弹窗应被 closeDialogs 点击 OK 关闭');
    assert.strictEqual(dualRetryClicks, 1, '方案 A：运行期报错后绝不自动补点第二次，最终点击次数必须严格为 1');
    assert.strictEqual(dualProgressUrls.length, 3, '方案 A：报错停待核对后不得继续拉取 /progress/v2/ 并重提');
    assert.strictEqual(dualSubmitOkPosted, false, '未重新点击时不得触发第二次提交');
    assert.ok(api.getStepText().includes('提交结果待核对，请先查看平台记录') && api.getStepText().includes('糟糕，网络不太好'), '双 React 15 弹窗报错应显示标准待核对提示：' + api.getStepText());
  } finally {
    sbDual.cleanup();
  }

  // 2) u6g234 命名分页 oral_presentation（2/2）全链路：
  //    ctx().page、resolveCurrentSpeakingPageHint()、probeMultiPagePrevDone(1)、_handleData("end")、checkQuestionAnswer、version 初始化与镜像落盘
  const cid60 = 'course-v1:Test+T1+2025';
  const lsKey60 = cid60 + '-uid_open_60-userstate.u6g234';
  const reduxDispatches60 = [];
  const answerList60 = {};
  const deepMerge60 = (dst, srcObj) => {
    const out = Object.assign({}, dst || {});
    Object.keys(srcObj || {}).forEach((k) => {
      const sv = srcObj[k];
      if (sv && typeof sv === 'object' && !Array.isArray(sv) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
        out[k] = deepMerge60(out[k], sv);
      } else {
        out[k] = Array.isArray(sv) ? sv.slice() : ((sv && typeof sv === 'object') ? deepMerge60({}, sv) : sv);
      }
    });
    return out;
  };
  const reduxState60 = {
    courseStructure: {
      'group-u6g234': {
        sequences: {
          default: ['shortanswer', 'oral_presentation']
        }
      }
    },
    userstate: {},
    courseSummary: {
      u6g234: {
        summary: {
          indexMap: {
            oral_presentation: { c_1_0: { offset: 0, rules: ['oral_rule_0'] } }
          },
          answerList: answerList60
        }
      }
    }
  };
  const reduxStore60 = {
    getState: () => reduxState60,
    dispatch: (act) => {
      reduxDispatches60.push(act);
      if (!act || !act.type) return act;
      const g = String(act.groupId || '');
      if (act.type === 'USERSTATE_REPLACE_DATA') {
        reduxState60.userstate = Object.assign({}, reduxState60.userstate, {
          [g]: { [String(act.pageId || '')]: { [String(act.comId || '')]: deepMerge60({}, act.payload || {}) } }
        });
      } else if (act.type === 'USERSTATE_SAVE_DATA') {
        reduxState60.userstate = deepMerge60(reduxState60.userstate, {
          [g]: { [String(act.pageId || '')]: { [String(act.comId || '')]: act.payload || {} } }
        });
      } else if (act.type === 'USERSTATE_INIT_VERSION') {
        reduxState60.userstate = Object.assign({}, reduxState60.userstate, {
          [g]: Object.assign({}, reduxState60.userstate[g] || {}, { version: act.version })
        });
      }
      return act;
    }
  };
  const handleDataCalls60 = [];
  const checkQCalls60 = [];
  const oralProps60 = {
    userstate: {},
    rules: ['oral_rule_0'],
    userstateActions: { saveData: () => {} },
    questionactions: {
      checkQuestionAnswer: (rule, payload, ext) => {
        checkQCalls60.push({ rule, payload, ext });
      }
    }
  };
  const oralInst60 = {
    props: oralProps60,
    _handleData(phase, data) {
      handleDataCalls60.push({ phase, data });
    }
  };
  const outerProps60 = {
    realGroupId: 'u6g234',
    pageId: 'oral_presentation',
    store: reduxStore60,
    get userstate() { return reduxState60.userstate.u6g234 || {}; },
    courseSummary: {
      get summary() { return reduxState60.courseSummary.u6g234.summary; }
    },
    userstateActions: { saveData: () => {} },
    courseSummaryActions: {
      setUserAnswer: (slot, val) => { answerList60[slot] = val; }
    }
  };

  const sbNamed = loadContentSandbox({
    fastTimers: true,
    hash: '#/' + cid60 + '/u6/u6g234/oral_presentation',
    fetch: async (url) => {
      if (String(url || '').includes('/summary/')) {
        return new MockResponse({
          indexMap: { oral_presentation: { c_1_0: { offset: 0, rules: ['oral_rule_0'] } } },
          questionsList: [{ score: 0 }]
        }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbNamed.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, localStore, api } = sbNamed;
    localStore.setItem('open_id', 'uid_open_60');
    localStore.setItem(lsKey60, '{}');

    doc.body.appendChild(h('div', { class: 'pclayout--step-fDVTV', text: '2/2', rect: { left: 680, top: 40, width: 40, height: 20 } }));
    const oralEl = h('div', { class: 'oral_presentation individual-presentation', rect: { left: 40, top: 80, width: 640, height: 360 } }, [
      h('div', { class: 'individual-presentation--_text', text: 'Describe your favorite course.' })
    ]);
    oralEl['__reactFiber$60'] = {
      stateNode: oralInst60,
      memoizedProps: oralProps60,
      return: {
        memoizedProps: outerProps60,
        stateNode: { store: reduxStore60 },
        return: null
      }
    };
    doc.body.appendChild(oralEl);
    await api.boot();

    assert.strictEqual(api.ctx().page, 'oral_presentation', 'ctx().page 必须解析为命名分页 oral_presentation');
    assert.strictEqual(api.resolveCurrentSpeakingPageHint(), 'oral_presentation', '2/2 分页下命名路由不得被覆盖成 p_2');

    // 主世界 probeMultiPagePrevDone(1)：第 1 页 shortanswer 为无计分题笔记页，不应误触发回跳
    const prevMain = await api.probeMultiPagePrevDone(1);
    assert.deepStrictEqual(plain(prevMain.missingPages), [], 'shortanswer 无计分题笔记页作为第 1 页必须返回 missingPages: []');

    // 注入 1：oralInst.props.userstate 存在 -> 触发 _handleData("end", ...)、初始化 version 并落盘 Redux 与 localStorage 镜像
    const injNamed1 = await api.injectSpeakingOpenAnswers(
      { total: 91, accuracy: 90, fluency: 92, completeness: 100, details: [] },
      'https://cdn.example.com/u6g234_oral.mp3',
      'oral_presentation'
    );
    assert.strictEqual(injNamed1, true, '命名分页 oral_presentation 必须注入成功');
    assert.strictEqual(handleDataCalls60.length, 1, '有 userstate 时必须调用 OralPresentation._handleData');
    assert.strictEqual(handleDataCalls60[0].phase, 'end');
    assert.strictEqual(handleDataCalls60[0].data.recordUrl, 'https://cdn.example.com/u6g234_oral.mp3');
    assert.ok(reduxDispatches60.some((a) => a.type === 'USERSTATE_INIT_VERSION'), '空组初次写入必须派发 USERSTATE_INIT_VERSION 初始化 version');
    assert.ok(/^\d{10,}$/.test(String(reduxState60.userstate.u6g234.version || '')), 'version 必须初始化为秒级时间戳字符串');
    assert.strictEqual(
      reduxState60.userstate.u6g234.oral_presentation.c_1_0[0].recordUrl,
      'https://cdn.example.com/u6g234_oral.mp3',
      '必须写入 reduxState.userstate.u6g234.oral_presentation.c_1_0[0]'
    );
    const lsSnap60 = JSON.parse(localStore.getItem(lsKey60) || '{}');
    assert.strictEqual(
      lsSnap60.oral_presentation && lsSnap60.oral_presentation.c_1_0 && lsSnap60.oral_presentation.c_1_0[0] && lsSnap60.oral_presentation.c_1_0[0].recordUrl,
      'https://cdn.example.com/u6g234_oral.mp3',
      'localStorage 镜像必须同步写入 oral_presentation 分页数据'
    );

    // 注入 2：当 oralInst.props.userstate 为空时 -> 自动降级调用 questionactions.checkQuestionAnswer
    oralProps60.userstate = null;
    const injNamed2 = await api.injectSpeakingOpenAnswers(
      { total: 94, accuracy: 93, fluency: 95, completeness: 100, details: [] },
      'https://cdn.example.com/u6g234_oral2.mp3',
      'oral_presentation'
    );
    assert.strictEqual(injNamed2, true);
    assert.strictEqual(checkQCalls60.length, 1, 'oralInst.props.userstate 为空时必须调用 questionactions.checkQuestionAnswer');
    assert.strictEqual(checkQCalls60[0].rule, 'oral_rule_0');
    assert.strictEqual(checkQCalls60[0].payload.index, 0);
    assert.strictEqual(checkQCalls60[0].payload.version, 'v2');
    assert.strictEqual(checkQCalls60[0].payload.answer.recordUrl, 'https://cdn.example.com/u6g234_oral2.mp3');

    // 本地兜底路径（移除 React Fiber）：extIdxPrev 仅含 oral_presentation 时同样放行 missingPages: []
    delete oralEl['__reactFiber$60'];
    const prevLocal = await api.probeMultiPagePrevDone(1);
    assert.deepStrictEqual(plain(prevLocal.missingPages), [], '本地兜底路径合并 extIdxPrev 后同样不应误回跳无计分题第 1 页');

    // 3) renderAiResult 按钮行布局：
    // speaking_open 仅 1 个 .uh-ai-btn-row 且「仅合成写入本页」带 uh-ai-apply-right；objective_choice 顶栏不带 uh-ai-apply-right
    const spkCard = h('div');
    api.renderAiResult(spkCard, 'speaking_open', {
      structured: { answer: 'Studying English regularly improves both fluency and confidence.' }
    });
    const spkBtnRows = spkCard.querySelectorAll('.uh-ai-btn-row');
    assert.strictEqual(spkBtnRows.length, 1, 'speaking_open 卡片必须只生成 1 个 .uh-ai-btn-row');
    const spkBtns = spkBtnRows[0].querySelectorAll('button');
    const spkApplyBtn = spkBtns.find((b) => String(b.textContent || '').trim() === '仅合成写入本页');
    assert.ok(spkApplyBtn, 'speaking_open 按钮行内必须包含「仅合成写入本页」按钮');
    assert.strictEqual(spkApplyBtn.classList.contains('uh-ai-apply-right'), true, '「仅合成写入本页」必须带 uh-ai-apply-right 类名');

    const objCard = h('div');
    api.renderAiResult(objCard, 'objective_choice', {
      structured: { answers: [{ index: 1, choice: 'A', reason: 'Direct match.' }] }
    });
    const objFillBtn = objCard.querySelectorAll('button').find((b) => String(b.textContent || '').trim() === '仅填入本页');
    assert.ok(objFillBtn, 'objective_choice 卡片必须包含「仅填入本页」按钮');
    assert.strictEqual(objFillBtn.classList.contains('uh-ai-apply-right'), false, 'objective_choice 顶栏按钮不得带 uh-ai-apply-right 类名');
  } finally {
    sbNamed.cleanup();
  }
});

// 61. P0 回归：回执分类与报错冲突、单次点击防重交、空服务历史防护、跨标签清空同步、临时读盘保护、多页局部填入与空交提示
test('61.p0_submit_receipt_single_click_chat_clear_sync_disk_guard_and_auto_empty_warn', async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SVC1 = 'svc:' + '1'.repeat(64);
  const SVC2 = 'svc:' + '2'.repeat(64);

  // #1 回执分类 + 报错冲突停待核对 + 无提交按钮即时保存页放行
  const bg1 = loadBackgroundSandbox();
  bg1.exportsObj.recordSubmitReceipt({ tabId: 61, url: 'https://ucontent.unipus.cn/course/api/pc/submit?group=u1g1', method: 'POST', statusCode: 200 }, '');
  bg1.exportsObj.recordSubmitReceipt({ tabId: 61, url: 'https://ucontent.unipus.cn/course/api/pc/save?group=u1g1', method: 'POST', statusCode: 200 }, '');
  bg1.exportsObj.recordSubmitReceipt({ tabId: 61, url: 'https://ucontent.unipus.cn/course/api/pc/progress?group=u1g1', method: 'POST', statusCode: 200 }, '');
  bg1.exportsObj.recordSubmitReceipt({ tabId: 61, url: 'https://ucontent.unipus.cn/course/api/pc/other/update?group=u1g1', method: 'POST', statusCode: 200 }, '');
  const recs1 = bg1.exportsObj.submitReceiptsByTab.get(61) || [];
  assert.strictEqual(recs1.length, 4);
  assert.deepStrictEqual(
    plain(recs1.map((r) => ({ kind: r.receiptKind, submit: r.isSubmitLike, save: r.isSaveLike }))),
    [
      { kind: 'submit', submit: true, save: true },
      { kind: 'save', submit: false, save: true },
      { kind: 'progress', submit: false, save: false },
      { kind: 'other', submit: false, save: false }
    ],
    '后台 recordSubmitReceipt 必须精准区分 submit / save / progress / other'
  );

  let receipts1 = [];
  const sb1 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini', serviceSig: SVC1, configStamp: 'v1' };
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: receipts1 };
      return { ok: true };
    }
  });
  try {
    const { h, doc, localStore, api } = sb1;
    await api.boot();
    assert.strictEqual(api.classifyReceiptKind({ path: '/course/api/pc/submit' }), 'submit');
    assert.strictEqual(api.classifyReceiptKind({ path: '/course/api/pc/save' }), 'save');
    assert.strictEqual(api.classifyReceiptKind({ path: '/course/api/pc/progress' }), 'progress');
    assert.strictEqual(api.classifyReceiptKind({ path: '/course/api/pc/other/update' }), 'other');

    const sbtn1 = h('button', { type: 'button', text: '提交' });
    doc.body.appendChild(sbtn1);

    receipts1 = [{
      receiptKind: 'progress',
      isSubmitLike: false,
      isSaveLike: false,
      method: 'POST',
      ok: true,
      statusCode: 200,
      path: '/course/api/pc/progress',
      urlPathAndQuery: '/course/api/pc/progress?groupId=u1g1',
      t: Date.now() + 20
    }];
    assert.strictEqual(await api.submitAiPage(sbtn1, 'objective_choice'), false, '有提交按钮页仅收到 /progress 200 必须停待核对');
    assert.ok(api.getStepText().includes('待核对'));

    receipts1 = [{
      receiptKind: 'save',
      isSubmitLike: false,
      isSaveLike: true,
      method: 'POST',
      ok: true,
      statusCode: 200,
      path: '/course/api/pc/save',
      urlPathAndQuery: '/course/api/pc/save?groupId=u1g1',
      t: Date.now() + 40
    }];
    assert.strictEqual(await api.submitAiPage(sbtn1, 'objective_choice'), false, '有提交按钮页仅收到 /save 200 必须停待核对');
    assert.ok(api.getStepText().includes('待核对'));

    const errModal = h('div', { class: 'ant-confirm-warning', text: '提交失败' });
    doc.body.appendChild(errModal);
    receipts1 = [{
      receiptKind: 'submit',
      isSubmitLike: true,
      isSaveLike: true,
      method: 'POST',
      ok: true,
      statusCode: 200,
      path: '/course/api/pc/submit',
      urlPathAndQuery: '/course/api/pc/submit?groupId=u1g1',
      t: Date.now() + 60
    }];
    assert.strictEqual(await api.submitAiPage(sbtn1, 'objective_choice'), false, '页面报「提交失败」时即使收到 /submit 200 也必须无条件停待核对');
    assert.ok(api.getStepText().includes('待核对'));
    assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null, '报错冲突停待核对时绝不写入 unipusHelperLastSubmitMap');

    // 无提交按钮的即时保存页收到 /save 200 仍正常通过
    errModal.remove();
    sbtn1.remove();
    const taSave = h('textarea', { class: 'writing--textarea', value: 'Instant saved answer.' });
    doc.body.appendChild(h('div', { class: 'pclayout--main' }, [taSave]));
    const saveStarted = Date.now();
    receipts1 = [mockSaveReceipt(saveStarted, {
      path: '/course/api/pc/save',
      urlPathAndQuery: '/course/api/pc/save?groupId=u1g1'
    })];
    assert.strictEqual(await api.submitAiPage(null, 'short_answer', { appliedCount: 1, expectedCount: 1, fillStartTs: saveStarted }), true, '无提交按钮的即时保存页收到 /save 200 应正常通过');
  } finally {
    sb1.cleanup();
  }

  // #2 慢响应（600ms > 360ms）防二次提交点击，且 CDP_CLICK 可用也绝不触发第二次
  let slowClicks = 0;
  let cdpClickCount = 0;
  const sb2 = loadContentSandbox({
    fastTimers: false,
    hash: '#/course-v1:Test+T1+2025/u1/u1g2/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini', serviceSig: SVC1, configStamp: 'v1' };
      if (msg.type === 'CDP_CLICK') { cdpClickCount++; return { ok: true }; }
      if (msg.type === 'GET_SUBMIT_RECEIPT') {
        return {
          ok: true,
          receipts: [mockFinalSubmitReceipt(msg.t, {
            path: '/course/api/pc/submit',
            urlPathAndQuery: '/course/api/pc/submit?groupId=u1g2'
          })]
        };
      }
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sb2;
    await api.boot();
    const slowBtn = h('button', { type: 'button', text: '提交', rect: { left: 200, top: 300, width: 90, height: 34 } });
    slowBtn.addEventListener('click', () => {
      slowClicks++;
      setTimeout(() => {
        slowBtn.remove();
        doc.body.appendChild(h('div', { text: '本次得分：94分' }));
        doc.body.appendChild(h('button', { type: 'button', text: '再做一次' }));
      }, 600);
    });
    doc.body.appendChild(slowBtn);
    const okSlow = await api.submitAiPage(slowBtn, 'objective_choice');
    assert.strictEqual(okSlow, true, '慢响应提交应成功完成');
    assert.strictEqual(slowClicks, 1, '提交按钮响应 600ms 超过 360ms 时也绝不能触发第 2 次 click');
    assert.strictEqual(cdpClickCount, 0, '提交按钮严禁通过 CDP_CLICK 补发第二次点击');
  } finally {
    sb2.cleanup();
  }

  // #3 空服务标识禁止展示和清空多服务历史
  const bg3 = loadBackgroundSandbox();
  await bg3.exportsObj.saveOnboardState({ ack: true, guide: true });
  const acct3 = 'uid:stu_61_3';
  await bg3.exportsObj.saveArchiveBucket('chat', [
    { id: 'svc1-msg', ts: Date.now() - 3000, role: 'user', content: 'from-svc-1', accountSig: acct3, serviceSig: SVC1 },
    { id: 'svc2-msg', ts: Date.now() - 2000, role: 'user', content: 'from-svc-2', accountSig: acct3, serviceSig: SVC2 }
  ]);
  const sb3 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g3/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false, model: '', serviceSig: '', configStamp: 'unconfigured' };
      return new Promise((resolve) => {
        bg3.listeners.onMessage(msg, { id: 'ext-test-id', tab: { id: 3, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' }, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html', frameId: 0, origin: 'https://ucontent.unipus.cn' }, resolve);
      });
    }
  });
  try {
    const { localStore, api } = sb3;
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_61_3' }));
    await api.boot();
    api.openSubpage('chat');
    api.hydrateArchivesFromBg(true);
    await sleep(50);

    assert.strictEqual(api.aiChatMessages.length, 0, '空服务标识时绝不能混入 A/B 服务历史');
    const clearChatBtn = api.uiAiChatThread.querySelectorAll('.uh-clear-btn')
      .find((b) => String(b.textContent || '').trim() === '清空对话');
    assert.ok(clearChatBtn, '问答页头部必须存在 .uh-clear-btn 清空对话按钮');
    clearChatBtn.click();
    assert.strictEqual(!!(api.uiActionConfirmModal && api.uiActionConfirmModal.open), false, '空服务标识点击 .uh-clear-btn 必须被拦截且不弹确认框');
    assert.strictEqual(api.clearAiChatHistory(), false, '空服务标识直接调用 clearAiChatHistory() 必须被拒绝并返回 false');

    const bgDeny = await new Promise((resolve) => {
      bg3.listeners.onMessage({
        type: 'SAVE_ARCHIVE_DATA',
        bucket: 'chat',
        clear: true,
        clearScope: { accountSig: acct3, serviceSig: '' }
      }, { id: 'ext-test-id', tab: { id: 3, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' }, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html', frameId: 0, origin: 'https://ucontent.unipus.cn' }, resolve);
    });
    assert.strictEqual(bgDeny.ok, false);
    assert.strictEqual(bgDeny.code, 'MISSING_SERVICE_SCOPE', '空 serviceSig 清空聊天归档必须被后台拒绝并返回 MISSING_SERVICE_SCOPE');
    const leftItems3 = await bg3.exportsObj.loadArchiveBucket('chat');
    assert.strictEqual(leftItems3.length, 2, '拒绝清空后后台 A/B 两条归档必须完整保留');
  } finally {
    sb3.cleanup();
  }

  // #4 跨标签清空即时同步 + 后台发送前二次核验
  const PAGE4 = 'https://ucontent.unipus.cn/_utalk2_default/pc.html#/course-v1:Test+T1+2025/u1/u1g4/p_1';
  const fetchBodies4 = [];
  const bg4 = loadBackgroundSandbox({
    grantedOrigins: ['https://api.openai.com/*'],
    fetch: async (_url, init) => {
      const parsed = JSON.parse((init && init.body) || '{}');
      fetchBodies4.push(parsed);
      return new MockResponse({ choices: [{ message: { content: 'ok-reply' } }] });
    }
  });
  await bg4.exportsObj.saveOnboardState({ ack: true, guide: true });
  await bg4.exportsObj.saveAiConfig({
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: 'sk-test-61-4',
    personaMode: 'off'
  });
  const broadcasts4 = [];
  let deliverBroadcast4 = true;
  let A4 = null;
  bg4.chromeMock.tabs.query = (_q, cb) => {
    const tabs = [{ id: 1, url: PAGE4 }, { id: 2, url: PAGE4 }];
    if (cb) cb(tabs);
    return Promise.resolve(tabs);
  };
  bg4.chromeMock.tabs.sendMessage = (tabId, payload, cb) => {
    broadcasts4.push({ tabId, payload });
    if (deliverBroadcast4 && tabId === 1 && A4) {
      A4.emitRuntimeMessage(payload);
    }
    if (cb) cb();
    return Promise.resolve();
  };
  const route4 = (tabId) => async (msg) => {
    return new Promise((resolve) => {
      bg4.listeners.onMessage(msg, { id: 'ext-test-id', tab: { id: tabId, url: PAGE4 }, url: PAGE4, frameId: 0, origin: 'https://ucontent.unipus.cn' }, resolve);
    });
  };
  A4 = loadContentSandbox({ fastTimers: true, fastTimerCapMs: 50, hash: '#/course-v1:Test+T1+2025/u1/u1g4/p_1', onRuntimeMessage: route4(1) });
  const B4 = loadContentSandbox({ fastTimers: true, fastTimerCapMs: 50, hash: '#/course-v1:Test+T1+2025/u1/u1g4/p_1', onRuntimeMessage: route4(2) });
  try {
    A4.localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_61_4' }));
    B4.localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_61_4' }));
    await A4.api.boot();
    await B4.api.boot();
    await sleep(80);
    const cfg4 = await bg4.exportsObj.loadAiConfig();
    const svc4 = A4.api.aiConfigState.serviceSig;
    const acct4 = A4.api.getActiveChatAccountSig();
    assert.ok(/^svc:[0-9a-f]{64}$/.test(svc4) && cfg4.apiKey === 'sk-test-61-4');

    // 4a: 投递广播 -> A 页内存立刻清除已删消息且不发给 AI_CHAT
    const secret1 = 'sensitive-secret-alpha';
    A4.api.setAiChatMessagesForTest([{
      id: 'm4a',
      ts: Date.now() - 5000,
      role: 'user',
      content: secret1,
      chatRoleMode: 'tutor',
      accountSig: acct4,
      serviceSig: svc4
    }]);
    A4.api.persistAiChatHistory();
    await sleep(50);
    assert.strictEqual((await bg4.exportsObj.loadArchiveBucket('chat')).length, 1);

    B4.api.clearAiChatHistory();
    await sleep(50);
    assert.ok(broadcasts4.some((b) => b.tabId === 1 && b.payload && b.payload.type === 'ARCHIVE_CLEARED'), '后台清空后必须广播 ARCHIVE_CLEARED 给其他标签页');
    assert.strictEqual(A4.api.aiChatMessages.length, 0, '收到 ARCHIVE_CLEARED 后 A 页内存必须立刻清除已删消息');
    await A4.api.sendAiFreeChat('question after sync');
    const sentBody4a = fetchBodies4[fetchBodies4.length - 1];
    assert.strictEqual(JSON.stringify(sentBody4a.messages).includes(secret1), false, '同步清空后发起对话绝不能包含已删消息');

    // 4b: 模拟 A 页故意未收到广播、内存保留已删消息，验证后台发送前核验 scopedClearedAt 剔除已删消息
    const secret2 = 'sensitive-missed-broadcast-beta';
    A4.api.setAiChatMessagesForTest([{
      id: 'm4b',
      ts: Date.now() - 5000,
      role: 'user',
      content: secret2,
      chatRoleMode: 'tutor',
      accountSig: acct4,
      serviceSig: svc4
    }]);
    A4.api.persistAiChatHistory();
    await sleep(50);
    deliverBroadcast4 = false;
    B4.api.clearAiChatHistory();
    await sleep(50);
    assert.ok(A4.api.aiChatMessages.some((m) => m.content === secret2), '前置：模拟 A 页未收到广播时内存中仍保留旧消息');

    await A4.api.sendAiFreeChat('question while stale in memory');
    const sentBody4b = fetchBodies4[fetchBodies4.length - 1];
    assert.strictEqual(JSON.stringify(sentBody4b.messages).includes(secret2), false, '即使前端未收到广播携带已删历史，后台 handleAiChat 核验 scopedClearedAt 后也必须彻底剔除');
  } finally {
    A4.cleanup();
    B4.cleanup();
  }

  // #5 临时读盘失败保护归档与配置
  let failDiskMatch5 = false;
  const sharedCaches5 = createMemoryCaches({
    onMatch: async () => {
      if (failDiskMatch5) throw new Error('transient-cache-read-error');
    }
  });
  const configStorage5 = createMemoryConfigStorage({
    onGet() {
      if (failDiskMatch5) throw new Error('transient-storage-read-error');
    }
  });
  const bg5Init = loadBackgroundSandbox({ caches: sharedCaches5, configStorage: configStorage5 });
  await bg5Init.exportsObj.saveArchiveBucket('chat', [
    { id: 'keep-1', ts: Date.now() - 2000, role: 'user', content: 'keep-msg-1', accountSig: 'uid:stu_61_5', serviceSig: SVC1 },
    { id: 'keep-2', ts: Date.now() - 1000, role: 'assistant', content: 'keep-msg-2', accountSig: 'uid:stu_61_5', serviceSig: SVC1 }
  ]);
  await bg5Init.exportsObj.saveAiConfig({
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: 'sk-keep-secret-61-5',
    personaMode: 'auto'
  });

  failDiskMatch5 = true;
  const bg5Cold = loadBackgroundSandbox({ caches: sharedCaches5, configStorage: configStorage5 });
  const saveArchFail = await new Promise((resolve) => {
    bg5Cold.listeners.onMessage({
      type: 'SAVE_ARCHIVE_DATA',
      bucket: 'chat',
      items: [{ id: 'new-3', ts: Date.now(), role: 'user', content: 'new-msg-3', accountSig: 'uid:stu_61_5', serviceSig: SVC1 }]
    }, { id: 'ext-test-id', tab: { id: 5, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' }, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html', frameId: 0, origin: 'https://ucontent.unipus.cn' }, resolve);
  });
  assert.strictEqual(saveArchFail.ok, false);
  assert.strictEqual(saveArchFail.code, 'ARCHIVE_READ_FAILED', '冷启动读盘失败时追加聊天归档必须返回 ARCHIVE_READ_FAILED');

  const personaFail = await new Promise((resolve) => {
    bg5Cold.listeners.onMessage({
      type: 'SET_AI_PERSONA_MODE',
      personaMode: 'off'
    }, { id: 'ext-test-id', tab: { id: 5, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' }, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html', frameId: 0, origin: 'https://ucontent.unipus.cn' }, resolve);
  });
  assert.strictEqual(personaFail.ok, false);
  assert.strictEqual(personaFail.code, 'CONFIG_READ_FAILED', '冷启动读盘失败时切换人设必须返回 CONFIG_READ_FAILED');

  failDiskMatch5 = false;
  const bg5Rec = loadBackgroundSandbox({ caches: sharedCaches5, configStorage: configStorage5 });
  const recChats5 = await bg5Rec.exportsObj.loadArchiveBucket('chat');
  assert.strictEqual(recChats5.length, 2, '读盘恢复后磁盘原有 2 条归档必须完好无损');
  assert.deepStrictEqual(plain(recChats5.map((m) => m.id)), ['keep-1', 'keep-2']);
  const recCfg5 = await bg5Rec.exportsObj.loadAiConfig();
  assert.strictEqual(recCfg5.baseUrl, 'https://api.openai.com/v1');
  assert.strictEqual(recCfg5.model, 'gpt-4o-mini');
  assert.strictEqual(recCfg5.apiKey, 'sk-keep-secret-61-5', '读盘恢复后原有密钥与配置必须 100% 完整保留');

  // #6 多页部分填入不写整页完成标记
  const sb6 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g6/p_1',
    fetch: async (url) => {
      if (String(url || '').includes('/summary/')) {
        return new MockResponse({
          indexMap: { p_1: { c_1: { offset: 0, rules: ['r1', 'r2', 'r3', 'r4'] } } }
        }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini', serviceSig: SVC1, configStamp: 'v1' };
      if (msg.type === 'AI_CHAT') return { ok: true, structured: { answers: [{ index: 1, answer: 'Only answer 1' }] } };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, localStore, api } = sb6;
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_61_6' }));
    localStore.setItem('course-v1:Test+T1+2025-stu_61_6-userstate.u1g6', JSON.stringify({
      p_1: { c_1: { 0: { text: 'Only answer 1' } } }
    }));
    const stepEl6 = h('div', { class: 'pclayout--step-1', text: '1/2' });
    const taBox6 = h('div', { class: 'pclayout--main' }, [
      h('textarea', { class: 'writing--textarea' }),
      h('textarea', { class: 'writing--textarea' }),
      h('textarea', { class: 'writing--textarea' }),
      h('textarea', { class: 'writing--textarea' })
    ]);
    doc.body.appendChild(stepEl6);
    doc.body.appendChild(taBox6);
    await api.boot();

    const applyPartialOk = await api.applyAiResultToPage('short_answer', {
      structured: { answers: [{ index: 1, answer: 'Only answer 1' }] }
    }, true);
    assert.strictEqual(applyPartialOk, false, '4 题仅填入 1 题时 applyAiResultToPage 必须暂停提交返回 false');

    const compPartial = await api.completeCurrentPageWithoutFinalSubmit(1, 2);
    assert.strictEqual(compPartial.ok, false, '4 题仅填入 1 题时 completeCurrentPageWithoutFinalSubmit 不得标记完成');

    win.location.hash = '#/course-v1:Test+T1+2025/u1/u1g6/p_2';
    stepEl6.textContent = '2/2';
    const prevCheck6 = await api.probeMultiPagePrevDone(1);
    assert.deepStrictEqual(plain(prevCheck6.missingPages), [1], '局部填入暂停后第 1 页仍必须存在于 missingPages: [1]');
  } finally {
    sb6.cleanup();
  }

  // #7 保留自动空交 0 分连做体验 + 最终明确提醒
  let userstate7 = {};
  const reactProps7 = {
    get userstate() { return userstate7; },
    courseSummary: {
      summary: {
        indexMap: { p_1: { c_1: { offset: 0, rules: ['subjective_with_score'] } } },
        answerList: {}
      }
    },
    courseSummaryActions: { setUserAnswer: () => {} },
    userstateActions: { saveData: (n) => { if (n) userstate7 = n; } }
  };
  let receipts7 = [];
  const sb7 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g7/p_1',
    fetch: async (url) => {
      if (String(url || '').includes('/summary/')) {
        return new MockResponse({
          code: 0,
          summary: { indexMap: { p_1: { c_1: { offset: 0, rules: ['subjective_with_score'] } } } }
        }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: receipts7 };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sb7.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, localStore, api } = sb7;
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_61_7' }));
    const ol7 = h('ol', { class: 'sentencesToRead--wrapper' }, [
      h('li', { class: 'sentencesToRead--item' }, [
        h('span', { class: 'sentencesToRead--score-wrap' }, [h('div', {}, [h('span')])]),
        h('div', { class: 'sentencesToRead--html-view-class', text: 'Practice sentence one.' })
      ])
    ]);
    ol7['__reactInternalInstance$7'] = {
      _currentElement: { _owner: { _instance: { props: reactProps7 }, _currentElement: { _owner: null } } }
    };
    const emptySubmitBtn = h('button', { type: 'button', text: '提交', rect: { left: 200, top: 300, width: 90, height: 34 } });
    emptySubmitBtn.addEventListener('click', () => {
      emptySubmitBtn.remove();
      doc.body.appendChild(h('button', { type: 'button', text: '再做一次' }));
      win.location.hash = '#/course-v1:Test+T1+2025/u1/u1g7/p_1?sequence=review';
    });
    doc.body.appendChild(ol7);
    doc.body.appendChild(emptySubmitBtn);
    await api.boot();

    api.startContinuousRunSession();
    const unlocked7 = await api.enterReviewForOrigAudio(1);
    assert.strictEqual(unlocked7, true, '未解锁复习态自动空交 0 分后应顺利进入复习态');
    assert.strictEqual(api.lastRunAutoEmptySubmitted, true);
    assert.strictEqual(api.continuousAutoEmptySubmitCount, 1);

    // 切回正式答题态完成提交收尾
    const againBtn7 = doc.querySelectorAll('button').find((b) => String(b.textContent || '').includes('再做一次'));
    if (againBtn7) againBtn7.remove();
    win.location.hash = '#/course-v1:Test+T1+2025/u1/u1g7/p_1';
    const finalSubmitBtn = h('button', { type: 'button', text: '提交', rect: { left: 200, top: 300, width: 90, height: 34 } });
    finalSubmitBtn.addEventListener('click', () => {
      finalSubmitBtn.remove();
      doc.body.appendChild(h('button', { type: 'button', text: '再做一次' }));
      doc.body.appendChild(h('div', { class: 'score-banner', text: '本次得分：95' }));
    });
    doc.body.appendChild(finalSubmitBtn);
    receipts7 = [{
      receiptKind: 'submit',
      isSubmitLike: true,
      isSaveLike: true,
      method: 'POST',
      ok: true,
      statusCode: 200,
      path: '/course/api/pc/submit',
      urlPathAndQuery: '/course/api/pc/submit?groupId=u1g7',
      t: Date.now()
    }];
    const finOk7 = await api.finalizeSpeakingRecordMultiPageAndSubmit('clio', {
      secKey: api.getCurSecKey(),
      pageNum: 1,
      texts: ['Practice sentence one.'],
      results: [{ total: 95, accuracy: 95, fluency: 95, completeness: 100, details: [] }],
      audioUrls: ['https://cdn.example.com/q7.mp3'],
      meta: { pageKey: 'p_1', compKey: 'c_1', baseOffset: 0 }
    }, { modeLabel: '抓原音已提交' });
    assert.strictEqual(finOk7, true);
    assert.ok(api.getStepText().includes('自动空交 1 次（0 分正式提交）'), '状态栏必须包含「自动空交 1 次（0 分正式提交）」提醒');
    assert.ok(api.uiMsg.textContent.includes('自动空交 1 次（0 分正式提交）'), 'toast 必须包含「自动空交 1 次（0 分正式提交）」提醒');
    assert.ok(api.uiLogs.textContent.includes('自动空交 1 次（0 分正式提交）'), '日志必须包含「自动空交 1 次（0 分正式提交）」提醒');

    api.stopContinuousRun('连续作答已完成（共处理 1 节）');
    assert.ok(api.getStepText().includes('1 节') && api.getStepText().includes('0 分自动空交'), 'stopContinuousRun 状态栏必须输出含受影响小节数的最终提醒');
    assert.ok(api.uiMsg.textContent.includes('1 节') && api.uiMsg.textContent.includes('0 分自动空交'), 'stopContinuousRun toast 必须输出含受影响小节数的最终提醒');
    assert.ok(api.uiLogs.textContent.includes('1 节') && api.uiLogs.textContent.includes('0 分自动空交'), 'stopContinuousRun 日志必须输出含受影响小节数的最终提醒');
  } finally {
    sb7.cleanup();
  }
});

// 62. 精度与稳健性：简答题图指纹与口语时长哈希、单选短选项与大小写、重扫保旧分、分页/目录隔离、切页回执隔离、报错气泡与旧版迁移、显隐扫描、14条历史6块淘汰
test('62.accuracy_progress_nav_dialog_error_idle_and_history_truncation', async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SVC = 'svc:' + 'b'.repeat(64);

  // #8 简答题图指纹与跨节禁用 + 口语时长同页哈希
  const sb8 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini', serviceSig: SVC, configStamp: 'v1' };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, localStore, api } = sb8;
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_62_8' }));
    const img8 = h('img', { src: 'https://cdn.example.com/red.png', width: '120', height: '80' });
    const saWrap8 = h('div', { class: 'pclayout--main' }, [
      h('div', { class: 'writing--left', text: 'Describe the route shown in the map.' }),
      img8,
      h('textarea', { class: 'writing--textarea' })
    ]);
    doc.body.appendChild(saWrap8);
    await api.boot();
    await sleep(30);

    const pRed = api.extractPageForAi('short_answer');
    const hRed = api.buildAiContentHash('short_answer', pRed);
    assert.strictEqual(pRed.hasUnverifiedMedia, true);
    api.setCachedAiEntry(api.getCurSecKey() + '|short_answer|main', {
      res: { structured: { answers: [{ index: 1, answer: 'Take red route.' }] } },
      pageKind: 'short_answer',
      hasUnverifiedMedia: true,
      contentHash: hRed
    });

    win.location.hash = '#/course-v1:Test+T1+2025/u1/u1g2/p_1';
    img8.src = 'https://cdn.example.com/blue.png';
    const pBlue = api.extractPageForAi('short_answer');
    const hBlue = api.buildAiContentHash('short_answer', pBlue);
    assert.notStrictEqual(hRed, hBlue, '挂不同说明图的相同文案简答题必须生成不同 contentHash');

    // 同为无说明图时即使图片 URL 完全相同也禁止跨节缓存复用
    img8.src = 'https://cdn.example.com/red.png';
    assert.strictEqual(api.getCachedAiEntry(api.getCurSecKey(), 'short_answer'), null, '无说明图简答题禁止跨节缓存复用');

    // 口语时长同页哈希：00:00 / 00:30 变为 00:00 / 02:00 后不得命中旧 30 秒草稿
    saWrap8.remove();
    win.location.hash = '#/course-v1:Test+T1+2025/u1/u1g3/p_1';
    const timerEl8 = h('div', { class: 'record-timer', text: '00:00 / 00:30' });
    const spkWrap8 = h('div', { class: 'individual-presentation' }, [
      h('div', { class: 'individual-presentation--_text', text: 'Talk about your hometown.' }),
      timerEl8
    ]);
    doc.body.appendChild(spkWrap8);
    const p30 = api.extractPageForAi('speaking_open');
    assert.strictEqual(p30.maxRecordSeconds, 30);
    const h30 = api.buildAiContentHash('speaking_open', p30);
    api.setCachedAiEntry(api.getCurSecKey() + '|speaking_open|main', {
      res: { structured: { answer: 'Short 30s draft.' } },
      pageKind: 'speaking_open',
      question: p30.question,
      contentHash: h30
    });
    assert.ok(api.getCachedAiEntry(api.getCurSecKey(), 'speaking_open'), '30 秒状态下应命中对应缓存');
    timerEl8.textContent = '00:00 / 02:00';
    assert.strictEqual(api.getCachedAiEntry(api.getCurSecKey(), 'speaking_open'), null, '录音时长由 00:30 变为 02:00 后同页不得命中旧 30 秒草稿');
  } finally {
    sb8.cleanup();
  }

  // #9 单选短选项 / 大小写核验 + 隐藏题干过滤
  const bg9 = loadBackgroundSandbox();
  assert.strictEqual(
    bg9.exportsObj.validateObjectiveChoiceEntry('A. 2', { options: ['A. 1', 'B. 2'] }, 1).valid,
    false,
    '短选项 A. 1 / B. 2 时模型返回 A. 2 必须判冲突'
  );
  assert.strictEqual(
    bg9.exportsObj.validateObjectiveChoiceEntry('A. us', { options: ['A. US', 'B. us'] }, 1).valid,
    false,
    '大小写变体选项 A. US / B. us 时模型返回 A. us 必须判冲突'
  );
  assert.strictEqual(
    bg9.exportsObj.validateObjectiveChoiceEntry('A. US', { options: ['A. US', 'B. us'] }, 1).valid,
    true,
    '大小写变体选项 A. US / B. us 时返回精确匹配的 A. US 应通过'
  );
  assert.strictEqual(
    bg9.exportsObj.validateObjectiveChoiceEntry('A. apple', { options: ['A. Apple', 'B. Banana'] }, 1).valid,
    true,
    '普通大小写差异 A. Apple / B. Banana 仍应接受 A. apple'
  );

  const sb9 = loadContentSandbox({ fastTimers: true, hash: '#/course-v1:Test+T1+2025/u1/u1g9/p_1' });
  try {
    const { h, doc, api } = sb9;
    const scEl9 = h('div', { class: 'questions--question single-choice--wrap' }, [
      h('div', { class: 'single-choice--stem' }, [
        h('span', { text: 'Choose the right word.' }),
        h('span', { style: { display: 'none' }, text: 'hidden hint' })
      ]),
      h('div', { class: 'single-choice--options' }, [
        h('div', { class: 'single-choice--option', text: 'A. yes' }),
        h('div', { class: 'single-choice--option', text: 'B. no' })
      ])
    ]);
    doc.body.appendChild(scEl9);
    await api.boot();
    const ext9 = api.extractPageForAi('objective_choice');
    assert.strictEqual(ext9.items.length, 1);
    assert.ok(ext9.items[0].stem.includes('Choose the right word.'));
    assert.strictEqual(ext9.items[0].stem.includes('hidden hint'), false, 'extractPageForAi 必须过滤题干内隐藏文本 hidden hint');
  } finally {
    sb9.cleanup();
  }

  // #10 课程进度全量重扫保旧分防覆盖 + 中途取消保留未扫章节已核实旧分
  let scanPhase10 = 'fail503';
  let cancelCb10 = null;
  const sb10 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
    fetch: async (url) => {
      const u = String(url || '');
      if (u.includes('/course/api/course/')) {
        const leaves = scanPhase10 === 'fail503'
          ? [
              { id: 'u1g1', name: 'Task 1' },
              { id: 'u1g2', name: 'Task 2' }
            ]
          : [
              { id: 'u1g1', name: 'Task 1' },
              { id: 'u1g2', name: 'Task 2' },
              { id: 'u1g3', name: 'Task 3' },
              { id: 'u1g4', name: 'Task 4' },
              { id: 'u1g5', name: 'Task 5' },
              { id: 'u1g6', name: 'Task 6' }
            ];
        return new MockResponse({
          course: {
            units: [{
              id: 'u1',
              name: 'Unit 1',
              children: [{ id: 'sec1', name: 'Sec 1', children: leaves }]
            }]
          }
        }, { status: 200 });
      }
      if (u.includes('/progress/v2/')) {
        if (scanPhase10 === 'cancelBatch2' && u.includes('u1g5') && cancelCb10) {
          cancelCb10();
        }
        return new MockResponse({}, { status: 503 });
      }
      return new MockResponse({}, { status: 404 });
    }
  });
  try {
    const { localStore, api } = sb10;
    localStore.setItem('open_id', 'oid_62_10');
    await api.boot();
    const initTs10 = Date.now() - 20000;
    api.writeCourseScanCache({
      course: 'course-v1:Test+T1+2025',
      ts: initTs10,
      source: 'server',
      items: [
        { leaf: 'u1g1', unitTitle: 'Unit 1', title: 'Task 1', done: true, score: 94, lastVerifiedAt: initTs10 },
        { leaf: 'u1g2', unitTitle: 'Unit 1', title: 'Task 2', done: true, score: 85, lastVerifiedAt: initTs10 }
      ]
    });
    await api.runCourseProgressScan();
    const after503 = api.readCourseScanCache('course-v1:Test+T1+2025');
    const g1After503 = after503.items.find((x) => x.leaf === 'u1g1');
    assert.strictEqual(g1After503.score, 94, 'HTTP 503 重扫时必须完整保留 94 分');
    assert.strictEqual(g1After503.lastVerifiedAt, initTs10, 'HTTP 503 重扫时必须保留原 lastVerifiedAt');
    assert.strictEqual(g1After503.staleUnverified, true, 'HTTP 503 重扫时必须标 staleUnverified=true');

    // 中途取消多节扫描时，未扫章节的既有已核实分数绝不清空
    scanPhase10 = 'cancelBatch2';
    cancelCb10 = () => api.cancelCourseScanForTest();
    api.writeCourseScanCache({
      course: 'course-v1:Test+T1+2025',
      ts: initTs10,
      source: 'server',
      items: [
        { leaf: 'u1g1', unitTitle: 'Unit 1', title: 'Task 1', done: true, score: 94, lastVerifiedAt: initTs10 },
        { leaf: 'u1g5', unitTitle: 'Unit 1', title: 'Task 5', done: true, score: 91, lastVerifiedAt: initTs10 },
        { leaf: 'u1g6', unitTitle: 'Unit 1', title: 'Task 6', done: true, score: 93, lastVerifiedAt: initTs10 }
      ]
    });
    const cancelRes = await api.runCourseProgressScan();
    assert.strictEqual(cancelRes, null, '中途取消时 runCourseProgressScan 应返回 null');
    const afterCancel = api.readCourseScanCache('course-v1:Test+T1+2025');
    const g5AfterCancel = afterCancel.items.find((x) => x.leaf === 'u1g5');
    const g6AfterCancel = afterCancel.items.find((x) => x.leaf === 'u1g6');
    assert.strictEqual(g5AfterCancel.score, 91);
    assert.strictEqual(g5AfterCancel.lastVerifiedAt, initTs10);
    assert.strictEqual(g6AfterCancel.score, 93);
    assert.strictEqual(g6AfterCancel.lastVerifiedAt, initTs10);
  } finally {
    sb10.cleanup();
  }

  // #11 分页排除侧栏 & 目录防隐藏旧课抢占
  const sb11 = loadContentSandbox({ fastTimers: true, hash: '#/course-v1:Test+CUR+2025/u1/u1g1/p_1' });
  try {
    const { h, doc, api } = sb11;
    const side11 = h('aside', { class: 'menuline' }, [
      h('div', { class: 'pagination', text: '4/12' }),
      h('a', { href: '#/course-v1:Test+OLD+2024/u1/u1g1/p_1', style: { display: 'none' }, text: 'Old Hidden Leaf' }),
      h('a', { href: '#/course-v1:Test+OLD+2024/u1/u1g1/p_1', text: 'Old Visible Leaf' }),
      h('a', { href: '#/course-v1:Test+CUR+2025/u1/u1g1/p_1', text: 'Current Task 1' }),
      h('a', { href: '#/course-v1:Test+CUR+2025/u1/u1g2/p_1', text: 'Current Task 2' }),
      h('a', { href: '#/course-v1:Test+CUR+2025/u1/u1g3/p_1', hidden: true, text: 'Hidden Current Task 3' })
    ]);
    const main11 = h('div', { class: 'pclayout--main' }, [
      h('div', { class: 'pclayout--step-1', text: '1/2' })
    ]);
    doc.body.appendChild(side11);
    doc.body.appendChild(main11);
    await api.boot();

    assert.strictEqual(api.readPageStepInfo(), '1/2', 'readPageStepInfo 必须排除侧栏 .menuline/aside 中的 4/12 并准确返回主区 1/2');
    const tree11 = api.probeCourseTreeFromDom();
    assert.deepStrictEqual(
      plain(tree11.map((x) => ({ leaf: x.leaf, title: x.title }))),
      [
        { leaf: 'u1g1', title: 'Current Task 1' },
        { leaf: 'u1g2', title: 'Current Task 2' }
      ],
      'probeCourseTreeFromDom 必须忽略隐藏节点与旧课程节点，仅保留当前课程可见节点'
    );
  } finally {
    sb11.cleanup();
  }

  // #12 切页迟到回执不写错页 & 弹窗「确定」防误点
  let receiptAction12 = 'switch';
  let sb12Ref = null;
  const sb12 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini', serviceSig: SVC, configStamp: 'v1' };
      if (msg.type === 'GET_SUBMIT_RECEIPT') {
        if (receiptAction12 === 'switch') {
          sb12Ref.win.location.hash = '#/course-v1:Test+T1+2025/u1/u1g2/p_1';
        } else if (receiptAction12 === 'abort') {
          sb12Ref.api.setAbortedForTest(true);
        }
        return {
          ok: true,
          receipts: [{
            receiptKind: 'submit',
            isSubmitLike: true,
            isSaveLike: true,
            method: 'POST',
            ok: true,
            statusCode: 200,
            path: '/course/api/pc/submit',
            urlPathAndQuery: '/course/api/pc/submit',
            t: Date.now()
          }]
        };
      }
      return { ok: true };
    }
  });
  sb12Ref = sb12;
  try {
    const { h, doc, win, localStore, api } = sb12;
    await api.boot();
    const sbtn12 = h('button', { type: 'button', text: '提交' });
    doc.body.appendChild(sbtn12);

    assert.strictEqual(await api.submitAiPage(sbtn12, 'objective_choice'), false, '等待回执期间切页后迟到 200 回执必须返回 false');
    assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null, '切页迟到回执绝不能写入新页面或旧页面的 unipusHelperLastSubmitMap');

    // abort 场景同样不写盘
    win.location.hash = '#/course-v1:Test+T1+2025/u1/u1g1/p_1';
    receiptAction12 = 'abort';
    assert.strictEqual(await api.submitAiPage(sbtn12, 'objective_choice'), false, '等待回执期间置 aborted 后迟到 200 回执必须返回 false');
    assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null);
    api.setAbortedForTest(false);

    // 无弹窗页面的普通表单按钮「确定」绝不被 closeDialogs 误点
    let formConfirmClicks12 = 0;
    const formConfirmBtn = h('button', { type: 'button', text: '确定', rect: { left: 160, top: 200, width: 80, height: 32 } });
    formConfirmBtn.addEventListener('click', () => { formConfirmClicks12++; });
    doc.body.appendChild(h('form', {}, [
      h('label', { text: '修改昵称' }),
      h('input', { type: 'text', value: 'Alice' }),
      formConfirmBtn
    ]));
    await api.closeDialogs();
    assert.strictEqual(formConfirmClicks12, 0, '无弹窗页面的普通表单「确定」按钮绝不能被 closeDialogs 误点');
  } finally {
    sb12.cleanup();
  }

  // #13 聊天报错气泡保留 & 旧版迁移先写后删
  let saveArchiveShouldFail13 = true;
  const sb13 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g13/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false, model: '', serviceSig: '', configStamp: 'unconfigured' };
      if (msg.type === 'SAVE_ARCHIVE_DATA') {
        return saveArchiveShouldFail13 ? { ok: false, err: 'mock-save-fail' } : { ok: true, epoch: 1 };
      }
      return { ok: true };
    }
  });
  try {
    const { localStore, api } = sb13;
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_62_13' }));
    await api.boot();

    await api.sendAiFreeChat('hi');
    assert.ok(api.aiChatMessages.some((m) => m.isError && m.code === 'NO_CONFIG'), '未配置 AI 时发送提问必须在 aiChatMessages 保留 NO_CONFIG 错误气泡');
    assert.strictEqual(api.uiAiChatMsgs.querySelector('.uh-chat-empty'), null, '保留报错气泡后不得退回欢迎页');
    const goCfgBtn13 = api.uiAiChatMsgs.querySelectorAll('button').find((b) => String(b.textContent || '').trim() === '去配置 AI');
    assert.ok(goCfgBtn13, '报错气泡下必须渲染「去配置 AI」按钮');

    // 旧版迁移先写后删
    const legacyPayload13 = JSON.stringify([{
      role: 'user',
      content: 'legacy chat msg',
      serviceSig: SVC,
      accountSig: 'uid:stu_62_13',
      ts: Date.now() - 1000
    }]);
    localStore.setItem('unipusHelperAiChat_v1', legacyPayload13);
    saveArchiveShouldFail13 = true;
    api.hydrateAiChatHistory(true);
    await sleep(40);
    assert.strictEqual(localStore.getItem('unipusHelperAiChat_v1'), legacyPayload13, '后台 SAVE_ARCHIVE_DATA 失败时必须完整保留旧版 localStorage 原件');

    saveArchiveShouldFail13 = false;
    api.hydrateAiChatHistory(true);
    await sleep(40);
    assert.strictEqual(localStore.getItem('unipusHelperAiChat_v1'), null, '后台 SAVE_ARCHIVE_DATA 成功后必须安全清理旧版 localStorage 原件');
  } finally {
    sb13.cleanup();
  }

  // #14 隐藏面板暂停空闲扫描 + 唤出时刷新
  const sb14 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g14/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini', serviceSig: SVC, configStamp: 'v1' };
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sb14;
    const spk14 = h('div', { class: 'individual-presentation' }, [
      h('div', { class: 'individual-presentation--_text', text: 'Topic before hide.' })
    ]);
    doc.body.appendChild(spk14);
    await api.boot();
    await sleep(30);
    assert.ok(api.uiProfileTxt.textContent.includes('自由口语'));

    api.setUserHidden(true);
    assert.strictEqual(api.isPanelHiddenForIdleScan(), true, 'userHidden=true 时 isPanelHiddenForIdleScan 必须返回 true');
    api.setUserHidden(false);
    api.uiBox.style.display = 'none';
    assert.strictEqual(api.isPanelHiddenForIdleScan(), true, 'uiBox.style.display=none 时 isPanelHiddenForIdleScan 必须返回 true');
    api.setLastWatchKeyForTest('stale-watch-key');

    // 隐藏期间替换题型为客观选择题
    spk14.remove();
    doc.body.appendChild(h('div', { class: 'questions--question single-choice--wrap' }, [
      h('div', { class: 'single-choice--stem', text: 'Question after hide?' }),
      h('div', { class: 'single-choice--options' }, [
        h('div', { class: 'single-choice--option', text: 'A. Alpha' }),
        h('div', { class: 'single-choice--option', text: 'B. Beta' })
      ])
    ]));

    sb14.emitRuntimeMessage({ type: 'TOGGLE_PANEL' });
    assert.strictEqual(api.userHidden, false);
    assert.notStrictEqual(api.uiBox.style.display, 'none');
    assert.strictEqual(api.isPanelHiddenForIdleScan(), false);
    assert.strictEqual(api.lastWatchKey, '', 'TOGGLE_PANEL 唤出显示时必须重置 lastWatchKey');
    assert.ok(api.uiProfileTxt.textContent.includes('客观单选题'), '唤出显示面板时必须立即刷新界面题型与状态');
  } finally {
    sb14.cleanup();
  }

  // #15 取消前端 12 条滑动截断，验证连续 14 条历史走后台 12/6 块级淘汰
  const capturedBodies15 = [];
  const bg15 = loadBackgroundSandbox({
    grantedOrigins: ['https://api.openai.com/*'],
    fetch: async (_url, init) => {
      capturedBodies15.push(JSON.parse((init && init.body) || '{}'));
      return new MockResponse({ choices: [{ message: { content: 'answer-15' } }] });
    }
  });
  await bg15.exportsObj.saveOnboardState({ ack: true, guide: true });
  await bg15.exportsObj.saveAiConfig({
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: 'sk-test-62-15',
    personaMode: 'off'
  });
  const sentAiChats15 = [];
  const sb15 = loadContentSandbox({
    fastTimers: true,
    fastTimerCapMs: 50,
    hash: '#/course-v1:Test+T1+2025/u1/u1g15/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg && msg.type === 'AI_CHAT') sentAiChats15.push(plain(msg));
      return new Promise((resolve) => {
        bg15.listeners.onMessage(msg, { id: 'ext-test-id', tab: { id: 15, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' }, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html', frameId: 0, origin: 'https://ucontent.unipus.cn' }, resolve);
      });
    }
  });
  try {
    const { localStore, api } = sb15;
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_62_15' }));
    await api.boot();
    await sleep(80);
    const svc15 = api.aiConfigState.serviceSig;
    const acct15 = api.getActiveChatAccountSig();
    const baseTs15 = Date.now() - 30000;
    const hist14 = [];
    for (let i = 1; i <= 14; i++) {
      hist14.push({
        id: 'h-' + i,
        ts: baseTs15 + i * 100,
        role: i % 2 === 1 ? 'user' : 'assistant',
        content: 'msg-' + i,
        chatRoleMode: 'tutor',
        serviceSig: svc15,
        accountSig: acct15
      });
    }
    api.setAiChatMessagesForTest(hist14);
    await api.sendAiFreeChat('question-15');

    assert.strictEqual(sentAiChats15.length, 1);
    assert.strictEqual(sentAiChats15[0].payload.history.length, 14, '前端不得预先将 14 条历史截成 12 条');
    assert.strictEqual(capturedBodies15.length, 1);
    const finalMsgs15 = capturedBodies15[0].messages;
    assert.strictEqual(finalMsgs15.length, 10, '后台 buildAiMessages 必须按 6 条整块淘汰头 6 条后保留 system + 8 条历史 + 新提问共 10 条');
    assert.strictEqual(finalMsgs15[0].role, 'system');
    assert.deepStrictEqual(
      finalMsgs15.slice(1, 9).map((m) => m.content),
      ['msg-7', 'msg-8', 'msg-9', 'msg-10', 'msg-11', 'msg-12', 'msg-13', 'msg-14'],
      '必须精准淘汰头 6 条并保留第 7-14 条历史'
    );
    assert.ok(finalMsgs15[9].role === 'user' && finalMsgs15[9].content.includes('question-15'));
  } finally {
    sb15.cleanup();
  }
});

// 63. v3.5.3 实机回归：双 React 15 侧栏污染 + setState 丢失 updater 静默失效自愈，以及报错弹窗高 DPI/底边 OK 原生回退关闭
test('63.v353_live_submitv3_direct_patch_and_err_modal_ok_fallback', async () => {
  // 1) 实机双 React 15 DOM 结构 + 300+ 侧栏干扰节点 + setState 空操作（ReactNoopUpdateQueue）直写兜底：
  const liveProgressUrls = [];
  let liveSubmitPosted = false;
  const sbLive = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u6/u6g234/oral_presentation',
    fetch: async (url) => {
      const u = String(url || '');
      if (u.includes('/progress/v2/')) {
        liveProgressUrls.push(u);
        return new MockResponse({
          code: 0,
          success: true,
          data: {
            state: { state: 1, pass: 0 },
            strategy: { record_max_submit: true, record_every_submit: true },
            flowStrategy: { required: true },
            first_pass: null,
            last_pass: null
          },
          msg: '成功'
        }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_SUBMIT_RECEIPT') {
        return liveSubmitPosted
          ? { ok: true, receipts: [mockFinalSubmitReceipt(msg.t, { path: '/course/api/v3/submit/course-v1:Test+T1+2025/u6g234/' })] }
          : { ok: true, receipts: [] };
      }
      if (msg.type === 'CDP_CLICK') return { ok: false, err: 'debugger-occupied' };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbLive.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, api } = sbLive;
    const reduxStateLive = { userstate: {} };
    const reduxStoreLive = {
      getState: () => reduxStateLive,
      dispatch: (act) => {
        if (act && act.type === 'USERSTATE_INIT_VERSION') {
          const g = String(act.groupId || '');
          reduxStateLive.userstate[g] = Object.assign({}, reduxStateLive.userstate[g] || {}, { version: act.version });
        }
        return act;
      }
    };

    // 构造 320 个前置侧栏与头部干扰节点，复现旧 240 节点广搜配额被侧栏 _hostParent/_renderedChildren 耗尽的场景
    const sidebarWrap = h('div', { class: 'sidebar-noise-wrap' });
    const sidebarChildMap = Object.create(null);
    const sidebarHostInst = {
      _currentElement: { _owner: null },
      _renderedChildren: sidebarChildMap
    };
    sidebarWrap['__reactInternalInstance$live'] = sidebarHostInst;
    for (let si = 0; si < 320; si++) {
      const sbBtn = h('button', { type: 'button', class: 'ant-btn ant-btn-primary', text: '章节 ' + si });
      const sbLeafInst = { _currentElement: { _owner: null }, _hostParent: sidebarHostInst };
      sbBtn['__reactInternalInstance$live'] = sbLeafInst;
      sidebarChildMap['.' + si] = sbLeafInst;
      sidebarWrap.appendChild(sbBtn);
    }
    doc.body.appendChild(sidebarWrap);

    let forceUpdateCalls = 0;
    let setStateCalls = 0;
    const submitV3Live = {
      props: { courseId: 'course-v1:Test+T1+2025', groupId: 'u6g234', store: reduxStoreLive },
      state: { state: null, strategy: null, loading: true },
      loadCalls: 0,
      updateCalls: 0,
      setState() {
        // 模拟双 React 15 实例丢失 updater（ReactNoopUpdateQueue）：完全不修改 this.state
        setStateCalls++;
      },
      forceUpdate() {
        forceUpdateCalls++;
      },
      loadFirstPassInfo() { this.loadCalls++; },
      updateFlowState(isErr, flowData, msg) {
        this.updateCalls++;
        void flowData.first_pass.score_pct;
        this.setState(Object.assign({}, flowData, { msg: msg, error: isErr, loading: false }));
      }
    };

    const spanLive = h('span', { text: '提 交', rect: { left: 264, top: 344, width: 80, height: 26 } });
    const btnLive = h('button', {
      type: 'button',
      class: 'ant-btn dragon-btn-huge ant-btn-primary',
      rect: { left: 260, top: 340, width: 88, height: 34 }
    }, [spanLive]);
    const wrapLive = h('div', { rect: { left: 250, top: 335, width: 108, height: 44 } }, [btnLive]);
    const scLive = h('div', {
      class: 'pclayout--submitContainer-3wB2J',
      rect: { left: 240, top: 330, width: 128, height: 54 }
    }, [wrapLive]);

    // 精确复刻真实 Edge 控制台诊断树：sc._renderedChildren['.0']._instance = SubmitV3，wrap/btn 的 _owner 为 null 且指向 _hostParent
    const scInstLive = {
      _currentElement: { _owner: { _instance: { constructor: { name: 'PCLayoutVertical' } }, _currentElement: { _owner: null } } },
      _hostParent: sidebarHostInst,
      _renderedChildren: {
        '.0': {
          _instance: submitV3Live,
          _renderedComponent: { tag: 'div' }
        }
      }
    };
    const wrapInstLive = {
      _currentElement: { _owner: null },
      _hostParent: scInstLive,
      _renderedChildren: { '.0': { _instance: { constructor: { name: 's' } }, _renderedComponent: { _instance: { constructor: { name: 'n' } } } } }
    };
    const btnInstLive = {
      _currentElement: { _owner: null },
      _hostParent: wrapInstLive,
      _renderedChildren: { '.1:$.0': { tag: 'span' } }
    };
    scLive['__reactInternalInstance$live'] = scInstLive;
    wrapLive['__reactInternalInstance$live'] = wrapInstLive;
    btnLive['__reactInternalInstance$live'] = btnInstLive;

    let sawLiveErrModal = false;
    btnLive.addEventListener('click', () => {
      if (!submitV3Live.state || !submitV3Live.state.state) {
        sawLiveErrModal = true;
        doc.body.appendChild(h('div', { class: 'ant-modal ant-modal-confirm ant-modal-confirm-warning' }, [
          h('div', { class: 'ant-modal-confirm-content', text: '糟糕，网络不太好>_<' })
        ]));
        return;
      }
      liveSubmitPosted = true;
      scLive.remove();
      doc.body.appendChild(h('button', { type: 'button', text: '再做一次', rect: { left: 320, top: 340, width: 92, height: 34 } }));
    });

    doc.body.appendChild(h('div', { class: 'individual-presentation oral_presentation' }, [
      h('div', { class: 'individual-presentation--_text', text: 'Describe an adventurous friend.' })
    ]));
    doc.body.appendChild(scLive);

    await api.boot();

    const healResLive = await api.ensureUnipusSubmitStateReady(btnLive, false);
    assert.deepStrictEqual(plain(healResLive), { ok: true, ready: true, needed: true, via: 'api' }, '两阶段查找+直写兜底必须跳过 320 个侧栏节点命中 sc._renderedChildren 并完成自愈');
    assert.strictEqual(liveProgressUrls.length, 1);
    assert.ok(setStateCalls >= 2, '应先正常尝试 updateFlowState 与 setState');
    assert.strictEqual(forceUpdateCalls, 1, 'setState 静默失效触发直写兜底后应调用 forceUpdate');
    assert.deepStrictEqual(plain(submitV3Live.state.state), { state: 1, pass: 0 }, '直写兜底必须写入真实 state.state');
    assert.deepStrictEqual(plain(submitV3Live.state.strategy), { record_max_submit: true, record_every_submit: true });
    assert.deepStrictEqual(plain(submitV3Live.state.flowStrategy), { required: true });
    assert.deepStrictEqual(plain(submitV3Live.state.first_pass), { score_pct: null, datetime: null });
    assert.deepStrictEqual(plain(submitV3Live.state.last_pass), { state: 1, pass: 0 });
    assert.strictEqual(submitV3Live.state.loading, false);
    assert.strictEqual(submitV3Live._groupId, 'u6g234');
    assert.ok(/^\d{10,}$/.test(String(reduxStateLive.userstate.u6g234.version || '')), '应初始化 Redux userstate version');

    const logsLive = api.readPersistedLogs(false).map((it) => String((it && it.text) || ''));
    assert.ok(
      logsLive.some((t) => t.includes('SubmitV3 状态自愈完成') && t.includes('direct-patch')),
      '日志中必须记录 direct-patch 自愈成功信息：' + JSON.stringify(logsLive.slice(0, 5))
    );

    const submitOkLive = await api.submitAiPage(btnLive, 'speaking_open');
    assert.strictEqual(submitOkLive, true, '直写兜底生效后 submitAiPage 应一次提交成功');
    assert.strictEqual(sawLiveErrModal, false, '提交时不得再弹出「糟糕，网络不太好>_<」');

    // 验证当组件 state 属性不可写（只读 getter 无法落盘）时，严禁虚报 applied/ready
    const lockedV3 = {
      props: { courseId: 'course-v1:Test+T1+2025', groupId: 'u6g234' },
      loadFirstPassInfo() {},
      updateFlowState() {}
    };
    Object.defineProperty(lockedV3, 'state', {
      get: () => ({ state: null }),
      set() {},
      configurable: true
    });
    const frozenSc = h('div', { class: 'pclayout--submitContainer-frozen' }, [
      h('button', { type: 'button', text: '提 交', rect: { left: 260, top: 340, width: 88, height: 34 } })
    ]);
    frozenSc['__reactInternalInstance$frozen'] = { _renderedChildren: { '.0': { _instance: lockedV3 } } };
    doc.body.appendChild(frozenSc);
    const frozenHeal = await api.ensureUnipusSubmitStateReady(frozenSc.firstChild, true);
    assert.deepStrictEqual(plain(frozenHeal), { ok: false, ready: false, needed: true, reason: 'state-still-empty' }, 'state 只读无法实际写入时必须诚实返回 ready: false 与 reason: state-still-empty');
    const logsFrozen = api.readPersistedLogs(false).map((it) => String((it && it.text) || ''));
    assert.ok(
      logsFrozen.some((t) => t.includes('SubmitV3 状态自愈失败：state-still-empty')),
      '自愈未落盘时必须记录脱敏失败原因 state-still-empty'
    );
    frozenSc.remove();

    // 2) 高 DPI / 低视口高度下报错弹窗 OK 按钮（top: 639, innerHeight: 660）+ 无 CDP/合成点击未消窗原生 .click() 回退：
    win.innerHeight = 660; // 使 window.innerHeight - 40 = 620 < 639，确保校验放宽规则
    let nativeErrOkCalls = 0;
    const okBtnLow = h('button', {
      type: 'button',
      class: 'ant-btn ant-btn-primary',
      text: 'OK',
      rect: { left: 520, top: 639, width: 50, height: 32 }
    });
    // 故意让 dispatchEvent（syntheticClick）失效、且本沙箱 CDP_CLICK 返回 err，仅原生 click() 会真正关闭弹窗
    okBtnLow.dispatchEvent = function () { return true; };
    const modalLow = h('div', { class: 'ant-modal-root' }, [
      h('div', { class: 'ant-modal-wrap', role: 'dialog' }, [
        h('div', { class: 'ant-modal ant-modal-confirm ant-modal-confirm-warning', role: 'document' }, [
          h('div', { class: 'ant-modal-confirm-body' }, [
            h('div', { class: 'ant-modal-confirm-content', text: '糟糕，网络不太好>_<' })
          ]),
          h('div', { class: 'ant-modal-confirm-btns' }, [okBtnLow])
        ])
      ])
    ]);
    okBtnLow.click = function () {
      nativeErrOkCalls++;
      modalLow.remove();
    };
    doc.body.appendChild(modalLow);

    // 对照组：普通非错误弹窗底边 button（无 .ant-modal-confirm-*）仍受 innerHeight - 40 边界保护，不会被误点
    let nonErrConfirmClicks = 0;
    const normalConfirmBtn = h('button', {
      type: 'button',
      class: 'ant-btn ant-btn-primary',
      text: '确定',
      rect: { left: 520, top: 639, width: 60, height: 32 }
    });
    normalConfirmBtn.click = function () { nonErrConfirmClicks++; };
    normalConfirmBtn.addEventListener('click', () => { nonErrConfirmClicks++; });
    const normalModalLow = h('div', { class: 'ant-modal-wrap', role: 'dialog' }, [
      h('div', { class: 'ant-modal' }, [normalConfirmBtn])
    ]);
    doc.body.appendChild(normalModalLow);

    await api.closeDialogs();
    assert.strictEqual(nativeErrOkCalls, 1, 'top=639 超出 innerHeight-40 且 CDP/dispatchEvent 均未消窗时，closeDialogs 必须命中 .ant-modal-confirm-warning 并调用原生 b.click()');
    assert.strictEqual(doc.body.contains(modalLow), false, '调用原生 b.click() 后报错弹窗必须从 DOM 移除');
    assert.strictEqual(nonErrConfirmClicks, 0, '非报错弹窗的底边越界确定按钮仍应保留视口保护不被误触');
  } finally {
    sbLive.cleanup();
  }

  // 3) 提交前门禁精确分流三场景：SubmitV3 探测失败拦停、React 已挂载却未找到实例拦停、非 SubmitV3 普通页正常放行
  // 3a) SubmitV3 DOM（dragon-btn-huge/submitContainer）下 EVAL 探测失败 -> 零点击直接停在待核对并记原因
  const sbGateEvalFail = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u6/u6g234/oral_presentation',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'EVAL') return { ok: false, err: 'debugger-eval-blocked' };
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sbGateEvalFail;
    let evalFailClicks = 0;
    const evalFailBtn = h('button', {
      type: 'button',
      class: 'ant-btn dragon-btn-huge ant-btn-primary',
      text: '提 交',
      rect: { left: 260, top: 340, width: 88, height: 34 }
    });
    evalFailBtn.addEventListener('click', () => { evalFailClicks++; });
    doc.body.appendChild(h('div', { class: 'pclayout--submitContainer-3wB2J' }, [evalFailBtn]));
    await api.boot();

    const evalProbe = await api.ensureUnipusSubmitStateReady(evalFailBtn, false);
    assert.strictEqual(evalProbe.ok, false);
    assert.strictEqual(evalProbe.ready, false);
    assert.strictEqual(evalProbe.needed, true);
    assert.ok(String(evalProbe.reason || '').includes('eval-failed'), '探测失败应透传具体 reason：' + JSON.stringify(evalProbe));

    const aiGateOk = await api.submitAiPage(evalFailBtn, 'speaking_open');
    assert.strictEqual(aiGateOk, false, 'SubmitV3 DOM 下探测失败时 submitAiPage 必须返回 false');
    assert.strictEqual(evalFailClicks, 0, 'SubmitV3 DOM 下探测失败绝不能继续点提交');
    assert.ok(api.getStepText().includes('待核对') && api.getStepText().includes('eval-failed'));

    const basicGateOk = await api.submitAndEnterDetail(evalFailBtn);
    assert.strictEqual(basicGateOk, false, 'SubmitV3 DOM 下探测失败时 submitAndEnterDetail 必须返回 false');
    assert.strictEqual(evalFailClicks, 0, 'SubmitV3 DOM 下探测失败基础模式绝不能继续点提交');
    const logsGateA = api.readPersistedLogs(false).map((it) => String((it && it.text) || ''));
    assert.ok(logsGateA.some((t) => t.includes('SubmitV3 探测失败') && t.includes('eval-failed')), '日志须记录探测失败原因');
  } finally {
    sbGateEvalFail.cleanup();
  }

  // 3b) 已挂载 React 的 SubmitV3 DOM 却未找到实例（hasSubmitDom: true, hasSubmitReact: true, found: false）-> 零点击停待核对
  // 3c) 普通非 SubmitV3 页面（无 dragon-btn-huge / submitContainer 且未挂载 SubmitV3）-> 正常放行提交不被误杀
  let gateReceipts = [];
  const sbGateReactSplit = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: gateReceipts };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbGateReactSplit.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sbGateReactSplit;
    let missInstClicks = 0;
    const missBtn = h('button', {
      type: 'button',
      class: 'ant-btn dragon-btn-huge ant-btn-primary',
      text: '提 交',
      rect: { left: 260, top: 340, width: 88, height: 34 }
    });
    missBtn.addEventListener('click', () => { missInstClicks++; });
    const missSc = h('div', { class: 'pclayout--submitContainer-3wB2J' }, [missBtn]);
    // 挂上 React 内部键，但内部不包含任何 SubmitV3 实例
    missSc['__reactInternalInstance$empty'] = { _currentElement: { _owner: null }, _renderedChildren: { '.0': { _instance: { state: {} } } } };
    doc.body.appendChild(missSc);
    await api.boot();

    const notFoundRes = await api.ensureUnipusSubmitStateReady(missBtn, false);
    assert.deepStrictEqual(plain(notFoundRes), { ok: false, ready: false, needed: true, reason: 'not-found' }, '已挂载 React 的 SubmitV3 DOM 未命中实例时必须返回 ready: false 且 reason=not-found');
    const aiMissOk = await api.submitAiPage(missBtn, 'speaking_open');
    assert.strictEqual(aiMissOk, false);
    assert.strictEqual(missInstClicks, 0, '已挂载 React 却未找到 SubmitV3 实例时绝不能点提交');
    const basicMissOk = await api.submitAndEnterDetail(missBtn);
    assert.strictEqual(basicMissOk, false);
    assert.strictEqual(missInstClicks, 0, '基础模式同样绝不能点提交');
    missSc.remove();

    // 3c) 普通非 SubmitV3 页面：无 dragon-btn-huge / submitContainer，仅普通提交按钮 -> 放行提交成功
    let plainClicks = 0;
    const plainBtn = h('button', {
      type: 'button',
      class: 'ant-btn ant-btn-primary',
      text: '提 交',
      rect: { left: 260, top: 340, width: 88, height: 34 }
    });
    plainBtn.addEventListener('click', () => {
      plainClicks++;
      gateReceipts = [{ isSubmitLike: true, receiptKind: 'submit', method: 'POST', ok: true, statusCode: 200, path: '/course/api/v3/submit/course-v1:Test+T1+2025/u1g1/', t: Date.now() }];
      plainBtn.remove();
      doc.body.appendChild(h('button', { type: 'button', text: '再做一次', rect: { left: 320, top: 340, width: 92, height: 34 } }));
    });
    doc.body.appendChild(plainBtn);

    const plainProbe = await api.ensureUnipusSubmitStateReady(plainBtn, false);
    assert.deepStrictEqual(plain(plainProbe), { ok: true, ready: true, needed: false }, '普通非 SubmitV3 页面必须放行且无需拦截');
    const plainSubmitOk = await api.submitAiPage(plainBtn, 'speaking_open');
    assert.strictEqual(plainSubmitOk, true, '普通非 SubmitV3 页面不得被 SubmitV3 门禁误杀');
    assert.strictEqual(plainClicks, 1);
  } finally {
    sbGateReactSplit.cleanup();
  }
});

// 64. v3.5.4 提交零重提（方案 A）、未点击/组件未挂载门禁、路径回执分类、空分数栏剔除与真实 0 分保留
test('64.v354_submit_safety_six_defects_and_zero_score', async () => {
  const attachHealthySubmitV3 = (containerEl, groupId) => {
    containerEl['__reactInternalInstance$64_' + groupId] = {
      _currentElement: { _owner: null },
      _renderedChildren: {
        '.0': {
          _instance: {
            props: { courseId: 'course-v1:Test+T1+2025', groupId },
            state: { state: { state: 1 } },
            loadFirstPassInfo() {},
            updateFlowState() {}
          }
        }
      }
    };
  };

  // 1) 未挂载 React 的 SubmitV3 DOM（pclayout--submitContainer + dragon-btn-huge）-> not-mounted 零点击拦截
  const sbUnmounted = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u6/u6g234/oral_presentation',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: [] };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbUnmounted.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, localStore, api } = sbUnmounted;
    let unmountedClicks = 0;
    const unmountedBtn = h('button', {
      type: 'button',
      class: 'ant-btn dragon-btn-huge ant-btn-primary',
      text: '提 交',
      rect: { left: 260, top: 340, width: 88, height: 34 }
    });
    unmountedBtn.addEventListener('click', () => { unmountedClicks++; });
    doc.body.appendChild(h('div', { class: 'pclayout--submitContainer-3wB2J' }, [unmountedBtn]));
    await api.boot();

    const probeUnmounted = await api.ensureUnipusSubmitStateReady(unmountedBtn, false);
    assert.deepStrictEqual(
      plain(probeUnmounted),
      { ok: false, ready: false, needed: true, reason: 'not-mounted' },
      '提交 DOM 已渲染但 SubmitV3 尚未挂载时必须返回 reason: not-mounted'
    );

    api.startContinuousRunSession();
    const aiUnmountedOk = await api.submitAiPage(unmountedBtn, 'speaking_open');
    assert.strictEqual(aiUnmountedOk, false);
    assert.strictEqual(unmountedClicks, 0, '未挂载 SubmitV3 时 submitAiPage 严禁点提交');
    assert.ok(api.getStepText().includes('本次未点击提交'), '未点出提交必须提示「本次未点击提交」：' + api.getStepText());
    assert.strictEqual(api.continuousRunActive, false, '未点击提交停机时必须中止连做');
    assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null, '未点击提交绝不写完成记录');

    api.startContinuousRunSession();
    const basicUnmountedOk = await api.submitAndEnterDetail(unmountedBtn);
    assert.strictEqual(basicUnmountedOk, false);
    assert.strictEqual(unmountedClicks, 0, '未挂载 SubmitV3 时 submitAndEnterDetail 严禁点提交');
    assert.ok(api.getStepText().includes('本次未点击提交'), '基础模式未点出提交必须提示「本次未点击提交」：' + api.getStepText());
    assert.strictEqual(api.continuousRunActive, false);
    assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null);
  } finally {
    sbUnmounted.cleanup();
  }

  // 2) 自由口语（applySpeakingOpenToPage）必须在点击提交前现拍 DOM 快照
  let spkReceipts = [];
  let spkMode = 'empty_before_click'; // 'empty_before_click' | 'stale_before_click' | 'fresh_after_click'
  let spkAnswerList = {};
  let spkScoreBox = null;
  let sbSpk = null;
  const spkReduxStore = {
    getState: () => ({
      userstate: { u6g234: { version: '1795529001' } },
      courseSummary: {
        u6g234: {
          summary: {
            indexMap: { oral_presentation: { c_1_0: { offset: 0, rules: ['subjective_with_score'] } } },
            questionsList: [{ score: 0 }],
            answerList: spkAnswerList
          }
        }
      }
    }),
    dispatch: () => {}
  };
  sbSpk = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u6/u6g234/oral_presentation',
    fetch: async (url) => {
      const u = String(url || '');
      if (u.includes('/summary/')) {
        return new MockResponse({
          indexMap: { oral_presentation: { c_1_0: { offset: 0, rules: ['subjective_with_score'] } } },
          questionsList: [{ score: 0 }]
        }, { status: 200 });
      }
      if (u.includes('/course/api/v3/clio/sig')) {
        return new MockResponse({ timestamp: '1700000000', sig: 'sig-64', appKey: 'ak-64' }, { status: 200 });
      }
      if (u.includes('/media/user_resource/cms/token')) {
        return new MockResponse({
          upToken: 'utok-64',
          fileKey: 'u6g234/spk64.wav',
          domain: 'https://cdn.example.com',
          zone: 'z0'
        }, { status: 200 });
      }
      if (u.includes('upload.qiniup.com')) return new MockResponse({ ok: true }, { status: 200 });
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'TTS') return { ok: true, b64: Buffer.from('RIFF_SPK_64').toString('base64') };
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: spkReceipts };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbSpk.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, localStore, api } = sbSpk;
    doc.cookie = 'csrftoken=csrf-64';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_64' }));
    localStore.setItem('open_id', 'oid_64');
    localStore.setItem('course-v1:Test+T1+2025-oid_64-userstate.u6g234', '{}');
    win.withOpen_id = (cb) => () => (typeof cb === 'function' ? cb('oid_64') : 'oid_64');
    win.AudioContext = class {
      async decodeAudioData() { return { duration: 0.2 }; }
      close() { return Promise.resolve(); }
    };
    win.OfflineAudioContext = class {
      constructor(ch, len) { this._len = Math.max(1, len || 3200); }
      createBufferSource() { return { buffer: null, playbackRate: { value: 1 }, connect: () => {}, start: () => {} }; }
      get destination() { return {}; }
      async startRendering() {
        const len = this._len;
        return { getChannelData: () => new Float32Array(len) };
      }
    };
    sbSpk.ctx.WebSocket = class {
      constructor() {
        this.readyState = 1;
        this.binaryType = 'arraybuffer';
        setTimeout(() => { if (this.onopen) this.onopen(); }, 0);
      }
      send(data) {
        if ((typeof data === 'string' && data.includes('"stop"')) || (data && data.byteLength === 0)) {
          setTimeout(() => {
            if (this.onmessage) {
              this.onmessage({
                data: JSON.stringify({
                  code: 0,
                  finalResult: {
                    url: 'https://clio.example.com/spk64.mp3',
                    result: { total: 94, accuracy: 94, fluency: 94, completeness: 100, details: [] }
                  }
                })
              });
            }
          }, 0);
        }
      }
      close() { this.readyState = 3; }
    };

    spkScoreBox = h('div', { class: 'score-panel', text: '' });
    const spkSubBtn = h('button', { type: 'button', class: 'ant-btn dragon-btn-huge ant-btn-primary', text: '提 交', rect: { left: 260, top: 340, width: 88, height: 34 } });
    spkSubBtn.addEventListener('click', () => {
      if (spkMode === 'fresh_after_click') {
        spkScoreBox.textContent = '本次得分：94分 历史最高分：94分';
        spkReceipts = [{
          receiptKind: 'submit',
          isSubmitLike: true,
          method: 'POST',
          ok: true,
          statusCode: 200,
          path: '/course/api/v3/submit/course-v1:Test+T1+2025/u6g234/',
          t: Date.now() + 20
        }];
      }
    });
    const spkSubHost = h('div', { class: 'pclayout--submitContainer-3wB2J' }, [spkSubBtn]);
    attachHealthySubmitV3(spkSubHost, 'u6g234');
    const spkNode = h('div', { class: 'oral_presentation individual-presentation' }, [
      h('div', { class: 'individual-presentation--_text', text: 'Describe a helpful book.' })
    ]);
    const spkInst = {
      props: {
        userstate: {},
        rules: ['subjective_with_score'],
        userstateActions: { saveData: () => {} },
        questionactions: {
          checkQuestionAnswer: (_r, payload) => {
            spkAnswerList[0] = payload;
            // 在填入完成瞬间、点击提交之前在 DOM 中渲染出空分数栏或旧分数栏
            spkScoreBox.textContent = spkMode === 'empty_before_click'
              ? '本次得分： 历史最高分：'
              : (spkMode === 'stale_before_click' ? '本次得分：88分 历史最高分：88分' : '');
          }
        }
      }
    };
    spkNode['__reactFiber$64_oral'] = {
      stateNode: spkInst,
      memoizedProps: spkInst.props,
      return: {
        memoizedProps: {
          realGroupId: 'u6g234',
          pageId: 'oral_presentation',
          store: spkReduxStore,
          userstate: {},
          courseSummary: { summary: { indexMap: { oral_presentation: { c_1_0: { offset: 0, rules: ['subjective_with_score'] } } }, answerList: spkAnswerList } },
          userstateActions: { saveData: () => {} },
          courseSummaryActions: { setUserAnswer: (s, v) => { spkAnswerList[s] = v; } }
        },
        stateNode: { store: spkReduxStore },
        return: null
      }
    };
    doc.body.appendChild(spkNode);
    doc.body.appendChild(spkScoreBox);
    doc.body.appendChild(spkSubHost);
    await api.boot();

    const spkResEmpty = await api.applySpeakingOpenToPage('Reading books builds deep knowledge and imagination over time.', true);
    assert.strictEqual(spkResEmpty, false, '填入阶段出现空分数栏且点击无回执无变化时必须返回 false');
    assert.ok(api.getStepText().includes('提交结果待核对，请先查看平台记录'), '空分数栏未确认时必须停在标准待核对提示：' + api.getStepText());
    assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null);

    spkMode = 'stale_before_click';
    const spkResStale = await api.applySpeakingOpenToPage('Reading books builds deep knowledge and imagination over time.', true);
    assert.strictEqual(spkResStale, false, '点击前已出现的旧分数栏且点击后无变化时必须以点击前快照为准返回 false');
    assert.ok(api.getStepText().includes('提交结果待核对，请先查看平台记录'), api.getStepText());
    assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null);

    spkMode = 'fresh_after_click';
    const spkResOk = await api.applySpeakingOpenToPage('Reading books builds deep knowledge and imagination over time.', true);
    assert.strictEqual(spkResOk, true, '点击后新出现当前小节结果与回执应正常提交完成');
    assert.ok(api.getStepText().includes('已提交'), '确认提交后状态必须包含「已提交」：' + api.getStepText());
  } finally {
    sbSpk.cleanup();
  }

  // 3) 按钮禁用 0 点击 + 无小节标识旧回执拒放行，仅本次当前小节回执才确认「已提交」
  let gate3Receipts = [];
  const sbGate3 = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u6/u6g234/oral_presentation',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: gate3Receipts.map((receipt) => mockFinalSubmitReceipt(msg.t, receipt)) };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbGate3.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, localStore, api } = sbGate3;
    let clicks3 = 0;
    const btn3 = h('button', { type: 'button', text: '提 交', rect: { left: 260, top: 340, width: 88, height: 34 } });
    btn3.disabled = true;
    btn3.addEventListener('click', () => { clicks3++; });
    doc.body.appendChild(btn3);
    await api.boot();

    gate3Receipts = [{
      receiptKind: 'submit',
      isSubmitLike: true,
      method: 'POST',
      ok: true,
      statusCode: 200,
      path: '/course/api/pc/submit',
      t: Date.now() + 200
    }];
    assert.strictEqual(await api.submitAiPage(btn3, 'speaking_open'), false, '按钮禁用时即使存在无小节回执也必须返回 false');
    assert.strictEqual(clicks3, 0, '按钮禁用时点击次数必须为 0');
    assert.ok(api.getStepText().includes('本次未点击提交'), '按钮禁用未点击时必须提示「本次未点击提交」：' + api.getStepText());
    assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null);

    assert.strictEqual(await api.submitAndEnterDetail(btn3), false, '基础模式按钮禁用时必须返回 false');
    assert.strictEqual(clicks3, 0);
    assert.ok(api.getStepText().includes('本次未点击提交'), api.getStepText());

    // 可点（1次点击）+ 仅无小节标识 200 回执 -> 待核对
    btn3.disabled = false;
    assert.strictEqual(await api.submitAiPage(btn3, 'speaking_open'), false, '当前小节已知但回执无小节标识时绝不确认成功');
    assert.strictEqual(clicks3, 1);
    assert.ok(api.getStepText().includes('提交结果待核对，请先查看平台记录'), api.getStepText());

    // 可点（第2次独立调用）+ 带小节号但时间戳早于点击前 -> 待核对
    gate3Receipts = [{
      receiptKind: 'submit',
      isSubmitLike: true,
      method: 'POST',
      ok: true,
      statusCode: 200,
      path: '/course/api/v3/submit/course-v1:Test+T1+2025/u6g234/',
      t: Date.now() - 5000
    }];
    assert.strictEqual(await api.submitAiPage(btn3, 'speaking_open'), false, '早于点击时刻的旧回执绝不确认本次提交');
    assert.ok(api.getStepText().includes('提交结果待核对，请先查看平台记录'), api.getStepText());

    // 仅本次当前小节回执才确认「已提交」
    gate3Receipts = [{
      receiptKind: 'submit',
      isSubmitLike: true,
      method: 'POST',
      ok: true,
      statusCode: 200,
      path: '/course/api/v3/submit/course-v1:Test+T1+2025/u6g234/',
      t: Date.now() + 300
    }];
    assert.strictEqual(await api.submitAiPage(btn3, 'speaking_open'), true, '本次当前小节有效提交回执必须确认通过');
    assert.ok(api.getStepText().includes('已提交'), api.getStepText());
  } finally {
    sbGate3.cleanup();
  }

  // 4) shortanswer 参数/路径不误分为 submit；HTTP 500 回执即使 DOM 新增「再做一次」也必须停待核对且不跳节
  const bg4 = loadBackgroundSandbox();
  bg4.exportsObj.recordSubmitReceipt({
    tabId: 64,
    url: 'https://ucontent.unipus.cn/api/mobile/user_group/course-v1:T+1+2025/u6g234/progress/?page=shortanswer',
    method: 'POST',
    statusCode: 200
  }, '');
  bg4.exportsObj.recordSubmitReceipt({
    tabId: 64,
    url: 'https://ucontent.unipus.cn/course/api/pc/progress/shortanswer',
    method: 'POST',
    statusCode: 200
  }, '');
  bg4.exportsObj.recordSubmitReceipt({
    tabId: 64,
    url: 'https://ucontent.unipus.cn/course/api/v3/submit/course-v1:T+1+2025/u6g234/',
    method: 'POST',
    statusCode: 500
  }, '');
  const recs4 = bg4.exportsObj.submitReceiptsByTab.get(64) || [];
  assert.strictEqual(recs4.length, 3);
  assert.strictEqual(recs4[0].receiptKind, 'progress', '带 ?page=shortanswer 的 /progress/ 请求必须分类为 progress');
  assert.strictEqual(recs4[0].isSubmitLike, false);
  assert.strictEqual(recs4[1].receiptKind, 'progress', '/progress/shortanswer 路径必须分类为 progress');
  assert.strictEqual(recs4[1].isSubmitLike, false);
  assert.strictEqual(recs4[2].receiptKind, 'submit', '/v3/submit/ 必须分类为 submit');
  assert.strictEqual(recs4[2].isSubmitLike, true);

  let conflictReceipts = [];
  const sbConflict = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u6/u6g234/oral_presentation',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: conflictReceipts };
      return { ok: true };
    }
  });
  try {
    const { h, doc, localStore, api } = sbConflict;
    await api.boot();
    assert.strictEqual(api.classifyReceiptKind({
      path: '/api/mobile/user_group/c1/u6g234/progress/',
      urlPathAndQuery: '/api/mobile/user_group/c1/u6g234/progress/?page=shortanswer'
    }), 'progress', '前端 classifyReceiptKind 不得受 ?page=shortanswer 污染误分为 submit');
    assert.strictEqual(api.classifyReceiptKind({ path: '/course/api/pc/progress/shortanswer' }), 'progress');

    let nextSecClicks4 = 0;
    const sideNext4 = h('li', { class: 'menuline-item menuline-item-group' }, [
      h('a', { href: '#/course-v1:Test+T1+2025/u6/u6g235/p_1', text: '下一节' })
    ]);
    sideNext4.addEventListener('click', () => { nextSecClicks4++; });
    doc.body.appendChild(h('div', { id: 'sidemenu', class: 'menuline' }, [h('ul', {}, [sideNext4])]));

    const conflictBtn = h('button', { type: 'button', text: '提 交', rect: { left: 260, top: 340, width: 88, height: 34 } });
    conflictBtn.addEventListener('click', () => {
      conflictBtn.remove();
      doc.body.appendChild(h('button', { type: 'button', text: '再做一次', rect: { left: 320, top: 340, width: 92, height: 34 } }));
      conflictReceipts = [{
        receiptKind: 'submit',
        isSubmitLike: true,
        method: 'POST',
        ok: false,
        statusCode: 500,
        path: '/course/api/v3/submit/course-v1:Test+T1+2025/u6g234/',
        t: Date.now()
      }];
    });
    doc.body.appendChild(conflictBtn);
    api.setAutoNext(true);
    api.startContinuousRunSession();

    const conflictOk = await api.submitAiPage(conflictBtn, 'objective_choice');
    assert.strictEqual(conflictOk, false, 'HTTP 500 与 DOM 新增「再做一次」冲突时必须停待核对返回 false');
    assert.ok(api.getStepText().includes('提交结果待核对，请先查看平台记录'), api.getStepText());
    assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null);
    assert.strictEqual(api.continuousRunActive, false);
    assert.strictEqual(nextSecClicks4, 0, '证据冲突停待核对时绝不跳往下一节');
  } finally {
    sbConflict.cleanup();
  }

  // 5) 基础跟读空分数栏（「本次得分／历史最高分」无数字）不误报，且真实 0 分有效
  const sbBasicScore = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u5/u5g68/u5g71/u5g231/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: [] };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, localStore, api } = sbBasicScore;
    await api.boot();
    const scoreHolder = h('div', { class: 'score-panel', text: '本次得分： 历史最高分：' });
    doc.body.appendChild(scoreHolder);

    assert.strictEqual(api.readResult(), null, '无数字空分数栏 readResult 必须返回 null');
    assert.strictEqual(api.readCurrentDomScore(), null, '无数字空分数栏不能成为本次分数证据');
    assert.strictEqual(api.hasReviewDomEvidence(), false, '无数字空分数栏不得被 hasReviewDomEvidence 当成复习态');

    let deadClicks5 = 0;
    const deadBtn5 = h('button', { type: 'button', text: '提 交', rect: { left: 260, top: 340, width: 88, height: 34 } });
    deadBtn5.disabled = true;
    deadBtn5.addEventListener('click', () => { deadClicks5++; });
    doc.body.appendChild(deadBtn5);

    assert.strictEqual(await api.submitAndEnterDetail(deadBtn5), false, '基础跟读按钮禁用+空分数栏必须返回 false');
    assert.strictEqual(deadClicks5, 0);
    assert.ok(api.getStepText().includes('本次未点击提交'), api.getStepText());

    deadBtn5.disabled = false;
    const origHash5 = win.location.hash;
    assert.strictEqual(await api.submitAndEnterDetail(deadBtn5), false, '基础跟读无响应+空分数栏切复习态仍无真实成绩时必须返回 false');
    assert.strictEqual(deadClicks5, 1);
    assert.strictEqual(win.location.hash, origHash5, '空分数栏未确认时必须退回原作答地址');
    assert.ok(api.getStepText().includes('提交结果待核对，请先查看平台记录'), api.getStepText());

    // 真实 0 分绝不能被当成空栏
    scoreHolder.textContent = '本次得分 0 D';
    assert.deepStrictEqual(plain(api.readResult()), { score: 0, best: null }, '真实 0 分（无历史最高）不得返回 null');
    assert.strictEqual(api.readCurrentDomScore(), 0);
    assert.strictEqual(api.hasReviewDomEvidence(), true);

    scoreHolder.textContent = '';
    const zeroBtnAi = h('button', { type: 'button', text: '提 交', rect: { left: 260, top: 340, width: 88, height: 34 } });
    zeroBtnAi.addEventListener('click', () => {
      scoreHolder.textContent = '本次得分：0分 历史最高分：0分';
    });
    deadBtn5.remove();
    doc.body.appendChild(zeroBtnAi);
    assert.strictEqual(await api.submitAiPage(zeroBtnAi, 'speaking_open'), true, '点击后真实出现 0 分必须被正常识别为最终结果');
    assert.ok(api.getStepText().includes('已提交'), api.getStepText());

    scoreHolder.textContent = '';
    assert.strictEqual(await api.submitAiPage(zeroBtnAi, 'objective_choice'), false, '自动判分客观题 0 分必须被识别为数值 0 分触发低分阈值校验，绝不当成无回执空栏');
    assert.ok(api.getStepText().includes('低分待核对（0 分）'), api.getStepText());

    scoreHolder.textContent = '';
    localStore.removeItem('unipusHelperLastSubmitMap');
    const zeroBtnBasic = h('button', { type: 'button', text: '提 交', rect: { left: 260, top: 340, width: 88, height: 34 } });
    zeroBtnBasic.addEventListener('click', () => {
      scoreHolder.textContent = '本次得分：0分 历史最高分：0分';
    });
    zeroBtnAi.remove();
    doc.body.appendChild(zeroBtnBasic);
    assert.strictEqual(await api.submitAndEnterDetail(zeroBtnBasic), true, '基础跟读点击后真实出现 0 分不得当成空栏');
    assert.ok(api.getStepText().includes('已提交'), api.getStepText());
  } finally {
    sbBasicScore.cleanup();
  }

  // 6) 必留回归：第一次请求仍在途中（回执暂为零）+ 页面已弹出报错弹窗 -> 方案 A 最终点击次数必须严格是 1，不重提不跳节
  for (const modePath of ['ai', 'basic']) {
    let inflightClicks = 0;
    let inflightModalClosed = 0;
    let inflightNextSecClicks = 0;
    let sbInflight = null;
    const v3Inflight = {
      props: { courseId: 'course-v1:Test+T1+2025', groupId: 'u6g234' },
      state: { state: { state: 1 } },
      loadFirstPassInfo() {},
      updateFlowState(isErr, flowData) {
        if (!isErr && flowData && flowData.state) this.state.state = flowData.state;
      }
    };
    sbInflight = loadContentSandbox({
      fastTimers: true,
      hash: '#/course-v1:Test+T1+2025/u6/u6g234/oral_presentation',
      fetch: async (url) => {
        if (String(url || '').includes('/progress/v2/')) {
          return new MockResponse({ code: 0, success: true, data: { state: { state: 1, pass: 0 } } }, { status: 200 });
        }
        return new MockResponse({}, { status: 404 });
      },
      onRuntimeMessage: async (msg) => {
        if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
        if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
        // 请求仍在途中：回执数组暂为空 []
        if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: [] };
        if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbInflight.ctx)) };
        return { ok: true };
      }
    });
    try {
      const { h, doc, localStore, api } = sbInflight;
      const sideNext6 = h('li', { class: 'menuline-item menuline-item-group' }, [
        h('a', { href: '#/course-v1:Test+T1+2025/u6/u6g235/p_1', text: '下一节' })
      ]);
      sideNext6.addEventListener('click', () => { inflightNextSecClicks++; });
      doc.body.appendChild(h('div', { id: 'sidemenu', class: 'menuline' }, [h('ul', {}, [sideNext6])]));

      const btn6 = h('button', { type: 'button', class: 'ant-btn dragon-btn-huge ant-btn-primary', text: '提 交', rect: { left: 260, top: 340, width: 88, height: 34 } });
      const sc6 = h('div', { class: 'pclayout--submitContainer-3wB2J' }, [btn6]);
      sc6['__reactInternalInstance$64_in_' + modePath] = {
        _currentElement: { _owner: null },
        _renderedChildren: { '.0': { _instance: v3Inflight } }
      };
      btn6.addEventListener('click', () => {
        inflightClicks++;
        const okBtn6 = h('button', { type: 'button', class: 'ant-btn ant-btn-primary', text: 'OK', rect: { left: 420, top: 320, width: 64, height: 32 } });
        const modal6 = h('div', { class: 'ant-modal ant-confirm ant-confirm-warning' }, [
          h('div', { class: 'ant-confirm-body', text: '糟糕，网络不太好>_<' }),
          h('div', { class: 'ant-confirm-btns' }, [okBtn6])
        ]);
        okBtn6.addEventListener('click', () => {
          inflightModalClosed++;
          modal6.remove();
        });
        doc.body.appendChild(modal6);
      });
      doc.body.appendChild(sc6);
      await api.boot();
      api.setAutoNext(true);
      api.startContinuousRunSession();

      const res6 = modePath === 'ai'
        ? await api.submitAiPage(btn6, 'speaking_open')
        : await api.submitAndEnterDetail(btn6);

      assert.strictEqual(res6, false, modePath + '：在途请求+报错弹窗时必须返回 false');
      assert.strictEqual(inflightClicks, 1, modePath + '：请求仍在途中且弹窗已出现（回执暂为零）时，最终点击次数必须严格为 1');
      assert.strictEqual(inflightModalClosed, 1, modePath + '：应关闭一次报错弹窗');
      assert.ok(api.getStepText().includes('提交结果待核对，请先查看平台记录'), modePath + '：' + api.getStepText());
      assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null);
      assert.strictEqual(api.continuousRunActive, false);
      assert.strictEqual(inflightNextSecClicks, 0, modePath + '：严禁自动跳往下一节');
    } finally {
      sbInflight.cleanup();
    }
  }

  // 7) 顶层 applyAiResultToPage 汇总日志不再把提交暂停误写成「页面写入失败」
  const sbTopLog = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u6/u6g234/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true,
          configured: true,
          hostGranted: true,
          model: 'deepseek-chat',
          originPattern: 'https://api.example.com/*',
          exactOrigin: 'https://api.example.com',
          serviceSig: 'svc:' + '6'.repeat(64),
          configStamp: 'v1'
        };
      }
      if (msg.type === 'AI_CHAT') {
        return {
          ok: true,
          model: 'deepseek-chat',
          latencyMs: 50,
          structured: { drafts: [{ index: 1, draft: 'Filled draft content accurately.' }] },
          rawText: '{"drafts":[{"index":1,"draft":"Filled draft content accurately."}]}'
        };
      }
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbTopLog.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sbTopLog;
    const ta7 = h('textarea', { class: 'writing--textarea scoopFill_textarea', placeholder: '请输入' });
    const btn7 = h('button', { type: 'button', class: 'ant-btn dragon-btn-huge ant-btn-primary', text: '提 交', rect: { left: 260, top: 340, width: 88, height: 34 } });
    doc.body.appendChild(h('div', { class: 'pclayout--main' }, [
      h('div', { text: '1. Write a short summary about study habits.' }),
      ta7
    ]));
    // 有 SubmitV3 DOM 容器但故意不挂载 React -> 填入成功、提交停在「本次未点击提交」
    doc.body.appendChild(h('div', { class: 'pclayout--submitContainer-3wB2J' }, [btn7]));
    await api.boot();

    const aiRes7 = await api.runAiAssist('short_answer', { autoAction: 'submit', fromMainBtn: true });
    assert.strictEqual(aiRes7, null, '提交门禁拦停时 runAiAssist 应返回 null');
    assert.strictEqual(ta7.value, 'Filled draft content accurately.', '简答题写入步骤应已真实成功');
    const logs7 = api.readPersistedLogs(false).map((it) => String((it && it.text) || ''));
    assert.ok(
      logs7.some((t) => t.includes('AI 填入并提交未完成（') && t.includes('本次未点击提交')),
      '顶层日志应如实记录暂停原因而非写入失败：' + JSON.stringify(logs7)
    );
    assert.strictEqual(
      logs7.some((t) => t.includes('页面写入失败')),
      false,
      '写入成功但提交暂停时严禁在日志中误报「页面写入失败」'
    );
    assert.strictEqual(readSource('content.js').includes('未完成（页面写入失败）'), false, 'content.js 不得再硬编码「未完成（页面写入失败）」');
  } finally {
    sbTopLog.cleanup();
  }
});

test('65.v355_confirmation_is_one_shot', async () => {
  for (const mode of ['ai', 'basic']) {
    for (const scenario of ['persistent', 'replacement', 'error', 'error-in-confirmation', 'normal']) {
      let cdpClicks = 0;
      const sandbox = loadContentSandbox({
        fastTimers: true,
        onRuntimeMessage: async (msg) => {
          if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
          if (msg.type === 'CDP_CLICK') cdpClicks++;
          if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: [] };
          return { ok: true };
        }
      });
      try {
        const { doc, h, api, localStore } = sandbox;
        await api.boot();
        const label = mode + ' ' + scenario;
        let submitClicks = 0;
        let confirmClicks = 0;
        let alertClicks = 0;
        let unrelatedClicks = 0;
        const inlineOk = h('button', { text: '确定' });
        const otherOk = h('button', { text: '确定' });
        const otherModal = h('div', { class: 'ant-modal' }, [h('span', { text: '修改显示设置？' }), otherOk]);
        inlineOk.addEventListener('click', () => { unrelatedClicks++; });
        otherOk.addEventListener('click', () => { unrelatedClicks++; });
        doc.body.appendChild(inlineOk);
        const confirm = h('button', { type: 'button', text: '确定' });
        const confirmationDialog = h('div', { class: 'ant-modal' }, [h('p', { text: '确认提交本次练习？' }), confirm]);
        confirm.addEventListener('click', () => {
          confirmClicks++;
          if (scenario === 'replacement') {
            const replacement = h('button', { type: 'button', text: '确定' });
            replacement.addEventListener('click', () => { confirmClicks++; });
            confirm.remove();
            confirmationDialog.appendChild(replacement);
          } else if (scenario === 'error' && confirmClicks === 1) {
            const dismiss = h('button', { type: 'button', text: 'OK' });
            const alert = h('div', { class: 'ant-modal ant-confirm ant-confirm-warning' }, [
              h('div', { class: 'ant-confirm-body', text: '糟糕，网络不太好>_<' }), dismiss
            ]);
            dismiss.addEventListener('click', () => { alertClicks++; alert.remove(); });
            doc.body.appendChild(alert);
          } else if (scenario === 'error-in-confirmation') {
            confirmationDialog.appendChild(h('div', { class: 'ant-modal-body', text: '提交失败' }));
          } else if (scenario === 'normal') {
            confirmationDialog.remove();
            doc.body.appendChild(h('div', { text: '本次得分：94分' }));
          }
        });
        const submit = h('button', { type: 'button', text: '提交' });
        submit.addEventListener('click', () => {
          submitClicks++;
          doc.body.appendChild(otherModal);
          doc.body.appendChild(confirmationDialog);
        });
        doc.body.appendChild(submit);
        const result = mode === 'ai' ? await api.submitAiPage(submit, 'speaking_open') : await api.submitAndEnterDetail(submit);
        assert.strictEqual(result, scenario === 'normal', label + ' 应按真实证据确认');
        assert.strictEqual(submitClicks, 1, label + ' 最终提交只点一次');
        assert.strictEqual(confirmClicks, 1, label + ' 继续显示或重绘的确认框也不能再点');
        assert.strictEqual(unrelatedClicks, 0, label + ' 不能点击页面或无关弹窗的「确定」');
        assert.strictEqual(cdpClicks, 0, label + ' 不能升级为 CDP 补点');
        assert.strictEqual(alertClicks, scenario === 'error' ? 1 : 0, label + ' 只关闭明确匹配的错误框');
        if (scenario !== 'normal') {
          assert.ok(api.getStepText().includes('待核对'), label + ' ' + api.getStepText());
          assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null, label);
          await api.closeDialogs();
          assert.strictEqual(confirmClicks, 1, label + ' 通用关窗也不能再点原确认框');
          const repeated = mode === 'ai' ? await api.submitAiPage(submit, 'speaking_open') : await api.submitAndEnterDetail(submit);
          assert.strictEqual(repeated, false, label + ' 确认框未关闭时拦住新的提交');
          assert.strictEqual(submitClicks, 1, label);
          assert.strictEqual(confirmClicks, 1, label);
          assert.ok(api.getStepText().includes('上一次确认框尚未关闭'), label);
        }
      } finally {
        sandbox.cleanup();
      }
    }
  }
});

test('66.v355_late_submit_receipts_need_the_original_request_start', async () => {
  for (const mode of ['ai', 'basic']) {
    for (const scenario of ['late', 'delayed-observation', 'during-scroll', 'unpaired', 'same-tick', 'current', 'unpaired-error']) {
      let now = 2100000000000;
      const ClockDate = class extends Date { static now() { return now; } };
      const bg = loadBackgroundSandbox({ Date: ClockDate });
      const pageUrl = 'https://ucontent.unipus.cn/_utalk2_default/pc.html';
      const sender = { id: 'ext-test-id', tab: { id: 87, url: pageUrl }, url: pageUrl, frameId: 0, origin: 'https://ucontent.unipus.cn' };
      const request = {
        requestId: 'mock-request-' + scenario, tabId: sender.tab.id, type: 'xmlhttprequest',
        url: 'https://ucontent.unipus.cn/course/api/pc/submit?group=u1g1', method: 'POST'
      };
      const observeStart = (timeStamp) => bg.listeners.onBeforeRequest({ ...request, timeStamp });
      if (scenario === 'late') observeStart(now);
      now += 10;
      let clickTime;
      let expectedStart = null;
      const sandbox = loadContentSandbox({
        Date: ClockDate,
        fastTimers: true,
        hash: '#/course-v1:Test+T1+2025/u1/u1g1/p_1',
        onRuntimeMessage: async (msg) => {
          if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
          if (msg.type !== 'GET_SUBMIT_RECEIPT') return { ok: true };
          assert.strictEqual(msg.t, clickTime, '回执边界必须在最终点击前捕获');
          return new Promise((resolve) => bg.listeners.onMessage(msg, sender, resolve));
        }
      });
      try {
        const { h, doc, api, localStore } = sandbox;
        await api.boot();
        const submit = h('button', { type: 'button', text: '提交' });
        submit.scrollIntoView = () => {
          if (scenario !== 'during-scroll') return;
          expectedStart = now + 1;
          now = expectedStart;
          observeStart(now);
          now++;
        };
        submit.addEventListener('click', () => {
          clickTime = now;
          now += 3;
          if (scenario === 'late') {
            expectedStart = clickTime - 10;
            observeStart(now);
          } else if (scenario === 'delayed-observation') {
            expectedStart = clickTime - 1;
            observeStart(expectedStart);
          } else if (scenario === 'current' || scenario === 'same-tick') {
            expectedStart = scenario === 'current' ? now : clickTime;
            observeStart(expectedStart);
          }
          now += 3;
          if (scenario === 'unpaired-error') {
            bg.listeners.onErrorOccurred({ ...request, error: 'mock-network-error' });
            doc.body.appendChild(h('div', { text: '本次得分：92分' }));
          } else {
            bg.listeners.onCompleted({ ...request, statusCode: 200 });
          }
        });
        doc.body.appendChild(submit);
        const label = mode + ' ' + scenario;
        const result = mode === 'ai' ? await api.submitAiPage(submit, 'speaking_open') : await api.submitAndEnterDetail(submit);
        assert.strictEqual(result, scenario === 'current', label + ' 只有本次点击后发起且配对的同节请求能单独确认');
        const receipts = bg.exportsObj.submitReceiptsByTab.get(sender.tab.id);
        assert.strictEqual(receipts.length, 1, label);
        assert.strictEqual(receipts[0].requestId, request.requestId, label);
        assert.strictEqual(receipts[0].startedAt, expectedStart, label + ' 回执须保留首次发起时间');
        assert.ok(receipts[0].t > clickTime, label);
        assert.strictEqual(bg.exportsObj.submitRequestStarts.size, 0, label + ' 请求结束应释放关联记录');
        if (scenario !== 'current') {
          assert.ok(api.getStepText().includes('待核对'), label + ' ' + api.getStepText());
          assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null, label);
        }
        if (scenario === 'unpaired-error') assert.ok(api.getStepText().includes('回执异常'), label);
      } finally {
        sandbox.cleanup();
      }
      observeStart(now);
      if (mode === 'ai' && scenario === 'current') {
        const pending = await new Promise((resolve) => bg.listeners.onMessage({ type: 'GET_SUBMIT_RECEIPT', t: now }, sender, resolve));
        assert.deepStrictEqual(plain(pending.pending), [{ startedAt: now, urlPathAndQuery: '/course/api/pc/submit?group=u1g1' }]);
        const later = await new Promise((resolve) => bg.listeners.onMessage({ type: 'GET_SUBMIT_RECEIPT', t: now + 1 }, sender, resolve));
        assert.deepStrictEqual(plain(later.pending), []);
      }
      bg.listeners.onTabRemoved(sender.tab.id);
      assert.strictEqual(bg.exportsObj.submitRequestStarts.size, 0, '关闭标签页会丢弃未完成的关联记录');
    }
  }
});

test('67.v355_history_only_is_neither_new_score_nor_review', async () => {
  for (const mode of ['ai', 'basic']) {
    for (const scenario of ['new-history', 'changed-history', 'new-history-no-submit', 'fallback-history', 'zero']) {
      const sandbox = loadContentSandbox({ fastTimers: true });
      try {
        const { doc, h, api, localStore, win } = sandbox;
        await api.boot();
        const label = mode + ' ' + scenario;
        const summary = h(scenario === 'fallback-history' ? 'section' : 'div', {
          text: scenario === 'changed-history' ? '本次得分：72分　历史最高分：86分' : ''
        });
        const numericCell = h('span', { class: 'sentencesToRead--score-wrap' });
        const submit = h('button', { type: 'button', text: '提交' });
        submit.addEventListener('click', () => {
          if (scenario === 'changed-history') summary.textContent = '本次得分：72分　历史最高分：90分';
          else if (scenario === 'fallback-history') summary.textContent = '历史最高分：86分';
          else if (scenario === 'zero') summary.textContent = '本次得分：0分　历史最高分：86分';
          else summary.textContent = '本次得分：--　历史最高分：86分';
          numericCell.textContent = '86分';
          if (scenario === 'new-history-no-submit' || scenario === 'changed-history' || scenario === 'fallback-history') submit.remove();
        });
        doc.body.appendChild(summary);
        doc.body.appendChild(numericCell);
        doc.body.appendChild(submit);
        const originalHash = win.location.hash;
        const result = mode === 'ai' ? await api.submitAiPage(submit, 'speaking_open') : await api.submitAndEnterDetail(submit);
        assert.strictEqual(result, scenario === 'zero', label + ' 历史分变化、旧本次分或新通用分数格都不能判成功');
        if (scenario === 'zero') {
          assert.deepStrictEqual(plain(api.readResult()), { score: 0, best: 86 }, label);
          assert.strictEqual(api.readCurrentDomScore(), 0, label);
        } else {
          assert.ok(api.getStepText().includes('待核对'), label + ' ' + api.getStepText());
          assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null, label);
          assert.strictEqual(win.location.hash, originalHash, label + ' 证据不足时不能停在扩展自行切换的地址');
          if (scenario !== 'changed-history') {
            assert.strictEqual(api.hasReviewDomEvidence(), false, label + ' 仅历史分不是复习态证据');
            assert.strictEqual(api.isInReviewPage(), false, label);
            assert.strictEqual(api.readCurrentDomScore(), null, label);
            if (scenario !== 'fallback-history') assert.deepStrictEqual(plain(api.readResult()), { score: null, best: 86 }, label);
          }
        }
      } finally {
        sandbox.cleanup();
      }
    }
  }
});

test('68.v356_exercise_media_excludes_the_course_cover', async () => {
  const sandbox = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/u1/u1g1/shortanswer'
  });
  try {
    const { api, doc, h, localStore } = sandbox;
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_media_scope_fixture' }));
    doc.body.className = 'pclayout--page-version-v3-2d6TD';
    const coverSrc = 'https://ucontent.unipus.cn/course-cover.jpg';
    const cover = h('img', { class: 'menu--coverImg-2wanm', src: coverSrc, rect: { width: 280, height: 140 } });
    const catalog = h('div', { id: 'sidemenuContainer' }, [h('div', { id: 'sidemenu' }, [cover])]);
    const questionPane = h('div', { id: 'main-top', class: 'pclayout--main-top-xcg9I' }, [
      h('div', { class: 'writing--left', text: 'Task Card: Describe a familiar place.' }),
      h('textarea', { class: 'writing--textarea' })
    ]);
    const materialPane = h('div', { class: 'reading-material' });
    const exercise = h('div', { id: 'rootContainer' }, [materialPane, questionPane]);
    doc.body.appendChild(exercise);
    doc.body.appendChild(catalog);
    await api.boot();
    await api.refreshAiConfigState(true);

    const clean = api.extractPageForAi('short_answer');
    assert.strictEqual(clean.materialStatus.images, 'none', '课程目录大封面不是题图');
    assert.strictEqual(clean.materialStatus.uncaptionedImgCount, 0);
    assert.strictEqual(clean.mediaSig, '');
    assert.strictEqual(clean.hasUnverifiedMedia, false);

    const cacheKey = api.getCurSecKey() + '|short_answer|main';
    const cleanHash = api.buildAiContentHash('short_answer', clean);
    const coveredHash = api.buildAiContentHash('short_answer', { ...clean, mediaSig: 'img:' + coverSrc });
    assert.ok(cleanHash);
    assert.notStrictEqual(coveredHash, cleanHash, '旧封面指纹不能命中现在的纯文字题');
    const cached = { pageKind: 'short_answer', res: { ok: true, structured: { answers: [{ index: 1, answer: 'A draft.' }] } } };
    api.setCachedAiEntry(cacheKey, {
      ...cached, contentHash: coveredHash, hasUnverifiedMedia: true,
      materialStatus: { images: 'missing', uncaptionedImgCount: 1 },
      missingMaterials: ['页面包含 1 张无文字说明的图片']
    });
    assert.ok(api.aiResultCache.get(cacheKey), '旧条目存在，才实际覆盖错误缓存未复用场景');
    assert.strictEqual(api.getCachedAiEntry(api.getCurSecKey(), 'short_answer'), null, '有旧封面提醒的缓存应忽略');
    api.setCachedAiEntry(cacheKey, { ...cached, contentHash: cleanHash });
    assert.ok(api.getCachedAiEntry(api.getCurSecKey(), 'short_answer'), '正常的纯文字缓存仍可以复用');

    const outside = h('img', { src: 'https://ucontent.unipus.cn/page-banner.png', rect: { width: 250, height: 100 } });
    doc.body.appendChild(outside);
    assert.strictEqual(api.extractPageForAi('short_answer').mediaSig, '', '题区存在时不扫描整页的大图');
    const diagram = h('img', { src: 'https://ucontent.unipus.cn/exercise-diagram.png', rect: { width: 160, height: 100 } });
    materialPane.appendChild(diagram);
    const withDiagram = api.extractPageForAi('short_answer');
    assert.strictEqual(withDiagram.materialStatus.images, 'missing', '题区另一列的真实题图不能漏掉');
    assert.strictEqual(withDiagram.materialStatus.uncaptionedImgCount, 1);
    assert.strictEqual(withDiagram.hasUnverifiedMedia, true);
    assert.ok(withDiagram.mediaSig.includes('exercise-diagram.png'));
    assert.strictEqual(api.getCachedAiEntry(api.getCurSecKey(), 'short_answer'), null, '真实材料变化不能复用纯文字缓存');
    assert.ok(api.getAiPendingReviewReasons(cached.res, withDiagram.missingMaterials, {
      willSubmit: true, materialStatus: withDiagram.materialStatus
    }).some((reason) => reason.includes('无文字说明的图片')), '真实无说明图片继续触发人工核对');

    outside.remove();
    exercise.removeAttribute('id');
    questionPane.removeAttribute('id');
    questionPane.className = '';
    assert.strictEqual(api.extractPageForAi('short_answer').materialStatus.uncaptionedImgCount, 1, '没有已知题区时回退仍排除目录封面');
    diagram.remove();
    assert.strictEqual(api.extractPageForAi('short_answer').materialStatus.images, 'none');
  } finally {
    sandbox.cleanup();
  }
});

test('69.objective_score_respects_active_exercise_and_fresh_result', async () => {
  for (const scenario of ['active-tab', 'hidden-summary', 'sidebar-summary', 'platform-summary', 'conflict', 'transient-score', 'tab-changed', 'low-score']) {
    let onReceipt = () => {};
    const sandbox = loadContentSandbox({
      fastTimers: true,
      onRuntimeMessage: async (msg) => {
        if (msg.type === 'GET_SUBMIT_RECEIPT') {
          onReceipt();
          return { ok: true, receipts: [] };
        }
        return { ok: true, ack: true, guide: true };
      }
    });
    try {
      const { api, doc, h, localStore, win } = sandbox;
      localStore.setItem('unipusHelperRetryMin', '90');
      await api.boot();
      const currentScore = h('div');
      const otherScore = h('div');
      const submit = h('button', { text: '提交' });
      const firstPane = h('section', { id: 'exercise-one', role: 'tabpanel' }, [currentScore, submit]);
      const secondPane = h('section', { id: 'exercise-two', role: 'tabpanel' }, [otherScore]);
      const firstTab = h('button', { class: 'circleTabItem active', role: 'tab', 'aria-selected': 'true', 'aria-controls': 'exercise-one', text: '练习1' });
      const secondTab = h('button', { class: 'circleTabItem', role: 'tab', 'aria-selected': 'false', 'aria-controls': 'exercise-two', text: '练习2' });
      if (scenario === 'active-tab' || scenario === 'tab-changed') {
        doc.body.appendChild(h('div', { role: 'tablist' }, [firstTab, secondTab]));
      }
      if (scenario === 'hidden-summary') secondPane.setAttribute('aria-hidden', 'true');
      if (scenario === 'sidebar-summary') secondPane.id = 'sidemenuContainer';
      if (scenario === 'platform-summary') {
        firstPane.id = 'main-top';
        currentScore.className = 'sentenceOverall-2gdoX';
      }
      doc.body.appendChild(h('div', {}, [secondPane, firstPane]));

      let clicks = 0;
      submit.addEventListener('click', () => {
        clicks++;
        currentScore.appendChild(h('span', { text: '本次得分' }));
        const mark = h('span', { text: /transient-score|low-score/.test(scenario) ? '86' : '100' });
        currentScore.appendChild(mark);
        if (/active-tab|hidden-summary|sidebar-summary|platform-summary|conflict|tab-changed/.test(scenario)) {
          otherScore.textContent = '本次得分：86分 历史最高分：93分';
        }
        if (scenario === 'transient-score') {
          onReceipt = () => { win.setTimeout(() => { mark.textContent = '100'; }, 200); };
        }
        if (scenario === 'tab-changed') {
          onReceipt = () => {
            firstTab.setAttribute('aria-selected', 'false');
            firstTab.classList.remove('active');
            secondTab.setAttribute('aria-selected', 'true');
            secondTab.classList.add('active');
          };
        }
      });

      const submitted = await api.submitAiPage(submit, 'objective_choice', { allowLowScoreRedo: scenario !== 'low-score' });
      const shouldSucceed = ['active-tab', 'hidden-summary', 'sidebar-summary', 'platform-summary', 'transient-score'].includes(scenario);
      assert.strictEqual(clicks, 1, scenario);
      assert.strictEqual(submitted, shouldSucceed, scenario + ' ' + api.getStepText());
      assert.strictEqual(!!localStore.getItem('unipusHelperLastSubmitMap'), shouldSucceed, scenario);
      if (shouldSucceed) {
        assert.strictEqual(api.readCurrentDomScore(), 100, scenario);
      } else if (scenario === 'conflict') {
        assert.match(api.getStepText(), /待核对.*多个不同的本次得分/);
      } else if (scenario === 'tab-changed') {
        assert.match(api.getStepText(), /练习已切换/);
      } else {
        assert.match(api.getStepText(), /低分待核对（86 分）/);
      }
    } finally {
      sandbox.cleanup();
    }
  }
});

test('69a.submit_score_render_and_pending_receipt: 旧成绩不会盖掉本次成绩，迟到失败保持待核对', async () => {
  for (const scenario of ['stale-banner', 'late-low', 'remounted-high', 'unchanged-high', 'missing-score', 'missing-score-with-receipt', 'late-failure', 'pending-failure']) {
    let probes = 0;
    let onProbe = () => {};
    const sb = loadContentSandbox({ fastTimers: true, onRuntimeMessage: async (msg) => {
      if (msg.type !== 'GET_SUBMIT_RECEIPT') return { ok: true, ack: true, guide: true };
      probes++;
      onProbe();
      if (scenario.endsWith('failure') && probes >= 2) {
        return { ok: true, receipts: [mockFinalSubmitReceipt(msg.t, { ok: false, statusCode: 500, path: '/course/api/v3/submit/u1g1' })] };
      }
      if (scenario === 'pending-failure') return { ok: true, receipts: [], pending: [{ startedAt: msg.t, urlPathAndQuery: '/course/api/v3/submit/u1g1' }] };
      if (scenario === 'missing-score-with-receipt') return { ok: true, receipts: [mockFinalSubmitReceipt(msg.t, { path: '/course/api/v3/submit/u1g1' })] };
      return { ok: true, receipts: [] };
    } });
    try {
      const { doc, h, localStore, api, win } = sb;
      localStore.setItem('unipusHelperRetryMin', '90');
      await api.boot();
      if (scenario === 'missing-score-with-receipt') api.setAutoNext(true);
      const oldScore = h('div', {
        class: 'sentenceOverall-score',
        text: scenario === 'stale-banner' ? '本次得分：86分' : (/high|late-low/.test(scenario) ? '本次得分：100分' : '')
      });
      const score = h('div');
      const submit = h('button', { text: '提交' });
      const main = h('section', { id: 'main-top' }, [oldScore, score, submit]);
      doc.body.appendChild(main);
      submit.addEventListener('click', () => {
        submit.remove();
        main.appendChild(h('button', { text: '再做一次' }));
        if (scenario === 'stale-banner' || scenario === 'pending-failure') score.textContent = '本次得分：100分';
        if (scenario === 'late-failure') score.textContent = '本次得分：89分';
        if (scenario === 'remounted-high') {
          oldScore.remove();
          main.appendChild(h('div', { class: 'sentenceOverall-score', text: '本次得分：100分' }));
        }
        if (scenario === 'late-low' || scenario === 'remounted-high' || scenario === 'late-failure') {
          onProbe = () => {
            onProbe = () => {};
            win.setTimeout(() => { score.textContent = scenario === 'late-failure' ? '本次得分：95分' : '本次得分：86分'; }, 200);
          };
        }
      });
      const passed = await api.submitAiPage(submit, 'objective_choice');
      assert.strictEqual(passed, scenario === 'stale-banner', scenario + ': ' + api.getStepText());
      assert.strictEqual(!!localStore.getItem('unipusHelperLastSubmitMap'), scenario === 'stale-banner', scenario);
      if (scenario === 'late-low' || scenario === 'remounted-high') assert.match(api.getStepText(), /低分待核对.*86/);
      if (scenario === 'unchanged-high' || scenario.startsWith('missing-score')) assert.match(api.getStepText(), /尚未确认本次得分/);
      if (scenario.endsWith('failure')) assert.match(api.getStepText(), /回执异常.*500/);
    } finally {
      sb.cleanup();
    }
  }
});

test('69b.redo_feedback_stays_in_active_exercise: 同路由切练习不得沿用旧题的复习纠偏答案', async () => {
  let aiCalls = 0;
  const sb = loadContentSandbox({ fastTimers: true, onRuntimeMessage: async (msg) => {
    if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'fixture' };
    if (msg.type === 'AI_CHAT') {
      aiCalls++;
      assert.strictEqual(msg.payload.redoFeedback, undefined);
      return { ok: true, structured: { answers: [{ index: 1, choice: 'A' }] }, rawText: '{}' };
    }
    return { ok: true, ack: true, guide: true };
  } });
  try {
    const { doc, h, api, localStore } = sb;
    localStore.setItem('unipusHelperRetryMin', '90');
    await api.boot();
    api.setWorkMode('ai');
    api.setAiActionMode('smart');
    api.setAutoNext(false);
    const tabs = [1, 2].map((i) => h('button', { class: 'circleTabItem' + (i === 1 ? ' active' : ''), role: 'tab',
      'aria-selected': i === 1 ? 'true' : 'false', 'aria-controls': 'panel-' + i, text: '练习' + i }));
    doc.body.appendChild(h('div', { role: 'tablist' }, tabs));
    const mount = (i) => {
      const opts = ['A', 'B'].map((letter) => h('div', { class: 'single-choice--option', text: letter + '. Choice ' + letter }));
      opts.forEach((opt) => opt.addEventListener('click', () => opts.forEach((entry) => entry.classList.toggle('selected', entry === opt))));
      const btn = h('button', { text: '提交' });
      const panel = h('section', { role: 'tabpanel', id: 'panel-' + i }, [h('div', { class: 'questions--question' }, [
        h('p', { text: i === 1 ? '1. Which answer is old?' : '1. Which answer is new?' }),
        h('div', { class: 'single-choice--options' }, opts)
      ]), btn]);
      doc.body.appendChild(panel);
      return { opts, btn, panel };
    };
    const first = mount(1);
    first.btn.addEventListener('click', () => {
      first.btn.remove();
      first.opts[1].classList.add('single-choice--right');
      first.panel.appendChild(h('div', { text: '本次得分：86分' }));
      first.panel.appendChild(h('button', { text: '再做一次' }));
    });
    assert.strictEqual(await api.submitAiPage(first.btn, 'objective_choice'), false);
    assert.deepStrictEqual(plain(api.extractReviewFeedbackFromDom('objective_choice').confirmedByIndex), { 1: 'B' });
    first.panel.style.display = 'none';
    tabs[0].setAttribute('aria-selected', 'false');
    tabs[0].classList.remove('active');
    tabs[1].setAttribute('aria-selected', 'true');
    tabs[1].classList.add('active');
    const second = mount(2);
    let submitted = '';
    second.btn.addEventListener('click', () => {
      submitted = second.opts[0].classList.contains('selected') ? 'A' : 'B';
      second.btn.remove();
      second.panel.appendChild(h('div', { text: '本次得分：100分' }));
    });
    assert.strictEqual(await api.runAiFlowFromMainBtn('objective_choice', true), true, api.getStepText());
    assert.strictEqual(aiCalls, 1);
    assert.strictEqual(submitted, 'A');
  } finally {
    sb.cleanup();
  }
});

test('69c.follow_reading_score_and_receipt_confirmation: 跟读按本次成绩与在途回执核对交卷', async () => {
  for (const scenario of ['stale-banner', 'late-error', 'still-pending', 'late-success', 'slow-no-score']) {
    let probes = 0;
    let showScore = () => {};
    const submitPath = '/course/api/v3/submit/u1g1';
    const sb = loadContentSandbox({ fastTimers: true, onRuntimeMessage: async (msg) => {
      if (msg.type !== 'GET_SUBMIT_RECEIPT') return { ok: true, ack: true, guide: true };
      probes++;
      if (scenario === 'stale-banner') return { ok: true, receipts: [] };
      if (probes < (scenario === 'slow-no-score' ? 9 : 3) || scenario === 'still-pending') {
        return { ok: true, receipts: [], pending: [{ startedAt: msg.t, urlPathAndQuery: submitPath }] };
      }
      if (scenario === 'slow-no-score') showScore();
      const ok = scenario !== 'late-error';
      return { ok: true, receipts: [mockFinalSubmitReceipt(msg.t, { path: submitPath, ok, statusCode: ok ? 200 : 500 })] };
    } });
    try {
      const { doc, h, api, win } = sb;
      await api.boot();
      const oldHash = win.location.hash;
      const staleScore = h('div', { class: 'sentenceOverall-fixture', text: '本次得分：86分' });
      const freshScore = h('div');
      showScore = () => { freshScore.textContent = '本次得分：100分'; };
      const submit = h('button', { text: '提交' });
      doc.body.appendChild(h('section', { id: 'main-top' }, [staleScore, freshScore, submit]));
      let clicks = 0;
      submit.addEventListener('click', () => {
        clicks++;
        submit.remove();
        if (scenario !== 'slow-no-score') showScore();
      });
      const result = await api.submitAndEnterDetail(submit);
      assert.strictEqual(result, scenario !== 'late-error' && scenario !== 'still-pending', scenario + ': ' + api.getStepText());
      assert.strictEqual(clicks, 1);
      assert.strictEqual(win.location.hash, oldHash, '本次成绩已出或请求尚未确认时均无需探测复习路由');
      if (scenario === 'late-error') assert.match(api.getStepText(), /待核对.*HTTP 500/);
      if (scenario === 'still-pending') assert.match(api.getStepText(), /待核对.*尚未返回结果/);
      if (scenario !== 'stale-banner') assert.ok(probes >= 3, '必须继续探测已知在途请求');
    } finally {
      sb.cleanup();
    }
  }
});

test('70.next_exercise_clicks_nested_controls_and_tracks_same_route_tabs', async () => {
  for (const automatic of [false, true]) {
    const sandbox = loadContentSandbox({ fastTimers: true });
    try {
      const { api, doc, h, win } = sandbox;
      const startHash = win.location.hash;
      const submit = h('button', { text: '提交' });
      const result = h('div', {}, [h('span', { text: '本次得分' }), h('span', { text: '100' }), h('button', { text: '再做一次' })]);
      const exercise = h('section', {}, [automatic ? submit : result]);
      const firstTab = h('button', { role: 'tab', 'aria-selected': 'true', text: '练习1' });
      const secondTab = h('button', { role: 'tab', 'aria-selected': 'false', text: '练习2' });
      const thirdTab = h('button', { role: 'tab', 'aria-selected': 'false', text: '练习3' });
      const wrap = (tab, style) => automatic ? tab : h('li', { class: 'circleTabItem-2Nvif ' + style }, [tab]);
      doc.body.appendChild(h('ul', { role: 'tablist' }, [wrap(firstTab, 'selected'), wrap(secondTab, 'inactive'), wrap(thirdTab, '')]));
      doc.body.appendChild(exercise);
      await api.boot();

      let clicks = 0;
      let thirdClicks = 0;
      secondTab.addEventListener('click', () => {
        clicks++;
        firstTab.setAttribute('aria-selected', 'false');
        secondTab.setAttribute('aria-selected', 'true');
        if (!automatic) {
          firstTab.parentElement.classList.remove('selected');
          secondTab.parentElement.classList.remove('inactive');
          secondTab.parentElement.classList.add('selected');
        }
        exercise.textContent = '';
        exercise.appendChild(h('button', { text: '提交' }));
      });
      thirdTab.addEventListener('click', () => { thirdClicks++; });
      if (automatic) {
        api.setAutoNext(true);
        submit.addEventListener('click', () => {
          submit.remove();
          exercise.appendChild(result);
        });
        assert.strictEqual(await api.submitAiPage(submit, 'objective_choice'), true);
      } else {
        api.uiNextSecBtn.click();
      }
      await new Promise((resolve) => win.setTimeout(resolve, 1100));
      assert.strictEqual(clicks, 1, '应点击第二个练习的实际按钮一次');
      assert.strictEqual(thirdClicks, 0, '本次只跳一个练习');
      assert.strictEqual(firstTab.getAttribute('aria-selected'), 'false');
      assert.strictEqual(secondTab.getAttribute('aria-selected'), 'true');
      assert.strictEqual(win.location.hash, startHash, '同小节练习切换允许 URL 不变');
    } finally {
      sandbox.cleanup();
    }
  }
});

test('71.sequence_pc_matching_verifies_every_row_after_rerender', async () => {
  for (const useNativeDrag of [false, true]) {
    let onNativeDrag = () => {};
    const sandbox = loadContentSandbox({
      fastTimers: true,
      onRuntimeMessage: async (msg) => {
        if (msg.type === 'CDP_ATTACH') return { ok: useNativeDrag };
        if (msg.type === 'CDP_POINTER') {
          if (!useNativeDrag) throw new Error('调试器挂载失败后不得发送鼠标指令');
          if (msg.kind === 'drag') onNativeDrag(msg);
        }
        return { ok: true, ack: true, guide: true };
      }
    });
    let settleTimer;
    try {
      const { api, ctx, doc, h, win } = sandbox;
      ctx.DragEvent = ctx.Event;
      ctx.DataTransfer = class {
        constructor() { this.data = new Map(); }
        setData(type, value) { this.data.set(type, value); }
        getData(type) { return this.data.get(type) || ''; }
      };
      const mockComputedStyle = ctx.getComputedStyle;
      ctx.getComputedStyle = win.getComputedStyle = (el) => ({
        ...mockComputedStyle(el), position: (el && el.style.position) || 'static'
      });

      const prompts = ['Read a story', 'Warm the room', 'Order a meal', 'See a predator', 'Go to work'];
      const labels = ['Book', 'Meal', 'Tiger', 'Job', 'Fireplace'];
      const initial = ['A', 'B', 'C', 'D', 'E'];
      const expected = ['A', 'E', 'B', 'C', 'D'];
      let order = initial.slice();
      let cards = [];
      let sourceIndex = -1;
      let sawDrag = false;
      let nativeDrags = 0;
      let syntheticDrags = 0;
      let submitClicks = 0;
      let dropMode = 'ignored';
      let finishOnDragEnd = null;
      const swaps = [];
      const tableBody = h('tbody');
      const table = h('table', { class: 'sequence-pc--sequence-table-1vFDc' }, [tableBody]);
      const submit = h('button', { text: '提交' });
      submit.addEventListener('click', () => { submitClicks++; });
      table.addEventListener('dragend', () => {
        if (finishOnDragEnd) {
          settleTimer = setTimeout(finishOnDragEnd, 34);
          finishOnDragEnd = null;
        }
      });
      doc.body.appendChild(h('div', { id: 'main-top', class: 'pclayout--main' }, [table, submit]));

      const commitSwap = (from, to) => {
        swaps.push([from, to]);
        [order[from], order[to]] = [order[to], order[from]];
        renderRows();
      };
      const receiveDrop = (from, to) => {
        if (dropMode === 'ignored') return;
        if (dropMode === 'held' || swaps.length === 1) {
          const source = cards[from];
          const floating = source.cloneNode(true);
          floating.style.position = 'fixed';
          floating._rect.top = cards[to].getBoundingClientRect().top;
          source.parentElement.replaceChild(floating, source);
          cards[from] = floating;
          if (dropMode === 'held') return;
          const finish = () => commitSwap(from, to);
          if (useNativeDrag) settleTimer = setTimeout(finish, 34);
          else finishOnDragEnd = finish;
          return;
        }
        commitSwap(from, to);
      };
      const renderRows = () => {
        while (tableBody.firstChild) tableBody.removeChild(tableBody.firstChild);
        cards = [];
        order.forEach((letter, index) => {
          const card = h('div', {
            class: 'sequence-pc-card--item-3CfJy',
            draggable: 'true',
            rect: { left: 300, top: 100 + 75 * index, width: 280, height: 40 }
          }, [
            h('div', { class: 'sequence-pc-card--caption-item-1Z3e-', text: letter + '.' }),
            h('div', { class: 'html-view', text: labels[initial.indexOf(letter)] })
          ]);
          card.addEventListener('dragstart', (event) => {
            syntheticDrags++;
            sourceIndex = index;
            sawDrag = false;
            event.dataTransfer.setData('text/plain', letter);
          });
          card.addEventListener('drag', () => {
            if (sourceIndex === index) sawDrag = true;
          });
          card.addEventListener('dragover', (event) => { event.preventDefault(); });
          card.addEventListener('drop', (event) => {
            if (sourceIndex < 0 || sourceIndex === index
              || event.dataTransfer.getData('text/plain') !== order[sourceIndex]) return;
            const from = sourceIndex;
            assert.ok(sawDrag, '合成拖动需触发源卡片 drag');
            sourceIndex = -1;
            receiveDrop(from, index);
          });
          cards.push(card);
          tableBody.appendChild(h('tr', {}, [
            h('td', {}, [h('div', { class: 'html-view', text: prompts[index] })]),
            h('td', {}, [h('div', {}, [card])]),
            h('td')
          ]));
        });
      };
      doc.elementFromPoint = (x, y) => cards.find((card) => {
        const rect = card.getBoundingClientRect();
        return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      }) || null;
      onNativeDrag = (msg) => {
        nativeDrags++;
        const from = cards.indexOf(doc.elementFromPoint(msg.x, msg.y));
        const to = cards.indexOf(doc.elementFromPoint(msg.toX, msg.toY));
        assert.ok(from >= 0 && to >= 0 && from !== to, '可信拖动须命中两个不同的卡片');
        receiveDrop(from, to);
      };
      const dragCount = () => nativeDrags + syntheticDrags;
      const readLayout = () => cards.map((card) => card.firstChild.textContent.slice(0, 1));
      const toResult = (layout) => ({
        ok: true,
        structured: { done: true, actions: layout.map((value, i) => ({ id: 'C' + (i + 1), op: 'select', value })) }
      });

      renderRows();
      await api.boot();
      assert.strictEqual(api.detectPageProfile().pageKind, 'generic_exercise');
      const before = api.extractPageForAi('generic_exercise');
      assert.deepStrictEqual(plain(before.controls.map((c) => c.controlType)), initial.map(() => 'sequence_match'));
      before.controls.forEach((control, index) => {
        assert.strictEqual(control.id, 'C' + (index + 1));
        assert.ok(control.stem.includes(prompts[index]), '每个控件应保留所在行的题干');
        assert.deepStrictEqual(plain(control.options), initial.map((letter, i) => letter + '. ' + labels[i]));
      });

      const invalid = toResult(['A', 'E', 'B', 'B', 'D']);
      assert.strictEqual(await api.applyGenericExerciseActions(invalid), 0, '重复选项不能形成一一匹配');
      assert.deepStrictEqual(readLayout(), initial);
      assert.strictEqual(dragCount(), 0, '校验整组答案应早于第一次拖动');

      const solution = toResult(expected);
      assert.strictEqual(await api.applyAiResultToPage('generic_exercise', solution, true), false, '无实际换位不得进入提交');
      assert.strictEqual(submitClicks, 0);
      assert.deepStrictEqual(readLayout(), initial);
      assert.strictEqual(dragCount(), 1, '未生效的拖动不得重复发送');

      dropMode = 'held';
      const beforeHeld = dragCount();
      assert.strictEqual(await api.applyAiResultToPage('generic_exercise', solution, true), false, '拖动预览停留时不得进入提交');
      assert.strictEqual(submitClicks, 0);
      assert.strictEqual(dragCount(), beforeHeld + 1, '拖动预览未清除时不得开始下一次操作');
      assert.ok(cards.some((card) => card.style.position === 'fixed'), '复现源卡片在移动位置的拖动预览');
      renderRows();

      dropMode = 'settled';
      const beforeSuccess = dragCount();
      assert.strictEqual(await api.applyGenericExerciseActions(solution), 5, '需等拖动预览消失并核实整组配对');
      assert.deepStrictEqual(readLayout(), expected, '每次重渲染后都应重新定位卡片，完成整组匹配');
      assert.deepStrictEqual(swaps, [[4, 1], [4, 2], [4, 3]], '保留已正确的行并按实际换位顺序执行');
      assert.strictEqual(dragCount(), beforeSuccess + 3, '第二次拖动延迟提交时不得重复发送');
      assert.strictEqual(useNativeDrag ? syntheticDrags : nativeDrags, 0, '一次运行只使用对应的拖动方式');
      assert.ok(useNativeDrag ? nativeDrags > 0 : syntheticDrags > 0);

      const completedDragCount = dragCount();
      assert.strictEqual(await api.applyGenericExerciseActions(solution), 5);
      assert.strictEqual(dragCount(), completedDragCount, '重复执行已完成的方案不得再次拖动');
      assert.deepStrictEqual(readLayout(), expected);

      submit.scrollIntoView = () => { order = initial.slice(); renderRows(); };
      assert.strictEqual(await api.applyAiResultToPage('generic_exercise', solution, true), false);
      assert.strictEqual(submitClicks, 0, '点击前配对排列被重置时必须暂停提交');
      assert.deepStrictEqual(readLayout(), initial);
    } finally {
      clearTimeout(settleTimer);
      sandbox.cleanup();
    }
  }
});

// 72. 进度面板保留命名入口，且必须等新题面出现才确认跳转。
test('72.course_leaf_entry_page: 命名首页、旧缓存默认入口和旧题面拦截', async () => {
  const course = 'course-v1:Test+T1+2025';
  const prefix = '#/' + course + '/courseware/u6/u6g114/u6g149/';
  const sandbox = loadContentSandbox({
    hash: prefix + 'u6g233/p_1',
    fetch: async () => new MockResponse({ units: [
      { id: 'u6', children: [{ id: 'u6g114', name: '人物示例', children: [
        { id: 'u6g149', children: [
          { id: 'u6g234', name: '练习1', children: [
            { id: 'shortanswer', tab_type: 'text' }, { id: 'oral_presentation' }
          ] },
          { id: 'u6g235', name: '练习2', sequences: { default: [{ id: 'oral_presentation' }] } }
        ] }
      ] }] }
    ] })
  });
  const { api, doc, h, win, cleanup } = sandbox;
  try {
    const oldLink = h('a', { title: '旧章节', href: 'javascript:void(0)', text: '旧章节' });
    doc.body.appendChild(h('li', { class: 'menuline-item-active menuline-item-group' }, [
      h('div', { class: 'menuline-item-content' }, [oldLink])
    ]));
    const main = h('main', { id: 'main-top' }, [
      h('div', { class: 'individual-presentation' }, [
        h('div', { class: 'individual-presentation--_text', text: 'Previous speaking question.' })
      ])
    ]);
    doc.body.appendChild(main);
    await api.boot();

    const catalog = await api.collectCourseSections(course);
    assert.deepStrictEqual(plain(catalog.items.map((item) => [item.leaf, item.entryPage])),
      [['u6g234', 'shortanswer'], ['u6g235', 'oral_presentation']]);
    assert.strictEqual(api.jumpToCourseLeaf(catalog.items[0]), true);
    assert.strictEqual(win.location.hash, prefix + 'u6g234/shortanswer');
    assert.strictEqual(api.detectPageProfile().pageKind, 'loading', '地址已变不能把旧题当成目标练习');
    assert.ok(!api.uiMsg.textContent.includes('已跳转到'));
    assert.strictEqual(await api.runAiAssist('speaking_open', { autoAction: 'ref' }), null);

    oldLink.setAttribute('title', '人物示例');
    assert.strictEqual(api.detectPageProfile().pageKind, 'loading', '目录标题先更新但旧题仍在时继续等');
    main.textContent = '';
    main.appendChild(h('textarea', { class: 'writing--textarea', 'aria-label': 'Write an example' }));
    assert.strictEqual(api.detectPageProfile().pageKind, 'short_answer');
    await delay(160);
    assert.match(api.uiMsg.textContent, /已跳转到.*练习1/);

    const oldCache = Object.assign({}, catalog.items[1], { entryPage: '' });
    assert.strictEqual(api.jumpToCourseLeaf(oldCache), true);
    assert.strictEqual(win.location.hash, prefix + 'u6g235/__main', '旧目录数据也应让网站选择默认页');
    assert.strictEqual(api.detectPageProfile().pageKind, 'loading');

    win.location.hash = prefix + 'u6g234/shortanswer';
    assert.strictEqual(api.detectPageProfile().pageKind, 'short_answer', '跳转途中返回原页要取消等待');
    assert.strictEqual(api.jumpToCourseLeaf(oldCache), true);
    win.location.hash = prefix + 'u6g235/oral_presentation';
    main.textContent = '';
    main.appendChild(h('div', { class: 'individual-presentation', text: 'A new speaking question.' }));
    assert.strictEqual(api.detectPageProfile().pageKind, 'speaking_open');
  } finally {
    cleanup();
  }
});

// 73. 同一命名页补出页码、时限时，只让参考稿展示容错。
test('73.speaking_reference_late_metadata: 补齐页码和时限仍显示参考稿，作答沿用严格身份', async () => {
  const requests = [];
  const sandbox = loadContentSandbox({
    hash: '#/course-v1:Test+T1+2025/u6/u6g234/oral_presentation',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return {
        ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
        originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
        serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1'
      };
      if (msg.type === 'AI_CHAT') return new Promise((resolve) => requests.push({ resolve, payload: msg.payload }));
      return { ok: true };
    }
  });
  const { api, h, doc, cleanup } = sandbox;
  try {
    const question = h('div', { class: 'individual-presentation--_text', text: 'Describe a helpful friend.' });
    const limit = h('div', { class: 'record-timer' });
    const step = h('div', { class: 'pclayout--step' });
    doc.body.appendChild(h('div', { class: 'individual-presentation' }, [question, limit, step]));
    await api.boot();
    const draft = api.runAiAssist('speaking_open', { autoAction: 'ref' });
    await delay(10);
    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].payload.pageInfo, '');
    assert.strictEqual(requests[0].payload.maxRecordSeconds, undefined);
    step.textContent = '2/2';
    limit.textContent = '限时 60 秒';
    api.renderAiCardState();
    assert.strictEqual(api.uiAiBody.querySelector('.uh-ai-run-btn').disabled, true, '补出页码后继续显示生成中');

    requests[0].resolve({ ok: true, structured: { answer: 'My friend always makes time to help.' } });
    assert.ok(await draft, '同一题的参考稿应该立即显示');
    assert.match(api.uiAiBody.querySelector('.uh-ai-result textarea').value, /makes time to help/);
    assert.strictEqual(api.getCachedAiEntry(api.getCurSecKey(), 'speaking_open'), null,
      '旧时限生成结果不进入新时限的自动作答缓存');

    question.textContent = 'Describe a memorable trip.';
    step.textContent = '';
    limit.textContent = '';
    const automatic = api.runAiAssist('speaking_open', { autoAction: 'submit' });
    await delay(10);
    assert.strictEqual(requests.length, 2);
    step.textContent = '2/2';
    limit.textContent = '限时 30 秒';
    requests[1].resolve({ ok: true, structured: { answer: 'I took a memorable trip.' } });
    assert.strictEqual(await automatic, null, '时限变化时自动作答继续按严格校验拦截');
    assert.ok(!api.uiAiBody.querySelector('.uh-ai-result'), '自动回包未通过时限校验时不能显示为可作答结果');

    const previousPage = api.runAiAssist('speaking_open', { autoAction: 'ref' });
    await delay(10);
    assert.strictEqual(requests.length, 3);
    step.textContent = '1/2';
    requests[2].resolve({ ok: true, structured: { answer: 'Reply for page two.' } });
    assert.strictEqual(await previousPage, null, '两个明确且不同的页码不能共用在途回包');
  } finally {
    cleanup();
  }
});

// 74. 跟读页由原组件延迟显示，同路由、同题数翻页时仍及时更新。
test('74.follow_reading_observer: 同一地址迟到的跟读组件、翻页和回前台刷新', async () => {
  const sandbox = loadContentSandbox({ hash: '#/course-v1:Test+T1+2025/u10/u10g221/p_1' });
  const { api, doc, h, ctx, cleanup } = sandbox;
  try {
    let onMutation;
    let observed;
    ctx.MutationObserver = class {
      constructor(fn) { onMutation = fn; }
      observe(_target, options) { observed = options; }
    };
    const step = h('div', { class: 'stepInfo-1od1t', text: '1/2' });
    const reading = h('ol', { class: 'sentencesToRead--wrapper', style: { display: 'none' } },
      Array.from({ length: 4 }, (_, index) => h('li', { class: 'sentencesToRead--item', text: 'Sentence ' + (index + 1) }, [
        h('svg', { class: 'sentencesToRead--record-circle-player' }),
        h('svg', { class: 'sentencesToRead--record-circle-player-right' })
      ])));
    doc.body.appendChild(h('main', { id: 'main-top' }, [step, reading]));
    await api.boot();
    assert.match(api.uiProfileTxt.textContent, /等待题目加载/);
    assert.ok(observed.attributes && observed.attributeFilter.includes('style'));

    reading.style.display = '';
    onMutation([{ type: 'attributes', attributeName: 'style', target: reading }]);
    await delay(210);
    assert.match(api.uiProfileTxt.textContent, /4题.*第 1\/2 页/);
    assert.strictEqual(api.uiBox._shadow.querySelector('.uh-post-bar').style.display, 'flex');

    step.textContent = '2/2';
    onMutation([{ type: 'childList', target: step }]);
    await delay(210);
    assert.match(api.uiProfileTxt.textContent, /4题.*第 2\/2 页/);

    doc.hidden = true;
    step.textContent = '1/2';
    onMutation([{ type: 'childList', target: step }]);
    doc.hidden = false;
    doc.dispatchEvent({ type: 'visibilitychange' });
    assert.match(api.uiProfileTxt.textContent, /4题.*第 1\/2 页/);
  } finally {
    cleanup();
  }
});

// 75. 已有的停靠和悬浮位置都避开实测的顶部页签区域。
test('75.panel_course_nav_clearance: 贴边和旧悬浮坐标让开顶部标签', async () => {
  for (const position of [null, { left: 835, top: 8 }]) {
    const { api, doc, h, localStore, win, cleanup } = loadContentSandbox();
    try {
      const nav = h('div', { class: 'tabList-27Jhp', rect: { left: 24, top: 54, width: 1090, height: 46 } }, [
        h('div', { class: 'tabItem-3I72v active' }, [h('span', { class: 'tabName-1lOOI', text: '练一练' })])
      ]);
      doc.body.appendChild(nav);
      if (position) localStore.setItem('unipusHelperPos', JSON.stringify(position));
      await api.boot();
      assert.strictEqual(api.uiBox.style.top, '106px');
      assert.strictEqual(api.uiBox.style.getPropertyValue('--uh-course-nav-inset'), '106px');

      nav._rect.height = 62;
      if (position) api.uiBox._rect.top = 8;
      win.dispatchEvent({ type: 'resize' });
      assert.strictEqual(api.uiBox.style.top, '122px');
    } finally {
      cleanup();
    }
  }
});

// 76. v3.5.7 回归：同组重定向与超时迟到恢复（保留旧题面拦截）、口语短时限超词提醒、纯样式监听过滤。
test('76.v357_jump_redirect_late_recovery_speaking_overlimit_and_style_filter', async () => {
  // 1) 同组重定向 p_1 -> p_2、超时后旧题面保护与迟到恢复后翻页不重卡
  {
    const course = 'course-v1:Test+T1+2025';
    const prefix = '#/' + course + '/courseware/u6/u6g114/u6g149/';
    const sandbox = loadContentSandbox({
      fastTimers: true,
      fastTimerCapMs: 2,
      hash: prefix + 'u6g233/p_1',
      fetch: async () => new MockResponse({
        units: [{
          id: 'u6',
          children: [{
            id: 'u6g114',
            name: '人物示例',
            children: [{
              id: 'u6g149',
              children: [
                { id: 'u6g234', name: '练习1', sequences: { default: [{ id: 'p_1' }] } },
                { id: 'u6g235', name: '练习2', sequences: { default: [{ id: 'p_1' }] } }
              ]
            }]
          }]
        }]
      })
    });
    const { api, doc, h, win, cleanup } = sandbox;
    try {
      const activeTitle = h('a', { title: '人物示例', href: 'javascript:void(0)', text: '人物示例' });
      doc.body.appendChild(h('li', { class: 'menuline-item-active menuline-item-group' }, [
        h('div', { class: 'menuline-item-content' }, [activeTitle])
      ]));
      const main = h('main', { id: 'main-top' }, [
        h('div', { class: 'individual-presentation' }, [
          h('div', { class: 'individual-presentation--_text', text: 'Origin speaking question.' })
        ])
      ]);
      doc.body.appendChild(main);
      await api.boot();

      const catalog = await api.collectCourseSections(course);
      assert.strictEqual(api.jumpToCourseLeaf(catalog.items[0]), true);
      assert.strictEqual(win.location.hash, prefix + 'u6g234/p_1');
      // 平台立即重定向到同组第 2 页，但旧题面仍挂在屏幕上
      win.location.hash = prefix + 'u6g234/p_2';
      assert.strictEqual(api.detectPageProfile().pageKind, 'loading', '同组重定向但旧题面未换前必须保持 loading');

      // 新第 2 页题面挂载后立即恢复识别并提示已跳转
      main.textContent = '';
      main.appendChild(h('div', { class: 'individual-presentation' }, [
        h('div', { class: 'individual-presentation--_text', text: 'Redirected page 2 question.' })
      ]));
      assert.strictEqual(api.detectPageProfile().pageKind, 'speaking_open', '重定向到同组第 2 页新题面后应退出 loading');
      await delay(30);
      assert.match(api.uiMsg.textContent, /已跳转到.*练习1/);

      // 跳往第 2 节并保持旧 DOM 直到确认超时
      assert.strictEqual(api.jumpToCourseLeaf(catalog.items[1]), true);
      assert.strictEqual(win.location.hash, prefix + 'u6g235/p_1');
      for (let i = 0; i < 40 && !/未看到目标练习/.test(api.uiMsg.textContent); i++) {
        await delay(10);
      }
      assert.match(api.uiMsg.textContent, /未看到目标练习/);
      assert.strictEqual(api.detectPageProfile().pageKind, 'loading', '超时后若旧题面仍在屏幕上不得放行错题');

      // 目标首页迟到渲染后恢复识别，随后同组翻页 p_1 -> p_2 不得重新卡住
      main.textContent = '';
      main.appendChild(h('div', { class: 'individual-presentation' }, [
        h('div', { class: 'individual-presentation--_text', text: 'Late target p_1 question.' })
      ]));
      assert.strictEqual(api.detectPageProfile().pageKind, 'speaking_open', '目标首页迟到渲染后应恢复识别');
      win.location.hash = prefix + 'u6g235/p_2';
      main.textContent = '';
      main.appendChild(h('div', { class: 'individual-presentation' }, [
        h('div', { class: 'individual-presentation--_text', text: 'Subsequent p_2 question.' })
      ]));
      assert.strictEqual(api.detectPageProfile().pageKind, 'speaking_open', '迟到恢复并清除等待状态后再翻页不得重卡');
    } finally {
      cleanup();
    }
  }

  // 2) 口语 20 秒题出现约 49 秒长稿：展示限时、显示超限提醒、晚加载刷新与删减消警
  {
    const sandbox = loadContentSandbox({
      fastTimers: true,
      fastTimerCapMs: 2,
      hash: '#/course-v1:Test+T1+2025/u6/u6g234/oral_presentation',
      onRuntimeMessage: async (msg) => {
        if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
        if (msg.type === 'GET_AI_CONFIG') {
          return {
            ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
            originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
            serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1'
          };
        }
        if (msg.type === 'AI_CHAT') {
          return {
            ok: true,
            structured: { answer: Array(108).fill('practice').join(' ') }
          };
        }
        return { ok: true };
      }
    });
    const { api, doc, h, cleanup } = sandbox;
    try {
      const question = h('div', { class: 'individual-presentation--_text', text: 'Talk briefly about your favorite hobby.' });
      const limit = h('div', { class: 'record-timer' });
      const step = h('div', { class: 'pclayout--step' });
      doc.body.appendChild(h('div', { class: 'individual-presentation' }, [question, limit, step]));
      await api.boot();

      const res = await api.runAiAssist('speaking_open', { autoAction: 'ref' });
      assert.ok(res);
      assert.strictEqual(api.uiAiBody.querySelector('.uh-ai-result .uh-ai-warn-box'), null, '未加载限时前不应误报超时');

      // 参考稿展示后，页面才晚加载出页码和 20 秒录音时限
      step.textContent = '2/2';
      limit.textContent = '限时 20 秒';
      api.renderAiCardState();

      const ta = api.uiAiBody.querySelector('.uh-ai-result textarea');
      assert.ok(ta && ta.value.includes('practice'), '晚加载限时后应保留参考稿');
      const secLabels = Array.from(api.uiAiBody.querySelectorAll('.uh-ai-sec-label')).map((el) => el.textContent);
      assert.ok(secLabels.some((t) => /108 词 ≈ 49s \/ 限时 20s/.test(t)), '标题应同步显示估算秒数与限时 20s');
      const warn = api.uiAiBody.querySelector('.uh-ai-result .uh-ai-warn-box');
      assert.ok(warn && /20s/.test(warn.textContent), '超限长稿应显示 .uh-ai-warn-box 超限提醒');
      assert.strictEqual(api.getCachedAiEntry(api.getCurSecKey(), 'speaking_open'), null, '旧时限长稿不进入严格缓存');

      // 人工删减至 20s 以内后超限提醒自动消除
      ta.value = Array(20).fill('practice').join(' ');
      ta.dispatchEvent({ type: 'input' });
      assert.strictEqual(api.uiAiBody.querySelector('.uh-ai-result .uh-ai-warn-box'), null, '删减至时限内应移除超限提醒');
    } finally {
      cleanup();
    }
  }

  // 3) MutationObserver 过滤进度条 width 等纯非显隐 style 变化
  {
    const sandbox = loadContentSandbox({
      fastTimers: true,
      fastTimerCapMs: 2,
      hash: '#/course-v1:Test+T1+2025/u10/u10g221/p_1'
    });
    const { api, doc, h, ctx, cleanup } = sandbox;
    try {
      let onMutation;
      let observedOpts;
      ctx.MutationObserver = class {
        constructor(fn) { onMutation = fn; }
        observe(_target, options) { observedOpts = options; }
      };
      const progressBar = h('div', { class: 'audio-progress-bar', style: { width: '10%' } });
      const reading = h('ol', { class: 'sentencesToRead--wrapper', style: { display: 'none' } }, [
        h('li', { class: 'sentencesToRead--item', text: 'Read sentence one.' }, [
          h('svg', { class: 'sentencesToRead--record-circle-player' })
        ])
      ]);
      doc.body.appendChild(h('main', { id: 'main-top' }, [progressBar, reading]));
      await api.boot();
      await delay(15);
      assert.strictEqual(observedOpts.attributeOldValue, true, '应开启 attributeOldValue 以比对新旧 style');

      let profileScanCount = 0;
      const origQsa = doc.querySelectorAll.bind(doc);
      doc.querySelectorAll = function (sel) {
        if (String(sel || '').includes('.ucp-video-box')) profileScanCount++;
        return origQsa(sel);
      };

      for (const w of ['20%', '30%', '40%']) {
        progressBar.style.width = w;
        onMutation([{ type: 'attributes', attributeName: 'style', oldValue: 'width:10%', target: progressBar }]);
        await delay(15);
      }
      assert.strictEqual(profileScanCount, 0, '三次纯进度宽度 style 变更不得触发重复题型扫描');

      reading.style.display = 'block';
      onMutation([{ type: 'attributes', attributeName: 'style', oldValue: 'display:none', target: reading }]);
      await delay(20);
      assert.ok(profileScanCount >= 1, 'display 显隐变更仍应正常触发页面刷新');
      assert.match(api.uiProfileTxt.textContent, /1题/);
    } finally {
      cleanup();
    }
  }
});

// 77. v3.5.8 回归：进度列表按下期间防重绘吞点击、死节点自动回退 hash 直跳、同 hash 跨页签单次切回。
test('77.v358_scan_list_pointer_hold_and_catalog_jump_hash_fallback', async () => {
  const course = 'course-v1:Test+T1+2025';
  const prefix = '#/' + course + '/courseware/u6/u6g114/u6g149/';

  // 1) 按下条目期间后台刷新调用 renderCourseScanUI 不销毁按钮，松手后首点成功且下一帧自动补刷
  {
    const sandbox = loadContentSandbox({
      fastTimers: true,
      fastTimerCapMs: 2,
      hash: prefix + 'u6g233/p_1'
    });
    const { api, doc, h, win, cleanup } = sandbox;
    try {
      await api.boot();
      assert.strictEqual(api.writeCourseScanCache({
        course,
        ts: Date.now(),
        source: 'server',
        items: [
          {
            course,
            leaf: 'u6g234',
            path: 'u6/u6g114/u6g149/u6g234',
            entryPage: 'shortanswer',
            title: '人物示例 · 练习1',
            secTitle: '人物示例',
            done: false,
            score: null
          }
        ]
      }), true);
      api.renderCourseScanUI();
      const rowBtn = api.uiScanList.querySelector('.uh-scan-item');
      assert.ok(rowBtn, '应渲染出待跳转条目按钮');

      // 按下瞬间触发异步重绘（例如增量扫描更新分数）
      rowBtn.dispatchEvent({ type: 'pointerdown', target: rowBtn });
      assert.strictEqual(api.writeCourseScanCache({
        course,
        ts: Date.now(),
        source: 'server',
        items: [
          {
            course,
            leaf: 'u6g234',
            path: 'u6/u6g114/u6g149/u6g234',
            entryPage: 'shortanswer',
            title: '人物示例 · 练习1',
            secTitle: '人物示例',
            done: true,
            score: 76
          }
        ]
      }), true);
      api.renderCourseScanUI();
      assert.ok(api.uiScanList.contains(rowBtn), '按下至松开前不得清空重建列表导致原按钮脱离 DOM');
      assert.ok(!rowBtn.textContent.includes('76分'), '按下期间列表节点应保持原样，延后重建');

      doc.dispatchEvent({ type: 'pointerup' });
      rowBtn.click();
      assert.strictEqual(win.location.hash, prefix + 'u6g234/shortanswer', '首次点击应立即生效并跳往目标页');

      await delay(15);
      const refreshedBtn = api.uiScanList.querySelector('.uh-scan-item');
      assert.ok(refreshedBtn && refreshedBtn !== rowBtn && refreshedBtn.textContent.includes('76分'),
        '松手并派发点击后应自动补刷挂起的列表更新');
    } finally {
      cleanup();
    }
  }

  // 2) 页面存在无响应 [data-group] 节点时单次 jumpToCourseLeaf 自动回退直设入口 hash；同 hash 跨页签单次切回
  {
    const sandbox = loadContentSandbox({
      fastTimers: true,
      fastTimerCapMs: 2,
      hash: prefix + 'u6g233/p_1'
    });
    const { api, doc, h, win, cleanup } = sandbox;
    try {
      const deadNode = h('div', { 'data-group': 'u6g234', text: '无响应目录节点' });
      const activeTitle = h('a', { title: '人物示例', href: 'javascript:void(0)', text: '人物示例' });
      doc.body.appendChild(deadNode);
      doc.body.appendChild(h('li', { class: 'menuline-item-active menuline-item-group' }, [
        h('div', { class: 'menuline-item-content' }, [activeTitle])
      ]));
      const main = h('main', { id: 'main-top' }, [
        h('div', { class: 'individual-presentation' }, [
          h('div', { class: 'individual-presentation--_text', text: 'Origin speaking question.' })
        ])
      ]);
      doc.body.appendChild(main);
      await api.boot();

      const item = {
        course,
        leaf: 'u6g234',
        path: 'u6/u6g114/u6g149/u6g234',
        entryPage: 'shortanswer',
        title: '人物示例 · 练习1',
        secTitle: '人物示例',
        done: false,
        score: null
      };
      assert.strictEqual(api.jumpToCourseLeaf(item), true);
      assert.strictEqual(win.location.hash, prefix + 'u6g233/p_1', '点击无响应目录节点后初始尚未切换路由');

      main.textContent = '';
      main.appendChild(h('textarea', { class: 'writing--textarea', 'aria-label': 'Write response' }));
      for (let i = 0; i < 15 && win.location.hash !== prefix + 'u6g234/shortanswer'; i++) {
        await delay(5);
      }
      assert.strictEqual(win.location.hash, prefix + 'u6g234/shortanswer',
        '目录节点未响应时必须在同一跳内自动回退直设入口 hash，无需二次点击');
      await delay(25);
      assert.strictEqual(api.detectPageProfile().pageKind, 'short_answer');
      assert.match(api.uiMsg.textContent, /已跳转到.*练习1/);

      // 已在目标 hash，但激活停在「学习目标」主标签 + 练习2 子标签 -> 单次跳转同步切回「练一练」与「练习1」
      deadNode.remove();
      const tabGoal = h('div', { class: 'tabItem-1 active' }, [h('span', { class: 'tabName-1', text: '学习目标' })]);
      const tabPractice = h('div', { class: 'tabItem-2' }, [h('span', { class: 'tabName-2', text: '练一练' })]);
      const sub1 = h('button', { class: 'circleTabItem-1', role: 'tab', 'aria-selected': 'false', text: '练习1' });
      const sub2 = h('button', { class: 'circleTabItem-2 active', role: 'tab', 'aria-selected': 'true', text: '练习2' });
      tabPractice.addEventListener('click', () => {
        tabGoal.classList.remove('active');
        tabPractice.classList.add('active');
      });
      sub1.addEventListener('click', () => {
        sub2.classList.remove('active');
        sub2.setAttribute('aria-selected', 'false');
        sub1.classList.add('active');
        sub1.setAttribute('aria-selected', 'true');
      });
      doc.body.appendChild(h('div', { class: 'tabList-27Jhp' }, [tabGoal, tabPractice]));
      doc.body.appendChild(h('div', { role: 'tablist', class: 'circleTabsBoxContent-1' }, [sub1, sub2]));

      assert.strictEqual(api.jumpToCourseLeaf(item), true);
      await delay(25);
      assert.ok(tabPractice.classList.contains('active'), '单次跳转应同步从「学习目标」切回「练一练」');
      assert.strictEqual(sub1.getAttribute('aria-selected'), 'true', '单次跳转应同步从「练习2」切回「练习1」');
    } finally {
      cleanup();
    }
  }
});

// 78. v3.5.9 回归：progress/v2 优先取 record_grade 历史最高分、pass=0 无交卷记录不算 0 分、已做常规课节走 __main 复习入口。
test('78.v359_progress_v2_record_grade_best_score_unpassed_zero_and_done_review_entry', async () => {
  const course = 'course-v1:Test+T1+2025';
  const openId = 'oid_v359';
  const prefix = '#/' + course + '/courseware/u7/u7g190/';

  const sandbox = loadContentSandbox({
    fastTimers: true,
    fastTimerCapMs: 2,
    hash: prefix + 'u7g201/p_1',
    fetch: async (url) => {
      const u = String(url || '');
      if (u.includes('/course/api/course/')) {
        return new MockResponse({
          units: [{
            id: 'u7',
            caption: 'Unit 7',
            name: '地点类话题',
            children: [{
              id: 'u7g190',
              name: '自然地点',
              children: [
                { id: 'u7g201', name: '练习1', role: 'group', tab_type: 'task', sequences: { default: [{ id: 'p_1' }] } },
                { id: 'u7g202', name: '练习2', role: 'group', tab_type: 'task', sequences: { default: [{ id: 'p_1' }] } },
                { id: 'u7g203', name: '练习3', role: 'group', tab_type: 'task', sequences: { default: [{ id: 'p_1' }] } },
                { id: 'u7g204', name: '练习4', role: 'group', tab_type: 'task', sequences: { default: [{ id: 'p_1' }] } },
                { id: 'u7g205', name: '简答', role: 'group', tab_type: 'text', base: 'shortanswer', sequences: { default: [{ id: 'shortanswer' }] } }
              ]
            }]
          }]
        }, { status: 200 });
      }
      if (u.includes('/course/api/v2/course_progress/')) {
        return new MockResponse({
          code: 0,
          rt: {
            leafs: {
              u7g201: { state: { perm: 1, pass: 1 }, tab_type: 'task' },
              u7g202: { state: { perm: 1, pass: 1 }, tab_type: 'task' },
              u7g203: { state: { perm: 1, pass: 0 }, tab_type: 'task' },
              u7g204: { state: { perm: 1, pass: 1 }, tab_type: 'task' },
              u7g205: { state: { perm: 1, pass: 1 }, tab_type: 'text' }
            }
          }
        }, { status: 200 });
      }
      if (u.includes('/u7g201/progress/v2/')) {
        // 仅记录最近提交策略时才取最新分，不被历史最高分覆盖
        return new MockResponse({
          code: 0,
          data: {
            flowStrategy: { record_every_submit: true, record_max_submit: false },
            record_grade: { scorePct: 0.98, ts: 1795600000000 },
            state: { state: 1, pass: 1, lastSubmit: 1795601000, score_pct: 0.82, score_avg: 82 }
          }
        }, { status: 200 });
      }
      if (u.includes('/u7g202/progress/v2/')) {
        // 当前 state/last_pass 为 0，但历史最高分 record_grade / first_pass 为 94.3%
        return new MockResponse({
          code: 0,
          data: {
            flowStrategy: { record_every_submit: true, record_max_submit: true },
            strategy: { record_every_submit: null, record_max_submit: false },
            record_grade: { scorePct: 0.943, ts: 1795587795145 },
            first_pass: { datetime: 1795587795145, score_avg: 94.3, score_pct: 0.943 },
            last_pass: { datetime: 1795600000, lastSubmit: 1795600000, score_avg: 0, score_pct: 0, state: 1 },
            state: { state: 1, pass: 1, lastSubmit: 1795600000, score_avg: 0, score_pct: 0 }
          }
        }, { status: 200 });
      }
      if (u.includes('/u7g203/progress/v2/')) {
        // 仅点开未交卷：state=1, pass=0, score_pct=0, 无 lastSubmit/datetime/record_grade -> 算未做
        return new MockResponse({
          code: 0,
          data: {
            flowStrategy: { record_every_submit: true, record_max_submit: true },
            record_grade: null,
            first_pass: { datetime: null, score_avg: null, score_pct: null },
            last_pass: { datetime: null, lastSubmit: null, score_avg: null, score_pct: null, state: 0 },
            state: { state: 1, pass: 0, lastSubmit: null, score_avg: 0, score_pct: 0 }
          }
        }, { status: 200 });
      }
      if (u.includes('/u7g204/progress/v2/')) {
        // 真实空交 0 分（含 lastSubmit 时间戳且无高分 record_grade）-> 保留 done:true, score:0
        return new MockResponse({
          code: 0,
          data: {
            flowStrategy: { record_every_submit: true, record_max_submit: true },
            record_grade: { scorePct: 0, ts: 1795539797665 },
            state: { state: 1, pass: 0, lastSubmit: 1795541599, score_avg: 0, score_pct: 0 }
          }
        }, { status: 200 });
      }
      if (u.includes('/u7g205/progress/v2/')) {
        return new MockResponse({
          code: 0,
          data: {
            flowStrategy: { record_every_submit: true, record_max_submit: true },
            record_grade: { scorePct: 0.92, ts: 1795587795145 },
            state: { state: 1, pass: 1, lastSubmit: 1795587795, score_pct: 0.92 }
          }
        }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    }
  });

  const { api, doc, h, localStore, win, cleanup } = sandbox;
  try {
    localStore.setItem('open_id', openId);
    localStore.setItem('unipusHelperScanThreshold', '90');
    await api.boot();

    const scanRes = await api.runCourseProgressScan();
    assert.ok(scanRes && Array.isArray(scanRes.items));
    const byLeaf = Object.fromEntries(scanRes.items.map((it) => [it.leaf, it]));

    assert.strictEqual(byLeaf.u7g202.done, true);
    assert.strictEqual(byLeaf.u7g202.score, 94.3, '当前本次为 0 分时必须保留 record_grade 历史最高 94.3 分');
    assert.strictEqual(byLeaf.u7g201.done, true);
    assert.strictEqual(byLeaf.u7g201.score, 82, '仅记末次提交策略应采用最新提交 82 分');
    assert.strictEqual(byLeaf.u7g203.done, false, '仅打开未交卷（pass=0 且无交卷证据）不得误判为已做 0 分');
    assert.strictEqual(byLeaf.u7g203.score, null);
    assert.strictEqual(byLeaf.u7g204.done, true, '带 lastSubmit 的真实 0 分空交保留 done:true');
    assert.strictEqual(byLeaf.u7g204.score, 0);

    // 增量同步同样保留历史分数及其精度。
    await api.syncCourseScanIncremental({ leaves: ['u7g202'], reason: 'periodic' });
    const afterInc = api.readCourseScanCache(course).items.find((it) => it.leaf === 'u7g202');
    assert.strictEqual(afterInc.score, 94.3);

    // 已做常规 p_1 课节走 __main 复习分派，未做 p_1 仍直达 p_1，shortanswer 保持 shortanswer
    const main = h('main', { id: 'main-top' });
    doc.body.appendChild(main);

    assert.strictEqual(api.jumpToCourseLeaf(byLeaf.u7g202), true);
    assert.strictEqual(win.location.hash, prefix + 'u7g202/__main', '已做常规跟读应交回 __main 打开复习页');

    win.location.hash = prefix + 'u7g202/p_1?sequence=review';
    main.appendChild(h('ol', { class: 'sentencesToRead--wrapper' }, [
      h('li', { class: 'sentencesToRead--item', text: 'Done sentence.' })
    ]));
    assert.strictEqual(api.detectPageProfile().pageKind, 'speaking_record');

    assert.strictEqual(api.jumpToCourseLeaf(byLeaf.u7g203), true);
    assert.strictEqual(win.location.hash, prefix + 'u7g203/p_1', '未做常规练习仍直达 entryPage p_1');

    assert.strictEqual(api.jumpToCourseLeaf(byLeaf.u7g205), true);
    assert.strictEqual(win.location.hash, prefix + 'u7g205/shortanswer', '已做命名简答首页继续直达 shortanswer');
  } finally {
    cleanup();
  }
});

// 79. v3.5.10 回归：未点开新小节 state:null 归未做、确认框与网络报错框同名「确定」分离清锁、无提交页同步进度、增量同步清零分、跳过直指 /p_1、AI 监听减负。
test('79.v3510_unopened_null_state_confirm_alert_separation_autosave_sync_and_watch_filter', async () => {
  const course = 'course-v1:Test+T3510+2025';
  const openId = 'oid_v3510';
  const prefix = '#/' + course + '/courseware/u8/u8g100/';

  // 1) 从未点开新小节 state:null 正确归为未做并纳入待做；业务失败 { code:-1, state:null } 仍判待核实；增量同步清残留 0 分；已做跳过直指 /p_1
  {
    let g2Body = { code: 0, success: true, data: { group_id: 'u8g2', record_grade: null, state: null, strategy: { record_max_submit: true } } };
    let curReceipts = [];
    const sandbox = loadContentSandbox({
      fastTimers: true,
      fastTimerCapMs: 2,
      hash: prefix + 'u8g1/shortanswer',
      onRuntimeMessage: async (msg) => {
        if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
        if (msg.type === 'GET_AI_CONFIG') {
          return {
            ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini',
            originPattern: 'https://api.openai.com/*', exactOrigin: 'https://api.openai.com',
            serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1'
          };
        }
        if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: curReceipts };
        return { ok: true };
      },
      fetch: async (url) => {
        const u = String(url || '');
        if (u.includes('/course/api/course/')) {
          return new MockResponse({
            units: [{
              id: 'u8',
              caption: 'Unit 8',
              name: '新课进度',
              children: [{
                id: 'u8g100',
                name: '即时保存与未打开',
                children: [
                  { id: 'u8g1', name: '简答即时保存', role: 'group', tab_type: 'task', base: 'shortanswer', sequences: { default: [{ id: 'shortanswer' }] } },
                  { id: 'u8g2', name: '全新未点开', role: 'group', tab_type: 'task', sequences: { default: [{ id: 'p_1' }] } },
                  { id: 'u8g3', name: '增量清零', role: 'group', tab_type: 'task', sequences: { default: [{ id: 'p_1' }] } },
                  { id: 'u8g4', name: '已完成高分', role: 'group', tab_type: 'task', sequences: { default: [{ id: 'p_1' }] } }
                ]
              }]
            }]
          }, { status: 200 });
        }
        if (u.includes('/course/api/v2/course_progress/')) {
          return new MockResponse({
            code: 0,
            rt: {
              leafs: {
                u8g1: { state: { perm: 1, pass: 0 }, tab_type: 'task' },
                u8g2: { state: { perm: 1, pass: 0 }, tab_type: 'task' },
                u8g3: { state: { perm: 1, pass: 0 }, tab_type: 'task' },
                u8g4: { state: { perm: 1, pass: 1 }, tab_type: 'task' }
              }
            }
          }, { status: 200 });
        }
        if (u.includes('/u8g1/progress/v2/')) {
          return new MockResponse({ code: 0, success: true, data: { group_id: 'u8g1', state: { state: 0, pass: 0 }, record_grade: null } }, { status: 200 });
        }
        if (u.includes('/u8g2/progress/v2/')) {
          return new MockResponse(g2Body, { status: 200 });
        }
        if (u.includes('/u8g3/progress/v2/')) {
          return new MockResponse({ code: 0, success: true, data: { group_id: 'u8g3', state: null, record_grade: null } }, { status: 200 });
        }
        if (u.includes('/u8g4/progress/v2/')) {
          return new MockResponse({
            code: 0,
            success: true,
            data: {
              record_grade: { scorePct: 0.95, ts: 1795600000000 },
              state: { state: 1, pass: 1, lastSubmit: 1795600000, score_pct: 0.95 }
            }
          }, { status: 200 });
        }
        return new MockResponse({}, { status: 404 });
      }
    });
    const { api, doc, h, localStore, win, cleanup } = sandbox;
    try {
      localStore.setItem('open_id', openId);
      localStore.setItem('unipusHelperScanThreshold', '90');
      await api.boot();

      // 1a) 无历史已核实缓存时，业务失败 code:-1 即便 state:null 也绝不伪造已核实未做
      g2Body = { code: -1, success: false, data: { state: null } };
      const failScan = await api.runCourseProgressScan();
      const g2Fail = failScan.items.find((it) => it.leaf === 'u8g2');
      assert.strictEqual(g2Fail.progressUnknown, true, '业务失败不得将 state:null 误判为有效服务端返回');
      assert.strictEqual(g2Fail.staleUnverified, true);
      assert.notStrictEqual(failScan.source, 'server');

      // 1b) 业务成功的 state:null 新小节正确归为未做并纳入待做
      g2Body = { code: 0, success: true, data: { group_id: 'u8g2', record_grade: null, state: null, strategy: { record_max_submit: true } } };
      const scanRes = await api.runCourseProgressScan();
      assert.strictEqual(scanRes.source, 'server', 'state:null 新小节应计为有效服务端返回而非部分未返回');
      const g2 = scanRes.items.find((it) => it.leaf === 'u8g2');
      assert.strictEqual(g2.done, false);
      assert.strictEqual(g2.score, null);
      assert.strictEqual(g2.progressUnknown, false, 'state:null 新小节不得再标为 progressUnknown');
      assert.strictEqual(g2.staleUnverified, false);
      assert.ok(api.getPendingScannedItems(scanRes, 90).some((it) => it.leaf === 'u8g2'), '待做队列必须收录从未点开的新小节');

      // 无提交按钮即时保存单页完成应立即同步进度缓存 u8g1.done=true
      api.setWorkMode('ai');
      const mainSa = h('div', { class: 'pclayout--main' }, [
        h('textarea', { class: 'writing--textarea scoopFill_textarea', value: 'My concise summary.' })
      ]);
      doc.body.appendChild(mainSa);
      const saveStarted = Date.now();
      curReceipts = [mockSaveReceipt(saveStarted, { path: '/course/api/save/u8g1/' })];
      const savedOk = await api.submitAiPage(null, 'short_answer', { expectedCount: 1, appliedCount: 1, fillStartTs: saveStarted });
      assert.strictEqual(savedOk, true);
      const cachedG1 = api.readCourseScanCache(course).items.find((it) => it.leaf === 'u8g1');
      assert.strictEqual(cachedG1.done, true, '无提交按钮即时保存完成应同步标记本节已完成');

      // 增量同步遇到 done:false 时清空旧缓存残留 score:0
      const cacheSnapshot = api.readCourseScanCache(course);
      const g3Before = cacheSnapshot.items.find((it) => it.leaf === 'u8g3');
      g3Before.done = true;
      g3Before.score = 0;
      api.writeCourseScanCache(cacheSnapshot);
      await api.syncCourseScanIncremental({ leaves: ['u8g3'], reason: 'periodic' });
      const g3After = api.readCourseScanCache(course).items.find((it) => it.leaf === 'u8g3');
      assert.strictEqual(g3After.done, false);
      assert.strictEqual(g3After.score, null, '增量同步回到未做态必须清空旧缓存残留的 0 分');

      // 页面含直指 /p_1 链接时，已完成常规课节 u8g4 仍跳过它走 __main 复习页
      doc.body.appendChild(h('a', { href: prefix + 'u8g4/p_1', text: '去重做入口' }));
      const g4Item = api.readCourseScanCache(course).items.find((it) => it.leaf === 'u8g4');
      assert.strictEqual(api.jumpToCourseLeaf(g4Item), true);
      assert.strictEqual(win.location.hash, prefix + 'u8g4/__main', '已完成课节必须跳过页内直指 /p_1 的 DOM 链接并走 __main');
    } finally {
      cleanup();
    }
  }

  // 2) 二次「确定」确认框关闭后弹出同名「确定」网络报错框：必须正常关掉报错框，且同小节再提不被误锁
  for (const mode of ['ai', 'basic']) {
    let receipts = [];
    const sandbox = loadContentSandbox({
      fastTimers: true,
      fastTimerCapMs: 2,
      hash: '#/course-v1:Test+T3510+2025/u8/u8g20/oral_presentation',
      onRuntimeMessage: async (msg) => {
        if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
        if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
        if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts };
        return { ok: true };
      }
    });
    const { api, doc, h, cleanup } = sandbox;
    try {
      await api.boot();
      let submitClicks = 0;
      let confirmClicks = 0;
      let alertDismissClicks = 0;
      let attemptNo = 0;

      const submitBtn = h('button', { type: 'button', text: '提交' });
      submitBtn.addEventListener('click', () => {
        submitClicks++;
        attemptNo++;
        const confirmBtn = h('button', { type: 'button', text: '确定' });
        const confirmModal = h('div', { class: 'ant-modal' }, [h('p', { text: '确认提交本次练习？' }), confirmBtn]);
        confirmBtn.addEventListener('click', () => {
          confirmClicks++;
          confirmModal.remove();
          if (attemptNo === 1) {
            const alertOkBtn = h('button', { type: 'button', class: 'ant-btn ant-btn-primary' }, [
              h('span', { text: '确定' })
            ]);
            const alertModal = h('div', { class: 'ant-modal ant-confirm ant-confirm-error' }, [
              h('div', { class: 'ant-confirm-body', text: '糟糕，网络不太好>_<' }),
              alertOkBtn
            ]);
            alertOkBtn.addEventListener('click', () => {
              alertDismissClicks++;
              alertModal.remove();
            });
            doc.body.appendChild(alertModal);
          } else {
            doc.body.appendChild(h('div', { text: '本次得分：93分' }));
          }
        });
        doc.body.appendChild(confirmModal);
      });
      doc.body.appendChild(submitBtn);

      const res1 = mode === 'ai' ? await api.submitAiPage(submitBtn, 'speaking_open') : await api.submitAndEnterDetail(submitBtn);
      assert.strictEqual(res1, false, mode + ' 首次遇报错应停在待核对');
      assert.strictEqual(confirmClicks, 1);
      assert.strictEqual(alertDismissClicks, 1, mode + ' 报错框内同名「确定」按钮必须被识别并自动关闭');
      assert.ok(!api.getStepText().includes('上一次确认框尚未关闭'));

      const res2 = mode === 'ai' ? await api.submitAiPage(submitBtn, 'speaking_open') : await api.submitAndEnterDetail(submitBtn);
      assert.strictEqual(res2, true, mode + ' 原确认框关闭后再点提交不得被错误拦截');
      assert.strictEqual(submitClicks, 2);
      assert.strictEqual(confirmClicks, 2);
    } finally {
      cleanup();
    }
  }

  // 3) AI 模式监听减负：文本框输入、悬停/点击过渡类不重算整页题面指纹；真实题干变更正常刷新
  {
    const sandbox = loadContentSandbox({
      fastTimers: true,
      fastTimerCapMs: 2,
      hash: '#/course-v1:Test+T3510+2025/u8/u8g30/shortanswer'
    });
    const { api, doc, h, ctx, cleanup } = sandbox;
    try {
      let onMutation;
      ctx.MutationObserver = class {
        constructor(fn) { onMutation = fn; }
        observe() {}
      };
      const stem = h('div', { class: 'question-stem', text: 'Initial prompt question.' });
      const ta = h('textarea', { class: 'writing--textarea scoopFill_textarea', value: '' });
      const auxBtn = h('button', { type: 'button', class: 'ant-btn', text: '提示' });
      doc.body.appendChild(h('main', { id: 'main-top' }, [stem, ta, auxBtn]));
      await api.boot();
      api.setWorkMode('ai');
      await delay(20);

      let profileScanCount = 0;
      let aiExtractCount = 0;
      const origQsa = doc.querySelectorAll.bind(doc);
      doc.querySelectorAll = function (sel) {
        const s = String(sel || '');
        if (s.includes('.ucp-video-box')) profileScanCount++;
        if (s.includes('.html-view') || s.includes('[class*="writing--textarea"]')) {
          if (s.includes('textarea') && !s.includes('individual-presentation')) aiExtractCount++;
        }
        return origQsa(sel);
      };

      // 输入框内部键入 & 纯过渡悬停/点击 class 均不得触发重扫
      ta.value = 'User typing an essay answer';
      ta.textContent = 'User typing an essay answer';
      onMutation([{ type: 'characterData', target: ta }]);
      auxBtn.className = 'ant-btn ant-btn-clicked';
      onMutation([{ type: 'attributes', attributeName: 'class', oldValue: 'ant-btn', target: auxBtn }]);
      await delay(20);
      assert.strictEqual(profileScanCount, 0, '输入框键入和悬停点击过渡类不得触发题型重扫');

      // 题干真实变更仍正常触发刷新
      stem.textContent = 'Changed prompt question.';
      onMutation([{ type: 'childList', target: stem }]);
      await delay(20);
      assert.ok(profileScanCount >= 1, '真实题干 DOM 变更仍须正常触发页面同步');
    } finally {
      cleanup();
    }
  }
});

// 80. v3.5.11 回归：复习页红绿直读 0 AI 调用满分纠偏 + redoFeedback 锁已对题/禁错项/禁原样重复 + 直接写分零浮动与自由口语直接写分
test('80.review_green_red_direct_fix_anti_repeat_and_exact_direct_score_v3511', async () => {
  // === A) 停在 66.7 复习页点击一键执行：红绿提取 + 双选反推 [B, A, B]，0 次 AI 调用直接重交 100 分 ===
  let aiChatCallsA = 0;
  let redoClicksA = 0;
  let submitClicksA = 0;
  let lastSubmittedA = [];
  const sbA = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+T1+2025/courseware/u3/u3g31/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true,
          configured: true,
          hostGranted: true,
          providerLabel: 'DeepSeek',
          model: 'deepseek-chat',
          originPattern: 'https://api.deepseek.com/*',
          configStamp: 'cfg-80a'
        };
      }
      if (msg.type === 'AI_CHAT') {
        aiChatCallsA++;
        return { ok: true, model: 'deepseek-chat', structured: { answers: [{ index: 1, choice: 'B' }, { index: 2, choice: 'A' }, { index: 3, choice: 'A' }] }, rawText: '{}' };
      }
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbA.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, api } = sbA;
    const stageA = h('div', { id: 'main-top' });
    doc.body.appendChild(stageA);

    const mountReviewA = (scoreVal, selChoices) => {
      stageA.innerHTML = '';
      stageA.appendChild(h('div', { class: 'score-panel', text: '本次得分 ' + scoreVal + (scoreVal >= 90 ? ' A' : ' C') }));
      const qData = [
        { stem: '1. I just kick ass...', a: 'A. I think it is appropriate.', b: 'B. I think it is not appropriate.', right: 'B', colorB: 'rgb(82, 196, 26)', clsB: 'single-choice--option single-choice--right' },
        { stem: '2. Despite great odds...', a: 'A. I think it is appropriate.', b: 'B. I think it is not appropriate.', right: 'A', colorA: 'green', clsA: 'single-choice--option single-choice--right' },
        // 第 3 题故意只把选错的 A 标红、不给 B 标绿，验证双选项反推 B 为确认正解
        { stem: '3. Worked my butt off...', a: 'A. I think it is appropriate.', b: 'B. I think it is not appropriate.', right: 'B', colorA: 'rgb(245, 34, 45)', clsA: 'single-choice--option single-choice--wrong selected' }
      ];
      qData.forEach((qd, idx) => {
        const picked = selChoices[idx] || '';
        const optA = h('div', { class: (picked === 'A' && qd.right !== 'A') ? (qd.clsA || 'single-choice--option') : (qd.right === 'A' ? (qd.clsA || 'single-choice--option') : 'single-choice--option') });
        if (picked === 'A' && qd.colorA) optA.style.color = qd.colorA;
        if (qd.right === 'A' && qd.colorA) optA.style.color = qd.colorA;
        optA.textContent = qd.a;
        const optB = h('div', { class: qd.right === 'B' ? (qd.clsB || 'single-choice--option') : 'single-choice--option' });
        if (qd.right === 'B' && qd.colorB) optB.style.color = qd.colorB;
        optB.textContent = qd.b;
        const blk = h('div', { class: 'questions--question' }, [
          h('div', { text: qd.stem }),
          h('div', { class: 'single-choice--options' }, [optA, optB])
        ]);
        stageA.appendChild(blk);
      });
      const redoBtn = h('button', { type: 'button', text: '再做一次', rect: { left: 260, top: 380, width: 92, height: 34 } });
      redoBtn.addEventListener('click', () => {
        redoClicksA++;
        mountAnswerA();
      });
      stageA.appendChild(redoBtn);
    };

    const mountAnswerA = () => {
      stageA.innerHTML = '';
      const selected = ['', '', ''];
      const optRows = [];
      for (let i = 0; i < 3; i++) {
        const optA = h('div', { class: 'single-choice--option', text: 'A. I think it is appropriate.' });
        const optB = h('div', { class: 'single-choice--option', text: 'B. I think it is not appropriate.' });
        optA.addEventListener('click', () => {
          selected[i] = 'A';
          optA.className = 'single-choice--option selected';
          optB.className = 'single-choice--option';
        });
        optB.addEventListener('click', () => {
          selected[i] = 'B';
          optB.className = 'single-choice--option selected';
          optA.className = 'single-choice--option';
        });
        optRows.push([optA, optB]);
        stageA.appendChild(h('div', { class: 'questions--question' }, [
          h('div', { text: (i + 1) + '. Question ' + (i + 1) }),
          h('div', { class: 'single-choice--options' }, [optA, optB])
        ]));
      }
      const subBtn = h('button', { type: 'button', text: '提 交', rect: { left: 260, top: 380, width: 92, height: 34 } });
      subBtn.addEventListener('click', () => {
        submitClicksA++;
        lastSubmittedA = selected.slice();
        const exactMatch = selected[0] === 'B' && selected[1] === 'A' && selected[2] === 'B';
        mountReviewA(exactMatch ? 100 : 66.7, selected);
      });
      stageA.appendChild(subBtn);
    };

    // 预检验复习态红绿直读输出
    mountReviewA(66.7, ['B', 'A', 'A']);
    await api.boot();
    api.setWorkMode('ai');
    api.setAiActionMode('smart');
    api.setAutoNext(false);
    const fbDirectA = api.extractReviewFeedbackFromDom('objective_choice');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(fbDirectA.confirmedByIndex)), { 1: 'B', 2: 'A', 3: 'B' }, '必须精准提取标绿 Q1=B、Q2=A，并将双选标红 Q3=A 反推为正解 B');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(fbDirectA.forbiddenByIndex)), { 3: ['A'] }, 'Q3 标红项 A 必须记入 forbiddenByIndex');

    // 先在答题态种一条旧错缓存 [B, A, A]，再回到 66.7 复习页发起运行，确认不会误用旧错缓存，且 0 次调用 AI 直通 100 分
    mountAnswerA();
    const badHashA = api.buildAiContentHash('objective_choice', api.extractPageForAi('objective_choice'));
    api.setCachedAiEntry('course-v1:Test+T1+2025|u3g31|objective_choice|', {
      res: { model: 'deepseek-chat', structured: { answers: [{ index: 1, choice: 'B' }, { index: 2, choice: 'A' }, { index: 3, choice: 'A' }] }, rawText: '{}' },
      pageKind: 'objective_choice',
      contentHash: badHashA
    });
    mountReviewA(66.7, ['B', 'A', 'A']);

    const okA = await api.runAiFlowFromMainBtn('objective_choice', true);
    assert.strictEqual(okA, true, '全题已由红绿判分确认后应一次直接修正拿满分');
    assert.strictEqual(aiChatCallsA, 0, '全题已有确认正解时应 0 次调用 AI 接口');
    assert.strictEqual(redoClicksA, 1, '应点击再做一次 1 次切回作答态');
    assert.strictEqual(submitClicksA, 1, '应提交 1 次拿到 100 分');
    assert.deepStrictEqual(lastSubmittedA, ['B', 'A', 'B'], '最终提交答案必须纠偏为 [B, A, B]');
  } finally {
    sbA.cleanup();
  }

  // === B & C) 串联真实 background.js + content.js：4选1部分标红自动纠偏 + 无红绿仅总分防重复重推 ===
  const sender80 = { id: 'ext-test-id', tab: { id: 80, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' } };
  const runPairedLoop = async (modeOpt) => {
    const withRedGreen = modeOpt === 'red_green';
    const withMultimodal = modeOpt === 'multimodal';
    let fetchCalls = 0;
    let screenshotCalls = 0;
    const seenPrompts = [];
    const seenBodies = [];
    const seenTemps = [];
    const apiOrigin = withMultimodal ? 'https://api.openai.com/*' : 'https://api.deepseek.com/*';
    const apiBaseUrl = withMultimodal ? 'https://api.openai.com/v1' : 'https://api.deepseek.com/v1';
    const modelName = withMultimodal ? 'gpt-4o' : 'deepseek-chat';
    let visionUnsupportedMode = false;
    const bg = loadBackgroundSandbox({
      grantedOrigins: [apiOrigin],
      fetch: async (_url, init) => {
        fetchCalls++;
        const body = JSON.parse(init.body || '{}');
        seenBodies.push(body);
        seenTemps.push(body.temperature);
        const promptTxt = (body.messages || []).map((m) => {
          if (Array.isArray(m.content)) {
            return m.content.map((p) => (p && p.type === 'text' ? String(p.text || '') : '[IMAGE]')).join('\n');
          }
          return String(m.content || '');
        }).join('\n');
        seenPrompts.push(promptTxt);
        if (visionUnsupportedMode && JSON.stringify(body).includes('image_url')) {
          return new MockResponse({ error: { message: 'This model does not support image_url input' } }, { status: 400 });
        }
        const isRepair = promptTxt.includes('【自动校验未通过】');
        if (withRedGreen) {
          // 场景 B（2 题 4 选 1）：初轮回 [B, A] -> 50 分 (Q1 绿 B, Q2 红 A)；重做首轮故意顽固还回 [B, A]，要求 background 自动触发纠错为 [B, C]
          const ans = isRepair
            ? [{ index: 1, choice: 'B' }, { index: 2, choice: 'C' }]
            : [{ index: 1, choice: 'B' }, { index: 2, choice: 'A' }];
          return new MockResponse({ choices: [{ message: { content: JSON.stringify({ answers: ans }) } }] });
        }
        // 场景 C（3 题 2 选 1，无红绿仅总分）与 场景 E（多模态截图纠偏）：初轮输出 [B, A, A] 得 66.7 分；重做时看图/防重复改出 [B, A, B]
        const sawRedoVisual = promptTxt.includes('【附带上次提交复习页视觉快照】');
        const ansC = (isRepair || (withMultimodal && sawRedoVisual))
          ? [{ index: 1, choice: 'B' }, { index: 2, choice: 'A' }, { index: 3, choice: 'B' }]
          : [{ index: 1, choice: 'B' }, { index: 2, choice: 'A' }, { index: 3, choice: 'A' }];
        return new MockResponse({ choices: [{ message: { content: JSON.stringify({ answers: ansC }) } }] });
      }
    });
    const savedCfg = await bg.exportsObj.saveAiConfig({
      baseUrl: apiBaseUrl,
      apiKey: 'sk-test-80',
      model: modelName,
      temperature: 0.2
    }, false);
    const snapInit = await bg.exportsObj.snapshotAiConfig();
    const pubInit = JSON.parse(JSON.stringify(await bg.exportsObj.buildPublicAiConfig(snapInit.cfg, false, snapInit.stamp, true)));

    let redoClicks = 0;
    let submitClicks = 0;
    const submittedHistory = [];
    const sb = loadContentSandbox({
      fastTimers: true,
      fastTimerCapMs: 60,
      hash: withRedGreen ? '#/course-v1:Test+T1+2025/u4/u4g10/p_1' : (withMultimodal ? '#/course-v1:Test+T1+2025/u4/u4g12/p_1' : '#/course-v1:Test+T1+2025/u4/u4g11/p_1'),
      onRuntimeMessage: async (msg) => {
        if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
        if (msg.type === 'GET_AI_CONFIG') return pubInit;
        if (msg.type === 'CDP_SCREENSHOT') {
          screenshotCalls++;
          return { ok: true, dataUrl: 'data:image/jpeg;base64,QUJDREVGRw==' };
        }
        if (msg.type === 'AI_CHAT') {
          return await bg.exportsObj.handleAiChat(Object.assign({}, msg, { configStamp: savedCfg.revision }), sender80);
        }
        if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sb.ctx)) };
        return { ok: true };
      }
    });
    try {
      const { h, doc, api } = sb;
      const stage = h('div', { id: 'main-top', class: 'pclayout--main', rect: { left: 40, top: 60, width: 680, height: 460 } });
      doc.body.appendChild(stage);
      const qCount = withRedGreen ? 2 : 3;
      const optLetters = withRedGreen ? ['A', 'B', 'C', 'D'] : ['A', 'B'];
      const correctAns = withRedGreen ? ['B', 'C'] : ['B', 'A', 'B'];

      const mountAns = () => {
        stage.innerHTML = '';
        const picked = new Array(qCount).fill('');
        for (let i = 0; i < qCount; i++) {
          const optEls = optLetters.map((L) => {
            const o = h('div', { class: 'single-choice--option', text: L + '. Option ' + L });
            o.addEventListener('click', () => {
              picked[i] = L;
              optEls.forEach((x, xi) => {
                x.className = 'single-choice--option' + (optLetters[xi] === L ? ' selected' : '');
              });
            });
            return o;
          });
          stage.appendChild(h('div', { class: 'questions--question' }, [
            h('div', { text: (i + 1) + '. Question ' + (i + 1) }),
            h('div', { class: 'single-choice--options' }, optEls)
          ]));
        }
        const sub = h('button', { type: 'button', text: '提 交', rect: { left: 260, top: 380, width: 88, height: 34 } });
        sub.addEventListener('click', () => {
          submitClicks++;
          submittedHistory.push(picked.slice());
          const rightCnt = picked.filter((v, idx) => v === correctAns[idx]).length;
          const sc = Math.round((rightCnt / qCount) * 1000) / 10;
          stage.innerHTML = '';
          stage.appendChild(h('div', { class: 'score-panel', text: '本次得分 ' + sc + (sc >= 85 ? ' A' : ' C') }));
          if (withRedGreen) {
            for (let i = 0; i < qCount; i++) {
              const revOpts = optLetters.map((L) => {
                const isPicked = picked[i] === L;
                const isRight = correctAns[i] === L;
                let cls = 'single-choice--option';
                const el = h('div', { class: cls, text: L + '. Option ' + L });
                if (i === 0 && isRight) {
                  el.className += ' single-choice--right';
                  el.style.color = '#52c41a';
                } else if (i === 1 && isPicked && !isRight) {
                  el.className += ' single-choice--wrong selected';
                  el.style.color = '#ff4d4f';
                }
                return el;
              });
              stage.appendChild(h('div', { class: 'questions--question' }, [
                h('div', { text: (i + 1) + '. Question ' + (i + 1) }),
                h('div', { class: 'single-choice--options' }, revOpts)
              ]));
            }
          }
          const redoBtn = h('button', { type: 'button', text: '再做一次', rect: { left: 260, top: 380, width: 88, height: 34 } });
          redoBtn.addEventListener('click', () => {
            redoClicks++;
            mountAns();
          });
          stage.appendChild(redoBtn);
        });
        stage.appendChild(sub);
      };

      mountAns();
      await api.boot();
      api.setWorkMode('ai');
      api.setAiActionMode('smart');
      api.setAutoNext(false);
      const ok = await api.runAiFlowFromMainBtn('objective_choice', true);
      return { ok, redoClicks, submitClicks, submittedHistory, fetchCalls, screenshotCalls, seenPrompts, seenBodies, seenTemps, bg, setVisionUnsupported: (v) => { visionUnsupportedMode = v; } };
    } finally {
      sb.cleanup();
    }
  };

  // 场景 B 断言：4 选 1 部分标红 + deepseek-chat 不误截屏 + 后台单次纠错避开已判错选项 A 并保持已确认 B
  const resB = await runPairedLoop('red_green');
  assert.strictEqual(resB.ok, true, '场景 B 经红绿反馈+纠错后必须提交 100 分成功');
  assert.strictEqual(resB.screenshotCalls, 0, 'deepseek-chat 纯文本模型绝不应无意义触发 CDP_SCREENSHOT');
  assert.strictEqual(resB.redoClicks, 1, '场景 B 只需重做 1 次即可通过');
  assert.strictEqual(resB.submitClicks, 2, '场景 B 应提交 2 次（50 分 -> 100 分）');
  assert.deepStrictEqual(resB.submittedHistory, [['B', 'A'], ['B', 'C']], '场景 B 重做必须锁 Q1=B 并改选 Q2=C');
  assert.ok(resB.seenPrompts[1].includes('第 1 题=B') && resB.seenPrompts[1].includes('第 2 题禁选 [A]'), '重做 Prompt 必须携带已确认正解与禁选错项');
  assert.ok(resB.seenPrompts[2] && resB.seenPrompts[2].includes('已被平台判错的选项 A'), 'background inspectAnswerCompleteness 必须拦截重做中仍选错项 A 的回复并要求改选');
  assert.ok(resB.seenTemps[1] >= 0.55, '带 redoFeedback 重做时采样温度应自动抬升至 >= 0.55');

  // 场景 C 断言：无红绿仅给总分时，failedSignatures 拦截完全相同的 [B, A, A] 组合并在纠错轮改为 [B, A, B]
  const resC = await runPairedLoop('score_only');
  assert.strictEqual(resC.ok, true, '场景 C 经整卷防重复拦截与纠错后必须拿到 100 分');
  assert.strictEqual(resC.screenshotCalls, 0, 'deepseek-chat 场景 C 也不得触发 CDP_SCREENSHOT');
  assert.strictEqual(resC.redoClicks, 1, '场景 C 重做 1 次即通过');
  assert.deepStrictEqual(resC.submittedHistory, [['B', 'A', 'A'], ['B', 'A', 'B']], '场景 C 必须成功打破原样重复并改为 [B, A, B]');
  assert.ok(resC.seenPrompts[1].includes('1:B|2:A|3:A'), '无红绿时重做 Prompt 必须包含历史低分答案签名 1:B|2:A|3:A');
  assert.ok(resC.seenPrompts[2] && resC.seenPrompts[2].includes('与上次低分提交完全相同'), 'background inspectAnswerCompleteness 必须拦截整套原样重复的答案');

  // 场景 E 断言：多模态模型（gpt-4o）在复习态自动抓拍复习页截图传给模型看图纠偏，且支持 visionUnsupportedCache 自动降级
  const resE = await runPairedLoop('multimodal');
  assert.strictEqual(resE.ok, true, '场景 E 多模态看图纠偏必须提交 100 分成功');
  assert.strictEqual(resE.screenshotCalls, 1, '多模态模型低分重做前必须精准抓拍 1 次复习页题区截图');
  assert.ok(JSON.stringify(resE.seenBodies[1]).includes('image_url') && resE.seenPrompts[1].includes('【附带上次提交复习页视觉快照】'), '重做请求必须附带复习页视觉快照 image_url 与引导语');
  assert.deepStrictEqual(resE.submittedHistory, [['B', 'A', 'A'], ['B', 'A', 'B']], '场景 E 看图纠偏后应一次提交 [B, A, B]');
  // 验证复习截图遇到上游不支持视觉报错时的无缝纯文本降级与 visionUnsupportedCache 记忆
  const bgE2 = loadBackgroundSandbox({
    grantedOrigins: ['https://api.openai.com/*'],
    fetch: async (_url, init) => {
      const b = JSON.parse(init.body || '{}');
      if (JSON.stringify(b).includes('image_url')) {
        return new MockResponse({ error: { message: 'This endpoint does not support image_url' } }, { status: 400 });
      }
      return new MockResponse({ choices: [{ message: { content: JSON.stringify({ answers: [{ index: 1, choice: 'B' }, { index: 2, choice: 'A' }, { index: 3, choice: 'B' }] }) } }] });
    }
  });
  const savedE2 = await bgE2.exportsObj.saveAiConfig({ baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-e2', model: 'gpt-4o', temperature: 0.2 }, false);
  const resE2 = await bgE2.exportsObj.handleAiChat({
    taskType: 'objective_choice',
    configStamp: savedE2.revision,
    allowFallback: true,
    retryCount: 0,
    payload: {
      items: [
        { index: 1, stem: 'Q1', options: ['A. 1', 'B. 2'] },
        { index: 2, stem: 'Q2', options: ['A. 1', 'B. 2'] },
        { index: 3, stem: 'Q3', options: ['A. 1', 'B. 2'] }
      ],
      redoFeedback: {
        attempt: 1,
        lastScore: 66.7,
        failedSignatures: ['1:B|2:A|3:A'],
        reviewScreenshotDataUrl: 'data:image/jpeg;base64,QUJD'
      }
    }
  }, sender80);
  assert.strictEqual(resE2.ok, true, '附带复习截图遭不支持视觉报错时必须自动降级纯文本完成重做');
  assert.strictEqual(resE2.visionFallback, true, '降级标志 visionFallback 应为 true');
  assert.strictEqual(bgE2.exportsObj.visionUnsupportedCache.size, 1, '必须记住当前服务/模型不支持视觉以避免下次重复试错');
  const pubCfgE2 = await bgE2.exportsObj.buildPublicAiConfig((await bgE2.exportsObj.snapshotAiConfig()).cfg, false, savedE2.revision, true);
  assert.strictEqual(pubCfgE2.visionCapable, false, '进入 visionUnsupportedCache 后 buildPublicAiConfig 应告知前端 visionCapable=false');

  // === D) 直接写分零浮动 + 自由口语问答（speaking_open）基础模式直接写分支持 ===
  // D1 & D2: scoresFor 与 runStageA 无 ±2 浮动
  let answerListD = {};
  let userstateD = { p_1: { c_1: {} } };
  const sbD = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u2/u2g10/p_1',
    fetch: async (url) => {
      if (String(url).includes('/media/user_resource/cms/token')) {
        return new MockResponse({ upToken: 'utok-d', fileKey: 'u2g10/q_' + Math.random().toString(36).slice(2, 6) + '.wav', domain: 'https://cdn.example.com', zone: 'z0' }, { status: 200 });
      }
      if (String(url).includes('upload.qiniup.com')) return new MockResponse({ ok: true }, { status: 200 });
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbD.ctx)) };
      return { ok: true };
    }
  });
  try {
    const { h, doc, win, localStore, api } = sbD;
    doc.cookie = 'csrftoken=csrf-d';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_d' }));
    win.withOpen_id = (cb) => () => (typeof cb === 'function' ? cb('oid_d') : 'oid_d');

    const reactPropsD = {
      get userstate() { return userstateD; },
      courseSummaryActions: { setUserAnswer: (idx, obj) => { answerListD[idx] = obj; } },
      userstateActions: { saveData: (n) => { if (n) userstateD = n; } }
    };
    const olD = h('ol', { class: 'sentencesToRead--wrapper' });
    olD['__reactInternalInstance$d'] = {
      _currentElement: { _owner: { _instance: { props: reactPropsD }, _currentElement: { _owner: null } } }
    };
    olD.appendChild(h('li', { class: 'sentencesToRead--item' }, [h('div', { class: 'sentencesToRead--html-view-class', text: 'Good morning everyone today.' }), h('svg'), h('svg')]));
    olD.appendChild(h('li', { class: 'sentencesToRead--item' }, [h('div', { class: 'sentencesToRead--html-view-class', text: 'Practice makes everything better.' }), h('svg'), h('svg')]));
    doc.body.appendChild(olD);
    const subBtnD = h('button', { type: 'button', text: '提 交', rect: { left: 200, top: 400, width: 88, height: 34 } });
    subBtnD.addEventListener('click', () => {
      olD.innerHTML = '';
      if (subBtnD.parentNode) subBtnD.parentNode.removeChild(subBtnD);
      doc.body.appendChild(h('div', { class: 'score-panel', text: '本次得分：96 A' }));
    });
    doc.body.appendChild(subBtnD);

    await api.boot();
    api.setWorkMode('basic');
    api.setAutoNext(false);
    api.uiMode.value = 'record';
    api.uiMode.dispatchEvent({ type: 'change' });

    assert.ok(!api.uiHint.textContent.includes('±2'), '参数提示文案不得再显示 ±2 浮动');
    assert.ok(api.uiHint.textContent.includes('固定按目标分写入'), '参数提示应明确说明固定按目标分写入且仅限口语题');
    assert.deepStrictEqual(Array.from(api.scoresFor(96, 8)), [96, 96, 96, 96, 96, 96, 96, 96], 'scoresFor 必须每题精确返回目标分 96');

    const okD = await api.runStageA(96);
    assert.strictEqual(okD, true, '口语跟读直接写分应提交成功');
    for (let slot = 0; slot < 2; slot++) {
      const al = answerListD[slot];
      assert.ok(al && al.isDone, '第 ' + (slot + 1) + ' 题必须已写入');
      assert.deepStrictEqual(JSON.parse(JSON.stringify(al.specific_scores)), { total: 0.96, accuracy: 0.96, fluency: 0.96, integrity: 0.96 }, '所有维度分数必须精确等于目标分 0.96');
      const itemD = userstateD.p_1.c_1[slot];
      assert.strictEqual(itemD.score, 96);
      assert.strictEqual(itemD.smooth, 96);
      assert.strictEqual(itemD.completed, 96);
      assert.strictEqual(itemD.correctness, 96);
      assert.ok(Array.isArray(itemD.scoreDetails) && itemD.scoreDetails.length > 0 && itemD.scoreDetails.every((wd) => wd.score === 96), '逐词 scoreDetails 每个单词分数均应精确为 96');
    }

    // D3: 未配置 AI 时，基础模式「直接写分」支持自由口语问答（speaking_open）精确 96 分一键写入与提交
    const answerListOpen = {};
    let userstateOpen = { p_1: { c_1_0: {} } };
    let submittedOpen = false;
    let aiCallOpen = 0;
    const sbOpen = loadContentSandbox({
      fastTimers: true,
      hash: '#/course-v1:Test+Speaking6+2020_09/courseware/u2/u2g20/p_1',
      fetch: async (url) => {
        if (String(url).includes('/media/user_resource/cms/token')) {
          return new MockResponse({ upToken: 'utok-open', fileKey: 'u2g20/q_open.wav', domain: 'https://cdn.example.com', zone: 'z0' }, { status: 200 });
        }
        if (String(url).includes('upload.qiniup.com')) return new MockResponse({ ok: true }, { status: 200 });
        return new MockResponse({}, { status: 404 });
      },
      onRuntimeMessage: async (msg) => {
        if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
        if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
        if (msg.type === 'AI_CHAT') { aiCallOpen++; return { ok: false }; }
        if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbOpen.ctx)) };
        return { ok: true };
      }
    });
    try {
      const { h: hO, doc: docO, win: winO, localStore: lsO, api: apiO } = sbOpen;
      docO.cookie = 'csrftoken=csrf-open';
      lsO.setItem('userInfo', JSON.stringify({ userId: 'stu_open' }));
      winO.withOpen_id = (cb) => () => (typeof cb === 'function' ? cb('oid_open') : 'oid_open');

      const openProps = {
        get userstate() { return userstateOpen; },
        courseSummaryActions: { setUserAnswer: (idx, obj) => { answerListOpen[idx] = obj; } },
        userstateActions: { saveData: (n) => { if (n) userstateOpen = n; } }
      };
      const openRoot = hO('div', { class: 'individual-presentation--wrapper' }, [
        hO('div', { class: 'individual-presentation--text', text: 'Talk about your favorite hobby in 45 seconds.' })
      ]);
      openRoot['__reactInternalInstance$open'] = {
        _instance: { _handleData: () => {}, props: openProps },
        _currentElement: { _owner: { _instance: { props: openProps }, _currentElement: { _owner: null } } }
      };
      docO.body.appendChild(openRoot);
      const subOpenBtn = hO('button', { type: 'button', text: '提 交', rect: { left: 260, top: 380, width: 88, height: 34 } });
      subOpenBtn.addEventListener('click', () => {
        submittedOpen = true;
        openRoot.innerHTML = '';
        docO.body.appendChild(hO('div', { class: 'score-panel', text: '本次得分 96 A' }));
      });
      docO.body.appendChild(subOpenBtn);

      await apiO.boot();
      apiO.setWorkMode('basic');
      apiO.setAutoNext(false);
      apiO.uiMode.value = 'record';
      apiO.uiMode.dispatchEvent({ type: 'change' });
      apiO.uiInput.value = '96';
      apiO.uiInput.dispatchEvent({ type: 'change' });
      apiO.refreshProfileBar();

      assert.strictEqual(apiO.uiBtn.disabled, false, '自由口语 + 直接写分模式下主按钮必须保持可点击');
      const okOpen = await apiO.runDirectScoreSpeakingOpen(96);
      assert.strictEqual(okOpen, true, '自由口语直接写分应提交成功');
      assert.strictEqual(aiCallOpen, 0, '自由口语直接写分不应依赖或调用 AI 接口');
      assert.strictEqual(submittedOpen, true, '必须已触发提交按钮');
      assert.deepStrictEqual(JSON.parse(JSON.stringify(answerListOpen[0].specific_scores)), { total: 0.96, accuracy: 0.96, fluency: 0.96, integrity: 0.96 }, '自由口语注入分数必须精确等于目标分 96');
      assert.strictEqual(userstateOpen.p_1.c_1_0[0].score, 96);
      assert.ok(String(answerListOpen[0].recordUrl || '').startsWith('https://cdn.example.com/u2g20/q_open.wav'), '必须生成并附带有效占位音频 URL');
    } finally {
      sbOpen.cleanup();
    }
  } finally {
    sbD.cleanup();
  }
});

// 81. 低分重做门禁加固：口语 89.6 小数不进位漏判、低于阈值缓存不复用、整节均分低于阈值暂停不提交、单题低但均分达标正常交、AI 延迟出分与重做同分不放行
test('81.lowscore_gate_fractional_cache_section_avg_and_delayed_same_score', async () => {
  // Part A + B + C：抓原音模式下（1）89.6 触发重评且均分 <90 暂停不交；（2）低分缓存 89 不复用重评拿 96；（3）2 题 89+95 均分 92 >=90 正常提交
  let evalSeq = [];
  let evalCalls = 0;
  let submitClicks = 0;
  let uploadSeq = 0;
  let recentMedia = [];
  let answerList = {};
  let userstate = { p_1: { c_1: {} } };
  const reactProps = {
    get userstate() { return userstate; },
    courseSummaryActions: { setUserAnswer: (idx, obj) => { answerList[idx] = plain(obj); } },
    userstateActions: { saveData: (n) => { if (n) userstate = plain(n); } }
  };

  const sbSpk = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:org+demo_course+2025_01/courseware/u8/u8g10/u8g11/u8g12/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_MEDIA_SINCE') return { urls: recentMedia.slice() };
      if (msg.type === 'GET_AUDIO') return { ok: true, b64: Buffer.from('RIFF_GATE_' + msg.url).toString('base64') };
      if (msg.type === 'CDP_ATTACH' || msg.type === 'CDP_DETACH') return { ok: true };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbSpk.ctx)) };
      return { ok: true };
    },
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/course/api/v3/clio/sig')) return new MockResponse({ timestamp: '1700000100', sig: 'sig-81' }, { status: 200 });
      if (u.includes('/media/user_resource/cms/token')) {
        uploadSeq++;
        return new MockResponse({
          upToken: 'utok-81',
          fileKey: 'u8g12/q' + uploadSeq + '.wav',
          domain: 'https://cdn.example.com',
          zone: 'z0'
        }, { status: 200 });
      }
      if (u.includes('upload.qiniup.com')) return new MockResponse({ ok: true }, { status: 200 });
      return new MockResponse({}, { status: 404 });
    }
  });
  try {
    const { h, doc, win, localStore, sessionStore, api } = sbSpk;
    doc.cookie = 'csrftoken=csrf-81';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_81', open_id: '81818181818181818181818181818181' }));
    localStore.setItem('unipusHelperRetryMin', '90');
    localStore.setItem('unipusHelperRetryMaxCount', '2');

    win.AudioContext = class {
      async decodeAudioData() { return { duration: 1.4, numberOfChannels: 1, sampleRate: 16000, getChannelData: () => new Float32Array(2400) }; }
      async close() {}
    };
    win.OfflineAudioContext = class {
      constructor(_c, l) { this._len = Math.max(1, l || 2400); }
      createBufferSource() { return { playbackRate: { value: 1 }, connect: () => {}, start: () => {} }; }
      get destination() { return {}; }
      async startRendering() { return { getChannelData: () => new Float32Array(this._len) }; }
    };
    sbSpk.ctx.WebSocket = class {
      constructor() {
        this.readyState = 1;
        setTimeout(() => { if (this.onopen) this.onopen(); }, 0);
      }
      send(data) {
        if (typeof data === 'string' && data.includes('"stop"')) {
          const sc = evalSeq[Math.min(evalCalls, evalSeq.length - 1)];
          evalCalls++;
          setTimeout(() => {
            if (this.onmessage) {
              this.onmessage({
                data: JSON.stringify({
                  code: 0,
                  finalResult: { url: '', result: { total: sc, accuracy: sc, fluency: sc, completeness: 100, details: [] } }
                })
              });
            }
          }, 0);
        }
      }
      close() {}
    };

    const mountItems = (texts) => {
      doc.body.innerHTML = '';
      const lis = texts.map((txt, idx) => {
        const demoBtn = h('svg', { class: 'audio--circle-player-1X3DV' });
        demoBtn.addEventListener('click', () => { recentMedia = ['https://ucontent.unipus.cn/audio/s81_q' + (idx + 1) + '.mp3']; });
        return h('li', { class: 'sentencesToRead--item-MA7ZO' }, [
          h('div', { class: 'sentencesToRead--html-view-class', text: (idx + 1) + '. ' + txt }),
          h('div', { class: 'sentencesToRead--record-pos-q4YSV' }, [
            h('div', { class: 'sentencesToRead--circle-player-wrap-1hD7Z' }, [demoBtn]),
            h('svg', { class: 'sentencesToRead--record-circle-player-1ADLj' }),
            h('svg', { class: 'sentencesToRead--record-circle-player-right-1w7mq' })
          ])
        ]);
      });
      const ol = h('ol', { class: 'sentencesToRead--wrapper-1rriJ' }, lis);
      ol['__reactInternalInstance$r'] = {
        _currentElement: { _owner: { _instance: { props: reactProps }, _currentElement: { _owner: null } } }
      };
      const subBtn = h('button', { type: 'button', text: '提 交', rect: { left: 200, top: 420, width: 80, height: 32 } });
      subBtn.addEventListener('click', () => {
        submitClicks++;
        subBtn.remove();
        doc.body.appendChild(h('div', { class: 'res-banner', text: '本次得分：92分' }));
      });
      doc.body.appendChild(ol);
      doc.body.appendChild(subBtn);
    };

    mountItems(['Practice makes perfect every day.']);
    await api.boot();
    api.setWorkMode('basic');
    api.setAutoNext(false);

    // 场景 A：89.6 (<90) 不能被 Math.round 进位成 90 漏判；重评 2 次后最高 89.8 仍 <90，暂停不提交并保留低分缓存
    evalSeq = [89.6, 89.8, 89.7];
    evalCalls = 0;
    submitClicks = 0;
    const okA = await api.runOrigAudioMode(true);
    assert.strictEqual(okA, false, '89.6->89.8->89.7 均低于 90 时必须暂停提交');
    assert.strictEqual(evalCalls, 3, '89.6 必须触发重评（1 次初评 + 2 次重评 = 3 次），不可因四舍五入进位成 90 跳过重评');
    assert.strictEqual(submitClicks, 0, '均分低于阈值暂停提交时绝不能点击提交按钮');
    assert.ok(api.getStepText().includes('暂停提交'), api.getStepText());

    // 场景 B：刚才 89.8 已进单题缓存，在阈值仍为 90 时重跑不得盲目复用 89.8 缓存，必须重评拿到 96 后正常提交
    evalSeq = [96];
    evalCalls = 0;
    submitClicks = 0;
    mountItems(['Practice makes perfect every day.']);
    const okB = await api.runOrigAudioMode(true);
    assert.strictEqual(okB, true, '重跑拒绝复用低分缓存并评出 96 分后应正常提交');
    assert.strictEqual(evalCalls, 1, '低于当前阈值的 89.8 缓存必须跳过复用并重新评测');
    assert.strictEqual(submitClicks, 1, '达标后应点击提交 1 次');

    // 场景 C：2 题小节，第 1 题重评上限 1 次后仍为 89，但第 2 题 95，整节均分 92 >= 90，应正常提交
    sessionStore.clear();
    localStore.setItem('unipusHelperRetryMaxCount', '1');
    evalSeq = [89, 89, 95];
    evalCalls = 0;
    submitClicks = 0;
    answerList = {};
    userstate = { p_1: { c_1: {} } };
    mountItems(['First short speaking line.', 'Second fluent speaking line.']);
    const okC = await api.runOrigAudioMode(true);
    assert.strictEqual(okC, true, '单题 89 但整节均分 92 >= 90 时应正常提交');
    assert.strictEqual(evalCalls, 3, '第 1 题初评+1次重评 + 第 2 题 1 次 = 3 次');
    assert.strictEqual(submitClicks, 1, '整节均分达标应正常提交');
  } finally {
    sbSpk.cleanup();
  }

  // Part D + E：AI 客观题（1）提交后分数延迟渲染仍等待并捕获 89 < 90；（2）重做后与旧分同为 89 仍触发低分门禁不放行
  for (const mode81 of ['delayed-89', 'same-89']) {
    let receipts = [];
    let onReceipt = () => {};
    const sbAi = loadContentSandbox({
      fastTimers: true,
      hash: '#/course-v1:org+demo_course+2025_01/courseware/u8/u8g20/u8g21/u8g22/p_1',
      onRuntimeMessage: async (msg) => {
        if (msg.type === 'GET_SUBMIT_RECEIPT') {
          onReceipt();
          return { ok: true, receipts: receipts.slice() };
        }
        return { ok: true, ack: true, guide: true };
      }
    });
    try {
      const { api, doc, h, localStore, win } = sbAi;
      localStore.setItem('unipusHelperRetryMin', '90');
      await api.boot();
      const scoreBox = h('div', { class: 'score-box', text: mode81 === 'same-89' ? '本次得分：89分' : '' });
      const submitBtn = h('button', { type: 'button', text: '提交', rect: { left: 200, top: 360, width: 80, height: 34 } });
      doc.body.appendChild(scoreBox);
      doc.body.appendChild(submitBtn);

      submitBtn.addEventListener('click', () => {
        const now = Date.now();
        receipts = [{ method: 'POST', ok: true, statusCode: 200, path: '/course/api/v3/submit/u8g22', t: now, startedAt: now }];
        submitBtn.remove();
        doc.body.appendChild(h('button', { type: 'button', text: '再做一次', rect: { left: 200, top: 360, width: 90, height: 34 } }));
        if (mode81 === 'delayed-89') {
          onReceipt = () => {
            win.setTimeout(() => { scoreBox.textContent = '本次得分：89分'; }, 200);
          };
        } else {
          scoreBox.remove();
          doc.body.appendChild(h('div', { class: 'score-box', text: '本次得分：89分' }));
        }
      });

      const okAi = await api.submitAiPage(submitBtn, 'objective_choice', { allowLowScoreRedo: mode81 === 'delayed-89' });
      assert.strictEqual(okAi, false, mode81 + '：89 分低于阈值 90 绝不可判为提交成功');
      if (mode81 === 'delayed-89') {
        assert.match(api.getStepText(), /89 分低于重做线 90 分/, api.getStepText());
      } else {
        assert.match(api.getStepText(), /低分待核对（89 分）/, api.getStepText());
      }
    } finally {
      sbAi.cleanup();
    }
  }

  // Part F：非英美地区同国换音色重评 + 未提交低分暂停后单题重测同步更新页面待交 React 分数
  let synthEvalSeq = [88, 89, 96];
  let synthEvalIdx = 0;
  let synthSubClicks = 0;
  let synthUpSeq = 0;
  let synthUserstate = { p_1: { c_1: {} } };
  let synthAnswerList = {};
  const synthReactProps = {
    get userstate() { return synthUserstate; },
    courseSummaryActions: { setUserAnswer: (idx, obj) => { synthAnswerList[idx] = plain(obj); } },
    userstateActions: { saveData: (n) => { if (n) synthUserstate = plain(n); } }
  };
  const sbRetest = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:org+demo_course+2025_01/courseware/u8/u8g30/u8g31/u8g32/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'TTS') return { ok: true, b64: Buffer.from('RIFF_TTS_81_' + (msg.voice || '')).toString('base64') };
      if (msg.type === 'CDP_ATTACH' || msg.type === 'CDP_DETACH') return { ok: true };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbRetest.ctx)) };
      return { ok: true };
    },
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/course/api/v3/clio/sig')) return new MockResponse({ timestamp: '1700000200', sig: 'sig-81f' }, { status: 200 });
      if (u.includes('/media/user_resource/cms/token')) {
        synthUpSeq++;
        return new MockResponse({
          upToken: 'utok-81f',
          fileKey: 'u8g32/q' + synthUpSeq + '.wav',
          domain: 'https://cdn.example.com',
          zone: 'z0'
        }, { status: 200 });
      }
      if (u.includes('upload.qiniup.com')) return new MockResponse({ ok: true }, { status: 200 });
      return new MockResponse({}, { status: 404 });
    }
  });
  try {
    const { h, doc, win, localStore, api } = sbRetest;
    doc.cookie = 'csrftoken=csrf-81f';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_81f', open_id: '8181818181818181818181818181818f' }));
    localStore.setItem('unipusHelperVoice', 'en-SG-LunaNeural');
    localStore.setItem('unipusHelperRetryMin', '90');
    localStore.setItem('unipusHelperRetryMaxCount', '1');

    win.AudioContext = class {
      async decodeAudioData() { return { duration: 1.4, numberOfChannels: 1, sampleRate: 16000, getChannelData: () => new Float32Array(2400) }; }
      async close() {}
    };
    win.OfflineAudioContext = class {
      constructor(_c, l) { this._len = Math.max(1, l || 2400); }
      createBufferSource() { return { playbackRate: { value: 1 }, connect: () => {}, start: () => {} }; }
      get destination() { return {}; }
      async startRendering() { return { getChannelData: () => new Float32Array(this._len) }; }
    };
    sbRetest.ctx.WebSocket = class {
      constructor() {
        this.readyState = 1;
        setTimeout(() => { if (this.onopen) this.onopen(); }, 0);
      }
      send(data) {
        if (typeof data === 'string' && data.includes('"stop"')) {
          const sc = synthEvalSeq[Math.min(synthEvalIdx, synthEvalSeq.length - 1)];
          synthEvalIdx++;
          setTimeout(() => {
            if (this.onmessage) {
              this.onmessage({
                data: JSON.stringify({
                  code: 0,
                  finalResult: { url: '', result: { total: sc, accuracy: sc, fluency: sc, completeness: 100, details: [] } }
                })
              });
            }
          }, 0);
        }
      }
      close() {}
    };

    const ol = h('ol', { class: 'sentencesToRead--wrapper-1rriJ' }, [
      h('li', { class: 'sentencesToRead--item-MA7ZO' }, [
        h('div', { class: 'sentencesToRead--html-view-class', text: '1. Practice makes perfect every day.' }),
        h('div', { class: 'sentencesToRead--record-pos-q4YSV' }, [
          h('svg', { class: 'sentencesToRead--record-circle-player-1ADLj' }),
          h('svg', { class: 'sentencesToRead--record-circle-player-right-1w7mq' })
        ])
      ])
    ]);
    ol['__reactInternalInstance$r'] = {
      _currentElement: { _owner: { _instance: { props: synthReactProps }, _currentElement: { _owner: null } } }
    };
    const subBtn = h('button', { type: 'button', text: '提 交', rect: { left: 200, top: 420, width: 80, height: 32 } });
    subBtn.addEventListener('click', () => { synthSubClicks++; });
    doc.body.appendChild(ol);
    doc.body.appendChild(subBtn);

    await api.boot();
    api.setWorkMode('basic');
    api.setAutoNext(false);

    // 1) 非英美地区（新加坡 en-SG-LunaNeural）低分重评必须保持同地区（en-SG-WayneNeural），不跳回英音 Sonia
    const retryProf = api.pickRetryVoiceProfile({ voice: 'en-SG-LunaNeural', rate: '+0%', pitch: '+0Hz' });
    assert.strictEqual(retryProf.voice, 'en-SG-WayneNeural', '非英美地区低分重评必须在同国家组内换音色');

    // 2) 初评 88 -> 重评 89（均低于 90）暂停不提交，但已写入 89 到 React state
    const pausedOk = await api.runSynthApi();
    assert.strictEqual(pausedOk, false, '89 低于 90 时免录音模式应暂停不提交');
    assert.strictEqual(synthSubClicks, 0, '暂停态不得触发提交点击');
    assert.strictEqual(synthUserstate.p_1.c_1[0].score, 89, '暂停态页面 React state 应暂存最高分 89');

    // 3) 在未提交暂停态下点击「重测此题」评出 96 分，页面待交 React state 必须同步更新为 96
    await api.retestSingleQuestion(0);
    assert.strictEqual(synthUserstate.p_1.c_1[0].score, 96, '未提交暂停态重测拿到 96 后必须立即写回页面 React state');
    assert.ok((api.uiMsg && api.uiMsg.textContent || '').includes('已同步更新页面待交作答'), api.uiMsg && api.uiMsg.textContent);
  } finally {
    sbRetest.cleanup();
  }
});

test('82.v360_utalk_stt_vision_multichoice_cloze_and_speaking_retell: 清单隔离、STT语音转写、视觉识图、原生多选、选词防重与口语低分重写全链路', async () => {
  // Part A：manifest.json 权限白名单与 web_accessible_resources 拆分校验
  const manifest82 = JSON.parse(readSource('manifest.json'));
  assert.strictEqual(manifest82.version, '3.6.0');
  assert.deepStrictEqual(manifest82.permissions, ['debugger', 'tabs', 'webRequest', 'storage']);
  assert.deepStrictEqual(manifest82.host_permissions, [
    'https://*.unipus.cn/*',
    'https://speech.platform.bing.com/*',
    'https://*.qiniup.com/*'
  ]);
  const war82 = manifest82.web_accessible_resources || [];
  const spriteWar = war82.find((r) => Array.isArray(r.resources) && r.resources.includes('assets/violet-spritesheet.png'));
  const settingsWar = war82.find((r) => Array.isArray(r.resources) && r.resources.includes('ai-settings.html'));
  assert.ok(spriteWar && spriteWar.use_dynamic_url === true, '精灵图资源须保留 use_dynamic_url: true');
  assert.ok(settingsWar && settingsWar.use_dynamic_url !== true, 'ai-settings.html 不得受 use_dynamic_url 限制');

  // Part B：background.js STT 配置、aiReqCfgVersion 隔离、静默 WAV 测试、TRANSCRIBE_AUDIO 白名单与小写多选解析
  const bgFetchCalls = [];
  let chatRound = 0;
  const makeJsonOrBinResp = (opts) => ({
    ok: (opts.status || 200) >= 200 && (opts.status || 200) < 300,
    status: opts.status || 200,
    headers: {
      get: (k) => {
        const lk = String(k || '').toLowerCase();
        if (lk === 'content-type') return opts.contentType || 'application/json';
        return '';
      }
    },
    async json() { return opts.json !== undefined ? opts.json : {}; },
    async text() { return typeof opts.text === 'string' ? opts.text : JSON.stringify(opts.json !== undefined ? opts.json : {}); },
    body: opts.bin ? mockMediaStream([opts.bin]) : null
  });
  const sbBg = loadBackgroundSandbox({
    grantedOrigins: ['https://api.example.com/*', 'https://api.siliconflow.cn/*'],
    fetch: async (url, init) => {
      const u = String(url);
      bgFetchCalls.push({ url: u, method: (init && init.method) || 'GET', body: init && init.body });
      if (u.includes('clio-audios.unipus.cn/test-q1.mp3')) {
        return makeJsonOrBinResp({ status: 200, contentType: 'audio/mpeg', bin: Buffer.from('ID3_UNIPUS_Q1_MP3_BYTES') });
      }
      if (u.includes('/audio/transcriptions')) {
        return makeJsonOrBinResp({ status: 200, json: { text: 'The train arrives at nine.' } });
      }
      if (u.includes('/chat/completions')) {
        chatRound++;
        const content = chatRound === 1
          ? JSON.stringify({ answers: [{ blank: 1, letter: 'A', word: 'increase' }, { blank: 2, letter: 'A', word: 'increase' }] })
          : JSON.stringify({ answers: [{ blank: 1, letter: 'A', word: 'increase' }, { blank: 2, letter: 'B', word: 'decrease' }] });
        return makeJsonOrBinResp({
          status: 200,
          json: { choices: [{ message: { content } }] }
        });
      }
      return makeJsonOrBinResp({ status: 404, json: { error: 'not found' } });
    }
  });
  const bgExp = sbBg.exportsObj;
  const senderExt = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/ai-settings.html' };
  const senderTab = {
    id: 'ext-test-id',
    url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html',
    tab: { id: 101, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' }
  };
  const sendBgMsg = (msg, sender = senderExt) => new Promise((resolve) => {
    sbBg.listeners.onMessage(msg, sender, (res) => resolve(res));
  });

  assert.strictEqual(bgExp.DEFAULT_AI_CONFIG.sttEnabled, false);
  assert.strictEqual(bgExp.DEFAULT_AI_CONFIG.sttMode, 'custom');
  const sanStt = bgExp.sanitizeAiConfig({
    sttEnabled: true,
    sttMode: 'reuse_main',
    sttBaseUrl: 'https://api.siliconflow.cn/v1/',
    sttApiKey: 'sk-stt-secret',
    sttModel: 'FunAudioLLM/SenseVoiceSmall'
  });
  assert.strictEqual(sanStt.sttEnabled, true);
  assert.strictEqual(sanStt.sttMode, 'reuse_main');
  assert.ok(sanStt.sttBaseUrl.includes('https://api.siliconflow.cn/v1'));
  assert.strictEqual(sanStt.sttModel, 'FunAudioLLM/SenseVoiceSmall');

  const normSttEp = bgExp.normalizeSttEndpoint('https://api.siliconflow.cn/v1');
  assert.strictEqual(normSttEp.ok, true);
  assert.strictEqual(normSttEp.transcribeUrl, 'https://api.siliconflow.cn/v1/audio/transcriptions');
  const wavBytes = bgExp.buildSilentTestWavBytes();
  assert.ok(wavBytes instanceof Uint8Array && wavBytes.length === 44 + 12800, '静默 WAV 应为 44B 头 + 12800B 静音数据');
  assert.strictEqual(String.fromCharCode(wavBytes[0], wavBytes[1], wavBytes[2], wavBytes[3]), 'RIFF');

  const saveMainRes = await sendBgMsg({
    type: 'SET_AI_CONFIG',
    config: {
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-main-only',
      model: 'gpt-test',
      sttEnabled: false,
      sttMode: 'custom',
      sttBaseUrl: '',
      sttApiKey: '',
      sttModel: ''
    }
  });
  assert.strictEqual(saveMainRes.ok, true);
  const rev1 = saveMainRes.revision;
  const reqVerBeforeStt = bgExp.getAiReqCfgVersion();
  const cfgVerBeforeStt = bgExp.getAiCfgVersion();

  const saveSttOnlyRes = await sendBgMsg({
    type: 'SET_AI_CONFIG',
    expectedRevision: rev1,
    config: {
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-main-only',
      model: 'gpt-test',
      sttEnabled: true,
      sttMode: 'custom',
      sttBaseUrl: 'https://api.siliconflow.cn/v1',
      sttApiKey: 'sk-stt-test',
      sttModel: 'FunAudioLLM/SenseVoiceSmall'
    }
  });
  assert.strictEqual(saveSttOnlyRes.ok, true);
  assert.strictEqual(bgExp.getAiReqCfgVersion(), reqVerBeforeStt, '仅修改 STT 配置不得递增主对话 aiReqCfgVersion');
  assert.ok(bgExp.getAiCfgVersion() > cfgVerBeforeStt, '保存 STT 配置应递增总版本号 aiCfgVersion');
  const rev2 = saveSttOnlyRes.revision;

  const foreignSttTest = await sendBgMsg({
    type: 'AI_STT_TEST',
    sttConfig: { sttEnabled: true, sttMode: 'custom', sttBaseUrl: 'https://api.siliconflow.cn/v1', sttApiKey: 'sk-stt-test', sttModel: 'FunAudioLLM/SenseVoiceSmall' },
    expectedRevision: rev2
  }, { id: 'evil-extension', url: 'https://evil.example.com' });
  assert.strictEqual(foreignSttTest.ok, false, '非扩展自身 sender 应拒绝 AI_STT_TEST');

  const staleSttTest = await sendBgMsg({
    type: 'AI_STT_TEST',
    sttConfig: { sttEnabled: true, sttMode: 'custom', sttBaseUrl: 'https://api.siliconflow.cn/v1', sttModel: 'FunAudioLLM/SenseVoiceSmall' },
    expectedRevision: rev2 + 99
  });
  assert.strictEqual(staleSttTest.ok, false, '未传明文密钥且 expectedRevision 过期时应拒绝 AI_STT_TEST');
  assert.strictEqual(staleSttTest.code, 'CONFIG_CONFLICT');

  const validSttTest = await sendBgMsg({
    type: 'AI_STT_TEST',
    sttConfig: { sttEnabled: true, sttMode: 'custom', sttBaseUrl: 'https://api.siliconflow.cn/v1', sttModel: 'FunAudioLLM/SenseVoiceSmall' },
    expectedRevision: rev2
  });
  assert.strictEqual(validSttTest.ok, true, validSttTest.err);
  assert.strictEqual(validSttTest.model, 'FunAudioLLM/SenseVoiceSmall');

  const blockedAudioRes = await sendBgMsg({
    type: 'TRANSCRIBE_AUDIO',
    audioUrl: 'https://evil.example.com/track.mp3'
  }, senderTab);
  assert.strictEqual(blockedAudioRes.ok, false);
  assert.strictEqual(blockedAudioRes.code, 'BLOCKED_HOST');
  assert.strictEqual(blockedAudioRes.err, 'blocked-host');

  const okAudioRes = await sendBgMsg({
    type: 'TRANSCRIBE_AUDIO',
    audioUrl: 'https://clio-audios.unipus.cn/test-q1.mp3'
  }, senderTab);
  assert.strictEqual(okAudioRes.ok, true, okAudioRes.err);
  assert.strictEqual(okAudioRes.transcript, 'The train arrives at nine.');

  assert.deepStrictEqual(Array.from(bgExp.extractMultiChoiceLetters('ac')), ['A', 'C']);
  assert.deepStrictEqual(Array.from(bgExp.extractMultiChoiceLetters('d, a, c')), ['D', 'A', 'C']);

  // banked_cloze 重复选词检测与自动修复（2 轮 AI 请求）
  const pubCfg82 = await sendBgMsg({ type: 'GET_AI_CONFIG' }, senderTab);
  const clozeChatRes = await sendBgMsg({
    type: 'AI_CHAT',
    taskType: 'banked_cloze',
    configStamp: pubCfg82.configStamp,
    payload: {
      blankCount: 2,
      passage: 'The rate will ___(1)___ next year and unemployment may ___(2)___ slowly.',
      wordBank: ['A) increase', 'B) decrease', 'C) remain']
    }
  }, senderTab);
  assert.strictEqual(clozeChatRes.ok, true, clozeChatRes.err);
  assert.strictEqual(chatRound, 2, '第 1 轮出现重复选词应触发第 2 轮自动修复');
  assert.deepStrictEqual(
    Array.from((clozeChatRes.structured && clozeChatRes.structured.answers) || [], (it) => it.word),
    ['increase', 'decrease']
  );

  // Part C：ai-settings.js STT 折叠面板、预设、测试与保存流
  let savedUiCfg = null;
  const sbUi = loadAiSettingsSandbox({
    withSttElements: true,
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true,
          revision: 7,
          baseUrl: 'https://api.deepseek.com/v1',
          hasKey: true,
          keyMask: 'sk-****main',
          model: 'deepseek-chat',
          temperature: 0.4,
          customPrompt: '',
          sttEnabled: false,
          sttMode: 'custom',
          sttBaseUrl: '',
          sttHasKey: false,
          sttKeyMask: '',
          sttModel: ''
        };
      }
      if (msg.type === 'GET_THEME_PREF') return { ok: true, theme: 'light' };
      if (msg.type === 'AI_STT_TEST') {
        return { ok: true, model: msg.sttConfig && msg.sttConfig.sttModel, text: 'hello test', latencyMs: 35 };
      }
      if (msg.type === 'SET_AI_CONFIG') {
        savedUiCfg = msg.config;
        return { ok: true, revision: 8, keyMask: 'sk-****main', sttKeyMask: 'sk-s****i-82' };
      }
      return { ok: true };
    }
  });
  await new Promise((r) => setTimeout(r, 25));
  const sfChip = sbUi.elements.sttPresetGrid.children.find((c) => c.getAttribute('data-stt-preset') === 'siliconflow');
  assert.ok(sfChip, '应存在硅基流动 STT 预设按钮');
  sfChip.click();
  assert.strictEqual(sbUi.elements.inputSttBaseUrl.value, 'https://api.siliconflow.cn/v1');
  assert.strictEqual(sbUi.elements.inputSttModel.value, 'FunAudioLLM/SenseVoiceSmall');
  sbUi.elements.inputSttEnabled.checked = true;
  sbUi.elements.inputSttEnabled.dispatchEvent({ type: 'change' });
  sbUi.elements.inputSttApiKey.value = 'sk-stt-ui-82';
  sbUi.elements.inputSttApiKey.dispatchEvent({ type: 'input' });
  sbUi.elements.btnTestStt.click();
  await new Promise((r) => setTimeout(r, 25));
  const testSttMsg = sbUi.sentMessages.find((m) => m.type === 'AI_STT_TEST');
  assert.ok(testSttMsg && testSttMsg.sttConfig && testSttMsg.sttConfig.sttApiKey === 'sk-stt-ui-82', '点击测试 STT 应携带界面密钥');
  sbUi.elements.btnSave.click();
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(savedUiCfg && savedUiCfg.sttEnabled === true && savedUiCfg.sttMode === 'custom' && savedUiCfg.sttApiKey === 'sk-stt-ui-82', '保存配置应提交完整 STT 字段');
  assert.strictEqual(sbUi.elements.inputSttApiKey.value, '', '保存后应清空 STT 明文密钥输入并转掩码显示');

  // Helper：单选与多选控件点击状态同步
  const bindRadioPair = (lbl, radio, group) => {
    radio.addEventListener('click', () => {
      group.forEach((r) => { r.checked = (r === radio); });
    });
    lbl.addEventListener('click', (ev) => {
      if (ev && ev.target === radio) return;
      group.forEach((r) => { r.checked = (r === radio); });
    });
  };
  const bindCheckboxPair = (lbl, cb) => {
    cb.addEventListener('click', () => { cb.checked = !cb.checked; });
    lbl.addEventListener('click', (ev) => {
      if (ev && ev.target === cb) return;
      cb.checked = !cb.checked;
    });
  };

  // Part D1 & D2：本题绑定音源的 STT 转写，以及缺少 STT 配置时的待核对状态
  for (const sttReady of [true, false]) {
    let transcribeCalls = 0;
    let capturedChatPayload = null;
    let submitCount = 0;
    let receipts = [];
    const sbAudio = loadContentSandbox({
      fastTimers: true,
      hash: '#/course-v1:org+demo_course+2025_01/courseware/u8/u8g50/u8g51/u8g52/p_1',
      onRuntimeMessage: async (msg) => {
        if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
        if (msg.type === 'GET_AI_CONFIG') {
          return {
            ok: true,
            configured: true,
            hostGranted: true,
            model: 'gpt-test',
            sttEnabled: sttReady,
            sttConfigured: sttReady,
            sttHostGranted: sttReady,
            sttModel: 'FunAudioLLM/SenseVoiceSmall',
            sttCacheSig: 'fixture-stt-82'
          };
        }
        if (msg.type === 'CDP_ATTACH' || msg.type === 'CDP_DETACH') return { ok: true };
        if (msg.type === 'TRANSCRIBE_AUDIO') {
          transcribeCalls++;
          return { ok: true, transcript: 'The train arrives at nine.', model: 'FunAudioLLM/SenseVoiceSmall', latencyMs: 28 };
        }
        if (msg.type === 'CDP_SCREENSHOT') {
          return { ok: true, dataUrl: 'data:image/jpeg;base64,/9j/4AAQ' };
        }
        if (msg.type === 'AI_CHAT') {
          capturedChatPayload = msg.payload;
          return {
            ok: true,
            structured: { answers: [{ index: 1, choice: 'B' }] },
            rawText: '{"answers":[{"index":1,"choice":"B"}]}',
            visionUsed: false,
            visionFallback: false
          };
        }
        if (msg.type === 'GET_SUBMIT_RECEIPT') {
          return { ok: true, receipts: receipts.slice() };
        }
        return { ok: true };
      }
    });
    try {
      const { api, doc, h, localStore } = sbAudio;
      await api.boot();
      const mainWrap = h('div', { class: 'pclayout--main', rect: { left: 0, top: 0, width: 800, height: 600 } });
      const audioMat = h('div', { class: 'audio-material' }, [
        h('audio', { src: 'https://clio-audios.unipus.cn/test-q1.mp3' }),
      ]);
      const rA = h('input', { type: 'radio', name: 'q1' });
      const rB = h('input', { type: 'radio', name: 'q1' });
      const lblA = h('label', {}, [rA, ' A. At 8']);
      const lblB = h('label', {}, [rB, ' B. At 9']);
      bindRadioPair(lblA, rA, [rA, rB]);
      bindRadioPair(lblB, rB, [rA, rB]);
      const qBox = h('div', { class: 'questions--question' }, [
        h('div', { text: '1. When does the train arrive?' }),
        h('div', { class: 'single-choice--options' }, [lblA, lblB])
      ]);
      const subBtn = h('button', { type: 'button', text: '提交', rect: { left: 200, top: 380, width: 80, height: 34 } });
      subBtn.addEventListener('click', () => {
        submitCount++;
        receipts.push(mockFinalSubmitReceipt(Date.now(), { path: '/course/api/v3/submit/u8g52' }));
        subBtn.remove();
        mainWrap.appendChild(h('div', { class: 'score-box', text: '本次得分：100分' }));
        mainWrap.appendChild(h('button', { type: 'button', text: '再做一次' }));
      });
      mainWrap.appendChild(audioMat);
      mainWrap.appendChild(qBox);
      mainWrap.appendChild(subBtn);
      doc.body.appendChild(mainWrap);

      await api.runAiFlowFromMainBtn('objective_choice', true);
      if (sttReady) {
        assert.strictEqual(transcribeCalls, 1, '已配置 STT 时应自动调用 TRANSCRIBE_AUDIO 转写');
        assert.ok(capturedChatPayload && String(capturedChatPayload.materialText || '').includes('The train arrives at nine.'), '转写文本应注入 materialText');
        assert.strictEqual(submitCount, 1, '转写解锁后应填入答案并提交');
        assert.ok(localStore.getItem('unipusHelperSttCacheV1'), '应将听力转写写入 unipusHelperSttCacheV1 本地缓存');
      } else {
        assert.strictEqual(submitCount, 0, '未配置 STT 时听力缺失必须停于待核状态不得误提交');
      }
    } finally {
      sbAudio.cleanup();
    }
  }

  // Part D3 & D4：仅图片缺失场景 CDP_SCREENSHOT + visionUsed 放行 vs visionFallback 停于待核
  for (const visionOk of [true, false]) {
    let shotCalls = 0;
    let imgChatPayload = null;
    let submitCount = 0;
    let receipts = [];
    const sbImg = loadContentSandbox({
      fastTimers: true,
      hash: '#/course-v1:org+demo_course+2025_01/courseware/u8/u8g60/u8g61/u8g62/p_1',
      onRuntimeMessage: async (msg) => {
        if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
        if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'gpt-vision', sttConfigured: false };
        if (msg.type === 'CDP_ATTACH' || msg.type === 'CDP_DETACH') return { ok: true };
        if (msg.type === 'CDP_SCREENSHOT') {
          shotCalls++;
          return { ok: true, dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' };
        }
        if (msg.type === 'AI_CHAT') {
          imgChatPayload = msg.payload;
          return {
            ok: true,
            structured: { answers: [{ index: 1, choice: 'A' }] },
            rawText: '{"answers":[{"index":1,"choice":"A"}]}',
            visionUsed: visionOk,
            visionFallback: !visionOk
          };
        }
        if (msg.type === 'GET_SUBMIT_RECEIPT') {
          return { ok: true, receipts: receipts.slice() };
        }
        return { ok: true };
      }
    });
    try {
      const { api, doc, h } = sbImg;
      await api.boot();
      const rImgA = h('input', { type: 'radio', name: 'qimg' });
      const rImgB = h('input', { type: 'radio', name: 'qimg' });
      const lblImgA = h('label', {}, [rImgA, ' A. Steady growth']);
      const lblImgB = h('label', {}, [rImgB, ' B. Sharp decline']);
      bindRadioPair(lblImgA, rImgA, [rImgA, rImgB]);
      bindRadioPair(lblImgB, rImgB, [rImgA, rImgB]);
      const mainWrap = h('div', { class: 'pclayout--main', rect: { left: 0, top: 0, width: 800, height: 600 } }, [
        h('img', { src: 'https://ucontent.unipus.cn/img/chart.png', rect: { left: 40, top: 60, width: 320, height: 180 } }),
        h('div', { class: 'questions--question' }, [
          h('div', { text: '1. What does the chart show?' }),
          h('div', { class: 'single-choice--options' }, [lblImgA, lblImgB])
        ])
      ]);
      const subBtn = h('button', { type: 'button', text: '提交', rect: { left: 200, top: 380, width: 80, height: 34 } });
      subBtn.addEventListener('click', () => {
        submitCount++;
        receipts.push(mockFinalSubmitReceipt(Date.now(), { path: '/course/api/v3/submit/u8g62' }));
        subBtn.remove();
        mainWrap.appendChild(h('div', { class: 'score-box', text: '本次得分：100分' }));
        mainWrap.appendChild(h('button', { type: 'button', text: '再做一次' }));
      });
      mainWrap.appendChild(subBtn);
      doc.body.appendChild(mainWrap);

      await api.runAiFlowFromMainBtn('objective_choice', true);
      assert.ok(shotCalls >= 1, '图片缺失时应调用 CDP_SCREENSHOT 采集题目区截图');
      assert.ok(imgChatPayload && String(imgChatPayload.screenshotDataUrl || '').startsWith('data:image/'), 'AI_CHAT 应携带 screenshotDataUrl');
      if (visionOk) {
        assert.strictEqual(submitCount, 1, 'visionUsed=true 时图片题应自动填写并提交');
      } else {
        assert.strictEqual(submitCount, 0, 'visionFallback=true 时应保守停于待核不误提交');
      }
    } finally {
      sbImg.cleanup();
    }
  }

  // Part E：原生多选 [class*="multi-choice"] checkbox 精确勾选与错项反选
  const sbMulti = loadContentSandbox({ fastTimers: true });
  try {
    const { api, doc, h } = sbMulti;
    const makeCbOpt = (initialChecked, text) => {
      const cb = h('input', { type: 'checkbox' });
      cb.checked = !!initialChecked;
      const lbl = h('label', {}, [cb, text]);
      bindCheckboxPair(lbl, cb);
      return { cb, lbl };
    };
    const optA = makeCbOpt(false, ' A. Alpha');
    const optB = makeCbOpt(true, ' B. Beta');
    const optC = makeCbOpt(false, ' C. Gamma');
    const optD = makeCbOpt(false, ' D. Delta');
    doc.body.appendChild(h('div', { class: 'questions--question' }, [
      h('div', { text: '1. Select two valid factors.' }),
      h('div', { class: 'multi-choice--options' }, [optA.lbl, optB.lbl, optC.lbl, optD.lbl])
    ]));
    assert.strictEqual(api.detectPageProfile().pageKind, 'objective_choice');
    const extracted = api.extractPageForAi('objective_choice');
    assert.strictEqual(extracted.items[0].isMulti, true, '多选面板应识别 isMulti=true');
    const appliedCnt = await api.applyObjectiveChoice({ structured: { answers: [{ index: 1, choice: 'ac' }] } });
    assert.strictEqual(appliedCnt, 1, '多选应用成功计数应为 1');
    assert.strictEqual(optA.cb.checked, true, 'A 应被勾选');
    assert.strictEqual(optB.cb.checked, false, '预先误勾的 B 应被取消');
    assert.strictEqual(optC.cb.checked, true, 'C 应被勾选');
    assert.strictEqual(optD.cb.checked, false, 'D 保持未勾选');
  } finally {
    sbMulti.cleanup();
  }

  // Part F：speaking_open 多模态复述与低分重写重练（pronunciationRewriteHint）
  let spkEvalScores = [72, 75, 93];
  let spkEvalIdx = 0;
  let spkUpSeq = 0;
  let spkUserstate = { p_1: { c_1: {} } };
  let spkAnswerList = {};
  const spkAiRequests = [];
  const spkReactProps = {
    get userstate() { return spkUserstate; },
    courseSummaryActions: { setUserAnswer: (idx, obj) => { spkAnswerList[idx] = JSON.parse(JSON.stringify(obj)); } },
    userstateActions: { saveData: (n) => { if (n) spkUserstate = JSON.parse(JSON.stringify(n)); } }
  };
  const sbSpkOpen = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:org+demo_course+2025_01/courseware/u8/u8g70/u8g71/u8g72/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'gpt-vision', sttConfigured: false };
      if (msg.type === 'CDP_SCREENSHOT') return { ok: true, dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' };
      if (msg.type === 'AI_CHAT') {
        spkAiRequests.push(msg.payload);
        if (msg.payload && msg.payload.pronunciationRewriteHint) {
          return {
            ok: true,
            structured: { answer: 'People save clean water at home every day.', ideas: ['节约用水'] },
            rawText: '{"answer":"People save clean water at home every day."}',
            visionUsed: true
          };
        }
        return {
          ok: true,
          structured: { answer: 'Comprehensive environmental initiatives ameliorate urban sustainability.' },
          rawText: '{"answer":"Comprehensive environmental initiatives ameliorate urban sustainability."}',
          visionUsed: true
        };
      }
      if (msg.type === 'TTS') return { ok: true, b64: Buffer.from('RIFF_TTS_82_' + (msg.voice || '')).toString('base64') };
      if (msg.type === 'CDP_ATTACH' || msg.type === 'CDP_DETACH') return { ok: true };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbSpkOpen.ctx)) };
      return { ok: true };
    },
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('/course/api/v3/clio/sig')) return new MockResponse({ timestamp: '1700000300', sig: 'sig-82f' }, { status: 200 });
      if (u.includes('/media/user_resource/cms/token')) {
        spkUpSeq++;
        return new MockResponse({
          upToken: 'utok-82f',
          fileKey: 'u8g72/q' + spkUpSeq + '.wav',
          domain: 'https://cdn.example.com',
          zone: 'z0'
        }, { status: 200 });
      }
      if (u.includes('upload.qiniup.com')) return new MockResponse({ ok: true }, { status: 200 });
      return new MockResponse({}, { status: 404 });
    }
  });
  try {
    const { doc, win, h, localStore, api } = sbSpkOpen;
    doc.cookie = 'csrftoken=csrf-82f';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_82f', open_id: '8282828282828282828282828282828f' }));
    localStore.setItem('unipusHelperRetryMin', '90');
    localStore.setItem('unipusHelperRetryMaxCount', '1');
    win.AudioContext = class {
      async decodeAudioData() { return { duration: 1.4, numberOfChannels: 1, sampleRate: 16000, getChannelData: () => new Float32Array(2400) }; }
      async close() {}
    };
    win.OfflineAudioContext = class {
      constructor(_c, l) { this._len = Math.max(1, l || 2400); }
      createBufferSource() { return { playbackRate: { value: 1 }, connect: () => {}, start: () => {} }; }
      get destination() { return {}; }
      async startRendering() { return { getChannelData: () => new Float32Array(this._len) }; }
    };
    sbSpkOpen.ctx.WebSocket = class {
      constructor() {
        this.readyState = 1;
        setTimeout(() => { if (this.onopen) this.onopen(); }, 0);
      }
      send(data) {
        if (typeof data === 'string' && data.includes('"stop"')) {
          const sc = spkEvalScores[Math.min(spkEvalIdx, spkEvalSeqLengthFallback())] || spkEvalScores[spkEvalScores.length - 1];
          spkEvalIdx++;
          setTimeout(() => {
            if (this.onmessage) {
              this.onmessage({
                data: JSON.stringify({
                  code: 0,
                  finalResult: {
                    url: '',
                    result: {
                      total: sc,
                      accuracy: sc,
                      fluency: sc,
                      completeness: 100,
                      details: [{ word: 'ameliorate', score: 52 }]
                    }
                  }
                })
              });
            }
          }, 0);
        }
      }
      close() {}
    };
    function spkEvalSeqLengthFallback() { return spkEvalScores.length - 1; }

    await api.boot();
    const indiv = h('div', { class: 'individual-presentation--wrapper' }, [
      h('div', { class: 'individual-presentation--text', text: 'Retell the chart above in English.' }),
      h('div', { class: 'record-circle-player' })
    ]);
    indiv['__reactInternalInstance$r'] = {
      _currentElement: { _owner: { _instance: { props: spkReactProps }, _currentElement: { _owner: null } } }
    };
    const mainWrap = h('div', { class: 'pclayout--main', rect: { left: 0, top: 0, width: 800, height: 600 } }, [
      h('img', { src: 'https://ucontent.unipus.cn/img/retell-82.png', rect: { left: 40, top: 60, width: 300, height: 180 } }),
      indiv
    ]);
    doc.body.appendChild(mainWrap);

    const resSpk = await api.evalAndInjectSpeakingOpenPage('Comprehensive environmental initiatives ameliorate urban sustainability.', 0);
    assert.ok(resSpk && resSpk.ev && resSpk.ev.total === 93, 'speaking_open 低分经重写后达标应写入 93 分');
    const rwReq = spkAiRequests.find((r) => r && r.pronunciationRewriteHint);
    assert.ok(rwReq && rwReq.pronunciationRewriteHint.includes('ameliorate'), '连续低分时应附带 pronunciationRewriteHint 与弱词提示请求 AI 重写');
    assert.ok(String(rwReq.screenshotDataUrl || '').startsWith('data:image/'), '多模态复述重写请求应保留题目截图上下文');
    const injectedJson = JSON.stringify(spkUserstate) + JSON.stringify(spkAnswerList);
    assert.ok(injectedJson.includes('93'), '重写重评后的 93 分应注入 React 作答态');
  } finally {
    sbSpkOpen.cleanup();
  }
});


function mountMediaReviewExercise(sb, materials, sidebarMaterials = []) {
  const { doc, h } = sb;
  const panel = h('div', { class: 'pclayout--main', rect: { left: 400, top: 25, width: 560, height: 500 } }, [
    ...materials,
    h('div', { class: 'questions--question' }, [
      h('div', { text: '1. Which observation is supported by the source?' }),
      h('div', { class: 'single-choice--options' }, [
        h('label', {}, [h('input', { type: 'radio', name: 'demo' }), ' A. One']),
        h('label', {}, [h('input', { type: 'radio', name: 'demo' }), ' B. Two'])
      ])
    ])
  ]);
  const root = h('div', { id: 'rootContainer', class: 'pclayout', rect: { left: 0, top: 0, width: 1240, height: 950 } },
    [...sidebarMaterials, panel]);
  doc.body.appendChild(root);
  return root;
}

function mediaReviewSandbox(runtimeHandler, overrides) {
  return loadContentSandbox(Object.assign({
    fastTimers: true,
    hash: '#/course-v1:local+materials+fixture/courseware/u8/u8g1/u8g2/p_1',
    onRuntimeMessage: (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return {
        ok: true, configured: true, hostGranted: true, model: 'fixture-vision',
        sttEnabled: true, sttConfigured: true, sttHostGranted: true, sttModel: 'fixture-whisper', sttCacheSig: 'fixture-whisper-v1',
        originPattern: 'https://api.example.test/*', serviceSig: 'svc:' + 'a'.repeat(64), configStamp: 'v1'
      };
      return runtimeHandler(msg);
    },
  }, overrides));
}

test('83.material_screenshot_coverage: 漏图以及旧缓存不能解除待核对', async () => {
  for (const chartLocation of ['covered', 'sidebar', 'clipped', 'transparent', 'transparent-parent']) {
    let shotCount = 0;
    const sb = mediaReviewSandbox((msg) => {
      if (msg.type === 'CDP_SCREENSHOT') {
        shotCount++;
        return { ok: true, dataUrl: 'data:image/jpeg;base64,QUJD' };
      }
      return { ok: true };
    });
    try {
      const chart = sb.h('img', {
        src: 'https://ucontent.unipus.cn/test-fixtures/chart.png',
        rect: { left: chartLocation === 'sidebar' ? 20 : 415, top: chartLocation === 'clipped' ? 465 : 70, width: 260, height: 100 },
        style: chartLocation === 'transparent' ? { opacity: '0' } : {},
      });
      const material = chartLocation === 'transparent-parent' ? sb.h('div', { style: { opacity: '0' } }, [chart]) : chart;
      mountMediaReviewExercise(sb, chartLocation === 'sidebar' ? [] : [material], chartLocation === 'sidebar' ? [material] : []);
      await sb.api.boot();
      await sb.api.refreshAiConfigState(true);
      const current = sb.api.extractPageForAi('objective_choice');
      assert.strictEqual(current.materialStatus.images, 'missing');
      const cached = {
        mediaSig: current.mediaSig, materialStatus: { images: 'vision_verified', imageCoverageVerified: true, uncaptionedImgCount: 1 },
      };
      const visionResult = { ok: true, visionUsed: true, visionFallback: false };
      let effective = sb.api.resolveEffectiveMaterialState(current, cached, visionResult);
      assert.strictEqual(effective.materialStatus.images, 'missing', '旧缓存缺少题图覆盖证据');
      assert.strictEqual(sb.api.resolveEffectiveMaterialState(null, cached, visionResult).materialStatus.images, 'missing');

      await sb.api.enrichAiPayloadMedia('objective_choice', current);
      sb.api.applyVisionVerificationResultToPayload(current, visionResult);
      assert.strictEqual(shotCount, chartLocation === 'covered' ? 1 : 0, chartLocation);
      assert.strictEqual(current.materialStatus.images, chartLocation === 'covered' ? 'vision_verified' : 'missing');
      const reasons = sb.api.getAiPendingReviewReasons(visionResult, current.missingMaterials, {
        willSubmit: true, materialStatus: current.materialStatus,
      });
      assert.strictEqual(reasons.some((s) => s.includes('无文字说明的图片')), chartLocation !== 'covered');
      if (chartLocation === 'covered') {
        const record = { mediaSig: current.mediaSig, materialStatus: current.materialStatus };
        effective = sb.api.resolveEffectiveMaterialState(sb.api.extractPageForAi('objective_choice'), record, visionResult);
        assert.strictEqual(effective.materialStatus.images, 'vision_verified');
      }
    } finally {
      sb.cleanup();
    }
  }
});

test('83a.canvas_material_requires_current_vision: Canvas 题图漏拍或视觉降级时保留待核对', async () => {
  for (const scenario of ['blocked', 'fallback', 'covered']) {
    const sb = mediaReviewSandbox((msg) => {
      if (msg.type === 'CDP_SCREENSHOT') return scenario === 'blocked' ? { ok: false } : { ok: true, dataUrl: 'data:image/jpeg;base64,QUJD' };
      return { ok: true };
    });
    try {
      const { doc, h, api } = sb;
      const canvas = h('canvas', { rect: { left: 410, top: 60, width: 260, height: 110 } });
      canvas.toDataURL = () => 'data:image/png;base64,QUJD';
      const main = h('main', { class: 'pclayout--main', rect: { left: 310, top: 30, width: 650, height: 420 } }, [
        h('p', { text: 'Use the graph to answer the question.' }),
        canvas,
        h('input', { type: 'text', rect: { left: 415, top: 240, width: 185, height: 30 } })
      ]);
      doc.body.appendChild(main);
      await api.boot();
      await api.refreshAiConfigState(true);
      const payload = api.extractPageForAi('generic_exercise');
      assert.strictEqual(payload.materialStatus.uncaptionedCanvasCount, 1);
      if (scenario === 'blocked') payload.screenshotDataUrl = 'data:image/jpeg;base64,AAAA';
      await api.enrichAiPayloadMedia('generic_exercise', payload);
      const answer = { ok: true, visionUsed: true, visionFallback: scenario === 'fallback' };
      api.applyVisionVerificationResultToPayload(payload, answer);
      const reasons = api.getAiPendingReviewReasons(answer, payload.missingMaterials, { willSubmit: true, materialStatus: payload.materialStatus });
      assert.strictEqual(reasons.some((reason) => reason.includes('无文字说明的图片')), scenario !== 'covered', scenario);
      if (scenario === 'covered') {
        const cached = { mediaSig: payload.mediaSig, materialStatus: payload.materialStatus };
        const current = api.extractPageForAi('generic_exercise');
        assert.strictEqual(api.resolveEffectiveMaterialState(current, cached, answer).materialStatus.images, 'missing');
        canvas.toDataURL = () => 'data:image/png;base64,REVG';
        assert.notStrictEqual(api.extractPageForAi('generic_exercise').mediaSig, payload.mediaSig, '同一 Canvas 重绘后需重新识别');
      }
    } finally {
      sb.cleanup();
    }
  }
});

test('84.listening_coverage_and_playback: 仅转写本题绑定的单一音源，且不影响播放器', async () => {
  const prefix = 'https://ucontent.unipus.cn/test-fixtures/';
  let clicks = 0;
  const transfers = [];
  let mediaSinceCalls = 0;
  const sb = mediaReviewSandbox((msg) => {
    if (msg.type === 'GET_MEDIA_SINCE') {
      mediaSinceCalls++;
      return { ok: true, urls: [prefix + 'unrelated-preview.mp3'] };
    }
    if (msg.type === 'TRANSCRIBE_AUDIO') {
      transfers.push(msg.audioUrl);
      return { ok: true, transcript: 'The first segment introduces the topic.' };
    }
    return { ok: true };
  });
  try {
    const play = sb.h('button', { type: 'button', text: 'Play' });
    play.addEventListener('click', () => { clicks++; });
    const playerAudio = sb.h('audio', {});
    playerAudio.paused = true;
    playerAudio.currentTime = 7;
    const player = sb.h('div', { class: 'audio-material' }, [
      sb.h('div', { class: 'audio-player' }, [play, playerAudio]),
    ]);
    const root = mountMediaReviewExercise(sb, [player]);
    const other = sb.h('audio', { src: prefix + 'outside.mp3' });
    other.currentTime = 27;
    other.paused = true;
    let unrelatedPauses = 0;
    other.pause = () => { unrelatedPauses++; };
    sb.doc.body.appendChild(other);

    await sb.api.boot();
    await sb.api.refreshAiConfigState(true);
    const first = sb.api.extractPageForAi('objective_choice');
    await sb.api.enrichAiPayloadMedia('objective_choice', first);
    assert.strictEqual(first.materialStatus.listening, 'missing');
    assert.strictEqual(mediaSinceCalls, 0, '音源不明时不使用标签页的网络媒体日志');
    assert.deepStrictEqual(transfers, []);
    assert.strictEqual(clicks, 0);
    assert.strictEqual(playerAudio.currentTime, 7);
    assert.strictEqual(playerAudio.paused, true);
    assert.strictEqual(other.currentTime, 27);
    assert.strictEqual(unrelatedPauses, 0);

    playerAudio.appendChild(sb.h('source', { src: prefix + 'intro.mp3' }));
    const bound = sb.api.extractPageForAi('objective_choice');
    await sb.api.enrichAiPayloadMedia('objective_choice', bound);
    assert.strictEqual(bound.materialStatus.listening, 'transcribed');
    assert.deepStrictEqual(transfers, [prefix + 'intro.mp3']);

    root.appendChild(sb.h('audio', { src: prefix + 'second.mp3' }));
    const multi = sb.api.extractPageForAi('objective_choice');
    await sb.api.enrichAiPayloadMedia('objective_choice', multi);
    assert.strictEqual(multi.materialStatus.listening, 'missing');
    assert.strictEqual(transfers.length, 1, '多段音源不发起新的转写');
    const effective = sb.api.resolveEffectiveMaterialState(multi, { materialStatus: bound.materialStatus }, {});
    assert.strictEqual(effective.materialStatus.listening, 'missing', '不使用旧缓存抹去缺失提示');
  } finally {
    sb.cleanup();
  }
});

test('85.listening_shared_request_and_abort: 同题共用转写，取消停止前端与后台下载', async () => {
  let releaseStt;
  const sb = mediaReviewSandbox((msg) => {
    if (msg.type === 'TRANSCRIBE_AUDIO') return new Promise((resolve) => { releaseStt = resolve; });
    return { ok: true };
  });
  try {
    mountMediaReviewExercise(sb, [sb.h('audio', { src: 'https://ucontent.unipus.cn/test-fixtures/track.mp3' })]);
    await sb.api.boot();
    await sb.api.refreshAiConfigState(true);
    const run = () => sb.api.runAiAssist('objective_choice', { autoAction: 'ref' });
    const requests = [run(), run()];
    for (let i = 0; !releaseStt && i < 24; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.ok(releaseStt, '本地转写请求应已发出');
    const transfers = sb.runtimeCalls.filter((msg) => msg.type === 'TRANSCRIBE_AUDIO');
    assert.strictEqual(transfers.length, 1);
    assert.ok(transfers[0].reqId);

    sb.api.requestAbort();
    assert.ok((await Promise.all(requests)).every((res) => res === null));
    assert.deepStrictEqual(sb.runtimeCalls.filter((m) => m.type === 'AI_ABORT').map((m) => m.reqId), [transfers[0].reqId]);
    assert.strictEqual(sb.runtimeCalls.some((m) => m.type === 'AI_CHAT'), false);
    releaseStt({ ok: true, transcript: 'This delayed result is not used after cancellation.' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(sb.localStore.getItem('unipusHelperSttCacheV1'), null);
  } finally {
    sb.cleanup();
  }

  const route = 'https://ucontent.unipus.cn/_utalk2_default/pc.html';
  const sender = { id: 'ext-test-id', url: route, tab: { id: 101, url: route } };
  for (const stoppingDuring of ['download', 'response-body']) {
    let started;
    let signal;
    let releaseBody;
    const inFlight = new Promise((resolve) => { started = resolve; });
    let transfers = 0;
    const bg = loadBackgroundSandbox({
      grantedOrigins: ['https://api.example.test/*'],
      fetch: (url, opts) => {
        transfers++;
        if (stoppingDuring === 'response-body') {
          if (url.endsWith('.mp3')) return Promise.resolve({
            ok: true,
            status: 200,
            headers: { get: (name) => name === 'content-type' ? 'audio/mpeg' : null },
            body: mockMediaStream([Buffer.from('ID3 fixture bytes')]),
          });
          signal = opts.signal;
          return Promise.resolve({
            ok: true,
            status: 200,
            text: () => new Promise((resolve) => {
              releaseBody = resolve;
              started();
            }),
          });
        }
        signal = opts.signal;
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })), { once: true });
          started();
        });
      },
    });
    const configured = await bg.exportsObj.saveAiConfig({
      baseUrl: 'https://api.example.test/v1', apiKey: 'sk-fixture',
      model: 'fixture-model', sttEnabled: true, sttMode: 'custom',
      sttBaseUrl: 'https://api.example.test/v1', sttApiKey: 'sk-fixture-stt', sttModel: 'fixture-whisper',
    }, false);
    assert.ok(configured.revision > 0, configured.err);
    const send = (msg) => new Promise((resolve) => bg.listeners.onMessage(msg, sender, resolve));
    const request = {
      type: 'TRANSCRIBE_AUDIO', reqId: 'stt-fixture-cancel', configStamp: String(configured.revision),
      audioUrl: 'https://ucontent.unipus.cn/test-fixtures/track.mp3',
    };
    const stale = await send({ ...request, reqId: 'stt-expired', requestDeadlineAt: Date.now() - 1 });
    assert.strictEqual(stale.code, 'TIMEOUT');
    assert.strictEqual(transfers, 0, '过期请求不下载音频');
    const backgroundResult = send(request);
    await inFlight;
    assert.strictEqual((await send({ type: 'AI_ABORT', reqId: request.reqId })).aborted, 1);
    assert.strictEqual(signal.aborted, true);
    if (releaseBody) releaseBody('{"text":"A delayed response body."}');
    assert.strictEqual((await backgroundResult).code, 'ABORTED');
    assert.strictEqual(transfers, stoppingDuring === 'download' ? 1 : 2, stoppingDuring);
  }
});

test('86.ai_wait_diagnostics: 末次限时与整轮等待不同，界面单列材料准备', async () => {
  const clock = createFakeTimers();
  const elapsed = [];
  const bg = loadBackgroundSandbox({
    Date: clock.DateProxy,
    grantedOrigins: ['https://api.example.test/*'],
    fetch: (_url, { signal }) => new Promise((_resolve, reject) => {
      const sentAt = clock.getNow();
      signal.addEventListener('abort', () => {
        elapsed.push(clock.getNow() - sentAt);
        reject(Object.assign(new Error('mock deadline'), { name: 'AbortError' }));
      }, { once: true });
      if (started === false) started = true;
    }),
  });
  let started = false;
  bg.ctx.setTimeout = clock.setTimeoutFn;
  bg.ctx.clearTimeout = clock.clearTimeoutFn;
  const cfg = await bg.exportsObj.saveAiConfig({
    baseUrl: 'https://api.example.test/v1', apiKey: 'sk-fixture', model: 'fixture-model',
  }, false);
  let result;
  const begin = clock.getNow();
  const pending = bg.exportsObj.handleAiChat({
    taskType: 'free_chat', reqId: 'wait-fixture', configStamp: cfg.revision,
    payload: { question: 'Describe the fixture.' },
  }, { tab: { id: 17 } }).then((res) => { result = res; });
  for (let i = 0; !started && !result && i < 1800; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(started);
  for (let i = 0; !result && i < 1300; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    if (!result) clock.advance(50);
  }
  assert.ok(result);
  await pending;
  assert.deepStrictEqual(elapsed, [45000, 16800]);
  assert.strictEqual(clock.getNow() - begin, 63000);
  assert.strictEqual(result.retryUsed, 1);
  assert.strictEqual(result.attemptTimeoutMs, 16800);
  assert.match(result.err, /接口等待 63\.0 秒后超时.*17 秒/);

  const uiClock = createFakeTimers();
  const sb = mediaReviewSandbox((msg) => {
    if (msg.type === 'CDP_SCREENSHOT') {
      uiClock.advance(2300);
      return { ok: true, dataUrl: 'data:image/jpeg;base64,QUJD' };
    }
    if (msg.type === 'AI_CHAT') {
      uiClock.advance(63000);
      return result;
    }
    return { ok: true };
  }, { Date: uiClock.DateProxy });
  try {
    mountMediaReviewExercise(sb, [sb.h('img', {
      src: 'https://ucontent.unipus.cn/test-fixtures/chart.png',
      rect: { left: 415, top: 75, width: 260, height: 100 },
    })]);
    await sb.api.boot();
    await sb.api.refreshAiConfigState(true);
    await sb.api.runAiAssist('objective_choice', { autoAction: 'ref' });
    assert.strictEqual(sb.api.aiLastError?.code, 'TIMEOUT');
    assert.match(sb.api.aiLastError.err, /接口等待 63\.0 秒后超时.*17 秒.*重试 1 次.*题面准备 2\.3 秒/);
  } finally {
    sb.cleanup();
  }
});


test('87.ai_preparation_lifecycle: 参考转写可取消，清理与切节拒绝迟到的材料，计时不重扫题面', async () => {
  for (const action of ['cancel', 'clear', 'navigation']) {
    let releaseTranscript;
    const sb = mediaReviewSandbox((msg) => {
      if (msg.type === 'TRANSCRIBE_AUDIO') return new Promise((resolve) => { releaseTranscript = resolve; });
      if (msg.type === 'AI_CHAT') return { ok: false, code: 'ABORTED' };
      return { ok: true };
    });
    try {
      mountMediaReviewExercise(sb, [sb.h('audio', { src: 'https://ucontent.unipus.cn/test-fixtures/study.mp3' })]);
      await sb.api.boot();
      await sb.api.refreshAiConfigState(true);
      sb.api.setWorkMode('ai');
      sb.api.renderAiCardState();
      sb.api.uiAiBody.querySelector('.uh-ai-run-btn').click();
      for (let i = 0; !releaseTranscript && i < 30; i++) await new Promise((resolve) => setImmediate(resolve));
      assert.ok(releaseTranscript);
      const request = sb.runtimeCalls.find((msg) => msg.type === 'TRANSCRIBE_AUDIO');
      const cancelButton = sb.api.uiAiBody.querySelector('.uh-ai-cancel-btn');
      assert.ok(cancelButton, '等待听力转写时必须呈现取消入口');
      assert.strictEqual(sb.api.uiAiBody.querySelector('.uh-ai-run-btn').disabled, true);

      if (action === 'cancel') {
        cancelButton.click();
        assert.ok(sb.api.uiAiBody.querySelector('.uh-ai-run-btn'));
        assert.strictEqual(sb.api.uiAiBody.querySelector('.uh-ai-run-btn').disabled, false);
      } else if (action === 'clear') {
        const shadow = sb.doc.getElementById('unipus-helper-root')._shadow;
        shadow.querySelector('.uh-reset-data-btn').click();
        shadow.querySelector('#uh-clear-data-modal').close('confirm');
      } else {
        sb.win.location.hash = sb.win.location.hash.replace('u8g2/p_1', 'u8g3/p_1');
        sb.win.dispatchEvent({ type: 'hashchange' });
      }
      assert.ok(sb.runtimeCalls.some((msg) => msg.type === 'AI_ABORT' && msg.reqId === request.reqId), action);
      releaseTranscript({ ok: true, transcript: 'A late reply from the fictional audio service.' });
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
      assert.strictEqual(sb.localStore.getItem('unipusHelperSttCacheV1'), null, action);
      assert.strictEqual(sb.runtimeCalls.some((msg) => msg.type === 'AI_CHAT'), false, action);
    } finally {
      sb.cleanup();
    }
  }

  let releaseModel;
  const sb = mediaReviewSandbox((msg) => {
    if (msg.type === 'AI_CHAT') return new Promise((resolve) => { releaseModel = resolve; });
    return { ok: true };
  });
  try {
    mountMediaReviewExercise(sb, []);
    await sb.api.boot();
    await sb.api.refreshAiConfigState(true);
    sb.api.setWorkMode('ai');
    let tick;
    const originalSetInterval = sb.ctx.setInterval;
    sb.ctx.setInterval = (callback, ms) => {
      if (ms === 400) { tick = callback; return 1; }
      return originalSetInterval(callback, ms);
    };
    const running = sb.api.runAiAssist('objective_choice', { autoAction: 'ref' });
    for (let i = 0; !releaseModel && i < 30; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.ok(releaseModel && tick);
    let scans = 0;
    const query = sb.doc.querySelectorAll.bind(sb.doc);
    sb.doc.querySelectorAll = (selector) => { scans++; return query(selector); };
    for (let i = 0; i < 5; i++) tick();
    sb.doc.querySelectorAll = query;
    assert.strictEqual(scans, 0, '模型在途的计时刷新应只更新进度控件');
    releaseModel({ ok: false, code: 'ABORTED' });
    await running;
  } finally {
    sb.cleanup();
  }
});

test('88.responsive_material_image_signature: 浏览器更换实际题图时拒绝复用旧核验', async () => {
  const prefix = 'https://ucontent.unipus.cn/test-fixtures/';
  const shot = 'data:image/jpeg;base64,QUJD';
  const sb = mediaReviewSandbox((msg) => {
    if (msg.type === 'CDP_SCREENSHOT') return { ok: true, dataUrl: shot };
    return { ok: true };
  });
  try {
    const chart = sb.h('img', {
      src: prefix + 'fallback.png',
      srcset: prefix + 'small.png 1x, ' + prefix + 'large.png 2x',
      rect: { left: 415, top: 65, width: 260, height: 100 },
    });
    chart.currentSrc = prefix + 'small.png';
    mountMediaReviewExercise(sb, [chart]);
    await sb.api.boot();
    await sb.api.refreshAiConfigState(true);
    const original = sb.api.extractPageForAi('objective_choice');
    const result = { ok: true, visionUsed: true, visionFallback: false };
    await sb.api.enrichAiPayloadMedia('objective_choice', original);
    sb.api.applyVisionVerificationResultToPayload(original, result);
    assert.strictEqual(original.materialStatus.images, 'vision_verified');
    assert.ok(original.mediaSig.includes('small.png'));
    const cached = { mediaSig: original.mediaSig, materialStatus: original.materialStatus };

    chart.currentSrc = prefix + 'large.png';
    const changed = sb.api.extractPageForAi('objective_choice');
    assert.ok(changed.mediaSig.includes('large.png'));
    assert.notStrictEqual(sb.api.buildAiContentHash('objective_choice', changed), sb.api.buildAiContentHash('objective_choice', original));
    assert.strictEqual(sb.api.resolveEffectiveMaterialState(changed, cached, result).materialStatus.images, 'missing');
  } finally {
    sb.cleanup();
  }
});

test('89a.course_progress_fractional_threshold: 服务端和本机估算都保留达标线以下的小数', async () => {
  const course = 'course-v1:Test+T1+2025';
  const serverLeaf = 'u7g201';
  const localLeaf = 'u7g202';
  const sb = loadContentSandbox({
    fastTimers: true,
    hash: '#/' + course + '/courseware/u7/u7g190/' + serverLeaf + '/p_1',
    fetch: async (url) => {
      if (url.includes('/course/api/course/')) {
        return new MockResponse({ units: [{
          id: 'u7',
          children: [{ id: 'u7g190', name: '阅读练习', children: [serverLeaf, localLeaf].map((id) => ({
            id, name: '练习', role: 'group', tab_type: 'task', sequences: { default: [{ id: 'p_1' }] }
          })) }]
        }] });
      }
      if (url.includes('/course/api/v2/course_progress/')) {
        return new MockResponse({ code: 0, rt: { leafs: {
          [serverLeaf]: { state: { perm: 1, pass: 1 }, tab_type: 'task' },
          [localLeaf]: { state: { perm: 1, pass: 1 }, tab_type: 'task' }
        } } });
      }
      if (url.includes('/' + serverLeaf + '/progress/v2/')) {
        return new MockResponse({ code: 0, data: {
          record_grade: { scorePct: '0.896', ts: 1000 },
          state: { state: 1, pass: 1, score_pct: 0, lastSubmit: 1001 }
        } });
      }
      return new MockResponse({}, { status: 503 });
    }
  });
  const { api, localStore, cleanup } = sb;
  try {
    localStore.setItem('open_id', 'oid_reading_fixture');
    localStore.setItem('userId', 'stu_reading_fixture');
    localStore.setItem(course + '-stu_reading_fixture-userstate.' + localLeaf, JSON.stringify({
      __EXTEND_DATA__: { __SUMMARY__: { answerList: [{ isDone: true, recordDetail: { score: 89.6 } }] } }
    }));
    await api.boot();
    const scan = await api.runCourseProgressScan();
    assert.ok(scan);
    assert.strictEqual(scan.items.find((it) => it.leaf === serverLeaf).score, 89.6);
    assert.strictEqual(scan.items.find((it) => it.leaf === localLeaf).score, 89.6);
    const pending = api.getPendingScannedItems(scan, 90);
    assert.ok(pending.some((it) => it.leaf === serverLeaf));
    assert.ok(pending.some((it) => it.leaf === localLeaf));
    await api.syncCourseScanIncremental({ leaves: [serverLeaf], reason: 'periodic' });
    assert.strictEqual(api.readCourseScanCache(course).items.find((it) => it.leaf === serverLeaf).score, 89.6);
  } finally {
    cleanup();
  }
});

test('89b.course_leaf_jump_long_material: 重挂载旧题、标题更新和共用材料均不能提前完成跳节', async () => {
  const course = 'course-v1:Test+T1+2025';
  const prefix = '#/' + course + '/courseware/u6/u6g114/';
  const sb = loadContentSandbox({ fastTimers: true, fastTimerCapMs: 2, hash: prefix + 'u6g233/p_1' });
  const { api, doc, h, win, cleanup } = sb;
  try {
    const common = h('p', { text: 'Read the common story. '.repeat(21) });
    const prompt = h('div', { class: 'individual-presentation--_text', text: 'Origin speaking question.' });
    const hidden = h('div', { text: 'Hidden previous view.', hidden: true });
    const main = h('main', { id: 'main-top' }, [
      common, h('div', { class: 'individual-presentation' }, [prompt]), hidden
    ]);
    // 沙箱默认把 innerText 当作 textContent，这里只模拟真实浏览器可见文字。
    Object.defineProperty(main, 'innerText', { get: () => common.textContent + prompt.textContent });
    doc.body.appendChild(main);
    await api.boot();
    assert.strictEqual(api.detectPageProfile().pageKind, 'speaking_open');

    const beforeText = main.innerText.slice(0, 320);
    assert.ok(api.jumpToCourseLeaf({ course, leaf: 'u6g234', title: '新练习', path: 'u6/u6g114/u6g234', entryPage: 'p_1' }));
    assert.strictEqual(win.location.hash, prefix + 'u6g234/p_1');
    assert.strictEqual(api.detectPageProfile().pageKind, 'loading');
    hidden.textContent = 'Hidden destination view.';
    assert.strictEqual(api.detectPageProfile().pageKind, 'loading');

    const remountedPrompt = h('div', { class: 'individual-presentation--_text', text: prompt.textContent });
    const remountedCommon = h('p', { text: common.textContent });
    const status = h('div');
    const remountedMain = h('main', { id: 'main-top' }, [
      remountedCommon, h('div', { class: 'individual-presentation' }, [remountedPrompt]), status
    ]);
    Object.defineProperty(remountedMain, 'innerText', {
      get: () => remountedCommon.textContent + remountedPrompt.textContent + status.textContent
    });
    main.remove();
    doc.body.appendChild(remountedMain);
    assert.strictEqual(api.detectPageProfile().pageKind, 'loading', '题区重挂载但题干相同，继续等待');

    status.textContent = '已加载新小节标题';
    assert.notStrictEqual(remountedMain.innerText, main.innerText);
    assert.strictEqual(api.detectPageProfile().pageKind, 'loading', '标题或状态先更新不代表新题面已渲染');
    assert.strictEqual(await api.runAiAssist('speaking_open', { autoAction: 'ref' }), null);

    remountedPrompt.textContent = 'New speaking question.';
    assert.strictEqual(remountedMain.innerText.slice(0, 320), beforeText);
    assert.strictEqual(api.detectPageProfile().pageKind, 'speaking_open');
    assert.strictEqual(api.extractPageForAi('speaking_open').question, 'New speaking question.');
  } finally {
    cleanup();
  }
});


test('91.stt_cache_revalidates_legacy_records: 旧缓存失效且更换转写连接后重新转写', async () => {
  let calls = 0;
  let stamp = 'v1';
  let scope = 'first-provider';
  const sb = mediaReviewSandbox(null, { onRuntimeMessage: (msg) => {
    if (msg.type === 'GET_AI_CONFIG') return {
      ok: true, configured: true, hostGranted: true, model: 'fixture-vision', configStamp: stamp,
      sttEnabled: true, sttConfigured: true, sttHostGranted: true, sttModel: scope, sttCacheSig: scope
    };
    if (msg.type === 'TRANSCRIBE_AUDIO') return { ok: true, transcript: 'Validated transcript number ' + (++calls) + ' about a train.' };
    return { ok: true, ack: true, guide: true };
  } });
  try {
    const url = 'https://ucontent.unipus.cn/test-fixtures/listening.mp3';
    sb.localStore.setItem('unipusHelperSttCacheV1', JSON.stringify([[url, {
      transcript: '<html>Old maintenance response.</html>',
    }]]));
    mountMediaReviewExercise(sb, [sb.h('audio', { src: url })]);
    await sb.api.boot();
    await sb.api.refreshAiConfigState(true);
    const assertTranscript = async (number) => {
      const payload = sb.api.extractPageForAi('objective_choice');
      await sb.api.enrichAiPayloadMedia('objective_choice', payload);
      assert.strictEqual(payload.audioTranscript, 'Validated transcript number ' + number + ' about a train.');
      assert.strictEqual(payload.materialStatus.listening, 'transcribed');
    };
    await assertTranscript(1);
    stamp = 'v2';
    await sb.api.refreshAiConfigState(true);
    await assertTranscript(1);
    scope = 'second-provider';
    await sb.api.refreshAiConfigState(true);
    await assertTranscript(2);
    await assertTranscript(2);
    assert.strictEqual(calls, 2);
  } finally {
    sb.cleanup();
  }
});

/* ==================== 运行器 ==================== */

test('90.stt_transport_validation_and_config_abort: 校验转写传输双端、限制媒体流并按配置取消', async () => {
  const mainBase = 'https://api.example.test';
  const sttBase = 'https://stt.example.test';
  const audioUrl = 'https://ucontent.unipus.cn/test-fixtures/audio.mp3';
  const config = {
    baseUrl: mainBase + '/v1', apiKey: 'sk-test-only', model: 'fixture-model',
    sttEnabled: true, sttMode: 'custom', sttBaseUrl: sttBase + '/v1', sttApiKey: 'sk-fixture-stt', sttModel: 'fixture-whisper',
  };
  let download;
  let uploadReply;
  const calls = [];
  const bg = loadBackgroundSandbox({
    grantedOrigins: [mainBase + '/*', sttBase + '/*'],
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      if (url === audioUrl) return download;
      return uploadReply;
    },
  });
  await bg.exportsObj.saveAiConfig(config, false);
  const makeDownload = (mime, chunks, hooks) => ({
    ok: true,
    status: 200,
    headers: { get: (name) => name === 'content-type' ? mime : null },
    body: mockMediaStream(chunks, hooks),
  });
  const makeReply = (mime, text) => ({
    ok: true,
    status: 200,
    headers: { get: (name) => name === 'content-type' ? mime : null },
    text: async () => text,
  });
  const stt = () => bg.exportsObj.handleTranscribeAudio({ reqId: 'media-fixture', audioUrl }, {}, 17);

  let reads = 0;
  download = makeDownload('text/html', [Buffer.from('<html>Service unavailable</html>')], { onRead: () => reads++ });
  let res = await stt();
  assert.strictEqual(res.code, 'INVALID_AUDIO');
  assert.strictEqual(reads, 0, '非音频 MIME 在读取正文之前拒绝');
  assert.strictEqual(calls.length, 1, '非音频响应不传给转写服务');

  calls.length = 0;
  download = makeDownload('audio/mpeg', [Buffer.from('<!doctype html>Not an audio file')]);
  res = await stt();
  assert.strictEqual(res.code, 'INVALID_AUDIO', '音频 MIME 仍须符合实际容器签名');
  assert.strictEqual(calls.length, 1);

  calls.length = 0;
  download = { ok: false, status: 0, type: 'opaqueredirect' };
  res = await stt();
  assert.strictEqual(res.code, 'AUDIO_REDIRECT');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].opts.redirect, 'manual', '跟随重定向前停在原地址');

  calls.length = 0;
  reads = 0;
  let canceled = 0;
  const sizeLimit = 25 * 1024 * 1024;
  download = makeDownload('application/octet-stream', [
    Buffer.from('ID3'),
    new Uint8Array(sizeLimit - 3),
    new Uint8Array([0]),
    Buffer.from('must not be consumed'),
  ], { onRead: () => reads++, onCancel: () => canceled++ });
  res = await stt();
  assert.strictEqual(res.code, 'AUDIO_TOO_LARGE', '无 Content-Length 时流式执行大小限制');
  assert.strictEqual(reads, 3);
  assert.strictEqual(canceled, 1);
  assert.strictEqual(calls.length, 1);

  const fixtures = [
    ['application/json', '{"error":"processing"}', 'INVALID_STT_RESPONSE'],
    ['application/json', '{"result":"unrecognized structure"}', 'INVALID_STT_RESPONSE'],
    ['application/json', '{"text":"   "}', 'EMPTY_TRANSCRIPT'],
    ['text/html', '<html>Service unavailable</html>', 'INVALID_STT_RESPONSE'],
    ['text/plain', '<!doctype html>Service unavailable', 'INVALID_STT_RESPONSE'],
    ['text/plain', 'The guide says to wait here.', null],
  ];
  for (const [mime, body, expectedCode] of fixtures) {
    download = makeDownload('application/octet-stream', [Buffer.from('ID3 fixture bytes')]);
    uploadReply = makeReply(mime, body);
    res = await stt();
    if (expectedCode) assert.strictEqual(res.code, expectedCode);
    else assert.strictEqual(res.transcript, body, '已声明的有效纯文本转写可用');
  }
  uploadReply = makeReply('application/json', '{"text":""}');
  res = await bg.exportsObj.handleAiSttTest({}, {});
  assert.strictEqual(res.ok, true, '明确的空 transcript 只在静音探针中正常');
  assert.strictEqual(res.text, '');
  uploadReply = makeReply('application/json', '{}');
  res = await bg.exportsObj.handleAiSttTest({}, {});
  assert.strictEqual(res.code, 'INVALID_STT_RESPONSE', '静音探针同样须识别协议结构');
  res = await bg.exportsObj.handleTranscribeAudio({ audioBase64: 'AQID' }, {}, 17);
  assert.strictEqual(res.code, 'INVALID_AUDIO', '直接音频字节也要校验签名');

  const ongoing = new Map();
  const pendingBg = loadBackgroundSandbox({
    grantedOrigins: [mainBase + '/*', sttBase + '/*'],
    fetch: (url, opts) => new Promise((resolve, reject) => {
      ongoing.set(url, { signal: opts.signal, resolve });
      opts.signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      }, { once: true });
    }),
  });
  const saved = await pendingBg.exportsObj.saveAiConfig(config, false);
  const chatPromise = pendingBg.exportsObj.handleAiChat({
    configStamp: String(saved.revision), reqId: 'chat-fixture', taskType: 'free_chat',
    payload: { question: 'How are you?' },
  }, { tab: { id: 17 } });
  const sttPromise = pendingBg.exportsObj.handleTranscribeAudio({
    configStamp: String(saved.revision), reqId: 'stt-fixture',
    audioBase64: Buffer.from('ID3 fixture bytes').toString('base64'),
  }, {}, 17);
  for (let i = 0; ongoing.size < 2 && i < 200; i++) await new Promise((resolve) => setImmediate(resolve));
  try {
    const mainRequest = ongoing.get(mainBase + '/v1/chat/completions');
    const sttRequest = ongoing.get(sttBase + '/v1/audio/transcriptions');
    assert.ok(mainRequest && sttRequest, '在同一标签页模拟两个在途请求');
    await pendingBg.exportsObj.saveAiConfig({ personaMode: 'off' }, false);
    assert.strictEqual(sttRequest.signal.aborted, false, '人设变更不应中止独立转写');
    const disabled = await pendingBg.exportsObj.saveAiConfig({ sttEnabled: false }, false);
    assert.strictEqual(disabled.sttEnabled, false);
    assert.strictEqual(sttRequest.signal.aborted, true, '关闭转写时停止在途网络请求');
    assert.strictEqual(mainRequest.signal.aborted, false, '仅改变 STT 不应影响主对话');
    assert.strictEqual((await sttPromise).code, 'CONFIG_CHANGED');
    mainRequest.resolve(new MockResponse({ choices: [{ message: { content: 'ok' } }] }));
    assert.strictEqual((await chatPromise).ok, true);
  } finally {
    for (const item of ongoing.values()) item.resolve(new MockResponse({ choices: [{ message: { content: 'ok' } }] }));
    await Promise.allSettled([chatPromise, sttPromise]);
  }
});

function makeVoiceSampleWav(seconds) {
  const sampleRate = 16000;
  const dataSize = seconds * sampleRate * 2;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataSize, 40);
  return wav;
}

test('92.voice_clone_practice: 融合进 AI 配置页折叠区、授权创建、审核状态、试听下载与删除', async () => {
  const html = readSource('ai-settings.html');
  assert.match(html, /id="voice-clone-details"/, '声音克隆应直接融进 AI 配置页折叠区');
  assert.ok(!/id="btn-voice-clone"/.test(html), '不应再保留跳转独立页面的旧按钮');
  assert.strictEqual(fs.existsSync(path.join(ROOT_DIR, 'voice-clone.html')), false, '独立的 voice-clone.html 应已移除');
  assert.match(html, /<script src="voice-clone\.js"><\/script>/);
  const manifest = JSON.parse(readSource('manifest.json'));
  assert.ok(!manifest.web_accessible_resources.some((entry) => entry.resources.some((name) => name.startsWith('voice-clone.'))));
  const { WHITELIST_FILES } = require(path.join(ROOT_DIR, 'scripts', 'pack.js'));
  assert.ok(!WHITELIST_FILES.includes('voice-clone.html') && WHITELIST_FILES.includes('voice-clone.js'));
  const { doc, h, createStorage } = createMockDom();
  doc.body.appendChild(h('details', { id: 'voice-clone-details' }));
  for (const [, tag, id] of html.matchAll(/<(\w+)[^<>]*\sid="(clone-[\w-]+)"/g)) doc.body.appendChild(h(tag, { id }));
  const node = (name) => doc.getElementById('clone-' + name);
  const click = async (name) => { node(name).click(); await delay(0); };
  const storage = createStorage();
  const requests = [];
  const origins = [];
  const sounds = [];
  const revokedUrls = [];
  let allowPermission = false;
  let allowDelete = false;
  let completeSpeech = true;
  const model = 'qwen-audio-3.1-tts-flash';
  const id = model + '-readaloud-001';
  const sample = makeVoiceSampleWav(1);
  const sampleBase64 = sample.toString('base64');
  node('file').files = [];
  node('result').hidden = true;
  node('audio').pause = () => {};
  node('audio').load = () => {};

  vm.runInNewContext(readSource('voice-clone.js'), {
    document: doc,
    window: { confirm: () => allowDelete },
    localStorage: storage,
    chrome: { permissions: { request: async (payload) => { origins.push(...payload.origins); return allowPermission; } } },
    FileReader: class {
      readAsDataURL() { this.result = 'data:application/octet-stream;base64,' + sampleBase64; this.onload(); }
    },
    fetch: async (url, options) => {
      const payload = JSON.parse(options.body);
      requests.push({ url, options, payload });
      switch (payload.input.action) {
        case 'create_voice': return new MockResponse({ output: { voice_id: id } });
        case 'query_voice': return new MockResponse({ output: { status: 'DEPLOYING' } });
        case 'list_voice': return new MockResponse({ output: { voice_list: [{ voice_id: id, target_model: model, status: 'OK' }] } });
        case 'delete_voice': return new MockResponse({ output: {} });
        default: {
          const events = [
            'event:result\r\ndata:{"output":{"audio":{"data":"AQI="}}}',
            'event:result\r\ndata:{"output":{"audio":{"data":"AwQ="}}}'
          ];
          if (completeSpeech) events.push('event:result\r\ndata:{"output":{"finish_reason":"stop"}}');
          return Object.assign(new MockResponse(events.join('\r\n\r\n')), {
            headers: new Map([['content-type', 'text/event-stream; charset=utf-8']])
          });
        }
      }
    },
    URL: {
      createObjectURL: (blob) => 'blob:voice-clone-' + sounds.push(blob),
      revokeObjectURL: (url) => revokedUrls.push(url)
    },
    atob, Blob, AbortController, setTimeout, clearTimeout
  }, { filename: 'voice-clone.js' });

  node('region').value = 'cn-beijing';
  node('workspace').value = 'llm-practice';
  node('key').value = 'sk-fixture';
  const dropEvent = (files) => ({
    type: 'drop',
    dataTransfer: { types: ['Files'], files },
    preventDefault() { this.defaultPrevented = true; }
  });
  const badDrop = dropEvent([{ name: 'notes.txt', size: 10 }]);
  node('drop').dispatchEvent(badDrop);
  assert.ok(badDrop.defaultPrevented, '拖入文件时阻止浏览器直接打开');
  assert.strictEqual(node('file').files.length, 0, '非录音格式不得放入文件框');
  assert.match(node('create-status').textContent, /WAV、MP3 或 M4A/);
  node('drop').dispatchEvent(dropEvent([{ name: 'recording.WAV', size: sample.length }]));
  assert.strictEqual(node('file').files[0].name, 'recording.WAV', '拖入录音等同于点击选择');
  assert.strictEqual(node('create-status').textContent, '', '有效拖入后清除旧提示');
  assert.ok(node('create').disabled);
  await click('create');
  assert.strictEqual(origins.length, 0);
  node('authorized').checked = true;
  node('authorized').dispatchEvent({ type: 'change' });
  await click('create');
  assert.strictEqual(requests.length, 0, '拒绝域名授权时不上传样本');
  assert.match(node('create-status').textContent, /授权/);

  allowPermission = true;
  await click('create');
  const origin = 'https://llm-practice.cn-beijing.maas.aliyuncs.com';
  assert.ok(origins.every((value) => value === origin + '/*'));
  assert.strictEqual(requests[0].url, origin + '/api/v1/services/audio/tts/customization');
  assert.strictEqual(requests[0].options.headers.Authorization, 'Bearer sk-fixture');
  assert.strictEqual(requests[0].options.redirect, 'error');
  assert.deepStrictEqual(requests[0].payload, {
    model: 'voice-enrollment',
    input: { action: 'create_voice', target_model: model, prefix: 'readaloud', audio: 'data:audio/wav;base64,' + sampleBase64 }
  });
  assert.strictEqual(storage.getItem('voiceCloneWorkspace'), '{"regionId":"cn-beijing","workspaceId":"llm-practice"}');
  assert.ok(!node('authorized').checked && node('create').disabled);
  assert.match(node('create-status').textContent, /审核状态/);
  assert.strictEqual(node('voice').value, id);
  node('text').value = 'Practice a little every day.';
  node('text').dispatchEvent({ type: 'input' });
  assert.ok(node('synthesize').disabled, '审核中的音色不能合成');

  await click('refresh');
  assert.ok(!node('synthesize').disabled);
  await click('synthesize');
  const speech = requests.at(-1);
  assert.strictEqual(speech.url, origin + '/api/v1/services/audio/tts/SpeechSynthesizer');
  assert.strictEqual(speech.options.headers['X-DashScope-SSE'], 'enable');
  assert.deepStrictEqual(speech.payload, {
    model, input: { text: 'Practice a little every day.', voice: id, format: 'mp3', enable_aigc_tag: true }
  });
  assert.strictEqual(sounds[0].type, 'audio/mpeg');
  assert.deepStrictEqual([...new Uint8Array(await sounds[0].arrayBuffer())], [1, 2, 3, 4]);
  assert.strictEqual(node('audio').src, node('download').href);
  assert.ok(!node('result').hidden);

  completeSpeech = false;
  await click('synthesize');
  assert.ok(node('result').hidden && sounds.length === 1);
  assert.deepStrictEqual(revokedUrls, ['blob:voice-clone-1']);
  assert.match(node('status').textContent, /未返回完整音频/);

  await click('delete');
  assert.strictEqual(node('confirm-modal').open, true, '点击删除应打开原生确认弹窗');
  node('confirm-modal').returnValue = 'cancel';
  node('confirm-modal').open = false;
  node('confirm-modal').dispatchEvent({ type: 'close' });
  await delay(0);
  assert.strictEqual(requests.at(-1).payload.input.voice, id, '取消确认时不删除云端音色');
  await click('delete');
  assert.strictEqual(node('confirm-modal').open, true);
  node('confirm-modal').returnValue = 'confirm';
  node('confirm-modal').open = false;
  node('confirm-modal').dispatchEvent({ type: 'close' });
  await delay(10);
  assert.deepStrictEqual(requests.at(-1).payload.input, { action: 'delete_voice', voice_id: id });
  assert.strictEqual(node('voice').value, '');
});

test('93.voice_clone_synthapi_integration: 后台持久化托管、统一TTS路由、免录音多音色切换与防漂移锁定', async () => {
  const model = 'qwen-audio-3.1-tts-flash';
  const voice1 = model + '-readaloud-alpha';
  const voice2 = model + '-readaloud-beta';
  const voiceDeploying = model + '-readaloud-pending';
  const origin = 'https://llm-sync.cn-beijing.maas.aliyuncs.com';
  const fetchCalls = [];

  const bg = loadBackgroundSandbox({
    grantedOrigins: [origin + '/*'],
    fetch: async (url, options) => {
      const body = JSON.parse(options.body);
      fetchCalls.push({ url, options, body });
      if (url.endsWith('/SpeechSynthesizer')) {
        const events = [
          'event:result\r\ndata:{"output":{"audio":{"data":"AQID"}}}',
          'event:result\r\ndata:{"output":{"audio":{"data":"BAUG"}}}',
          'event:result\r\ndata:{"output":{"finish_reason":"stop"}}'
        ];
        return Object.assign(new MockResponse(events.join('\r\n\r\n')), {
          headers: new Map([['content-type', 'text/event-stream; charset=utf-8']])
        });
      }
      if (body.input.action === 'list_voice') {
        return new MockResponse({
          output: {
            voice_list: [
              { voice_id: voice1, target_model: model, status: 'OK' },
              { voice_id: voice2, target_model: model, status: 'OK' },
              { voice_id: voiceDeploying, target_model: model, status: 'DEPLOYING' }
            ]
          }
        });
      }
      return new MockResponse({ output: {} });
    }
  });

  const dispatchBg = (msg, sender) => new Promise((resolve) => bg.listeners.onMessage(msg, sender, resolve));
  const extSender = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/voice-clone.html', origin: 'chrome-extension://ext-test-id' };
  const webSender = { id: 'ext-test-id', tab: { id: 42, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html#/course' }, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html#/course', frameId: 0 };

  // 1) 网页端禁止写入克隆配置或调用代理
  const deniedSet = await dispatchBg({ type: 'SET_VOICE_CLONE_CONFIG', config: { regionId: 'cn-beijing', workspaceId: 'llm-sync', apiKey: 'sk-hack' } }, webSender);
  assert.strictEqual(deniedSet.ok, false);
  const deniedApi = await dispatchBg({ type: 'VOICE_CLONE_API', action: 'list_voice' }, webSender);
  assert.strictEqual(deniedApi.ok, false);

  // 2) 扩展页保存并同步多个音色并显式设为免录音音色；公开视图绝不暴露明文 API Key
  const saved = await dispatchBg({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: {
      regionId: 'cn-beijing',
      workspaceId: 'llm-sync',
      apiKey: 'sk-secret-clone-9999',
      activeVoiceId: voice1,
      voices: [
        { id: voice1, status: 'OK', name: '我的英音<b>' },
        { id: voice2, status: 'OK' },
        { id: voiceDeploying, status: 'DEPLOYING' }
      ]
    }
  }, extSender);
  assert.strictEqual(saved.ok, true);
  assert.strictEqual(saved.configured, true);
  assert.strictEqual(saved.hostGranted, true);
  assert.strictEqual(saved.readyVoices.length, 2);
  assert.strictEqual(saved.activeVoiceId, voice1);
  assert.strictEqual('apiKey' in saved, false, '公开配置不得包含明文 apiKey');
  assert.ok(saved.keyMask && !saved.keyMask.includes('secret-clone'));

  const pubForWeb = await dispatchBg({ type: 'GET_VOICE_CLONE_CONFIG' }, webSender);
  assert.strictEqual(pubForWeb.ok, true);
  assert.strictEqual('apiKey' in pubForWeb, false, '发给网页的配置不得包含明文 apiKey');
  assert.deepStrictEqual(Array.from(pubForWeb.readyVoices, (v) => v.id), [voice1, voice2]);
  assert.strictEqual(pubForWeb.activeVoiceId, voice1);

  // 3) 后台 TTS 路由：仅对已显式启用的克隆音色放行百炼 SpeechSynthesizer，返回合并后的 MP3 Base64
  const ttsRes = await dispatchBg({
    type: 'TTS',
    reqId: 'req-clone-1',
    text: 'Hello cloned world.',
    voice: voice1,
    rate: '+0%',
    pitch: '+0Hz'
  }, webSender);
  assert.strictEqual(ttsRes.ok, true);
  assert.strictEqual(ttsRes.provider, 'bailian_clone');
  assert.deepStrictEqual([...Buffer.from(ttsRes.b64, 'base64')], [1, 2, 3, 4, 5, 6]);
  assert.strictEqual(fetchCalls.at(-1).url, origin + '/api/v1/services/audio/tts/SpeechSynthesizer');
  assert.strictEqual(fetchCalls.at(-1).options.headers.Authorization, 'Bearer sk-secret-clone-9999');

  // 4) voice-clone.js 带 chrome.runtime 同步与免重输密钥复用
  const html = readSource('ai-settings.html');
  const { doc, h, createStorage } = createMockDom();
  for (const [, tag, id] of html.matchAll(/<(\w+)[^<>]*\sid="(clone-[\w-]+)"/g)) doc.body.appendChild(h(tag, { id }));
  const node = (name) => doc.getElementById('clone-' + name);
  node('file').files = [];
  node('result').hidden = true;
  node('audio').pause = () => {};
  node('audio').load = () => {};
  node('remember').checked = true;
  const pageSounds = [];

  vm.runInNewContext(readSource('voice-clone.js'), {
    document: doc,
    window: { confirm: () => true },
    localStorage: createStorage(),
    chrome: {
      permissions: { request: async () => true },
      runtime: {
        sendMessage: (payload, cb) => dispatchBg(payload, extSender).then((r) => { if (cb) cb(r); return r; })
      }
    },
    FileReader: class { readAsDataURL() { this.result = 'data:audio/wav;base64,UklGRg=='; this.onload(); } },
    fetch: async () => { throw new Error('留空复用后台密钥时不应由前端直连 fetch'); },
    URL: { createObjectURL: (blob) => 'blob:reuse-' + pageSounds.push(blob), revokeObjectURL: () => {} },
    atob, Blob, AbortController, setTimeout, clearTimeout
  }, { filename: 'voice-clone.js' });
  await delay(20);
  assert.strictEqual(node('workspace').value, 'llm-sync', '打开克隆页应自动回填已同步业务空间');
  assert.strictEqual(node('voice').value, voice1, '应自动加载已同步的克隆音色列表');
  const cloneOptText = (vid) => {
    const found = Array.from(node('voice').children || []).find((opt) => opt && opt.value === vid);
    return found ? found.textContent : '';
  };
  assert.strictEqual(cloneOptText(voice1), '我的英音b（Qwen 3.1 Flash） · 可用', 'Qwen 3.1 Flash 取名后在设置页列表也必须附带模型名');
  assert.strictEqual(cloneOptText(voice2), 'beta（Qwen 3.1 Flash） · 可用', '未自定义名称的 Qwen 3.1 Flash 音色也应附带模型名');
  assert.strictEqual(cloneOptText(voiceDeploying), 'pending（Qwen 3.1 Flash） · 审核中');
  assert.strictEqual(node('key').value, '', '密码框留空即可复用后台已保存密钥');
  assert.strictEqual(node('toggle-key').disabled, true, '已保存密钥掩码态下按钮应禁用并标明已掩码');
  assert.strictEqual(node('toggle-key').textContent, '已掩码');
  node('key').type = 'password';
  node('key').value = 'sk-typing-preview';
  node('key').dispatchEvent({ type: 'input' });
  assert.strictEqual(node('toggle-key').disabled, false, '输入新密钥后显示按钮应可点击');
  assert.strictEqual(node('toggle-key').textContent, '显示');
  node('toggle-key').click();
  assert.strictEqual(node('key').type, 'text');
  assert.strictEqual(node('toggle-key').textContent, '隐藏');
  node('key').value = '';
  node('key').dispatchEvent({ type: 'input' });
  assert.strictEqual(node('key').type, 'password', '删空输入框后应自动复位密码态并恢复已掩码');
  assert.strictEqual(node('toggle-key').disabled, true);
  assert.strictEqual(node('toggle-key').textContent, '已掩码');
  // 重新拉回后台音色列表（上面测试 input 触发了 resetConnection）
  await delay(0);
  node('voice').appendChild(h('option', { value: voice1 }, [voice1]));
  node('voice').value = voice1;
  node('refresh').click();
  await delay(20);
  node('text').value = 'Reuse saved key test.';
  node('text').dispatchEvent({ type: 'input' });
  node('synthesize').click();
  await delay(30);
  assert.strictEqual(pageSounds.length, 1, '留空密钥应通过后台 VOICE_CLONE_API 合成成功');
  assert.strictEqual(node('result').hidden, false);

  // 5) 前端免录音侧栏融合：同时保留全部 47 个免费 Edge 音色与多个克隆音色，并锁定防漂移/低分重测
  const fe = loadContentSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_VOICE_CLONE_CONFIG' || msg.type === 'TTS' || msg.type === 'CLEAR_VOICE_CLONE_ACTIVE') {
        return dispatchBg(msg, webSender);
      }
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini' };
      return { ok: true };
    }
  });
  await fe.api.boot();
  await fe.api.refreshVoiceCloneState(true);

  const allOptions = [];
  const collectOpts = (el) => {
    if (!el) return;
    if (String(el.tagName || '').toUpperCase() === 'OPTION') allOptions.push(el.value);
    for (const c of (el.children || [])) collectOpts(c);
  };
  collectOpts(fe.api.uiVoice);
  assert.ok(allOptions.includes(voice1) && allOptions.includes(voice2), '侧栏音色下拉框应包含全部可用克隆音色');
  assert.ok(!allOptions.includes(voiceDeploying), '审核中的克隆音色不得出现在免录音可用列表');
  assert.strictEqual(allOptions.length, fe.api.VOICES.length + 2, '原有 47 个免费 Edge 音色应全部保留');
  assert.ok(allOptions.includes('en-GB-SoniaNeural') && allOptions.includes('en-US-AriaNeural'));
  const labelOf = (vid) => { let found = ''; const walk = (el) => { if (!el) return; if (String(el.tagName || '').toUpperCase() === 'OPTION' && el.value === vid) found = el.textContent; for (const c of (el.children || [])) walk(c); }; walk(fe.api.uiVoice); return found; };
  assert.strictEqual(labelOf(voice1), '克隆 · 我的英音b（Qwen 3.1 Flash）', '已启用音色在侧栏显示自定义名称、附带模型名且剔除尖括号');
  assert.strictEqual(labelOf(voice2), '克隆 · beta（Qwen 3.1 Flash）（需在克隆页启用）', '未启用的克隆音色附带模型名并标明需在克隆页启用');

  // 已启用的克隆音色：自然漂移锁定、低分重测锁定且 bypassCache=true、语速音调禁用
  fe.localStore.setItem('unipusHelperDrift', '1');
  assert.strictEqual(fe.api.voiceGet(), voice1);
  assert.strictEqual(fe.api.uiRate.disabled, true);
  assert.strictEqual(fe.api.uiPitch.disabled, true);
  assert.strictEqual(fe.api.uiVoiceCloneHint.style.display, 'block');

  const runProf = fe.api.getRunVoiceProfile(true);
  assert.strictEqual(runProf.voice, voice1, '开启自然漂移时克隆音色绝不漂移成 Edge 音色');
  assert.strictEqual(runProf.drifted, false);
  const retryProf = fe.api.pickRetryVoiceProfile(runProf);
  assert.strictEqual(retryProf.voice, voice1, '低分重测时克隆音色绝不偷换成 Edge 音色');
  assert.strictEqual(retryProf.bypassCache, true);

  fe.api.syncAiBaseInfo({ pageKind: 'speaking_open' });
  assert.ok(fe.api.uiAiBaseInfo.textContent.includes('百炼克隆'), '自由口语选克隆音色时应显示百炼克隆引擎');

  // 侧栏可随时切回免费 Edge 音色（自动停用后台付费克隆态），语速/音调与 Edge TTS 展示立刻恢复
  fe.api.uiVoice.value = 'en-GB-SoniaNeural';
  fe.api.uiVoice.dispatchEvent({ type: 'change' });
  await delay(10);
  assert.strictEqual(fe.api.voiceGet(), 'en-GB-SoniaNeural');
  assert.strictEqual(fe.api.uiRate.disabled, false);
  assert.strictEqual(fe.api.uiPitch.disabled, false);
  assert.strictEqual(fe.api.uiVoiceCloneHint.style.display, 'none');
  fe.api.syncAiBaseInfo({ pageKind: 'speaking_open' });
  assert.ok(fe.api.uiAiBaseInfo.textContent.includes('Edge TTS'));

  // 6) 多模型与待实测门禁：CosyVoice 未试听前不得进入免录音列表也不得直接 TTS，克隆页试听成功后解锁并按官方 input 格式请求
  const cosyVoice = 'cosyvoice-v3-flash-readaloud-cosy1';
  const savedCosy = await dispatchBg({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: {
      regionId: 'cn-beijing',
      workspaceId: 'llm-sync',
      voices: [
        { id: voice1, status: 'OK', name: '我的英音' },
        { id: cosyVoice, status: 'OK', name: '测试Cosy', verified: false }
      ]
    }
  }, extSender);
  assert.strictEqual(savedCosy.ok, true);
  assert.ok(!savedCosy.readyVoices.some((v) => v.id === cosyVoice), '未试听的待实测模型不得进入 readyVoices');
  const blockedCosyActivate = await dispatchBg({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: { activeVoiceId: cosyVoice }
  }, extSender);
  assert.strictEqual(blockedCosyActivate.ok, false, '未试听模型禁止设为免录音音色');

  // 克隆页加载该未实测 CosyVoice 音色并试听成功 -> 校验官方 input 请求格式并自动解锁，随后点击设为免录音音色
  const doc2 = createMockDom();
  for (const [, tag, id] of html.matchAll(/<(\w+)[^<>]*\sid="(clone-[\w-]+)"/g)) doc2.doc.body.appendChild(doc2.h(tag, { id }));
  const node2 = (name) => doc2.doc.getElementById('clone-' + name);
  node2('file').files = [];
  node2('result').hidden = true;
  node2('audio').pause = () => {};
  node2('audio').load = () => {};
  node2('remember').checked = true;
  const cosySounds = [];
  vm.runInNewContext(readSource('voice-clone.js'), {
    document: doc2.doc,
    window: { confirm: () => true },
    localStorage: doc2.createStorage(),
    chrome: {
      permissions: { request: async () => true },
      runtime: {
        sendMessage: (payload, cb) => dispatchBg(payload, extSender).then((r) => { if (cb) cb(r); return r; })
      }
    },
    FileReader: class { readAsDataURL() { this.result = 'data:audio/wav;base64,UklGRg=='; this.onload(); } },
    fetch: async () => { throw new Error('留空复用后台密钥时不应由前端直连 fetch'); },
    URL: { createObjectURL: (blob) => 'blob:cosy-' + cosySounds.push(blob), revokeObjectURL: () => {} },
    atob, Blob, AbortController, setTimeout, clearTimeout
  }, { filename: 'voice-clone.js' });
  await delay(20);
  node2('voice').value = cosyVoice;
  node2('voice').dispatchEvent({ type: 'change' });
  node2('text').value = 'Verify cosy voice.';
  node2('text').dispatchEvent({ type: 'input' });
  node2('synthesize').click();
  await delay(30);
  assert.strictEqual(cosySounds.length, 1, '待实测 CosyVoice 音色应在克隆页试听成功');
  assert.deepStrictEqual(fetchCalls.at(-1).body, {
    model: 'cosyvoice-v3-flash',
    input: { text: 'Verify cosy voice.', voice: cosyVoice, format: 'mp3' }
  }, 'CosyVoice HTTP 请求体必须与百炼官方文档一致将 voice/format 放入 input');
  node2('use-synth').click();
  await delay(30);
  await fe.api.refreshVoiceCloneState(true);
  assert.strictEqual(labelOf(cosyVoice), '克隆 · 测试Cosy（CosyVoice Flash）', '试听并启用后应同步进入侧栏并标注模型');
  const okCosyTts = await dispatchBg({
    type: 'TTS',
    reqId: 'req-cosy-verified',
    text: 'Ready after preview.',
    voice: cosyVoice
  }, webSender);
  assert.strictEqual(okCosyTts.ok, true);
  assert.strictEqual(okCosyTts.provider, 'bailian_clone');

  // 7) 清除后台密钥后，使用克隆音色必须明确报错、绝不静默回退 Edge TTS
  await dispatchBg({ type: 'SET_VOICE_CLONE_CONFIG', config: { clearKey: true } }, extSender);
  const noKeyRes = await dispatchBg({
    type: 'TTS',
    reqId: 'req-clone-nokey',
    text: 'Should fail cleanly.',
    voice: voice1
  }, webSender);
  assert.strictEqual(noKeyRes.ok, false);
  assert.match(noKeyRes.err, /未保存百炼声音克隆密钥/);
});

test('94.voice_clone_security_and_races: 课程页防付费触发、清密防回写、冷读竞态、旧页改名锁与新加坡地域计费', async () => {
  const model = 'qwen-audio-3.1-tts-flash';
  const voice1 = model + '-readaloud-sec1';
  const voice2 = model + '-readaloud-sec2';
  const originOld = 'https://ws-old.cn-beijing.maas.aliyuncs.com';
  const originNew = 'https://ws-new.cn-beijing.maas.aliyuncs.com';
  const extSender = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/voice-clone.html', origin: 'chrome-extension://ext-test-id' };
  const webSender = { id: 'ext-test-id', tab: { id: 88, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html#/course' }, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html#/course', frameId: 0 };

  // --- 场景 1：[P1] 课程页无法间接触发付费合成（改 localStorage 或伪造 TTS 均拦截） ---
  let paidFetchCount = 0;
  const bg1 = loadBackgroundSandbox({
    grantedOrigins: [originOld + '/*', originNew + '/*'],
    fetch: async () => {
      paidFetchCount++;
      return Object.assign(new MockResponse('event:result\r\ndata:{"output":{"audio":{"data":"AQID"}}}\r\n\r\nevent:result\r\ndata:{"output":{"finish_reason":"stop"}}'), {
        headers: new Map([['content-type', 'text/event-stream; charset=utf-8']])
      });
    }
  });
  const dispatch1 = (msg, sender) => new Promise((resolve) => bg1.listeners.onMessage(msg, sender, resolve));
  await dispatch1({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: {
      regionId: 'cn-beijing',
      workspaceId: 'ws-old',
      apiKey: 'sk-old-secret-1111',
      voices: [{ id: voice1, status: 'OK', name: '旧音色' }]
    }
  }, extSender);
  // 此时尚未显式启用 activeVoiceId：课程页篡改 localStorage 与直接伪造 TTS 都绝不能触发百炼请求
  const fe1 = loadContentSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_VOICE_CLONE_CONFIG' || msg.type === 'TTS' || msg.type === 'CLEAR_VOICE_CLONE_ACTIVE') {
        return dispatch1(msg, webSender);
      }
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini' };
      return { ok: true };
    }
  });
  fe1.localStore.setItem('unipusHelperVoice', voice1);
  await fe1.api.boot();
  await fe1.api.refreshVoiceCloneState(true);
  assert.strictEqual(fe1.api.voiceGet(), 'en-GB-SoniaNeural', '课程页 localStorage 写入克隆音色 ID 必须被忽略');
  const blockedPaidTts = await dispatch1({ type: 'TTS', reqId: 'req-unauth-1', text: 'Should not charge.', voice: voice1 }, webSender);
  assert.strictEqual(blockedPaidTts.ok, false);
  assert.match(blockedPaidTts.err, /未在「声音克隆」页启用/);
  assert.strictEqual(paidFetchCount, 0, '未在扩展页显式启用时绝不能发起任何百炼付费请求');
  // 课程页点选未启用的克隆音色下拉项，会被拦截并还原回免费 Edge 音色
  fe1.api.uiVoice.value = voice1;
  fe1.api.uiVoice.dispatchEvent({ type: 'change' });
  assert.strictEqual(fe1.api.uiVoice.value, 'en-GB-SoniaNeural', '课程页不得单方面激活未启用的克隆音色');

  // --- 场景 2：[P1] 清除密钥后清空输入框与勾选，再点刷新音色绝不重新保存旧密钥 ---
  const html = readSource('ai-settings.html');
  const buildClonePage = (dispatchFn, opts = {}) => {
    const dom = createMockDom();
    const detailsEl = dom.h('details', { id: 'voice-clone-details' });
    dom.doc.body.appendChild(detailsEl);
    for (const [, tag, id] of html.matchAll(/<(\w+)[^<>]*\sid="(clone-[\w-]+)"/g)) {
      dom.doc.body.appendChild(dom.h(tag, { id }));
    }
    const modelSel = dom.doc.getElementById('clone-model');
    for (const [, val, text] of html.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)) {
      if (val === 'cn-beijing' || val === 'ap-southeast-1') continue;
      modelSel.appendChild(dom.h('option', { value: val }, [text]));
    }
    modelSel.value = 'qwen-audio-3.1-tts-flash';
    const node = (name) => dom.doc.getElementById('clone-' + name);
    node('region').value = 'cn-beijing';
    node('file').files = [];
    node('result').hidden = true;
    node('rename-row').hidden = true;
    node('audio').pause = () => {};
    node('audio').load = () => {};
    node('remember').checked = true;
    const msgListeners = [];
    vm.runInNewContext(readSource('voice-clone.js'), {
      document: dom.doc,
      window: { confirm: () => true, prompt: () => opts.promptValue ?? '新名字' },
      location: { search: opts.search || '', hash: '' },
      URLSearchParams,
      localStorage: dom.createStorage(),
      chrome: {
        permissions: { request: async () => true },
        runtime: {
          sendMessage: (payload, cb) => dispatchFn(payload, extSender).then((r) => { if (cb) cb(r); return r; }),
          onMessage: { addListener: (fn) => msgListeners.push(fn) }
        }
      },
      FileReader: class { readAsDataURL() { this.result = 'data:audio/wav;base64,UklGRg=='; this.onload(); } },
      fetch: opts.fetch || (async () => new MockResponse({ output: { voice_list: [{ voice_id: voice1, target_model: model, status: 'OK' }] } })),
      URL: { createObjectURL: () => 'blob:test', revokeObjectURL: () => {} },
      atob, Blob, AbortController, setTimeout, clearTimeout
    }, { filename: 'voice-clone.js' });
    return { dom, node, detailsEl, msgListeners };
  };

  const pageClear = buildClonePage(dispatch1);
  await delay(20);
  pageClear.node('key').value = 'sk-old-secret-1111';
  pageClear.node('remember').checked = true;
  pageClear.node('clear-saved').click();
  await delay(0);
  assert.strictEqual(pageClear.node('confirm-modal').open, true, '清除已保存密钥应弹出原生确认框');
  pageClear.node('confirm-modal').returnValue = 'confirm';
  pageClear.node('confirm-modal').open = false;
  pageClear.node('confirm-modal').dispatchEvent({ type: 'close' });
  await delay(20);
  assert.strictEqual(pageClear.node('key').value, '', '清除已保存密钥后必须清空密码框');
  assert.strictEqual(pageClear.node('remember').checked, false, '清除已保存密钥后必须取消自动保存勾选');
  pageClear.node('refresh').click();
  await delay(20);
  const afterClearRefresh = await dispatch1({ type: 'GET_VOICE_CLONE_CONFIG' }, extSender);
  assert.strictEqual(afterClearRefresh.hasKey, false, '清除密钥后点击刷新音色绝不得把旧密钥写回后台');

  // --- 场景 3：[P2] 后台冷启动读取竞态：磁盘已清空后，迟到的冷读绝不把旧密钥写回内存 ---
  let holdFirstRead = true;
  let releaseStaleRead = null;
  const racyConfigStorage = createMemoryConfigStorage({
    records: {
      'voice-clone-config': {
        regionId: 'cn-beijing',
        workspaceId: 'ws-old',
        apiKey: 'sk-cold-stale-8888',
        voices: [{ id: voice1, status: 'OK' }],
        activeVoiceId: voice1,
        updatedAt: 100
      }
    },
    async onGet(keys) {
      if ([].concat(keys).includes('voice-clone-config') && holdFirstRead) {
        holdFirstRead = false;
        await new Promise((r) => { releaseStaleRead = r; });
      }
    }
  });
  const bgRace = loadBackgroundSandbox({ configStorage: racyConfigStorage, grantedOrigins: [originOld + '/*'] });
  const dispatchRace = (msg, sender) => new Promise((resolve) => bgRace.listeners.onMessage(msg, sender, resolve));
  const coldReadPromise = dispatchRace({ type: 'GET_VOICE_CLONE_CONFIG' }, extSender);
  await delay(10);
  assert.ok(typeof releaseStaleRead === 'function', '冷读应挂起在本地存储读取');
  const clearDuringCold = await dispatchRace({ type: 'SET_VOICE_CLONE_CONFIG', config: { clearKey: true } }, extSender);
  assert.strictEqual(clearDuringCold.hasKey, false);
  releaseStaleRead();
  await coldReadPromise;
  const afterRace = await dispatchRace({ type: 'GET_VOICE_CLONE_CONFIG' }, extSender);
  assert.strictEqual(afterRace.hasKey, false, '迟到的冷读绝不可把已清空的旧密钥写回内存');
  assert.strictEqual(afterRace.activeVoiceId, '');

  // --- 场景 4：[P2] 旧标签页改名绝不切回旧空间或清空新空间密钥 ---
  const bgTabs = loadBackgroundSandbox({ grantedOrigins: [originOld + '/*', originNew + '/*'] });
  const dispatchTabs = (msg, sender) => new Promise((resolve) => bgTabs.listeners.onMessage(msg, sender, resolve));
  await dispatchTabs({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: { regionId: 'cn-beijing', workspaceId: 'ws-old', apiKey: 'sk-ws-old', voices: [{ id: voice1, status: 'OK' }] }
  }, extSender);
  const oldTab = buildClonePage(dispatchTabs, { promptValue: '旧页新名字' });
  await delay(20);
  assert.strictEqual(oldTab.node('workspace').value, 'ws-old');
  // 模拟另一标签页切换到 ws-new 并保存新密钥（此时不通知旧标签页，验证后台硬拦截）
  await dispatchTabs({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: { regionId: 'cn-beijing', workspaceId: 'ws-new', apiKey: 'sk-ws-new-9999', voices: [{ id: voice2, status: 'OK' }] }
  }, extSender);
  oldTab.node('rename').click();
  assert.strictEqual(oldTab.node('rename-row').hidden, false, '点击重命名应展开行内编辑条');
  oldTab.node('rename-input').value = '旧页新名字';
  oldTab.node('rename-save').click();
  await delay(20);
  const afterOldRename = await dispatchTabs({ type: 'GET_VOICE_CLONE_CONFIG' }, extSender);
  assert.strictEqual(afterOldRename.workspaceId, 'ws-new', '旧标签页改名绝不可切回旧业务空间');
  assert.strictEqual(afterOldRename.hasKey, true, '旧标签页改名绝不可清空新业务空间密钥');
  assert.match(oldTab.node('status').textContent, /已切换到其他业务空间/);

  // --- 场景 5 & 6：[P2] 新加坡地域绝不误显北京免费额度与北京价格 + section=voice-clone 自动展开 ---
  const regionPage = buildClonePage(dispatchTabs, { search: '?embedded=1&section=voice-clone' });
  await delay(20);
  assert.strictEqual(regionPage.detailsEl.open, true, '带 section=voice-clone 参数打开设置页应自动展开声音克隆折叠区');
  const badgesText = () => regionPage.node('model-badges').children.map((c) => c.textContent).join(' | ');
  assert.match(badgesText(), /北京含新人免费额度/, '北京地域应显示 Qwen 3.1 Flash 免费额度');
  regionPage.node('region').value = 'ap-southeast-1';
  regionPage.node('region').dispatchEvent({ type: 'change' });
  assert.match(badgesText(), /新加坡无免费额度/, '切到新加坡地域必须显示新加坡无免费额度');
  assert.ok(!badgesText().includes('含新人免费额度'), '新加坡地域绝不可误显示含新人免费额度');
  regionPage.node('model').value = 'qwen-audio-3.1-tts-plus';
  regionPage.node('model').dispatchEvent({ type: 'change' });
  assert.match(badgesText(), /新加坡无免费额度/, '新加坡地域 Qwen 3.1 Plus 也不可误显示免费额度');
  assert.match(badgesText(), /2\.19/, '新加坡地域 Qwen 3.1 Plus 应显示新加坡参考价');
});

test('95.voice_clone_audit_fixes: 声音克隆密钥撤销、临时连接、跨页列表同步与音频校验', async () => {
  const model = 'qwen-audio-3.1-tts-flash';
  const v1 = model + '-readaloud-a1';
  const v2 = model + '-readaloud-a2';
  const vCosy = 'cosyvoice-v3-flash-readaloud-c1';
  const originA = 'https://ws-alpha.cn-beijing.maas.aliyuncs.com';
  const originB = 'https://ws-beta.cn-beijing.maas.aliyuncs.com';
  const extSender = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/ai-settings.html', origin: 'chrome-extension://ext-test-id' };
  const webSender = { id: 'ext-test-id', tab: { id: 95, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html#/course' }, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html#/course', frameId: 0 };
  const html = readSource('ai-settings.html');

  const mountTab = (dispatchFn, opts = {}) => {
    const dom = createMockDom();
    const detailsEl = dom.h('details', { id: 'voice-clone-details' });
    dom.doc.body.appendChild(detailsEl);
    for (const [, tag, id] of html.matchAll(/<(\w+)[^<>]*\sid="(clone-[\w-]+)"/g)) {
      dom.doc.body.appendChild(dom.h(tag, { id }));
    }
    const modelSel = dom.doc.getElementById('clone-model');
    for (const [, val, text] of html.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)) {
      if (val === 'cn-beijing' || val === 'ap-southeast-1') continue;
      modelSel.appendChild(dom.h('option', { value: val }, [text]));
    }
    modelSel.value = model;
    const node = (name) => dom.doc.getElementById('clone-' + name);
    node('region').value = 'cn-beijing';
    node('file').files = [];
    node('result').hidden = true;
    node('rename-row').hidden = true;
    node('audio').pause = () => {};
    node('audio').load = () => {};
    node('remember').checked = opts.remember !== undefined ? opts.remember : true;
    const storage = opts.storage || dom.createStorage();
    const msgListeners = [];
    const env = {
      document: dom.doc,
      window: { confirm: () => true, prompt: () => '' },
      location: { search: opts.search || '', hash: '' },
      URLSearchParams,
      localStorage: storage,
      chrome: {
        permissions: { request: opts.requestPermissions || (async () => true) },
        runtime: {
          sendMessage: (payload, cb) => dispatchFn(payload, extSender).then((r) => { if (cb) cb(r); return r; }),
          onMessage: { addListener: (fn) => msgListeners.push(fn) }
        }
      },
      FileReader: opts.FileReader || class {
        readAsDataURL(sample) {
          if (sample && sample._dataUrl) this.result = sample._dataUrl;
          else this.result = 'data:audio/wav;base64,UklGRg==';
          this.onload();
        }
      },
      fetch: opts.fetch || (async () => new MockResponse({ output: { voice_list: [{ voice_id: v1, target_model: model, status: 'OK' }] } })),
      URL: { createObjectURL: () => 'blob:audit-test', revokeObjectURL: () => {} },
      atob, Blob, DataView, Uint8Array, AbortController, setTimeout, clearTimeout
    };
    if (opts.AudioContext) env.AudioContext = opts.AudioContext;
    vm.runInNewContext(readSource('voice-clone.js'), env, { filename: 'voice-clone.js' });
    return {
      dom, node, storage,
      broadcast: (msg) => msgListeners.forEach((fn) => fn(msg)),
      confirmModal: (val = 'confirm') => {
        node('confirm-modal').returnValue = val;
        node('confirm-modal').open = false;
        node('confirm-modal').dispatchEvent({ type: 'close' });
      }
    };
  };

  // --- 1A. [P1] 多标签页竞态：B 页在途刷新/保存带旧密钥时 A 页清除密钥，B 页返回后旧密钥绝不写回 ---
  const bg1 = loadBackgroundSandbox({ grantedOrigins: [originA + '/*', originB + '/*'] });
  const dispatch1 = (msg, sender) => new Promise((resolve) => bg1.listeners.onMessage(msg, sender, resolve));
  await dispatch1({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: { regionId: 'cn-beijing', workspaceId: 'ws-alpha', apiKey: 'sk-alpha-old-1111', voices: [{ id: v1, status: 'OK', name: '音色1' }] }
  }, extSender);
  let releaseTabBFetch = null;
  const tabA = mountTab(dispatch1);
  const tabB = mountTab(dispatch1, {
    fetch: async () => {
      await new Promise((r) => { releaseTabBFetch = r; });
      return new MockResponse({ output: { voice_list: [{ voice_id: v1, target_model: model, status: 'OK' }] } });
    }
  });
  await delay(20);
  tabB.node('key').value = 'sk-alpha-old-1111';
  tabB.node('remember').checked = true;
  tabB.node('sync').click();
  await delay(15);
  assert.ok(typeof releaseTabBFetch === 'function', 'B 页应挂起在 fetch');
  // A 页确认清除密钥，同时广播给 B 页
  tabA.node('clear-saved').click();
  await delay(5);
  tabA.confirmModal('confirm');
  await delay(20);
  tabB.broadcast({ type: 'VOICE_CLONE_CONFIG_CHANGED' });
  await delay(15);
  const midCleared = await dispatch1({ type: 'GET_VOICE_CLONE_CONFIG' }, extSender);
  assert.strictEqual(midCleared.hasKey, false, 'A 页清除后后台必须已无密钥');
  // 释放 B 页在途刷新/保存
  releaseTabBFetch();
  await delay(25);
  const afterTabBReturn = await dispatch1({ type: 'GET_VOICE_CLONE_CONFIG' }, extSender);
  assert.strictEqual(afterTabBReturn.hasKey, false, 'B 页在途刷新/保存返回后绝不可将旧密钥写回后台');
  assert.strictEqual(tabB.node('key').value, '', 'B 页收到清密广播后应同步清空输入框');
  assert.strictEqual(tabB.node('remember').checked, false, 'B 页收到清密广播后应取消保存勾选');

  // --- 1B. [P1] A 页已打开清除确认框后，B 页切到新空间保存，A 页再点确认绝不清空 B 空间新密钥 ---
  await dispatch1({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: { regionId: 'cn-beijing', workspaceId: 'ws-alpha', apiKey: 'sk-alpha-2222', voices: [{ id: v1, status: 'OK' }] }
  }, extSender);
  const tabClearA = mountTab(dispatch1);
  await delay(20);
  tabClearA.node('clear-saved').click();
  await delay(5);
  assert.strictEqual(tabClearA.node('confirm-modal').open, true, 'A 页应弹出清除确认框');
  // 期间 B 页切换到 ws-beta 并保存新密钥（刻意不广播给 A 页，验证后台乐观锁+空间校验硬拦截）
  await dispatch1({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: { regionId: 'cn-beijing', workspaceId: 'ws-beta', apiKey: 'sk-beta-new-9999', voices: [{ id: v2, status: 'OK' }] }
  }, extSender);
  tabClearA.confirmModal('confirm');
  await delay(25);
  const afterStaleClear = await dispatch1({ type: 'GET_VOICE_CLONE_CONFIG' }, extSender);
  assert.strictEqual(afterStaleClear.workspaceId, 'ws-beta', 'A 页旧确认框绝不可影响新空间');
  assert.strictEqual(afterStaleClear.hasKey, true, 'A 页旧确认框绝不可清空新空间 ws-beta 的密钥');

  // --- 2. [P1] 取消勾选“保存密钥”时，点击“保存连接并刷新音色”或“启用”绝不落盘密钥 ---
  const bg2 = loadBackgroundSandbox({ grantedOrigins: [originA + '/*'] });
  const dispatch2 = (msg, sender) => new Promise((resolve) => bg2.listeners.onMessage(msg, sender, resolve));
  const tabNoSave = mountTab(dispatch2);
  await delay(20);
  tabNoSave.node('workspace').value = 'ws-alpha';
  tabNoSave.node('workspace').dispatchEvent({ type: 'input' });
  tabNoSave.node('key').value = 'sk-temp-never-save';
  tabNoSave.node('key').dispatchEvent({ type: 'input' });
  tabNoSave.node('remember').checked = false;
  tabNoSave.node('remember').dispatchEvent({ type: 'change' });
  assert.strictEqual(tabNoSave.node('sync').disabled, true, '未勾选保存时「保存连接并刷新音色」应禁用');
  // 即使脚本强制触发点击也绝不落盘密钥
  tabNoSave.node('sync').dispatchEvent({ type: 'click' });
  await delay(20);
  const cfgNoSave = await dispatch2({ type: 'GET_VOICE_CLONE_CONFIG' }, extSender);
  assert.strictEqual(cfgNoSave.hasKey, false, '取消勾选保存后密钥绝不可落盘');
  assert.match(tabNoSave.node('sync-status').textContent, /未勾选/);

  // --- 3. [P1] 启用克隆音色后，课程页侧栏试听控件必须校验 event.isTrusted === true ---
  let paidTtsCalls = 0;
  const bg3 = loadBackgroundSandbox({
    grantedOrigins: [originA + '/*'],
    fetch: async () => {
      paidTtsCalls++;
      return Object.assign(new MockResponse('event:result\r\ndata:{"output":{"audio":{"data":"AQID"}}}\r\n\r\nevent:result\r\ndata:{"output":{"finish_reason":"stop"}}'), {
        headers: new Map([['content-type', 'text/event-stream; charset=utf-8']])
      });
    }
  });
  const dispatch3 = (msg, sender) => new Promise((resolve) => bg3.listeners.onMessage(msg, sender, resolve));
  await dispatch3({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: { regionId: 'cn-beijing', workspaceId: 'ws-alpha', apiKey: 'sk-active-3333', activeVoiceId: v1, voices: [{ id: v1, status: 'OK', name: '私人音色1' }] }
  }, extSender);
  const fe3 = loadContentSandbox({
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_VOICE_CLONE_CONFIG' || msg.type === 'TTS' || msg.type === 'CLEAR_VOICE_CLONE_ACTIVE') {
        return dispatch3(msg, webSender);
      }
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini' };
      return { ok: true };
    }
  });
  try {
    await fe3.api.boot();
    await fe3.api.refreshVoiceCloneState(true);
    assert.strictEqual(fe3.api.voiceGet(), v1);
    const previewBtn = fe3.api.uiRate.parentNode.querySelector('.uh-preview-btn');
    assert.ok(previewBtn, '侧栏应存在试听按钮');
    // 伪造非用户手势点击（isTrusted: false）必须拦截，0 次付费合成
    previewBtn.dispatchEvent({ type: 'click', isTrusted: false });
    await delay(20);
    assert.strictEqual(paidTtsCalls, 0, '非本人点击（isTrusted=false）绝不可触发克隆音色付费试听');
    // 真实用户手势点击（isTrusted: true）正常放行
    previewBtn.dispatchEvent({ type: 'click', isTrusted: true });
    await delay(30);
    assert.strictEqual(paidTtsCalls, 1, '本人点击（isTrusted=true）应正常触发克隆音色试听');

    // --- 7A. 清除密钥后，课程页侧栏必须彻底清空私人音色名称与 ID ---
    await dispatch3({ type: 'SET_VOICE_CLONE_CONFIG', config: { clearKey: true } }, extSender);
    const pubAfterClear = await dispatch3({ type: 'GET_VOICE_CLONE_CONFIG' }, webSender);
    assert.strictEqual(pubAfterClear.configured, false);
    assert.strictEqual(pubAfterClear.voices.length, 0, '清密后发给课程页的配置不得包含私人音色列表');
    assert.strictEqual(pubAfterClear.readyVoices.length, 0);
    await fe3.api.refreshVoiceCloneState(true);
    const optsAfterClear = [];
    const walkOpts = (el) => {
      if (!el) return;
      if (String(el.tagName || '').toUpperCase() === 'OPTION') optsAfterClear.push({ value: el.value, text: el.textContent });
      for (const c of (el.children || [])) walkOpts(c);
    };
    walkOpts(fe3.api.uiVoice);
    assert.strictEqual(optsAfterClear.some((o) => o.value === v1 || o.text.includes('私人音色1')), false, '清密后课程页下拉框不得残留私人音色名称或 ID');
  } finally {
    fe3.cleanup();
  }

  // --- 4. 工作空间切换隔离：表单显示 B 空间时不载入 A 的私人音色；切空间/地域清空密钥、录音与授权勾选 ---
  const bg4 = loadBackgroundSandbox({ grantedOrigins: [originA + '/*', originB + '/*'] });
  const dispatch4 = (msg, sender) => new Promise((resolve) => bg4.listeners.onMessage(msg, sender, resolve));
  await dispatch4({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: { regionId: 'cn-beijing', workspaceId: 'ws-alpha', apiKey: 'sk-a-4444', voices: [{ id: v1, status: 'OK', name: 'A的私人音色' }] }
  }, extSender);
  const preStorage = createMockDom().createStorage();
  preStorage.setItem('voiceCloneWorkspace', JSON.stringify({ regionId: 'cn-beijing', workspaceId: 'ws-beta' }));
  const tabIso = mountTab(dispatch4, { storage: preStorage });
  await delay(20);
  assert.strictEqual(tabIso.node('workspace').value, 'ws-beta');
  assert.strictEqual(tabIso.node('voice').value, '', '表单显示 ws-beta 时绝不可把 ws-alpha 的音色载入下拉框');
  const voiceTextsIso = tabIso.node('voice').children.map((o) => o.textContent).join('|');
  assert.ok(!voiceTextsIso.includes('A的私人音色') && !voiceTextsIso.includes(v1), 'ws-beta 下拉框不得泄露 ws-alpha 私人音色名称或 ID');
  // 填好密钥、录音、授权后切换地域/空间 -> 三者必须全部清空
  tabIso.node('key').value = 'sk-beta-old-secret';
  tabIso.node('file').files = [{ name: 'sample.wav', size: 1024 }];
  tabIso.node('authorized').checked = true;
  tabIso.node('region').value = 'ap-southeast-1';
  tabIso.node('region').dispatchEvent({ type: 'change' });
  assert.strictEqual(tabIso.node('key').value, '', '切换地域后必须清空旧 API Key 输入框');
  assert.strictEqual(tabIso.node('file').files.length, 0, '切换地域后必须清空已选录音');
  assert.strictEqual(tabIso.node('authorized').checked, false, '切换地域后必须取消录音授权勾选');

  // --- 5. 多标签页增量变更：A 页删 v1 后 B 页仅给 v2 改名，v1 不得复活 ---
  const bg5 = loadBackgroundSandbox({
    grantedOrigins: [originA + '/*'],
    fetch: async () => new MockResponse({ output: {} })
  });
  const dispatch5 = (msg, sender) => new Promise((resolve) => bg5.listeners.onMessage(msg, sender, resolve));
  await dispatch5({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: {
      regionId: 'cn-beijing',
      workspaceId: 'ws-alpha',
      apiKey: 'sk-a-5555',
      voices: [{ id: v1, status: 'OK', name: '旧一' }, { id: v2, status: 'OK', name: '旧二' }]
    }
  }, extSender);
  const tabDelA = mountTab(dispatch5);
  const tabRenB = mountTab(dispatch5);
  await delay(20);
  // A 页删除 v1
  tabDelA.node('voice').value = v1;
  tabDelA.node('delete').click();
  await delay(5);
  tabDelA.confirmModal('confirm');
  await delay(25);
  const afterDelA = await dispatch5({ type: 'GET_VOICE_CLONE_CONFIG' }, extSender);
  assert.deepStrictEqual(Array.from(afterDelA.voices, (x) => x.id), [v2], 'A 页删除后后台应只剩 v2');
  // B 页尚未刷新列表，直接给 v2 改名
  tabRenB.node('voice').value = v2;
  tabRenB.node('rename').click();
  tabRenB.node('rename-input').value = '全新名称2';
  tabRenB.node('rename-save').click();
  await delay(25);
  const afterRenB = await dispatch5({ type: 'GET_VOICE_CLONE_CONFIG' }, extSender);
  assert.deepStrictEqual(Array.from(afterRenB.voices, (x) => x.id), [v2], 'B 页给 v2 改名绝不可把已删除的 v1 写活');
  assert.strictEqual(afterRenB.voices[0].name, '全新名称2', 'v2 改名应成功生效');

  // --- 6. 冷启动缓存读失败：绝不当作空配置覆盖磁盘，只清密钥应返回 CONFIG_READ_FAILED 并保全原数据 ---
  const backing6 = createMemoryCaches();
  const c6 = await backing6.open('unipus-helper-state-v1');
  await c6.put('https://unipus-helper.local/voice-clone-config', new MockResponse(JSON.stringify({
    regionId: 'cn-beijing',
    workspaceId: 'ws-alpha',
    apiKey: 'sk-keep-6666',
    voices: [{ id: v1, status: 'OK', name: '保一' }, { id: v2, status: 'OK', name: '保二' }],
    activeVoiceId: v1,
    revision: 3,
    updatedAt: 1000
  })));
  let failReadsLeft = 2; // 连续两次失败覆盖重试，触发 CONFIG_READ_FAILED
  const flakyCaches6 = {
    open: async (name) => {
      const real = await backing6.open(name);
      return {
        put: (k, v) => real.put(k, v),
        delete: (k) => real.delete(k),
        match: async (k) => {
          if (k === 'https://unipus-helper.local/voice-clone-config' && failReadsLeft > 0) {
            failReadsLeft--;
            throw new Error('Transient Cache I/O error');
          }
          return real.match(k);
        }
      };
    }
  };
  const bg6 = loadBackgroundSandbox({ caches: flakyCaches6, grantedOrigins: [originA + '/*'] });
  const dispatch6 = (msg, sender) => new Promise((resolve) => bg6.listeners.onMessage(msg, sender, resolve));
  const failClear = await dispatch6({ type: 'SET_VOICE_CLONE_CONFIG', config: { clearKey: true } }, extSender);
  assert.strictEqual(failClear.ok, false, '读盘失败时清密必须返回失败');
  assert.strictEqual(failClear.code, 'CONFIG_READ_FAILED');
  // 缓存恢复后再读 -> 原空间与两个音色完好无损
  const intactAfterFail = await dispatch6({ type: 'GET_VOICE_CLONE_CONFIG' }, extSender);
  assert.strictEqual(intactAfterFail.workspaceId, 'ws-alpha', '读盘失败绝不可清空原业务空间');
  assert.strictEqual(intactAfterFail.hasKey, true, '读盘失败绝不可覆盖原密钥');
  assert.strictEqual(intactAfterFail.voices.length, 2, '读盘失败绝不可清空原音色条目');

  // --- 7B. 超过 50 个音色刷新时界面明确提示本地缓存上限截断 ---
  const voices51 = Array.from({ length: 51 }, (_, i) => ({
    voice_id: model + '-readaloud-n' + String(i + 1).padStart(2, '0'),
    target_model: model,
    status: 'OK'
  }));
  const tab51 = mountTab(dispatch2, {
    fetch: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      const pIdx = body.input.page_index || 0;
      const pSize = body.input.page_size || 10;
      return new MockResponse({ output: { voice_list: voices51.slice(pIdx * pSize, (pIdx + 1) * pSize) } });
    }
  });
  await delay(15);
  tab51.node('workspace').value = 'ws-alpha';
  tab51.node('key').value = 'sk-51-voices';
  tab51.node('refresh').click();
  await delay(35);
  assert.match(tab51.node('status').textContent, /51.*50/, '刷新 51 个音色时界面必须提示 50 个本地缓存截断上限');

  // --- 8. 地域与计费：北京 v3.5 显示 1 万字免费额度；新加坡禁用 v3.5/v2 并拦截上传 ---
  let sgUploadCalls = 0;
  const tabRegion = mountTab(dispatch2, {
    fetch: async () => { sgUploadCalls++; return new MockResponse({ output: { voice_id: 'cosyvoice-v2-readaloud-x' } }); }
  });
  await delay(15);
  const badgeStr = () => tabRegion.node('model-badges').children.map((c) => c.textContent).join(' | ');
  tabRegion.node('model').value = 'cosyvoice-v3.5-plus';
  tabRegion.node('model').dispatchEvent({ type: 'change' });
  assert.match(badgeStr(), /北京含 1 万字免费额度/, '北京 CosyVoice v3.5 Plus 应显示 1 万字免费额度');
  tabRegion.node('model').value = 'cosyvoice-v3.5-flash';
  tabRegion.node('model').dispatchEvent({ type: 'change' });
  assert.match(badgeStr(), /北京含 1 万字免费额度/, '北京 CosyVoice v3.5 Flash 应显示 1 万字免费额度');
  // 切换新加坡 -> v3.5 Plus/Flash 与 v2 均禁用，并自动切离不支持模型
  tabRegion.node('region').value = 'ap-southeast-1';
  tabRegion.node('region').dispatchEvent({ type: 'change' });
  const optMap = new Map(tabRegion.node('model').querySelectorAll('option').map((o) => [o.value, o]));
  assert.strictEqual(optMap.get('cosyvoice-v3.5-plus').disabled, true);
  assert.strictEqual(optMap.get('cosyvoice-v3.5-flash').disabled, true);
  assert.strictEqual(optMap.get('cosyvoice-v2').disabled, true);
  assert.strictEqual(optMap.get('cosyvoice-v3-flash').disabled, false);
  assert.strictEqual(tabRegion.node('model').value, 'qwen-audio-3.1-tts-flash', '切到新加坡时不支持的模型应自动切回默认模型');
  // 即使强行写入 cosyvoice-v2 点击上传，前后端均拦截
  tabRegion.node('workspace').value = 'ws-sg';
  tabRegion.node('key').value = 'sk-sg-test';
  tabRegion.node('model').value = 'cosyvoice-v2';
  tabRegion.node('file').files = [{ name: 'ok.wav', size: 1024 }];
  tabRegion.node('authorized').checked = true;
  tabRegion.node('create').dispatchEvent({ type: 'click' });
  await delay(20);
  assert.strictEqual(sgUploadCalls, 0, '新加坡地域绝不可发送不支持模型的创建请求');
  assert.match(tabRegion.node('create-status').textContent, /暂不支持当前地域/);
  const bgSgBlocked = await dispatch2({
    type: 'VOICE_CLONE_API',
    regionId: 'ap-southeast-1',
    workspaceId: 'ws-sg',
    apiKey: 'sk-sg-test',
    action: 'create_voice',
    targetModel: 'cosyvoice-v2',
    audio: 'data:audio/wav;base64,UklGRg=='
  }, extSender);
  assert.strictEqual(bgSgBlocked.ok, false, '后台代理也必须拦截新加坡地域不支持的 cosyvoice-v2');

  // --- 9. 上传 61 秒 WAV、无法解码的录音和不可播放的试听字节 ---
  const wav61 = makeVoiceSampleWav(61);
  const wav61DataUrl = 'data:audio/wav;base64,' + wav61.toString('base64');

  let upload61Calls = 0;
  const bg9 = loadBackgroundSandbox({
    grantedOrigins: [originA + '/*'],
    fetch: async (url) => {
      if (url.endsWith('/SpeechSynthesizer')) {
        return Object.assign(new MockResponse('event:result\r\ndata:{"output":{"audio":{"data":"YmFk"}}}\r\n\r\nevent:result\r\ndata:{"output":{"finish_reason":"stop"}}'), {
          headers: new Map([['content-type', 'text/event-stream; charset=utf-8']])
        });
      }
      upload61Calls++;
      return new MockResponse({ output: { voice_id: v1 } });
    }
  });
  const dispatch9 = (msg, sender) => new Promise((resolve) => bg9.listeners.onMessage(msg, sender, resolve));
  await dispatch9({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: { regionId: 'cn-beijing', workspaceId: 'ws-alpha', apiKey: 'sk-a-9999', voices: [{ id: vCosy, status: 'OK', name: '待测音色', verified: false }] }
  }, extSender);
  const tab9 = mountTab(dispatch9, {
    AudioContext: class {
      async decodeAudioData() { throw new Error('EncodingError: Unable to decode audio data'); }
      async close() {}
    }
  });
  await delay(20);
  tab9.node('file').files = [{ name: 'long61s.wav', size: wav61.length, _dataUrl: wav61DataUrl }];
  tab9.node('authorized').checked = true;
  tab9.node('authorized').dispatchEvent({ type: 'change' });
  tab9.node('create').click();
  await delay(25);
  assert.strictEqual(upload61Calls, 0, '超过 60 秒的 WAV 必须在上传前拦截');
  assert.match(tab9.node('create-status').textContent, /60 秒上限/);
  const invalidRecording = Buffer.alloc(48, 1);
  tab9.node('file').files = [{
    name: 'broken.m4a',
    size: invalidRecording.length,
    _dataUrl: 'data:audio/mp4;base64,' + invalidRecording.toString('base64')
  }];
  tab9.node('file').dispatchEvent({ type: 'change' });
  tab9.node('authorized').checked = true;
  tab9.node('authorized').dispatchEvent({ type: 'change' });
  tab9.node('create').click();
  await delay(20);
  assert.strictEqual(upload61Calls, 0, '浏览器无法读取录音时长时不得上传');
  assert.match(tab9.node('create-status').textContent, /无法读取参考录音的时长/);

  // 试听返回无法解码的字节：不得标记为已实测，不得解锁启用按钮
  tab9.node('voice').value = vCosy;
  tab9.node('voice').dispatchEvent({ type: 'change' });
  tab9.node('text').value = 'Test broken bytes.';
  tab9.node('text').dispatchEvent({ type: 'input' });
  tab9.node('synthesize').click();
  await delay(30);
  assert.match(tab9.node('status').textContent, /无法解码播放|未标记为已实测/);
  assert.strictEqual(tab9.node('use-synth').disabled, true, '不可播放试听绝不可解锁启用按钮');
  assert.strictEqual(tab9.storage.getItem('voiceCloneVerified'), null, '不可播放试听绝不可写入 voiceCloneVerified');
  const bg9After = await dispatch9({ type: 'GET_VOICE_CLONE_CONFIG' }, extSender);
  assert.strictEqual(bg9After.readyVoices.some((x) => x.id === vCosy), false, '不可播放试听绝不可将音色同步为后台 readyVoices');

  // 使用后台实际发出的通知，覆盖设置页之间的异步交错。
  let releasePreview;
  let providerVoices = [];
  const sharedConfigStorage = createMemoryConfigStorage();
  const bgRecheck = loadBackgroundSandbox({
    configStorage: sharedConfigStorage,
    grantedOrigins: [originA + '/*'],
    fetch: async (_url, opts) => {
      const input = JSON.parse(opts.body).input;
      if (input.action === 'list_voice') {
        const start = input.page_index * input.page_size;
        return new MockResponse({ output: { voice_list: providerVoices.slice(start, start + input.page_size) } });
      }
      if (input.action === 'delete_voice') {
        providerVoices = providerVoices.filter(item => item.voice_id !== input.voice_id);
        return new MockResponse({ output: {} });
      }
      await new Promise(resolve => { releasePreview = resolve; });
      const data = 'data: {"output":{"audio":{"data":"AQIDBAUGBwg="},"finish_reason":"stop"}}\n\n';
      return Object.assign(new MockResponse(data), { headers: new Map([['content-type', 'text/event-stream']]) });
    }
  });
  const dispatchRecheck = (msg, sender = extSender) => new Promise(resolve => bgRecheck.listeners.onMessage(msg, sender, resolve));
  const readRecheck = () => dispatchRecheck({ type: 'GET_VOICE_CLONE_CONFIG' });
  const seedRecheck = (voices) => dispatchRecheck({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: { regionId: 'cn-beijing', workspaceId: 'ws-alpha', apiKey: 'sk-local-fixture', voices }
  });
  const connectedTabs = [];
  let notificationsEnabled = true;
  bgRecheck.chromeMock.runtime.sendMessage = (msg, callback) => {
    if (notificationsEnabled) {
      for (const tab of connectedTabs) tab.broadcast(msg);
    }
    if (callback) callback();
  };
  const connectTab = (opts, dispatch = dispatchRecheck) => {
    const tab = mountTab(dispatch, opts);
    connectedTabs.push(tab);
    return tab;
  };
  const voiceOptions = (tab) => tab.node('voice').querySelectorAll('option').filter(option => option.value);

  // 后台配置未读完时锁定保存，收到清密后忽略迟到的旧配置响应。
  await seedRecheck([{ id: v1, status: 'OK' }]);
  const clearingTab = connectTab();
  let releaseInitialRead;
  let coldWrites = 0;
  let firstRead = true;
  const coldTab = connectTab({}, async (msg, sender) => {
    if (msg.type === 'SET_VOICE_CLONE_CONFIG') coldWrites++;
    const response = await dispatchRecheck(msg, sender);
    if (msg.type === 'GET_VOICE_CLONE_CONFIG' && firstRead) {
      firstRead = false;
      await new Promise(resolve => { releaseInitialRead = resolve; });
    }
    return response;
  });
  await delay(0);
  assert.strictEqual(typeof releaseInitialRead, 'function');
  coldTab.node('workspace').value = 'ws-alpha';
  coldTab.node('workspace').dispatchEvent({ type: 'input' });
  coldTab.node('key').value = 'sk-local-fixture';
  coldTab.node('key').dispatchEvent({ type: 'input' });
  assert.strictEqual(coldTab.node('sync').disabled, true);
  coldTab.node('sync').dispatchEvent({ type: 'click' });
  clearingTab.node('clear-saved').click();
  clearingTab.confirmModal();
  await delay(0);
  assert.strictEqual(coldTab.node('key').value, '', '初始化中的设置页也要丢弃已清除密钥的输入');
  releaseInitialRead();
  await delay(0);
  assert.strictEqual(coldWrites, 0);
  assert.strictEqual(coldTab.node('clear-saved').disabled, true, '迟到的旧响应不得恢复保存状态');
  assert.strictEqual((await readRecheck()).hasKey, false);

  // 即使页面暂未收到清除通知，等待权限期间发起的旧保存也要被后台版本校验拒绝。
  await seedRecheck([{ id: v1, status: 'OK' }]);
  let grantPermission;
  const permissionTab = connectTab({ requestPermissions: () => new Promise(resolve => { grantPermission = resolve; }) });
  await delay(0);
  permissionTab.node('key').value = 'sk-local-fixture';
  permissionTab.node('key').dispatchEvent({ type: 'input' });
  permissionTab.node('sync').click();
  assert.strictEqual(typeof grantPermission, 'function');
  notificationsEnabled = false;
  const beforeClear = await readRecheck();
  await dispatchRecheck({ type: 'SET_VOICE_CLONE_CONFIG', config: { clearKey: true, expectedRevision: beforeClear.revision } });
  notificationsEnabled = true;
  grantPermission(true);
  await delay(0);
  assert.strictEqual((await readRecheck()).hasKey, false, '授权返回后不得采用清除后的版本提交旧密钥');

  // 同空间的临时密钥与已保存密钥有各自的查询结果。
  const original = await seedRecheck([{ id: v1, status: 'OK', name: '已保存音色' }]);
  const temporaryTab = connectTab({
    remember: false,
    fetch: async () => new MockResponse({ output: { voice_list: [{ voice_id: v2, target_model: model, status: 'OK' }] } })
  });
  await delay(0);
  temporaryTab.node('key').value = 'sk-temporary-fixture';
  temporaryTab.node('key').dispatchEvent({ type: 'input' });
  temporaryTab.node('refresh').click();
  await delay(0);
  const stored = await readRecheck();
  assert.strictEqual(stored.revision, original.revision, '临时查询不得写后台');
  assert.deepStrictEqual(Array.from(stored.voices, voice => voice.id), [v1]);
  temporaryTab.broadcast({ type: 'VOICE_CLONE_CONFIG_CHANGED' });
  await delay(0);
  assert.deepStrictEqual(voiceOptions(temporaryTab).map(option => option.value), [v2], '后台广播不得替换临时列表');

  // 已保存配置使用完整的云端列表，试听在途期间收到另一页的删除通知。
  await seedRecheck([{ id: vCosy, status: 'OK', verified: false }, { id: v1, status: 'OK' }]);
  providerVoices = [
    { voice_id: vCosy, target_model: 'cosyvoice-v3-flash', status: 'OK' },
    { voice_id: v1, target_model: model, status: 'OK' }
  ];
  const previewTab = connectTab({
    AudioContext: class {
      async decodeAudioData() { return { duration: 1 }; }
      async close() {}
    }
  });
  const deleteTab = connectTab();
  await delay(0);
  previewTab.node('refresh').click();
  await delay(0);
  previewTab.node('voice').value = vCosy;
  previewTab.node('voice').dispatchEvent({ type: 'change' });
  previewTab.node('text').value = 'Local preview fixture.';
  previewTab.node('text').dispatchEvent({ type: 'input' });
  previewTab.node('synthesize').click();
  await delay(0);
  assert.strictEqual(typeof releasePreview, 'function');
  deleteTab.node('voice').value = vCosy;
  deleteTab.node('delete').click();
  deleteTab.confirmModal();
  await delay(0);
  assert.deepStrictEqual(voiceOptions(previewTab).map(option => option.value), [v1]);
  releasePreview();
  await delay(0);
  const afterDeletion = await readRecheck();
  assert.deepStrictEqual(Array.from(afterDeletion.voices, voice => voice.id), [v1]);
  assert.strictEqual(previewTab.storage.getItem('voiceCloneVerified'), null, '删除后迟到的试听结果不得确认已实测');
  const verification = await dispatchRecheck({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: { regionId: 'cn-beijing', workspaceId: 'ws-alpha', requireSameTarget: true, expectedRevision: afterDeletion.revision, verifyVoiceId: vCosy }
  });
  assert.strictEqual(verification.code, 'VOICE_NOT_AVAILABLE', '即使版本一致也不能因试听新增已缺失的音色');

  // 即使删除广播延迟未送达试听页，后台冲突/缺失也必须阻断本机写入 voiceCloneVerified。
  await seedRecheck([{ id: vCosy, status: 'OK', verified: false }, { id: v1, status: 'OK' }]);
  await delay(5);
  providerVoices = [
    { voice_id: vCosy, target_model: 'cosyvoice-v3-flash', status: 'OK' },
    { voice_id: v1, target_model: model, status: 'OK' }
  ];
  previewTab.node('refresh').click();
  await delay(0);
  previewTab.node('voice').value = vCosy;
  previewTab.node('voice').dispatchEvent({ type: 'change' });
  releasePreview = null;
  previewTab.node('synthesize').click();
  await delay(0);
  assert.strictEqual(typeof releasePreview, 'function');
  notificationsEnabled = false;
  deleteTab.node('voice').value = vCosy;
  deleteTab.node('delete').click();
  deleteTab.confirmModal();
  await delay(0);
  notificationsEnabled = true;
  releasePreview();
  await delay(0);
  assert.strictEqual(previewTab.storage.getItem('voiceCloneVerified'), null, '无广播到达时删除后迟到的试听也不得写入本机已实测');
  assert.deepStrictEqual(Array.from((await readRecheck()).voices, voice => voice.id), [v1]);

  const remainingCosy = 'cosyvoice-v3-flash-readaloud-stillpresent';
  providerVoices.push({ voice_id: remainingCosy, target_model: 'cosyvoice-v3-flash', status: 'OK' });
  await seedRecheck([{ id: remainingCosy, status: 'OK', name: '保留的个人名称' }, { id: v1, status: 'OK' }]);
  await delay(5);
  previewTab.node('refresh').click();
  await delay(0);
  previewTab.node('voice').value = remainingCosy;
  previewTab.node('voice').dispatchEvent({ type: 'change' });
  releasePreview = null;
  previewTab.node('synthesize').click();
  await delay(0);
  assert.strictEqual(typeof releasePreview, 'function');
  releasePreview();
  await delay(0);
  const confirmedVoice = (await readRecheck()).voices.find(voice => voice.id === remainingCosy);
  assert.strictEqual(confirmedVoice.verified, true, '正常完成的试听仍可更新现有音色');
  assert.strictEqual(confirmedVoice.name, '保留的个人名称', '试听确认不得覆盖音色名称');
  assert.strictEqual(previewTab.node('result').hidden, false);

  // 51 条仍留在刷新页，缓存和重启后均说明 50 条上限。
  providerVoices = voices51;
  const fullTab = connectTab();
  await delay(0);
  fullTab.node('sync').click();
  await delay(0);
  assert.strictEqual(voiceOptions(fullTab).length, 51, '后台自己的广播也不得截断当前列表');
  assert.match(fullTab.node('sync-status').textContent, /51.*50/);
  const restarted = loadBackgroundSandbox({ configStorage: sharedConfigStorage, grantedOrigins: [originA + '/*'] });
  const reopenedTab = mountTab((msg, sender) => new Promise(resolve => restarted.listeners.onMessage(msg, sender, resolve)));
  await delay(0);
  assert.strictEqual(voiceOptions(reopenedTab).length, 50);
  assert.match(reopenedTab.node('sync-status').textContent, /51.*50.*刷新音色/);

  const outside = 'cosyvoice-v3-flash-readaloud-outside';
  providerVoices = [...voices51.slice(0, 50), { voice_id: outside, target_model: 'cosyvoice-v3-flash', status: 'OK' }];
  const previousActive = voices51[49].voice_id;
  await dispatchRecheck({ type: 'SET_VOICE_CLONE_CONFIG', config: { activeVoiceId: previousActive } });
  await delay(0);
  previewTab.node('refresh').click();
  await delay(0);
  assert.ok(voiceOptions(previewTab).some(option => option.value === outside));
  assert.ok(!(await readRecheck()).voices.some(v => v.id === outside));
  previewTab.node('voice').value = outside;
  previewTab.node('voice').dispatchEvent({ type: 'change' });
  releasePreview = null;
  previewTab.node('synthesize').click();
  await delay(0);
  assert.strictEqual(typeof releasePreview, 'function');
  releasePreview();
  await delay(0);
  const afterPreview = await readRecheck();
  assert.ok(afterPreview.readyVoices.some(v => v.id === outside));
  assert.strictEqual(afterPreview.activeVoiceId, previousActive);
  assert.strictEqual(afterPreview.totalVoiceCount, 51);
  assert.strictEqual(afterPreview.voices.length, 50);
  previewTab.node('use-synth').click();
  await delay(0);
  const afterActivate = await readRecheck();
  assert.strictEqual(afterActivate.activeVoiceId, outside);
  assert.strictEqual(afterActivate.totalVoiceCount, 51);
});

test('96.v360_27_issues_and_clone_noretry: 审计修复、全托管低分重试择优提交与非全托管克隆低分暂停', async () => {
  const cloneModel = 'qwen-audio-3.1-tts-flash';
  const vClone = cloneModel + '-readaloud-z96';
  const vOther = cloneModel + '-readaloud-other';
  const originAlpha = 'https://ws-alpha.cn-beijing.maas.aliyuncs.com';
  const extSender = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/ai-settings.html', origin: 'chrome-extension://ext-test-id' };
  const webSender = { id: 'ext-test-id', tab: { id: 96, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html#/course' }, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html#/course', frameId: 0 };

  const mountAudioMocks = (sb, decodeFn) => {
    sb.win.AudioContext = class {
      async decodeAudioData(ab) {
        if (typeof decodeFn === 'function') return decodeFn(ab);
        return { duration: 1.2, numberOfChannels: 1, sampleRate: 16000, getChannelData: () => new Float32Array(2400) };
      }
      async close() {}
    };
    sb.win.OfflineAudioContext = class {
      constructor(_c, l) { this._len = Math.max(1, l || 2400); }
      createBufferSource() { return { playbackRate: { value: 1 }, connect: () => {}, start: () => {} }; }
      get destination() { return {}; }
      async startRendering() { return { getChannelData: () => new Float32Array(this._len) }; }
    };
  };

  // --- A. 克隆音色免自动重做与低分暂停提交 + #2 + #3 + #4/#5/#13 + #6 + #9/#10 + #12 ---
  let cloneCfgState = {
    ok: true,
    configured: true,
    hasKey: true,
    hostGranted: true,
    regionId: 'cn-beijing',
    workspaceId: 'ws-alpha',
    keyMask: 'sk-a****9696',
    revision: 1,
    activeVoiceId: vClone,
    voices: [{ id: vClone, status: 'OK', name: '个人克隆96', targetModel: cloneModel, verified: true }]
  };
  let clearCloneShouldFail = false;
  let clearCloneCalls = 0;
  let ttsCalls = 0;
  let nextTtsPayload = 'RIFF_VALID_AUDIO_96';
  let aiCfgRevision = 1;
  let aiCfgResp = {
    ok: true,
    configured: true,
    hostGranted: true,
    model: 'gpt-4o-mini',
    originPattern: 'https://api.openai.com/*',
    exactOrigin: 'https://api.openai.com',
    serviceSig: 'svc:' + '9'.repeat(64),
    configStamp: 'v1',
    revision: 1
  };
  let pendingCloneGetResolve = null;
  let pendingAiGetResolve = null;
  let synthEvalSeq = [82];
  let synthEvalIdx = 0;
  let qiniuFailFromCall = Infinity;
  let qiniuUploadCalls = 0;
  let upSeq = 0;
  let userstate = { p_1: { c_1: {} } };
  let answerList = {};
  const spkAiRequests = [];
  const reactProps = {
    get userstate() { return userstate; },
    courseSummaryActions: { setUserAnswer: (idx, obj) => { answerList[idx] = plain(obj); } },
    userstateActions: { saveData: (n) => { if (n) userstate = plain(n); } }
  };

  const sbA = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:org+demo_96+2026_01/courseware/u9/u9g1/u9g2/u9g3/p_1',
    fetch: async (url, init) => {
      const u = String(url);
      if (u.includes('/course/api/v3/clio/sig')) return new MockResponse({ timestamp: '1700000960', sig: 'sig-96' }, { status: 200 });
      if (u.includes('/media/user_resource/cms/token')) {
        upSeq++;
        return new MockResponse({
          upToken: 'utok-96',
          fileKey: 'u9g3/q' + upSeq + '.wav',
          domain: 'https://cdn.example.com',
          zone: 'z0'
        }, { status: 200 });
      }
      if (u.includes('upload.qiniup.com')) {
        qiniuUploadCalls++;
        if (qiniuUploadCalls >= qiniuFailFromCall) {
          return new MockResponse({ error: 'mock qiniu fail' }, { status: 500 });
        }
        return new MockResponse({ ok: true }, { status: 200 });
      }
      return new MockResponse({}, { status: 404 });
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') {
        if (pendingAiGetResolve) {
          const hook = pendingAiGetResolve;
          pendingAiGetResolve = null;
          return await new Promise((resolve) => hook(resolve));
        }
        return Object.assign({}, aiCfgResp);
      }
      if (msg.type === 'GET_VOICE_CLONE_CONFIG') {
        if (pendingCloneGetResolve) {
          const hook = pendingCloneGetResolve;
          pendingCloneGetResolve = null;
          return await new Promise((resolve) => hook(resolve));
        }
        return Object.assign({}, cloneCfgState, { voices: cloneCfgState.voices.slice() });
      }
      if (msg.type === 'CLEAR_VOICE_CLONE_ACTIVE') {
        clearCloneCalls++;
        if (clearCloneShouldFail) return { ok: false, err: '写盘失败' };
        cloneCfgState = Object.assign({}, cloneCfgState, { activeVoiceId: '' });
        return { ok: true, activeVoiceId: '' };
      }
      if (msg.type === 'TTS') {
        ttsCalls++;
        return { ok: true, b64: Buffer.from(nextTtsPayload + '_' + ttsCalls).toString('base64') };
      }
      if (msg.type === 'AI_CHAT') {
        spkAiRequests.push(msg.payload || {});
        if (msg.payload && msg.payload.pronunciationRewriteHint) {
          return {
            ok: true,
            structured: { answer: 'Simple clear rewritten sentence.' }
          };
        }
        return {
          ok: true,
          structured: { ideas: ['idea 1'], answer: 'Practice spoken English clearly.' }
        };
      }
      if (msg.type === 'CDP_ATTACH' || msg.type === 'CDP_DETACH') return { ok: true };
      if (msg.type === 'CDP_SCREENSHOT') return { ok: true, dataUrl: 'data:image/jpeg;base64,QUJD' };
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sbA.ctx)) };
      return { ok: true };
    }
  });

  try {
    const { h, doc, win, localStore, api, runtimeCalls, emitRuntimeMessage } = sbA;
    const approveClone = () => api.cloneApprovalForClick({ isTrusted: true });
    const cloneStart = () => ({ cloneApproval: approveClone() });
    doc.cookie = 'csrftoken=csrf-96';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_96', open_id: '96969696969696969696969696969696' }));
    localStore.setItem('unipusHelperVoice', 'en-GB-SoniaNeural');
    localStore.setItem('unipusHelperRetryMin', '90');
    localStore.setItem('unipusHelperRetryMaxCount', '1');
    mountAudioMocks(sbA, (ab) => {
      const txt = new TextDecoder().decode(new Uint8Array(ab));
      if (txt.includes('CORRUPT_AUDIO')) throw new Error('EncodingError: corrupt audio');
      return { duration: 1.3, numberOfChannels: 1, sampleRate: 16000, getChannelData: () => new Float32Array(2400) };
    });
    sbA.ctx.WebSocket = class {
      constructor() {
        this.readyState = 1;
        setTimeout(() => { if (this.onopen) this.onopen(); }, 0);
      }
      send(data) {
        if (typeof data === 'string' && data.includes('"stop"')) {
          const sc = synthEvalSeq[Math.min(synthEvalIdx, synthEvalSeq.length - 1)];
          synthEvalIdx++;
          setTimeout(() => {
            if (this.onmessage) {
              this.onmessage({
                data: JSON.stringify({
                  code: 0,
                  finalResult: {
                    url: '',
                    result: { total: sc, accuracy: sc, fluency: sc, completeness: 100, details: [{ word: 'obfuscate', score: 45 }] }
                  }
                })
              });
            }
          }, 0);
        }
      }
      close() {}
    };

    const ol = h('ol', { class: 'sentencesToRead--wrapper-1rriJ' }, [
      h('li', { class: 'sentencesToRead--item-MA7ZO' }, [
        h('div', { class: 'sentencesToRead--html-view-class', text: '1. Steady progress matters every single day.' }),
        h('div', { class: 'sentencesToRead--record-pos-q4YSV' }, [
          h('svg', { class: 'sentencesToRead--record-circle-player-1ADLj' }),
          h('svg', { class: 'sentencesToRead--record-circle-player-right-1w7mq' })
        ])
      ])
    ]);
    ol['__reactInternalInstance$r'] = {
      _currentElement: { _owner: { _instance: { props: reactProps }, _currentElement: { _owner: null } } }
    };
    let subClicks = 0;
    let subBtn = null;
    let submittedAnswer = null;
    const mountSubBtn = (score = 82) => {
      const staleBanner = doc.querySelector('.banner-96');
      if (staleBanner) staleBanner.remove();
      if (subBtn && subBtn.parentNode) subBtn.parentNode.removeChild(subBtn);
      subBtn = h('button', { type: 'button', text: '提 交', rect: { left: 200, top: 420, width: 80, height: 32 } });
      subBtn.addEventListener('click', () => {
        subClicks++;
        submittedAnswer = plain(answerList[0]);
        subBtn.remove();
        const oldB = doc.querySelector('.banner-96');
        if (oldB) oldB.remove();
        doc.body.appendChild(h('div', { class: 'banner-96', text: '本次得分：' + score + '分' }));
      });
      doc.body.appendChild(subBtn);
    };
    doc.body.appendChild(ol);
    mountSubBtn();

    await api.boot();
    await api.refreshVoiceCloneState(true);
    api.setWorkMode('basic');
    api.setAutoNext(false);

    // 克隆音色豁免低分重做断言
    assert.strictEqual(api.voiceGet(), vClone);
    assert.strictEqual(api.effectiveSpeakingRetryMin(), 0, '克隆音色下 effectiveSpeakingRetryMin 必须为 0');
    assert.strictEqual(api.effectiveSpeakingRetryMin('en-GB-SoniaNeural'), 90, '切回 Edge 音色时必须恢复 retryMinGet=90');
    assert.match(api.uiVoiceCloneHint.textContent, /跳过低分重做/, '克隆音色提示文案应明示跳过低分重做防重复计费');

    // 克隆音色评到 82 分时保留作答与缓存，阈值为 90 的两次运行都暂停提交。
    const okCloneRun1 = await api.runSynthApi(cloneStart());
    assert.strictEqual(okCloneRun1, false, '克隆音色 82 分低于 90 时必须暂停提交');
    assert.strictEqual(ttsCalls, 1, '克隆音色低分不得触发重评 TTS');
    assert.strictEqual(subClicks, 0, '均分未达阈值不得点击提交');
    assert.strictEqual(userstate.p_1.c_1[0].score, 82, '暂停时保留网页中的待交作答');
    assert.match(api.getStepText(), /均分低于阈值.*暂停提交.*82/, api.uiMsg.textContent);
    api.startContinuousRunSession(approveClone());
    const okCloneRun2 = await api.runSynthApi();
    assert.strictEqual(okCloneRun2, false, '非全托管复用克隆低分缓存时仍须暂停提交');
    assert.strictEqual(ttsCalls, 1, '复用已评的克隆音色结果不得再次调用 TTS');
    assert.strictEqual(subClicks, 0);
    assert.strictEqual(api.continuousRunActive, false, '均分不达标须停止连续作答');

    // 降低阈值后，已有评测结果达标，可复用并提交。
    localStore.setItem('unipusHelperRetryMin', '80');
    assert.strictEqual(await api.runSynthApi(cloneStart()), true, '克隆音色的已有评测达标后可提交');
    assert.strictEqual(ttsCalls, 1, '提交已有达标缓存无需额外合成');
    assert.strictEqual(subClicks, 1);
    localStore.setItem('unipusHelperRetryMin', '90');
    mountSubBtn();

    // 自由口语克隆音色得 81 分时，暂停提交并保留初评，不自动改写或重合成。
    const ttsBeforeOpen = ttsCalls;
    synthEvalSeq = [81, 95];
    synthEvalIdx = 0;
    const indiv = h('div', { class: 'individual-presentation--wrapper' }, [
      h('div', { class: 'individual-presentation--text', text: 'Describe your favorite study habit.' }),
      h('div', { class: 'record-circle-player' })
    ]);
    indiv['__reactInternalInstance$r'] = {
      _currentElement: { _owner: { _instance: { props: reactProps }, _currentElement: { _owner: null } } }
    };
    const openWrap = h('div', { class: 'pclayout--main', rect: { left: 0, top: 0, width: 800, height: 600 } }, [indiv]);
    ol.remove();
    doc.body.appendChild(openWrap);
    api.setWorkMode('ai');
    const resOpen = await api.applySpeakingOpenToPage('Obfuscate jargon hurts clear speaking.', true, cloneStart());
    assert.strictEqual(resOpen, false, '自由口语克隆音色低分时必须暂停提交');
    assert.match(api.getStepText(), /低分暂停提交.*81/);
    assert.strictEqual(subClicks, 1, '自由口语均分低于阈值不得尝试提交');
    assert.strictEqual(ttsCalls - ttsBeforeOpen, 1, 'speaking_open 使用克隆音色低分不得触发重评或改写再合成');
    assert.strictEqual(spkAiRequests.filter((r) => r && r.pronunciationRewriteHint).length, 0, '克隆音色不得发送易读词改写请求');

    subBtn.remove();
    synthEvalIdx = 0;
    const savedBeforeNoSubmit = plain({ userstate, answerList });
    assert.strictEqual(await api.applySpeakingOpenToPage('Read this practice script clearly.', true, cloneStart()), false);
    assert.match(api.getStepText(), /低分暂停提交.*81/, '无交卷按钮的口语低分页不可标记完成并接着连做');
    assert.deepStrictEqual(plain({ userstate, answerList }), savedBeforeNoSubmit, '低分时必须在可能触发即时保存的写入前暂停');

    const pageIndicator = h('div', { class: 'pclayout--step-fDVTV', text: '1/2' });
    doc.body.appendChild(pageIndicator);
    synthEvalIdx = 0;
    assert.strictEqual(await api.applySpeakingOpenToPage('Mixed exercise first page recording.', false, cloneStart()), true);
    openWrap.remove();
    pageIndicator.textContent = '2/2';
    const firstPageHash = win.location.hash;
    win.location.hash = firstPageHash.replace(/p_1$/, 'p_2');
    mountSubBtn();
    assert.strictEqual(await api.submitAiPage(subBtn, 'generic_exercise', { skipPrevMultiPageCheck: true }), false);
    assert.match(api.getStepText(), /口语均分 81\.0 分低于阈值 90 分.*暂停提交/, '混合题型末页也要检查已填入的克隆口语分数');
    assert.strictEqual(subClicks, 1, '前页克隆口语不达阈值，末页不得绕过均分检查');
    win.location.hash = firstPageHash;
    pageIndicator.remove();
    doc.body.appendChild(ol);
    api.setWorkMode('basic');

    // #6 可信点击校验（克隆音色下 uiBtn / 重测此题 / 仅合成写入本页 拒绝 isTrusted:false）
    const ttsBeforeUntrusted = ttsCalls;
    api.uiBtn.dispatchEvent({ type: 'click', isTrusted: false });
    await delay(10);
    assert.strictEqual(ttsCalls, ttsBeforeUntrusted, '克隆音色下 uiBtn 假点击不得触发付费合成');
    const dot0 = api.uiBox._shadow.querySelector('.uh-sc');
    assert.ok(dot0, '运行后面板应生成题目小点');
    dot0.click();
    const retestBtnEl = api.uiBox._shadow.querySelectorAll('button').find((b) => b.textContent === '重测此题');
    assert.ok(retestBtnEl, '点击题点应渲染重测此题按钮');
    assert.strictEqual(retestBtnEl.disabled, false, '免录音模式下重测此题按钮应处于可用状态');
    retestBtnEl.dispatchEvent({ type: 'click', isTrusted: false });
    await delay(10);
    assert.strictEqual(ttsCalls, ttsBeforeUntrusted, '克隆音色下重测此题假点击不得触发付费合成');
    ol.remove();
    doc.body.appendChild(openWrap);
    api.setWorkMode('ai');
    api.renderAiResult(
      api.uiAiBody,
      'speaking_open',
      { structured: { ideas: ['idea 1'], answer: 'Speak naturally every day.' } },
      null
    );
    const applyBtnEl = api.uiAiBody.querySelectorAll('button').find((b) => b.textContent === '仅合成写入本页');
    assert.ok(applyBtnEl, 'speaking_open 结果卡片应渲染仅合成写入本页按钮');
    applyBtnEl.dispatchEvent({ type: 'click', isTrusted: false });
    await delay(10);
    assert.strictEqual(ttsCalls, ttsBeforeUntrusted, '克隆音色下仅合成写入本页假点击不得触发付费合成');
    openWrap.remove();
    doc.body.appendChild(ol);
    api.setWorkMode('basic');

    // #5 手动切回免费音色失败回滚
    clearCloneShouldFail = true;
    api.uiVoice.value = 'en-GB-SoniaNeural';
    api.uiVoice.dispatchEvent({ type: 'change' });
    await delay(20);
    assert.strictEqual(api.uiVoice.value, vClone, '后台停用克隆音色失败时 uiVoice 必须回滚');
    assert.strictEqual(api.voiceGet(), vClone, '后台停用克隆音色失败时本地选中值必须回滚');
    assert.match(api.uiMsg.textContent, /失败|写盘失败/, '后台停用失败时侧栏必须向用户报错');
    clearCloneShouldFail = false;

    // #9 & #10 大小写敏感键 & 损坏音频解码失败驱逐
    const soniaProf = { voice: 'en-GB-SoniaNeural', rate: '+0%', pitch: '+0Hz' };
    assert.notStrictEqual(
      api.ttsCacheKey('Say US.', 'en-GB-SoniaNeural', '+0%', '+0Hz'),
      api.ttsCacheKey('Say us.', 'en-GB-SoniaNeural', '+0%', '+0Hz'),
      'ttsCacheKey 必须区分大小写'
    );
    assert.notStrictEqual(
      api.qSignature('Say US.', 'synthapi', soniaProf),
      api.qSignature('Say us.', 'synthapi', soniaProf),
      'qSignature 必须区分大小写'
    );

    // #4 & #13 通过 UI 清理数据按钮与确认弹窗清空克隆启用态与克隆音频缓存
    assert.ok(api.ttsAudioCacheSize() > 0, '清理前应存在已缓存的克隆音频');
    const resetBtn = api.uiBox._shadow.querySelector('.uh-reset-data-btn');
    assert.ok(resetBtn, '面板中应存在清理数据按钮');
    resetBtn.click();
    const clearDlg = api.uiBox._shadow.querySelector('#uh-clear-data-modal');
    assert.ok(clearDlg && clearDlg.open, '点击清理数据应打开二次确认弹窗');
    clearDlg.close('confirm');
    await delay(20);
    assert.ok(clearCloneCalls >= 1, '清理数据时必须通知后台 CLEAR_VOICE_CLONE_ACTIVE');
    assert.strictEqual(api.voiceGet(), 'en-GB-SoniaNeural', '清理数据后本地音色应切回免费 Sonia');
    assert.strictEqual(api.voiceCloneState.activeVoiceId, '', '清理数据后 voiceCloneState.activeVoiceId 必须清空');
    assert.strictEqual(api.ttsAudioCacheSize(), 0, '清理数据后克隆音频内存缓存必须全部驱逐');

    // #10 corrupted audio eviction on fresh question
    const ttsBeforeCorrupt = ttsCalls;
    nextTtsPayload = 'CORRUPT_AUDIO_BYTES';
    let corruptThrew = false;
    try {
      await api.synthAndDecodeQuestion('Corrupt Check.', soniaProf, 0, false);
    } catch (_) {
      corruptThrew = true;
    }
    assert.strictEqual(corruptThrew, true, '损坏音频解码失败时 synthAndDecodeQuestion 必须抛错');
    assert.strictEqual(ttsCalls, ttsBeforeCorrupt + 1);
    assert.strictEqual(api.ttsAudioCacheSize(), 0, '解码失败的损坏音频不得留在 ttsAudioCache 中');
    nextTtsPayload = 'RIFF_VALID_AUDIO_96';
    const okDecoded = await api.synthAndDecodeQuestion('Corrupt Check.', soniaProf, 0, false);
    assert.ok(okDecoded, '重新请求有效音频应解码成功');
    assert.strictEqual(ttsCalls, ttsBeforeCorrupt + 2, '损坏音频被驱逐后重试必须重新请求 TTS');
    assert.strictEqual(api.ttsAudioCacheSize(), 1, '有效音频解码成功后才写入 ttsAudioCache');

    // #3 单题重测不污染其他题音色签名
    const sigQ0Sonia = api.qSignature('Question Zero.', 'synthapi', soniaProf);
    const sigQ1Sonia = api.qSignature('Question One.', 'synthapi', soniaProf);
    const q1Li = h('li', { class: 'sentencesToRead--item-MA7ZO' }, [
      h('div', { class: 'sentencesToRead--html-view-class', text: '2. Question One.' }),
      h('div', { class: 'sentencesToRead--record-pos-q4YSV' }, [
        h('svg', { class: 'sentencesToRead--record-circle-player-1ADLj' }),
        h('svg', { class: 'sentencesToRead--record-circle-player-right-1w7mq' })
      ])
    ]);
    ol.firstChild.querySelector('.sentencesToRead--html-view-class').textContent = '1. Question Zero.';
    ol.appendChild(q1Li);
    api.writeQCacheItem('synthapi', 0, sigQ0Sonia, { total: 85, accuracy: 85, fluency: 85, completeness: 100, details: [] }, 'https://cdn.example.com/u9g3/old0.wav');
    api.writeQCacheItem('synthapi', 1, sigQ1Sonia, { total: 92, accuracy: 92, fluency: 92, completeness: 100, details: [] }, 'https://cdn.example.com/u9g3/old1.wav');
    cloneCfgState.activeVoiceId = vClone;
    await api.refreshVoiceCloneState(true);
    synthEvalSeq = [94];
    synthEvalIdx = 0;
    await api.retestSingleQuestion(0, approveClone());
    const cacheAfterRetest = api.readQCache('synthapi');
    assert.ok(cacheAfterRetest['0'].sig.includes(vClone), '重测第 0 题后第 0 题签名应更新为新音色');
    assert.strictEqual(cacheAfterRetest['1'].sig, sigQ1Sonia, '单题重测绝不可改写未重测第 1 题的音色签名');

    // #2 Edge 音色低分重评得高分但二次上传失败 -> 不得新分配旧音
    q1Li.remove();
    cloneCfgState.activeVoiceId = '';
    await api.refreshVoiceCloneState(true);
    api.voiceSet('en-GB-SoniaNeural');
    sbA.sessionStore.clear();
    userstate = { p_1: { c_1: {} } };
    answerList = {};
    synthEvalSeq = [80, 96];
    synthEvalIdx = 0;
    const seqBeforeUploadFail = upSeq;
    qiniuFailFromCall = qiniuUploadCalls + 2; // 第 1 次成功，第 2 次(含内部重传)全 500
    mountSubBtn();
    await api.runSynthApi();
    assert.strictEqual(userstate.p_1.c_1[0].score, 80, '重评音频上传失败时绝不可保留新分数 96 配旧音频');
    assert.strictEqual(
      userstate.p_1.c_1[0].audioUrl,
      'https://cdn.example.com/u9g3/q' + (seqBeforeUploadFail + 1) + '.wav',
      '保留初评 80 分必须严格对应初评成功上传的音频地址'
    );
    qiniuFailFromCall = Infinity;

    // 全托管按次数上限停止重评，提交免费或克隆音色的最高分及对应音频。
    api.setWorkMode('ai');
    api.setAiActionMode('auto');
    localStore.setItem('unipusHelperRetryMin', '90');
    localStore.setItem('unipusHelperRetryMaxCount', '2');
    for (const useClone of [false, true]) {
      cloneCfgState = Object.assign({}, cloneCfgState, { activeVoiceId: useClone ? vClone : '' });
      await api.refreshVoiceCloneState(true);
      assert.strictEqual(api.voiceGet(), useClone ? vClone : 'en-GB-SoniaNeural');
      for (const kind of ['speaking_record', 'speaking_open']) {
        const scenario = (useClone ? '克隆音色 ' : '免费音色 ') + kind;
        const script = kind === 'speaking_record'
          ? (useClone ? 'Regular reading helps people learn.' : 'Speaking slowly helps students learn.')
          : (useClone ? 'I enjoy talking about books every day.' : 'Reading together helps me share ideas.');
        sbA.sessionStore.clear();
        userstate = { p_1: { c_1: {} } };
        answerList = {};
        submittedAnswer = null;
        synthEvalSeq = [82, 87, 83];
        synthEvalIdx = 0;
        const firstUploadIndex = upSeq;
        const priorClicks = subClicks;
        const firstRuntimeCall = runtimeCalls.length;
        const previousRewrites = spkAiRequests.filter((req) => req.pronunciationRewriteHint).length;
        mountSubBtn(87);
        ol.firstChild.querySelector('.sentencesToRead--html-view-class').textContent = '1. ' + script;
        if (kind === 'speaking_open') {
          ol.remove();
          doc.body.appendChild(openWrap);
        }
        const ok = kind === 'speaking_record'
          ? await api.runSynthApi(cloneStart())
          : await api.applySpeakingOpenToPage(script, true, cloneStart());
        assert.strictEqual(ok, true, scenario + ' 全托管达到重评上限后应提交：' + api.getStepText());
        assert.strictEqual(synthEvalIdx, 3, scenario + ' 只能初评一次、重评两次');
        assert.strictEqual(spkAiRequests.filter((req) => req.pronunciationRewriteHint).length, previousRewrites, scenario + ' 不得额外改写口语稿');
        if (useClone) {
          const voices = runtimeCalls.slice(firstRuntimeCall).filter((msg) => msg.type === 'TTS').map((msg) => msg.voice);
          assert.deepStrictEqual(voices, [vClone, vClone, vClone], scenario + ' 每次评测使用同一个克隆音色');
        }
        assert.strictEqual(subClicks, priorClicks + 1, scenario + ' 只应点击一次提交');
        assert.ok(submittedAnswer && submittedAnswer.specific_scores, scenario + ' 点击提交时必须存在待交作答和评分');
        assert.strictEqual(submittedAnswer.specific_scores.total, 0.87, scenario + ' 应提交三次评测中的最高分');
        assert.strictEqual(submittedAnswer.recordUrl, 'https://cdn.example.com/u9g3/q' + (firstUploadIndex + 2) + '.wav', scenario + ' 最高分必须对应第一次重评的音频');
        if (kind === 'speaking_open') {
          openWrap.remove();
          doc.body.appendChild(ol);
        }
      }
    }
    cloneCfgState = Object.assign({}, cloneCfgState, { activeVoiceId: '' });
    await api.refreshVoiceCloneState(true);
    api.setAiActionMode('smart');
    api.setWorkMode('basic');

    const receiptCallsBefore = runtimeCalls.filter((m) => m.type === 'GET_SUBMIT_RECEIPT' && m.includeSaves).length;
    const draftKey = 'course-v1:org+demo_96+2026_01-stu_96-userstate.u9g3';
    localStore.setItem(draftKey, JSON.stringify({ p_1: { c_1: {} } }));
    localStore.removeItem('unipusHelperLastSubmitMap');
    doc.querySelector('.banner-96')?.remove();
    subBtn?.remove();
    ol.remove();
    doc.body.appendChild(openWrap);
    userstate = { p_1: { c_1: {} } };
    answerList = {};
    synthEvalSeq = [94];
    synthEvalIdx = 0;
    assert.strictEqual(await api.applySpeakingOpenToPage('This draft needs the platform save receipt.', true), false);
    assert.ok(answerList[0]?.recordUrl, '模拟页面确实已写入口语作答');
    assert.ok(runtimeCalls.filter((m) => m.type === 'GET_SUBMIT_RECEIPT' && m.includeSaves).length > receiptCallsBefore);
    assert.strictEqual(localStore.getItem('unipusHelperLastSubmitMap'), null, '本地草稿不能记录为已提交');
    assert.match(api.getStepText(), /待核对/);
    openWrap.remove();
    doc.body.appendChild(ol);

    // #12 并发刷新收到变更广播触发尾随刷新
    await api.refreshVoiceCloneState(true);
    let holdCloneResolve = null;
    const cloneRequestStarted = new Promise(resolve => {
      pendingCloneGetResolve = (fn) => { holdCloneResolve = fn; resolve(); };
    });
    let cloneReqDone = false;
    const r1 = api.refreshVoiceCloneState(true).then(() => { cloneReqDone = true; });
    await cloneRequestStarted;
    assert.strictEqual(cloneReqDone, false);
    // 在途期间更新后台配置并派发广播
    cloneCfgState = Object.assign({}, cloneCfgState, { activeVoiceId: vClone, revision: 9 });
    emitRuntimeMessage({ type: 'VOICE_CLONE_CONFIG_CHANGED' }, { id: 'ext-test-id' });
    pendingCloneGetResolve = null; // 让第 2 次尾随请求直接取最新 cloneCfgState
    if (holdCloneResolve) {
      holdCloneResolve({ ok: true, configured: true, hasKey: true, hostGranted: true, regionId: 'cn-beijing', workspaceId: 'ws-alpha', revision: 1, activeVoiceId: '', voices: [{ id: vClone, status: 'OK' }] });
    }
    await r1;
    await delay(15);
    assert.strictEqual(api.voiceCloneState.activeVoiceId, vClone, '在途刷新期间收到广播必须自动补跑尾随刷新并收敛到最新激活态');

    let holdAiResolve = null;
    pendingAiGetResolve = (fn) => { holdAiResolve = fn; };
    const aiR1 = api.refreshAiConfigState(true);
    await delay(5);
    aiCfgRevision = 2;
    aiCfgResp = Object.assign({}, aiCfgResp, { model: 'gpt-4.1-mini', revision: 2 });
    emitRuntimeMessage({ type: 'AI_CONFIG_CHANGED' }, { id: 'ext-test-id' });
    pendingAiGetResolve = null;
    if (holdAiResolve) {
      holdAiResolve(Object.assign({}, aiCfgResp, { model: 'gpt-4o-mini', revision: 1 }));
    }
    await aiR1;
    await delay(15);
    assert.strictEqual(api.aiConfigState.model, 'gpt-4.1-mini', 'AI 配置在途刷新收到变更广播也必须收敛到最新模型');

    // #18, #19, #21 内嵌 iframe 单地址、握手重放、新标签页分流
    const postedToFrame = [];
    const frameWin = { postMessage: (data, origin) => postedToFrame.push({ data, origin }) };
    api.uiAiCfgFrame.src = 'about:blank';
    api.uiAiCfgFrame.contentWindow = null;
    await api.openVoiceClonePage();
    const frameSrcAfterOpen = api.uiAiCfgFrame.src;
    assert.match(frameSrcAfterOpen, /ai-settings\.html\?embedded=1$/, '内嵌设置必须使用单一 ?embedded=1 地址');
    api.uiAiCfgFrame.contentWindow = frameWin;
    win.dispatchEvent({
      type: 'message',
      source: frameWin,
      origin: 'chrome-extension://ext-test-id',
      data: { source: 'unipus-helper-ai-settings', type: 'UH_VOICE_CLONE_READY', open: false }
    });
    assert.ok(
      postedToFrame.some((m) => m.data && m.data.type === 'UH_FOCUS_SECTION' && m.data.section === 'voice-clone'),
      '收到 UH_VOICE_CLONE_READY 时应向待聚焦克隆区重放 UH_FOCUS_SECTION'
    );
    await api.openAiSettingsPage();
    assert.strictEqual(api.uiAiCfgFrame.src, 'about:blank', '已打开内嵌设置页时再次点击设置入口应收起子页并释放 iframe');
    await api.openAiSettingsPage();
    assert.strictEqual(api.uiAiCfgFrame.src, frameSrcAfterOpen, '重新打开主 AI 设置应加载单一 ?embedded=1 地址');
    await api.openVoiceClonePage();
    assert.strictEqual(api.uiAiCfgFrame.src, frameSrcAfterOpen, '在主 AI 配置与克隆区切换不得重载 iframe src');
    assert.deepStrictEqual(
      plain(postedToFrame.at(-1).data),
      { source: 'unipus-helper-parent', type: 'UH_FOCUS_SECTION', section: 'voice-clone' },
      '已在内嵌设置页中切到克隆区应直接发 postMessage 聚焦'
    );

    const popoutBtn = api.uiBox._shadow.querySelectorAll('button').find((b) => b.textContent === '新标签页');
    assert.ok(popoutBtn, '内嵌设置头部应存在新标签页按钮');
    runtimeCalls.length = 0;
    popoutBtn.click();
    await delay(5);
    assert.ok(runtimeCalls.some((m) => m.type === 'OPEN_VOICE_CLONE'), '克隆区展开时点新标签页应发 OPEN_VOICE_CLONE');
    win.dispatchEvent({
      type: 'message',
      source: frameWin,
      origin: 'chrome-extension://ext-test-id',
      data: { source: 'unipus-helper-ai-settings', type: 'UH_VOICE_CLONE_TOGGLE', open: false }
    });
    runtimeCalls.length = 0;
    popoutBtn.click();
    await delay(5);
    assert.ok(runtimeCalls.some((m) => m.type === 'OPEN_AI_SETTINGS'), '克隆区收起时点新标签页应发 OPEN_AI_SETTINGS');
  } finally {
    sbA.cleanup();
  }

  // --- B. #1 & #8 原音跟读题干与缓存校验（普通题 + 挖空题） ---
  let origAudioFetchCalls = 0;
  let origDemoClicks = 0;
  const sbOrig = loadContentSandbox({
    fastTimers: true,
    hash: '#/course-v1:org+demo_orig96+2026_01/courseware/u1/u1g1/u1g2/u1g3/p_1',
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, configured: false, hostGranted: false };
      if (msg.type === 'GET_AUDIO') {
        origAudioFetchCalls++;
        return { ok: false, err: 'no-audio' };
      }
      if (msg.type === 'GET_MEDIA_SINCE') {
        return { urls: origDemoClicks > 0 ? ['https://ucontent.unipus.cn/orig/new_stem.mp3'] : [] };
      }
      return { ok: true };
    }
  });
  try {
    const { h, doc, localStore, api } = sbOrig;
    doc.cookie = 'csrftoken=csrf-orig96';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_o96' }));
    localStore.setItem('open_id', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    localStore.setItem('unipusHelperOrig', '1');
    localStore.setItem('unipusHelperRetryMin', '90');
    mountAudioMocks(sbOrig);

    const makeOrigLi = (txt, withBlank) => {
      const demo = h('svg', { class: 'audio--circle-player-1X3DV' });
      demo.addEventListener('click', () => { origDemoClicks++; });
      const children = [
        h('div', { class: 'sentencesToRead--html-view-class', text: txt }),
        h('div', { class: 'sentencesToRead--record-pos-q4YSV' }, [
          h('div', { class: 'sentencesToRead--circle-player-wrap-1hD7Z' }, [demo]),
          h('svg', { class: 'sentencesToRead--record-circle-player-1ADLj' }),
          h('svg', { class: 'sentencesToRead--record-circle-player-right-1w7mq' })
        ])
      ];
      return h('li', { class: 'sentencesToRead--item-MA7ZO' }, children);
    };
    const liPlain = makeOrigLi('1. Original stem one.', false);
    const liBlank = makeOrigLi('2. It just ______. (很好)', true);
    const olOrig = h('ol', { class: 'sentencesToRead--wrapper-1rriJ' }, [liPlain, liBlank]);
    let origReactState = { p_1: { c_1: {} } };
    olOrig['__reactInternalInstance$o'] = {
      _currentElement: { _owner: { _instance: { props: { userstate: origReactState } }, _currentElement: { _owner: null } } }
    };
    doc.body.appendChild(olOrig);
    doc.body.appendChild(h('button', { type: 'button', text: '提 交', rect: { left: 200, top: 420, width: 80, height: 32 } }));

    await api.boot();
    api.setWorkMode('basic');
    api.setAutoNext(false);
    api.uiMode.value = 'clio';
    api.uiMode.dispatchEvent({ type: 'change' });
    const stemPlain0 = api.getSpeakingDomStemKey(liPlain);
    const stemBlank0 = api.getSpeakingDomStemKey(liBlank);
    api.writeQCacheItem('clio', 0, api.qSignature('Original stem one.', 'clio', null), { total: 96, accuracy: 96, fluency: 96, completeness: 100, details: [] }, 'https://cdn.example.com/u1g3/o0.wav', stemPlain0);
    api.writeQCacheItem('clio', 1, api.qSignature('It just fine.', 'clio', null), { total: 95, accuracy: 95, fluency: 95, completeness: 100, details: [] }, 'https://cdn.example.com/u1g3/o1.wav', stemBlank0);
    const clioSuffix = api.qSignature('X', 'clio', null).slice(1);
    const qcSeeded = api.readQCache('clio');
    assert.strictEqual(api.doesQCacheItemMatchDomLi(qcSeeded['0'], liPlain, 'clio', null, clioSuffix, 90, false), true);
    assert.strictEqual(api.doesQCacheItemMatchDomLi(qcSeeded['1'], liBlank, 'clio', null, clioSuffix, 90, false), true, '挖空题答态凭 stemKey 必须仍能命中已存缓存');
    api.refreshProfileBar();
    assert.strictEqual(api.uiProfileCache.textContent, '缓存 2/2', '题干未变时侧栏应显示 缓存 2/2');

    // 变更普通题与挖空题干后再检查
    liPlain.querySelector('.sentencesToRead--html-view-class').textContent = '1. Totally different plain question.';
    liBlank.querySelector('.sentencesToRead--html-view-class').textContent = '2. It just ______. (不一样)';
    assert.strictEqual(api.doesQCacheItemMatchDomLi(qcSeeded['0'], liPlain, 'clio', null, clioSuffix, 90, false), false, '普通题干变化后必须拒用旧缓存');
    assert.strictEqual(api.doesQCacheItemMatchDomLi(qcSeeded['1'], liBlank, 'clio', null, clioSuffix, 90, false), false, '挖空题干变化后必须拒用旧缓存');
    api.refreshProfileBar();
    assert.strictEqual(api.uiProfileCache.textContent, '', '题干变化后缓存角标必须清零隐藏');
    const origOkChanged = await api.runOrigAudioMode(true);
    assert.ok(origOkChanged !== true && (!origOkChanged || origOkChanged.ok !== true), '题干变更后 runOrigAudioMode 绝不可走全量缓存捷径提交旧分');
    assert.ok(origDemoClicks > 0 && origAudioFetchCalls > 0, '未命中缓存捷径时应进入原音触发与拉取流程');

    localStore.setItem('unipusHelperOrig', '0');
    const changed = 'Totally different plain question.';
    const cacheKey = Array.from({ length: sbOrig.sessionStore.length }, (_, index) => sbOrig.sessionStore.key(index))
      .find(key => key.startsWith('unipusHelperQCache.') && key.includes('.clio.'));
    assert.ok(cacheKey);
    sbOrig.sessionStore.setItem(cacheKey, JSON.stringify({ _t: Date.now(), items: {
      0: { sig: api.qSignature(changed, 'clio'), result: { total: 96 }, audioUrl: '' }
    } }));
    assert.ok(api.readQCache('clio')['0'], '旧版无音频缓存仍存在于存储中');
    api.writeQCacheItem('clio', 0, api.qSignature(changed, 'clio'), { total: 96 }, '', api.getSpeakingDomStemKey(liPlain));
    api.refreshProfileBar();
    assert.strictEqual(api.uiProfileCache.textContent, '', '缺回放 URL 的断点数据不可标为可复用');
  } finally {
    sbOrig.cleanup();
  }

  // --- C. #7 清主 AI 配置保护活跃克隆空间域名授权 + 派发 uh-permissions-updated ---
  const revokedPatterns = [];
  let permUpdatedEvents = 0;
  const sbClearMain = loadAiSettingsSandbox({
    grantedOrigins: ['https://api.openai.com/*', originAlpha + '/*'],
    onPermissionRemove: (p) => {
      if (p && Array.isArray(p.origins)) revokedPatterns.push(...p.origins);
    },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_THEME_PREF') return { ok: true, theme: 'light' };
      if (msg.type === 'GET_AI_CONFIG') {
        return {
          ok: true,
          configured: true,
          revision: 1,
          baseUrl: 'https://api.openai.com/v1',
          originPattern: 'https://api.openai.com/*',
          maskedKey: 'sk-1****9999',
          model: 'gpt-4o-mini'
        };
      }
      if (msg.type === 'GET_VOICE_CLONE_CONFIG') {
        return { ok: true, hasKey: true, origin: originAlpha };
      }
      if (msg.type === 'SET_AI_CONFIG' && msg.clear) return { ok: true, revision: 2 };
      return { ok: true };
    }
  });
  sbClearMain.win.addEventListener('uh-permissions-updated', () => { permUpdatedEvents++; });
  await delay(20);
  sbClearMain.elements.btnClear.click();
  await delay(5);
  sbClearMain.elements.clearConfirmModal.close('confirm');
  await delay(25);
  assert.ok(revokedPatterns.includes('https://api.openai.com/*'), '清主配置应撤销原主 AI 域名授权');
  assert.ok(!revokedPatterns.includes(originAlpha + '/*'), '清主配置绝不可误撤活跃声音克隆空间的百炼域名授权');
  assert.ok(!String(sbClearMain.elements.statusBox.textContent || '').includes('仍保留'), '保护克隆域名不得触发虚假残留警告');
  assert.strictEqual(permUpdatedEvents, 1, '清主配置后应向同页派发 uh-permissions-updated 事件');

  // --- D. #11, #14, #15 后台 51 条钉选、读失败与乐观锁冲突 ---
  const voices51 = Array.from({ length: 51 }, (_, i) => ({
    id: `${cloneModel}-readaloud-z${String(i + 1).padStart(2, '0')}`,
    status: 'OK',
    name: `V${i + 1}`
  }));
  const voice51Id = voices51[50].id;
  const bg11 = loadBackgroundSandbox({ grantedOrigins: [originAlpha + '/*'] });
  const dispatch11 = (msg, sender = extSender) => new Promise((resolve) => bg11.listeners.onMessage(msg, sender, resolve));
  const saved51Res = await dispatch11({
    type: 'SET_VOICE_CLONE_CONFIG',
    config: { regionId: 'cn-beijing', workspaceId: 'ws-alpha', apiKey: 'sk-bg-5151', activeVoiceId: voice51Id, voices: voices51 }
  });
  assert.strictEqual(saved51Res.ok, true);
  assert.strictEqual(saved51Res.voices.length, 50);
  assert.ok(saved51Res.voices.some((v) => v.id === voice51Id), '51 条截断为 50 条时必须钉选保留当前启用音色');
  const read51Res = await dispatch11({ type: 'GET_VOICE_CLONE_CONFIG' });
  assert.strictEqual(read51Res.activeVoiceId, voice51Id, '50 条窗口保留第 51 条后不得丢失 activeVoiceId');

  // #15 VOICE_CLONE_API 复用已存密钥且 expectedRevision 过期返回 CONFIG_CONFLICT
  const conflictApiRes = await dispatch11({
    type: 'VOICE_CLONE_API',
    regionId: 'cn-beijing',
    workspaceId: 'ws-alpha',
    action: 'list_voice',
    expectedRevision: saved51Res.revision - 1
  });
  assert.strictEqual(conflictApiRes.ok, false);
  assert.strictEqual(conflictApiRes.code, 'CONFIG_CONFLICT', '复密后台克隆操作携带过期 expectedRevision 必须返回 CONFIG_CONFLICT');

  // #14 caches.open 读配置抛错返回 CONFIG_READ_FAILED
  const bgReadFail = loadBackgroundSandbox({
    grantedOrigins: [originAlpha + '/*'],
    caches: { async open() { throw new Error('disk cache failure'); } }
  });
  const dispatchReadFail = (msg, sender = extSender) => new Promise((resolve) => bgReadFail.listeners.onMessage(msg, sender, resolve));
  const apiFailRes = await dispatchReadFail({
    type: 'VOICE_CLONE_API',
    regionId: 'cn-beijing',
    workspaceId: 'ws-alpha',
    action: 'list_voice'
  });
  assert.strictEqual(apiFailRes.ok, false);
  assert.strictEqual(apiFailRes.code, 'CONFIG_READ_FAILED', '后台缓存读取失败时 VOICE_CLONE_API 必须返回 CONFIG_READ_FAILED');

  // --- E. #16, #17, #20, #27 voice-clone.js 前台防护、来源校验、冲突刷新与遮罩关闭 ---
  const vcHtml = readSource('ai-settings.html');
  const vcDom = createMockDom();
  const vcDetailsBox = vcDom.h('details', { id: 'voice-clone-details' });
  vcDom.doc.body.appendChild(vcDetailsBox);
  for (const [, tag, id] of vcHtml.matchAll(/<(\w+)[^<>]*\sid="(clone-[\w-]+)"/g)) {
    vcDom.doc.body.appendChild(vcDom.h(tag, { id }));
  }
  const vcModelSel = vcDom.doc.getElementById('clone-model');
  for (const [, val, text] of vcHtml.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)) {
    if (val === 'cn-beijing' || val === 'ap-southeast-1') continue;
    vcModelSel.appendChild(vcDom.h('option', { value: val }, [text]));
  }
  vcModelSel.value = cloneModel;
  const vcNode = (n) => vcDom.doc.getElementById('clone-' + n);
  vcNode('region').value = 'cn-beijing';
  vcNode('file').files = [];
  vcNode('result').hidden = true;
  vcNode('rename-row').hidden = true;
  vcNode('audio').pause = () => {};
  vcNode('audio').load = () => {};
  vcNode('remember').checked = true;

  const vcWinListeners = Object.create(null);
  const fakeParent = { isFakeParent: true };
  let bgGetCalls = 0;
  let deactivateConflictOnce = true;
  const vcBgCalls = [];
  let vcBgState = {
    ok: true,
    configured: true,
    hasKey: true,
    hostGranted: true,
    regionId: 'cn-beijing',
    workspaceId: 'ws-alpha',
    keyMask: 'sk-a****9696',
    revision: 3,
    activeVoiceId: vClone,
    voices: [{ id: vClone, status: 'OK', name: 'A音色' }, { id: vOther, status: 'OK', name: 'B音色' }]
  };
  vm.runInNewContext(readSource('voice-clone.js'), {
    document: vcDom.doc,
    window: {
      parent: fakeParent,
      confirm: () => true,
      scrollTo: () => {},
      addEventListener: (t, fn) => {
        if (!vcWinListeners[t]) vcWinListeners[t] = [];
        vcWinListeners[t].push(fn);
      },
      removeEventListener: () => {}
    },
    location: { search: '?embedded=1', hash: '' },
    URLSearchParams,
    localStorage: vcDom.createStorage(),
    chrome: {
      permissions: { request: async () => true },
      runtime: {
        sendMessage: (payload, cb) => {
          vcBgCalls.push(payload);
          let res = { ok: true };
          if (payload.type === 'GET_VOICE_CLONE_CONFIG') {
            bgGetCalls++;
            res = Object.assign({}, vcBgState, { voices: vcBgState.voices.slice() });
          } else if (payload.type === 'SET_VOICE_CLONE_CONFIG' && payload.config && payload.config.activeVoiceId === '' && deactivateConflictOnce) {
            deactivateConflictOnce = false;
            vcBgState = Object.assign({}, vcBgState, { revision: 4, activeVoiceId: vOther });
            res = { ok: false, code: 'CONFIG_CONFLICT', err: 'stale' };
          }
          const p = Promise.resolve(res);
          if (cb) p.then(cb);
          return p;
        },
        onMessage: { addListener: () => {} }
      }
    },
    FileReader: class { readAsDataURL() { this.result = 'data:audio/wav;base64,UklGRg=='; this.onload(); } },
    fetch: async () => new MockResponse({ output: {} }),
    URL: { createObjectURL: () => 'blob:vc', revokeObjectURL: () => {} },
    atob, Blob, AbortController, setTimeout, clearTimeout
  }, { filename: 'voice-clone.js' });

  await delay(20);
  assert.strictEqual(vcDetailsBox.open, false);

  // #20 聚焦消息必须匹配父窗口、课程来源和消息标识
  const dispatchVcMsg = (ev) => (vcWinListeners.message || []).forEach((fn) => fn(ev));
  const focusPayload = { type: 'UH_FOCUS_SECTION', section: 'voice-clone' };
  const focusMessage = { ...focusPayload, source: 'unipus-helper-parent' };
  dispatchVcMsg({ source: fakeParent, origin: 'https://evil.example', data: focusMessage });
  assert.strictEqual(vcDetailsBox.open, false, '非 Unipus 合法 origin 的 UH_FOCUS_SECTION 必须忽略');
  dispatchVcMsg({ source: { other: true }, origin: 'https://ucontent.unipus.cn', data: focusMessage });
  assert.strictEqual(vcDetailsBox.open, false, '非 window.parent 的 UH_FOCUS_SECTION 必须忽略');
  dispatchVcMsg({ source: fakeParent, origin: 'https://ucontent.unipus.cn', data: focusPayload });
  assert.strictEqual(vcDetailsBox.open, false, '缺少消息标识的 UH_FOCUS_SECTION 必须忽略');
  dispatchVcMsg({ source: fakeParent, origin: 'https://ucontent.unipus.cn', data: { ...focusPayload, source: 'other' } });
  assert.strictEqual(vcDetailsBox.open, false, '消息标识错误的 UH_FOCUS_SECTION 必须忽略');
  dispatchVcMsg({ source: fakeParent, origin: 'https://ucontent.unipus.cn', data: focusMessage });
  assert.strictEqual(vcDetailsBox.open, true, '父窗口、来源与消息标识都有效时，应展开克隆折叠区');

  // #27 点击 confirmModal 遮罩自身可关闭并返回 cancel
  vcNode('voice').value = vClone;
  vcNode('voice').dispatchEvent({ type: 'change' });
  vcNode('delete').click();
  await delay(5);
  assert.strictEqual(vcNode('confirm-modal').open, true);
  vcNode('confirm-modal').dispatchEvent({ type: 'click', target: vcNode('confirm-modal') });
  await delay(10);
  assert.strictEqual(vcNode('confirm-modal').open, false, '点击确认弹窗遮罩应关闭弹窗');
  assert.strictEqual(vcNode('confirm-modal').returnValue, 'cancel');
  assert.strictEqual(vcBgCalls.filter((c) => c.type === 'VOICE_CLONE_API' && c.action === 'delete_voice').length, 0);

  // #16 打开删除确认框期间工作空间改变再确认 -> 取消删除
  vcNode('delete').click();
  await delay(5);
  vcNode('workspace').value = 'ws-changed';
  vcNode('confirm-modal').close('confirm');
  await delay(15);
  assert.strictEqual(vcBgCalls.filter((c) => c.type === 'VOICE_CLONE_API' && c.action === 'delete_voice').length, 0, '确认期间工作空间被切换必须取消云端删除');
  assert.match(vcNode('status').textContent, /已更改，已取消删除/);
  vcNode('workspace').value = 'ws-alpha';
  vcWinListeners['uh-permissions-updated'].forEach((fn) => fn());
  await delay(20);

  // #17 停用按钮收到 CONFIG_CONFLICT 自动重拉状态
  const bgGetBeforeDeact = bgGetCalls;
  vcNode('voice').value = vClone;
  vcNode('voice').dispatchEvent({ type: 'change' });
  vcNode('use-synth').click();
  await delay(25);
  assert.ok(bgGetCalls > bgGetBeforeDeact, '停用遇到 CONFIG_CONFLICT 必须自动重拉后台状态');
  assert.match(vcNode('status').textContent, /自动刷新/);

  // --- F. #22–#26 CSS 样式规则回归检查 ---
  const ctSrc = readSource('content.js');
  assert.strictEqual(ctSrc.includes('--warn-fg'), false, 'content.js 不得残留未定义的 --warn-fg CSS 变量');
  assert.match(ctSrc, /\.uh-voice-clone-hint\[data-warn="true"\]\s*\{[^}]*var\(--warn\b/);
  assert.match(ctSrc, /\.uh-preview-btn:disabled\s*\{[^}]*cursor:\s*not-allowed/);
  assert.match(ctSrc, /\.uh-preview-btn\[data-busy="true"\]:disabled\s*\{[^}]*cursor:\s*wait/);

  assert.match(vcHtml, /\.clone-select:disabled\s*\{[^}]*cursor:\s*not-allowed/);
  assert.match(vcHtml, /\.field-hint\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(vcHtml, /\.adv-summary-hint\s*\{[^}]*text-overflow:\s*ellipsis/);
  assert.match(vcHtml, /\.btn:disabled\s*\{[^}]*cursor:\s*not-allowed/);
  assert.match(vcHtml, /body\[data-ai-busy="true"\]\s+#ai-form\s+\.btn:disabled[^}]*cursor:\s*wait/);
});

test('97.voice_clone_hosted_orig_audio_routing: 启用克隆音色后 AI 全托管与智能模式遇示范原音均改走克隆合成，且未加载首击、假点击与刷新续跑均受保护', async () => {
  const cloneModel = 'qwen-audio-3.1-tts-flash';
  const vClone = cloneModel + '-readaloud-h97';
  const originCn = 'https://ws-h97.cn-beijing.maas.aliyuncs.com';

  const createOrigSpeakingEnv = (opts = {}) => {
    let activeVoice = opts.activeVoice ?? '';
    let ttsCalls = 0;
    const ttsVoices = [];
    let origDemoClicks = 0;
    let origAudioFetchCalls = 0;
    let aiChatCalls = 0;
    let subClicks = 0;
    let upSeq = 0;
    let holdCloneResolve = null;
    let userstate = { p_1: { c_1: {} } };
    const answerList = {};
    const reactProps = {
      get userstate() { return userstate; },
      courseSummaryActions: { setUserAnswer: (idx, obj) => { answerList[idx] = plain(obj); } },
      userstateActions: { saveData: (n) => { if (n) userstate = plain(n); } }
    };

    const sb = loadContentSandbox({
      fastTimers: true,
      fastTimerCapMs: opts.fastTimerCapMs,
      hash: opts.hash || '#/course-v1:org+demo_97+2026_01/courseware/u9/u9g1/u9g2/u9g3/p_1',
      fetch: async (url) => {
        const u = String(url);
        if (u.includes('/course/api/v3/clio/sig')) return new MockResponse({ timestamp: '1700000970', sig: 'sig-97' }, { status: 200 });
        if (u.includes('/media/user_resource/cms/token')) {
          upSeq++;
          return new MockResponse({
            upToken: 'utok-97',
            fileKey: 'u9g3/q' + upSeq + '.wav',
            domain: 'https://cdn.example.com',
            zone: 'z0'
          }, { status: 200 });
        }
        if (u.includes('upload.qiniup.com')) return new MockResponse({ ok: true }, { status: 200 });
        return new MockResponse({}, { status: 404 });
      },
      onRuntimeMessage: async (msg) => {
        if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
        if (msg.type === 'GET_AI_CONFIG') {
          return { ok: true, configured: true, hostGranted: true, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' };
        }
        if (msg.type === 'GET_VOICE_CLONE_CONFIG') {
          if (opts.failCloneRead) return { ok: false, code: 'CONFIG_READ_FAILED' };
          const payload = {
            ok: true,
            configured: true,
            hasKey: true,
            hostGranted: true,
            regionId: 'cn-beijing',
            workspaceId: 'ws-h97',
            origin: originCn,
            keyMask: 'sk-h****9797',
            revision: 1,
            activeVoiceId: activeVoice,
            voices: [{ id: vClone, status: 'OK', name: '我的声音' }]
          };
          if (opts.holdCloneLoad) {
            opts.holdCloneLoad = false;
            return await new Promise((resolve) => { holdCloneResolve = () => resolve(payload); });
          }
          return payload;
        }
        if (msg.type === 'TTS') {
          ttsCalls++;
          ttsVoices.push(msg.voice);
          return { ok: true, b64: Buffer.from('RIFF_VALID_97_' + ttsCalls).toString('base64') };
        }
        if (msg.type === 'GET_AUDIO') {
          origAudioFetchCalls++;
          return { ok: false, err: 'no-audio' };
        }
        if (msg.type === 'GET_MEDIA_SINCE') {
          return { urls: origDemoClicks > 0 ? ['https://ucontent.unipus.cn/orig/h97.mp3'] : [] };
        }
        if (msg.type === 'AI_CHAT') {
          aiChatCalls++;
          return { ok: true, structured: { answers: [{ index: 1, answer: 'A' }] } };
        }
        if (msg.type === 'CDP_ATTACH' || msg.type === 'CDP_DETACH') return { ok: true };
        if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sb.ctx)) };
        return { ok: true };
      }
    });

    const { h, doc, localStore, api } = sb;
    doc.cookie = 'csrftoken=csrf-97';
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_97', open_id: '97979797979797979797979797979797' }));
    localStore.setItem('unipusHelperVoice', 'en-GB-SoniaNeural');
    localStore.setItem('unipusHelperRetryMin', '90');
    sb.win.AudioContext = class {
      async decodeAudioData() {
        return { duration: 1.2, numberOfChannels: 1, sampleRate: 16000, getChannelData: () => new Float32Array(2048) };
      }
      async close() {}
    };
    sb.win.OfflineAudioContext = class {
      constructor(_c, l) { this._len = Math.max(1, l || 2048); }
      createBufferSource() { return { playbackRate: { value: 1 }, connect: () => {}, start: () => {} }; }
      get destination() { return {}; }
      async startRendering() { return { getChannelData: () => new Float32Array(this._len) }; }
    };
    sb.ctx.WebSocket = class {
      constructor() {
        this.readyState = 1;
        setTimeout(() => { if (this.onopen) this.onopen(); }, 0);
      }
      send(data) {
        if (typeof data === 'string' && data.includes('"stop"')) {
          setTimeout(() => {
            if (this.onmessage) {
              this.onmessage({
                data: JSON.stringify({
                  code: 0,
                  finalResult: { url: '', result: { total: 96, accuracy: 96, fluency: 96, completeness: 100, details: [] } }
                })
              });
            }
          }, 0);
        }
      }
      close() {}
    };

    const demo = h('svg', { class: 'audio--circle-player-1X3DV' });
    demo.addEventListener('click', () => { origDemoClicks++; });
    const ol = h('ol', { class: 'sentencesToRead--wrapper-1rriJ' }, [
      h('li', { class: 'sentencesToRead--item-MA7ZO' }, [
        h('div', { class: 'sentencesToRead--html-view-class', text: '1. Practice English aloud every morning.' }),
        h('div', { class: 'sentencesToRead--record-pos-q4YSV' }, [
          h('div', { class: 'sentencesToRead--circle-player-wrap-1hD7Z' }, [demo]),
          h('svg', { class: 'sentencesToRead--record-circle-player-1ADLj' }),
          h('svg', { class: 'sentencesToRead--record-circle-player-right-1w7mq' })
        ])
      ])
    ]);
    ol['__reactInternalInstance$r'] = {
      _currentElement: { _owner: { _instance: { props: reactProps }, _currentElement: { _owner: null } } }
    };
    const subBtn = h('button', { type: 'button', text: '提 交', rect: { left: 200, top: 420, width: 80, height: 32 } });
    subBtn.addEventListener('click', () => {
      subClicks++;
      subBtn.remove();
      doc.body.appendChild(h('div', { class: 'banner-97', text: '本次得分：96分' }));
    });
    doc.body.appendChild(ol);
    doc.body.appendChild(subBtn);

    return {
      sb,
      ol,
      subBtn,
      api,
      setActiveVoice: (v) => { activeVoice = v; },
      releaseCloneLoad: () => { if (holdCloneResolve) { const fn = holdCloneResolve; holdCloneResolve = null; fn(); } },
      resetRunState: () => {
        userstate = { p_1: { c_1: {} } };
        Object.keys(answerList).forEach((k) => delete answerList[k]);
        sb.sessionStore.clear();
      },
      getCounts: () => ({ ttsCalls, ttsVoices: ttsVoices.slice(), origDemoClicks, origAudioFetchCalls, aiChatCalls, subClicks })
    };
  };

  // 1) 未启用克隆音色时，带示范原音的跟读题在 AI 全托管与基础智能下仍优先走免费抓原音 (clio)
  const envMain = createOrigSpeakingEnv({ activeVoice: '' });
  try {
    const { api, ol, sb } = envMain;
    await api.boot();
    await api.refreshVoiceCloneState(true);
    assert.strictEqual(api.detectPageProfile().hasOrigAudio, true, '夹具页必须存在示范原音按钮');

    api.setWorkMode('basic');
    api.setAutoNext(false);
    api.uiMode.value = 'auto';
    api.uiMode.dispatchEvent({ type: 'change' });
    assert.strictEqual(api.resolveBasicMode(), 'clio', '未启用克隆音色时基础智能遇有原音应走 clio');

    api.setWorkMode('ai');
    api.setAiActionMode('auto');
    api.syncAiBaseInfo();
    assert.strictEqual(api.resolveBasicMode(), 'clio', '未启用克隆音色时 AI 全托管遇有原音仍走免费 clio');

    // 2) 启用克隆音色后，AI 全托管（无论基础曾停在 auto 还是 clio）均走克隆音色合成，不触碰示范原音
    envMain.setActiveVoice(vClone);
    await api.refreshVoiceCloneState(true);
    assert.strictEqual(api.voiceGet(), vClone);
    for (const prevMode of ['auto', 'clio']) {
      api.uiMode.value = prevMode;
      sb.localStore.setItem('unipusHelperMode', prevMode);
      api.uiMode.dispatchEvent({ type: 'change' });
      api.syncAiBaseInfo();
      assert.strictEqual(api.resolveBasicMode(), 'synthapi', '启用克隆后 AI 全托管（原 ' + prevMode + '）必须解析为 synthapi');
      assert.match(api.uiAiBaseInfo.textContent, /智能→免录音/, '摘要必须反映已切至免录音');
      assert.match(api.uiAiBaseInfo.textContent, /我的声音/, '摘要必须展示克隆音色名称');
    }

    // 保留在 prevMode === 'clio' 状态下测试：AI 全托管点击主按钮仍走克隆音色合成
    envMain.resetRunState();
    api.setAutoNext(false); // 避免单页提交后尝试跨节跳转影响本页计数
    api.uiBtn.dispatchEvent({ type: 'click', isTrusted: true });
    for (let i = 0; i < 40 && envMain.getCounts().subClicks < 1; i++) await delay(10);
    const countsAfterHostedClick = envMain.getCounts();
    assert.strictEqual(
      countsAfterHostedClick.subClicks,
      1,
      '全托管真实点击应完成克隆合成并提交 (step=' + api.getStepText() + ', msg=' + api.uiMsg.textContent + ', tts=' + countsAfterHostedClick.ttsCalls + ')'
    );
    assert.deepStrictEqual(countsAfterHostedClick.ttsVoices, [vClone], '必须调用启用中的克隆音色 TTS');
    assert.strictEqual(countsAfterHostedClick.origDemoClicks, 0, '启用克隆后全托管绝不可去点示范原音');
    assert.strictEqual(countsAfterHostedClick.origAudioFetchCalls, 0, '启用克隆后全托管绝不可发 GET_AUDIO 抓原音');

    // 4) 基础模式下，启用克隆时「智能」走 synthapi，显式切「抓原音 (clio)」仍尊重用户选择
    api.setWorkMode('basic');
    api.uiMode.value = 'auto';
    api.uiMode.dispatchEvent({ type: 'change' });
    assert.strictEqual(api.resolveBasicMode(), 'synthapi', '基础智能启用克隆时应走 synthapi');
    api.uiMode.value = 'clio';
    api.uiMode.dispatchEvent({ type: 'change' });
    assert.strictEqual(api.resolveBasicMode(), 'clio', '基础模式显式点选抓原音 (clio) 仍应保留 clio');
  } finally {
    envMain.sb.cleanup();
  }

  // 5a) 启用克隆音色时，客观题页全托管连做（isTrusted:false）假点击不得启动连做或触发后续付费合成
  const envFakeObj = createOrigSpeakingEnv({ activeVoice: vClone });
  try {
    const { sb, ol, api } = envFakeObj;
    await api.boot();
    await api.refreshVoiceCloneState(true);
    await api.refreshAiConfigState(true);
    ol.remove();
    const selBox = sb.h('div', { class: 'question-item' }, [
      sb.h('span', { text: '1. Choose A' }),
      sb.h('div', { class: 'Select dropdown-select' }, [sb.h('div', { class: 'Select-control' })])
    ]);
    sb.doc.body.appendChild(selBox);
    api.setWorkMode('ai');
    api.setAiActionMode('auto');
    assert.strictEqual(api.detectPageProfile().pageKind, 'objective_choice');
    assert.strictEqual(api.continuousRunActive, false);
    api.uiBtn.dispatchEvent({ type: 'click', isTrusted: false });
    await delay(20);
    assert.strictEqual(api.continuousRunActive, false, '启用克隆时客观题页假点击不可开启全托管连做');
    assert.strictEqual(envFakeObj.getCounts().aiChatCalls, 0, '假点击不得触发 AI 请求');
    assert.strictEqual(envFakeObj.getCounts().ttsCalls, 0, '假点击不得触发 TTS 请求');
    assert.match(api.uiMsg.textContent, /仅响应本人真实点击/);
  } finally {
    envFakeObj.sb.cleanup();
  }

  // 3) 页面刚打开尚未拉完克隆配置（voiceCloneState.loaded === false）时直接真实点击主按钮，须等待加载后再按克隆音色合成
  const envLazy = createOrigSpeakingEnv({ activeVoice: vClone, holdCloneLoad: true, fastTimerCapMs: 120 });
  try {
    const { api } = envLazy;
    await api.boot();
    assert.strictEqual(api.voiceCloneState.loaded, false, '挂起配置返回前 loaded 应为 false');
    api.setWorkMode('ai');
    api.setAiActionMode('auto');
    api.setAutoNext(false);
    api.uiBtn.dispatchEvent({ type: 'click', isTrusted: true });
    await delay(10);
    assert.strictEqual(api.voiceCloneState.loaded, false, '等待窗口内配置仍在加载中，不得提前超时');
    assert.strictEqual(envLazy.getCounts().origDemoClicks, 0, '克隆状态未加载前绝不可抢跑抓原音');
    envLazy.releaseCloneLoad();
    for (let i = 0; i < 120 && envLazy.getCounts().subClicks < 1; i++) await delay(15);
    const lazyCounts = envLazy.getCounts();
    assert.strictEqual(
      lazyCounts.subClicks,
      1,
      '等克隆状态加载完成后应按克隆音色合成并提交 (loaded=' + api.voiceCloneState.loaded + ', voice=' + api.voiceGet() + ', tts=' + lazyCounts.ttsCalls + ', step=' + api.getStepText() + ', msg=' + api.uiMsg.textContent + ')'
    );
    assert.deepStrictEqual(lazyCounts.ttsVoices, [vClone]);
    assert.strictEqual(lazyCounts.origDemoClicks, 0);
    assert.strictEqual(lazyCounts.origAudioFetchCalls, 0);
  } finally {
    envLazy.sb.cleanup();
  }

  for (const change of ['section', 'page', 'prompt']) {
    const env = createOrigSpeakingEnv({ activeVoice: vClone, holdCloneLoad: true, fastTimerCapMs: 120 });
    try {
      const { api, sb, ol } = env;
      const page = change === 'page' ? sb.h('div', { class: 'pclayout--step', text: '1/2' }) : null;
      if (page) sb.doc.body.appendChild(page);
      await api.boot();
      api.setWorkMode('ai');
      api.setAiActionMode('auto');
      api.uiBtn.dispatchEvent({ type: 'click', isTrusted: true });
      assert.strictEqual(api.voiceCloneState.loaded, false, change + ' 切换前应仍在等待音色配置');
      if (page) {
        assert.strictEqual(api.readPageStepInfo(), '1/2');
        page.textContent = '2/2';
        assert.strictEqual(api.readPageStepInfo(), '2/2');
      } else if (change === 'section') {
        const oldHash = sb.win.location.hash;
        sb.win.location.hash = oldHash.replace('/u9g3/', '/u9g4/');
        assert.notStrictEqual(sb.win.location.hash, oldHash);
        sb.win.dispatchEvent({ type: 'hashchange' });
      }
      ol.firstChild.querySelector('.sentencesToRead--html-view-class').textContent = '1. Read the next exercise aloud.';
      env.releaseCloneLoad();
      for (let i = 0; i < 60 && !/已取消本次启动/.test(api.getStepText()); i++) await delay(10);
      assert.match(api.getStepText(), /练习已切换.*已取消本次启动/, change);
      const afterSwitch = env.getCounts();
      assert.deepStrictEqual([afterSwitch.ttsCalls, afterSwitch.origDemoClicks, afterSwitch.subClicks], [0, 0, 0], change);
      assert.strictEqual(api.continuousRunActive, false, change + ' 切换后不能启动连做');
      api.uiBtn.dispatchEvent({ type: 'click', isTrusted: true });
      for (let i = 0; i < 100 && !env.getCounts().ttsCalls; i++) await delay(10);
      assert.deepStrictEqual(env.getCounts().ttsVoices, [vClone], change + ' 在新练习重新点击才能合成');
    } finally { env.sb.cleanup(); }
  }

  const heldRefreshOptions = { fastTimerCapMs: 120 };
  const heldRefresh = createOrigSpeakingEnv(heldRefreshOptions);
  try {
    const { api } = heldRefresh;
    await api.boot();
    await api.refreshVoiceCloneState(true);
    assert.strictEqual(api.voiceGet(), 'en-GB-SoniaNeural');
    api.setWorkMode('ai');
    api.setAiActionMode('auto');
    heldRefresh.setActiveVoice(vClone);
    heldRefreshOptions.holdCloneLoad = true;
    const refresh = api.refreshVoiceCloneState(true);
    api.uiBtn.dispatchEvent({ type: 'click', isTrusted: true });
    assert.strictEqual(api.voiceGet(), 'en-GB-SoniaNeural', '点击时最后确认的仍是免费音色');
    heldRefresh.releaseCloneLoad();
    await refresh;
    assert.strictEqual(api.voiceGet(), vClone);
    for (let i = 0; i < 60 && !/请手动点击开始/.test(api.getStepText()); i++) await delay(10);
    assert.match(api.getStepText(), /克隆音色.*已暂停.*手动点击开始/);
    const oldClick = heldRefresh.getCounts();
    assert.deepStrictEqual([oldClick.ttsCalls, oldClick.origDemoClicks, oldClick.subClicks], [0, 0, 0]);
    api.uiBtn.dispatchEvent({ type: 'click', isTrusted: true });
    for (let i = 0; i < 100 && !heldRefresh.getCounts().subClicks; i++) await delay(10);
    const freshClick = heldRefresh.getCounts();
    assert.deepStrictEqual(freshClick.ttsVoices, [vClone]);
    assert.strictEqual(freshClick.subClicks, 1, api.getStepText());
  } finally { heldRefresh.sb.cleanup(); }

  for (const hasDemo of [true, false]) {
    const options = { activeVoice: vClone, failCloneRead: !hasDemo };
    const env = createOrigSpeakingEnv(options);
    try {
      if (!hasDemo) env.ol.querySelector('[class*="circle-player-wrap"]').remove();
      const { api } = env;
      await api.boot();
      await api.refreshVoiceCloneState(true);
      options.failCloneRead = true;
      await api.refreshVoiceCloneState(true);
      api.setWorkMode('ai');
      api.setAiActionMode('auto');
      api.setAutoNext(false);
      api.uiBtn.dispatchEvent({ type: 'click', isTrusted: true });
      await delay(25);
      assert.strictEqual(api.voiceCloneState.loaded, false);
      assert.match(api.getStepText(), /音色配置读取失败/);
      const counts = env.getCounts();
      assert.deepStrictEqual([counts.origDemoClicks, counts.ttsCalls, counts.subClicks], [0, 0, 0]);
      options.failCloneRead = false;
      api.uiBtn.dispatchEvent({ type: 'click', isTrusted: true });
      for (let i = 0; i < 80 && !env.getCounts().subClicks; i++) await delay(10);
      assert.deepStrictEqual(env.getCounts().ttsVoices, [vClone]);
      assert.strictEqual(env.getCounts().subClicks, 1);
    } finally { env.sb.cleanup(); }
  }

  // 5b) 启用克隆音色时，伪造 sessionStorage.setItem(ARUN, '1') 跑 boot() 不得自动发起付费 TTS
  const envArun = createOrigSpeakingEnv({ activeVoice: vClone });
  try {
    const { sb, api } = envArun;
    sb.localStore.setItem('unipusHelperWorkMode', 'ai');
    sb.localStore.setItem('unipusHelperAiActionMode', 'auto');
    sb.sessionStore.setItem('unipusHelperAutoRun', '1');
    await api.boot();
    for (let i = 0; i < 60 && !/防误扣费保护|手动点击开始/.test(api.uiMsg.textContent); i++) await delay(10);
    const arunCounts = envArun.getCounts();
    assert.strictEqual(arunCounts.ttsCalls, 0, '启用克隆音色时 ARUN 续跑绝不可自动触发百炼 TTS');
    assert.strictEqual(arunCounts.origDemoClicks, 0);
    assert.strictEqual(arunCounts.subClicks, 0);
    assert.match(api.uiMsg.textContent, /防误扣费保护|手动点击开始/);
  } finally {
    envArun.sb.cleanup();
  }

  const changedResume = createOrigSpeakingEnv({ fastTimerCapMs: 100 });
  try {
    const { sb, api, ol, subBtn } = changedResume;
    ol.querySelector('[class*="circle-player-wrap"]').remove();
    subBtn.remove();
    sb.localStore.setItem('unipusHelperWorkMode', 'ai');
    sb.localStore.setItem('unipusHelperAiActionMode', 'auto');
    sb.sessionStore.setItem('unipusHelperAutoRun', '1');
    await api.boot();
    for (let i = 0; i < 60 && !api.continuousRunActive; i++) await delay(10);
    assert.strictEqual(api.continuousRunActive, true, '免费续跑应已开始等待题面');
    assert.strictEqual(api.voiceGet(), 'en-GB-SoniaNeural');
    assert.strictEqual(changedResume.getCounts().ttsCalls, 0);
    changedResume.setActiveVoice(vClone);
    await api.refreshVoiceCloneState(true);
    assert.strictEqual(api.voiceGet(), vClone);
    sb.doc.body.appendChild(subBtn);
    for (let i = 0; i < 80 && api.continuousRunActive; i++) await delay(10);
    assert.strictEqual(api.continuousRunActive, false, '续跑发现音色切到克隆后应暂停');
    assert.match(api.getStepText(), /克隆音色.*已暂停.*手动点击开始/);
    const paused = changedResume.getCounts();
    assert.deepStrictEqual([paused.ttsCalls, paused.origDemoClicks, paused.subClicks], [0, 0, 0]);
    api.uiBtn.dispatchEvent({ type: 'click', isTrusted: true });
    for (let i = 0; i < 100 && !changedResume.getCounts().subClicks; i++) await delay(10);
    const restarted = changedResume.getCounts();
    assert.deepStrictEqual(restarted.ttsVoices, [vClone], '重新点击后可使用已选中的克隆音色');
    assert.strictEqual(restarted.subClicks, 1, api.getStepText());
  } finally { changedResume.sb.cleanup(); }

  const failedResume = createOrigSpeakingEnv({ activeVoice: vClone, failCloneRead: true });
  try {
    failedResume.sb.localStore.setItem('unipusHelperWorkMode', 'ai');
    failedResume.sb.localStore.setItem('unipusHelperAiActionMode', 'auto');
    failedResume.sb.sessionStore.setItem('unipusHelperAutoRun', '1');
    await failedResume.api.boot();
    for (let i = 0; i < 60 && !/音色配置读取失败/.test(failedResume.api.getStepText()); i++) await delay(10);
    const counts = failedResume.getCounts();
    assert.deepStrictEqual([counts.ttsCalls, counts.origDemoClicks, counts.subClicks], [0, 0, 0]);
    assert.match(failedResume.api.getStepText(), /音色配置读取失败/);
  } finally { failedResume.sb.cleanup(); }
});

test('110.exercise_privacy_material_and_cloze: 私密字段、材料范围和各组词库', async () => {
  const result = { blanks: [{ blank: 2, letter: 'A' }, { blank: 1, letter: 'A' }] };
  const chatRequests = [];
  const sb = mediaReviewSandbox(msg => {
    if (msg.type === 'GET_SUBMIT_RECEIPT') return { ok: true, receipts: [] };
    if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sb.ctx)) };
    if (msg.type === 'AI_CHAT') {
      chatRequests.push(msg);
      return { ok: true, structured: result };
    }
    return { ok: true };
  });
  try {
    const { api, doc, h } = sb;
    const input = h('input', { type: 'text', rect: { width: 140, height: 28 } });
    const secret = h('input', { type: 'password', value: 'offline-private-fixture' });
    const dialog = h('div', { role: 'dialog' }, [secret]);
    const exercise = h('main', {}, [h('div', { text: 'Fill in the valid input.' }), input]);
    doc.body.appendChild(exercise);
    doc.body.appendChild(dialog);
    let clicks = 0;
    const submit = h('button', { type: 'button', text: '提 交', rect: { left: 250, top: 320, width: 90, height: 30 } });
    submit.addEventListener('click', () => { clicks++; });
    doc.body.appendChild(submit);
    await api.boot();
    const generic = api.extractPageForAi('generic_exercise');
    assert.strictEqual(generic.controls.length, 1);
    assert.doesNotMatch(JSON.stringify(generic), /offline-private-fixture/);
    const noChange = { structured: { actions: [{ op: 'click', id: generic.controls[0].id }] } };
    assert.strictEqual(await api.applyAiResultToPage('generic_exercise', noChange, true), false);
    assert.strictEqual(clicks, 0);
    exercise.remove();
    dialog.remove();
    submit.remove();

    const group = (phrase, words) => h('div', { class: 'banked-cloze' }, [
      h('p', { class: 'bc-passage' }, [phrase, h('input', { class: 'bc-input', type: 'text' })]),
      h('ul', { class: 'bc-options' }, words.map(word => h('li', { text: word })))
    ]);
    const cloze = h('main', {}, [group('First passage about fruit. ', ['A. apples', 'B. pears']),
      group('Second passage about tools. ', ['A. pliers', 'B. hammer'])]);
    doc.body.appendChild(cloze);
    const payload = api.extractPageForAi('banked_cloze');
    assert.deepStrictEqual(plain(payload.clozeGroups.map(g => g.blankIndices)), [[1], [2]]);
    assert.match(payload.clozeGroups[0].passage, /First passage.*\(1\)/);
    assert.match(payload.clozeGroups[1].passage, /Second passage.*\(2\)/);
    const { exportsObj: bg } = loadBackgroundSandbox();
    const prompt = JSON.stringify(bg.buildAiMessages('banked_cloze', payload));
    assert.match(prompt, /本组空号】1.*apples.*本组空号】2.*pliers/);
    assert.deepStrictEqual(plain(bg.inspectAnswerCompleteness(result, 'banked_cloze', payload)), []);
    const wrongBank = { blanks: [{ blank: 1, letter: 'A', word: 'pliers' }, { blank: 2, letter: 'A' }] };
    assert.ok(bg.inspectAnswerCompleteness(wrongBank, 'banked_cloze', payload).length);
    assert.ok(await api.runAiAssist('banked_cloze', { autoAction: null }));
    const clozeRequests = chatRequests.filter(req => req.taskType === 'banked_cloze');
    assert.strictEqual(clozeRequests.length, 1);
    assert.strictEqual(clozeRequests[0].payload.clozeGroups.length, 2);
    assert.strictEqual(await api.applyBankedCloze({ structured: result }), 2);
    assert.deepStrictEqual(cloze.querySelectorAll('input').map(node => node.value), ['apples', 'pliers']);
    cloze.remove();

    const stale = h('div', { class: 'transcript', text: 'Different audio material from the previous exercise.' });
    const media = h('audio', { src: 'https://ucontent.unipus.cn/test-fixtures/current-audio.mp3' });
    const diagram = h('svg', { role: 'img', 'aria-label': 'Figure 1', rect: { width: 260, height: 100 } });
    mountMediaReviewExercise(sb, [media, diagram], []);
    doc.body.appendChild(stale);
    const scoped = api.extractPageForAi('objective_choice');
    assert.strictEqual(scoped.materialStatus.listening, 'missing');
    assert.strictEqual(scoped.materialStatus.images, 'missing');
    assert.doesNotMatch(JSON.stringify(scoped), /previous exercise/);
  } finally { sb.cleanup(); }
});

test('111.ai_reference_and_short_answer_write_confirmation: 参考生成与作答独立，写入后回读', async () => {
  const requests = [];
  const sb = mediaReviewSandbox(msg => {
    if (msg.type === 'AI_CHAT') return new Promise(resolve => requests.push({ request: msg, resolve }));
    if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sb.ctx)) };
    return { ok: true, receipts: [] };
  });
  const waitForRequests = async (count) => {
    for (let i = 0; requests.length < count && i < 80; i++) await delay(5);
    assert.ok(requests.length >= count, '独立操作有自己的 AI 请求');
  };
  try {
    const { api, doc, h } = sb;
    const main = h('main', { class: 'pclayout--main' }, [
      h('div', { class: 'writing--question', text: 'Explain your choice in one sentence.' }),
      h('textarea', { class: 'writing--textarea', rect: { width: 200, height: 70 } })
    ]);
    doc.body.appendChild(main);
    const textarea = main.querySelector('textarea');
    let submits = 0;
    const submit = h('button', { type: 'button', text: '提 交', rect: { left: 220, top: 350, width: 90, height: 34 } });
    submit.addEventListener('click', () => { submits++; });
    doc.body.appendChild(submit);
    await api.boot();
    await api.refreshAiConfigState(true);
    const reference = api.runAiAssist('short_answer', { autoAction: null });
    await waitForRequests(1);
    const apply = api.runAiAssist('short_answer', { autoAction: 'fill', fromMainBtn: true });
    await waitForRequests(2);
    const answer = { ok: true, structured: { drafts: [{ index: 1, draft: 'This draft was chosen by the writer.' }] } };
    requests[0].resolve(answer);
    requests[1].resolve(answer);
    await Promise.all([reference, apply]);
    assert.strictEqual(textarea.value, answer.structured.drafts[0].draft, '填入操作必须实际写入，而不是复用参考流程直接报成功');
    textarea.addEventListener('input', () => { textarea.value = ''; });
    textarea.value = '';
    assert.strictEqual(await api.applyAiResultToPage('short_answer', answer, true), false);
    assert.strictEqual(textarea.value, '');
    assert.strictEqual(submits, 0, '受控输入框丢失写入时不能提交');
  } finally { sb.cleanup(); }
});

test('113.submission_rechecks_answer_targets: 分组空、下拉实际选项和简答旧值', async () => {
  const sb = mediaReviewSandbox(msg => {
    if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sb.ctx)) };
    return { ok: true, receipts: [] };
  });
  try {
    const { api, doc, h } = sb;
    const main = h('main', { class: 'pclayout--main' });
    const submit = h('button', { type: 'button', text: '提 交', rect: { left: 220, top: 350, width: 90, height: 34 } });
    let clicks = 0;
    submit.addEventListener('click', () => { clicks++; });
    doc.body.appendChild(main);
    doc.body.appendChild(submit);
    await api.boot();
    const group = (prompt, words, attrs) => h('div', { class: 'banked-cloze' }, [
      h('p', { class: 'bc-passage' }, [prompt, h('input', attrs)]),
      h('ul', { class: 'bc-options' }, words.map(word => h('li', { text: word })))
    ]);
    for (const attrs of [{ type: 'text' }, { class: 'bc-input', type: 'text' }]) {
      main.appendChild(group('Choose fruit. ', ['A. apples', 'B. pears'], attrs));
      main.appendChild(group('Choose a tool. ', ['A. pliers', 'B. hammer'], { type: 'text' }));
      const payload = api.extractPageForAi('banked_cloze');
      assert.strictEqual(payload.blankCount, 2);
      assert.deepStrictEqual(plain(payload.clozeGroups.map(g => g.blankIndices)), [[1], [2]]);
      const firstOnly = { structured: { blanks: [{ blank: 1, letter: 'A' }] } };
      assert.strictEqual(await api.applyAiResultToPage('banked_cloze', firstOnly, true), false);
      assert.strictEqual(clicks, 0);
      const complete = { structured: { blanks: [{ blank: 1, letter: 'A' }, { blank: 2, letter: 'A' }] } };
      assert.strictEqual(await api.applyBankedCloze(complete), 2);
      assert.deepStrictEqual(main.querySelectorAll('input').map(el => el.value), ['apples', 'pliers']);
      main.innerHTML = '';
    }

    const label = h('span', { class: 'Select-value-label', text: '请选择' });
    const control = h('div', { class: 'Select-control' }, [label]);
    const select = h('div', { class: 'Select dropdown-select is-open' }, [control]);
    const menu = h('div', { class: 'Select-menu-outer' });
    let accepted = 'plums';
    for (const text of ['apples', 'pears', 'plums']) {
      const option = h('div', { class: 'Select-option', role: 'option', text });
      option.addEventListener('click', () => { label.textContent = accepted; });
      menu.appendChild(option);
    }
    select.appendChild(menu);
    main.appendChild(h('div', { class: 'question-item' }, [h('span', { text: 'Choose pears.' }), select]));
    const chooseB = { structured: { answers: [{ index: 1, choice: 'B' }] } };
    assert.strictEqual(await api.applyAiResultToPage('objective_choice', chooseB, true), false);
    assert.strictEqual(label.textContent, 'plums');
    assert.strictEqual(clicks, 0);
    accepted = 'pears';
    assert.strictEqual(await api.applyObjectiveChoice(chooseB), 1);
    assert.strictEqual(label.textContent, 'pears');
    label.textContent = '请选择';
    accepted = 'B';
    assert.strictEqual(await api.applyObjectiveChoice(chooseB), 1, '唯一对应 B 的字母回显可核对');
    const opts = menu.querySelectorAll('[role="option"]');
    opts[0].textContent = 'B';
    assert.strictEqual(await api.applyObjectiveChoice(chooseB), 0, 'B 同时也是其他选项的正文时不能确认');
    opts[0].textContent = 'A. pears';
    opts[1].textContent = 'B. pears';
    accepted = 'pears';
    label.textContent = '请选择';
    assert.strictEqual(await api.applyObjectiveChoice(chooseB), 0, '重复选项的纯文案回显不能确认');
    accepted = 'B. pears';
    assert.strictEqual(await api.applyObjectiveChoice(chooseB), 1, '带唯一字母和完整文案的回显可以确认');
    opts[0].textContent = 'US';
    opts[1].textContent = 'us';
    label.textContent = '请选择';
    accepted = 'Us';
    assert.strictEqual(await api.applyObjectiveChoice(chooseB), 0, '归一化成两个选项时不能确认');
    accepted = 'us';
    assert.strictEqual(await api.applyObjectiveChoice(chooseB), 1, '区分大小写后唯一命中');
    opts[1].textContent = 'Sam’s pear';
    label.textContent = '请选择';
    accepted = "Sam's\u00a0pear";
    assert.strictEqual(await api.applyObjectiveChoice(chooseB), 1, '弯引号及不换行空格可唯一映射到目标');
    main.innerHTML = '';

    const fields = ['First', 'Second'].map(prompt => {
      const field = h('textarea', { class: 'writing--textarea', rect: { width: 200, height: 70 } });
      main.appendChild(h('div', {}, [h('div', { class: 'writing--question', text: prompt }), field]));
      return field;
    });
    fields[0].value = 'Previous saved draft';
    let rejectFirstWrite = true;
    fields[0].addEventListener('input', () => { if (rejectFirstWrite) fields[0].value = 'Previous saved draft'; });
    const drafts = { structured: { drafts: [{ index: 1, draft: 'First updated answer' }, { index: 2, draft: 'Second updated answer' }] } };
    assert.strictEqual(await api.applyAiResultToPage('short_answer', drafts, true), false);
    assert.deepStrictEqual(fields.map(field => field.value), ['Previous saved draft', 'Second updated answer']);
    assert.strictEqual(clicks, 0, '旧值回弹后，即使另一题写入成功也不能点击提交');
    rejectFirstWrite = false;
    fields[1].value = '';
    let restoreOnSecond = true;
    fields[1].addEventListener('input', () => { if (restoreOnSecond) fields[0].value = 'Earlier answer restored'; });
    assert.strictEqual(await api.applyAiResultToPage('short_answer', drafts, true), false);
    assert.deepStrictEqual(fields.map(field => field.value), ['Earlier answer restored', 'Second updated answer']);
    assert.strictEqual(clicks, 0, '第二题输入时第一题才回弹，同样应暂停提交');
    restoreOnSecond = false;
    let scrolledToSubmit = false;
    submit.scrollIntoView = () => { scrolledToSubmit = true; fields[0].value = 'Restored immediately before click'; };
    assert.strictEqual(await api.applyAiResultToPage('short_answer', drafts, true), false);
    assert.ok(scrolledToSubmit);
    assert.strictEqual(clicks, 0, '最终点击前控件才回弹也应暂停');
  } finally { sb.cleanup(); }
});

test('108.multiselect_rejects_entire_invalid_answer: 多选含非法项时不勾选也不提交', async () => {
  const sb = loadContentSandbox({ fastTimers: true });
  try {
    const { api, doc, h } = sb;
    const boxes = [];
    const labels = ['Well-known', 'Beta', 'Gamma', 'Delta'].map((text, i) => {
      const box = h('input', { type: 'checkbox' });
      box.checked = false;
      boxes.push(box);
      box.addEventListener('click', () => { box.checked = !box.checked; });
      const label = h('label', {}, [box, ' ' + String.fromCharCode(65 + i) + '. ' + text]);
      label.addEventListener('click', (event) => { if (event.target !== box) box.checked = !box.checked; });
      return label;
    });
    doc.body.appendChild(h('div', { class: 'questions--question' }, [
      h('div', { text: '1. Select two valid factors.' }), h('div', { class: 'multi-choice--options' }, labels)
    ]));
    let submits = 0;
    const button = h('button', { type: 'button', text: '提 交', rect: { left: 200, top: 420, width: 80, height: 32 } });
    button.addEventListener('click', () => { submits++; });
    doc.body.appendChild(button);
    await api.boot();
    const structured = choice => ({ structured: { answers: [{ index: 1, choice }] }, rawText: '1. A' });
    for (const result of ['A,Z', 'A,I', ['A', 'not-a-choice']].map(structured).concat({ rawText: '1. A,Z' })) {
      assert.strictEqual(await api.applyObjectiveChoice(result), 0);
      assert.strictEqual(await api.applyAiResultToPage('objective_choice', result, true), false);
      assert.deepStrictEqual(boxes.map(box => box.checked), [false, false, false, false]);
    }
    assert.strictEqual(submits, 0);
    for (const result of ['A,C', 'A+C', 'A|C', 'A-C', '(A)+(C)', 'A. Well-known, C. Gamma', ['A', 'C']].map(structured).concat({ rawText: '1. A,C' })) {
      boxes.forEach(box => { box.checked = false; });
      assert.strictEqual(await api.applyObjectiveChoice(result), 1);
      assert.deepStrictEqual(boxes.map(box => box.checked), [true, false, true, false]);
    }
  } finally { sb.cleanup(); }
});

test('117.generic_completion_and_live_answers: 通用题重扫失败、漏题和晚变更拦截提交', async () => {
  const rounds = {
    reason: { ok: true, structured: { unsolvableReason: '缺少作答项', done: false, actions: [] } },
    error: { ok: false, err: '暂时无法连接模型' },
    empty: { ok: true, structured: { done: false, actions: [] } },
    truncated: { ok: true, truncated: true, structured: { done: true, actions: [] } },
    review: { ok: true, completenessIssues: ['仍有答案待核对'], structured: { done: true, actions: [] } },
    finished: { ok: true, structured: { done: true, actions: [] } }
  };
  for (const scenario of ['first-reason', ...Object.keys(rounds), 'disappeared', 'submit-change', 'confirm-change']) {
    let requests = 0;
    const sb = mediaReviewSandbox(msg => {
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sb.ctx)) };
      if (msg.type === 'AI_CHAT') { requests++; return rounds[scenario]; }
      return { ok: true, receipts: [] };
    });
    try {
      const { api, doc, h } = sb;
      const input = h('input', { type: 'text', rect: { width: 130, height: 28 } });
      const main = h('main', { id: 'main-top' }, [h('p', {}, ['First answer ', input])]);
      if (scenario === 'disappeared') {
        const second = h('p', {}, ['Second required answer ', h('input', { type: 'text', rect: { width: 130, height: 28 } })]);
        main.appendChild(second);
        input.addEventListener('input', () => { second.hidden = true; });
      }
      let submitClicks = 0;
      let confirmClicks = 0;
      const submit = h('button', { type: 'button', text: '提交', rect: { width: 90, height: 28 } });
      const confirm = h('button', { type: 'button', text: '确定' });
      const dialog = h('div', { class: 'ant-modal' }, [h('p', { text: '确认提交本次练习？' }), confirm]);
      submit.addEventListener('click', () => { submitClicks++; doc.body.appendChild(dialog); });
      confirm.addEventListener('click', () => { confirmClicks++; dialog.remove(); });
      if (scenario === 'submit-change') submit.scrollIntoView = () => { input.value = 'Previous value'; };
      if (scenario === 'confirm-change') confirm.scrollIntoView = () => { input.value = 'Previous value'; };
      doc.body.appendChild(main);
      doc.body.appendChild(submit);
      await api.boot();
      await api.refreshAiConfigState(true);
      const controls = api.extractPageForAi('generic_exercise').controls;
      const structured = { done: !rounds[scenario], actions: [{ op: 'type', id: controls[0].id, value: 'Answer one' }] };
      if (scenario === 'first-reason') structured.unsolvableReason = '缺少素材';
      await api.applyAiResultToPage('generic_exercise', { structured }, true);
      assert.strictEqual(requests, rounds[scenario] ? 1 : 0, scenario);
      assert.strictEqual(submitClicks, ['finished', 'confirm-change'].includes(scenario) ? 1 : 0, scenario);
      assert.strictEqual(confirmClicks, scenario === 'finished' ? 1 : 0, scenario);
      if (scenario === 'first-reason') assert.strictEqual(input.value, '');
    } finally { sb.cleanup(); }
  }
});

test('116.answer_account_identity: 同一题面切换账号时暂停写入、提交和确认', async () => {
  for (const changeAt of ['write', 'submit', 'confirm']) {
    const sb = mediaReviewSandbox(msg => {
      if (msg.type === 'EVAL') return { ok: true, value: String(vm.runInContext(msg.expr, sb.ctx)) };
      return { ok: true, receipts: [] };
    });
    try {
      const { api, doc, h, localStore } = sb;
      const switchAccount = () => { localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_new' })); };
      localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_old' }));
      const first = h('textarea', { class: 'writing--textarea' });
      const second = h('textarea', { class: 'writing--textarea' });
      const main = h('main', { id: 'main-top' }, [
        h('div', {}, [h('div', { class: 'writing--question', text: 'First question.' }), first]),
        h('div', {}, [h('div', { class: 'writing--question', text: 'Second question.' }), second])
      ]);
      const submit = h('button', { type: 'button', text: '提交' });
      const confirm = h('button', { type: 'button', text: '确定' });
      const dialog = h('div', { class: 'ant-modal' }, [h('p', { text: '确认提交本次练习？' }), confirm]);
      let submitClicks = 0;
      let confirmClicks = 0;
      submit.addEventListener('click', () => { submitClicks++; doc.body.appendChild(dialog); });
      confirm.addEventListener('click', () => { confirmClicks++; });
      if (changeAt === 'write') first.addEventListener('input', switchAccount);
      if (changeAt === 'submit') submit.scrollIntoView = switchAccount;
      if (changeAt === 'confirm') confirm.scrollIntoView = switchAccount;
      doc.body.appendChild(main);
      doc.body.appendChild(submit);
      await api.boot();
      assert.strictEqual(api.getActiveChatAccountSig(), 'uid:stu_old');
      assert.strictEqual(await api.applyAiResultToPage('short_answer', {
        structured: { drafts: [{ index: 1, draft: 'First written answer.' }, { index: 2, draft: 'Second written answer.' }] }
      }, true), false);
      assert.strictEqual(api.getActiveChatAccountSig(), 'uid:stu_new');
      assert.deepStrictEqual([submitClicks, confirmClicks], [changeAt === 'confirm' ? 1 : 0, 0]);
      if (changeAt === 'write') assert.strictEqual(second.value, '');
      assert.match(api.getStepText(), /课程账号已切换/);
    } finally { sb.cleanup(); }
  }

  const sb = loadContentSandbox({ fastTimers: true });
  try {
    const { api, doc, h, localStore, win } = sb;
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_old' }));
    const next = h('button', { type: 'button', text: '下一页', rect: { left: 200, top: 500, width: 64, height: 28 } });
    const step = h('div', { class: 'pclayout--step', text: '1/2' });
    doc.body.appendChild(h('main', { id: 'main-top' }, [step, h('textarea', { class: 'writing--textarea' }), next]));
    let flips = 0;
    next.scrollIntoView = () => { localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_new' })); };
    next.addEventListener('click', () => { flips++; step.textContent = '2/2'; });
    await api.boot();
    const initialHash = win.location.hash;
    const account = api.getActiveChatAccountSig();
    assert.strictEqual(await api.navigateExerciseToPage(2, () => api.getActiveChatAccountSig() === account), false);
    assert.strictEqual(api.getActiveChatAccountSig(), 'uid:stu_new');
    assert.strictEqual(win.location.hash, initialHash);
    assert.strictEqual(flips, 0);
  } finally { sb.cleanup(); }
});

test('114.objective_choice_rechecks_selected_options: 单选和复选在提交与确认前核对具体选项', async () => {
  const hash = '#/course-v1:Test+Choice+2026/courseware/u1/u1g1/p_1';
  for (const type of ['radio', 'checkbox']) {
    for (const scenario of ['submit', 'confirm', 'unchanged']) {
      let confirmClicks = 0;
      const sb = mediaReviewSandbox(msg => {
        if (msg.type === 'GET_SUBMIT_RECEIPT') {
          return { ok: true, receipts: confirmClicks ? [mockFinalSubmitReceipt(msg.t, { path: '/course/api/submit/u1g1' })] : [] };
        }
        return { ok: true };
      }, { hash });
      try {
        const { api, doc, h } = sb;
        const multi = type === 'checkbox';
        const target = multi ? 'AC' : 'A';
        const other = multi ? 'BC' : 'B';
        const optionBox = h('div', { class: multi ? 'multi-choice--options' : 'single-choice--options' });
        const renderOptions = (checked = '') => {
          optionBox.innerHTML = '';
          const fields = [];
          for (const letter of 'ABCD') {
            const input = h('input', { type, name: 'answer' });
            input.checked = checked.includes(letter);
            fields.push(input);
            const choose = () => {
              if (multi) input.checked = !input.checked;
              else fields.forEach(field => { field.checked = field === input; });
            };
            input.addEventListener('click', choose);
            const label = h('label', {}, [input, letter + '. Option ' + letter]);
            label.addEventListener('click', event => { if (event.target !== input) choose(); });
            optionBox.appendChild(label);
          }
        };
        const selection = () => optionBox.querySelectorAll('input').map((el, i) => el.checked ? 'ABCD'[i] : '').join('');
        renderOptions(scenario === 'unchanged' ? target : '');
        doc.body.appendChild(h('div', { class: 'questions--question' }, [h('p', { text: '1. Select the answer.' }), optionBox]));
        const submit = h('button', { type: 'button', text: '提交' });
        const confirm = h('button', { type: 'button', text: '确定' });
        const dialog = h('div', { class: 'ant-modal' }, [h('p', { text: '确认提交本次练习？' }), confirm]);
        let submitClicks = 0;
        let beforeChange;
        const change = () => { beforeChange = selection(); renderOptions(other); };
        submit.addEventListener('click', () => { submitClicks++; doc.body.appendChild(dialog); });
        confirm.addEventListener('click', () => { confirmClicks++; dialog.remove(); });
        if (scenario === 'submit') submit.scrollIntoView = change;
        if (scenario === 'confirm') confirm.scrollIntoView = change;
        if (scenario === 'unchanged') submit.scrollIntoView = () => { renderOptions(selection()); };
        doc.body.appendChild(submit);
        await api.boot();
        const result = await api.applyAiResultToPage('objective_choice', {
          structured: { answers: [{ index: 1, choice: target }] }
        }, true);
        if (scenario === 'unchanged') {
          assert.strictEqual(result, true);
          assert.deepStrictEqual([submitClicks, confirmClicks, selection()], [1, 1, target]);
        } else {
          assert.strictEqual(result, false);
          assert.deepStrictEqual([submitClicks, confirmClicks, beforeChange, selection()], [
            scenario === 'submit' ? 0 : 1, 0, target, other
          ]);
          assert.match(api.getStepText(), /已填答案发生变化/);
        }
      } finally { sb.cleanup(); }
    }
  }
});

test('105.archive_migration_and_failed_permission_change: 保全其他账号的旧记录并核对清理与授权结果', async () => {
  const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  const sig = 'svc:' + 'a'.repeat(64);
  const config = { ok: true, configured: true, hostGranted: true, model: 'gpt-4o-mini', serviceSig: sig, configStamp: '105' };
  const bg = loadBackgroundSandbox();
  const pending = [];
  const sb = loadContentSandbox({ onRuntimeMessage: (msg) => {
    if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
    if (msg.type === 'GET_AI_CONFIG') return config;
    if (msg.type === 'LOAD_ARCHIVE_DATA') return new Promise(resolve => bg.listeners.onMessage(msg, {
      id: 'ext-test-id', url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html', frameId: 0,
      tab: { id: 105, url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' }
    }, resolve));
    if (msg.type === 'SAVE_ARCHIVE_DATA' && msg.clear) return new Promise(resolve => pending.push({ bucket: msg.bucket, resolve }));
    if (msg.type === 'SAVE_ARCHIVE_DATA' && msg.bucket === 'chat') return bg.exportsObj.saveArchiveBucket('chat', msg.items, { epoch: msg.epoch });
    return { ok: true, epoch: 1 };
  } });
  try {
    const key = 'unipusHelperAiChat_v1';
    sb.localStore.setItem('userInfo', JSON.stringify({ userId: 'studentB' }));
    sb.localStore.setItem(key, JSON.stringify(['A', 'B'].map(id => ({
      id: 'old-tab-message-1', role: 'user', content: 'offline-' + id, ts: Date.now(), accountSig: 'uid:student' + id, serviceSig: sig
    }))));
    await sb.api.boot();
    sb.api.hydrateAiChatHistory(true);
    await pause(30);
    assert.strictEqual(sb.localStore.getItem(key), null);
    const archived = await bg.exportsObj.loadArchiveBucket('chat');
    assert.deepStrictEqual([...new Set(archived.map(x => x.accountSig))].sort(), ['uid:studentA', 'uid:studentB']);
    assert.ok(sb.api.aiChatMessages.every(x => x.accountSig === 'uid:studentB'), '保存时迁移两个账号，界面只显示当前账号');

    const shadow = sb.api.uiBox._shadow;
    shadow.querySelector('.uh-reset-data-btn').click();
    shadow.querySelector('#uh-clear-data-modal').close('confirm');
    assert.match(sb.api.uiMsg.textContent, /正在确认/);
    assert.deepStrictEqual(pending.map(x => x.bucket).sort(), ['chat', 'logs']);
    pending.find(x => x.bucket === 'chat').resolve({ ok: true, epoch: 2 });
    await pause(15);
    assert.match(sb.api.uiMsg.textContent, /正在确认/, '只收到聊天响应时仍不能报全部清理成功');
    pending.find(x => x.bucket === 'logs').resolve({ ok: false, err: 'offline-write-failure' });
    await pause(15);
    assert.match(sb.api.uiMsg.textContent, /日志归档清理未确认/);
  } finally { sb.cleanup(); }

  const requested = [];
  const removed = [];
  const oldOrigin = 'https://api.openai.com/*';
  const newOrigin = 'https://chat.audit.example/*';
  const settings = loadAiSettingsSandbox({
    grantedOrigins: [oldOrigin],
    onPermissionRequest: async (p) => { requested.push(...p.origins); return true; },
    onPermissionRemove: (p) => { removed.push(...p.origins); return true; },
    onRuntimeMessage: async (msg) => {
      if (msg.type === 'GET_THEME_PREF') return { ok: true, theme: 'light' };
      if (msg.type === 'GET_AI_CONFIG') return { ...config, baseUrl: 'https://api.openai.com/v1', keyMask: 'sk-****2222', revision: 1 };
      if (msg.type === 'SET_AI_CONFIG') return { ok: false, code: 'CONFIG_CONFLICT', currentRevision: 2, err: '配置已被修改' };
      return { ok: true };
    }
  });
  await pause(25);
  const form = settings.elements;
  form.inputBaseUrl.value = 'https://chat.audit.example/v1';
  form.inputBaseUrl.dispatchEvent({ type: 'input' });
  form.inputApiKey.value = 'sk-offline-new-origin';
  form.inputApiKey.dispatchEvent({ type: 'input' });
  form.btnSave.click();
  await pause(45);
  assert.ok(requested.includes(newOrigin));
  assert.deepStrictEqual(removed, [newOrigin], '失败后只撤回这次新增且没有在用的授权');
  assert.match(form.statusBox.textContent, /冲突/);
});

test('106.speaking_write_scope_and_resume: 停止合并重试，刷新后重新检查低分前页', async () => {
  let mergeAttempts = 0;
  let switchAccountBeforeWrite = false;
  let delayedWriteResult;
  const sb = loadContentSandbox({ fastTimers: true, onRuntimeMessage: async (msg) => {
    if (msg.type === 'GET_ONBOARD_STATE') return { ok: true, ack: true, guide: true };
    if (msg.type === 'EVAL' && String(msg.expr).includes('batchWrites')) {
      mergeAttempts++;
      if (switchAccountBeforeWrite) {
        sb.localStore.setItem('userInfo', JSON.stringify({ userId: 'otherStudent' }));
        const value = String(vm.runInContext(msg.expr, sb.ctx));
        delayedWriteResult = JSON.parse(value);
        return { ok: true, value };
      }
      sb.api.setAbortedForTest(true);
      sb.win.location.hash = '#/course-v1:Test+T1+2025/u1/u1g2/p_1';
      return { ok: true, value: '{"ok":false,"reason":"no-props"}' };
    }
    return { ok: false };
  } });
  try {
    const { api, localStore, win } = sb;
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu1' }));
    await api.boot();
    const result = { total: 87, accuracy: 87, fluency: 87, completeness: 100, details: [] };
    const batch = [{
      results: [result], audioUrls: ['https://example.test/offline.wav'], meta: { pageKey: 'p_1', compKey: 'c_1', baseOffset: 0 }
    }];
    assert.strictEqual(await api.injectMultiPageSpeakingBatch(batch), false);
    assert.strictEqual(mergeAttempts, 1, '停止并切节后不再执行第二次写入');

    api.setAbortedForTest(false);
    switchAccountBeforeWrite = true;
    assert.strictEqual(await api.injectMultiPageSpeakingBatch(batch), false);
    assert.strictEqual(delayedWriteResult.reason, 'page-changed', '已排队的实际写入在同路由换账号后必须直接停止');
    localStore.setItem('userInfo', JSON.stringify({ userId: 'stu1' }));
    api.setWorkMode('ai');
    api.setAiActionMode('auto');
    localStore.setItem('unipusHelperRetryMin', '90');
    win.location.hash = '#/course-v1:Test+T1+2025/u1/u1g2/p_2';
    const stateKey = 'course-v1:Test+T1+2025-stu1-userstate.u1g2';
    const draft = score => ({ p_1: { c_1: [{ recordUrl: 'https://example.test/offline.wav', score }] } });
    localStore.setItem(stateKey, JSON.stringify(draft(82)));
    assert.deepStrictEqual(plain((await api.probeMultiPagePrevDone(1)).missingPages), [1]);
    localStore.setItem(stateKey, JSON.stringify(draft(93)));
    assert.deepStrictEqual(plain((await api.probeMultiPagePrevDone(1)).missingPages), []);
    localStore.setItem(stateKey, JSON.stringify({ __EXTEND_DATA__: { __SUMMARY__: {
      indexMap: { p_1: { c_1: 0 }, p_2: { c_1: 1 } },
      answerList: { 0: { isDone: true, recordUrl: 'https://example.test/offline.wav', specific_scores: { total: 0.82 } } }
    } } }));
    assert.deepStrictEqual(plain((await api.probeMultiPagePrevDone(1)).missingPages), [1], '索引明确归属前页的低分摘要也应重新核对');
  } finally { sb.cleanup(); }
});

test('98.autosave_outcome_before_advancing: 有未决保存、迟到错误或页面切换时不得确认已保存', async () => {
  for (const outcome of ['success', 'http500', 'network-error', 'stuck', 'changed-page', 'other-group', 'other-page', 'only-other-page']) {
    const bg = loadBackgroundSandbox();
    const pageUrl = 'https://ucontent.unipus.cn/_utalk2_default/pc.html';
    const sender = { id: 'ext-test-id', url: pageUrl, frameId: 0, tab: { id: 17, url: pageUrl } };
    const request = { tabId: 17, type: 'xmlhttprequest', method: 'POST', requestId: 'save-one',
      url: 'https://ucontent.unipus.cn/course/api/save/u1g1' };
    const second = { ...request, requestId: 'save-two', url: outcome === 'other-group' ? request.url.replace('u1g1', 'u1g2') : request.url };
    if (outcome === 'other-page' || outcome === 'only-other-page') second.url += '/p_2';
    if (outcome === 'only-other-page') request.url += '?page_id=p_2';
    let polls = 0;
    const sb = loadContentSandbox({ fastTimers: true, onRuntimeMessage: async (msg) => {
      if (msg.type !== 'GET_SUBMIT_RECEIPT') return { ok: true, ack: true, guide: true };
      assert.strictEqual(msg.includeSaves, true);
      polls++;
      if (polls === 1) {
        for (const req of [request, second]) bg.listeners.onBeforeRequest({ ...req, timeStamp: msg.t });
        bg.listeners.onCompleted({ ...request, statusCode: 200 });
      } else if (polls === 3) {
        if (outcome === 'changed-page') sb.win.location.hash = sb.win.location.hash.replace('/p_1', '/p_2');
        if (outcome === 'network-error') bg.listeners.onErrorOccurred({ ...second, error: 'net::ERR_FAILED' });
        if (['success', 'http500'].includes(outcome)) bg.listeners.onCompleted({ ...second, statusCode: outcome === 'success' ? 200 : 500 });
      }
      return new Promise(resolve => bg.listeners.onMessage(msg, sender, resolve));
    } });
    try {
      const { api, doc, h, localStore } = sb;
      localStore.setItem('userInfo', JSON.stringify({ userId: 'stu1' }));
      await api.boot();
      doc.body.appendChild(h('textarea', { class: 'writing--textarea', value: 'new draft' }));
      const preDraftSnap = api.captureAutoSavedDraftSnapshot();
      const fillStartTs = Date.now();
      localStore.setItem('course-v1:Test+T1+2025-stu1-userstate.u1g1', JSON.stringify({ p_1: { c_1: 'new draft' } }));
      const saved = await api.submitAiPage(null, 'short_answer', { expectedCount: 1, appliedCount: 1, preDraftSnap, fillStartTs });
      const confirmed = ['success', 'other-group', 'other-page'].includes(outcome);
      assert.strictEqual(saved, confirmed, outcome + ' ' + api.getStepText());
      assert.strictEqual(!!localStore.getItem('unipusHelperLastSubmitMap'), confirmed);
      if (!['other-group', 'other-page'].includes(outcome)) assert.ok(polls >= 3, outcome);
    } finally { sb.cleanup(); }
  }
});

test('99.clear_ai_permissions_with_unknown_clone: 克隆连接读取失败时保留可能共用的授权并清空主 AI', async () => {
  const shared = ['https://ws-test.cn-beijing.maas.aliyuncs.com/*', 'https://*.aliyuncs.com/*'];
  const primary = 'https://ai.example.org/*';
  const revoked = [];
  let clears = 0;
  let cloneKnown = false;
  const sb = loadAiSettingsSandbox({
    grantedOrigins: [...shared, primary],
    onPermissionRemove: (p) => { revoked.push(...p.origins); },
    onRuntimeMessage: (msg) => {
      if (msg.type === 'GET_VOICE_CLONE_CONFIG') return cloneKnown ? { ok: true, hasKey: false } : { ok: false, code: 'CONFIG_READ_FAILED' };
      if (msg.type === 'GET_AI_CONFIG') return { ok: true, revision: 1, configured: true, baseUrl: 'https://ai.example.org/v1', model: 'test' };
      if (msg.type === 'SET_AI_CONFIG' && msg.clear) { clears++; return { ok: true, revision: 2 }; }
      return { ok: true };
    }
  });
  await delay(10);
  sb.elements.btnClear.click();
  await delay(1);
  sb.elements.clearConfirmModal.close('confirm');
  await delay(15);
  assert.strictEqual(clears, 1);
  assert.ok(revoked.includes(primary));
  assert.ok(shared.every(pattern => !revoked.includes(pattern)));
  assert.match(sb.elements.statusBox.textContent, /已清空 AI 配置.*保留.*克隆/);
  cloneKnown = true;
  sb.elements.btnClear.click();
  await delay(1);
  sb.elements.clearConfirmModal.close('confirm');
  await delay(15);
  assert.strictEqual(clears, 2);
  assert.ok(shared.every(pattern => revoked.includes(pattern)), '确认未保存克隆连接后可撤回之前保留的域名权限');
});

test('100.follow_reading_page_and_shared_score: 跟读只确认本页的新成绩，允许同题切复习态', async () => {
  for (const scenario of ['shared-score', 'different-page', 'same-page-review', 'sibling-score', 'conflicting-scores']) {
    const sb = loadContentSandbox({ fastTimers: true, onRuntimeMessage: (msg) => msg.type === 'GET_SUBMIT_RECEIPT'
      ? { ok: true, receipts: [] } : { ok: true, ack: true, guide: true } });
    try {
      const { api, doc, h, win } = sb;
      await api.boot();
      const tab = h('button', { role: 'tab', 'aria-selected': 'true', 'aria-controls': 'current-panel', text: '练习1' });
      const activeScore = h('div', { text: '本次得分：86分' });
      const sharedScore = h('div', { class: 'sentenceOverall-banner', text: '本次得分：86分' });
      const otherScore = h('div', { class: 'sentenceOverall-banner', text: '本次得分：86分' });
      const submit = h('button', { text: '提交' });
      doc.body.appendChild(tab);
      doc.body.appendChild(h('section', { id: 'main-top' }, [
        h('div', { id: 'current-panel', role: 'tabpanel' }, [activeScore, submit]),
        h('div', { id: 'other-panel', role: 'tabpanel' }, [otherScore]), sharedScore
      ]));
      let clicks = 0;
      const beforeHash = win.location.hash;
      submit.addEventListener('click', () => {
        clicks++;
        submit.remove();
        if (scenario === 'different-page') win.location.hash = beforeHash.replace('/p_1', '/p_2');
        if (scenario === 'same-page-review') win.location.hash = beforeHash + '?sequence=review';
        if (scenario === 'sibling-score') otherScore.textContent = '本次得分：100分';
        else sharedScore.textContent = '本次得分：100分';
        if (scenario === 'conflicting-scores') activeScore.textContent = '本次得分：91分';
      });
      const confirmed = await api.submitAndEnterDetail(submit);
      assert.strictEqual(confirmed, scenario === 'shared-score' || scenario === 'same-page-review', scenario + ' ' + api.getStepText());
      assert.strictEqual(clicks, 1);
      if (scenario === 'different-page') assert.ok(win.location.hash.endsWith('/p_2'));
      if (scenario === 'shared-score') assert.strictEqual(win.location.hash, beforeHash);
    } finally { sb.cleanup(); }
  }
});

test('101.same_route_tab_waits_for_prompt: 同一路由标签切换后等到题面更新', async () => {
  const course = 'course-v1:Test+T1+2025';
  const item = { course, leaf: 'u6g234', title: '练习1', path: 'u6/u6g114/u6g234', entryPage: 'p_1' };
  const sb = loadContentSandbox({ fastTimers: true, fastTimerCapMs: 2, hash: '#/' + course + '/courseware/' + item.path + '/p_1' });
  try {
    const { api, doc, h } = sb;
    const primary = h('div', { class: 'tabItem-1 active' }, [h('span', { class: 'tabName-1', text: '练一练' })]);
    const first = h('button', { role: 'tab', class: 'circleTabItem-1', 'aria-selected': 'false', text: '练习1' });
    const second = h('button', { role: 'tab', class: 'circleTabItem-2 active', 'aria-selected': 'true', text: '练习2' });
    const prompt = h('div', { class: 'individual-presentation--_text', text: 'Describe the second exercise.' });
    doc.body.appendChild(h('div', { class: 'tabList-27Jhp' }, [primary]));
    doc.body.appendChild(h('div', { role: 'tablist', class: 'circleTabsBoxContent-1' }, [first, second]));
    doc.body.appendChild(h('main', { id: 'main-top' }, [h('div', { class: 'individual-presentation' }, [prompt])]));
    first.addEventListener('click', () => {
      second.setAttribute('aria-selected', 'false');
      second.classList.remove('active');
      first.setAttribute('aria-selected', 'true');
      first.classList.add('active');
    });
    await api.boot();
    assert.ok(api.jumpToCourseLeaf(item));
    assert.strictEqual(first.getAttribute('aria-selected'), 'true');
    assert.strictEqual(api.detectPageProfile().pageKind, 'loading');
    await delay(160);
    assert.strictEqual(api.detectPageProfile().pageKind, 'loading');
    assert.ok(api.jumpToCourseLeaf(item));
    assert.strictEqual(api.detectPageProfile().pageKind, 'loading', '重复点击相同目标仍需等待第一次跳转的题面更新');
    assert.strictEqual(await api.runAiAssist('speaking_open', { autoAction: 'ref' }), null);
    prompt.textContent = 'Describe the first exercise.';
    assert.strictEqual(api.detectPageProfile().pageKind, 'speaking_open');
    assert.strictEqual(api.extractPageForAi('speaking_open').question, prompt.textContent);
    assert.ok(api.jumpToCourseLeaf(item));
    assert.strictEqual(api.detectPageProfile().pageKind, 'speaking_open');
  } finally { sb.cleanup(); }
});

test('102.follow_reading_ten_pages_and_merge_failure: 十页跟读逐页完成，合并失败或合并时切页不点击提交', async () => {
  for (const scenario of ['ten-pages', 'write-failed', 'page-changed']) {
    const sb = loadContentSandbox({ fastTimers: true, fastTimerCapMs: 2 });
    try {
      const { api, doc, h, localStore } = sb;
      const total = scenario === 'ten-pages' ? 10 : 2;
      let page = 1;
      let clicks = 0;
      let written = [];
      const step = h('div', { class: 'stepInfo-1' });
      const prompt = h('div', { class: 'sentencesToRead--html-view-class' });
      const main = h('main', { id: 'main-top' }, [h('ol', { class: 'sentencesToRead--wrapper' }, [
        h('li', { class: 'sentencesToRead--item' }, [prompt, h('div', { class: 'sentencesToRead--record-pos' }, [
          h('svg', { class: 'sentencesToRead--record-circle-player' }), h('svg', { class: 'sentencesToRead--record-circle-player-right' })
        ])])
      ])]);
      const prev = h('button', { class: 'ant-btn prev' }), next = h('button', { class: 'ant-btn next' });
      const submit = h('button', { text: '提交' });
      const mount = n => {
        page = n;
        step.textContent = n + '/' + total;
        prompt.textContent = 'Read aloud from exercise page ' + n + '.';
        if (n === total) main.appendChild(submit);
        else submit.remove();
      };
      doc.body.appendChild(main);
      doc.body.appendChild(step);
      doc.body.appendChild(h('div', { class: 'up-down' }, [prev, next]));
      prev.addEventListener('click', () => mount(Math.max(1, page - 1)));
      next.addEventListener('click', () => mount(Math.min(total, page + 1)));
      submit.addEventListener('click', () => {
        clicks++;
        submit.remove();
        main.appendChild(h('div', { text: '本次得分：87分' }));
      });
      const assessment = () => {
        const batch = { pageNum: page, voice: 'en-GB-SoniaNeural', texts: [prompt.textContent],
          results: [{ total: 87, lowScoreRetries: 2 }], audioUrls: ['fixture-page-' + page + '-attempt-2.wav'] };
        api.markAssessedPage(batch);
        return { ok: true, batch };
      };
      api.setSpeakingPageFixture(assessment, batches => {
        written = Array.from(batches, b => [b.pageNum, b.results[0].total, b.audioUrls[0]]);
        if (scenario === 'page-changed') mount(1);
        return scenario !== 'write-failed';
      });
      mount(total);
      await api.boot();
      api.setWorkMode('ai');
      api.setAiActionMode('auto');
      api.setAutoNext(false);
      localStore.setItem('unipusHelperRetryMin', '90');
      localStore.setItem('unipusHelperRetryMaxCount', '2');
      assert.strictEqual(await api.navigateExerciseToPage(1), true, scenario + ' 回首页');
      const ok = await api.finalizeSpeakingRecordMultiPageAndSubmit('synthapi', assessment().batch);
      const shouldSubmit = scenario === 'ten-pages';
      assert.strictEqual(ok, shouldSubmit, scenario + ' ' + api.getStepText());
      assert.strictEqual(clicks, shouldSubmit ? 1 : 0);
      assert.deepStrictEqual(written, Array.from({ length: total }, (_, i) => [i + 1, 87, 'fixture-page-' + (i + 1) + '-attempt-2.wav']));
      if (scenario === 'write-failed') assert.match(api.getStepText(), /合并写入失败/);
    } finally { sb.cleanup(); }
  }
});

test('112.course_scores_and_sidebar_identity: 末次成绩、缺失分数、零分与跨单元同名目录', async () => {
  const course = 'course-v1:Test+Scoring+2026';
  const hash = '#/' + course + '/courseware/u1/u1g101/p_1';
  const leaves = ['u1g101', 'u1g102', 'u1g103', 'u1g104'];
  const remote = loadContentSandbox({
    fastTimers: true, hash,
    fetch: async url => {
      if (url.includes('/course/api/course/')) return new MockResponse({ units: [{ id: 'u1', name: 'Unit 1', children: [
        { id: 'u1g10', name: 'Practice', children: leaves.map(id => ({ id, role: 'group', name: id, tab_type: 'task' })) }
      ] }] });
      if (url.includes('/u1g101/progress/v2/') || url.includes('/u1g104/progress/v2/')) return new MockResponse({
        code: 0, data: {
          flowStrategy: { record_every_submit: true, record_max_submit: false },
          first_pass: { datetime: 300, score_pct: 0.97 },
          state: { state: 1, pass: 1, lastSubmit: 400, score: url.includes('u1g101') ? 62 : null }
        }
      });
      return new MockResponse({}, { status: 503 });
    }
  });
  try {
    const { localStore, api } = remote;
    localStore.setItem('userId', 'stu_progress_fixture');
    localStore.setItem('open_id', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    const localScores = (leaf, records) => localStore.setItem(course + '-stu_progress_fixture-userstate.' + leaf,
      JSON.stringify({ p_1: { c_1: records } }));
    localScores(leaves[1], { 0: { isDone: true, score: 96 }, 1: { isDone: true } });
    localScores(leaves[2], { 0: { isDone: true, score: 0 } });
    await api.boot();
    const data = await api.runCourseProgressScan();
    assert.deepStrictEqual(plain(data.items.map(it => [it.done, it.score])),
      [[true, 62], [true, null], [true, 0], [true, null]]);
    assert.deepStrictEqual(plain(api.getPendingScannedItems(data, 90).map(it => it.leaf)), [leaves[0], leaves[2]]);
  } finally { remote.cleanup(); }

  const sb = loadContentSandbox({ fastTimers: true, hash, fetch: async url =>
    url.includes('/progress/v2/') ? new MockResponse({ code: 0, data: { state: { state: 0, pass: 0 } } })
      : new MockResponse({}, { status: 503 }) });
  try {
    const { api, h, doc } = sb;
    const clicks = [];
    const appendUnit = n => {
      const heading = h('li', { class: 'menuline-item-unit' }, [h('span', { title: 'Unit ' + n, text: 'Unit ' + n })]);
      const link = h('a', { title: 'Practice', href: 'javascript:void(0)', text: 'Practice' });
      link.addEventListener('click', () => clicks.push(n));
      const row = h('li', { class: 'menuline-item-group' }, [link]);
      doc.body.appendChild(heading);
      doc.body.appendChild(row);
      return { heading, row };
    };
    const first = appendUnit(1);
    const second = appendUnit(2);
    await api.boot();
    const catalog = await api.collectCourseSections(course, { forceRefresh: true });
    api.writeCourseScanCache({ course, ts: Date.now(), items: catalog.items });
    const allRows = api.uiBox._shadow.querySelectorAll('button').find(button => button.dataset.scanFilter === 'every');
    allRows.click();
    const secondRow = api.uiScanList.querySelectorAll('.uh-scan-item')[1];
    assert.strictEqual(secondRow.disabled, false);
    secondRow.click();
    assert.deepStrictEqual(clicks, [2]);
    second.row.remove();
    second.heading.remove();
    assert.strictEqual(api.jumpToCourseLeaf(catalog.items[1]), false);
    assert.deepStrictEqual(clicks, [2]);
    const cached = catalog.items.map((it, i) => ({ ...it, leaf: 'u' + (i + 1) + 'g101', locked: i === 1 }));
    api.writeCourseScanCache({ course, ts: Date.now(), items: cached });
    const sync = () => api.syncCourseScanIncremental({ leaves: ['u2g101'] });
    assert.strictEqual((await sync()).items[1].locked, true, '另一单元的同名目录不能解锁本节');
    first.heading.remove();
    assert.strictEqual((await sync()).items[1].locked, true, '缺单元标签的同名目录不能解锁本节');
    appendUnit(2);
    assert.strictEqual((await sync()).items[1].locked, false, '相同单元的明确可用目录允许解锁');
  } finally { sb.cleanup(); }
});

test('107.course_navigation_and_progress_identity: 手动切节、交错同步、同名小节及视频完成确认', async () => {
  const course = 'course-v1:Test+Navigation+2026';
  const route = (unit, group) => '#/' + course + '/courseware/' + unit + '/' + group + '/p_1';
  const startRoute = route('u1', 'u1g101');
  const boot = async (sb) => {
    sb.localStore.setItem('userInfo', JSON.stringify({ userId: 'stu_navigation107' }));
    sb.localStore.setItem('open_id', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    await sb.api.boot();
  };

  {
    let firstLeafCalls = 0;
    let resolveOldFirst;
    let resolveOldSecond;
    const oldFirst = new Promise((resolve) => { resolveOldFirst = resolve; });
    const oldSecond = new Promise((resolve) => { resolveOldSecond = resolve; });
    const score = (scorePct) => new MockResponse({ code: 0, data: { state: { state: 1, score_pct: scorePct } } });
    const sb = loadContentSandbox({
      fastTimers: true,
      hash: startRoute,
      fetch: async (input) => {
        const url = String(input);
        if (url.includes('/progress/v2/') && url.includes('u1g101')) {
          firstLeafCalls++;
          return firstLeafCalls === 1 ? oldFirst : score(0.96);
        }
        if (url.includes('/progress/v2/') && url.includes('u1g102')) return oldSecond;
        return new MockResponse({}, { status: 404 });
      }
    });
    try {
      await boot(sb);
      const { api } = sb;
      api.writeCourseScanCache({ course, ts: Date.now(), items: [
        { leaf: 'u1g101', done: true, score: 82 },
        { leaf: 'u1g102', done: true, score: 81 }
      ] });
      const oldSync = api.syncCourseScanIncremental({ leaves: ['u1g101', 'u1g102'] });
      assert.strictEqual(firstLeafCalls, 1);
      await api.syncCourseScanIncremental({ leaves: ['u1g101'] });
      assert.strictEqual(api.readCourseScanCache(course).items[0].score, 96);
      resolveOldFirst(score(0.72));
      resolveOldSecond(score(0.95));
      await oldSync;
      assert.deepStrictEqual(plain(api.readCourseScanCache(course).items.map((item) => item.score)), [96, 95]);
    } finally {
      sb.cleanup();
    }
  }

  {
    const courseTree = { units: [
      { id: 'u1', name: 'Unit 1', children: [
        { id: 'u1g10', name: 'Practice', children: [{ id: 'u1g101', role: 'group', name: 'Exercise 1' }] }
      ] },
      { id: 'u2', name: 'Unit 2', children: [
        { id: 'u2g10', name: 'Practice', children: [{ id: 'u2g101', role: 'group', name: 'Exercise 2' }] },
        { id: 'u2g20', name: 'Review', children: [{ id: 'u2g201', role: 'group', name: 'Exercise 3' }] }
      ] }
    ] };
    let holdTree = false;
    let markPassed = false;
    let resumeTree;
    const sb = loadContentSandbox({
      fastTimers: true,
      hash: startRoute,
      fetch: async (input) => {
        const url = String(input);
        if (url.includes('/course/api/course/')) {
          if (holdTree) await new Promise((resolve) => { resumeTree = resolve; });
          return new MockResponse(courseTree);
        }
        if (url.includes('/course/api/v2/course_progress/')) {
          return new MockResponse({ rt: { leafs: {
            u2g101: { state: { perm: 1, pass: markPassed ? '1' : 0 } },
            u2g201: { state: { perm: 1, pass: 0 } }
          } } });
        }
        return new MockResponse({}, { status: 404 });
      }
    });
    try {
      await boot(sb);
      const { api, win } = sb;
      const beforePass = await api.collectCourseSections(course, { forceRefresh: true });
      assert.strictEqual(api.pickNextSequentialUnlockedLeaf(beforePass, 'u1g101').item.leaf, 'u2g101');
      markPassed = true;
      const afterPass = await api.collectCourseSections(course, { forceRefresh: true });
      assert.strictEqual(afterPass.items.find((item) => item.leaf === 'u2g101').done, true);
      assert.strictEqual(api.pickNextSequentialUnlockedLeaf(afterPass, 'u1g101').item.leaf, 'u2g201');

      holdTree = true;
      const pendingJump = api.tryRefreshProgressAndJumpNextSection({ silentToast: true, allowBottomArrow: false });
      assert.strictEqual(typeof resumeTree, 'function');
      const manuallySelectedRoute = route('u2', 'u2g555');
      win.location.hash = manuallySelectedRoute;
      resumeTree();
      const result = await pendingJump;
      assert.strictEqual(result.jumped, false);
      assert.strictEqual(win.location.hash, manuallySelectedRoute);
    } finally {
      sb.cleanup();
    }
  }

  {
    const sb = loadContentSandbox({ fastTimers: true, hash: startRoute });
    try {
      const { api, doc, h } = sb;
      const video = h('video', { class: 'vjs-tech', rect: { left: 10, top: 10, width: 200, height: 120 } });
      let playbackAllowed = false;
      let playerEnded = false;
      let currentTime = 0;
      let dispatchedEndEvents = 0;
      Object.defineProperties(video, {
        duration: { value: 120 },
        paused: { value: true },
        ended: { get: () => playerEnded },
        currentTime: {
          get: () => currentTime,
          set: (value) => {
            if (!playbackAllowed) throw new Error('播放器拒绝定位');
            currentTime = value;
          }
        }
      });
      video.play = () => {
        if (!playbackAllowed) return Promise.reject(new Error('播放器拒绝播放'));
        if (currentTime > 0) {
          currentTime = video.duration;
          playerEnded = true;
        }
        return Promise.resolve();
      };
      video.addEventListener('ended', () => { dispatchedEndEvents++; });
      doc.body.appendChild(video);
      await boot(sb);
      api.writeCourseScanCache({ course, ts: Date.now(), items: [
        { leaf: 'u1g101', nonScoring: true, done: false, score: null }
      ] });
      assert.strictEqual(await api.seekCourseVideoToEnd({ fromContinuous: true }), false);
      assert.strictEqual(currentTime, 0);
      assert.strictEqual(api.readCourseScanCache(course).items[0].done, false);
      playbackAllowed = true;
      assert.strictEqual(await api.seekCourseVideoToEnd({ fromContinuous: true }), true);
      assert.strictEqual(currentTime, video.duration);
      assert.strictEqual(api.readCourseScanCache(course).items[0].done, true);
      assert.strictEqual(dispatchedEndEvents, 0, '扩展不应代替播放器发出 ended 事件');
    } finally {
      sb.cleanup();
    }
  }
});

test('103.voice_clone_quota_backend: 仅已授权的设置页按保存空间查询官方额度并拒绝过时结果', async () => {
  const model = 'qwen-audio-3.1-tts-flash';
  const workspaceId = 'ws-quota-alpha';
  const otherWorkspaceId = 'ws-quota-beta';
  const regionId = 'cn-beijing';
  const settings = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/ai-settings.html#voice-clone-details' };
  const course = { id: 'ext-test-id', url: 'https://ucontent.unipus.cn/_utalk2_default/pc.html' };
  const checkedAt = Date.now();
  const quota = { remaining: 0, total: 1000000, unit: 'tokens', expiresAt: '2027-01-01T00:00:00.000Z' };
  const bg = loadBackgroundSandbox();
  const { chromeMock, listeners } = bg;
  const contains = chromeMock.permissions.contains;
  const calls = [];
  let hasNativePermission = false;
  let reply = (done) => done({ ok: true, quota: { ...quota, nativePrivate: 'test-only' }, checkedAt, nativePrivate: 'test-only' });
  chromeMock.permissions.contains = (filter, done) => {
    if (!filter.permissions?.includes('nativeMessaging')) return contains(filter, done);
    if (done) done(hasNativePermission);
    return Promise.resolve(hasNativePermission);
  };
  chromeMock.runtime.sendNativeMessage = (host, message, done) => {
    calls.push({ host, message: plain(message) });
    reply(done);
  };
  const dispatch = (message, sender = settings) => new Promise((resolve) => listeners.onMessage(message, sender, resolve));
  const get = (patch = {}, sender = settings) => dispatch({ type: 'GET_VOICE_CLONE_FREE_QUOTA', model, workspaceId, regionId, ...patch }, sender);
  const save = (id) => dispatch({ type: 'SET_VOICE_CLONE_CONFIG', config: { regionId, workspaceId: id, apiKey: 'sk-test-quota-secret-1111' } });
  const assertDenied = async (request, code) => {
    const result = await request;
    assert.strictEqual(result?.ok, false);
    assert.strictEqual(result.code, code);
  };

  assert.strictEqual((await save(workspaceId)).ok, true);
  for (const sender of [course, { ...settings, url: 'chrome-extension://ext-test-id/onboarding.html' }, { ...settings, id: 'different-extension' }]) {
    await assertDenied(get({}, sender), 'FORBIDDEN');
  }
  await assertDenied(get(), 'NATIVE_PERMISSION');
  hasNativePermission = true;
  await assertDenied(get({ regionId: 'ap-southeast-1' }), 'UNSUPPORTED_REGION');
  await assertDenied(get({ model: 'qwen3-max' }), 'UNSUPPORTED_MODEL');
  await assertDenied(get({ model: '__proto__' }), 'UNSUPPORTED_MODEL');
  await assertDenied(get({ workspaceId: otherWorkspaceId }), 'INVALID_CONFIG');
  assert.strictEqual(calls.length, 0, '拒绝的请求不得启动本地助手');

  const zero = await get({}, { ...settings, origin: 'chrome-extension://ext-test-id', frameId: 3, tab: { id: 103, url: course.url } });
  assert.strictEqual(zero.ok, true);
  assert.deepStrictEqual(plain(zero.quota), quota, '官方返回 0 余额时应原样保留数值与单位');
  assert.strictEqual(typeof zero.checkedAt, 'number');
  assert.ok(!('nativePrivate' in zero), '本地助手的额外字段不得转发给界面');
  assert.deepStrictEqual(calls.at(-1), {
    host: 'cn.unipus_helper.bailian_quota',
    message: { action: 'queryFreeQuota', model, workspaceId, regionId }
  }, '仅允许向指定助手传递查询参数，保存的 API Key 不得外发');

  reply = (done) => done({ ok: true, quota: null, checkedAt });
  const absent = await get();
  assert.strictEqual(absent.ok, true);
  assert.strictEqual(absent.quota, null, '无免费额度记录不得伪装为 0 余额');

  reply = (done) => done({ ok: true, quota: { ...quota, remaining: '0' }, checkedAt });
  const unconfirmed = await get();
  assert.strictEqual(unconfirmed.ok, true);
  assert.strictEqual(unconfirmed.quota.remaining, null, '未经校验的余量不得伪装为 0 余额');

  reply = (done) => done({ ok: false, code: 'WORKSPACE_MISMATCH', err: 'test private console error' });
  const mismatch = await get();
  assert.strictEqual(mismatch.code, 'WORKSPACE_MISMATCH');
  assert.ok(!JSON.stringify(mismatch).includes('test private console error'));

  reply = (done) => {
    chromeMock.runtime.lastError = { message: 'Specified native messaging host not found.' };
    try { done(undefined); } finally { chromeMock.runtime.lastError = null; }
  };
  await assertDenied(get(), 'HOST_UNAVAILABLE');

  let release;
  reply = (done) => { release = () => done({ ok: true, quota, checkedAt }); };
  const countBeforeConcurrent = calls.length;
  const pending = [get(), get()];
  await delay(0);
  assert.strictEqual(calls.length, countBeforeConcurrent + 1, '同一型号及空间的并发查询共用一条本地请求');
  assert.strictEqual(typeof release, 'function');
  hasNativePermission = false;
  release();
  await Promise.all(pending.map((request) => assertDenied(request, 'NATIVE_PERMISSION')));

  hasNativePermission = true;
  release = null;
  const stale = get();
  await delay(0);
  assert.strictEqual(typeof release, 'function');
  assert.strictEqual((await save(otherWorkspaceId)).ok, true);
  release();
  await assertDenied(stale, 'INVALID_CONFIG');
});

test('109.voice_clone_inactive_retry_and_cloud_list: 停用拦重试、临时密钥删除同步、跨页旧列表校验', async () => {
  const model = 'qwen-audio-3.1-tts-flash';
  const idFor = (suffix) => model + '-readaloud-' + suffix;
  const oldVoice = idFor('old');
  const outside = idFor('outside');
  const workspaceId = 'ws-voice-audit';
  const sender = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/ai-settings.html' };
  const courseUrl = 'https://ucontent.unipus.cn/_utalk2_default/pc.html#/course';
  const courseSender = { id: sender.id, url: courseUrl, tab: { id: 109, url: courseUrl }, frameId: 0 };
  const clock = createFakeTimers();
  let cloud = [oldVoice];
  let speechRequests = 0;
  let statusRequests = 0;
  const provider = async (_url, opts) => {
    const { input } = JSON.parse(opts.body);
    if (input.action === 'list_voice') {
      const start = input.page_index * input.page_size;
      return new MockResponse({ output: { voice_list: cloud.slice(start, start + input.page_size).map(voice_id => ({ voice_id, target_model: model, status: 'OK' })) } });
    }
    if (input.action === 'delete_voice') {
      cloud = cloud.filter(id => id !== input.voice_id);
      return new MockResponse({ output: {} });
    }
    if (input.action === 'query_voice') {
      statusRequests++;
      return cloud.includes(input.voice_id) ? new MockResponse({ output: { status: 'OK' } })
        : new MockResponse({ code: 'VoiceNotFound' }, { status: 404 });
    }
    speechRequests++;
    return new MockResponse({ code: 'Throttling.RateQuota' }, { status: 429 });
  };
  const bg = loadBackgroundSandbox({ grantedOrigins: ['https://' + workspaceId + '.cn-beijing.maas.aliyuncs.com/*'], fetch: provider });
  bg.ctx.setTimeout = clock.setTimeoutFn;
  bg.ctx.clearTimeout = clock.clearTimeoutFn;
  const dispatch = (msg, from = sender) => new Promise(resolve => bg.listeners.onMessage(msg, from, resolve));
  const state = () => dispatch({ type: 'GET_VOICE_CLONE_CONFIG' });
  const save = config => dispatch({ type: 'SET_VOICE_CLONE_CONFIG', config });
  const flush = () => delay(0);
  const tabs = [];
  bg.chromeMock.runtime.sendMessage = (msg, cb) => {
    tabs.forEach(handle => handle(msg));
    if (cb) cb();
  };
  function mountTab() {
    const { doc, h, createStorage } = createMockDom();
    for (const [, tag, id] of readSource('ai-settings.html').matchAll(/<(\w+)[^<>]*\sid="(clone-[\w-]+)"/g)) doc.body.appendChild(h(tag, { id }));
    const node = name => doc.getElementById('clone-' + name);
    node('region').value = 'cn-beijing';
    node('file').files = [];
    node('audio').pause = () => {};
    node('audio').load = () => {};
    vm.runInNewContext(readSource('voice-clone.js'), {
      document: doc, window: { confirm: () => true }, localStorage: createStorage(),
      chrome: {
        permissions: { request: async () => true },
        runtime: {
          sendMessage: (msg, cb) => dispatch(msg).then(res => { if (cb) cb(res); return res; }),
          onMessage: { addListener: fn => tabs.push(fn) }
        }
      },
      fetch: provider, FileReader: class {}, URL, AbortController, Blob, setTimeout, clearTimeout
    });
    return node;
  }
  const saved = await save({ regionId: 'cn-beijing', workspaceId, apiKey: 'sk-saved-fixture-1111', voices: [{ id: oldVoice, status: 'OK' }], activeVoiceId: oldVoice });
  const pending = dispatch({ type: 'TTS', reqId: 'uncharged-retry', voice: oldVoice, text: 'Offline fixture.' }, courseSender);
  await flush();
  assert.strictEqual(speechRequests, 1);
  assert.strictEqual((await save({ activeVoiceId: '' })).activeVoiceId, '');
  clock.advance(1500);
  assert.strictEqual((await pending).ok, false);
  assert.strictEqual(speechRequests, 1, '停用后不应尝试第二次计费合成');
  await save({ activeVoiceId: oldVoice });

  const a = mountTab();
  const b = mountTab();
  await flush();
  b('refresh').click();
  await flush();
  assert.ok(b('voice').querySelectorAll('option').some(option => option.value === oldVoice));
  a('key').value = 'sk-temporary-fixture-2222';
  a('key').dispatchEvent({ type: 'input' });
  a('refresh').click();
  await flush();
  a('voice').value = oldVoice;
  a('delete').click();
  a('confirm-modal').close('confirm');
  await flush();
  const deleted = await state();
  assert.strictEqual(deleted.activeVoiceId, '');
  assert.strictEqual(deleted.keyMask, saved.keyMask, '临时密钥删除不得替换保存的密钥');
  assert.ok(!deleted.voices.some(voice => voice.id === oldVoice));
  assert.ok(!b('voice').querySelectorAll('option').some(option => option.value === oldVoice));
  const rejected = await save({ expectedRevision: deleted.revision, fromCloudList: true, upsertVoice: { id: oldVoice, status: 'OK' }, activeVoiceId: oldVoice });
  assert.strictEqual(rejected.code, 'VOICE_NOT_AVAILABLE');

  const firstFifty = Array.from({ length: 50 }, (_, i) => idFor('voice' + i));
  cloud = firstFifty.concat(outside);
  b('refresh').click();
  await flush();
  b('voice').value = outside;
  b('voice').dispatchEvent({ type: 'change' });
  b('use-synth').click();
  await flush();
  const activated = await state();
  assert.strictEqual(activated.activeVoiceId, outside, '通过云端核验的第 51 个音色仍可启用');
  assert.strictEqual(activated.totalVoiceCount, 51);
  assert.strictEqual(statusRequests, 1);
});

async function verifyVoiceCloneQuotaSettings(coursePage) {
  const baseModel = 'qwen-audio-3.1-tts-flash';
  const nextModel = 'qwen-audio-3.1-tts-plus';
  const workspaceId = 'ws-quota-alpha';
  const { doc, h, createStorage } = createMockDom();
  const details = h('details', { id: 'voice-clone-details' });
  doc.body.appendChild(details);
  for (const [, tag, id] of readSource('ai-settings.html').matchAll(/<(\w+)[^<>]*\sid="(clone-[\w-]+)"/g)) {
    details.appendChild(h(tag, { id }));
  }
  const node = (name) => doc.getElementById('clone-' + name);
  const status = () => node('quota-status').textContent;
  const refresh = node('quota-refresh');
  assert.ok(refresh && node('quota-status'), '克隆设置应提供额度状态和手动查询入口');

  node('region').value = 'cn-beijing';
  for (const model of [baseModel, nextModel]) node('model').appendChild(h('option', { value: model }, [model]));
  node('model').value = baseModel;
  node('file').files = [];
  node('audio').pause = () => {};
  node('audio').load = () => {};

  const timer = createFakeTimers(Date.parse('2026-12-02T01:00:00.000Z'));
  const setting = {
    ok: true, configured: true, hasKey: true, hostGranted: true,
    keyMask: 'sk-q***1111', regionId: 'cn-beijing', workspaceId, revision: 1, voices: [], readyVoices: []
  };
  const requests = [];
  const permissionRequests = [];
  const onPermissionsRemoved = [];
  let granted = false;
  let dispatchingClick = false;
  const listeners = new Map();
  const win = {
    addEventListener: (type, handler) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    }
  };
  win.top = win.parent = coursePage ? coursePage.win : win;
  if (coursePage) {
    await coursePage.api.boot();
    await coursePage.api.openVoiceClonePage();
    coursePage.api.uiAiCfgFrame.contentWindow = win;
    win.postMessage = (data, origin) => {
      assert.strictEqual(origin, 'chrome-extension://ext-test-id');
      for (const receive of listeners.get('message') || []) {
        receive({ data, origin: 'https://ucontent.unipus.cn', source: coursePage.win });
      }
    };
    coursePage.win.postMessage = (data, origin) => {
      assert.strictEqual(origin, 'https://ucontent.unipus.cn');
      coursePage.win.dispatchEvent({ type: 'message', source: win, origin: 'chrome-extension://ext-test-id', data });
    };
  }
  const quotaReply = (remaining, unit = 'tokens', expiresAt = '2027-01-01') => ({
    ok: true,
    quota: { remaining, total: 1000000, unit, expiresAt },
    checkedAt: timer.getNow()
  });
  vm.runInNewContext(readSource('voice-clone.js'), {
    document: doc, window: win,
    location: { search: coursePage ? '?embedded=1' : '', hash: '' }, URLSearchParams,
    localStorage: createStorage(),
    chrome: {
      permissions: {
        contains: (_permissions, cb) => { if (cb) cb(granted); return Promise.resolve(granted); },
        onRemoved: { addListener: (fn) => onPermissionsRemoved.push(fn) },
        request: (permission, cb) => {
          assert.ok(dispatchingClick, '请求可选浏览器权限须在该点击的同步调用栈内发起');
          permissionRequests.push(plain(permission));
          granted = true;
          if (cb) cb(true);
          return Promise.resolve(true);
        }
      },
      runtime: {
        id: 'ext-test-id',
        sendMessage: (message, cb) => {
          if (message.type === 'GET_VOICE_CLONE_FREE_QUOTA') {
            requests.push({ message: plain(message), resolve: cb });
          } else if (message.type === 'GET_VOICE_CLONE_CONFIG') cb(setting);
          else cb({ ok: true });
        }
      }
    },
    FileReader: class {},
    fetch: () => { throw new Error('额度查询不得向语音接口发送请求'); },
    URL: { createObjectURL: () => '', revokeObjectURL: () => {} },
    Date: timer.DateProxy, setTimeout: timer.setTimeoutFn, clearTimeout: timer.clearTimeoutFn,
    setInterval: timer.setIntervalFn, clearInterval: timer.clearIntervalFn
  }, { filename: 'voice-clone.js' });

  const settle = () => delay(0);
  const expand = (open) => { details.open = open; details.dispatchEvent({ type: 'toggle' }); };
  const refreshClick = () => {
    dispatchingClick = true;
    try { refresh.dispatchEvent({ type: 'click', isTrusted: true }); } finally { dispatchingClick = false; }
  };
  await settle();
  assert.strictEqual(node('workspace').value, workspaceId, '载入已保存的克隆空间后才具备查询条件');
  expand(true);
  await settle();
  assert.strictEqual(requests.length, 0, '打开面板不会代用户申请授权或查询');
  assert.strictEqual(permissionRequests.length, 0);
  refreshClick();
  await settle();
  assert.deepStrictEqual(permissionRequests, [{ permissions: ['nativeMessaging'] }]);
  assert.strictEqual(requests.length, 1);
  assert.deepStrictEqual(requests[0].message, {
    type: 'GET_VOICE_CLONE_FREE_QUOTA', model: baseModel, regionId: 'cn-beijing', workspaceId
  });

  if (coursePage) {
    const toggle = () => coursePage.emitRuntimeMessage({ type: 'TOGGLE_PANEL' });
    toggle();
    assert.strictEqual(coursePage.api.uiBox.style.display, 'none');
    requests[0].resolve(quotaReply(987654));
    await settle();
    timer.advance(120000);
    await settle();
    assert.strictEqual(requests.length, 1, '隐藏期间不再查询，旧结果不回显');
    assert.doesNotMatch(status().replace(/[,，]/g, ''), /987654/);
    toggle();
    await settle();
    assert.strictEqual(requests.length, 2, '重新显示后查询当前模型');
    requests[1].resolve(quotaReply(2345));
    await settle();
    const buttons = () => coursePage.api.uiBox._shadow.querySelectorAll('button');
    buttons().find(b => b.getAttribute('aria-label') === '收起面板').click();
    timer.advance(120000);
    await settle();
    assert.strictEqual(requests.length, 2, '收起期间停止已排好的定时查询');
    buttons().find(b => b.getAttribute('aria-label') === '展开面板').click();
    await settle();
    assert.strictEqual(requests.length, 3);
    buttons().find(b => b.getAttribute('aria-label') === '隐藏面板').click();
    requests[2].resolve(quotaReply(222222));
    await settle();
    timer.advance(120000);
    await settle();
    assert.strictEqual(requests.length, 3);
    return;
  }

  node('model').value = nextModel;
  node('model').dispatchEvent({ type: 'change' });
  await settle();
  requests[0].resolve(quotaReply(876543));
  await settle();
  assert.doesNotMatch(status().replace(/[\s,，]/g, ''), /876543/, '旧型号晚回的余额不得显示到新型号');
  const next = requests.find((item) => item.message.model === nextModel);
  assert.ok(next, '授权后切换型号自动请求当前型号的额度');
  next.resolve(quotaReply(0, 'characters'));
  await settle();
  const zero = status();
  assert.match(zero, /剩余\s+0\b/);
  assert.match(zero, /字符|字|characters/);
  assert.match(zero, /到期|有效期/);
  assert.match(zero, /查询|更新/);

  refreshClick();
  await settle();
  assert.strictEqual(permissionRequests.length, 1, '已有授权时无需再次弹窗');
  requests.at(-1).resolve({ ok: true, quota: null, checkedAt: timer.getNow() });
  await settle();
  assert.match(status(), /未返回.*额度记录/, '服务端无记录与官方 0 余额必须区分');

  refreshClick();
  await settle();
  const expiredRequest = requests.at(-1);
  expiredRequest.resolve(quotaReply(234567, 'characters', '2026-01-01'));
  await settle();
  assert.match(status(), /已过期|已到期/);
  assert.doesNotMatch(status().replace(/[\s,，]/g, ''), /剩余234567/, '过期额度不能作为可用的正数余额显示');

  refreshClick();
  await settle();
  requests.at(-1).resolve({ ok: false, code: 'HOST_UNAVAILABLE' });
  await settle();
  assert.match(status(), /本机额度助手/);
  assert.strictEqual(node('quota-details').hidden, false, '没有本机助手时应展示连接说明');

  const beforeRetry = requests.length;
  timer.advance(60000);
  await settle();
  assert.strictEqual(requests.length, beforeRetry + 1, '面板打开时查询失败应按周期自动重试');
  const expiryReply = quotaReply(345678, 'characters', '2026-12-02');
  expiryReply.quota.expired = true;
  requests.at(-1).resolve(expiryReply);
  await settle();
  assert.match(status(), /已到期/, '本机助手已确认的当日到期优先于日期推算');
  assert.doesNotMatch(status().replace(/[\s,，]/g, ''), /剩余345678/);

  timer.advance(60000);
  await settle();
  assert.strictEqual(requests.length, beforeRetry + 2, '成功结果也应按周期更新');
  requests.at(-1).resolve(quotaReply(8765, 'characters'));
  await settle();
  assert.match(status().replace(/[\s,，]/g, ''), /剩余8765/);

  refreshClick();
  await settle();
  const oldWorkspaceRequest = requests.at(-1);
  node('workspace').value = 'ws-quota-other';
  node('workspace').dispatchEvent({ type: 'input' });
  await settle();
  oldWorkspaceRequest.resolve(quotaReply(456789, 'characters'));
  await settle();
  assert.doesNotMatch(status().replace(/[\s,，]/g, ''), /456789/, '改填业务空间时应清掉并忽略原空间余额');
  assert.ok(requests.every(({ message }) => message.workspaceId === workspaceId), '未保存的新空间不可自动借旧登录查询');

  node('workspace').value = workspaceId;
  node('workspace').dispatchEvent({ type: 'input' });
  await settle();
  const permissionRace = requests.at(-1);
  assert.notStrictEqual(permissionRace, oldWorkspaceRequest, '切回已保存空间后可重新请求额度');
  granted = false;
  for (const listener of onPermissionsRemoved) listener({ permissions: ['nativeMessaging'] });
  permissionRace.resolve(quotaReply(567891, 'characters'));
  await settle();
  assert.doesNotMatch(status().replace(/[\s,，]/g, ''), /567891/, '授权在请求期间撤销，晚回结果不再显示');

  node('region').value = 'ap-southeast-1';
  node('region').dispatchEvent({ type: 'change' });
  await settle();
  expand(false);
  const count = requests.length;
  // Fake time is advanced without launching a browser or a real host.
  timer.advance(2 * 60000);
  await settle();
  assert.strictEqual(requests.length, count, '非北京或折叠状态不应轮询余额');
}

test('104.voice_clone_quota_settings: 查询授权、型号切换、余额为零与当前空间状态', async () => {
  await verifyVoiceCloneQuotaSettings();
});

test('104b.embedded_quota_visibility: 隐藏、收起及恢复侧栏同步额度查询', async () => {
  const coursePage = loadContentSandbox({ fastTimers: true });
  try {
    await verifyVoiceCloneQuotaSettings(coursePage);
  } finally {
    coursePage.cleanup();
  }
});

test('118.config_storage_migration: 升级自动迁移两份配置并在清空缓存后跨重启保留', async () => {
  const cacheName = 'unipus-helper-state-v1';
  const aiKey = 'ai-config';
  const voiceKey = 'voice-clone-config';
  const cacheUrl = key => 'https://unipus-helper.local/' + key;
  const caches = createMemoryCaches();
  const cache = await caches.open(cacheName);
  const voiceId = 'cosyvoice-v3-flash-readaloud-migrated';
  const aiConfig = {
    baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: 'sk-test-migrated-ai',
    temperature: 0.7, customPrompt: 'Keep this prompt.', personaMode: 'off', revision: 7,
    sttEnabled: true, sttMode: 'custom', sttBaseUrl: 'https://api.groq.com/openai/v1',
    sttApiKey: 'sk-test-migrated-stt', sttModel: 'whisper-large-v3'
  };
  const voiceConfig = {
    regionId: 'cn-beijing', workspaceId: 'ws-migrated', apiKey: 'sk-test-migrated-voice',
    voices: [{ id: voiceId, status: 'OK', name: '迁移前的音色名', verified: true }],
    activeVoiceId: voiceId, totalVoiceCount: 51, revision: 9, updatedAt: 1000
  };
  await cache.put(cacheUrl(aiKey), new MockResponse(aiConfig));
  await cache.put(cacheUrl(voiceKey), new MockResponse(voiceConfig));
  await cache.put(cacheUrl('onboard-state'), new MockResponse({ ack: true, guide: true }));

  const writes = [];
  const configStorage = createMemoryConfigStorage({ onSet: patch => writes.push(patch) });
  const extSender = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/ai-settings.html' };
  const courseUrl = 'https://ucontent.unipus.cn/_utalk2_default/pc.html';
  const courseSender = { id: 'ext-test-id', tab: { id: 1, url: courseUrl }, url: courseUrl, frameId: 0 };
  const send = (bg, msg, sender = extSender) => new Promise(resolve => bg.listeners.onMessage(msg, sender, resolve));
  const upgraded = loadBackgroundSandbox({ caches, configStorage });
  await Promise.all([
    upgraded.listeners.onInstalled({ reason: 'update' }),
    send(upgraded, { type: 'GET_AI_CONFIG' }),
    send(upgraded, { type: 'GET_VOICE_CLONE_CONFIG' })
  ]);
  assert.strictEqual(writes.length, 2, '更新和设置页并发读取时每份配置只迁移一次');
  assert.strictEqual(await cache.match(cacheUrl(aiKey)), undefined);
  assert.strictEqual(await cache.match(cacheUrl(voiceKey)), undefined);
  assert.ok(await cache.match(cacheUrl('onboard-state')), '迁移只删除两条旧配置，不清其它缓存记录');
  assert.strictEqual(await caches.delete(cacheName), true, '模拟整份扩展缓存被清空');

  const restarted = loadBackgroundSandbox({ caches, configStorage });
  const savedAi = await send(restarted, { type: 'GET_AI_CONFIG' });
  const savedVoice = await send(restarted, { type: 'GET_VOICE_CLONE_CONFIG' });
  assert.strictEqual(savedAi.configured, true);
  assert.strictEqual(savedAi.revision, 7);
  assert.strictEqual(savedAi.model, aiConfig.model);
  assert.strictEqual(savedAi.customPrompt, aiConfig.customPrompt);
  assert.strictEqual(savedAi.sttConfigured, true);
  assert.deepStrictEqual(plain((await configStorage.get(aiKey))[aiKey]), aiConfig);
  assert.strictEqual(savedVoice.configured, true);
  assert.strictEqual(savedVoice.revision, 9);
  assert.strictEqual(savedVoice.workspaceId, voiceConfig.workspaceId);
  assert.strictEqual(savedVoice.activeVoiceId, voiceId);
  assert.strictEqual(savedVoice.voices[0].name, voiceConfig.voices[0].name);
  assert.strictEqual(savedVoice.readyVoices[0].verified, true);
  assert.strictEqual(savedVoice.totalVoiceCount, 51);
  assert.strictEqual((await configStorage.get(voiceKey))[voiceKey].apiKey, voiceConfig.apiKey);
  for (const type of ['GET_AI_CONFIG', 'GET_VOICE_CLONE_CONFIG']) {
    const reply = await send(restarted, { type, includeSecret: true }, courseSender);
    assert.strictEqual(reply.ok, true);
    assert.doesNotMatch(JSON.stringify(reply), /sk-test-migrated/);
  }

  const cleared = await send(restarted, { type: 'SET_AI_CONFIG', clear: true, expectedRevision: 7 });
  assert.strictEqual(cleared.revision, 8);
  const staleCache = await caches.open(cacheName);
  await staleCache.put(cacheUrl(aiKey), new MockResponse(aiConfig));
  const afterClear = await send(loadBackgroundSandbox({ caches, configStorage }), { type: 'GET_AI_CONFIG' });
  assert.strictEqual(afterClear.hasKey, false, '已清空的本地记录优先于任何旧缓存');
  assert.strictEqual(afterClear.revision, 8);
});

test('118b.config_storage_migration_failures: 存储受限或迁移中断时保护旧记录并恢复清理', async () => {
  let rejectAccess = true;
  let rejectWrite = true;
  let rejectDelete = true;
  const key = 'voice-clone-config';
  const legacyUrl = 'https://unipus-helper.local/' + key;
  const config = { regionId: 'cn-beijing', workspaceId: 'ws-keep', apiKey: 'sk-test-keep', revision: 3 };
  const backing = createMemoryCaches();
  const cache = await backing.open('unipus-helper-state-v1');
  await cache.put(legacyUrl, new MockResponse(config));
  const caches = {
    async open(name) {
      const original = await backing.open(name);
      return {
        ...original,
        async delete(url) {
          if (rejectDelete) throw new Error('old cache temporarily unavailable');
          return original.delete(url);
        }
      };
    }
  };
  const configStorage = createMemoryConfigStorage({
    onAccess() { if (rejectAccess) throw new Error('access level failed'); },
    onSet() { if (rejectWrite) throw new Error('local storage failed'); }
  });
  const extSender = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/ai-settings.html' };
  const bg = loadBackgroundSandbox({ caches, configStorage });
  const send = (sandbox, msg) => new Promise(resolve => sandbox.listeners.onMessage(msg, extSender, resolve));
  const getVoice = { type: 'GET_VOICE_CLONE_CONFIG' };
  assert.strictEqual((await send(bg, getVoice)).code, 'CONFIG_READ_FAILED');
  assert.ok(await cache.match(legacyUrl), '无法限制访问时保留原配置');
  rejectAccess = false;
  assert.strictEqual((await send(bg, getVoice)).code, 'CONFIG_READ_FAILED');
  assert.strictEqual((await configStorage.get(key))[key], undefined);
  assert.ok(await cache.match(legacyUrl), '迁移写入失败时原记录不动');

  rejectWrite = false;
  assert.strictEqual((await send(bg, getVoice)).hasKey, true);
  assert.ok(await cache.match(legacyUrl), '仅清理旧副本失败时新存储可读');
  const restarted = loadBackgroundSandbox({ caches, configStorage });
  const clearVoice = { type: 'SET_VOICE_CLONE_CONFIG', config: { clearKey: true, expectedRevision: 3 } };
  assert.strictEqual((await send(restarted, clearVoice)).ok, false, '旧密钥未清理前不误报清空成功');
  assert.strictEqual((await send(restarted, getVoice)).hasKey, true);
  rejectDelete = false;

  await cache.put(legacyUrl, new MockResponse({ ...config, revision: 4 }));
  const mismatched = loadBackgroundSandbox({ caches, configStorage });
  assert.strictEqual((await send(mismatched, getVoice)).revision, 3);
  assert.strictEqual((await (await cache.match(legacyUrl)).json()).revision, 4, '核对不一致时不删除旧记录');

  await cache.put(legacyUrl, new MockResponse(config));
  const recovered = loadBackgroundSandbox({ caches, configStorage });
  assert.strictEqual((await send(recovered, getVoice)).hasKey, true);
  assert.strictEqual(await cache.match(legacyUrl), undefined, '冷启动读取即可补清旧副本');
  const pendingKey = key + '-legacy-cleanup-pending';
  assert.strictEqual((await configStorage.get(pendingKey))[pendingKey], undefined);
  assert.strictEqual((await send(recovered, clearVoice)).hasKey, false);
  assert.strictEqual((await send(loadBackgroundSandbox({ caches, configStorage }), getVoice)).hasKey, false);

  const legacyCaches = createMemoryCaches();
  const unrestrictedStorage = {
    async get() { assert.fail('旧浏览器不得读取不支持隔离的存储'); },
    async set() { assert.fail('旧浏览器不得写入不支持隔离的存储'); }
  };
  const legacyOptions = { caches: legacyCaches, configStorage: unrestrictedStorage };
  const legacyBrowser = loadBackgroundSandbox(legacyOptions);
  assert.strictEqual((await send(legacyBrowser, { type: 'SET_VOICE_CLONE_CONFIG', config })).hasKey, true);
  assert.strictEqual((await send(loadBackgroundSandbox(legacyOptions), getVoice)).hasKey, true);
});

test('118c.config_indirect_key_clear: 换域名移除密钥须强制读回，关闭转写仍保留同域密钥', async () => {
  const key = 'ai-config';
  const initial = {
    baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: 'sk-test-main',
    sttEnabled: true, sttMode: 'custom', sttBaseUrl: 'https://api.groq.com/openai/v1',
    sttApiKey: 'sk-test-stt', sttModel: 'whisper-large-v3', revision: 5
  };
  const cases = [
    { patch: { baseUrl: 'https://api.deepseek.com/v1' }, clearedKey: 'apiKey' },
    { patch: { sttBaseUrl: 'https://api.openai.com/v1' }, clearedKey: 'sttApiKey' },
    { patch: { sttEnabled: false }, clearedKey: null }
  ];
  for (const { patch, clearedKey } of cases) {
    let failingReads = 0;
    const configStorage = createMemoryConfigStorage({
      records: { [key]: initial },
      onSet() { failingReads = 2; },
      onGet(readKey) {
        if (readKey === key && failingReads > 0) {
          failingReads--;
          throw new Error('mock transient read-back failure');
        }
      }
    });
    const bg = loadBackgroundSandbox({ configStorage });
    const result = await bg.exportsObj.saveAiConfig(patch, false);
    const saved = (await configStorage.get(key))[key];
    if (clearedKey) {
      assert.strictEqual(result.code, 'CACHE_WRITE_FAILED', '移除旧密钥后未能读回确认时返回失败');
      assert.strictEqual(saved[clearedKey], '', '写入已提交，但读回失败时不误报清密成功');
    } else {
      assert.strictEqual(result.sttEnabled, false, '普通保存保留写入成功的判定');
      assert.strictEqual(saved.sttApiKey, initial.sttApiKey, '同域关闭转写仍可复用密钥');
    }
  }
});

async function main() {
  const onlyArg = process.argv.find((a) => a.startsWith('--only='));
  const filter = onlyArg ? onlyArg.slice('--only='.length).toLowerCase() : '';
  const selected = filter ? TESTS.filter((t) => t.name.toLowerCase().includes(filter)) : TESTS;

  let passed = 0;
  let failed = 0;
  for (const t of selected) {
    try {
      await t.fn();
      passed++;
      console.log('PASS ' + t.name);
    } catch (err) {
      failed++;
      console.error('FAIL ' + t.name + '\n' + (err && err.stack ? err.stack : err));
    }
  }
  console.log('\nTotal: ' + selected.length + ', Passed: ' + passed + ', Failed: ' + failed);
  process.exit(failed > 0 || selected.length === 0 ? 1 : 0);
}

main();
