/**
 * dossier.js — Transition Dossier PDF Generator
 *
 * Builds a print-friendly "Dossier de Transição Escolar" from the locally
 * stored profile, daily logs and incident reports, then renders it to a PDF
 * via html2pdf (falling back to window.print() when html2pdf is unavailable).
 *
 * Exposes a single global: window.DossierGenerator with a generate() method,
 * invoked by #export-dossier-btn in the timeline view.
 *
 * Globals consumed:
 *   - window.CDNStorage : getProfile(), getDailyLogs(), getReports()
 *   - window.html2pdf   : optional, loaded from CDN
 */
(function (window, document) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------------------

  var PRINT_AREA_ID = 'dossier-print-area';
  var TIMELINE_DAYS = 14;

  var SLEEP_LABELS = { excellent: 'Excelente', good: 'Bom', regular: 'Regular', poor: 'Ruim' };
  var FEEDING_LABELS = { total: 'Total', partial: 'Parcial', refusal: 'Recusa' };

  // ---------------------------------------------------------------------------
  // Pure helpers
  // ---------------------------------------------------------------------------

  /** Escape text destined for an HTML text/attribute context. */
  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Zero-pad a number to two digits. */
  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  /** Child initials from a name: first letter of each word, max 3, uppercase. */
  function getInitials(name) {
    if (!name || typeof name !== 'string') return 'CDN';
    var words = name.trim().split(/\s+/).filter(Boolean);
    if (!words.length) return 'CDN';
    var letters = words
      .slice(0, 3)
      .map(function (w) { return w.charAt(0).toUpperCase(); })
      .join('');
    return letters || 'CDN';
  }

  /** Top 3 most frequent report tags, sorted by count (desc). */
  function getTopTriggers(reports) {
    var counts = {};
    (reports || []).forEach(function (r) {
      ((r && r.selectedTags) || []).forEach(function (tag) {
        counts[tag] = (counts[tag] || 0) + 1;
      });
    });
    var sorted = Object.keys(counts)
      .sort(function (a, b) { return counts[b] - counts[a]; })
      .slice(0, 3);
    return sorted.map(function (tag) {
      return { tag: tag, count: counts[tag] };
    });
  }

  /** Format a YYYY-MM-DD string as DD/MM/YYYY, or '—' when unparseable. */
  function formatDateKey(key) {
    if (!key) return '—';
    var parts = String(key).split('-');
    if (parts.length !== 3) return '—';
    return parts[2] + '/' + parts[1] + '/' + parts[0];
  }

  /** A Date as DD/MM/YYYY HH:MM. */
  function formatTimestamp(d) {
    return (
      pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + '/' + d.getFullYear() +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
    );
  }

  /** A Date as YYYYMMDD (used in the filename). */
  function compactDate(d) {
    return String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate());
  }

  /** YYYY-MM-DD key for a Date in local time. */
  function dateKey(d) {
    return String(d.getFullYear()) + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  /** Join an array into a comma list, or '—' when empty/missing. */
  function joinOrDash(value) {
    if (!Array.isArray(value)) return '—';
    var cleaned = value
      .map(function (v) { return v == null ? '' : String(v).trim(); })
      .filter(Boolean);
    return cleaned.length ? cleaned.join(', ') : '—';
  }

  /**
   * Build the last-N-days summary rows. For each day (today going back),
   * report sleep quality, feeding acceptance and the count of reports.
   * Newest day first.
   */
  function buildTimelineRows(logs, reports, days) {
    // Index logs by date for O(1) lookup.
    var logsByDate = {};
    (logs || []).forEach(function (log) {
      if (log && log.date) logsByDate[log.date] = log;
    });

    // Count reports per day. Reports may carry a `date` (YYYY-MM-DD) or fall
    // back to the date portion of their createdAt timestamp.
    var reportsByDate = {};
    (reports || []).forEach(function (r) {
      if (!r) return;
      var key = r.date || (r.createdAt ? String(r.createdAt).slice(0, 10) : null);
      if (!key) return;
      reportsByDate[key] = (reportsByDate[key] || 0) + 1;
    });

    var rows = [];
    var today = new Date();
    for (var i = 0; i < days; i++) {
      var d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      var key = dateKey(d);
      var log = logsByDate[key];
      // Real daily logs store feeding under `foodAcceptance`; accept `feeding`
      // as a fallback for forward-compat.
      var feedingValue = log ? (log.foodAcceptance != null ? log.foodAcceptance : log.feeding) : null;
      rows.push({
        date: formatDateKey(key),
        sleep: log && log.sleepQuality ? (SLEEP_LABELS[log.sleepQuality] || log.sleepQuality) : '—',
        feeding: feedingValue ? (FEEDING_LABELS[feedingValue] || feedingValue) : '—',
        reports: reportsByDate[key] || 0
      });
    }
    return rows;
  }

  // ---------------------------------------------------------------------------
  // Markup
  // ---------------------------------------------------------------------------

  function buildTriggersMarkup(triggers) {
    if (!triggers.length) {
      return '<p style="color:#888">Nenhum registro de incidente disponível.</p>';
    }
    var items = triggers
      .map(function (t) {
        return (
          '<li style="padding:4px 0">' +
          esc(t.tag) + ' — ' + t.count + ' ocorrência(s)' +
          '</li>'
        );
      })
      .join('');
    return '<ol style="padding-left:24px">' + items + '</ol>';
  }

  function buildTimelineMarkup(rows) {
    var body = rows
      .map(function (row) {
        return (
          '<tr>' +
          '<td style="padding:8px;border:1px solid #ddd">' + esc(row.date) + '</td>' +
          '<td style="padding:8px;border:1px solid #ddd">' + esc(row.sleep) + '</td>' +
          '<td style="padding:8px;border:1px solid #ddd">' + esc(row.feeding) + '</td>' +
          '<td style="padding:8px;border:1px solid #ddd">' + esc(row.reports) + '</td>' +
          '</tr>'
        );
      })
      .join('');

    return (
      '<table style="width:100%;border-collapse:collapse;font-size:13px">' +
      '<thead>' +
      '<tr style="background:#f0f4ff">' +
      '<th style="padding:8px;text-align:left;border:1px solid #ddd">Data</th>' +
      '<th style="padding:8px;text-align:left;border:1px solid #ddd">Sono</th>' +
      '<th style="padding:8px;text-align:left;border:1px solid #ddd">Alimentação</th>' +
      '<th style="padding:8px;text-align:left;border:1px solid #ddd">Registros</th>' +
      '</tr>' +
      '</thead>' +
      '<tbody>' + body + '</tbody>' +
      '</table>'
    );
  }

  function buildDossierMarkup(data) {
    return (
      '<div style="font-family:Arial,sans-serif;max-width:800px;margin:0 auto;padding:40px;color:#111;background:#fff">' +

      '<div style="border-bottom:3px solid #0066cc;padding-bottom:16px;margin-bottom:24px">' +
      '<h1 style="margin:0;font-size:24px;color:#0066cc">CDN — Caderneta Digital de Neurodesenvolvimento</h1>' +
      '<p style="margin:4px 0;color:#555">Dossier de Transição Escolar</p>' +
      '<p style="margin:4px 0;color:#555">Gerado em: ' + esc(data.generatedAt) + '</p>' +
      '</div>' +

      '<section style="margin-bottom:24px">' +
      '<h2 style="color:#0066cc;border-bottom:1px solid #ddd;padding-bottom:8px">Dados do Beneficiário</h2>' +
      '<table style="width:100%;border-collapse:collapse">' +
      '<tr><td style="padding:6px;width:40%;color:#555">Iniciais:</td><td style="padding:6px">' + esc(data.initials) + '</td></tr>' +
      '<tr><td style="padding:6px;color:#555">Data de Nascimento:</td><td style="padding:6px">' + esc(data.birthDate) + '</td></tr>' +
      '<tr><td style="padding:6px;color:#555">Diagnósticos:</td><td style="padding:6px">' + esc(data.diagnoses) + '</td></tr>' +
      '<tr><td style="padding:6px;color:#555">Alergias:</td><td style="padding:6px">' + esc(data.allergies) + '</td></tr>' +
      '<tr><td style="padding:6px;color:#555">Medicamentos:</td><td style="padding:6px">' + esc(data.medications) + '</td></tr>' +
      '</table>' +
      '</section>' +

      '<section style="margin-bottom:24px">' +
      '<h2 style="color:#0066cc;border-bottom:1px solid #ddd;padding-bottom:8px">Principais Gatilhos de Crise</h2>' +
      data.triggersMarkup +
      '</section>' +

      '<section style="margin-bottom:24px">' +
      '<h2 style="color:#0066cc;border-bottom:1px solid #ddd;padding-bottom:8px">Resumo dos Últimos 14 Dias</h2>' +
      data.timelineMarkup +
      '</section>' +

      '<footer style="margin-top:40px;padding-top:16px;border-top:1px solid #ddd;color:#888;font-size:11px">' +
      '<p>Documento gerado pelo sistema CDN — Caderneta Digital de Neurodesenvolvimento</p>' +
      '<p>Este documento é confidencial e destina-se exclusivamente à transferência de informações educacionais e terapêuticas.</p>' +
      '</footer>' +

      '</div>'
    );
  }

  // ---------------------------------------------------------------------------
  // PDF rendering
  // ---------------------------------------------------------------------------

  function _generatePdf(element, filename) {
    if (window.html2pdf) {
      var opt = {
        margin: [10, 10],
        filename: filename,
        image: { type: 'jpeg', quality: 0.95 },
        html2canvas: { scale: 2, useCORS: true },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
      };
      window.html2pdf().set(opt).from(element).save()
        .then(function () { element.remove(); })
        .catch(function () { element.remove(); });
    } else {
      // Fallback: native print dialog (the print area is the only visible
      // off-screen markup; browsers will still include it in the print).
      window.print();
      element.remove();
    }
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Gather local data, build a print-friendly DOM tree and export it as PDF.
   * Safe to call when CDNStorage or html2pdf are missing.
   */
  function generate() {
    var storage = window.CDNStorage;
    if (!storage) return;

    var profile = (storage.getProfile && storage.getProfile()) || {};
    var logs = (storage.getDailyLogs && storage.getDailyLogs()) || [];
    var reports = (storage.getReports && storage.getReports()) || [];

    var now = new Date();
    var initials = getInitials(profile.name);
    var triggers = getTopTriggers(reports);
    var rows = buildTimelineRows(logs, reports, TIMELINE_DAYS);

    var markup = buildDossierMarkup({
      generatedAt: formatTimestamp(now),
      initials: initials,
      birthDate: formatDateKey(profile.birthDate),
      diagnoses: joinOrDash(profile.diagnoses),
      allergies: joinOrDash(profile.allergies),
      medications: joinOrDash(profile.medications),
      triggersMarkup: buildTriggersMarkup(triggers),
      timelineMarkup: buildTimelineMarkup(rows)
    });

    // Remove any stale print area from an interrupted previous run.
    var stale = document.getElementById(PRINT_AREA_ID);
    if (stale && stale.parentNode) stale.parentNode.removeChild(stale);

    var printArea = document.createElement('div');
    printArea.id = PRINT_AREA_ID;
    printArea.style.position = 'absolute';
    printArea.style.left = '-9999px';
    printArea.style.top = '0';
    printArea.innerHTML = markup;
    document.body.appendChild(printArea);

    var filename = 'CDN_Dossier_' + initials + '_' + compactDate(now) + '.pdf';
    _generatePdf(printArea, filename);
  }

  window.DossierGenerator = { generate: generate };
})(window, document);
