/**
 * evaluations.js — CDN Scoring Engine
 *
 * Deterministic scoring functions for three neurodevelopmental screening
 * instruments used by the Caderneta Digital de Neurodesenvolvimento (CDN):
 *   - M-CHAT  (autism screening)
 *   - SPQ     (sensory processing quotient, 5 modalities x hyper/hypo)
 *   - ToM     (Theory of Mind, 3-story task)
 *
 * Design principles:
 *   - Pure & deterministic: same input -> same output, no Date/random inside
 *     the scoring functions themselves (only saveEvaluation touches Date/UUID).
 *   - No external dependencies. Exposed as window.ScoringEngine (singleton).
 *   - All recommendation maps are frozen so callers cannot mutate shared state.
 *
 * Exposed as: window.ScoringEngine
 */
(function (global) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constants (no magic numbers / strings scattered through the logic)
  // ---------------------------------------------------------------------------

  const RISK_HIGH = 'Alto';
  const RISK_MEDIUM = 'Médio';
  const RISK_LOW = 'Baixo';

  // M-CHAT thresholds
  const MCHAT_CRITICAL_ITEMS = Object.freeze(['q2', 'q5', 'q9', 'q10', 'q11', 'q12']);
  const MCHAT_TOTAL_ITEMS = 20;
  const MCHAT_CRITICAL_HIGH = 3; // >= 3 critical failed -> Alto
  const MCHAT_TOTAL_HIGH = 8;    // >= 8 total failed   -> Alto
  const MCHAT_CRITICAL_MEDIUM = 2; // == 2 critical failed -> Médio
  const MCHAT_TOTAL_MEDIUM_MIN = 3; // 3..7 total failed   -> Médio

  // SPQ thresholds
  const SPQ_SENSITIVITY_THRESHOLD = 3; // rating >= 3 is atypical
  const SPQ_LEVEL_HYPER = 'Hipersensibilidade';
  const SPQ_LEVEL_HYPO = 'Hipossensibilidade';
  const SPQ_LEVEL_BOTH = 'Hiper e Hipossensibilidade';
  const SPQ_LEVEL_TYPICAL = 'Típico';

  // ToM thresholds
  const TOM_LEVEL_ADVANCED = 'Avançado';
  const TOM_LEVEL_EMERGENT = 'Emergente';
  const TOM_LEVEL_INITIAL = 'Inicial';
  const TOM_POINTS = Object.freeze({ correct: 2, partial: 1, incorrect: 0 });
  const TOM_ADVANCED_MIN = 5; // 5..6
  const TOM_EMERGENT_MIN = 3; // 3..4

  // ---------------------------------------------------------------------------
  // SPQ recommendation map (frozen — shared read-only reference data)
  // ---------------------------------------------------------------------------

  const SPQ_RECOMMENDATIONS = Object.freeze({
    auditory: Object.freeze({
      [SPQ_LEVEL_HYPER]: Object.freeze([
        'Usar protetores auriculares em ambientes ruidosos',
        'Reduzir exposição a sons súbitos',
        'Avisar antes de sons altos'
      ]),
      [SPQ_LEVEL_HYPO]: Object.freeze([
        'Usar ritmo e música como motivadores',
        'Aumentar estímulos sonoros no aprendizado'
      ]),
      [SPQ_LEVEL_TYPICAL]: Object.freeze([])
    }),
    tactile: Object.freeze({
      [SPQ_LEVEL_HYPER]: Object.freeze([
        'Evitar tecidos ásperos',
        'Introduzir novos estímulos táteis gradualmente',
        'Avisar antes de toque físico'
      ]),
      [SPQ_LEVEL_HYPO]: Object.freeze([
        'Atividades de pressão profunda (cobertor pesado)',
        'Massagem sensorial regulada'
      ]),
      [SPQ_LEVEL_TYPICAL]: Object.freeze([])
    }),
    vestibular: Object.freeze({
      [SPQ_LEVEL_HYPER]: Object.freeze([
        'Evitar movimentos bruscos e balanços intensos',
        'Transições de posição lentas'
      ]),
      [SPQ_LEVEL_HYPO]: Object.freeze([
        'Atividades de balanço e giro controlado',
        'Trampolim supervisionado'
      ]),
      [SPQ_LEVEL_TYPICAL]: Object.freeze([])
    }),
    visual: Object.freeze({
      [SPQ_LEVEL_HYPER]: Object.freeze([
        'Reduzir iluminação fluorescente',
        'Usar óculos de sol em ambientes externos',
        'Evitar padrões visuais intensos'
      ]),
      [SPQ_LEVEL_HYPO]: Object.freeze([
        'Usar materiais com alto contraste visual',
        'Iluminação aumentada nas tarefas'
      ]),
      [SPQ_LEVEL_TYPICAL]: Object.freeze([])
    }),
    gustatory: Object.freeze({
      [SPQ_LEVEL_HYPER]: Object.freeze([
        'Introduzir novos alimentos gradualmente',
        'Respeitar preferências de textura',
        'Evitar mistura de alimentos'
      ]),
      [SPQ_LEVEL_HYPO]: Object.freeze([
        'Variar sabores e texturas ativamente',
        'Explorar alimentos com sabores fortes'
      ]),
      [SPQ_LEVEL_TYPICAL]: Object.freeze([])
    })
  });

  // Modality definition: storage key + display name, in a fixed deterministic order.
  const SPQ_MODALITY_ORDER = Object.freeze([
    Object.freeze({ key: 'auditory', name: 'Auditivo' }),
    Object.freeze({ key: 'tactile', name: 'Tátil' }),
    Object.freeze({ key: 'vestibular', name: 'Vestibular' }),
    Object.freeze({ key: 'visual', name: 'Visual' }),
    Object.freeze({ key: 'gustatory', name: 'Gustativo' })
  ]);

  // ---------------------------------------------------------------------------
  // ToM recommendation map (frozen)
  // ---------------------------------------------------------------------------

  const TOM_RECOMMENDATIONS = Object.freeze({
    [TOM_LEVEL_ADVANCED]: Object.freeze([
      'Explorar situações sociais complexas e ambíguas',
      'Jogos de perspectiva e debate',
      'Grupos de habilidades sociais avançadas'
    ]),
    [TOM_LEVEL_EMERGENT]: Object.freeze([
      'Usar histórias sociais estruturadas',
      'Role-play de situações cotidianas',
      'Ensinar regras sociais explícitas',
      'Modelar empatia com exemplos concretos'
    ]),
    [TOM_LEVEL_INITIAL]: Object.freeze([
      'Começar com histórias de crença simples',
      'Usar recursos visuais para emoções',
      'Instrução direta em perspectiva de primeira e segunda ordem',
      'Rotinas sociais altamente estruturadas'
    ])
  });

  // ---------------------------------------------------------------------------
  // Small internal helpers
  // ---------------------------------------------------------------------------

  /**
   * Safely coerce a value to a finite number; returns fallback for null/undefined/NaN.
   * Used to defend SPQ ratings against malformed/partial input.
   */
  function _toNumber(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  // ---------------------------------------------------------------------------
  // 1. M-CHAT
  // ---------------------------------------------------------------------------

  /**
   * Score the M-CHAT autism screening.
   *
   * @param {Object} responses - keys q1..q20, each boolean (true = failed/at-risk).
   * @returns {{ riskLevel: string, totalFailed: number, criticalFailed: number, justification: string }}
   *
   * Complexity: O(n) over the 20 items (constant in practice).
   */
  function scoreMchat(responses) {
    const safe = responses && typeof responses === 'object' ? responses : {};

    let totalFailed = 0;
    for (let i = 1; i <= MCHAT_TOTAL_ITEMS; i += 1) {
      if (safe[`q${i}`] === true) {
        totalFailed += 1;
      }
    }

    let criticalFailed = 0;
    for (const item of MCHAT_CRITICAL_ITEMS) {
      if (safe[item] === true) {
        criticalFailed += 1;
      }
    }

    let riskLevel;
    if (criticalFailed >= MCHAT_CRITICAL_HIGH || totalFailed >= MCHAT_TOTAL_HIGH) {
      riskLevel = RISK_HIGH;
    } else if (
      criticalFailed === MCHAT_CRITICAL_MEDIUM ||
      (totalFailed >= MCHAT_TOTAL_MEDIUM_MIN && totalFailed < MCHAT_TOTAL_HIGH)
    ) {
      riskLevel = RISK_MEDIUM;
    } else {
      riskLevel = RISK_LOW;
    }

    const justification = _buildMchatJustification(riskLevel, totalFailed, criticalFailed);

    return { riskLevel, totalFailed, criticalFailed, justification };
  }

  function _buildMchatJustification(riskLevel, totalFailed, criticalFailed) {
    if (riskLevel === RISK_HIGH) {
      return (
        `A triagem indicou risco ELEVADO para TEA. ${criticalFailed} itens críticos e ` +
        `${totalFailed} itens no total foram marcados como preocupantes. Recomenda-se ` +
        'encaminhamento imediato para avaliação diagnóstica especializada.'
      );
    }
    if (riskLevel === RISK_MEDIUM) {
      return (
        `A triagem indicou risco MODERADO para TEA. Foram identificadas ${totalFailed} ` +
        `áreas de atenção, incluindo ${criticalFailed} item(ns) crítico(s). Recomenda-se ` +
        'acompanhamento e reavaliação em 30 dias.'
      );
    }
    return (
      `A triagem indicou risco BAIXO para TEA. Apenas ${totalFailed} item(ns) foram ` +
      'assinalados como preocupantes. Manter observação no desenvolvimento típico e ' +
      'repetir triagem em 6 meses.'
    );
  }

  // ---------------------------------------------------------------------------
  // 2. SPQ (Sensory Processing Quotient)
  // ---------------------------------------------------------------------------

  /**
   * Score the SPQ across 5 sensory modalities.
   *
   * @param {Object} responses - { auditory:{hyper,hypo}, tactile:{...}, ... }.
   *   Each rating is expected in 0..4; missing values default to 0.
   * @returns {{ modalities: Array, summary: string }}
   *
   * Complexity: O(m) over the 5 modalities (constant).
   */
  function scoreSpq(responses) {
    const safe = responses && typeof responses === 'object' ? responses : {};

    let hyperCount = 0;
    let hypoCount = 0;

    const modalities = SPQ_MODALITY_ORDER.map(({ key, name }) => {
      const raw = safe[key] && typeof safe[key] === 'object' ? safe[key] : {};
      const hyper = _toNumber(raw.hyper, 0);
      const hypo = _toNumber(raw.hypo, 0);

      const isHyper = hyper >= SPQ_SENSITIVITY_THRESHOLD;
      const isHypo = hypo >= SPQ_SENSITIVITY_THRESHOLD;

      let level;
      if (isHyper && isHypo) {
        level = SPQ_LEVEL_BOTH;
      } else if (isHyper) {
        level = SPQ_LEVEL_HYPER;
      } else if (isHypo) {
        level = SPQ_LEVEL_HYPO;
      } else {
        level = SPQ_LEVEL_TYPICAL;
      }

      if (isHyper) hyperCount += 1;
      if (isHypo) hypoCount += 1;

      // Build the recommendation list. For the combined level we merge both
      // hyper and hypo lists (deduped), since the recommendation map keys only
      // cover the three base levels. Spread copies the frozen arrays so the
      // returned array is independently mutable by callers.
      const map = SPQ_RECOMMENDATIONS[key];
      let recommendations;
      if (level === SPQ_LEVEL_BOTH) {
        const merged = [...map[SPQ_LEVEL_HYPER], ...map[SPQ_LEVEL_HYPO]];
        recommendations = [...new Set(merged)];
      } else {
        recommendations = [...map[level]];
      }

      return { name, level, hyper, hypo, recommendations };
    });

    const summary =
      `Identificadas ${hyperCount} área(s) com hipersensibilidade e ` +
      `${hypoCount} com hipossensibilidade.`;

    return { modalities, summary };
  }

  // ---------------------------------------------------------------------------
  // 3. ToM (Theory of Mind)
  // ---------------------------------------------------------------------------

  /**
   * Score the 3-story Theory of Mind task.
   *
   * @param {Object} responses - { story1, story2, story3 }, each
   *   "correct" | "partial" | "incorrect". Unknown values count as 0 points.
   * @returns {{ score: number, level: string, recommendations: string[], justification: string }}
   *
   * Complexity: O(s) over the 3 stories (constant).
   */
  function scoreToM(responses) {
    const safe = responses && typeof responses === 'object' ? responses : {};

    const stories = ['story1', 'story2', 'story3'];
    let score = 0;
    for (const story of stories) {
      const points = TOM_POINTS[safe[story]];
      score += Number.isFinite(points) ? points : 0;
    }

    let level;
    if (score >= TOM_ADVANCED_MIN) {
      level = TOM_LEVEL_ADVANCED;
    } else if (score >= TOM_EMERGENT_MIN) {
      level = TOM_LEVEL_EMERGENT;
    } else {
      level = TOM_LEVEL_INITIAL;
    }

    const recommendations = [...TOM_RECOMMENDATIONS[level]];
    const justification = _buildToMJustification(level, score);

    return { score, level, recommendations, justification };
  }

  function _buildToMJustification(level, score) {
    if (level === TOM_LEVEL_ADVANCED) {
      return (
        `O avaliado demonstrou compreensão avançada de perspectivas alheias (${score}/6). ` +
        'Pode se beneficiar de situações sociais mais complexas para continuar o desenvolvimento.'
      );
    }
    if (level === TOM_LEVEL_EMERGENT) {
      return (
        `O avaliado está em processo de desenvolvimento da Teoria da Mente (${score}/6). ` +
        'Intervenções estruturadas ajudarão a consolidar a compreensão de perspectivas.'
      );
    }
    return (
      `O avaliado apresenta dificuldades significativas em perspectiva social (${score}/6). ` +
      'Recomenda-se intervenção intensiva com foco em habilidades de Teoria da Mente.'
    );
  }

  // ---------------------------------------------------------------------------
  // Persistence wrapper
  // ---------------------------------------------------------------------------

  /**
   * Extract a flat recommendations array from any of the three score result shapes.
   * - ToM: result.recommendations (already an array)
   * - SPQ: flatten result.modalities[].recommendations
   * - M-CHAT: has no structured recommendations -> []
   */
  function _extractRecommendations(scoreResult) {
    if (!scoreResult || typeof scoreResult !== 'object') return [];

    if (Array.isArray(scoreResult.recommendations)) {
      return [...scoreResult.recommendations];
    }

    if (Array.isArray(scoreResult.modalities)) {
      const flattened = [];
      for (const modality of scoreResult.modalities) {
        if (modality && Array.isArray(modality.recommendations)) {
          flattened.push(...modality.recommendations);
        }
      }
      return flattened;
    }

    return [];
  }

  /**
   * Build an EvaluationRecord and persist it via window.CDNStorage.saveEvaluation.
   *
   * NOTE: this is the only function in the engine that is non-deterministic
   * (it generates a UUID and timestamp). The scoring functions remain pure.
   *
   * @param {string} type - instrument type (e.g. "mchat" | "spq" | "tom").
   * @param {string} childId
   * @param {string} evaluatorName
   * @param {Object} responses - raw answers given to the scoring function.
   * @param {Object} scoreResult - object returned by the matching score* function.
   * @returns {*} whatever CDNStorage.saveEvaluation returns.
   */
  function saveEvaluation(type, childId, evaluatorName, responses, scoreResult) {
    const storage = global.CDNStorage;
    if (!storage || typeof storage.saveEvaluation !== 'function') {
      throw new Error('CDNStorage.saveEvaluation indisponível: não foi possível salvar a avaliação.');
    }

    const result = scoreResult && typeof scoreResult === 'object' ? scoreResult : {};

    const record = {
      id: typeof storage.generateUUID === 'function' ? storage.generateUUID() : undefined,
      childId,
      evaluatorName,
      type,
      answers: responses,
      // Numeric instruments expose `score`; M-CHAT exposes `totalFailed`.
      score: result.score ?? result.totalFailed ?? 0,
      // Risk-based instruments expose `riskLevel`; others expose `level`.
      resultCategory: result.riskLevel ?? result.level ?? '',
      recommendations: _extractRecommendations(result),
      // M-CHAT/ToM expose `justification`; SPQ exposes `summary`.
      technicalJustification: result.justification ?? result.summary ?? '',
      createdAt: new Date().toISOString()
    };

    return storage.saveEvaluation(record);
  }

  // ---------------------------------------------------------------------------
  // Public singleton
  // ---------------------------------------------------------------------------

  const ScoringEngine = Object.freeze({
    scoreMchat,
    scoreSpq,
    scoreToM,
    saveEvaluation
  });

  global.ScoringEngine = ScoringEngine;
})(typeof window !== 'undefined' ? window : this);
