/**
 * screening.js — CDN Pedagogical Screening (M-CHAT)
 *
 * Multi-step wizard that walks an evaluator through the 20 M-CHAT items one
 * question at a time, then scores and persists the result.
 *
 * Lifecycle (driven by the dashboard):
 *   ScreeningView.render() -> HTML string injected into #content
 *   ScreeningView.init()   -> wires events, initializes wizard state
 *
 * Scoring contract (window.ScoringEngine.scoreMchat):
 *   responses is { q1..q20: boolean } where `true` means the item is
 *   AT-RISK (failed). The UI collects Sim/Não answers; _toResponses() maps
 *   them to that boolean shape, respecting the reversed items where "Sim"
 *   (not "Não") signals risk.
 *
 * Exposed as: window.ScreeningView
 */
(function (window, document) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------------------

  const TOTAL_QUESTIONS = 20;
  const CHILD_ID = 'child-1';
  const EVALUATION_TYPE = 'm-chat';

  const ANSWER_YES = 'sim';
  const ANSWER_NO = 'nao';

  const RISK_HIGH = 'Alto';
  const RISK_MEDIUM = 'Médio';

  /**
   * Reversed items: for these, "Sim" marks AT-RISK (true) and "Não" is typical.
   * For every other item it is the opposite: "Não" marks AT-RISK.
   * Kept as a Set for O(1) membership checks.
   */
  const REVERSED_ITEMS = Object.freeze(
    new Set(['q1', 'q2', 'q5', 'q9', 'q11', 'q12'])
  );

  /** The 20 M-CHAT questions, in display order. id -> text. */
  const QUESTIONS = Object.freeze([
    { id: 'q1', text: 'O seu filho gosta de ser balançado ou de brincar no colo de alguém?' },
    { id: 'q2', text: 'O seu filho demonstra interesse por outras crianças?' },
    { id: 'q3', text: 'O seu filho gosta de escalar objetos, como móveis, brinquedos, escadas?' },
    { id: 'q4', text: 'O seu filho gosta de esconder-se e ser procurado?' },
    { id: 'q5', text: 'O seu filho já brincou de "faz de conta", como falar ao telefone ou cuidar de bonecas?' },
    { id: 'q6', text: 'O seu filho já usou o dedo indicador para apontar e pedir algo que queria?' },
    { id: 'q7', text: 'O seu filho já usou o dedo indicador para mostrar algo interessante?' },
    { id: 'q8', text: 'O seu filho consegue brincar corretamente com brinquedos pequenos, sem os levar à boca ou jogá-los?' },
    { id: 'q9', text: 'O seu filho já trouxe objetos para você para mostrar algo?' },
    { id: 'q10', text: 'O seu filho olha nos olhos por mais de um ou dois segundos?' },
    { id: 'q11', text: 'O seu filho parece ser muito sensível a ruídos?' },
    { id: 'q12', text: 'O seu filho sorri quando vê você ou quando você sorri para ele?' },
    { id: 'q13', text: 'O seu filho imita você? (por exemplo, se você faz uma careta, ele faz também?)' },
    { id: 'q14', text: 'O seu filho responde quando você chama o nome dele?' },
    { id: 'q15', text: 'Se você apontar para um brinquedo do outro lado do quarto, o seu filho olha para ele?' },
    { id: 'q16', text: 'O seu filho já caminha?' },
    { id: 'q17', text: 'O seu filho olha para coisas que você está olhando?' },
    { id: 'q18', text: 'O seu filho faz movimentos incomuns com os dedos perto do rosto?' },
    { id: 'q19', text: 'O seu filho tenta atrair a sua atenção para suas próprias atividades?' },
    { id: 'q20', text: 'Você já se perguntou se o seu filho é surdo?' },
  ]);

  // ---------------------------------------------------------------------------
  // Pure helpers
  // ---------------------------------------------------------------------------

  /** Escape text destined for HTML attribute/text contexts. */
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Map a single Sim/Não answer to the at-risk boolean expected by scoreMchat.
   * - Reversed item: "Sim" -> at-risk (true), "Não" -> typical (false)
   * - Normal item:   "Não" -> at-risk (true), "Sim" -> typical (false)
   */
  function answerToRisk(id, answer) {
    if (REVERSED_ITEMS.has(id)) {
      return answer === ANSWER_YES;
    }
    return answer === ANSWER_NO;
  }

  /** Pick the badge modifier class for a risk level. */
  function riskBadgeClass(riskLevel) {
    if (riskLevel === RISK_HIGH) return 'badge-danger';
    if (riskLevel === RISK_MEDIUM) return 'badge-warning';
    return 'badge-success';
  }

  /** Render the answer buttons + question block for a given question index. */
  function renderQuestion(index, answer) {
    const q = QUESTIONS[index];
    const number = index + 1;
    const yesActive = answer === ANSWER_YES ? ' active' : '';
    const noActive = answer === ANSWER_NO ? ' active' : '';

    return (
      '<div class="question-block" data-q="' + escapeHtml(q.id) + '">' +
      '<p class="question-text">' + number + '. ' + escapeHtml(q.text) + '</p>' +
      '<div class="btn-group" role="group" aria-label="Resposta">' +
      '<button type="button" class="btn btn-ghost screening-answer' + yesActive +
      '" data-value="' + ANSWER_YES + '" aria-pressed="' +
      (yesActive ? 'true' : 'false') + '">Sim</button>' +
      '<button type="button" class="btn btn-ghost screening-answer' + noActive +
      '" data-value="' + ANSWER_NO + '" aria-pressed="' +
      (noActive ? 'true' : 'false') + '">Não</button>' +
      '</div>' +
      '</div>'
    );
  }

  // ---------------------------------------------------------------------------
  // ScreeningView — render + init
  // ---------------------------------------------------------------------------

  const ScreeningView = {
    // Wizard state (reset in init / "Refazer Triagem").
    _currentStep: 0,
    _answers: null,

    /**
     * Build the wizard markup. The first question is pre-rendered; navigation
     * re-renders the single question container in place.
     * @returns {string} HTML string for injection into #content.
     */
    render() {
      return (
        '<div class="card screening-card">' +
        '<h2>Triagem Pedagógica — M-CHAT</h2>' +
        '<p>Responda às 20 perguntas observando o comportamento habitual da ' +
        'criança. A triagem é uma ferramenta de rastreio e não substitui o ' +
        'diagnóstico profissional.</p>' +

        '<div id="screening-evaluator-row" class="form-group">' +
        '<label class="form-label" for="screening-evaluator">Avaliador</label>' +
        '<input id="screening-evaluator" class="form-input" type="text"' +
        ' placeholder="Nome do avaliador (opcional)">' +
        '</div>' +

        '<div class="screening-progress">' +
        '<span id="screening-progress-label">Pergunta 1 de ' + TOTAL_QUESTIONS +
        '</span>' +
        '<div class="progress-bar" role="progressbar" aria-valuemin="1"' +
        ' aria-valuemax="' + TOTAL_QUESTIONS + '" aria-valuenow="1">' +
        '<div id="screening-progress-fill" class="progress-bar-fill"' +
        ' style="width:' + (100 / TOTAL_QUESTIONS) + '%"></div>' +
        '</div>' +
        '</div>' +

        '<div id="screening-question" class="screening-question">' +
        renderQuestion(0, null) +
        '</div>' +

        '<div class="screening-nav btn-group">' +
        '<button type="button" id="screening-back" class="btn btn-ghost" disabled>' +
        'Voltar</button>' +
        '<button type="button" id="screening-next" class="btn btn-primary">' +
        'Próxima</button>' +
        '</div>' +

        '<div id="screening-result" class="screening-result" style="display:none"' +
        ' role="region" aria-live="polite"></div>' +
        '</div>'
      );
    },

    /**
     * Initialize wizard state and wire events. Idempotent: safe to call after
     * each render(). Events are delegated so re-rendering the question
     * container does not orphan listeners.
     */
    init() {
      this._resetState();

      const questionHost = document.getElementById('screening-question');
      const nextBtn = document.getElementById('screening-next');
      const backBtn = document.getElementById('screening-back');
      if (!questionHost || !nextBtn || !backBtn) return;

      const self = this;

      // Delegated answer selection — the container is re-rendered per step but
      // this listener is bound once to the stable host element.
      questionHost.addEventListener('click', function (event) {
        const btn = event.target.closest('.screening-answer');
        if (!btn || !this.contains(btn)) return;
        self._selectAnswer(btn);
      });

      nextBtn.addEventListener('click', function () {
        self._onNext();
      });

      backBtn.addEventListener('click', function () {
        self._onBack();
      });

      this._syncNav();
    },

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    /** Reset wizard to the first question with all answers cleared. */
    _resetState() {
      this._currentStep = 0;
      this._answers = {};
      for (let i = 0; i < QUESTIONS.length; i += 1) {
        this._answers[QUESTIONS[i].id] = null;
      }
    },

    /** The question id for the current step. */
    _currentId() {
      return QUESTIONS[this._currentStep].id;
    },

    /** True when the wizard is on the final question. */
    _isLastStep() {
      return this._currentStep === TOTAL_QUESTIONS - 1;
    },

    // -------------------------------------------------------------------------
    // Interaction handlers
    // -------------------------------------------------------------------------

    /** Activate the clicked answer, clear its sibling, store the value. */
    _selectAnswer(btn) {
      const group = btn.closest('.btn-group');
      if (group) {
        const siblings = group.querySelectorAll('.screening-answer');
        for (let i = 0; i < siblings.length; i += 1) {
          siblings[i].classList.remove('active');
          siblings[i].setAttribute('aria-pressed', 'false');
        }
      }
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
      this._answers[this._currentId()] = btn.getAttribute('data-value');

      // Selecting clears any pending "unanswered" warning.
      const block = btn.closest('.question-block');
      if (block) block.classList.remove('question-block--error');
    },

    /** Advance to the next step, or submit if on the last question. */
    _onNext() {
      if (this._answers[this._currentId()] == null) {
        this._flagUnanswered();
        return;
      }

      if (this._isLastStep()) {
        this._submit();
        return;
      }

      this._currentStep += 1;
      this._renderStep();
    },

    /** Go back one step (no validation). */
    _onBack() {
      if (this._currentStep === 0) return;
      this._currentStep -= 1;
      this._renderStep();
    },

    /** Highlight the current question block to signal a missing answer. */
    _flagUnanswered() {
      const block = document.querySelector('#screening-question .question-block');
      if (block) block.classList.add('question-block--error');
    },

    // -------------------------------------------------------------------------
    // Rendering
    // -------------------------------------------------------------------------

    /** Re-render the current question and sync progress + nav. */
    _renderStep() {
      const host = document.getElementById('screening-question');
      if (host) {
        host.innerHTML = renderQuestion(
          this._currentStep,
          this._answers[this._currentId()]
        );
      }
      this._syncProgress();
      this._syncNav();
    },

    /** Update the progress label, bar fill and evaluator-row visibility. */
    _syncProgress() {
      const step = this._currentStep + 1;

      const label = document.getElementById('screening-progress-label');
      if (label) label.textContent = 'Pergunta ' + step + ' de ' + TOTAL_QUESTIONS;

      const fill = document.getElementById('screening-progress-fill');
      if (fill) fill.style.width = (step / TOTAL_QUESTIONS) * 100 + '%';

      const bar = document.querySelector('.screening-progress .progress-bar');
      if (bar) bar.setAttribute('aria-valuenow', String(step));

      // Evaluator field is only relevant on step 1.
      const evaluatorRow = document.getElementById('screening-evaluator-row');
      if (evaluatorRow) {
        evaluatorRow.style.display = this._currentStep === 0 ? '' : 'none';
      }
    },

    /** Enable/disable Back and switch the Next button label on the last step. */
    _syncNav() {
      const backBtn = document.getElementById('screening-back');
      if (backBtn) backBtn.disabled = this._currentStep === 0;

      const nextBtn = document.getElementById('screening-next');
      if (nextBtn) {
        nextBtn.textContent = this._isLastStep() ? 'Ver Resultado' : 'Próxima';
      }
    },

    // -------------------------------------------------------------------------
    // Submission
    // -------------------------------------------------------------------------

    /** Map the collected Sim/Não answers into the scoreMchat boolean shape. */
    _toResponses() {
      const responses = {};
      for (let i = 0; i < QUESTIONS.length; i += 1) {
        const id = QUESTIONS[i].id;
        responses[id] = answerToRisk(id, this._answers[id]);
      }
      return responses;
    },

    /** Read the evaluator name, trimmed; empty string when blank. */
    _evaluatorName() {
      const input = document.getElementById('screening-evaluator');
      return input ? input.value.trim() : '';
    },

    /** Score, persist, and render the result panel. */
    _submit() {
      const engine = window.ScoringEngine;
      if (!engine || typeof engine.scoreMchat !== 'function') return;

      const responses = this._toResponses();
      const result = engine.scoreMchat(responses);

      try {
        engine.saveEvaluation(
          EVALUATION_TYPE,
          CHILD_ID,
          this._evaluatorName(),
          responses,
          result
        );
      } catch (e) {
        // Persistence failure should not hide the computed result from the
        // evaluator; surface it but still show the score.
        this._renderResult(result, e && e.message ? e.message : null);
        return;
      }

      this._renderResult(result, null);
    },

    /**
     * Render the result panel and hide the wizard controls.
     * @param {object} result   Object returned by scoreMchat.
     * @param {string|null} saveError Optional message if persistence failed.
     */
    _renderResult(result, saveError) {
      const panel = document.getElementById('screening-result');
      if (!panel) return;

      const badgeClass = riskBadgeClass(result.riskLevel);
      const errorHtml = saveError
        ? '<p class="screening-result__error">Não foi possível salvar a ' +
          'avaliação: ' + escapeHtml(saveError) + '</p>'
        : '';

      panel.innerHTML =
        '<h3>Resultado da Triagem</h3>' +
        '<span class="badge ' + badgeClass + ' screening-result__badge">' +
        'Risco ' + escapeHtml(result.riskLevel) + '</span>' +
        '<p class="screening-result__justification">' +
        escapeHtml(result.justification) + '</p>' +
        '<ul class="screening-result__stats">' +
        '<li>Itens críticos: ' + escapeHtml(result.criticalFailed) + '</li>' +
        '<li>Total marcados: ' + escapeHtml(result.totalFailed) + '</li>' +
        '</ul>' +
        errorHtml +
        '<button type="button" id="screening-restart" class="btn btn-ghost">' +
        'Refazer Triagem</button>';

      panel.style.display = '';
      this._setWizardVisible(false);

      const restartBtn = document.getElementById('screening-restart');
      if (restartBtn) {
        const self = this;
        restartBtn.addEventListener('click', function () {
          self._restart();
        });
      }
    },

    /** Toggle visibility of the question + navigation controls. */
    _setWizardVisible(visible) {
      const display = visible ? '' : 'none';
      const host = document.getElementById('screening-question');
      const nav = document.querySelector('.screening-nav');
      const progress = document.querySelector('.screening-progress');
      const evaluatorRow = document.getElementById('screening-evaluator-row');

      if (host) host.style.display = display;
      if (nav) nav.style.display = display;
      if (progress) progress.style.display = display;
      // The evaluator row is governed by step on the wizard side; just hide it
      // alongside the wizard when showing the result.
      if (evaluatorRow && !visible) evaluatorRow.style.display = 'none';
    },

    /** Reset state and restore the wizard to question 1. */
    _restart() {
      this._resetState();

      const panel = document.getElementById('screening-result');
      if (panel) {
        panel.style.display = 'none';
        panel.innerHTML = '';
      }

      this._setWizardVisible(true);
      this._renderStep();
    },
  };

  window.ScreeningView = ScreeningView;
})(window, document);
