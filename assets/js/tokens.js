/**
 * tokens.js — CDN Access Token Generator & Management View
 *
 * Renders the "Tokens de Acesso" panel where a caregiver generates time-limited
 * access links for professionals (professional.html?token=<id>), copies/shares
 * them, and revokes them.
 *
 * Lifecycle (driven by the Dashboard):
 *   TokensView.render()  -> returns an HTML string, injected into the DOM
 *   TokensView.init()    -> wires events + paints the token list
 *
 * Dependencies (globals):
 *   - window.CDNStorage  (createToken / getTokens / revokeToken)
 *
 * Exposed as: window.TokensView
 *
 * Design notes:
 *   - Self-contained IIFE module, no global scope pollution beyond the export
 *     (matches the project's storage.js / evaluations.js convention).
 *   - Event handling is delegated on #tokens-list, so re-rendering the list
 *     never leaves dangling listeners (only the static generate button and the
 *     container itself hold listeners, attached once in init()).
 *   - All user-supplied/derived strings are HTML-escaped before interpolation
 *     to avoid breaking markup or injecting nodes via notes/URLs.
 */
(function (window) {
  'use strict';

  // --- Constants -------------------------------------------------------------

  const SELECTORS = Object.freeze({
    expiry: 'token-expiry',
    notes: 'token-notes',
    generateBtn: 'token-generate-btn',
    list: 'tokens-list',
    feedback: 'token-generate-feedback',
  });

  const EXPIRY_OPTIONS = Object.freeze([
    Object.freeze({ value: '7200000', label: '2 horas' }),
    Object.freeze({ value: '86400000', label: '24 horas' }),
    Object.freeze({ value: '604800000', label: '7 dias' }),
  ]);

  const TOAST_ID = 'cdn-toast';
  const TOAST_DURATION_MS = 2500;
  const ID_PREVIEW_LEN = 8;

  const STATUS = Object.freeze({
    REVOKED: 'revoked',
    EXPIRED: 'expired',
    ACTIVE: 'active',
  });

  // --- Small internal helpers ------------------------------------------------

  /**
   * Escape a value for safe interpolation into an HTML string.
   * @param {*} value
   * @returns {string}
   */
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Build the professional access URL for a token id.
   *
   * Derives the base from the current location, stripping a trailing
   * "index.html" and any trailing slash, then appends professional.html.
   * Works for http(s):// and file:// paths alike.
   *
   * @param {string} tokenId
   * @returns {string}
   */
  function buildTokenUrl(tokenId) {
    const base = window.location.href
      .replace('index.html', '')
      .replace(/[?#].*$/, '')
      .replace(/\/$/, '');
    return base + '/professional.html?token=' + tokenId;
  }

  /**
   * Resolve a token's lifecycle status.
   * @param {Object} token
   * @param {number} now - Date.now() snapshot, passed in for determinism.
   * @returns {string} one of STATUS.*
   */
  function resolveStatus(token, now) {
    if (token && token.isRevoked) return STATUS.REVOKED;
    const expiresAt = token ? new Date(token.expiresAt).getTime() : NaN;
    if (Number.isNaN(expiresAt) || now >= expiresAt) return STATUS.EXPIRED;
    return STATUS.ACTIVE;
  }

  /**
   * Format an ISO date string as a localized pt-BR date/time, defensively.
   * @param {string} iso
   * @returns {string}
   */
  function formatDateTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    try {
      return date.toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch (e) {
      return date.toLocaleString();
    }
  }

  /**
   * Human-friendly remaining time until expiry (e.g. "2h 15min", "3 dias").
   * @param {string} iso - expiresAt
   * @param {number} now
   * @returns {string}
   */
  function formatTimeRemaining(iso, now) {
    const expiresAt = new Date(iso).getTime();
    if (Number.isNaN(expiresAt)) return '';
    let ms = expiresAt - now;
    if (ms <= 0) return 'Expirado';

    const minute = 60 * 1000;
    const hour = 60 * minute;
    const day = 24 * hour;

    const days = Math.floor(ms / day);
    ms -= days * day;
    const hours = Math.floor(ms / hour);
    ms -= hours * hour;
    const minutes = Math.floor(ms / minute);

    if (days > 0) {
      return hours > 0
        ? `${days} dia(s) ${hours}h restantes`
        : `${days} dia(s) restantes`;
    }
    if (hours > 0) {
      return `${hours}h ${minutes}min restantes`;
    }
    return `${minutes}min restantes`;
  }

  /**
   * Render the status badge markup for a token status.
   * @param {string} status - STATUS.*
   * @returns {string}
   */
  function renderStatusBadge(status) {
    if (status === STATUS.REVOKED) {
      return '<span class="badge badge-danger">Revogado</span>';
    }
    if (status === STATUS.EXPIRED) {
      return '<span class="badge badge-warning">Expirado</span>';
    }
    return '<span class="badge badge-success">Ativo</span>';
  }

  /**
   * Lightweight transient toast notification (no dependency on app chrome).
   * Reuses a single fixed element so rapid calls don't stack DOM nodes.
   * @param {string} message
   */
  function showToast(message) {
    if (!window.document || !window.document.body) return;
    let toast = window.document.getElementById(TOAST_ID);
    if (!toast) {
      toast = window.document.createElement('div');
      toast.id = TOAST_ID;
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      toast.style.cssText = [
        'position:fixed',
        'bottom:24px',
        'left:50%',
        'transform:translateX(-50%)',
        'background:#1f2937',
        'color:#f9fafb',
        'padding:10px 18px',
        'border-radius:8px',
        'box-shadow:0 4px 12px rgba(0,0,0,0.4)',
        'font-size:14px',
        'z-index:9999',
        'opacity:0',
        'transition:opacity 0.2s ease',
        'pointer-events:none',
      ].join(';');
      window.document.body.appendChild(toast);
    }

    toast.textContent = message;
    // Force reflow so the opacity transition runs on repeated calls.
    void toast.offsetWidth;
    toast.style.opacity = '1';

    if (toast._hideTimer) {
      window.clearTimeout(toast._hideTimer);
    }
    toast._hideTimer = window.setTimeout(function () {
      toast.style.opacity = '0';
    }, TOAST_DURATION_MS);
  }

  // --- Token list rendering --------------------------------------------------

  /**
   * Build the markup for a single token card.
   * @param {Object} token
   * @param {number} now
   * @returns {string}
   */
  function renderTokenCard(token, now) {
    const status = resolveStatus(token, now);
    const isUsable = status === STATUS.ACTIVE;

    const url = buildTokenUrl(token.id);
    const safeUrl = escapeHtml(url);
    const idPreview = escapeHtml(String(token.id).slice(0, ID_PREVIEW_LEN));
    const notes = token.notes
      ? `<span class="token-notes"> · ${escapeHtml(token.notes)}</span>`
      : '';

    const expiryLabel = escapeHtml(formatDateTime(token.expiresAt));
    let remaining;
    if (status === STATUS.REVOKED) {
      remaining = 'Revogado';
    } else if (status === STATUS.EXPIRED) {
      remaining = 'Expirado';
    } else {
      remaining = escapeHtml(formatTimeRemaining(token.expiresAt, now));
    }

    const actions = isUsable
      ? `
        <div class="token-actions">
          <button type="button" class="btn btn-ghost" data-action="copy" data-id="${escapeHtml(token.id)}">
            <i class="bi bi-clipboard" aria-hidden="true"></i> Copiar Link
          </button>
          <button type="button" class="btn btn-ghost" data-action="whatsapp" data-id="${escapeHtml(token.id)}">
            <i class="bi bi-whatsapp" aria-hidden="true"></i> WhatsApp
          </button>
          <button type="button" class="btn btn-danger" data-action="revoke" data-id="${escapeHtml(token.id)}">
            Revogar
          </button>
        </div>`
      : '';

    return `
      <div class="card token-card" data-token-id="${escapeHtml(token.id)}">
        <div class="token-header">
          <span class="token-id">#${idPreview}</span>${notes}
          ${renderStatusBadge(status)}
        </div>
        <div class="token-url" title="${safeUrl}">${safeUrl}</div>
        <div class="token-expiry-info">
          <span class="token-expiry-date">Expira em ${expiryLabel}</span>
          <span class="token-expiry-remaining">${remaining}</span>
        </div>
        ${actions}
      </div>`;
  }

  /**
   * Render the full token list into #tokens-list.
   * Reads fresh state from CDNStorage on every call (re-render is idempotent).
   */
  function renderTokensList() {
    const container = window.document.getElementById(SELECTORS.list);
    if (!container) return;

    const storage = window.CDNStorage;
    const tokens =
      storage && typeof storage.getTokens === 'function' ? storage.getTokens() : [];

    if (!tokens || tokens.length === 0) {
      container.innerHTML = '<p>Nenhum token gerado ainda.</p>';
      return;
    }

    const now = Date.now();
    // Most recently created first.
    const ordered = tokens.slice().sort(function (a, b) {
      const ta = new Date(a.createdAt).getTime() || 0;
      const tb = new Date(b.createdAt).getTime() || 0;
      return tb - ta;
    });

    container.innerHTML = ordered
      .map(function (token) {
        return renderTokenCard(token, now);
      })
      .join('');
  }

  // --- Event handling --------------------------------------------------------

  /**
   * Handle a click on the "Gerar Token" button.
   */
  function handleGenerate() {
    const storage = window.CDNStorage;
    if (!storage || typeof storage.createToken !== 'function') {
      showToast('Armazenamento indisponível.');
      return;
    }

    const expirySelect = window.document.getElementById(SELECTORS.expiry);
    const notesInput = window.document.getElementById(SELECTORS.notes);
    const feedback = window.document.getElementById(SELECTORS.feedback);

    const expiryMs = parseInt(expirySelect ? expirySelect.value : '', 10);
    if (Number.isNaN(expiryMs)) {
      showToast('Selecione um período de validade.');
      return;
    }
    const notes = notesInput ? notesInput.value.trim() : '';

    try {
      storage.createToken(expiryMs, notes);
    } catch (e) {
      showToast(e && e.message ? e.message : 'Falha ao gerar token.');
      return;
    }

    if (notesInput) notesInput.value = '';
    renderTokensList();

    if (feedback) {
      feedback.textContent = 'Token gerado com sucesso!';
      if (feedback._timer) window.clearTimeout(feedback._timer);
      feedback._timer = window.setTimeout(function () {
        feedback.textContent = '';
      }, TOAST_DURATION_MS);
    }
    showToast('Token gerado!');
  }

  /**
   * Delegated click handler for token action buttons inside #tokens-list.
   * @param {MouseEvent} event
   */
  function handleListClick(event) {
    const button = event.target.closest('[data-action]');
    if (!button) return;

    const action = button.getAttribute('data-action');
    const id = button.getAttribute('data-id');
    if (!id) return;

    const url = buildTokenUrl(id);

    if (action === 'copy') {
      copyToClipboard(url);
      return;
    }

    if (action === 'whatsapp') {
      const text = 'Acesse o formulário CDN: ' + url;
      window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
      return;
    }

    if (action === 'revoke') {
      if (!window.confirm('Revogar este token?')) return;
      const storage = window.CDNStorage;
      if (storage && typeof storage.revokeToken === 'function') {
        storage.revokeToken(id);
      }
      renderTokensList();
      showToast('Token revogado.');
    }
  }

  /**
   * Copy text to the clipboard, with a graceful fallback for insecure
   * contexts / older browsers where navigator.clipboard is unavailable.
   * @param {string} text
   */
  function copyToClipboard(text) {
    const clip = window.navigator && window.navigator.clipboard;
    if (clip && typeof clip.writeText === 'function') {
      clip.writeText(text).then(
        function () {
          showToast('Link copiado!');
        },
        function () {
          legacyCopy(text);
        }
      );
      return;
    }
    legacyCopy(text);
  }

  /**
   * Fallback clipboard copy using a temporary textarea + execCommand.
   * @param {string} text
   */
  function legacyCopy(text) {
    try {
      const textarea = window.document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'absolute';
      textarea.style.left = '-9999px';
      window.document.body.appendChild(textarea);
      textarea.select();
      window.document.execCommand('copy');
      window.document.body.removeChild(textarea);
      showToast('Link copiado!');
    } catch (e) {
      showToast('Não foi possível copiar o link.');
    }
  }

  // --- Public view -----------------------------------------------------------

  const TokensView = {
    /**
     * Build the static markup for the Tokens panel.
     * @returns {string} HTML string
     */
    render() {
      const options = EXPIRY_OPTIONS.map(function (opt) {
        return `<option value="${opt.value}">${escapeHtml(opt.label)}</option>`;
      }).join('');

      return `
        <section class="card tokens-view">
          <h2>Tokens de Acesso</h2>
          <p class="tokens-help">
            Gere um link temporário para que um profissional acesse o formulário de avaliação.
          </p>
          <div class="token-generator-row">
            <select id="${SELECTORS.expiry}" class="form-input" aria-label="Validade do token">
              ${options}
            </select>
            <input
              id="${SELECTORS.notes}"
              class="form-input"
              type="text"
              placeholder="Nota (opcional)"
              aria-label="Nota do token"
            />
            <button type="button" id="${SELECTORS.generateBtn}" class="btn btn-primary">
              Gerar Token
            </button>
          </div>
          <p id="${SELECTORS.feedback}" class="token-generate-feedback" role="status" aria-live="polite"></p>
          <div id="${SELECTORS.list}" class="tokens-list"></div>
        </section>`;
    },

    /**
     * Wire up events and paint the initial token list.
     * Safe to call once after render() injects the markup.
     */
    init() {
      const generateBtn = window.document.getElementById(SELECTORS.generateBtn);
      const list = window.document.getElementById(SELECTORS.list);

      if (generateBtn) {
        generateBtn.addEventListener('click', handleGenerate);
      }
      if (list) {
        list.addEventListener('click', handleListClick);
      }

      renderTokensList();
    },

    // Exposed for testing / external refresh after token changes elsewhere.
    renderTokensList: renderTokensList,
  };

  window.TokensView = TokensView;
})(window);
