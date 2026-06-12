(function (window) {
  'use strict';

  const KEYS = {
    PROFILE: 'cdn_profile',
    DAILY_LOGS: 'cdn_daily_logs',
    TOKENS: 'cdn_tokens',
    REPORTS: 'cdn_reports',
    EVALUATIONS: 'cdn_evaluations',
  };

  const QUOTA_MESSAGE = 'Armazenamento cheio. Exporte seus dados antes de continuar.';

  function generateUUID() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    // Fallback for older browsers.
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function _read(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw === null || raw === undefined) return fallback;
      const parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (e) {
      return fallback;
    }
  }

  function _write(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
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

  function _nowISO() {
    return new Date().toISOString();
  }

  const CDNStorage = {
    generateUUID: generateUUID,

    getProfile() {
      return _read(KEYS.PROFILE, null);
    },

    saveProfile(profile) {
      const current = _read(KEYS.PROFILE, null) || {};
      const merged = Object.assign({}, current, profile, { updatedAt: _nowISO() });
      _write(KEYS.PROFILE, merged);
      return merged;
    },

    getDailyLogs() {
      const logs = _read(KEYS.DAILY_LOGS, []);
      if (!Array.isArray(logs)) return [];
      return logs.slice().sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    },

    saveDailyLog(log) {
      const logs = _read(KEYS.DAILY_LOGS, []);
      const list = Array.isArray(logs) ? logs : [];
      const idx = list.findIndex((l) => l && l.date === log.date);
      const merged =
        idx >= 0
          ? Object.assign({}, list[idx], log, { updatedAt: _nowISO() })
          : Object.assign({}, log, { updatedAt: _nowISO() });
      if (idx >= 0) {
        list[idx] = merged;
      } else {
        list.push(merged);
      }
      _write(KEYS.DAILY_LOGS, list);
      return merged;
    },

    getLogByDate(date) {
      const logs = _read(KEYS.DAILY_LOGS, []);
      if (!Array.isArray(logs)) return null;
      const found = logs.find((l) => l && l.date === date);
      return found || null;
    },

    getTokens() {
      const tokens = _read(KEYS.TOKENS, []);
      return Array.isArray(tokens) ? tokens : [];
    },

    createToken(expirationMs, notes) {
      const tokens = this.getTokens();
      const createdAt = Date.now();
      const token = {
        id: generateUUID(),
        createdAt: new Date(createdAt).toISOString(),
        expiresAt: new Date(createdAt + Number(expirationMs)).toISOString(),
        isRevoked: false,
        notes: notes,
      };
      tokens.push(token);
      _write(KEYS.TOKENS, tokens);
      return token;
    },

    revokeToken(id) {
      const tokens = this.getTokens();
      const idx = tokens.findIndex((t) => t && t.id === id);
      if (idx < 0) return false;
      tokens[idx] = Object.assign({}, tokens[idx], { isRevoked: true });
      _write(KEYS.TOKENS, tokens);
      return true;
    },

    isTokenValid(id) {
      const tokens = this.getTokens();
      const token = tokens.find((t) => t && t.id === id);
      if (!token) return false;
      if (token.isRevoked) return false;
      const expiresAt = new Date(token.expiresAt).getTime();
      if (Number.isNaN(expiresAt)) return false;
      return Date.now() < expiresAt;
    },

    getReports() {
      const reports = _read(KEYS.REPORTS, []);
      return Array.isArray(reports) ? reports : [];
    },

    saveReport(report) {
      const reports = this.getReports();
      const record = Object.assign({}, report);
      if (!record.id) record.id = generateUUID();
      if (!record.createdAt) record.createdAt = _nowISO();
      reports.push(record);
      _write(KEYS.REPORTS, reports);
      return record;
    },

    getReportsByChild(childId) {
      return this.getReports().filter((r) => r && r.childId === childId);
    },

    getEvaluations() {
      const evaluations = _read(KEYS.EVALUATIONS, []);
      return Array.isArray(evaluations) ? evaluations : [];
    },

    saveEvaluation(record) {
      const evaluations = this.getEvaluations();
      const entry = Object.assign({}, record);
      if (!entry.id) entry.id = generateUUID();
      if (!entry.createdAt) entry.createdAt = _nowISO();
      evaluations.push(entry);
      _write(KEYS.EVALUATIONS, evaluations);
      return entry;
    },
  };

  window.CDNStorage = CDNStorage;
})(window);
