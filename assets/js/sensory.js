/**
 * sensory.js — CDN Sensory (SPQ) & Socioemotional (ToM) mapping views
 *
 * Two self-contained view modules driven by the dashboard:
 *   SensoryView.render() -> HTML string for the SPQ sensory map
 *   SensoryView.init()   -> wires events, computes & persists the result
 *
 *   TomView.render()     -> HTML string for the Theory of Mind task
 *   TomView.init()       -> wires events, computes & persists the result
 *
 * Both lean on the shared window.ScoringEngine for scoring/persistence:
 *   - ScoringEngine.scoreSpq(responses)  -> { modalities, summary }
 *   - ScoringEngine.scoreToM(responses)  -> { score, level, recommendations, justification }
 *   - ScoringEngine.saveEvaluation(type, childId, evaluatorName, responses, result)
 *
 * Exposed as: window.SensoryView, window.TomView
 */
(function (window, document) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Shared helpers
  // ---------------------------------------------------------------------------

  /** Escape text destined for HTML text/attribute contexts. */
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Map a level/category string to a badge modifier class. */
  function badgeClassForSpq(level) {
    if (level === 'Hipersensibilidade') return 'badge-danger';
    if (level === 'Hipossensibilidade') return 'badge-warning';
    if (level === 'Típico') return 'badge-success';
    // Combined (Hiper e Hipossensibilidade) or anything unexpected -> danger.
    return 'badge-danger';
  }

  /** Map a ToM level to a badge modifier class. */
  function badgeClassForTom(level) {
    if (level === 'Avançado') return 'badge-success';
    if (level === 'Emergente') return 'badge-warning';
    return 'badge-danger'; // Inicial / fallback
  }

  /** Render a <ul> of recommendation strings (returns '' if empty). */
  function renderRecommendationList(recommendations) {
    const items = Array.isArray(recommendations) ? recommendations : [];
    if (items.length === 0) return '';
    const lis = items.map((rec) => '<li>' + escapeHtml(rec) + '</li>').join('');
    return '<ul class="recommendation-list">' + lis + '</ul>';
  }

  /** Resolve the scoring engine or throw a localized error. */
  function getEngine() {
    const engine = window.ScoringEngine;
    if (!engine || typeof engine !== 'object') {
      throw new Error('ScoringEngine indisponível: não foi possível calcular o resultado.');
    }
    return engine;
  }

  const CHILD_ID = 'child-1';

  // ===========================================================================
  // SensoryView — SPQ sensory mapping
  // ===========================================================================

  // Fixed, deterministic modality order. `key` matches the scoring engine's
  // response keys; `name` is the Portuguese display label.
  const SPQ_MODALITIES = Object.freeze([
    Object.freeze({ key: 'auditory', name: 'Auditivo' }),
    Object.freeze({ key: 'tactile', name: 'Tátil' }),
    Object.freeze({ key: 'vestibular', name: 'Vestibular' }),
    Object.freeze({ key: 'visual', name: 'Visual' }),
    Object.freeze({ key: 'gustatory', name: 'Gustativo' }),
  ]);

  const SPQ_RATING_MIN = 0;
  const SPQ_RATING_MAX = 4;

  /** Render the 0..4 rating buttons for one scale (hyper or hypo). */
  function renderSpqRatingButtons() {
    let html = '';
    for (let v = SPQ_RATING_MIN; v <= SPQ_RATING_MAX; v += 1) {
      html +=
        '<button type="button" class="btn btn-ghost spq-rating-btn" data-value="' +
        v +
        '">' +
        v +
        '</button>';
    }
    return html;
  }

  /** Render one modality block (hyper + hypo scale rows). */
  function renderSpqModality(modality) {
    return (
      '<div class="spq-modality" data-modality="' +
      escapeHtml(modality.key) +
      '">' +
      '<h4>' +
      escapeHtml(modality.name) +
      '</h4>' +
      '<div class="spq-scale-row">' +
      '<label>Hipersensibilidade (0–4):</label>' +
      '<div class="spq-rating" data-type="hyper">' +
      renderSpqRatingButtons() +
      '</div>' +
      '</div>' +
      '<div class="spq-scale-row">' +
      '<label>Hipossensibilidade (0–4):</label>' +
      '<div class="spq-rating" data-type="hypo">' +
      renderSpqRatingButtons() +
      '</div>' +
      '</div>' +
      '</div>'
    );
  }

  function renderSensory() {
    const modalities = SPQ_MODALITIES.map(renderSpqModality).join('');

    return (
      '<div class="card">' +
      '<h3>Mapeamento Sensorial — SPQ</h3>' +
      modalities +
      '<div class="form-group">' +
      '<label class="form-label" for="spq-evaluator">Avaliador</label>' +
      '<input id="spq-evaluator" class="form-input" type="text" ' +
      'placeholder="Nome do avaliador (opcional)">' +
      '</div>' +
      '<button type="button" id="spq-submit" class="btn btn-primary">Calcular Resultado</button>' +
      '<div id="spq-result" style="display:none"></div>' +
      '</div>'
    );
  }

  /** Activate the clicked rating button, deactivate its siblings in the row. */
  function activateRatingButton(ratingRow, button) {
    const buttons = ratingRow.querySelectorAll('.spq-rating-btn');
    for (const btn of buttons) {
      btn.classList.toggle('active', btn === button);
    }
  }

  /**
   * Read the currently selected value for one scale row (hyper/hypo).
   * Unrated rows default to 0.
   */
  function readScaleValue(modalityEl, type) {
    const row = modalityEl.querySelector('.spq-rating[data-type="' + type + '"]');
    if (!row) return 0;
    const active = row.querySelector('.spq-rating-btn.active');
    if (!active) return 0;
    const value = Number(active.getAttribute('data-value'));
    return Number.isFinite(value) ? value : 0;
  }

  /** Build the SPQ responses object from the current DOM state. */
  function collectSpqResponses(rootEl) {
    const responses = {};
    for (const { key } of SPQ_MODALITIES) {
      const modalityEl = rootEl.querySelector('.spq-modality[data-modality="' + key + '"]');
      responses[key] = {
        hyper: modalityEl ? readScaleValue(modalityEl, 'hyper') : 0,
        hypo: modalityEl ? readScaleValue(modalityEl, 'hypo') : 0,
      };
    }
    return responses;
  }

  /** Build the result panel HTML for an SPQ score result. */
  function renderSpqResult(result) {
    const modalities = Array.isArray(result.modalities) ? result.modalities : [];

    const rows = modalities
      .map((modality) => {
        const badgeClass = badgeClassForSpq(modality.level);
        return (
          '<div class="spq-result-modality">' +
          '<h4>' +
          escapeHtml(modality.name) +
          ' <span class="badge ' +
          badgeClass +
          '">' +
          escapeHtml(modality.level) +
          '</span></h4>' +
          renderRecommendationList(modality.recommendations) +
          '</div>'
        );
      })
      .join('');

    return (
      '<h4>Resultado do Mapeamento Sensorial</h4>' +
      rows +
      '<p class="spq-summary">' +
      escapeHtml(result.summary) +
      '</p>' +
      '<button type="button" id="spq-reset" class="btn btn-ghost">Refazer</button>'
    );
  }

  /** Clear every rating selection in the SPQ form. */
  function resetSpqRatings(rootEl) {
    const buttons = rootEl.querySelectorAll('.spq-rating-btn.active');
    for (const btn of buttons) {
      btn.classList.remove('active');
    }
    const evaluator = rootEl.querySelector('#spq-evaluator');
    if (evaluator) evaluator.value = '';
    const resultPanel = rootEl.querySelector('#spq-result');
    if (resultPanel) {
      resultPanel.style.display = 'none';
      resultPanel.innerHTML = '';
    }
  }

  function handleSpqSubmit(rootEl) {
    const engine = getEngine();

    const responses = collectSpqResponses(rootEl);
    const result = engine.scoreSpq(responses);

    const evaluatorEl = rootEl.querySelector('#spq-evaluator');
    const evaluatorName = evaluatorEl ? evaluatorEl.value.trim() : '';

    if (typeof engine.saveEvaluation === 'function') {
      engine.saveEvaluation('spq', CHILD_ID, evaluatorName, responses, result);
    }

    const resultPanel = rootEl.querySelector('#spq-result');
    if (resultPanel) {
      resultPanel.innerHTML = renderSpqResult(result);
      resultPanel.style.display = 'block';
    }
  }

  function initSensory() {
    const rootEl = document;

    // Delegated clicks: rating selection, submit, reset.
    rootEl.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const ratingBtn = target.closest('.spq-rating-btn');
      if (ratingBtn) {
        const ratingRow = ratingBtn.closest('.spq-rating[data-type]');
        if (ratingRow) activateRatingButton(ratingRow, ratingBtn);
        return;
      }

      if (target.closest('#spq-submit')) {
        handleSpqSubmit(document);
        return;
      }

      if (target.closest('#spq-reset')) {
        resetSpqRatings(document);
      }
    });
  }

  const SensoryView = Object.freeze({
    render: renderSensory,
    init: initSensory,
  });

  // ===========================================================================
  // TomView — Theory of Mind mapping
  // ===========================================================================

  const TOM_STORIES = Object.freeze([
    Object.freeze({
      key: 'story1',
      title: 'História 1 — Crença Falsa Simples',
      text:
        'Ana esconde o brinquedo favorito no armário antes de sair brincar. ' +
        'Quando ela voltar, onde ela vai procurar o brinquedo?',
      options: Object.freeze([
        Object.freeze({ value: 'correct', label: 'No armário' }),
        Object.freeze({ value: 'partial', label: 'Em outro lugar' }),
        Object.freeze({ value: 'incorrect', label: 'Não sabe' }),
      ]),
    }),
    Object.freeze({
      key: 'story2',
      title: 'História 2 — Perspectiva Emocional',
      text:
        'Pedro ganhou um presente embrulhado. Ele acha que é um carro, mas na ' +
        'verdade é um livro. Como Pedro vai se sentir quando abrir o presente?',
      options: Object.freeze([
        Object.freeze({ value: 'correct', label: 'Surpreso/diferente do esperado' }),
        Object.freeze({ value: 'partial', label: 'Feliz do mesmo jeito' }),
        Object.freeze({ value: 'incorrect', label: 'Não sabe dizer' }),
      ]),
    }),
    Object.freeze({
      key: 'story3',
      title: 'História 3 — Intenção Social',
      text:
        'Maria não gostou do presente que ganhou, mas disse "que lindo!" para ' +
        'não magoar a amiga. Por que Maria disse isso?',
      options: Object.freeze([
        Object.freeze({ value: 'correct', label: 'Para não magoar a amiga' }),
        Object.freeze({ value: 'partial', label: 'Porque gostou' }),
        Object.freeze({ value: 'incorrect', label: 'Não entendeu' }),
      ]),
    }),
  ]);

  const TOM_MAX_SCORE = 6;

  /** Render one story block with its three options. */
  function renderTomStory(story) {
    const options = story.options
      .map(
        (opt) =>
          '<button type="button" class="btn btn-ghost tom-option" data-value="' +
          escapeHtml(opt.value) +
          '">' +
          escapeHtml(opt.label) +
          '</button>'
      )
      .join('');

    return (
      '<div class="tom-story" data-story="' +
      escapeHtml(story.key) +
      '">' +
      '<h4>' +
      escapeHtml(story.title) +
      '</h4>' +
      '<p class="story-text">' +
      escapeHtml(story.text) +
      '</p>' +
      '<div class="tom-options">' +
      options +
      '</div>' +
      '</div>'
    );
  }

  function renderTom() {
    const stories = TOM_STORIES.map(renderTomStory).join('');

    return (
      '<div class="card">' +
      '<h3>Mapeamento Socioemocional — Teoria da Mente</h3>' +
      stories +
      '<div class="form-group">' +
      '<label class="form-label" for="tom-evaluator">Avaliador</label>' +
      '<input id="tom-evaluator" class="form-input" type="text" ' +
      'placeholder="Nome do avaliador (opcional)">' +
      '</div>' +
      '<button type="button" id="tom-submit" class="btn btn-primary">Ver Resultado</button>' +
      '<div id="tom-result" style="display:none"></div>' +
      '</div>'
    );
  }

  /** Activate the clicked option, deactivate siblings in the same story. */
  function activateTomOption(storyEl, button) {
    const options = storyEl.querySelectorAll('.tom-option');
    for (const opt of options) {
      opt.classList.toggle('active', opt === button);
    }
    // Clearing any prior validation highlight once the story is answered.
    storyEl.classList.remove('tom-unanswered');
  }

  /**
   * Collect answers for all stories. Returns { responses, unanswered }, where
   * `unanswered` is the list of story DOM elements with no selection.
   */
  function collectTomResponses(rootEl) {
    const responses = {};
    const unanswered = [];

    for (const { key } of TOM_STORIES) {
      const storyEl = rootEl.querySelector('.tom-story[data-story="' + key + '"]');
      if (!storyEl) {
        continue;
      }
      const active = storyEl.querySelector('.tom-option.active');
      if (active) {
        responses[key] = active.getAttribute('data-value');
      } else {
        unanswered.push(storyEl);
      }
    }

    return { responses, unanswered };
  }

  /** Build the result panel HTML for a ToM score result. */
  function renderTomResult(result) {
    const score = Number.isFinite(result.score) ? result.score : 0;
    const badgeClass = badgeClassForTom(result.level);

    return (
      '<h4>Resultado da Teoria da Mente</h4>' +
      '<p class="tom-score">' +
      score +
      ' / ' +
      TOM_MAX_SCORE +
      ' pontos ' +
      '<span class="badge ' +
      badgeClass +
      '">' +
      escapeHtml(result.level) +
      '</span></p>' +
      '<p class="tom-justification">' +
      escapeHtml(result.justification) +
      '</p>' +
      renderRecommendationList(result.recommendations) +
      '<button type="button" id="tom-reset" class="btn btn-ghost">Refazer</button>'
    );
  }

  /** Clear every selection and validation highlight in the ToM form. */
  function resetTom(rootEl) {
    const active = rootEl.querySelectorAll('.tom-option.active');
    for (const opt of active) {
      opt.classList.remove('active');
    }
    const flagged = rootEl.querySelectorAll('.tom-story.tom-unanswered');
    for (const story of flagged) {
      story.classList.remove('tom-unanswered');
    }
    const evaluator = rootEl.querySelector('#tom-evaluator');
    if (evaluator) evaluator.value = '';
    const resultPanel = rootEl.querySelector('#tom-result');
    if (resultPanel) {
      resultPanel.style.display = 'none';
      resultPanel.innerHTML = '';
    }
  }

  function handleTomSubmit(rootEl) {
    const engine = getEngine();

    const { responses, unanswered } = collectTomResponses(rootEl);

    // Validate: every story must be answered. Highlight any that are missing.
    if (unanswered.length > 0) {
      for (const storyEl of unanswered) {
        storyEl.classList.add('tom-unanswered');
      }
      return;
    }

    const result = engine.scoreToM(responses);

    const evaluatorEl = rootEl.querySelector('#tom-evaluator');
    const evaluatorName = evaluatorEl ? evaluatorEl.value.trim() : '';

    if (typeof engine.saveEvaluation === 'function') {
      engine.saveEvaluation('tom', CHILD_ID, evaluatorName, responses, result);
    }

    const resultPanel = rootEl.querySelector('#tom-result');
    if (resultPanel) {
      resultPanel.innerHTML = renderTomResult(result);
      resultPanel.style.display = 'block';
    }
  }

  function initTom() {
    document.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const option = target.closest('.tom-option');
      if (option) {
        const storyEl = option.closest('.tom-story[data-story]');
        if (storyEl) activateTomOption(storyEl, option);
        return;
      }

      if (target.closest('#tom-submit')) {
        handleTomSubmit(document);
        return;
      }

      if (target.closest('#tom-reset')) {
        resetTom(document);
      }
    });
  }

  const TomView = Object.freeze({
    render: renderTom,
    init: initTom,
  });

  // ---------------------------------------------------------------------------
  // Exports
  // ---------------------------------------------------------------------------

  window.SensoryView = SensoryView;
  window.TomView = TomView;
})(window, document);
