(function () {
  'use strict';

  const PRESETS = {
    deepseek: {
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-flash'
    },
    openai: {
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini'
    },
    qwen: {
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'qwen-plus'
    },
    kimi: {
      baseUrl: 'https://api.moonshot.cn/v1',
      model: 'moonshot-v1-8k'
    },
    zhipu: {
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      model: 'glm-4-flash'
    },
    ollama: {
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b'
    }
  };

  const DEFAULT_PROTECTED_HOSTS = [
    'unipus.cn',
    'speech.platform.bing.com',
    'qiniup.com'
  ];

  const THEME_STORAGE_KEY = 'unipusHelperTheme';

  const isEmbedded = (function () {
    try {
      return typeof location !== 'undefined' &&
        typeof URLSearchParams === 'function' &&
        new URLSearchParams(location.search || '').get('embedded') === '1';
    } catch (e) {
      return false;
    }
  })();
  if (isEmbedded && typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.classList.add('is-embedded');
  }

  function notifyParentEmbedded(payload) {
    if (!isEmbedded || typeof window === 'undefined' || !window.parent || window.parent === window) return;
    try {
      window.parent.postMessage(
        Object.assign({ source: 'unipus-helper-ai-settings' }, payload || {}),
        'https://ucontent.unipus.cn'
      );
    } catch (e) { /* ignore */ }
  }

  function getSystemScheme() {
    try {
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      }
    } catch (e) { /* ignore */ }
    return 'light';
  }

  function readLocalThemePref() {
    try {
      if (typeof localStorage !== 'undefined') {
        const v = localStorage.getItem(THEME_STORAGE_KEY);
        if (v === 'light' || v === 'dark') return v;
      }
    } catch (e) { /* ignore */ }
    return 'auto';
  }

  function writeLocalThemePref(theme) {
    try {
      if (typeof localStorage !== 'undefined') {
        if (theme === 'light' || theme === 'dark') {
          localStorage.setItem(THEME_STORAGE_KEY, theme);
        } else {
          localStorage.removeItem(THEME_STORAGE_KEY);
        }
      }
    } catch (e) { /* ignore */ }
  }

  function getEffectiveTheme() {
    try {
      const dt = (typeof document !== 'undefined' && document.documentElement)
        ? document.documentElement.dataset.theme
        : '';
      if (dt === 'dark' || dt === 'light') return dt;
    } catch (e) { /* ignore */ }
    return getSystemScheme();
  }

  function syncThemeToggleBtn(toggleBtn) {
    if (!toggleBtn) return;
    const isDark = getEffectiveTheme() === 'dark';
    toggleBtn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    toggleBtn.title = isDark ? '当前为深色外观，点击切换浅色' : '当前为浅色外观，点击切换深色';
  }

  function applyThemeState(pref, toggleBtn) {
    const normalized = (pref === 'light' || pref === 'dark') ? pref : 'auto';
    try {
      if (typeof document !== 'undefined' && document.documentElement) {
        if (normalized === 'auto') {
          delete document.documentElement.dataset.theme;
        } else {
          document.documentElement.dataset.theme = normalized;
        }
      }
    } catch (e) { /* ignore */ }
    syncThemeToggleBtn(toggleBtn);
    return normalized;
  }

  applyThemeState(readLocalThemePref(), null);

  function sendRuntimeMessage(payload, timeoutMs) {
    const ms = timeoutMs || 5000;
    return new Promise(function (resolve) {
      if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
        resolve(null);
        return;
      }
      let settled = false;
      const timer = setTimeout(function () {
        if (!settled) {
          settled = true;
          resolve({ ok: false, code: 'TIMEOUT', err: '后台通信超时' });
        }
      }, ms);
      try {
        chrome.runtime.sendMessage(payload, function (res) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const le = chrome.runtime.lastError;
          if (le && !res) {
            resolve({ ok: false, err: le.message || '后台通信失败' });
            return;
          }
          resolve(res || null);
        });
      } catch (e) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, err: String((e && e.message) || e) });
        }
      }
    });
  }

  function fillVersionBadge(badgeEl) {
    if (!badgeEl) return;
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getManifest === 'function') {
        const mf = chrome.runtime.getManifest();
        if (mf && mf.version) {
          badgeEl.textContent = 'v' + mf.version;
          return;
        }
      }
    } catch (e) { /* ignore */ }
    if (!badgeEl.textContent) {
      badgeEl.textContent = 'v3.5.12';
    }
  }

  function normalizeEndpointClient(baseUrl) {
    const raw = String(baseUrl || '').trim();
    if (!raw) {
      return { ok: false, empty: true, err: '请先填写接口地址 (Base URL)' };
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
      originPattern: originPattern,
      fallbackOriginPattern: originPattern,
      exactOrigin: exactOrigin,
      isLocal: isLocal
    };
  }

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

  function normalizePersonaModeClient(val, fallback) {
    const fb = (fallback === 'on' || fallback === 'off' || fallback === 'auto') ? fallback : 'auto';
    if (typeof val !== 'string') return fb;
    const s = val.trim().toLowerCase();
    return (s === 'auto' || s === 'on' || s === 'off') ? s : fb;
  }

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

  // 与 background.js detectAiModelFamily 保持 100% 口径一致
  function detectAiModelFamilyClient(cfg, ep) {
    const c = (cfg && typeof cfg === 'object') ? cfg : {};
    const e = (ep && typeof ep === 'object') ? ep : {};
    const model = String(c.model || '').trim();
    const provider = String(c.provider || '').trim().toLowerCase();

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

  function resolvePersonaStateClient(cfg, ep) {
    const modelInfo = detectAiModelFamilyClient(cfg, ep);
    const personaMode = normalizePersonaModeClient(cfg && cfg.personaMode, 'auto');
    // 与 background.js resolvePersonaEnabled 保持同一硬门槛：非 DeepSeek 一律不可用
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

  function isProtectedOriginPattern(pattern) {
    if (!pattern) return true;
    const s = String(pattern).toLowerCase();
    for (let i = 0; i < DEFAULT_PROTECTED_HOSTS.length; i++) {
      const h = DEFAULT_PROTECTED_HOSTS[i];
      if (s.indexOf('://' + h + '/') >= 0 || s.indexOf('.' + h + '/') >= 0 || s.indexOf('://*.' + h + '/') >= 0) {
        return true;
      }
    }
    return false;
  }

  function callPermissionApi(methodName, pattern) {
    return new Promise(function (resolve) {
      if (typeof chrome === 'undefined' || !chrome.permissions || typeof chrome.permissions[methodName] !== 'function') {
        resolve({ supported: false, ok: methodName !== 'remove' });
        return;
      }
      let settled = false;
      const done = function (res, failed) {
        if (settled) return;
        settled = true;
        resolve({ supported: true, ok: !!res, failed: !!failed });
      };
      try {
        const ret = chrome.permissions[methodName]({ origins: [pattern] }, function (res) {
          const le = chrome.runtime && chrome.runtime.lastError;
          if (le) {
            done(false, true);
            return;
          }
          done(res, false);
        });
        if (ret && typeof ret.then === 'function') {
          ret.then(function (res) {
            done(res, false);
          }, function () {
            done(false, true);
          });
        }
      } catch (e) {
        done(false, true);
      }
    });
  }

  async function containsHostPermission(ep) {
    if (!ep || !ep.ok || !ep.originPattern) return false;
    const res = await callPermissionApi('contains', ep.originPattern);
    if (!res.supported) return true;
    return res.ok;
  }

  let lastPermErrMsg = '';

  function requestHostPermission(ep) {
    lastPermErrMsg = '';
    // 直接在同步点击调用链上触发 permissions.request，保留浏览器用户手势上下文
    return new Promise(function (resolve) {
      if (!ep || !ep.ok || !ep.originPattern) {
        resolve(false);
        return;
      }
      if (typeof chrome === 'undefined' || !chrome.permissions || typeof chrome.permissions.request !== 'function') {
        resolve(true);
        return;
      }
      let settled = false;
      const done = function (granted, errMsg) {
        if (settled) return;
        settled = true;
        if (!granted && errMsg) {
          lastPermErrMsg = String(errMsg).trim();
        }
        resolve(!!granted);
      };
      try {
        const ret = chrome.permissions.request({ origins: [ep.originPattern] }, function (res) {
          const le = chrome.runtime && chrome.runtime.lastError;
          if (le) {
            done(false, le.message || String(le));
            return;
          }
          done(!!res);
        });
        if (ret && typeof ret.then === 'function') {
          ret.then(function (res) {
            done(!!res);
          }, function (err) {
            done(false, (err && err.message) || String(err || ''));
          });
        }
      } catch (e) {
        done(false, (e && e.message) || String(e || ''));
      }
    });
  }

  function formatPermDeniedStatus(originPattern, actionDesc) {
    const base = '未获得目标域名授权（' + originPattern + '），' + actionDesc + '。';
    if (lastPermErrMsg) {
      return base + '\n授权异常：' + lastPermErrMsg + '。请检查 Edge 扩展详情页的「站点访问权限」设置后重试。';
    }
    return base + '如未弹出授权提示，请检查 Edge 扩展详情页的「站点访问权限」设置。';
  }

  function getAllGrantedOrigins() {
    return new Promise(function (resolve) {
      if (typeof chrome === 'undefined' || !chrome.permissions || typeof chrome.permissions.getAll !== 'function') {
        resolve({ ok: false, origins: [], err: '当前环境不支持读取已授权域名列表' });
        return;
      }
      let settled = false;
      const done = function (perms, failed, errMsg) {
        if (settled) return;
        settled = true;
        if (failed || !perms || !Array.isArray(perms.origins)) {
          resolve({ ok: false, origins: [], err: errMsg || '读取已授权域名列表失败' });
          return;
        }
        resolve({ ok: true, origins: perms.origins.slice(), err: '' });
      };
      try {
        const ret = chrome.permissions.getAll(function (perms) {
          const le = chrome.runtime && chrome.runtime.lastError;
          if (le) {
            done(null, true, le.message || '读取已授权域名列表失败');
            return;
          }
          done(perms, false, '');
        });
        if (ret && typeof ret.then === 'function') {
          ret.then(function (perms) {
            done(perms, false, '');
          }, function (err) {
            done(null, true, String((err && err.message) || err || '读取已授权域名列表失败'));
          });
        }
      } catch (e) {
        done(null, true, String((e && e.message) || e || '读取已授权域名列表失败'));
      }
    });
  }

  async function removeHostPermissions(patterns) {
    const uniq = [];
    const seen = new Set();
    for (let i = 0; i < patterns.length; i++) {
      const p = patterns[i];
      if (!p || seen.has(p) || isProtectedOriginPattern(p)) continue;
      seen.add(p);
      uniq.push(p);
    }
    const removed = [];
    const failed = [];
    for (let i = 0; i < uniq.length; i++) {
      const pat = uniq[i];
      const rmRes = await callPermissionApi('remove', pat);
      let stillGranted = false;
      if (rmRes.supported && rmRes.ok && !rmRes.failed) {
        const chk = await callPermissionApi('contains', pat);
        if (chk.supported && chk.ok) {
          stillGranted = true;
        }
      }
      if (!rmRes.supported || !rmRes.ok || rmRes.failed || stillGranted) {
        failed.push(pat);
      } else {
        removed.push(pat);
      }
    }
    return {
      ok: failed.length === 0,
      removed: removed,
      failed: failed
    };
  }

  function init() {
    const versionBadge = document.getElementById('version-badge');
    const btnThemeToggle = document.getElementById('btn-theme-toggle');
    const presetGrid = document.getElementById('preset-grid');
    const presetBtns = presetGrid ? Array.prototype.slice.call(presetGrid.querySelectorAll('.preset-chip')) : [];

    const inputBaseUrl = document.getElementById('input-base-url');
    const inputApiKey = document.getElementById('input-api-key');
    const btnToggleKey = document.getElementById('btn-toggle-key');
    const inputModel = document.getElementById('input-model');
    const inputTemperature = document.getElementById('input-temperature');
    const inputCustomPrompt = document.getElementById('input-custom-prompt');

    const permBadge = document.getElementById('perm-badge');
    const modelPill = document.getElementById('model-pill');
    const modelDetectPanel = document.getElementById('model-detect-panel');
    const modelDetectHint = document.getElementById('modelDetectHint');
    const advancedDetails = document.getElementById('advanced-details');
    const localNote = document.getElementById('local-note');
    const keyHint = document.getElementById('key-hint');
    const statusBox = document.getElementById('status-box');

    const aiForm = document.getElementById('ai-form');
    const btnSave = document.getElementById('btn-save');
    const btnTest = document.getElementById('btn-test');
    const btnClear = document.getElementById('btn-clear');
    const btnReloadConfig = document.getElementById('btn-reload-config');
    const clearConfirmModal = document.getElementById('clear-confirm-modal');
    if (isEmbedded && btnSave) {
      btnSave.textContent = '授权域名并保存返回';
    }
    if (clearConfirmModal) {
      clearConfirmModal.addEventListener('click', function (ev) {
        if (ev.target === clearConfirmModal && clearConfirmModal.open) {
          try { clearConfirmModal.close('cancel'); } catch (e) { /* ignore */ }
        }
      });
    }
    function askConfirmClearConfig() {
      if (clearConfirmModal && typeof clearConfirmModal.showModal === 'function') {
        if (clearConfirmModal.open) {
          return Promise.resolve(false);
        }
        return new Promise(function (resolve) {
          let done = false;
          const onClose = function () {
            if (done) return;
            done = true;
            clearConfirmModal.removeEventListener('close', onClose);
            const ok = clearConfirmModal.returnValue === 'confirm';
            clearConfirmModal.returnValue = '';
            resolve(ok);
          };
          clearConfirmModal.addEventListener('close', onClose);
          try {
            clearConfirmModal.showModal();
          } catch (e) {
            clearConfirmModal.removeEventListener('close', onClose);
            resolve(false);
          }
        });
      }
      if (!isEmbedded && typeof window !== 'undefined' && typeof window.confirm === 'function') {
        return Promise.resolve(window.confirm(
          '确认清空 AI 配置与密钥？\n\n将会删除已保存的 API Key、服务地址与模型设置，并撤销自定义 AI 域名授权（不影响 Unipus 核心域名权限）。此操作不可撤销，确定继续？'
        ));
      }
      return Promise.resolve(false);
    }

    fillVersionBadge(versionBadge);
    syncThemeToggleBtn(btnThemeToggle);

    let savedOriginPatterns = [];
    let configLoaded = false;
    let loadedRevision = null;
    let hasKeyWithoutSecret = false;
    let keyMaskText = '';
    let keyBoundOrigin = '';
    let savedKeyExists = false;
    let savedKeyMask = '';
    let savedKeyOrigin = '';
    let lastBaseExactOrigin = '';
    let badgeSeq = 0;
    let busy = false;
    let clearConfirmPending = false;
    let userInteracted = false;
    let themeUserToggled = false;

    if (btnThemeToggle) {
      btnThemeToggle.addEventListener('click', function () {
        themeUserToggled = true;
        const target = getEffectiveTheme() === 'dark' ? 'light' : 'dark';
        const pref = (target === getSystemScheme()) ? 'auto' : target;
        applyThemeState(pref, btnThemeToggle);
        writeLocalThemePref(pref);
        sendRuntimeMessage({ type: 'SET_THEME_PREF', theme: pref });
      });
    }

    try {
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        const mq = window.matchMedia('(prefers-color-scheme: dark)');
        const onSysThemeChange = function () {
          syncThemeToggleBtn(btnThemeToggle);
        };
        if (typeof mq.addEventListener === 'function') {
          mq.addEventListener('change', onSysThemeChange);
        } else if (typeof mq.addListener === 'function') {
          mq.addListener(onSysThemeChange);
        }
      }
    } catch (e) { /* ignore */ }

    try {
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('storage', function (ev) {
          if (!ev || ev.key === THEME_STORAGE_KEY || ev.key === null) {
            const nextPref = (ev && (ev.newValue === 'light' || ev.newValue === 'dark'))
              ? ev.newValue
              : (ev && ev.key === null ? readLocalThemePref() : 'auto');
            applyThemeState(nextPref, btnThemeToggle);
          }
        });
      }
    } catch (e) { /* ignore */ }

    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
        chrome.runtime.onMessage.addListener(function (msg) {
          if (!msg) return;
          if (msg.type === 'THEME_PREF_CHANGED') {
            themeUserToggled = true;
            const nextPref = (msg.theme === 'light' || msg.theme === 'dark') ? msg.theme : 'auto';
            applyThemeState(nextPref, btnThemeToggle);
            writeLocalThemePref(nextPref);
          } else if (msg.type === 'AI_CONFIG_CHANGED') {
            if (!busy && !clearConfirmPending) {
              if (!userInteracted) {
                reloadConfigFromBg(false);
              } else {
                if (btnReloadConfig) btnReloadConfig.hidden = false;
                showStatus('warn', '其他页面刚更新了 AI 配置，可点击上方「重新加载配置」同步最新版本。');
              }
            }
          }
        });
      }
    } catch (e) { /* ignore */ }

    let lastBgSyncAt = 0;
    function syncThemeFromBg(isInitial) {
      const now = Date.now();
      if (!isInitial && now - lastBgSyncAt < 300) return;
      lastBgSyncAt = now;
      sendRuntimeMessage({ type: 'GET_THEME_PREF' }).then(function (res) {
        if (isInitial && themeUserToggled) return;
        if (res && res.ok && (res.theme === 'auto' || res.theme === 'light' || res.theme === 'dark')) {
          applyThemeState(res.theme, btnThemeToggle);
          writeLocalThemePref(res.theme);
        }
      });
    }

    syncThemeFromBg(true);

    try {
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') {
            syncThemeFromBg(false);
          }
        });
      }
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('focus', function () {
          syncThemeFromBg(false);
        });
      }
    } catch (e) { /* ignore */ }

    function syncActionButtonsDisabled() {
      const waitingConfig = !configLoaded || loadedRevision === null;
      const hasDraftApiKey = Boolean(inputApiKey && inputApiKey.value.trim());
      if (btnSave) btnSave.disabled = busy || waitingConfig;
      if (btnClear) btnClear.disabled = busy || waitingConfig;
      if (btnTest) btnTest.disabled = busy || (waitingConfig && !hasDraftApiKey);
    }

    function setBusy(nextBusy) {
      busy = !!nextBusy;
      syncActionButtonsDisabled();
      if (inputBaseUrl) inputBaseUrl.disabled = busy;
      if (inputApiKey) inputApiKey.disabled = busy;
      if (inputModel) inputModel.disabled = busy;
      if (inputTemperature) inputTemperature.disabled = busy;
      if (inputCustomPrompt) inputCustomPrompt.disabled = busy;
      syncKeyToggleBtnState();
      if (btnReloadConfig) btnReloadConfig.disabled = busy;
      for (let i = 0; i < presetBtns.length; i++) {
        if (presetBtns[i]) presetBtns[i].disabled = busy;
      }
    }

    syncActionButtonsDisabled();

    function showStatus(tone, text) {
      if (!statusBox) return;
      if (!text) {
        statusBox.hidden = true;
        statusBox.textContent = '';
        statusBox.className = 'status-box';
        return;
      }
      statusBox.hidden = false;
      statusBox.textContent = text;
      statusBox.className = 'status-box' + (tone ? (' is-' + tone) : '');
    }

    function syncModelPill() {
      if (!modelPill) return;
      const m = (inputModel ? inputModel.value : '').trim();
      if (m) {
        modelPill.hidden = false;
        modelPill.textContent = '当前模型：' + m;
      } else {
        modelPill.hidden = true;
        modelPill.textContent = '';
      }
    }

    function syncModelDetectHint() {
      const baseUrl = inputBaseUrl ? inputBaseUrl.value.trim() : '';
      const model = inputModel ? inputModel.value.trim() : '';
      const matchedPreset = findMatchingPresetKey(baseUrl);
      const provider = (matchedPreset && matchedPreset !== 'custom') ? matchedPreset : '';
      const ep = normalizeEndpointClient(baseUrl);
      const epArg = ep.ok ? Object.assign({}, ep, { baseUrl: baseUrl }) : { baseUrl: baseUrl };
      // 大肥鱼模式开关已移至 AI 问答页，此处只做模型家族识别与可用性提示
      const state = resolvePersonaStateClient({
        model: model,
        baseUrl: baseUrl,
        provider: provider
      }, epArg);
      const info = state.modelInfo;
      const hasTarget = Boolean(model || ep.ok);

      let panelClass = 'model-detect-panel';
      let hintText = '';

      if (hasTarget && info.family !== 'other') {
        if (info.isDeepSeek) {
          panelClass = 'model-detect-panel is-deepseek';
          hintText = '已识别 DeepSeek 模型 · 可在 AI 问答页开启「大肥鱼模式」（仅自由问答生效）；填 deepseek-flash 支持看图与快推理，不支持视觉的模型会自动降级为纯文本树';
        } else {
          panelClass = 'model-detect-panel is-other';
          hintText = '已识别为 ' + info.label + ' 模型 · 使用标准助教模式（大肥鱼模式仅支持 DeepSeek；多模态模型可自动启用视觉看图，纯文本模型自动降级）';
        }
      } else {
        hintText = '选择服务商或填写模型名称后，将实时识别模型家族';
      }

      if (modelDetectPanel) {
        modelDetectPanel.className = panelClass;
      }
      if (modelDetectHint) {
        modelDetectHint.textContent = hintText;
      }
    }

    function findMatchingPresetKey(urlVal) {
      const curUrl = String(urlVal || '').trim().replace(/\/+$/, '').toLowerCase();
      if (!curUrl) return '';
      const keys = Object.keys(PRESETS);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (PRESETS[k].baseUrl.replace(/\/+$/, '').toLowerCase() === curUrl) {
          return k;
        }
      }
      return '';
    }

    function clearBoundKeyIfOriginChanged(nextOrigin, isLocalTarget) {
      const hasAnyKey = Boolean((inputApiKey && inputApiKey.value) || hasKeyWithoutSecret);
      const targetOrigin = nextOrigin || '';
      if (!hasAnyKey || !keyBoundOrigin || keyBoundOrigin === targetOrigin) {
        return false;
      }
      if (inputApiKey) {
        inputApiKey.value = '';
        inputApiKey.placeholder = '粘贴你的 API Key（如 sk-...）';
      }
      hasKeyWithoutSecret = false;
      keyMaskText = '';
      keyBoundOrigin = '';
      syncKeyToggleBtnState();
      syncActionButtonsDisabled();
      if (isLocalTarget) {
        showStatus('warn', '已切换至本地服务或更换本地端口，为防止密钥误发已清空原 API Key（本地 Ollama 通常无需填写 Key）。');
      } else {
        showStatus('warn', '为防止跨服务商或跨端口泄漏，已清空原 API Key，请填入新密钥。');
      }
      return true;
    }

    function maskApiKeyClient(rawKey) {
      const k = String(rawKey || '').trim();
      if (!k) return '';
      if (k.length <= 6) return '****';
      if (k.length <= 10) return k.slice(0, 2) + '****' + k.slice(-2);
      return k.slice(0, 4) + '****' + k.slice(-4);
    }

    function syncKeyToggleBtnState() {
      const maskedOnly = Boolean(hasKeyWithoutSecret && !(inputApiKey && inputApiKey.value));
      if (maskedOnly) {
        if (inputApiKey) inputApiKey.type = 'password';
        if (btnToggleKey) {
          btnToggleKey.disabled = true;
          btnToggleKey.textContent = '已掩码';
          btnToggleKey.setAttribute('aria-pressed', 'false');
          btnToggleKey.title = '出于安全隔离，已保存的密钥不回显明文；直接留空即可沿用，输入新密钥时可切换显示';
        }
      } else if (btnToggleKey) {
        btnToggleKey.disabled = !!busy;
        const showing = Boolean(inputApiKey && inputApiKey.type === 'text');
        btnToggleKey.textContent = showing ? '隐藏' : '显示';
        btnToggleKey.setAttribute('aria-pressed', showing ? 'true' : 'false');
        btnToggleKey.title = '';
      }
    }

    function resetApiKeyVisibility() {
      if (inputApiKey) inputApiKey.type = 'password';
      syncKeyToggleBtnState();
    }

    // 已保存密钥时输入框被删空：若当前接口源仍与已保存密钥绑定源一致，自动恢复「留空沿用原密钥」状态
    function restoreSavedKeyMaskIfApplicable() {
      if (!(inputApiKey && !inputApiKey.value.trim() && savedKeyExists && savedKeyOrigin)) {
        return false;
      }
      const curEp = normalizeEndpointClient(inputBaseUrl ? inputBaseUrl.value : '');
      if (curEp.ok && curEp.exactOrigin === savedKeyOrigin) {
        hasKeyWithoutSecret = true;
        keyMaskText = savedKeyMask || '****';
        keyBoundOrigin = savedKeyOrigin;
        inputApiKey.placeholder = '已保存密钥（' + keyMaskText + '），留空沿用或输入新密钥覆盖';
        return true;
      }
      return false;
    }

    function syncPresetHighlight() {
      const curUrl = (inputBaseUrl ? inputBaseUrl.value : '').trim();
      let matchedKey = findMatchingPresetKey(curUrl);
      if (curUrl && !matchedKey) {
        matchedKey = 'custom';
      }
      for (let i = 0; i < presetBtns.length; i++) {
        const btn = presetBtns[i];
        const key = btn.getAttribute('data-preset') || '';
        if (key === matchedKey) {
          btn.classList.add('is-active');
        } else {
          btn.classList.remove('is-active');
        }
      }
      syncModelPill();
      syncModelDetectHint();
      return matchedKey;
    }

    async function refreshPermissionBadge() {
      const seq = ++badgeSeq;
      const rawUrl = inputBaseUrl ? inputBaseUrl.value : '';
      const ep = normalizeEndpointClient(rawUrl);

      if (localNote) {
        localNote.hidden = !(ep.ok && ep.isLocal);
      }
      if (keyHint) {
        if (ep.ok && ep.isLocal) {
          keyHint.textContent = '本地服务可留空';
        } else if (hasKeyWithoutSecret && inputApiKey && !inputApiKey.value) {
          keyHint.textContent = '已保存密钥 (' + (keyMaskText || '****') + ')，留空将保留原密钥';
        } else {
          keyHint.textContent = '仅存本机扩展隔离缓存，本地 Ollama 可留空';
        }
      }

      if (!permBadge) return;
      if (ep.empty) {
        permBadge.className = 'perm-badge';
        permBadge.textContent = '请先点选上方服务商，或选「自定义」填写';
        return;
      }
      if (!ep.ok) {
        permBadge.className = 'perm-badge is-err';
        permBadge.textContent = ep.err;
        return;
      }
      const granted = await containsHostPermission(ep);
      if (seq !== badgeSeq) return;
      if (granted) {
        permBadge.className = 'perm-badge is-ok';
        let portNote = '';
        try {
          const pu = new URL(String(inputBaseUrl ? inputBaseUrl.value : '').trim());
          const explicitPort = pu.port && !((pu.protocol === 'https:' && pu.port === '443') || (pu.protocol === 'http:' && pu.port === '80'));
          if (explicitPort) portNote = '（浏览器域名授权覆盖该主机全部端口）';
        } catch (e) { /* ignore */ }
        permBadge.textContent = '已授权域名：' + ep.originPattern + portNote;
      } else {
        permBadge.className = 'perm-badge is-warn';
        permBadge.textContent = '待授权域名：' + ep.originPattern + '（保存或测试时按需申请）';
      }
    }

    function readAndValidateForm() {
      const baseUrl = inputBaseUrl ? inputBaseUrl.value.trim() : '';
      const apiKey = inputApiKey ? inputApiKey.value.trim() : '';
      const model = inputModel ? inputModel.value.trim() : '';
      const tempRaw = inputTemperature ? inputTemperature.value.trim() : '';
      const customPrompt = inputCustomPrompt ? inputCustomPrompt.value.trim() : '';

      const ep = normalizeEndpointClient(baseUrl);
      if (!ep.ok) {
        return { ok: false, err: ep.empty ? '请先在上方点选一个服务商，或点「自定义」填写接口地址' : ep.err, needAdvanced: !ep.empty };
      }
      if (!model) {
        return { ok: false, err: '请填写模型名称（Model）', needAdvanced: true };
      }
      if (!ep.isLocal && !apiKey && !hasKeyWithoutSecret) {
        return { ok: false, err: '请填写 API Key（本地 localhost / 127.0.0.1 可留空）' };
      }
      if (inputTemperature && inputTemperature.validity && inputTemperature.validity.badInput) {
        return { ok: false, err: '回答自由度（Temperature）请输入 0 到 2 之间的有效数字', needAdvanced: true };
      }
      let temperature = 0.4;
      if (tempRaw !== '') {
        const n = Number(tempRaw);
        if (!Number.isFinite(n) || n < 0 || n > 2) {
          return { ok: false, err: '回答自由度（Temperature）需在 0 到 2 之间', needAdvanced: true };
        }
        temperature = Math.round(n * 100) / 100;
      }

      // 大肥鱼模式开关已移至 AI 问答页，本页保存不携带 personaMode（后台会保留已有值）
      const config = {
        baseUrl: baseUrl,
        model: model,
        temperature: temperature,
        customPrompt: customPrompt
      };
      if (apiKey || !hasKeyWithoutSecret) {
        config.apiKey = apiKey;
      }
      return { ok: true, ep: ep, config: config };
    }

    if (aiForm) {
      aiForm.addEventListener('submit', function (e) {
        e.preventDefault();
      });
    }

    for (let i = 0; i < presetBtns.length; i++) {
      presetBtns[i].addEventListener('click', function () {
        if (busy) return;
        userInteracted = true;
        const key = this.getAttribute('data-preset') || '';
        if (key === 'custom') {
          const prevPresetKey = findMatchingPresetKey(inputBaseUrl ? inputBaseUrl.value : '');
          for (let j = 0; j < presetBtns.length; j++) {
            presetBtns[j].classList.toggle('is-active', presetBtns[j] === this);
          }
          showStatus('', '');
          if (prevPresetKey) {
            if (inputBaseUrl) inputBaseUrl.value = '';
            if (inputModel && inputModel.value.trim() === PRESETS[prevPresetKey].model) {
              inputModel.value = '';
            }
            clearBoundKeyIfOriginChanged('', false);
            lastBaseExactOrigin = '';
          } else {
            const curEp = normalizeEndpointClient(inputBaseUrl ? inputBaseUrl.value : '');
            clearBoundKeyIfOriginChanged(curEp.ok ? curEp.exactOrigin : '', curEp.ok ? curEp.isLocal : false);
            lastBaseExactOrigin = curEp.ok ? curEp.exactOrigin : '';
          }
          syncModelPill();
          syncModelDetectHint();
          refreshPermissionBadge();
          if (advancedDetails) advancedDetails.open = true;
          if (inputBaseUrl) {
            inputBaseUrl.focus();
            inputBaseUrl.select();
          }
          return;
        }
        const preset = PRESETS[key];
        if (!preset) return;
        showStatus('', '');
        const nextEp = normalizeEndpointClient(preset.baseUrl);
        if (nextEp.ok) {
          clearBoundKeyIfOriginChanged(nextEp.exactOrigin, nextEp.isLocal);
          lastBaseExactOrigin = nextEp.exactOrigin;
        }
        if (inputBaseUrl) inputBaseUrl.value = preset.baseUrl;
        if (inputModel) inputModel.value = preset.model;
        if (advancedDetails) advancedDetails.open = false;
        syncPresetHighlight();
        refreshPermissionBadge();
        if (inputApiKey && !inputApiKey.value && key !== 'ollama') {
          inputApiKey.focus();
        }
      });
    }

    if (inputBaseUrl) {
      inputBaseUrl.addEventListener('input', function () {
        userInteracted = true;
        const curEp = normalizeEndpointClient(inputBaseUrl.value);
        if (curEp.ok) {
          if (!keyBoundOrigin && inputApiKey && inputApiKey.value && lastBaseExactOrigin && curEp.exactOrigin !== lastBaseExactOrigin) {
            keyBoundOrigin = lastBaseExactOrigin;
          }
          if (keyBoundOrigin && curEp.exactOrigin !== keyBoundOrigin) {
            clearBoundKeyIfOriginChanged(curEp.exactOrigin, curEp.isLocal);
          }
          if (inputApiKey && inputApiKey.value && !keyBoundOrigin) {
            keyBoundOrigin = curEp.exactOrigin;
          }
          lastBaseExactOrigin = curEp.exactOrigin;
        }
        syncPresetHighlight();
        refreshPermissionBadge();
      });
    }

    if (inputApiKey) {
      inputApiKey.addEventListener('input', function () {
        userInteracted = true;
        if (inputApiKey.value.trim()) {
          hasKeyWithoutSecret = false;
          const curEp = normalizeEndpointClient(inputBaseUrl ? inputBaseUrl.value : '');
          keyBoundOrigin = curEp.ok ? curEp.exactOrigin : '';
        } else if (!restoreSavedKeyMaskIfApplicable()) {
          hasKeyWithoutSecret = false;
          keyBoundOrigin = '';
          inputApiKey.placeholder = '粘贴你的 API Key（如 sk-...）';
        }
        syncKeyToggleBtnState();
        syncActionButtonsDisabled();
        refreshPermissionBadge();
      });
    }

    if (inputModel) {
      inputModel.addEventListener('input', function () {
        userInteracted = true;
        syncModelPill();
        syncModelDetectHint();
      });
    }

    if (inputTemperature) {
      inputTemperature.addEventListener('input', function () {
        userInteracted = true;
      });
    }

    if (inputCustomPrompt) {
      inputCustomPrompt.addEventListener('input', function () {
        userInteracted = true;
      });
    }

    if (btnToggleKey && inputApiKey) {
      btnToggleKey.addEventListener('click', function () {
        if (busy) return;
        if (!inputApiKey.value && hasKeyWithoutSecret) {
          showStatus('warn', '出于安全保护，已保存的密钥仅回显掩码占位、不回填明文；如需更换请直接输入新密钥。');
          syncKeyToggleBtnState();
          return;
        }
        const showing = inputApiKey.type === 'text';
        inputApiKey.type = showing ? 'password' : 'text';
        syncKeyToggleBtnState();
      });
    }

    if (btnSave) {
      btnSave.addEventListener('click', async function () {
        if (busy) return;
        if (!configLoaded || loadedRevision === null) {
          showStatus('warn', '正在读取当前配置版本，请稍后再试（若长期无法读取请刷新页面）');
          return;
        }
        userInteracted = true;
        const preEp = normalizeEndpointClient(inputBaseUrl ? inputBaseUrl.value : '');
        if (preEp.ok) {
          if (!keyBoundOrigin && inputApiKey && inputApiKey.value && lastBaseExactOrigin && preEp.exactOrigin !== lastBaseExactOrigin) {
            keyBoundOrigin = lastBaseExactOrigin;
          }
          if (keyBoundOrigin && preEp.exactOrigin !== keyBoundOrigin) {
            clearBoundKeyIfOriginChanged(preEp.exactOrigin, preEp.isLocal);
            refreshPermissionBadge();
          }
          lastBaseExactOrigin = preEp.exactOrigin;
        }
        const v = readAndValidateForm();
        if (!v.ok) {
          if (v.needAdvanced && advancedDetails) advancedDetails.open = true;
          showStatus('err', v.err);
          return;
        }
        const saveConfig = Object.freeze(Object.assign({}, v.config));
        const saveEp = Object.freeze(Object.assign({}, v.ep));
        setBusy(true);
        showStatus('', '');
        try {
          const granted = await requestHostPermission(saveEp);
          await refreshPermissionBadge();
          if (!granted) {
            showStatus(
              'warn',
              formatPermDeniedStatus(saveEp.originPattern, '配置未保存') +
              (isEmbedded ? '（若侧栏内未弹出授权框，请点右上角「新标签页」在新窗口完成授权）' : '')
            );
            return;
          }
          [saveEp.originPattern, saveEp.fallbackOriginPattern].forEach(function (pat) {
            if (pat && savedOriginPatterns.indexOf(pat) < 0) {
              savedOriginPatterns.push(pat);
            }
          });
          const res = await sendRuntimeMessage({
            type: 'SET_AI_CONFIG',
            config: saveConfig,
            expectedRevision: loadedRevision
          });
          if (!res || !res.ok) {
            if (res && res.code === 'CONFIG_CONFLICT') {
              const curRevTag = (res.currentRevision != null) ? ('（当前版本：v' + res.currentRevision + '）') : '';
              if (btnReloadConfig) btnReloadConfig.hidden = false;
              showStatus('err', '配置冲突，保存已拦截：' + (res.err || '配置已在其他页面被修改或清空') + curRevTag + '。可点击上方「重新加载配置」同步最新版本后再操作');
              return;
            }
            showStatus('err', '保存失败：' + ((res && res.err) || '未知错误'));
            return;
          }
          if (typeof res.revision === 'number' && Number.isFinite(res.revision)) {
            loadedRevision = res.revision;
            configLoaded = true;
          }
          if (saveConfig.apiKey || hasKeyWithoutSecret) {
            const nextMask = (res && typeof res.keyMask === 'string' && res.keyMask)
              ? res.keyMask
              : (saveConfig.apiKey ? maskApiKeyClient(saveConfig.apiKey) : (keyMaskText || savedKeyMask || '****'));
            if (inputApiKey) {
              inputApiKey.value = '';
              inputApiKey.placeholder = '已保存密钥（' + nextMask + '），留空沿用或输入新密钥覆盖';
            }
            resetApiKeyVisibility();
            hasKeyWithoutSecret = true;
            keyMaskText = nextMask;
            savedKeyExists = true;
            savedKeyMask = nextMask;
            savedKeyOrigin = saveEp.exactOrigin;
            keyBoundOrigin = saveEp.exactOrigin;
          } else {
            // 本次保存已不再持有密钥（本地服务留空），同步清除快照并恢复默认占位
            hasKeyWithoutSecret = false;
            keyMaskText = '';
            keyBoundOrigin = '';
            savedKeyExists = false;
            savedKeyMask = '';
            savedKeyOrigin = '';
            if (inputApiKey) {
              inputApiKey.placeholder = '粘贴你的 API Key（如 sk-...）';
            }
            syncKeyToggleBtnState();
          }
          lastBaseExactOrigin = saveEp.exactOrigin;
          await refreshPermissionBadge();
          if (isEmbedded) {
            showStatus('ok', '已授权域名 ' + saveEp.originPattern + ' 并保存配置，正在返回主面板…');
            notifyParentEmbedded({
              type: 'UH_AI_SETTINGS_SAVED',
              ok: true,
              model: saveConfig.model || '',
              originPattern: saveEp.originPattern || ''
            });
          } else {
            showStatus('ok', '已授权域名 ' + saveEp.originPattern + ' 并保存配置！现在可以返回 Unipus 页面直接使用 AI 辅助功能。');
          }
        } finally {
          setBusy(false);
        }
      });
    }

    if (btnTest) {
      btnTest.addEventListener('click', async function () {
        if (busy) return;
        const hasDraftKey = Boolean(inputApiKey && inputApiKey.value.trim());
        if (!hasDraftKey && (!configLoaded || loadedRevision === null)) {
          showStatus('warn', '正在读取当前配置版本，请稍后再试（若长期无法读取请刷新页面）');
          return;
        }
        userInteracted = true;
        const preEp = normalizeEndpointClient(inputBaseUrl ? inputBaseUrl.value : '');
        if (preEp.ok) {
          if (!keyBoundOrigin && inputApiKey && inputApiKey.value && lastBaseExactOrigin && preEp.exactOrigin !== lastBaseExactOrigin) {
            keyBoundOrigin = lastBaseExactOrigin;
          }
          if (keyBoundOrigin && preEp.exactOrigin !== keyBoundOrigin) {
            clearBoundKeyIfOriginChanged(preEp.exactOrigin, preEp.isLocal);
            refreshPermissionBadge();
          }
          lastBaseExactOrigin = preEp.exactOrigin;
        }
        const v = readAndValidateForm();
        if (!v.ok) {
          if (v.needAdvanced && advancedDetails) advancedDetails.open = true;
          showStatus('err', v.err);
          return;
        }
        const reusingSavedKey = !Object.prototype.hasOwnProperty.call(v.config, 'apiKey');
        if (reusingSavedKey && (!configLoaded || loadedRevision === null)) {
          showStatus('warn', '正在读取当前配置版本，请稍后再试（若长期无法读取请刷新页面）');
          return;
        }
        const testEp = Object.freeze(Object.assign({}, v.ep));
        const testConfig = Object.freeze(Object.assign({}, v.config));
        setBusy(true);
        showStatus('', '');
        try {
          const granted = await requestHostPermission(testEp);
          await refreshPermissionBadge();
          if (!granted) {
            showStatus(
              'warn',
              formatPermDeniedStatus(testEp.originPattern, '无法发起连接测试') +
              (isEmbedded ? '（若侧栏内未弹出授权框，请点右上角「新标签页」在新窗口完成授权）' : '')
            );
            return;
          }
          [testEp.originPattern, testEp.fallbackOriginPattern].forEach(function (pat) {
            if (pat && savedOriginPatterns.indexOf(pat) < 0) {
              savedOriginPatterns.push(pat);
            }
          });
          showStatus('', '正在向 ' + testEp.originPattern + ' 发起连接测试，请稍候...');
          const testMsg = {
            type: 'AI_TEST',
            config: testConfig
          };
          if (reusingSavedKey) {
            testMsg.expectedRevision = loadedRevision;
          }
          const res = await sendRuntimeMessage(testMsg, 25000);
          if (!res || !res.ok) {
            if (res && res.code === 'CONFIG_CONFLICT') {
              const curRevTag = (res.currentRevision != null) ? ('（当前版本：v' + res.currentRevision + '）') : '';
              if (btnReloadConfig) btnReloadConfig.hidden = false;
              showStatus('err', '配置冲突，连接测试已拦截：' + (res.err || '配置已在其他页面被修改或清空') + curRevTag + '。可点击上方「重新加载配置」同步最新版本后再操作');
              return;
            }
            const codeTag = (res && res.code) ? ('[' + res.code + '] ') : '';
            showStatus('err', '连接测试失败：' + codeTag + ((res && res.err) || '请求失败'));
            return;
          }
          showStatus(
            'ok',
            '连接成功！模型：' + (res.model || testConfig.model) +
            ' · 耗时：' + res.latencyMs + ' ms\n回复预览：' + (res.reply || 'OK')
          );
        } finally {
          setBusy(false);
        }
      });
    }

    if (btnClear) {
      btnClear.addEventListener('click', async function () {
        if (busy || clearConfirmPending) return;
        if (!configLoaded || loadedRevision === null) {
          showStatus('warn', '正在读取当前配置版本，请稍后再试（若长期无法读取请刷新页面）');
          return;
        }
        userInteracted = true;
        clearConfirmPending = true;
        let ok = false;
        try {
          ok = await askConfirmClearConfig();
        } finally {
          clearConfirmPending = false;
        }
        if (!ok || busy) return;
        setBusy(true);
        try {
          const grantedRes = await getAllGrantedOrigins();
          const toRevoke = (grantedRes.ok ? grantedRes.origins : []).concat(savedOriginPatterns);
          const curEp = normalizeEndpointClient(inputBaseUrl ? inputBaseUrl.value : '');
          if (curEp.ok) {
            toRevoke.push(curEp.originPattern, curEp.fallbackOriginPattern);
          }

          const res = await sendRuntimeMessage({
            type: 'SET_AI_CONFIG',
            clear: true,
            expectedRevision: loadedRevision
          });
          if (!res || !res.ok) {
            if (res && res.code === 'CONFIG_CONFLICT') {
              const curRevTag = (res.currentRevision != null) ? ('（当前版本：v' + res.currentRevision + '）') : '';
              if (btnReloadConfig) btnReloadConfig.hidden = false;
              showStatus('err', '配置冲突，清空已拦截：' + (res.err || '配置已在其他页面被修改或清空') + curRevTag + '。可点击上方「重新加载配置」同步最新版本后再操作');
              return;
            }
            showStatus('err', '清空配置失败：' + ((res && res.err) || '未知错误'));
            return;
          }
          if (typeof res.revision === 'number' && Number.isFinite(res.revision)) {
            loadedRevision = res.revision;
            configLoaded = true;
          }

          const permRes = await removeHostPermissions(toRevoke);
          const postGrantedRes = grantedRes.ok ? await getAllGrantedOrigins() : { ok: false, origins: [] };
          const remainingCustom = [];
          if (postGrantedRes.ok && Array.isArray(postGrantedRes.origins)) {
            for (let i = 0; i < postGrantedRes.origins.length; i++) {
              const p = postGrantedRes.origins[i];
              if (p && !isProtectedOriginPattern(p) && remainingCustom.indexOf(p) < 0) {
                remainingCustom.push(p);
              }
            }
          }
          const failedList = (permRes && Array.isArray(permRes.failed)) ? permRes.failed.slice() : [];
          for (let i = 0; i < remainingCustom.length; i++) {
            if (failedList.indexOf(remainingCustom[i]) < 0) {
              failedList.push(remainingCustom[i]);
            }
          }
          savedOriginPatterns = failedList.slice();
          hasKeyWithoutSecret = false;
          keyMaskText = '';
          keyBoundOrigin = '';
          savedKeyExists = false;
          savedKeyMask = '';
          savedKeyOrigin = '';
          lastBaseExactOrigin = '';

          if (inputBaseUrl) inputBaseUrl.value = '';
          if (inputApiKey) {
            inputApiKey.value = '';
            inputApiKey.type = 'password';
            inputApiKey.placeholder = '粘贴你的 API Key（如 sk-...）';
          }
          syncKeyToggleBtnState();
          if (inputModel) inputModel.value = '';
          if (inputTemperature) inputTemperature.value = '0.4';
          if (inputCustomPrompt) inputCustomPrompt.value = '';
          if (advancedDetails) advancedDetails.open = false;

          syncPresetHighlight();
          await refreshPermissionBadge();
          if (failedList.length > 0) {
            showStatus(
              'warn',
              '已清空 AI 密钥配置，但以下域名权限未能成功撤销：' +
              failedList.join('、') +
              '（请在浏览器扩展权限设置中手动移除）。'
            );
          } else if (!grantedRes.ok || !postGrantedRes.ok) {
            showStatus(
              'warn',
              '已清空 AI 密钥配置，但读取浏览器已授权域名列表失败，部分历史自定义域名权限可能未能完全撤销（请在浏览器扩展权限设置中核对）。'
            );
          } else {
            showStatus('ok', '已清空 AI 配置并撤销全部自定义 AI 域名授权（原有 Unipus 等核心域名权限不受影响）。');
          }
        } finally {
          setBusy(false);
        }
      });
    }

    // 从后台读取最新配置；isManualReload 为真时（用户点击「重新加载配置」）强制以后台最新版本覆盖表单与乐观锁版本
    async function reloadConfigFromBg(isManualReload) {
      let res = null;
      try {
        res = await sendRuntimeMessage({ type: 'GET_AI_CONFIG', includeSecret: false });
      } catch (e) {
        res = null;
      }
      if (!res || !res.ok || typeof res.revision !== 'number' || !Number.isFinite(res.revision)) {
        if (btnReloadConfig) btnReloadConfig.hidden = false;
        showStatus('err', '读取当前 AI 配置失败：' + ((res && res.err) || '后台通信异常') + '。请点击「重新加载配置」重试。');
        syncActionButtonsDisabled();
        if (!userInteracted) {
          syncPresetHighlight();
          refreshPermissionBadge();
        }
        return false;
      }

      // 初始加载不覆盖已被本页保存/清空更新过的版本号，避免迟到的旧响应回退乐观锁
      if (isManualReload || loadedRevision === null) {
        loadedRevision = res.revision;
      }
      configLoaded = true;
      if (btnReloadConfig) btnReloadConfig.hidden = true;
      syncActionButtonsDisabled();

      const ep = normalizeEndpointClient(res.baseUrl || '');
      if (ep.ok) {
        [ep.originPattern, ep.fallbackOriginPattern].forEach(function (pat) {
          if (pat && savedOriginPatterns.indexOf(pat) < 0) {
            savedOriginPatterns.push(pat);
          }
        });
      } else if (res.originPattern && savedOriginPatterns.indexOf(res.originPattern) < 0) {
        savedOriginPatterns.push(res.originPattern);
      }

      if (userInteracted && !isManualReload) {
        return true;
      }

      if (inputBaseUrl && (res.baseUrl || isManualReload)) inputBaseUrl.value = res.baseUrl || '';
      if (inputModel && (res.model || isManualReload)) inputModel.value = res.model || '';
      if (inputTemperature) {
        if (typeof res.temperature === 'number') {
          inputTemperature.value = String(res.temperature);
        } else if (isManualReload) {
          inputTemperature.value = '0.4';
        }
      }
      if (inputCustomPrompt && (res.customPrompt || isManualReload)) inputCustomPrompt.value = res.customPrompt || '';

      if (inputApiKey) {
        // 安全加载：默认只回显密钥掩码占位，绝不回填明文 apiKey 到表单
        inputApiKey.value = '';
        if (isManualReload) {
          inputApiKey.type = 'password';
          if (btnToggleKey) {
            btnToggleKey.textContent = '显示';
            btnToggleKey.setAttribute('aria-pressed', 'false');
          }
        }
        if (res.hasKey || res.keyMask) {
          hasKeyWithoutSecret = true;
          keyMaskText = res.keyMask || '****';
          inputApiKey.placeholder = '已保存密钥（' + keyMaskText + '），留空沿用或输入新密钥覆盖';
        } else {
          hasKeyWithoutSecret = false;
          keyMaskText = '';
          inputApiKey.placeholder = '粘贴你的 API Key（如 sk-...）';
        }
        syncKeyToggleBtnState();
      }
      keyBoundOrigin = (res.hasKey || res.keyMask)
        ? (ep.ok ? ep.exactOrigin : String(res.exactOrigin || '').toLowerCase())
        : '';
      lastBaseExactOrigin = ep.ok ? ep.exactOrigin : String(res.exactOrigin || '').toLowerCase();
      if (res.hasKey || res.keyMask) {
        savedKeyExists = true;
        savedKeyMask = keyMaskText;
        savedKeyOrigin = keyBoundOrigin;
      } else {
        savedKeyExists = false;
        savedKeyMask = '';
        savedKeyOrigin = '';
      }

      const matched = syncPresetHighlight();
      if (advancedDetails && matched === 'custom') {
        advancedDetails.open = true;
      }
      refreshPermissionBadge();
      if (isManualReload) {
        userInteracted = false;
        showStatus('ok', '已重新加载最新配置（当前版本：v' + loadedRevision + '）。');
      }
      return true;
    }

    if (btnReloadConfig) {
      btnReloadConfig.addEventListener('click', function () {
        if (busy) return;
        setBusy(true);
        reloadConfigFromBg(true).then(function () {
          setBusy(false);
        }, function () {
          setBusy(false);
        });
      });
    }

    reloadConfigFromBg(false);

    syncModelDetectHint();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})();
