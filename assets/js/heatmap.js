/**
 * heatmap.js — CDN Weekly Stability Heatmap
 *
 * Renders a "Mapa de Estabilidade" for the current ISO week (Monday → Sunday),
 * with two lanes: Sono (sleep) and Alimentação (feeding). Each cell is colored
 * from the daily logs persisted in window.CDNStorage.
 *
 * Architecture:
 *   - Render/coloring are separated: render() returns a static HTML string
 *     (no data lookups, deterministic per call date); init() performs the
 *     side-effecting color pass over the DOM and wires the refresh listener.
 *   - This split lets the dashboard inject markup once and re-color cheaply
 *     when a diary entry is saved (window event 'cdn:diary-saved'), without
 *     rebuilding the grid HTML.
 *
 * Exposed as: window.HeatmapView
 */
(function (window) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------------------

  const CONTAINER_ID = 'heatmap-container';
  const CELL_SELECTOR = '.heatmap-cell';
  const REFRESH_EVENT = 'cdn:diary-saved';

  // Heatmap palette tokens (resolved against variables.css).
  const COLOR_GREEN = 'var(--color-heatmap-green)';
  const COLOR_YELLOW = 'var(--color-heatmap-yellow)';
  const COLOR_RED = 'var(--color-heatmap-red)';
  const COLOR_GRAY = 'var(--color-heatmap-gray)';

  // ISO weekday labels, Monday-first (index 0 = Monday).
  const DAY_LABELS = Object.freeze(['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']);

  // Day rows: storage field + display label, in render order.
  const FIELD_ROWS = Object.freeze([
    Object.freeze({ field: 'sleep', label: 'Sono' }),
    Object.freeze({ field: 'feeding', label: 'Alimentação' })
  ]);

  // Value → color maps per field. Anything not listed (incl. missing) → gray.
  const COLOR_MAPS = Object.freeze({
    sleep: Object.freeze({
      excellent: COLOR_GREEN,
      good: COLOR_YELLOW,
      regular: COLOR_YELLOW,
      poor: COLOR_RED
    }),
    feeding: Object.freeze({
      total: COLOR_GREEN,
      partial: COLOR_YELLOW,
      refusal: COLOR_RED
    })
  });

  // Legend rows (swatch color + caption).
  const LEGEND_ITEMS = Object.freeze([
    Object.freeze({ color: COLOR_GREEN, label: 'Ótimo/Total' }),
    Object.freeze({ color: COLOR_YELLOW, label: 'Bom/Parcial' }),
    Object.freeze({ color: COLOR_RED, label: 'Ruim/Recusa' }),
    Object.freeze({ color: COLOR_GRAY, label: 'Sem dados' })
  ]);

  const GRID_STYLES = `
    <style>
      #${CONTAINER_ID} .heatmap-grid {
        display: grid;
        grid-template-columns: 80px repeat(7, 1fr);
        gap: 4px;
      }
      #${CONTAINER_ID} .heatmap-cell {
        height: 40px;
        border-radius: var(--radius-sm);
        background-color: var(--color-heatmap-gray);
        transition: var(--transition-fast);
      }
      #${CONTAINER_ID} .heatmap-day-header {
        text-align: center;
        font-size: var(--text-sm);
      }
      #${CONTAINER_ID} .heatmap-row-label {
        display: flex;
        align-items: center;
        font-size: var(--text-sm);
      }
      #${CONTAINER_ID} .heatmap-legend {
        display: flex;
        gap: var(--space-md);
        margin-top: var(--space-sm);
        flex-wrap: wrap;
      }
      #${CONTAINER_ID} .heatmap-legend-item {
        display: flex;
        align-items: center;
        gap: var(--space-xs);
        font-size: var(--text-sm);
      }
      #${CONTAINER_ID} .heatmap-legend-swatch {
        width: 16px;
        height: 16px;
        border-radius: var(--radius-sm);
      }
    </style>`;

  // ---------------------------------------------------------------------------
  // Date helpers (pure)
  // ---------------------------------------------------------------------------

  /**
   * Return the 7 dates of the current ISO week (Monday → Sunday) as local Date
   * objects, anchored to today. ISO weeks treat Monday as the first day.
   * @returns {Date[]} length 7, index 0 = Monday.
   */
  function _currentWeekDates() {
    const today = new Date();
    // getDay(): Sun=0..Sat=6. Convert to Monday-first offset (Mon=0..Sun=6).
    const mondayOffset = (today.getDay() + 6) % 7;

    const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    monday.setDate(monday.getDate() - mondayOffset);

    const dates = [];
    for (let i = 0; i < 7; i += 1) {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate());
      d.setDate(d.getDate() + i);
      dates.push(d);
    }
    return dates;
  }

  /**
   * Format a Date as a local YYYY-MM-DD string (no UTC shift), matching the
   * `date` key used by CDNStorage daily logs.
   * @param {Date} date
   * @returns {string}
   */
  function _toISODate(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // ---------------------------------------------------------------------------
  // Rendering (pure string building)
  // ---------------------------------------------------------------------------

  function _renderHeaderRow(weekDates) {
    let cells = '<div class="heatmap-day-header"></div>';
    for (let i = 0; i < 7; i += 1) {
      const dayNumber = weekDates[i].getDate();
      cells +=
        '<div class="heatmap-day-header">' +
        `<div class="heatmap-day-name">${DAY_LABELS[i]}</div>` +
        `<div class="heatmap-day-number">${dayNumber}</div>` +
        '</div>';
    }
    return cells;
  }

  function _renderFieldRow(row, isoDates) {
    let cells = `<div class="heatmap-row-label">${row.label}</div>`;
    for (let i = 0; i < 7; i += 1) {
      cells +=
        '<div class="heatmap-cell" ' +
        `data-date="${isoDates[i]}" data-field="${row.field}"></div>`;
    }
    return cells;
  }

  function _renderLegend() {
    const items = LEGEND_ITEMS.map(
      (item) =>
        '<div class="heatmap-legend-item">' +
        `<span class="heatmap-legend-swatch" style="background-color: ${item.color};"></span>` +
        `<span>${item.label}</span>` +
        '</div>'
    ).join('');
    return `<div class="heatmap-legend">${items}</div>`;
  }

  /**
   * Build the static heatmap markup for the current week.
   * Pure with respect to stored data: cells start gray and are colored by init().
   * @returns {string} HTML string for a `.card` block.
   */
  function render() {
    const weekDates = _currentWeekDates();
    const isoDates = weekDates.map(_toISODate);

    const headerRow = _renderHeaderRow(weekDates);
    const fieldRows = FIELD_ROWS.map((row) => _renderFieldRow(row, isoDates)).join('');

    return (
      `<div id="${CONTAINER_ID}" class="card">` +
      GRID_STYLES +
      '<h3 class="heatmap-title">Mapa de Estabilidade — Semana Atual</h3>' +
      '<div class="heatmap-grid">' +
      headerRow +
      fieldRows +
      '</div>' +
      _renderLegend() +
      '</div>'
    );
  }

  // ---------------------------------------------------------------------------
  // Coloring (side-effecting DOM pass)
  // ---------------------------------------------------------------------------

  /**
   * Index daily logs by their `date` key for O(1) lookup during coloring.
   * @returns {Object<string, Object>}
   */
  function _indexLogsByDate(logs) {
    const byDate = {};
    if (!Array.isArray(logs)) return byDate;
    for (const log of logs) {
      if (log && typeof log.date === 'string') {
        byDate[log.date] = log;
      }
    }
    return byDate;
  }

  /**
   * Resolve the color token for a given field value, defaulting to gray.
   */
  function _colorFor(field, value) {
    const map = COLOR_MAPS[field];
    if (!map) return COLOR_GRAY;
    return map[value] || COLOR_GRAY;
  }

  /**
   * Color every heatmap cell from the current daily logs. Idempotent — safe to
   * call repeatedly (e.g. on each diary save). Reads cells from the document so
   * it works regardless of where render()'s markup was injected.
   */
  function init() {
    const storage = window.CDNStorage;
    const logs =
      storage && typeof storage.getDailyLogs === 'function' ? storage.getDailyLogs() : [];
    const byDate = _indexLogsByDate(logs);

    const cells = document.querySelectorAll(CELL_SELECTOR);
    cells.forEach((cell) => {
      const date = cell.getAttribute('data-date');
      const field = cell.getAttribute('data-field');
      const log = date ? byDate[date] : null;
      const value = log ? log[field] : undefined;
      cell.style.backgroundColor = _colorFor(field, value);
    });

    _bindRefreshListener();
  }

  // ---------------------------------------------------------------------------
  // Refresh wiring
  // ---------------------------------------------------------------------------

  // Guard so repeated init() calls don't stack duplicate listeners.
  let _refreshBound = false;

  function _onDiarySaved() {
    init();
  }

  function _bindRefreshListener() {
    if (_refreshBound) return;
    window.addEventListener(REFRESH_EVENT, _onDiarySaved);
    _refreshBound = true;
  }

  // ---------------------------------------------------------------------------
  // Public singleton
  // ---------------------------------------------------------------------------

  window.HeatmapView = Object.freeze({
    render,
    init
  });
})(window);
