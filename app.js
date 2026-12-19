/* Profile Routing Board — application logic
   State is written to dashboard-state.json via the local server when available,
   and mirrored to localStorage as an instant fallback. */

(function () {
  'use strict';

  var KEY = 'profile-routing-board.v1';
  var API = '/api/state';
  var STORY_API = '/api/stories';
  var LAUNCH_API = '/api/launch-group';
  var SUGGEST_MIN_STAGE = 1;
  var SUGGEST_MAX_STAGE = 7;
  var MAX_SUGGESTIONS = 8;
  var MAX_LOGS = 500;
  var MAX_PART = 7;
  var STATUSES = ['idle', 'working', 'done'];
  var STATUS_LABEL = { idle: 'Idle', working: 'Working', done: 'Done' };
  var ACCENTS = ['#16796D', '#3B4EA8', '#C0522E', '#2E7D5B', '#6C4A9C', '#A5761F', '#A33A5B'];

  var state = null;
  var storageMode = 'browser';       // 'file' = local server reachable
  var savePhase = 'idle';            // idle | saving | saved-file | saved-browser | error
  var saveTimer = null;
  var modalResolve = null;
  var view = { filter: 'all', search: '', drawer: null, logSearch: '', logType: 'all' };
  var undoStack = [];              // serialized full-state snapshots, newest last
  var MAX_UNDO = 50;
  var pendingTextUndo = null;      // captured on focus, committed on change
  var animOn = true;
  var viewMode = 'compact';
  var ANIM_FILES = null;
  var animDataCache = Object.create(null);
  var railAnims = [];
  var storySuggestions = [];
  var suggestList = null;
  var suggestInput = null;
  var suggestMatches = [];
  var quotaPicker = null;
  var titleUndo = null;
  var suggestIndex = -1;
  var suggestBlurTimer = null;
  try { animOn = localStorage.getItem('profile-board-anim') !== 'off'; } catch (e) { /* blocked */ }
  try {
    var savedView = localStorage.getItem('profile-board-view-mode');
    viewMode = (savedView === 'expanded' || savedView === 'preview') ? 'expanded' : 'compact';
  } catch (e) { /* blocked */ }

  /* ---------------- utilities ---------------- */

  function uid() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clamp(n, lo, hi) {
    n = Number(n);
    if (!isFinite(n)) return lo;
    return Math.max(lo, Math.min(hi, n));
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function fmtTime(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString([], {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
  }

  function fmtClock() {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function normalizeClock(value) {
    var m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value || '').trim());
    return m ? pad2(Number(m[1])) + ':' + pad2(Number(m[2])) : '';
  }

  function clock12(hhmm) {
    var m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
    if (!m) return '--:--';
    var h = Number(m[1]);
    var suffix = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12 || 12;
    return h12 + ':' + m[2] + ' ' + suffix;
  }

  function nextQuotaAt(hhmm) {
    var m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
    if (!m) return 0;
    var now = new Date();
    var due = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(m[1]), Number(m[2]), 0, 0);
    if (due.getTime() <= now.getTime()) due.setDate(due.getDate() + 1);
    return due.getTime();
  }

  function quotaExpired(row) {
    if (!row || !row.quotaResetAt) return true;
    return Date.now() >= Number(row.quotaResetAt);
  }

  function quotaText(row) {
    if (!row || quotaExpired(row)) return 'USAGE BACK · --:--';
    return 'RESET ' + clock12(row.quotaReset);
  }

  function tickQuotaChips() {
    document.querySelectorAll('.quota-chip[data-row]').forEach(function (btn) {
      var row = findRow(btn.getAttribute('data-row'));
      if (!row) return;
      var expired = quotaExpired(row);
      var text = quotaText(row);
      if (btn.textContent !== text) btn.textContent = text;
      btn.classList.toggle('is-expired', expired);
      btn.title = expired
        ? 'Usage is back — click to set the next local reset time'
        : 'Quota resets at ' + clock12(row.quotaReset) + ' (local PC time) — click to edit';

      if (expired && row.quotaResetAt && row.quotaNotifiedAt !== row.quotaResetAt) {
        row.quotaNotifiedAt = row.quotaResetAt;
        log('system', 'Quota reset reached for ' + rowName(row) + ' — usage is back.');
        scheduleSave();
        if (view.drawer === 'logs') renderLogList();
      }
    });
  }

  var QP_ROW = 40;
  var QP_ITEM_H = QP_ROW;
  var QP_HEIGHT = 220;
  var QP_PAD = (QP_HEIGHT - QP_ROW) / 2;
  var QP_STEP = 18;
  var QP_RADIUS = QP_ROW / ((QP_STEP * Math.PI) / 180);
  var QP_CYCLES = 1;

  function qpItemsHTML(values, cycles, gapValue) {
    var html = '<div class="qp-spacer"></div>';
    for (var c = 0; c < (cycles || 1); c++) {
      html += values.map(function (v) {
        return '<button type="button" class="qp-item" data-value="' + esc(v) + '">' + esc(v) + '</button>';
      }).join('');
      if (gapValue !== undefined && gapValue !== null) {
        html += '<button type="button" class="qp-item qp-gap" data-value="' + esc(gapValue) +
          '" disabled aria-hidden="true">&nbsp;</button>';
      }
    }
    return html + '<div class="qp-spacer"></div>';
  }

  function qpWheelState(wheel) {
    if (!wheel._qp) wheel._qp = { lo: 0, hi: -1, frame: 0, glide: 0, goal: -1, selected: -1 };
    return wheel._qp;
  }

  function qpWrapIndex(wheel, idx) {
    var items = wheel ? wheel.querySelectorAll('.qp-item') : [];
    var count = items.length;
    if (!count) return 0;
    idx = Math.max(0, Math.min(count - 1, idx));
    var cycle = Number(wheel.getAttribute('data-cycle-length') || 0);
    if (cycle) {
      while (idx < cycle) idx += cycle * 2;
      while (idx >= count - cycle) idx -= cycle * 2;
    }
    return Math.max(0, Math.min(count - 1, idx));
  }

  function qpInterrupt(wheel) {
    var st = qpWheelState(wheel);
    if (st.glide) cancelAnimationFrame(st.glide);
    st.glide = 0;
    wheel.style.scrollSnapType = '';
  }

  function qpPaintWheel(root, wheel) {
    var st = qpWheelState(wheel);
    var items = wheel.querySelectorAll('.qp-item');
    var pos = wheel.scrollTop / QP_ROW;
    var lo = Math.max(0, Math.floor(pos) - 6);
    var hi = Math.min(items.length - 1, Math.ceil(pos) + 6);
    for (var i = Math.min(st.lo, lo); i <= Math.max(st.hi, hi); i++) {
      if (i < 0 || i >= items.length) continue;
      var item = items[i];
      var style = item.style;
      var offset = i - pos;
      var angle = offset * QP_STEP;
      if (item.classList.contains('qp-gap') || Math.abs(angle) >= 90) {
        style.opacity = '0';
        style.transform = '';
        continue;
      }
      var rad = angle * Math.PI / 180;
      var dy = QP_RADIUS * Math.sin(rad) - offset * QP_ROW;
      var dz = QP_RADIUS * (Math.cos(rad) - 1);
      style.transform = 'translate3d(0,' + dy + 'px,' + dz + 'px) rotateX(' + (-angle) + 'deg)';
      style.opacity = String(Math.max(1 - Math.abs(offset) * 0.2, 0));
    }
    st.lo = lo;
    st.hi = hi;
    qpMarkWheelSelected(root, wheel);
  }

  function qpGlideTo(root, wheel, idx) {
    if (!wheel) return;
    qpInterrupt(wheel);
    var st = qpWheelState(wheel);
    var row = qpWrapIndex(wheel, idx);
    st.goal = row;
    var target = row * QP_ROW;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      wheel.scrollTop = target;
      st.goal = -1;
      qpPaintWheel(root, wheel);
      return;
    }
    var start = wheel.scrollTop;
    var started = performance.now();
    var duration = 320;
    wheel.style.scrollSnapType = 'none';
    function frame(now) {
      var p = Math.min(1, (now - started) / duration);
      var eased = 1 - Math.pow(1 - p, 3);
      wheel.scrollTop = start + (target - start) * eased;
      qpPaintWheel(root, wheel);
      if (p < 1) {
        st.glide = requestAnimationFrame(frame);
      } else {
        st.glide = 0;
        st.goal = -1;
        wheel.style.scrollSnapType = '';
      }
    }
    st.glide = requestAnimationFrame(frame);
  }

  function qpWrapWheel(wheel) {
    if (!wheel || wheel.classList.contains('is-dragging')) return;
    var cycle = Number(wheel.getAttribute('data-cycle-length') || 0);
    if (!cycle) return;
    var idx = qpWrapIndex(wheel, qpSelectedIndex(wheel));
    if (idx !== qpSelectedIndex(wheel)) {
      qpWheelState(wheel).goal = -1;
      qpScrollTo(wheel, idx, false);
      qpPaintWheel(wheel.closest('.quota-picker'), wheel);
    }
  }

  function qpEnableDrag(root, wheel) {
    var dragging = false;
    var moved = false;
    var startY = 0;
    var startScroll = 0;
    var samples = [];

    wheel.addEventListener('wheel', function () { qpInterrupt(wheel); }, { passive: true });
    wheel.addEventListener('pointerdown', function (ev) {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      qpInterrupt(wheel);
      qpWheelState(wheel).goal = -1;
      dragging = true;
      moved = false;
      startY = ev.clientY;
      startScroll = wheel.scrollTop;
      samples = [{ y: ev.clientY, t: ev.timeStamp }];
      wheel.classList.add('is-dragging');
      try { wheel.setPointerCapture(ev.pointerId); } catch (e) { /* unsupported */ }
    });

    wheel.addEventListener('pointermove', function (ev) {
      if (!dragging) return;
      var dy = ev.clientY - startY;
      if (!moved && Math.abs(dy) < 4) return;
      moved = true;
      ev.preventDefault();
      wheel.style.scrollSnapType = 'none';
      wheel.scrollTop = startScroll - dy;
      samples.push({ y: ev.clientY, t: ev.timeStamp });
      while (samples.length > 2 && ev.timeStamp - samples[0].t > 100) samples.shift();
      qpPaintWheel(root, wheel);
    });

    function endDrag(ev) {
      if (!dragging) return;
      dragging = false;
      wheel.classList.remove('is-dragging');
      try { wheel.releasePointerCapture(ev.pointerId); } catch (e) { /* unsupported */ }
      if (!moved) return;
      var first = samples[0];
      var last = samples[samples.length - 1];
      var dt = (last.t - first.t) / 1000;
      var velocity = dt > 0 ? -(last.y - first.y) / dt : 0;
      var projected = wheel.scrollTop + ((velocity / 1000) * 0.995) / (1 - 0.995);
      var currentRows = Math.round(wheel.scrollTop / QP_ROW);
      var targetRows = Math.round(projected / QP_ROW);
      var delta = Math.max(-6, Math.min(6, targetRows - currentRows));
      qpGlideTo(root, wheel, currentRows + delta);
      if (quotaPicker) {
        quotaPicker.dragBlocked = true;
        setTimeout(function () { if (quotaPicker) quotaPicker.dragBlocked = false; }, 80);
      }
    }
    wheel.addEventListener('pointerup', endDrag);
    wheel.addEventListener('pointercancel', endDrag);
  }

  function qpSelectedIndex(wheel) {
    if (!wheel) return 0;
    var items = wheel.querySelectorAll('.qp-item');
    var idx = Math.round(wheel.scrollTop / QP_ITEM_H);
    return Math.max(0, Math.min(items.length - 1, idx));
  }

  function qpNearestValueIndex(wheel) {
    var idx = qpSelectedIndex(wheel);
    var items = wheel ? wheel.querySelectorAll('.qp-item') : [];
    if (!items.length) return idx;
    if (!items[idx].classList.contains('qp-gap')) return idx;
    for (var d = 1; d < items.length; d++) {
      if (items[idx - d] && !items[idx - d].classList.contains('qp-gap')) return idx - d;
      if (items[idx + d] && !items[idx + d].classList.contains('qp-gap')) return idx + d;
    }
    return idx;
  }

  function qpScrollTo(wheel, idx, smooth) {
    if (!wheel) return;
    var top = idx * QP_ITEM_H;
    if (smooth && wheel.scrollTo) {
      wheel.scrollTo({ top: top, behavior: 'smooth' });
    } else {
      var old = wheel.style.scrollBehavior;
      wheel.style.scrollBehavior = 'auto';
      wheel.scrollTop = top;
      wheel.style.scrollBehavior = old;
    }
  }

  function qpEnableNotches(root, wheel, steps) {
    wheel.addEventListener('wheel', function (ev) {
      ev.preventDefault();
      var st = qpWheelState(wheel);
      var items = wheel.querySelectorAll('.qp-item');
      var idx = st.goal >= 0 ? st.goal : qpNearestValueIndex(wheel);
      var dir = ev.deltaY > 0 ? 1 : -1;
      var moved = 0;
      while (moved < steps) {
        idx += dir;
        if (idx < 0 || idx >= items.length) return;
        if (!items[idx].classList.contains('qp-gap')) moved++;
      }
      qpGlideTo(root, wheel, idx);
    }, { passive: false });
  }

  function qpMarkWheelSelected(root, wheel) {
    var st = qpWheelState(wheel);
    var idx = qpNearestValueIndex(wheel);
    if (st.selected === idx) return;
    st.selected = idx;
    Array.prototype.forEach.call(wheel.querySelectorAll('.qp-item'), function (item, i) {
      item.classList.toggle('is-selected', i === idx);
    });
    if (root) qpUpdateOutput(root);
  }

  function qpUpdateOutput(root) {
    var out = root.querySelector('.qp-output');
    if (!out) return;
    var parts = clock12(qpClockFrom(root)).split(' ');
    out.innerHTML = esc(parts[0]) + ' <span>' + esc(parts[1] || '') + '</span>';
  }

  function qpMarkSelected(root) {
    root.querySelectorAll('.qp-wheel').forEach(function (wheel) { qpMarkWheelSelected(root, wheel); });
    qpUpdateOutput(root);
  }

  function qpSelectedValue(wheel) {
    var items = wheel ? wheel.querySelectorAll('.qp-item') : [];
    var item = items[qpNearestValueIndex(wheel)];
    return item ? item.getAttribute('data-value') : '';
  }

  function qpClockFrom(root) {
    var h12 = Number(qpSelectedValue(root.querySelector('[data-wheel="hour"]')));
    var minute = qpSelectedValue(root.querySelector('[data-wheel="minute"]'));
    var ampm = qpSelectedValue(root.querySelector('[data-wheel="ampm"]'));
    var h24 = ampm === 'PM' ? (h12 % 12) + 12 : h12 % 12;
    return pad2(h24) + ':' + minute;
  }

  function closeQuotaPicker() {
    if (!quotaPicker) return;
    if (quotaPicker.timer) clearTimeout(quotaPicker.timer);
    if (quotaPicker.root) {
      quotaPicker.root.querySelectorAll('.qp-wheel').forEach(function (wheel) { qpInterrupt(wheel); });
      if (quotaPicker.root.parentNode) quotaPicker.root.parentNode.removeChild(quotaPicker.root);
    }
    quotaPicker = null;
  }

  function openQuotaPicker(row, anchor) {
    closeQuotaPicker();
    var clock = quotaExpired(row) ? '12:00' : (row.quotaReset || '12:00');
    var h = Number(clock.slice(0, 2));
    var hours = [];
    for (var i = 1; i <= 12; i++) hours.push(String(i));
    var minutes = ['00', '10', '20', '30', '40', '50'];
    var hourIdx = (h % 12 || 12) - 1;
    var minuteIdx = Math.round(Number(clock.slice(3, 5)) / 10) % 6;
    var ampmIdx = h >= 12 ? 1 : 0;

    var root = document.createElement('div');
    root.className = 'quota-picker';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Quota reset time');
    root.innerHTML =
      '<div class="qp-title">Quota reset time</div>' +
      '<div class="qp-wheels">' +
        '<div class="qp-wheel" data-wheel="hour">' +
          qpItemsHTML(hours, QP_CYCLES, '12') + '</div>' +
        '<div class="qp-wheel" data-wheel="minute">' +
          qpItemsHTML(minutes, QP_CYCLES, '50') + '</div>' +
        '<div class="qp-wheel" data-wheel="ampm">' + qpItemsHTML(['AM', 'PM'], 1) + '</div>' +
        '<div class="qp-band" aria-hidden="true"></div>' +
      '</div>' +
      '<output class="qp-output" aria-live="polite"></output>' +
      '<div class="qp-actions">' +
        '<button type="button" data-qp="clear">Clear</button>' +
        '<button type="button" data-qp="cancel">Cancel</button>' +
        '<button type="button" data-qp="set" class="is-primary">Set</button>' +
      '</div>';

    var rect = anchor.getBoundingClientRect();
    document.body.appendChild(root);
    var left = Math.max(8, Math.min(window.innerWidth - root.offsetWidth - 8, rect.left));
    var top = rect.bottom + 6;
    if (top + root.offsetHeight > window.innerHeight - 8) top = Math.max(8, rect.top - root.offsetHeight - 6);
    root.style.left = left + 'px';
    root.style.top = top + 'px';

    quotaPicker = { rowId: row.id, root: root, timer: null };

    root.querySelectorAll('.qp-wheel').forEach(function (wheel) {
      wheel.addEventListener('scroll', function () {
        if (!quotaPicker) return;
        var st = qpWheelState(wheel);
        if (!st.frame) {
          st.frame = requestAnimationFrame(function () {
            st.frame = 0;
            qpPaintWheel(root, wheel);
          });
        }
        if (quotaPicker.timer) clearTimeout(quotaPicker.timer);
        quotaPicker.timer = setTimeout(function () {
          if (!quotaPicker) return;
          qpWrapWheel(wheel);
          qpPaintWheel(root, wheel);
        }, 80);
      }, { passive: true });
      qpEnableDrag(root, wheel);
    });

    qpEnableNotches(root, root.querySelector('[data-wheel="hour"]'), 1);
    qpEnableNotches(root, root.querySelector('[data-wheel="minute"]'), 1);

    root.addEventListener('click', function (ev) {
      if (quotaPicker && quotaPicker.dragBlocked) return;
      var item = ev.target.closest && ev.target.closest('.qp-item');
      if (item) {
        var wheel = item.parentElement;
        var items = Array.prototype.slice.call(wheel.querySelectorAll('.qp-item'));
        qpGlideTo(root, wheel, items.indexOf(item));
        return;
      }
      var action = ev.target.closest && ev.target.closest('[data-qp]');
      if (!action) return;
      var kind = action.getAttribute('data-qp');
      if (kind === 'cancel') { closeQuotaPicker(); return; }
      var target = findRow(quotaPicker.rowId);
      var clock = kind === 'clear' ? '' : qpClockFrom(root);
      if (target) {
        pushUndo();
        target.quotaReset = clock;
        target.quotaResetAt = clock ? nextQuotaAt(clock) : 0;
        target.quotaNotifiedAt = 0;
        log('system', 'Quota reset for ' + rowName(target) + ' set to ' +
          (clock ? clock12(clock) : 'cleared') + '.');
        scheduleSave();
      }
      closeQuotaPicker();
      render();
    });

    requestAnimationFrame(function () {
      qpScrollTo(root.querySelector('[data-wheel="hour"]'), hourIdx, false);
      qpScrollTo(root.querySelector('[data-wheel="minute"]'), minuteIdx, false);
      qpScrollTo(root.querySelector('[data-wheel="ampm"]'), ampmIdx, false);
      root.querySelectorAll('.qp-wheel').forEach(function (wheel) { qpPaintWheel(root, wheel); });
      qpMarkSelected(root);
    });
  }

  function svg(paths) {
    return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" ' +
      'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';
  }

  var I = {
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    minus: svg('<path d="M5 12h14"/>'),
    trash: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
    copy: svg('<rect x="9" y="9" width="11" height="11" rx="1"/><path d="M5 15H4V4h11v1"/>'),
    search: svg('<circle cx="11" cy="11" r="7"/><path d="M16 16l5 5"/>'),
    chevron: svg('<path d="M6 9l6 6 6-6"/>'),
    close: svg('<path d="M5 5l14 14M19 5L5 19"/>'),
    save: svg('<path d="M5 3h12l3 3v15H4V3h1z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/>'),
    users: svg('<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5.5a3 3 0 010 5.8M17 14c2.4.8 4 2.9 4 5.5"/>'),
    list: svg('<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>'),
    check: svg('<path d="M4 12l5 5L20 6"/>'),
    clearTitle: svg('<circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/>'),
    note: svg('<path d="M5 3h14v18H5z"/><path d="M9 8h6M9 12h6M9 16h4"/>'),
    layer: svg('<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/>'),
    launch: svg('<path d="M14 4h6v6M20 4l-9 9"/><path d="M19 14v4a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2h4"/>'),
    launchAll: svg('<rect x="3" y="4" width="7" height="7" rx="1"/><rect x="14" y="4" width="7" height="7" rx="1"/><rect x="3" y="15" width="7" height="5" rx="1"/><path d="M14 17h7M18 14l3 3-3 3"/>'),
    doneTick: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">' +
      '<circle cx="8" cy="8" r="7" fill="var(--done)"></circle>' +
      '<path d="M4.6 8.1l2.2 2.2 4.7-5" fill="none" stroke="var(--paper-2)" stroke-width="1.8" ' +
      'stroke-linecap="round" stroke-linejoin="round"></path></svg>',
    warn: svg('<path d="M12 3l10 18H2L12 3z"/><path d="M12 9v5M12 17h.01"/>')
  };

  var LOG_ICON = {
    system: I.layer, profile: I.users, row: I.layer, assignment: I.users,
    status: I.check, part: I.check, video: I.check, save: I.save,
    data: I.save, note: I.note
  };

  /* ---------------- story suggestions ---------------- */

  async function loadStorySuggestions() {
    try {
      var res = await fetch(STORY_API, { cache: 'no-store' });
      if (!res.ok) return;
      var data = await res.json();
      var rows = Array.isArray(data.stories) ? data.stories : [];
      storySuggestions = rows.filter(function (s) {
        var stage = Number(s.stage);
        return stage >= SUGGEST_MIN_STAGE && stage <= SUGGEST_MAX_STAGE;
      }).map(function (s) {
        var title = String(s.title || '').trim();
        return {
          id: String(s.id),
          number: Number(s.number),
          stage: Number(s.stage),
          text: String(s.number) + '. ' + title
        };
      }).filter(function (s) { return s.text.length > String(s.number).length + 2; });
      storySuggestions.sort(function (a, b) { return b.number - a.number; });
    } catch (e) {
      storySuggestions = [];
    }
  }

  function ensureSuggestList() {
    if (suggestList) return suggestList;
    suggestList = document.createElement('div');
    suggestList.className = 'story-suggest';
    suggestList.setAttribute('role', 'listbox');
    suggestList.hidden = true;
    suggestList.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
    document.body.appendChild(suggestList);
    return suggestList;
  }

  function hideSuggest() {
    if (suggestInput) suggestInput.setAttribute('aria-expanded', 'false');
    if (suggestList) suggestList.hidden = true;
    suggestInput = null;
    suggestMatches = [];
    suggestIndex = -1;
  }

  function filterSuggestions(query) {
    var q = String(query || '').trim().toLowerCase();
    if (!q || !storySuggestions.length) return [];
    var starts = [];
    var contains = [];
    storySuggestions.forEach(function (s) {
      var text = s.text.toLowerCase();
      if (text.indexOf(q) === 0) starts.push(s);
      else if (text.indexOf(q) >= 0) contains.push(s);
    });
    return starts.concat(contains).slice(0, MAX_SUGGESTIONS);
  }

  function renderSuggest() {
    var list = ensureSuggestList();
    if (!suggestInput || !suggestMatches.length) { hideSuggest(); return; }
    var rect = suggestInput.getBoundingClientRect();
    list.style.left = Math.max(8, rect.left + window.scrollX) + 'px';
    list.style.top = (rect.bottom + window.scrollY + 4) + 'px';
    list.style.minWidth = Math.max(rect.width, 280) + 'px';
    list.style.maxWidth = Math.max(rect.width, 420) + 'px';
    list.innerHTML = suggestMatches.map(function (s, i) {
      var active = i === suggestIndex;
      return '<div class="story-suggest-item' + (active ? ' is-active' : '') + '"' +
        ' data-suggest-index="' + i + '" role="option" aria-selected="' + (active ? 'true' : 'false') + '">' +
        esc(s.text) + '</div>';
    }).join('');
    var activeEl = list.querySelector('.is-active');
    if (activeEl && activeEl.scrollIntoView) activeEl.scrollIntoView({ block: 'nearest' });
    suggestInput.setAttribute('aria-expanded', 'true');
    list.hidden = false;
  }

  function showSuggestFor(input) {
    if (!input || !storySuggestions.length) return;
    clearTimeout(suggestBlurTimer);
    suggestInput = input;
    suggestMatches = filterSuggestions(input.value);
    suggestIndex = suggestMatches.length ? 0 : -1;
    if (!suggestMatches.length) {
      if (suggestList) suggestList.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      return;
    }
    renderSuggest();
  }

  function moveSuggest(delta) {
    if (!suggestInput || !suggestMatches.length) return false;
    suggestIndex = (suggestIndex + delta + suggestMatches.length) % suggestMatches.length;
    renderSuggest();
    return true;
  }

  function pickSuggest(index) {
    var picked = suggestMatches[index];
    if (!picked || !suggestInput) return false;
    var input = suggestInput;
    if (pendingTextUndo) { pushUndo(pendingTextUndo); pendingTextUndo = null; }
    else pushUndo();
    input.value = picked.text;
    input.setAttribute('data-orig', picked.text);
    var c = ctxOf(input);
    if (c.row) {
      c.row.title = picked.text;
      log('row', 'Video title picked from story ' + picked.number + ': "' + picked.text + '" in ' + rowName(c.row) + '.');
    }
    hideSuggest();
    renderMeter();
    renderSaveChip();
    scheduleSave();
    return true;
  }

  /* ---------------- state model ---------------- */

  function newSlot(profileId, part, status) {
    return {
      id: uid(),
      profileId: profileId || null,
      part: (part >= 1 && part <= MAX_PART) ? part : null,
      status: STATUSES.indexOf(status) >= 0 ? status : 'idle'
    };
  }

  /* Pre-loaded board. Names are transcribed exactly as supplied; nothing here
     is inferred. Gmail addresses are intentionally blank. */
  var PRESET_GROUPS = [
    {
      label: 'Taskbar',
      names: [
        'Nafiw05', 'Mdyeasinhasan88', 'Nafiwill', 'Nafiwyeasin2025',
        'Mahithossain99', 'Mdrashedali2011', 'Naf.fan.ac'
      ]
    },
    {
      label: 'Group 2',
      names: [
        'Abdullah Al Mamun', 'All Habibi Wallah', 'Business Silmy', 'Naf xd',
        'Contact squibbleflux', 'Rayan', 'Quiet Pond'
      ]
    },
    {
      label: 'Group 3',
      names: [
        'Frame tv', 'Portese', 'Life.e.pera', 'Mahit88',
        'Naf.2025', 'Void Creative Studio', 'Frame.yt.980'
      ]
    },
    {
      label: 'Group 4',
      names: [
        'Blader Codes', 'Naf 2030', 'Nubkt01', 'Orange Is Orange',
        'Eco Animal Health', 'Md rashed ali', 'Frame.yt.3000'
      ]
    }
  ];

  function defaultState() {
    var s = { version: 1, profiles: [], rows: [], logs: [], history: [], parts7: true };
    PRESET_GROUPS.forEach(function (group, gi) {
      var slots = [];
      group.names.forEach(function (name) {
        var p = { id: uid(), name: name, email: '', note: '' };
        s.profiles.push(p);
        slots.push(newSlot(p.id, null, 'idle'));
      });
      s.rows.push({
        id: uid(), label: group.label, title: '', partCount: 7, category: 'video',
        notes: '', accent: gi % ACCENTS.length, collapsed: false,
        completed: false, anim: gi % 7, slots: slots
      });
    });
    return s;
  }

  /* Rebuild a trusted shape from any loaded/imported object.
     Deduplicates profile IDs and prevents a profile being claimed twice. */
  function normalizeState(raw) {
    var src = (raw && typeof raw === 'object') ? raw : {};
    var profiles = [];
    var seen = Object.create(null);
    var list = Array.isArray(src.profiles) ? src.profiles : [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!p || typeof p !== 'object') continue;
      var pid = (typeof p.id === 'string' && p.id) ? p.id : uid();
      if (seen[pid]) continue;
      seen[pid] = true;
      profiles.push({
        id: pid,
        name: String(p.name == null ? '' : p.name).slice(0, 80),
        email: String(p.email == null ? '' : p.email).slice(0, 160),
        note: String(p.note == null ? '' : p.note).slice(0, 300),
        chromeProfile: String(p.chromeProfile == null ? '' : p.chromeProfile).slice(0, 40)
      });
    }

    var validIds = Object.create(null);
    profiles.forEach(function (p) { validIds[p.id] = true; });
    var claimed = Object.create(null);
    var rows = [];
    var rawRows = Array.isArray(src.rows) ? src.rows : [];

    for (var ri = 0; ri < rawRows.length; ri++) {
      var r = rawRows[ri];
      if (!r || typeof r !== 'object') continue;
      var partCount = clamp(r.partCount == null ? 7 : r.partCount, 1, MAX_PART);
      partCount = Math.round(partCount);
      var rawSlots = Array.isArray(r.slots) ? r.slots.slice(0, MAX_PART) : [];
      var slots = [];
      for (var si = 0; si < rawSlots.length; si++) {
        var sl = rawSlots[si];
        if (!sl || typeof sl !== 'object') sl = {};
        var sid = (sl.profileId && validIds[sl.profileId] && !claimed[sl.profileId]) ? sl.profileId : null;
        if (sid) claimed[sid] = true;
        var part = (sl.part == null || sl.part === '') ? null : Math.round(Number(sl.part));
        if (!(part >= 1 && part <= partCount)) part = null;
        var status = STATUSES.indexOf(sl.status) >= 0 ? sl.status : 'idle';
        slots.push(newSlot(sid, part, status));
      }
      if (!slots.length) slots.push(newSlot());
      var accent = Number.isInteger(r.accent) ? ((r.accent % ACCENTS.length) + ACCENTS.length) % ACCENTS.length : (ri % ACCENTS.length);
      rows.push({
        id: (typeof r.id === 'string' && r.id) ? r.id : uid(),
        label: (function () {
          var lbl = String(r.label == null ? '' : r.label).slice(0, 24);
          // Legacy boards stored the position here; the rail owns that now.
          if (/^\d+$/.test(lbl) && Number(lbl) === rows.length + 1) return '';
          return lbl;
        })(),
        title: String(r.title == null ? '' : r.title).slice(0, 160),
        partCount: partCount,
        category: r.category === 'script' ? 'script' : 'video',
        notes: String(r.notes == null ? '' : r.notes).slice(0, 600),
        quotaReset: normalizeClock(r.quotaReset),
        quotaResetAt: Number(r.quotaResetAt) || 0,
        quotaNotifiedAt: Number(r.quotaNotifiedAt) || 0,
        accent: accent,
        collapsed: !!r.collapsed,
        completed: !!r.completed,
        anim: Number.isInteger(r.anim) ? ((r.anim % 7) + 7) % 7 : (ri % 7),
        slots: slots
      });
    }

    var logs = [];
    var rawLogs = Array.isArray(src.logs) ? src.logs.slice(-MAX_LOGS) : [];
    for (var li = 0; li < rawLogs.length; li++) {
      var l = rawLogs[li];
      if (!l || typeof l !== 'object') continue;
      logs.push({
        id: (typeof l.id === 'string' && l.id) ? l.id : uid(),
        ts: Number(l.ts) || Date.now(),
        type: String(l.type || 'system').slice(0, 24),
        text: String(l.text || '').slice(0, 400)
      });
    }

    var history = [];
    var rawHistory = Array.isArray(src.history) ? src.history.slice(-1000) : [];
    for (var hi = 0; hi < rawHistory.length; hi++) {
      var h = rawHistory[hi];
      if (!h || typeof h !== 'object') continue;
      history.push({
        id: (typeof h.id === 'string' && h.id) ? h.id : uid(),
        ts: Number(h.ts) || Date.now(),
        group: String(h.group == null ? '' : h.group).slice(0, 24),
        title: String(h.title == null ? '' : h.title).slice(0, 160),
        parts: clamp(h.parts == null ? 0 : h.parts, 0, MAX_PART)
      });
    }

    // One-time upgrade: earlier boards capped parts at 5. The marker prevents
    // this from overriding a deliberately chosen count later.
    if (!src.parts7) rows.forEach(function (r) { r.partCount = MAX_PART; });

    // One-time fill for the fifth group, using the names supplied from the
    // desktop. Only empty slots are touched, and only once.
    if (!src.g5names) {
      var g5names = [
        'Yeasinhasan551', 'Naf Ac Fan', 'Squibble Flux', 'Frame yt 3000',
        'Naf Frame TV', 'Coldfiles YT TG', 'Naamnei 91'
      ];
      var target5 = rows[4];
      if (target5) {
        g5names.forEach(function (name, i) {
          var slot = target5.slots[i];
          if (!slot || slot.profileId) return;
          var np = { id: uid(), name: name, email: '', note: '' };
          profiles.push(np);
          slot.profileId = np.id;
          slot.part = null;
          slot.status = 'idle';
        });
      }
    }

    return {
      version: 1, profiles: profiles, rows: rows, logs: logs,
      history: history, parts7: true, g5names: true
    };
  }

  function log(type, text) {
    state.logs.push({ id: uid(), ts: Date.now(), type: type, text: text });
    if (state.logs.length > MAX_LOGS) state.logs.splice(0, state.logs.length - MAX_LOGS);
  }

  async function copyAllLogs() {
    var logs = state.logs.slice().sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    if (!logs.length) { toast('No logs to copy', 'warn'); return; }
    var text = logs.map(function (l) {
      return new Date(l.ts || Date.now()).toLocaleString() + ' · ' +
        String(l.type || 'system').toUpperCase() + ' · ' + String(l.text || '');
    }).join('\n');

    try {
      if (!navigator.clipboard || !window.isSecureContext) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(text);
      toast('Copied ' + logs.length + ' logs', 'ok');
    } catch (e) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { /* blocked */ }
      document.body.removeChild(ta);
      toast(ok ? 'Copied ' + logs.length + ' logs' : 'Copy blocked by the browser', ok ? 'ok' : 'warn');
    }
  }

  function findRow(id) {
    for (var i = 0; i < state.rows.length; i++) if (state.rows[i].id === id) return state.rows[i];
    return null;
  }

  function findSlot(rowId, slotId) {
    var r = findRow(rowId);
    if (!r) return null;
    for (var i = 0; i < r.slots.length; i++) if (r.slots[i].id === slotId) return r.slots[i];
    return null;
  }

  function findProfile(id) {
    for (var i = 0; i < state.profiles.length; i++) if (state.profiles[i].id === id) return state.profiles[i];
    return null;
  }

  function profileName(id) {
    var p = findProfile(id);
    return p ? (p.name || 'Unnamed profile') : 'Unknown profile';
  }

  function assignmentOf(profileId) {
    for (var i = 0; i < state.rows.length; i++) {
      var r = state.rows[i];
      for (var j = 0; j < r.slots.length; j++) {
        if (r.slots[j].profileId === profileId) {
          return rowName(r) + (r.slots[j].part ? ' · P' + r.slots[j].part : '') + (r.completed ? ' · done' : '');
        }
      }
    }
    return null;
  }

  function countStatuses() {
    var c = { idle: 0, working: 0, done: 0 };
    state.rows.forEach(function (r) {
      r.slots.forEach(function (s) { if (s.profileId) c[s.status]++; });
    });
    return c;
  }

  function donePartsOf(row) {
    var set = Object.create(null);
    row.slots.forEach(function (s) {
      if (s.status === 'done' && s.part != null) set[s.part] = true;
    });
    return Object.keys(set).length;
  }

  function progressOf(row) {
    if (row.completed) return 100;
    if (!row.partCount) return 0;
    return Math.min(100, Math.round(donePartsOf(row) / row.partCount * 100));
  }

  /* The rail number is positional and never editable. The label field is a
     free-text group name; it falls back to the position when left blank. */
  function rowIndex(row) {
    var i = state.rows.indexOf(row);
    return i < 0 ? 0 : i + 1;
  }

  function rowName(row) {
    return row.label || pad2(rowIndex(row));
  }

  /* ---------------- persistence ---------------- */

  async function loadState() {
    var raw = null;
    var serverUp = false;
    try {
      var res = await fetch(API + '?t=' + Date.now(), { cache: 'no-store' });
      if (res.ok) { raw = await res.json(); serverUp = true; }
      else if (res.status === 404) { serverUp = true; }
    } catch (e) { /* opened as a plain file — no server */ }

    if (!raw) {
      try {
        var txt = localStorage.getItem(KEY);
        if (txt) raw = JSON.parse(txt);
      } catch (e) { /* unreadable local data */ }
    }

    var fresh = false;
    if (raw) {
      try { state = normalizeState(raw); }
      catch (e) {
        state = defaultState();
        fresh = true;
        log('system', 'Saved data was unreadable — started a fresh board.');
      }
    } else {
      state = defaultState();
      fresh = true;
      log('system', 'Board initialised with 7 placeholder profiles and 3 groups.');
    }

    storageMode = serverUp ? 'file' : 'browser';
    if (fresh || (serverUp && raw)) saveNow();
  }

  async function loadAnimManifest() {
    try {
      var res = await fetch('lotties/manifest.json', { cache: 'no-store' });
      if (!res.ok) return;
      var m = await res.json();
      if (m && Array.isArray(m.idle) && Array.isArray(m.working)) ANIM_FILES = m;
    } catch (e) { /* no animations available */ }
  }

  function setSavePhase(phase) {
    savePhase = phase;
    renderSaveChip();
  }

  function scheduleSave() {
    setSavePhase('saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 350);
  }

  async function saveNow() {
    clearTimeout(saveTimer);
    var lsOk = true;
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch (e) { lsOk = false; }

    if (storageMode === 'file') {
      try {
        var res = await fetch(API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(state)
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        setSavePhase('saved-file');
      } catch (e) {
        storageMode = 'browser';
        setSavePhase(lsOk ? 'saved-browser' : 'error');
        toast('File write unavailable — kept changes in the browser', 'warn');
      }
    } else {
      setSavePhase(lsOk ? 'saved-browser' : 'error');
    }
  }

  /* ---------------- undo ---------------- */

  function pushUndo(snapshot) {
    undoStack.push(snapshot || JSON.stringify(state));
    if (undoStack.length > MAX_UNDO) undoStack.splice(0, undoStack.length - MAX_UNDO);
    renderUndoButton();
  }

  function canUndo() {
    return undoStack.length > 0 && !!state;
  }

  function undo() {
    if (!canUndo()) return;
    var snapshot = undoStack.pop();
    try { state = normalizeState(JSON.parse(snapshot)); }
    catch (e) { toast('Undo failed — snapshot unreadable', 'error'); return; }
    pendingTextUndo = null;
    log('system', 'Undid the last change.');
    setSavePhase('saving');
    render();
    scheduleSave();
    toast('Last change undone', 'ok');
  }

  function renderUndoButton() {
    var btn = document.getElementById('undo-btn');
    if (!btn) return;
    btn.disabled = !canUndo();
    btn.title = canUndo()
      ? 'Undo last change (' + undoStack.length + ' available) · Ctrl+Z'
      : 'Nothing to undo';
  }

  /* ---------------- chrome ---------------- */

  function toast(msg, kind) {
    var root = document.getElementById('toasts');
    var el = document.createElement('div');
    el.className = 'toast' + (kind === 'ok' ? '' : ' is-' + kind);
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(function () { el.remove(); }, 3400);
  }

  function askConfirm(title, message) {
    return new Promise(function (resolve) {
      var root = document.getElementById('modal-root');
      function settle(value) {
        if (!modalResolve) return;
        modalResolve = null;
        root.innerHTML = '';
        resolve(value);
      }
      modalResolve = settle;
      root.innerHTML =
        '<div class="modal-backdrop">' +
          '<div class="modal" role="dialog" aria-modal="true">' +
            '<div class="eyebrow">CONFIRM ACTION</div>' +
            '<h2>' + esc(title) + '</h2>' +
            '<p>' + esc(message) + '</p>' +
            '<div class="modal-actions">' +
              '<button class="btn" data-confirm="0">Cancel</button>' +
              '<button class="btn btn-danger" data-confirm="1">Confirm</button>' +
            '</div>' +
          '</div>' +
        '</div>';
      var cancel = root.querySelector('[data-confirm="0"]');
      if (cancel) cancel.focus();
      root.onclick = function (ev) {
        var b = ev.target.closest('[data-confirm]');
        if (b) { settle(b.getAttribute('data-confirm') === '1'); return; }
        if (ev.target.classList && ev.target.classList.contains('modal-backdrop')) settle(false);
      };
    });
  }

  function closeModal() {
    if (modalResolve) modalResolve(false);
  }

  function hideTitleUndo() {
    if (!titleUndo) return;
    clearTimeout(titleUndo.timer);
    if (titleUndo.root.parentNode) titleUndo.root.parentNode.removeChild(titleUndo.root);
    titleUndo = null;
  }

  function showTitleUndo(previous, rowId) {
    hideTitleUndo();
    var root = document.createElement('div');
    root.className = 'undo-popup';
    root.setAttribute('role', 'status');
    root.innerHTML =
      '<span>Video title cleared</span>' +
      '<button type="button" data-title-undo="1">Undo</button>' +
      '<button type="button" data-title-undo="0">Dismiss</button>';
    document.body.appendChild(root);
    root.querySelector('[data-title-undo="1"]').addEventListener('click', function () {
      var target = findRow(rowId);
      if (target) {
        target.title = previous;
        scheduleSave();
        log('system', 'Restored video title for ' + rowName(target) + '.');
      }
      hideTitleUndo();
      render();
    });
    root.querySelector('[data-title-undo="0"]').addEventListener('click', hideTitleUndo);
    titleUndo = { root: root, timer: setTimeout(hideTitleUndo, 5000) };
  }

  function applyClearTitle(rowId, previous) {
    var target = findRow(rowId);
    if (!target) return;
    pushUndo();
    target.title = '';
    scheduleSave();
    log('system', 'Cleared video title for ' + rowName(target) + '.');
    render();
    showTitleUndo(previous, rowId);
  }

  /* ---------------- rendering ---------------- */

  function renderSaveChip() {
    var chip = document.getElementById('save-chip');
    var txt = document.getElementById('save-text');
    var label;
    if (savePhase === 'saving') label = 'Saving…';
    else if (savePhase === 'saved-file') label = 'File saved ' + fmtClock();
    else if (savePhase === 'saved-browser') label = 'Browser saved ' + fmtClock();
    else label = 'Not saved';
    chip.className = 'save-chip' +
      (savePhase === 'saving' ? ' is-saving' : savePhase === 'saved-file' ? ' is-file' : '');
    txt.textContent = label;
    document.getElementById('storage-mode').textContent =
      storageMode === 'file' ? 'JSON FILE + BROWSER' : 'BROWSER ONLY';
    document.getElementById('footer-count').textContent =
      state.profiles.length + ' PROFILES / ' + state.rows.length + ' GROUPS / ' + state.logs.length + ' LOG ENTRIES';
  }

  function renderMeter() {
    // Summary now lives on dashboard.html; the board has no meter element.
    if (!document.getElementById('meter')) return;
    var counts = countStatuses();
    var assigned = state.profiles.filter(function (p) { return !!assignmentOf(p.id); }).length;
    var active = state.rows.filter(function (r) {
      return !r.completed && r.slots.some(function (s) { return s.status === 'working'; });
    }).length;
    var complete = state.rows.filter(function (r) { return r.completed; }).length;
    document.getElementById('meter').innerHTML =
      metric('PROFILES', state.profiles.length, ' / 40') +
      metric('ASSIGNED', assigned, ' / ' + state.profiles.length) +
      metric('IDLE', '<span class="dot-idle"></span>' + counts.idle) +
      metric('WORKING', '<span class="dot-working"></span>' + counts.working) +
      metric('DONE', '<span class="dot-done"></span>' + counts.done) +
      metric('ACTIVE GROUPS', active, ' / ' + state.rows.length) +
      metric('VIDEOS COMPLETE', complete);
  }

  function metric(k, v, suffix) {
    return '<div class="metric"><span class="k">' + k + '</span><span class="v">' + v +
      (suffix ? '<small>' + suffix + '</small>' : '') + '</span></div>';
  }

  function renderToolbar() {
    // The toolbar moved into header icon buttons; only the filter menu state
    // needs refreshing here.
    var menu = document.getElementById('filter-menu');
    if (!menu) return;
    Array.prototype.forEach.call(menu.querySelectorAll('[data-filter]'), function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-filter') === view.filter);
    });
    var btn = document.querySelector('[data-action="toggle-filter"]');
    if (btn) btn.classList.toggle('is-on', view.filter !== 'all');
  }

  function closeFilterMenu() {
    var menu = document.getElementById('filter-menu');
    if (menu) menu.classList.add('hidden');
  }

  function toggleSearch() {
    var input = document.getElementById('header-search');
    var btn = document.querySelector('[data-action="toggle-search"]');
    if (!input) return;
    var opening = !input.classList.contains('is-open');
    input.classList.toggle('is-open', opening);
    if (btn) btn.classList.toggle('is-on', opening);
    if (opening) { input.focus(); }
    else {
      input.value = '';
      view.search = '';
      renderBoard();
    }
  }

  function visibleRows() {
    var q = view.search.trim().toLowerCase();
    return state.rows.filter(function (r) {
      if (view.filter === 'active' && (r.completed || !r.slots.some(function (s) { return s.status === 'working'; }))) return false;
      if (view.filter === 'idle' && (r.completed || r.slots.some(function (s) { return s.status === 'working'; }))) return false;
      if (view.filter === 'done' && !r.completed) return false;
      if (q) {
        var hay = [r.label, rowName(r), r.title, r.notes];
        r.slots.forEach(function (s) {
          if (!s.profileId) return;
          var p = findProfile(s.profileId);
          if (p) hay.push(p.name, p.email);
        });
        if (hay.join(' ').toLowerCase().indexOf(q) < 0) return false;
      }
      return true;
    });
  }

  function partOptions(row, slot) {
    var taken = Object.create(null);
    row.slots.forEach(function (s) {
      if (s !== slot && s.part != null) taken[s.part] = true;
    });
    var html = '<option value=""' + (slot.part == null ? ' selected' : '') + '>No part</option>';
    for (var p = 1; p <= row.partCount; p++) {
      var disabled = !!taken[p];
      html += '<option value="' + p + '"' + (slot.part === p ? ' selected' : '') + (disabled ? ' disabled' : '') +
        '>Part ' + p + (disabled ? ' (taken)' : '') + '</option>';
    }
    return html;
  }

  function slotHTML(row, slot) {
    var p = slot.profileId ? findProfile(slot.profileId) : null;
    var rid = esc(row.id), sid = esc(slot.id);

    if (!p) {
      var free = state.profiles.filter(function (x) { return !assignmentOf(x.id); });
      var opts = '<option value="">Choose a profile…</option>' + free.map(function (x) {
        return '<option value="' + esc(x.id) + '">' + esc(x.name || 'Unnamed') +
          (x.email ? ' — ' + esc(x.email) : '') + '</option>';
      }).join('');
      return '<div class="slot-card is-empty" data-row="' + rid + '" data-slot="' + sid + '" data-status="idle">' +
        '<div class="slot-summary">' +
          '<span class="status-dot"></span>' +
          '<span class="slot-name">Empty slot</span>' +
          '<span class="part-chip is-none">&mdash;</span>' +
          '<button class="slot-more" data-action="slot-more" title="Assign a profile" aria-label="Assign a profile">' +
            '<span class="assign-plus">+</span></button>' +
          '<span class="slot-email is-none">unassigned</span>' +
        '</div>' +
        '<div class="slot-tools"><div class="tool-line">' +
          '<select data-action="assign-profile" aria-label="Assign profile to slot">' + opts + '</select>' +
        '</div>' +
        (free.length ? '' : '<div class="tool-line"><button class="tiny-btn" data-action="toggle-pool">Add profiles</button></div>') +
        '</div>' +
      '</div>';
    }

    var seg = STATUSES.map(function (st) {
      return '<button data-action="set-status" data-status="' + st + '"' +
        (slot.status === st ? ' class="is-on"' : '') + '>' + STATUS_LABEL[st] + '</button>';
    }).join('');

    return '<div class="slot-card" data-row="' + rid + '" data-slot="' + sid + '" data-status="' + esc(slot.status) + '">' +
      '<div class="slot-summary">' +
        '<span class="status-dot"></span>' +
        '<span class="slot-name" title="' + esc(p.name) + '">' + esc(p.name || 'Unnamed profile') + '</span>' +
        '<span class="part-chip' + (slot.part == null ? ' is-none' : '') + '">' +
          (slot.part == null ? '&mdash;' : 'P' + slot.part) + '</span>' +
        (slot.status === 'done' && p ? '<span class="done-tick" title="Done">' + I.doneTick + '</span>' : '') +
        '<button class="slot-more" data-action="slot-more" title="Show controls" aria-label="Show controls">' + I.chevron + '</button>' +
        '<span class="slot-email' + (p.email ? '' : ' is-none') + '" title="' + esc(p.email) + '">' +
          esc(p.email || 'no address') + '</span>' +
      '</div>' +
      '<div class="slot-tools">' +
        '<div class="tool-line">' +
          '<select data-action="set-part" aria-label="Part for ' + esc(p.name) + '">' + partOptions(row, slot) + '</select>' +
        '</div>' +
        '<div class="tool-line"><div class="seg">' + seg + '</div></div>' +
        '<div class="tool-line">' +
          '<button class="tiny-btn" data-action="copy-email" title="Copy Gmail address">Copy</button>' +
          '<button class="tiny-btn is-danger" data-action="unassign" title="Remove profile from this slot">Clear</button>' +
        '</div>' +
        '<div class="tool-line">' +
          '<input type="text" data-field="profile-note" data-profile="' + esc(p.id) + '" data-orig="' + esc(p.note) + '" ' +
            'value="' + esc(p.note) + '" maxlength="300" placeholder="Profile note (optional)" aria-label="Profile note">' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function quotaChipHTML(row) {
    var expired = quotaExpired(row);
    return '<button type="button" class="quota-chip' + (expired ? ' is-expired' : '') +
      '" data-action="edit-quota" data-row="' + esc(row.id) +
      '" title="Click to set the local quota reset time">' + quotaText(row) + '</button>';
  }

  function rowHTML(row) {
    var pct = progressOf(row);
    var done = donePartsOf(row);
    var counts = { idle: 0, working: 0, done: 0 };
    row.slots.forEach(function (s) { if (s.profileId) counts[s.status]++; });
    var rid = esc(row.id);

    // One control sets every assigned slot in the group to the same mode.
    var assigned = row.slots.filter(function (s) { return !!s.profileId; });
    var uniform = assigned.length ? assigned[0].status : '';
    var anyWorking = assigned.some(function (s) { return s.status === 'working'; });
    var isWorking = isWorkingRow(row);
    if (assigned.some(function (s) { return s.status !== uniform; })) uniform = '';
    var batchControl = '<div class="batch-switch" role="group" aria-label="Set all slots in this group">' +
      ['idle', 'working'].map(function (st) {
        var isOn = st === 'working' ? anyWorking : uniform === 'idle';
        return '<button data-action="set-batch-status" data-status="' + st + '"' +
          (isOn ? ' class="is-on"' : '') + '>' + STATUS_LABEL[st] + '</button>';
      }).join('') +
      '</div>';

    var diceBtn = '<button class="dice-btn" data-action="reroll-anim" title="Shuffle this group\'s animation" aria-label="Shuffle animation">' +
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">' +
        '<rect x="4" y="4" width="16" height="16" rx="3"></rect>' +
        '<circle cx="9" cy="9" r="1.1" fill="currentColor" stroke="none"></circle>' +
        '<circle cx="15" cy="9" r="1.1" fill="currentColor" stroke="none"></circle>' +
        '<circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none"></circle>' +
        '<circle cx="9" cy="15" r="1.1" fill="currentColor" stroke="none"></circle>' +
        '<circle cx="15" cy="15" r="1.1" fill="currentColor" stroke="none"></circle>' +
      '</svg></button>';

    var launchBtn = (storageMode === 'file' && rowIndex(row) <= 5)
      ? '<span class="launch-tools">' +
          '<button class="icon-btn launch-btn" data-action="launch-group" data-mode="working" data-row="' + rid +
            '" title="Launch only working profiles in this group" aria-label="Launch working profiles">' +
            I.launch + '</button>' +
          '<button class="icon-btn launch-all-btn" data-action="launch-group" data-mode="all" data-row="' + rid +
            '" title="Launch every assigned profile in this group" aria-label="Launch all profiles">' +
            I.launchAll + '</button>' +
        '</span>'
      : '';

    var slotsHTML = '';
    if (!row.collapsed) {
      slotsHTML =
        '<div class="slots">' + row.slots.map(function (s) { return slotHTML(row, s); }).join('') + '</div>' +
        '<div class="row-foot">' +
          '<div class="slot-addrow">' +
            '<button class="tiny-btn" data-action="add-slot"' + (row.slots.length >= MAX_PART ? ' disabled' : '') + '>' + I.plus + ' Add slot</button>' +
            '<button class="tiny-btn" data-action="remove-slot"' + (row.slots.length <= 1 ? ' disabled' : '') + '>' + I.minus + ' Remove slot</button>' +
          '</div>' +
          '<span class="mono slot-count">' + row.slots.filter(function (s) { return !!s.profileId; }).length + ' / ' + row.slots.length + ' SLOTS</span>' +
          '<details class="group-notes">' +
            '<summary>Group notes</summary>' +
            '<textarea data-field="notes" data-row="' + rid + '" data-orig="' + esc(row.notes) + '" ' +
              'maxlength="600" placeholder="Notes for this group (optional)">' + esc(row.notes) + '</textarea>' +
          '</details>' +
          '<div class="foot-actions">' + quotaChipHTML(row) + batchControl + diceBtn + '</div>' +
        '</div>';
    }

    return '<section class="row-card' + (row.completed ? ' is-complete' : '') +
        (isWorking ? ' is-working' : '') +
        (row.collapsed ? ' is-collapsed' : '') + '" data-row="' + rid +
        '" style="--accent:' + ACCENTS[row.accent] + '">' +
      '<div class="row-rail">' +
        '<span class="row-num">' + pad2(rowIndex(row)) + '</span>' +
        '<span class="rail-tag">GROUP</span>' +
        '<div class="rail-anim" data-anim-row="' + rid + '" aria-hidden="true"></div>' +
      '</div>' +
      '<div class="row-main">' +
        '<div class="row-head">' +
          '<input class="ghost-input row-label" data-field="label" data-row="' + rid + '" data-orig="' + esc(row.label) + '" ' +
            'value="' + esc(row.label) + '" maxlength="24" placeholder="Name" aria-label="Group name">' +
          '<select class="select-sm" data-action="set-category" aria-label="Group category">' +
            '<option value="video"' + (row.category === 'video' ? ' selected' : '') + '>VIDEO GENERATION</option>' +
            '<option value="script"' + (row.category === 'script' ? ' selected' : '') + '>SCRIPT / BRAINSTORM</option>' +
          '</select>' +
          '<input class="ghost-input row-title" data-field="title" data-row="' + rid + '" data-orig="' + esc(row.title) + '" ' +
            'value="' + esc(row.title) + '" maxlength="160" placeholder="Video title" aria-label="Video title"' +
            ' autocomplete="off" aria-autocomplete="list" aria-expanded="false">' +
          '<button class="icon-btn clear-title-btn" data-action="clear-title" data-row="' + rid +
            '" title="Clear video title" aria-label="Clear video title"' + (row.title ? '' : ' disabled') + '>' +
            I.clearTitle + '</button>' +
          '<div class="stepper" title="Parts in this video">' +
            '<button data-action="part-delta" data-delta="-1" aria-label="Fewer parts"' + (row.partCount <= 1 ? ' disabled' : '') + '>' + I.minus + '</button>' +
            '<span>' + row.partCount + 'P</span>' +
            '<button data-action="part-delta" data-delta="1" aria-label="More parts"' + (row.partCount >= MAX_PART ? ' disabled' : '') + '>' + I.plus + '</button>' +
          '</div>' +
          '<div class="row-actions">' +
            launchBtn +
            '<button class="icon-btn" data-action="toggle-collapse" title="' + (row.collapsed ? 'Expand' : 'Collapse') + '">' + I.chevron + '</button>' +
            '<button class="icon-btn is-danger" data-action="remove-row" title="Delete group">' + I.trash + '</button>' +
          '</div>' +
        '</div>' +
        '<div class="row-meta">' +
          '<div class="progress-wrap">' +
            '<div class="progress-track"><div class="progress-fill" style="width:' + pct + '%"></div></div>' +
            '<span class="progress-label">' + done + '/' + row.partCount + ' PARTS · ' + pct + '%</span>' +
          '</div>' +
          '<span class="row-stat"><span class="dot-idle"></span>' + counts.idle + ' idle</span>' +
          '<span class="row-stat"><span class="dot-working"></span>' + counts.working + ' working</span>' +
          '<span class="row-stat"><span class="dot-done"></span>' + counts.done + ' done</span>' +
          (row.collapsed ? '<div class="foot-actions">' + batchControl + diceBtn + '</div>' : '') +
        '</div>' +
        slotsHTML +
      '</div>' +
    '</section>';
  }

  function renderBoard() {
    hideSuggest();
    var rows = visibleRows();
    document.getElementById('board').innerHTML = rows.length
      ? rows.map(rowHTML).join('')
      : '<div class="empty-board">No groups match this view.<br>Change the filter or search, or add a group.</div>';
    mountRailAnims();
    syncSweepWidths();
  }

  function syncSweepWidths() {
    document.querySelectorAll('.row-card.is-working').forEach(function (el) {
      var w = Math.max(1, Math.round(el.getBoundingClientRect().width));
      el.style.setProperty('--sweep-px', w + 'px');
    });
  }

  /* ---------------- rail animations ---------------- */

  function isWorkingRow(row) {
    return !row.completed && row.slots.some(function (s) { return s.profileId && s.status === 'working'; });
  }

  function animCategory(row) {
    return isWorkingRow(row) ? 'working' : 'idle';
  }

  function destroyRailAnims() {
    railAnims.forEach(function (a) { try { a.destroy(); } catch (e) { /* gone */ } });
    railAnims = [];
  }

  function startRailAnim(el, data, key) {
    if (!animOn || !el.isConnected || !window.lottie) return;
    el.setAttribute('data-anim', key);
    var a = window.lottie.loadAnimation({
      container: el, renderer: 'svg', loop: true, autoplay: true, animationData: data
    });
    railAnims.push(a);
  }

  function mountRailAnims() {
    destroyRailAnims();
    if (!animOn || !ANIM_FILES || !window.lottie) return;
    Array.prototype.forEach.call(document.querySelectorAll('.rail-anim'), function (el) {
      var row = findRow(el.getAttribute('data-anim-row'));
      if (!row) return;
      var cat = animCategory(row);
      var files = ANIM_FILES[cat] || [];
      if (!files.length) return;
      var file = files[row.anim % files.length];
      var key = cat + '/' + file;
      if (animDataCache[key]) { startRailAnim(el, animDataCache[key], key); return; }
      fetch('lotties/' + key, { cache: 'force-cache' })
        .then(function (res) { return res.ok ? res.json() : null; })
        .then(function (data) {
          if (!data) return;
          animDataCache[key] = data;
          startRailAnim(el, data, key);
        })
        .catch(function () { /* keep the rail empty */ });
    });
  }

  function renderAnimButton() {
    var b = document.getElementById('anim-btn');
    if (!b) return;
    b.classList.toggle('is-on', animOn);
    b.title = animOn ? 'Animations on' : 'Animations off';
    b.setAttribute('aria-pressed', animOn ? 'true' : 'false');
  }

  function renderViewModeButton() {
    var b = document.getElementById('view-mode-btn');
    if (!b) return;
    var expanded = viewMode === 'expanded';
    document.documentElement.classList.toggle('expanded-mode', expanded);
    b.classList.toggle('is-on', expanded);
    b.querySelector('.view-mode-label').textContent = expanded ? 'E' : 'C';
    b.title = expanded ? 'View: Expanded — click for Compact' : 'View: Compact — click for Expanded';
    b.setAttribute('aria-label', b.title);
    b.setAttribute('aria-pressed', expanded ? 'true' : 'false');
  }

  function poolHTML() {
    return '<div class="drawer-head">' +
        '<button class="btn btn-icon close" data-action="close-drawer" aria-label="Close">' + I.close + '</button>' +
        '<div class="eyebrow">MASTER POOL</div>' +
        '<h2>Chrome profiles</h2>' +
        '<p>One Gmail per profile. A profile can sit in exactly one group; assigning it elsewhere moves it automatically.</p>' +
      '</div>' +
      '<div class="drawer-body">' +
        state.profiles.map(function (p, i) {
          var assign = assignmentOf(p.id);
          return '<div class="pool-item" data-profile="' + esc(p.id) + '">' +
            '<div class="pi-head">' +
              '<span class="pi-index">' + pad2(i + 1) + '</span>' +
              '<span class="pi-assign' + (assign ? '' : ' is-free') + '">' + (assign ? esc(assign) : 'Unassigned') + '</span>' +
              '<button class="icon-btn is-danger" data-action="remove-profile" title="Delete profile">' + I.trash + '</button>' +
            '</div>' +
            '<div class="pool-fields">' +
              '<input type="text" data-field="profile-name" data-profile="' + esc(p.id) + '" data-orig="' + esc(p.name) + '" value="' + esc(p.name) + '" maxlength="80" placeholder="Profile name" aria-label="Profile name">' +
              '<input type="text" data-field="profile-email" data-profile="' + esc(p.id) + '" data-orig="' + esc(p.email) + '" value="' + esc(p.email) + '" maxlength="160" placeholder="Gmail address (optional)" aria-label="Gmail address">' +
              '<input class="wide" type="text" data-field="profile-note" data-profile="' + esc(p.id) + '" data-orig="' + esc(p.note) + '" value="' + esc(p.note) + '" maxlength="300" placeholder="Profile note (optional)" aria-label="Profile note">' +
            '</div>' +
          '</div>';
        }).join('') +
        (state.profiles.length ? '' : '<div class="log-empty">No profiles yet. Add one below.</div>') +
      '</div>' +
      '<div class="drawer-foot">' +
        '<span class="mono">' + state.profiles.length + ' / 40 PROFILES</span>' +
        '<button class="btn btn-strong" data-action="add-profile"' + (state.profiles.length >= 40 ? ' disabled' : '') + '>' + I.plus + ' Add profile</button>' +
      '</div>';
  }

  function filteredLogs() {
    var q = view.logSearch.trim().toLowerCase();
    return state.logs.slice().reverse().filter(function (l) {
      if (view.logType !== 'all' && l.type !== view.logType) return false;
      if (q && (l.text + ' ' + l.type).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }

  function logListHTML() {
    var items = filteredLogs();
    if (!items.length) return '<div class="log-empty">No matching log entries.</div>';
    return items.map(function (l) {
      return '<div class="log-item" data-type="' + esc(l.type) + '">' +
        '<span class="lg-icon">' + (LOG_ICON[l.type] || I.note) + '</span>' +
        '<span><span class="lg-time">' + fmtTime(l.ts) + ' · ' + esc(l.type.toUpperCase()) + '</span>' +
        '<span class="lg-text">' + esc(l.text) + '</span></span>' +
      '</div>';
    }).join('');
  }

  function logsHTML() {
    var types = ['all', 'system', 'profile', 'row', 'assignment', 'status', 'part', 'video', 'save', 'data', 'note'];
    return '<div class="drawer-head">' +
        '<button class="btn btn-icon close" data-action="close-drawer" aria-label="Close">' + I.close + '</button>' +
        '<div class="eyebrow">ACTIVITY LOG</div>' +
        '<h2>Activity</h2>' +
        '<p>Newest first. The oldest entries are dropped automatically after ' + MAX_LOGS + '.</p>' +
      '</div>' +
      '<div class="drawer-body">' +
        '<div class="log-tools">' +
          '<input type="search" data-view="log-search" value="' + esc(view.logSearch) + '" placeholder="Search log…" aria-label="Search log">' +
          '<select data-action="set-log-type" aria-label="Filter log type">' + types.map(function (t) {
            return '<option value="' + t + '"' + (view.logType === t ? ' selected' : '') + '>' + t.toUpperCase() + '</option>';
          }).join('') + '</select>' +
          '<button class="tiny-btn" data-action="copy-logs">Copy all</button>' +
          '<button class="tiny-btn is-danger" data-action="clear-logs">Clear</button>' +
        '</div>' +
        '<div id="log-list" class="log-list">' + logListHTML() + '</div>' +
      '</div>' +
      '<div class="drawer-foot">' +
        '<span class="mono">' + filteredLogs().length + ' / ' + state.logs.length + ' SHOWN</span>' +
        '<span style="display:flex;gap:6px">' +
          '<input id="note-input" type="text" maxlength="400" placeholder="Write a note…" aria-label="New log note" style="border:1px solid var(--rule-strong);background:var(--surface);padding:6px 8px;font-size:11px;width:190px">' +
          '<button class="btn btn-strong" data-action="add-note">' + I.plus + ' Note</button>' +
        '</span>' +
      '</div>';
  }

  function renderLogList() {
    var el = document.getElementById('log-list');
    if (el) el.innerHTML = logListHTML();
  }

  function renderDrawer() {
    var el = document.getElementById('drawer');
    var back = document.getElementById('drawer-backdrop');
    if (!view.drawer) {
      el.classList.add('hidden');
      back.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.classList.remove('hidden');
    back.classList.remove('hidden');
    el.innerHTML = view.drawer === 'pool' ? poolHTML() : logsHTML();
  }

  function render() {
    var y = window.scrollY;
    var d = document.getElementById('drawer');
    var ds = d && !d.classList.contains('hidden') ? d.scrollTop : 0;
    renderMeter();
    renderToolbar();
    renderBoard();
    renderDrawer();
    renderSaveChip();
    renderUndoButton();
    tickQuotaChips();
    window.scrollTo(0, y);
    if (d && !d.classList.contains('hidden')) d.scrollTop = ds;
  }

  /* ---------------- context helper ---------------- */

  function ctxOf(el) {
    var rc = el.closest('.row-card');
    var sc = el.closest('.slot-card');
    var pi = el.closest('.pool-item');
    return {
      row: rc ? findRow(rc.getAttribute('data-row')) : null,
      rowId: rc ? rc.getAttribute('data-row') : null,
      slot: sc && rc ? findSlot(rc.getAttribute('data-row'), sc.getAttribute('data-slot')) : null,
      slotId: sc ? sc.getAttribute('data-slot') : null,
      profile: pi ? findProfile(pi.getAttribute('data-profile')) : null,
      profileId: pi ? pi.getAttribute('data-profile') : null
    };
  }

  /* ---------------- actions ---------------- */

  async function copyEmail(profile) {
    var email = (profile.email || '').trim();
    if (!email) { toast('No Gmail address on this profile', 'warn'); return; }
    var ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(email);
        ok = true;
      }
    } catch (e) { ok = false; }
    if (!ok) {
      var ta = document.createElement('textarea');
      ta.value = email;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
    }
    toast(ok ? 'Gmail address copied' : 'Copy blocked by the browser', ok ? 'ok' : 'warn');
  }

  async function launchGroup(row, rowId, mode) {
    if (!row || !rowId) return;
    mode = mode === 'all' ? 'all' : 'working';
    try {
      var res = await fetch(LAUNCH_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: rowId, mode: mode })
      });
      var data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'launch failed');
      var label = mode === 'all' ? 'all assigned' : 'working';
      log('row', 'Launched ' + data.count + ' ' + label + ' Chrome profiles in ' + rowName(row) + '.');
      toast('Launched ' + data.count + ' ' + label + ' profiles', 'ok');
    } catch (e) {
      toast('Launch failed: ' + (e.message || 'local server needed'), 'error');
    }
  }

  async function onClick(ev) {
    var pick = ev.target.closest && ev.target.closest('[data-suggest-index]');
    if (pick) {
      clearTimeout(suggestBlurTimer);
      pickSuggest(Number(pick.getAttribute('data-suggest-index')));
      return;
    }
    var fw = document.querySelector('.filter-wrap');
    if (fw && !fw.contains(ev.target)) closeFilterMenu();
    var el = ev.target.closest('[data-action]');
    if (!el || el.disabled || el.tagName === 'SELECT') return;
    var a = el.getAttribute('data-action');
    var c = ctxOf(el);

    switch (a) {
      case 'toggle-theme': {
        var dark = !document.documentElement.classList.contains('dark');
        document.documentElement.classList.toggle('dark', dark);
        try { localStorage.setItem('profile-board-theme', dark ? 'dark' : 'light'); }
        catch (e) { /* storage blocked */ }
        toast(dark ? 'Dark mode on' : 'Light mode on', 'ok');
        break;
      }

      case 'toggle-anims':
        animOn = !animOn;
        try { localStorage.setItem('profile-board-anim', animOn ? 'on' : 'off'); }
        catch (e) { /* storage blocked */ }
        renderAnimButton();
        renderBoard();
        toast(animOn ? 'Animations on' : 'Animations off', 'ok');
        break;

      case 'toggle-view-mode':
        viewMode = viewMode === 'compact' ? 'expanded' : 'compact';
        try { localStorage.setItem('profile-board-view-mode', viewMode); }
        catch (e) { /* storage blocked */ }
        renderViewModeButton();
        toast(viewMode === 'expanded' ? 'Expanded view' : 'Compact view', 'ok');
        break;

      case 'edit-quota': {
        if (c.row) openQuotaPicker(c.row, el);
        break;
      }

      case 'launch-group': {
        el.disabled = true;
        await launchGroup(c.row, c.rowId, el.getAttribute('data-mode'));
        setTimeout(function () { el.disabled = false; }, 1200);
        break;
      }

      case 'reroll-anim': {
        if (!c.row) break;
        pushUndo();
        var count = (ANIM_FILES && ANIM_FILES[animCategory(c.row)]) ? ANIM_FILES[animCategory(c.row)].length : 7;
        var next = c.row.anim;
        if (count > 1) {
          while (next === c.row.anim) next = Math.floor(Math.random() * count);
        }
        c.row.anim = next % count;
        render();
        scheduleSave();
        break;
      }

      case 'toggle-search':
        toggleSearch();
        break;

      case 'toggle-filter': {
        var menu = document.getElementById('filter-menu');
        if (menu) menu.classList.toggle('hidden');
        break;
      }

      case 'undo':
        undo();
        break;

      case 'save-now':
        log('save', 'Manual save — state written.');
        renderSaveChip();
        await saveNow();
        toast('Progress saved', 'ok');
        if (view.drawer === 'logs') renderDrawer();
        break;

      case 'export': {
        var blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
        var url = URL.createObjectURL(blob);
        var a2 = document.createElement('a');
        a2.href = url;
        a2.download = 'claude-dashboard-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(a2);
        a2.click();
        a2.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
        log('data', 'Exported a JSON backup.');
        scheduleSave();
        toast('Backup exported', 'ok');
        break;
      }

      case 'import':
        document.getElementById('import-input').click();
        break;

      case 'toggle-pool':
        view.drawer = view.drawer === 'pool' ? null : 'pool';
        render();
        break;

      case 'toggle-logs':
        view.drawer = view.drawer === 'logs' ? null : 'logs';
        render();
        break;

      case 'close-drawer':
        view.drawer = null;
        render();
        break;

      case 'set-filter':
        view.filter = el.getAttribute('data-filter');
        closeFilterMenu();
        renderToolbar();
        renderBoard();
        break;

      case 'add-row': {
        pushUndo();
        var slots = [];
        for (var i = 0; i < 7; i++) slots.push(newSlot());
        var row = {
          id: uid(), label: '', title: '', partCount: 7, category: 'video',
          notes: '', accent: state.rows.length % ACCENTS.length, collapsed: false,
          completed: false, anim: state.rows.length % 7, slots: slots
        };
        state.rows.push(row);
        log('row', 'Group ' + rowName(row) + ' added.');
        view.filter = 'all';
        render();
        scheduleSave();
        break;
      }

      case 'remove-row':
        if (!c.row) break;
        if (!await askConfirm('Delete group ' + rowName(c.row) + '?',
          'This removes the group and its slots. The profiles themselves stay in the pool.')) break;
        pushUndo();
        log('row', 'Group ' + rowName(c.row) + ' deleted.');
        state.rows = state.rows.filter(function (r) { return r !== c.row; });
        render();
        scheduleSave();
        break;

      case 'toggle-collapse':
        if (!c.row) break;
        pushUndo();
        c.row.collapsed = !c.row.collapsed;
        render();
        scheduleSave();
        break;

      case 'clear-title': {
        if (!c.row || !c.row.title) break;
        var clearRowId = c.row.id;
        var previousTitle = c.row.title;
        if (isWorkingRow(c.row)) {
          var confirmed = await askConfirm('Clear video title?', 'This group is working. Clear the video title?');
          if (!confirmed) break;
        }
        applyClearTitle(clearRowId, previousTitle);
        break;
      }

      case 'part-delta': {
        if (!c.row) break;
        var next = clamp(c.row.partCount + Number(el.getAttribute('data-delta')), 1, MAX_PART);
        if (next === c.row.partCount) break;
        pushUndo();
        c.row.partCount = next;
        c.row.slots.forEach(function (s) {
          if (s.part != null && s.part > next) {
            s.part = null;
            if (s.status !== 'idle') s.status = 'idle';
          }
        });
        c.row.completed = false;
        log('part', rowName(c.row) + ' part count changed to ' + next + '.');
        render();
        scheduleSave();
        break;
      }

      case 'add-slot':
        if (!c.row || c.row.slots.length >= MAX_PART) break;
        pushUndo();
        c.row.slots.push(newSlot());
        log('row', 'Slot added to group ' + rowName(c.row) + '.');
        render();
        scheduleSave();
        break;

      case 'remove-slot': {
        if (!c.row || c.row.slots.length <= 1) break;
        var last = c.row.slots[c.row.slots.length - 1];
        if (last.profileId && !await askConfirm('Remove occupied slot?',
          profileName(last.profileId) + ' is in this slot. Removing it will return the profile to the pool.')) break;
        pushUndo();
        c.row.slots.pop();
        log('row', 'Slot removed from group ' + rowName(c.row) + '.');
        render();
        scheduleSave();
        break;
      }

      case 'slot-more': {
        var card = el.closest('.slot-card');
        if (!card) break;
        var wasOpen = card.classList.contains('is-open');
        Array.prototype.forEach.call(document.querySelectorAll('.slot-card.is-open'), function (x) {
          x.classList.remove('is-open');
        });
        if (!wasOpen) card.classList.add('is-open');
        break;
      }

      case 'unassign':
        if (!c.slot || !c.slot.profileId) break;
        pushUndo();
        log('assignment', profileName(c.slot.profileId) + ' returned to the pool from ' + rowName(c.row) + '.');
        c.slot.profileId = null;
        c.slot.part = null;
        c.slot.status = 'idle';
        render();
        scheduleSave();
        break;

      case 'copy-email':
        if (c.profile) copyEmail(c.profile);
        break;

      case 'set-batch-status': {
        if (!c.row) break;
        var bmode = el.getAttribute('data-status');
        if (bmode !== 'idle' && bmode !== 'working') break;
        pushUndo();
        c.row.slots.forEach(function (s) { if (s.profileId) s.status = bmode; });
        c.row.completed = false;
        log('status', rowName(c.row) + ' batch set to ' + STATUS_LABEL[bmode] + ' (' +
          c.row.slots.filter(function (s) { return !!s.profileId; }).length + ' slots).');
        toast('Batch set to ' + STATUS_LABEL[bmode], 'ok');
        render();
        scheduleSave();
        break;
      }

      case 'set-status': {
        if (!c.slot || !c.slot.profileId) break;
        var st = el.getAttribute('data-status');
        if (STATUSES.indexOf(st) < 0 || st === c.slot.status) break;
        pushUndo();
        c.slot.status = st;
        if (c.row.completed && st !== 'done') c.row.completed = false;
        // Completion is derived: every assigned slot being done records it once.
        var assignedSlots = c.row.slots.filter(function (s) { return !!s.profileId; });
        var allDone = assignedSlots.length > 0 && assignedSlots.every(function (s) { return s.status === 'done'; });
        if (allDone && !c.row.completed) {
          c.row.completed = true;
          state.history.push({
            id: uid(), ts: Date.now(), group: rowName(c.row),
            title: c.row.title || 'Untitled', parts: c.row.partCount
          });
          if (state.history.length > 1000) state.history.splice(0, state.history.length - 1000);
        }
        log('status', profileName(c.slot.profileId) + ' → ' + STATUS_LABEL[st] + ' in ' + rowName(c.row) +
          (c.slot.part ? ' · part ' + c.slot.part : '') + '.');
        render();
        scheduleSave();
        break;
      }

      case 'add-profile': {
        if (state.profiles.length >= 40) break;
        pushUndo();
        var n = state.profiles.length + 1;
        while (state.profiles.some(function (x) { return x.name === 'Chrome profile ' + n; })) n++;
        var np = { id: uid(), name: 'Chrome profile ' + n, email: '', note: '' };
        state.profiles.push(np);
        log('profile', 'Profile "' + np.name + '" added to the pool.');
        render();
        scheduleSave();
        setTimeout(function () {
          var inp = document.querySelector('.pool-item[data-profile="' + np.id + '"] input');
          if (inp) { inp.focus(); inp.select(); }
        }, 0);
        break;
      }

      case 'remove-profile':
        if (!c.profile) break;
        if (!await askConfirm('Delete this profile?',
          'The Gmail address and note will be lost. It will also be removed from its group.')) break;
        pushUndo();
        log('profile', 'Profile "' + (c.profile.name || 'Unnamed') + '" deleted.');
        state.profiles = state.profiles.filter(function (p) { return p !== c.profile; });
        state.rows.forEach(function (r) {
          r.slots.forEach(function (s) {
            if (s.profileId === c.profileId) { s.profileId = null; s.part = null; s.status = 'idle'; }
          });
        });
        render();
        scheduleSave();
        break;

      case 'add-note': {
        var input = document.getElementById('note-input');
        var text = input ? input.value.trim() : '';
        if (!text) { toast('Write something first', 'warn'); break; }
        pushUndo();
        log('note', text);
        renderDrawer();
        scheduleSave();
        toast('Note added', 'ok');
        break;
      }

      case 'copy-logs':
        await copyAllLogs();
        break;

      case 'clear-logs':
        if (!await askConfirm('Clear the activity log?', 'All ' + state.logs.length + ' entries will be removed.')) break;
        pushUndo();
        state.logs = [];
        log('system', 'Activity log cleared.');
        renderDrawer();
        scheduleSave();
        break;
    }
  }

  function onChange(ev) {
    var el = ev.target;

    if (el.tagName === 'SELECT' && el.getAttribute('data-action')) {
      var a = el.getAttribute('data-action');
      var c = ctxOf(el);
      if (a === 'set-category' && c.row) {
        var cat = el.value === 'script' ? 'script' : 'video';
        if (cat !== c.row.category) {
          pushUndo();
          c.row.category = cat;
          log('row', rowName(c.row) + ' category set to ' + (cat === 'video' ? 'video generation' : 'script / brainstorming') + '.');
          scheduleSave();
        }
        renderMeter();
        return;
      }
      if (a === 'set-part' && c.row && c.slot) {
        var part = el.value === '' ? null : Number(el.value);
        if (!(part >= 1 && part <= c.row.partCount)) part = null;
        if (part !== c.slot.part) {
          pushUndo();
          if (part != null) {
            c.row.slots.forEach(function (s) {
              if (s !== c.slot && s.part === part) {
                s.part = null;
                if (s.status !== 'idle') s.status = 'idle';
                log('part', 'Part ' + part + ' freed from ' + (s.profileId ? profileName(s.profileId) : 'an empty slot') + ' in ' + rowName(c.row) + '.');
              }
            });
          }
          c.slot.part = part;
          if (part == null && c.slot.status !== 'idle') c.slot.status = 'idle';
          log('part', profileName(c.slot.profileId) + ' set to part ' + (part == null ? 'none' : part) + ' in ' + rowName(c.row) + '.');
          scheduleSave();
        }
        render();
        return;
      }
      if (a === 'assign-profile' && c.row && c.slot) {
        var pid = el.value || null;
        if (pid === c.slot.profileId) return;
        if (pid && !findProfile(pid)) return;
        pushUndo();
        if (pid) {
          state.rows.forEach(function (r) {
            r.slots.forEach(function (s) {
              if (s !== c.slot && s.profileId === pid) {
                log('assignment', profileName(pid) + ' moved from ' + rowName(r) + ' to ' + rowName(c.row) + '.');
                s.profileId = null;
                s.part = null;
                s.status = 'idle';
              }
            });
          });
        } else {
          log('assignment', profileName(c.slot.profileId) + ' returned to the pool from ' + rowName(c.row) + '.');
        }
        c.slot.profileId = pid;
        c.slot.part = null;
        c.slot.status = 'idle';
        log('assignment', pid ? profileName(pid) + ' assigned to ' + rowName(c.row) + '.' : 'Slot cleared in ' + rowName(c.row) + '.');
        render();
        scheduleSave();
        return;
      }
      if (a === 'set-log-type') {
        view.logType = el.value;
        renderLogList();
        var foot = document.querySelector('.drawer-foot .mono');
        if (foot) foot.textContent = filteredLogs().length + ' / ' + state.logs.length + ' SHOWN';
        return;
      }
    }

    if (el.matches && el.matches('[data-field]')) {
      var val = el.value;
      if (val === el.getAttribute('data-orig')) return;
      if (pendingTextUndo) { pushUndo(pendingTextUndo); pendingTextUndo = null; }
      else pushUndo();
      var ctx = ctxOf(el);
      var field = el.getAttribute('data-field');
      if (field === 'label' && ctx.row) {
        ctx.row.label = val;
        log('row', 'Group label changed to "' + (val || '(blank)') + '".');
      } else if (field === 'title' && ctx.row) {
        ctx.row.title = val;
        log('row', 'Video title set to "' + (val || '(blank)') + '" in ' + rowName(ctx.row) + '.');
      } else if (field === 'notes' && ctx.row) {
        ctx.row.notes = val;
        log('note', 'Group notes updated in ' + rowName(ctx.row) + '.');
      } else if (field === 'profile-name' && ctx.profile) {
        ctx.profile.name = val;
        log('profile', 'Profile renamed to "' + (val || '(blank)') + '".');
        renderBoard();
      } else if (field === 'profile-email' && ctx.profile) {
        ctx.profile.email = val;
        log('profile', 'Gmail address updated for ' + (ctx.profile.name || 'a profile') + '.');
        renderBoard();
      } else if (field === 'profile-note' && ctx.profile) {
        ctx.profile.note = val;
        log('note', 'Profile note updated for ' + (ctx.profile.name || 'a profile') + '.');
      }
      el.setAttribute('data-orig', val);
      renderMeter();
      renderSaveChip();
      scheduleSave();
    }
  }

  function onInput(ev) {
    var el = ev.target;
    if (el.getAttribute && el.getAttribute('data-view') === 'search') {
      view.search = el.value;
      renderBoard();
      return;
    }
    if (el.getAttribute && el.getAttribute('data-view') === 'log-search') {
      view.logSearch = el.value;
      renderLogList();
      return;
    }
    if (!el.getAttribute || !el.getAttribute('data-field')) return;
    var c = ctxOf(el);
    var field = el.getAttribute('data-field');
    var val = el.value;
    if (field === 'title' && c.row) showSuggestFor(el);
    if (field === 'label' && c.row) c.row.label = val;
    else if (field === 'title' && c.row) c.row.title = val;
    else if (field === 'notes' && c.row) c.row.notes = val;
    else if (field === 'profile-name' && c.profile) c.profile.name = val;
    else if (field === 'profile-email' && c.profile) c.profile.email = val;
    else if (field === 'profile-note' && c.profile) c.profile.note = val;
    else return;
    scheduleSave();
  }

  /* ---------------- init ---------------- */

  document.addEventListener('click', onClick);
  document.addEventListener('change', onChange);
  document.addEventListener('input', onInput);
  setInterval(tickQuotaChips, 5000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) tickQuotaChips();
  });
  window.addEventListener('focus', tickQuotaChips);

  document.addEventListener('pointerdown', function (ev) {
    if (!quotaPicker) return;
    if (quotaPicker.root.contains(ev.target)) return;
    if (ev.target.closest && ev.target.closest('[data-action="edit-quota"]')) return;
    closeQuotaPicker();
  });

  document.addEventListener('focusin', function (ev) {
    if (ev.target && ev.target.getAttribute && ev.target.getAttribute('data-field')) {
      pendingTextUndo = JSON.stringify(state);
    }
  });

  document.addEventListener('focusout', function (ev) {
    if (ev.target === suggestInput) {
      clearTimeout(suggestBlurTimer);
      suggestBlurTimer = setTimeout(hideSuggest, 140);
    }
  });

  document.addEventListener('keydown', function (ev) {
    if (suggestInput && suggestList && !suggestList.hidden && suggestMatches.length) {
      if (ev.key === 'ArrowDown') { ev.preventDefault(); moveSuggest(1); return; }
      if (ev.key === 'ArrowUp') { ev.preventDefault(); moveSuggest(-1); return; }
      if (ev.key === 'Enter') { ev.preventDefault(); pickSuggest(suggestIndex); return; }
      if (ev.key === 'Escape') { ev.preventDefault(); hideSuggest(); return; }
    }
    if (ev.key === 'Escape' && quotaPicker) {
      ev.preventDefault();
      closeQuotaPicker();
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
      var t = ev.target;
      var typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if (!typing && canUndo()) { ev.preventDefault(); undo(); }
      return;
    }
    if (ev.key !== 'Escape') return;
    closeFilterMenu();
    if (document.getElementById('modal-root').innerHTML) { closeModal(); return; }
    if (view.drawer) { view.drawer = null; render(); }
    Array.prototype.forEach.call(document.querySelectorAll('.slot-card.is-open'), function (x) {
      x.classList.remove('is-open');
    });
  });

  document.getElementById('import-input').addEventListener('change', async function (ev) {
    var file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    var raw;
    try { raw = JSON.parse(await file.text()); }
    catch (e) { toast('Import failed: not valid JSON', 'error'); return; }
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.profiles) || !Array.isArray(raw.rows)) {
      toast('Import failed: wrong file format', 'error');
      return;
    }
    var imported;
    try { imported = normalizeState(raw); }
    catch (e) { toast('Import failed: unexpected data', 'error'); return; }
    var ok = await askConfirm('Replace current board?',
      'This replaces ' + state.profiles.length + ' profiles and ' + state.rows.length +
      ' groups with ' + imported.profiles.length + ' profiles and ' + imported.rows.length + ' groups.');
    if (!ok) return;
    pushUndo();
    state = imported;
    log('data', 'Imported backup: ' + state.profiles.length + ' profiles, ' + state.rows.length + ' groups.');
    view.filter = 'all';
    view.search = '';
    view.drawer = null;
    render();
    await saveNow();
    toast('Backup imported', 'ok');
  });

  loadStorySuggestions();
  window.addEventListener('resize', syncSweepWidths);

  Promise.all([loadState(), loadAnimManifest()]).then(function () {
    renderAnimButton();
    renderViewModeButton();
    render();
  }).catch(function (e) {
    state = defaultState();
    log('system', 'Could not load saved data — started a fresh board.');
    renderAnimButton();
    renderViewModeButton();
    render();
    toast('Could not load saved data', 'warn');
  });
})();
