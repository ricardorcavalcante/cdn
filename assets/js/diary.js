/**
 * diary.js — CDN Express Diary (Diário Expresso)
 *
 * Quick-log panel for recording a single day's sleep, feeding, mood and
 * medications taken. One log per calendar date (YYYY-MM-DD), upserted via
 * CDNStorage.saveDailyLog.
 *
 * Lifecycle (driven by the dashboard):
 *   DiaryView.render() -> HTML string injected into #content
 *   DiaryView.init()   -> wires events, hydrates from any existing log
 *
 * After a successful save it dispatches `cdn:diary-saved` on `window` so the
 * heatmap (or any other view) can refresh.
 *
 * Exposed as: window.DiaryView
 */
(function (window, document) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constants — option sets keyed by the DailyLog field they write to.
  // ---------------------------------------------------------------------------

  const FIELDS = {
    SLEEP: 'sleepQuality',
    FOOD: 'foodAcceptance',
    MOOD: 'mood',
  };

  const OPTIONS = Object.freeze({
    sleepQuality: Object.freeze([
      { value: 'excellent', label: 'Excelente' },
      { value: 'good', label: 'Bom' },
      { value: 'regular', label: 'Regular' },
      { value: 'poor', label: 'Ruim' },
    ]),
    foodAcceptance: Object.freeze([
      { value: 'total', label: 'Total' },
      { value: 'partial', label: 'Parcial' },
      { value: 'refusal', label: 'Recusa' },
    ]),
    mood: Object.freeze([
      { value: 'calm', label: 'Calmo' },
      { value: 'agitated', label: 'Agitado' },
      { value: 'dysregulated', label: 'Desregulado' },
    ]),
  });

  const TOAST_MESSAGE = 'Dia registrado!';
  const TOAST_DURATION_MS = 2500;
  const SAVED_EVENT = 'cdn:diary-saved';
  const NO_MEDS_TEXT = '(Nenhum medicamento cadastrado)';

  // ---------------------------------------------------------------------------
  // Pure helpers
  // ---------------------------------------------------------------------------

  /** Today's date as a YYYY-MM-DD storage key. */
  function todayKey() {
    return new Date().toISOString().slice(0, 10);
  }

  /** Format a YYYY-MM-DD key as DD/MM/YYYY for display. */
  function formatDisplayDate(key) {
    const parts = String(key).split('-');
    if (parts.length !== 3) return key;
    return parts[2] + '/' + parts[1] + '/' + parts[0];
  }

  /** Escape text destined for HTML attribute/text contexts. */
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Render one toggle-button group for a given DailyLog field. */
  function renderToggleGroup(label, field) {
    const buttons = OPTIONS[field]
      .map(function (opt) {
        return (
          '<button type="button" class="btn diary-toggle-btn"' +
          ' data-field="' + escapeHtml(field) + '"' +
          ' data-value="' + escapeHtml(opt.value) + '"' +
          ' aria-pressed="false">' +
          escapeHtml(opt.label) +
          '</button>'
        );
      })
      .join('');

    return (
      '<section class="diary-section" data-field="' + escapeHtml(field) + '">' +
      '<label class="diary-label">' + escapeHtml(label) + '</label>' +
      '<div class="diary-toggle-group" role="group" aria-label="' +
      escapeHtml(label) + '">' +
      buttons +
      '</div>' +
      '</section>'
    );
  }

  // ---------------------------------------------------------------------------
  // DiaryView — render + init
  // ---------------------------------------------------------------------------

  const DiaryView = {
    /**
     * Build the diary panel markup.
     * @returns {string} HTML string for injection into #content.
     */
    render() {
      const today = todayKey();
      return (
        '<div class="card diary-card">' +
        '<header class="diary-header">' +
        '<h2 class="diary-title">Diário do Dia</h2>' +
        '<span class="badge diary-date">' +
        escapeHtml(formatDisplayDate(today)) +
        '</span>' +
        '</header>' +
        renderToggleGroup('Sono', FIELDS.SLEEP) +
        renderToggleGroup('Alimentação', FIELDS.FOOD) +
        renderToggleGroup('Humor', FIELDS.MOOD) +
        '<section class="diary-section">' +
        '<label class="diary-label">Medicamentos</label>' +
        '<div id="diary-medications" class="diary-medications"></div>' +
        '</section>' +
        '<button type="button" id="diary-save-btn" class="btn btn-primary">' +
        'Registrar Dia' +
        '</button>' +
        '<div id="diary-toast" class="toast" style="display:none" role="status"' +
        ' aria-live="polite"></div>' +
        '</div>'
      );
    },

    /**
     * Wire events and hydrate from any existing log for today.
     * Must be called after render()'s output is in the DOM.
     */
    init() {
      const storage = window.CDNStorage;
      if (!storage) return;

      const today = todayKey();
      const existing = storage.getLogByDate(today);
      const profile = storage.getProfile();
      const medications =
        profile && Array.isArray(profile.medications) ? profile.medications : [];

      this._populateMedications(medications, existing);
      this._hydrateToggles(existing);
      this._wireToggleGroups();
      this._wireSave(today);
    },

    /**
     * Populate #diary-medications with one checkbox per profile medication.
     * @param {string[]} medications
     * @param {object|null} existing  Pre-existing log, for pre-checking.
     */
    _populateMedications(medications, existing) {
      const host = document.getElementById('diary-medications');
      if (!host) return;

      if (!medications.length) {
        host.textContent = NO_MEDS_TEXT;
        return;
      }

      const taken =
        existing && Array.isArray(existing.medicationsTaken)
          ? existing.medicationsTaken
          : [];

      host.innerHTML = medications
        .map(function (med) {
          const checked = taken.indexOf(med) !== -1 ? ' checked' : '';
          return (
            '<label class="diary-med">' +
            '<input type="checkbox" data-med="' + escapeHtml(med) + '"' +
            checked + '> ' +
            escapeHtml(med) +
            '</label>'
          );
        })
        .join('');
    },

    /**
     * Add `.active` (+ aria-pressed) to buttons matching the saved values.
     * @param {object|null} existing
     */
    _hydrateToggles(existing) {
      if (!existing) return;
      const self = this;
      Object.keys(FIELDS).forEach(function (key) {
        const field = FIELDS[key];
        const value = existing[field];
        if (!value) return;
        const btn = document.querySelector(
          '.diary-toggle-btn[data-field="' + field + '"][data-value="' + value + '"]'
        );
        if (btn) self._activate(btn);
      });
    },

    /** Mark a toggle button active and clear its siblings in the group. */
    _activate(btn) {
      const group = btn.closest('.diary-section');
      if (group) {
        const siblings = group.querySelectorAll('.diary-toggle-btn');
        for (let i = 0; i < siblings.length; i += 1) {
          siblings[i].classList.remove('active');
          siblings[i].setAttribute('aria-pressed', 'false');
        }
      }
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
    },

    /**
     * Attach one delegated click listener per section so a click anywhere in
     * the group toggles the right button without per-button listeners.
     */
    _wireToggleGroups() {
      const self = this;
      const sections = document.querySelectorAll('.diary-section[data-field]');
      for (let i = 0; i < sections.length; i += 1) {
        sections[i].addEventListener('click', function (event) {
          const btn = event.target.closest('.diary-toggle-btn');
          if (!btn || !this.contains(btn)) return;
          self._activate(btn);
        });
      }
    },

    /** Read the active value for a given field, or null if none selected. */
    _selectedValue(field) {
      const active = document.querySelector(
        '.diary-toggle-btn.active[data-field="' + field + '"]'
      );
      return active ? active.getAttribute('data-value') : null;
    },

    /** Collect the medication names whose checkboxes are checked. */
    _selectedMedications() {
      const boxes = document.querySelectorAll('#diary-medications input[data-med]');
      const taken = [];
      for (let i = 0; i < boxes.length; i += 1) {
        if (boxes[i].checked) taken.push(boxes[i].getAttribute('data-med'));
      }
      return taken;
    },

    /** Wire the save button to build + persist the DailyLog. */
    _wireSave(date) {
      const self = this;
      const btn = document.getElementById('diary-save-btn');
      if (!btn) return;

      btn.addEventListener('click', function () {
        const storage = window.CDNStorage;
        if (!storage) return;

        const log = {
          date: date,
          sleepQuality: self._selectedValue(FIELDS.SLEEP),
          foodAcceptance: self._selectedValue(FIELDS.FOOD),
          mood: self._selectedValue(FIELDS.MOOD),
          medicationsTaken: self._selectedMedications(),
        };

        try {
          storage.saveDailyLog(log);
        } catch (e) {
          self._showToast(e && e.message ? e.message : 'Erro ao salvar.');
          return;
        }

        self._showToast(TOAST_MESSAGE);
        window.dispatchEvent(new CustomEvent(SAVED_EVENT, { detail: { date: date } }));
      });
    },

    /** Briefly display a message in the toast region. */
    _showToast(message) {
      const toast = document.getElementById('diary-toast');
      if (!toast) return;
      toast.textContent = message;
      toast.style.display = '';
      if (this._toastTimer) window.clearTimeout(this._toastTimer);
      this._toastTimer = window.setTimeout(function () {
        toast.style.display = 'none';
      }, TOAST_DURATION_MS);
    },
  };

  window.DiaryView = DiaryView;
})(window, document);
