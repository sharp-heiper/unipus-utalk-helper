(function () {
  'use strict';

  const MODEL = 'qwen-audio-3.1-tts-flash';
  const VOICE_PREFIX = 'readaloud';
  const MAX_STORED_VOICES = 50;
  const MAX_AUDIO_SECONDS = 60;
  // stable：已有可用的请求格式；其余待实测，试听成功后才可设为免录音音色
  const MODELS = new Map([
    ['qwen-audio-3.1-tts-flash', {
      label: 'Qwen 3.1 Flash', fullLabel: 'Qwen 3.1 TTS Flash', group: 'qwen', stable: true, aigcTag: true,
      regions: ['cn-beijing', 'ap-southeast-1'],
      qualityShort: '极速均衡', quality: '质量：极速均衡',
      pricing: {
        'cn-beijing': { short: '¥1.5/¥12 百万Token', price: '参考价：入 ¥1.5 / 出 ¥12 百万Token', quota: '北京含新人免费额度' },
        'ap-southeast-1': { short: '约¥1.68/¥13.64 百万Token', price: '新加坡参考价：入 ¥1.68 / 出 ¥13.64 百万Token', quota: '新加坡无免费额度' }
      }
    }],
    ['qwen-audio-3.1-tts-plus', {
      label: 'Qwen 3.1 Plus', fullLabel: 'Qwen 3.1 TTS Plus', group: 'qwen', stable: false, aigcTag: true,
      regions: ['cn-beijing', 'ap-southeast-1'],
      qualityShort: '高音质', quality: '质量：高音质推荐',
      pricing: {
        'cn-beijing': { short: '¥1.4/万字', price: '参考价：¥1.4 / 万字符', quota: '北京含 1 万字免费额度 · 待实测' },
        'ap-southeast-1': { short: '约¥2.19/万字', price: '新加坡参考价：约 ¥2.19 / 万字符', quota: '新加坡无免费额度 · 待实测' }
      }
    }],
    ['qwen-audio-3.0-tts-flash', {
      label: 'Qwen 3.0 Flash', fullLabel: 'Qwen 3.0 TTS Flash', group: 'qwen', stable: false, aigcTag: true,
      regions: ['cn-beijing', 'ap-southeast-1'],
      qualityShort: '轻量经济', quality: '质量：轻量经济',
      pricing: {
        'cn-beijing': { short: '¥1.0/万字', price: '参考价：¥1.0 / 万字符', quota: '无免费额度 · 待实测' },
        'ap-southeast-1': { short: '约¥1.12/万字', price: '新加坡参考价：约 ¥1.12 / 万字符', quota: '新加坡无免费额度 · 待实测' }
      }
    }],
    ['qwen-audio-3.0-tts-plus', {
      label: 'Qwen 3.0 Plus', fullLabel: 'Qwen 3.0 TTS Plus', group: 'qwen', stable: false, aigcTag: true,
      regions: ['cn-beijing', 'ap-southeast-1'],
      qualityShort: '高音质上代', quality: '质量：高音质（上代）',
      pricing: {
        'cn-beijing': { short: '¥1.4/万字', price: '参考价：¥1.4 / 万字符', quota: '无免费额度 · 待实测' },
        'ap-southeast-1': { short: '约¥1.50/万字', price: '新加坡参考价：约 ¥1.50 / 万字符', quota: '新加坡无免费额度 · 待实测' }
      }
    }],
    ['cosyvoice-v3.5-flash', {
      label: 'CosyVoice 3.5 Flash', fullLabel: 'CosyVoice v3.5 Flash', group: 'cosy', stable: false, aigcTag: false,
      regions: ['cn-beijing'],
      qualityShort: '最新高性价比', quality: '质量：最新高性价比',
      pricing: {
        'cn-beijing': { short: '¥0.8/万字', price: '参考价：¥0.8 / 万字符', quota: '北京含 1 万字免费额度 · 待实测' },
        'ap-southeast-1': { short: '新加坡暂不支持', price: '新加坡地域暂不支持该模型', quota: '请切回北京地域或改选其他模型' }
      }
    }],
    ['cosyvoice-v3.5-plus', {
      label: 'CosyVoice 3.5 Plus', fullLabel: 'CosyVoice v3.5 Plus', group: 'cosy', stable: false, aigcTag: false,
      regions: ['cn-beijing'],
      qualityShort: '最新高拟真', quality: '质量：最新高拟真旗舰',
      pricing: {
        'cn-beijing': { short: '¥1.5/万字', price: '参考价：¥1.5 / 万字符', quota: '北京含 1 万字免费额度 · 待实测' },
        'ap-southeast-1': { short: '新加坡暂不支持', price: '新加坡地域暂不支持该模型', quota: '请切回北京地域或改选其他模型' }
      }
    }],
    ['cosyvoice-v3-flash', {
      label: 'CosyVoice Flash', fullLabel: 'CosyVoice v3 Flash', group: 'cosy', stable: false, aigcTag: false,
      regions: ['cn-beijing', 'ap-southeast-1'],
      qualityShort: '流畅轻量', quality: '质量：流畅轻量',
      pricing: {
        'cn-beijing': { short: '¥1.0/万字', price: '参考价：¥1.0 / 万字符', quota: '无免费额度 · 待实测' },
        'ap-southeast-1': { short: '按控制台计费', price: '新加坡参考价：以控制台计费为准', quota: '新加坡无免费额度 · 待实测' }
      }
    }],
    ['cosyvoice-v3-plus', {
      label: 'CosyVoice Plus', fullLabel: 'CosyVoice v3 Plus', group: 'cosy', stable: false, aigcTag: false,
      regions: ['cn-beijing', 'ap-southeast-1'],
      qualityShort: '高拟真上代', quality: '质量：高拟真（上代）',
      pricing: {
        'cn-beijing': { short: '¥2.0/万字', price: '参考价：¥2.0 / 万字符', quota: '无免费额度 · 待实测' },
        'ap-southeast-1': { short: '按控制台计费', price: '新加坡参考价：以控制台计费为准', quota: '新加坡无免费额度 · 待实测' }
      }
    }],
    ['cosyvoice-v2', {
      label: 'CosyVoice v2', fullLabel: 'CosyVoice v2', group: 'cosy', stable: false, aigcTag: false,
      regions: ['cn-beijing'],
      qualityShort: '经典稳定', quality: '质量：经典稳定',
      pricing: {
        'cn-beijing': { short: '¥2.0/万字', price: '参考价：¥2.0 / 万字符', quota: '无免费额度 · 待实测' },
        'ap-southeast-1': { short: '新加坡暂不支持', price: '新加坡地域暂不支持该模型', quota: '请切回北京地域或改选其他模型' }
      }
    }]
  ]);
  const VERIFIED_KEY = 'voiceCloneVerified';
  const PREFERENCE_KEY = 'voiceCloneWorkspace';
  const REGIONS = ['cn-beijing', 'ap-southeast-1'];
  const AUDIO_MIME_TYPES = new Map([['wav', 'audio/wav'], ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4']]);
  const VOICE_STATES = new Map([['OK', '可用'], ['DEPLOYING', '审核中'], ['UNDEPLOYED', '未通过']]);

  const region = document.getElementById('clone-region');
  const workspace = document.getElementById('clone-workspace');
  const apiKey = document.getElementById('clone-key');
  if (!region || !workspace || !apiKey) return;
  const detailsBox = document.getElementById('voice-clone-details');
  const summaryHint = document.getElementById('clone-summary-hint');
  const toggleKeyButton = document.getElementById('clone-toggle-key');
  const remember = document.getElementById('clone-remember');
  const syncButton = document.getElementById('clone-sync');
  const clearSavedButton = document.getElementById('clone-clear-saved');
  const syncStatus = document.getElementById('clone-sync-status');
  const file = document.getElementById('clone-file');
  const authorized = document.getElementById('clone-authorized');
  const voiceSelect = document.getElementById('clone-voice');
  const textInput = document.getElementById('clone-text');
  const createButton = document.getElementById('clone-create');
  const refreshButton = document.getElementById('clone-refresh');
  const deleteButton = document.getElementById('clone-delete');
  const synthesizeButton = document.getElementById('clone-synthesize');
  const createStatus = document.getElementById('clone-create-status');
  const status = document.getElementById('clone-status');
  const result = document.getElementById('clone-result');
  const audio = document.getElementById('clone-audio');
  const download = document.getElementById('clone-download');
  const nameInput = document.getElementById('clone-name');
  const renameButton = document.getElementById('clone-rename');
  const renameRow = document.getElementById('clone-rename-row');
  const renameInput = document.getElementById('clone-rename-input');
  const renameSaveButton = document.getElementById('clone-rename-save');
  const renameCancelButton = document.getElementById('clone-rename-cancel');
  const useSynthButton = document.getElementById('clone-use-synth');
  const confirmModal = document.getElementById('clone-confirm-modal');
  const confirmTitle = document.getElementById('clone-confirm-title');
  const confirmBody = document.getElementById('clone-confirm-body');
  const confirmOk = document.getElementById('clone-confirm-ok');
  const fieldsets = ['clone-connection', 'clone-enrollment', 'clone-speech'].map(id => document.getElementById(id)).filter(Boolean);
  const NAMES_KEY = 'voiceCloneNames';
  const isEmbedded = (function () {
    try {
      return typeof location !== 'undefined' && typeof URLSearchParams === 'function'
        && new URLSearchParams(String(location.search || '')).get('embedded') === '1';
    } catch (_) {
      return false;
    }
  })();

  let voices = new Map();
  let hasCloudVoiceList = false;
  // 自定义名称只存在本机，用于显示，不改变云端音色 ID
  let voiceNames = new Map();
  let verifiedVoices = new Set();
  const modelSelect = document.getElementById('clone-model');
  const modelBadges = document.getElementById('clone-model-badges');
  const quotaStatus = document.getElementById('clone-quota-status');
  const quotaRefresh = document.getElementById('clone-quota-refresh');
  const quotaHelp = document.getElementById('clone-quota-details');
  const QUOTA_REFRESH_MS = 60_000;
  const supportsQuotaHost = typeof navigator === 'undefined' ||
    (/Windows NT/i.test(navigator.userAgent) && /\bEdg\//i.test(navigator.userAgent));
  let busy = false;
  let audioUrl = '';
  let loadingBgState = null;
  let quotaPermissionGranted = false;
  let quotaPermissionVersion = 0;
  let quotaAuthorizing = false;
  let quotaPermissionDenied = false;
  let quotaScope = '';
  let quotaQuery = null;
  let quotaOutcome = null;
  let quotaOutcomeTime = 0;
  let quotaTimer = null;
  let quotaPageSuspended = false;
  let quotaPanelVisible = !isEmbedded || window.parent === window;
  let quotaConfigRefresh = null;
  let savedBgState = {
    loaded: false,
    regionId: '',
    workspaceId: '',
    hasKey: false,
    keyMask: '',
    hostGranted: false,
    configured: false,
    readyCount: 0,
    activeVoiceId: '',
    revision: 0,
    totalVoiceCount: 0,
    maxVoices: MAX_STORED_VOICES
  };

  function isModelSupportedInRegion(modelId, regionId) {
    const spec = MODELS.get(modelId);
    if (!spec) return false;
    const allowed = Array.isArray(spec.regions) ? spec.regions : REGIONS;
    return allowed.includes(regionId);
  }

  function truncationNotice(totalCount, fromCache = false) {
    const limit = savedBgState.maxVoices;
    if (totalCount <= limit) return '';
    if (fromCache) {
      return '（最近同步有 ' + totalCount + ' 个音色，本地最多缓存前 ' + limit + ' 个，刷新音色可查看完整列表）';
    }
    return '（本次查询共 ' + totalCount + ' 个音色，扩展本地最多缓存前 ' + limit + ' 个）';
  }

  function notifyEmbeddedParent(payload) {
    if (!isEmbedded || typeof window === 'undefined' || !window.parent || window.parent === window) return;
    if (typeof window.parent.postMessage !== 'function') return;
    try {
      window.parent.postMessage(
        Object.assign({ source: 'unipus-helper-ai-settings' }, payload || {}),
        'https://ucontent.unipus.cn'
      );
    } catch (_) { /* ignore */ }
  }

  if (confirmModal && typeof confirmModal.addEventListener === 'function') {
    confirmModal.addEventListener('click', (event) => {
      if (event && event.target === confirmModal && confirmModal.open && typeof confirmModal.close === 'function') {
        try { confirmModal.close('cancel'); } catch (_) { /* ignore */ }
      }
    });
  }

  function confirmAction(title, message, okLabel = '确认') {
    if (confirmModal && typeof confirmModal.showModal === 'function') {
      if (confirmModal.open) return Promise.resolve(false);
      return new Promise((resolve) => {
        if (confirmTitle) confirmTitle.textContent = title || '确认操作';
        if (confirmBody) confirmBody.textContent = message || '';
        if (confirmOk) confirmOk.textContent = okLabel || '确认';
        let settled = false;
        const onClose = () => {
          if (settled) return;
          settled = true;
          confirmModal.removeEventListener('close', onClose);
          resolve(confirmModal.returnValue === 'confirm');
        };
        confirmModal.addEventListener('close', onClose);
        try {
          confirmModal.returnValue = 'cancel';
          confirmModal.showModal();
        } catch (_) {
          confirmModal.removeEventListener('close', onClose);
          settled = true;
          resolve(false);
        }
      });
    }
    if (!isEmbedded && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      return Promise.resolve(Boolean(window.confirm(message)));
    }
    return Promise.resolve(false);
  }

  function resetKeyVisibility() {
    if (!apiKey) return;
    apiKey.type = 'password';
    if (toggleKeyButton) {
      toggleKeyButton.textContent = '显示';
      toggleKeyButton.setAttribute('aria-pressed', 'false');
    }
  }

  function closeInlineRename() {
    if (renameRow) renameRow.hidden = true;
    if (renameInput) renameInput.value = '';
  }

  function focusVoiceCloneSection() {
    if (!detailsBox) return;
    detailsBox.open = true;
    notifyEmbeddedParent({ type: 'UH_VOICE_CLONE_TOGGLE', open: true });
    if (typeof detailsBox.scrollIntoView === 'function') {
      try { detailsBox.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) { /* ignore */ }
    }
    void refreshFreeQuota();
  }

  function hasBgBridge() {
    return typeof chrome !== 'undefined' && Boolean(chrome && chrome.runtime && typeof chrome.runtime.sendMessage === 'function');
  }

  function sendBg(payload) {
    if (!hasBgBridge()) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      const fail = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      try {
        const ret = chrome.runtime.sendMessage(payload, (res) => {
          const lastErr = chrome.runtime && chrome.runtime.lastError;
          if (lastErr) fail(new Error(lastErr.message || String(lastErr)));
          else done(res);
        });
        if (ret && typeof ret.then === 'function') {
          ret.then(done, fail);
        }
      } catch (e) {
        fail(e);
      }
    });
  }

  function canReuseSavedKey(regionId, workspaceId) {
    return hasBgBridge()
      && savedBgState.hasKey
      && savedBgState.regionId === regionId
      && savedBgState.workspaceId === workspaceId;
  }

  function showStatus(message, error = false, output = status) {
    if (!output) return;
    output.textContent = message;
    output.dataset.error = String(error);
  }

  function renderSyncStatus(customMessage, isError = false) {
    if (summaryHint) {
      if (savedBgState.activeVoiceId) {
        summaryHint.textContent = '已启用：' + voiceLabel(savedBgState.activeVoiceId);
      } else if (savedBgState.configured) {
        summaryHint.textContent = '已保存 · ' + savedBgState.readyCount + ' 个可用音色';
      } else {
        summaryHint.textContent = '未配置';
      }
      summaryHint.title = summaryHint.textContent;
    }
    if (!syncStatus) return;
    if (customMessage !== undefined) {
      showStatus(customMessage, isError, syncStatus);
      return;
    }
    if (!hasBgBridge()) {
      showStatus('', false, syncStatus);
      return;
    }
    if (!savedBgState.loaded) {
      showStatus('正在读取后台声音克隆配置…', false, syncStatus);
      return;
    }
    if (savedBgState.configured) {
      const targetInfo = savedBgState.workspaceId + ' / ' + savedBgState.regionId;
      const keyInfo = savedBgState.keyMask ? ('密钥 ' + savedBgState.keyMask) : '已保存密钥';
      const readyInfo = savedBgState.readyCount + ' 个可用音色';
      const activeInfo = savedBgState.activeVoiceId
        ? (' · 当前口语音色：' + voiceLabel(savedBgState.activeVoiceId))
        : ' · 口语音色未启用（当前使用免费 Edge）';
      const permInfo = savedBgState.hostGranted ? '' : '（需重新授权业务空间）';
      const notice = truncationNotice(savedBgState.totalVoiceCount, true);
      showStatus('已保存连接：' + targetInfo + ' · ' + keyInfo + ' · ' + readyInfo + activeInfo + permInfo + notice, !savedBgState.hostGranted, syncStatus);
    } else {
      showStatus('尚未保存连接。填好地域、业务空间 ID 与 API Key 后点击「保存连接并刷新音色」即可开始使用。', false, syncStatus);
    }
  }

  function applySavedBgState(res, hydrateForm = false, opts = {}) {
    if (!res || !res.ok) return;
    const prev = savedBgState;
    const revision = Number.isSafeInteger(res.revision) && res.revision >= 0 ? res.revision : 0;
    if (prev.loaded && revision < prev.revision) return;
    const list = Array.isArray(res.voices) ? res.voices : [];
    const readyList = Array.isArray(res.readyVoices)
      ? res.readyVoices
      : list.filter(v => v && v.status === 'OK');
    savedBgState = {
      loaded: true,
      regionId: String(res.regionId || ''),
      workspaceId: String(res.workspaceId || ''),
      hasKey: Boolean(res.hasKey),
      keyMask: String(res.keyMask || ''),
      hostGranted: Boolean(res.hostGranted),
      configured: Boolean(res.configured),
      readyCount: readyList.length,
      activeVoiceId: typeof res.activeVoiceId === 'string' ? res.activeVoiceId : '',
      revision,
      voiceIds: new Set(list.map(item => item?.id).filter(isCloneVoiceId)),
      totalVoiceCount: Number.isSafeInteger(res.totalVoiceCount) ? Math.max(res.totalVoiceCount, list.length) : list.length,
      maxVoices: (typeof res.maxVoices === 'number' && Number.isFinite(res.maxVoices) && res.maxVoices > 0) ? Math.floor(res.maxVoices) : MAX_STORED_VOICES
    };
    const currentWsBefore = workspace.value.trim().toLowerCase();
    // 另一标签页清除密钥广播：若当前表单仍停留在被清空间，同步清空输入框并取消自动保存勾选
    if (opts.syncFromBroadcast && (prev.hasKey || opts.clearedTarget) && !savedBgState.hasKey) {
      const clearedTarget = opts.clearedTarget || prev;
      const matchedClearedTarget = clearedTarget.regionId === region.value && clearedTarget.workspaceId === currentWsBefore;
      if (matchedClearedTarget) {
        apiKey.value = '';
        resetKeyVisibility();
        if (remember) remember.checked = false;
        hasCloudVoiceList = false;
        clearAudio();
      }
    }
    if (hydrateForm) {
      let regionHydrated = false;
      if (REGIONS.includes(savedBgState.regionId) && !workspace.value.trim()) {
        region.value = savedBgState.regionId;
        regionHydrated = true;
      }
      if (savedBgState.workspaceId && !workspace.value.trim()) {
        workspace.value = savedBgState.workspaceId;
      }
      if (regionHydrated) {
        renderModelOptions();
        renderModelBadges();
      }
    }
    const currentWs = workspace.value.trim().toLowerCase();
    const formMatchesSaved = Boolean(savedBgState.workspaceId)
      && savedBgState.regionId === region.value
      && savedBgState.workspaceId === currentWs;
    // 显式输入的临时密钥有独立的列表；后台只补齐当前保存连接的缓存视图。
    if (formMatchesSaved && !apiKey.value.trim() && (hydrateForm || opts.syncFromBroadcast)) {
      const selectedId = voiceSelect.value;
      const removed = opts.removedVoice;
      const removedId = removed && removed.regionId === region.value && removed.workspaceId === currentWs
        ? removed.id
        : '';
      if (!hasCloudVoiceList || savedBgState.totalVoiceCount <= list.length) {
        const nextMap = new Map();
        for (const item of list) {
          if (item && isCloneVoiceId(item.id)) {
            nextMap.set(item.id, VOICE_STATES.has(item.status) ? item.status : 'DEPLOYING');
          }
        }
        voices = nextMap;
      } else if (removedId) {
        voices.delete(removedId);
      }
      if (selectedId && !voices.has(selectedId)) {
        closeInlineRename();
        clearAudio();
      }
      let namesChanged = removedId ? voiceNames.delete(removedId) : false;
      let verifiedChanged = removedId ? verifiedVoices.delete(removedId) : false;
      for (const item of list) {
        if (!item || !isCloneVoiceId(item.id)) continue;
        const savedName = sanitizeName(item.name);
        if (opts.syncFromBroadcast) {
          if (savedName) {
            if (voiceNames.get(item.id) !== savedName) {
              voiceNames.set(item.id, savedName);
              namesChanged = true;
            }
          } else if (voiceNames.has(item.id)) {
            voiceNames.delete(item.id);
            namesChanged = true;
          }
        } else if (savedName && !voiceNames.has(item.id)) {
          voiceNames.set(item.id, savedName);
          namesChanged = true;
        }
        if (item.verified === true && !verifiedVoices.has(item.id)) {
          verifiedVoices.add(item.id);
          verifiedChanged = true;
        }
      }
      if (namesChanged) saveNames();
      if (verifiedChanged) saveVerified();
      renderVoices(selectedId || savedBgState.activeVoiceId);
    }
    if (savedBgState.hasKey && formMatchesSaved) {
      apiKey.placeholder = savedBgState.keyMask
        ? ('已保存密钥（' + savedBgState.keyMask + '），留空即直接复用')
        : '已保存密钥，留空即直接复用';
    } else {
      apiKey.placeholder = '粘贴该地域的百炼 API Key（如 sk-...）';
    }
    renderSyncStatus();
    updateControls();
    void refreshFreeQuota();
  }

  function updateControls() {
    const selectedId = voiceSelect.value;
    const selectedVoice = voices.get(selectedId);
    const currentWs = workspace.value.trim().toLowerCase();
    const currentModel = (modelSelect && MODELS.has(modelSelect.value)) ? modelSelect.value : MODEL;
    const modelSupported = isModelSupportedInRegion(currentModel, currentRegionId());
    for (const fieldset of fieldsets) fieldset.disabled = busy;
    createButton.disabled = busy || !file.files.length || !authorized.checked || !modelSupported;
    deleteButton.disabled = busy || !selectedVoice;
    if (renameButton) renameButton.disabled = busy || !selectedVoice;
    if (useSynthButton) {
      const isActive = Boolean(selectedId && savedBgState.activeVoiceId === selectedId);
      const canActivate = Boolean(selectedVoice === 'OK' && isUsableForSync(selectedId));
      useSynthButton.textContent = isActive ? '停用口语音色' : '启用为口语音色';
      useSynthButton.disabled = busy || !hasBgBridge() || !savedBgState.loaded || (!isActive && !canActivate);
    }
    synthesizeButton.disabled = busy || selectedVoice !== 'OK' || !textInput.value.trim();
    if (remember) remember.disabled = busy;
    if (syncButton) {
      const wouldPersistUnchecked = Boolean(remember && !remember.checked && (apiKey.value.trim() || !canReuseSavedKey(region.value, currentWs)));
      syncButton.disabled = busy || !hasBgBridge() || !savedBgState.loaded || wouldPersistUnchecked;
    }
    if (clearSavedButton) clearSavedButton.disabled = busy || !hasBgBridge() || !savedBgState.hasKey;
    if (toggleKeyButton) {
      const hasInput = Boolean(apiKey.value);
      const maskedSaved = !hasInput && canReuseSavedKey(region.value, currentWs);
      if (!hasInput && apiKey.type !== 'password') apiKey.type = 'password';
      if (maskedSaved) {
        toggleKeyButton.disabled = true;
        toggleKeyButton.textContent = '已掩码';
        toggleKeyButton.setAttribute('aria-pressed', 'false');
        toggleKeyButton.title = '出于安全隔离，已保存的密钥不回显明文；留空即可沿用，输入新密钥时可切换显示';
      } else if (!hasInput) {
        toggleKeyButton.disabled = true;
        toggleKeyButton.textContent = '显示';
        toggleKeyButton.setAttribute('aria-pressed', 'false');
        toggleKeyButton.title = '输入密钥后可切换显示/隐藏';
      } else {
        const showing = apiKey.type === 'text';
        toggleKeyButton.disabled = busy;
        toggleKeyButton.textContent = showing ? '隐藏' : '显示';
        toggleKeyButton.setAttribute('aria-pressed', showing ? 'true' : 'false');
        toggleKeyButton.title = '';
      }
    }
  }

  function isCloneVoiceId(id) {
    return Boolean(modelOf(id));
  }

  // 音色 ID 形如「目标模型-前缀-随机串」，据此反查绑定的模型
  function modelOf(id) {
    if (typeof id !== 'string') return '';
    for (const model of MODELS.keys()) {
      const prefix = model + '-' + VOICE_PREFIX + '-';
      if (id.startsWith(prefix) && id.length > prefix.length) return model;
    }
    return '';
  }

  function isUsableForSync(id) {
    const spec = MODELS.get(modelOf(id));
    return Boolean(spec) && (spec.stable || verifiedVoices.has(id));
  }

  function saveVerified() {
    try {
      localStorage.setItem(VERIFIED_KEY, JSON.stringify(Array.from(verifiedVoices).slice(-50)));
    } catch (_) { /* 存储不可用时仅本页生效 */ }
  }

  function speechBody(voice, text) {
    const model = modelOf(voice);
    const spec = MODELS.get(model);
    const input = { text, voice, format: 'mp3' };
    if (spec && spec.aigcTag) input.enable_aigc_tag = true;
    return { model, input };
  }

  function sanitizeName(value) {
    return String(value || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 20);
  }

  function saveNames() {
    try {
      localStorage.setItem(NAMES_KEY, JSON.stringify(Object.fromEntries(Array.from(voiceNames).slice(-50))));
    } catch (_) { /* 存储不可用时仅本页生效 */ }
  }

  function voiceLabel(id) {
    const model = modelOf(id);
    const spec = MODELS.get(model);
    const base = voiceNames.get(id) || id.slice((model + '-' + VOICE_PREFIX + '-').length);
    if (!spec) return base;
    return base + '（' + spec.label + (!spec.stable && !verifiedVoices.has(id) ? ' · 待实测' : '') + '）';
  }

  function currentRegionId() {
    return REGIONS.includes(region && region.value) ? region.value : 'cn-beijing';
  }

  function pricingFor(spec, regionId) {
    if (!spec || !spec.pricing) return { short: '', price: '', quota: '' };
    return spec.pricing[regionId] || spec.pricing['cn-beijing'] || { short: '', price: '', quota: '' };
  }

  function renderModelOptions() {
    if (!modelSelect || typeof modelSelect.querySelectorAll !== 'function') return;
    const regionId = currentRegionId();
    const opts = modelSelect.querySelectorAll('option');
    let firstSupported = '';
    for (const opt of opts) {
      const spec = MODELS.get(opt.value);
      if (!spec) continue;
      const supported = isModelSupportedInRegion(opt.value, regionId);
      opt.disabled = !supported;
      if (supported && !firstSupported) firstSupported = opt.value;
      if (!supported) {
        opt.textContent = spec.fullLabel + '（当前地域暂不支持）';
      } else {
        const p = pricingFor(spec, regionId);
        const tag = spec.stable ? '默认' : '待实测';
        opt.textContent = spec.fullLabel + ' · ' + spec.qualityShort + ' · ' + p.short + '（' + tag + '）';
      }
    }
    if (modelSelect.value && !isModelSupportedInRegion(modelSelect.value, regionId)) {
      modelSelect.value = isModelSupportedInRegion(MODEL, regionId) ? MODEL : (firstSupported || MODEL);
    }
  }

  function renderModelBadges() {
    if (!modelBadges) return;
    const id = (modelSelect && MODELS.has(modelSelect.value)) ? modelSelect.value : MODEL;
    const spec = MODELS.get(id);
    modelBadges.textContent = '';
    if (!spec) return;
    const p = pricingFor(spec, currentRegionId());
    const items = [
      { text: spec.quality, tone: 'quality' },
      { text: p.price, tone: 'price' },
      { text: p.quota ? '额度政策 · ' + p.quota : '', tone: 'quota' }
    ];
    for (const item of items) {
      if (!item.text) continue;
      const span = document.createElement('span');
      span.className = 'model-badge';
      span.dataset.tone = item.tone;
      span.textContent = item.text;
      modelBadges.appendChild(span);
    }
  }

  function nativeQuotaPermission(method) {
    if (!supportsQuotaHost || !hasBgBridge() || typeof chrome.permissions?.[method] !== 'function') return Promise.resolve(false);
    return new Promise((resolve) => {
      try {
        const pending = chrome.permissions[method]({ permissions: ['nativeMessaging'] }, (granted) => {
          resolve(!chrome.runtime.lastError && granted === true);
        });
        if (pending && typeof pending.then === 'function') pending.then(value => resolve(value === true), () => resolve(false));
      } catch (_) {
        resolve(false);
      }
    });
  }

  const quotaErrors = new Map([
    ['NATIVE_PERMISSION', '查询需要浏览器授权连接本机额度助手。'],
    ['HOST_UNAVAILABLE', '未连接本机额度助手。'],
    ['CLI_NOT_FOUND', '额度助手找不到百炼 CLI。'],
    ['CONSOLE_LOGIN_REQUIRED', '请用本业务空间所属的百炼账号登录 CLI 控制台。'],
    ['WORKSPACE_MISMATCH', 'CLI 控制台账号未找到此业务空间，请核对登录的百炼账号。'],
    ['QUOTA_UNAVAILABLE', '暂未取得官方额度数据，请稍后刷新。'],
    ['UNSUPPORTED_REGION', '新人免费额度仅适用于北京地域。'],
    ['INVALID_CONFIG', '请先保存当前百炼连接，再查询额度。'],
    ['UNSUPPORTED_MODEL', '当前模型暂无法在此查询额度。']
  ]);
  const QUOTA_DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

  function quotaDateLabel(value) {
    if (typeof value === 'string' && QUOTA_DATE_ONLY.test(value)) return value;
    if (!value || !['number', 'string'].includes(typeof value)) return '';
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '';
  }

  function formatQuotaOutcome(outcome) {
    if (!outcome.ok) return quotaErrors.get(outcome.code) || quotaErrors.get('QUOTA_UNAVAILABLE');
    const queriedAt = quotaDateLabel(outcome.checkedAt);
    const timeLabel = queriedAt ? ' · 查询于 ' + queriedAt : '';
    const record = outcome.quota;
    if (!record) return '百炼未返回该模型的免费额度记录' + timeLabel;
    const unit = record.unit === 'tokens' ? ' Token' : (record.unit === 'characters' ? ' 字符' : '');
    const amount = value => Number.isFinite(value) && value >= 0 ? value.toLocaleString('zh-CN') : '';
    const remaining = amount(record.remaining);
    const total = amount(record.total);
    const expires = quotaDateLabel(record.expiresAt);
    let balance = remaining ? '剩余 ' + remaining + (total ? ' / ' + total : '') + unit : '百炼未返回剩余额度';
    if (record.expired === true) {
      balance = '已到期';
    } else if (expires) {
      // 日期型有效期按北京自然日判断，保留服务端原始日期，不推断当天的到期时点。
      const expiry = QUOTA_DATE_ONLY.test(String(record.expiresAt))
        ? Date.parse(record.expiresAt + 'T23:59:59.999+08:00') : new Date(record.expiresAt).getTime();
      if (expiry < Date.now()) balance = '已到期';
    }
    return balance + (expires ? ' · 到期 ' + expires : '') + timeLabel;
  }

  function renderFreeQuota() {
    if (!quotaStatus || !quotaRefresh) return null;
    const regionId = currentRegionId();
    const workspaceId = workspace.value.trim().toLowerCase();
    const model = modelSelect?.value || MODEL;
    const visible = quotaPanelVisible && !quotaPageSuspended && Boolean(detailsBox?.open) && document.visibilityState !== 'hidden';
    let reason = '';
    if (!supportsQuotaHost || !hasBgBridge() || typeof chrome.permissions?.request !== 'function') reason = '本机额度助手仅支持 Windows 版 Microsoft Edge。';
    else if (regionId !== 'cn-beijing') reason = quotaErrors.get('UNSUPPORTED_REGION');
    else if (!savedBgState.loaded || quotaConfigRefresh) reason = '正在核对声音克隆连接…';
    else if (!canReuseSavedKey(regionId, workspaceId) || apiKey.value.trim()) reason = quotaErrors.get('INVALID_CONFIG');
    else if (!isModelSupportedInRegion(model, regionId)) reason = quotaErrors.get('UNSUPPORTED_MODEL');

    const scope = JSON.stringify([visible, regionId, workspaceId, model, savedBgState.revision, quotaPermissionGranted, reason]);
    if (scope !== quotaScope) {
      quotaScope = scope;
      quotaQuery = null;
      quotaOutcome = null;
      quotaOutcomeTime = 0;
      clearQuotaTimer();
    }
    const needsSetup = quotaOutcome && ['HOST_UNAVAILABLE', 'CLI_NOT_FOUND', 'CONSOLE_LOGIN_REQUIRED', 'WORKSPACE_MISMATCH'].includes(quotaOutcome.code);
    if (quotaHelp) quotaHelp.hidden = !needsSetup;
    quotaRefresh.textContent = quotaPermissionGranted ? '刷新额度' : '授权查看额度';
    quotaRefresh.disabled = !visible || Boolean(reason) || quotaAuthorizing || Boolean(quotaQuery);
    let message = reason;
    if (!message) {
      if (quotaAuthorizing) message = '等待浏览器授权…';
      else if (quotaQuery) message = '正在查询百炼额度…';
      else if (quotaOutcome) message = formatQuotaOutcome(quotaOutcome);
      else if (quotaPermissionGranted) message = '等待查询百炼额度。';
      else message = quotaPermissionDenied ? '浏览器未授予额度查询权限。' : '连接本机额度助手后，可查询百炼账号余额。';
    }
    showStatus(message, Boolean(quotaOutcome && !quotaOutcome.ok), quotaStatus);
    return { visible, reason, model, regionId, workspaceId };
  }

  function clearQuotaTimer() {
    if (quotaTimer === null) return;
    clearTimeout(quotaTimer);
    quotaTimer = null;
  }

  function scheduleQuotaRefresh(target) {
    clearQuotaTimer();
    if (!target?.visible || target.reason || !quotaPermissionGranted || !quotaOutcome) return;
    quotaTimer = setTimeout(() => {
      quotaTimer = null;
      void refreshFreeQuota();
    }, Math.max(0, QUOTA_REFRESH_MS - (Date.now() - quotaOutcomeTime)));
  }

  async function refreshFreeQuota(force = false) {
    const target = renderFreeQuota();
    if (!target?.visible || target.reason || !quotaPermissionGranted || quotaAuthorizing || quotaQuery) return;
    if (!force && quotaOutcome && Date.now() - quotaOutcomeTime < QUOTA_REFRESH_MS) {
      scheduleQuotaRefresh(target);
      return;
    }
    clearQuotaTimer();
    const request = {};
    quotaQuery = request;
    quotaOutcome = null;
    renderFreeQuota();
    let response;
    try {
      response = await sendBg({ type: 'GET_VOICE_CLONE_FREE_QUOTA', model: target.model, regionId: target.regionId, workspaceId: target.workspaceId });
    } catch (_) { /* 额度状态由下方统一显示 */ }
    renderFreeQuota();
    if (quotaQuery !== request) return;
    quotaQuery = null;
    if (response?.code === 'NATIVE_PERMISSION') {
      quotaPermissionVersion++;
      quotaPermissionGranted = false;
    } else {
      quotaOutcome = response && (response.ok === false || (response.ok === true && Object.hasOwn(response, 'quota')))
        ? response : { ok: false, code: 'QUOTA_UNAVAILABLE' };
      quotaOutcomeTime = Date.now();
    }
    scheduleQuotaRefresh(renderFreeQuota());
  }

  async function readQuotaPermission() {
    if (!quotaRefresh || quotaAuthorizing) return;
    const version = ++quotaPermissionVersion;
    const granted = await nativeQuotaPermission('contains');
    if (quotaPermissionVersion !== version) return;
    quotaPermissionGranted = granted;
    void refreshFreeQuota();
  }

  function renderVoices(selectedId) {
    voiceSelect.textContent = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = voices.size ? '选择音色' : '暂无音色，先创建或刷新';
    voiceSelect.appendChild(placeholder);
    for (const [id, state] of voices) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = voiceLabel(id) + ' · ' + (VOICE_STATES.get(state) || '状态待确认');
      voiceSelect.appendChild(option);
    }
    voiceSelect.value = voices.has(selectedId) ? selectedId : (voices.keys().next().value || '');
    updateControls();
  }

  function clearAudio() {
    if (!audioUrl) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    URL.revokeObjectURL(audioUrl);
    audioUrl = '';
    download.removeAttribute('href');
    result.hidden = true;
  }

  function getConnection() {
    const workspaceId = workspace.value.trim().toLowerCase();
    const regionId = region.value;
    const key = apiKey.value.trim();
    if (!REGIONS.includes(regionId) || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(workspaceId)) {
      throw new Error('请选择业务空间的地域，并填写有效的业务空间 ID。');
    }
    if (/^\d+$/.test(workspaceId)) {
      throw new Error('这串纯数字看起来是阿里云账号 ID，不是业务空间 ID。请到百炼控制台「业务空间」详情页复制业务空间 ID（形如 ws-xxxx 或 llm-xxxx）。');
    }
    const useSavedKey = !key && canReuseSavedKey(regionId, workspaceId);
    if (!useSavedKey && !/^[!-~]+$/.test(key)) throw new Error('请填写该地域的百炼 API Key。');
    const origin = 'https://' + workspaceId + '.' + regionId + '.maas.aliyuncs.com';
    const revision = savedBgState.loaded ? savedBgState.revision : null;
    return { origin, workspaceId, regionId, key, useSavedKey, revision };
  }

  async function fetchSavedBgState(hydrateForm, opts) {
    const res = await sendBg({ type: 'GET_VOICE_CLONE_CONFIG' });
    if (!res || !res.ok) throw new Error((res && res.err) || '无法读取后台声音克隆配置。');
    applySavedBgState(res, hydrateForm, opts);
  }

  function ensureBgStateLoaded() {
    if (!hasBgBridge() || savedBgState.loaded || loadingBgState) return;
    renderSyncStatus();
    loadingBgState = fetchSavedBgState(true)
      .catch(() => {
        if (!savedBgState.loaded) renderSyncStatus('无法读取后台声音克隆配置，请刷新本页后重试。', true);
      })
      .finally(() => { loadingBgState = null; });
  }

  async function runAction(message, action, output = status) {
    if (busy) return;
    try {
      const connection = getConnection();
      busy = true;
      updateControls();
      showStatus(message, false, output);
      // 权限申请必须在按钮的用户手势中发起。
      if (!await chrome.permissions.request({ origins: [connection.origin + '/*'] })) {
        throw new Error('请授权访问所选百炼业务空间后重试。'
          + (isEmbedded ? '（若侧栏内未弹出授权框，请点右上角「新标签页」在新窗口完成授权）' : ''));
      }
      ensureBgStateLoaded();
      try {
        localStorage.setItem(PREFERENCE_KEY, JSON.stringify({ regionId: connection.regionId, workspaceId: connection.workspaceId }));
      } catch (_) { /* 存储不可用时仍可使用当前页面 */ }
      await action(connection);
    } catch (error) {
      showStatus(error.message, true, output);
    } finally {
      busy = false;
      updateControls();
    }
  }

  function providerError(payload, statusCode) {
    const code = payload?.code;
    const safeCode = /^[\w.-]{1,80}$/.test(code || '') ? code : '';
    if (safeCode === 'Arrearage') {
      return new Error('阿里云账号已欠费（Arrearage），请先到阿里云「费用与成本」控制台结清欠费或充值后再试。');
    }
    if (safeCode === 'AllocationQuota.FreeTierOnly') {
      return new Error('当前模型已开启「免费额度用完即停」且免费额度已用完（或无免费额度）。可到百炼控制台关闭该模型的「免费额度用完即停」开关（关闭后转为按量付费），或改用仍有免费额度的模型。');
    }
    if (statusCode === 401 || statusCode === 403) {
      const suffix = safeCode ? ('（' + safeCode + '）') : ('（HTTP ' + statusCode + '）');
      return new Error('百炼拒绝访问' + suffix + '。请核对 API Key、地域、业务空间，以及该业务空间是否开通了当前模型的 HTTP 调用权限。');
    }
    if (statusCode === 429) return new Error('百炼请求过于频繁，请稍后重试。');
    if (code === 'BadRequest.IllegalEndpoint') {
      return new Error('百炼不认可当前接入地址（BadRequest.IllegalEndpoint）。请核对业务空间 ID（形如 ws-xxxx 或 llm-xxxx）及其所属地域。');
    }
    const detail = safeCode || ('HTTP ' + statusCode);
    return new Error('百炼请求失败（' + detail + '）。');
  }

  function readSpeechStream(stream) {
    const chunks = [];
    let complete = false;
    for (const event of stream.replace(/\r\n?/g, '\n').split('\n\n')) {
      const data = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (!data || data === '[DONE]') continue;
      let message;
      try { message = JSON.parse(data); } catch (_) { throw new Error('百炼返回了无法读取的音频流。'); }
      if (message?.code) throw providerError(message, 200);
      const output = message?.output;
      if (output?.audio?.data) {
        try {
          chunks.push(Uint8Array.from(atob(output.audio.data), character => character.charCodeAt(0)));
        } catch (_) {
          throw new Error('百炼返回了无法读取的音频数据。');
        }
      }
      if (output?.finish_reason === 'stop') complete = true;
    }
    if (!complete || !chunks.length) throw new Error('百炼未返回完整音频，请重试。');
    return new Blob(chunks, { type: 'audio/mpeg' });
  }

  async function callBailianViaBg(connection, body, speech = false) {
    const input = (body && body.input) || {};
    const payload = {
      type: 'VOICE_CLONE_API',
      regionId: connection.regionId,
      workspaceId: connection.workspaceId,
      action: speech ? 'synthesize' : input.action
    };
    if (connection.key) {
      payload.apiKey = connection.key;
    } else if (connection.revision !== null && connection.revision !== undefined) {
      payload.expectedRevision = connection.revision;
    }
    if (speech) {
      payload.voiceId = input.voice || (body.parameters && body.parameters.voice);
      payload.text = input.text;
    } else if (input.action === 'create_voice') {
      payload.audio = input.audio;
      payload.targetModel = input.target_model;
    } else if (input.action === 'query_voice' || input.action === 'delete_voice') {
      payload.voiceId = input.voice_id;
    } else if (input.action === 'list_voice') {
      payload.pageSize = input.page_size;
      payload.pageIndex = input.page_index;
    }
    const res = await sendBg(payload);
    if (!res || !res.ok) {
      if (res && res.code === 'CONFIG_CONFLICT') {
        fetchSavedBgState(false, { syncFromBroadcast: true }).catch(() => { /* ignore */ });
      }
      throw new Error((res && res.err) || '百炼后台代理请求失败。');
    }
    if (speech) {
      if (!res.b64) throw new Error('百炼未返回完整音频，请重试。');
      return new Blob([Uint8Array.from(atob(res.b64), c => c.charCodeAt(0))], { type: 'audio/mpeg' });
    }
    return res.output;
  }

  async function callBailian(connection, endpoint, body, speech = false) {
    if (connection.useSavedKey) {
      return callBailianViaBg(connection, body, speech);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    const headers = { Authorization: 'Bearer ' + connection.key, 'Content-Type': 'application/json' };
    if (speech) headers['X-DashScope-SSE'] = 'enable';
    try {
      const response = await fetch(connection.origin + '/api/v1/services/audio/tts/' + endpoint, {
        method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal,
        credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer'
      });
      if (speech && response.ok && (response.headers.get('content-type') || '').includes('text/event-stream')) {
        return readSpeechStream(await response.text());
      }
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.code) throw providerError(payload, response.status);
      if (speech || !payload?.output) throw new Error('百炼返回了不完整的数据。');
      return payload.output;
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(body.input.action === 'create_voice'
          ? '创建音色请求超时，请先刷新音色列表确认结果。'
          : '百炼请求超时，请重试。');
      }
      if (error instanceof TypeError) throw new Error('连接百炼失败，请检查网络后重试。');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  function manageVoice(connection, input) {
    return callBailian(connection, 'customization', { model: 'voice-enrollment', input });
  }

  async function fetchAllVoices(connection) {
    const refreshed = new Map();
    const seen = new Set();
    const pageSize = 10;
    for (let pageIndex = 0; ; pageIndex++) {
      const { voice_list: page } = await manageVoice(connection, {
        action: 'list_voice', prefix: VOICE_PREFIX, page_size: pageSize, page_index: pageIndex
      });
      if (!Array.isArray(page)) throw new Error('百炼未返回有效的音色列表。');
      const previousCount = seen.size;
      for (const entry of page) {
        if (typeof entry?.voice_id !== 'string') continue;
        seen.add(entry.voice_id);
        if (MODELS.has(entry.target_model) && modelOf(entry.voice_id) === entry.target_model) {
          refreshed.set(entry.voice_id, entry.status || 'DEPLOYING');
        }
      }
      if (page.length < pageSize || seen.size === previousCount) break;
    }
    return refreshed;
  }

  function voicesForStorage() {
    return Array.from(voices, ([id, status]) => ({
      id, status, name: voiceNames.get(id) || '', verified: verifiedVoices.has(id)
    }));
  }

  async function syncToBackground(connection, changes, { saveConnection = false, allowConcurrentChanges = false } = {}) {
    const isSavedTargetDeletion = Boolean(changes.deleteVoiceId) && canReuseSavedKey(connection.regionId, connection.workspaceId);
    if (!hasBgBridge() || (!saveConnection && !connection.useSavedKey && !isSavedTargetDeletion)) return null;
    if (saveConnection && connection.key && (!remember || !remember.checked)) {
      return {
        ok: false,
        code: 'REMEMBER_UNCHECKED',
        err: '未勾选「保存密钥与音色列表到扩展后台」，密钥仅在当前页临时使用。'
      };
    }
    if (!allowConcurrentChanges && (connection.revision === null || connection.revision !== savedBgState.revision)) {
      return {
        ok: false,
        code: 'CONFIG_CONFLICT',
        err: '后台配置已更改，请核对当前连接后重试。'
      };
    }
    const patch = {
      regionId: connection.regionId,
      workspaceId: connection.workspaceId,
      requireSameTarget: !saveConnection || !connection.key,
      ...changes
    };
    if (saveConnection && connection.key) patch.apiKey = connection.key;
    if (!allowConcurrentChanges) patch.expectedRevision = connection.revision;
    const res = await sendBg({ type: 'SET_VOICE_CLONE_CONFIG', config: patch });
    if (res && res.ok) {
      if (Number.isSafeInteger(res.revision) && res.revision < savedBgState.revision) {
        return { ok: false, code: 'CONFIG_CONFLICT', err: '后台配置已更改，请核对当前连接后重试。' };
      }
      if (saveConnection && connection.key) apiKey.value = '';
      applySavedBgState(res, false);
    } else if (res && (res.code === 'TARGET_MISMATCH' || res.code === 'CONFIG_CONFLICT')) {
      try { await fetchSavedBgState(false, { syncFromBroadcast: true }); } catch (_) { /* 保留冲突提示 */ }
    }
    return res;
  }

  function parseWavDurationSeconds(u8) {
    if (!u8 || u8.byteLength < 44) return null;
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    // RIFF .... WAVE
    if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) return null;
    let offset = 12;
    let byteRate = 0;
    let dataSize = 0;
    while (offset + 8 <= u8.byteLength) {
      const chunkId = view.getUint32(offset, false);
      const chunkSize = view.getUint32(offset + 4, true);
      const dataOffset = offset + 8;
      if (dataOffset + chunkSize > u8.byteLength) return null;
      if (chunkId === 0x666d7420 && chunkSize >= 16) {
        const format = view.getUint16(dataOffset, true);
        if (format !== 1 && format !== 3) return null;
        const sampleRate = view.getUint32(dataOffset + 4, true);
        const blockAlign = view.getUint16(dataOffset + 12, true);
        byteRate = sampleRate * blockAlign;
        if (byteRate !== view.getUint32(dataOffset + 8, true)) return null;
      } else if (chunkId === 0x64617461) {
        dataSize = chunkSize;
        if (byteRate > 0) break;
      }
      const step = 8 + chunkSize + (chunkSize & 1);
      if (step <= 8 || offset + step > u8.byteLength + 1) break;
      offset += step;
    }
    if (byteRate > 0 && dataSize > 0) return dataSize / byteRate;
    return null;
  }

  function decodeBase64ToBytes(base64) {
    try {
      const bin = atob(base64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch (_) {
      return null;
    }
  }

  async function probeAudioDurationSeconds(bytes) {
    const wavSec = parseWavDurationSeconds(bytes);
    if (wavSec !== null && Number.isFinite(wavSec) && wavSec > 0) return wavSec;
    const AudioCtx = (typeof AudioContext === 'function' && AudioContext)
      || (typeof webkitAudioContext === 'function' && webkitAudioContext)
      || null;
    if (AudioCtx && bytes && bytes.byteLength >= 16) {
      let ctx = null;
      try {
        ctx = new AudioCtx();
        const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        const decoded = await ctx.decodeAudioData(copy);
        if (decoded && Number.isFinite(decoded.duration) && decoded.duration > 0) {
          return decoded.duration;
        }
      } catch (_) { /* 回退忽略 */ } finally {
        if (ctx && typeof ctx.close === 'function') {
          try { await ctx.close(); } catch (_) { /* ignore */ }
        }
      }
    }
    return null;
  }

  async function verifyPlayableAudio(blob) {
    const AudioCtx = (typeof AudioContext === 'function' && AudioContext)
      || (typeof webkitAudioContext === 'function' && webkitAudioContext)
      || null;
    if (!AudioCtx) return true;
    let ctx = null;
    try {
      const buf = typeof blob.arrayBuffer === 'function' ? await blob.arrayBuffer() : null;
      if (!buf || buf.byteLength < 4) return false;
      ctx = new AudioCtx();
      const decoded = await ctx.decodeAudioData(buf.slice(0));
      return Boolean(decoded && Number.isFinite(decoded.duration) && decoded.duration > 0.02);
    } catch (_) {
      return false;
    } finally {
      if (ctx && typeof ctx.close === 'function') {
        try { await ctx.close(); } catch (_) { /* ignore */ }
      }
    }
  }

  function clearSelectedFile() {
    file.value = '';
    try {
      if (typeof DataTransfer === 'function') {
        file.files = new DataTransfer().files;
      } else if (Array.isArray(file.files) && file.files.length) {
        file.files = [];
      }
    } catch (_) { /* 真实浏览器中 file.value = '' 已清空文件列表 */ }
  }

  async function readReference(sample, mimeType) {
    let bytes = null;
    if (sample && typeof sample.arrayBuffer === 'function') {
      try {
        bytes = new Uint8Array(await sample.arrayBuffer());
      } catch (_) { /* 回退 FileReader */ }
    }
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const base64 = String(reader.result || '').split(',')[1];
        if (base64) resolve('data:' + mimeType + ';base64,' + base64);
        else reject(new Error('无法读取参考录音。'));
      };
      reader.onerror = () => reject(new Error('无法读取参考录音。'));
      reader.readAsDataURL(sample);
    });
    if (!bytes) {
      bytes = decodeBase64ToBytes(dataUrl.split(',')[1] || '');
    }
    const duration = await probeAudioDurationSeconds(bytes);
    if (duration === null) {
      throw new Error('无法读取参考录音的时长，请换用可解码的 WAV、MP3 或 M4A 录音。');
    }
    if (duration > MAX_AUDIO_SECONDS) {
      throw new Error('参考录音时长约 ' + Math.ceil(duration) + ' 秒，超过百炼 ' + MAX_AUDIO_SECONDS + ' 秒上限，请裁剪至 10–20 秒后重试。');
    }
    if (duration < 0.5) {
      throw new Error('参考录音过短（不足 0.5 秒），请提供 10–20 秒清晰单人朗读。');
    }
    return dataUrl;
  }

  createButton.addEventListener('click', () => {
    const sample = file.files[0];
    if (!sample || !authorized.checked) return;
    const targetModel = (modelSelect && MODELS.has(modelSelect.value)) ? modelSelect.value : MODEL;
    if (!isModelSupportedInRegion(targetModel, currentRegionId())) {
      showStatus('所选模型暂不支持当前地域，请切换地域或改选其他模型。', true, createStatus);
      return;
    }
    const mimeType = AUDIO_MIME_TYPES.get(sample.name.split('.').pop().toLowerCase());
    if (!mimeType || sample.size <= 0 || sample.size > 10_000_000) {
      showStatus('请选择 10 MB 以内的 WAV、MP3 或 M4A 录音。', true, createStatus);
      return;
    }
    return runAction('正在上传样本并创建音色…', async connection => {
      const audioDataUrl = await readReference(sample, mimeType);
      const output = await manageVoice(connection, {
        action: 'create_voice', target_model: targetModel, prefix: VOICE_PREFIX, audio: audioDataUrl
      });
      const id = output.voice_id;
      if (!isCloneVoiceId(id)) throw new Error('百炼没有返回有效音色 ID，请刷新音色列表。');
      const customName = sanitizeName(nameInput && nameInput.value);
      if (customName) {
        voiceNames.set(id, customName);
        saveNames();
      }
      if (nameInput) nameInput.value = '';
      clearSelectedFile();
      authorized.checked = false;
      clearAudio();
      let finalState = 'DEPLOYING';
      voices.set(id, finalState);
      renderVoices(id);
      try {
        const { status: state } = await manageVoice(connection, { action: 'query_voice', voice_id: id });
        finalState = VOICE_STATES.has(state) ? state : 'DEPLOYING';
        voices.set(id, finalState);
        renderVoices(id);
        if (state === 'OK') showStatus('音色已就绪，可以合成朗读。', false, createStatus);
        else if (state === 'UNDEPLOYED') showStatus('音色未通过百炼审核，可删除后换一段录音。', true, createStatus);
        else showStatus('音色已创建。请稍后点击「刷新音色」查看审核状态。', false, createStatus);
      } catch (_) {
        showStatus('音色已创建。请稍后点击「刷新音色」查看审核状态。', false, createStatus);
      }
      if (connection.useSavedKey) {
        try {
          await syncToBackground(connection, {
            upsertVoice: { id, status: finalState, name: customName || '', verified: false }
          });
        } catch (_) { /* 不阻断创建提示 */ }
      }
    }, createStatus);
  });

  refreshButton.addEventListener('click', () => runAction('正在读取云端音色…', async connection => {
    const refreshed = await fetchAllVoices(connection);
    const previous = voiceSelect.value;
    voices = refreshed;
    hasCloudVoiceList = true;
    if (voices.get(previous) !== 'OK') clearAudio();
    renderVoices(previous);
    showStatus('', false, createStatus);
    const message = (refreshed.size ? '音色列表已更新。' : '当前业务空间还没有在此创建的音色。') + truncationNotice(refreshed.size);
    if (!connection.useSavedKey) {
      showStatus(message);
      return;
    }
    try {
      const res = await syncToBackground(connection, { voices: voicesForStorage() });
      showStatus(res?.ok ? message : message + '后台列表未同步。' + (res?.err || ''));
    } catch (error) {
      showStatus(message + '后台列表未同步。' + error.message, true);
    }
  }));

  deleteButton.addEventListener('click', async () => {
    const id = voiceSelect.value;
    if (busy || !voices.has(id)) return;
    let snapConn;
    try {
      snapConn = getConnection();
    } catch (err) {
      showStatus(err.message, true);
      return;
    }
    const snapRegion = snapConn.regionId;
    const snapWs = snapConn.workspaceId;
    const snapLabel = voiceLabel(id);
    if (!await confirmAction('确认永久删除云端音色？', '将从业务空间「' + snapWs + '」永久删除云端音色「' + snapLabel + '」，此操作不可恢复。', '确认删除')) return;
    if (busy || region.value !== snapRegion || workspace.value.trim().toLowerCase() !== snapWs || voiceSelect.value !== id || !voices.has(id)) {
      showStatus('确认期间业务连接或所选音色已更改，已取消删除。', true);
      return;
    }
    return runAction('正在删除音色…', async connection => {
      if (connection.regionId !== snapRegion || connection.workspaceId !== snapWs) {
        throw new Error('确认期间业务连接已更改，已取消删除。');
      }
      await manageVoice(connection, { action: 'delete_voice', voice_id: id });
      voices.delete(id);
      voiceNames.delete(id);
      saveNames();
      if (verifiedVoices.delete(id)) saveVerified();
      closeInlineRename();
      clearAudio();
      renderVoices('');
      showStatus('', false, createStatus);
      showStatus('音色已从百炼删除。');
      if (loadingBgState) await loadingBgState;
      if (connection.useSavedKey || canReuseSavedKey(connection.regionId, connection.workspaceId)) {
        try {
          const res = await syncToBackground(connection, {
            deleteVoiceId: id
          }, { allowConcurrentChanges: true });
          if (res?.ok) return;
        } catch (_) { /* 云端已经删除，需要重新刷新本地列表 */ }
        showStatus('音色已从百炼删除。后台列表尚未同步，请刷新音色。', true);
      }
    });
  });

  let lastPreviewVoice = '';
  let lastPreviewNewlyVerified = false;
  if (audio && typeof audio.addEventListener === 'function') {
    audio.addEventListener('error', () => {
      if (!audioUrl) return;
      if (lastPreviewVoice && lastPreviewNewlyVerified && verifiedVoices.delete(lastPreviewVoice)) {
        saveVerified();
        renderVoices(lastPreviewVoice);
      }
      lastPreviewNewlyVerified = false;
      showStatus('音频播放失败，百炼返回的数据无法播放，未标记为已实测。', true);
    });
  }

  synthesizeButton.addEventListener('click', () => {
    const voice = voiceSelect.value;
    const text = textInput.value.trim();
    if (voices.get(voice) !== 'OK' || !text) return;
    return runAction('正在合成朗读…', async connection => {
      clearAudio();
      lastPreviewVoice = '';
      lastPreviewNewlyVerified = false;
      const blob = await callBailian(connection, 'SpeechSynthesizer', speechBody(voice, text), true);
      const playable = await verifyPlayableAudio(blob);
      if (!playable) {
        throw new Error('百炼返回的音频无法解码播放，未标记为已实测。');
      }
      const spec = MODELS.get(modelOf(voice));
      const newlyVerified = Boolean(spec && !spec.stable && !verifiedVoices.has(voice));
      let synced = false;
      if (newlyVerified && connection.useSavedKey && voices.get(voice) === 'OK') {
        let res = null;
        try {
          res = await syncToBackground(connection, {
            verifyVoiceId: voice,
            fromCloudList: hasCloudVoiceList,
            voiceName: voiceNames.get(voice) || ''
          });
        } catch (_) { /* 试听仍可在本页播放 */ }
        if (res && (res.code === 'VOICE_NOT_AVAILABLE' || res.code === 'CONFIG_CONFLICT' || res.code === 'TARGET_MISMATCH')) {
          if (res.code === 'VOICE_NOT_AVAILABLE') {
            voices.delete(voice);
            renderVoices('');
          }
          throw new Error('试听期间业务连接或音色已更改，请刷新音色后重试。');
        }
        synced = Boolean(res && res.ok);
      }
      if (voices.get(voice) !== 'OK' || connection.key !== apiKey.value.trim()
        || (connection.useSavedKey && !canReuseSavedKey(connection.regionId, connection.workspaceId))) {
        throw new Error('试听期间业务连接或音色已更改，请刷新音色后重试。');
      }
      audioUrl = URL.createObjectURL(blob);
      audio.src = audioUrl;
      download.href = audioUrl;
      result.hidden = false;
      lastPreviewVoice = voice;
      if (newlyVerified) {
        // 待实测模型：仅在音频通过可播放解码校验后标记为已实测
        verifiedVoices.add(voice);
        lastPreviewNewlyVerified = true;
        saveVerified();
        renderVoices(voice);
        showStatus(synced
          ? '合成完成。这个 ' + spec.label + ' 音色已实测可用。'
          : '合成完成，可以播放或下载。本次试听状态仅在本机记录。');
        return;
      }
      showStatus('合成完成，可以播放或下载。');
    });
  });

  if (toggleKeyButton) {
    toggleKeyButton.addEventListener('click', () => {
      if (busy || !apiKey.value) return;
      apiKey.type = apiKey.type === 'password' ? 'text' : 'password';
      updateControls();
    });
  }

  if (syncButton) {
    syncButton.addEventListener('click', () => {
      if (!hasBgBridge()) return;
      if (!savedBgState.loaded) {
        ensureBgStateLoaded();
        return;
      }
      const currentWs = workspace.value.trim().toLowerCase();
      const alreadySavedSame = canReuseSavedKey(region.value, currentWs);
      const hasTypedKey = Boolean(apiKey.value.trim());
      if (remember && !remember.checked && (hasTypedKey || !alreadySavedSame)) {
        renderSyncStatus('未勾选「保存密钥与音色列表到扩展后台」，密钥仅在当前页临时使用；如需保存请先勾选，临时试听请直接点下方「刷新音色」或「合成朗读」。', true);
        return;
      }
      return runAction('正在保存连接并刷新云端音色…', async connection => {
        const refreshed = await fetchAllVoices(connection);
        const previous = voiceSelect.value;
        voices = refreshed;
        hasCloudVoiceList = true;
        if (voices.get(previous) !== 'OK') clearAudio();
        renderVoices(previous);
        const res = await syncToBackground(connection, { voices: voicesForStorage() }, { saveConnection: true });
        if (!res || !res.ok) throw new Error((res && res.err) || '保存连接失败。');
        resetKeyVisibility();
        const readyCount = Array.isArray(res.readyVoices) ? res.readyVoices.length : 0;
        const pendingCount = Array.from(refreshed).filter(([id, state]) => state === 'OK' && !isUsableForSync(id)).length;
        const pendingNote = pendingCount ? ('另有 ' + pendingCount + ' 个音色的模型待实测，先在下方试听成功后才可启用。') : '';
        const truncNote = truncationNotice(refreshed.size);
        const activeTip = res.activeVoiceId
          ? ('当前已启用口语音色：' + voiceLabel(res.activeVoiceId) + '。')
          : (readyCount > 0 ? '在下方选中音色并点击「启用为口语音色」即可用于免录音和自由口语。' : '');
        renderSyncStatus(
          (readyCount > 0
            ? ('已保存连接并拉取 ' + readyCount + ' 个可用音色。' + activeTip + pendingNote)
            : ('连接与密钥已保存，当前业务空间暂无可用的克隆音色。' + pendingNote)) + truncNote,
          false
        );
      }, syncStatus);
    });
  }

  if (clearSavedButton) {
    clearSavedButton.addEventListener('click', async () => {
      if (busy || !hasBgBridge() || !savedBgState.hasKey) return;
      const snapRev = savedBgState.revision;
      const snapRegion = savedBgState.regionId;
      const snapWorkspace = savedBgState.workspaceId;
      const confirmed = await confirmAction(
        '确认清除已保存的百炼密钥？',
        '清除后免录音与自由口语将切回免费 Edge 音色，百炼云端已创建的音色本身不会被删除。',
        '确认清除'
      );
      if (!confirmed) return;
      if (savedBgState.revision !== snapRev || savedBgState.regionId !== snapRegion || savedBgState.workspaceId !== snapWorkspace) {
        renderSyncStatus('确认期间其他标签页已修改配置或切换业务空间，为防误清已取消本次清除。', true);
        return;
      }
      busy = true;
      updateControls();
      try {
        const res = await sendBg({
          type: 'SET_VOICE_CLONE_CONFIG',
          config: {
            clearKey: true,
            regionId: snapRegion,
            workspaceId: snapWorkspace,
            requireSameTarget: true,
            expectedRevision: snapRev
          }
        });
        if (res && (res.code === 'CONFIG_CONFLICT' || res.code === 'TARGET_MISMATCH')) {
          try { await fetchSavedBgState(false, { syncFromBroadcast: true }); } catch (_) { /* 保留冲突提示 */ }
          throw new Error('确认期间其他标签页已切换业务空间或修改配置，已拦截清除以保护新空间密钥。');
        }
        if (!res || !res.ok) throw new Error((res && res.err) || '清除已保存密钥失败。');
        // 同步清空页面输入框与保存勾选，防止紧接着点击「刷新音色」把旧密钥重新写回后台
        apiKey.value = '';
        resetKeyVisibility();
        if (remember) remember.checked = false;
        applySavedBgState(res, false);
        renderSyncStatus('已清除扩展后台保存的百炼密钥，并已清空输入框、取消自动保存勾选。', false);
      } catch (error) {
        renderSyncStatus(error.message, true);
      } finally {
        busy = false;
        updateControls();
      }
    });
  }

  if (useSynthButton) {
    useSynthButton.addEventListener('click', async () => {
      if (busy || !hasBgBridge() || !savedBgState.loaded) return;
      const id = voiceSelect.value;
      const isActive = Boolean(id && savedBgState.activeVoiceId === id);
      if (isActive) {
        busy = true;
        updateControls();
        try {
          const res = await sendBg({
            type: 'SET_VOICE_CLONE_CONFIG',
            config: {
              activeVoiceId: '',
              regionId: savedBgState.regionId,
              workspaceId: savedBgState.workspaceId,
              requireSameTarget: true,
              expectedRevision: savedBgState.revision
            }
          });
          if (!res || !res.ok) {
            if (res && (res.code === 'CONFIG_CONFLICT' || res.code === 'TARGET_MISMATCH')) {
              try { await fetchSavedBgState(false, { syncFromBroadcast: true }); } catch (_) { /* ignore */ }
              throw new Error('声音克隆配置已在其他标签页更改，已自动刷新当前状态，请重试。');
            }
            throw new Error((res && res.err) || '停用口语音色失败。');
          }
          applySavedBgState(res, false);
          showStatus('已停用克隆音色，免录音与自由口语已切回免费 Edge 音色。');
        } catch (error) {
          showStatus(error.message, true);
        } finally {
          busy = false;
          updateControls();
        }
        return;
      }
      if (voices.get(id) !== 'OK' || !isUsableForSync(id)) return;
      const currentWs = workspace.value.trim().toLowerCase();
      if (remember && !remember.checked && (apiKey.value.trim() || !canReuseSavedKey(region.value, currentWs))) {
        showStatus('启用为口语音色需要先勾选「保存密钥与音色列表到扩展后台」。', true);
        return;
      }
      return runAction('正在启用为口语音色…', async connection => {
        const changes = { activeVoiceId: id };
        if (connection.key) {
          voices = await fetchAllVoices(connection);
          hasCloudVoiceList = true;
          renderVoices(id);
          if (voices.get(id) !== 'OK') throw new Error('云端已无可用的所选音色，请重新选择。');
          changes.voices = voicesForStorage();
        } else if (!savedBgState.voiceIds?.has(id)) {
          if (!(savedBgState.totalVoiceCount > (savedBgState.voiceIds?.size || 0))) {
            throw new Error('后台列表中已无此音色，请刷新音色列表后重试。');
          }
          const currentVoice = await manageVoice(connection, { action: 'query_voice', voice_id: id });
          if (currentVoice?.status !== 'OK') throw new Error('云端已无可用的所选音色，请刷新音色列表。');
          changes.fromCloudList = true;
          changes.upsertVoice = {
            id,
            status: 'OK',
            name: voiceNames.get(id) || '',
            verified: isUsableForSync(id)
          };
        }
        const res = await syncToBackground(connection, changes, { saveConnection: true });
        if (!res || !res.ok) throw new Error((res && res.err) || '启用口语音色失败。');
        resetKeyVisibility();
        showStatus('已将「' + voiceLabel(id) + '」启用为口语音色（用于免录音与 AI 自由口语），在侧栏可随时切回免费 Edge 音色。');
      });
    });
  }

  async function applyRename(id, rawInput) {
    if (!voices.has(id)) return;
    const nextName = sanitizeName(rawInput);
    if (nextName) voiceNames.set(id, nextName);
    else voiceNames.delete(id);
    saveNames();
    closeInlineRename();
    renderVoices(id);
    const regionId = region.value;
    const workspaceId = workspace.value.trim().toLowerCase();
    // 只在已保存同一业务空间时以增量方式同步改名，防止旧标签页覆盖新空间或复活已删音色
    if (apiKey.value.trim() || !canReuseSavedKey(regionId, workspaceId)) {
      showStatus('名称已更新。');
      return;
    }
    busy = true;
    updateControls();
    try {
      const res = await syncToBackground(
        getConnection(),
        { renameVoice: { id, name: nextName } },
        { allowConcurrentChanges: true }
      );
      if (res && res.code === 'TARGET_MISMATCH') {
        showStatus('名称已在本页更新，但后台已切换到其他业务空间，未覆盖新空间配置。', true);
      } else if (res && !res.ok) {
        showStatus('名称已在本页更新，但同步到侧栏失败：' + (res.err || '未知错误'), true);
      } else {
        showStatus('名称已更新，侧栏音色列表会同步显示。');
      }
    } catch (error) {
      showStatus('名称已在本页更新，但同步到侧栏失败：' + error.message, true);
    } finally {
      busy = false;
      updateControls();
    }
  }

  if (renameButton) {
    renameButton.addEventListener('click', () => {
      const id = voiceSelect.value;
      if (busy || !voices.has(id)) return;
      if (renameRow && renameInput && renameSaveButton) {
        renameRow.hidden = false;
        renameInput.value = voiceNames.get(id) || '';
        if (typeof renameInput.focus === 'function') {
          try { renameInput.focus(); } catch (_) { /* ignore */ }
        }
        return;
      }
      if (!isEmbedded && typeof window.prompt === 'function') {
        const input = window.prompt('给这个音色起个名字（最多 20 个字，留空恢复默认）', voiceNames.get(id) || '');
        if (input === null) return;
        return applyRename(id, input);
      }
    });
  }

  if (renameSaveButton && renameInput) {
    renameSaveButton.addEventListener('click', () => {
      if (busy) return;
      return applyRename(voiceSelect.value, renameInput.value);
    });
    renameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (!busy) applyRename(voiceSelect.value, renameInput.value);
      } else if (event.key === 'Escape') {
        closeInlineRename();
      }
    });
  }

  if (renameCancelButton) {
    renameCancelButton.addEventListener('click', closeInlineRename);
  }

  function updateApiKeyPlaceholder() {
    if (!savedBgState.loaded) return;
    if (savedBgState.hasKey && savedBgState.regionId === region.value && savedBgState.workspaceId === workspace.value.trim().toLowerCase()) {
      apiKey.placeholder = savedBgState.keyMask
        ? ('已保存密钥（' + savedBgState.keyMask + '），留空即直接复用')
        : '已保存密钥，留空即直接复用';
    } else {
      apiKey.placeholder = '粘贴该地域的百炼 API Key（如 sk-...）';
    }
  }

  function resetTargetConnection() {
    // 切换地域或业务空间时，必须同时清空旧密钥、已选录音与授权勾选，防止旧凭据/录音跨空间误发
    apiKey.value = '';
    resetKeyVisibility();
    clearSelectedFile();
    authorized.checked = false;
    hasCloudVoiceList = false;
    voices.clear();
    closeInlineRename();
    clearAudio();
    renderModelOptions();
    renderModelBadges();
    renderVoices('');
    showStatus('');
    showStatus('', false, createStatus);
    updateApiKeyPlaceholder();
    updateControls();
    void refreshFreeQuota();
  }

  function resetKeyConnection() {
    hasCloudVoiceList = false;
    voices.clear();
    closeInlineRename();
    clearAudio();
    renderVoices('');
    showStatus('');
    showStatus('', false, createStatus);
    updateApiKeyPlaceholder();
    updateControls();
    void refreshFreeQuota();
  }

  region.addEventListener('change', resetTargetConnection);
  workspace.addEventListener('input', resetTargetConnection);
  apiKey.addEventListener('input', resetKeyConnection);
  if (remember) remember.addEventListener('change', updateControls);
  file.addEventListener('change', () => {
    authorized.checked = false;
    showStatus('', false, createStatus);
    updateControls();
  });

  // 拖拽上传：把录音文件拖进虚线框即可，等同于点击选择
  const dropZone = document.getElementById('clone-drop');
  if (dropZone) {
    const hasFiles = (event) => Boolean(event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files'));
    const setOver = (over) => { dropZone.dataset.over = String(over); };
    dropZone.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setOver(true);
    });
    dropZone.addEventListener('dragover', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
      setOver(true);
    });
    dropZone.addEventListener('dragleave', (event) => {
      if (event.relatedTarget && dropZone.contains(event.relatedTarget)) return;
      setOver(false);
    });
    dropZone.addEventListener('drop', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setOver(false);
      if (busy) return;
      const dropped = event.dataTransfer.files;
      if (!dropped || !dropped.length) return;
      const sample = dropped[0];
      if (dropped.length > 1 || !AUDIO_MIME_TYPES.has(String(sample.name || '').split('.').pop().toLowerCase())) {
        showStatus('请只拖入一个 WAV、MP3 或 M4A 录音文件。', true, createStatus);
        return;
      }
      file.files = dropped;
      file.dispatchEvent(typeof Event === 'function' ? new Event('change', { bubbles: true }) : { type: 'change' });
    });
  }
  // 拖偏到框外时阻止浏览器直接打开或下载该文件
  if (typeof window.addEventListener === 'function') {
    for (const type of ['dragover', 'drop']) {
      window.addEventListener(type, (event) => {
        if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) event.preventDefault();
      });
    }
  }
  authorized.addEventListener('change', updateControls);
  if (modelSelect) {
    modelSelect.addEventListener('change', () => {
      renderModelBadges();
      updateControls();
      void refreshFreeQuota();
    });
  }
  if (quotaRefresh) {
    quotaRefresh.addEventListener('click', async (event) => {
      if (event?.isTrusted === false) return;
      const target = renderFreeQuota();
      if (!target?.visible || target.reason || quotaAuthorizing || quotaQuery) return;
      if (!quotaPermissionGranted) {
        const version = ++quotaPermissionVersion;
        quotaAuthorizing = true;
        quotaPermissionDenied = false;
        renderFreeQuota();
        // 浏览器可选权限只在本次点击中请求，独立于查询余额。
        const granted = await nativeQuotaPermission('request');
        quotaAuthorizing = false;
        if (quotaPermissionVersion !== version) {
          void readQuotaPermission();
          return;
        }
        quotaPermissionGranted = granted;
        quotaPermissionDenied = !granted;
      }
      void refreshFreeQuota(true);
    });
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => void refreshFreeQuota());
    }
  }
  textInput.addEventListener('input', updateControls);
  voiceSelect.addEventListener('change', () => {
    closeInlineRename();
    clearAudio();
    updateControls();
  });

  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCE_KEY) || 'null');
    if (REGIONS.includes(saved?.regionId)) region.value = saved.regionId;
    if (typeof saved?.workspaceId === 'string') workspace.value = saved.workspaceId;
  } catch (_) { /* 保留默认表单 */ }
  try {
    const savedNames = JSON.parse(localStorage.getItem(NAMES_KEY) || 'null');
    if (savedNames && typeof savedNames === 'object') {
      for (const [id, name] of Object.entries(savedNames)) {
        const clean = sanitizeName(name);
        if (isCloneVoiceId(id) && clean) voiceNames.set(id, clean);
      }
    }
  } catch (_) { /* 名称读取失败时显示默认 ID */ }
  try {
    const savedVerified = JSON.parse(localStorage.getItem(VERIFIED_KEY) || 'null');
    if (Array.isArray(savedVerified)) {
      for (const id of savedVerified) {
        if (isCloneVoiceId(id)) verifiedVoices.add(id);
      }
    }
  } catch (_) { /* 已实测记录读取失败时按未实测处理 */ }
  renderModelOptions();
  renderModelBadges();
  renderVoices('');
  renderSyncStatus();
  renderFreeQuota();
  try {
    const params = typeof location !== 'undefined' && typeof URLSearchParams === 'function'
      ? new URLSearchParams(String(location.search || ''))
      : null;
    if ((params && params.get('section') === 'voice-clone') || (typeof location !== 'undefined' && location.hash === '#voice-clone')) {
      focusVoiceCloneSection();
    }
  } catch (_) { /* ignore */ }
  if (detailsBox && typeof detailsBox.addEventListener === 'function') {
    detailsBox.addEventListener('toggle', () => {
      notifyEmbeddedParent({ type: 'UH_VOICE_CLONE_TOGGLE', open: Boolean(detailsBox.open) });
      void refreshFreeQuota();
    });
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    if (quotaRefresh) {
      window.addEventListener('focus', () => void refreshFreeQuota(quotaOutcome?.ok === false));
      window.addEventListener('pageshow', () => {
        quotaPageSuspended = false;
        void refreshFreeQuota();
      });
      window.addEventListener('pagehide', () => {
        quotaPageSuspended = true;
        renderFreeQuota();
      });
    }
    window.addEventListener('message', (event) => {
      if (!isEmbedded || !event || event.source !== window.parent || event.origin !== 'https://ucontent.unipus.cn') return;
      if (event.data?.source !== 'unipus-helper-parent') return;
      if (event.data.type === 'UH_SETTINGS_VISIBILITY' && typeof event.data.visible === 'boolean') {
        quotaPanelVisible = event.data.visible;
        void refreshFreeQuota();
        return;
      }
      if (event.data.type !== 'UH_FOCUS_SECTION') return;
      if (event.data.section === 'voice-clone') {
        focusVoiceCloneSection();
      } else if (event.data.section === 'ai-main') {
        if (typeof window.scrollTo === 'function') {
          try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (_) { /* ignore */ }
        }
      }
    });
    window.addEventListener('uh-permissions-updated', () => {
      if (hasBgBridge() && savedBgState.loaded) {
        fetchSavedBgState(false, {}).catch(() => { /* ignore */ });
      }
    });
  }
  if (hasBgBridge()) {
    ensureBgStateLoaded();
    if (quotaRefresh && supportsQuotaHost) {
      const extensionId = String(chrome.runtime.id || '');
      const idRow = document.getElementById('clone-quota-extension-row');
      const idText = document.getElementById('clone-quota-extension-id');
      if (idRow && idText && /^[a-p]{32}$/.test(extensionId)) {
        idText.textContent = extensionId;
        idRow.hidden = false;
      }
      void readQuotaPermission();
    }
    if (chrome.permissions) {
      const refreshPermState = () => {
        if (savedBgState.loaded) fetchSavedBgState(false, {}).catch(() => { /* ignore */ });
      };
      if (chrome.permissions.onAdded && typeof chrome.permissions.onAdded.addListener === 'function') {
        chrome.permissions.onAdded.addListener(refreshPermState);
        if (quotaRefresh) chrome.permissions.onAdded.addListener((change) => {
          if (change?.permissions?.includes('nativeMessaging')) void readQuotaPermission();
        });
      }
      if (chrome.permissions.onRemoved && typeof chrome.permissions.onRemoved.addListener === 'function') {
        chrome.permissions.onRemoved.addListener(refreshPermState);
        if (quotaRefresh) chrome.permissions.onRemoved.addListener((change) => {
          if (!change?.permissions?.includes('nativeMessaging')) return;
          quotaPermissionVersion++;
          quotaPermissionGranted = false;
          renderFreeQuota();
        });
      }
    }
    if (chrome.runtime && chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
      chrome.runtime.onMessage.addListener((msg) => {
        if (msg && msg.type === 'VOICE_CLONE_CONFIG_CHANGED') {
          const refresh = {};
          quotaConfigRefresh = refresh;
          renderFreeQuota();
          fetchSavedBgState(false, {
            syncFromBroadcast: true,
            removedVoice: msg.removedVoice,
            clearedTarget: msg.clearedTarget
          })
            .catch(() => { /* ignore */ })
            .finally(() => {
              if (quotaConfigRefresh !== refresh) return;
              quotaConfigRefresh = null;
              void refreshFreeQuota();
            });
        } else if (msg && msg.type === 'AI_CONFIG_CHANGED') {
          if (savedBgState.loaded) fetchSavedBgState(false, {}).catch(() => { /* ignore */ });
        } else if (msg && msg.type === 'VOICE_CLONE_FOCUS') {
          focusVoiceCloneSection();
        }
      });
    }
  }
  if (isEmbedded) {
    notifyEmbeddedParent({ type: 'UH_VOICE_CLONE_READY', open: Boolean(detailsBox && detailsBox.open) });
  }
})();
