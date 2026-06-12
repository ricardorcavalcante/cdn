/**
 * profile.js — CDN Digital Twin Profile (Perfil do Beneficiário)
 *
 * Renders and wires the beneficiary profile form for the CDN SPA. The parent
 * dashboard injects ProfileView.render() into #content, then calls
 * ProfileView.init() to attach DOM events.
 *
 * Responsibilities:
 *   - Render a dark-themed profile form (name, DOB, and four tag inputs).
 *   - Manage four independent tag collections (delays, allergies, diagnoses,
 *     medications) as module-level arrays kept in sync with the DOM.
 *   - Persist via window.CDNStorage.saveProfile and hydrate via getProfile.
 *
 * No external dependencies beyond window.CDNStorage.
 *
 * Exposed as: window.ProfileView
 */
(function (global) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Module-level state (reset on every init() from saved data)
  // ---------------------------------------------------------------------------

  let _delays = [];
  let _allergies = [];
  let _diagnoses = [];
  let _medications = [];

  // Registry of active tag managers, keyed by container id. Rebuilt each init().
  let _managers = {};

  // Toast auto-dismiss timer handle, so rapid saves don't stack timers.
  let _toastTimer = null;

  // Tag input containers: container id -> the backing array provider.
  // Order is the render order; arrays are looked up lazily at init time so the
  // managers always bind to the freshly-reset module arrays.
  const TAG_FIELDS = [
    { containerId: 'profile-delays-container', get: () => _delays },
    { containerId: 'profile-allergies-container', get: () => _allergies },
    { containerId: 'profile-diagnoses-container', get: () => _diagnoses },
    { containerId: 'profile-medications-container', get: () => _medications }
  ];

  // ---------------------------------------------------------------------------
  // Small utilities
  // ---------------------------------------------------------------------------

  /**
   * Escape a string for safe insertion into HTML text/attribute context.
   * Tag values come from free-text user input, so they must never be trusted
   * as raw markup.
   */
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Coerce an unknown value to a clean array of trimmed, non-empty strings. */
  function toStringArray(value) {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (const item of value) {
      const text = String(item == null ? '' : item).trim();
      if (text) out.push(text);
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Tag manager factory
  // ---------------------------------------------------------------------------

  /**
   * Build a tag manager bound to a container and a backing array. The manager
   * owns the rendering of pills inside `.tag-input-container` and keeps the
   * backing array in sync with the DOM.
   *
   * @param {string} containerId - id of the wrapper holding the tag UI.
   * @param {string[]} array - backing array (mutated in place).
   * @returns {{ getValues: function, addTag: function, removeTag: function }|null}
   */
  function makeTagManager(containerId, array) {
    const wrapper = document.getElementById(containerId);
    if (!wrapper) return null;

    const list = wrapper.querySelector('.tag-input-container');
    const input = wrapper.querySelector('.tag-input');
    if (!list || !input) return null;

    /** Return a defensive copy of the current values. */
    function getValues() {
      return array.slice();
    }

    /** Render all pills from the backing array (full redraw, keeps input last). */
    function renderTags() {
      // Remove existing pills but preserve the text input element.
      const pills = list.querySelectorAll('.tag');
      for (const pill of pills) {
        list.removeChild(pill);
      }
      const frag = document.createDocumentFragment();
      array.forEach((text) => {
        frag.appendChild(buildPill(text));
      });
      // Insert pills before the input so the caret stays at the end.
      list.insertBefore(frag, input);
    }

    /** Construct a single tag pill element for `text`. */
    function buildPill(text) {
      const pill = document.createElement('span');
      pill.className = 'tag';

      const label = document.createElement('span');
      label.className = 'tag-label';
      label.textContent = text;

      const remove = document.createElement('button');
      remove.type = 'button';
      // Include both the BEM class used by components.css and the spec's class
      // so styling and any selectors targeting either name work.
      remove.className = 'tag-remove tag__remove';
      remove.setAttribute('aria-label', 'Remover ' + text);
      remove.textContent = '×'; // ×

      pill.appendChild(label);
      pill.appendChild(remove);
      return pill;
    }

    /**
     * Add a tag if non-empty and not already present (case-insensitive).
     * @returns {boolean} whether a tag was added.
     */
    function addTag(text) {
      const value = String(text == null ? '' : text).trim();
      if (!value) return false;
      const exists = array.some((t) => t.toLowerCase() === value.toLowerCase());
      if (exists) return false;
      array.push(value);
      renderTags();
      return true;
    }

    /** Remove the tag at `index` and re-render. */
    function removeTag(index) {
      if (index < 0 || index >= array.length) return false;
      array.splice(index, 1);
      renderTags();
      return true;
    }

    // --- Event wiring -------------------------------------------------------

    function onKeydown(e) {
      if (e.key === 'Enter' || e.key === ',') {
        e.preventDefault();
        addTag(input.value);
        input.value = '';
      } else if (e.key === 'Backspace' && input.value === '' && array.length > 0) {
        // Convenience: backspace on an empty input removes the last pill.
        removeTag(array.length - 1);
      }
    }

    // Delegate remove-button clicks from the container; pills are re-rendered
    // wholesale, so per-pill listeners would leak. Resolve index by DOM order.
    function onClick(e) {
      const btn = e.target.closest('.tag-remove, .tag__remove');
      if (!btn || !list.contains(btn)) return;
      const pill = btn.closest('.tag');
      if (!pill) return;
      const pills = Array.prototype.slice.call(list.querySelectorAll('.tag'));
      const index = pills.indexOf(pill);
      if (index >= 0) removeTag(index);
    }

    input.addEventListener('keydown', onKeydown);
    list.addEventListener('click', onClick);

    // Initial paint from whatever the backing array currently holds.
    renderTags();

    return { getValues, addTag, removeTag };
  }

  // ---------------------------------------------------------------------------
  // Toast feedback
  // ---------------------------------------------------------------------------

  /**
   * Show the feedback toast.
   * @param {string} message
   * @param {('success'|'error')} [variant='success']
   */
  function showToast(message, variant) {
    const toast = document.getElementById('profile-toast');
    if (!toast) return;

    toast.textContent = message;
    toast.className =
      'toast ' + (variant === 'error' ? 'toast-error' : 'toast-success');
    toast.style.display = 'flex';

    if (_toastTimer) {
      global.clearTimeout(_toastTimer);
    }
    _toastTimer = global.setTimeout(() => {
      toast.style.display = 'none';
      _toastTimer = null;
    }, 3000);
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  /** Markup for one labelled tag input field. */
  function tagFieldHtml(containerId, labelText, inputId) {
    return (
      '<div class="form-group">' +
        '<label class="form-label" for="' + inputId + '">' +
          escapeHtml(labelText) +
        '</label>' +
        '<div id="' + containerId + '">' +
          '<div class="tag-input-container">' +
            '<input type="text" id="' + inputId + '" class="tag-input" ' +
              'autocomplete="off" ' +
              'placeholder="Digite e pressione Enter">' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  /**
   * Build the profile form HTML.
   * @returns {string}
   */
  function render() {
    return (
      '<div class="card">' +
        '<h2>Perfil do Beneficiário</h2>' +

        '<div class="form-group">' +
          '<label class="form-label" for="profile-name">Nome</label>' +
          '<input type="text" id="profile-name" class="form-input" ' +
            'required autocomplete="name" placeholder="Nome completo">' +
        '</div>' +

        '<div class="form-group">' +
          '<label class="form-label" for="profile-dob">Data de Nascimento</label>' +
          '<input type="date" id="profile-dob" class="form-input">' +
        '</div>' +

        tagFieldHtml(
          'profile-delays-container',
          'Atrasos no Desenvolvimento',
          'profile-delays-input'
        ) +
        tagFieldHtml(
          'profile-allergies-container',
          'Alergias',
          'profile-allergies-input'
        ) +
        tagFieldHtml(
          'profile-diagnoses-container',
          'Diagnósticos / CIDs',
          'profile-diagnoses-input'
        ) +
        tagFieldHtml(
          'profile-medications-container',
          'Medicamentos',
          'profile-medications-input'
        ) +

        '<button type="button" id="profile-save-btn" class="btn btn-primary">' +
          'Salvar Perfil' +
        '</button>' +

        '<div id="profile-toast" class="toast" style="display:none"></div>' +
      '</div>'
    );
  }

  // ---------------------------------------------------------------------------
  // Init / wiring
  // ---------------------------------------------------------------------------

  /** Read the saved profile (defensively) and reset module state from it. */
  function hydrateState() {
    const storage = global.CDNStorage;
    const saved =
      storage && typeof storage.getProfile === 'function'
        ? storage.getProfile()
        : null;
    const profile = saved && typeof saved === 'object' ? saved : {};

    _delays = toStringArray(profile.developmentalDelays);
    _allergies = toStringArray(profile.allergies);
    _diagnoses = toStringArray(profile.diagnoses);
    _medications = toStringArray(profile.medications);

    return profile;
  }

  /** Pre-populate the name and date inputs from saved data. */
  function populateScalarFields(profile) {
    const nameInput = document.getElementById('profile-name');
    if (nameInput) {
      nameInput.value = profile.name ? String(profile.name) : '';
      nameInput.classList.remove('input-error');
      nameInput.style.borderColor = '';
    }

    const dobInput = document.getElementById('profile-dob');
    if (dobInput) {
      dobInput.value = profile.birthDate ? String(profile.birthDate) : '';
    }
  }

  /** Build (or rebuild) the tag managers bound to the current module arrays. */
  function buildManagers() {
    _managers = {};
    TAG_FIELDS.forEach((field) => {
      const manager = makeTagManager(field.containerId, field.get());
      if (manager) {
        _managers[field.containerId] = manager;
      }
    });
  }

  /** Validate, persist, and report. Bound to the save button. */
  function handleSave() {
    const nameInput = document.getElementById('profile-name');
    const dobInput = document.getElementById('profile-dob');

    const name = nameInput ? nameInput.value.trim() : '';

    // Validation: name is required.
    if (!name) {
      if (nameInput) {
        nameInput.classList.add('input-error');
        nameInput.style.borderColor = 'var(--color-danger)';
        nameInput.focus();
      }
      showToast('Informe o nome do beneficiário.', 'error');
      return;
    }

    if (nameInput) {
      nameInput.classList.remove('input-error');
      nameInput.style.borderColor = '';
    }

    const profile = {
      name: name,
      birthDate: dobInput ? dobInput.value : '',
      developmentalDelays: getManagerValues('profile-delays-container'),
      allergies: getManagerValues('profile-allergies-container'),
      diagnoses: getManagerValues('profile-diagnoses-container'),
      medications: getManagerValues('profile-medications-container')
    };

    const storage = global.CDNStorage;
    if (!storage || typeof storage.saveProfile !== 'function') {
      showToast('Armazenamento indisponível. Não foi possível salvar.', 'error');
      return;
    }

    try {
      storage.saveProfile(profile);
      showToast('Perfil salvo com sucesso!', 'success');
    } catch (err) {
      const message =
        err && err.message ? err.message : 'Não foi possível salvar o perfil.';
      showToast(message, 'error');
    }
  }

  /** Safely read a manager's values; falls back to [] if the manager is absent. */
  function getManagerValues(containerId) {
    const manager = _managers[containerId];
    return manager ? manager.getValues() : [];
  }

  /**
   * Wire all DOM events. Assumes render()'s output is already in the document.
   * Safe to call multiple times: state and managers are rebuilt from storage.
   */
  function init() {
    const profile = hydrateState();
    buildManagers();
    populateScalarFields(profile);

    const saveBtn = document.getElementById('profile-save-btn');
    if (saveBtn) {
      // Clear any prior border highlight as soon as the user edits the name.
      const nameInput = document.getElementById('profile-name');
      if (nameInput) {
        nameInput.addEventListener('input', () => {
          if (nameInput.value.trim()) {
            nameInput.classList.remove('input-error');
            nameInput.style.borderColor = '';
          }
        });
      }
      saveBtn.addEventListener('click', handleSave);
    }
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  global.ProfileView = {
    render: render,
    init: init,
    // Exposed for testing / advanced callers; not required by the dashboard.
    makeTagManager: makeTagManager
  };
})(typeof window !== 'undefined' ? window : this);
