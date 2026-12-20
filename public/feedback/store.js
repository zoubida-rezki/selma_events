/* Salma Events — layout review
 * Shared data layer: storage keys, layout registry, CSV encode/decode.
 *
 * Loaded as a classic script in the browser (exposes window.FB) and required
 * by scripts/report.mjs in Node, so the CSV writer can never disagree with
 * itself between export and merge.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FB = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var KEYS = {
    notes: 'fb.v1.notes',
    reviewer: 'fb.v1.reviewer',
    exported: 'fb.v1.exported_at',
    draft: 'fb.v1.draft',
    deleted: 'fb.v1.deleted'
  };

  /* Column order is part of the contract: every reviewer's export uses it,
     and scripts/report.mjs refuses files whose header differs. */
  var HEADER = [
    'id',
    'created_at',
    'layout_id',
    'layout_name',
    'page',
    'section_index',
    'section_id',
    'section_heading',
    'target_label',
    'target_tag',
    'target_selector',
    'offset_x_pct',
    'offset_y_pct',
    'page_x',
    'page_y',
    'rating',
    'comment',
    'reviewer_id',
    'viewport_w',
    'viewport_h',
    'user_agent'
  ];

  /* One registry for the hub, the pages and the report. */
  var LAYOUTS = {
    '01': {
      name: 'Luxury Editorial',
      file: '01-luxury-editorial.html',
      blurb: 'Cream and antique gold. Oversized serif, editorial photo pairings, quiet restraint.',
      colors: ['#FAF7F0', '#A58A52', '#40372E']
    },
    '02': {
      name: 'Romantic Story',
      file: '02-romantic-story.html',
      blurb: 'Wine and rose. Arched portraits, a narrative flow from anticipation to memory.',
      colors: ['#F8EDDF', '#773B45', '#CFA8A1']
    },
    '03': {
      name: 'Grand Transformation',
      file: '03-grand-transformation.html',
      blurb: 'Near-black and gold. A before/after reveal, style filters, theatrical contrast.',
      colors: ['#171411', '#BFA366', '#302B28']
    },
    '04': {
      name: 'Cultural Atelier',
      file: '04-cultural-atelier.html',
      blurb: 'Heritage green and terracotta. Arched frames, ornamental rules, tradition forward.',
      colors: ['#F4EBDD', '#203C32', '#AE9053']
    }
  };

  /* ---------- ids ---------- */

  function uid() {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch (err) { /* fall through */ }
    return 'fb-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  var cachedReviewer = null;

  function getReviewerId() {
    if (cachedReviewer) return cachedReviewer;
    var id = null;
    try { id = localStorage.getItem(KEYS.reviewer); } catch (err) { /* storage blocked */ }
    if (!id) {
      id = uid();
      try { localStorage.setItem(KEYS.reviewer, id); } catch (err) { /* keep in memory */ }
    }
    cachedReviewer = id;
    return id;
  }

  /* ---------- storage ---------- */

  function storageAvailable() {
    if (typeof localStorage === 'undefined') return false;
    try {
      var probe = '__fb_probe__';
      localStorage.setItem(probe, '1');
      localStorage.removeItem(probe);
      return true;
    } catch (err) {
      return false;
    }
  }

  function loadNotes() {
    if (typeof localStorage === 'undefined') return [];
    try {
      var raw = localStorage.getItem(KEYS.notes);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(function (n) {
        return n && typeof n === 'object' && typeof n.id === 'string';
      });
    } catch (err) {
      return [];
    }
  }

  function writeNotes(notes) {
    try {
      localStorage.setItem(KEYS.notes, JSON.stringify(notes));
      return true;
    } catch (err) {
      return false;
    }
  }

  function saveNote(note) {
    if (!note || !note.id) return { ok: false, reason: 'invalid' };
    var notes = loadNotes();
    var at = -1;
    for (var i = 0; i < notes.length; i++) {
      if (notes[i].id === note.id) { at = i; break; }
    }
    if (at >= 0) notes[at] = note; else notes.push(note);
    if (!writeNotes(notes)) return { ok: false, reason: 'storage' };
    return { ok: true, notes: notes };
  }

  /* Deleting a note leaves a tombstone: the sheet is told to remove the row,
     and a re-sent save for that id can no longer resurrect it. */
  function deleteNote(id) {
    var removed = null;
    var notes = loadNotes().filter(function (n) {
      if (n.id === id) { removed = n; return false; }
      return true;
    });
    if (!writeNotes(notes)) return { ok: false, reason: 'storage' };
    if (!removed) return { ok: true, notes: notes, tombstone: null };

    var tombstones = loadTombstones();
    var existing = null;
    for (var i = 0; i < tombstones.length; i++) {
      if (tombstones[i].id === id) { existing = tombstones[i]; break; }
    }

    var tombstone = existing || {
      id: id,
      deleted_at: new Date().toISOString(),
      layout_id: removed.layout_id || '',
      layout_name: removed.layout_name || '',
      target_label: removed.target_label || '',
      comment: removed.comment || '',
      /* Kept so a delete still carries a full row: a collector running an older
         script treats it as an upsert of unchanged values instead of a blank. */
      note: removed,
      synced_at: ''
    };

    if (!existing) {
      tombstones.push(tombstone);
      writeTombstones(tombstones);
    }
    return { ok: true, notes: notes, tombstone: tombstone };
  }

  function loadTombstones() {
    if (typeof localStorage === 'undefined') return [];
    try {
      var raw = localStorage.getItem(KEYS.deleted);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(function (t) {
        return t && typeof t === 'object' && typeof t.id === 'string';
      });
    } catch (err) {
      return [];
    }
  }

  function writeTombstones(list) {
    try {
      localStorage.setItem(KEYS.deleted, JSON.stringify(list));
      return true;
    } catch (err) {
      return false;
    }
  }

  function pendingTombstones() {
    return loadTombstones().filter(function (t) { return !t.synced_at; });
  }

  function markTombstoneSynced(id, at) {
    var list = loadTombstones();
    var changed = false;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id && !list[i].synced_at) {
        list[i].synced_at = at || new Date().toISOString();
        changed = true;
      }
    }
    if (changed) writeTombstones(list);
    return changed;
  }

  /* Sent tombstones are kept for a week, then forgotten. */
  function pruneTombstones(days) {
    var cutoff = Date.now() - (days === undefined ? 7 : days) * 86400000;
    var kept = loadTombstones().filter(function (t) {
      if (!t.synced_at) return true;
      var at = new Date(t.synced_at).getTime();
      return isFinite(at) && at >= cutoff;
    });
    writeTombstones(kept);
  }

  /* Union by id, newest created_at wins. Used when a second tab writes. */
  function mergeById() {
    var map = new Map();
    for (var a = 0; a < arguments.length; a++) {
      var list = arguments[a] || [];
      for (var i = 0; i < list.length; i++) {
        var note = list[i];
        if (!note || !note.id) continue;
        var prev = map.get(note.id);
        if (!prev || String(note.created_at) >= String(prev.created_at)) map.set(note.id, note);
      }
    }
    return Array.from(map.values());
  }

  function exportedAt() {
    try { return localStorage.getItem(KEYS.exported) || null; } catch (err) { return null; }
  }

  function markExported(at) {
    try { localStorage.setItem(KEYS.exported, at || new Date().toISOString()); } catch (err) { /* ignore */ }
  }

  function readDraft() {
    try {
      var raw = localStorage.getItem(KEYS.draft);
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      return null;
    }
  }

  function writeDraft(draft) {
    try { localStorage.setItem(KEYS.draft, JSON.stringify(draft)); } catch (err) { /* ignore */ }
  }

  function clearDraft() {
    try { localStorage.removeItem(KEYS.draft); } catch (err) { /* ignore */ }
  }

  /* ---------- CSV ---------- */

  /* RFC 4180 field. Also neutralises spreadsheet formulas, because comments
     are free text and someone will eventually type "=HYPERLINK(...)". */
  function esc(value) {
    var s = value === null || value === undefined ? '' : String(value);
    s = s.replace(/\r\n?/g, '\n');
    if (/^[=+\-@\t]/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCsv(notes, options) {
    var bom = options && options.bom;
    var rows = (notes || []).slice().sort(function (a, b) {
      return String(a.created_at).localeCompare(String(b.created_at));
    });
    var out = (bom ? '\uFEFF' : '') + HEADER.join(',') + '\r\n';
    for (var i = 0; i < rows.length; i++) {
      out += HEADER.map(function (key) { return esc(rows[i][key]); }).join(',') + '\r\n';
    }
    return out;
  }

  /* Lenient RFC 4180 reader: handles quoted fields, embedded commas and
     newlines, doubled quotes, CRLF, and a leading BOM. */
  function parseCsv(text) {
    if (typeof text !== 'string') return [];
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    var rows = [];
    var row = [];
    var field = '';
    var quoted = false;
    var i = 0;

    while (i < text.length) {
      var ch = text[i];
      if (quoted) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          quoted = false; i += 1; continue;
        }
        field += ch; i += 1; continue;
      }
      if (ch === '"') { quoted = true; i += 1; continue; }
      if (ch === ',') { row.push(field); field = ''; i += 1; continue; }
      if (ch === '\r') { i += 1; continue; }
      if (ch === '\n') {
        row.push(field);
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = []; field = ''; i += 1; continue;
      }
      field += ch; i += 1;
    }
    row.push(field);
    if (row.length > 1 || row[0] !== '') rows.push(row);
    return rows;
  }

  function recordsFromCsv(text, options) {
    var lenient = !!(options && options.lenient);
    var rows = parseCsv(text);
    if (!rows.length) return { records: [], error: 'empty file' };
    var header = rows[0].map(function (h) { return h.trim(); });
    var headerOk = HEADER.every(function (key, idx) { return header[idx] === key; });
    var lengthOk = lenient ? header.length >= HEADER.length : header.length === HEADER.length;
    if (!headerOk || !lengthOk) {
      return { records: [], error: 'unexpected header' };
    }
    var records = [];
    for (var r = 1; r < rows.length; r++) {
      var cells = rows[r];
      if (!cells.length || (cells.length === 1 && cells[0] === '')) continue;
      var rec = {};
      for (var c = 0; c < HEADER.length; c++) rec[HEADER[c]] = cells[c] === undefined ? '' : cells[c];
      /* Lenient mode keeps trailing columns too, so a Sheet export's
         `deleted` / `deleted_at` flags survive into the report. */
      if (lenient) {
        for (var e = HEADER.length; e < header.length; e++) {
          if (!header[e]) continue;
          rec[header[e]] = cells[e] === undefined ? '' : cells[e];
        }
      }
      if (rec.id) records.push(rec);
    }
    return { records: records, error: null };
  }

  /* ---------- delivery ----------
   * Optional one-way POST to a Google Apps Script web app (see SHEET-SETUP.md).
   * The browser copy is always written first, so a failed send never loses a
   * note. Sends use mode:'no-cors' with a text/plain body, which is what Apps
   * Script accepts without a preflight; the response is opaque by design, so
   * success means "dispatched", not "stored". The sheet upserts by id, which
   * makes re-sending safe.
   */

  function syncConfig() {
    var cfg = (typeof window !== 'undefined' && window.FB_CONFIG) || {};
    return {
      endpoint: cfg.sheetEndpoint || '',
      token: cfg.sheetToken || ''
    };
  }

  function pendingNotes() {
    return loadNotes().filter(function (n) { return !n.synced_at; });
  }

  function markSynced(id, at) {
    var notes = loadNotes();
    var changed = false;
    for (var i = 0; i < notes.length; i++) {
      if (notes[i].id === id && !notes[i].synced_at) {
        notes[i].synced_at = at || new Date().toISOString();
        changed = true;
      }
    }
    if (changed) writeNotes(notes);
    return changed;
  }

  function syncNote(note, cfg) {
    cfg = cfg || syncConfig();
    if (!cfg.endpoint) return Promise.resolve({ ok: false, reason: 'disabled' });
    if (typeof fetch !== 'function') return Promise.resolve({ ok: false, reason: 'unsupported' });

    var payload = {};
    for (var key in note) {
      if (Object.prototype.hasOwnProperty.call(note, key)) payload[key] = note[key];
    }
    payload.token = cfg.token;

    return fetch(cfg.endpoint, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      keepalive: true
    }).then(function () {
      markSynced(note.id);
      return { ok: true, id: note.id };
    }).catch(function () {
      return { ok: false, id: note.id, reason: 'network' };
    });
  }

  function syncDeletion(tombstone, cfg) {
    cfg = cfg || syncConfig();
    if (!cfg.endpoint) return Promise.resolve({ ok: false, reason: 'disabled' });
    if (typeof fetch !== 'function') return Promise.resolve({ ok: false, reason: 'unsupported' });

    var payload = {};
    if (tombstone.note) {
      for (var key in tombstone.note) {
        if (Object.prototype.hasOwnProperty.call(tombstone.note, key)) {
          payload[key] = tombstone.note[key];
        }
      }
    }
    payload.action = 'delete';
    payload.id = tombstone.id;
    payload.deleted = true;
    payload.deleted_at = tombstone.deleted_at || new Date().toISOString();
    payload.revision = (Number(tombstone.note && tombstone.note.revision) || 1) + 1;
    payload.updated_at = payload.deleted_at;
    payload.token = cfg.token;

    return fetch(cfg.endpoint, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      keepalive: true
    }).then(function () {
      markTombstoneSynced(tombstone.id);
      return { ok: true, id: tombstone.id };
    }).catch(function () {
      return { ok: false, id: tombstone.id, reason: 'network' };
    });
  }

  /* Retry every unsent save and every unsent deletion. */
  function syncPending(cfg) {
    cfg = cfg || syncConfig();
    if (!cfg.endpoint) {
      return Promise.resolve({ attempted: 0, sent: 0, deletions: 0, deletionsSent: 0, disabled: true });
    }
    var notes = pendingNotes();
    var deletions = pendingTombstones();

    return Promise.all([
      Promise.all(notes.map(function (note) { return syncNote(note, cfg); })),
      Promise.all(deletions.map(function (tomb) { return syncDeletion(tomb, cfg); }))
    ]).then(function (results) {
      pruneTombstones();
      return {
        attempted: notes.length,
        sent: results[0].filter(function (r) { return r.ok; }).length,
        deletions: deletions.length,
        deletionsSent: results[1].filter(function (r) { return r.ok; }).length
      };
    });
  }

  /* Re-send everything. Safe because the sheet upserts saves by id and
     deleting an absent row is a no-op. */
  function syncAll(cfg) {
    cfg = cfg || syncConfig();
    if (!cfg.endpoint) {
      return Promise.resolve({ attempted: 0, sent: 0, deletions: 0, deletionsSent: 0, disabled: true });
    }
    var notes = loadNotes();
    var deletions = loadTombstones();

    return Promise.all([
      Promise.all(notes.map(function (note) { return syncNote(note, cfg); })),
      Promise.all(deletions.map(function (tomb) { return syncDeletion(tomb, cfg); }))
    ]).then(function (results) {
      pruneTombstones();
      return {
        attempted: notes.length,
        sent: results[0].filter(function (r) { return r.ok; }).length,
        deletions: deletions.length,
        deletionsSent: results[1].filter(function (r) { return r.ok; }).length
      };
    });
  }

  return {
    KEYS: KEYS,
    HEADER: HEADER,
    LAYOUTS: LAYOUTS,
    uid: uid,
    getReviewerId: getReviewerId,
    storageAvailable: storageAvailable,
    loadNotes: loadNotes,
    saveNote: saveNote,
    deleteNote: deleteNote,
    mergeById: mergeById,
    exportedAt: exportedAt,
    markExported: markExported,
    readDraft: readDraft,
    writeDraft: writeDraft,
    clearDraft: clearDraft,
    esc: esc,
    toCsv: toCsv,
    parseCsv: parseCsv,
    recordsFromCsv: recordsFromCsv,
    syncConfig: syncConfig,
    pendingNotes: pendingNotes,
    markSynced: markSynced,
    syncNote: syncNote,
    loadTombstones: loadTombstones,
    pendingTombstones: pendingTombstones,
    markTombstoneSynced: markTombstoneSynced,
    syncDeletion: syncDeletion,
    syncPending: syncPending,
    syncAll: syncAll
  };
});
