(function () {
  'use strict';

  const THEME_STORAGE_KEY = 'unipusHelperTheme';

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

  const STEP_META = {
    disclaimer: {
      title: '免责声明与使用提醒',
      sub: '第 1/2 步 · 请先阅读并确认，再查看简明使用说明',
      iconClass: 'head-icon is-step1',
      iconId: 'icon-shield'
    },
    guide: {
      title: '使用说明',
      sub: '第 2/2 步 · 1 分钟快速上手',
      iconClass: 'head-icon is-step2',
      iconId: 'icon-book'
    },
    done: {
      title: '设置完成',
      sub: '已保存阅读记录，现在可以开始使用了',
      iconClass: 'head-icon is-done',
      iconId: 'icon-check'
    }
  };

  function sendRuntimeMessage(payload) {
    return new Promise(function (resolve) {
      if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
        resolve(null);
        return;
      }
      let settled = false;
      const timer = setTimeout(function () {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, 1500);
      try {
        chrome.runtime.sendMessage(payload, function (res) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          void chrome.runtime.lastError;
          resolve(res || null);
        });
      } catch (e) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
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
    } catch (e) { /* 读取清单失败时回退默认版本号 */ }
    if (!badgeEl.textContent) {
      badgeEl.textContent = 'v3.5.12';
    }
  }

  function init() {
    const headIcon = document.getElementById('head-icon');
    const headTitle = document.getElementById('head-title');
    const headSub = document.getElementById('head-sub');
    const btnThemeToggle = document.getElementById('btn-theme-toggle');
    const versionBadge = document.getElementById('version-badge');

    const iconShield = document.getElementById('icon-shield');
    const iconBook = document.getElementById('icon-book');
    const iconCheck = document.getElementById('icon-check');

    const stepDisclaimer = document.getElementById('step-disclaimer');
    const stepGuide = document.getElementById('step-guide');
    const stepDone = document.getElementById('step-done');

    const btnAck = document.getElementById('btn-ack');
    const btnBack = document.getElementById('btn-back');
    const btnDone = document.getElementById('btn-done');
    const btnClose = document.getElementById('btn-close');
    const btnReviewGuide = document.getElementById('btn-review-guide');
    const btnReviewDisclaimer = document.getElementById('btn-review-disclaimer');

    fillVersionBadge(versionBadge);
    syncThemeToggleBtn(btnThemeToggle);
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
          if (msg && msg.type === 'THEME_PREF_CHANGED') {
            themeUserToggled = true;
            const nextPref = (msg.theme === 'light' || msg.theme === 'dark') ? msg.theme : 'auto';
            applyThemeState(nextPref, btnThemeToggle);
            writeLocalThemePref(nextPref);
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

    function showStep(step) {
      const meta = STEP_META[step] || STEP_META.disclaimer;
      if (stepDisclaimer) stepDisclaimer.hidden = step !== 'disclaimer';
      if (stepGuide) stepGuide.hidden = step !== 'guide';
      if (stepDone) stepDone.hidden = step !== 'done';

      if (headIcon) headIcon.className = meta.iconClass;
      function setSvgVisible(el, visible) {
        if (!el) return;
        if (visible) el.removeAttribute('hidden');
        else el.setAttribute('hidden', '');
      }
      setSvgVisible(iconShield, meta.iconId === 'icon-shield');
      setSvgVisible(iconBook, meta.iconId === 'icon-book');
      setSvgVisible(iconCheck, meta.iconId === 'icon-check');
      if (headTitle) headTitle.textContent = meta.title;
      if (headSub) headSub.textContent = meta.sub;

      try {
        if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
          window.scrollTo(0, 0);
        }
      } catch (e) { /* ignore */ }
    }

    if (btnAck) {
      btnAck.addEventListener('click', async function () {
        userInteracted = true;
        btnAck.disabled = true;
        try {
          const res = await sendRuntimeMessage({ type: 'SET_ONBOARD_STATE', ack: true });
          if (!res || !res.ok || !res.ack) {
            if (headSub) headSub.textContent = (res && res.err) || '保存确认失败，请重试';
            return;
          }
        } finally {
          btnAck.disabled = false;
        }
        showStep('guide');
      });
    }

    if (btnBack) {
      btnBack.addEventListener('click', function () {
        userInteracted = true;
        showStep('disclaimer');
      });
    }

    if (btnDone) {
      btnDone.addEventListener('click', async function () {
        userInteracted = true;
        btnDone.disabled = true;
        try {
          const res = await sendRuntimeMessage({ type: 'SET_ONBOARD_STATE', ack: true, guide: true });
          if (!res || !res.ok || !res.ack || !res.guide) {
            if (headSub) headSub.textContent = (res && res.err) || '保存引导状态失败，请重试';
            return;
          }
        } finally {
          btnDone.disabled = false;
        }
        showStep('done');
      });
    }

    if (btnClose) {
      btnClose.addEventListener('click', function () {
        try {
          window.close();
        } catch (e) { /* ignore */ }
      });
    }

    if (btnReviewGuide) {
      btnReviewGuide.addEventListener('click', function () {
        userInteracted = true;
        showStep('guide');
      });
    }

    if (btnReviewDisclaimer) {
      btnReviewDisclaimer.addEventListener('click', function () {
        userInteracted = true;
        showStep('disclaimer');
      });
    }

    // 支持 ?view=guide / ?view=disclaimer 直达指定视图（用于从设置页回看）
    let directView = '';
    try {
      const viewParam = new URLSearchParams((typeof location !== 'undefined' && location.search) || '').get('view');
      if (viewParam === 'guide' || viewParam === 'disclaimer') {
        directView = viewParam;
      }
    } catch (e) { /* ignore */ }
    if (directView) {
      showStep(directView);
    }

    sendRuntimeMessage({ type: 'GET_ONBOARD_STATE' }).then(function (res) {
      if (userInteracted || directView) return;
      if (res && res.ok && res.ack && res.guide) {
        showStep('done');
      } else if (res && res.ok && res.ack && !res.guide) {
        showStep('guide');
      } else {
        showStep('disclaimer');
      }
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})();
