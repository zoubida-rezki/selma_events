/* Salma Events — layout review
 * Right-click anywhere in a layout to leave a note on that exact spot.
 *
 * Notes are stored in this browser (localStorage) and, when a collector is
 * configured in config.js, also posted to the review sheet. No CSV export UI
 * lives on the pages; the hub is now only instructions and links.
 *
 * Depends on feedback/store.js (window.FB), which must load first.
 */
(function () {
  'use strict';

  var FB = window.FB;
  if (!FB) {
    if (window.console) console.warn('[feedback] store.js did not load');
    return;
  }

  var PAGE = (location.pathname.split('/').pop() || 'index.html') || 'index.html';
  var LAYOUT_ID = document.documentElement.getAttribute('data-layout-id') ||
    (PAGE.match(/^(\d{2})/) || [])[1] || 'page';
  var LAYOUT_NAME = document.documentElement.getAttribute('data-layout-name') ||
    (FB.LAYOUTS[LAYOUT_ID] && FB.LAYOUTS[LAYOUT_ID].name) || 'Layout';
  var HUB_URL = 'index.html';
  var MAX_COMMENT = 2000;
  var DRAFT_TTL_MS = 12 * 60 * 60 * 1000;

  var STORAGE_OK = FB.storageAvailable();
  var BANNER_KEY = 'fb.banner.dismissed';
  var RING = '#111111';

  var TARGET_SELECTOR = [
    '[data-fb]', 'section', 'article', 'header', 'footer', 'nav',
    '.photo', 'h1', 'h2', 'h3', 'p', 'form', 'figure', 'blockquote'
  ].join(', ');

  var SCOPE_SELECTOR = 'main, header, footer, nav';

  var state = {
    menuOpen: false,
    dialogOpen: false,
    mode: 'new',
    anchor: { x: 0, y: 0 },
    target: null,
    editingId: null,
    lastFocus: null,
    pageNotes: [],
    pins: new Map()
  };

  var ui = {};

  /* ------------------------------------------------------------ helpers --- */

  function textOf(node) {
    if (!node) return '';
    return String(node.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  }

  function clampPct(value, size) {
    if (!size) return 0;
    var pct = (value / size) * 100;
    if (!isFinite(pct)) return 0;
    return Math.round(Math.min(100, Math.max(0, pct)) * 10) / 10;
  }

  function cssPath(el) {
    var parts = [];
    var node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node.id) {
        parts.unshift('#' + cssEscape(node.id));
        break;
      }
      if (node === document.body) break;
      var sel = node.localName;
      var classes = Array.prototype.slice.call(node.classList)
        .filter(function (c) { return c.indexOf('fb-') !== 0; })
        .slice(0, 2);
      if (classes.length) sel += '.' + classes.map(cssEscape).join('.');
      var parent = node.parentElement;
      if (parent) {
        var same = Array.prototype.filter.call(parent.children, function (c) {
          return c.localName === node.localName;
        });
        if (same.length > 1) sel += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
      }
      parts.unshift(sel);
      node = node.parentElement;
    }
    return parts.join(' > ');
  }

  function sectionInfo(node) {
    var section = node.closest ? node.closest('section') : null;
    if (section) {
      var all = Array.prototype.slice.call(document.querySelectorAll('section'));
      var idx = all.indexOf(section) + 1;
      return {
        index: idx,
        id: section.id || 'section-' + idx,
        heading: textOf(section.querySelector('h1, h2, h3'))
      };
    }
    var header = node.closest ? node.closest('header') : null;
    if (header) {
      return { index: 0, id: 'hero', heading: textOf(header.querySelector('h1, h2, h3')) };
    }
    if (node.closest && node.closest('nav')) {
      return { index: 0, id: 'nav', heading: 'Navigation' };
    }
    if (node.closest && node.closest('footer')) {
      return { index: 0, id: 'footer', heading: 'Footer' };
    }
    return { index: 0, id: 'page', heading: '' };
  }

  function nearestHeading(target, fallback) {
    if (/^h[1-3]$/i.test(target.tagName)) {
      var own = textOf(target);
      if (own) return own;
    }
    var inside = target.querySelector ? target.querySelector('h1, h2, h3') : null;
    if (inside) {
      var t = textOf(inside);
      if (t) return t;
    }
    var node = target;
    while (node && node !== document.body) {
      var sib = node.previousElementSibling;
      while (sib) {
        if (/^h[1-3]$/i.test(sib.tagName) && textOf(sib)) return textOf(sib);
        var nested = sib.querySelector ? sib.querySelector('h1, h2, h3') : null;
        if (nested && textOf(nested)) return textOf(nested);
        sib = sib.previousElementSibling;
      }
      node = node.parentElement;
    }
    return fallback || '';
  }

  function labelFor(target, fallback) {
    var explicit = target.getAttribute && (target.getAttribute('data-fb-label') ||
      target.getAttribute('aria-label'));
    if (explicit && explicit.trim()) return explicit.trim().slice(0, 120);
    var heading = nearestHeading(target, fallback);
    if (heading) return heading.slice(0, 120);
    var own = textOf(target);
    if (own) return own.slice(0, 90);
    return target.tagName.toLowerCase();
  }

  function resolveTarget(node) {
    var found = node && node.closest ? node.closest(TARGET_SELECTOR) : null;
    return found || document.querySelector('main') || document.body;
  }

  /* Anchor jumps must land below the sticky page header, not under it. */
  function syncNavOffset() {
    var nav = document.querySelector('body > nav');
    if (!nav) return;
    document.documentElement.style.scrollPaddingTop = (nav.offsetHeight + 12) + 'px';
  }

  function describe(target, clientX, clientY) {
    var section = sectionInfo(target);
    var rect = target.getBoundingClientRect();
    return {
      layout_id: LAYOUT_ID,
      layout_name: LAYOUT_NAME,
      page: PAGE,
      section_index: section.index,
      section_id: section.id,
      section_heading: section.heading,
      target_label: labelFor(target, section.heading),
      target_tag: target.tagName.toLowerCase(),
      target_selector: cssPath(target),
      offset_x_pct: clampPct(clientX - rect.left, rect.width),
      offset_y_pct: clampPct(clientY - rect.top, rect.height),
      page_x: Math.round(clientX + window.scrollX),
      page_y: Math.round(clientY + window.scrollY),
      reviewer_id: FB.getReviewerId(),
      viewport_w: window.innerWidth,
      viewport_h: window.innerHeight,
      user_agent: navigator.userAgent
    };
  }

  function ratingText(rating) {
    return 'rated ' + rating + '/5';
  }

  function safeQuery(selector) {
    if (!selector) return null;
    try { return document.querySelector(selector); } catch (err) { return null; }
  }

  /* The pin ring has to contrast with whatever sits behind it: dark on the
     light layouts, white on the dark one. */
  function computeRing() {
    if (LAYOUT_ID === '03') return '#ffffff';
    try {
      var bg = window.getComputedStyle(document.body).backgroundColor || '';
      var match = /rgba?\(([^)]+)\)/.exec(bg);
      if (!match) return '#111111';
      var parts = match[1].split(',').map(function (value) { return parseFloat(value); });
      if (parts.length >= 4 && parts[3] < 0.5) return '#111111';
      var luminance = (0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2]) / 255;
      return luminance < 0.45 ? '#ffffff' : '#111111';
    } catch (err) {
      return '#111111';
    }
  }

  /* --------------------------------------------------------------- menu --- */

  function buildMenu() {
    var menu = document.createElement('div');
    menu.className = 'fb-ui fb-menu';
    menu.id = 'fb-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Feedback for this spot');
    menu.hidden = true;
    menu.innerHTML =
      '<div class="fb-menu-head">' +
        '<p class="fb-eyebrow">Feedback on</p>' +
        '<p class="fb-menu-target" id="fb-menu-target"></p>' +
      '</div>' +
      '<button type="button" class="fb-menu-item" role="menuitem" data-act="note">' +
        '<span class="fb-ico" aria-hidden="true">\u270E</span><span>Leave feedback</span>' +
      '</button>' +
      '<button type="button" class="fb-menu-item" role="menuitem" data-act="link" hidden>' +
        '<span class="fb-ico" aria-hidden="true">\u2197</span><span>Open link in new tab</span>' +
      '</button>';
    document.body.appendChild(menu);
    ui.menu = menu;
    ui.menuTarget = menu.querySelector('#fb-menu-target');
    menu.addEventListener('click', onMenuClick);
    menu.addEventListener('keydown', onMenuKey);
  }

  function openMenu(x, y, origin) {
    if (!STORAGE_OK) {
      toast('This browser is blocking saved notes.');
      return;
    }
    var target = resolveTarget(origin);
    var desc = describe(target, x, y);
    state.target = { el: target, desc: desc };
    state.anchor = { x: x, y: y };

    ui.menuTarget.textContent = desc.target_label;

    var link = origin.closest ? origin.closest('a[href]') : null;
    var linkBtn = ui.menu.querySelector('[data-act="link"]');
    if (link && link.href && !/^javascript:/i.test(link.href)) {
      linkBtn.hidden = false;
      linkBtn.dataset.href = link.href;
    } else {
      linkBtn.hidden = true;
      delete linkBtn.dataset.href;
    }

    ui.menu.hidden = false;
    state.menuOpen = true;
    placeMenu(x, y);
    ui.menu.querySelector('[data-act="note"]').focus();
  }

  function placeMenu(x, y) {
    var rect = ui.menu.getBoundingClientRect();
    var pad = 8;
    var left = x + 2;
    var top = y + 2;
    if (left + rect.width > window.innerWidth - pad) {
      left = Math.max(pad, window.innerWidth - rect.width - pad);
    }
    if (top + rect.height > window.innerHeight - pad) {
      top = Math.max(pad, y - rect.height - 2);
    }
    ui.menu.style.left = left + 'px';
    ui.menu.style.top = top + 'px';
  }

  function closeMenu() {
    if (!ui.menu) return;
    ui.menu.hidden = true;
    state.menuOpen = false;
  }

  function onMenuClick(event) {
    var btn = event.target.closest('[data-act]');
    if (!btn) return;
    var act = btn.dataset.act;
    if (act === 'link') {
      var href = btn.dataset.href;
      closeMenu();
      if (href) window.open(href, '_blank', 'noopener');
      return;
    }
    if (act === 'note') {
      var anchor = { x: state.anchor.x, y: state.anchor.y };
      closeMenu();
      openDialog('new', anchor);
    }
  }

  function onMenuKey(event) {
    var items = Array.prototype.slice.call(ui.menu.querySelectorAll('[role="menuitem"]'))
      .filter(function (b) { return !b.hidden; });
    var at = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(at + 1) % items.length].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(at - 1 + items.length) % items.length].focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
    } else if (event.key === 'Tab') {
      closeMenu();
    }
  }

  /* ------------------------------------------------------------- dialog --- */

  function buildDialog() {
    var wrap = document.createElement('div');
    wrap.className = 'fb-ui fb-backdrop';
    wrap.hidden = true;
    wrap.innerHTML =
      '<form class="fb-card" id="fb-form" novalidate aria-labelledby="fb-target">' +
        '<div class="fb-dialog-head">' +
          '<p class="fb-eyebrow">Feedback on</p>' +
          '<p class="fb-target" id="fb-target"></p>' +
          '<p class="fb-sub" id="fb-sub"></p>' +
        '</div>' +
        '<fieldset class="fb-rating">' +
          '<legend>How is this spot? <span class="fb-req">required</span></legend>' +
          '<div class="fb-stars">' +
            [1, 2, 3, 4, 5].map(function (n) {
              return '<input class="fb-radio" type="radio" name="fb-rating" id="fb-r' + n +
                '" value="' + n + '"><label class="fb-star-label" for="fb-r' + n + '">' +
                '<span class="fb-star" aria-hidden="true">\u2605</span>' +
                '<span class="fb-num">' + n + '</span></label>';
            }).join('') +
          '</div>' +
          '<p class="fb-hint">1 = needs work &middot; 5 = love it</p>' +
        '</fieldset>' +
        '<label class="fb-label" for="fb-comment">Comment <span class="fb-req">required</span></label>' +
        '<textarea id="fb-comment" rows="4" maxlength="' + MAX_COMMENT + '" ' +
          'placeholder="What works, what doesn\u2019t\u2026"></textarea>' +
        '<div class="fb-meta">' +
          '<span class="fb-count" id="fb-count">0 / ' + MAX_COMMENT + '</span>' +
          '<span class="fb-error" id="fb-error" role="alert"></span>' +
        '</div>' +
        '<div class="fb-actions">' +
          '<button type="button" class="fb-btn fb-btn--danger" data-act="delete" hidden>Delete</button>' +
          '<span class="fb-grow"></span>' +
          '<button type="button" class="fb-btn" data-act="cancel">Cancel</button>' +
          '<button type="submit" class="fb-btn fb-btn--primary" id="fb-save">Save note</button>' +
        '</div>' +
      '</form>';
    document.body.appendChild(wrap);

    ui.backdrop = wrap;
    ui.card = wrap.querySelector('.fb-card');
    ui.form = wrap.querySelector('#fb-form');
    ui.target = wrap.querySelector('#fb-target');
    ui.sub = wrap.querySelector('#fb-sub');
    ui.comment = wrap.querySelector('#fb-comment');
    ui.count = wrap.querySelector('#fb-count');
    ui.error = wrap.querySelector('#fb-error');
    ui.save = wrap.querySelector('#fb-save');
    ui.delete = wrap.querySelector('[data-act="delete"]');

    ui.form.addEventListener('submit', onSubmit);
    ui.form.addEventListener('click', onDialogClick);
    ui.comment.addEventListener('input', onCommentInput);
    wrap.addEventListener('keydown', onDialogKey);
  }

  function resetDialog() {
    ui.form.reset();
    ui.comment.value = '';
    ui.count.textContent = '0 / ' + MAX_COMMENT;
    ui.error.textContent = '';
    ui.comment.removeAttribute('aria-invalid');
    ui.comment.style.borderColor = '';
  }

  function openDialog(mode, anchor, note) {
    var desc = mode === 'edit' ? null : state.target && state.target.desc;
    if (mode === 'new' && !desc) return;

    state.mode = mode;
    state.anchor = anchor || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    state.editingId = note ? note.id : null;
    state.lastFocus = document.activeElement;

    resetDialog();

    if (mode === 'edit') {
      ui.target.textContent = note.target_label || 'This spot';
      ui.sub.textContent = [note.section_heading, ratingText(note.rating)]
        .filter(Boolean).join(' \u00B7 ');
      var radio = ui.form.querySelector('input[name="fb-rating"][value="' + note.rating + '"]');
      if (radio) radio.checked = true;
      ui.comment.value = note.comment || '';
      ui.delete.hidden = false;
      ui.save.textContent = 'Update note';
    } else {
      ui.target.textContent = desc.target_label;
      ui.sub.textContent = desc.section_heading || (desc.section_id ? desc.section_id : '');
      ui.delete.hidden = true;
      ui.save.textContent = 'Save note';

      var draft = FB.readDraft();
      if (draft && draft.page === PAGE && draft.selector === desc.target_selector &&
          Date.now() - Number(draft.ts || 0) < DRAFT_TTL_MS) {
        var draftRadio = ui.form.querySelector('input[name="fb-rating"][value="' + draft.rating + '"]');
        if (draftRadio) draftRadio.checked = true;
        ui.comment.value = draft.comment || '';
      }
    }

    updateCount();
    ui.backdrop.hidden = false;
    state.dialogOpen = true;
    placeCard(state.anchor);

    window.requestAnimationFrame(function () {
      if (mode === 'edit') {
        ui.comment.focus();
      } else {
        var star = ui.form.querySelector('#fb-r1');
        if (star) star.focus(); else ui.comment.focus();
      }
    });
  }

  function placeCard(anchor) {
    if (window.matchMedia('(max-width: 640px)').matches) {
      ui.card.style.left = '';
      ui.card.style.top = '';
      return;
    }
    ui.card.style.left = '0px';
    ui.card.style.top = '0px';
    var rect = ui.card.getBoundingClientRect();
    var pad = 16;
    var maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    var maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    var left = Math.min(Math.max(pad, anchor.x - 48), maxLeft);
    var top = anchor.y + 18;
    if (top + rect.height > window.innerHeight - pad) top = anchor.y - rect.height - 18;
    ui.card.style.left = left + 'px';
    ui.card.style.top = Math.min(Math.max(pad, top), maxTop) + 'px';
  }

  function closeDialog(keepFocus) {
    ui.backdrop.hidden = true;
    state.dialogOpen = false;
    state.editingId = null;
    if (!keepFocus && state.lastFocus && typeof state.lastFocus.focus === 'function') {
      state.lastFocus.focus();
    }
  }

  function showError(message, field) {
    ui.error.textContent = message;
    if (field) {
      field.setAttribute('aria-invalid', 'true');
      field.style.borderColor = 'var(--fb-danger)';
      field.focus();
    }
  }

  function updateCount() {
    var n = ui.comment.value.length;
    ui.count.textContent = n + ' / ' + MAX_COMMENT;
  }

  function onCommentInput() {
    updateCount();
    if (ui.error.textContent) {
      ui.error.textContent = '';
      ui.comment.removeAttribute('aria-invalid');
      ui.comment.style.borderColor = '';
    }
    if (state.mode === 'new' && state.target) {
      var ratingInput = ui.form.querySelector('input[name="fb-rating"]:checked');
      FB.writeDraft({
        page: PAGE,
        selector: state.target.desc.target_selector,
        rating: ratingInput ? Number(ratingInput.value) : 0,
        comment: ui.comment.value,
        ts: Date.now()
      });
    }
  }

  function onSubmit(event) {
    event.preventDefault();
    if (!state.dialogOpen) return;
    var ratingInput = ui.form.querySelector('input[name="fb-rating"]:checked');
    var rating = ratingInput ? Number(ratingInput.value) : 0;
    var comment = ui.comment.value.trim();

    if (!rating) {
      showError('Choose a rating from 1 to 5.', ui.form.querySelector('#fb-r1'));
      return;
    }
    if (comment.length < 3) {
      showError('Add a short comment so the note is useful.', ui.comment);
      return;
    }

    var now = new Date().toISOString();
    var note;

    if (state.mode === 'edit') {
      var existing = FB.loadNotes().filter(function (n) { return n.id === state.editingId; })[0];
      if (!existing) {
        showError('That note is no longer saved.');
        return;
      }
      note = Object.assign({}, existing, {
        rating: rating,
        comment: comment,
        updated_at: now,
        revision: (Number(existing.revision) || 1) + 1,
        synced_at: ''            // a new revision is appended; history is never rewritten
      });
    } else {
      note = Object.assign({}, state.target.desc, {
        id: FB.uid(),
        created_at: now,
        revision: 1,
        rating: rating,
        comment: comment
      });
    }

    var result = FB.saveNote(note);
    if (!result.ok) {
      showError('Couldn\u2019t save \u2014 this browser is blocking storage.');
      return;
    }

    FB.clearDraft();
    var wasEdit = state.mode === 'edit';
    closeDialog(true);
    refreshPins();
    updateBanner();

    var remote = FB.syncConfig().endpoint;
    if (remote) {
      toast(wasEdit ? 'Note updated \u2014 sending' : 'Saved \u2014 sending');
      FB.syncNote(note).then(function (res) {
        if (res.ok) toast('Sent to Salma Events');
      });
    } else {
      toast(wasEdit ? 'Note updated' : 'Saved on this device');
    }

    var pin = state.pins.get(note.id);
    if (pin) {
      pin.classList.add('is-focus');
      pin.focus({ preventScroll: true });
    }
  }

  function onDialogClick(event) {
    var btn = event.target.closest('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'cancel') {
      closeDialog();
    } else if (btn.dataset.act === 'delete') {
      if (!window.confirm('Delete this note? It cannot be undone.')) return;
      var removed = FB.deleteNote(state.editingId);
      if (!removed.ok) {
        showError('Couldn\u2019t delete \u2014 storage is blocked.');
        return;
      }
      closeDialog(true);
      refreshPins();
      updateBanner();

      if (removed.tombstone && FB.syncConfig().endpoint) {
        toast('Deleted \u2014 removing it from the sheet');
        FB.syncDeletion(removed.tombstone).then(function (res) {
          if (res.ok) toast('Removed from the sheet');
        });
      } else {
        toast('Note deleted');
      }
    }
  }

  function onDialogKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeDialog();
      return;
    }
    if (event.key !== 'Tab') return;

    var nodes = Array.prototype.slice.call(
      ui.form.querySelectorAll('button, textarea, input:not([type="hidden"])')
    ).filter(function (n) {
      return !n.disabled && !n.hidden && (n.offsetWidth || n.offsetHeight || n.getClientRects().length);
    });
    if (!nodes.length) return;
    var first = nodes[0];
    var last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /* --------------------------------------------------------------- pins --- */

  function buildPins() {
    var layer = document.createElement('div');
    layer.className = 'fb-ui fb-pins';
    layer.setAttribute('aria-hidden', 'false');
    document.body.appendChild(layer);
    ui.pins = layer;
  }

  function pinPosition(note) {
    var el = safeQuery(note.target_selector);
    if (el) {
      var rect = el.getBoundingClientRect();
      return {
        x: rect.left + window.scrollX + (rect.width * Number(note.offset_x_pct || 0)) / 100,
        y: rect.top + window.scrollY + (rect.height * Number(note.offset_y_pct || 0)) / 100
      };
    }
    return { x: Number(note.page_x) || 0, y: Number(note.page_y) || 0 };
  }

  function refreshPins() {
    var notes = FB.loadNotes().filter(function (n) { return n.page === PAGE; });
    state.pageNotes = notes;
    state.pins.clear();
    ui.pins.textContent = '';

    notes.forEach(function (note, index) {
      var pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'fb-pin';
      pin.style.setProperty('--fb-ring', RING);
      pin.textContent = String(index + 1);
      pin.setAttribute('aria-label',
        'Your note ' + (index + 1) + ' on ' + (note.target_label || 'this spot') +
        ', ' + ratingText(note.rating));
      pin.addEventListener('click', function () {
        var rect = pin.getBoundingClientRect();
        openDialog('edit', { x: rect.left + rect.width / 2, y: rect.top }, note);
      });
      ui.pins.appendChild(pin);
      state.pins.set(note.id, pin);
    });

    positionPins();
  }

  function positionPins() {
    state.pageNotes.forEach(function (note) {
      var pin = state.pins.get(note.id);
      if (!pin) return;
      var pos = pinPosition(note);
      pin.style.left = pos.x + 'px';
      pin.style.top = pos.y + 'px';
    });
  }

  /* --------------------------------------------------------- pill/banner --- */

  function buildPill() {
    var pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'fb-ui fb-pill';
    pill.setAttribute('aria-keyshortcuts', 'Alt+F');
    pill.setAttribute('title', 'Right-click anywhere to leave feedback');
    pill.innerHTML = '<span class="fb-ico" aria-hidden="true">\u270E</span><span>Feedback</span>';
    pill.addEventListener('click', openAtViewportCenter);
    document.body.appendChild(pill);
    ui.pill = pill;
  }

  function buildHome() {
    var link = document.createElement('a');
    link.className = 'fb-ui fb-home';
    link.href = HUB_URL;
    link.setAttribute('aria-label', 'Back to the review home');
    link.innerHTML = '<span class="fb-home-arrow" aria-hidden="true">\u2190</span>' +
      '<span class="fb-home-label">Review home</span>';
    document.body.appendChild(link);
    ui.home = link;
  }

  function buildBanner() {
    var banner = document.createElement('div');
    banner.className = 'fb-ui fb-banner';
    banner.hidden = true;
    banner.innerHTML =
      '<p class="fb-banner-text" id="fb-banner-text"></p>' +
      '<a class="fb-banner-link" id="fb-banner-link" href="' + HUB_URL + '">Review home</a>' +
      '<button type="button" class="fb-banner-close" aria-label="Dismiss">\u00D7</button>';
    document.body.appendChild(banner);

    banner.querySelector('.fb-banner-close').addEventListener('click', function () {
      try { sessionStorage.setItem(BANNER_KEY, '1'); } catch (err) { /* ignore */ }
      banner.hidden = true;
    });
    ui.banner = banner;
    ui.bannerText = banner.querySelector('#fb-banner-text');
    ui.bannerLink = banner.querySelector('#fb-banner-link');
  }

  function updateBanner() {
    if (!ui.banner) return;

    if (!STORAGE_OK) {
      ui.bannerText.textContent = 'Saved notes are blocked in this browser. Open the review link in a normal window.';
      ui.bannerLink.hidden = true;
      ui.banner.hidden = false;
      return;
    }

    var total = FB.loadNotes().length;
    var dismissed = false;
    try { dismissed = sessionStorage.getItem(BANNER_KEY) === '1'; } catch (err) { /* ignore */ }

    if (!total || dismissed) {
      ui.banner.hidden = true;
      return;
    }

    ui.bannerText.textContent = total + (total === 1 ? ' note' : ' notes') + ' saved in this browser.';
    ui.bannerLink.hidden = false;
    ui.banner.hidden = false;
  }

  function openAtViewportCenter() {
    if (!STORAGE_OK) {
      toast('This browser is blocking saved notes.');
      return;
    }
    var x = Math.round(window.innerWidth / 2);
    var y = Math.round(window.innerHeight / 2);
    var hit = document.elementFromPoint(x, y);
    if (!hit || hit.closest('.fb-ui')) {
      hit = document.querySelector('main section') || document.querySelector('main') || document.body;
    }
    var target = resolveTarget(hit);
    state.target = { el: target, desc: describe(target, x, y) };
    openDialog('new', { x: x, y: y });
  }

  /* -------------------------------------------------------------- toast --- */

  var toastTimer = null;

  function buildToast() {
    var node = document.createElement('div');
    node.className = 'fb-ui fb-toast';
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');
    document.body.appendChild(node);
    ui.toast = node;
  }

  function toast(message) {
    if (!ui.toast) return;
    ui.toast.textContent = message;
    ui.toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      ui.toast.classList.remove('is-visible');
    }, 2600);
  }

  /* ------------------------------------------------------------- global --- */

  function onContextMenu(event) {
    if (event.shiftKey) return;
    var node = event.target;
    if (!node || node.nodeType !== 1) return;
    if (node.closest('.fb-ui')) return;
    if (!node.closest(SCOPE_SELECTOR)) return;
    event.preventDefault();
    closeMenu();
    openMenu(event.clientX, event.clientY, node);
  }

  function onPointerDown(event) {
    if (!state.menuOpen) return;
    var node = event.target;
    if (node && node.closest && node.closest('#fb-menu')) return;
    closeMenu();
  }

  function onKeyDown(event) {
    if (event.key === 'Escape') {
      if (state.dialogOpen) { closeDialog(); return; }
      if (state.menuOpen) { closeMenu(); return; }
    }
    if (event.altKey && (event.key === 'f' || event.key === 'F')) {
      event.preventDefault();
      if (state.dialogOpen) return;
      openAtViewportCenter();
    }
  }

  var resizeFrame = 0;

  function onResize() {
    if (state.menuOpen) closeMenu();
    syncNavOffset();
    if (resizeFrame) window.cancelAnimationFrame(resizeFrame);
    resizeFrame = window.requestAnimationFrame(function () {
      resizeFrame = 0;
      positionPins();
      if (state.dialogOpen) placeCard(state.anchor);
    });
  }

  function onStorage(event) {
    if (event.key !== FB.KEYS.notes) return;
    refreshPins();
    updateBanner();
  }

  function guardUnload(event) {
    if (window.__fbAllowLeave) return;
    if (!FB.pendingNotes().length) return;
    event.preventDefault();
    event.returnValue = '';
    return '';
  }

  function trackInternalNavigation(event) {
    var link = event.target.closest && event.target.closest('a[href]');
    if (!link || link.target) return;
    try {
      var url = new URL(link.href, location.href);
      if (url.origin === location.origin && url.pathname !== location.pathname) {
        window.__fbAllowLeave = true;
      }
    } catch (err) { /* ignore */ }
  }

  function focusHashNote() {
    var match = /^#note-(.+)$/.exec(location.hash || '');
    if (!match) return;
    var pin = state.pins.get(decodeURIComponent(match[1]));
    if (!pin) return;
    pin.classList.add('is-focus');
    pin.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function init() {
    RING = computeRing();

    buildMenu();
    buildDialog();
    buildPins();
    buildPill();
    buildHome();
    buildBanner();
    buildToast();

    refreshPins();
    updateBanner();
    focusHashNote();

    document.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('click', trackInternalNavigation, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    window.addEventListener('storage', onStorage);
    window.addEventListener('beforeunload', guardUnload);
    window.addEventListener('load', positionPins);
    window.addEventListener('load', syncNavOffset);
    syncNavOffset();

    // Notes saved while offline (or before the endpoint was configured) get
    // another chance on every visit, and whenever connectivity returns.
    if (FB.syncConfig().endpoint) {
      window.addEventListener('online', function () { FB.syncPending(); });
      FB.syncPending();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
