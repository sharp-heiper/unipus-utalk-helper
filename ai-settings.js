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

  const STT_PRESETS = {
    siliconflow: {
      mode: 'custom',
      baseUrl: 'https://api.siliconflow.cn/v1',
      model: 'FunAudioLLM/SenseVoiceSmall'
    },
    groq: {
      mode: 'custom',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'whisper-large-v3-turbo'
    },
    reuse_main: {
      mode: 'reuse_main',
      baseUrl: '',
      model: 'multimodal'
    },
    openai_stt: {
      mode: 'custom',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini-transcribe'
    },
    qwen_stt: {
      mode: 'custom',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'paraformer-v2'
    },
    local_whisper: {
      mode: 'custom',
      baseUrl: 'http://localhost:8000/v1',
      model: 'whisper-1'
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
      badgeEl.textContent = 'v3.6.0';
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
    return requestHostPermissionsList(ep ? [ep] : []);
  }

  function requestHostPermissionsList(eps) {
    lastPermErrMsg = '';
    const origins = [];
    const seen = new Set();
    const list = Array.isArray(eps) ? eps : [];
    for (let i = 0; i < list.length; i++) {
      const ep = list[i];
      if (!ep || !ep.ok || !ep.originPattern || seen.has(ep.originPattern)) continue;
      seen.add(ep.originPattern);
      origins.push(ep.originPattern);
    }
    // 直接在同步点击调用链上触发 permissions.request，保留浏览器用户手势上下文
    return new Promise(function (resolve) {
      if (origins.length === 0) {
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
        const ret = chrome.permissions.request({ origins: origins }, function (res) {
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

    // STT 听力自动转写折叠区控件（Mock DOM 沙盒中可能不存在，所有引用均做空值保护）
    const sttDetails = document.getElementById('stt-details');
    const sttStatusHint = document.getElementById('stt-status-hint');
    const inputSttEnabled = document.getElementById('input-stt-enabled');
    const sttPresetGrid = document.getElementById('stt-preset-grid');
    const sttPresetBtns = sttPresetGrid ? Array.prototype.slice.call(sttPresetGrid.querySelectorAll('.preset-chip')) : [];
    const inputSttBaseUrl = document.getElementById('input-stt-base-url');
    const inputSttModel = document.getElementById('input-stt-model');
    const inputSttApiKey = document.getElementById('input-stt-api-key');
    const btnToggleSttKey = document.getElementById('btn-toggle-stt-key');
    const sttPermBadge = document.getElementById('stt-perm-badge');
    const sttLocalNote = document.getElementById('stt-local-note');
    const sttKeyHint = document.getElementById('stt-key-hint');
    const sttModeNote = document.getElementById('stt-mode-note');
    const btnTestStt = document.getElementById('btn-test-stt');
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
    let sttMode = 'custom';
    let sttHasKeyWithoutSecret = false;
    let sttKeyMaskText = '';
    let sttKeyBoundOrigin = '';
    let savedSttKeyExists = false;
    let savedSttKeyMask = '';
    let savedSttKeyOrigin = '';
    let lastSttBaseExactOrigin = '';
    let savedSttOriginPattern = '';
    let sttBadgeSeq = 0;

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
      if (btnTestStt) {
        const hasDraftSttKey = Boolean(inputSttApiKey && inputSttApiKey.value.trim());
        btnTestStt.disabled = busy || (waitingConfig && !hasDraftSttKey && !hasDraftApiKey);
      }
    }

    function setBusy(nextBusy) {
      busy = !!nextBusy;
      if (typeof document !== 'undefined' && document.body && document.body.dataset) {
        document.body.dataset.aiBusy = busy ? 'true' : 'false';
      }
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
      if (inputSttEnabled) inputSttEnabled.disabled = busy;
      if (inputSttBaseUrl) inputSttBaseUrl.disabled = busy || sttMode === 'reuse_main';
      if (inputSttModel) inputSttModel.disabled = busy;
      if (inputSttApiKey) inputSttApiKey.disabled = busy || sttMode === 'reuse_main';
      syncSttKeyToggleBtnState();
      for (let i = 0; i < sttPresetBtns.length; i++) {
        if (sttPresetBtns[i]) sttPresetBtns[i].disabled = busy;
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

    function syncSttStatusHint() {
      const enabled = Boolean(inputSttEnabled && inputSttEnabled.checked);
      if (sttStatusHint) {
        sttStatusHint.textContent = enabled ? '已开启' : '未开启';
        sttStatusHint.classList.toggle('is-on', enabled);
      }
      return enabled;
    }

    function findMatchingSttPresetKey(urlVal) {
      const curUrl = String(urlVal || '').trim().replace(/\/+$/, '').toLowerCase();
      if (!curUrl) return '';
      const keys = Object.keys(STT_PRESETS);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const p = STT_PRESETS[k];
        if (p && p.mode === 'custom' && p.baseUrl && p.baseUrl.replace(/\/+$/, '').toLowerCase() === curUrl) {
          return k;
        }
      }
      return '';
    }

    function syncSttKeyToggleBtnState() {
      const isReuse = sttMode === 'reuse_main';
      const maskedOnly = Boolean(!isReuse && sttHasKeyWithoutSecret && !(inputSttApiKey && inputSttApiKey.value));
      if (maskedOnly) {
        if (inputSttApiKey) inputSttApiKey.type = 'password';
        if (btnToggleSttKey) {
          btnToggleSttKey.disabled = true;
          btnToggleSttKey.textContent = '已掩码';
          btnToggleSttKey.setAttribute('aria-pressed', 'false');
          btnToggleSttKey.title = '出于安全隔离，已保存的转写密钥不回显明文；直接留空即可沿用，输入新密钥时可切换显示';
        }
      } else if (btnToggleSttKey) {
        btnToggleSttKey.disabled = !!busy || isReuse;
        const showing = Boolean(inputSttApiKey && inputSttApiKey.type === 'text');
        btnToggleSttKey.textContent = showing ? '隐藏' : '显示';
        btnToggleSttKey.setAttribute('aria-pressed', showing ? 'true' : 'false');
        btnToggleSttKey.title = '';
      }
    }

    function resetSttApiKeyVisibility() {
      if (inputSttApiKey) inputSttApiKey.type = 'password';
      syncSttKeyToggleBtnState();
    }

    function restoreSavedSttKeyMaskIfApplicable() {
      if (!(inputSttApiKey && !inputSttApiKey.value.trim() && savedSttKeyExists && savedSttKeyOrigin)) {
        return false;
      }
      const curEp = normalizeEndpointClient(inputSttBaseUrl ? inputSttBaseUrl.value : '');
      if (curEp.ok && curEp.exactOrigin === savedSttKeyOrigin) {
        sttHasKeyWithoutSecret = true;
        sttKeyMaskText = savedSttKeyMask || '****';
        sttKeyBoundOrigin = savedSttKeyOrigin;
        inputSttApiKey.placeholder = '已保存转写密钥（' + sttKeyMaskText + '），留空沿用或输入新密钥覆盖';
        return true;
      }
      return false;
    }

    function clearBoundSttKeyIfOriginChanged(nextOrigin, isLocalTarget) {
      const hasAnyKey = Boolean((inputSttApiKey && inputSttApiKey.value) || sttHasKeyWithoutSecret);
      const targetOrigin = nextOrigin || '';
      if (!hasAnyKey || !sttKeyBoundOrigin || sttKeyBoundOrigin === targetOrigin) {
        return false;
      }
      if (inputSttApiKey) {
        inputSttApiKey.value = '';
        inputSttApiKey.placeholder = '粘贴转写自备 API Key（如 sk-...）';
      }
      sttHasKeyWithoutSecret = false;
      sttKeyMaskText = '';
      sttKeyBoundOrigin = '';
      syncSttKeyToggleBtnState();
      syncActionButtonsDisabled();
      if (isLocalTarget) {
        showStatus('warn', '已切换至本地转写服务或更换端口，为防止密钥误发已清空原转写 API Key（本地 Whisper 通常无需填写 Key）。');
      } else {
        showStatus('warn', '为防止跨服务商或跨端口泄漏，已清空原转写 API Key，请填入新密钥。');
      }
      return true;
    }

    function syncSttModeUI() {
      const isReuse = sttMode === 'reuse_main';
      if (inputSttBaseUrl) {
        inputSttBaseUrl.disabled = !!busy || isReuse;
        if (isReuse) {
          inputSttBaseUrl.placeholder = '复用上方主 AI 接口地址';
        } else {
          inputSttBaseUrl.placeholder = 'https://api.siliconflow.cn/v1';
        }
      }
      if (inputSttApiKey) {
        inputSttApiKey.disabled = !!busy || isReuse;
        if (isReuse) {
          inputSttApiKey.placeholder = '复用上方主 AI 自备 API Key，无需单独填写';
        } else if (sttHasKeyWithoutSecret && !inputSttApiKey.value) {
          inputSttApiKey.placeholder = '已保存转写密钥（' + (sttKeyMaskText || '****') + '），留空沿用或输入新密钥覆盖';
        } else {
          inputSttApiKey.placeholder = '粘贴转写自备 API Key（如 sk-...）';
        }
      }
      if (inputSttModel) {
        inputSttModel.placeholder = isReuse ? 'multimodal' : 'FunAudioLLM/SenseVoiceSmall';
      }
      if (sttModeNote) {
        sttModeNote.textContent = isReuse
          ? '已选「复用主 AI 密钥」：模型填 multimodal 时向多模态主模型直传音频（若主模型不支持音频输入，也可改填同源 /audio/transcriptions 转写模型如 whisper-1）。'
          : '独立转写接口（兼容 OpenAI /audio/transcriptions）：硅基流动（SenseVoiceSmall）与 Groq（Whisper Large V3 Turbo）均支持自备 API Key 免费调用；也可填 OpenAI、通义或本地 Whisper。';
      }
      syncSttKeyToggleBtnState();
    }

    function syncSttPresetHighlight() {
      let matchedKey = '';
      if (sttMode === 'reuse_main') {
        matchedKey = 'reuse_main';
      } else {
        const curUrl = (inputSttBaseUrl ? inputSttBaseUrl.value : '').trim();
        matchedKey = findMatchingSttPresetKey(curUrl);
        if (curUrl && !matchedKey) {
          matchedKey = 'custom';
        }
      }
      for (let i = 0; i < sttPresetBtns.length; i++) {
        const btn = sttPresetBtns[i];
        const key = btn.getAttribute('data-stt-preset') || '';
        if (key === matchedKey) {
          btn.classList.add('is-active');
        } else {
          btn.classList.remove('is-active');
        }
      }
      return matchedKey;
    }

    async function refreshSttPermissionBadge() {
      if (!sttPermBadge && !sttLocalNote && !sttKeyHint) return;
      const seq = ++sttBadgeSeq;
      const enabled = Boolean(inputSttEnabled && inputSttEnabled.checked);
      if (sttMode === 'reuse_main') {
        if (sttLocalNote) sttLocalNote.hidden = true;
        if (sttKeyHint) sttKeyHint.textContent = '复用上方主 AI 自备 API Key，无需单独填写';
        if (!sttPermBadge) return;
        const mainEp = normalizeEndpointClient(inputBaseUrl ? inputBaseUrl.value : '');
        if (!mainEp.ok) {
          sttPermBadge.className = 'perm-badge is-warn';
          sttPermBadge.textContent = '复用主 AI 域名权限（请先在上方配置主 AI 接口地址）';
          return;
        }
        const grantedMain = await containsHostPermission(mainEp);
        if (seq !== sttBadgeSeq) return;
        if (grantedMain) {
          sttPermBadge.className = 'perm-badge is-ok';
          sttPermBadge.textContent = '复用主 AI 已授权域名：' + mainEp.originPattern;
        } else {
          sttPermBadge.className = 'perm-badge is-warn';
          sttPermBadge.textContent = '复用主 AI 待授权域名：' + mainEp.originPattern + '（保存或测试时按需申请）';
        }
        return;
      }

      const rawUrl = inputSttBaseUrl ? inputSttBaseUrl.value : '';
      const ep = normalizeEndpointClient(rawUrl);
      if (sttLocalNote) {
        sttLocalNote.hidden = !(ep.ok && ep.isLocal);
      }
      if (sttKeyHint) {
        if (ep.ok && ep.isLocal) {
          sttKeyHint.textContent = '本地 Whisper 服务可留空';
        } else if (sttHasKeyWithoutSecret && inputSttApiKey && !inputSttApiKey.value) {
          sttKeyHint.textContent = '已保存转写密钥 (' + (sttKeyMaskText || '****') + ')，留空将保留原密钥';
        } else {
          sttKeyHint.textContent = '仅存本机扩展隔离缓存，本地 Whisper 可留空';
        }
      }
      if (!sttPermBadge) return;
      if (ep.empty) {
        sttPermBadge.className = 'perm-badge';
        sttPermBadge.textContent = enabled
          ? '请点选上方转写预设，或选「自定义」填写转写接口地址'
          : '未开启听力转写，保存主配置时不会校验或申请转写域名';
        return;
      }
      if (!ep.ok) {
        sttPermBadge.className = 'perm-badge is-err';
        sttPermBadge.textContent = ep.err;
        return;
      }
      const granted = await containsHostPermission(ep);
      if (seq !== sttBadgeSeq) return;
      if (granted) {
        sttPermBadge.className = 'perm-badge is-ok';
        sttPermBadge.textContent = '已授权转写域名：' + ep.originPattern;
      } else {
        sttPermBadge.className = 'perm-badge is-warn';
        sttPermBadge.textContent = enabled
          ? ('待授权转写域名：' + ep.originPattern + '（保存或测试时按需申请）')
          : ('待授权转写域名：' + ep.originPattern + '（当前未开启，保存主配置时不申请）');
      }
    }

    function readAndValidateSttForm(requireIfDisabled) {
      const sttEnabled = Boolean(inputSttEnabled && inputSttEnabled.checked);
      const mode = (sttMode === 'reuse_main') ? 'reuse_main' : 'custom';
      const sttBaseUrl = inputSttBaseUrl ? inputSttBaseUrl.value.trim() : '';
      const sttModel = inputSttModel ? inputSttModel.value.trim() : '';
      const sttApiKey = inputSttApiKey ? inputSttApiKey.value.trim() : '';

      if (!sttEnabled && !requireIfDisabled) {
        const cfg = {
          sttEnabled: false,
          sttMode: mode,
          sttBaseUrl: mode === 'reuse_main' ? '' : sttBaseUrl,
          sttModel: sttModel
        };
        if (mode === 'reuse_main') {
          cfg.sttApiKey = '';
        } else if (sttApiKey || !sttHasKeyWithoutSecret) {
          cfg.sttApiKey = sttApiKey;
        }
        return { ok: true, validateNeeded: false, sttEp: null, sttConfig: cfg };
      }

      if (mode === 'reuse_main') {
        if (!sttModel) {
          return { ok: false, err: '请填写转写模型名称（复用主 AI 密钥时默认可填 multimodal）', needStt: true };
        }
        return {
          ok: true,
          validateNeeded: true,
          sttEp: null,
          sttConfig: {
            sttEnabled: sttEnabled,
            sttMode: 'reuse_main',
            sttBaseUrl: '',
            sttModel: sttModel,
            sttApiKey: ''
          }
        };
      }

      const sttEp = normalizeEndpointClient(sttBaseUrl);
      if (!sttEp.ok) {
        return {
          ok: false,
          err: sttEp.empty ? '开启听力转写后，请先选择转写预设或填写转写接口地址' : ('听力转写' + sttEp.err),
          needStt: true
        };
      }
      if (!sttModel) {
        return { ok: false, err: '请填写听力转写模型名称（Model）', needStt: true };
      }
      if (!sttEp.isLocal && !sttApiKey && !sttHasKeyWithoutSecret) {
        return { ok: false, err: '请填写听力转写自备 API Key（本地 Whisper 可留空）', needStt: true };
      }
      const cfg = {
        sttEnabled: sttEnabled,
        sttMode: 'custom',
        sttBaseUrl: sttBaseUrl,
        sttModel: sttModel
      };
      if (sttApiKey || !sttHasKeyWithoutSecret) {
        cfg.sttApiKey = sttApiKey;
      }
      return { ok: true, validateNeeded: true, sttEp: sttEp, sttConfig: cfg };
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

    if (inputSttEnabled) {
      inputSttEnabled.addEventListener('change', function () {
        userInteracted = true;
        syncSttStatusHint();
        refreshSttPermissionBadge();
      });
    }

    for (let i = 0; i < sttPresetBtns.length; i++) {
      sttPresetBtns[i].addEventListener('click', function () {
        if (busy) return;
        userInteracted = true;
        const key = this.getAttribute('data-stt-preset') || '';
        showStatus('', '');
        if (key === 'custom') {
          const prevPresetKey = sttMode === 'custom'
            ? findMatchingSttPresetKey(inputSttBaseUrl ? inputSttBaseUrl.value : '')
            : 'reuse_main';
          sttMode = 'custom';
          if (prevPresetKey === 'reuse_main') {
            if (inputSttBaseUrl) inputSttBaseUrl.value = '';
            if (inputSttModel && inputSttModel.value.trim() === 'multimodal') {
              inputSttModel.value = '';
            }
            lastSttBaseExactOrigin = '';
          } else if (prevPresetKey && STT_PRESETS[prevPresetKey]) {
            if (inputSttBaseUrl) inputSttBaseUrl.value = '';
            if (inputSttModel && inputSttModel.value.trim() === STT_PRESETS[prevPresetKey].model) {
              inputSttModel.value = '';
            }
            clearBoundSttKeyIfOriginChanged('', false);
            lastSttBaseExactOrigin = '';
          } else {
            const curEp = normalizeEndpointClient(inputSttBaseUrl ? inputSttBaseUrl.value : '');
            clearBoundSttKeyIfOriginChanged(curEp.ok ? curEp.exactOrigin : '', curEp.ok ? curEp.isLocal : false);
            lastSttBaseExactOrigin = curEp.ok ? curEp.exactOrigin : '';
          }
          syncSttModeUI();
          syncSttPresetHighlight();
          refreshSttPermissionBadge();
          if (inputSttBaseUrl) {
            inputSttBaseUrl.focus();
            inputSttBaseUrl.select();
          }
          return;
        }
        const preset = STT_PRESETS[key];
        if (!preset) return;
        if (preset.mode === 'reuse_main') {
          sttMode = 'reuse_main';
          if (inputSttModel) inputSttModel.value = preset.model;
          syncSttModeUI();
          syncSttPresetHighlight();
          refreshSttPermissionBadge();
          syncActionButtonsDisabled();
          return;
        }
        sttMode = 'custom';
        const nextEp = normalizeEndpointClient(preset.baseUrl);
        if (nextEp.ok) {
          clearBoundSttKeyIfOriginChanged(nextEp.exactOrigin, nextEp.isLocal);
          lastSttBaseExactOrigin = nextEp.exactOrigin;
        }
        if (inputSttBaseUrl) inputSttBaseUrl.value = preset.baseUrl;
        if (inputSttModel) inputSttModel.value = preset.model;
        syncSttModeUI();
        syncSttPresetHighlight();
        refreshSttPermissionBadge();
        syncActionButtonsDisabled();
        if (inputSttApiKey && !inputSttApiKey.value && key !== 'local_whisper') {
          inputSttApiKey.focus();
        }
      });
    }

    if (inputSttBaseUrl) {
      inputSttBaseUrl.addEventListener('input', function () {
        userInteracted = true;
        sttMode = 'custom';
        const curEp = normalizeEndpointClient(inputSttBaseUrl.value);
        if (curEp.ok) {
          if (!sttKeyBoundOrigin && inputSttApiKey && inputSttApiKey.value && lastSttBaseExactOrigin && curEp.exactOrigin !== lastSttBaseExactOrigin) {
            sttKeyBoundOrigin = lastSttBaseExactOrigin;
          }
          if (sttKeyBoundOrigin && curEp.exactOrigin !== sttKeyBoundOrigin) {
            clearBoundSttKeyIfOriginChanged(curEp.exactOrigin, curEp.isLocal);
          }
          if (inputSttApiKey && inputSttApiKey.value && !sttKeyBoundOrigin) {
            sttKeyBoundOrigin = curEp.exactOrigin;
          }
          lastSttBaseExactOrigin = curEp.exactOrigin;
        }
        syncSttModeUI();
        syncSttPresetHighlight();
        refreshSttPermissionBadge();
      });
    }

    if (inputSttApiKey) {
      inputSttApiKey.addEventListener('input', function () {
        userInteracted = true;
        if (inputSttApiKey.value.trim()) {
          sttHasKeyWithoutSecret = false;
          const curEp = normalizeEndpointClient(inputSttBaseUrl ? inputSttBaseUrl.value : '');
          sttKeyBoundOrigin = curEp.ok ? curEp.exactOrigin : '';
        } else if (!restoreSavedSttKeyMaskIfApplicable()) {
          sttHasKeyWithoutSecret = false;
          sttKeyBoundOrigin = '';
          inputSttApiKey.placeholder = '粘贴转写自备 API Key（如 sk-...）';
        }
        syncSttKeyToggleBtnState();
        syncActionButtonsDisabled();
        refreshSttPermissionBadge();
      });
    }

    if (inputSttModel) {
      inputSttModel.addEventListener('input', function () {
        userInteracted = true;
      });
    }

    if (btnToggleSttKey && inputSttApiKey) {
      btnToggleSttKey.addEventListener('click', function () {
        if (busy || sttMode === 'reuse_main') return;
        if (!inputSttApiKey.value && sttHasKeyWithoutSecret) {
          showStatus('warn', '出于安全保护，已保存的转写密钥仅回显掩码占位、不回填明文；如需更换请直接输入新密钥。');
          syncSttKeyToggleBtnState();
          return;
        }
        const showing = inputSttApiKey.type === 'text';
        inputSttApiKey.type = showing ? 'password' : 'text';
        syncSttKeyToggleBtnState();
      });
    }

    if (btnTestStt) {
      btnTestStt.addEventListener('click', async function () {
        if (busy) return;
        userInteracted = true;
        if (sttMode === 'custom') {
          const preSttEp = normalizeEndpointClient(inputSttBaseUrl ? inputSttBaseUrl.value : '');
          if (preSttEp.ok) {
            if (!sttKeyBoundOrigin && inputSttApiKey && inputSttApiKey.value && lastSttBaseExactOrigin && preSttEp.exactOrigin !== lastSttBaseExactOrigin) {
              sttKeyBoundOrigin = lastSttBaseExactOrigin;
            }
            if (sttKeyBoundOrigin && preSttEp.exactOrigin !== sttKeyBoundOrigin) {
              clearBoundSttKeyIfOriginChanged(preSttEp.exactOrigin, preSttEp.isLocal);
              refreshSttPermissionBadge();
            }
            lastSttBaseExactOrigin = preSttEp.exactOrigin;
          }
        }
        const sttV = readAndValidateSttForm(true);
        if (!sttV.ok) {
          if (sttDetails) sttDetails.open = true;
          showStatus('err', sttV.err);
          return;
        }
        const mainV = readAndValidateForm();
        if (sttV.sttConfig.sttMode === 'reuse_main' && !mainV.ok) {
          if (mainV.needAdvanced && advancedDetails) advancedDetails.open = true;
          showStatus('err', '复用主 AI 密钥测试转写前，请先完善主 AI 配置：' + mainV.err);
          return;
        }
        const reusingMainKey = sttV.sttConfig.sttMode === 'reuse_main' && mainV.ok && !Object.prototype.hasOwnProperty.call(mainV.config, 'apiKey');
        const reusingSttKey = sttV.sttConfig.sttMode === 'custom' && !Object.prototype.hasOwnProperty.call(sttV.sttConfig, 'sttApiKey') && sttHasKeyWithoutSecret;
        if ((reusingMainKey || reusingSttKey) && (!configLoaded || loadedRevision === null)) {
          showStatus('warn', '正在读取当前配置版本，请稍后再试（若长期无法读取请刷新页面）');
          return;
        }
        const targetEp = sttV.sttConfig.sttMode === 'reuse_main' ? mainV.ep : sttV.sttEp;
        const testEp = Object.freeze(Object.assign({}, targetEp));
        const sttConfigSnap = Object.freeze(Object.assign({}, sttV.sttConfig));
        const mainConfigSnap = Object.freeze(mainV.ok ? Object.assign({}, mainV.config) : {});
        setBusy(true);
        showStatus('', '');
        try {
          const granted = await requestHostPermission(testEp);
          await refreshPermissionBadge();
          await refreshSttPermissionBadge();
          if (!granted) {
            showStatus(
              'warn',
              formatPermDeniedStatus(testEp.originPattern, '无法发起音频转写测试') +
              (isEmbedded ? '（若侧栏内未弹出授权框，请点右上角「新标签页」在新窗口完成授权）' : '')
            );
            return;
          }
          [testEp.originPattern, testEp.fallbackOriginPattern].forEach(function (pat) {
            if (pat && savedOriginPatterns.indexOf(pat) < 0) {
              savedOriginPatterns.push(pat);
            }
          });
          if (sttConfigSnap.sttMode === 'custom' && testEp.originPattern) {
            savedSttOriginPattern = testEp.originPattern;
          }
          showStatus('', '正在向 ' + testEp.originPattern + ' 发起静音测试音频转写，请稍候...');
          const testMsg = {
            type: 'AI_STT_TEST',
            sttConfig: sttConfigSnap,
            mainConfig: mainConfigSnap
          };
          if (loadedRevision !== null) {
            testMsg.expectedRevision = loadedRevision;
          }
          const res = await sendRuntimeMessage(testMsg, 25000);
          if (!res || !res.ok) {
            if (res && res.code === 'CONFIG_CONFLICT') {
              const curRevTag = (res.currentRevision != null) ? ('（当前版本：v' + res.currentRevision + '）') : '';
              if (btnReloadConfig) btnReloadConfig.hidden = false;
              showStatus('err', '配置冲突，音频转写测试已拦截：' + (res.err || '配置已在其他页面被修改或清空') + curRevTag + '。可点击上方「重新加载配置」同步最新版本后再操作');
              return;
            }
            const codeTag = (res && res.code) ? ('[' + res.code + '] ') : '';
            showStatus('err', '音频转写测试失败：' + codeTag + ((res && res.err) || '请求失败'));
            return;
          }
          const textPreview = (res.text && String(res.text).trim())
            ? ('\n识别文本：' + String(res.text).trim())
            : '\n（已发送静音测试音频，转写接口响应正常）';
          showStatus(
            'ok',
            '音频转写测试成功！模型：' + (res.model || sttConfigSnap.sttModel) +
            ' · 耗时：' + res.latencyMs + ' ms' + textPreview
          );
        } finally {
          setBusy(false);
        }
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
        if (sttMode === 'custom') {
          const preSttEp = normalizeEndpointClient(inputSttBaseUrl ? inputSttBaseUrl.value : '');
          if (preSttEp.ok) {
            if (!sttKeyBoundOrigin && inputSttApiKey && inputSttApiKey.value && lastSttBaseExactOrigin && preSttEp.exactOrigin !== lastSttBaseExactOrigin) {
              sttKeyBoundOrigin = lastSttBaseExactOrigin;
            }
            if (sttKeyBoundOrigin && preSttEp.exactOrigin !== sttKeyBoundOrigin) {
              clearBoundSttKeyIfOriginChanged(preSttEp.exactOrigin, preSttEp.isLocal);
              refreshSttPermissionBadge();
            }
            lastSttBaseExactOrigin = preSttEp.exactOrigin;
          }
        }
        const sttV = readAndValidateSttForm(false);
        if (!sttV.ok) {
          if (sttV.needStt && sttDetails) sttDetails.open = true;
          showStatus('err', sttV.err);
          return;
        }
        const saveConfig = Object.freeze(Object.assign({}, v.config, sttV.sttConfig));
        const saveEp = Object.freeze(Object.assign({}, v.ep));
        const saveSttEp = (sttV.validateNeeded && sttV.sttEp) ? Object.freeze(Object.assign({}, sttV.sttEp)) : null;
        setBusy(true);
        showStatus('', '');
        try {
          const permTargets = saveSttEp ? [saveEp, saveSttEp] : [saveEp];
          const priorPermissions = getAllGrantedOrigins();
          const granted = await requestHostPermissionsList(permTargets);
          await refreshPermissionBadge();
          await refreshSttPermissionBadge();
          if (!granted) {
            const denyTarget = saveSttEp && saveSttEp.originPattern !== saveEp.originPattern
              ? (saveEp.originPattern + ' / ' + saveSttEp.originPattern)
              : saveEp.originPattern;
            showStatus(
              'warn',
              formatPermDeniedStatus(denyTarget, '配置未保存') +
              (isEmbedded ? '（若侧栏内未弹出授权框，请点右上角「新标签页」在新窗口完成授权）' : '')
            );
            return;
          }
          const res = await sendRuntimeMessage({
            type: 'SET_AI_CONFIG',
            config: saveConfig,
            expectedRevision: loadedRevision
          });
          if (!res || !res.ok) {
            const prior = await priorPermissions;
            const newOrigins = prior.ok ? permTargets.map(function (ep) { return ep.originPattern; })
              .filter(function (pat) { return !prior.origins.includes(pat); }) : [];
            if (newOrigins.length && res && res.ok === false) {
              const [latest, clone] = await Promise.all([
                sendRuntimeMessage({ type: 'GET_AI_CONFIG', includeSecret: false }),
                sendRuntimeMessage({ type: 'GET_VOICE_CLONE_CONFIG' })
              ]);
              if (latest?.ok && clone?.ok) {
                const current = [normalizeEndpointClient(latest.baseUrl), normalizeEndpointClient(latest.sttBaseUrl)];
                const inUse = new Set(current.flatMap(function (ep) { return ep.ok ? [ep.originPattern, ep.fallbackOriginPattern] : []; }));
                if (clone.origin) inUse.add(clone.origin + '/*');
                if (latest.originPattern) inUse.add(latest.originPattern);
                if (latest.sttOriginPattern) inUse.add(latest.sttOriginPattern);
                await removeHostPermissions(newOrigins.filter(function (pat) { return !inUse.has(pat); }));
                await refreshPermissionBadge();
                await refreshSttPermissionBadge();
              }
            }
            if (res && res.code === 'CONFIG_CONFLICT') {
              const curRevTag = (res.currentRevision != null) ? ('（当前版本：v' + res.currentRevision + '）') : '';
              if (btnReloadConfig) btnReloadConfig.hidden = false;
              showStatus('err', '配置冲突，保存已拦截：' + (res.err || '配置已在其他页面被修改或清空') + curRevTag + '。可点击上方「重新加载配置」同步最新版本后再操作');
              return;
            }
            showStatus('err', '保存失败：' + ((res && res.err) || '未知错误'));
            return;
          }
          for (const ep of permTargets) {
            for (const pat of [ep.originPattern, ep.fallbackOriginPattern]) {
              if (pat && !savedOriginPatterns.includes(pat)) savedOriginPatterns.push(pat);
            }
          }
          if (saveSttEp) savedSttOriginPattern = saveSttEp.originPattern || savedSttOriginPattern;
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
              inputApiKey.placeholder = '粘贴你的自备 API Key（如 sk-...）';
            }
            syncKeyToggleBtnState();
          }
          const curSttEp = saveSttEp || normalizeEndpointClient(saveConfig.sttBaseUrl || '');
          if (saveConfig.sttMode === 'custom' && curSttEp.ok && (saveConfig.sttApiKey || sttHasKeyWithoutSecret)) {
            const nextSttMask = (res && typeof res.sttKeyMask === 'string' && res.sttKeyMask)
              ? res.sttKeyMask
              : (saveConfig.sttApiKey ? maskApiKeyClient(saveConfig.sttApiKey) : (sttKeyMaskText || savedSttKeyMask || '****'));
            if (inputSttApiKey) {
              inputSttApiKey.value = '';
              inputSttApiKey.placeholder = '已保存转写密钥（' + nextSttMask + '），留空沿用或输入新密钥覆盖';
            }
            resetSttApiKeyVisibility();
            sttHasKeyWithoutSecret = true;
            sttKeyMaskText = nextSttMask;
            savedSttKeyExists = true;
            savedSttKeyMask = nextSttMask;
            savedSttKeyOrigin = curSttEp.exactOrigin;
            sttKeyBoundOrigin = curSttEp.exactOrigin;
          } else if (saveConfig.sttMode === 'reuse_main' || !saveConfig.sttApiKey) {
            sttHasKeyWithoutSecret = false;
            sttKeyMaskText = '';
            sttKeyBoundOrigin = '';
            savedSttKeyExists = false;
            savedSttKeyMask = '';
            savedSttKeyOrigin = '';
            if (inputSttApiKey) {
              inputSttApiKey.value = '';
            }
            syncSttModeUI();
          }
          lastSttBaseExactOrigin = (saveConfig.sttMode === 'custom' && curSttEp.ok) ? curSttEp.exactOrigin : '';
          lastBaseExactOrigin = saveEp.exactOrigin;
          await refreshPermissionBadge();
          await refreshSttPermissionBadge();
          const savedOriginsLabel = saveSttEp && saveSttEp.originPattern !== saveEp.originPattern
            ? (saveEp.originPattern + ' 与 ' + saveSttEp.originPattern)
            : saveEp.originPattern;
          if (isEmbedded) {
            showStatus('ok', '已授权域名 ' + savedOriginsLabel + ' 并保存配置，正在返回主面板…');
            notifyParentEmbedded({
              type: 'UH_AI_SETTINGS_SAVED',
              ok: true,
              model: saveConfig.model || '',
              originPattern: saveEp.originPattern || ''
            });
          } else {
            showStatus('ok', '已授权域名 ' + savedOriginsLabel + ' 并保存配置！现在可以返回 Unipus 页面直接使用 AI 辅助功能。');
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
          const [grantedRes, cloneCfgRes] = await Promise.all([
            getAllGrantedOrigins(),
            sendRuntimeMessage({ type: 'GET_VOICE_CLONE_CONFIG' }, 3000)
          ]);
          const cloneOrigin = cloneCfgRes?.ok && cloneCfgRes.hasKey &&
            /^https:\/\/([a-z0-9.-]+)(?::443)?\/?$/i.exec(String(cloneCfgRes.origin || ''));
          const cloneHost = cloneOrigin ? cloneOrigin[1].toLowerCase() : '';
          const cloneKnown = Boolean(cloneCfgRes?.ok && (cloneCfgRes.hasKey === false || cloneHost));
          const isCloneOriginProtected = function (pat) {
            if (cloneKnown && !cloneHost) return false;
            const pattern = String(pat || '').toLowerCase();
            if (pattern === '<all_urls>') return true;
            const match = /^(?:https|\*):\/\/([^/]+)\//.exec(pattern);
            if (!match) return false;
            const host = match[1].replace(/:443$/, '');
            if (host === '*') return true;
            const suffix = host.startsWith('*.') ? host.slice(2) : '';
            if (cloneKnown) return host === cloneHost || Boolean(suffix && (cloneHost === suffix || cloneHost.endsWith('.' + suffix)));
            const service = 'maas.aliyuncs.com';
            return host.endsWith('.' + service) || host === service || Boolean(suffix && (suffix === service || service.endsWith('.' + suffix)));
          };
          const rawRevoke = (grantedRes.ok ? grantedRes.origins : []).concat(savedOriginPatterns);
          if (savedSttOriginPattern) {
            rawRevoke.push(savedSttOriginPattern);
          }
          const curEp = normalizeEndpointClient(inputBaseUrl ? inputBaseUrl.value : '');
          if (curEp.ok) {
            rawRevoke.push(curEp.originPattern, curEp.fallbackOriginPattern);
          }
          const curSttEp = normalizeEndpointClient(inputSttBaseUrl ? inputSttBaseUrl.value : '');
          if (curSttEp.ok) {
            rawRevoke.push(curSttEp.originPattern, curSttEp.fallbackOriginPattern);
          }
          // 保护已保存的声音克隆百炼业务空间域名授权，防止清空主 AI 配置时误撤声音克隆权限
          const toRevoke = rawRevoke.filter(function (pat) {
            return Boolean(pat) && !isCloneOriginProtected(pat);
          });
          const deferredCloneOrigins = !cloneKnown && rawRevoke.some(isCloneOriginProtected);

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
              if (p && !isProtectedOriginPattern(p) && !isCloneOriginProtected(p) && remainingCustom.indexOf(p) < 0) {
                remainingCustom.push(p);
              }
            }
          }
          try {
            if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
              window.dispatchEvent(new Event('uh-permissions-updated'));
            }
          } catch (eEv) { /* ignore */ }
          const failedList = (permRes && Array.isArray(permRes.failed)) ? permRes.failed.slice() : [];
          for (let i = 0; i < remainingCustom.length; i++) {
            if (failedList.indexOf(remainingCustom[i]) < 0) {
              failedList.push(remainingCustom[i]);
            }
          }
          savedOriginPatterns = failedList.slice();
          savedSttOriginPattern = '';
          hasKeyWithoutSecret = false;
          keyMaskText = '';
          keyBoundOrigin = '';
          savedKeyExists = false;
          savedKeyMask = '';
          savedKeyOrigin = '';
          lastBaseExactOrigin = '';
          sttMode = 'custom';
          sttHasKeyWithoutSecret = false;
          sttKeyMaskText = '';
          sttKeyBoundOrigin = '';
          savedSttKeyExists = false;
          savedSttKeyMask = '';
          savedSttKeyOrigin = '';
          lastSttBaseExactOrigin = '';

          if (inputBaseUrl) inputBaseUrl.value = '';
          if (inputApiKey) {
            inputApiKey.value = '';
            inputApiKey.type = 'password';
            inputApiKey.placeholder = '粘贴你的自备 API Key（如 sk-...）';
          }
          syncKeyToggleBtnState();
          if (inputModel) inputModel.value = '';
          if (inputTemperature) inputTemperature.value = '0.4';
          if (inputCustomPrompt) inputCustomPrompt.value = '';
          if (advancedDetails) advancedDetails.open = false;

          if (inputSttEnabled) inputSttEnabled.checked = false;
          if (inputSttBaseUrl) inputSttBaseUrl.value = '';
          if (inputSttModel) inputSttModel.value = '';
          if (inputSttApiKey) {
            inputSttApiKey.value = '';
            inputSttApiKey.type = 'password';
          }
          if (sttDetails) sttDetails.open = false;
          syncSttStatusHint();
          syncSttModeUI();
          syncSttPresetHighlight();

          syncPresetHighlight();
          await refreshPermissionBadge();
          await refreshSttPermissionBadge();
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
          } else if (deferredCloneOrigins) {
            showStatus('warn', '已清空 AI 配置。未能读取声音克隆连接，已保留可能供克隆使用的域名权限。连接恢复后可再次清理。');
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

      const sttEp = normalizeEndpointClient(res.sttBaseUrl || '');
      if (sttEp.ok) {
        [sttEp.originPattern, sttEp.fallbackOriginPattern].forEach(function (pat) {
          if (pat && savedOriginPatterns.indexOf(pat) < 0) {
            savedOriginPatterns.push(pat);
          }
        });
        savedSttOriginPattern = sttEp.originPattern || savedSttOriginPattern;
      } else if (res.sttOriginPattern) {
        if (savedOriginPatterns.indexOf(res.sttOriginPattern) < 0) {
          savedOriginPatterns.push(res.sttOriginPattern);
        }
        savedSttOriginPattern = res.sttOriginPattern;
      } else if (isManualReload) {
        savedSttOriginPattern = '';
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

      if (inputSttEnabled && (typeof res.sttEnabled === 'boolean' || isManualReload)) {
        inputSttEnabled.checked = Boolean(res.sttEnabled);
      }
      if (res.sttMode === 'reuse_main' || res.sttMode === 'custom' || isManualReload) {
        sttMode = (res.sttMode === 'reuse_main') ? 'reuse_main' : 'custom';
      }
      if (inputSttBaseUrl && (res.sttBaseUrl || isManualReload)) {
        inputSttBaseUrl.value = res.sttBaseUrl || '';
      }
      if (inputSttModel && (res.sttModel || isManualReload)) {
        inputSttModel.value = res.sttModel || '';
      }
      if (inputSttApiKey) {
        inputSttApiKey.value = '';
        if (isManualReload) {
          inputSttApiKey.type = 'password';
        }
        if (res.sttHasKey || res.sttKeyMask) {
          sttHasKeyWithoutSecret = true;
          sttKeyMaskText = res.sttKeyMask || '****';
        } else {
          sttHasKeyWithoutSecret = false;
          sttKeyMaskText = '';
        }
      }
      sttKeyBoundOrigin = (res.sttHasKey || res.sttKeyMask)
        ? (sttEp.ok ? sttEp.exactOrigin : String(res.sttExactOrigin || '').toLowerCase())
        : '';
      lastSttBaseExactOrigin = sttEp.ok ? sttEp.exactOrigin : String(res.sttExactOrigin || '').toLowerCase();
      if (res.sttHasKey || res.sttKeyMask) {
        savedSttKeyExists = true;
        savedSttKeyMask = sttKeyMaskText;
        savedSttKeyOrigin = sttKeyBoundOrigin;
      } else {
        savedSttKeyExists = false;
        savedSttKeyMask = '';
        savedSttKeyOrigin = '';
      }
      syncSttStatusHint();
      syncSttModeUI();
      syncSttPresetHighlight();
      refreshSttPermissionBadge();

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
    syncSttStatusHint();
    syncSttModeUI();
    syncSttPresetHighlight();
    refreshSttPermissionBadge();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})();
