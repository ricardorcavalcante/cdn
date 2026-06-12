/**
 * timeline.js — CDN Horizontal Lanes Dashboard Timeline Renderer (T14 + T15)
 *
 * Renders the "Painel de Acompanhamento" view: a horizontally scrollable,
 * 14-day timeline laid out as a CSS Grid with a fixed label column and one
 * column per day (oldest left -> newest right). Four lanes stack vertically:
 *
 *   Lane 1 (Ações)        — profile-change pins (CDNStorage.getProfile.updatedAt)
 *   Lane 2 (Biológico)    — sleep + feeding heatmap cells (CDNStorage.getDailyLogs)
 *   Lane 3 (Incidentes)   — professional report icons (CDNStorage.getReports),
 *                            each opening a read-only detail modal on click.
 *
 * Plus an "Exportar Dossier" action that defers to window.DossierGenerator
 * (loaded later by T16) and degrades to an alert until then.
 *
 * Contract (consumed by dashboard.js):
 *   render() -> string  (pure markup; no DOM side effects)
 *   init()              (reads storage, paints cells, wires delegated events)
 *
 * Data shapes (from storage.js / diary.js / professional.js):
 *   daily log : { date: 'YYYY-MM-DD', sleepQuality, foodAcceptance }
 *   report    : { id, lane, selectedTags[], contextNotes, attachment{name},
 *                 createdAt: ISO }   // note: date derives from createdAt
 *   profile   : { ..., updatedAt: ISO }
 *
 * Exposed as: window.TimelineView
 */
(function (window) {
  'use strict';

  var document = window.document;

  // ---------------------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------------------

  var DAY_COUNT = 14;

  // Abbreviated weekday names, indexed by Date.getDay() (0 = Sunday).
  var WEEKDAY_ABBR = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

  // Bootstrap-icon per professional report lane. Keys match report.lane values
  // produced by professional.js.
  var LANE_ICONS = {
    speech: 'bi-chat-dots-fill',
    aba: 'bi-brain',
    occupational: 'bi-hand-index-thumb-fill',
    school: 'bi-mortarboard-fill',
    feeding: 'bi-cup-hot-fill'
  };

  // Human-readable specialty labels (pt-BR) for tooltips + modal headings.
  var LANE_LABELS = {
    speech: 'Fonoaudiologia',
    aba: 'Psicologia ABA',
    occupational: 'Terapia Ocupacional',
    school: 'Pedagogo/Escola',
    feeding: 'Terapeuta Alimentar'
  };

  // Heatmap color tokens keyed by qualitative bucket.
  var HEAT = {
    green: 'var(--color-heatmap-green)',
    yellow: 'var(--color-heatmap-yellow)',
    red: 'var(--color-heatmap-red)',
    gray: 'var(--color-heatmap-gray)'
  };

  // Sleep quality value -> heatmap bucket.
  var SLEEP_HEAT = {
    excellent: HEAT.green,
    good: HEAT.yellow,
    regular: HEAT.yellow,
    poor: HEAT.red
  };

  // Food acceptance value -> heatmap bucket.
  var FOOD_HEAT = {
    total: HEAT.green,
    partial: HEAT.yellow,
    refusal: HEAT.red
  };

  // Max report icons shown inline in a Lane 3 cell before collapsing to "+N".
  var MAX_INLINE_ICONS = 2;

  // ---------------------------------------------------------------------------
  // Date helpers
  // ---------------------------------------------------------------------------

  /**
   * The last 14 calendar days as 'YYYY-MM-DD' strings, oldest first.
   * @returns {string[]}
   */
  function _getLast14Days() {
    var days = [];
    for (var i = DAY_COUNT - 1; i >= 0; i -= 1) {
      var d = new Date();
      d.setDate(d.getDate() - i);
      days.push(d.toISOString().slice(0, 10));
    }
    return days;
  }

  /** Build a two-line header label ("Seg" / "12/06") for a 'YYYY-MM-DD' date. */
  function _formatDateHeader(isoDate) {
    var parts = isoDate.split('-'); // [YYYY, MM, DD]
    // Parse as local noon to avoid TZ rollover affecting the weekday.
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 12);
    var weekday = WEEKDAY_ABBR[d.getDay()];
    var ddmm = parts[2] + '/' + parts[1];
    return { weekday: weekday, ddmm: ddmm };
  }

  /** Format an ISO timestamp's date portion as DD/MM/YYYY (pt-BR ordering). */
  function _formatDateLong(isoDate) {
    var parts = isoDate.split('-');
    if (parts.length < 3) return isoDate;
    return parts[2] + '/' + parts[1] + '/' + parts[0];
  }

  // ---------------------------------------------------------------------------
  // Storage access (resolved lazily so a missing global degrades gracefully)
  // ---------------------------------------------------------------------------

  function _storage() {
    return window.CDNStorage || null;
  }

  function _safeCall(obj, method) {
    if (obj && typeof obj[method] === 'function') {
      try {
        return obj[method]();
      } catch (e) {
        return null;
      }
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // HTML utilities
  // ---------------------------------------------------------------------------

  /** Minimal HTML-escape for text injected into innerHTML strings. */
  function _esc(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ---------------------------------------------------------------------------
  // render() — pure markup
  // ---------------------------------------------------------------------------

  /**
   * Build the timeline card markup. Cells are emitted empty (or pre-colored
   * via data attributes) and populated by init(); this keeps render() free of
   * DOM/storage side effects.
   * @returns {string}
   */
  function render() {
    var days = _getLast14Days();

    var styles = [
      '<style>',
      '.timeline-cell { min-height: 44px; border-radius: var(--radius-sm); background: var(--color-surface); border: 1px solid var(--color-border); display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 2px; position: relative; }',
      '.timeline-label { display: flex; align-items: center; gap: var(--space-sm); font-size: var(--text-sm); color: var(--color-text-muted); padding: 4px 0; }',
      '.timeline-date-header { text-align: center; font-size: 0.7rem; color: var(--color-text-muted); padding: 4px 2px; line-height: 1.3; }',
      '.lane-incident-icon { cursor: pointer; font-size: 1.1rem; padding: 2px; border-radius: var(--radius-sm); }',
      '.lane-incident-icon:hover { background: rgba(255,255,255,0.1); }',
      '#timeline-grid { display: grid; grid-template-columns: 120px repeat(14, 1fr); gap: 4px; }',
      '</style>'
    ].join('');

    var cells = [];

    // ---- Row 0: date headers -------------------------------------------------
    cells.push('<div class="timeline-date-header" aria-hidden="true"></div>');
    days.forEach(function (date) {
      var h = _formatDateHeader(date);
      cells.push(
        '<div class="timeline-date-header">' +
          _esc(h.weekday) + '<br>' + _esc(h.ddmm) +
        '</div>'
      );
    });

    // ---- Row 1: Lane 1 — Ações ----------------------------------------------
    cells.push(
      '<div class="timeline-label">' +
        '<i class="bi bi-pin-angle-fill" aria-hidden="true"></i> Ações' +
      '</div>'
    );
    days.forEach(function (date) {
      cells.push('<div class="timeline-cell lane1-cell" data-date="' + _esc(date) + '"></div>');
    });

    // ---- Row 2: Lane 2 — Sono ------------------------------------------------
    cells.push('<div class="timeline-label">Sono</div>');
    days.forEach(function (date) {
      cells.push('<div class="timeline-cell lane2-sleep-cell" data-date="' + _esc(date) + '"></div>');
    });

    // ---- Row 2b: Lane 2 — Alimentação ---------------------------------------
    cells.push('<div class="timeline-label">Alimentação</div>');
    days.forEach(function (date) {
      cells.push('<div class="timeline-cell lane2-feeding-cell" data-date="' + _esc(date) + '"></div>');
    });

    // ---- Row 3: Lane 3 — Incidentes -----------------------------------------
    cells.push(
      '<div class="timeline-label">' +
        '<i class="bi bi-activity" aria-hidden="true"></i> Incidentes' +
      '</div>'
    );
    days.forEach(function (date) {
      cells.push('<div class="timeline-cell lane3-cell" data-date="' + _esc(date) + '"></div>');
    });

    return [
      styles,
      '<div class="card">',
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:var(--space-md)">',
          '<h2>Painel de Acompanhamento</h2>',
          '<button class="btn btn-ghost" id="export-dossier-btn">',
            '<i class="bi bi-file-earmark-pdf"></i> Exportar Dossier',
          '</button>',
        '</div>',
        '<div id="timeline-scroll" style="overflow-x:auto;padding-bottom:var(--space-sm)">',
          '<div id="timeline-grid" style="min-width:900px">',
            cells.join(''),
          '</div>',
        '</div>',
      '</div>'
    ].join('');
  }

  // ---------------------------------------------------------------------------
  // init() — populate cells + wire events
  // ---------------------------------------------------------------------------

  /**
   * Populate the rendered timeline from storage and wire interactions. Assumes
   * render()'s output is already mounted in #content. Safe to call once per
   * mount; re-mounting re-renders fresh cells, so no teardown is required.
   */
  function init() {
    var grid = document.getElementById('timeline-grid');
    if (!grid) return;

    // The set of dates currently visible — used to skip out-of-window data.
    var windowDates = {};
    _getLast14Days().forEach(function (d) { windowDates[d] = true; });

    _paintLane2(windowDates);
    _paintLane1(windowDates);
    _paintLane3(windowDates);

    _wireReportModal(grid);
    _wireExport();
  }

  // ---- Lane 2: sleep + feeding heatmap --------------------------------------

  /**
   * Color sleep + feeding cells from daily logs. Cells with no matching log are
   * left as the default surface background (no explicit "missing" gray paint is
   * needed since unmatched cells simply aren't touched); logs present but with
   * an unrecognized/empty value fall back to gray.
   * @param {Object<string,boolean>} windowDates
   */
  function _paintLane2(windowDates) {
    var logs = _safeCall(_storage(), 'getDailyLogs');
    if (!Array.isArray(logs)) return;

    logs.forEach(function (log) {
      if (!log || !log.date || !windowDates[log.date]) return;

      var sleepCell = document.querySelector(
        '.lane2-sleep-cell[data-date="' + log.date + '"]'
      );
      if (sleepCell) {
        sleepCell.style.backgroundColor = SLEEP_HEAT[log.sleepQuality] || HEAT.gray;
      }

      var feedingCell = document.querySelector(
        '.lane2-feeding-cell[data-date="' + log.date + '"]'
      );
      if (feedingCell) {
        feedingCell.style.backgroundColor = FOOD_HEAT[log.foodAcceptance] || HEAT.gray;
      }
    });
  }

  // ---- Lane 1: profile-change pin -------------------------------------------

  /**
   * Drop a pin in the Lane 1 cell for the day the profile was last updated,
   * when that day falls inside the 14-day window.
   * @param {Object<string,boolean>} windowDates
   */
  function _paintLane1(windowDates) {
    var profile = _safeCall(_storage(), 'getProfile');
    if (!profile || !profile.updatedAt) return;

    var date = String(profile.updatedAt).slice(0, 10);
    if (!windowDates[date]) return;

    var cell = document.querySelector('.lane1-cell[data-date="' + date + '"]');
    if (!cell) return;

    cell.innerHTML =
      '<i class="bi bi-pin-angle-fill" style="color:var(--color-primary);font-size:1.2rem" title="Perfil atualizado"></i>';
  }

  // ---- Lane 3: professional report icons ------------------------------------

  /**
   * Place one specialty icon per report into its day's Lane 3 cell. When a day
   * has more than MAX_INLINE_ICONS reports, collapse to a "+N" badge instead so
   * the cell stays legible; the badge still carries the count for context.
   * @param {Object<string,boolean>} windowDates
   */
  function _paintLane3(windowDates) {
    var reports = _safeCall(_storage(), 'getReports');
    if (!Array.isArray(reports)) return;

    // Group reports by their (createdAt-derived) date.
    var byDate = {};
    reports.forEach(function (r) {
      if (!r || !r.createdAt) return;
      var date = String(r.createdAt).slice(0, 10);
      if (!windowDates[date]) return;
      (byDate[date] || (byDate[date] = [])).push(r);
    });

    Object.keys(byDate).forEach(function (date) {
      var cell = document.querySelector('.lane3-cell[data-date="' + date + '"]');
      if (!cell) return;

      var group = byDate[date];

      if (group.length > MAX_INLINE_ICONS) {
        cell.innerHTML =
          '<span class="badge" title="' + _esc(group.length) + ' registros neste dia">+' +
            _esc(group.length) +
          '</span>';
        return;
      }

      cell.innerHTML = group.map(function (r) {
        var icon = LANE_ICONS[r.lane] || 'bi-clipboard-pulse';
        var label = LANE_LABELS[r.lane] || (r.lane || 'Registro');
        return (
          '<button class="lane-incident-icon btn btn-ghost" data-report-id="' +
            _esc(r.id) + '" title="' + _esc(label) + '">' +
            '<i class="bi ' + _esc(icon) + '"></i>' +
          '</button>'
        );
      }).join('');
    });
  }

  // ---- Lane 3: detail modal -------------------------------------------------

  /**
   * Delegate clicks on report icons to open a read-only detail modal. One
   * listener on the grid covers every icon (and any future re-paints).
   * @param {Element} grid
   */
  function _wireReportModal(grid) {
    grid.addEventListener('click', function (e) {
      var trigger = e.target.closest('.lane-incident-icon[data-report-id]');
      if (!trigger || !grid.contains(trigger)) return;

      var reports = _safeCall(_storage(), 'getReports');
      if (!Array.isArray(reports)) return;

      var id = trigger.getAttribute('data-report-id');
      var report = reports.find(function (r) { return r && r.id === id; });
      if (report) _openReportModal(report);
    });
  }

  /** Build + mount the report detail modal, with close-on-overlay/button. */
  function _openReportModal(report) {
    var date = report.createdAt ? String(report.createdAt).slice(0, 10) : '';
    var specialty = LANE_LABELS[report.lane] || (report.lane || 'Registro');
    var tags = Array.isArray(report.selectedTags) ? report.selectedTags : [];
    var tagsText = tags.length ? tags.map(_esc).join(', ') : '—';
    var notes = report.contextNotes ? _esc(report.contextNotes) : '—';
    var attachment =
      report.attachment && report.attachment.name ? _esc(report.attachment.name) : 'Nenhum';
    var registeredAt = report.createdAt
      ? new Date(report.createdAt).toLocaleString('pt-BR')
      : '—';

    var overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = [
      '<div class="modal">',
        '<div class="modal-header">',
          '<h3>' + _esc(specialty) + ' — ' + _esc(_formatDateLong(date)) + '</h3>',
          '<button class="btn btn-ghost modal-close" aria-label="Fechar">',
            '<i class="bi bi-x-lg"></i>',
          '</button>',
        '</div>',
        '<div class="modal-body">',
          '<p><strong>Tags:</strong> ' + tagsText + '</p>',
          '<p><strong>Notas:</strong> ' + notes + '</p>',
          '<p><strong>Anexo:</strong> ' + attachment + '</p>',
          '<p style="color:var(--color-text-muted);font-size:var(--text-sm)">Registrado em: ' +
            _esc(registeredAt) +
          '</p>',
        '</div>',
      '</div>'
    ].join('');

    document.body.appendChild(overlay);

    function close() {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
    }
    function onKey(ev) {
      if (ev.key === 'Escape') close();
    }

    var closeBtn = overlay.querySelector('.modal-close');
    if (closeBtn) closeBtn.addEventListener('click', close);
    // Click on the backdrop (but not inside the modal box) dismisses.
    overlay.addEventListener('click', function (ev) {
      if (ev.target === overlay) close();
    });
    document.addEventListener('keydown', onKey);
  }

  // ---- Export Dossier -------------------------------------------------------

  /**
   * Wire the export button to DossierGenerator when present (loaded by T16),
   * otherwise inform the user it's coming soon.
   */
  function _wireExport() {
    var btn = document.getElementById('export-dossier-btn');
    if (!btn) return;

    btn.addEventListener('click', function () {
      var gen = window.DossierGenerator;
      if (gen && typeof gen.generate === 'function') {
        gen.generate();
      } else {
        window.alert('Função de exportação será disponibilizada em breve.');
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Public singleton
  // ---------------------------------------------------------------------------

  window.TimelineView = {
    render: render,
    init: init
  };
})(window);
