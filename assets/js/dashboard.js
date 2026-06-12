/**
 * dashboard.js — CDN Parent Dashboard Navigation Controller
 *
 * The single-page navigation shell for the CDN (Caderneta Digital de
 * Neurodesenvolvimento) parent app. Owns the sidebar tab routing, mounts the
 * correct view into #content, drives the header title + child name, handles
 * deep-linking via window.location.hash, and the mobile sidebar drawer.
 *
 * Each tab is a self-contained view module already loaded as a global before
 * this script (see index.html). A view exposes:
 *   - render() -> string  (pure markup, no DOM side effects)
 *   - init()              (wires events against the just-rendered markup)
 *
 * Routing contract per tab:
 *   - navigateTo(tab) sets the active nav button, injects renderTab(tab) into
 *     #content, calls initTab(tab), syncs the hash + header title, then
 *     refreshes the child name (the profile may have just been edited).
 *
 * Defensive selectors: the spec and the shipped index.html disagree on a few
 * ids/classes (e.g. #app-title vs #page-title, .sidebar-toggle vs
 * #sidebar-toggle). We resolve each element by trying both so the controller
 * works against either DOM without edits elsewhere.
 *
 * Exposed as: window.DashboardController
 */
(function (window) {
  'use strict';

  const document = window.document;

  // ---------------------------------------------------------------------------
  // Tab configuration
  // ---------------------------------------------------------------------------

  // Ordered list of valid tabs. Used to validate hashes and as the source of
  // truth for titles. 'profile' is the default landing tab.
  const DEFAULT_TAB = 'profile';

  const TAB_TITLES = Object.freeze({
    profile: 'Perfil do Beneficiário',
    diary: 'Diário Expresso',
    vault: 'Cofre de Documentos',
    tokens: 'Tokens de Acesso',
    dashboard: 'Painel de Acompanhamento',
    evaluations: 'Avaliações'
  });

  const DASHBOARD_PLACEHOLDER =
    '<div class="card">' +
    '<h2>Painel de Acompanhamento</h2>' +
    '<p style="color:var(--color-text-muted)">' +
    'Em breve: linha do tempo e dossier.' +
    '</p>' +
    '</div>';

  /** True when `tab` is a known, routable tab name. */
  function isValidTab(tab) {
    return typeof tab === 'string' && Object.prototype.hasOwnProperty.call(TAB_TITLES, tab);
  }

  // ---------------------------------------------------------------------------
  // Element resolution (defensive — supports spec + shipped HTML ids/classes)
  // ---------------------------------------------------------------------------

  /** First matching element across a list of selectors, or null. */
  function pick() {
    for (let i = 0; i < arguments.length; i += 1) {
      const el = document.querySelector(arguments[i]);
      if (el) return el;
    }
    return null;
  }

  function getContent() {
    return document.querySelector('#content');
  }

  function getNavButtons() {
    return document.querySelectorAll('.sidebar-nav-btn[data-tab]');
  }

  function getTitleEl() {
    return pick('#app-title', '#page-title', '.app-header__title');
  }

  function getChildInfoEl() {
    return document.querySelector('.header-child-info');
  }

  function getSidebarEl() {
    return pick('aside.sidebar', '.sidebar', '#sidebar');
  }

  function getToggleEl() {
    return pick('.sidebar-toggle', '#sidebar-toggle');
  }

  function getMainContentEl() {
    return document.querySelector('.main-content');
  }

  /** Safely resolve a view module global, returning null when absent. */
  function getView(name) {
    const view = window[name];
    return view && typeof view === 'object' ? view : null;
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  /**
   * Build the HTML for `tab`. Pure: returns a string and never touches the DOM.
   * Missing view modules degrade to an empty string rather than throwing, so a
   * single unloaded module can't break navigation for the others.
   * @param {string} tab
   * @returns {string}
   */
  function renderTab(tab) {
    switch (tab) {
      case 'profile':
        return renderView('ProfileView');
      case 'diary':
        // Diary first, weekly stability heatmap below it.
        return renderView('DiaryView') + renderView('HeatmapView');
      case 'vault':
        return renderView('VaultView');
      case 'tokens':
        return renderView('TokensView');
      case 'dashboard':
        // T14/T15: the timeline view. Falls back to the placeholder if the
        // timeline module failed to load, so navigation never blanks out.
        return renderView('TimelineView') || DASHBOARD_PLACEHOLDER;
      case 'evaluations':
        return EvaluationsSection.render();
      default:
        return '';
    }
  }

  /** Render a single view by global name, tolerating absence/errors. */
  function renderView(name) {
    const view = getView(name);
    if (!view || typeof view.render !== 'function') return '';
    try {
      const html = view.render();
      return typeof html === 'string' ? html : '';
    } catch (err) {
      // A broken view shouldn't take down the shell.
      return '';
    }
  }

  /**
   * Run the post-render wiring for `tab`. Assumes renderTab(tab)'s output is
   * already in #content. No-op for tabs without an init step (dashboard).
   * @param {string} tab
   */
  function initTab(tab) {
    switch (tab) {
      case 'profile':
        initView('ProfileView');
        break;
      case 'diary':
        initView('DiaryView');
        initView('HeatmapView');
        break;
      case 'vault':
        initView('VaultView');
        break;
      case 'tokens':
        initView('TokensView');
        break;
      case 'dashboard':
        // T14/T15: paint cells + wire timeline interactions.
        initView('TimelineView');
        break;
      case 'evaluations':
        EvaluationsSection.init();
        break;
      default:
        break;
    }
  }

  /** Call a view's init() by global name, tolerating absence/errors. */
  function initView(name) {
    const view = getView(name);
    if (!view || typeof view.init !== 'function') return;
    try {
      view.init();
    } catch (err) {
      // Swallow per-view init failures so sibling views still wire up.
    }
  }

  // ---------------------------------------------------------------------------
  // Header
  // ---------------------------------------------------------------------------

  /** Set the page/app title for `tab`. */
  function updateTitle(tab) {
    const titleEl = getTitleEl();
    if (titleEl) {
      titleEl.textContent = TAB_TITLES[tab] || '';
    }
  }

  /**
   * Reflect the current child's name in the header. Pulled fresh from storage
   * each call because the profile tab may have just been saved. Clears the slot
   * when there's no name yet.
   */
  function refreshChildInfo() {
    const target = getChildInfoEl();
    if (!target) return;

    const storage = window.CDNStorage;
    const profile =
      storage && typeof storage.getProfile === 'function' ? storage.getProfile() : null;

    const name = profile && profile.name ? String(profile.name).trim() : '';
    target.textContent = name;
  }

  // ---------------------------------------------------------------------------
  // Navigation
  // ---------------------------------------------------------------------------

  /**
   * Mark `tab`'s nav button active and clear the rest. Falls back to matching
   * by data-tab when no explicit button element is supplied (e.g. deep-link).
   * @param {string} tab
   * @param {Element} [clickedBtn]
   */
  function setActiveButton(tab, clickedBtn) {
    const buttons = getNavButtons();
    buttons.forEach((btn) => {
      const isActive = clickedBtn
        ? btn === clickedBtn
        : btn.getAttribute('data-tab') === tab;
      btn.classList.toggle('active', isActive);
    });
  }

  /**
   * Navigate to `tab`: activate the nav button, mount the view, wire it, sync
   * the hash + title, and refresh the child name. Invalid tabs are ignored.
   * @param {string} tab
   * @param {Element} [clickedBtn] - the button that triggered navigation, if any.
   */
  function navigateTo(tab, clickedBtn) {
    if (!isValidTab(tab)) return;

    setActiveButton(tab, clickedBtn);

    const content = getContent();
    if (content) {
      content.innerHTML = renderTab(tab);
    }

    initTab(tab);

    // Keep the URL hash in sync without triggering our own hashchange handler.
    if (window.location.hash !== '#' + tab) {
      window.location.hash = '#' + tab;
    }

    updateTitle(tab);

    // Profile may have changed (e.g. after saving on the profile tab); the
    // diary/dashboard also benefit from showing the current child.
    refreshChildInfo();

    // Close the mobile drawer after a navigation so the new view is visible.
    closeSidebar();
  }

  // ---------------------------------------------------------------------------
  // Mobile sidebar drawer
  // ---------------------------------------------------------------------------

  function isSidebarOpen() {
    const sidebar = getSidebarEl();
    return !!(sidebar && sidebar.classList.contains('open'));
  }

  function openSidebar() {
    const sidebar = getSidebarEl();
    if (sidebar) sidebar.classList.add('open');
    syncToggleAria(true);
  }

  function closeSidebar() {
    const sidebar = getSidebarEl();
    if (sidebar) sidebar.classList.remove('open');
    syncToggleAria(false);
  }

  function toggleSidebar() {
    if (isSidebarOpen()) {
      closeSidebar();
    } else {
      openSidebar();
    }
  }

  /** Keep the toggle button's aria-expanded in step with the drawer state. */
  function syncToggleAria(expanded) {
    const toggle = getToggleEl();
    if (toggle) {
      toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    }
  }

  // ---------------------------------------------------------------------------
  // Event wiring
  // ---------------------------------------------------------------------------

  /** Wire all sidebar nav buttons to navigate on click. */
  function wireNavButtons() {
    const buttons = getNavButtons();
    buttons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.getAttribute('data-tab');
        navigateTo(tab, btn);
      });
    });
  }

  /** Wire the hamburger toggle and the click-away-to-close behavior. */
  function wireSidebar() {
    const toggle = getToggleEl();
    if (toggle) {
      toggle.addEventListener('click', (e) => {
        // Prevent the same click from immediately bubbling to the close handler.
        e.stopPropagation();
        toggleSidebar();
      });
    }

    const main = getMainContentEl();
    if (main) {
      main.addEventListener('click', () => {
        if (isSidebarOpen()) closeSidebar();
      });
    }
  }

  /** React to manual hash changes (back/forward, edited URL). */
  function wireHashChange() {
    window.addEventListener('hashchange', () => {
      const tab = readHashTab();
      // Only re-navigate when the hash points somewhere new and valid.
      if (isValidTab(tab) && !isActiveTab(tab)) {
        navigateTo(tab);
      }
    });
  }

  /** Current tab from the URL hash, or '' when absent/unknown. */
  function readHashTab() {
    const raw = window.location.hash || '';
    return raw.charAt(0) === '#' ? raw.slice(1) : raw;
  }

  /** Whether `tab`'s nav button is currently the active one. */
  function isActiveTab(tab) {
    const buttons = getNavButtons();
    for (let i = 0; i < buttons.length; i += 1) {
      if (buttons[i].classList.contains('active')) {
        return buttons[i].getAttribute('data-tab') === tab;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Bootstrap
  // ---------------------------------------------------------------------------

  // Guard against double-init (e.g. if both DOMContentLoaded fires and a caller
  // invokes init() manually).
  let _initialized = false;

  /**
   * Initialize the navigation shell: wire events, then route to the tab named
   * in the URL hash (falling back to the default tab).
   */
  function init() {
    if (_initialized) return;
    _initialized = true;

    wireNavButtons();
    wireSidebar();
    wireHashChange();

    // Deep-link: honor a valid hash, otherwise land on the default tab.
    const hashTab = readHashTab();
    const startTab = isValidTab(hashTab) ? hashTab : DEFAULT_TAB;
    navigateTo(startTab);
  }

  // ---------------------------------------------------------------------------
  // Evaluations section
  //
  // Self-contained view for the 'evaluations' tab. Lets the parent pick one of
  // three assessment subviews (M-CHAT screening, SPQ sensory, ToM) which mount
  // into an inner container, and lists previously saved EvaluationRecords from
  // CDNStorage with a read-only detail modal per row. Referenced by renderTab /
  // initTab above. View module globals (ScreeningView/SensoryView/TomView) and
  // CDNStorage are resolved off `window` at call time so a single unloaded
  // module can't throw a ReferenceError under strict mode.
  // ---------------------------------------------------------------------------

  var EvaluationsSection = (function () {
    'use strict';

    var _currentSubview = null;

    function render() {
      return [
        '<div class="card">',
          '<h2>Avaliações</h2>',
          '<p style="color:var(--color-text-muted);margin-bottom:var(--space-md)">Selecione uma avaliação para iniciar:</p>',
          '<div style="display:flex;gap:var(--space-sm);flex-wrap:wrap;margin-bottom:var(--space-lg)">',
            '<button class="btn btn-ghost eval-subview-btn" data-subview="screening">',
              '<i class="bi bi-clipboard2-check"></i> Triagem Pedagógica (M-CHAT)',
            '</button>',
            '<button class="btn btn-ghost eval-subview-btn" data-subview="sensory">',
              '<i class="bi bi-ear"></i> Mapeamento Sensorial (SPQ)',
            '</button>',
            '<button class="btn btn-ghost eval-subview-btn" data-subview="tom">',
              '<i class="bi bi-people"></i> Mapeamento Socioemocional (ToM)',
            '</button>',
          '</div>',
          '<div id="eval-form-container"></div>',
        '</div>',
        '<div class="card" style="margin-top:var(--space-md)">',
          '<h3>Histórico de Avaliações</h3>',
          '<div id="eval-history"></div>',
        '</div>'
      ].join('');
    }

    function init() {
      _renderHistory();
      document.querySelectorAll('.eval-subview-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          document.querySelectorAll('.eval-subview-btn').forEach(function (b) { b.classList.remove('active'); });
          btn.classList.add('active');
          var subview = btn.dataset.subview;
          _mountSubview(subview);
        });
      });
    }

    function _mountSubview(subview) {
      var container = document.getElementById('eval-form-container');
      if (!container) return;
      _currentSubview = subview;
      var view = null;
      if (subview === 'screening') {
        view = window.ScreeningView;
      } else if (subview === 'sensory') {
        view = window.SensoryView;
      } else if (subview === 'tom') {
        view = window.TomView;
      }
      if (!view || typeof view.render !== 'function') {
        container.innerHTML = '<p style="color:var(--color-text-muted)">Esta avaliação não está disponível no momento.</p>';
        return;
      }
      container.innerHTML = view.render();
      if (typeof view.init === 'function') view.init();
    }

    function _renderHistory() {
      var container = document.getElementById('eval-history');
      if (!container) return;
      var storage = window.CDNStorage;
      var records = storage && typeof storage.getEvaluations === 'function' ? storage.getEvaluations() : [];
      if (!records || !records.length) {
        container.innerHTML = '<p style="color:var(--color-text-muted)">Nenhuma avaliação registrada ainda.</p>';
        return;
      }
      var typeLabels = { 'm-chat': 'Triagem M-CHAT', 'spq': 'Mapeamento Sensorial', 'tom': 'Mapeamento ToM' };
      var rows = records.map(function (r) {
        var date = r.createdAt ? new Date(r.createdAt).toLocaleDateString('pt-BR') : '—';
        return [
          '<tr class="eval-history-row" data-id="' + r.id + '" style="cursor:pointer">',
            '<td style="padding:8px">' + (typeLabels[r.type] || r.type) + '</td>',
            '<td style="padding:8px">' + (r.resultCategory || '—') + '</td>',
            '<td style="padding:8px">' + date + '</td>',
          '</tr>'
        ].join('');
      }).join('');
      container.innerHTML = '<table style="width:100%;border-collapse:collapse"><thead><tr>' +
        '<th style="text-align:left;padding:8px;color:var(--color-text-muted)">Tipo</th>' +
        '<th style="text-align:left;padding:8px;color:var(--color-text-muted)">Resultado</th>' +
        '<th style="text-align:left;padding:8px;color:var(--color-text-muted)">Data</th>' +
        '</tr></thead><tbody>' + rows + '</tbody></table>';

      // Row click -> show detail modal.
      container.querySelectorAll('.eval-history-row').forEach(function (row) {
        row.addEventListener('click', function () {
          var rec = records.find(function (r) { return r.id === row.dataset.id; });
          if (rec) _showDetailModal(rec);
        });
      });
    }

    function _showDetailModal(rec) {
      var overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      overlay.innerHTML = [
        '<div class="modal">',
          '<div class="modal-header">',
            '<h3>' + (rec.type === 'm-chat' ? 'Triagem M-CHAT' : rec.type === 'spq' ? 'SPQ Sensorial' : 'Teoria da Mente') + '</h3>',
            '<button class="btn btn-ghost modal-close-btn"><i class="bi bi-x-lg"></i></button>',
          '</div>',
          '<div class="modal-body">',
            '<p><strong>Resultado:</strong> ' + (rec.resultCategory || '—') + '</p>',
            '<p><strong>Data:</strong> ' + (rec.createdAt ? new Date(rec.createdAt).toLocaleString('pt-BR') : '—') + '</p>',
            (rec.technicalJustification ? '<p>' + rec.technicalJustification + '</p>' : ''),
            (rec.recommendations && rec.recommendations.length ?
              '<h4>Recomendações</h4><ul>' + rec.recommendations.map(function (r) { return '<li>' + r + '</li>'; }).join('') + '</ul>' : ''),
          '</div>',
        '</div>'
      ].join('');
      document.body.appendChild(overlay);
      overlay.querySelector('.modal-close-btn').addEventListener('click', function () { overlay.remove(); });
      overlay.addEventListener('click', function (e) { if (e.target === overlay) overlay.remove(); });
    }

    return { render: render, init: init };
  })();

  // ---------------------------------------------------------------------------
  // Public singleton
  // ---------------------------------------------------------------------------

  window.DashboardController = {
    init: init,
    // Exposed for testing / advanced callers; not required for normal use.
    navigateTo: navigateTo,
    renderTab: renderTab,
    initTab: initTab
  };

  // Auto-bootstrap on DOM ready. If the document already parsed (script loaded
  // late), run immediately.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      window.DashboardController.init();
    });
  } else {
    window.DashboardController.init();
  }
})(window);
