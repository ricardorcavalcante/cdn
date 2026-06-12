/**
 * vault.js — CDN Document Vault view
 *
 * "Cofre de Documentos": a metadata-only document vault for the Caderneta
 * Digital de Neurodesenvolvimento (CDN). Users register documents (medical
 * reports, prescriptions, therapeutic reports) and the vault keeps a record
 * of the file's metadata — fileName, size, MIME type, category and notes.
 *
 * IMPORTANT: by design this view stores ONLY metadata. The actual file bytes
 * (base64) are never persisted, keeping LocalStorage well under quota and
 * avoiding storing potentially sensitive medical PDFs in plaintext storage.
 *
 * Storage: a JSON array under the LocalStorage key `cdn_vault`. We read/write
 * that key directly here (storage.js is intentionally not modified) but reuse
 * window.CDNStorage.generateUUID when available for id generation.
 *
 * Lifecycle: the dashboard calls VaultView.render() to obtain an HTML string,
 * injects it, then calls VaultView.init() to wire up events.
 *
 * Exposed as: window.VaultView
 */
(function (window) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------------------

  const STORAGE_KEY = 'cdn_vault';

  const QUOTA_MESSAGE = 'Armazenamento cheio. Exporte seus dados antes de continuar.';

  // Category value -> Portuguese display label. Frozen: shared read-only map.
  const CATEGORY_LABELS = Object.freeze({
    'medical-report': 'Laudo Médico',
    prescription: 'Receita',
    'therapeutic-report': 'Relatório Terapêutico',
  });

  // Fixed, deterministic option order for the category <select>.
  const CATEGORY_ORDER = Object.freeze([
    'medical-report',
    'prescription',
    'therapeutic-report',
  ]);

  // Accepted upload extensions, kept in one place for the file input accept attr.
  const ACCEPTED_TYPES = '.pdf,.jpg,.jpeg,.png,.webp';

  const ERROR_NO_FILE = 'Selecione um arquivo antes de salvar.';

  // ---------------------------------------------------------------------------
  // Storage helpers (vault-specific; do not touch storage.js)
  // ---------------------------------------------------------------------------

  /**
   * Read the vault array from LocalStorage. Always returns an array — malformed
   * or missing data degrades gracefully to [].
   * @returns {Array<Object>}
   */
  function getVaultEntries() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw === null || raw === undefined) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  /**
   * Append a single entry to the vault array and persist it.
   * @param {Object} entry - a vault entry (see module header for shape).
   * @returns {Object} the persisted entry.
   * @throws {Error} with QUOTA_MESSAGE when storage is full.
   */
  function saveVaultEntry(entry) {
    const entries = getVaultEntries();
    entries.push(entry);
    _writeVault(entries);
    return entry;
  }

  /**
   * Remove an entry by id and persist the result.
   * @param {string} id
   * @returns {boolean} true if an entry was removed.
   */
  function deleteVaultEntry(id) {
    const entries = getVaultEntries();
    const next = entries.filter((e) => e && e.id !== id);
    if (next.length === entries.length) return false;
    _writeVault(next);
    return true;
  }

  function _writeVault(entries) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch (e) {
      if (
        e &&
        (e.name === 'QuotaExceededError' ||
          e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
          e.code === 22 ||
          e.code === 1014)
      ) {
        throw new Error(QUOTA_MESSAGE);
      }
      throw e;
    }
  }

  // ---------------------------------------------------------------------------
  // Small internal helpers
  // ---------------------------------------------------------------------------

  /**
   * Generate a UUID, preferring the shared CDNStorage helper, then native
   * crypto.randomUUID, then a Math.random fallback for older browsers.
   * @returns {string}
   */
  function _uuid() {
    if (window.CDNStorage && typeof window.CDNStorage.generateUUID === 'function') {
      return window.CDNStorage.generateUUID();
    }
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  /**
   * Escape a string for safe interpolation into innerHTML. Defends against
   * stored-XSS via file names / notes that contain HTML metacharacters.
   * @param {*} value
   * @returns {string}
   */
  function _escapeHTML(value) {
    const str = value === null || value === undefined ? '' : String(value);
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Human-readable file size. Bytes -> "B" / "KB" / "MB" with one decimal for
   * the larger units. Non-finite/negative input renders as "0 B".
   * @param {number} bytes
   * @returns {string}
   */
  function _formatSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  /**
   * Format an ISO date string as DD/MM/YYYY. Invalid dates render as "—".
   * @param {string} iso
   * @returns {string}
   */
  function _formatDate(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}/${month}/${year}`;
  }

  /**
   * Pick a glyph for a row based on its MIME type. Falls back to a generic
   * document icon so unknown types still render something meaningful.
   * @param {string} mimeType
   * @returns {string}
   */
  function _iconFor(mimeType) {
    const mime = String(mimeType || '').toLowerCase();
    if (mime === 'application/pdf' || mime.indexOf('pdf') !== -1) return '📄';
    if (mime.indexOf('image/') === 0) return '🖼️';
    return '📁';
  }

  function _categoryLabel(category) {
    return CATEGORY_LABELS[category] || category || '—';
  }

  // ---------------------------------------------------------------------------
  // Internal element refs (scoped to this module, set during init)
  // ---------------------------------------------------------------------------

  const refs = {
    fileInput: null,
    filePreview: null,
    category: null,
    notes: null,
    saveBtn: null,
    error: null,
    entries: null,
  };

  // Bound handlers retained so they can be removed (avoids listener leaks if
  // init() ever runs more than once over the same DOM).
  const handlers = {
    fileChange: null,
    save: null,
    entriesClick: null,
  };

  // ---------------------------------------------------------------------------
  // View rendering
  // ---------------------------------------------------------------------------

  /**
   * Build the category <option> markup in deterministic order.
   * @returns {string}
   */
  function _renderCategoryOptions() {
    return CATEGORY_ORDER.map(
      (value) =>
        `<option value="${value}">${_escapeHTML(CATEGORY_LABELS[value])}</option>`
    ).join('');
  }

  /**
   * Render the full vault view as an HTML string. Pure: no DOM access, no
   * storage reads — the entries table is populated later by renderEntries().
   * @returns {string}
   */
  function render() {
    return `
      <section class="card vault-card">
        <h2 class="vault-title">Cofre de Documentos</h2>
        <p class="vault-subtitle">
          Registre laudos, receitas e relatórios. Apenas os dados do arquivo
          são guardados — o conteúdo não é armazenado.
        </p>

        <div class="vault-form">
          <div class="form-group">
            <input
              type="file"
              id="vault-file-input"
              class="vault-file-input"
              accept="${ACCEPTED_TYPES}"
            />
            <label for="vault-file-input" class="vault-drop-zone">
              <span class="vault-drop-icon">⬆️</span>
              <span class="vault-drop-text">
                Clique para selecionar um arquivo (PDF, JPG, PNG, WebP)
              </span>
            </label>
            <div id="vault-file-preview" class="vault-file-preview" hidden></div>
          </div>

          <div class="form-group">
            <label class="form-label" for="vault-category">Categoria</label>
            <select id="vault-category" class="form-input">
              ${_renderCategoryOptions()}
            </select>
          </div>

          <div class="form-group">
            <label class="form-label" for="vault-notes">Observações</label>
            <input
              type="text"
              id="vault-notes"
              class="form-input"
              placeholder="Observações (opcional)"
            />
          </div>

          <button type="button" id="vault-save-btn" class="btn btn-primary">
            Salvar no Cofre
          </button>

          <p id="vault-error" style="color:var(--color-danger);display:none"></p>
        </div>

        <div id="vault-entries" class="vault-entries"></div>
      </section>
    `;
  }

  // ---------------------------------------------------------------------------
  // Entries list rendering
  // ---------------------------------------------------------------------------

  /**
   * Render a single table row for an entry. Every interpolated user value is
   * HTML-escaped; the delete button carries data-action / data-id so the list
   * can use a single delegated click handler.
   * @param {Object} entry
   * @returns {string}
   */
  function _renderRow(entry) {
    const icon = _iconFor(entry.mimeType);
    const name = _escapeHTML(entry.fileName);
    const category = _escapeHTML(_categoryLabel(entry.category));
    const date = _escapeHTML(_formatDate(entry.uploadDate));
    const id = _escapeHTML(entry.id);

    return `
      <tr>
        <td class="vault-cell-icon" aria-hidden="true">${icon}</td>
        <td class="vault-cell-name">${name}</td>
        <td><span class="badge">${category}</span></td>
        <td>${date}</td>
        <td>
          <button
            type="button"
            class="btn btn-danger vault-delete-btn"
            data-action="delete"
            data-id="${id}"
            aria-label="Excluir documento"
          >
            Excluir
          </button>
        </td>
      </tr>
    `;
  }

  /**
   * Read entries from storage and (re)paint the #vault-entries container.
   * Shows an empty-state message when there are no documents.
   */
  function renderEntries() {
    if (!refs.entries) return;

    const entries = getVaultEntries();

    if (!entries.length) {
      refs.entries.innerHTML = '<p class="vault-empty">Nenhum documento salvo ainda.</p>';
      return;
    }

    const rows = entries.map(_renderRow).join('');

    refs.entries.innerHTML = `
      <table class="vault-table">
        <thead>
          <tr>
            <th scope="col" aria-label="Tipo"></th>
            <th scope="col">Nome</th>
            <th scope="col">Categoria</th>
            <th scope="col">Data</th>
            <th scope="col">Ações</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>
    `;
  }

  // ---------------------------------------------------------------------------
  // Event handling
  // ---------------------------------------------------------------------------

  function _showError(message) {
    if (!refs.error) return;
    refs.error.textContent = message;
    refs.error.style.display = 'block';
  }

  function _clearError() {
    if (!refs.error) return;
    refs.error.textContent = '';
    refs.error.style.display = 'none';
  }

  /** Reset the form back to its empty state after a successful save. */
  function _resetForm() {
    if (refs.fileInput) refs.fileInput.value = '';
    if (refs.notes) refs.notes.value = '';
    if (refs.category) refs.category.selectedIndex = 0;
    if (refs.filePreview) {
      refs.filePreview.textContent = '';
      refs.filePreview.hidden = true;
    }
    _clearError();
  }

  /** Return the currently selected File, or null. */
  function _selectedFile() {
    if (!refs.fileInput || !refs.fileInput.files || !refs.fileInput.files.length) {
      return null;
    }
    return refs.fileInput.files[0];
  }

  function _onFileChange() {
    const file = _selectedFile();
    if (!refs.filePreview) return;

    if (!file) {
      refs.filePreview.textContent = '';
      refs.filePreview.hidden = true;
      return;
    }

    _clearError();
    refs.filePreview.textContent = `${file.name} (${_formatSize(file.size)})`;
    refs.filePreview.hidden = false;
  }

  function _onSave() {
    _clearError();

    const file = _selectedFile();
    if (!file) {
      _showError(ERROR_NO_FILE);
      return;
    }

    const entry = {
      id: _uuid(),
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || '',
      category: refs.category ? refs.category.value : CATEGORY_ORDER[0],
      uploadDate: new Date().toISOString(),
      notes: refs.notes ? refs.notes.value.trim() : '',
    };

    try {
      saveVaultEntry(entry);
    } catch (e) {
      _showError(e && e.message ? e.message : 'Não foi possível salvar o documento.');
      return;
    }

    renderEntries();
    _resetForm();
  }

  /** Delegated click handler on the entries container. */
  function _onEntriesClick(event) {
    const button = event.target.closest('[data-action="delete"]');
    if (!button) return;

    const id = button.getAttribute('data-id');
    if (!id) return;

    if (!window.confirm('Excluir este documento do cofre?')) return;

    deleteVaultEntry(id);
    renderEntries();
  }

  // ---------------------------------------------------------------------------
  // Init / wiring
  // ---------------------------------------------------------------------------

  /**
   * Cache element references after the view markup is injected. Returns true
   * only when the essential nodes are present (defends against being called
   * before render() output is in the DOM).
   * @returns {boolean}
   */
  function _cacheRefs() {
    refs.fileInput = document.getElementById('vault-file-input');
    refs.filePreview = document.getElementById('vault-file-preview');
    refs.category = document.getElementById('vault-category');
    refs.notes = document.getElementById('vault-notes');
    refs.saveBtn = document.getElementById('vault-save-btn');
    refs.error = document.getElementById('vault-error');
    refs.entries = document.getElementById('vault-entries');

    return Boolean(refs.fileInput && refs.saveBtn && refs.entries);
  }

  /** Detach any previously attached listeners to avoid duplicates/leaks. */
  function _detachEvents() {
    if (refs.fileInput && handlers.fileChange) {
      refs.fileInput.removeEventListener('change', handlers.fileChange);
    }
    if (refs.saveBtn && handlers.save) {
      refs.saveBtn.removeEventListener('click', handlers.save);
    }
    if (refs.entries && handlers.entriesClick) {
      refs.entries.removeEventListener('click', handlers.entriesClick);
    }
  }

  /**
   * Wire up the view. Idempotent: calling init() again re-caches refs and
   * re-binds without stacking duplicate listeners.
   */
  function init() {
    if (!_cacheRefs()) return;

    _detachEvents();

    handlers.fileChange = _onFileChange;
    handlers.save = _onSave;
    handlers.entriesClick = _onEntriesClick;

    refs.fileInput.addEventListener('change', handlers.fileChange);
    refs.saveBtn.addEventListener('click', handlers.save);
    refs.entries.addEventListener('click', handlers.entriesClick);

    renderEntries();
  }

  // ---------------------------------------------------------------------------
  // Public singleton
  // ---------------------------------------------------------------------------

  const VaultView = {
    render,
    init,
    renderEntries,
    // Storage helpers exposed for testing / reuse by other views.
    getVaultEntries,
    saveVaultEntry,
    deleteVaultEntry,
  };

  window.VaultView = VaultView;
})(window);
