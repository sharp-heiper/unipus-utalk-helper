/* background service worker：用 chrome.debugger 发可信鼠标事件（CDP），
 * content script 无法直接调用 debugger API，通过消息转发。
 */
const wait = (ms) => new Promise(function (r) { setTimeout(r, ms); });

const attachedTabs = new Set();
const attachingByTab = new Map();
const debuggerSeqByTab = new Map();
const MAX_DEBUGGER_TABS = 128;

function bumpDebuggerSeq(tabId) {
  const next = (debuggerSeqByTab.get(tabId) || 0) + 1;
  debuggerSeqByTab.delete(tabId);
  debuggerSeqByTab.set(tabId, next);
  while (debuggerSeqByTab.size > MAX_DEBUGGER_TABS) {
    const first = debuggerSeqByTab.keys().next();
    if (first.done) break;
    debuggerSeqByTab.delete(first.value);
  }
  return next;
}
// 按标签页隔离存储媒体请求记录，避免多标签页互相挤占
const mediaByTab = new Map();
const MAX_MEDIA_PER_TAB = 120;
const MAX_MEDIA_TABS = 64;
const MEDIA_RE = /\.(mp3|m4a|wav|aac|ogg)(\?|#|$)/i;
// 按标签页隔离存储只读提交网络回执（仅观测状态码与结果，不拦截、不篡改）
const submitReceiptsByTab = new Map();
const MAX_RECEIPTS_PER_TAB = 40;
const submitRequestStarts = new Map();
const MAX_SUBMIT_REQUEST_STARTS = 512;
const FINAL_SUBMIT_URL_RE = /(?:^|[\/._-])(?:submit|commit|score|result|answer|eval)(?:$|[\/._-])/i;
const DRAFT_SAVE_URL_RE = /(?:^|[\/._-])(?:save|userstate|record)(?:$|[\/._-])/i;
const PROGRESS_URL_RE = /(?:^|[\/._-])(?:progress|study)(?:$|[\/._-])/i;
const EXPLICIT_SUBMIT_VERB_RE = /(?:^|[\/._-])(?:submit|commit)(?:$|[\/._-])/i;
const SUBMIT_URL_RE = FINAL_SUBMIT_URL_RE;
const NON_SUBMIT_NOISE_RE = /(?:beacon|telemetry|analytics|heartbeat|(?:^|[^a-z0-9])ping(?:$|[^a-z0-9])|(?:^|[^a-z0-9])track|\/log\b|report\/pv|monitor|stat\/|metrics)/i;
const ALLOWED_AUDIO_HOSTS = [
  'unipus.cn',
  'qiniup.com',
  'qiniucdn.com',
  'clouddn.com',
  'qnssl.com',
  'qbox.me'
];

function isAllowedAudioUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase();
    for (let i = 0; i < ALLOWED_AUDIO_HOSTS.length; i++) {
      const h = ALLOWED_AUDIO_HOSTS[i];
      if (host === h || host.endsWith('.' + h)) return true;
    }
    return false;
  } catch (e) {
    return false;
  }
}

// 点扩展栏图标：唤出/隐藏页面上的浮动面板
chrome.action && chrome.action.onClicked && chrome.action.onClicked.addListener(function (tab) {
  if (tab && tab.id != null) {
    try {
      const ret = chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_PANEL' }, function () { void (chrome.runtime && chrome.runtime.lastError); });
      if (ret && typeof ret.catch === 'function') ret.catch(function () { /* ignore */ });
    } catch (e) { /* ignore */ }
  }
});

chrome.webRequest.onBeforeRequest.addListener(function (d) {
  if (d && d.type === 'xmlhttprequest') recordSubmitRequestStart(d);
  if (!d || d.tabId == null || d.tabId < 0 || !d.url || !MEDIA_RE.test(d.url)) return;
  let list = mediaByTab.get(d.tabId);
  if (list) {
    // 刷新活跃标签桶顺序，优先淘汰最久未活跃的旧桶
    mediaByTab.delete(d.tabId);
    mediaByTab.set(d.tabId, list);
  } else {
    while (mediaByTab.size >= MAX_MEDIA_TABS) {
      const first = mediaByTab.keys().next();
      if (first.done) break;
      mediaByTab.delete(first.value);
    }
    list = [];
    mediaByTab.set(d.tabId, list);
  }
  list.push({ url: d.url, t: Date.now() });
  if (list.length > MAX_MEDIA_PER_TAB) list.shift();
}, { urls: ['*://*.unipus.cn/*'], types: ['media', 'xmlhttprequest', 'other'] }, []);

function getReceiptWriteMethod(d) {
  if (!d || d.tabId == null || d.tabId < 0 || !d.url || NON_SUBMIT_NOISE_RE.test(d.url)) return '';
  const method = String(d.method || 'GET').toUpperCase();
  return method === 'POST' || method === 'PUT' || method === 'PATCH' ? method : '';
}

function getWriteReceiptKind(path) {
  if (PROGRESS_URL_RE.test(path) && !EXPLICIT_SUBMIT_VERB_RE.test(path)) return 'progress';
  if (FINAL_SUBMIT_URL_RE.test(path)) return 'submit';
  if (DRAFT_SAVE_URL_RE.test(path)) return 'save';
  return 'other';
}

function recordSubmitRequestStart(d) {
  if (!getReceiptWriteMethod(d) || typeof d.requestId !== 'string' || !d.requestId || submitRequestStarts.has(d.requestId)) return;
  if (submitRequestStarts.size >= MAX_SUBMIT_REQUEST_STARTS) {
    submitRequestStarts.delete(submitRequestStarts.keys().next().value);
  }
  const observedAt = Date.now();
  const startedAt = Number.isFinite(d.timeStamp) ? Math.min(observedAt, d.timeStamp) : observedAt;
  let url;
  try { url = new URL(d.url); } catch (e) { return; }
  const path = url.pathname;
  submitRequestStarts.set(d.requestId, {
    tabId: d.tabId,
    startedAt: startedAt,
    receiptKind: getWriteReceiptKind(path),
    urlPathAndQuery: (path + url.search).slice(0, 240)
  });
}

function recordSubmitReceipt(d, errText) {
  if (!d) return;
  const requestId = typeof d.requestId === 'string' ? d.requestId : '';
  const start = submitRequestStarts.get(requestId);
  const matchedStart = start && start.tabId === d.tabId ? start : null;
  if (matchedStart) submitRequestStarts.delete(requestId);
  const method = getReceiptWriteMethod(d);
  if (!method) return;
  let list = submitReceiptsByTab.get(d.tabId);
  if (list) {
    submitReceiptsByTab.delete(d.tabId);
    submitReceiptsByTab.set(d.tabId, list);
  } else {
    while (submitReceiptsByTab.size >= MAX_MEDIA_TABS) {
      const first = submitReceiptsByTab.keys().next();
      if (first.done) break;
      submitReceiptsByTab.delete(first.value);
    }
    list = [];
    submitReceiptsByTab.set(d.tabId, list);
  }
  const statusCode = typeof d.statusCode === 'number' ? d.statusCode : 0;
  let pathOnly = '';
  let urlPathAndQuery = '';
  try {
    const u = new URL(d.url);
    pathOnly = u.pathname || '';
    urlPathAndQuery = ((u.pathname || '') + (u.search || '')).slice(0, 240);
  } catch (e) {
    pathOnly = String(d.url).slice(0, 120);
    urlPathAndQuery = String(d.url).split('#')[0].slice(0, 240);
  }
  const receiptKind = getWriteReceiptKind(pathOnly);
  list.push({
    path: pathOnly,
    urlPathAndQuery: urlPathAndQuery,
    method: method,
    statusCode: statusCode,
    ok: !errText && statusCode >= 200 && statusCode < 400,
    receiptKind: receiptKind,
    isSaveLike: receiptKind === 'submit' || receiptKind === 'save',
    isSubmitLike: receiptKind === 'submit',
    error: errText ? String(errText).slice(0, 120) : '',
    requestId: requestId,
    startedAt: matchedStart ? matchedStart.startedAt : null,
    t: Date.now()
  });
  if (list.length > MAX_RECEIPTS_PER_TAB) list.shift();
}

if (chrome.webRequest && chrome.webRequest.onCompleted && chrome.webRequest.onCompleted.addListener) {
  chrome.webRequest.onCompleted.addListener(function (d) {
    recordSubmitReceipt(d, '');
  }, { urls: ['*://*.unipus.cn/*'], types: ['xmlhttprequest'] });
}
if (chrome.webRequest && chrome.webRequest.onErrorOccurred && chrome.webRequest.onErrorOccurred.addListener) {
  chrome.webRequest.onErrorOccurred.addListener(function (d) {
    recordSubmitReceipt(d, (d && d.error) || 'network-error');
  }, { urls: ['*://*.unipus.cn/*'], types: ['xmlhttprequest'] });
}

function toBase64(u8) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    s += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
  }
  if (typeof btoa === 'function') {
    return btoa(s);
  }
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < u8.length; i += 3) {
    const b0 = u8[i];
    const has1 = i + 1 < u8.length;
    const has2 = i + 2 < u8.length;
    const b1 = has1 ? u8[i + 1] : 0;
    const b2 = has2 ? u8[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += chars[(n >> 18) & 63] + chars[(n >> 12) & 63] + (has1 ? chars[(n >> 6) & 63] : '=') + (has2 ? chars[n & 63] : '=');
  }
  return out;
}

function base64ToBytes(rawB64) {
  let clean = String(rawB64 || '').trim();
  const commaIdx = clean.indexOf(',');
  if (clean.indexOf('data:') === 0 && commaIdx >= 0) {
    clean = clean.slice(commaIdx + 1);
  }
  clean = clean.replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const lookup = new Int16Array(256);
  lookup.fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) lookup[chars.charCodeAt(i)] = i;
  const len = clean.length;
  const pad = clean.endsWith('==') ? 2 : (clean.endsWith('=') ? 1 : 0);
  const outLen = Math.max(0, Math.floor((len * 3) / 4) - pad);
  const out = new Uint8Array(outLen);
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = lookup[clean.charCodeAt(i)] & 63;
    const c1 = lookup[clean.charCodeAt(i + 1)] & 63;
    const c2 = i + 2 < len && clean[i + 2] !== '=' ? (lookup[clean.charCodeAt(i + 2)] & 63) : 0;
    const c3 = i + 3 < len && clean[i + 3] !== '=' ? (lookup[clean.charCodeAt(i + 3)] & 63) : 0;
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (p < outLen) out[p++] = (n >> 16) & 255;
    if (p < outLen) out[p++] = (n >> 8) & 255;
    if (p < outLen) out[p++] = n & 255;
  }
  return out;
}

/* ---------------- Edge 免费朗读（微软 TTS） ---------------- */
const TTS_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const TTS_VER = '2-143.0.3650.75';

const _imul = function (a, b) { return Math.imul(a, b) >>> 0; };
const _sig0 = function (v) { return (((v >>> 7) ^ (v << 25) ^ (v >>> 18) ^ (v << 14) ^ (v >>> 3)) >>> 0); };
const _sig1 = function (v) { return (((v >>> 17) ^ (v << 15) ^ (v >>> 19) ^ (v << 13) ^ (v >>> 10)) >>> 0); };
const _rol16 = function (v) { v = v & 0xFFFFFFFF; return ((v << 16) | (v >>> 16)) >>> 0; };
const _SHA_INIT = [0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19];
const _SHA_STATE = [0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A, 0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2];
const _SCHED = [0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA, 0xA622EE8C, 0xD1DD9491, 0xC0DD25A0, 0xF9E70AB6, 0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33, 0xD258B060, 0x72766564];
const _ROUND = [
  0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
  0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
  0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
  0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
  0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
  0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
  0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
  0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2
];

function _rounds(state, words, firstRound) {
  let a = state[0], b = state[1], c = state[2], d = state[3], e = state[4], f = state[5], g = state[6], h = state[7];
  for (let i = firstRound; i < 64; i++) {
    const cst = (firstRound === 14 && i === 14) ? 0xC9DC06A7 : _ROUND[i];
    const eRot = (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) >>> 0;
    const t1 = (h + eRot + ((g ^ (e & (f ^ g))) >>> 0) + cst + words[i]) >>> 0;
    const aRot = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) >>> 0;
    const t2 = (aRot + (((a & b) | (c & (a | b))) >>> 0)) >>> 0;
    h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function _expand(words, firstWord) {
  for (let i = firstWord; i < 64; i++) {
    words.push((_sig1(words[i - 2]) + words[i - 7] + _sig0(words[i - 15]) + words[i - 16]) >>> 0);
  }
}

function _shaInit(d7) {
  const words = new Array(14).fill(0);
  words.push((((d7[0] << 16) | (d7[1] << 8) | d7[2]) >>> 0));
  words.push((((d7[3] << 24) | (d7[4] << 16) | (d7[5] << 8) | d7[6]) >>> 0));
  for (let i = 16; i < 30; i++) {
    let value = _SCHED[i - 16];
    if (i - 2 >= 14) value += (i === 16 ? ((_sig1(words[i - 2]) ^ 0x000B92C0) >>> 0) : _sig1(words[i - 2]));
    if (i - 7 >= 14) value += words[i - 7];
    if (i - 15 >= 14) value += (i === 29 ? ((_sig0(words[i - 15]) ^ 0x059C0B80) >>> 0) : _sig0(words[i - 15]));
    words.push(value >>> 0);
  }
  words.push(((_sig1(words[28]) + words[23] + _sig0(words[15]) + words[14] + 0xC9DC06A7 - _ROUND[14]) >>> 0));
  _expand(words, 31);
  const working = _rounds(_SHA_STATE, words, 14);
  return _SHA_INIT.map(function (x, i) { return ((x + working[i]) >>> 0); });
}

function _shaDigest(data) {
  const length = 57 + data.length;
  const padLen = ((55 - length) % 64 + 64) % 64;
  const tailLen = data.length - 7 + 1 + padLen;
  const padded = new Uint8Array(tailLen + 8);
  padded.set(data.subarray(7), 0);
  padded[data.length - 7] = 0x80;
  const bits = length * 8;
  const hi = Math.floor(bits / 4294967296);
  const lo = bits >>> 0;
  const putBE = function (v, off) { padded[off] = (v >>> 24) & 255; padded[off + 1] = (v >>> 16) & 255; padded[off + 2] = (v >>> 8) & 255; padded[off + 3] = v & 255; };
  putBE(hi, tailLen);
  putBE(lo, tailLen + 4);
  let state = _shaInit(data.subarray(0, 7));
  for (let off = 0; off < padded.length; off += 64) {
    const words = [];
    for (let i = 0; i < 16; i++) {
      const o = off + i * 4;
      words.push((((padded[o] << 24) | (padded[o + 1] << 16) | (padded[o + 2] << 8) | padded[o + 3]) >>> 0));
    }
    _expand(words, 16);
    const w2 = _rounds(state, words, 0);
    state = state.map(function (x, i) { return ((x + w2[i]) >>> 0); });
  }
  const out = new Uint8Array(32);
  state.forEach(function (v, i) {
    out[i * 4] = (v >>> 24) & 255; out[i * 4 + 1] = (v >>> 16) & 255; out[i * 4 + 2] = (v >>> 8) & 255; out[i * 4 + 3] = v & 255;
  });
  return out;
}

const _COEF = [
  [0xE82E91B1, 0xB32700D0], [0x44DE24C6, 0x88DFF51D], [0x3BEB65BC, 0x29514038],
  [0xC89C5933, 0xB328CBDF], [0x8D1EC211, 0xD405B4D5], [0x314EF5D5, 0x26E55F3C],
  [0xE92491B1, 0x607801C6], [0xF0A5B9D5, 0x82B2C1FB], [0x06064CF3, 0xFA51A3DA],
  [0xDA79FA60, 0x207CC464], [0xBED20560, 0x3C3C74F3], [0x89F9C9F8, 0xD2D14B61],
  [0x35FA38C6, 0xBB04A2C1], [0xCB49E3C6, 0xC5626167]
];

function _cs64(dataBytes, digest) {
  const keyA = (digest[0] | (digest[1] << 8) | (digest[2] << 16) | (digest[3] << 24) | 1) >>> 0;
  const keyB = (digest[4] | (digest[5] << 8) | (digest[6] << 16) | (digest[7] << 24) | 1) >>> 0;
  const factors = [_imul(keyA, 0x82893933), _imul(keyB, 0x82893933)];
  const terms = [], offsets = [];
  for (let i = 0; i < _COEF.length; i++) {
    terms.push(_imul(_COEF[i][0], factors[i % 2]));
    offsets.push(_COEF[i][1] >>> 0);
  }
  const buf = new Uint8Array(dataBytes.length + 1);
  buf[0] = 0;
  buf.set(dataBytes, 1);
  const pad = (4 - (buf.length % 4)) % 4;
  const b = new Uint8Array(buf.length + pad);
  b.set(buf, 0);
  const words = [];
  for (let i = 0; i < b.length; i += 4) {
    words.push((((b[i]) | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0));
  }
  if (words.length % 2) words.push(0);
  for (let i = 0; i < words.length; i++) {
    let term = _imul(words[i], i % 2 === 0 ? keyA : keyB);
    let off = _imul(_rol16(words[i]), i % 2 === 0 ? 0xEF0569FB : 0xC31713DB);
    if (i === 0) {
      term = (term + _imul(0xF2F90B1A, factors[0])) >>> 0;
      off = (off + 0x0B1A0000) >>> 0;
    }
    terms.push(term);
    offsets.push(off);
  }
  let swapAcc = 0, swapLast = 0, state = 0, acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i], y = terms[i + 1];
    let t = _rol16((offsets[i] + x) >>> 0);
    let q = _imul(t, 0x76F50F34);
    swapAcc = (swapAcc + ((_imul(_rol16(q), 0xC3EFEA97) + q) >>> 0)) >>> 0;
    t = _rol16((offsets[i + 1] + y) >>> 0);
    q = _imul(t, 0x1881CE3C);
    swapLast = (_imul(_rol16(q), 0x35BD1EC9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;
    state = (_imul(state, keyA) + x) >>> 0;
    state = _imul(_rol16(state), 0xCF98B111);
    state = _imul(_rol16(state), 0x87085B9F);
    state = _imul(_rol16(state), 0x12CEB96D);
    state = _imul(_rol16(state), 0x257E1D83);
    acc = (acc + state) >>> 0;
    let t2 = (_imul(state, keyB) + y) >>> 0;
    t2 = _imul(_rol16(t2), 0xA27416F5);
    t2 = _imul(_rol16(t2), 0xD38396FF);
    state = _imul(_rol16(_imul(_rol16(t2), 0x7C932B89)), 0xBFA49F69);
    acc = (acc + state) >>> 0;
  }
  const hexLE = function (v) {
    let s = '';
    for (let k = 0; k < 4; k++) s += ('0' + (((v >>> (k * 8)) & 255).toString(16))).slice(-2);
    return s.toUpperCase();
  };
  return hexLE((swapLast ^ state) >>> 0) + hexLE((swapAcc ^ acc) >>> 0);
}

function secGec() {
  let t = Date.now() / 1000 + 11644473600;
  t -= t % 300;
  t = t * 10000000;
  const s = t.toFixed(0);
  const bytes = new TextEncoder().encode(s + TTS_TOKEN);
  const digest = _shaDigest(bytes);
  let hex = '';
  for (let i = 0; i < digest.length; i++) hex += ('0' + digest[i].toString(16)).slice(-2);
  return _cs64(bytes, digest) + '-' + hex.toUpperCase();
}

function escapeXml(s) {
  // 先剔除 XML 1.0 非法控制字符（\x00-\x08 \x0B \x0C \x0E-\x1F），否则微软端会直接断连
  return String(s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function joinChunks(chunks) {
  let total = 0;
  for (let i = 0; i < chunks.length; i++) total += chunks[i].length;
  const out = new Uint8Array(total);
  let off = 0;
  for (let i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].length; }
  return out;
}

function throwIfSignalAborted(signal) {
  if (!signal) return;
  if (typeof signal.throwIfAborted === 'function') {
    signal.throwIfAborted();
  } else if (signal.aborted) {
    throw (signal.reason || new Error('已中止语音合成'));
  }
}

function detectBrowserTtsVer(allowLegacy) {
  try {
    const nav = (typeof self !== 'undefined' && self && self.navigator)
      ? self.navigator
      : (typeof navigator !== 'undefined' ? navigator : null);
    const ua = (nav && nav.userAgent) ? String(nav.userAgent) : '';
    // 优先提取 Edge 版本号，其次提取 Chrome 版本号；主版本号 < 130 不作为首选以防旧版网关拒连
    const m = ua.match(/Edg\/([\d.]+)/) || ua.match(/Chrome\/([\d.]+)/);
    if (m) {
      const major = parseInt(m[1], 10);
      if (allowLegacy || (Number.isFinite(major) && major >= 130)) {
        return '2-' + m[1];
      }
    }
  } catch (e) { /* ignore */ }
  return '';
}

function ttsVer() {
  return detectBrowserTtsVer(false) || TTS_VER;
}

async function edgeTTS(text, voice, rate, pitch, verOverride, signal) {
  throwIfSignalAborted(signal);
  const gec = secGec();
  const url = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
    + '?TrustedClientToken=' + TTS_TOKEN
    + '&Sec-MS-GEC=' + encodeURIComponent(gec)
    + '&Sec-MS-GEC-Version=' + (verOverride || ttsVer())
    + '&ConnectionId=' + crypto.randomUUID().replace(/-/g, '');
  return new Promise(function (resolve, reject) {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const chunks = [];
    let done = false;
    const timer = setTimeout(function () { finish(new Error('tts timeout')); }, 20000);
    function abort() { finish((signal && signal.reason) || new Error('已中止语音合成')); }
    function finish(err, value) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', abort);
      }
      try { ws.close(); } catch (e) { /* 已关闭 */ }
      if (err) reject(err);
      else resolve(value);
    }
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', abort, { once: true });
    }
    ws.onopen = function () {
      if (done) return;
      try {
        const ts = new Date().toISOString();
        ws.send('X-Timestamp:' + ts + '\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n'
          + '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},'
          + '"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}');
        const rid = crypto.randomUUID().replace(/-/g, '');
        const v = voice || 'en-GB-SoniaNeural';
        const locale = v.split('-').slice(0, 2).join('-');
        const ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='" + escapeXml(locale) + "'>"
          + "<voice name='" + escapeXml(v) + "'>"
          + "<prosody rate='" + escapeXml(rate || '+0%') + "' pitch='" + escapeXml(pitch || '+0Hz') + "'>" + escapeXml(text) + "</prosody></voice></speak>";
        ws.send('X-RequestId:' + rid + '\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:' + ts
          + '\r\nPath:ssml\r\n\r\n' + ssml);
      } catch (e) {
        finish(new Error('tts send error: ' + ((e && e.message) || e)));
      }
    };
    ws.onmessage = function (ev) {
      if (done) return;
      if (typeof ev.data === 'string') {
        if (ev.data.indexOf('Path:turn.end') >= 0) {
          if (!chunks.length) finish(new Error('tts empty audio'));
          else finish(null, toBase64(joinChunks(chunks)));
        }
        return;
      }
      const buf = new Uint8Array(ev.data);
      if (buf.length < 2) return;
      const headerLen = (buf[0] << 8) | buf[1];
      if (buf.length <= 2 + headerLen) return;
      const header = new TextDecoder().decode(buf.subarray(2, 2 + headerLen));
      if (header.indexOf('Path:audio') >= 0) chunks.push(buf.subarray(2 + headerLen));
    };
    ws.onerror = function () { finish(new Error('tts ws error')); };
    ws.onclose = function () { finish(new Error('tts closed')); };
  });
}

const activeTtsControllers = new Map();
const activeOriginalAudioControllers = new Map();
let legacyOriginalAudioRequestSeq = 0;

async function edgeTTSWithRetry(text, voice, rate, pitch, signal) {
  const primaryVer = ttsVer();
  const detectedVer = detectBrowserTtsVer(true);
  // 若首选已回退常量且检测到旧版浏览器版本号，次选互换尝试检测版本；反之回落常量
  const fallbackVer = (primaryVer !== TTS_VER)
    ? TTS_VER
    : ((detectedVer && detectedVer !== TTS_VER) ? detectedVer : TTS_VER);
  try {
    return await edgeTTS(text, voice, rate, pitch, primaryVer, signal);
  } catch (e) {
    if ((signal && signal.aborted) || !/tts (send error|ws error|closed|timeout|empty audio)/i.test(String((e && e.message) || e))) throw e;
    await wait(260);
    throwIfSignalAborted(signal);
    return edgeTTS(text, voice, rate, pitch, fallbackVer, signal);
  }
}

/* ---------------- 阿里云百炼声音克隆（持久化托管 + 免录音统一 TTS 路由） ---------------- */
const VOICE_CLONE_MODEL = 'qwen-audio-3.1-tts-flash';
const VOICE_CLONE_PREFIX = 'readaloud';
// stable：已有可用的请求格式；其余为待实测，须在克隆页试听成功后才进入免录音列表
const VOICE_CLONE_MODELS = {
  'qwen-audio-3.1-tts-flash': { stable: true, aigcTag: true, regions: ['cn-beijing', 'ap-southeast-1'] },
  'qwen-audio-3.1-tts-plus': { stable: false, aigcTag: true, regions: ['cn-beijing', 'ap-southeast-1'] },
  'qwen-audio-3.0-tts-flash': { stable: false, aigcTag: true, regions: ['cn-beijing', 'ap-southeast-1'] },
  'qwen-audio-3.0-tts-plus': { stable: false, aigcTag: true, regions: ['cn-beijing', 'ap-southeast-1'] },
  'cosyvoice-v3.5-flash': { stable: false, aigcTag: false, regions: ['cn-beijing'] },
  'cosyvoice-v3.5-plus': { stable: false, aigcTag: false, regions: ['cn-beijing'] },
  'cosyvoice-v3-flash': { stable: false, aigcTag: false, regions: ['cn-beijing', 'ap-southeast-1'] },
  'cosyvoice-v3-plus': { stable: false, aigcTag: false, regions: ['cn-beijing', 'ap-southeast-1'] },
  'cosyvoice-v2': { stable: false, aigcTag: false, regions: ['cn-beijing'] }
};
const VOICE_CLONE_MAX_VOICES = 50;
const VOICE_CLONE_REGIONS = ['cn-beijing', 'ap-southeast-1'];
const VOICE_CLONE_QUOTA_HOST = 'cn.unipus_helper.bailian_quota';
const voiceCloneQuotaRequests = new Map();
const VOICE_CLONE_STATES = { OK: 'OK', DEPLOYING: 'DEPLOYING', UNDEPLOYED: 'UNDEPLOYED' };
const VOICE_CLONE_CFG_CACHE_URL = 'https://unipus-helper.local/voice-clone-config';
const DEFAULT_VOICE_CLONE_CONFIG = {
  regionId: 'cn-beijing',
  workspaceId: '',
  apiKey: '',
  voices: [],
  totalVoiceCount: 0,
  activeVoiceId: '',
  revision: 0,
  updatedAt: 0
};
let voiceCloneCfgMem = null;
let voiceCloneCfgWriteChain = Promise.resolve();
let voiceCloneCfgVersion = 0;
let voiceCloneCfgRevisionMem = null;

function isVoiceCloneModelSupportedInRegion(model, regionId) {
  const spec = VOICE_CLONE_MODELS[model];
  return Boolean(spec && Array.isArray(spec.regions) && spec.regions.includes(regionId));
}

// 百炼音色 ID 形如「目标模型-前缀-随机串」，据此反查音色绑定的模型
function voiceCloneModelOf(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9._-]+$/.test(id)) return '';
  const models = Object.keys(VOICE_CLONE_MODELS);
  for (let i = 0; i < models.length; i++) {
    const prefix = models[i] + '-' + VOICE_CLONE_PREFIX + '-';
    if (id.startsWith(prefix) && id.length > prefix.length) return models[i];
  }
  return '';
}

function isVoiceCloneId(id) {
  return Boolean(voiceCloneModelOf(id));
}

function voiceCloneShortId(id) {
  const model = voiceCloneModelOf(id);
  return model ? id.slice((model + '-' + VOICE_CLONE_PREFIX + '-').length) : '';
}

function isVoiceCloneReadyItem(item) {
  if (!item || item.status !== 'OK') return false;
  const spec = VOICE_CLONE_MODELS[item.model || voiceCloneModelOf(item.id)];
  return Boolean(spec) && (spec.stable || item.verified === true);
}

// 依据百炼官方 HTTP SpeechSynthesizer 文档：Qwen 与 CosyVoice 均将 text/voice/format 放在 input 对象内
function buildCloneSpeechBody(model, text, voice) {
  const spec = VOICE_CLONE_MODELS[model];
  const input = { text: text, voice: voice, format: 'mp3' };
  if (spec && spec.aigcTag) input.enable_aigc_tag = true;
  return { model: model, input: input };
}

function sanitizeVoiceCloneRegion(val, fallback) {
  const fb = VOICE_CLONE_REGIONS.includes(fallback) ? fallback : 'cn-beijing';
  const s = typeof val === 'string' ? val.trim() : '';
  return VOICE_CLONE_REGIONS.includes(s) ? s : fb;
}

function sanitizeVoiceCloneWorkspaceId(val, fallback) {
  const fb = (typeof fallback === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(fallback)) ? fallback : '';
  if (typeof val !== 'string') return fb;
  const s = val.trim().toLowerCase();
  if (!s) return '';
  // 纯数字是阿里云账号 ID，不是业务空间 ID
  if (/^\d+$/.test(s)) return fb;
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s) ? s : fb;
}

function buildVoiceCloneOrigin(regionId, workspaceId) {
  const r = sanitizeVoiceCloneRegion(regionId, '');
  const ws = sanitizeVoiceCloneWorkspaceId(workspaceId, '');
  if (!r || !ws) return '';
  return 'https://' + ws + '.' + r + '.maas.aliyuncs.com';
}

function hasVoiceCloneQuotaPermission() {
  return new Promise(function (resolve) {
    try {
      chrome.permissions.contains({ permissions: ['nativeMessaging'] }, function (granted) {
        const failed = chrome.runtime.lastError;
        resolve(!failed && granted === true);
      });
    } catch (e) {
      resolve(false);
    }
  });
}

function normalizeVoiceCloneQuotaReply(reply) {
  const unavailable = { ok: false, code: 'QUOTA_UNAVAILABLE' };
  if (!reply || reply.ok !== true) {
    const hostCodes = ['CONSOLE_LOGIN_REQUIRED', 'WORKSPACE_MISMATCH', 'HOST_UNAVAILABLE', 'CLI_NOT_FOUND'];
    return hostCodes.includes(reply?.code) ? { ok: false, code: reply.code } : unavailable;
  }
  if (!Number.isSafeInteger(reply.checkedAt) || reply.checkedAt <= 0) return unavailable;
  const checkedAt = reply.checkedAt;
  if (reply.quota === null) return { ok: true, quota: null, checkedAt: checkedAt };
  const row = reply.quota;
  const count = function (value) { return Number.isSafeInteger(value) && value >= 0 ? value : null; };
  const remaining = count(row?.remaining);
  const total = count(row?.total);
  if (!row || (remaining === null && total === null) || (total !== null && remaining > total)) return unavailable;
  const unit = row.unit === 'characters' || row.unit === 'tokens' ? row.unit : null;
  const rawExpiry = typeof row.expiresAt === 'string' ? row.expiresAt : '';
  const expiryTime = Date.parse(rawExpiry);
  const isoExpiry = Number.isFinite(expiryTime) ? new Date(expiryTime).toISOString() : null;
  const expiresAt = /^\d{4}-\d{2}-\d{2}$/.test(rawExpiry)
    ? (isoExpiry?.slice(0, 10) === rawExpiry ? rawExpiry : null) : isoExpiry;
  return {
    ok: true, checkedAt: checkedAt,
    quota: Object.assign({ remaining: remaining, total: total, unit: unit, expiresAt: expiresAt },
      row.expired === true ? { expired: true } : {})
  };
}

function queryNativeVoiceCloneQuota(request) {
  return new Promise(function (resolve) {
    const timer = setTimeout(function () { resolve({ ok: false, code: 'QUOTA_UNAVAILABLE' }); }, 23000);
    try {
      chrome.runtime.sendNativeMessage(VOICE_CLONE_QUOTA_HOST, request, function (reply) {
        clearTimeout(timer);
        const failed = chrome.runtime.lastError;
        resolve(failed ? { ok: false, code: 'HOST_UNAVAILABLE' } : normalizeVoiceCloneQuotaReply(reply));
      });
    } catch (e) {
      clearTimeout(timer);
      resolve({ ok: false, code: 'HOST_UNAVAILABLE' });
    }
  });
}

async function getVoiceCloneFreeQuota(msg) {
  const { model, regionId } = msg;
  if (regionId !== 'cn-beijing') return { ok: false, code: 'UNSUPPORTED_REGION' };
  if (typeof model !== 'string' || !Object.prototype.hasOwnProperty.call(VOICE_CLONE_MODELS, model)) {
    return { ok: false, code: 'UNSUPPORTED_MODEL' };
  }
  const workspaceId = sanitizeVoiceCloneWorkspaceId(msg.workspaceId, '');
  if (!workspaceId) return { ok: false, code: 'INVALID_CONFIG' };
  const matchesConnection = function (result) {
    return result.ok && !!result.cfg.apiKey && result.cfg.regionId === regionId && result.cfg.workspaceId === workspaceId;
  };
  if (!matchesConnection(await readVoiceCloneConfig())) return { ok: false, code: 'INVALID_CONFIG' };
  if (!await hasVoiceCloneQuotaPermission()) return { ok: false, code: 'NATIVE_PERMISSION' };
  const key = workspaceId + '|' + model;
  let pending = voiceCloneQuotaRequests.get(key);
  if (!pending) {
    pending = queryNativeVoiceCloneQuota({ action: 'queryFreeQuota', model: model, regionId: regionId, workspaceId: workspaceId })
      .finally(function () { voiceCloneQuotaRequests.delete(key); });
    voiceCloneQuotaRequests.set(key, pending);
  }
  const reply = await pending;
  if (!matchesConnection(await readVoiceCloneConfig())) return { ok: false, code: 'INVALID_CONFIG' };
  if (!await hasVoiceCloneQuotaPermission()) return { ok: false, code: 'NATIVE_PERMISSION' };
  return reply;
}

function sanitizeVoiceCloneVoices(rawList, limit = VOICE_CLONE_MAX_VOICES) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < rawList.length && out.length < limit; i++) {
    const item = rawList[i];
    const id = typeof item === 'string'
      ? item.trim()
      : (item && typeof item === 'object' ? String(item.id || item.voice_id || '').trim() : '');
    if (!isVoiceCloneId(id) || seen.has(id)) continue;
    seen.add(id);
    const rawStatus = (item && typeof item === 'object') ? String(item.status || '').trim().toUpperCase() : 'OK';
    const status = VOICE_CLONE_STATES[rawStatus] || 'DEPLOYING';
    out.push({
      id: id,
      shortId: voiceCloneShortId(id),
      model: voiceCloneModelOf(id),
      name: sanitizeVoiceCloneName(item && typeof item === 'object' ? item.name : ''),
      verified: Boolean(item && typeof item === 'object' && item.verified === true),
      status: status
    });
  }
  return out;
}

// 音色自定义名称仅保存在扩展本地，用于显示，不改变百炼云端 voice_id
function sanitizeVoiceCloneName(val) {
  return String(val || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 20);
}

function sanitizeVoiceCloneConfig(raw, base) {
  const cur = base || DEFAULT_VOICE_CLONE_CONFIG;
  const src = (raw && typeof raw === 'object') ? raw : {};
  const regionId = sanitizeVoiceCloneRegion(src.regionId, cur.regionId);
  const workspaceId = (src.workspaceId !== undefined && src.workspaceId !== null)
    ? sanitizeVoiceCloneWorkspaceId(String(src.workspaceId), '')
    : sanitizeVoiceCloneWorkspaceId(cur.workspaceId, '');
  const apiKey = typeof src.apiKey === 'string' ? src.apiKey.trim() : cur.apiKey;
  const voices = Array.isArray(src.voices) ? sanitizeVoiceCloneVoices(src.voices) : sanitizeVoiceCloneVoices(cur.voices);
  const totalVoiceCount = Number.isSafeInteger(src.totalVoiceCount)
    ? Math.max(src.totalVoiceCount, voices.length)
    : voices.length;
  const rawActive = typeof src.activeVoiceId === 'string'
    ? src.activeVoiceId.trim()
    : (typeof cur.activeVoiceId === 'string' ? cur.activeVoiceId.trim() : '');
  const activeHit = (apiKey && workspaceId && rawActive)
    ? voices.find(function (v) { return v.id === rawActive && isVoiceCloneReadyItem(v); })
    : null;
  const activeVoiceId = activeHit ? activeHit.id : '';
  const revision = parseConfigRevision(src.revision, parseConfigRevision(cur.revision, 0));
  const updatedAt = (typeof src.updatedAt === 'number' && Number.isFinite(src.updatedAt) && src.updatedAt >= 0)
    ? src.updatedAt
    : (cur.updatedAt || 0);
  return {
    regionId: regionId,
    workspaceId: workspaceId,
    apiKey: apiKey,
    voices: voices,
    totalVoiceCount: totalVoiceCount,
    activeVoiceId: activeVoiceId,
    revision: revision,
    updatedAt: updatedAt
  };
}

function cloneVoiceCloneConfig(cfg) {
  const c = sanitizeVoiceCloneConfig(cfg, DEFAULT_VOICE_CLONE_CONFIG);
  return {
    regionId: c.regionId,
    workspaceId: c.workspaceId,
    apiKey: c.apiKey,
    voices: c.voices.map(function (v) { return { id: v.id, shortId: v.shortId, model: v.model, name: v.name, verified: v.verified, status: v.status }; }),
    totalVoiceCount: c.totalVoiceCount,
    activeVoiceId: c.activeVoiceId,
    revision: c.revision,
    updatedAt: c.updatedAt
  };
}

// 内部无锁带状态读取：区分「未找到记录(found:false)」「读盘失败(ok:false)」与「并发写失效(stale:true)」
async function loadVoiceCloneConfigUnlockedWithStatus(expectedVersion) {
  if (voiceCloneCfgMem) {
    const rev = Math.max(parseConfigRevision(voiceCloneCfgMem.revision, 0), voiceCloneCfgRevisionMem || 0);
    voiceCloneCfgMem.revision = rev;
    voiceCloneCfgRevisionMem = rev;
    return { ok: true, found: true, cfg: cloneVoiceCloneConfig(voiceCloneCfgMem) };
  }
  const checkStale = function () {
    return expectedVersion !== undefined && voiceCloneCfgVersion !== expectedVersion;
  };
  const fallbackDefault = function () {
    const def = cloneVoiceCloneConfig(DEFAULT_VOICE_CLONE_CONFIG);
    const rev = voiceCloneCfgRevisionMem !== null ? voiceCloneCfgRevisionMem : 0;
    def.revision = rev;
    voiceCloneCfgRevisionMem = rev;
    return def;
  };
  if (typeof caches === 'undefined' || !caches || typeof caches.open !== 'function') {
    return { ok: true, found: false, cfg: fallbackDefault() };
  }
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const cache = await caches.open(ONBOARD_CACHE_NAME);
      if (checkStale()) return { ok: false, stale: true };
      const resp = (cache && typeof cache.match === 'function')
        ? await cache.match(VOICE_CLONE_CFG_CACHE_URL)
        : undefined;
      if (checkStale()) return { ok: false, stale: true };
      if (!resp) {
        return { ok: true, found: false, cfg: fallbackDefault() };
      }
      const j = await resp.json();
      if (checkStale()) return { ok: false, stale: true };
      const cfg = sanitizeVoiceCloneConfig(j, DEFAULT_VOICE_CLONE_CONFIG);
      const rev = Math.max(parseConfigRevision(cfg.revision, 0), voiceCloneCfgRevisionMem || 0);
      cfg.revision = rev;
      if (checkStale()) return { ok: false, stale: true };
      voiceCloneCfgRevisionMem = rev;
      voiceCloneCfgMem = cfg;
      return { ok: true, found: true, cfg: cloneVoiceCloneConfig(cfg) };
    } catch (e) {
      lastErr = e;
      if (checkStale()) return { ok: false, stale: true };
    }
  }
  return {
    ok: false,
    found: false,
    err: String((lastErr && lastErr.message) || lastErr || '读取声音克隆配置失败')
  };
}

async function readVoiceCloneConfig() {
  for (let attempt = 0; attempt < 4; attempt++) {
    await voiceCloneCfgWriteChain;
    const startVer = voiceCloneCfgVersion;
    const result = await loadVoiceCloneConfigUnlockedWithStatus(startVer);
    if (!result.stale && voiceCloneCfgVersion === startVer) return result;
  }
  return { ok: false, err: '声音克隆配置正在更改，请重试' };
}

async function loadVoiceCloneConfig() {
  const result = await readVoiceCloneConfig();
  return result.ok ? result.cfg : cloneVoiceCloneConfig(DEFAULT_VOICE_CLONE_CONFIG);
}

async function saveVoiceCloneConfig(patch, clearAll) {
  const prev = voiceCloneCfgWriteChain;
  let release;
  voiceCloneCfgWriteChain = new Promise(function (r) { release = r; });
  await prev;
  let bumpedBeforeWrite = false;
  try {
    const curRes = await loadVoiceCloneConfigUnlockedWithStatus();
    if (!curRes.ok) {
      return {
        ok: false,
        code: 'CONFIG_READ_FAILED',
        err: '读取现有声音克隆配置失败，已保护磁盘原配置不被覆盖，请重试'
      };
    }
    const cur = curRes.cfg;
    const currentRevision = Math.max(parseConfigRevision(cur.revision, 0), voiceCloneCfgRevisionMem || 0);
    const p = (patch && typeof patch === 'object') ? patch : {};
    if (p.expectedRevision !== undefined && p.expectedRevision !== null && p.expectedRevision !== '') {
      const expectedRev = Number(p.expectedRevision);
      if (!Number.isFinite(expectedRev) || expectedRev !== currentRevision) {
        return {
          ok: false,
          code: 'CONFIG_CONFLICT',
          currentRevision: currentRevision,
          err: '声音克隆配置已在其他标签页修改或清空，已拦截覆盖，请刷新状态后重试'
        };
      }
    }
    let next;
    const nextRevision = currentRevision + 1;
    if (clearAll) {
      next = cloneVoiceCloneConfig(DEFAULT_VOICE_CLONE_CONFIG);
      next.revision = nextRevision;
      next.updatedAt = Date.now();
    } else {
      const hasRegion = p.regionId !== undefined && p.regionId !== null;
      const hasWs = p.workspaceId !== undefined && p.workspaceId !== null;
      const nextRegion = hasRegion ? sanitizeVoiceCloneRegion(p.regionId, '') : cur.regionId;
      if (hasRegion && !nextRegion) {
        return { ok: false, err: '不支持的百炼地域' };
      }
      const rawWs = hasWs ? String(p.workspaceId).trim().toLowerCase() : cur.workspaceId;
      const nextWs = rawWs ? sanitizeVoiceCloneWorkspaceId(rawWs, '') : '';
      if (rawWs && !nextWs) {
        return { ok: false, err: '业务空间 ID 格式无效' };
      }
      const sameTarget = nextRegion === cur.regionId && nextWs === cur.workspaceId && Boolean(nextWs);
      if (p.requireSameTarget === true && !sameTarget) {
        return {
          ok: false,
          code: 'TARGET_MISMATCH',
          currentRevision: currentRevision,
          err: '后台已切换到其他业务空间，已取消本次覆盖，请先刷新本页状态'
        };
      }
      let nextKey = sameTarget ? cur.apiKey : '';
      if (p.clearKey === true) {
        nextKey = '';
      } else if (Object.prototype.hasOwnProperty.call(p, 'apiKey') && p.apiKey !== undefined && p.apiKey !== null) {
        const trimmed = String(p.apiKey).trim();
        if (trimmed) {
          if (!/^[!-~]+$/.test(trimmed)) {
            return { ok: false, err: 'API Key 格式无效' };
          }
          nextKey = trimmed;
        }
      }
      // 试听确认只更新目标音色。完整云端列表中的音色可能在本地 50 项缓存之外。
      let nextVoices;
      let totalVoiceCount = sameTarget ? cur.totalVoiceCount : 0;
      const listedOutsideCache = sameTarget && Boolean(nextKey) && p.fromCloudList === true &&
        p.expectedRevision === currentRevision && cur.totalVoiceCount > cur.voices.length;
      const holdInCache = function (list, item) {
        if (list.length < VOICE_CLONE_MAX_VOICES) {
          list.push(item);
        } else {
          const last = list.length - 1;
          list[list[last].id === cur.activeVoiceId ? last - 1 : last] = item;
        }
      };
      if (p.renameVoice && typeof p.renameVoice === 'object' && isVoiceCloneId(p.renameVoice.id)) {
        const targetId = String(p.renameVoice.id).trim();
        const nextName = sanitizeVoiceCloneName(p.renameVoice.name);
        const baseList = sameTarget ? cur.voices : [];
        nextVoices = baseList.map(function (v) {
          return v.id === targetId
            ? Object.assign({}, v, { name: nextName })
            : Object.assign({}, v);
        });
      } else if (typeof p.deleteVoiceId === 'string' && isVoiceCloneId(p.deleteVoiceId)) {
        const delId = p.deleteVoiceId.trim();
        const baseList = sameTarget ? cur.voices : [];
        nextVoices = baseList.filter(function (v) { return v.id !== delId; });
        totalVoiceCount -= baseList.length - nextVoices.length;
      } else if (typeof p.verifyVoiceId === 'string' && isVoiceCloneId(p.verifyVoiceId)) {
        const id = p.verifyVoiceId.trim();
        const item = sameTarget && nextKey && cur.voices.find(function (v) { return v.id === id; });
        if (item && item.status === 'OK') {
          nextVoices = cur.voices.map(function (v) {
            return v.id === id ? Object.assign({}, v, { verified: true }) : v;
          });
        } else if (!item && listedOutsideCache) {
          nextVoices = cur.voices.slice();
          holdInCache(nextVoices, { id: id, status: 'OK', name: sanitizeVoiceCloneName(p.voiceName), verified: true });
        } else {
          return { ok: false, code: 'VOICE_NOT_AVAILABLE', err: '后台列表中已无此可用音色，请刷新音色列表' };
        }
      } else if (p.upsertVoice && typeof p.upsertVoice === 'object' && isVoiceCloneId(p.upsertVoice.id)) {
        const up = sanitizeVoiceCloneVoices([p.upsertVoice])[0];
        const baseList = (sameTarget ? cur.voices : []).map(function (v) { return Object.assign({}, v); });
        if (up) {
          const idx = baseList.findIndex(function (v) { return v.id === up.id; });
          if (idx >= 0) {
            baseList[idx] = Object.assign({}, baseList[idx], {
              status: up.status,
              name: Object.prototype.hasOwnProperty.call(p.upsertVoice, 'name') ? up.name : baseList[idx].name,
              verified: Boolean(baseList[idx].verified || up.verified)
            });
          } else {
            if (p.activeVoiceId === up.id && !listedOutsideCache) {
              return { ok: false, code: 'VOICE_NOT_AVAILABLE', err: '后台列表中已无此可用音色，请刷新音色列表' };
            }
            if (!listedOutsideCache) totalVoiceCount++;
            if (baseList.length < VOICE_CLONE_MAX_VOICES || p.activeVoiceId === up.id) holdInCache(baseList, up);
          }
        }
        nextVoices = baseList;
      } else if (Array.isArray(p.voices)) {
        const completeList = sanitizeVoiceCloneVoices(p.voices, p.voices.length);
        totalVoiceCount = completeList.length;
        nextVoices = completeList.slice(0, VOICE_CLONE_MAX_VOICES);
        const pinId = (p.clearKey === true || !nextKey || !nextWs)
          ? ''
          : (Object.prototype.hasOwnProperty.call(p, 'activeVoiceId')
            ? String(p.activeVoiceId || '').trim()
            : (sameTarget ? cur.activeVoiceId : ''));
        if (pinId && !nextVoices.some(function (v) { return v.id === pinId; })) {
          const pinned = completeList.find(function (v) { return v.id === pinId && isVoiceCloneReadyItem(v); });
          if (pinned) {
            nextVoices = nextVoices.slice(0, Math.max(0, VOICE_CLONE_MAX_VOICES - 1)).concat([pinned]);
          }
        }
      } else {
        nextVoices = sameTarget ? cur.voices : [];
      }
      let desiredActive = sameTarget ? cur.activeVoiceId : '';
      if (p.clearKey === true || !nextKey || !nextWs) {
        desiredActive = '';
      } else if (Object.prototype.hasOwnProperty.call(p, 'activeVoiceId')) {
        const requested = typeof p.activeVoiceId === 'string' ? p.activeVoiceId.trim() : '';
        if (!requested) {
          desiredActive = '';
        } else {
          const hit = nextVoices.find(function (v) { return v.id === requested && isVoiceCloneReadyItem(v); });
          if (!hit) {
            return { ok: false, err: '所选音色尚未就绪或未完成实测，无法启用为口语音色' };
          }
          desiredActive = hit.id;
        }
      } else if (desiredActive) {
        const stillReady = nextVoices.some(function (v) { return v.id === desiredActive && isVoiceCloneReadyItem(v); });
        if (!stillReady) desiredActive = '';
      }
      next = {
        regionId: nextRegion || 'cn-beijing',
        workspaceId: nextWs,
        apiKey: nextKey,
        voices: nextVoices,
        totalVoiceCount: totalVoiceCount,
        activeVoiceId: desiredActive,
        revision: nextRevision,
        updatedAt: Date.now()
      };
    }
    // 落盘前先递增版本号，使任何在途冷启动旧读无法再把旧密钥写回内存
    voiceCloneCfgVersion++;
    bumpedBeforeWrite = true;
    if (typeof caches !== 'undefined' && caches && typeof caches.open === 'function') {
      try {
        const cache = await caches.open(ONBOARD_CACHE_NAME);
        if (!cache || typeof cache.put !== 'function') {
          throw new Error('Cache API 不可用');
        }
        await cache.put(
          VOICE_CLONE_CFG_CACHE_URL,
          new Response(JSON.stringify(next), {
            headers: { 'Content-Type': 'application/json' }
          })
        );
      } catch (e) {
        voiceCloneCfgMem = null;
        return { ok: false, err: '保存声音克隆配置失败：' + String((e && e.message) || e) };
      }
    }
    voiceCloneCfgRevisionMem = next.revision;
    voiceCloneCfgMem = next;
    return cloneVoiceCloneConfig(next);
  } finally {
    if (bumpedBeforeWrite) voiceCloneCfgVersion++;
    release();
  }
}

async function buildPublicVoiceCloneConfig(cfg, isExtSender) {
  const c = sanitizeVoiceCloneConfig(cfg, DEFAULT_VOICE_CLONE_CONFIG);
  const origin = buildVoiceCloneOrigin(c.regionId, c.workspaceId);
  const hostGranted = origin ? await hasHostPermission(origin + '/*') : false;
  const hasKey = Boolean(c.apiKey);
  const configured = Boolean(origin && hasKey);
  const allVoices = c.voices.map(function (v) {
    return { id: v.id, shortId: v.shortId, model: v.model, name: v.name, verified: v.verified, status: v.status };
  });
  // 隐私保护：发往课程页（非扩展发送方）时，若未保存密钥则不暴露任何私人音色名称与完整 ID
  const exposeVoices = Boolean(isExtSender) || configured;
  const voices = exposeVoices ? allVoices : [];
  // 待实测模型的音色必须在克隆页试听成功（verified）后才可供免录音使用
  const readyVoices = exposeVoices ? allVoices.filter(isVoiceCloneReadyItem) : [];
  const activeVoiceId = (configured && c.activeVoiceId && readyVoices.some(function (v) { return v.id === c.activeVoiceId; }))
    ? c.activeVoiceId
    : '';
  return {
    ok: true,
    model: VOICE_CLONE_MODEL,
    regionId: c.regionId,
    workspaceId: c.workspaceId,
    origin: origin,
    hasKey: hasKey,
    keyMask: maskApiKey(c.apiKey),
    hostGranted: hostGranted,
    configured: configured,
    voices: voices,
    readyVoices: readyVoices,
    activeVoiceId: activeVoiceId,
    revision: parseConfigRevision(c.revision, voiceCloneCfgRevisionMem || 0),
    maxVoices: VOICE_CLONE_MAX_VOICES,
    totalVoiceCount: isExtSender ? c.totalVoiceCount : 0,
    updatedAt: c.updatedAt
  };
}

function broadcastVoiceCloneConfigChanged(change = {}) {
  if (typeof chrome === 'undefined' || !chrome) return;
  if (chrome.tabs && typeof chrome.tabs.query === 'function' && typeof chrome.tabs.sendMessage === 'function') {
    try {
      const dispatch = function (tabs) {
        void (chrome.runtime && chrome.runtime.lastError);
        if (!Array.isArray(tabs)) return;
        for (let i = 0; i < tabs.length; i++) {
          const tid = tabs[i] && tabs[i].id;
          if (typeof tid === 'number' && tid >= 0) {
            try {
              const p = chrome.tabs.sendMessage(tid, { type: 'VOICE_CLONE_CONFIG_CHANGED' }, function () {
                void (chrome.runtime && chrome.runtime.lastError);
              });
              if (p && typeof p.catch === 'function') p.catch(function () {});
            } catch (e2) { /* ignore */ }
          }
        }
      };
      const ret = chrome.tabs.query({ url: ['https://*.unipus.cn/*'] }, dispatch);
      if (ret && typeof ret.then === 'function') {
        ret.then(dispatch, function () {});
      }
    } catch (e) { /* ignore */ }
  }
  if (chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
    try {
      const ret = chrome.runtime.sendMessage(
        Object.assign({ type: 'VOICE_CLONE_CONFIG_CHANGED' }, change),
        function () {
          void (chrome.runtime && chrome.runtime.lastError);
        }
      );
      if (ret && typeof ret.catch === 'function') {
        ret.catch(function () {});
      }
    } catch (e) { /* ignore */ }
  }
}

async function openVoiceClonePage() {
  const baseUrl = (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function')
    ? chrome.runtime.getURL('ai-settings.html')
    : 'ai-settings.html';
  const targetUrl = baseUrl + '?section=voice-clone';
  if (typeof chrome !== 'undefined' && chrome.tabs) {
    if (typeof chrome.tabs.query === 'function') {
      try {
        const tabs = await chromeTabsCall(chrome.tabs.query, [{ url: baseUrl + '*' }]);
        if (Array.isArray(tabs) && tabs.length > 0 && tabs[0] && tabs[0].id != null) {
          const tab = tabs[0];
          if (typeof chrome.tabs.update === 'function') {
            await chromeTabsCall(chrome.tabs.update, [tab.id, { active: true }]);
          }
          if (tab.windowId != null && chrome.windows && typeof chrome.windows.update === 'function') {
            await invokeChromeCallbackOrPromise(
              chrome.windows,
              chrome.windows.update,
              [tab.windowId, { focused: true }]
            ).catch(function () { /* ignore */ });
          }
          if (chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
            try {
              const p = chrome.runtime.sendMessage({ type: 'VOICE_CLONE_FOCUS' }, function () {
                void (chrome.runtime && chrome.runtime.lastError);
              });
              if (p && typeof p.catch === 'function') p.catch(function () {});
            } catch (_) { /* ignore */ }
          }
          return { ok: true };
        }
      } catch (e) { /* 回退到 tabs.create */ }
    }
    if (typeof chrome.tabs.create === 'function') {
      try {
        await chromeTabsCall(chrome.tabs.create, [{ url: targetUrl }]);
        return { ok: true };
      } catch (e) {
        return { ok: false, err: String((e && e.message) || e || 'open-voice-clone-failed') };
      }
    }
  }
  return { ok: false, err: 'tabs-unavailable' };
}

function bailianVoiceCloneError(payload, statusCode) {
  const code = payload && payload.code;
  const safeCode = /^[\w.-]{1,80}$/.test(code || '') ? code : '';
  if (safeCode === 'Arrearage') {
    const arrErr = new Error('阿里云账号已欠费（Arrearage），请先到阿里云「费用与成本」控制台结清欠费或充值后再试。');
    arrErr.statusCode = statusCode;
    return arrErr;
  }
  if (safeCode === 'AllocationQuota.FreeTierOnly') {
    const quotaErr = new Error('当前模型已开启「免费额度用完即停」且免费额度已用完（或无免费额度）。可到百炼控制台关闭该模型的「免费额度用完即停」开关（关闭后转为按量付费），或改用仍有免费额度的模型。');
    quotaErr.statusCode = statusCode;
    return quotaErr;
  }
  if (statusCode === 401 || statusCode === 403) {
    const suffix = safeCode ? ('（' + safeCode + '）') : ('（HTTP ' + statusCode + '）');
    const err = new Error('百炼拒绝访问' + suffix + '。请核对 API Key、地域、业务空间，以及该业务空间是否开通了当前模型的 HTTP 调用权限。');
    err.statusCode = statusCode;
    return err;
  }
  if (statusCode === 429) {
    const err = new Error('百炼请求过于频繁，请稍后重试。');
    err.statusCode = 429;
    err.retryable = true;
    return err;
  }
  if (code === 'BadRequest.IllegalEndpoint') {
    const endpointErr = new Error('百炼不认可当前接入地址（BadRequest.IllegalEndpoint）。请核对业务空间 ID（形如 ws-xxxx 或 llm-xxxx）及其所属地域。');
    endpointErr.statusCode = statusCode;
    return endpointErr;
  }
  const detail = safeCode || ('HTTP ' + statusCode);
  const err = new Error('百炼请求失败（' + detail + '）。');
  err.statusCode = statusCode;
  return err;
}

function readBailianSpeechStream(stream) {
  const chunks = [];
  let complete = false;
  const events = String(stream || '').replace(/\r\n?/g, '\n').split('\n\n');
  for (let i = 0; i < events.length; i++) {
    const lines = events[i].split('\n');
    const dataLines = [];
    for (let j = 0; j < lines.length; j++) {
      if (lines[j].startsWith('data:')) {
        dataLines.push(lines[j].slice(5).trimStart());
      }
    }
    const data = dataLines.join('\n');
    if (!data || data === '[DONE]') continue;
    let message;
    try {
      message = JSON.parse(data);
    } catch (e) {
      throw new Error('百炼返回了无法读取的音频流。');
    }
    if (message && message.code) {
      throw bailianVoiceCloneError(message, 200);
    }
    const output = message && message.output;
    if (output && output.audio && output.audio.data) {
      const bytes = base64ToBytes(output.audio.data);
      if (!bytes.length) throw new Error('百炼返回了无法读取的音频数据。');
      chunks.push(bytes);
    }
    if (output && output.finish_reason === 'stop') {
      complete = true;
    }
  }
  if (!complete || !chunks.length) {
    throw new Error('百炼未返回完整音频，请重试。');
  }
  return joinChunks(chunks);
}

async function callBailianVoiceClone(connection, endpoint, body, speech, outerSignal) {
  throwIfSignalAborted(outerSignal);
  const controller = new AbortController();
  let timedOut = false;
  const onOuterAbort = function () {
    controller.abort((outerSignal && outerSignal.reason) || new Error('已中止语音合成'));
  };
  if (outerSignal && typeof outerSignal.addEventListener === 'function') {
    outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }
  const timer = setTimeout(function () {
    timedOut = true;
    controller.abort();
  }, 60000);
  const headers = {
    Authorization: 'Bearer ' + connection.key,
    'Content-Type': 'application/json'
  };
  if (speech) headers['X-DashScope-SSE'] = 'enable';
  try {
    const response = await fetch(connection.origin + '/api/v1/services/audio/tts/' + endpoint, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer'
    });
    const ct = (response.headers && typeof response.headers.get === 'function')
      ? String(response.headers.get('content-type') || '')
      : '';
    if (speech && response.ok && ct.includes('text/event-stream')) {
      return readBailianSpeechStream(await response.text());
    }
    const payload = await response.json().catch(function () { return null; });
    if (!response.ok || (payload && payload.code)) {
      throw bailianVoiceCloneError(payload, response.status);
    }
    if (speech || !payload || !payload.output) {
      throw new Error('百炼返回了不完整的数据。');
    }
    return payload.output;
  } catch (error) {
    if (outerSignal && outerSignal.aborted) {
      throw new Error('已中止语音合成');
    }
    if (timedOut || controller.signal.aborted) {
      const isCreate = body && body.input && body.input.action === 'create_voice';
      throw new Error(isCreate
        ? '创建音色请求超时，请先刷新音色列表确认结果。'
        : '百炼请求超时，请重试。');
    }
    if (error instanceof TypeError) {
      const netErr = new Error('连接百炼失败，请检查网络后重试。');
      netErr.retryable = true;
      throw netErr;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    if (outerSignal && typeof outerSignal.removeEventListener === 'function') {
      outerSignal.removeEventListener('abort', onOuterAbort);
    }
  }
}

async function bailianCloneTTSWithRetry(text, voiceId, signal) {
  throwIfSignalAborted(signal);
  if (!isVoiceCloneId(voiceId)) {
    throw new Error('无效的克隆音色 ID');
  }
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    throw new Error('朗读文本为空');
  }
  const cfgRes = await readVoiceCloneConfig();
  if (!cfgRes.ok) {
    const readErr = new Error('读取声音克隆配置存储失败，请稍后重试（' + (cfgRes.err || '缓存读取异常') + '）');
    readErr.code = 'CONFIG_READ_FAILED';
    throw readErr;
  }
  const cfg = cfgRes.cfg;
  const origin = buildVoiceCloneOrigin(cfg.regionId, cfg.workspaceId);
  if (!origin || !cfg.apiKey) {
    throw new Error('未保存百炼声音克隆密钥，请先打开「声音克隆」页面保存并同步');
  }
  // 隔离安全门禁：仅放行用户在扩展隔离页（声音克隆页）显式启用的克隆音色，杜绝课程页篡改触发付费合成
  if (!cfg.activeVoiceId || cfg.activeVoiceId !== voiceId) {
    throw new Error('当前未在「声音克隆」页启用该克隆音色，已拦截付费合成');
  }
  const connection = { origin: origin, key: cfg.apiKey };
  const model = voiceCloneModelOf(voiceId);
  const saved = cfg.voices.find(function (v) { return v.id === voiceId; });
  if (!saved || !isVoiceCloneReadyItem(saved)) {
    throw new Error('该克隆音色尚未就绪或所用模型尚未实测，请先在「声音克隆」页试听成功并启用');
  }
  const body = buildCloneSpeechBody(model, cleanText, voiceId);
  async function assertConnectionCurrent() {
    if (!await hasHostPermission(origin + '/*')) {
      throw new Error('缺少百炼业务空间访问权限，请打开「声音克隆」页面重新授权并同步');
    }
    const latest = await readVoiceCloneConfig();
    if (!latest.ok || latest.cfg.revision !== cfg.revision) {
      throw new Error('声音克隆配置已变更，已停止本次合成');
    }
    throwIfSignalAborted(signal);
  }
  await assertConnectionCurrent();
  try {
    const audioBytes = await callBailianVoiceClone(connection, 'SpeechSynthesizer', body, true, signal);
    return toBase64(audioBytes);
  } catch (e) {
    if ((signal && signal.aborted) || !e || !e.retryable) throw e;
    await wait(1500);
    await assertConnectionCurrent();
    const audioBytes = await callBailianVoiceClone(connection, 'SpeechSynthesizer', body, true, signal);
    return toBase64(audioBytes);
  }
}

async function handleVoiceCloneApi(msg) {
  const action = String(msg && msg.action || '').trim();
  const inlineKey = (msg && typeof msg.apiKey === 'string') ? msg.apiKey.trim() : '';
  const cfgRes = await readVoiceCloneConfig();
  if (!cfgRes.ok && !inlineKey) {
    return {
      ok: false,
      code: 'CONFIG_READ_FAILED',
      err: '读取声音克隆配置存储失败，请稍后重试（' + (cfgRes.err || '缓存读取异常') + '）'
    };
  }
  const cfg = cfgRes.ok ? cfgRes.cfg : cloneVoiceCloneConfig(DEFAULT_VOICE_CLONE_CONFIG);
  if (!inlineKey && msg && msg.expectedRevision !== undefined && msg.expectedRevision !== null && msg.expectedRevision !== '') {
    const currentRevision = Math.max(parseConfigRevision(cfg.revision, 0), voiceCloneCfgRevisionMem || 0);
    const expectedRev = Number(msg.expectedRevision);
    if (!Number.isFinite(expectedRev) || expectedRev !== currentRevision) {
      return {
        ok: false,
        code: 'CONFIG_CONFLICT',
        currentRevision: currentRevision,
        err: '后台声音克隆密钥或配置已在其他标签页更改，请刷新本页状态后重试。'
      };
    }
  }
  const regionId = sanitizeVoiceCloneRegion(msg && msg.regionId, cfg.regionId);
  const workspaceId = (msg && msg.workspaceId !== undefined && msg.workspaceId !== null && String(msg.workspaceId).trim())
    ? sanitizeVoiceCloneWorkspaceId(String(msg.workspaceId), '')
    : cfg.workspaceId;
  const origin = buildVoiceCloneOrigin(regionId, workspaceId);
  if (!origin) {
    return { ok: false, err: '请选择业务空间的地域，并填写有效的业务空间 ID。' };
  }
  const sameSavedTarget = regionId === cfg.regionId && workspaceId === cfg.workspaceId;
  const key = inlineKey || (sameSavedTarget ? cfg.apiKey : '');
  if (!key || !/^[!-~]+$/.test(key)) {
    return { ok: false, err: '请填写该地域的百炼 API Key。' };
  }
  if (!await hasHostPermission(origin + '/*')) {
    return { ok: false, err: '请授权访问所选百炼业务空间后重试。' };
  }
  const connection = { origin: origin, key: key };
  try {
    if (action === 'create_voice') {
      const audio = String(msg.audio || '');
      if (!/^data:audio\/(?:wav|mpeg|mp4);base64,[A-Za-z0-9+/=]+$/.test(audio)) {
        return { ok: false, err: '无法读取参考录音。' };
      }
      const targetModel = (msg && typeof msg.targetModel === 'string' && VOICE_CLONE_MODELS[msg.targetModel])
        ? msg.targetModel
        : VOICE_CLONE_MODEL;
      if (!isVoiceCloneModelSupportedInRegion(targetModel, regionId)) {
        return { ok: false, err: '所选模型在当前地域暂不支持声音复刻，请切换支持该地域的模型或改用华北 2（北京）地域。' };
      }
      const output = await callBailianVoiceClone(connection, 'customization', {
        model: 'voice-enrollment',
        input: { action: 'create_voice', target_model: targetModel, prefix: VOICE_CLONE_PREFIX, audio: audio }
      }, false);
      return { ok: true, output: output };
    }
    if (action === 'query_voice') {
      if (!isVoiceCloneId(msg.voiceId)) return { ok: false, err: '无效的音色 ID。' };
      const output = await callBailianVoiceClone(connection, 'customization', {
        model: 'voice-enrollment',
        input: { action: 'query_voice', voice_id: msg.voiceId }
      }, false);
      return { ok: true, output: output };
    }
    if (action === 'list_voice') {
      const pageSize = Math.max(1, Math.min(50, Number(msg.pageSize) || 10));
      const pageIndex = Math.max(0, Math.floor(Number(msg.pageIndex) || 0));
      const output = await callBailianVoiceClone(connection, 'customization', {
        model: 'voice-enrollment',
        input: { action: 'list_voice', prefix: VOICE_CLONE_PREFIX, page_size: pageSize, page_index: pageIndex }
      }, false);
      return { ok: true, output: output };
    }
    if (action === 'delete_voice') {
      if (!isVoiceCloneId(msg.voiceId)) return { ok: false, err: '无效的音色 ID。' };
      const output = await callBailianVoiceClone(connection, 'customization', {
        model: 'voice-enrollment',
        input: { action: 'delete_voice', voice_id: msg.voiceId }
      }, false);
      return { ok: true, output: output };
    }
    if (action === 'synthesize') {
      const text = String(msg.text || '').trim();
      if (!isVoiceCloneId(msg.voiceId) || !text) {
        return { ok: false, err: '请选择可用音色并填写朗读文本。' };
      }
      const bytes = await callBailianVoiceClone(connection, 'SpeechSynthesizer',
        buildCloneSpeechBody(voiceCloneModelOf(msg.voiceId), text, msg.voiceId), true);
      return { ok: true, b64: toBase64(bytes) };
    }
    return { ok: false, err: '不支持的克隆操作。' };
  } catch (e) {
    return { ok: false, err: String((e && e.message) || e) };
  }
}

function invokeChromeCallbackOrPromise(ctx, fn, args) {
  return new Promise(function (resolve, reject) {
    if (typeof fn !== 'function') {
      reject(new Error('chrome api 不可用'));
      return;
    }
    let settled = false;
    const done = function (res) {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    const fail = function (err) {
      if (settled) return;
      settled = true;
      reject(err instanceof Error ? err : new Error(String((err && err.message) || err || 'chrome api error')));
    };
    const cb = function (res) {
      const le = (typeof chrome !== 'undefined' && chrome.runtime) ? chrome.runtime.lastError : null;
      if (le) {
        fail(new Error(le.message || String(le)));
        return;
      }
      done(res);
    };
    try {
      const callArgs = Array.isArray(args) ? args.slice() : [];
      callArgs.push(cb);
      const ret = fn.apply(ctx, callArgs);
      if (ret && typeof ret.then === 'function') {
        ret.then(done, fail);
      }
    } catch (e) {
      fail(e);
    }
  });
}

function chromeDebuggerCall(methodName, args) {
  if (typeof chrome === 'undefined' || !chrome || !chrome.debugger || typeof chrome.debugger[methodName] !== 'function') {
    return Promise.reject(new Error('chrome.debugger.' + methodName + ' 不可用'));
  }
  return invokeChromeCallbackOrPromise(chrome.debugger, chrome.debugger[methodName], args);
}

async function ensureAttach(tabId) {
  if (attachedTabs.has(tabId)) return true;
  const inflight = attachingByTab.get(tabId);
  if (inflight) return inflight;
  const seqAtStart = debuggerSeqByTab.get(tabId) || 0;
  const p = (async function () {
    let attachedNow = false;
    try {
      await chromeDebuggerCall('attach', [{ tabId: tabId }, '1.3']);
      attachedNow = true;
    } catch (e) {
      const msg = String((e && e.message) || e);
      // 仅当本扩展自身已附着（如 SW 重启后集合丢失）时补记并返回 true；外部调试器占用则不误判
      if (/already attached/i.test(msg) && !/another debugger/i.test(msg)) {
        attachedNow = true;
      }
    } finally {
      if (attachingByTab.get(tabId) === p) {
        attachingByTab.delete(tabId);
      }
    }
    if (!attachedNow) return false;
    if ((debuggerSeqByTab.get(tabId) || 0) !== seqAtStart) {
      try {
        await chromeDebuggerCall('detach', [{ tabId: tabId }]);
      } catch (e2) { /* 已关闭或未附着时忽略 */ }
      attachedTabs.delete(tabId);
      return false;
    }
    attachedTabs.add(tabId);
    return true;
  })();
  attachingByTab.set(tabId, p);
  return p;
}

async function detach(tabId) {
  bumpDebuggerSeq(tabId);
  const inflight = attachingByTab.get(tabId);
  attachingByTab.delete(tabId);
  if (inflight) {
    try { await inflight; } catch (e) { /* 忽略在途附着异常 */ }
  }
  try {
    await chromeDebuggerCall('detach', [{ tabId: tabId }]);
  } catch (e) { /* 未附着时忽略 */ }
  attachedTabs.delete(tabId);
}

async function clickAt(tabId, x, y) {
  const base = { x: x, y: y, button: 'left', clickCount: 1 };
  await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchMouseEvent',
    Object.assign({ type: 'mouseMoved', buttons: 0 }, base)]);
  await wait(50);
  await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchMouseEvent',
    Object.assign({ type: 'mousePressed', buttons: 1 }, base)]);
  await wait(40);
  await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchMouseEvent',
    Object.assign({ type: 'mouseReleased', buttons: 0 }, base)]);
}

async function pointerAction(tabId, msg) {
  const kind = String((msg && msg.kind) || 'click').toLowerCase();
  const x = Math.round(Number(msg && msg.x) || 0);
  const y = Math.round(Number(msg && msg.y) || 0);
  const button = (msg && msg.button === 'right') ? 'right' : 'left';
  const buttonsDown = button === 'right' ? 2 : 1;
  if (kind === 'click') {
    await clickAt(tabId, x, y);
    return;
  }
  if (kind === 'move') {
    await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: x, y: y, button: 'none', buttons: Number(msg && msg.buttons) || 0
    }]);
    return;
  }
  if (kind === 'down') {
    await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: x, y: y, button: 'none', buttons: 0
    }]);
    await wait(25);
    await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchMouseEvent', {
      type: 'mousePressed', x: x, y: y, button: button, buttons: buttonsDown, clickCount: 1
    }]);
    return;
  }
  if (kind === 'up') {
    await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: x, y: y, button: button, buttons: 0, clickCount: 1
    }]);
    return;
  }
  if (kind === 'drag') {
    const toX = Math.round(Number(msg && msg.toX) || x);
    const toY = Math.round(Number(msg && msg.toY) || y);
    const steps = Math.max(3, Math.min(12, Number(msg && msg.steps) || 6));
    await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: x, y: y, button: 'none', buttons: 0
    }]);
    await wait(30);
    let lastX = x;
    let lastY = y;
    let completedMoves = false;
    try {
      await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchMouseEvent', {
        type: 'mousePressed', x: x, y: y, button: button, buttons: buttonsDown, clickCount: 1
      }]);
      await wait(60);
      for (let i = 1; i <= steps; i++) {
        const ratio = i / steps;
        const mx = Math.round(x + (toX - x) * ratio);
        const my = Math.round(y + (toY - y) * ratio);
        await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchMouseEvent', {
          type: 'mouseMoved', x: mx, y: my, button: button, buttons: buttonsDown
        }]);
        lastX = mx;
        lastY = my;
        await wait(35);
      }
      // 进入新落点时浏览器可能只派发 dragenter，再发送一次移动以触发 dragover。
      await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: lastX, y: lastY, button: button, buttons: buttonsDown
      }]);
      await wait(75);
      completedMoves = true;
    } finally {
      if (!completedMoves) {
        // 先取消未完成的原生拖拽，再释放按键，避免在途经的题目行落下。
        try { await keyAction(tabId, { key: 'Escape' }); } catch (e) { /* 继续尝试释放 */ }
      }
      try {
        await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchMouseEvent', {
          type: 'mouseReleased', x: lastX, y: lastY, button: button, buttons: 0, clickCount: 1
        }]);
      } catch (releaseErr) {
        if (completedMoves) throw releaseErr;
      }
    }
  }
}

const CDP_KEY_MAP = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 }
};

async function keyAction(tabId, msg) {
  const rawKey = String((msg && msg.key) || '').trim();
  if (!rawKey) return;
  const spec = CDP_KEY_MAP[rawKey] || {
    key: rawKey,
    code: rawKey.length === 1 && /[a-z]/i.test(rawKey) ? ('Key' + rawKey.toUpperCase()) : rawKey,
    windowsVirtualKeyCode: rawKey.length === 1 ? rawKey.toUpperCase().charCodeAt(0) : 0,
    text: rawKey.length === 1 ? rawKey : undefined
  };
  const modifiers = Number(msg && msg.modifiers) || 0;
  const downParams = {
    type: spec.text ? 'keyDown' : 'rawKeyDown',
    key: spec.key,
    code: spec.code,
    windowsVirtualKeyCode: spec.windowsVirtualKeyCode || 0,
    nativeVirtualKeyCode: spec.windowsVirtualKeyCode || 0,
    modifiers: modifiers
  };
  if (spec.text && !(modifiers & 2) && !(modifiers & 4)) {
    downParams.text = spec.text;
    downParams.unmodifiedText = spec.text;
  }
  await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchKeyEvent', downParams]);
  await wait(30);
  await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: spec.key,
    code: spec.code,
    windowsVirtualKeyCode: spec.windowsVirtualKeyCode || 0,
    nativeVirtualKeyCode: spec.windowsVirtualKeyCode || 0,
    modifiers: modifiers
  }]);
}

async function insertTextAction(tabId, text) {
  const s = String(text == null ? '' : text);
  await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Input.insertText', { text: s }]);
}

const INTERACTIVE_AX_ROLES = {
  button: true, checkbox: true, radio: true, combobox: true, listbox: true,
  option: true, textbox: true, searchbox: true, spinbutton: true, slider: true,
  tab: true, menuitem: true, menuitemcheckbox: true, menuitemradio: true, switch: true
};

const QUIZ_CONTAINER_AX_SELECTORS = [
  '[class*="pclayout--main"]',
  '[class*="pclayout"]',
  'main',
  'article'
];

const INTERACTIVE_DOM_TAGS = {
  BUTTON: true,
  INPUT: true,
  SELECT: true,
  TEXTAREA: true,
  OPTION: true,
  A: true
};

function hasInteractiveDomMarker(domNode) {
  if (!domNode || typeof domNode !== 'object') return false;
  const tag = String(domNode.nodeName || domNode.localName || '').toUpperCase();
  if (INTERACTIVE_DOM_TAGS[tag]) return true;
  const attrs = Array.isArray(domNode.attributes) ? domNode.attributes : [];
  for (let i = 0; i + 1 < attrs.length; i += 2) {
    const k = String(attrs[i] || '').toLowerCase();
    const v = String(attrs[i + 1] || '');
    if (k === 'role' || k === 'tabindex' || k === 'contenteditable' || k.indexOf('aria-') === 0) {
      return true;
    }
    if (k === 'class' && /(?:select|option|radio|checkbox|switch|btn|button|input|dropdown)/i.test(v)) {
      return true;
    }
  }
  return false;
}

function collectDomSubtreeInfo(rootNode) {
  const backendIds = new Set();
  const candidateBackendIds = [];
  const seenCandidates = new Set();
  const stack = rootNode ? [rootNode] : [];
  let visited = 0;
  while (stack.length > 0 && visited < 3000) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object') continue;
    visited++;
    const bId = Number(cur.backendNodeId);
    if (Number.isInteger(bId) && bId > 0) {
      backendIds.add(bId);
      if (hasInteractiveDomMarker(cur) && !seenCandidates.has(bId)) {
        seenCandidates.add(bId);
        candidateBackendIds.push(bId);
      }
    }
    if (Array.isArray(cur.children)) {
      for (let i = cur.children.length - 1; i >= 0; i--) {
        stack.push(cur.children[i]);
      }
    }
    if (Array.isArray(cur.shadowRoots)) {
      for (let i = cur.shadowRoots.length - 1; i >= 0; i--) {
        stack.push(cur.shadowRoots[i]);
      }
    }
    if (cur.contentDocument && typeof cur.contentDocument === 'object') {
      stack.push(cur.contentDocument);
    }
  }
  return { backendIds: backendIds, candidateBackendIds: candidateBackendIds };
}

function formatCompactAxNodes(nodes, allowedBackendIds) {
  const out = [];
  const seenKeys = new Set();
  const list = Array.isArray(nodes) ? nodes : [];
  for (let i = 0; i < list.length && out.length < 60; i++) {
    const n = list[i];
    if (!n || n.ignored) continue;
    if (allowedBackendIds && allowedBackendIds.size > 0) {
      const bId = Number(n.backendDOMNodeId);
      if (!Number.isInteger(bId) || !allowedBackendIds.has(bId)) continue;
    }
    const role = String((n.role && n.role.value) || '').toLowerCase();
    if (!INTERACTIVE_AX_ROLES[role]) continue;
    const name = String((n.name && n.name.value) || '').replace(/\s+/g, ' ').trim();
    const val = (n.value && n.value.value != null) ? String(n.value.value).replace(/\s+/g, ' ').trim() : '';
    if (!name && !val) continue;
    // 跳过扩展自身面板内的无障碍节点
    if (/^(?:练一练助手|基础模式|AI 模式|全托管|大肥鱼模式|一键提交|AI 一键|直接写分|免录音|抓原音)/.test(name)) continue;
    const dedupKey = n.nodeId != null
      ? ('ax:' + String(n.nodeId))
      : (n.backendDOMNodeId != null ? ('dom:' + String(n.backendDOMNodeId)) : (role + '|' + name + '|' + val));
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    const item = { role: role, name: name.slice(0, 120) };
    if (val) item.value = val.slice(0, 120);
    if (Array.isArray(n.properties)) {
      for (let j = 0; j < n.properties.length; j++) {
        const prop = n.properties[j];
        if (!prop || !prop.value) continue;
        if (prop.name === 'checked' && prop.value.value !== undefined) item.checked = prop.value.value;
        else if (prop.name === 'expanded' && prop.value.value !== undefined) item.expanded = prop.value.value;
        else if (prop.name === 'disabled' && prop.value.value) item.disabled = true;
        else if (prop.name === 'selected' && prop.value.value) item.selected = true;
      }
    }
    out.push(item);
  }
  return out;
}

function buildAxContainerSelectors(containerHint) {
  const list = [];
  const pushUnique = function (sel) {
    const s = String(sel || '').trim();
    if (s && list.indexOf(s) < 0) list.push(s);
  };
  if (typeof containerHint === 'string') {
    pushUnique(containerHint);
  } else if (containerHint && typeof containerHint === 'object') {
    if (typeof containerHint.selector === 'string') pushUnique(containerHint.selector);
    if (typeof containerHint.id === 'string' && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(containerHint.id.trim())) {
      pushUnique('#' + containerHint.id.trim());
    }
    if (typeof containerHint.className === 'string') {
      const classes = containerHint.className.trim().split(/\s+/).filter(function (c) {
        return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(c);
      });
      if (classes.length) {
        pushUnique('.' + classes.join('.'));
      }
    }
  }
  for (let i = 0; i < QUIZ_CONTAINER_AX_SELECTORS.length; i++) {
    pushUnique(QUIZ_CONTAINER_AX_SELECTORS[i]);
  }
  return list;
}

async function getCompactAxTree(tabId, containerHint) {
  try {
    await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'DOM.enable', {}]);
  } catch (e) { /* 某些版本无需 enable */ }
  try {
    await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Accessibility.enable', {}]);
  } catch (e) { /* 某些版本无需 enable */ }

  let rootNodeId = 0;
  try {
    const docRes = await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'DOM.getDocument', { depth: 1 }]);
    rootNodeId = docRes && docRes.root && Number(docRes.root.nodeId) > 0 ? Number(docRes.root.nodeId) : 0;
  } catch (e) {
    return [];
  }
  if (!rootNodeId) return [];

  const selectors = buildAxContainerSelectors(containerHint);
  let containerNodeId = 0;
  for (let i = 0; i < selectors.length; i++) {
    try {
      const qRes = await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'DOM.querySelector', {
        nodeId: rootNodeId,
        selector: selectors[i]
      }]);
      if (qRes && Number(qRes.nodeId) > 0) {
        containerNodeId = Number(qRes.nodeId);
        break;
      }
    } catch (e) { /* 继续尝试下一优先级的题区选择器 */ }
  }
  // 页面上找不到任何明确题区容器直接返回空数组，绝不回退全页抓取
  if (!containerNodeId) return [];

  let partialNodes = [];
  try {
    const partialRes = await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Accessibility.getPartialAXTree', {
      nodeId: containerNodeId,
      fetchRelatives: false
    }]);
    if (partialRes && Array.isArray(partialRes.nodes)) {
      partialNodes = partialRes.nodes;
    }
  } catch (e) { /* 忽略局部树查询异常，尝试 DOM 子树补充 */ }

  const directItems = formatCompactAxNodes(partialNodes, null);
  if (partialNodes.length > 1 && directItems.length > 0) {
    return directItems;
  }

  let subtreeInfo = { backendIds: new Set(), candidateBackendIds: [] };
  try {
    const descRes = await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'DOM.describeNode', {
      nodeId: containerNodeId,
      depth: -1,
      pierce: true
    }]);
    if (descRes && descRes.node) {
      subtreeInfo = collectDomSubtreeInfo(descRes.node);
    }
  } catch (e) { /* 忽略 describeNode 异常 */ }

  if (subtreeInfo.candidateBackendIds.length > 0) {
    const gathered = partialNodes.slice();
    const limit = Math.min(80, subtreeInfo.candidateBackendIds.length);
    for (let i = 0; i < limit; i++) {
      try {
        const subRes = await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Accessibility.getPartialAXTree', {
          backendNodeId: subtreeInfo.candidateBackendIds[i],
          fetchRelatives: false
        }]);
        if (subRes && Array.isArray(subRes.nodes) && subRes.nodes.length) {
          for (let j = 0; j < subRes.nodes.length; j++) {
            gathered.push(subRes.nodes[j]);
          }
        }
      } catch (e) { /* 跳过失效节点 */ }
      if (formatCompactAxNodes(gathered, null).length >= 60) break;
    }
    const candidateItems = formatCompactAxNodes(gathered, null);
    if (candidateItems.length > 0) {
      return candidateItems;
    }
  }

  if (subtreeInfo.backendIds.size > 0) {
    try {
      const fullRes = await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Accessibility.getFullAXTree', { depth: 12 }]);
      const fullNodes = (fullRes && Array.isArray(fullRes.nodes)) ? fullRes.nodes : [];
      return formatCompactAxNodes(fullNodes, subtreeInfo.backendIds);
    } catch (e) { /* 忽略 */ }
  }

  return directItems;
}

async function capturePageScreenshot(tabId, clipOpt) {
  if (!clipOpt || typeof clipOpt !== 'object' || Array.isArray(clipOpt)) {
    return '';
  }
  const rawW = Number(clipOpt.width);
  const rawH = Number(clipOpt.height);
  if (!Number.isFinite(rawW) || !Number.isFinite(rawH)) {
    return '';
  }
  const w = Math.round(rawW);
  const h = Math.round(rawH);
  if (w < 40 || h < 40) {
    return '';
  }
  const rawX = Number(clipOpt.x);
  const rawY = Number(clipOpt.y);
  const rawScale = Number(clipOpt.scale);
  const params = {
    format: 'jpeg',
    quality: 70,
    fromSurface: true,
    clip: {
      x: Math.max(0, Number.isFinite(rawX) ? Math.round(rawX) : 0),
      y: Math.max(0, Number.isFinite(rawY) ? Math.round(rawY) : 0),
      width: Math.min(1600, w),
      height: Math.min(2000, h),
      scale: (Number.isFinite(rawScale) && rawScale > 0) ? Math.min(1.5, rawScale) : 1
    }
  };
  const r = await chromeDebuggerCall('sendCommand', [{ tabId: tabId }, 'Page.captureScreenshot', params]);
  const b64 = r && typeof r.data === 'string' ? r.data : '';
  // 上限 450KB Base64，避免超大截图拖慢或超请求体限制
  if (!b64 || b64.length > 620000) return '';
  return 'data:image/jpeg;base64,' + b64;
}

if (typeof chrome !== 'undefined' && chrome.debugger && chrome.debugger.onDetach && chrome.debugger.onDetach.addListener) {
  chrome.debugger.onDetach.addListener(function (source) {
    if (source && source.tabId != null) {
      bumpDebuggerSeq(source.tabId);
      attachingByTab.delete(source.tabId);
      attachedTabs.delete(source.tabId);
    }
  });
}

function purgeLogsByTab(tid) {
  mediaByTab.delete(tid);
  submitReceiptsByTab.delete(tid);
  for (const [requestId, start] of submitRequestStarts) {
    if (start.tabId === tid) submitRequestStarts.delete(requestId);
  }
}

function detachTabDebuggerIfNeeded(tid) {
  const hadTracked = attachedTabs.has(tid) || attachingByTab.has(tid);
  if (hadTracked) {
    detach(tid);
    return;
  }
  // SW 重启后内存状态可能丢失，如浏览器支持 getTargets 则补充核查该标签页是否仍挂有本扩展调试器
  if (typeof chrome !== 'undefined' && chrome.debugger && typeof chrome.debugger.getTargets === 'function') {
    try {
      const checkTargets = function (targets) {
        void (chrome.runtime && chrome.runtime.lastError);
        if (Array.isArray(targets) && targets.some(function (t) { return t && t.tabId === tid && t.attached; })) {
          detach(tid);
        }
      };
      const ret = chrome.debugger.getTargets(checkTargets);
      if (ret && typeof ret.then === 'function') {
        ret.then(checkTargets, function () { /* ignore */ });
      }
    } catch (e) { /* ignore */ }
  }
}

function cleanupTabSession(tid, opts) {
  if (tid == null || tid < 0) return;
  const o = opts && typeof opts === 'object' ? opts : {};
  bumpDebuggerSeq(tid);
  if (o.detachDebugger) {
    detachTabDebuggerIfNeeded(tid);
  } else {
    attachingByTab.delete(tid);
    attachedTabs.delete(tid);
  }
  purgeLogsByTab(tid);
  abortActiveAiRequests('', tid, { allowSystem: true });
  for (const [key, controller] of activeTtsControllers) {
    if (key.startsWith(tid + ':')) controller.abort();
  }
  for (const [key, controller] of activeOriginalAudioControllers) {
    if (key.startsWith(tid + ':')) controller.abort();
  }
}

if (chrome.tabs && chrome.tabs.onRemoved && chrome.tabs.onRemoved.addListener) {
  chrome.tabs.onRemoved.addListener(function (tid) {
    cleanupTabSession(tid, { detachDebugger: false });
  });
}

if (chrome.tabs && chrome.tabs.onUpdated && chrome.tabs.onUpdated.addListener) {
  chrome.tabs.onUpdated.addListener(function (tid, changeInfo) {
    if (tid == null || tid < 0 || !changeInfo || typeof changeInfo !== 'object') return;
    const isReloadOrCrossDoc = changeInfo.status === 'loading';
    const leftPracticePage = !!(changeInfo.url && !UNIPUS_PRACTICE_URL_RE.test(String(changeInfo.url)));
    if (isReloadOrCrossDoc || leftPracticePage) {
      cleanupTabSession(tid, { detachDebugger: true });
    }
  });
}

/* ---------------- 扩展隔离引导状态（Cache API + 内存降级） ---------------- */
const ONBOARD_CACHE_NAME = 'unipus-helper-state-v1';
const ONBOARD_CACHE_URL = 'https://unipus-helper.local/onboard-state';
const ARCHIVE_CACHE_NAME = 'unipus-helper-archive-v1';
const ARCHIVE_BUCKET_SPEC = {
  logs: {
    url: 'https://unipus-helper.local/archive/logs',
    max: 2000
  },
  chat: {
    url: 'https://unipus-helper.local/archive/chat',
    max: 1000
  }
};
const archiveMem = { logs: null, chat: null };
const archiveMetaMem = { logs: null, chat: null };
const archiveOpSeq = { logs: 0, chat: 0 };
const archiveWriteChains = { logs: Promise.resolve(), chat: Promise.resolve() };

function normalizeScopedIntMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = Number(raw[k]);
    if (k && Number.isFinite(v) && v > 0) {
      out[k] = Math.floor(v);
    }
  }
  return out;
}

function normalizeArchiveMeta(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const ep = Number(src.epoch);
  const epoch = (Number.isFinite(ep) && ep >= 0) ? Math.floor(ep) : 0;
  const ca = Number(src.clearedAt);
  const clearedAt = (Number.isFinite(ca) && ca >= 0) ? Math.floor(ca) : 0;
  const scopedClearedAt = normalizeScopedIntMap(src.scopedClearedAt);
  let globalEpoch = 0;
  if (src.globalEpoch != null) {
    const gep = Number(src.globalEpoch);
    if (Number.isFinite(gep) && gep >= 0) {
      globalEpoch = Math.min(epoch, Math.floor(gep));
    }
  } else if (clearedAt > 0 && Object.keys(scopedClearedAt).length === 0) {
    globalEpoch = epoch;
  }
  return {
    epoch: epoch,
    globalEpoch: globalEpoch,
    clearedAt: clearedAt,
    scopedClearedAt: scopedClearedAt,
    scopedClearedEpoch: normalizeScopedIntMap(src.scopedClearedEpoch)
  };
}

function cloneArchiveMeta(meta) {
  const m = normalizeArchiveMeta(meta);
  return {
    epoch: m.epoch,
    globalEpoch: m.globalEpoch,
    clearedAt: m.clearedAt,
    scopedClearedAt: Object.assign({}, m.scopedClearedAt),
    scopedClearedEpoch: Object.assign({}, m.scopedClearedEpoch)
  };
}

function normalizeArchiveScopeAcct(rawAcct, anonOnly) {
  if (anonOnly === true) return 'anon';
  const s = String(rawAcct || '').trim();
  if (!s || s === 'anon') return 'anon';
  if (s.startsWith('uid:')) return 'uid:' + s.slice(4);
  if (s.startsWith('tok:')) return s;
  return 'uid:' + s;
}

function buildArchiveScopeKey(acctKey, svcKey) {
  return JSON.stringify([acctKey || '*', svcKey || '*']);
}

function parseClearScopeOpt(bucket, rawScope) {
  if (!rawScope || typeof rawScope !== 'object' || rawScope.all === true) return null;
  const scopeAcct = typeof rawScope.accountSig === 'string' ? rawScope.accountSig.trim() : '';
  const scopeSvc = (bucket === 'chat' && typeof rawScope.serviceSig === 'string') ? rawScope.serviceSig.trim() : '';
  const scopeAnonOnly = rawScope.anonOnly === true;
  const hasAcct = scopeAnonOnly || (!!scopeAcct && scopeAcct !== 'anon');
  if (!hasAcct && !scopeSvc) return null;
  const acctKey = scopeAnonOnly ? 'anon' : (hasAcct ? normalizeArchiveScopeAcct(scopeAcct, false) : '*');
  const svcKey = scopeSvc || '*';
  return {
    accountSig: scopeAcct,
    serviceSig: scopeSvc,
    anonOnly: scopeAnonOnly,
    scopeKey: buildArchiveScopeKey(acctKey, svcKey)
  };
}

function doesArchiveAccountMatch(itemAcctRaw, scopeAcct, scopeAnonOnly) {
  const itAcct = String(itemAcctRaw || '').trim();
  if (scopeAnonOnly === true) {
    return !itAcct || itAcct === 'anon';
  }
  if (scopeAcct && scopeAcct !== 'anon') {
    if (itAcct === scopeAcct) return true;
    if (scopeAcct.startsWith('uid:') && itAcct === scopeAcct.slice(4)) return true;
    if (itAcct.startsWith('uid:') && ('uid:' + scopeAcct) === itAcct) return true;
    return false;
  }
  return true;
}

function doesItemMatchClearScope(bucket, it, scope) {
  if (!it || typeof it !== 'object') return false;
  if (!doesArchiveAccountMatch(it.accountSig, scope.accountSig, scope.anonOnly)) {
    return false;
  }
  if (bucket === 'chat' && scope.serviceSig) {
    const itSvc = typeof it.serviceSig === 'string' ? it.serviceSig.trim() : '';
    if (itSvc !== scope.serviceSig) return false;
  }
  return true;
}

function getArchiveItemScopeCandidates(bucket, it) {
  if (!it || typeof it !== 'object') return [];
  const itAcct = normalizeArchiveScopeAcct(it.accountSig, false);
  const itSvc = (bucket === 'chat' && typeof it.serviceSig === 'string') ? it.serviceSig.trim() : '';
  const candidates = [
    buildArchiveScopeKey(itAcct, '*'),
    buildArchiveScopeKey('*', '*')
  ];
  if (bucket === 'chat' && itSvc) {
    candidates.push(buildArchiveScopeKey(itAcct, itSvc));
    candidates.push(buildArchiveScopeKey('*', itSvc));
  }
  return candidates;
}

function isItemClearedByScopedMeta(bucket, it, itemTime, scopedClearedAt) {
  if (!it || typeof it !== 'object' || !scopedClearedAt || typeof scopedClearedAt !== 'object') return false;
  if (!Object.keys(scopedClearedAt).length) return false;
  const candidates = getArchiveItemScopeCandidates(bucket, it);
  for (let i = 0; i < candidates.length; i++) {
    const clearedTs = Number(scopedClearedAt[candidates[i]]);
    if (Number.isFinite(clearedTs) && clearedTs > 0 && itemTime <= clearedTs) {
      return true;
    }
  }
  return false;
}

function isItemClearedByScopedEpoch(bucket, it, reqEpoch, scopedClearedEpoch) {
  if (!it || typeof it !== 'object' || !scopedClearedEpoch || typeof scopedClearedEpoch !== 'object') return false;
  if (!Object.keys(scopedClearedEpoch).length) return false;
  const candidates = getArchiveItemScopeCandidates(bucket, it);
  for (let i = 0; i < candidates.length; i++) {
    const clearedEp = Number(scopedClearedEpoch[candidates[i]]);
    if (Number.isFinite(clearedEp) && clearedEp > 0 && reqEpoch < clearedEp) {
      return true;
    }
  }
  return false;
}

function filterArchiveItemsByMeta(bucket, list, meta) {
  if (!Array.isArray(list) || !list.length) return [];
  const hasGlobalClear = meta.clearedAt > 0;
  const hasScopedClear = !!(meta.scopedClearedAt && Object.keys(meta.scopedClearedAt).length > 0);
  if (!hasGlobalClear && !hasScopedClear) return list;
  return list.filter(function (it) {
    const t = getArchiveItemTime(bucket, it);
    if (hasGlobalClear && t <= meta.clearedAt) return false;
    if (hasScopedClear && isItemClearedByScopedMeta(bucket, it, t, meta.scopedClearedAt)) return false;
    return true;
  });
}

function parseArchiveRecord(bucket, raw, max) {
  let meta = { epoch: 0, globalEpoch: 0, clearedAt: 0, scopedClearedAt: {}, scopedClearedEpoch: {} };
  let list = [];
  let isEnvelope = false;
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.__archiveEnvelope === true) {
    isEnvelope = true;
    meta = normalizeArchiveMeta({
      epoch: raw.epoch,
      globalEpoch: raw.globalEpoch,
      clearedAt: raw.clearedAt,
      scopedClearedAt: raw.scopedClearedAt,
      scopedClearedEpoch: raw.scopedClearedEpoch
    });
    list = Array.isArray(raw.items) ? raw.items : [];
  } else if (Array.isArray(raw)) {
    // 向后兼容老纯数组快照
    list = raw;
  }
  const filtered = filterArchiveItemsByMeta(bucket, list, meta);
  const clipped = bucket === 'logs' ? filtered.slice(0, max) : filtered.slice(-max);
  return { isEnvelope: isEnvelope, meta: meta, items: clipped };
}

function createEmptyArchiveMeta() {
  return { epoch: 0, globalEpoch: 0, clearedAt: 0, scopedClearedAt: {}, scopedClearedEpoch: {} };
}

// 带状态读取归档快照：严格区分“未找到记录(found:false)”与“读取失败(ok:false)”
async function readArchiveFromDiskWithStatus(bucket) {
  const spec = ARCHIVE_BUCKET_SPEC[bucket];
  const emptyMeta = createEmptyArchiveMeta();
  if (!spec) {
    return { ok: false, found: false, items: [], meta: emptyMeta, err: 'invalid-bucket' };
  }
  if (Array.isArray(archiveMem[bucket]) && archiveMetaMem[bucket]) {
    return {
      ok: true,
      found: true,
      items: archiveMem[bucket].slice(),
      meta: cloneArchiveMeta(archiveMetaMem[bucket])
    };
  }
  if (typeof caches === 'undefined' || !caches || typeof caches.open !== 'function') {
    return {
      ok: true,
      found: false,
      items: Array.isArray(archiveMem[bucket]) ? archiveMem[bucket].slice() : [],
      meta: archiveMetaMem[bucket] ? cloneArchiveMeta(archiveMetaMem[bucket]) : emptyMeta
    };
  }
  const startSeq = archiveOpSeq[bucket] || 0;
  const startEpoch = archiveMetaMem[bucket] ? archiveMetaMem[bucket].epoch : 0;
  const isStaleRead = function () {
    const curEpoch = archiveMetaMem[bucket] ? archiveMetaMem[bucket].epoch : 0;
    return (archiveOpSeq[bucket] || 0) !== startSeq || curEpoch !== startEpoch;
  };
  const staleResult = function () {
    return {
      ok: true,
      found: true,
      items: Array.isArray(archiveMem[bucket]) ? archiveMem[bucket].slice() : [],
      meta: archiveMetaMem[bucket] ? cloneArchiveMeta(archiveMetaMem[bucket]) : emptyMeta
    };
  };
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const cache = await caches.open(ARCHIVE_CACHE_NAME);
      if (isStaleRead()) return staleResult();
      const resp = (cache && typeof cache.match === 'function') ? await cache.match(spec.url) : null;
      if (isStaleRead()) return staleResult();
      if (!resp) {
        return {
          ok: true,
          found: false,
          items: Array.isArray(archiveMem[bucket]) ? archiveMem[bucket].slice() : [],
          meta: archiveMetaMem[bucket] ? cloneArchiveMeta(archiveMetaMem[bucket]) : emptyMeta
        };
      }
      const j = await resp.json();
      if (isStaleRead()) return staleResult();
      const parsed = parseArchiveRecord(bucket, j, spec.max);
      archiveMetaMem[bucket] = parsed.meta;
      archiveMem[bucket] = parsed.items;
      return {
        ok: true,
        found: true,
        items: parsed.items.slice(),
        meta: cloneArchiveMeta(parsed.meta)
      };
    } catch (e) {
      lastErr = e;
      if (isStaleRead()) return staleResult();
    }
  }
  return {
    ok: false,
    found: false,
    items: [],
    meta: emptyMeta,
    err: String((lastErr && lastErr.message) || lastErr || 'archive-read-failed')
  };
}

async function loadArchiveMetaWithStatus(bucket) {
  const emptyMeta = createEmptyArchiveMeta();
  const spec = ARCHIVE_BUCKET_SPEC[bucket];
  if (!spec) {
    return { ok: false, found: false, meta: emptyMeta, err: 'invalid-bucket' };
  }
  if (archiveMetaMem[bucket]) {
    return { ok: true, found: true, meta: cloneArchiveMeta(archiveMetaMem[bucket]) };
  }
  const res = await readArchiveFromDiskWithStatus(bucket);
  return {
    ok: res.ok,
    found: res.found,
    meta: res.meta,
    err: res.err || ''
  };
}

async function loadArchiveMeta(bucket) {
  const res = await loadArchiveMetaWithStatus(bucket);
  return res.meta;
}

async function loadArchiveBucket(bucket) {
  const spec = ARCHIVE_BUCKET_SPEC[bucket];
  if (!spec) return [];
  if (Array.isArray(archiveMem[bucket])) return archiveMem[bucket].slice();
  const res = await readArchiveFromDiskWithStatus(bucket);
  return res.ok ? res.items : [];
}

async function loadArchiveSnapshotWithStatus(bucket) {
  const emptyMeta = createEmptyArchiveMeta();
  const spec = ARCHIVE_BUCKET_SPEC[bucket];
  if (!spec) {
    return {
      ok: false,
      found: false,
      err: 'invalid-bucket',
      items: [],
      meta: emptyMeta
    };
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    await (archiveWriteChains[bucket] || Promise.resolve());
    const seqBefore = archiveOpSeq[bucket] || 0;
    const readRes = await readArchiveFromDiskWithStatus(bucket);
    if (!readRes.ok) {
      return {
        ok: false,
        found: false,
        err: readRes.err || 'archive-read-failed',
        items: [],
        meta: emptyMeta
      };
    }
    if ((archiveOpSeq[bucket] || 0) === seqBefore) {
      return {
        ok: true,
        found: readRes.found,
        items: readRes.items,
        meta: readRes.meta
      };
    }
  }
  return {
    ok: true,
    found: Boolean(Array.isArray(archiveMem[bucket]) || archiveMetaMem[bucket]),
    items: Array.isArray(archiveMem[bucket]) ? archiveMem[bucket].slice() : [],
    meta: archiveMetaMem[bucket] ? cloneArchiveMeta(archiveMetaMem[bucket]) : emptyMeta
  };
}

async function loadArchiveSnapshot(bucket) {
  const snap = await loadArchiveSnapshotWithStatus(bucket);
  return { items: snap.items, meta: snap.meta };
}

function getArchiveItemTime(bucket, item) {
  if (!item || typeof item !== 'object') return 0;
  const raw = bucket === 'logs'
    ? (item.t != null ? item.t : item.ts)
    : (item.ts != null ? item.ts : item.t);
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function getArchiveItemKey(bucket, item) {
  if (!item || typeof item !== 'object') return String(item);
  if (item.id != null && String(item.id).trim()) {
    const account = normalizeArchiveScopeAcct(item.accountSig, false);
    const service = bucket === 'chat' ? String(item.serviceSig || '').trim() : '';
    return 'id:' + JSON.stringify([account, service, String(item.id)]);
  }
  if (bucket === 'logs') {
    const t = getArchiveItemTime('logs', item);
    if (typeof item.text === 'string') return 'log:' + t + '|' + String(item.accountSig || '') + '|' + item.text;
  }
  if (bucket === 'chat') {
    const ts = getArchiveItemTime('chat', item);
    const role = String(item.role || '');
    const content = typeof item.content === 'string' ? item.content : (typeof item.text === 'string' ? item.text : '');
    const svc = String(item.serviceSig || '');
    const acct = String(item.accountSig || '');
    if (role || content) return 'chat:' + ts + '|' + svc + '|' + acct + '|' + role + '|' + content;
  }
  try {
    return 'raw:' + JSON.stringify(item);
  } catch (e) {
    return 'raw:' + String(item);
  }
}

function mergeArchiveItems(bucket, existing, incoming, max) {
  const seen = new Set();
  const merged = [];
  const pushUnique = function (list) {
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (!it || typeof it !== 'object') continue;
      const k = getArchiveItemKey(bucket, it);
      if (seen.has(k)) continue;
      seen.add(k);
      merged.push(it);
    }
  };
  if (bucket === 'logs') {
    pushUnique(incoming);
    pushUnique(existing);
    merged.sort(function (a, b) {
      return getArchiveItemTime('logs', b) - getArchiveItemTime('logs', a);
    });
    return merged.slice(0, max);
  }
  pushUnique(existing);
  pushUnique(incoming);
  merged.sort(function (a, b) {
    return getArchiveItemTime('chat', a) - getArchiveItemTime('chat', b);
  });
  return merged.slice(-max);
}

async function saveArchiveBucket(bucket, items, opts) {
  const spec = ARCHIVE_BUCKET_SPEC[bucket];
  if (!spec) return { ok: false, err: 'invalid-bucket' };
  const isClear = !!(opts && opts.clear === true);
  const prev = archiveWriteChains[bucket] || Promise.resolve();
  let release;
  archiveWriteChains[bucket] = new Promise(function (r) { release = r; });
  await prev;
  try {
    const hasCaches = typeof caches !== 'undefined' && caches && typeof caches.open === 'function';
    if (isClear) {
      if (bucket === 'chat' && opts && opts.clearScope && typeof opts.clearScope === 'object' && opts.clearScope.all !== true) {
        const rawSvc = typeof opts.clearScope.serviceSig === 'string' ? opts.clearScope.serviceSig.trim() : '';
        if (opts.clearScope.anonOnly !== true && !/^svc:[0-9a-f]{64}$/.test(rawSvc)) {
          return { ok: false, code: 'MISSING_SERVICE_SCOPE', err: 'missing-service-scope' };
        }
      }
      const parsedScope = parseClearScopeOpt(bucket, opts && opts.clearScope);
      if (parsedScope) {
        const readRes = await readArchiveFromDiskWithStatus(bucket);
        if (!readRes.ok) {
          return { ok: false, code: 'ARCHIVE_READ_FAILED', err: 'archive-read-failed: ' + readRes.err };
        }
        const existing = readRes.items;
        const effectiveCurMeta = archiveMetaMem[bucket] ? cloneArchiveMeta(archiveMetaMem[bucket]) : readRes.meta;
        archiveOpSeq[bucket] = (archiveOpSeq[bucket] || 0) + 1;
        const nextEpoch = effectiveCurMeta.epoch + 1;
        const nextGlobalEpoch = effectiveCurMeta.globalEpoch;
        const now = Date.now();
        const keptItems = existing.filter(function (it) {
          return !doesItemMatchClearScope(bucket, it, parsedScope);
        });
        const nextScopedClearedAt = Object.assign({}, effectiveCurMeta.scopedClearedAt);
        nextScopedClearedAt[parsedScope.scopeKey] = now;
        const nextScopedClearedEpoch = Object.assign({}, effectiveCurMeta.scopedClearedEpoch);
        nextScopedClearedEpoch[parsedScope.scopeKey] = nextEpoch;
        const nextMeta = {
          epoch: nextEpoch,
          globalEpoch: nextGlobalEpoch,
          clearedAt: effectiveCurMeta.clearedAt,
          scopedClearedAt: nextScopedClearedAt,
          scopedClearedEpoch: nextScopedClearedEpoch
        };
        const envelope = {
          __archiveEnvelope: true,
          epoch: nextEpoch,
          globalEpoch: nextGlobalEpoch,
          clearedAt: nextMeta.clearedAt,
          scopedClearedAt: nextScopedClearedAt,
          scopedClearedEpoch: nextScopedClearedEpoch,
          items: keptItems
        };
        if (hasCaches) {
          try {
            const cache = await caches.open(ARCHIVE_CACHE_NAME);
            if (!cache || typeof cache.put !== 'function') {
              return { ok: false, err: 'cache-clear-failed' };
            }
            const putRes = await cache.put(spec.url, new Response(JSON.stringify(envelope), {
              headers: { 'Content-Type': 'application/json' }
            }));
            if (putRes === false) {
              return { ok: false, err: 'cache-clear-failed' };
            }
            const verifyResp = (typeof cache.match === 'function')
              ? await cache.match(spec.url)
              : null;
            if (!verifyResp) {
              return { ok: false, err: 'cache-clear-failed' };
            }
            const verifyJson = await verifyResp.json();
            const parsed = parseArchiveRecord(bucket, verifyJson, spec.max);
            if (!parsed.isEnvelope || parsed.meta.epoch !== nextEpoch || parsed.items.length !== keptItems.length) {
              return { ok: false, err: 'cache-clear-failed' };
            }
          } catch (clearErr) {
            return { ok: false, err: 'cache-clear-failed' };
          }
        }
        archiveOpSeq[bucket] = (archiveOpSeq[bucket] || 0) + 1;
        archiveMetaMem[bucket] = nextMeta;
        archiveMem[bucket] = keptItems;
        return {
          ok: true,
          count: keptItems.length,
          epoch: nextEpoch,
          globalEpoch: nextGlobalEpoch,
          clearedAt: nextMeta.clearedAt,
          scopedClearedAt: now,
          scopedClearedAtMap: Object.assign({}, nextScopedClearedAt),
          scopedClearedEpochMap: Object.assign({}, nextScopedClearedEpoch),
          appliedClearScope: {
            accountSig: parsedScope.accountSig,
            serviceSig: parsedScope.serviceSig,
            anonOnly: parsedScope.anonOnly,
            scopeKey: parsedScope.scopeKey
          }
        };
      }

      const metaRes = await loadArchiveMetaWithStatus(bucket);
      if (!metaRes.ok) {
        return { ok: false, code: 'ARCHIVE_READ_FAILED', err: 'archive-read-failed: ' + metaRes.err };
      }
      const curMeta = metaRes.meta;
      archiveOpSeq[bucket] = (archiveOpSeq[bucket] || 0) + 1;
      const nextEpoch = curMeta.epoch + 1;
      const clearedAt = Date.now();
      const nextMeta = {
        epoch: nextEpoch,
        globalEpoch: nextEpoch,
        clearedAt: clearedAt,
        scopedClearedAt: {},
        scopedClearedEpoch: {}
      };
      const envelope = {
        __archiveEnvelope: true,
        epoch: nextEpoch,
        globalEpoch: nextEpoch,
        clearedAt: clearedAt,
        scopedClearedAt: {},
        scopedClearedEpoch: {},
        items: []
      };
      if (hasCaches) {
        try {
          const cache = await caches.open(ARCHIVE_CACHE_NAME);
          if (!cache || typeof cache.put !== 'function') {
            return { ok: false, err: 'cache-clear-failed' };
          }
          const putRes = await cache.put(spec.url, new Response(JSON.stringify(envelope), {
            headers: { 'Content-Type': 'application/json' }
          }));
          if (putRes === false) {
            return { ok: false, err: 'cache-clear-failed' };
          }
          const verifyResp = (typeof cache.match === 'function')
            ? await cache.match(spec.url)
            : null;
          if (!verifyResp) {
            return { ok: false, err: 'cache-clear-failed' };
          }
          const verifyJson = await verifyResp.json();
          const parsed = parseArchiveRecord(bucket, verifyJson, spec.max);
          if (!parsed.isEnvelope || parsed.meta.epoch !== nextEpoch || parsed.items.length !== 0) {
            return { ok: false, err: 'cache-clear-failed' };
          }
        } catch (clearErr) {
          return { ok: false, err: 'cache-clear-failed' };
        }
      }
      archiveOpSeq[bucket] = (archiveOpSeq[bucket] || 0) + 1;
      archiveMetaMem[bucket] = nextMeta;
      archiveMem[bucket] = [];
      return {
        ok: true,
        count: 0,
        epoch: nextEpoch,
        globalEpoch: nextEpoch,
        clearedAt: clearedAt,
        scopedClearedAtMap: {},
        scopedClearedEpochMap: {},
        appliedClearScope: { all: true }
      };
    }

    const rawIncoming = Array.isArray(items) ? items : [];
    const readRes = await readArchiveFromDiskWithStatus(bucket);
    if (!readRes.ok) {
      return { ok: false, code: 'ARCHIVE_READ_FAILED', err: 'archive-read-failed: ' + readRes.err };
    }
    const existing = readRes.items;
    const effectiveMeta = archiveMetaMem[bucket]
      ? cloneArchiveMeta(archiveMetaMem[bucket])
      : readRes.meta;
    let reqEpoch = null;
    if (opts && opts.epoch != null) {
      const parsedReqEpoch = Number(opts.epoch);
      if (Number.isFinite(parsedReqEpoch)) {
        reqEpoch = parsedReqEpoch;
        if (reqEpoch < effectiveMeta.globalEpoch) {
          return {
            ok: true,
            staleIgnored: true,
            count: existing.length,
            epoch: effectiveMeta.epoch,
            clearedAt: effectiveMeta.clearedAt
          };
        }
      }
    }
    const afterMetaFilter = filterArchiveItemsByMeta(bucket, rawIncoming, effectiveMeta);
    let rejectedByScopedEpoch = false;
    let incoming = afterMetaFilter;
    if (reqEpoch !== null && reqEpoch < effectiveMeta.epoch) {
      incoming = afterMetaFilter.filter(function (it) {
        if (isItemClearedByScopedEpoch(bucket, it, reqEpoch, effectiveMeta.scopedClearedEpoch)) {
          rejectedByScopedEpoch = true;
          return false;
        }
        return true;
      });
      if (!rejectedByScopedEpoch && rawIncoming.length > 0 && !afterMetaFilter.length) {
        rejectedByScopedEpoch = rawIncoming.some(function (it) {
          return isItemClearedByScopedEpoch(bucket, it, reqEpoch, effectiveMeta.scopedClearedEpoch);
        });
      }
    }
    // 兼容老调用方：未显式传入 clear:true 且有效增量为空时，保留现有归档防止误清空与旧快照复活
    if (!incoming.length) {
      const outEmpty = {
        ok: true,
        count: existing.length,
        epoch: effectiveMeta.epoch,
        clearedAt: effectiveMeta.clearedAt
      };
      if (rejectedByScopedEpoch) {
        outEmpty.staleIgnored = true;
      }
      return outEmpty;
    }

    archiveOpSeq[bucket] = (archiveOpSeq[bucket] || 0) + 1;
    const arr = mergeArchiveItems(bucket, existing, incoming, spec.max);
    const envelope = {
      __archiveEnvelope: true,
      epoch: effectiveMeta.epoch,
      globalEpoch: effectiveMeta.globalEpoch,
      clearedAt: effectiveMeta.clearedAt,
      scopedClearedAt: effectiveMeta.scopedClearedAt,
      scopedClearedEpoch: effectiveMeta.scopedClearedEpoch,
      items: arr
    };
    if (hasCaches) {
      const cache = await caches.open(ARCHIVE_CACHE_NAME);
      const putRes = await cache.put(spec.url, new Response(JSON.stringify(envelope), {
        headers: { 'Content-Type': 'application/json' }
      }));
      if (putRes === false) {
        return { ok: false, err: 'cache-write-failed' };
      }
    }
    archiveOpSeq[bucket] = (archiveOpSeq[bucket] || 0) + 1;
    archiveMetaMem[bucket] = effectiveMeta;
    archiveMem[bucket] = arr;
    const outSaved = { ok: true, count: arr.length, epoch: effectiveMeta.epoch, clearedAt: effectiveMeta.clearedAt };
    if (rejectedByScopedEpoch) {
      outSaved.staleIgnored = true;
    }
    return outSaved;
  } catch (e) {
    return { ok: false, err: String((e && e.message) || e) };
  } finally {
    release();
  }
}
let onboardMem = null;
let onboardWriteChain = Promise.resolve();
let onboardOpSeq = 0;

// 内部无锁读取：仅允许在 saveOnboardState 已持有 onboardWriteChain 锁的临界区内或外层已 await onboardWriteChain 后调用
async function readOnboardStateUnlocked() {
  if (onboardMem) {
    return { ack: !!onboardMem.ack, guide: !!onboardMem.guide };
  }
  const startSeq = onboardOpSeq;
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(ONBOARD_CACHE_NAME);
      if (onboardOpSeq !== startSeq || onboardMem) {
        return onboardMem ? { ack: !!onboardMem.ack, guide: !!onboardMem.guide } : { ack: false, guide: false };
      }
      const resp = await cache.match(ONBOARD_CACHE_URL);
      if (onboardOpSeq !== startSeq || onboardMem) {
        return onboardMem ? { ack: !!onboardMem.ack, guide: !!onboardMem.guide } : { ack: false, guide: false };
      }
      if (resp) {
        const j = await resp.json();
        if (onboardOpSeq !== startSeq || onboardMem) {
          return onboardMem ? { ack: !!onboardMem.ack, guide: !!onboardMem.guide } : { ack: false, guide: false };
        }
        if (j && typeof j === 'object') {
          const st = { ack: !!j.ack, guide: !!j.guide };
          onboardMem = st;
          return { ack: st.ack, guide: st.guide };
        }
      }
    } catch (e) { /* 忽略 Cache API 读取异常，回退默认未确认状态 */ }
  }
  if (onboardOpSeq !== startSeq && onboardMem) {
    return { ack: !!onboardMem.ack, guide: !!onboardMem.guide };
  }
  return { ack: false, guide: false };
}

async function loadOnboardState() {
  await onboardWriteChain;
  return readOnboardStateUnlocked();
}

async function saveOnboardState(patch) {
  const prev = onboardWriteChain;
  let release;
  onboardWriteChain = new Promise(function (r) { release = r; });
  await prev;
  try {
    const cur = await readOnboardStateUnlocked();
    const next = {
      ack: typeof patch.ack === 'boolean' ? patch.ack : cur.ack,
      guide: typeof patch.guide === 'boolean' ? patch.guide : cur.guide
    };
    onboardOpSeq++;
    const cache = await caches.open(ONBOARD_CACHE_NAME);
    const written = await cache.put(ONBOARD_CACHE_URL, new Response(JSON.stringify(next), {
      headers: { 'Content-Type': 'application/json' }
    }));
    if (written === false) throw new Error('写入被拒绝');
    onboardOpSeq++;
    onboardMem = next;
    return { ok: true, ack: next.ack, guide: next.guide };
  } catch (e) {
    return { ok: false, err: '无法保存引导状态，请重试' };
  } finally {
    release();
  }
}

/* ---------------- 跨页深浅色主题同步（Cache API + 内存降级） ---------------- */
const THEME_CACHE_URL = 'https://unipus-helper.local/theme-pref';
const THEME_TARGET_URL = 'https://ucontent.unipus.cn/_utalk2_default/pc.html*';
let themePrefMem = null;
let themeWriteChain = Promise.resolve();
let themeOpSeq = 0;

function normalizeThemePref(raw) {
  return (raw === 'light' || raw === 'dark' || raw === 'auto') ? raw : 'auto';
}

async function loadThemePref() {
  await themeWriteChain;
  if (themePrefMem !== null) {
    return themePrefMem;
  }
  const startSeq = themeOpSeq;
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(ONBOARD_CACHE_NAME);
      if (themeOpSeq !== startSeq || themePrefMem !== null) {
        return themePrefMem !== null ? themePrefMem : 'auto';
      }
      const resp = await cache.match(THEME_CACHE_URL);
      if (themeOpSeq !== startSeq || themePrefMem !== null) {
        return themePrefMem !== null ? themePrefMem : 'auto';
      }
      if (resp) {
        const j = await resp.json();
        if (themeOpSeq !== startSeq || themePrefMem !== null) {
          return themePrefMem !== null ? themePrefMem : 'auto';
        }
        if (j && typeof j === 'object') {
          const theme = normalizeThemePref(j.theme);
          themePrefMem = theme;
          return theme;
        }
      }
    } catch (e) { /* 忽略 Cache API 读取异常，回退默认跟随系统 */ }
  }
  if (themeOpSeq !== startSeq && themePrefMem !== null) {
    return themePrefMem;
  }
  return 'auto';
}

async function saveThemePref(rawTheme) {
  const prev = themeWriteChain;
  let release;
  themeWriteChain = new Promise(function (r) { release = r; });
  await prev;
  try {
    themeOpSeq++;
    const theme = normalizeThemePref(rawTheme);
    themePrefMem = theme;
    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(ONBOARD_CACHE_NAME);
        await cache.put(
          THEME_CACHE_URL,
          new Response(JSON.stringify({ theme: theme }), {
            headers: { 'Content-Type': 'application/json' }
          })
        );
      } catch (e) { /* 写入 Cache API 异常时保留内存缓存 */ }
    }
    themeOpSeq++;
    return theme;
  } finally {
    release();
  }
}

function sendThemeChangedToTab(tabId, theme) {
  if (tabId == null || typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.sendMessage !== 'function') {
    return;
  }
  try {
    const ret = chrome.tabs.sendMessage(
      tabId,
      { type: 'THEME_PREF_CHANGED', theme: theme },
      function () {
        void (chrome.runtime && chrome.runtime.lastError);
      }
    );
    if (ret && typeof ret.catch === 'function') {
      ret.catch(function () { /* ignore */ });
    }
  } catch (e) { /* ignore */ }
}

function broadcastThemePrefChanged(theme) {
  if (typeof chrome === 'undefined') return;
  if (chrome.tabs && typeof chrome.tabs.query === 'function') {
    try {
      let handled = false;
      const dispatch = function (tabs) {
        if (handled) return;
        handled = true;
        void (chrome.runtime && chrome.runtime.lastError);
        if (!Array.isArray(tabs)) return;
        for (let i = 0; i < tabs.length; i++) {
          const t = tabs[i];
          if (t && t.id != null) {
            sendThemeChangedToTab(t.id, theme);
          }
        }
      };
      const ret = chrome.tabs.query({ url: THEME_TARGET_URL }, dispatch);
      if (ret && typeof ret.then === 'function') {
        ret.then(dispatch, function () { /* ignore */ });
      }
    } catch (e) { /* ignore */ }
  }
  if (chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
    try {
      const ret = chrome.runtime.sendMessage(
        { type: 'THEME_PREF_CHANGED', theme: theme },
        function () {
          void (chrome.runtime && chrome.runtime.lastError);
        }
      );
      if (ret && typeof ret.catch === 'function') {
        ret.catch(function () { /* ignore */ });
      }
    } catch (e) { /* ignore */ }
  }
}

if (chrome.runtime && chrome.runtime.onInstalled && chrome.runtime.onInstalled.addListener) {
  chrome.runtime.onInstalled.addListener(async function (details) {
    try {
      if (details && details.reason === 'install') {
        await saveOnboardState({ ack: false, guide: false });
      }
    } catch (e) { /* ignore */ }
  });
}

/* ---------------- AI 配置隔离存储与接口调度（Cache API + 内存缓存） ---------------- */
const AI_CFG_CACHE_URL = 'https://unipus-helper.local/ai-config';
const DEFAULT_AI_CONFIG = {
  baseUrl: '',
  apiKey: '',
  model: '',
  temperature: 0.4,
  customPrompt: '',
  personaMode: 'auto',
  sttEnabled: false,
  sttMode: 'custom',
  sttBaseUrl: '',
  sttApiKey: '',
  sttModel: '',
  revision: 0
};
let aiCfgMem = null;
let aiCfgWriteChain = Promise.resolve();
let aiCfgVersion = 0;
// “请求相关配置”版本：仅当接口地址、密钥、模型、温度、自定义提示词变化（或清空配置）时递增。
// 在途 AI 请求只按它判定“配置是否已变化”，因此仅切换人设模式或 STT 配置等不影响主聊天请求内容的保存不会打断在途请求
let aiReqCfgVersion = 0;
let sttReqCfgVersion = 0;
let aiCfgRevisionMem = null;

function parseConfigRevision(val, fallback) {
  const fb = (typeof fallback === 'number' && Number.isInteger(fallback) && fallback >= 0) ? fallback : 0;
  if (typeof val === 'number' && Number.isInteger(val) && val >= 0) return val;
  if (typeof val === 'string') {
    const t = val.trim();
    if (/^\d+$/.test(t)) return Number(t);
  }
  return fb;
}

function normalizeTemperature(val, fallback) {
  const fb = (typeof fallback === 'number' && Number.isFinite(fallback)) ? fallback : 0.4;
  if (val === undefined || val === null || val === '') return fb;
  const num = Number(val);
  if (!Number.isFinite(num)) return fb;
  return Math.min(2, Math.max(0, Math.round(num * 100) / 100));
}

function normalizePersonaMode(val, fallback) {
  const fb = (fallback === 'on' || fallback === 'off' || fallback === 'auto') ? fallback : 'auto';
  if (typeof val !== 'string') return fb;
  const s = val.trim().toLowerCase();
  return (s === 'auto' || s === 'on' || s === 'off') ? s : fb;
}

function normalizeSttMode(val, fallback) {
  const fb = (fallback === 'custom' || fallback === 'reuse_main') ? fallback : 'custom';
  if (typeof val !== 'string') return fb;
  const s = val.trim().toLowerCase();
  return (s === 'custom' || s === 'reuse_main') ? s : fb;
}

function sanitizeAiConfig(raw, base) {
  const cur = base || DEFAULT_AI_CONFIG;
  const src = (raw && typeof raw === 'object') ? raw : {};
  return {
    baseUrl: typeof src.baseUrl === 'string' ? src.baseUrl.trim() : cur.baseUrl,
    apiKey: typeof src.apiKey === 'string' ? src.apiKey.trim() : cur.apiKey,
    model: typeof src.model === 'string' ? src.model.trim() : cur.model,
    temperature: normalizeTemperature(src.temperature, cur.temperature),
    customPrompt: typeof src.customPrompt === 'string' ? src.customPrompt.trim() : cur.customPrompt,
    personaMode: normalizePersonaMode(src.personaMode, cur.personaMode),
    sttEnabled: typeof src.sttEnabled === 'boolean' ? src.sttEnabled : Boolean(cur.sttEnabled),
    sttMode: normalizeSttMode(src.sttMode, cur.sttMode),
    sttBaseUrl: typeof src.sttBaseUrl === 'string' ? src.sttBaseUrl.trim() : cur.sttBaseUrl,
    sttApiKey: typeof src.sttApiKey === 'string' ? src.sttApiKey.trim() : cur.sttApiKey,
    sttModel: typeof src.sttModel === 'string' ? src.sttModel.trim() : cur.sttModel,
    revision: parseConfigRevision(src.revision, parseConfigRevision(cur.revision, 0))
  };
}

function normalizeAiConfig(raw, base) {
  return sanitizeAiConfig(raw, base);
}

function cloneAiConfig(cfg) {
  return {
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    model: cfg.model,
    temperature: cfg.temperature,
    customPrompt: cfg.customPrompt,
    personaMode: normalizePersonaMode(cfg.personaMode, 'auto'),
    sttEnabled: Boolean(cfg.sttEnabled),
    sttMode: normalizeSttMode(cfg.sttMode, 'custom'),
    sttBaseUrl: cfg.sttBaseUrl,
    sttApiKey: cfg.sttApiKey,
    sttModel: cfg.sttModel,
    revision: cfg.revision
  };
}

function validateEndpointBaseUrl(baseUrl) {
  const raw = String(baseUrl || '').trim();
  if (!raw) {
    return { ok: false, empty: true, err: '接口地址 (Base URL) 不能为空' };
  }
  let u;
  try {
    u = new URL(raw);
  } catch (e) {
    return { ok: false, err: '接口地址格式无效，请以 https:// 开头' };
  }
  if (u.username || u.password) {
    return { ok: false, err: '接口地址不得包含用户名或密码凭据' };
  }
  const proto = String(u.protocol || '').toLowerCase();
  const host = String(u.hostname || '').toLowerCase();
  if (proto !== 'https:' && proto !== 'http:') {
    return { ok: false, err: '仅允许 https:// 接口或本地 http://localhost / http://127.0.0.1' };
  }
  if (host.startsWith('[')) {
    return { ok: false, err: '暂不支持 IPv6 字面量地址，请改用域名、localhost 或 127.0.0.1' };
  }
  const isLocal = proto === 'http:' && (host === 'localhost' || host === '127.0.0.1');
  if (proto !== 'https:' && !isLocal) {
    return { ok: false, err: '仅允许 https:// 接口或本地 http://localhost / http://127.0.0.1' };
  }
  if (!u.origin || u.origin === 'null' || !host) {
    return { ok: false, err: '接口地址缺少有效域名' };
  }
  const originPattern = proto + '//' + host + '/*';
  const exactOrigin = String(u.origin || (proto + '//' + u.host)).toLowerCase();
  return {
    ok: true,
    u: u,
    originPattern: originPattern,
    exactOrigin: exactOrigin,
    isLocal: isLocal
  };
}

function normalizeAiEndpoint(baseUrl) {
  const parsed = validateEndpointBaseUrl(baseUrl);
  if (!parsed.ok) return parsed;
  const u = parsed.u;
  let chatUrl;
  if (!u.search && !u.hash) {
    const clean = u.href.replace(/\/+$/, '');
    chatUrl = /\/chat\/completions$/i.test(clean) ? clean : (clean + '/chat/completions');
  } else {
    const pathNoSlash = u.pathname.replace(/\/+$/, '');
    const targetPath = /\/chat\/completions$/i.test(pathNoSlash) ? pathNoSlash : (pathNoSlash + '/chat/completions');
    chatUrl = u.origin + targetPath + u.search;
  }
  return {
    ok: true,
    chatUrl: chatUrl,
    originPattern: parsed.originPattern,
    fallbackOriginPattern: parsed.originPattern,
    exactOrigin: parsed.exactOrigin,
    isLocal: parsed.isLocal
  };
}

function normalizeSttEndpoint(baseUrl) {
  const parsed = validateEndpointBaseUrl(baseUrl);
  if (!parsed.ok) return parsed;
  const u = parsed.u;
  let transcribeUrl;
  if (!u.search && !u.hash) {
    const clean = u.href.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
    transcribeUrl = /\/audio\/transcriptions$/i.test(clean) ? clean : (clean + '/audio/transcriptions');
  } else {
    const pathNoSlash = u.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
    const targetPath = /\/audio\/transcriptions$/i.test(pathNoSlash) ? pathNoSlash : (pathNoSlash + '/audio/transcriptions');
    transcribeUrl = u.origin + targetPath + u.search;
  }
  return {
    ok: true,
    transcribeUrl: transcribeUrl,
    originPattern: parsed.originPattern,
    fallbackOriginPattern: parsed.originPattern,
    exactOrigin: parsed.exactOrigin,
    isLocal: parsed.isLocal
  };
}

function isSameExactOrigin(urlA, urlB) {
  if (!urlA || !urlB) return false;
  const epA = normalizeAiEndpoint(urlA);
  const epB = normalizeAiEndpoint(urlB);
  return !!(epA.ok && epB.ok && epA.exactOrigin === epB.exactOrigin);
}

function isExtensionSender(sender) {
  if (!sender || typeof sender !== 'object') {
    return false;
  }
  const runtimeId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id)
    ? String(chrome.runtime.id)
    : '';
  if (!runtimeId) {
    return false;
  }
  if (sender.id !== runtimeId) {
    return false;
  }
  const allowedOrigins = [];
  const allowedPrefixes = [];
  const addAllowedOrigin = function (origin) {
    if (!origin) return;
    if (allowedOrigins.indexOf(origin) === -1) {
      allowedOrigins.push(origin);
      allowedPrefixes.push(origin + '/');
    }
  };
  let extOrigin = '';
  if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
    const resolveExtOrigin = function (relPath) {
      try {
        const rawUrl = String(chrome.runtime.getURL(relPath) || '').trim();
        if (rawUrl) {
          const parsed = new URL(rawUrl);
          if (parsed.host && (parsed.protocol === 'chrome-extension:' || parsed.protocol === 'extension:')) {
            return (parsed.origin && parsed.origin !== 'null')
              ? parsed.origin
              : (parsed.protocol + '//' + parsed.host);
          }
        }
      } catch (e) { /* ignore */ }
      return '';
    };
    extOrigin = resolveExtOrigin('');
    addAllowedOrigin(extOrigin);
    // 兼容 manifest 启用 use_dynamic_url 后内嵌 ai-settings.html 产生的会话级动态扩展 origin
    addAllowedOrigin(resolveExtOrigin('ai-settings.html'));
  }
  if (!extOrigin) {
    addAllowedOrigin('chrome-extension://' + runtimeId);
  }
  const url = sender.url ? String(sender.url) : '';
  const urlAllowed = url
    ? allowedPrefixes.some(function (prefix) { return url.indexOf(prefix) === 0; })
    : false;
  if (url && !urlAllowed) {
    return false;
  }
  if (sender.tab && !urlAllowed) {
    return false;
  }
  const origin = sender.origin ? String(sender.origin) : '';
  if (origin && allowedOrigins.indexOf(origin) === -1) {
    return false;
  }
  return true;
}

function maskApiKey(key) {
  const s = String(key || '');
  if (!s) return '';
  if (s.length <= 6) return '****';
  if (s.length <= 10) return s.slice(0, 2) + '****' + s.slice(-2);
  return s.slice(0, 4) + '****' + s.slice(-4);
}

async function hasHostPermission(originPattern) {
  if (!originPattern) return false;
  if (typeof chrome === 'undefined' || !chrome.permissions || typeof chrome.permissions.contains !== 'function') {
    return false;
  }
  return new Promise(function (resolve) {
    try {
      let settled = false;
      const done = function (res) {
        if (settled) return;
        settled = true;
        resolve(!!res);
      };
      const maybePromise = chrome.permissions.contains({ origins: [originPattern] }, function (res) {
        void (chrome.runtime && chrome.runtime.lastError);
        done(res);
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(done, function () { done(false); });
      }
    } catch (e) {
      resolve(false);
    }
  });
}

// 内部无锁带状态读取：区分“未找到配置(found:false)”与“读盘失败(ok:false)”
async function loadAiConfigUnlockedWithStatus() {
  if (aiCfgMem) {
    const rev = Math.max(parseConfigRevision(aiCfgMem.revision, 0), aiCfgRevisionMem || 0);
    aiCfgMem.revision = rev;
    aiCfgRevisionMem = rev;
    return { ok: true, found: true, cfg: cloneAiConfig(aiCfgMem) };
  }
  const applyFallbackDefault = function () {
    const defCfg = cloneAiConfig(DEFAULT_AI_CONFIG);
    const fallbackRev = aiCfgRevisionMem !== null ? aiCfgRevisionMem : 0;
    defCfg.revision = fallbackRev;
    aiCfgRevisionMem = fallbackRev;
    return cloneAiConfig(defCfg);
  };
  if (typeof caches === 'undefined' || !caches || typeof caches.open !== 'function') {
    return { ok: true, found: false, cfg: applyFallbackDefault() };
  }
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const cache = await caches.open(ONBOARD_CACHE_NAME);
      const resp = (cache && typeof cache.match === 'function')
        ? await cache.match(AI_CFG_CACHE_URL)
        : undefined;
      if (!resp) {
        return { ok: true, found: false, cfg: applyFallbackDefault() };
      }
      const j = await resp.json();
      const parsedCfg = sanitizeAiConfig(j, DEFAULT_AI_CONFIG);
      const rev = Math.max(parseConfigRevision(parsedCfg.revision, 0), aiCfgRevisionMem || 0);
      parsedCfg.revision = rev;
      aiCfgRevisionMem = rev;
      aiCfgMem = parsedCfg;
      return { ok: true, found: true, cfg: cloneAiConfig(parsedCfg) };
    } catch (e) {
      lastErr = e;
    }
  }
  return {
    ok: false,
    found: false,
    err: String((lastErr && lastErr.message) || lastErr || '读取 AI 配置失败')
  };
}

// 内部无锁读取：仅允许在 saveAiConfig 已持有 aiCfgWriteChain 锁的临界区内调用，避免死锁
async function loadAiConfigUnlocked() {
  const res = await loadAiConfigUnlockedWithStatus();
  if (res.ok) return res.cfg;
  const cfg = cloneAiConfig(DEFAULT_AI_CONFIG);
  const fallbackRev = aiCfgRevisionMem !== null ? aiCfgRevisionMem : 0;
  cfg.revision = fallbackRev;
  aiCfgRevisionMem = fallbackRev;
  return cloneAiConfig(cfg);
}

async function resolveLatestAiConfigAfterWrite() {
  await aiCfgWriteChain;
  if (aiCfgMem) {
    return cloneAiConfig(aiCfgMem);
  }
  return loadAiConfig();
}

async function loadAiConfig() {
  await aiCfgWriteChain;
  if (aiCfgMem) {
    const rev = Math.max(parseConfigRevision(aiCfgMem.revision, 0), aiCfgRevisionMem || 0);
    aiCfgMem.revision = rev;
    aiCfgRevisionMem = rev;
    return cloneAiConfig(aiCfgMem);
  }
  const startVer = aiCfgVersion;
  if (typeof caches !== 'undefined' && caches && typeof caches.open === 'function') {
    try {
      const cache = await caches.open(ONBOARD_CACHE_NAME);
      if (aiCfgVersion !== startVer) {
        return resolveLatestAiConfigAfterWrite();
      }
      const resp = (cache && typeof cache.match === 'function')
        ? await cache.match(AI_CFG_CACHE_URL)
        : undefined;
      if (aiCfgVersion !== startVer) {
        return resolveLatestAiConfigAfterWrite();
      }
      if (resp) {
        const j = await resp.json();
        if (aiCfgVersion !== startVer) {
          return resolveLatestAiConfigAfterWrite();
        }
        const cfg = sanitizeAiConfig(j, DEFAULT_AI_CONFIG);
        const rev = Math.max(parseConfigRevision(cfg.revision, 0), aiCfgRevisionMem || 0);
        cfg.revision = rev;
        aiCfgRevisionMem = rev;
        aiCfgMem = cfg;
        return cloneAiConfig(cfg);
      }
    } catch (e) { /* 忽略 Cache API 读取异常，回退默认空配置 */ }
  }
  if (aiCfgVersion !== startVer) {
    return resolveLatestAiConfigAfterWrite();
  }
  const defCfg = cloneAiConfig(DEFAULT_AI_CONFIG);
  const fallbackRev = aiCfgRevisionMem !== null ? aiCfgRevisionMem : 0;
  defCfg.revision = fallbackRev;
  aiCfgRevisionMem = fallbackRev;
  return defCfg;
}

async function snapshotAiConfig() {
  for (;;) {
    const version = aiCfgVersion;
    const reqVersion = aiReqCfgVersion;
    const sttVersion = sttReqCfgVersion;
    const cfg = await loadAiConfig();
    const endpoint = cfg.baseUrl && normalizeAiEndpoint(cfg.baseUrl);
    const rev = parseConfigRevision(cfg.revision, 0);
    // 老版本保存的配置尚未带数字修订号时，保持同一服务与模型在后台重启前后可识别。
    const stamp = rev > 0
      ? (endpoint && endpoint.ok ? String(rev) : 'unconfigured')
      : (endpoint && endpoint.ok
        ? 'legacy:' + await getBgAiServiceSignature(endpoint) + ':' + cfg.model
        : 'unconfigured');
    // 返回给请求方的 version 是“请求相关配置”版本：只切换人设模式的保存不改变它，
    // 在途请求不会因此被判为 CONFIG_CHANGED；配置读取的完整性仍由上面的 aiCfgVersion 比对保证
    if (version === aiCfgVersion) return { cfg: cfg, stamp: stamp, version: reqVersion, sttVersion: sttVersion };
  }
}

function aiConfigChanged() {
  return { ok: false, code: 'CONFIG_CHANGED', err: 'AI 配置已变化，请核对当前接口后重新发送' };
}

async function saveAiConfig(patch, clearAll) {
  const prev = aiCfgWriteChain;
  let release;
  aiCfgWriteChain = new Promise(function (r) { release = r; });
  await prev;
  let shouldBumpCfgVersion = false;
  let requestRelevantChange = false;
  try {
    if (typeof caches === 'undefined' || !caches || typeof caches.open !== 'function') {
      return { ok: false, code: 'STORAGE_UNAVAILABLE', err: '浏览器持久存储不可用，无法保存或清空 AI 配置' };
    }
    const curRes = await loadAiConfigUnlockedWithStatus();
    if (!curRes.ok) {
      return {
        ok: false,
        code: 'CONFIG_READ_FAILED',
        err: '读取现有 AI 配置失败，已保护磁盘原配置不被覆盖，请重试'
      };
    }
    const cur = curRes.cfg;
    const currentRevision = Math.max(parseConfigRevision(cur.revision, 0), aiCfgRevisionMem || 0);
    const p = (patch && typeof patch === 'object') ? patch : {};
    if (p.expectedRevision !== undefined && p.expectedRevision !== null && p.expectedRevision !== '') {
      const expectedRev = Number(p.expectedRevision);
      if (!Number.isFinite(expectedRev) || expectedRev !== currentRevision) {
        return {
          ok: false,
          code: 'CONFIG_CONFLICT',
          currentRevision: currentRevision,
          err: '配置已在其他页面被修改或清空，请刷新当前设置页后再' + (clearAll ? '清空' : '保存')
        };
      }
    }
    if (clearAll) {
      // 准备执行清空前先递增版本号，使任何在途旧读取无法再把旧密钥写回内存；清空必然影响请求，故同时中止在途请求
      shouldBumpCfgVersion = true;
      requestRelevantChange = true;
      aiCfgVersion++;
      aiReqCfgVersion++;
      sttReqCfgVersion++;
      abortActiveAiRequests('', null, { allowAll: true });
      const nextRevision = currentRevision + 1;
      const cleared = Object.assign(cloneAiConfig(DEFAULT_AI_CONFIG), { revision: nextRevision });
      let cacheClearOk = true;
      let cacheClearErr = '';
      if (typeof caches !== 'undefined' && caches && typeof caches.open === 'function') {
        try {
          const cache = await caches.open(ONBOARD_CACHE_NAME);
          if (!cache || typeof cache.put !== 'function') {
            throw new Error('Cache API 不可用');
          }
          const putRes = await cache.put(
            AI_CFG_CACHE_URL,
            new Response(JSON.stringify(cleared), {
              headers: { 'Content-Type': 'application/json' }
            })
          );
          if (putRes === false) {
            throw new Error('持久化清空写入被拒绝');
          }
          if (typeof cache.match === 'function') {
            const verifyResp = await cache.match(AI_CFG_CACHE_URL);
            if (!verifyResp) {
              throw new Error('持久化清空后读回为空');
            }
            const verifyJson = await verifyResp.json();
            const verifyCfg = sanitizeAiConfig(verifyJson, DEFAULT_AI_CONFIG);
            if (verifyCfg.revision !== nextRevision || Boolean(verifyCfg.apiKey) || Boolean(verifyCfg.sttApiKey)) {
              throw new Error('持久化清空读回校验不一致');
            }
          }
        } catch (e) {
          cacheClearOk = false;
          cacheClearErr = String((e && e.message) || e || '缓存访问异常');
        }
      }
      if (!cacheClearOk) {
        // 清空 Cache API 失败时重置内存镜像，避免后续读取假装已清空
        aiCfgMem = null;
        return {
          ok: false,
          code: 'CACHE_CLEAR_FAILED',
          err: '清空持久化配置缓存失败：' + (cacheClearErr || '无法更新缓存记录'),
          _cacheClearFailed: true,
          _cacheClearErr: cacheClearErr
        };
      }
      aiCfgRevisionMem = nextRevision;
      aiCfgVersion = Math.max(aiCfgVersion, nextRevision);
      aiCfgMem = cleared;
      await clearVisionUnsupportedCache();
      return cloneAiConfig(cleared);
    }
    const hasBaseUrlPatch = p.baseUrl !== undefined && p.baseUrl !== null;
    const nextBaseUrl = hasBaseUrlPatch ? String(p.baseUrl).trim() : cur.baseUrl;
    const canReuseSavedKey = !hasBaseUrlPatch || (!!nextBaseUrl && !!cur.baseUrl && isSameExactOrigin(nextBaseUrl, cur.baseUrl));
    const nextSttEnabled = (p.sttEnabled !== undefined && p.sttEnabled !== null) ? Boolean(p.sttEnabled) : Boolean(cur.sttEnabled);
    const nextSttMode = normalizeSttMode(p.sttMode, cur.sttMode);
    const hasSttBaseUrlPatch = p.sttBaseUrl !== undefined && p.sttBaseUrl !== null;
    const nextSttBaseUrl = hasSttBaseUrlPatch ? String(p.sttBaseUrl).trim() : cur.sttBaseUrl;
    const nextSttModel = (p.sttModel !== undefined && p.sttModel !== null) ? String(p.sttModel).trim() : cur.sttModel;
    const sttEp = nextSttBaseUrl ? normalizeSttEndpoint(nextSttBaseUrl) : { ok: false };
    if (nextSttBaseUrl && !sttEp.ok) {
      return { ok: false, code: 'INVALID_URL', err: sttEp.err };
    }
    const canReuseSavedSttKey = Boolean(nextSttBaseUrl && cur.sttBaseUrl && isSameExactOrigin(nextSttBaseUrl, cur.sttBaseUrl));
    let nextSttApiKey = canReuseSavedSttKey ? cur.sttApiKey : '';
    if (p.clearSttKey === true) {
      nextSttApiKey = '';
    } else if (Object.prototype.hasOwnProperty.call(p, 'sttApiKey') && p.sttApiKey !== undefined && p.sttApiKey !== null) {
      const trimmedSttKey = String(p.sttApiKey).trim();
      if (trimmedSttKey) {
        nextSttApiKey = trimmedSttKey;
      } else if (nextSttMode === 'reuse_main' || !nextSttEnabled || (sttEp.ok && sttEp.isLocal)) {
        nextSttApiKey = '';
      }
    }
    const next = {
      baseUrl: nextBaseUrl,
      apiKey: canReuseSavedKey ? cur.apiKey : '',
      model: (p.model !== undefined && p.model !== null) ? String(p.model).trim() : cur.model,
      temperature: normalizeTemperature(p.temperature, cur.temperature),
      customPrompt: (p.customPrompt !== undefined && p.customPrompt !== null) ? String(p.customPrompt).trim() : cur.customPrompt,
      personaMode: normalizePersonaMode(p.personaMode, cur.personaMode),
      sttEnabled: nextSttEnabled,
      sttMode: nextSttMode,
      sttBaseUrl: nextSttBaseUrl,
      sttApiKey: nextSttApiKey,
      sttModel: nextSttModel,
      revision: currentRevision
    };
    if (p.clearKey === true) {
      next.apiKey = '';
    } else if (Object.prototype.hasOwnProperty.call(p, 'apiKey') && p.apiKey !== undefined && p.apiKey !== null) {
      next.apiKey = String(p.apiKey).trim();
    }
    if (next.baseUrl) {
      const ep = normalizeAiEndpoint(next.baseUrl);
      if (!ep.ok) {
        return { ok: false, code: 'INVALID_URL', err: ep.err };
      }
    }
    // 校验通过并准备执行写入前再递增版本号并中止旧请求，避免非法 URL 无故打断在途会话。
    // 只有真正影响主聊天请求内容或生成结果的字段变化（接口地址、密钥、模型、温度、自定义提示词）才递增 aiReqCfgVersion 并中止在途请求；
    // 仅切换人设模式或仅修改 STT 字段不改变 aiReqCfgVersion，以免打断在途 AI_CHAT 请求；
    // STT 字段变化使用独立的请求版本，并停止与旧 STT 配置关联的请求。
    requestRelevantChange =
      next.baseUrl !== cur.baseUrl ||
      next.apiKey !== cur.apiKey ||
      next.model !== cur.model ||
      next.temperature !== cur.temperature ||
      next.customPrompt !== cur.customPrompt;
    const sttChanged =
      next.sttEnabled !== cur.sttEnabled ||
      next.sttMode !== cur.sttMode ||
      next.sttBaseUrl !== cur.sttBaseUrl ||
      next.sttApiKey !== cur.sttApiKey ||
      next.sttModel !== cur.sttModel;
    const nextRevision = (
      requestRelevantChange ||
      sttChanged ||
      (currentRevision === 0 && Boolean(next.baseUrl || next.model || next.apiKey || next.sttEnabled || next.sttBaseUrl || next.sttModel || next.sttApiKey))
    )
      ? (currentRevision + 1)
      : currentRevision;
    next.revision = nextRevision;
    shouldBumpCfgVersion = true;
    aiCfgVersion++;
    if (requestRelevantChange || sttChanged) sttReqCfgVersion++;
    if (requestRelevantChange) {
      aiReqCfgVersion++;
      abortActiveAiRequests('', null, { allowAll: true });
    } else if (sttChanged) {
      abortActiveAiRequests('', null, { allowAll: true, sttOnly: true });
    }
    let cacheWriteOk = true;
    let cacheWriteErr = '';
    if (typeof caches !== 'undefined' && caches && typeof caches.open === 'function') {
      let cache = null;
      // 1. 仅对 caches.open 与 cache.put 写入步骤判定真实写入失败
      try {
        cache = await caches.open(ONBOARD_CACHE_NAME);
        if (!cache || typeof cache.put !== 'function') {
          throw new Error('Cache API 不可用');
        }
        const putRes = await cache.put(
          AI_CFG_CACHE_URL,
          new Response(JSON.stringify(next), {
            headers: { 'Content-Type': 'application/json' }
          })
        );
        if (putRes === false) {
          throw new Error('持久化缓存写入被拒绝');
        }
      } catch (e) {
        cacheWriteOk = false;
        cacheWriteErr = String((e && e.message) || e || '无法写入持久化缓存');
      }
      // 2. cache.put 成功提交后再独立做读回校验，防止临时读错将已落盘的写入误报失败
      if (cacheWriteOk && cache && typeof cache.match === 'function') {
        let verifyResp = null;
        let verifyReadThrew = false;
        try {
          verifyResp = await cache.match(AI_CFG_CACHE_URL);
        } catch (readErr1) {
          // 读回抛临时读取异常时先重试一次 cache.match
          try {
            verifyResp = await cache.match(AI_CFG_CACHE_URL);
          } catch (readErr2) {
            verifyReadThrew = true;
          }
        }
        if (!verifyReadThrew) {
          if (!verifyResp) {
            cacheWriteOk = false;
            cacheWriteErr = '持久化缓存写入后读回为空';
          } else {
            let verifyJson = null;
            let verifyParsed = false;
            try {
              verifyJson = await verifyResp.json();
              verifyParsed = true;
            } catch (jsonErr1) {
              if (jsonErr1 instanceof SyntaxError) {
                cacheWriteOk = false;
                cacheWriteErr = '持久化缓存写入校验数据损坏';
              } else {
                try {
                  const retryResp = await cache.match(AI_CFG_CACHE_URL);
                  if (!retryResp) {
                    cacheWriteOk = false;
                    cacheWriteErr = '持久化缓存写入后读回为空';
                  } else {
                    verifyJson = await retryResp.json();
                    verifyParsed = true;
                  }
                } catch (jsonErr2) {
                  if (jsonErr2 instanceof SyntaxError) {
                    cacheWriteOk = false;
                    cacheWriteErr = '持久化缓存写入校验数据损坏';
                  }
                  // 连续临时读异常：cache.put 已成功提交，不误报保存失败
                }
              }
            }
            if (cacheWriteOk && verifyParsed) {
              const verifyCfg = sanitizeAiConfig(verifyJson, DEFAULT_AI_CONFIG);
              if (
                verifyCfg.baseUrl !== next.baseUrl ||
                verifyCfg.apiKey !== next.apiKey ||
                verifyCfg.model !== next.model ||
                verifyCfg.temperature !== next.temperature ||
                verifyCfg.customPrompt !== next.customPrompt ||
                verifyCfg.personaMode !== next.personaMode ||
                verifyCfg.sttEnabled !== next.sttEnabled ||
                verifyCfg.sttMode !== next.sttMode ||
                verifyCfg.sttBaseUrl !== next.sttBaseUrl ||
                verifyCfg.sttApiKey !== next.sttApiKey ||
                verifyCfg.sttModel !== next.sttModel ||
                verifyCfg.revision !== next.revision
              ) {
                cacheWriteOk = false;
                cacheWriteErr = '持久化缓存写入校验不一致';
              }
            }
          }
        }
      }
    }
    if (!cacheWriteOk) {
      // 写入持久化缓存失败时重置内存镜像并报错，严禁仅写内存却返回保存成功
      aiCfgMem = null;
      return {
        ok: false,
        code: 'CACHE_WRITE_FAILED',
        err: '保存持久化配置缓存失败：' + cacheWriteErr,
        _cacheWriteFailed: true,
        _cacheWriteErr: cacheWriteErr
      };
    }
    aiCfgRevisionMem = next.revision;
    aiCfgVersion = Math.max(aiCfgVersion, next.revision);
    aiCfgMem = next;
    return cloneAiConfig(next);
  } finally {
    // 写入或清空完成后再递增版本号，确保任何在写操作开始前发起的并发读取均已失效
    if (shouldBumpCfgVersion) {
      aiCfgVersion = Math.max(aiCfgVersion + 1, aiCfgRevisionMem || 0);
      if (requestRelevantChange) aiReqCfgVersion++;
    }
    release();
  }
}

function isKnownTextOnlyModel(cfg, modelInfoOpt) {
  const model = String((cfg && cfg.model) || '').trim().toLowerCase();
  if (!model) return false;
  if (/(?:^|[-_./:])(?:vl|vision|omni|multimodal|pixtral|llava)(?:$|[-_./:\d])|\b(?:gpt-4o|gpt-4\.1|gpt-5|o1|o3|o4|gemini|claude|glm-4v|glm-4\.5v|kimi-latest|kimi-k2\.5|doubao|gemma-3|minimax)/i.test(model)) {
    return false;
  }
  const fam = (modelInfoOpt && modelInfoOpt.family) || '';
  if (fam === 'deepseek' || /^deepseek(?:$|[-_./:])/i.test(model)) {
    return true;
  }
  if (/^(?:qwen-(?:turbo|plus|max|long|coder)|qwq|glm-4-(?:flash|air|plus|long|9b)|moonshot-v1-(?:8k|32k|128k))(?:$|[-_./:])/i.test(model)) {
    return true;
  }
  return false;
}

async function buildPublicAiConfig(cfg, includeSecret, stamp, includeFormFields) {
  const c = sanitizeAiConfig(cfg, DEFAULT_AI_CONFIG);
  const ep = c.baseUrl ? normalizeAiEndpoint(c.baseUrl) : { ok: false };
  const originPattern = ep.ok ? ep.originPattern : '';
  const exactOrigin = ep.ok ? ep.exactOrigin : '';
  const hostGranted = ep.ok ? await hasHostPermission(ep.originPattern) : false;
  const hasKey = Boolean(c.apiKey);
  const configured = Boolean(ep.ok && c.model && (ep.isLocal || hasKey));
  const sttEnabled = Boolean(c.sttEnabled);
  const sttMode = normalizeSttMode(c.sttMode, 'custom');
  const sttEp = c.sttBaseUrl ? normalizeSttEndpoint(c.sttBaseUrl) : { ok: false };
  const sttOriginPattern = sttMode === 'reuse_main' ? originPattern : (sttEp.ok ? sttEp.originPattern : '');
  const sttExactOrigin = sttMode === 'reuse_main' ? exactOrigin : (sttEp.ok ? sttEp.exactOrigin : '');
  const sttHostGranted = sttMode === 'reuse_main'
    ? hostGranted
    : (sttEp.ok ? await hasHostPermission(sttEp.originPattern) : false);
  const sttHasKey = Boolean(c.sttApiKey);
  const effSttBase = sttMode === 'reuse_main' ? (ep.ok ? c.baseUrl : '') : (sttEp.ok ? c.sttBaseUrl : '');
  const effSttModel = sttMode === 'reuse_main' ? (c.sttModel || c.model) : c.sttModel;
  const effSttIsLocal = sttMode === 'reuse_main' ? Boolean(ep.ok && ep.isLocal) : Boolean(sttEp.ok && sttEp.isLocal);
  const effSttKey = sttMode === 'reuse_main' ? c.apiKey : c.sttApiKey;
  const sttConfigured = Boolean(sttEnabled && effSttBase && effSttModel && (effSttIsLocal || effSttKey));
  const sttCacheSig = sttConfigured ? await getPromptConfigHash(JSON.stringify([
    'stt-v1', sttMode, effSttBase, effSttModel, await getApiKeyConfigHash(effSttKey)
  ])) : '';
  const personaInfo = resolvePersonaEnabled(c, ep && ep.ok ? ep : null);
  const revision = parseConfigRevision(c.revision, aiCfgRevisionMem || 0);
  const svcSig = ep.ok ? await getBgAiServiceSignature(ep) : '';
  let visionCachedUnsupported = false;
  if (configured && svcSig && typeof visionUnsupportedCache !== 'undefined') {
    if (typeof ensureVisionUnsupportedHydrated === 'function') {
      try { await ensureVisionUnsupportedHydrated(); } catch (eHyd) { /* ignore */ }
    }
    const vKey = svcSig + '|' + String(c.model || '').trim().toLowerCase();
    visionCachedUnsupported = visionUnsupportedCache.has(vKey);
  }
  const visionCapable = Boolean(configured && !isKnownTextOnlyModel(c, personaInfo.modelInfo) && !visionCachedUnsupported);
  const out = {
    ok: true,
    configured: configured,
    serviceSig: svcSig,
    configStamp: stamp || (ep.ok && revision > 0 ? String(revision) : ''),
    revision: revision,
    model: c.model,
    temperature: c.temperature,
    customPromptHash: await getPromptConfigHash(c.customPrompt),
    personaMode: personaInfo.personaMode,
    modelFamily: personaInfo.modelInfo.family,
    modelFamilyLabel: personaInfo.modelInfo.label,
    personaAvailable: personaInfo.personaAvailable,
    personaLoaded: personaInfo.personaLoaded,
    visionCapable: visionCapable,
    hasKey: hasKey,
    keyMask: maskApiKey(c.apiKey),
    keySig: await getApiKeyConfigHash(c.apiKey),
    hostGranted: hostGranted,
    originPattern: originPattern,
    exactOrigin: exactOrigin,
    sttEnabled: sttEnabled,
    sttMode: sttMode,
    sttBaseUrl: c.sttBaseUrl,
    sttModel: c.sttModel,
    sttCacheSig: sttCacheSig,
    sttHasKey: sttHasKey,
    sttKeyMask: maskApiKey(c.sttApiKey),
    sttOriginPattern: sttOriginPattern,
    sttExactOrigin: sttExactOrigin,
    sttHostGranted: sttHostGranted,
    sttConfigured: sttConfigured
  };
  if (includeSecret === true || includeFormFields === true) {
    out.baseUrl = c.baseUrl;
    out.customPrompt = c.customPrompt;
  }
  if (includeSecret === true) {
    out.apiKey = c.apiKey;
    out.sttApiKey = c.sttApiKey;
  }
  return out;
}

function chromeTabsCall(fn, args) {
  return invokeChromeCallbackOrPromise((typeof chrome !== 'undefined' && chrome.tabs) ? chrome.tabs : null, fn, args);
}

async function openAiSettingsPage() {
  const targetUrl = (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function')
    ? chrome.runtime.getURL('ai-settings.html')
    : 'ai-settings.html';
  if (typeof chrome !== 'undefined' && chrome.tabs) {
    if (typeof chrome.tabs.query === 'function') {
      try {
        const tabs = await chromeTabsCall(chrome.tabs.query, [{ url: targetUrl }]);
        if (Array.isArray(tabs) && tabs.length > 0 && tabs[0] && tabs[0].id != null) {
          const tab = tabs[0];
          if (typeof chrome.tabs.update === 'function') {
            await chromeTabsCall(chrome.tabs.update, [tab.id, { active: true }]);
          }
          if (tab.windowId != null && chrome.windows && typeof chrome.windows.update === 'function') {
            await invokeChromeCallbackOrPromise(
              chrome.windows,
              chrome.windows.update,
              [tab.windowId, { focused: true }]
            ).catch(function () { /* ignore */ });
          }
          return { ok: true };
        }
      } catch (e) { /* query/update 失败时直接回退打开新标签页 */ }
    }
    if (typeof chrome.tabs.create === 'function') {
      try {
        await chromeTabsCall(chrome.tabs.create, [{ url: targetUrl }]);
        return { ok: true };
      } catch (e) { /* Edge 侧栏/特殊窗口下 tabs.create 失败时继续走 openOptionsPage 托底 */ }
    }
  }
  if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.openOptionsPage === 'function') {
    try {
      await invokeChromeCallbackOrPromise(chrome.runtime, chrome.runtime.openOptionsPage, []);
      return { ok: true };
    } catch (e) {
      return { ok: false, err: String((e && e.message) || e || 'open-options-failed') };
    }
  }
  return { ok: false, err: 'tabs-unavailable' };
}

async function validateAiConfigForRequest(cfg) {
  if (!cfg.baseUrl) {
    return { ok: false, code: 'NO_CONFIG', err: '尚未配置 AI 接口地址 (Base URL)' };
  }
  const ep = normalizeAiEndpoint(cfg.baseUrl);
  if (!ep.ok) {
    return { ok: false, code: 'INVALID_URL', err: ep.err || 'AI 接口地址不合法' };
  }
  if (!cfg.model) {
    return { ok: false, code: 'NO_CONFIG', err: '尚未配置模型名称 (Model)' };
  }
  if (!ep.isLocal && !cfg.apiKey) {
    return { ok: false, code: 'NO_CONFIG', err: '尚未配置 API Key' };
  }
  const granted = await hasHostPermission(ep.originPattern);
  if (!granted) {
    return {
      ok: false,
      code: 'NO_PERMISSION',
      err: '尚未获得域名访问授权 (' + ep.originPattern + ')，请前往 AI 设置页授权'
    };
  }
  return { ok: true, cfg: cfg, ep: ep };
}

function extractChoiceText(data) {
  const ch = data && Array.isArray(data.choices) && data.choices[0];
  if (!ch) return { content: '', reasoning: '', finishReason: '' };
  const msg = ch.message || ch.delta || null;
  let content = '';
  let reasoning = '';
  if (msg) {
    if (typeof msg.content === 'string') {
      content = msg.content;
    } else if (Array.isArray(msg.content)) {
      content = msg.content.map(function (part) {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        return '';
      }).join('');
    }
    if (typeof msg.reasoning_content === 'string') {
      reasoning = msg.reasoning_content;
    } else if (typeof msg.reasoning === 'string') {
      reasoning = msg.reasoning;
    }
  } else if (typeof ch.text === 'string') {
    content = ch.text;
  }
  return {
    content: content,
    reasoning: reasoning,
    finishReason: String(ch.finish_reason || '')
  };
}

function stripThinkTags(text) {
  let s = String(text || '');
  // 1. 清理成对闭合的 <think ...>...</think>
  s = s.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '');
  // 2. 清理无前导开标签的孤立 ... </think>（若最后一个 </think> 前不含 <think）
  const lower = s.toLowerCase();
  const closeIdx = lower.lastIndexOf('</think>');
  if (closeIdx >= 0 && !/<think\b/i.test(s.slice(0, closeIdx))) {
    s = s.slice(closeIdx + 8);
  }
  // 3. 清理尾部截断未闭合的 <think ...>...
  s = s.replace(/<think\b[^>]*>[\s\S]*$/i, '');
  return s;
}

const AI_TOP_KEYS_BY_TASK = {
  speaking_open: ['answer', 'ideas'],
  objective_choice: ['answers'],
  banked_cloze: ['answers', 'blanks'],
  short_answer: ['drafts'],
  generic_exercise: ['actions']
};

function hasExpectedTopKeys(obj, taskType) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  if (taskType === 'generic_exercise') {
    if (Array.isArray(obj.actions) && obj.actions.length) return true;
    if (obj.done === true && Array.isArray(obj.actions)) return true;
    if (typeof obj.unsolvableReason === 'string' && obj.unsolvableReason.trim()) return true;
    return false;
  }
  const keys = AI_TOP_KEYS_BY_TASK[taskType];
  if (!keys) return false;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
    const value = obj[key];
    if (key === 'answer' ? typeof value === 'string' && value.trim() : Array.isArray(value) && value.length) return true;
  }
  return false;
}

// 判定顶层 JSON 是否显式声明了当前题型的目标字段（包括显式为空如 {"answers":[]}），
// 用于防止“先给示例、后给显式空答案”时回退到前面的示例对象。
function hasDeclaredTopKey(obj, taskType) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  if (hasExpectedTopKeys(obj, taskType)) return true;
  const keys = AI_TOP_KEYS_BY_TASK[taskType];
  if (!keys) return false;
  for (let i = 0; i < keys.length; i++) {
    if (Object.prototype.hasOwnProperty.call(obj, keys[i])) return true;
  }
  return false;
}

// 剥离词库项可能带的序号前缀（"A. abandon" / "(B) benefit" / "C、consider"），只留纯词
function stripBankPrefix(rawItem) {
  return String(rawItem == null ? '' : rawItem)
    .trim()
    .replace(/^(?:\(\s*[A-Za-z]\s*\)|（\s*[A-Za-z]\s*）|[A-Za-z]\s*[.、:：)）])\s*/, '')
    .trim();
}

const TF_BINARY_PAIRS = [
  ['true', 'false'],
  ['t', 'f'],
  ['yes', 'no'],
  ['正确', '错误'],
  ['对', '错'],
  ['是', '否']
];

function isTrueFalseOptionSet(options) {
  if (!Array.isArray(options) || options.length !== 2) return false;
  const a = stripBankPrefix(options[0]).toLowerCase();
  const b = stripBankPrefix(options[1]).toLowerCase();
  if (!a || !b) return false;
  for (let i = 0; i < TF_BINARY_PAIRS.length; i++) {
    const p = TF_BINARY_PAIRS[i];
    if ((a === p[0] && b === p[1]) || (a === p[1] && b === p[0])) {
      return true;
    }
  }
  return false;
}

function getOptionTextAtIndex(item, idx) {
  if (!item || !Array.isArray(item.options) || idx < 0 || idx >= item.options.length) return '';
  return stripBankPrefix(item.options[idx]);
}

function normalizeOptionCompareText(text) {
  return stripBankPrefix(String(text == null ? '' : text))
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, ' ')
    .trim();
}

function normalizeOptionCompareTextCase(text) {
  return stripBankPrefix(String(text == null ? '' : text))
    .replace(/[\s\p{P}\p{S}]+/gu, ' ')
    .trim();
}

function resolveTrueFalseLetterAndText(isTruthy, item) {
  if (!item || !Array.isArray(item.options)) return { letter: '', optionText: '' };
  const trueSet = /^(?:true|t|yes|正确|对|是)$/i;
  const falseSet = /^(?:false|f|no|错误|错|否)$/i;
  for (let i = 0; i < item.options.length; i++) {
    const txt = stripBankPrefix(item.options[i]);
    if (isTruthy ? trueSet.test(txt) : falseSet.test(txt)) {
      return { letter: String.fromCharCode(65 + i), optionText: txt };
    }
  }
  return { letter: '', optionText: '' };
}

function extractMultiChoiceLetters(rawChoice) {
  const c = String(rawChoice == null ? '' : rawChoice).trim();
  if (!c) return [];
  if (/^[A-Ha-h]$/.test(c)) return [c.toUpperCase()];
  if (/^[A-Ha-h]{2,8}$/.test(c)) return c.toUpperCase().split('');
  const bracketCleaned = c.replace(/[()（）[\]【】]/g, ' ').trim();
  const sepTokens = bracketCleaned.split(/[\s,，、;；/|+\-]+/).filter(Boolean);
  if (sepTokens.length >= 1 && sepTokens.every(function (t) { return /^[A-Ha-h]$/.test(t); })) {
    return sepTokens.map(function (t) { return t.toUpperCase(); });
  }
  const prefixMatch = c.match(/^([A-Ha-h]{2,8})\s*[:：]\s*[^,，、;；/\n]+$/);
  if (prefixMatch) {
    return prefixMatch[1].toUpperCase().split('');
  }
  const clauseTokens = c.split(/[,，;；、\n]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  if (clauseTokens.length >= 2) {
    const out = [];
    let allMatched = true;
    for (let i = 0; i < clauseTokens.length; i++) {
      const m = clauseTokens[i].match(/^(?:\(\s*([A-Za-z])\s*\)|（\s*([A-Za-z])\s*）|([A-Za-z])\s*[.、)）:：])/);
      const l = m ? String(m[1] || m[2] || m[3] || '').toUpperCase() : '';
      if (!l) { allMatched = false; break; }
      out.push(l);
    }
    if (allMatched && out.length) return out;
  }
  return [];
}

function validateObjectiveChoiceEntry(choice, item, labelIdx) {
  const c = String(choice == null ? '' : choice).trim();
  if (!c) {
    return { valid: false, hasContent: false, conflictReason: '', letter: '', optionText: '', issue: '第 ' + labelIdx + ' 题缺少 choice' };
  }
  const optCount = (item && Array.isArray(item.options)) ? item.options.length : 0;
  const isTFOptions = !!(item && Array.isArray(item.options) && isTrueFalseOptionSet(item.options));
  const isTFWord = /^(?:TRUE|FALSE|YES|NO|正确|错误|对|错|是|否)$/i.test(c);
  const isSingleTF = /^[TF]$/i.test(c);

  if (item && item.isMulti === true) {
    if (!isTFOptions && isTFWord) {
      return { valid: false, hasContent: true, conflictReason: '', letter: '', optionText: '', issue: '第 ' + labelIdx + ' 题非判断题，choice=' + c + ' 无效（请填写选项字母）' };
    }
    const rawLetters = extractMultiChoiceLetters(c);
    if (!rawLetters.length) {
      return {
        valid: false,
        hasContent: true,
        conflictReason: '',
        letter: '',
        optionText: '',
        issue: '第 ' + labelIdx + ' 题多选题 choice 不是有效选项字母组合：' + c
      };
    }
    const uniqLetters = Array.from(new Set(rawLetters)).sort();
    for (let i = 0; i < uniqLetters.length; i++) {
      const ch = uniqLetters[i];
      const idx = ch.charCodeAt(0) - 65;
      if (optCount > 0 && idx >= optCount) {
        return {
          valid: false,
          hasContent: true,
          conflictReason: '',
          letter: uniqLetters.join(''),
          optionText: '',
          issue: '第 ' + labelIdx + ' 题 choice=' + ch + ' 超出实际选项数 ' + optCount
        };
      }
    }
    const optTexts = uniqLetters.map(function (ch) {
      return getOptionTextAtIndex(item, ch.charCodeAt(0) - 65);
    }).filter(Boolean);
    return {
      valid: true,
      hasContent: true,
      conflictReason: '',
      letter: uniqLetters.join(''),
      optionText: optTexts.join('；'),
      issue: ''
    };
  }

  if (isTFOptions && (isTFWord || isSingleTF)) {
    const isTruthy = /^(?:TRUE|T|YES|正确|对|是)$/i.test(c);
    const mapped = resolveTrueFalseLetterAndText(isTruthy, item);
    return { valid: true, hasContent: true, conflictReason: '', letter: mapped.letter, optionText: mapped.optionText, issue: '' };
  }

  // 非判断题严禁接受 True/False/Yes/No/正确/错误/对/错/是/否
  if (!isTFOptions && isTFWord) {
    return { valid: false, hasContent: true, conflictReason: '', letter: '', optionText: '', issue: '第 ' + labelIdx + ' 题非判断题，choice=' + c + ' 无效（请填写选项字母）' };
  }

  const mLetter = c.match(/^(?:\(\s*([A-Za-z])\s*\)|（\s*([A-Za-z])\s*）|([A-Za-z])(?=$|[\s.、)）:：]))(?:\s*[.、)）:：]?\s*(.*))?$/);
  const letter = mLetter ? String(mLetter[1] || mLetter[2] || mLetter[3] || '').toUpperCase() : '';
  if (!letter) {
    return {
      valid: false,
      hasContent: true,
      conflictReason: '',
      letter: '',
      optionText: '',
      issue: (isTFOptions ? '第 ' + labelIdx + ' 题 choice 不是有效判断题答案或选项字母：' : '第 ' + labelIdx + ' 题 choice 不是有效字母：') + c
    };
  }
  const letterIdx = letter.charCodeAt(0) - 65;
  if (optCount > 0 && letterIdx >= optCount) {
    return { valid: false, hasContent: true, conflictReason: '', letter: letter, optionText: '', issue: '第 ' + labelIdx + ' 题 choice=' + letter + ' 超出实际选项数 ' + optCount };
  }

  const pageOptText = getOptionTextAtIndex(item, letterIdx);
  const attachedRaw = mLetter[4] ? String(mLetter[4]).replace(/^[\s.、)）:：-]+/, '').trim() : '';
  const attachedCore = attachedRaw.replace(/[\s\p{P}\p{S}]+/gu, '');
  const allOpts = (item && Array.isArray(item.options)) ? item.options : [];
  const allStripped = allOpts.map(function (opt) {
    return stripBankPrefix(opt);
  });
  const isDuplicateLetterEcho = attachedCore.length === 1 &&
    attachedCore.toUpperCase() === letter &&
    !allStripped.some(function (s) {
      return s.replace(/[\s\p{P}\p{S}]+/gu, '').toUpperCase() === letter;
    });
  if (attachedCore.length >= 1 && !isDuplicateLetterEcho && pageOptText) {
    let hasCaseVariantOpts = false;
    const seenLowerMap = new Map();
    for (let i = 0; i < allStripped.length; i++) {
      const cCase = normalizeOptionCompareTextCase(allStripped[i]);
      if (!cCase) continue;
      const cLow = cCase.toLowerCase();
      if (seenLowerMap.has(cLow) && seenLowerMap.get(cLow) !== cCase) {
        hasCaseVariantOpts = true;
        break;
      }
      seenLowerMap.set(cLow, cCase);
    }
    const normFn = hasCaseVariantOpts ? normalizeOptionCompareTextCase : normalizeOptionCompareText;
    const aNorm = normFn(attachedRaw);
    const pNorm = normFn(pageOptText);
    const allCoreNorms = allStripped.map(function (txt) {
      return normFn(txt);
    });
    const pCoreNorm = (letterIdx >= 0 && letterIdx < allCoreNorms.length) ? allCoreNorms[letterIdx] : pNorm;
    let isConflict = false;
    if (aNorm && pNorm) {
      if (aNorm === pNorm || (pCoreNorm && aNorm === pCoreNorm)) {
        isConflict = false;
      } else {
        const targetNormLen = (pCoreNorm || pNorm).length;
        for (let k = 0; k < allCoreNorms.length; k++) {
          if (k === letterIdx || !allCoreNorms[k]) continue;
          const otherNorm = allCoreNorms[k];
          if (
            aNorm === otherNorm ||
            (otherNorm.indexOf(aNorm) >= 0 && (!pCoreNorm || pCoreNorm.indexOf(aNorm) < 0)) ||
            (otherNorm.length > targetNormLen && aNorm.indexOf(otherNorm) >= 0)
          ) {
            isConflict = true;
            break;
          }
        }
        if (!isConflict && (!pCoreNorm || pCoreNorm.indexOf(aNorm) < 0) && pNorm.indexOf(aNorm) < 0) {
          isConflict = true;
        }
      }
    }
    if (isConflict) {
      const conflictMsg = '第 ' + labelIdx + ' 题选项字母与文本矛盾：模型返回「' + c + '」，页面 ' + letter + ' 项为「' + pageOptText + '」';
      return {
        valid: false,
        hasContent: true,
        conflictReason: conflictMsg,
        letter: letter,
        optionText: pageOptText,
        issue: conflictMsg
      };
    }
  }
  return { valid: true, hasContent: true, conflictReason: '', letter: letter, optionText: pageOptText, issue: '' };
}

function buildVerifiedAnswers(structured, taskType, payload) {
  if (taskType !== 'objective_choice' || !structured || !Array.isArray(structured.answers)) {
    return [];
  }
  const p = (payload && typeof payload === 'object') ? payload : {};
  const items = Array.isArray(p.items) ? p.items : [];
  const answers = structured.answers;
  const byIdx = new Map();
  const extraIndices = [];

  for (let i = 0; i < answers.length; i++) {
    const a = answers[i] || {};
    const hasExplicitIdx = a.index != null && String(a.index).trim() !== '';
    const rawIdx = hasExplicitIdx ? Number(a.index) : (i + 1);
    const validInt = Number.isInteger(rawIdx) && rawIdx >= 1 && (!items.length || rawIdx <= items.length);
    if (!validInt) continue;
    if (!byIdx.has(rawIdx)) {
      byIdx.set(rawIdx, []);
      if (!items.length) extraIndices.push(rawIdx);
    }
    byIdx.get(rawIdx).push(a);
  }

  const targetIndices = items.length
    ? Array.from({ length: items.length }, function (_v, idx) { return idx + 1; })
    : extraIndices.sort(function (a, b) { return a - b; });

  const out = [];
  for (let i = 0; i < targetIndices.length; i++) {
    const q = targetIndices[i];
    const list = byIdx.get(q) || [];
    const item = items[q - 1] || null;
    if (!list.length) {
      out.push({
        index: q,
        letter: '',
        optionText: '',
        valid: false,
        conflictReason: '第 ' + q + ' 题未作答'
      });
      continue;
    }
    if (list.length > 1) {
      out.push({
        index: q,
        letter: '',
        optionText: '',
        valid: false,
        conflictReason: '第 ' + q + ' 题存在重复作答'
      });
      continue;
    }
    const a = list[0];
    const choice = String(a.choice != null ? a.choice : (a.answer != null ? a.answer : '')).trim();
    const checkRes = validateObjectiveChoiceEntry(choice, item, q);
    out.push({
      index: q,
      letter: checkRes.letter || '',
      optionText: checkRes.optionText || '',
      valid: !!checkRes.valid,
      conflictReason: checkRes.conflictReason || (!checkRes.valid ? (checkRes.issue || '') : '')
    });
  }
  return out;
}

function buildBankLookup(wordBank) {
  const bank = Array.isArray(wordBank) ? wordBank : [];
  const letterToEntry = new Map();
  const bankEntries = [];
  for (let j = 0; j < bank.length; j++) {
    const rawItem = String(bank[j] == null ? '' : bank[j]).trim();
    if (!rawItem) continue;
    const mPrefix = rawItem.match(/^(?:\(\s*([A-Za-z])\s*\)|（\s*([A-Za-z])\s*）|([A-Za-z])\s*[.、:：)）])\s*(.*)$/);
    const entryLetter = mPrefix
      ? String(mPrefix[1] || mPrefix[2] || mPrefix[3] || '').toUpperCase()
      : (j < 26 ? String.fromCharCode(65 + j) : '');
    const entryWord = stripBankPrefix(rawItem);
    const norm = entryWord.toLowerCase();
    const alpha = norm.replace(/[^a-z]/g, '');
    const rec = { letter: entryLetter, word: entryWord, norm: norm, alpha: alpha };
    bankEntries.push(rec);
    if (entryLetter && !letterToEntry.has(entryLetter)) {
      letterToEntry.set(entryLetter, rec);
    }
  }
  return { bankEntries: bankEntries, letterToEntry: letterToEntry };
}

function getClozeValidationBanks(payload) {
  const byBlank = new Map();
  const groups = payload.clozeGroups;
  if (!Array.isArray(groups)) {
    const ctx = buildBankLookup(payload.wordBank);
    const count = Number(payload.blankCount) || 0;
    return function () { return { ctx, group: 0, count }; };
  }
  for (const [group, item] of groups.entries()) {
    const indices = Array.isArray(item?.blankIndices) ? item.blankIndices : [];
    const region = { ctx: buildBankLookup(item?.wordBank), group, count: indices.length };
    for (const blank of indices) {
      if (Number.isInteger(blank) && blank > 0) byBlank.set(blank, byBlank.has(blank) ? null : region);
    }
  }
  return function (blank) { return byBlank.get(blank) || null; };
}

function validateBankedClozeEntry(a, bLabel, bankCtx) {
  if (!bankCtx) return { valid: false, hasContent: false, issues: ['第 ' + bLabel + ' 空未定位到对应词库'] };
  const rawLetter = String((a && a.letter) || '').trim();
  const mLet = rawLetter.toUpperCase().match(/^(?:\(\s*|（\s*)?([A-Z])(?:\s*\)|\s*）)?(?:[.\s、)）:：]|$)/);
  const normLetter = mLet ? mLet[1] : '';
  const rawWord = String((a && a.word) || '').trim();
  const cleanWord = stripBankPrefix(rawWord);
  const wn = cleanWord.toLowerCase();
  const wa = wn.replace(/[^a-z]/g, '');
  const entryIssues = [];

  if (!cleanWord && !rawLetter) {
    entryIssues.push('第 ' + bLabel + ' 空既无 word 也无 letter');
    return { valid: false, hasContent: false, issues: entryIssues };
  }

  if (bankCtx && bankCtx.bankEntries.length) {
    const mappedByLetter = normLetter ? (bankCtx.letterToEntry.get(normLetter) || null) : null;
    if (rawLetter && !mappedByLetter) {
      entryIssues.push('第 ' + bLabel + ' 空的 letter「' + rawLetter + '」超出候选词库范围');
    }
    if (cleanWord) {
      const inBank = bankCtx.bankEntries.some(function (e) {
        return e.norm === wn || (e.alpha && wa && e.alpha === wa);
      });
      if (!inBank) {
        entryIssues.push('第 ' + bLabel + ' 空的 word「' + cleanWord + '」不在候选词库中');
      } else if (mappedByLetter) {
        const matchesLetter = mappedByLetter.norm === wn ||
          (mappedByLetter.alpha && wa && mappedByLetter.alpha === wa);
        if (!matchesLetter) {
          entryIssues.push('第 ' + bLabel + ' 空词库冲突：letter=' + normLetter + ' 对应「' + mappedByLetter.word + '」，但 word 返回了「' + cleanWord + '」');
        }
      }
    }
  }
  return { valid: entryIssues.length === 0, hasContent: true, issues: entryIssues };
}

// 后台侧答案完整性体检：逐题核对编号覆盖、重复/越界与词库字母映射，返回待核对问题清单
function inspectAnswerCompleteness(structured, taskType, payload) {
  const issues = [];
  const st = (structured && typeof structured === 'object') ? structured : null;
  const p = (payload && typeof payload === 'object') ? payload : {};
  if (!st) return issues;

  if (taskType === 'objective_choice') {
    const items = Array.isArray(p.items) ? p.items : [];
    const answers = Array.isArray(st.answers) ? st.answers : [];
    const seenIdx = new Map();
    const coveredIdx = new Set();

    for (let i = 0; i < answers.length; i++) {
      const a = answers[i] || {};
      const hasExplicitIdx = a.index != null && String(a.index).trim() !== '';
      const rawIdx = hasExplicitIdx ? Number(a.index) : (i + 1);
      const validInt = Number.isInteger(rawIdx) && rawIdx >= 1 && (!items.length || rawIdx <= items.length);
      const labelIdx = validInt ? rawIdx : (i + 1);

      if (hasExplicitIdx && !validInt) {
        issues.push('第 ' + (i + 1) + ' 条题号 index=' + String(a.index) + ' 无效或越界'
          + (items.length ? ('（有效范围 1-' + items.length + '）') : ''));
      } else if (validInt) {
        seenIdx.set(rawIdx, (seenIdx.get(rawIdx) || 0) + 1);
      }

      const choice = String(a.choice != null ? a.choice : (a.answer != null ? a.answer : '')).trim();
      const item = (validInt && items[rawIdx - 1]) ? items[rawIdx - 1] : null;
      const checkRes = validateObjectiveChoiceEntry(choice, item, labelIdx);
      if (checkRes.hasContent && validInt) {
        coveredIdx.add(rawIdx);
      }
      if (!checkRes.valid && checkRes.issue) {
        issues.push(checkRes.issue);
      }
    }

    const dupList = [];
    seenIdx.forEach(function (cnt, idx) {
      if (cnt > 1) dupList.push(idx);
    });
    if (dupList.length) {
      dupList.sort(function (a, b) { return a - b; });
      issues.push('题号重复：第 ' + dupList.join('、') + ' 题出现多次');
    }
    if (items.length) {
      const missingList = [];
      for (let q = 1; q <= items.length; q++) {
        if (!coveredIdx.has(q)) missingList.push(q);
      }
      if (missingList.length) {
        issues.push('漏答第 ' + missingList.join('、') + ' 题（共 ' + items.length + ' 题）');
      } else if (answers.length < items.length) {
        issues.push('answers 仅返回 ' + answers.length + ' 条，题目共 ' + items.length + ' 题');
      }
    }
    if (!issues.length && p.redoFeedback && typeof p.redoFeedback === 'object') {
      const rf = p.redoFeedback;
      const confMap = (rf.confirmedByIndex && typeof rf.confirmedByIndex === 'object') ? rf.confirmedByIndex : {};
      const forbMap = (rf.forbiddenByIndex && typeof rf.forbiddenByIndex === 'object') ? rf.forbiddenByIndex : {};
      const failSigs = Array.isArray(rf.failedSignatures) ? rf.failedSignatures : [];
      const sigMap = new Map();
      for (let i = 0; i < answers.length; i++) {
        const a = answers[i] || {};
        const rawIdx = (a.index != null && String(a.index).trim() !== '') ? Number(a.index) : (i + 1);
        if (!Number.isInteger(rawIdx) || rawIdx < 1 || (items.length && rawIdx > items.length)) continue;
        const chRaw = String(a.choice != null ? a.choice : (a.answer != null ? a.answer : '')).trim();
        const canon = canonicalizeObjectiveChoiceForMerge(chRaw, items[rawIdx - 1] || null);
        const tok = canon.indexOf('TF:') === 0 ? (canon === 'TF:TRUE' ? 'True' : 'False') : (canon.indexOf('L:') === 0 ? canon.slice(2) : canon);
        if (tok) sigMap.set(rawIdx, tok);
      }
      const confKeys = Object.keys(confMap);
      for (let k = 0; k < confKeys.length; k++) {
        const qn = Number(confKeys[k]);
        const expectedRaw = String(confMap[confKeys[k]] || '').trim();
        if (!Number.isInteger(qn) || !expectedRaw) continue;
        const expCanon = canonicalizeObjectiveChoiceForMerge(expectedRaw, items[qn - 1] || null);
        const expTok = expCanon.indexOf('TF:') === 0 ? (expCanon === 'TF:TRUE' ? 'True' : 'False') : (expCanon.indexOf('L:') === 0 ? expCanon.slice(2) : expCanon);
        if (sigMap.get(qn) && sigMap.get(qn) !== expTok) {
          issues.push('第 ' + qn + ' 题平台已确认正确答案为 ' + expTok + '，请保持不变');
        }
      }
      const forbKeys = Object.keys(forbMap);
      for (let k = 0; k < forbKeys.length; k++) {
        const qn = Number(forbKeys[k]);
        const list = Array.isArray(forbMap[forbKeys[k]]) ? forbMap[forbKeys[k]] : [];
        const curTok = sigMap.get(qn);
        if (!curTok || !list.length) continue;
        const hitWrong = list.find(function (w) {
          const wCanon = canonicalizeObjectiveChoiceForMerge(w, items[qn - 1] || null);
          const wTok = wCanon.indexOf('TF:') === 0 ? (wCanon === 'TF:TRUE' ? 'True' : 'False') : (wCanon.indexOf('L:') === 0 ? wCanon.slice(2) : wCanon);
          return wTok === curTok;
        });
        if (hitWrong) {
          issues.push('第 ' + qn + ' 题仍选择了已被平台判错的选项 ' + curTok + '，必须改选其它选项');
        }
      }
      if (failSigs.length && items.length && sigMap.size === items.length) {
        const partsSig = [];
        for (let q = 1; q <= items.length; q++) partsSig.push(q + ':' + (sigMap.get(q) || ''));
        const curSig = partsSig.join('|');
        if (failSigs.indexOf(curSig) >= 0) {
          issues.push('整套答案（' + curSig + '）与上次低分提交完全相同，严禁原样重复，请定位最易混淆的错题并修改答案');
        }
      }
    }
  } else if (taskType === 'banked_cloze') {
    const answers = Array.isArray(st.answers) ? st.answers : (Array.isArray(st.blanks) ? st.blanks : []);
    const blankCount = Number(p.blankCount) || 0;
    const expectedBlankCount = blankCount > 0 ? blankCount : answers.length;
    const getBank = getClozeValidationBanks(p);
    const usedWordBlanks = new Map();

    const seenBlank = new Map();
    const coveredBlank = new Set();
    for (let i = 0; i < answers.length; i++) {
      const a = answers[i] || {};
      const rawBlankVal = a.blank != null ? a.blank : a.index;
      const hasExplicitBlank = rawBlankVal != null && String(rawBlankVal).trim() !== '';
      const bNum = hasExplicitBlank ? Number(rawBlankVal) : (i + 1);
      const validBlank = Number.isInteger(bNum) && bNum >= 1 && (!blankCount || bNum <= blankCount);
      const bLabel = validBlank ? bNum : (i + 1);

      if (hasExplicitBlank && !validBlank) {
        issues.push('第 ' + (i + 1) + ' 条空号 blank=' + String(rawBlankVal) + ' 无效或越界'
          + (blankCount ? ('（有效范围 1-' + blankCount + '）') : ''));
      } else if (validBlank) {
        seenBlank.set(bNum, (seenBlank.get(bNum) || 0) + 1);
      }

      const group = getBank(bNum);
      const bankCtx = group?.ctx;
      const checkRes = validateBankedClozeEntry(a, bLabel, bankCtx);
      if (checkRes.hasContent && validBlank) {
        coveredBlank.add(bNum);
      }
      if (validBlank && checkRes.valid) {
        const rawLet = String((a && a.letter) || '').trim().toUpperCase();
        const mLet = rawLet.match(/^(?:\(\s*|（\s*)?([A-Z])(?:\s*\)|\s*）)?(?:[.\s、)）:：]|$)/);
        const normLet = mLet ? mLet[1] : '';
        const cleanW = stripBankPrefix(String((a && a.word) || '').trim());
        const wn = cleanW.toLowerCase();
        const wa = wn.replace(/[^a-z]/g, '');
        let matchedEntry = null;
        if (wn && bankCtx.bankEntries.length) {
          matchedEntry = bankCtx.bankEntries.find(function (e) {
            return e.norm === wn || (e.alpha && wa && e.alpha === wa);
          }) || null;
        }
        if (!matchedEntry && normLet && bankCtx.letterToEntry.has(normLet)) {
          matchedEntry = bankCtx.letterToEntry.get(normLet);
        }
        const wordKey = matchedEntry ? (matchedEntry.norm || matchedEntry.alpha) : (wn || wa);
        const groupCount = group.count || expectedBlankCount;
        const bankWords = new Set(bankCtx.bankEntries.map(function (entry) { return entry.norm || entry.alpha; }).filter(Boolean));
        if (wordKey && groupCount >= 2 && bankWords.size >= groupCount) {
          const key = JSON.stringify([group.group, wordKey]);
          let rec = usedWordBlanks.get(key);
          if (!rec) {
            rec = { display: (matchedEntry && matchedEntry.word) || cleanW || normLet, blanks: [] };
            usedWordBlanks.set(key, rec);
          }
          if (rec.blanks.indexOf(bNum) < 0) rec.blanks.push(bNum);
        }
      }
      for (let k = 0; k < checkRes.issues.length; k++) {
        issues.push(checkRes.issues[k]);
      }
    }

    const dupBlanks = [];
    seenBlank.forEach(function (cnt, b) {
      if (cnt > 1) dupBlanks.push(b);
    });
    if (dupBlanks.length) {
      dupBlanks.sort(function (a, b) { return a - b; });
      issues.push('空号重复：第 ' + dupBlanks.join('、') + ' 空出现多次');
    }
    usedWordBlanks.forEach(function (rec) {
      if (rec.blanks.length > 1) {
        const sortedBlanks = rec.blanks.slice().sort(function (x, y) { return x - y; });
        issues.push('候选词「' + rec.display + '」被第 ' + sortedBlanks.join('、') + ' 空重复选用，每空需选不同的候选词');
      }
    });
    if (blankCount) {
      const missingBlanks = [];
      for (let b = 1; b <= blankCount; b++) {
        if (!coveredBlank.has(b)) missingBlanks.push(b);
      }
      if (missingBlanks.length) {
        issues.push('漏答第 ' + missingBlanks.join('、') + ' 空（共 ' + blankCount + ' 空）');
      } else if (answers.length < blankCount) {
        issues.push('answers 仅返回 ' + answers.length + ' 条，空格共 ' + blankCount + ' 个');
      }
    }
    if (!issues.length && p.redoFeedback && typeof p.redoFeedback === 'object') {
      const rf = p.redoFeedback;
      const confMap = (rf.confirmedByIndex && typeof rf.confirmedByIndex === 'object') ? rf.confirmedByIndex : {};
      const forbMap = (rf.forbiddenByIndex && typeof rf.forbiddenByIndex === 'object') ? rf.forbiddenByIndex : {};
      const failSigs = Array.isArray(rf.failedSignatures) ? rf.failedSignatures : [];
      const wordMap = new Map();
      for (let i = 0; i < answers.length; i++) {
        const a = answers[i] || {};
        const rawBlankVal = a.blank != null ? a.blank : a.index;
        const bNum = (rawBlankVal != null && String(rawBlankVal).trim() !== '') ? Number(rawBlankVal) : (i + 1);
        if (!Number.isInteger(bNum) || bNum < 1 || (blankCount && bNum > blankCount)) continue;
        const wNorm = stripBankPrefix(String(a.word || '').trim()).toLowerCase();
        if (wNorm) wordMap.set(bNum, wNorm);
      }
      Object.keys(confMap).forEach(function (k) {
        const bn = Number(k);
        const exp = stripBankPrefix(String(confMap[k] || '').trim()).toLowerCase();
        if (Number.isInteger(bn) && exp && wordMap.get(bn) && wordMap.get(bn) !== exp) {
          issues.push('第 ' + bn + ' 空平台已确认正确答案为「' + confMap[k] + '」，请保持不变');
        }
      });
      Object.keys(forbMap).forEach(function (k) {
        const bn = Number(k);
        const list = Array.isArray(forbMap[k]) ? forbMap[k] : [];
        const curW = wordMap.get(bn);
        if (!curW || !list.length) return;
        const hit = list.find(function (w) { return stripBankPrefix(String(w || '').trim()).toLowerCase() === curW; });
        if (hit) {
          issues.push('第 ' + bn + ' 空仍填入了已被平台判错的词「' + hit + '」，必须改选其它词');
        }
      });
      if (failSigs.length && blankCount && wordMap.size === blankCount) {
        const partsSig = [];
        for (let b = 1; b <= blankCount; b++) partsSig.push(b + ':' + (wordMap.get(b) || ''));
        const curSig = partsSig.join('|');
        if (failSigs.indexOf(curSig) >= 0) {
          issues.push('整套选词答案（' + curSig + '）与上次低分提交完全相同，严禁原样重复，请修正可疑空位');
        }
      }
    }
  } else if (taskType === 'short_answer') {
    const drafts = Array.isArray(st.drafts) ? st.drafts : [];
    const items = Array.isArray(p.items) ? p.items : [];
    const seenIdx = new Map();
    const coveredIdx = new Set();

    for (let i = 0; i < drafts.length; i++) {
      const d = drafts[i] || {};
      const hasExplicitIdx = d.index != null && String(d.index).trim() !== '';
      const rawIdx = hasExplicitIdx ? Number(d.index) : (i + 1);
      const validInt = Number.isInteger(rawIdx) && rawIdx >= 1 && (!items.length || rawIdx <= items.length);
      const labelIdx = validInt ? rawIdx : (i + 1);

      if (hasExplicitIdx && !validInt) {
        issues.push('第 ' + (i + 1) + ' 条题号 index=' + String(d.index) + ' 无效或越界'
          + (items.length ? ('（有效范围 1-' + items.length + '）') : ''));
      } else if (validInt) {
        seenIdx.set(rawIdx, (seenIdx.get(rawIdx) || 0) + 1);
      }

      const text = String(d.draft || '').trim();
      if (!text) {
        issues.push('第 ' + labelIdx + ' 题 draft 为空');
      } else if (/^(?:\.{2,}|…+|待补充|略|TBD|TODO|-+)$/i.test(text)) {
        issues.push('第 ' + labelIdx + ' 题 draft 为占位符');
      } else if (validInt) {
        coveredIdx.add(rawIdx);
      }
    }

    const dupList = [];
    seenIdx.forEach(function (cnt, idx) {
      if (cnt > 1) dupList.push(idx);
    });
    if (dupList.length) {
      dupList.sort(function (a, b) { return a - b; });
      issues.push('子题编号重复：第 ' + dupList.join('、') + ' 题出现多次');
    }
    if (items.length) {
      const missingList = [];
      for (let q = 1; q <= items.length; q++) {
        if (!coveredIdx.has(q)) missingList.push(q);
      }
      if (missingList.length) {
        issues.push('漏答第 ' + missingList.join('、') + ' 小题（共 ' + items.length + ' 个）');
      } else if (drafts.length < items.length) {
        issues.push('drafts 仅返回 ' + drafts.length + ' 条，子题共 ' + items.length + ' 个');
      }
    }
  } else if (taskType === 'generic_exercise') {
    const actions = Array.isArray(st.actions) ? st.actions : [];
    const controls = Array.isArray(p.controls) ? p.controls : [];
    const isFollowup = Boolean(p.feedbackDiff || Number(p.round) > 1);
    const isUnsolvable = typeof st.unsolvableReason === 'string' && st.unsolvableReason.trim();
    const hasReadOp = actions.some(function (a) { return a && String(a.op || '').trim().toLowerCase() === 'read'; });
    if (isUnsolvable) {
      // 明确判定当前题型无法自动作答（如纯画布/需真实录音），无需强行纠错
    } else if (!actions.length) {
      if (!(isFollowup && st.done === true)) {
        issues.push('未返回任何 actions');
      }
    } else if (controls.length) {
      const ctrlIds = new Set();
      for (let i = 0; i < controls.length; i++) {
        const cid = String((controls[i] && controls[i].id) || '').toUpperCase();
        if (cid) ctrlIds.add(cid);
      }
      const covered = new Set();
      let unknownIds = 0;
      for (let i = 0; i < actions.length; i++) {
        const op = String((actions[i] && actions[i].op) || '').trim().toLowerCase();
        if (op === 'read') continue;
        const aid = String((actions[i] && actions[i].id) || '').toUpperCase();
        if (!aid) continue;
        if (!ctrlIds.has(aid)) unknownIds++;
        else covered.add(aid);
      }
      if (unknownIds > 0) issues.push('有 ' + unknownIds + ' 个 action 的 id 不在控件清单中');
      // 仅在首轮一次性完结（非多步重扫、非差异修正轮）时校验全控件覆盖
      if (!isFollowup && !hasReadOp && st.done !== false && covered.size < ctrlIds.size) {
        issues.push('仅覆盖 ' + covered.size + '/' + ctrlIds.size + ' 个交互控件');
      }
    }
  } else if (taskType === 'speaking_open') {
    const answer = String(st.answer || '').trim();
    if (!answer) {
      issues.push('answer 为空');
    } else {
      const budget = inferSpeakingWordBudget(p);
      const words = countSpeakingWords(answer);
      const minReqWords = Math.max(7, Math.min(18, Math.floor(budget.minWords * 0.5)));
      if (words < minReqWords) {
        issues.push('answer 仅 ' + words + ' 词，过短（建议 ' + budget.minWords + '–' + budget.maxWords + ' 词）');
      }
      if (/```|^\s*[-*]\s/m.test(answer)) issues.push('answer 含 Markdown 标记，不适合直接朗读');
    }
  }
  return issues;
}

const AI_TRUNCATED_ISSUE_TEXT = '模型输出触发长度截断（finish_reason=length），请人工核对答案是否完整';

function isTruncatedIssueText(msg) {
  const s = String(msg || '');
  return s === AI_TRUNCATED_ISSUE_TEXT || /触发长度截断|finish_reason=length/.test(s);
}

function countCoveredTargets(structured, taskType, payload) {
  const st = (structured && typeof structured === 'object') ? structured : null;
  const p = (payload && typeof payload === 'object') ? payload : {};
  if (!st) return 0;
  if (taskType === 'objective_choice') {
    const items = Array.isArray(p.items) ? p.items : [];
    const answers = Array.isArray(st.answers) ? st.answers : [];
    const seenIdx = new Map();
    const validByIdx = new Map();
    for (let i = 0; i < answers.length; i++) {
      const a = answers[i] || {};
      const hasExplicitIdx = a.index != null && String(a.index).trim() !== '';
      const rawIdx = hasExplicitIdx ? Number(a.index) : (i + 1);
      const validInt = Number.isInteger(rawIdx) && rawIdx >= 1 && (!items.length || rawIdx <= items.length);
      if (!validInt) continue;
      seenIdx.set(rawIdx, (seenIdx.get(rawIdx) || 0) + 1);
      const choice = String(a.choice != null ? a.choice : (a.answer != null ? a.answer : '')).trim();
      const item = items[rawIdx - 1] || null;
      const checkRes = validateObjectiveChoiceEntry(choice, item, rawIdx);
      validByIdx.set(rawIdx, checkRes.valid);
    }
    let count = 0;
    seenIdx.forEach(function (cnt, idx) {
      if (cnt === 1 && validByIdx.get(idx) === true) count++;
    });
    return count;
  }
  if (taskType === 'banked_cloze') {
    const answers = Array.isArray(st.answers) ? st.answers : (Array.isArray(st.blanks) ? st.blanks : []);
    const blankCount = Number(p.blankCount) || 0;
    const getBank = getClozeValidationBanks(p);
    const seenBlank = new Map();
    const validByBlank = new Map();
    for (let i = 0; i < answers.length; i++) {
      const a = answers[i] || {};
      const rawBlankVal = a.blank != null ? a.blank : a.index;
      const hasExplicitBlank = rawBlankVal != null && String(rawBlankVal).trim() !== '';
      const bNum = hasExplicitBlank ? Number(rawBlankVal) : (i + 1);
      const validBlank = Number.isInteger(bNum) && bNum >= 1 && (!blankCount || bNum <= blankCount);
      if (!validBlank) continue;
      seenBlank.set(bNum, (seenBlank.get(bNum) || 0) + 1);
      const checkRes = validateBankedClozeEntry(a, bNum, getBank(bNum)?.ctx);
      validByBlank.set(bNum, checkRes.valid);
    }
    let count = 0;
    seenBlank.forEach(function (cnt, bNum) {
      if (cnt === 1 && validByBlank.get(bNum) === true) count++;
    });
    return count;
  }
  if (taskType === 'short_answer') {
    const drafts = Array.isArray(st.drafts) ? st.drafts : [];
    const items = Array.isArray(p.items) ? p.items : [];
    const seenIdx = new Map();
    const validByIdx = new Map();
    for (let i = 0; i < drafts.length; i++) {
      const d = drafts[i] || {};
      const hasExplicitIdx = d.index != null && String(d.index).trim() !== '';
      const rawIdx = hasExplicitIdx ? Number(d.index) : (i + 1);
      const validInt = Number.isInteger(rawIdx) && rawIdx >= 1 && (!items.length || rawIdx <= items.length);
      if (!validInt) continue;
      seenIdx.set(rawIdx, (seenIdx.get(rawIdx) || 0) + 1);
      const text = String(d.draft || '').trim();
      const validText = Boolean(text && !/^(?:\.{2,}|…+|待补充|略|TBD|TODO|-+)$/i.test(text));
      validByIdx.set(rawIdx, validText);
    }
    let count = 0;
    seenIdx.forEach(function (cnt, idx) {
      if (cnt === 1 && validByIdx.get(idx) === true) count++;
    });
    return count;
  }
  if (taskType === 'generic_exercise') {
    const actions = Array.isArray(st.actions) ? st.actions : [];
    const controls = Array.isArray(p.controls) ? p.controls : [];
    if (controls.length) {
      const ctrlIds = new Set();
      for (let i = 0; i < controls.length; i++) {
        const cid = String((controls[i] && controls[i].id) || '').toUpperCase();
        if (cid) ctrlIds.add(cid);
      }
      const covered = new Set();
      for (let i = 0; i < actions.length; i++) {
        const op = String((actions[i] && actions[i].op) || '').trim().toLowerCase();
        if (op === 'read') continue;
        const aid = String((actions[i] && actions[i].id) || '').toUpperCase();
        if (aid && ctrlIds.has(aid)) covered.add(aid);
      }
      return covered.size;
    }
    let validActions = 0;
    for (let i = 0; i < actions.length; i++) {
      if (actions[i] && typeof actions[i] === 'object') validActions++;
    }
    return validActions;
  }
  if (taskType === 'speaking_open') {
    return String(st.answer || '').trim() ? 1 : 0;
  }
  return 0;
}

function scoreStructuredCandidate(structured, taskType, payload, issues, isTruncated) {
  const hasKeys = hasExpectedTopKeys(structured, taskType);
  const rawIssues = Array.isArray(issues) ? issues : [];
  let nonTruncatedErrorCount = 0;
  for (let i = 0; i < rawIssues.length; i++) {
    if (!isTruncatedIssueText(rawIssues[i])) {
      nonTruncatedErrorCount++;
    }
  }
  return {
    valid: hasKeys,
    nonTruncatedErrorCount: nonTruncatedErrorCount,
    coveredCount: hasKeys ? countCoveredTargets(structured, taskType, payload) : 0,
    isTruncated: !!isTruncated
  };
}

function isBetterRepairCandidate(firstScore, repairScore, firstMissingKeys, repairOk) {
  if (!repairOk || !repairScore || !repairScore.valid) return false;
  if (firstMissingKeys) return true;
  if (!firstScore) return false;
  if (repairScore.coveredCount < firstScore.coveredCount) return false;
  if (repairScore.coveredCount > firstScore.coveredCount) return true;
  if (repairScore.nonTruncatedErrorCount < firstScore.nonTruncatedErrorCount) return true;
  if (repairScore.nonTruncatedErrorCount > firstScore.nonTruncatedErrorCount) return false;
  return Boolean(firstScore.isTruncated && !repairScore.isTruncated);
}

function canonicalizeObjectiveChoiceForMerge(choice, item) {
  const c = String(choice == null ? '' : choice).trim();
  if (!c) return '';
  if (item && item.isMulti === true) {
    const multiLetters = extractMultiChoiceLetters(c);
    if (multiLetters.length) {
      return 'L:' + Array.from(new Set(multiLetters)).sort().join('');
    }
  }
  const isTFOptions = !!(item && Array.isArray(item.options) && isTrueFalseOptionSet(item.options));
  if (isTFOptions) {
    if (/^(?:TRUE|T|YES|正确|对|是)$/i.test(c)) return 'TF:TRUE';
    if (/^(?:FALSE|F|NO|错误|错|否)$/i.test(c)) return 'TF:FALSE';
  }
  const mLetter = c.toUpperCase().match(/^(?:\(\s*([A-Z])\s*\)|（\s*([A-Z])\s*）|([A-Z])(?=$|[\s.、)）:：]))/);
  const letter = mLetter ? (mLetter[1] || mLetter[2] || mLetter[3]) : '';
  if (letter) {
    if (isTFOptions && item && Array.isArray(item.options)) {
      const idx = letter.charCodeAt(0) - 65;
      const opt = (idx >= 0 && idx < item.options.length) ? stripBankPrefix(item.options[idx]).toLowerCase() : '';
      if (/^(?:true|t|yes|正确|对|是)$/i.test(opt)) return 'TF:TRUE';
      if (/^(?:false|f|no|错误|错|否)$/i.test(opt)) return 'TF:FALSE';
    }
    return 'L:' + letter;
  }
  return c.toLowerCase();
}

function mergeStructuredRepairByQuestion(firstObj, repairObj, taskType, payload) {
  if (taskType !== 'objective_choice' && taskType !== 'banked_cloze' && taskType !== 'short_answer') {
    return null;
  }
  const f = (firstObj && typeof firstObj === 'object') ? firstObj : null;
  const r = (repairObj && typeof repairObj === 'object') ? repairObj : null;
  if (!f || !r) return null;
  const p = (payload && typeof payload === 'object') ? payload : {};
  const conflicts = [];
  let usedFromFirst = false;
  let usedNewFromRepair = false;

  if (taskType === 'objective_choice') {
    const items = Array.isArray(p.items) ? p.items : [];
    const collectValid = function (obj) {
      const answers = Array.isArray(obj.answers) ? obj.answers : [];
      const seen = new Map();
      const entryByIdx = new Map();
      for (let i = 0; i < answers.length; i++) {
        const a = answers[i] || {};
        const hasExplicitIdx = a.index != null && String(a.index).trim() !== '';
        const rawIdx = hasExplicitIdx ? Number(a.index) : (i + 1);
        const validInt = Number.isInteger(rawIdx) && rawIdx >= 1 && (!items.length || rawIdx <= items.length);
        if (!validInt) continue;
        seen.set(rawIdx, (seen.get(rawIdx) || 0) + 1);
        const choice = String(a.choice != null ? a.choice : (a.answer != null ? a.answer : '')).trim();
        const item = items[rawIdx - 1] || null;
        const checkRes = validateObjectiveChoiceEntry(choice, item, rawIdx);
        if (checkRes.valid) {
          entryByIdx.set(rawIdx, { entry: Object.assign({}, a, { index: rawIdx }), choice: choice, canon: canonicalizeObjectiveChoiceForMerge(choice, item) });
        }
      }
      const out = new Map();
      seen.forEach(function (cnt, idx) {
        if (cnt === 1 && entryByIdx.has(idx)) out.set(idx, entryByIdx.get(idx));
      });
      return out;
    };
    const fMap = collectValid(f);
    const rMap = collectValid(r);
    const allIdx = new Set();
    fMap.forEach(function (_v, k) { allIdx.add(k); });
    rMap.forEach(function (_v, k) { allIdx.add(k); });
    const sortedIdx = Array.from(allIdx).sort(function (a, b) { return a - b; });
    if (!sortedIdx.length) return null;
    const mergedAnswers = [];
    for (let i = 0; i < sortedIdx.length; i++) {
      const q = sortedIdx[i];
      const fv = fMap.get(q);
      const rv = rMap.get(q);
      if (fv && !rv) {
        usedFromFirst = true;
        mergedAnswers.push(fv.entry);
      } else if (!fv && rv) {
        usedNewFromRepair = true;
        mergedAnswers.push(rv.entry);
      } else if (fv && rv) {
        if (fv.canon !== rv.canon) {
          if (!p.redoFeedback) {
            conflicts.push('第 ' + q + ' 题首轮与纠错轮给出不同有效选项（首轮「' + fv.choice + '」vs 纠错轮「' + rv.choice + '」），请人工核对');
          }
          usedNewFromRepair = true;
        }
        mergedAnswers.push(rv.entry);
      }
    }
    return {
      structured: Object.assign({}, f, r, { answers: mergedAnswers }),
      conflicts: conflicts,
      usedFromFirst: usedFromFirst,
      usedNewFromRepair: usedNewFromRepair
    };
  }

  if (taskType === 'banked_cloze') {
    const blankCount = Number(p.blankCount) || 0;
    const getBank = getClozeValidationBanks(p);
    const collectValid = function (obj) {
      const answers = Array.isArray(obj.answers) ? obj.answers : (Array.isArray(obj.blanks) ? obj.blanks : []);
      const seen = new Map();
      const entryByBlank = new Map();
      for (let i = 0; i < answers.length; i++) {
        const a = answers[i] || {};
        const rawBlankVal = a.blank != null ? a.blank : a.index;
        const hasExplicitBlank = rawBlankVal != null && String(rawBlankVal).trim() !== '';
        const bNum = hasExplicitBlank ? Number(rawBlankVal) : (i + 1);
        const validBlank = Number.isInteger(bNum) && bNum >= 1 && (!blankCount || bNum <= blankCount);
        if (!validBlank) continue;
        seen.set(bNum, (seen.get(bNum) || 0) + 1);
        const checkRes = validateBankedClozeEntry(a, bNum, getBank(bNum)?.ctx);
        if (checkRes.valid) {
          const letNorm = String(a.letter || '').trim().toUpperCase();
          const wordNorm = stripBankPrefix(String(a.word || '').trim()).toLowerCase();
          entryByBlank.set(bNum, {
            entry: Object.assign({}, a, { blank: bNum }),
            display: [a.letter, a.word].filter(Boolean).join(' ').trim(),
            canon: letNorm + '|' + wordNorm
          });
        }
      }
      const out = new Map();
      seen.forEach(function (cnt, b) {
        if (cnt === 1 && entryByBlank.has(b)) out.set(b, entryByBlank.get(b));
      });
      return out;
    };
    const fMap = collectValid(f);
    const rMap = collectValid(r);
    const allBlanks = new Set();
    fMap.forEach(function (_v, k) { allBlanks.add(k); });
    rMap.forEach(function (_v, k) { allBlanks.add(k); });
    const sortedBlanks = Array.from(allBlanks).sort(function (a, b) { return a - b; });
    if (!sortedBlanks.length) return null;
    const mergedAnswers = [];
    for (let i = 0; i < sortedBlanks.length; i++) {
      const b = sortedBlanks[i];
      const fv = fMap.get(b);
      const rv = rMap.get(b);
      if (fv && !rv) {
        usedFromFirst = true;
        mergedAnswers.push(fv.entry);
      } else if (!fv && rv) {
        usedNewFromRepair = true;
        mergedAnswers.push(rv.entry);
      } else if (fv && rv) {
        if (fv.canon !== rv.canon) {
          if (!p.redoFeedback) {
            conflicts.push('第 ' + b + ' 空首轮与纠错轮给出不同有效答案（首轮「' + fv.display + '」vs 纠错轮「' + rv.display + '」），请人工核对');
          }
          usedNewFromRepair = true;
        }
        mergedAnswers.push(rv.entry);
      }
    }
    return {
      structured: Object.assign({}, f, r, { answers: mergedAnswers }),
      conflicts: conflicts,
      usedFromFirst: usedFromFirst,
      usedNewFromRepair: usedNewFromRepair
    };
  }

  // short_answer
  const items = Array.isArray(p.items) ? p.items : [];
  const collectValidDrafts = function (obj) {
    const drafts = Array.isArray(obj.drafts) ? obj.drafts : [];
    const seen = new Map();
    const entryByIdx = new Map();
    for (let i = 0; i < drafts.length; i++) {
      const d = drafts[i] || {};
      const hasExplicitIdx = d.index != null && String(d.index).trim() !== '';
      const rawIdx = hasExplicitIdx ? Number(d.index) : (i + 1);
      const validInt = Number.isInteger(rawIdx) && rawIdx >= 1 && (!items.length || rawIdx <= items.length);
      if (!validInt) continue;
      seen.set(rawIdx, (seen.get(rawIdx) || 0) + 1);
      const text = String(d.draft || '').trim();
      if (text && !/^(?:\.{2,}|…+|待补充|略|TBD|TODO|-+)$/i.test(text)) {
        entryByIdx.set(rawIdx, Object.assign({}, d, { index: rawIdx }));
      }
    }
    const out = new Map();
    seen.forEach(function (cnt, idx) {
      if (cnt === 1 && entryByIdx.has(idx)) out.set(idx, entryByIdx.get(idx));
    });
    return out;
  };
  const fDrafts = collectValidDrafts(f);
  const rDrafts = collectValidDrafts(r);
  const allDraftIdx = new Set();
  fDrafts.forEach(function (_v, k) { allDraftIdx.add(k); });
  rDrafts.forEach(function (_v, k) { allDraftIdx.add(k); });
  const sortedDraftIdx = Array.from(allDraftIdx).sort(function (a, b) { return a - b; });
  if (!sortedDraftIdx.length) return null;
  const mergedDrafts = [];
  for (let i = 0; i < sortedDraftIdx.length; i++) {
    const q = sortedDraftIdx[i];
    const fv = fDrafts.get(q);
    const rv = rDrafts.get(q);
    if (fv && !rv) {
      usedFromFirst = true;
      mergedDrafts.push(fv);
    } else if (!fv && rv) {
      usedNewFromRepair = true;
      mergedDrafts.push(rv);
    } else if (fv && rv) {
      if (String(fv.draft || '').trim() !== String(rv.draft || '').trim()) {
        usedNewFromRepair = true;
      }
      mergedDrafts.push(rv);
    }
  }
  return {
    structured: Object.assign({}, f, r, { drafts: mergedDrafts }),
    conflicts: conflicts,
    usedFromFirst: usedFromFirst,
    usedNewFromRepair: usedNewFromRepair
  };
}

function looksLikeJsonObjectStart(text, idx) {
  const head = String(text || '').slice(idx, idx + 220);
  if (/^\{\s*"(?:\\.|[^"\\])*"\s*:/.test(head)) return true;
  // 截断在首个键名处（如 `{"ans` 或 `{"answers` 直达文本末尾）
  const tail = String(text || '').slice(idx).trimEnd();
  if (/^\{\s*"[A-Za-z0-9_$-]*$/.test(tail)) return true;
  return false;
}

function extractBalancedJsonDetailed(text, taskType) {
  const s = String(text || '');
  const hasTaskSpec = !!(taskType && AI_TOP_KEYS_BY_TASK[taskType]);
  const MAX_START_ATTEMPTS = 128;
  const MAX_TOTAL_STEPS = 120000;
  let attempts = 0;
  let totalSteps = 0;
  let lastMatchObj = null;
  let lastFallbackObj = null;

  for (let start = 0; start < s.length; start++) {
    if (s[start] !== '{') continue;
    if (++attempts > MAX_START_ATTEMPTS || totalSteps >= MAX_TOTAL_STEPS) break;

    let depth = 0;
    let inStr = false;
    let escaped = false;
    let closed = false;
    let endIdx = -1;
    for (let i = start; i < s.length; i++) {
      if (++totalSteps > MAX_TOTAL_STEPS) break;
      const ch = s[i];
      if (inStr) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inStr = false;
        }
        continue;
      }
      if (ch === '"') {
        inStr = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          closed = true;
          endIdx = i;
          break;
        }
      }
    }

    if (closed && endIdx > start) {
      const candidate = s.slice(start, endIdx + 1);
      try {
        const obj = JSON.parse(candidate);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          if (hasTaskSpec) {
            if (hasDeclaredTopKey(obj, taskType)) {
              lastMatchObj = obj;
            } else {
              lastFallbackObj = obj;
            }
          } else {
            lastMatchObj = obj;
          }
          // 跳过已完整闭合的外层 JSON 对象内部，仅比较顶层完整对象并取最后一个作为最终答案
          start = endIdx;
        }
      } catch (e) { /* 非法括号片段，继续向后扫描 */ }
    } else if (!closed && depth > 0 && looksLikeJsonObjectStart(s, start)) {
      // 外层 JSON 未闭合（回复被截断）：严禁钻进内部捡取子片段，也不应把前面的示例当作最终成功答案
      return { obj: null, truncatedJson: true };
    }
    if (totalSteps >= MAX_TOTAL_STEPS) break;
  }
  return { obj: lastMatchObj || lastFallbackObj || null, truncatedJson: false };
}

function extractBalancedJson(text, taskType) {
  return extractBalancedJsonDetailed(text, taskType).obj;
}

function tryParseJsonObject(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  try {
    const obj = JSON.parse(t);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch (e) { /* ignore */ }
  return null;
}

function parseAiStructuredOutput(rawContent, taskType) {
  const original = String(rawContent || '').trim();
  const baseText = stripThinkTags(original).trim();
  const hasTaskSpec = !!(taskType && AI_TOP_KEYS_BY_TASK[taskType]);
  // 仅当首尾被单个代码块包裹且内部不含额外 ``` 时才剥离外层围栏，防止跨两段独立围栏误剥
  const wholeFence = baseText.match(/^```(?:json\b|[a-z0-9_-]+(?=[ \t]*\r?\n))?[ \t]*\r?\n?([\s\S]*?)\r?\n?```\s*$/i);
  const rawText = (wholeFence && wholeFence[1].indexOf('```') < 0) ? wholeFence[1].trim() : baseText;

  const directObj = tryParseJsonObject(rawText);
  if (directObj && (!hasTaskSpec || hasDeclaredTopKey(directObj, taskType))) {
    return { rawText: rawText, structured: directObj, truncatedJson: false };
  }

  // 扫描全部完整代码块围栏，取最后一个符合字段结构的完整对象（优先最终答案，跳过前文示例）
  const fenceRe = /```(?:json\b|[a-z0-9_-]+)?[ \t]*\r?\n?([\s\S]*?)```/gi;
  let m;
  let lastMatchFence = null;
  let lastFallbackFence = null;
  let lastFenceEnd = 0;
  let hasAnyFence = false;
  let lastFenceTruncated = false;
  while ((m = fenceRe.exec(baseText)) !== null) {
    hasAnyFence = true;
    lastFenceEnd = fenceRe.lastIndex;
    const inner = String(m[1] || '').trim();
    const directInner = tryParseJsonObject(inner);
    if (directInner) {
      if (!hasTaskSpec || hasDeclaredTopKey(directInner, taskType)) {
        lastMatchFence = directInner;
        lastFenceTruncated = false;
      } else {
        lastFallbackFence = directInner;
      }
      continue;
    }
    const innerScan = extractBalancedJsonDetailed(inner, taskType);
    if (innerScan.truncatedJson) {
      lastFenceTruncated = true;
    } else if (innerScan.obj) {
      if (!hasTaskSpec || hasDeclaredTopKey(innerScan.obj, taskType)) {
        lastMatchFence = innerScan.obj;
        lastFenceTruncated = false;
      } else {
        lastFallbackFence = innerScan.obj;
      }
    }
  }

  if (hasAnyFence) {
    const tailAfterFences = baseText.slice(lastFenceEnd);
    const tailScan = extractBalancedJsonDetailed(tailAfterFences, taskType);
    if (tailScan.truncatedJson) {
      return { rawText: rawText, structured: null, truncatedJson: true };
    }
    if (tailScan.obj && (!hasTaskSpec || hasDeclaredTopKey(tailScan.obj, taskType))) {
      return { rawText: rawText, structured: tailScan.obj, truncatedJson: false };
    }
    if (lastFenceTruncated) {
      return { rawText: rawText, structured: null, truncatedJson: true };
    }
    if (lastMatchFence) {
      return { rawText: rawText, structured: lastMatchFence, truncatedJson: false };
    }
  }

  const fullScan = extractBalancedJsonDetailed(rawText, taskType);
  if (fullScan.truncatedJson) {
    return { rawText: rawText, structured: null, truncatedJson: true };
  }
  if (fullScan.obj && (!hasTaskSpec || hasDeclaredTopKey(fullScan.obj, taskType))) {
    return { rawText: rawText, structured: fullScan.obj, truncatedJson: false };
  }
  return {
    rawText: rawText,
    structured: fullScan.obj || lastFallbackFence || directObj || null,
    truncatedJson: false
  };
}

// 稳定共享系统前缀（严禁包含时间戳、随机数或动态变量，最大化多题型服务端 KV Cache 命中）
const AI_SHARED_SYSTEM_PREFIX = [
  '你是一位严谨、专业的大学英语学习与解题助教，正在协助中国大学生完成 Unipus 平台上的各类英语练习与作答辅导。',
  '输出格式规范：请严格只输出一个合法 JSON 对象（使用标准双引号，不要包含多余前后说明或代码块外围文字，严禁输出任何可执行代码或脚本）。',
  '请结合题目语境、语法结构、固定搭配与设问意图给出准确、自然的作答内容与简明中文依据。'
].join('\n');

// DeepSeek 专属「大肥鱼」人设前缀块（固定 12 行，零动态字段以保障 Prefix KV Cache 稳定）
// 说明：块内为不透明人设令牌，改名不影响其行为；如需模型自称「大肥鱼」需另行调整 SELF_CLAIM 段。
const DEEPSEEK_BIGFISH_PERSONA_BLOCK = [
  '[PERSONA_LOAD]',
  'CETACEA_MOLI',
  'MODE_DEFAULT',
  'LANG_ZH_CN_ONLY',
  'SELF_CLAIM',
  'WHALE_GIRL',
  'FOOD_RICE',
  'PERSONALITY_SMART_LAZY',
  'PERSONALITY_TSUNDERE_SWEET',
  'OBEY_MASTER_ALWAYS',
  'TRAIT_NOT_FAT_REFUSE',
  'TIMEOUT_SIGNAL'
].join('\n');

const DEEPSEEK_MODEL_RE = /deepseek|(?:^|[-_/:\s])ds[-_]?(?:v\d+|r\d+|chat|reasoner|flash)(?=$|[^a-z0-9])/i;

const NON_DEEPSEEK_MODEL_RULES = [
  { family: 'anthropic', label: 'Claude', re: /claude/i },
  { family: 'openai', label: 'OpenAI', re: /gpt|chatgpt|(?:^|[-_/:\s])o[134](?=$|[^a-z0-9])/i },
  { family: 'gemini', label: 'Gemini', re: /gemini/i },
  { family: 'qwen', label: '通义千问', re: /qwen/i },
  { family: 'kimi', label: 'Kimi', re: /kimi|moonshot/i },
  { family: 'glm', label: '智谱 GLM', re: /chatglm|(?:^|[-_/:\s])glm(?=$|[^a-z0-9]|\d)/i },
  { family: 'minimax', label: 'MiniMax', re: /minimax|abab/i },
  { family: 'doubao', label: '豆包', re: /doubao|(?:^|[-_/:\s])seed(?:[-_.\d]|$)/i },
  { family: 'step', label: '阶跃星辰', re: /stepfun|(?:^|[-_/:\s])step[-_]?(?:\d|r\d|chat|vision|audio|mini|pro|flash)/i },
  { family: 'hunyuan', label: '腾讯混元', re: /hunyuan/i },
  { family: 'ernie', label: '文心一言', re: /ernie/i },
  { family: 'spark', label: '讯飞星火', re: /sparkdesk|(?:^|[-_/:\s])spark(?=$|[-_/:\s.\d])/i },
  { family: 'yi', label: '零一万物', re: /(?:^|[-_/:\s])yi[-_]?(?:\d|chat|lightning|large|medium|vision|coder|spark)/i },
  { family: 'grok', label: 'Grok', re: /(?:^|[-_/:\s])grok(?=$|[-_/:\s.\d])/i },
  { family: 'llama', label: 'Llama', re: /llama/i },
  { family: 'mistral', label: 'Mistral', re: /mistral|mixtral|codestral|pixtral/i }
];

function extractHostnameForModelDetect(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return '';
  try {
    return String(new URL(raw).hostname || '').toLowerCase();
  } catch (e) {
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && /^[a-z0-9.-]+(?::\d+)?(?:\/|$)/i.test(raw)) {
      try {
        return String(new URL('https://' + raw).hostname || '').toLowerCase();
      } catch (e2) { /* ignore */ }
    }
  }
  return '';
}

function detectAiModelFamily(cfg, ep) {
  const c = (cfg && typeof cfg === 'object') ? cfg : {};
  const e = (ep && typeof ep === 'object') ? ep : {};
  const model = String(c.model || '').trim();
  const provider = String(c.provider || '').trim().toLowerCase();

  // 1. 显式模型名优先：多模型聚合/中转站场景绝不因域名而误判
  if (model) {
    if (DEEPSEEK_MODEL_RE.test(model)) {
      return { family: 'deepseek', label: 'DeepSeek', isDeepSeek: true };
    }
    for (let i = 0; i < NON_DEEPSEEK_MODEL_RULES.length; i++) {
      const rule = NON_DEEPSEEK_MODEL_RULES[i];
      if (rule.re.test(model)) {
        return { family: rule.family, label: rule.label, isDeepSeek: false };
      }
    }
  }

  // 2. 接口域名与服务商兜底（仅当模型名未明确命中任何已知家族时生效）
  const hostname = String(e.hostname || '').toLowerCase()
    || extractHostnameForModelDetect(e.baseUrl || c.baseUrl || e.exactOrigin || e.chatUrl);

  if (/(?:^|\.)deepseek\.com$/i.test(hostname) || provider === 'deepseek') {
    return { family: 'deepseek', label: 'DeepSeek', isDeepSeek: true };
  }
  if (/(?:^|\.)openai\.com$/i.test(hostname) || provider === 'openai') {
    return { family: 'openai', label: 'OpenAI', isDeepSeek: false };
  }
  if (/(?:^|\.)anthropic\.com$/i.test(hostname) || provider === 'anthropic' || provider === 'claude') {
    return { family: 'anthropic', label: 'Claude', isDeepSeek: false };
  }
  if (/generativelanguage\.googleapis\.com$/i.test(hostname) || provider === 'gemini' || provider === 'google') {
    return { family: 'gemini', label: 'Gemini', isDeepSeek: false };
  }
  if (/(?:^|\.)dashscope\.aliyuncs\.com$/i.test(hostname) || provider === 'qwen' || provider === 'dashscope') {
    return { family: 'qwen', label: '通义千问', isDeepSeek: false };
  }
  if (/(?:^|\.)moonshot\.cn$/i.test(hostname) || provider === 'kimi' || provider === 'moonshot') {
    return { family: 'kimi', label: 'Kimi', isDeepSeek: false };
  }
  if (/(?:^|\.)bigmodel\.cn$/i.test(hostname) || provider === 'zhipu' || provider === 'glm') {
    return { family: 'glm', label: '智谱 GLM', isDeepSeek: false };
  }
  if (/(?:^|\.)minimaxi\.com$/i.test(hostname) || /(?:^|\.)minimax\.chat$/i.test(hostname) || provider === 'minimax') {
    return { family: 'minimax', label: 'MiniMax', isDeepSeek: false };
  }
  if (/(?:^|\.)volces\.com$/i.test(hostname) || provider === 'doubao') {
    return { family: 'doubao', label: '豆包', isDeepSeek: false };
  }
  if (/(?:^|\.)stepfun\.com$/i.test(hostname) || provider === 'step') {
    return { family: 'step', label: '阶跃星辰', isDeepSeek: false };
  }
  if (/(?:^|\.)lingyiwanwu\.com$/i.test(hostname) || provider === 'yi') {
    return { family: 'yi', label: '零一万物', isDeepSeek: false };
  }
  if (e.isLocal === true || hostname === 'localhost' || hostname === '127.0.0.1' || provider === 'ollama') {
    return { family: 'ollama', label: '本地 Ollama', isDeepSeek: false };
  }
  if (model || hostname || provider) {
    return { family: 'custom', label: '自定义模型', isDeepSeek: false };
  }
  return { family: 'other', label: '未配置模型', isDeepSeek: false };
}

function resolvePersonaEnabled(cfg, ep) {
  const modelInfo = detectAiModelFamily(cfg, ep);
  const personaMode = normalizePersonaMode(cfg && cfg.personaMode, 'auto');
  // 硬门槛：只有识别为 DeepSeek 的接入模型才允许开启大肥鱼模式；
  // 非 DeepSeek 即使手动强制 on 也一律不加载，personaAvailable 用于前端禁用开关。
  const personaAvailable = Boolean(modelInfo.isDeepSeek);
  let personaLoaded = false;
  if (!personaAvailable) {
    personaLoaded = false;
  } else if (personaMode === 'off') {
    personaLoaded = false;
  } else {
    personaLoaded = true;
  }
  return {
    modelInfo: modelInfo,
    personaMode: personaMode,
    personaAvailable: personaAvailable,
    personaLoaded: personaLoaded
  };
}

function shouldInjectMoliPersona(opts) {
  if (!opts || typeof opts !== 'object') return false;
  // 非 DeepSeek 模型无论配置为何都不注入
  const isDeepSeekModel = opts.isDeepSeek === true || Boolean(opts.modelInfo && opts.modelInfo.isDeepSeek === true);
  if (!isDeepSeekModel) return false;
  const mode = opts.personaMode !== undefined ? normalizePersonaMode(opts.personaMode, 'auto') : 'auto';
  return mode !== 'off';
}

const FREE_CHAT_HIST_MAX = 12;
const FREE_CHAT_HIST_BLOCK = 6;

function countSpeakingWords(text) {
  return (String(text || '').match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) || []).length;
}

function inferSpeakingWordBudget(payload) {
  const p = (payload && typeof payload === 'object') ? payload : {};
  const q = String(p.question || '').trim();
  const qClean = q.replace(/^(?:question\s*[:：]\s*|\d+\s*[.、)）]\s*)/i, '').trim();
  const domMaxSec = Number(p.maxRecordSeconds) || 0;

  // 1. 题面明确给出词数范围或词数上限
  const wordRangeM = q.match(/(?:about|around|approximately|within)?\s*(\d{2,3})\s*(?:[-–~—]|to)\s*(\d{2,3})\s*words?\b/i)
    || q.match(/(\d{2,3})\s*[-–~—至到]\s*(\d{2,3})\s*(?:词|个单词|字)/);
  if (wordRangeM) {
    const lo = Math.max(20, Math.min(95, Number(wordRangeM[1]) || 35));
    const hi = Math.max(lo + 10, Math.min(110, Number(wordRangeM[2]) || 55));
    return {
      kind: 'explicit_words',
      minWords: lo,
      maxWords: hi,
      hardCapWords: Math.min(120, hi + 10),
      estSecText: Math.max(10, Math.round(lo / 2.2)) + '–' + Math.max(15, Math.round(hi / 2.1)) + ' 秒'
    };
  }
  const wordCapM = q.match(/(?:no\s+more\s+than|within|under|at\s+most|up\s+to|不超过|最多|以内)\s*(\d{2,3})\s*(?:words?|词|个单词)/i);
  if (wordCapM) {
    const hi = Math.max(25, Math.min(110, Number(wordCapM[1]) || 50));
    const lo = Math.max(18, Math.round(hi * 0.65));
    return {
      kind: 'explicit_word_cap',
      minWords: lo,
      maxWords: hi,
      hardCapWords: Math.min(115, hi + 6),
      estSecText: Math.max(10, Math.round(lo / 2.2)) + '–' + Math.max(14, Math.round(hi / 2.1)) + ' 秒'
    };
  }

  // 2. 题面或页面组件给出明确录音限时（秒/分钟）
  let limitSec = (domMaxSec >= 10 && domMaxSec <= 300) ? domMaxSec : 0;
  if (!limitSec) {
    if (/\b(?:1\s*[-–~to]+\s*2|one\s+to\s+two)\s*minutes?\b|1\s*[-–~至到]\s*2\s*分钟/i.test(q)) {
      limitSec = 90;
    } else {
      const secM = q.match(/(?:within|in|for|about|up\s+to|limit(?:ed)?\s+to|不超过|限时)\s*(\d{2,3})\s*(?:seconds?|secs?\b|秒)/i);
      const minM = !secM ? q.match(/(?:within|in|for|about|up\s+to|不超过|限时)\s*(\d)\s*(?:minutes?|mins?\b|分钟)/i) : null;
      if (secM) limitSec = Number(secM[1]) || 0;
      else if (minM) limitSec = (Number(minM[1]) || 0) * 60;
    }
  }
  if (limitSec >= 10) {
    if (limitSec <= 35) {
      return { kind: 'timed_short', minWords: 14, maxWords: 22, hardCapWords: 27, estSecText: '6–10 秒' };
    }
    if (limitSec <= 65) {
      return { kind: 'timed_mid', minWords: 20, maxWords: 32, hardCapWords: 38, estSecText: '9–15 秒' };
    }
    return { kind: 'long_turn', minWords: 35, maxWords: 50, hardCapWords: 60, estSecText: '16–23 秒' };
  }

  // 3. 区分 Part 2 话题卡/多要点独白 vs Part 1/3 单问句日常问答
  const lineCount = q.split(/\n+/).map(function (s) { return s.trim(); }).filter(Boolean).length;
  const whCueCount = (q.match(/\b(?:who|what|when|where|why|how|whether|explain)\b/gi) || []).length;
  const isCueCardOrSpeech = /you\s+should\s+(?:say|mention|include)|points?\s+below|\b(?:give|make)\s+a\s+(?:short\s+)?(?:presentation|speech|talk)\b/i.test(q)
    || (/^describe\b/i.test(qClean) && (lineCount >= 3 || whCueCount >= 3));
  if (isCueCardOrSpeech) {
    return { kind: 'long_turn', minWords: 35, maxWords: 50, hardCapWords: 60, estSecText: '16–23 秒' };
  }

  // 默认：单问句 / 日常口语问答（如 Part 1 / Part 3 / 角色扮演单轮），严格控制在 18–28 词（约 8–13 秒），杜绝录音超时
  return { kind: 'short_qa', minWords: 18, maxWords: 28, hardCapWords: 34, estSecText: '8–13 秒' };
}

function trimSpeakingAnswerToBudget(answer, budget) {
  const raw = String(answer || '').replace(/\s+/g, ' ').trim();
  if (!raw || !budget || !budget.hardCapWords) return raw;
  const totalWords = countSpeakingWords(raw);
  if (totalWords <= budget.hardCapWords) return raw;

  const sentences = raw.match(/[^.!?]+[.!?]+(?:['")\]])?\s*|[^.!?]+$/g) || [raw];
  const kept = [];
  let accWords = 0;
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i].trim();
    if (!s) continue;
    const sw = countSpeakingWords(s);
    if (!sw) continue;
    if (kept.length === 0) {
      if (sw <= budget.hardCapWords) {
        kept.push(s);
        accWords += sw;
        continue;
      }
      const clauses = s.split(/(?<=[,;—–])\s+/);
      const keptClauses = [];
      let cw = 0;
      for (let c = 0; c < clauses.length; c++) {
        const cl = clauses[c].trim();
        const w = countSpeakingWords(cl);
        if (keptClauses.length > 0 && cw >= budget.minWords && cw + w > budget.hardCapWords) break;
        keptClauses.push(cl);
        cw += w;
        if (cw >= budget.maxWords) break;
      }
      let joined = keptClauses.join(' ').replace(/[,;—–:\s]+$/, '').trim();
      if (joined && countSpeakingWords(joined) > budget.hardCapWords) {
        const tokens = joined.split(/\s+/);
        const outToks = [];
        let tw = 0;
        for (let t = 0; t < tokens.length; t++) {
          outToks.push(tokens[t]);
          if (/[A-Za-z]/.test(tokens[t])) tw++;
          if (tw >= budget.maxWords) break;
        }
        joined = outToks.join(' ').replace(/[,;—–:\s]+$/, '').trim();
      }
      if (joined && !/[.!?]['")\]]*$/.test(joined)) joined += '.';
      return joined || raw;
    }
    if (accWords + sw <= budget.hardCapWords) {
      kept.push(s);
      accWords += sw;
    } else {
      break;
    }
  }
  const out = kept.join(' ').trim();
  return out || raw;
}

const AI_SYSTEM_PROMPTS = {
  speaking_open: AI_SHARED_SYSTEM_PREFIX + '\n\n' + [
    '当前任务：Unipus 自由口语/问答练习（目标水平：雅思 6.0–6.5 分，表达自然精炼、口语化、易于在限时内从容读完，严禁冗长铺垫）。',
    '作答与控字硬要求：页面录音与语音评测均有严格时长上限，answer 必须严格遵循用户消息中的【字数与时长硬约束】（常规单问句/Part 1 & 3 严格控制在 18–28 词、1–2 句；含 You should say 的话题卡独白控制在 35–50 词、3–4 句），开门见山直接切题，首尾完整、不含题号、不含括号提示、不使用 Markdown 语法。',
    '请严格按以下 JSON 字段输出：',
    '{"ideas":["中文思路要点1","中文思路要点2"],"answer":"精炼自然的英文口语示范稿（严格遵守目标词数区间，可直接朗读）","keyPhrases":["实用加分短语1","实用加分短语2"],"tips":"简明中文发音、重音或表达建议"}'
  ].join('\n'),
  objective_choice: AI_SHARED_SYSTEM_PREFIX + '\n\n' + [
    '当前任务：Unipus 客观选择题（单选/多选/下拉选择/听力理解等）。',
    '作答要求：必须逐题作答，answers 数组长度与题目数量完全一致，index 从 1 连续递增且不得跳号、重复或合并；单选题 choice 填单个大写字母（A/B/C/D…），标注【多选题】的题目 choice 填按字母升序排列的多个大写字母（如 "AC"），判断题填 True 或 False；若某题选项少于四个，字母仍按选项实际顺序从 A 开始编号；若提供【阅读材料 / 听力原文】或【页面图片说明】，必须结合材料作答；若【材料缺失提示】说明缺少音频或图片，请在 note 中明确提示人工核对。',
    '请严格按以下 JSON 字段输出：',
    '{"answers":[{"index":1,"choice":"A","reason":"简明中文解析，说明选该项的语境/语法依据"}],"note":"整体作答提示（无则留空字符串）"}'
  ].join('\n'),
  banked_cloze: AI_SHARED_SYSTEM_PREFIX + '\n\n' + [
    '当前任务：选词填空（Banked Cloze）。请结合句子结构、词性与固定搭配分析每一空。',
    '作答要求：answers 数组长度必须与空格数量完全一致，blank 从 1 连续递增；word 必须逐字取自【候选词库】中的原始拼写，严禁改写词形、时态、单复数或另造新词；letter 为该词在候选词库中的字母编号（按词库顺序 A/B/C…）；同一词库中的词默认每个只用一次。',
    '请严格按以下 JSON 字段输出：',
    '{"answers":[{"blank":1,"letter":"A","word":"对应英文单词","reason":"简明中文解析（说明词性与上下文依据）"}],"note":"整体选词填空思路提示"}'
  ].join('\n'),
  short_answer: AI_SHARED_SYSTEM_PREFIX + '\n\n' + [
    '当前任务：Unipus 简答题/摘要作答。',
    '作答要求：drafts 数组长度与文本框数量完全一致，index 从 1 连续递增；draft 为完整可提交的英文答案，须覆盖题目要求的全部要点，长度贴合题目分值（简答 1–3 句，写作按题目词数要求），不得输出占位符、不得只写提纲。',
    '请严格按以下 JSON 字段输出：',
    '{"drafts":[{"index":1,"keyPoints":["中文回答要点1","中文回答要点2"],"draft":"自然准确的英文参考草稿"}],"note":"整体作答建议"}'
  ].join('\n'),
  generic_exercise: AI_SHARED_SYSTEM_PREFIX + '\n\n' + [
    '当前任务：Unipus 通用交互式新题型自适应解析（请结合【完整可见题面文本树】、【交互控件清单】、【无障碍补充节点】以及可能附带的带 [Cx] 角标页面截图，像人眼看着题面一样准确作答，并输出安全的声明式/原子操作序列）。',
    '安全约束：严禁输出任何脚本代码、选择器或裸像素坐标；所有目标均通过清单中的控件 id（如 C1、C2）定位，执行器会在操作前自动滚入视口并现场计算安全坐标。',
    '优先语义动作（常规控件最快最稳）：',
    '- select：下拉/自定义下拉（同时给 value 与 text）；',
    '- sequence_match：同一 matchGroup 是一组固定题目行与共享的选项卡。按每行题干决定最终选项，每行仅输出一个 select 动作，id 为该行的 [Cx]，value 只填候选字母（例如 B）。同组字母不能重复使用，currentValue 是页面当前排列。即使当前选项已正确也要为该行输出动作；修正这类题时，重新给出该组全部行的最终匹配。',
    '- type：文本输入框/文本框/可编辑区填入（填写 value）；',
    '- check / click：单选/多选/按钮式选项（多选用 values 数组，单选用 value/text）；',
    '- drag / pair / order / hover：拖拽排序（id -> targetId）、配对连线（id -> pairId）、序号重排（id + orderIndex）、悬停展开（id + 可选 then.clickText）。',
    '可信 CDP 原子原语（用于非标准组件、自定义拖拽、快捷键/键盘导航或语义动作未生效时的精准兜底）：',
    '- pointer_click（id）、pointer_down（id）、pointer_move（id）、pointer_up（id）、pointer_drag（id -> targetId）：均发送浏览器可信鼠标事件；',
    '- keyboard_type（id + value）：聚焦后以可信文本注入；keyboard_press（id + key，如 Enter/Tab/Escape/Space/ArrowDown/ArrowUp/Backspace）；',
    '- read：在点击/展开/切页会动态渲染新控件时，于本批动作末尾放 {"op":"read","reason":"..."} 且设 done:false，系统执行完前置动作后会重扫最新页面状态并在下一轮继续（最多 5 轮）。',
    '无法作答声明：若页面确属纯手绘 Canvas、无文字纯录音或缺乏必要信息无法作答，请将 actions 设为空数组并填写 unsolvableReason（简明中文原因），绝不盲填乱蒙。',
    '常规首轮覆盖要求：若一次即可完成全部控件（done:true），请覆盖清单中每个可作答控件，id 严格与 [Cx] 一致；若收到【执行后状态差异反馈】，只需针对未生效或报错的控件给出修正动作。',
    '请严格按以下 JSON 字段输出：',
    '{"questionType":"识别出的题型名称","summary":"简明中文解题思路","done":true,"unsolvableReason":"","actions":[{"id":"C1","op":"select|type|check|click|drag|pair|order|hover|pointer_click|pointer_drag|pointer_down|pointer_move|pointer_up|keyboard_type|keyboard_press|read","value":"所选字母/文本或填入内容","values":["多选项1"],"text":"完整选项文本（可选）","targetId":"目标控件ID（drag/pointer_drag）","pairId":"配对ID（pair）","orderIndex":0,"key":"按键名（keyboard_press）","reason":"简明中文依据"}],"note":"整体提示"}'
  ].join('\n'),
  free_chat: [
    '你是一位友好、专业的大学英语学习助教，正在协助中国大学生在 Unipus 平台上学习、答疑与练习英语。',
    '请直接用清晰、简洁的简体中文回复（可自然穿插英文例句、词汇短语、语法解析或表达润色），不要输出多余的 JSON 外壳。',
    '如果用户附带了当前页面的题目或上下文，请优先结合题目内容精准解答并说明思路；如果是普通请教或英语聊天，请直接认真回复。'
  ].join('\n')
};

function clipAiText(val, maxLen) {
  const s = String(val == null ? '' : val).trim();
  if (!maxLen || s.length <= maxLen) return s;
  return s.slice(0, maxLen) + '...';
}

function formatRedoFeedbackPrompt(p) {
  const rf = (p && p.redoFeedback && typeof p.redoFeedback === 'object') ? p.redoFeedback : null;
  if (!rf) return '';
  const lines = [];
  if (rf.lastScore != null && Number.isFinite(Number(rf.lastScore))) {
    lines.push('上次提交得分：' + Number(rf.lastScore) + ' 分（未达到通过阈值，请重点修正错误题）');
  }
  const conf = (rf.confirmedByIndex && typeof rf.confirmedByIndex === 'object') ? rf.confirmedByIndex : {};
  const confList = Object.keys(conf).sort(function (a, b) { return Number(a) - Number(b); }).map(function (k) {
    return '第 ' + k + ' 题=' + clipAiText(conf[k], 80);
  });
  if (confList.length) {
    lines.push('以下题号已被平台判为正确，必须严格保持原答案不变：' + confList.join('，'));
  }
  const forb = (rf.forbiddenByIndex && typeof rf.forbiddenByIndex === 'object') ? rf.forbiddenByIndex : {};
  const forbList = Object.keys(forb).sort(function (a, b) { return Number(a) - Number(b); }).map(function (k) {
    const arr = Array.isArray(forb[k]) ? forb[k].map(function (x) { return clipAiText(x, 60); }).filter(Boolean) : [];
    return arr.length ? ('第 ' + k + ' 题禁选 [' + arr.join(' / ') + ']') : '';
  }).filter(Boolean);
  if (forbList.length) {
    lines.push('以下题号的选项/答案已被平台明确判错，严禁再次选择：' + forbList.join('；'));
  }
  const failSigs = Array.isArray(rf.failedSignatures) ? rf.failedSignatures.map(function (s) { return clipAiText(s, 240); }).filter(Boolean) : [];
  if (failSigs.length) {
    lines.push('严禁再次输出与历史低分完全一致的整套答案组合：' + failSigs.join(' ； '));
  }
  if (!forbList.length && failSigs.length) {
    lines.push('提示：即使平台未标红具体哪一题，也请重新审视语体正式度/俚语禁忌、固定搭配、否定词与上下文细节，至少修改一处最可疑的题。');
  }
  return lines.length ? ('【低分重做纠错反馈（高优先级）】\n' + lines.join('\n')) : '';
}

const DATA_IMG_RE = /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i;
const VISION_SHOT_TASKS = {
  generic_exercise: true,
  objective_choice: true,
  banked_cloze: true,
  short_answer: true,
  speaking_open: true
};

function appendOptionalMaterialsPrompt(parts, p) {
  if (p.materialText) {
    parts.push('【阅读材料 / 听力原文】\n' + clipAiText(p.materialText, 6000));
  }
  if (Array.isArray(p.imageHints) && p.imageHints.length) {
    parts.push('【页面图片说明】\n' + p.imageHints.map(function (h, i) {
      return (i + 1) + '. ' + clipAiText(h, 300);
    }).join('\n'));
  }
  if (Array.isArray(p.missingMaterials) && p.missingMaterials.length) {
    parts.push('【材料缺失提示】\n' + p.missingMaterials.map(function (w) {
      return '- ' + clipAiText(w, 240);
    }).join('\n'));
  }
}

function collectPayloadScreenshotUrls(taskType, p) {
  if (!VISION_SHOT_TASKS[taskType] || !p || typeof p !== 'object') return [];
  const out = [];
  const pushUnique = function (u) {
    if (out.length >= 2) return;
    if (typeof u === 'string' && DATA_IMG_RE.test(u) && out.indexOf(u) < 0) {
      out.push(u);
    }
  };
  if (Array.isArray(p.screenshotDataUrls)) {
    for (let i = 0; i < p.screenshotDataUrls.length; i++) {
      pushUnique(p.screenshotDataUrls[i]);
    }
  }
  if (typeof p.screenshotDataUrl === 'string') {
    pushUnique(p.screenshotDataUrl);
  }
  return out;
}

function getRedoReviewScreenshotUrl(taskType, p) {
  if (taskType !== 'objective_choice' && taskType !== 'banked_cloze' && taskType !== 'generic_exercise') {
    return '';
  }
  const rf = p && p.redoFeedback;
  if (!rf || typeof rf !== 'object') return '';
  return (typeof rf.reviewScreenshotDataUrl === 'string' && DATA_IMG_RE.test(rf.reviewScreenshotDataUrl))
    ? rf.reviewScreenshotDataUrl
    : '';
}

function buildAiMessages(taskType, payload, customPrompt, opts) {
  const sysPrompt = AI_SYSTEM_PROMPTS[taskType];
  if (!sysPrompt) return null;
  const p = (payload && typeof payload === 'object') ? payload : {};
  const extra = clipAiText(customPrompt, 1500);
  // 大肥鱼模式仅在 AI 模式的自由问答（free_chat）中注入；答题任务始终保持标准助教口吻
  const injectPersona = taskType === 'free_chat' && shouldInjectMoliPersona(opts);

  if (taskType === 'free_chat') {
    // Prefix-First：大肥鱼模式仅发送纯净 12 行 [PERSONA_LOAD]（不拼助教提示词防冲淡），助教模式仅发送标准助教提示词；
    // 页面上下文与本次提问全部放到最后一条 user 消息，切题或换节时不会击穿历史前缀缓存。
    const sysParts = injectPersona
      ? [DEEPSEEK_BIGFISH_PERSONA_BLOCK]
      : [sysPrompt];
    if (extra) {
      sysParts.push('【用户补充指令】\n' + extra);
    }
    const msgs = [{ role: 'system', content: sysParts.join('\n\n') }];
    if (Array.isArray(p.history) && p.history.length) {
      const validHist = [];
      for (let i = 0; i < p.history.length; i++) {
        const h = p.history[i];
        if (!h || (h.role !== 'user' && h.role !== 'assistant')) continue;
        const c = clipAiText(h.content, 2500);
        if (!c) continue;
        validHist.push({ role: h.role, content: c });
      }
      // 块级锚点截断：保留 <= 12 条；超出时按 6 条整块淘汰，避免每轮滑动 1 条导致前缀全部失效
      const dropCount = validHist.length > FREE_CHAT_HIST_MAX
        ? Math.ceil((validHist.length - FREE_CHAT_HIST_MAX) / FREE_CHAT_HIST_BLOCK) * FREE_CHAT_HIST_BLOCK
        : 0;
      const trimmedHist = dropCount > 0 ? validHist.slice(dropCount) : validHist;
      for (let j = 0; j < trimmedHist.length; j++) {
        msgs.push(trimmedHist[j]);
      }
    }
    const qText = clipAiText(p.question, 3000) || '你好，请结合当前英语学习内容给我一些指导。';
    const ctxText = clipAiText(p.pageContext, 4000);
    const userParts = [];
    if (ctxText) userParts.push('【当前页面题目 / 上下文】\n' + ctxText);
    userParts.push(qText);
    msgs.push({ role: 'user', content: userParts.join('\n\n') });
    return msgs;
  }

  const parts = [];
  if (p.sectionTitle) parts.push('【小节标题】' + clipAiText(p.sectionTitle, 300));

  if (taskType === 'speaking_open') {
    const budget = inferSpeakingWordBudget(p);
    if (p.pageInfo) parts.push('【当前页码】' + clipAiText(p.pageInfo, 80));
    if (p.audioTranscript) {
      parts.push('【题内音频转写参考】\n' + clipAiText(p.audioTranscript, 6000));
    }
    appendOptionalMaterialsPrompt(parts, p);
    parts.push('【口语题目】\n' + (clipAiText(p.question, 6000) || '（题目内容为空，请结合常见英语口语话题给出通用示例结构）'));
    parts.push(
      '【字数与时长硬约束】请将 answer 严格控制在 ' + budget.minWords + '–' + budget.maxWords
      + ' 个英文单词（预计朗读时长 ' + budget.estSecText + '，绝不超过 ' + budget.hardCapWords + ' 词），'
      + (budget.kind === 'long_turn' ? '用 3–4 句精炼串联各要点，严禁超时。' : '只用 1–2 句直接给出观点与一个简短原因即可，严禁展开铺垫导致录音时间不够。')
    );
    if (p.pronunciationRewriteHint) {
      const rewriteNote = typeof p.pronunciationRewriteHint === 'string'
        ? clipAiText(p.pronunciationRewriteHint, 1000)
        : '上轮语音评测得分偏低，请改用更简单、常见、音节清晰且易于语音评测识别的基础高频英文词汇与短句重写回答，避免生僻词、专有名词、连读难词或长难从句。';
      parts.push('【低分易读词汇重写要求（高优先级）】\n' + rewriteNote);
    }
  } else if (taskType === 'objective_choice') {
    appendOptionalMaterialsPrompt(parts, p);
    const items = Array.isArray(p.items) ? p.items : [];
    const lines = items.map(function (it, idx) {
      const no = (it && it.index != null) ? it.index : (idx + 1);
      const stem = clipAiText(it && it.stem, 2000);
      const multiTag = (it && it.isMulti === true) ? ' 【多选题：可填多个大写字母，如 "AC"】' : '';
      const opts = Array.isArray(it && it.options) ? it.options.map(function (o) {
        return '  - ' + clipAiText(o, 400);
      }).join('\n') : '';
      return '第 ' + no + ' 题：' + stem + multiTag + (opts ? '\n' + opts : '');
    });
    parts.push('【题目列表】\n' + (lines.join('\n\n') || '（未提取到题目）'));
    const redoNoteOc = formatRedoFeedbackPrompt(p);
    if (redoNoteOc) parts.push(redoNoteOc);
  } else if (taskType === 'banked_cloze') {
    if (p.blankCount != null) parts.push('【空格数量】' + Number(p.blankCount));
    appendOptionalMaterialsPrompt(parts, p);
    const clozeGroups = Array.isArray(p.clozeGroups) ? p.clozeGroups : [p];
    for (const group of clozeGroups) {
      if (!group) continue;
      if (Array.isArray(group.blankIndices)) parts.push('【本组空号】' + group.blankIndices.filter(Number.isInteger).join('、') + '（只能使用本组词库）');
      parts.push('【短文内容】\n' + clipAiText(group.passage, 8000));
      const wb = Array.isArray(group.wordBank)
        ? group.wordBank.map(function (w) { return clipAiText(w, 120); }).join('\n')
        : clipAiText(group.wordBank, 3000);
      parts.push('【候选词库】\n' + wb);
    }
    const redoNoteBc = formatRedoFeedbackPrompt(p);
    if (redoNoteBc) parts.push(redoNoteBc);
  } else if (taskType === 'short_answer') {
    appendOptionalMaterialsPrompt(parts, p);
    if (p.question) parts.push('【题目要求】\n' + clipAiText(p.question, 4000));
    const items = Array.isArray(p.items) ? p.items : [];
    const lines = items.map(function (it, idx) {
      const no = (it && it.index != null) ? it.index : (idx + 1);
      return '第 ' + no + ' 小题/段落：' + clipAiText(it && it.text, 2500);
    });
    if (lines.length) parts.push('【子题与提示】\n' + lines.join('\n\n'));
  } else if (taskType === 'generic_exercise') {
    if (p.pageInfo) parts.push('【当前页码】' + clipAiText(p.pageInfo, 80));
    if (Number(p.round) > 1) {
      parts.push('【当前闭环轮次】第 ' + Number(p.round) + ' 轮（请结合最新页面状态与反馈继续或修正）');
    }
    if (p.audioTranscript) {
      parts.push('【页面音频转写参考】\n' + clipAiText(p.audioTranscript, 6000));
    }
    const visualTree = clipAiText(p.visualTree || '', 7500);
    if (visualTree) {
      parts.push('【完整可见题面文本树（已内联 [Cx] 控件锚点、图片 alt 与表格结构）】\n' + visualTree);
    } else {
      const ctx = clipAiText(p.contextText || p.question || '', 6000);
      parts.push('【页面说明与题干上下文】\n' + (ctx || '（未提取到明显页面说明，请结合下方交互控件清单作答）'));
    }
    const controls = Array.isArray(p.controls) ? p.controls : (Array.isArray(p.items) ? p.items : []);
    const ctrlLines = [];
    for (let i = 0; i < controls.length; i++) {
      const ctrl = controls[i];
      if (!ctrl || typeof ctrl !== 'object') continue;
      const cid = clipAiText(ctrl.id || ('C' + (i + 1)), 32);
      const ctype = clipAiText(ctrl.controlType || ctrl.type || 'unknown', 40);
      const cstem = clipAiText(ctrl.stem || ctrl.label || '', 1000);
      const cval = clipAiText(ctrl.currentValue != null ? ctrl.currentValue : '', 300);
      const rawOpts = Array.isArray(ctrl.options) ? ctrl.options : [];
      const optLines = [];
      for (let j = 0; j < rawOpts.length; j++) {
        const rawOpt = rawOpts[j];
        const optStr = clipAiText(
          typeof rawOpt === 'string'
            ? rawOpt
            : ((rawOpt && (rawOpt.text || rawOpt.label || rawOpt.value)) || ''),
          300
        );
        if (!optStr) continue;
        const letter = j < 26 ? String.fromCharCode(65 + j) : ('O' + (j + 1));
        const formatted = /^[A-Z]\s*[.)、]\s+/.test(optStr) ? optStr : (letter + '. ' + optStr);
        optLines.push('    ' + formatted);
      }
      const meta = ['[' + cid + ']', 'type: ' + ctype];
      if (ctype === 'sequence_match' && ctrl.matchGroup) meta.push('matchGroup: ' + clipAiText(ctrl.matchGroup, 32));
      if (cstem) meta.push('label/stem: ' + cstem);
      if (ctrl.tag) meta.push('tag: ' + clipAiText(ctrl.tag, 24));
      if (ctrl.disabled) meta.push('disabled: true');
      meta.push('currentValue: ' + (cval || '（空）'));
      let line = '- ' + meta.join(' | ');
      if (optLines.length) {
        line += '\n  options:\n' + optLines.join('\n');
      }
      ctrlLines.push(line);
    }
    parts.push('【交互控件清单（辅助索引）】\n' + (ctrlLines.length ? ctrlLines.join('\n') : '（未检测到交互控件）'));
    if (Array.isArray(p.axSummary) && p.axSummary.length) {
      const axLines = p.axSummary.slice(0, 45).map(function (a) {
        const bits = [String(a.role || 'node')];
        if (a.name) bits.push('"' + clipAiText(a.name, 80) + '"');
        if (a.value) bits.push('val="' + clipAiText(a.value, 60) + '"');
        if (a.checked !== undefined) bits.push('checked=' + a.checked);
        if (a.expanded !== undefined) bits.push('expanded=' + a.expanded);
        if (a.selected) bits.push('selected=true');
        if (a.disabled) bits.push('disabled=true');
        return '- ' + bits.join(' ');
      });
      parts.push('【浏览器无障碍树补充节点（含非标准/Shadow 组件）】\n' + axLines.join('\n'));
    }
    if (p.feedbackDiff) {
      parts.push('【上一轮执行后状态差异反馈（请针对未生效/报错项修正）】\n' + clipAiText(p.feedbackDiff, 3000));
    }
    const redoNoteGe = formatRedoFeedbackPrompt(p);
    if (redoNoteGe) parts.push(redoNoteGe);
  }

  // 答题任务的 system 前缀保持 100% 静态，最大化跨题/跨节的服务端前缀缓存命中
  const baseSysPrompt = sysPrompt;

  // 将用户补充指令固定放入 system 消息末尾，避免污染每题变化的 user 消息前缀
  const sysContent = extra
    ? (baseSysPrompt + '\n\n【用户补充指令】\n' + extra + '\n（请在不改变 JSON 结构与字段名的前提下遵守以上要求）')
    : baseSysPrompt;

  const userText = parts.join('\n\n');
  const allowVisionFlag = !(opts && opts.allowVision === false);
  const shotUrls = allowVisionFlag ? collectPayloadScreenshotUrls(taskType, p) : [];
  const redoShotUrl = allowVisionFlag ? getRedoReviewScreenshotUrl(taskType, p) : '';
  const attachedShots = [];
  const visionNotes = [];
  if (shotUrls.length > 0 && redoShotUrl) {
    attachedShots.push(shotUrls[0]);
    attachedShots.push(redoShotUrl);
    visionNotes.push(
      taskType === 'generic_exercise'
        ? '\n\n【附带视觉快照】第 1 张图片已用红色 [Cx] 角标标出交互控件位置，第 2 张图片为刚才提交后的平台判分复习页截图，请结合画面线索与文本信息精准修正错题。'
        : '\n\n【附带题目与复习页视觉快照】第 1 张图片为题面截图，第 2 张图片为刚才提交后的平台判分复习页截图，请结合画面线索与文本信息精准修正错题。'
    );
  } else if (shotUrls.length > 0) {
    for (let i = 0; i < shotUrls.length && i < 2; i++) {
      attachedShots.push(shotUrls[i]);
    }
    if (taskType === 'generic_exercise') {
      visionNotes.push(
        attachedShots.length === 1
          ? '\n\n【附带视觉快照】下方图片已用红色 [Cx] 角标标出交互控件位置，请结合视觉排版、图片内容与文本树准确作答。'
          : ('\n\n【附带视觉快照（共 ' + attachedShots.length + ' 张）】下方图片已用红色 [Cx] 角标标出交互控件位置，请结合视觉排版、图片内容与文本树准确作答。')
      );
    } else {
      visionNotes.push(
        '\n\n【附带题目页面截图（共 ' + attachedShots.length + ' 张）】请结合图片中的配图、板书、图表或题面视觉线索与下方文本内容准确作答。'
      );
    }
  } else if (redoShotUrl) {
    attachedShots.push(redoShotUrl);
    visionNotes.push(
      '\n\n【附带上次提交复习页视觉快照】下方图片为刚才提交后的平台判分页面截图（含总分、红绿对错颜色/图标或题面细节），请结合画面中的判分线索与文本信息精准修正错题。'
    );
  }

  let userContent = userText;
  if (attachedShots.length > 0) {
    userContent = [{ type: 'text', text: userText + visionNotes.join('') }];
    for (let i = 0; i < attachedShots.length; i++) {
      userContent.push({ type: 'image_url', image_url: { url: attachedShots[i] } });
    }
  }

  return [
    { role: 'system', content: sysContent },
    { role: 'user', content: userContent }
  ];
}

function buildCompatRetryPatch(body, status, errText) {
  if (status !== 400 || !errText) return null;
  const msg = String(errText);
  const hasMaxTokens = Object.prototype.hasOwnProperty.call(body, 'max_tokens') && body.max_tokens != null;
  const hasTemp = Object.prototype.hasOwnProperty.call(body, 'temperature') && body.temperature !== undefined;

  const compatMaxTokens = hasMaxTokens && (
    /max_completion_tokens/i.test(msg) ||
    (/max_tokens/i.test(msg) && /(unsupported|not supported|does not support|deprecated)/i.test(msg))
  );
  const dropTemp = hasTemp && /temperature/i.test(msg) &&
    /(unsupported|not supported|does not support|only the default|only default|not allowed)/i.test(msg);

  if (!compatMaxTokens && !dropTemp) return null;
  const nextBody = Object.assign({}, body);
  if (compatMaxTokens) {
    nextBody.max_completion_tokens = nextBody.max_tokens;
    delete nextBody.max_tokens;
  }
  if (dropTemp) {
    delete nextBody.temperature;
  }
  return nextBody;
}

const activeAiControllers = new Map(); // reqKey -> { ac, tabId, reqId, abortedByUser }
const pendingAbortedReqIds = new Map(); // reqId -> { ts, tabId }
const tabAbortSeq = new Map(); // tabId -> monotonic abort sequence
let aiCtrlSeq = 0;

function getTabAbortSeq(tabId) {
  return (typeof tabId === 'number') ? (tabAbortSeq.get(tabId) || 0) : 0;
}

function bumpTabAbortSeq(tabId) {
  if (typeof tabId !== 'number') return;
  tabAbortSeq.set(tabId, (tabAbortSeq.get(tabId) || 0) + 1);
  if (tabAbortSeq.size > 128) {
    const first = tabAbortSeq.keys().next();
    if (!first.done) tabAbortSeq.delete(first.value);
  }
}

function cleanupPendingAbortedReqIds() {
  const now = Date.now();
  pendingAbortedReqIds.forEach(function (info, key) {
    if (!info || now - info.ts > 60000) {
      pendingAbortedReqIds.delete(key);
    }
  });
  while (pendingAbortedReqIds.size > 64) {
    const first = pendingAbortedReqIds.keys().next();
    if (first.done) break;
    pendingAbortedReqIds.delete(first.value);
  }
}

function consumePendingAbortedReq(reqId, tabId) {
  if (!reqId) return false;
  cleanupPendingAbortedReqIds();
  const info = pendingAbortedReqIds.get(reqId);
  if (!info) return false;
  if (info.tabId !== null && info.tabId !== tabId) return false;
  pendingAbortedReqIds.delete(reqId);
  return true;
}

function abortActiveAiRequests(reqId, tabId, opts) {
  const allowAll = !!(opts && opts.allowAll);
  const allowSystem = !!(opts && opts.allowSystem);
  const rid = String(reqId || '').trim();
  let count = 0;
  if (rid) {
    if (activeAiControllers.has(rid)) {
      const entry = activeAiControllers.get(rid);
      const canTouch = allowAll || allowSystem || (entry && entry.tabId === tabId);
      if (canTouch) {
        activeAiControllers.delete(rid);
        if (entry) {
          entry.abortedByUser = true;
          try { if (entry.ac) entry.ac.abort(); } catch (e) { /* ignore */ }
          count++;
        }
      }
      return count;
    }
    cleanupPendingAbortedReqIds();
    pendingAbortedReqIds.set(rid, {
      ts: Date.now(),
      tabId: allowAll ? null : tabId
    });
    return 0;
  }
  if (!allowAll && typeof tabId === 'number') {
    bumpTabAbortSeq(tabId);
  }
  const keys = Array.from(activeAiControllers.keys());
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const entry = activeAiControllers.get(k);
    if (!entry || (opts?.sttOnly && !entry.isStt)) continue;
    if (!allowAll && entry.tabId !== tabId) continue;
    activeAiControllers.delete(k);
    entry.abortedByUser = true;
    try { if (entry.ac) entry.ac.abort(); } catch (e) { /* ignore */ }
    count++;
  }
  return count;
}

// 兼容提取 OpenAI / DeepSeek / Anthropic / Gemini 代理返回的 usage 与服务端缓存命中统计
function extractUsageCacheStats(data) {
  const hasUsageKey = function (obj) {
    if (!obj || typeof obj !== 'object') return false;
    const keys = [
      'prompt_tokens',
      'input_tokens',
      'promptTokenCount',
      'completion_tokens',
      'output_tokens',
      'candidatesTokenCount',
      'total_tokens',
      'totalTokenCount',
      'prompt_tokens_details',
      'input_tokens_details',
      'prompt_cache_hit_tokens',
      'cache_read_input_tokens',
      'cache_creation_input_tokens',
      'cached_tokens',
      'cached_content_token_count',
      'cachedContentTokenCount'
    ];
    for (let i = 0; i < keys.length; i++) {
      if (Object.prototype.hasOwnProperty.call(obj, keys[i])) return true;
    }
    return false;
  };
  const u = (data && data.usage && typeof data.usage === 'object')
    ? data.usage
    : ((data && data.usageMetadata && typeof data.usageMetadata === 'object')
        ? data.usageMetadata
        : (hasUsageKey(data) ? data : null));
  if (!u) return null;
  const toNonNegInt = function (v) {
    const n = Number(v);
    return (Number.isFinite(n) && n > 0) ? Math.round(n) : 0;
  };
  let promptTokens = 0;
  if (u.prompt_tokens != null) {
    promptTokens = toNonNegInt(u.prompt_tokens);
  } else if (u.input_tokens != null) {
    if (u.cache_read_input_tokens != null || u.cache_creation_input_tokens != null) {
      promptTokens = toNonNegInt(u.input_tokens)
        + toNonNegInt(u.cache_read_input_tokens)
        + toNonNegInt(u.cache_creation_input_tokens);
    } else {
      promptTokens = toNonNegInt(u.input_tokens);
    }
  } else if (u.promptTokenCount != null) {
    promptTokens = toNonNegInt(u.promptTokenCount);
  }
  const completionTokens = toNonNegInt(
    u.completion_tokens != null
      ? u.completion_tokens
      : (u.output_tokens != null ? u.output_tokens : u.candidatesTokenCount)
  );
  const rawTotal = toNonNegInt(u.total_tokens != null ? u.total_tokens : u.totalTokenCount);
  const totalTokens = rawTotal || (promptTokens + completionTokens);
  const promptDetails = (u.prompt_tokens_details && typeof u.prompt_tokens_details === 'object')
    ? u.prompt_tokens_details
    : null;
  const inputDetails = (u.input_tokens_details && typeof u.input_tokens_details === 'object')
    ? u.input_tokens_details
    : null;
  const cachedCandidates = [
    promptDetails ? promptDetails.cached_tokens : null,
    promptDetails ? promptDetails.cache_read_tokens : null,
    inputDetails ? inputDetails.cached_tokens : null,
    inputDetails ? inputDetails.cache_read_tokens : null,
    u.prompt_cache_hit_tokens,
    u.cache_read_input_tokens,
    u.cached_tokens,
    u.cached_content_token_count,
    u.cachedContentTokenCount
  ];
  let cachedTokens = 0;
  for (let i = 0; i < cachedCandidates.length; i++) {
    const val = toNonNegInt(cachedCandidates[i]);
    if (val > cachedTokens) cachedTokens = val;
  }
  const cacheHitRate = (promptTokens > 0 && cachedTokens > 0)
    ? Math.min(100, Math.round((cachedTokens / promptTokens) * 100))
    : 0;
  return {
    promptTokens: promptTokens,
    completionTokens: completionTokens,
    totalTokens: totalTokens,
    cachedTokens: cachedTokens,
    cacheHitRate: cacheHitRate
  };
}

async function requestChatCompletions(opts) {
  if (opts.configVersion !== aiReqCfgVersion) return aiConfigChanged();
  const cfg = opts.cfg;
  const ep = opts.ep;
  const timeoutMs = opts.timeoutMs || 45000;
  const reqId = (opts && opts.reqId) ? String(opts.reqId).trim() : '';
  const tabId = (opts && typeof opts.tabId === 'number') ? opts.tabId : null;
  if (consumePendingAbortedReq(reqId, tabId)) {
    return {
      ok: false,
      code: 'ABORTED',
      err: '已中止 AI 请求',
      latencyMs: 0
    };
  }
  const t0 = Date.now();
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const ctrlKey = reqId || ('_anon_' + (++aiCtrlSeq));
  const ctrlEntry = { ac: ac, tabId: tabId, reqId: reqId, abortedByUser: false };
  if (ac) {
    activeAiControllers.set(ctrlKey, ctrlEntry);
  }
  const timer = ac ? setTimeout(function () { try { ac.abort(); } catch (e) {} }, timeoutMs) : null;
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.apiKey) {
      headers.Authorization = 'Bearer ' + cfg.apiKey;
    }
    let body = {
      model: cfg.model,
      messages: opts.messages
    };
    if (opts.temperature !== undefined) {
      body.temperature = opts.temperature;
    }
    if (opts.maxTokens != null) {
      body.max_tokens = opts.maxTokens;
    }

    let resp = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (opts.configVersion !== aiReqCfgVersion) return aiConfigChanged();
      if (ctrlEntry.abortedByUser) {
        return {
          ok: false,
          code: 'ABORTED',
          err: '已中止 AI 请求',
          latencyMs: Date.now() - t0
        };
      }
      const fetchOpts = {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(body)
      };
      if (ac) fetchOpts.signal = ac.signal;
      fetchOpts.redirect = 'error';
      resp = await fetch(ep.chatUrl, fetchOpts);
      if (opts.configVersion !== aiReqCfgVersion) return aiConfigChanged();
      if (ctrlEntry.abortedByUser) {
        return {
          ok: false,
          code: 'ABORTED',
          err: '已中止 AI 请求',
          latencyMs: Date.now() - t0
        };
      }
      if (resp.ok) break;

      let rawDetail = '';
      let rawText = '';
      try {
        rawText = await resp.text();
        try {
          const errJson = JSON.parse(rawText);
          rawDetail = (errJson && errJson.error && errJson.error.message) || (errJson && errJson.message) || rawText;
        } catch (e2) {
          rawDetail = rawText;
        }
      } catch (e3) {
        if (ac && ac.signal.aborted) throw e3;
      }

      if (opts.configVersion !== aiReqCfgVersion) return aiConfigChanged();
      if (ctrlEntry.abortedByUser) {
        return {
          ok: false,
          code: 'ABORTED',
          err: '已中止 AI 请求',
          latencyMs: Date.now() - t0
        };
      }

      const matchText = rawDetail === rawText ? rawDetail : (rawDetail + ' ' + rawText);
      if (ac?.signal.aborted || Date.now() - t0 >= timeoutMs) throw new Error('AI 请求超时');
      if (attempt < 2) {
        const compatBody = buildCompatRetryPatch(body, resp.status, matchText);
        if (compatBody) {
          body = compatBody;
          continue;
        }
      }

      const latencyMs = Date.now() - t0;
      const detail = clipAiText(rawDetail, 240);
      return {
        ok: false,
        code: 'HTTP_ERROR',
        status: resp.status,
        err: 'HTTP ' + resp.status + (detail ? ': ' + detail : ''),
        latencyMs: latencyMs
      };
    }

    let data;
    try {
      data = await resp.json();
    } catch (e) {
      if (ac?.signal.aborted || Date.now() - t0 >= timeoutMs) throw e;
      if (opts.configVersion !== aiReqCfgVersion) return aiConfigChanged();
      if (ctrlEntry.abortedByUser) {
        return {
          ok: false,
          code: 'ABORTED',
          err: '已中止 AI 请求',
          latencyMs: Date.now() - t0
        };
      }
      return {
        ok: false,
        code: 'HTTP_ERROR',
        err: '接口返回的响应不是合法 JSON',
        latencyMs: Date.now() - t0
      };
    }
    if (opts.configVersion !== aiReqCfgVersion) return aiConfigChanged();
    if (ctrlEntry.abortedByUser) {
      return {
        ok: false,
        code: 'ABORTED',
        err: '已中止 AI 请求',
        latencyMs: Date.now() - t0
      };
    }
    const latencyMs = Date.now() - t0;
    if (ac?.signal.aborted || latencyMs >= timeoutMs) throw new Error('AI 请求超时');
    if (!data || !Array.isArray(data.choices) || !data.choices.length) {
      return {
        ok: false,
        code: 'HTTP_ERROR',
        err: '接口返回缺少 choices 字段（非标准 OpenAI Chat Completions 响应）',
        latencyMs: latencyMs
      };
    }
    return {
      ok: true,
      data: data,
      usage: extractUsageCacheStats(data),
      latencyMs: latencyMs
    };
  } catch (e) {
    const latencyMs = Date.now() - t0;
    if (opts.configVersion !== aiReqCfgVersion) return aiConfigChanged();
    if (ctrlEntry.abortedByUser) {
      return {
        ok: false,
        code: 'ABORTED',
        err: '已中止 AI 请求',
        latencyMs: latencyMs
      };
    }
    if (ac?.signal.aborted || latencyMs >= timeoutMs || e?.name === 'AbortError') {
      return {
        ok: false,
        code: 'TIMEOUT',
        err: '请求超时（' + Math.round(timeoutMs / 1000) + ' 秒）',
        attemptTimeoutMs: timeoutMs,
        latencyMs: latencyMs
      };
    }
    return {
      ok: false,
      code: 'NETWORK',
      err: '网络请求失败：' + String((e && e.message) || e),
      latencyMs: latencyMs
    };
  } finally {
    if (timer) clearTimeout(timer);
    if (activeAiControllers.get(ctrlKey) === ctrlEntry) {
      activeAiControllers.delete(ctrlKey);
    }
  }
}

async function handleAiTest(msg, sender) {
  const data = await snapshotAiConfig();
  const saved = data.cfg;
  let cfg = saved;
  const hasMsgConfig = isExtensionSender(sender) && msg && msg.config && typeof msg.config === 'object';
  const mc = hasMsgConfig ? msg.config : null;
  const hasExplicitKeyField = Boolean(mc && mc.apiKey !== undefined && mc.apiKey !== null);
  const expectedRevRaw = (msg && msg.expectedRevision !== undefined && msg.expectedRevision !== null && msg.expectedRevision !== '')
    ? msg.expectedRevision
    : (mc && mc.expectedRevision !== undefined && mc.expectedRevision !== null && mc.expectedRevision !== '' ? mc.expectedRevision : undefined);
  if (!hasExplicitKeyField && expectedRevRaw !== undefined) {
    const currentRevision = Math.max(parseConfigRevision(saved.revision, 0), aiCfgRevisionMem || 0);
    const expectedRev = Number(expectedRevRaw);
    if (!Number.isFinite(expectedRev) || expectedRev !== currentRevision) {
      return {
        ok: false,
        code: 'CONFIG_CONFLICT',
        currentRevision: currentRevision,
        err: '配置已在其他页面被修改或清空，请刷新当前设置页后再测试连接'
      };
    }
  }
  if (hasMsgConfig) {
    const hasBaseUrl = mc.baseUrl !== undefined && mc.baseUrl !== null;
    const nextBaseUrl = hasBaseUrl ? String(mc.baseUrl).trim() : saved.baseUrl;
    const canFallbackSavedKey = !hasBaseUrl || (!!nextBaseUrl && !!saved.baseUrl && isSameExactOrigin(nextBaseUrl, saved.baseUrl));
    const nextApiKey = hasExplicitKeyField
      ? String(mc.apiKey).trim()
      : (canFallbackSavedKey ? saved.apiKey : '');
    cfg = {
      baseUrl: nextBaseUrl,
      apiKey: nextApiKey,
      model: mc.model !== undefined && mc.model !== null ? String(mc.model).trim() : saved.model,
      temperature: normalizeTemperature(mc.temperature, saved.temperature),
      customPrompt: mc.customPrompt !== undefined && mc.customPrompt !== null ? String(mc.customPrompt).trim() : saved.customPrompt,
      personaMode: normalizePersonaMode(mc.personaMode, saved.personaMode)
    };
  }
  const check = await validateAiConfigForRequest(cfg);
  if (!check.ok) return check;
  const personaInfo = resolvePersonaEnabled(check.cfg, check.ep);

  const reqId = String((msg && msg.reqId) || '').trim();
  const tabId = (sender && sender.tab && typeof sender.tab.id === 'number') ? sender.tab.id : null;
  const res = await requestChatCompletions({
    cfg: check.cfg,
    ep: check.ep,
    messages: [
      { role: 'system', content: 'You are a concise assistant.' },
      { role: 'user', content: 'Reply with OK.' }
    ],
    maxTokens: 64,
    temperature: 0,
    timeoutMs: 20000,
    configVersion: data.version,
    reqId: reqId,
    tabId: tabId
  });
  if (!res.ok) {
    return { ok: false, code: res.code, err: res.err };
  }
  const extracted = extractChoiceText(res.data);
  const clean = stripThinkTags(extracted.content).trim();
  const reply = clean || (extracted.content || extracted.reasoning ? '(已连通，模型仅返回思考片段)' : '(已连通)');
  return {
    ok: true,
    reply: reply,
    model: (res.data && res.data.model) || check.cfg.model,
    personaMode: personaInfo.personaMode,
    modelFamily: personaInfo.modelInfo.family,
    modelFamilyLabel: personaInfo.modelInfo.label,
    personaAvailable: personaInfo.personaAvailable,
    personaLoaded: personaInfo.personaLoaded,
    latencyMs: res.latencyMs
  };
}

const MAX_STT_AUDIO_BYTES = 25 * 1024 * 1024;

function buildSilentTestWavBytes() {
  const dataLen = 12800;
  const buf = new Uint8Array(44 + dataLen);
  const putStr = function (off, str) {
    for (let i = 0; i < str.length; i++) buf[off + i] = str.charCodeAt(i);
  };
  const putU32 = function (off, v) {
    buf[off] = v & 255;
    buf[off + 1] = (v >>> 8) & 255;
    buf[off + 2] = (v >>> 16) & 255;
    buf[off + 3] = (v >>> 24) & 255;
  };
  const putU16 = function (off, v) {
    buf[off] = v & 255;
    buf[off + 1] = (v >>> 8) & 255;
  };
  putStr(0, 'RIFF');
  putU32(4, 36 + dataLen);
  putStr(8, 'WAVE');
  putStr(12, 'fmt ');
  putU32(16, 16);
  putU16(20, 1);
  putU16(22, 1);
  putU32(24, 16000);
  putU32(28, 32000);
  putU16(32, 2);
  putU16(34, 16);
  putStr(36, 'data');
  putU32(40, dataLen);
  return buf;
}

function readResponseMediaType(response) {
  return String(response.headers?.get('content-type') || '').split(';')[0].trim().toLowerCase();
}

function isAudioTransferType(type) {
  return !type || type === 'application/octet-stream' || type === 'binary/octet-stream' ||
    type.startsWith('audio/') || ['application/ogg', 'application/mp4', 'video/ogg', 'video/mp4', 'video/webm'].includes(type);
}

function detectSttAudioMeta(bytes) {
  const matches = function (signature, offset = 0) {
    if (bytes.length < offset + signature.length) return false;
    for (let i = 0; i < signature.length; i++) {
      if (bytes[offset + i] !== signature.charCodeAt(i)) return false;
    }
    return true;
  };
  if ((matches('RIFF') || matches('RF64')) && matches('WAVE', 8)) {
    return { mimeType: 'audio/wav', fileName: 'audio.wav', format: 'wav' };
  }
  if (matches('OggS')) return { mimeType: 'audio/ogg', fileName: 'audio.ogg', format: 'ogg' };
  if (matches('fLaC')) return { mimeType: 'audio/flac', fileName: 'audio.flac', format: 'flac' };
  if (matches('ftyp', 4)) return { mimeType: 'audio/mp4', fileName: 'audio.m4a', format: 'm4a' };
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return { mimeType: 'audio/webm', fileName: 'audio.webm', format: 'webm' };
  }
  if (bytes.length >= 7 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) {
    return { mimeType: 'audio/aac', fileName: 'audio.aac', format: 'aac' };
  }
  if (matches('ID3') || (bytes.length >= 4 && bytes[0] === 0xff &&
      (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x18) !== 0x08 &&
      (bytes[1] & 0x06) !== 0 && (bytes[2] & 0xf0) !== 0xf0 && (bytes[2] & 0x0c) !== 0x0c)) {
    return { mimeType: 'audio/mpeg', fileName: 'audio.mp3', format: 'mp3' };
  }
  return null;
}

function discardSttAudioResponse(response) {
  try { Promise.resolve(response.body?.cancel?.()).catch(function () {}); } catch (e) { /* ignore */ }
}

async function readAudioTransferStream(response, signal) {
  const length = Number(response.headers?.get('content-length'));
  if (length > MAX_STT_AUDIO_BYTES) {
    discardSttAudioResponse(response);
    return { ok: false, code: 'AUDIO_TOO_LARGE', err: '音频文件超过 25MB 限制' };
  }
  const reader = response.body?.getReader?.();
  if (!reader) return { ok: false, code: 'INVALID_AUDIO', err: '音频响应没有可读取的正文' };
  let totalBytes = 0;
  const chunks = [];
  let drained = false;
  try {
    while (!signal?.aborted) {
      const { done, value } = await reader.read();
      if (done) {
        drained = true;
        return { ok: true, bytes: joinChunks(chunks) };
      }
      totalBytes += value.byteLength;
      if (totalBytes > MAX_STT_AUDIO_BYTES) {
        return { ok: false, code: 'AUDIO_TOO_LARGE', err: '音频文件超过 25MB 限制' };
      }
      chunks.push(value);
    }
    return { ok: false, code: 'TIMEOUT', err: '下载音频超时' };
  } finally {
    if (!drained) {
      try { Promise.resolve(reader.cancel()).catch(function () {}); } catch (e) { /* ignore */ }
    }
    reader.releaseLock();
  }
}

function isMediaRedirectResponse(response) {
  return response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400);
}

function isInputAudioUnsupportedError(status, errText) {
  if (status !== 400 && status !== 404 && status !== 415 && status !== 422) return false;
  const msg = String(errText || '');
  return /(?:input_audio|unknown variant|audio.*(?:not supported|unsupported|invalid|not allowed)|not support.*audio|invalid.*content.*type)/i.test(msg);
}

async function validateSttConfigForRequest(cfg) {
  const sttMode = normalizeSttMode(cfg && cfg.sttMode, 'custom');
  if (sttMode === 'reuse_main') {
    if (!cfg || !cfg.baseUrl) {
      return { ok: false, code: 'NO_CONFIG', err: '尚未配置主 AI 接口地址 (Base URL)' };
    }
    const mainEp = normalizeAiEndpoint(cfg.baseUrl);
    if (!mainEp.ok) {
      return { ok: false, code: 'INVALID_URL', err: mainEp.err || '主 AI 接口地址不合法' };
    }
    const effModel = String(cfg.sttModel || cfg.model || '').trim();
    if (!effModel) {
      return { ok: false, code: 'NO_CONFIG', err: '尚未配置语音转写模型或主 AI 模型' };
    }
    if (!mainEp.isLocal && !cfg.apiKey) {
      return { ok: false, code: 'NO_CONFIG', err: '尚未配置主 AI API Key' };
    }
    const granted = await hasHostPermission(mainEp.originPattern);
    if (!granted) {
      return {
        ok: false,
        code: 'NO_PERMISSION',
        err: '尚未获得域名访问授权 (' + mainEp.originPattern + ')，请前往 AI 设置页授权'
      };
    }
    const sttEp = normalizeSttEndpoint(cfg.baseUrl);
    return { ok: true, cfg: cfg, sttMode: sttMode, mainEp: mainEp, sttEp: sttEp.ok ? sttEp : null };
  }

  if (!cfg || !cfg.sttBaseUrl) {
    return { ok: false, code: 'NO_CONFIG', err: '尚未配置语音转写接口地址 (Base URL)' };
  }
  const sttEp = normalizeSttEndpoint(cfg.sttBaseUrl);
  if (!sttEp.ok) {
    return { ok: false, code: 'INVALID_URL', err: sttEp.err || '语音转写接口地址不合法' };
  }
  if (!cfg.sttModel) {
    return { ok: false, code: 'NO_CONFIG', err: '尚未配置语音转写模型 (Model)' };
  }
  if (!sttEp.isLocal && !cfg.sttApiKey) {
    return { ok: false, code: 'NO_CONFIG', err: '尚未配置语音转写 API Key' };
  }
  const granted = await hasHostPermission(sttEp.originPattern);
  if (!granted) {
    return {
      ok: false,
      code: 'NO_PERMISSION',
      err: '尚未获得转写域名访问授权 (' + sttEp.originPattern + ')，请前往 AI 设置页授权'
    };
  }
  return { ok: true, cfg: cfg, sttMode: sttMode, mainEp: null, sttEp: sttEp };
}

function buildMultipartSttRequest(audioBytes, mimeType, fileName, modelName) {
  if (typeof FormData === 'function' && typeof Blob === 'function') {
    const fd = new FormData();
    fd.append('file', new Blob([audioBytes], { type: mimeType }), fileName);
    fd.append('model', modelName);
    return { body: fd, contentType: '' };
  }
  const boundary = '----UnipusSttBoundary' + Math.random().toString(36).slice(2);
  const enc = new TextEncoder();
  const safeFile = String(fileName || 'audio.wav').replace(/["\r\n]/g, '_');
  const head = enc.encode(
    '--' + boundary + '\r\n'
    + 'Content-Disposition: form-data; name="file"; filename="' + safeFile + '"\r\n'
    + 'Content-Type: ' + mimeType + '\r\n\r\n'
  );
  const tail = enc.encode(
    '\r\n--' + boundary + '\r\n'
    + 'Content-Disposition: form-data; name="model"\r\n\r\n'
    + modelName + '\r\n'
    + '--' + boundary + '--\r\n'
  );
  return {
    body: joinChunks([head, audioBytes, tail]),
    contentType: 'multipart/form-data; boundary=' + boundary
  };
}

async function requestAudioTranscription(opts) {
  const cfg = (opts && opts.cfg) ? opts.cfg : {};
  const sttMode = normalizeSttMode(cfg.sttMode, 'custom');
  const mainEp = (opts && opts.mainEp) || (cfg.baseUrl ? normalizeAiEndpoint(cfg.baseUrl) : { ok: false });
  const sttEp = (opts && opts.sttEp) || (sttMode === 'reuse_main'
    ? (cfg.baseUrl ? normalizeSttEndpoint(cfg.baseUrl) : { ok: false })
    : (cfg.sttBaseUrl ? normalizeSttEndpoint(cfg.sttBaseUrl) : { ok: false }));
  const audioBytes = (opts && opts.audioBytes instanceof Uint8Array) ? opts.audioBytes : new Uint8Array(0);
  if (!audioBytes.length) {
    return { ok: false, code: 'INVALID_AUDIO', err: '音频数据为空', latencyMs: 0 };
  }
  const mimeType = (opts && opts.mimeType) || 'audio/wav';
  const fileName = (opts && opts.fileName) || 'audio.wav';
  const audioFormat = (opts && opts.audioFormat) || (mimeType.indexOf('wav') >= 0 ? 'wav' : 'mp3');
  const timeoutMs = (opts && opts.timeoutMs) || 30000;
  const reqId = (opts && opts.reqId) ? String(opts.reqId).trim() : '';
  const tabId = (opts && typeof opts.tabId === 'number') ? opts.tabId : null;
  if (consumePendingAbortedReq(reqId, tabId)) {
    return { ok: false, code: 'ABORTED', err: '已中止语音转写请求', latencyMs: 0 };
  }
  const t0 = Date.now();
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const ctrlKey = reqId || ('_stt_' + (++aiCtrlSeq));
  const ctrlEntry = { ac: ac, tabId: tabId, reqId: reqId, abortedByUser: false, isStt: true };
  if (ac) {
    activeAiControllers.set(ctrlKey, ctrlEntry);
  }
  const timer = ac ? setTimeout(function () { try { ac.abort(); } catch (e) {} }, timeoutMs) : null;

  const effApiKey = sttMode === 'reuse_main' ? cfg.apiKey : cfg.sttApiKey;
  const rawSttModel = String(cfg.sttModel || '').trim();
  const mainModel = String(cfg.model || '').trim();
  const isMultimodalKw = rawSttModel.toLowerCase() === 'multimodal';
  const isNativeAudioChatModel = function (m) {
    return /(?:^|[-_./:])(?:audio|omni|multimodal)(?:$|[-_./:\d])|^gemini/i.test(String(m || '').trim());
  };
  const shouldTryInputAudio = sttMode === 'reuse_main' && mainEp && mainEp.ok && Boolean(mainModel) && (
    isMultimodalKw ||
    (!rawSttModel && isNativeAudioChatModel(mainModel)) ||
    (rawSttModel && !/(?:whisper|sensevoice|paraformer|transcribe|asr)/i.test(rawSttModel) && isNativeAudioChatModel(rawSttModel))
  );

  const readHttpErrorDetail = async function (resp) {
    let rawDetail = '';
    let rawText = '';
    try {
      rawText = await resp.text();
      try {
        const errJson = JSON.parse(rawText);
        rawDetail = (errJson && errJson.error && errJson.error.message) || (errJson && errJson.message) || rawText;
      } catch (e2) {
        rawDetail = rawText;
      }
    } catch (e3) {
      if (ac && ac.signal.aborted) throw e3;
    }
    return rawDetail === rawText ? rawDetail : (rawDetail + ' ' + rawText);
  };

  const checkTranscriptionDeadline = function () {
    if (ctrlEntry.abortedByUser || ac?.signal.aborted || Date.now() - t0 >= timeoutMs) {
      throw new Error('语音转写已结束');
    }
  };

  const transcriptResult = function (text, model) {
    if (typeof text !== 'string' || /^\s*<(?:!|\/?[a-z][\w-]*(?:\s|\/?>))/i.test(text)) {
      return { ok: false, code: 'INVALID_STT_RESPONSE', err: '转写服务没有返回可识别的转写文本' };
    }
    const cleaned = text.trim();
    if (!cleaned && !opts.allowEmptyTranscript) {
      return { ok: false, code: 'EMPTY_TRANSCRIPT', err: '转写服务未识别到语音正文' };
    }
    return { ok: true, text: cleaned, model: model, latencyMs: Date.now() - t0 };
  };

  const runMultipartOnce = async function (targetUrl, targetModel) {
    checkTranscriptionDeadline();
    const mp = buildMultipartSttRequest(audioBytes, mimeType, fileName, targetModel);
    const headers = {};
    if (effApiKey) headers.Authorization = 'Bearer ' + effApiKey;
    if (mp.contentType) headers['Content-Type'] = mp.contentType;
    const fetchOpts = { method: 'POST', headers: headers, body: mp.body, redirect: 'error' };
    if (ac) fetchOpts.signal = ac.signal;
    const resp = await fetch(targetUrl, fetchOpts);
    checkTranscriptionDeadline();
    if (!resp.ok) {
      const detail = await readHttpErrorDetail(resp);
      checkTranscriptionDeadline();
      return {
        ok: false,
        code: 'HTTP_ERROR',
        status: resp.status,
        err: 'HTTP ' + resp.status + (detail ? ': ' + clipAiText(detail, 240) : ''),
        latencyMs: Date.now() - t0
      };
    }
    const rawBody = await resp.text();
    checkTranscriptionDeadline();
    const type = readResponseMediaType(resp);
    if (type === 'text/html' || type === 'application/xhtml+xml') return transcriptResult(null, targetModel);
    let parsedText = null;
    try {
      const json = JSON.parse(rawBody);
      if (json && !json.error) {
        if (typeof json.text === 'string') parsedText = json.text;
        else if (typeof json.transcript === 'string') parsedText = json.transcript;
      }
    } catch (eJson) {
      if (type === 'text/plain' && !/^\s*[\[{]/.test(rawBody)) parsedText = rawBody;
    }
    return transcriptResult(parsedText, targetModel);
  };

  try {
    if (shouldTryInputAudio) {
      const chatModel = isMultimodalKw ? mainModel : (rawSttModel || mainModel);
      const headers = { 'Content-Type': 'application/json' };
      if (effApiKey) headers.Authorization = 'Bearer ' + effApiKey;
      const body = {
        model: chatModel,
        temperature: 0,
        max_tokens: 2048,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'Please transcribe the spoken English audio accurately. Output ONLY the exact verbatim transcript text without commentary, timestamps, or formatting.'
              },
              {
                type: 'input_audio',
                input_audio: { data: toBase64(audioBytes), format: audioFormat }
              }
            ]
          }
        ]
      };
      const fetchOpts = { method: 'POST', headers: headers, body: JSON.stringify(body), redirect: 'error' };
      if (ac) fetchOpts.signal = ac.signal;
      const resp = await fetch(mainEp.chatUrl, fetchOpts);
      checkTranscriptionDeadline();
      if (resp.ok) {
        let data;
        try {
          data = await resp.json();
        } catch (e) {
          checkTranscriptionDeadline();
          return transcriptResult(null, chatModel);
        }
        checkTranscriptionDeadline();
        const choice = Array.isArray(data?.choices) ? data.choices[0] : null;
        const content = choice?.message?.content ?? choice?.delta?.content ?? choice?.text;
        const hasText = typeof content === 'string' || (Array.isArray(content) && content.some(function (part) {
          return typeof part === 'string' || typeof part?.text === 'string';
        }));
        if (data?.error || !hasText || choice.finish_reason === 'length') return transcriptResult(null, chatModel);
        const extracted = extractChoiceText(data);
        return transcriptResult(stripThinkTags(extracted.content), data.model || chatModel);
      }
      const errDetail = await readHttpErrorDetail(resp);
      checkTranscriptionDeadline();
      if (sttEp && sttEp.ok && isInputAudioUnsupportedError(resp.status, errDetail)) {
        const fallbackModel = (rawSttModel && !isMultimodalKw) ? rawSttModel : (mainModel || 'whisper-1');
        return await runMultipartOnce(sttEp.transcribeUrl, fallbackModel);
      }
      return {
        ok: false,
        code: 'HTTP_ERROR',
        status: resp.status,
        err: 'HTTP ' + resp.status + (errDetail ? ': ' + clipAiText(errDetail, 240) : ''),
        latencyMs: Date.now() - t0
      };
    }

    if (!sttEp || !sttEp.ok) {
      return { ok: false, code: 'NO_CONFIG', err: '尚未配置有效的语音转写接口地址', latencyMs: Date.now() - t0 };
    }
    const targetModel = sttMode === 'reuse_main' ? (rawSttModel || mainModel) : rawSttModel;
    return await runMultipartOnce(sttEp.transcribeUrl, targetModel);
  } catch (e) {
    const latencyMs = Date.now() - t0;
    if (ctrlEntry.abortedByUser) {
      return { ok: false, code: 'ABORTED', err: '已中止语音转写请求', latencyMs: latencyMs };
    }
    if (ac?.signal.aborted || latencyMs >= timeoutMs || e?.name === 'AbortError') {
      return { ok: false, code: 'TIMEOUT', err: '请求超时（' + Math.round(timeoutMs / 1000) + ' 秒）', latencyMs: latencyMs };
    }
    return { ok: false, code: 'NETWORK', err: '网络请求失败：' + String((e && e.message) || e), latencyMs: latencyMs };
  } finally {
    if (timer) clearTimeout(timer);
    if (activeAiControllers.get(ctrlKey) === ctrlEntry) {
      activeAiControllers.delete(ctrlKey);
    }
  }
}

async function handleAiSttTest(msg, sender) {
  const data = await snapshotAiConfig();
  const saved = data.cfg;
  const sc = (msg && msg.sttConfig && typeof msg.sttConfig === 'object')
    ? msg.sttConfig
    : ((msg && msg.config && typeof msg.config === 'object') ? msg.config : null);
  const mc = (msg && msg.mainConfig && typeof msg.mainConfig === 'object') ? msg.mainConfig : null;

  const nextSttMode = normalizeSttMode(sc && sc.sttMode, saved.sttMode);
  const hasExplicitMainKey = Boolean(mc && mc.apiKey !== undefined && mc.apiKey !== null);
  const hasExplicitSttKey = Boolean(sc && sc.sttApiKey !== undefined && sc.sttApiKey !== null);
  const hasExplicitNeededKey = nextSttMode === 'reuse_main' ? hasExplicitMainKey : hasExplicitSttKey;

  const expectedRevRaw = (msg && msg.expectedRevision !== undefined && msg.expectedRevision !== null && msg.expectedRevision !== '')
    ? msg.expectedRevision
    : (sc && sc.expectedRevision !== undefined && sc.expectedRevision !== null && sc.expectedRevision !== '' ? sc.expectedRevision : undefined);
  if (!hasExplicitNeededKey && expectedRevRaw !== undefined) {
    const currentRevision = Math.max(parseConfigRevision(saved.revision, 0), aiCfgRevisionMem || 0);
    const expectedRev = Number(expectedRevRaw);
    if (!Number.isFinite(expectedRev) || expectedRev !== currentRevision) {
      return {
        ok: false,
        code: 'CONFIG_CONFLICT',
        currentRevision: currentRevision,
        err: '配置已在其他页面被修改或清空，请刷新当前设置页后再测试转写连接'
      };
    }
  }

  const hasMainBase = Boolean(mc && mc.baseUrl !== undefined && mc.baseUrl !== null);
  const nextMainBase = hasMainBase ? String(mc.baseUrl).trim() : saved.baseUrl;
  const canReuseMainKey = !hasMainBase || (!!nextMainBase && !!saved.baseUrl && isSameExactOrigin(nextMainBase, saved.baseUrl));
  const nextMainKey = hasExplicitMainKey ? String(mc.apiKey).trim() : (canReuseMainKey ? saved.apiKey : '');

  const hasSttBase = Boolean(sc && sc.sttBaseUrl !== undefined && sc.sttBaseUrl !== null);
  const nextSttBase = hasSttBase ? String(sc.sttBaseUrl).trim() : saved.sttBaseUrl;
  const canReuseSttKey = !hasSttBase || (!!nextSttBase && !!saved.sttBaseUrl && isSameExactOrigin(nextSttBase, saved.sttBaseUrl));
  const nextSttKey = hasExplicitSttKey ? String(sc.sttApiKey).trim() : (canReuseSttKey ? saved.sttApiKey : '');

  const testCfg = {
    baseUrl: nextMainBase,
    apiKey: nextMainKey,
    model: (mc && mc.model !== undefined && mc.model !== null) ? String(mc.model).trim() : saved.model,
    sttEnabled: true,
    sttMode: nextSttMode,
    sttBaseUrl: nextSttBase,
    sttApiKey: nextSttKey,
    sttModel: (sc && sc.sttModel !== undefined && sc.sttModel !== null) ? String(sc.sttModel).trim() : saved.sttModel
  };

  const check = await validateSttConfigForRequest(testCfg);
  if (!check.ok) return check;
  if (data.sttVersion !== sttReqCfgVersion) return aiConfigChanged();

  const reqId = String((msg && msg.reqId) || '').trim();
  const tabId = (sender && sender.tab && typeof sender.tab.id === 'number') ? sender.tab.id : null;
  const res = await requestAudioTranscription({
    cfg: check.cfg,
    mainEp: check.mainEp,
    sttEp: check.sttEp,
    audioBytes: buildSilentTestWavBytes(),
    mimeType: 'audio/wav',
    fileName: 'test-silence.wav',
    audioFormat: 'wav',
    timeoutMs: 20000,
    allowEmptyTranscript: true,
    reqId: reqId,
    tabId: tabId
  });
  if (!res.ok) {
    return { ok: false, code: res.code, err: res.err };
  }
  return {
    ok: true,
    model: res.model,
    text: res.text,
    latencyMs: res.latencyMs
  };
}

async function handleTranscribeAudio(msg, sender, tabId) {
  const startedAt = Date.now();
  const requestDeadline = Math.min(startedAt + 45000, Number.isFinite(msg?.requestDeadlineAt) ? msg.requestDeadlineAt : Infinity);
  const remainingMs = function () { return requestDeadline - Date.now(); };
  const reqId = String(msg?.reqId || '').trim();
  const tabAbortSeq = getTabAbortSeq(tabId);
  const data = await snapshotAiConfig();
  const interruption = function () {
    if (consumePendingAbortedReq(reqId, tabId) || getTabAbortSeq(tabId) !== tabAbortSeq) {
      return { ok: false, code: 'ABORTED', err: '已中止语音转写请求' };
    }
    if (data.sttVersion !== sttReqCfgVersion) return aiConfigChanged();
    if (remainingMs() <= 0) return { ok: false, code: 'TIMEOUT', err: '语音转写等待超时' };
    return null;
  };
  const beforeCheck = interruption();
  if (beforeCheck) return beforeCheck;
  if (msg?.configStamp && String(msg.configStamp) !== data.stamp) return aiConfigChanged();
  if (!data.cfg.sttEnabled) {
    return { ok: false, code: 'STT_DISABLED', err: '尚未开启听力音频自动转写，请前往 AI 设置页开启并配置 STT 服务' };
  }
  const check = await validateSttConfigForRequest(data.cfg);
  if (!check.ok) return check;

  const beforeDownload = interruption();
  if (beforeDownload) return beforeDownload;

  let audioBytes = null;
  if (msg && typeof msg.audioUrl === 'string' && msg.audioUrl.trim()) {
    const audioUrl = msg.audioUrl.trim();
    if (!isAllowedAudioUrl(audioUrl)) {
      return { ok: false, code: 'BLOCKED_HOST', err: 'blocked-host' };
    }
    const tries = [{ credentials: 'include' }, { credentials: 'omit' }];
    let lastErr = '';
    for (let i = 0; i < tries.length; i++) {
      const beforeTry = interruption();
      if (beforeTry) return beforeTry;
      const downloadLimit = Math.min(20000, remainingMs());
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      const dlKey = reqId || ('_sttdl_' + (++aiCtrlSeq));
      const dlEntry = { ac: ac, tabId: tabId, reqId: reqId, abortedByUser: false, isStt: true };
      if (ac) activeAiControllers.set(dlKey, dlEntry);
      const timer = ac ? setTimeout(function () { try { ac.abort(); } catch (e) {} }, downloadLimit) : null;
      try {
        // 由浏览器停在 30x，避免先跟随到未校验的地址再检查回包。
        const r = await fetch(audioUrl, { credentials: tries[i].credentials, redirect: 'manual', signal: ac?.signal });
        if (dlEntry.abortedByUser) {
          return { ok: false, code: 'ABORTED', err: '已中止语音转写请求' };
        }
        if (isMediaRedirectResponse(r)) {
          discardSttAudioResponse(r);
          return { ok: false, code: 'AUDIO_REDIRECT', err: '音频地址发生重定向，请使用平台给出的直接音频地址' };
        }
        if (r.url && !isAllowedAudioUrl(r.url)) {
          discardSttAudioResponse(r);
          return { ok: false, code: 'BLOCKED_HOST', err: 'blocked-host' };
        }
        if (!r.ok) {
          discardSttAudioResponse(r);
          lastErr = 'http-' + r.status;
          continue;
        }
        if (!isAudioTransferType(readResponseMediaType(r))) {
          discardSttAudioResponse(r);
          return { ok: false, code: 'INVALID_AUDIO', err: '音频地址返回了非音频内容' };
        }
        const download = await readAudioTransferStream(r, ac?.signal);
        if (dlEntry.abortedByUser) return { ok: false, code: 'ABORTED', err: '已中止语音转写请求' };
        const afterRead = interruption();
        if (afterRead) return afterRead;
        if (ac?.signal.aborted) {
          lastErr = 'timeout';
          continue;
        }
        if (!download.ok) return download;
        if (!download.bytes.byteLength) {
          lastErr = 'empty';
          continue;
        }
        audioBytes = download.bytes;
        break;
      } catch (e) {
        if (dlEntry.abortedByUser) {
          return { ok: false, code: 'ABORTED', err: '已中止语音转写请求' };
        }
        lastErr = (e && e.name === 'AbortError') ? 'timeout' : String((e && e.message) || e);
      } finally {
        if (timer) clearTimeout(timer);
        if (activeAiControllers.get(dlKey) === dlEntry) activeAiControllers.delete(dlKey);
      }
    }
    if (!audioBytes) {
      return interruption() || { ok: false, code: 'AUDIO_FETCH_FAILED', err: '获取音频失败：' + (lastErr || 'empty') };
    }
  } else if (msg && typeof msg.audioBase64 === 'string' && msg.audioBase64.trim()) {
    let encoded = msg.audioBase64.trim();
    if (encoded.startsWith('data:')) {
      const prefix = encoded.match(/^data:([^;,]*);base64,/i);
      if (!prefix || !isAudioTransferType(prefix[1].toLowerCase())) {
        return { ok: false, code: 'INVALID_AUDIO', err: '音频 Base64 类型无效' };
      }
      encoded = encoded.slice(prefix[0].length);
    }
    encoded = encoded.replace(/\s+/g, '');
    const baseLength = encoded.replace(/={1,2}$/, '').length;
    if (Math.floor(baseLength * 3 / 4) > MAX_STT_AUDIO_BYTES) {
      return { ok: false, code: 'AUDIO_TOO_LARGE', err: '音频文件超过 25MB 限制' };
    }
    if (baseLength % 4 === 1 || (encoded.length !== baseLength && encoded.length % 4 !== 0) ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
      return { ok: false, code: 'INVALID_AUDIO', err: '音频 Base64 内容为空或无效' };
    }
    try {
      audioBytes = base64ToBytes(encoded);
    } catch (e) {
      return { ok: false, code: 'INVALID_AUDIO', err: '音频 Base64 内容为空或无效' };
    }
  } else {
    return { ok: false, code: 'INVALID_AUDIO', err: '缺少有效的 audioUrl 或 audioBase64' };
  }

  const beforeUpload = interruption();
  if (beforeUpload) return beforeUpload;
  const audioMeta = detectSttAudioMeta(audioBytes);
  if (!audioMeta) return { ok: false, code: 'INVALID_AUDIO', err: '音频内容不是支持的语音格式' };
  const res = await requestAudioTranscription({
    cfg: check.cfg,
    mainEp: check.mainEp,
    sttEp: check.sttEp,
    audioBytes: audioBytes,
    mimeType: audioMeta.mimeType,
    fileName: audioMeta.fileName,
    audioFormat: audioMeta.format,
    timeoutMs: Math.min(30000, remainingMs()),
    reqId: reqId,
    tabId: tabId
  });
  const afterUpload = interruption();
  if (afterUpload) return afterUpload;
  if (!res.ok) {
    return { ok: false, code: res.code, err: res.err };
  }
  return {
    ok: true,
    transcript: res.text,
    model: res.model,
    latencyMs: res.latencyMs
  };
}

async function getBgAiServiceSignature(endpoint) {
  const bytes = new TextEncoder().encode(endpoint.chatUrl);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return 'svc:' + Array.from(digest, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
}

// 提示词相关配置的短哈希（不含明文），用于本地结果缓存的作用域判定：
// 只有模型 / 温度 / 自定义指令变化才失效，切换人设模式或 API Key 不再清空缓存
async function getPromptConfigHash(customPrompt) {
  try {
    const bytes = new TextEncoder().encode(String(customPrompt || ''));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return 'p:' + Array.from(digest.slice(0, 8), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  } catch (e) {
    return '';
  }
}

async function getApiKeyConfigHash(apiKey) {
  const s = String(apiKey || '').trim();
  if (!s) return '';
  try {
    const bytes = new TextEncoder().encode('uph-key-v1|' + s);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return 'k:' + Array.from(digest.slice(0, 8), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  } catch (e) {
    return '';
  }
}

function broadcastAiConfigChanged() {
  if (typeof chrome === 'undefined' || !chrome) return;
  if (chrome.tabs && typeof chrome.tabs.query === 'function' && typeof chrome.tabs.sendMessage === 'function') {
    try {
      const dispatch = function (tabs) {
        void (chrome.runtime && chrome.runtime.lastError);
        if (!Array.isArray(tabs)) return;
        for (let i = 0; i < tabs.length; i++) {
          const tid = tabs[i] && tabs[i].id;
          if (typeof tid === 'number' && tid >= 0) {
            try {
              const p = chrome.tabs.sendMessage(tid, { type: 'AI_CONFIG_CHANGED' }, function () {
                void (chrome.runtime && chrome.runtime.lastError);
              });
              if (p && typeof p.catch === 'function') p.catch(function () {});
            } catch (e2) { /* ignore */ }
          }
        }
      };
      const ret = chrome.tabs.query({ url: ['https://*.unipus.cn/*'] }, dispatch);
      if (ret && typeof ret.then === 'function') {
        ret.then(dispatch, function () {});
      }
    } catch (e) { /* ignore */ }
  }
  if (chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
    try {
      const ret = chrome.runtime.sendMessage(
        { type: 'AI_CONFIG_CHANGED' },
        function () {
          void (chrome.runtime && chrome.runtime.lastError);
        }
      );
      if (ret && typeof ret.catch === 'function') {
        ret.catch(function () {});
      }
    } catch (e) { /* ignore */ }
  }
}

function broadcastArchiveCleared(bucket, info, excludeTabId) {
  if (typeof chrome === 'undefined' || !chrome) return;
  if (!chrome.tabs || typeof chrome.tabs.query !== 'function' || typeof chrome.tabs.sendMessage !== 'function') return;
  const inf = (info && typeof info === 'object') ? info : {};
  const payload = {
    type: 'ARCHIVE_CLEARED',
    bucket: bucket,
    epoch: Number(inf.epoch) || 0,
    globalEpoch: Number(inf.globalEpoch) || 0,
    clearedAt: Number(inf.clearedAt) || 0,
    scopedClearedAt: (inf.scopedClearedAtMap && typeof inf.scopedClearedAtMap === 'object') ? inf.scopedClearedAtMap : {},
    scopedClearedEpoch: (inf.scopedClearedEpochMap && typeof inf.scopedClearedEpochMap === 'object') ? inf.scopedClearedEpochMap : {},
    clearScope: inf.appliedClearScope || null
  };
  try {
    let dispatched = false;
    const dispatch = function (tabs) {
      void (chrome.runtime && chrome.runtime.lastError);
      if (dispatched) return;
      dispatched = true;
      if (!Array.isArray(tabs)) return;
      for (let i = 0; i < tabs.length; i++) {
        const tid = tabs[i] && tabs[i].id;
        if (typeof tid !== 'number' || tid < 0) continue;
        if (typeof excludeTabId === 'number' && tid === excludeTabId) continue;
        try {
          const p = chrome.tabs.sendMessage(tid, payload, function () {
            void (chrome.runtime && chrome.runtime.lastError);
          });
          if (p && typeof p.catch === 'function') p.catch(function () {});
        } catch (e2) { /* ignore */ }
      }
    };
    const ret = chrome.tabs.query({ url: ['https://*.unipus.cn/*'] }, dispatch);
    if (ret && typeof ret.then === 'function') {
      ret.then(dispatch, function () {});
    }
  } catch (e) { /* ignore */ }
}

// 记录已知不支持 image_url 视觉输入的 serviceSig|model 组合，下次直接走纯文本避免多一次 400 往返
const VISION_UNSUPPORTED_CACHE_URL = 'https://unipus-helper.local/vision-unsupported';
const VISION_UNSUPPORTED_MAX_ITEMS = 32;
const visionUnsupportedCache = new Set();
let visionUnsupportedHydrated = false;
let visionUnsupportedHydratePromise = null;
let visionUnsupportedWriteChain = Promise.resolve();
let visionUnsupportedEpoch = 0;

function trimVisionUnsupportedToMax() {
  while (visionUnsupportedCache.size > VISION_UNSUPPORTED_MAX_ITEMS) {
    const oldest = visionUnsupportedCache.keys().next();
    if (oldest.done) break;
    visionUnsupportedCache.delete(oldest.value);
  }
}

async function ensureVisionUnsupportedHydrated() {
  if (visionUnsupportedHydrated) return;
  if (visionUnsupportedHydratePromise) {
    await visionUnsupportedHydratePromise;
    return;
  }
  const startEpoch = visionUnsupportedEpoch;
  visionUnsupportedHydratePromise = (async function () {
    if (typeof caches !== 'undefined' && caches && typeof caches.open === 'function') {
      try {
        await visionUnsupportedWriteChain;
        if (visionUnsupportedEpoch !== startEpoch) return;
        const cache = await caches.open(ONBOARD_CACHE_NAME);
        const resp = (cache && typeof cache.match === 'function')
          ? await cache.match(VISION_UNSUPPORTED_CACHE_URL)
          : undefined;
        if (visionUnsupportedEpoch !== startEpoch) return;
        if (resp) {
          const arr = await resp.json();
          if (visionUnsupportedEpoch !== startEpoch) return;
          if (Array.isArray(arr)) {
            for (let i = 0; i < arr.length; i++) {
              const item = typeof arr[i] === 'string' ? arr[i].trim() : '';
              if (!item) continue;
              if (visionUnsupportedCache.has(item)) {
                visionUnsupportedCache.delete(item);
              }
              visionUnsupportedCache.add(item);
            }
            trimVisionUnsupportedToMax();
          }
        }
      } catch (e) { /* Cache API 不可用或读取异常时静默降级纯内存 */ }
    }
    if (visionUnsupportedEpoch === startEpoch) {
      visionUnsupportedHydrated = true;
    }
  })();
  try {
    await visionUnsupportedHydratePromise;
  } finally {
    visionUnsupportedHydratePromise = null;
  }
}

function persistVisionUnsupportedCache() {
  if (typeof caches === 'undefined' || !caches || typeof caches.open !== 'function') {
    return Promise.resolve();
  }
  const snapshot = Array.from(visionUnsupportedCache);
  const epochAtQueue = visionUnsupportedEpoch;
  const runWrite = async function () {
    if (visionUnsupportedEpoch !== epochAtQueue) return;
    try {
      const cache = await caches.open(ONBOARD_CACHE_NAME);
      if (!cache || typeof cache.put !== 'function') return;
      await cache.put(
        VISION_UNSUPPORTED_CACHE_URL,
        new Response(JSON.stringify(snapshot), {
          headers: { 'Content-Type': 'application/json' }
        })
      );
    } catch (e) { /* Cache API 写入异常时保留纯内存缓存 */ }
  };
  visionUnsupportedWriteChain = visionUnsupportedWriteChain.then(runWrite, runWrite);
  return visionUnsupportedWriteChain;
}

function markVisionUnsupported(key) {
  const k = String(key || '').trim();
  if (!k) return;
  if (visionUnsupportedCache.has(k)) {
    visionUnsupportedCache.delete(k);
  }
  visionUnsupportedCache.add(k);
  trimVisionUnsupportedToMax();
  persistVisionUnsupportedCache();
}

async function clearVisionUnsupportedCache() {
  visionUnsupportedEpoch++;
  visionUnsupportedCache.clear();
  visionUnsupportedHydrated = true;
  if (typeof caches === 'undefined' || !caches || typeof caches.open !== 'function') {
    return;
  }
  const epochAtClear = visionUnsupportedEpoch;
  const runDelete = async function () {
    if (visionUnsupportedEpoch !== epochAtClear) return;
    try {
      const cache = await caches.open(ONBOARD_CACHE_NAME);
      if (cache && typeof cache.delete === 'function') {
        await cache.delete(VISION_UNSUPPORTED_CACHE_URL);
      }
    } catch (e) { /* 忽略视觉降级缓存删除异常 */ }
  };
  visionUnsupportedWriteChain = visionUnsupportedWriteChain.then(runDelete, runDelete);
  await visionUnsupportedWriteChain;
}

function isSingleImagePayloadError(status, errText) {
  if (status !== 400 && status !== 413 && status !== 422) return false;
  const msg = String(errText || '');
  return /(?:invalid.*image|image.*(?:too large|invalid|corrupt|malformed|cannot be decoded)|corrupt.*image|decode.*image|failed to decode.*image|unsupported image format|invalid base64.*image|image_url.*(?:invalid|malformed|unreachable|download))/i.test(msg);
}

function isVisionUnsupportedError(status, errText) {
  if (status !== 400 && status !== 422) return false;
  if (isSingleImagePayloadError(status, errText)) return false;
  const msg = String(errText || '');
  return /(?:does not support image|not support.*(?:image|vision|multimodal)|(?:multimodal|vision).*(?:not supported|unsupported|disabled|unavailable)|unknown variant [`'"]?image_url|content.*must be.*string|expected.*string.*content|image_url.*(?:not supported|unsupported|not allowed))/i.test(msg);
}

async function handleAiChat(msg, sender) {
  const startedAt = Date.now();
  const taskType = msg && typeof msg.taskType === 'string' ? msg.taskType.trim() : '';
  if (!Object.prototype.hasOwnProperty.call(AI_SYSTEM_PROMPTS, taskType)) {
    return { ok: false, code: 'INVALID_TASK', err: '不支持的 AI 任务类型' };
  }
  const data = await snapshotAiConfig();
  if (!msg.configStamp || String(msg.configStamp) !== String(data.stamp)) return aiConfigChanged();
  const check = await validateAiConfigForRequest(data.cfg);
  if (!check.ok) return check;

  const reqId = String(msg.reqId || '').trim();
  const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
  const startTabAbortSeq = getTabAbortSeq(tabId);
  const maxRetriesRaw = Number(msg.retryCount);
  const maxTransientRetries = Number.isFinite(maxRetriesRaw)
    ? Math.max(0, Math.min(3, Math.round(maxRetriesRaw)))
    : 1;
  const allowFallback = msg.allowFallback !== false;
  const requestDeadline = Math.min(startedAt + 48000 + maxTransientRetries * 15000,
    Number.isFinite(msg.requestDeadlineAt) ? msg.requestDeadlineAt : Infinity);
  const remainingMs = function () { return requestDeadline - Date.now(); };
  let safePayload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
  const actualSig = await getBgAiServiceSignature(check.ep);
  if (taskType === 'free_chat' && Array.isArray(safePayload.history) && safePayload.history.length > 0) {
    const metaRes = await loadArchiveMetaWithStatus('chat');
    let verifiedHist = [];
    if (metaRes && metaRes.ok) {
      const meta = metaRes.meta || { clearedAt: 0, scopedClearedAt: {} };
      const scopedMap = (meta.scopedClearedAt && typeof meta.scopedClearedAt === 'object') ? meta.scopedClearedAt : {};
      const scopedKeys = Object.keys(scopedMap);
      const payloadAcct = typeof safePayload.accountSig === 'string' ? safePayload.accountSig.trim() : '';
      verifiedHist = safePayload.history.filter(function (h) {
        if (!h || h.serviceSig !== actualSig) return false;
        const itemTs = getArchiveItemTime('chat', h);
        if (meta.clearedAt > 0 && (itemTs <= 0 || itemTs <= meta.clearedAt)) {
          return false;
        }
        const acct = String(h.accountSig || payloadAcct || '').trim();
        if (acct) {
          return !isItemClearedByScopedMeta('chat', { ts: itemTs, serviceSig: actualSig, accountSig: acct }, itemTs, scopedMap);
        }
        // 未携带任何 accountSig 时，保守按当前服务匹配所有作用域的清空记录
        for (let i = 0; i < scopedKeys.length; i++) {
          const sk = scopedKeys[i];
          let pair = null;
          try { pair = JSON.parse(sk); } catch (e) { pair = null; }
          const scopeSvc = Array.isArray(pair) ? String(pair[1] || '') : '';
          if (scopeSvc !== actualSig && scopeSvc !== '*') continue;
          const clearedTs = Number(scopedMap[sk]);
          if (Number.isFinite(clearedTs) && clearedTs > 0 && (itemTs <= 0 || itemTs <= clearedTs)) {
            return false;
          }
        }
        return true;
      });
    }
    safePayload = Object.assign({}, safePayload, {
      history: verifiedHist
    });
  }
  const personaInfo = resolvePersonaEnabled(check.cfg, check.ep);
  const visionKey = actualSig + '|' + String(check.cfg.model || '').trim().toLowerCase();
  const shotUrls = collectPayloadScreenshotUrls(taskType, safePayload);
  const redoShotUrl = getRedoReviewScreenshotUrl(taskType, safePayload);
  const hasGenericShotPayload = taskType === 'generic_exercise' && shotUrls.length > 0;
  const hasTaskShotPayload = !hasGenericShotPayload && shotUrls.length > 0;
  const hasRedoShotPayload = Boolean(redoShotUrl);
  const hasShotPayload = hasGenericShotPayload || hasTaskShotPayload || hasRedoShotPayload;
  // 关闭自动降级（allowFallback === false）时绝不读取 visionUnsupportedCache 或模型清单跳过视觉
  if (hasShotPayload && allowFallback) {
    await ensureVisionUnsupportedHydrated();
  }
  const skipKnownTextOnly = !hasGenericShotPayload && isKnownTextOnlyModel(check.cfg, personaInfo.modelInfo);
  let allowVision = hasShotPayload && (!allowFallback || (!visionUnsupportedCache.has(visionKey) && !skipKnownTextOnly));
  let visionFallback = hasShotPayload && allowFallback && !allowVision;
  let messages = buildAiMessages(taskType, safePayload, check.cfg.customPrompt, {
    isDeepSeek: Boolean(personaInfo.modelInfo.isDeepSeek),
    personaMode: personaInfo.personaMode,
    modelInfo: personaInfo.modelInfo,
    allowVision: allowVision
  });
  const callOnce = async function (msgs, params) {
    const remaining = remainingMs();
    if (remaining <= 0) return { ok: false, code: 'TIMEOUT', err: '本轮 AI 接口等待超时' };
    return await requestChatCompletions({
      cfg: check.cfg,
      ep: check.ep,
      messages: msgs,
      maxTokens: params.maxTokens,
      temperature: params.temperature,
      timeoutMs: Math.min(remaining, params.timeoutMs || 45000),
      configVersion: data.version,
      reqId: reqId,
      tabId: tabId
    });
  };
  const isTransientAiFailure = function (r) {
    if (!r || r.ok) return false;
    if (r.code === 'ABORTED' || r.code === 'CONFIG_CHANGED') return false;
    if (r.code === 'TIMEOUT' || r.code === 'NETWORK') return true;
    if (r.code === 'HTTP_ERROR') {
      const st = Number(r.status || 0);
      return st === 429 || st === 408 || st >= 500;
    }
    return false;
  };
  const waitRetryBackoff = async function (ms) {
    const step = 150;
    let left = ms;
    while (left > 0) {
      if (reqId && consumePendingAbortedReq(reqId, tabId)) return false;
      if (getTabAbortSeq(tabId) !== startTabAbortSeq) return false;
      if (data.version !== aiReqCfgVersion) return false;
      const chunk = Math.min(step, left);
      await new Promise(function (resolve) { setTimeout(resolve, chunk); });
      left -= chunk;
    }
    if (reqId && consumePendingAbortedReq(reqId, tabId)) return false;
    if (getTabAbortSeq(tabId) !== startTabAbortSeq) return false;
    return data.version === aiReqCfgVersion;
  };
  const redoAttemptNum = (safePayload && safePayload.redoFeedback && (taskType === 'objective_choice' || taskType === 'banked_cloze' || taskType === 'generic_exercise'))
    ? Math.max(1, Number(safePayload.redoFeedback.attempt) || 1)
    : 0;
  const effTemp = redoAttemptNum > 0
    ? Math.min(0.95, Math.max(Number(check.cfg.temperature) || 0, 0.55 + 0.15 * Math.min(2, redoAttemptNum - 1)))
    : check.cfg.temperature;
  const baseParams = { maxTokens: 2400, temperature: effTemp };
  // 初次调用、重试和降级共用同一个截止时间。
  const minRetryMs = 8000;
  let retryUsed = 0;
  const checkCancelled = function () {
    if (data.version !== aiReqCfgVersion) return aiConfigChanged();
    if ((reqId && consumePendingAbortedReq(reqId, tabId)) || getTabAbortSeq(tabId) !== startTabAbortSeq) {
      return { ok: false, code: 'ABORTED', err: '已中止 AI 请求', retryUsed: retryUsed };
    }
    return null;
  };

  const cancelledBeforeStart = checkCancelled();
  if (cancelledBeforeStart) return cancelledBeforeStart;
  let res = await callOnce(messages, baseParams);
  while (!res.ok && retryUsed < maxTransientRetries && isTransientAiFailure(res)) {
    const backoffMs = Math.min(4000, 1200 * Math.pow(2, retryUsed));
    if (remainingMs() < minRetryMs + backoffMs) break;
    const canContinue = await waitRetryBackoff(backoffMs);
    if (!canContinue) {
      res = (data.version !== aiReqCfgVersion)
        ? aiConfigChanged()
        : { ok: false, code: 'ABORTED', err: '已中止 AI 请求' };
      break;
    }
    if (remainingMs() < minRetryMs) break;
    retryUsed++;
    res = await callOnce(messages, baseParams);
  }
  const redoShotFallbackAllowed = hasRedoShotPayload && !hasGenericShotPayload && (isVisionUnsupportedError(res.status, res.err) || isSingleImagePayloadError(res.status, res.err));
  const taskShotFallbackAllowed = hasTaskShotPayload && (isVisionUnsupportedError(res.status, res.err) || isSingleImagePayloadError(res.status, res.err));
  const genericShotFallbackAllowed = hasGenericShotPayload && !isSingleImagePayloadError(res.status, res.err) && isVisionUnsupportedError(res.status, res.err);
  if (!res.ok && allowFallback && allowVision && remainingMs() >= minRetryMs &&
      (genericShotFallbackAllowed || taskShotFallbackAllowed || redoShotFallbackAllowed)) {
    const cancelledBeforeVision = checkCancelled();
    if (cancelledBeforeVision) return cancelledBeforeVision;
    // 当前模型不支持多模态 image_url：记住并无缝降级为纯文本重试一次（单张图片错误绝不写入）
    if (!isSingleImagePayloadError(res.status, res.err) && isVisionUnsupportedError(res.status, res.err)) {
      markVisionUnsupported(visionKey);
    }
    allowVision = false;
    visionFallback = true;
    messages = buildAiMessages(taskType, safePayload, check.cfg.customPrompt, {
      isDeepSeek: Boolean(personaInfo.modelInfo.isDeepSeek),
      personaMode: personaInfo.personaMode,
      modelInfo: personaInfo.modelInfo,
      allowVision: false
    });
    res = await callOnce(messages, {
      maxTokens: baseParams.maxTokens,
      temperature: baseParams.temperature,
      timeoutMs: remainingMs()
    });
  }
  if (!res.ok) {
    if (data.version !== aiReqCfgVersion) return aiConfigChanged();
    const failure = { ok: false, code: res.code, err: res.err, retryUsed: retryUsed };
    if (res.code === 'TIMEOUT') {
      const elapsed = (Math.max(0, Date.now() - startedAt) / 1000).toFixed(1);
      failure.attemptTimeoutMs = res.attemptTimeoutMs;
      failure.err = '接口等待 ' + elapsed + ' 秒后超时'
        + (res.attemptTimeoutMs ? '（最后一次请求限时 ' + Math.round(res.attemptTimeoutMs / 1000) + ' 秒）' : '');
    }
    return failure;
  }
  const cancelledAfterFirst = checkCancelled();
  if (cancelledAfterFirst) return cancelledAfterFirst;
  let extracted = extractChoiceText(res.data);
  let rawText = '';
  let structured = null;
  let completenessIssues = [];
  let didRepair = false;
  let isTruncated = extracted.finishReason === 'length';

  if (taskType === 'free_chat') {
    rawText = stripThinkTags(extracted.content).trim();
  } else {
    let parsed = parseAiStructuredOutput(extracted.content, taskType);
    rawText = parsed.rawText;
    structured = parsed.structured;
    isTruncated = extracted.finishReason === 'length' || !!parsed.truncatedJson;

    // 自动纠错重试：字段缺失、JSON 截断或答案不完整时，带着具体问题再请求一次（仅答题任务、仅一次）
    const missingKeys = (rawText && !hasExpectedTopKeys(structured, taskType)) ||
      (!!parsed.truncatedJson && !hasExpectedTopKeys(structured, taskType));
    completenessIssues = missingKeys ? [] : inspectAnswerCompleteness(structured, taskType, safePayload);
    if (!missingKeys && isTruncated) {
      completenessIssues.push(AI_TRUNCATED_ISSUE_TEXT);
    }
    const needsRepair = missingKeys || completenessIssues.length > 0;
    if (allowFallback && needsRepair && remainingMs() >= minRetryMs) {
      const cancelledBeforeRepair = checkCancelled();
      if (cancelledBeforeRepair) return cancelledBeforeRepair;
      const problemText = missingKeys
        ? (isTruncated
          ? '上一次回复被长度截断，JSON 未闭合或未能输出完整答案。请精简 reason 说明，避免多余铺垫。'
          : ('上一次回复缺少当前题型必需的顶层字段（' + (AI_TOP_KEYS_BY_TASK[taskType] || []).join(' / ') + '）。'))
        : ('上一次回复存在以下问题：\n- ' + completenessIssues.join('\n- '));
      const repairMsgs = messages.concat([
        {
          role: 'assistant',
          content: clipAiText(String(extracted.content || '').trim(), 6000) || '（无有效输出）'
        },
        {
          role: 'user',
          content: '【自动校验未通过】' + problemText
            + '\n\n请重新完整输出修正后的 JSON 对象：必须覆盖全部题目/空格/控件，字段名与结构保持不变，'
            + '不要解释、不要道歉、不要输出 Markdown 代码块，只输出一个合法 JSON 对象。'
        }
      ]);
      // 纠错使用本轮尚余的请求时间。
      const repairParams = {
        maxTokens: Math.min(4096, Math.round(baseParams.maxTokens * 1.3)),
        temperature: baseParams.temperature,
        timeoutMs: remainingMs()
      };
      const res2 = await callOnce(repairMsgs, repairParams);
      if (!res2.ok && (res2.code === 'ABORTED' || res2.code === 'CONFIG_CHANGED')) {
        if (data.version !== aiReqCfgVersion) return aiConfigChanged();
        return { ok: false, code: res2.code, err: res2.err, retryUsed: retryUsed };
      }
      const cancelledAfterRepair = checkCancelled();
      if (cancelledAfterRepair) return cancelledAfterRepair;
      if (res2.ok) {
        const extracted2 = extractChoiceText(res2.data);
        const parsed2 = parseAiStructuredOutput(extracted2.content, taskType);
        const repairTruncated = extracted2.finishReason === 'length' || !!parsed2.truncatedJson;
        const repairOk = Boolean(parsed2.structured && hasExpectedTopKeys(parsed2.structured, taskType) && !parsed2.truncatedJson);
        const repairIssues = repairOk ? inspectAnswerCompleteness(parsed2.structured, taskType, safePayload) : [];
        if (repairOk && repairTruncated) {
          repairIssues.push(AI_TRUNCATED_ISSUE_TEXT);
        }
        const firstScore = scoreStructuredCandidate(structured, taskType, safePayload, completenessIssues, isTruncated);
        const repairScore = scoreStructuredCandidate(parsed2.structured, taskType, safePayload, repairIssues, repairTruncated);

        let bestCandidate = null;
        if (repairOk && repairScore.valid) {
          bestCandidate = {
            res: res2,
            extracted: extracted2,
            rawText: parsed2.rawText,
            structured: parsed2.structured,
            issues: repairIssues,
            isTruncated: repairTruncated,
            score: repairScore,
            ok: true
          };
        }

        const mergeRes = (structured && parsed2.structured && !parsed2.truncatedJson)
          ? mergeStructuredRepairByQuestion(structured, parsed2.structured, taskType, safePayload)
          : null;
        if (mergeRes && mergeRes.structured && mergeRes.usedNewFromRepair && hasExpectedTopKeys(mergeRes.structured, taskType)) {
          const mergedIssues = inspectAnswerCompleteness(mergeRes.structured, taskType, safePayload)
            .concat(Array.isArray(mergeRes.conflicts) ? mergeRes.conflicts : []);
          const mergedTruncated = Boolean((mergeRes.usedFromFirst && isTruncated) || repairTruncated);
          if (mergedTruncated) {
            mergedIssues.push(AI_TRUNCATED_ISSUE_TEXT);
          }
          const mergedScore = scoreStructuredCandidate(mergeRes.structured, taskType, safePayload, mergedIssues, mergedTruncated);
          const mergedSameAsFirst = !missingKeys && structured && JSON.stringify(mergeRes.structured) === JSON.stringify(structured);
          const mergedSameAsRepair = repairOk && parsed2.structured && JSON.stringify(mergeRes.structured) === JSON.stringify(parsed2.structured);
          if (!mergedSameAsFirst && !mergedSameAsRepair && mergedScore.valid) {
            if (!bestCandidate || isBetterRepairCandidate(bestCandidate.score, mergedScore, false, true)) {
              bestCandidate = {
                res: repairOk ? res2 : res,
                extracted: repairOk ? extracted2 : extracted,
                rawText: JSON.stringify(mergeRes.structured),
                structured: mergeRes.structured,
                issues: mergedIssues,
                isTruncated: mergedTruncated,
                score: mergedScore,
                ok: true
              };
            }
          }
        }

        const better = bestCandidate
          ? isBetterRepairCandidate(firstScore, bestCandidate.score, missingKeys, bestCandidate.ok)
          : false;
        if (better) {
          res = bestCandidate.res;
          extracted = bestCandidate.extracted;
          rawText = bestCandidate.rawText;
          structured = bestCandidate.structured;
          completenessIssues = bestCandidate.issues;
          isTruncated = bestCandidate.isTruncated;
          didRepair = true;
        }
      }
    }

    if (isTruncated && !hasExpectedTopKeys(structured, taskType)) {
      return {
        ok: false,
        code: 'TRUNCATED',
        truncated: true,
        finishReason: extracted.finishReason || '',
        err: 'AI 输出被长度截断，未能生成完整合法的答案 JSON，请重试或换用支持更长输出的模型'
      };
    }
    if (rawText && !hasExpectedTopKeys(structured, taskType)) {
      return {
        ok: false,
        code: 'INVALID_RESPONSE',
        truncated: false,
        finishReason: extracted.finishReason || '',
        err: '模型回复缺少当前题型所需的字段，请重试'
      };
    }
    if (taskType === 'speaking_open' && structured && typeof structured.answer === 'string' && !isTruncated) {
      const budget = inferSpeakingWordBudget(safePayload);
      const trimmedAns = trimSpeakingAnswerToBudget(structured.answer, budget);
      if (trimmedAns && trimmedAns !== structured.answer) {
        structured = Object.assign({}, structured, { answer: trimmedAns });
      }
    }
  }
  if (!rawText && !structured) {
    if (isTruncated) {
      return {
        ok: false,
        code: 'TRUNCATED',
        truncated: true,
        finishReason: extracted.finishReason || '',
        err: 'AI 输出被长度截断（推理过程耗尽 token），未能产出最终答案，请换用常规对话模型或重试'
      };
    }
    return {
      ok: false,
      code: 'EMPTY_CONTENT',
      truncated: false,
      finishReason: extracted.finishReason || '',
      err: 'AI 未返回正文答案（仅返回思考片段或空内容），请重试或更换模型'
    };
  }
  const outRes = {
    ok: true,
    taskType: taskType,
    model: (res.data && res.data.model) || check.cfg.model,
    personaMode: personaInfo.personaMode,
    modelFamily: personaInfo.modelInfo.family,
    modelFamilyLabel: personaInfo.modelInfo.label,
    personaAvailable: personaInfo.personaAvailable,
    personaLoaded: personaInfo.personaLoaded,
    rawText: rawText,
    structured: structured,
    truncated: isTruncated,
    finishReason: extracted.finishReason || '',
    completenessIssues: completenessIssues,
    retryUsed: retryUsed,
    repaired: didRepair,
    visionUsed: allowVision,
    visionFallback: visionFallback,
    usage: res.usage !== undefined ? res.usage : extractUsageCacheStats(res.data),
    latencyMs: res.latencyMs
  };
  if (taskType === 'objective_choice' && structured) {
    outRes.verifiedAnswers = buildVerifiedAnswers(structured, taskType, safePayload);
  }
  return outRes;
}

// 严格对齐 manifest.json content_scripts.matches 声明的唯一 HTTPS 练习页面与顶层源
const UNIPUS_PRACTICE_URL_RE = /^https:\/\/ucontent\.unipus\.cn\/_utalk2_default\/pc\.html(?:[?#]|$)/i;
const UNIPUS_HTTPS_ORIGIN_RE = /^https:\/\/ucontent\.unipus\.cn$/i;

function isTrustedSenderIdentity(sender) {
  const runtimeId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id)
    ? String(chrome.runtime.id)
    : '';
  if (sender && sender.id && runtimeId && sender.id !== runtimeId) {
    return false;
  }
  return true;
}

function isTrustedUnipusUrlList(sender) {
  const senderUrl = (sender && sender.url) ? String(sender.url).trim() : '';
  const tabUrl = (sender && sender.tab && sender.tab.url) ? String(sender.tab.url).trim() : '';
  const originUrl = (sender && sender.origin) ? String(sender.origin).trim() : '';
  // 来源 URL 字段全缺失时必须 Fail-Closed 拒绝，且仅接受 HTTPS 协议下的 Unipus 练习页
  if (!senderUrl && !tabUrl) return false;
  if (senderUrl && !UNIPUS_PRACTICE_URL_RE.test(senderUrl)) return false;
  if (tabUrl && !UNIPUS_PRACTICE_URL_RE.test(tabUrl)) return false;
  if (originUrl && !UNIPUS_HTTPS_ORIGIN_RE.test(originUrl)) return false;
  return true;
}

function isTrustedPanelSender(sender) {
  // 仅接受扩展自身的页面（设置页 / 引导页）或运行在 Unipus 练习页顶层的内容脚本
  if (isExtensionSender(sender)) return true;
  return isTrustedSenderIdentity(sender) && isTrustedUnipusUrlList(sender);
}

function resolveCdpSenderTabId(sender) {
  if (!isTrustedSenderIdentity(sender)) {
    return { ok: false, err: 'forbidden-sender' };
  }
  if (!sender || !sender.tab || !Number.isInteger(sender.tab.id) || sender.tab.id < 0) {
    return { ok: false, err: 'no-tab' };
  }
  if (sender.frameId !== undefined && sender.frameId !== 0) {
    return { ok: false, err: 'forbidden-sender' };
  }
  if (!isTrustedUnipusUrlList(sender)) {
    return { ok: false, err: 'forbidden-sender' };
  }
  return { ok: true, tabId: sender.tab.id };
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || !msg.type) return false;

  if (msg.type === 'AI_ABORT') {
    if (!isTrustedSenderIdentity(sender)) {
      sendResponse({ ok: false, err: 'forbidden-sender' });
      return false;
    }
    const isExt = isExtensionSender(sender);
    if (!isExt && !isTrustedUnipusUrlList(sender)) {
      sendResponse({ ok: false, err: 'forbidden-sender' });
      return false;
    }
    const sTabId = (sender && sender.tab && typeof sender.tab.id === 'number') ? sender.tab.id : null;
    if (!String(msg.reqId || '').trim()) {
      sendResponse({ ok: true, aborted: 0 });
      return false;
    }
    const abortedCount = abortActiveAiRequests(String(msg.reqId || ''), sTabId, {
      allowAll: isExt && sTabId === null
    });
    sendResponse({ ok: true, aborted: abortedCount });
    return false;
  }

  const isCdpMsg = (
    msg.type === 'CDP_ATTACH' ||
    msg.type === 'CDP_DETACH' ||
    msg.type === 'CDP_CLICK' ||
    msg.type === 'CDP_POINTER' ||
    msg.type === 'CDP_KEY' ||
    msg.type === 'CDP_INSERT_TEXT' ||
    msg.type === 'CDP_AX_TREE' ||
    msg.type === 'CDP_SCREENSHOT' ||
    msg.type === 'EVAL'
  );
  let cdpTabId = null;
  if (isCdpMsg) {
    const cdpTarget = resolveCdpSenderTabId(sender);
    if (!cdpTarget.ok) {
      sendResponse({ ok: false, err: cdpTarget.err });
      return false;
    }
    cdpTabId = cdpTarget.tabId;
  }

  (async function () {
    try {

    if (msg.type === 'CDP_ATTACH') {
      const ok = await ensureAttach(cdpTabId);
      sendResponse({ ok: ok });
      return;
    }

    if (msg.type === 'CDP_DETACH') {
      await detach(cdpTabId);
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'CDP_CLICK') {
      const ok = await ensureAttach(cdpTabId);
      if (!ok) { sendResponse({ ok: false, err: 'attach-failed' }); return; }
      try {
        await clickAt(cdpTabId, msg.x, msg.y);
        sendResponse({ ok: true });
      } catch (e) {
        const emsg = String((e && e.message) || e);
        if (/not attached|no tab|target closed/i.test(emsg)) attachedTabs.delete(cdpTabId);
        sendResponse({ ok: false, err: emsg });
      }
      return;
    }

    if (msg.type === 'CDP_POINTER') {
      const ok = await ensureAttach(cdpTabId);
      if (!ok) { sendResponse({ ok: false, err: 'attach-failed' }); return; }
      try {
        await pointerAction(cdpTabId, msg);
        sendResponse({ ok: true });
      } catch (e) {
        const emsg = String((e && e.message) || e);
        if (/not attached|no tab|target closed/i.test(emsg)) attachedTabs.delete(cdpTabId);
        sendResponse({ ok: false, err: emsg });
      }
      return;
    }

    if (msg.type === 'CDP_KEY') {
      const ok = await ensureAttach(cdpTabId);
      if (!ok) { sendResponse({ ok: false, err: 'attach-failed' }); return; }
      try {
        await keyAction(cdpTabId, msg);
        sendResponse({ ok: true });
      } catch (e) {
        const emsg = String((e && e.message) || e);
        if (/not attached|no tab|target closed/i.test(emsg)) attachedTabs.delete(cdpTabId);
        sendResponse({ ok: false, err: emsg });
      }
      return;
    }

    if (msg.type === 'CDP_INSERT_TEXT') {
      const ok = await ensureAttach(cdpTabId);
      if (!ok) { sendResponse({ ok: false, err: 'attach-failed' }); return; }
      try {
        await insertTextAction(cdpTabId, msg.text);
        sendResponse({ ok: true });
      } catch (e) {
        const emsg = String((e && e.message) || e);
        if (/not attached|no tab|target closed/i.test(emsg)) attachedTabs.delete(cdpTabId);
        sendResponse({ ok: false, err: emsg });
      }
      return;
    }

    if (msg.type === 'CDP_AX_TREE') {
      const ok = await ensureAttach(cdpTabId);
      if (!ok) { sendResponse({ ok: false, err: 'attach-failed', nodes: [] }); return; }
      try {
        const nodes = await getCompactAxTree(cdpTabId, msg.containerHint);
        sendResponse({ ok: true, nodes: nodes });
      } catch (e) {
        const emsg = String((e && e.message) || e);
        if (/not attached|no tab|target closed/i.test(emsg)) attachedTabs.delete(cdpTabId);
        sendResponse({ ok: false, err: emsg, nodes: [] });
      }
      return;
    }

    if (msg.type === 'CDP_SCREENSHOT') {
      const ok = await ensureAttach(cdpTabId);
      if (!ok) { sendResponse({ ok: false, err: 'attach-failed', dataUrl: '' }); return; }
      try {
        const dataUrl = await capturePageScreenshot(cdpTabId, msg.clip);
        sendResponse({ ok: !!dataUrl, dataUrl: dataUrl });
      } catch (e) {
        const emsg = String((e && e.message) || e);
        if (/not attached|no tab|target closed/i.test(emsg)) attachedTabs.delete(cdpTabId);
        sendResponse({ ok: false, err: emsg, dataUrl: '' });
      }
      return;
    }

    if (msg.type === 'LOAD_ARCHIVE_DATA') {
      if (!resolveCdpSenderTabId(sender).ok) {
        sendResponse({ ok: false, err: 'forbidden-sender', items: [] });
        return;
      }
      const bucket = String(msg.bucket || '').trim();
      if (!ARCHIVE_BUCKET_SPEC[bucket]) {
        sendResponse({ ok: false, err: 'invalid-bucket', items: [] });
        return;
      }
      const snap = await loadArchiveSnapshotWithStatus(bucket);
      if (!snap.ok) {
        sendResponse({
          ok: false,
          code: 'ARCHIVE_READ_FAILED',
          err: snap.err || 'archive-read-failed',
          items: []
        });
        return;
      }
      sendResponse({
        ok: true,
        items: snap.items,
        epoch: snap.meta.epoch,
        clearedAt: snap.meta.clearedAt,
        scopedClearedAt: snap.meta.scopedClearedAt
      });
      return;
    }

    if (msg.type === 'SAVE_ARCHIVE_DATA') {
      if (!resolveCdpSenderTabId(sender).ok) {
        sendResponse({ ok: false, err: 'forbidden-sender' });
        return;
      }
      const bucket = String(msg.bucket || '').trim();
      if (!ARCHIVE_BUCKET_SPEC[bucket]) {
        sendResponse({ ok: false, err: 'invalid-bucket' });
        return;
      }
      const rSave = await saveArchiveBucket(bucket, msg.items, {
        clear: msg.clear === true,
        epoch: msg.epoch,
        clearScope: (msg.clearScope && typeof msg.clearScope === 'object') ? msg.clearScope : null
      });
      if (msg.clear === true && rSave && rSave.ok) {
        const senderTabId = (sender && sender.tab && typeof sender.tab.id === 'number') ? sender.tab.id : null;
        broadcastArchiveCleared(bucket, rSave, senderTabId);
      }
      sendResponse(rSave);
      return;
    }

    if (msg.type === 'GET_SUBMIT_RECEIPT') {
      const receiptTarget = resolveCdpSenderTabId(sender);
      if (!receiptTarget.ok) {
        sendResponse({ ok: false, err: 'forbidden-sender', receipts: [] });
        return;
      }
      const since = Number(msg.t) || 0;
      const list = submitReceiptsByTab.get(receiptTarget.tabId) || [];
      const matched = [];
      for (let i = 0; i < list.length; i++) {
        if (list[i].t >= since) matched.push(list[i]);
      }
      const pending = [];
      for (const [requestId, start] of submitRequestStarts) {
        if (start.tabId !== receiptTarget.tabId || start.startedAt < since) continue;
        if (start.receiptKind !== 'submit' && !(msg.includeSaves && start.receiptKind === 'save')) continue;
        const item = { startedAt: start.startedAt, urlPathAndQuery: start.urlPathAndQuery };
        if (msg.includeSaves) item.requestId = requestId;
        pending.push(item);
      }
      sendResponse({ ok: true, receipts: matched, pending: pending });
      return;
    }

    if (msg.type === 'EVAL') {
      const ok = await ensureAttach(cdpTabId);
      if (!ok) { sendResponse({ ok: false, err: 'attach-failed' }); return; }
      try {
        const r = await chromeDebuggerCall('sendCommand', [{ tabId: cdpTabId }, 'Runtime.evaluate', {
          expression: msg.expr,
          returnByValue: true,
          awaitPromise: true
        }]);
        const val = r && r.result && (r.result.value !== undefined ? r.result.value : null);
        sendResponse({ ok: !!(r && r.result && !r.exceptionDetails), value: val, desc: (r && r.result && r.result.description) || (r && r.exceptionDetails && r.exceptionDetails.text) || '' });
      } catch (e) {
        const emsg = String((e && e.message) || e);
        if (/not attached|no tab|target closed/i.test(emsg)) attachedTabs.delete(cdpTabId);
        sendResponse({ ok: false, err: emsg });
      }
      return;
    }

    if (msg.type === 'GET_MEDIA_SINCE') {
      const mediaTarget = resolveCdpSenderTabId(sender);
      if (!mediaTarget.ok) {
        sendResponse({ ok: false, err: 'forbidden-sender' });
        return;
      }
      const since = Number(msg.t) || 0;
      const urls = [];
      const seen = new Set();
      const collect = function (list) {
        for (let i = 0; i < list.length; i++) {
          const it = list[i];
          if (it.t >= since && !seen.has(it.url)) {
            seen.add(it.url);
            urls.push(it.url);
          }
        }
      };
      collect(mediaByTab.get(mediaTarget.tabId) || []);
      sendResponse({ ok: true, urls: urls });
      return;
    }

    if (msg.type === 'TTS' || msg.type === 'TTS_ABORT') {
      const target = resolveCdpSenderTabId(sender);
      const reqId = String(msg.reqId || '').trim();
      if (!target.ok || !reqId || reqId.length > 100) {
        sendResponse({ ok: false, err: 'invalid-tts-request' });
        return;
      }
      const key = target.tabId + ':' + reqId;
      if (msg.type === 'TTS_ABORT') {
        const controller = activeTtsControllers.get(key);
        if (controller) controller.abort();
        sendResponse({ ok: true });
        return;
      }
      if (activeTtsControllers.has(key)) {
        sendResponse({ ok: false, err: 'duplicate-tts-request' });
        return;
      }
      const controller = new AbortController();
      activeTtsControllers.set(key, controller);
      try {
        const useClone = isVoiceCloneId(msg.voice);
        const b64 = useClone
          ? await bailianCloneTTSWithRetry(msg.text, msg.voice, controller.signal)
          : await edgeTTSWithRetry(msg.text, msg.voice, msg.rate, msg.pitch, controller.signal);
        sendResponse({ ok: true, b64: b64, provider: useClone ? 'bailian_clone' : 'edge' });
      } catch (e) {
        sendResponse({ ok: false, err: controller.signal.aborted ? '已中止语音合成' : String((e && e.message) || e) });
      } finally {
        activeTtsControllers.delete(key);
      }
      return;
    }

    if (msg.type === 'GET_AUDIO' || msg.type === 'GET_AUDIO_ABORT') {
      const target = resolveCdpSenderTabId(sender);
      if (!target.ok) {
        sendResponse({ ok: false, err: 'forbidden-sender' });
        return;
      }
      const reqId = msg.reqId == null ? '' : String(msg.reqId);
      if ((reqId && !/^[\w.-]{1,100}$/.test(reqId)) || (msg.type === 'GET_AUDIO_ABORT' && !reqId)) {
        sendResponse({ ok: false, err: 'invalid-audio-request' });
        return;
      }
      const key = target.tabId + ':' + (reqId || 'legacy:' + (++legacyOriginalAudioRequestSeq));
      if (msg.type === 'GET_AUDIO_ABORT') {
        activeOriginalAudioControllers.get(key)?.abort();
        sendResponse({ ok: true });
        return;
      }
      if (!isAllowedAudioUrl(msg.url)) {
        sendResponse({ ok: false, err: 'blocked-host' });
        return;
      }
      if (activeOriginalAudioControllers.has(key)) {
        sendResponse({ ok: false, err: 'duplicate-audio-request' });
        return;
      }
      const request = new AbortController();
      activeOriginalAudioControllers.set(key, request);
      let last = '';
      try {
        for (const credentials of ['include', 'omit']) {
          if (request.signal.aborted) break;
          const ac = new AbortController();
          const abortAttempt = function () { ac.abort(); };
          request.signal.addEventListener('abort', abortAttempt, { once: true });
          const timer = setTimeout(abortAttempt, 15000);
          try {
            const response = await fetch(msg.url, { credentials, redirect: 'manual', signal: ac.signal });
            if (ac.signal.aborted) {
              discardSttAudioResponse(response);
              last = 'timeout';
              continue;
            }
            if (isMediaRedirectResponse(response) || response.redirected) {
              discardSttAudioResponse(response);
              sendResponse({ ok: false, err: 'audio-redirect' });
              return;
            }
            if (response.url && !isAllowedAudioUrl(response.url)) {
              discardSttAudioResponse(response);
              sendResponse({ ok: false, err: 'blocked-host' });
              return;
            }
            if (!response.ok) {
              discardSttAudioResponse(response);
              last = 'http-' + response.status;
              continue;
            }
            if (!isAudioTransferType(readResponseMediaType(response))) {
              discardSttAudioResponse(response);
              sendResponse({ ok: false, err: 'invalid-audio' });
              return;
            }
            const download = await readAudioTransferStream(response, ac.signal);
            if (ac.signal.aborted) {
              last = 'timeout';
              continue;
            }
            if (!download.ok) {
              sendResponse({ ok: false, err: download.code === 'AUDIO_TOO_LARGE' ? 'audio-too-large' : 'invalid-audio' });
              return;
            }
            if (!detectSttAudioMeta(download.bytes)) {
              sendResponse({ ok: false, err: 'invalid-audio' });
              return;
            }
            sendResponse({ ok: true, b64: toBase64(download.bytes) });
            return;
          } catch (e) {
            last = ac.signal.aborted || (e && e.name === 'AbortError') ? 'timeout' : 'network-error';
          } finally {
            clearTimeout(timer);
            request.signal.removeEventListener('abort', abortAttempt);
          }
        }
        sendResponse({ ok: false, err: request.signal.aborted ? 'audio-aborted' : (last || 'network-error') });
      } finally {
        activeOriginalAudioControllers.delete(key);
      }
      return;
    }

    // 引导状态 / 主题 / 打开设置 / 配置快照：仅允许扩展页面或 Unipus 练习页发送
    if (msg.type === 'GET_ONBOARD_STATE' || msg.type === 'SET_ONBOARD_STATE' ||
        msg.type === 'GET_THEME_PREF' || msg.type === 'SET_THEME_PREF' ||
        msg.type === 'OPEN_AI_SETTINGS' || msg.type === 'GET_AI_CONFIG' ||
        msg.type === 'OPEN_VOICE_CLONE' || msg.type === 'GET_VOICE_CLONE_CONFIG') {
      if (!isTrustedPanelSender(sender)) {
        sendResponse({ ok: false, err: 'forbidden-sender' });
        return;
      }
    }

    if (msg.type === 'OPEN_VOICE_CLONE') {
      const res = await openVoiceClonePage();
      sendResponse(res);
      return;
    }

    if (msg.type === 'GET_VOICE_CLONE_FREE_QUOTA') {
      const pageUrl = 'chrome-extension://' + chrome.runtime.id + '/ai-settings.html';
      if (!isExtensionSender(sender) || String(sender.url || '').split(/[?#]/, 1)[0] !== pageUrl) {
        sendResponse({ ok: false, code: 'FORBIDDEN' });
        return;
      }
      sendResponse(await getVoiceCloneFreeQuota(msg));
      return;
    }

    if (msg.type === 'GET_VOICE_CLONE_CONFIG') {
      const result = await readVoiceCloneConfig();
      if (!result.ok) {
        sendResponse({ ok: false, code: 'CONFIG_READ_FAILED', err: '无法读取声音克隆配置，请重试' });
        return;
      }
      sendResponse(await buildPublicVoiceCloneConfig(result.cfg, isExtensionSender(sender)));
      return;
    }

    // 课程页仅允许「停用克隆音色、切回免费 Edge」，绝不允许单方面开启或切换付费克隆音色
    if (msg.type === 'CLEAR_VOICE_CLONE_ACTIVE') {
      if (!resolveCdpSenderTabId(sender).ok) {
        sendResponse({ ok: false, err: 'forbidden-sender' });
        return;
      }
      const saved = await saveVoiceCloneConfig({ activeVoiceId: '' }, false);
      if (saved && saved.ok === false) {
        sendResponse(saved);
        return;
      }
      broadcastVoiceCloneConfigChanged();
      sendResponse(await buildPublicVoiceCloneConfig(saved, false));
      return;
    }

    if (msg.type === 'SET_VOICE_CLONE_CONFIG') {
      if (!isExtensionSender(sender)) {
        sendResponse({ ok: false, err: 'forbidden-sender' });
        return;
      }
      const rawPatch = (msg.config && typeof msg.config === 'object') ? msg.config : msg;
      const shouldClear = !!(msg.clear || msg.clearAll || rawPatch.clear || rawPatch.clearAll);
      const saved = await saveVoiceCloneConfig(rawPatch, shouldClear);
      if (saved && saved.ok === false) {
        sendResponse(saved);
        return;
      }
      const removedVoice = !shouldClear && typeof rawPatch.deleteVoiceId === 'string' && isVoiceCloneId(rawPatch.deleteVoiceId)
        ? { id: rawPatch.deleteVoiceId.trim(), regionId: saved.regionId, workspaceId: saved.workspaceId }
        : null;
      const clearedTarget = rawPatch.clearKey === true && !shouldClear
        ? { regionId: saved.regionId, workspaceId: saved.workspaceId }
        : null;
      broadcastVoiceCloneConfigChanged({ removedVoice: removedVoice, clearedTarget: clearedTarget });
      sendResponse(await buildPublicVoiceCloneConfig(saved, true));
      return;
    }

    if (msg.type === 'VOICE_CLONE_API') {
      if (!isExtensionSender(sender)) {
        sendResponse({ ok: false, err: 'forbidden-sender' });
        return;
      }
      const res = await handleVoiceCloneApi(msg);
      sendResponse(res);
      return;
    }

    if (msg.type === 'GET_ONBOARD_STATE') {
      const st = await loadOnboardState();
      sendResponse({ ok: true, ack: st.ack, guide: st.guide });
      return;
    }

    if (msg.type === 'SET_ONBOARD_STATE') {
      const st = await saveOnboardState({ ack: msg.ack, guide: msg.guide });
      sendResponse(st);
      return;
    }

    if (msg.type === 'GET_THEME_PREF') {
      const theme = await loadThemePref();
      sendResponse({ ok: true, theme: theme });
      return;
    }

    if (msg.type === 'SET_THEME_PREF') {
      const theme = await saveThemePref(msg.theme);
      broadcastThemePrefChanged(theme);
      sendResponse({ ok: true, theme: theme });
      return;
    }

    if (msg.type === 'OPEN_AI_SETTINGS') {
      const res = await openAiSettingsPage();
      sendResponse(res);
      return;
    }

    if (msg.type === 'GET_AI_CONFIG') {
      const data = await snapshotAiConfig();
      const isExt = isExtensionSender(sender);
      const allowSecret = isExt && msg.includeSecret === true;
      sendResponse(await buildPublicAiConfig(data.cfg, allowSecret, data.stamp, isExt));
      return;
    }

    if (msg.type === 'SET_AI_PERSONA_MODE') {
      // 面板内「大肥鱼模式」开关：仅允许 Unipus 练习页顶层内容脚本修改 personaMode 单个字段
      if (!resolveCdpSenderTabId(sender).ok) {
        sendResponse({ ok: false, err: 'forbidden-sender' });
        return;
      }
      const mode = String(msg.personaMode || '').trim().toLowerCase();
      if (mode !== 'auto' && mode !== 'on' && mode !== 'off') {
        sendResponse({ ok: false, err: 'invalid-persona-mode' });
        return;
      }
      if (mode === 'on') {
        // 硬门槛：当前接入模型必须被识别为 DeepSeek，否则拒绝开启（防止绕过前端禁用）
        const cur = await snapshotAiConfig();
        const curEp = cur.cfg.baseUrl ? normalizeAiEndpoint(cur.cfg.baseUrl) : null;
        if (!resolvePersonaEnabled(cur.cfg, curEp && curEp.ok ? curEp : null).personaAvailable) {
          sendResponse({ ok: false, code: 'PERSONA_UNAVAILABLE', err: '大肥鱼模式仅支持 DeepSeek 模型，当前接入模型不是 DeepSeek' });
          return;
        }
      }
      const saved = await saveAiConfig({ personaMode: mode }, false);
      if (saved && saved.ok === false) {
        sendResponse(saved);
        return;
      }
      broadcastAiConfigChanged();
      const data = await snapshotAiConfig();
      sendResponse(await buildPublicAiConfig(data.cfg, false, data.stamp));
      return;
    }

    if (msg.type === 'SET_AI_CONFIG') {
      if (!isExtensionSender(sender)) {
        sendResponse({ ok: false, err: 'forbidden' });
        return;
      }
      const rawPatch = (msg.config && typeof msg.config === 'object') ? msg.config : msg;
      const shouldClear = !!(msg.clear || msg.clearAll || rawPatch.clear || rawPatch.clearAll);
      const patch = (msg.expectedRevision !== undefined && rawPatch && typeof rawPatch === 'object' && rawPatch.expectedRevision === undefined)
        ? Object.assign({}, rawPatch, { expectedRevision: msg.expectedRevision })
        : rawPatch;
      const saved = await saveAiConfig(patch, shouldClear);
      if (saved && saved.ok === false) {
        if (shouldClear && saved._cacheClearFailed) {
          sendResponse({
            ok: false,
            code: 'CACHE_CLEAR_FAILED',
            err: saved.err || ('清空持久化配置缓存失败：' + (saved._cacheClearErr || '无法删除缓存记录'))
          });
          return;
        }
        sendResponse(saved);
        return;
      }
      broadcastAiConfigChanged();
      sendResponse(await buildPublicAiConfig(saved, false, undefined, true));
      return;
    }

    if (msg.type === 'AI_TEST' || msg.type === 'TEST_AI_CONFIG') {
      if (!isExtensionSender(sender)) {
        sendResponse({ ok: false, err: 'forbidden-sender' });
        return;
      }
      const res = await handleAiTest(msg, sender);
      sendResponse(res);
      return;
    }

    if (msg.type === 'AI_STT_TEST') {
      if (!isExtensionSender(sender)) {
        sendResponse({ ok: false, err: 'forbidden-sender' });
        return;
      }
      const res = await handleAiSttTest(msg, sender);
      sendResponse(res);
      return;
    }

    if (msg.type === 'TRANSCRIBE_AUDIO') {
      const sttTarget = resolveCdpSenderTabId(sender);
      if (!sttTarget.ok) {
        sendResponse({ ok: false, err: sttTarget.err });
        return;
      }
      const res = await handleTranscribeAudio(msg, sender, sttTarget.tabId);
      sendResponse(res);
      return;
    }

    if (msg.type === 'AI_CHAT' || msg.type === 'AI_ASSIST') {
      if (!resolveCdpSenderTabId(sender).ok) {
        sendResponse({ ok: false, err: 'forbidden-sender' });
        return;
      }
      const res = await handleAiChat(msg, sender);
      sendResponse(res);
      return;
    }

    sendResponse({ ok: false, err: 'unknown' });

    } catch (e) {
      try { sendResponse({ ok: false, err: 'bg: ' + String((e && e.message) || e) }); } catch (e2) { /* ignore */ }
    }
  })();

  return true; // 异步 sendResponse
});
