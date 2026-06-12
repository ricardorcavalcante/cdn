/**
 * professional.js
 *
 * Standalone, mobile-first module for professional.html. The page is opened by
 * therapists/educators via a tokenized link (`?token=<uuid>`) shared by the
 * child's guardian. It validates the token against window.CDNStorage and, when
 * valid, renders a two-step flow:
 *   Step 1 (T11): pick a specialty lane.
 *   Step 2 (T12): mark observed behavior tags, optionally add notes/attachment,
 *                 and submit a ProfessionalReport.
 *
 * Public API: window.ProfessionalForm.init() — wired to DOMContentLoaded.
 *
 * Notes / constraints:
 *   - No framework, no build step: IIFE + window singleton.
 *   - Attachments are stored as METADATA only (name/size/type). The file bytes
 *     are never read into localStorage to avoid blowing the storage quota.
 *   - childId is hardcoded to 'child-1' per spec (single-child MVP).
 */
(function (window, document) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------------------

  /** Maximum attachment size in bytes (5 MB). */
  var MAX_FILE_BYTES = 5 * 1024 * 1024;

  /** The single child this MVP manages. */
  var CHILD_ID = 'child-1';

  /** Observed-behavior tag sets, keyed by specialty lane. */
  var TAGS = {
    speech: [
      'Ecolalia',
      'Recusa de comunicação',
      'Dificuldade de articulação',
      'Ausência de linguagem funcional',
      'Regressão de fala',
    ],
    aba: [
      'Comportamento autolesivo',
      'Crise de regulação emocional',
      'Recusa de tarefa',
      'Estereotipia motora',
      'Dificuldade de generalização',
    ],
    occupational: [
      'Hipersensibilidade tátil',
      'Recusa de atividade motora',
      'Dificuldade de coordenação fina',
      'Sobrecarga sensorial',
      'Rigidez postural',
    ],
    school: [
      'Isolamento social',
      'Recusa escolar',
      'Dificuldade de seguir instruções',
      'Conflito com pares',
      'Desregulação em transição',
    ],
    feeding: [
      'Recusa alimentar',
      'Seletividade extrema',
      'Engasgamento recorrente',
      'Recusa de texturas novas',
      'Vômito antecipatório',
    ],
  };

  // ---------------------------------------------------------------------------
  // Private state (encapsulated in module scope)
  // ---------------------------------------------------------------------------

  var _tokenId = null;
  var _currentLane = null;
  var _selectedFile = null; // File object, or null. Only metadata is persisted.

  // T13: completion-timer state. _formStartTime is set when the form is revealed
  // (renderSpecialtySelector); _timerInterval ticks the elapsed display in the
  // tags step and must be cleared on submit or page reload to avoid a leak.
  var _formStartTime = null;
  var _timerInterval = null;

  // ---------------------------------------------------------------------------
  // DOM helpers
  // ---------------------------------------------------------------------------

  function $(id) {
    return document.getElementById(id);
  }

  /** Reveal an element hidden via the `hidden` attribute and/or inline display. */
  function show(el) {
    if (!el) return;
    el.hidden = false;
    el.style.display = '';
  }

  /** Hide an element via the `hidden` attribute (works for both screen types). */
  function hide(el) {
    if (!el) return;
    el.hidden = true;
  }

  /**
   * Escape a string for safe interpolation into innerHTML. Tag labels are
   * static today, but notes/filenames flow from user input — escape defensively
   * so a stray "<" never breaks markup or injects.
   */
  function esc(str) {
    var div = document.createElement('div');
    div.textContent = str == null ? '' : String(str);
    return div.innerHTML;
  }

  /** Human-readable byte size, e.g. "2.4 MB". */
  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  /**
   * Derive up to two uppercase initials from a name.
   * "Maria Clara Souza" -> "MC", "Theo" -> "T". Falls back to "?" when empty.
   */
  function deriveInitials(name) {
    if (!name || typeof name !== 'string') return '?';
    var parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    var first = parts[0].charAt(0);
    var last = parts.length > 1 ? parts[parts.length - 1].charAt(0) : '';
    return (first + last).toUpperCase();
  }

  // ---------------------------------------------------------------------------
  // Storage access (defensive — storage.js must be loaded first)
  // ---------------------------------------------------------------------------

  function storage() {
    return window.CDNStorage || null;
  }

  // ---------------------------------------------------------------------------
  // Token validation (T11)
  // ---------------------------------------------------------------------------

  function showError() {
    hide($('loading-screen'));
    hide($('form-container'));
    show($('error-screen'));
  }

  function showForm() {
    hide($('loading-screen'));
    hide($('error-screen'));
    show($('form-container'));
  }

  /** Inject the child's initials into the page header, if the profile exists. */
  function injectChildInitials() {
    var el = $('child-initials');
    if (!el) return;
    var s = storage();
    var profile = s && typeof s.getProfile === 'function' ? s.getProfile() : null;
    el.textContent = deriveInitials(profile && profile.name);
  }

  /**
   * Entry point. Reads the token from the URL, validates it, and either shows
   * the error screen or boots the form flow.
   */
  function init() {
    var params = new URLSearchParams(window.location.search);
    var tokenId = params.get('token');

    if (!tokenId) {
      showError();
      return;
    }

    var s = storage();
    var valid = s && typeof s.isTokenValid === 'function' ? s.isTokenValid(tokenId) : false;
    if (!valid) {
      showError();
      return;
    }

    _tokenId = tokenId;
    showForm();
    renderSpecialtySelector();
    injectChildInitials();
  }

  // ---------------------------------------------------------------------------
  // Specialty selector (T11)
  // ---------------------------------------------------------------------------

  function renderSpecialtySelector() {
    var container = $('form-container');
    if (!container) return;

    // T13: stamp the moment the form becomes available so the timer can report
    // total completion time against the ≤45s objective.
    _formStartTime = Date.now();

    container.innerHTML = [
      '<div class="card">',
      '  <h2>Registro de Atendimento</h2>',
      '  <div id="specialty-step">',
      '    <p class="form-label">Selecione sua especialidade:</p>',
      '    <div id="specialty-options">',
      '      <button class="btn btn-ghost specialty-btn" data-lane="speech">🗣️ Fonoaudiologia</button>',
      '      <button class="btn btn-ghost specialty-btn" data-lane="aba">🧠 Psicologia ABA</button>',
      '      <button class="btn btn-ghost specialty-btn" data-lane="occupational">🤲 Terapia Ocupacional</button>',
      '      <button class="btn btn-ghost specialty-btn" data-lane="school">🏫 Pedagogo/Escola</button>',
      '      <button class="btn btn-ghost specialty-btn" data-lane="feeding">🍽️ Terapeuta Alimentar</button>',
      '    </div>',
      '  </div>',
      '  <div id="tags-step" style="display:none"></div>',
      '</div>',
    ].join('\n');

    // Event delegation: one listener for all specialty buttons.
    var options = $('specialty-options');
    if (options) {
      options.addEventListener('click', _onSpecialtyClick);
    }
  }

  function _onSpecialtyClick(event) {
    var btn = event.target.closest('.specialty-btn');
    if (!btn) return;

    var lane = btn.getAttribute('data-lane');
    if (!lane || !TAGS[lane]) return;

    _currentLane = lane;

    // Toggle active state across the button group.
    var buttons = document.querySelectorAll('#specialty-options .specialty-btn');
    Array.prototype.forEach.call(buttons, function (b) {
      b.classList.toggle('active', b === btn);
    });

    var tagsStep = $('tags-step');
    if (tagsStep) {
      tagsStep.style.display = '';
    }
    renderTagsStep(lane);
  }

  // ---------------------------------------------------------------------------
  // Dynamic tags + submission (T12)
  // ---------------------------------------------------------------------------

  function renderTagsStep(lane) {
    var step = $('tags-step');
    if (!step) return;

    var tags = TAGS[lane] || [];

    // Reset any file selection from a previously chosen lane.
    _selectedFile = null;

    var checkboxes = tags
      .map(function (tag) {
        var safe = esc(tag);
        return (
          '<label class="tag-checkbox-label">' +
          '<input type="checkbox" class="incident-tag" value="' +
          safe +
          '"> ' +
          safe +
          '</label>'
        );
      })
      .join('\n');

    step.innerHTML = [
      '<div>',
      '  <p class="form-label">Marque os comportamentos observados (mín. 1):</p>',
      '  <div id="tags-container">',
      checkboxes,
      '  </div>',
      '  <div class="form-group">',
      '    <label class="form-label">Diário de Evento (opcional):</label>',
      '    <textarea id="context-notes" class="form-input" rows="3" placeholder="Descreva brevemente o que aconteceu..."></textarea>',
      '  </div>',
      '  <div class="form-group">',
      '    <label class="form-label">Anexar arquivo (opcional, máx. 5MB):</label>',
      '    <input type="file" id="report-file" accept=".pdf,.jpg,.jpeg,.png">',
      '    <div id="file-preview"></div>',
      '  </div>',
      '  <button class="btn btn-primary" id="submit-report" disabled>Enviar Registro</button>',
      '  <div id="report-error" style="color:var(--color-danger);display:none;margin-top:8px"></div>',
      '  <div id="pro-timer" style="font-size:var(--text-sm);color:var(--color-text-muted);text-align:right;margin-top:var(--space-sm)">⏱ 0s</div>',
      '</div>',
    ].join('\n');

    _wireTagsStep();
    _startTimer();
  }

  // ---------------------------------------------------------------------------
  // Completion timer (T13)
  // ---------------------------------------------------------------------------

  /** Update the #pro-timer label with seconds elapsed since the form opened. */
  function _tickTimer() {
    var elapsed = Math.floor((Date.now() - _formStartTime) / 1000);
    var el = $('pro-timer');
    if (el) el.textContent = '⏱ ' + elapsed + 's' + (elapsed > 45 ? ' (objetivo: ≤45s)' : '');
  }

  /**
   * Start (or restart) the 1s elapsed-time ticker. Clears any prior interval
   * first so switching specialty lanes never stacks multiple timers.
   */
  function _startTimer() {
    _stopTimer();
    _tickTimer(); // paint immediately so the label is correct before the first tick
    _timerInterval = window.setInterval(_tickTimer, 1000);
  }

  /** Stop the ticker, if running. Idempotent. */
  function _stopTimer() {
    if (_timerInterval) {
      window.clearInterval(_timerInterval);
      _timerInterval = null;
    }
  }

  function _wireTagsStep() {
    var container = $('tags-container');
    var notes = $('context-notes');
    var fileInput = $('report-file');
    var submitBtn = $('submit-report');

    // Delegate checkbox changes from the container.
    if (container) {
      container.addEventListener('change', _refreshSubmitState);
    }
    if (notes) {
      notes.addEventListener('input', _refreshSubmitState);
    }
    if (fileInput) {
      fileInput.addEventListener('change', _onFileChange);
    }
    if (submitBtn) {
      submitBtn.addEventListener('click', _onSubmit);
    }

    _refreshSubmitState();
  }

  /** True when at least one tag is checked. */
  function _hasCheckedTag() {
    var checked = document.querySelectorAll('.incident-tag:checked');
    return checked.length > 0;
  }

  /** Enable submit when there is at least one tag OR some textarea content. */
  function _refreshSubmitState() {
    var submitBtn = $('submit-report');
    if (!submitBtn) return;
    var notes = $('context-notes');
    var hasNotes = !!(notes && notes.value.trim().length > 0);
    submitBtn.disabled = !(_hasCheckedTag() || hasNotes);
  }

  function _onFileChange(event) {
    var input = event.target;
    var preview = $('file-preview');
    var errorBox = $('report-error');
    var file = input.files && input.files[0] ? input.files[0] : null;

    // Clear prior state.
    if (preview) preview.textContent = '';
    if (errorBox) {
      errorBox.style.display = 'none';
      errorBox.textContent = '';
    }
    _selectedFile = null;

    if (!file) return;

    if (file.size > MAX_FILE_BYTES) {
      if (errorBox) {
        errorBox.textContent = 'Arquivo muito grande (máx. 5MB). Selecione outro.';
        errorBox.style.display = 'block';
      }
      input.value = ''; // reject the file
      return;
    }

    _selectedFile = file;
    if (preview) {
      preview.textContent = file.name + ' (' + formatBytes(file.size) + ')';
    }
  }

  function _onSubmit() {
    var s = storage();
    var errorBox = $('report-error');

    if (!s || typeof s.saveReport !== 'function') {
      if (errorBox) {
        errorBox.textContent = 'Armazenamento indisponível. Tente novamente.';
        errorBox.style.display = 'block';
      }
      return;
    }

    // Gather selected tags.
    var selectedTags = Array.prototype.map.call(
      document.querySelectorAll('.incident-tag:checked'),
      function (cb) {
        return cb.value;
      }
    );

    var notesEl = $('context-notes');
    var contextNotes = notesEl ? notesEl.value.trim() : '';

    // Guard: require at least one tag or some notes (mirrors submit-enable rule).
    if (selectedTags.length === 0 && contextNotes.length === 0) {
      if (errorBox) {
        errorBox.textContent = 'Marque ao menos um comportamento ou descreva o evento.';
        errorBox.style.display = 'block';
      }
      return;
    }

    // Attachment metadata only — never the file bytes.
    var attachment = _selectedFile
      ? {
          name: _selectedFile.name,
          size: _selectedFile.size,
          type: _selectedFile.type,
        }
      : null;

    var report = {
      id: s.generateUUID(),
      childId: CHILD_ID,
      tokenUsed: _tokenId,
      lane: _currentLane,
      selectedTags: selectedTags,
      contextNotes: contextNotes,
      attachment: attachment,
      createdAt: new Date().toISOString(),
    };

    try {
      s.saveReport(report);
    } catch (e) {
      if (errorBox) {
        errorBox.textContent = (e && e.message) || 'Não foi possível salvar o registro.';
        errorBox.style.display = 'block';
      }
      return;
    }

    // T13: report saved — stop the timer before swapping in the confirmation view.
    _stopTimer();
    renderConfirmation();
  }

  function renderConfirmation() {
    var container = $('form-container');
    if (!container) return;

    container.innerHTML = [
      '<div class="card" style="text-align:center">',
      '  <i class="bi bi-check-circle-fill" style="font-size:3rem;color:var(--color-heatmap-green)"></i>',
      '  <h2>Registro Enviado!</h2>',
      '  <p>Obrigado pelo seu registro. O responsável será notificado.</p>',
      '  <button class="btn btn-ghost" onclick="window.ProfessionalForm._reload()">Enviar outro registro</button>',
      '</div>',
    ].join('\n');
  }

  // ---------------------------------------------------------------------------
  // Public singleton
  // ---------------------------------------------------------------------------

  var ProfessionalForm = {
    init: init,
    // Exposed for testing / potential reuse; not required by the page.
    TAGS: TAGS,
    renderSpecialtySelector: renderSpecialtySelector,
    renderTagsStep: renderTagsStep,
    // T13: invoked by the confirmation screen's "Enviar outro registro" button;
    // stops the timer before reloading so no interval survives the navigation.
    _reload: function () {
      _stopTimer();
      window.location.reload();
    },
  };

  window.ProfessionalForm = ProfessionalForm;

  document.addEventListener('DOMContentLoaded', function () {
    ProfessionalForm.init();
  });
})(window, document);
