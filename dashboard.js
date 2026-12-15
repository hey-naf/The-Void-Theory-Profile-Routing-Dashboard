/* Dashboard page — read-only analytics from the same local state file.
   No external libraries; all charts are inline SVG and work offline. */

(function () {
  'use strict';

  var KEY = 'profile-routing-board.v1';
  var API = '/api/state';
  var STORY_API = '/api/stories';
  var STORY_STAGE_API = '/api/story-stage';
  var STAGES = [
    'Brainstorm Title', 'Script Written', 'Audited Script', 'Script Chunks',
    'Voiceover’s Generated', 'Lock File Generated', 'Video’s Generating',
    'Chunks Rendered', 'Video Exported', 'Draft thumbnails Generated',
    'Thumbnails Finalized', 'Uploaded to YouTube'
  ];
  var STAGE_COUNT = STAGES.length;
  var COLORS = {
    idle: '#5C7285', working: '#C0522E', done: '#2E7D5B',
    status: '#C0522E', assignment: '#16796D', video: '#2E7D5B', other: '#6C4A9C'
  };
  var state = null;
  var rawState = null;
  var storageMode = 'browser';
  var dashSavePhase = 'idle';
  var dashSavedAt = '';
  var dashUndo = [];
  var drawerMode = null;
  var storySig = null;
  var storyRefreshPending = false;
  var scrollHideTimers = new WeakMap();
  var stories = [];
  var storyRoot = '';
  var storyAvailable = false;
  var selectedStories = Object.create(null);
  var selectionMode = false;
  var dragSelecting = false;

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function pad2(n) { return String(n).padStart(2, '0'); }
  function fmtClock() {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function dateKey(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function dateLabel(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function normalize(raw) {
    var s = (raw && typeof raw === 'object') ? raw : {};
    return {
      profiles: Array.isArray(s.profiles) ? s.profiles : [],
      rows: Array.isArray(s.rows) ? s.rows : [],
      logs: Array.isArray(s.logs) ? s.logs : [],
      history: Array.isArray(s.history) ? s.history : []
    };
  }

  function uid() {
    return 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function dashLog(type, text) {
    if (!rawState || !Array.isArray(rawState.logs)) rawState.logs = [];
    rawState.logs.push({ id: uid(), ts: Date.now(), type: type, text: text });
    if (rawState.logs.length > 500) rawState.logs.splice(0, rawState.logs.length - 500);
    state.logs = rawState.logs;
  }

  function toast(text, kind) {
    var host = document.getElementById('dash-toasts');
    if (!host) return;
    var el = document.createElement('div');
    el.className = 'toast' + (kind === 'warn' ? ' is-warn' : '');
    el.textContent = text;
    host.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 2800);
  }

  function pushDashUndo() {
    dashUndo.push(JSON.stringify(rawState));
    if (dashUndo.length > 20) dashUndo.shift();
  }

  async function saveDashState() {
    var lsOk = true;
    try { localStorage.setItem(KEY, JSON.stringify(rawState)); } catch (e) { lsOk = false; }
    dashSavePhase = 'saving';
    renderSaveChip();
    if (storageMode === 'file') {
      try {
        var res = await fetch(API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(rawState)
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        dashSavePhase = 'saved-file';
        dashSavedAt = fmtClock();
      } catch (e) {
        storageMode = 'browser';
        dashSavePhase = lsOk ? 'saved-browser' : 'error';
        dashSavedAt = fmtClock();
        toast('File write unavailable — kept changes in the browser', 'warn');
      }
    } else {
      dashSavePhase = lsOk ? 'saved-browser' : 'error';
      dashSavedAt = fmtClock();
    }
    renderSaveChip();
  }

  function storySignature() {
    return JSON.stringify(stories.map(function (s) {
      return [s.id, s.number, s.title, s.folder, s.stage, s.overrideStage];
    }));
  }

  function comparableTitle(value) {
    return String(value || '')
      .replace(/^\s*\d{1,2}\s*(?:[.)]\s*|\s+)/, '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function rowIsWorking(row) {
    if (!row || row.completed) return false;
    return (row.slots || []).some(function (slot) {
      return !!slot && !!slot.profileId && slot.status === 'working';
    });
  }

  function highestContiguousEvidence(s) {
    var last = 0;
    for (var i = 1; i <= 11; i++) {
      if (!stageEvidence(s, i)) break;
      last = i;
    }
    return last;
  }

  function applyBoardWorkingStage() {
    var workingTitles = Object.create(null);
    (state.rows || []).forEach(function (row) {
      if (!rowIsWorking(row)) return;
      var key = comparableTitle(row.title);
      if (key) workingTitles[key] = true;
    });
    stories.forEach(function (s) {
      s.boardWorking = !!workingTitles[comparableTitle(s.title)];
      var base = s.overrideStage != null ? s.overrideStage : Number(s.detectedStage || s.stage);
      var next = base;
      if (s.overrideStage == null && next >= 10) {
        var confirmed = highestContiguousEvidence(s);
        var floor = s.boardWorking ? 7 : 1;
        next = Math.max(floor, confirmed);
      }
      if (s.overrideStage == null && s.boardWorking && next < 7) next = 7;
      s.stage = next;
      s.stageName = STAGES[next - 1];
      s.progress = Math.round((next - 1) / (STAGE_COUNT - 1) * 100);
    });
  }

  async function loadStories() {
    var before = storySig;
    try {
      var res = await fetch(STORY_API + '?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return false;
      var data = await res.json();
      stories = Array.isArray(data.stories) ? data.stories : [];
      storyRoot = data.root || '';
      storyAvailable = true;
      applyBoardWorkingStage();
    } catch (e) {
      storyAvailable = false;
      return false;
    }
    storySig = storySignature();
    return before !== null && before !== storySig;
  }

  async function load() {
    var raw = null;
    var serverUp = false;
    try {
      var res = await fetch(API + '?t=' + Date.now(), { cache: 'no-store' });
      if (res.ok) { raw = await res.json(); serverUp = true; }
      else if (res.status === 404) serverUp = true;
    } catch (e) { /* plain file */ }
    if (!raw) {
      try {
        var txt = localStorage.getItem(KEY);
        if (txt) raw = JSON.parse(txt);
      } catch (e) { /* unreadable */ }
    }
    rawState = (raw && typeof raw === 'object') ? raw : normalize(null);
    state = normalize(rawState);
    storageMode = serverUp ? 'file' : 'browser';
    await loadStories();
    pruneSelection();
  }

  async function refreshBoardState() {
    try {
      var res = await fetch(API + '?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return false;
      var raw = await res.json();
      var before = JSON.stringify((state.rows || []).map(function (r) { return r.title; }));
      rawState = raw;
      state = normalize(rawState);
      return before !== JSON.stringify((state.rows || []).map(function (r) { return r.title; }));
    } catch (e) {
      return false;
    }
  }

  function rowName(row, i) {
    return row.label || pad2(i + 1);
  }

  function doneParts(row) {
    var set = Object.create(null);
    (row.slots || []).forEach(function (s) {
      if (s.status === 'done' && s.part != null) set[s.part] = true;
    });
    return Object.keys(set).length;
  }

  function progress(row) {
    if (row.completed) return 100;
    var total = Number(row.partCount) || 0;
    if (!total) return 0;
    return Math.min(100, Math.round(doneParts(row) / total * 100));
  }

  function stats() {
    var c = { idle: 0, working: 0, done: 0 };
    var assignedIds = Object.create(null);
    var partsDone = 0, partsTotal = 0;
    state.rows.forEach(function (r) {
      (r.slots || []).forEach(function (s) {
        if (s.profileId) {
          assignedIds[s.profileId] = true;
          if (s.status === 'idle' || s.status === 'working' || s.status === 'done') c[s.status]++;
        }
      });
      partsDone += doneParts(r);
      partsTotal += Number(r.partCount) || 0;
    });
    return {
      profiles: state.profiles.length,
      assigned: Object.keys(assignedIds).length,
      idle: c.idle, working: c.working, done: c.done,
      active: state.rows.filter(function (r) {
        return !r.completed && (r.slots || []).some(function (s) { return s.status === 'working'; });
      }).length,
      complete: state.rows.filter(function (r) { return r.completed; }).length,
      partsDone: partsDone,
      partsTotal: partsTotal
    };
  }

  function donut(c) {
    var total = c.idle + c.working + c.done;
    var r = 42, circ = 2 * Math.PI * r, offset = 0;
    var svg = '<svg viewBox="0 0 120 120" role="img" aria-label="Status breakdown">' +
      '<circle cx="60" cy="60" r="' + r + '" fill="none" stroke="var(--rule)" stroke-width="14"/>';
    [['idle', c.idle], ['working', c.working], ['done', c.done]].forEach(function (pair) {
      var len = total ? circ * pair[1] / total : 0;
      svg += '<circle cx="60" cy="60" r="' + r + '" fill="none" stroke="' + COLORS[pair[0]] +
        '" stroke-width="14" stroke-dasharray="' + len + ' ' + (circ - len) +
        '" stroke-dashoffset="' + (-offset) + '" transform="rotate(-90 60 60)"/>';
      offset += len;
    });
    svg += '<text x="60" y="57" text-anchor="middle" font-size="21" font-weight="800" fill="var(--ink)">' +
      total + '</text>' +
      '<text x="60" y="73" text-anchor="middle" font-size="7.5" letter-spacing="1" fill="var(--muted)">PROFILES IN USE</text>' +
      '</svg>';
    return '<div class="donut-wrap">' + svg +
      '<div class="legend">' +
        ['idle', 'working', 'done'].map(function (k) {
          return '<div class="legend-row"><span class="swatch" style="background:' + COLORS[k] + '"></span>' +
            k.charAt(0).toUpperCase() + k.slice(1) + '<span class="n">' + c[k] + '</span></div>';
        }).join('') +
      '</div></div>';
  }

  function activityChart() {
    var days = [];
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    for (var i = 13; i >= 0; i--) {
      var d = new Date(today);
      d.setDate(today.getDate() - i);
      days.push({ key: dateKey(d), date: d, status: 0, assignment: 0, video: 0, other: 0 });
    }
    var byKey = Object.create(null);
    days.forEach(function (d) { byKey[d.key] = d; });
    state.logs.forEach(function (l) {
      var d = byKey[dateKey(l.ts)];
      if (!d) return;
      var t = String(l.type || '');
      if (t === 'status' || t === 'part') d.status++;
      else if (t === 'assignment') d.assignment++;
      else if (t === 'video') d.video++;
      else d.other++;
    });

    var W = 720, H = 190, L = 26, R = 8, T = 10, B = 24;
    var pw = W - L - R, ph = H - T - B;
    var max = 1;
    days.forEach(function (d) { max = Math.max(max, d.status + d.assignment + d.video + d.other); });
    var slot = pw / days.length, bw = Math.min(28, slot * 0.6);
    var svg = '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Activity in the last 14 days">';
    [0, Math.round(max / 2), max].forEach(function (v) {
      var y = T + ph - (v / max) * ph;
      svg += '<line x1="' + L + '" y1="' + y + '" x2="' + (W - R) + '" y2="' + y +
        '" stroke="var(--rule)" stroke-width="1"/>' +
        '<text x="' + (L - 5) + '" y="' + (y + 3) + '" text-anchor="end" font-size="8" fill="var(--muted)">' + v + '</text>';
    });
    days.forEach(function (d, i) {
      var x = L + i * slot + (slot - bw) / 2;
      var yBase = T + ph;
      ['status', 'assignment', 'video', 'other'].forEach(function (k) {
        var v = d[k];
        if (!v) return;
        var h = (v / max) * ph;
        yBase -= h;
        svg += '<rect x="' + x.toFixed(1) + '" y="' + yBase.toFixed(1) + '" width="' + bw.toFixed(1) +
          '" height="' + h.toFixed(1) + '" fill="' + COLORS[k] + '"/>';
      });
      if (i % 2 === 0 || i === days.length - 1) {
        svg += '<text x="' + (x + bw / 2).toFixed(1) + '" y="' + (H - 7) +
          '" text-anchor="middle" font-size="8" fill="var(--muted)">' +
          pad2(d.date.getMonth() + 1) + '/' + pad2(d.date.getDate()) + '</text>';
      }
    });
    svg += '</svg>';
    return svg + '<div class="chart-note">Events per day · status &amp; parts / assignment / completion / other · last 14 days</div>' +
      '<div class="legend" style="flex-direction:row;flex-wrap:wrap;gap:12px;margin-top:8px">' +
      [['status', 'Status & parts'], ['assignment', 'Assignment'], ['video', 'Video done'], ['other', 'Other']].map(function (p) {
        return '<div class="legend-row"><span class="swatch" style="background:' + COLORS[p[0]] + '"></span>' + p[1] + '</div>';
      }).join('') + '</div>';
  }

  function card(title, body) {
    return '<section class="dash-card"><h2>' + title + '</h2>' + body + '</section>';
  }

  function stageLegendHTML() {
    return '<div class="stage-strip">' + STAGES.map(function (name, i) {
      return '<div class="stage-chip stage-' + (i + 1) + '">' +
        '<b>' + pad2(i + 1) + '</b><span>' + esc(name) + '</span></div>';
    }).join('') + '</div>';
  }

  function stageEvidence(s, n) {
    if (!s) return false;
    if (s.overrideStage != null) return n <= s.overrideStage;
    var c = s.counts || {};
    var has = function (key) { return Number(c[key] || 0) > 0; };
    var any = has('script') || has('audit') || has('chunks') || has('voiceovers') ||
      has('lockFiles') || has('parts') || has('finalVideo') ||
      has('draftThumbnails') || has('finalThumbnails') || !!s.boardWorking;
    switch (n) {
      case 1: return any;
      case 2: return has('script');
      case 3: return has('audit');
      case 4: return has('chunks');
      case 5: return has('voiceovers') && has('chunks') &&
        Number(c.voiceovers || 0) >= Number(c.chunks || 0);
      case 6: return has('lockFiles');
      case 7: return !!s.boardWorking || has('parts') || has('finalVideo');
      case 8: return has('parts');
      case 9: return has('finalVideo');
      case 10: return has('draftThumbnails');
      case 11: return has('finalThumbnails') || has('thumbnails') || has('images');
      case 12: return false;
    }
    return false;
  }

  function stageTip(s, n) {
    var label = pad2(n) + ' ' + STAGES[n - 1];
    var filled = stageEvidence(s, n);
    if (s.overrideStage != null) {
      return label + (filled
        ? ' — filled by manual stage ' + pad2(s.overrideStage) + '.'
        : ' — not filled; manual stage is ' + pad2(s.overrideStage) + '.');
    }
    if (filled) {
      if (n === 6) return label + ' — filled because a lock file was found in the Default folder.';
      if (n === 7) {
        return s.boardWorking
          ? label + ' — filled because the matching home group is Working.'
          : label + ' — filled because rendered or exported output proves video generation happened.';
      }
      if (n === 10) return label + ' — filled because images were found in the thumbnails folder.';
      if (n === 11) return label + ' — filled because images were found in the story root.';
      return label + ' — evidence found.';
    }
    var reasons = {
      1: 'No script or later file signal was found.',
      2: 'No script file was found.',
      3: 'No audited script (.docx in a default folder) was found.',
      4: 'No part/chunk script files were found.',
      5: 'No matching voiceover ZIPs for the script chunks were found.',
      6: 'No .md or .docx file with "lock" was found in a Default folder.',
      7: 'No matching Working group, rendered chunks, or exported video was found; a thumbnail alone does not confirm this stage.',
      8: 'No rendered part/chunk videos were found.',
      9: 'No final exported video matching the title was found.',
      10: 'No images were found in a thumbnails folder.',
      11: 'No images were found in the story root.',
      12: 'Upload is manual; no local file can detect it.'
    };
    var later = false;
    for (var i = n + 1; i <= STAGE_COUNT; i++) {
      if (stageEvidence(s, i)) { later = true; break; }
    }
    var tip = label + ' — blank: ' + (reasons[n] || 'No evidence found.');
    if (later) tip += ' A later stage has evidence, so this step may have been skipped or done outside the tracked signals.';
    return tip;
  }

  function stageMeter(s) {
    var out = '<span class="stage-meter" aria-hidden="true">';
    for (var i = 1; i <= STAGE_COUNT; i++) {
      out += '<i' + (stageEvidence(s, i) ? ' class="on"' : '') +
        ' title="' + esc(stageTip(s, i)) + '"></i>';
    }
    return out + '</span>';
  }

  function storyRow(s, pane) {
    var selected = s.overrideStage == null ? '' : String(s.overrideStage);
    var meta = 'STAGE ' + pad2(s.stage) + ' / ' + pad2(STAGE_COUNT) + ' · ' + s.progress + '%';
    if (s.overrideStage != null) meta += ' · MANUAL';
    var partRatio = '';
    if (s.stage === 8 && s.counts && s.counts.chunks) {
      partRatio = ' · <b>' + (s.counts.renderedParts || s.counts.parts || 0) +
        '/' + s.counts.chunks + '</b>';
    }
    var picking = selectionMode
      ? '<label class="story-pick" title="Select story ' + s.number + '">' +
          '<input type="checkbox" data-story-pick="' + esc(s.id) + '"' +
            (selectedStories[s.id] ? ' checked' : '') +
            ' aria-label="Select story ' + s.number + '">' +
        '</label>'
      : '<span class="story-pick-space"></span>';
    return '<div class="story-row stage-' + s.stage + (pane === 'work' ? ' is-work' : '') +
        (selectedStories[s.id] ? ' is-selected' : '') +
        '" data-story-id-row="' + esc(s.id) + '">' +
      picking +
      '<span class="story-num">' + pad2(s.number) + '</span>' +
      '<div class="story-body">' +
        '<div class="story-top">' +
          '<span class="story-title" title="' + esc(s.folder) + '">' + esc(s.title) + '</span>' +
          '<span class="story-stage stage-badge stage-badge-' + s.stage + '">' +
            pad2(s.stage) + ' ' + esc(s.stageName) + partRatio + '</span>' +
        '</div>' +
        '<div class="story-sub">' + stageMeter(s) + '<span>' + meta + '</span></div>' +
      '</div>' +
      '<label class="story-override" title="Manual stage override">' +
        '<span class="sr-only">Stage for story ' + s.number + '</span>' +
        '<select data-story-id="' + esc(s.id) + '" aria-label="Stage for story ' + s.number + '">' +
          '<option value=""' + (selected === '' ? ' selected' : '') + '>Auto</option>' +
          STAGES.map(function (name, i) {
            var n = i + 1;
            return '<option value="' + n + '"' + (selected === String(n) ? ' selected' : '') + '>' +
              pad2(n) + ' ' + name + '</option>';
          }).join('') +
        '</select>' +
      '</label>' +
    '</div>';
  }

  function assignmentOf(profileId) {
    for (var i = 0; i < state.rows.length; i++) {
      var row = state.rows[i];
      if ((row.slots || []).some(function (s) { return s.profileId === profileId; })) {
        return rowName(row, i);
      }
    }
    return '';
  }

  function profilesDrawerHTML() {
    return '<div class="drawer-head">' +
        '<button class="btn btn-icon close" data-dash-action="close-drawer" aria-label="Close">×</button>' +
        '<div class="eyebrow">MASTER POOL</div><h2>Profiles</h2>' +
        '<p>Read-only view from the Dashboard. Edit profiles on the routing board.</p>' +
      '</div>' +
      '<div class="drawer-body">' + state.profiles.map(function (p, i) {
        var assign = assignmentOf(p.id);
        return '<div class="pool-item">' +
          '<div class="pi-head"><span class="pi-index">' + pad2(i + 1) + '</span>' +
          '<span class="pi-assign' + (assign ? '' : ' is-free') + '">' +
            (assign ? esc(assign) : 'Unassigned') + '</span></div>' +
          '<div style="font-size:12px;font-weight:700">' + esc(p.name) + '</div>' +
          (p.email ? '<div class="mono" style="margin-top:3px">' + esc(p.email) + '</div>' : '') +
        '</div>';
      }).join('') + '</div>';
  }

  function logsDrawerHTML() {
    var items = state.logs.slice().reverse();
    return '<div class="drawer-head">' +
        '<button class="btn btn-icon close" data-dash-action="close-drawer" aria-label="Close">×</button>' +
        '<div class="eyebrow">ACTIVITY LOG</div><h2>Log</h2>' +
        '<p>Newest first. ' + state.logs.length + ' entries in the current state.</p>' +
      '</div>' +
      '<div class="drawer-body"><div class="log-list">' +
        (items.length ? items.map(function (l) {
          return '<div class="log-item"><span class="lg-icon">·</span>' +
            '<span><span class="lg-time">' + dateLabel(l.ts) + ' · ' + esc(String(l.type || '').toUpperCase()) + '</span>' +
            '<span class="lg-text">' + esc(l.text || '') + '</span></span></div>';
        }).join('') : '<div class="log-empty">No log entries yet.</div>') +
      '</div></div>' +
      '<div class="drawer-foot"><span class="mono">READ ONLY</span>' +
        '<button class="tiny-btn is-danger" data-dash-action="clear-logs">Clear log</button></div>';
  }

  function renderDrawer() {
    var drawer = document.getElementById('dash-drawer');
    var backdrop = document.getElementById('dash-drawer-backdrop');
    if (!drawer || !backdrop) return;
    drawer.classList.toggle('hidden', !drawerMode);
    backdrop.classList.toggle('hidden', !drawerMode);
    if (!drawerMode) { drawer.innerHTML = ''; return; }
    drawer.innerHTML = drawerMode === 'profiles' ? profilesDrawerHTML() : logsDrawerHTML();
  }

  function exportState() {
    var blob = new Blob([JSON.stringify(rawState, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'claude-dashboard-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    dashLog('data', 'Exported a JSON backup from the dashboard.');
    saveDashState().then(render);
    toast('Backup exported', 'ok');
  }

  function storyTrackerHTML() {
    if (!storyAvailable) {
      return card('Story pipeline', '<div class="empty-note">Story folder scanning needs the local server. Start it with START.bat, then reload this page.</div>');
    }
    var completed = stories.filter(function (s) { return s.stage === STAGE_COUNT; });
    var working = stories.filter(function (s) { return s.stage < STAGE_COUNT; });
    completed.sort(function (a, b) { return b.number - a.number; });
    working.sort(function (a, b) { return a.number - b.number; });
    var total = stories.length || 1;
    var rate = Math.round(stories.reduce(function (sum, s) { return sum + s.progress; }, 0) / total);
    var selectedCount = Object.keys(selectedStories).length;
    var head = '<div class="story-head">' +
      '<div><div class="story-big">' + completed.length + '<small> COMPLETED</small></div>' +
      '<div class="story-note">' + working.length + ' in progress · average progression ' + rate + '%</div></div>' +
      '<div class="story-head-actions">' +
        '<button class="story-refresh" data-story-refresh="1" title="Rescan story folders">Rescan</button>' +
      '</div>' +
      '</div>';
    var bulk = !selectionMode ? '' :
      '<div class="story-bulk' + (selectedCount ? ' is-active' : '') + '">' +
        '<span class="bulk-count"><b>' + selectedCount + '</b> SELECTED</span>' +
        '<label><span class="sr-only">Stage for selected stories</span>' +
          '<select id="bulk-stage" aria-label="Stage for selected stories">' +
            '<option value="">Choose stage…</option>' +
            '<option value="auto">Auto (use folder detection)</option>' +
            STAGES.map(function (name, i) {
              return '<option value="' + (i + 1) + '">' + pad2(i + 1) + ' ' + name + '</option>';
            }).join('') +
          '</select>' +
        '</label>' +
        '<button class="btn btn-strong" data-bulk-apply="1"' + (selectedCount ? '' : ' disabled') + '>Apply to selected</button>' +
        '<button class="btn" data-bulk-clear="1"' + (selectedCount ? '' : ' disabled') + '>Clear</button>' +
        '<span class="bulk-hint">Auto clears manual overrides; Uploaded to YouTube stays manual.</span>' +
      '</div>';
    var allPane = '<div class="story-pane" data-story-pane="all"><div class="pane-head">' +
      (selectionMode
        ? '<label class="pane-select"><input type="checkbox" data-select-pane="all"' +
            (completed.length && completed.every(function (s) { return selectedStories[s.id]; }) ? ' checked' : '') +
            ' aria-label="Select all completed stories"> Completed <span>' + completed.length + '</span></label>'
        : '<span>Completed <span>' + completed.length + '</span></span>') +
      '<button class="pane-select-btn" data-toggle-select="1">' + (selectionMode ? 'Done' : 'Select') + '</button>' +
      '</div>' +
      '<div class="story-list">' +
        (completed.length ? completed.map(function (s) { return storyRow(s, 'all'); }).join('')
          : '<div class="empty-note">No completed videos yet</div>') +
      '</div></div>';
    var workPane = '<div class="story-pane" data-story-pane="work"><div class="pane-head">' +
      (selectionMode
        ? '<label class="pane-select"><input type="checkbox" data-select-pane="work"' +
            (working.length && working.every(function (s) { return selectedStories[s.id]; }) ? ' checked' : '') +
            ' aria-label="Select all in-progress stories"> Work in progress <span>' + working.length + '</span></label>'
        : '<span>Work in progress <span>' + working.length + '</span></span>') +
      '<button class="pane-select-btn" data-toggle-select="1">' + (selectionMode ? 'Done' : 'Select') + '</button>' +
      '</div>' +
      '<div class="story-list">' +
        (working.length ? working.map(function (s) { return storyRow(s, 'work'); }).join('')
          : '<div class="empty-note">Nothing in progress right now</div>') +
      '</div></div>';
    return card('Story pipeline · ' + esc(storyRoot),
      head + bulk + '<div class="story-split">' + allPane + workPane + '</div>');
  }

  async function setStoryStage(id, stage) {
    try {
      var res = await fetch(STORY_STAGE_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: id, stage: stage })
      });
      if (!res.ok) throw new Error('save failed');
      await loadStories();
      render();
    } catch (e) {
      render();
    }
  }

  function pruneSelection() {
    var valid = Object.create(null);
    stories.forEach(function (s) { valid[s.id] = true; });
    Object.keys(selectedStories).forEach(function (id) {
      if (!valid[id]) delete selectedStories[id];
    });
  }

  function setSelected(ids, on) {
    ids.forEach(function (id) {
      if (on) selectedStories[id] = true;
      else delete selectedStories[id];
    });
    render();
  }

  function markStorySelected(row, id) {
    row.classList.add('is-selected');
    var box = row.querySelector('input[data-story-pick]');
    if (box) box.checked = true;
  }

  function beginDragSelect(ev, row) {
    var el = ev.target;
    if (!el || (el.closest && el.closest('input, select, button, label'))) return;
    var id = row.getAttribute('data-story-id-row');
    if (!id) return;
    ev.preventDefault();
    if (!ev.ctrlKey && !ev.metaKey && !ev.shiftKey) selectedStories = Object.create(null);
    selectionMode = true;
    dragSelecting = true;
    selectedStories[id] = true;
    markStorySelected(row, id);
  }

  function dragSelectOver(ev) {
    if (!dragSelecting || !ev.target || !ev.target.closest) return;
    var row = ev.target.closest('.story-pane .story-row[data-story-id-row]');
    if (!row) return;
    var id = row.getAttribute('data-story-id-row');
    if (selectedStories[id]) return;
    selectedStories[id] = true;
    markStorySelected(row, id);
  }

  async function applyBulkStage() {
    var input = document.getElementById('bulk-stage');
    var raw = input ? input.value : '';
    if (!raw) return;
    var stage = raw === 'auto' ? null : Number(raw);
    if (stage !== null && !(stage >= 1 && stage <= STAGE_COUNT)) return;
    var ids = Object.keys(selectedStories);
    if (!ids.length) return;
    try {
      var results = await Promise.all(ids.map(function (id) {
        return fetch(STORY_STAGE_API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: id, stage: stage })
        });
      }));
      if (results.some(function (r) { return !r.ok; })) throw new Error('save failed');
      await loadStories();
      pruneSelection();
      render();
    } catch (e) {
      render();
    }
  }

  function renderSaveChip() {
    var chip = document.getElementById('dash-chip');
    var txt = document.getElementById('dash-text');
    if (!chip || !txt) return;
    var label;
    if (dashSavePhase === 'saving') label = 'Saving…';
    else if (dashSavePhase === 'saved-file') label = 'File saved ' + dashSavedAt;
    else if (dashSavePhase === 'saved-browser') label = 'Browser saved ' + dashSavedAt;
    else if (dashSavePhase === 'error') label = 'Save failed';
    else label = storageMode === 'file' ? 'Reading local state file' : 'Reading browser storage';
    chip.className = 'save-chip' +
      (dashSavePhase === 'saving' ? ' is-saving' : dashSavePhase === 'saved-file' ? ' is-file' : '');
    txt.textContent = label;
  }

  function render() {
    var dashEl = document.getElementById('dash');
    var scrolls = [];
    if (dashEl) {
      Array.prototype.forEach.call(dashEl.querySelectorAll('.story-list'), function (el) {
        scrolls.push(el.scrollTop);
      });
    }
    var s = stats();
    var statBody = '<div class="stat-row">' +
      '<div class="stat"><span class="k">Profiles</span><span class="v">' + s.profiles + '<small> / 40</small></span></div>' +
      '<div class="stat"><span class="k">Assigned</span><span class="v">' + s.assigned + '<small> / ' + s.profiles + '</small></span></div>' +
      '<div class="stat"><span class="k">Idle</span><span class="v">' + s.idle + '</span></div>' +
      '<div class="stat"><span class="k">Working</span><span class="v">' + s.working + '</span></div>' +
      '<div class="stat"><span class="k">Done</span><span class="v">' + s.done + '</span></div>' +
      '<div class="stat"><span class="k">Active groups</span><span class="v">' + s.active + '<small> / ' + state.rows.length + '</small></span></div>' +
      '<div class="stat"><span class="k">Videos complete</span><span class="v">' + s.complete + '</span></div>' +
      '<div class="stat"><span class="k">Parts done</span><span class="v">' + s.partsDone + '<small> / ' + s.partsTotal + '</small></span></div>' +
      '</div>';

    var progressBody = '<div class="progress-list">' + state.rows.map(function (r, i) {
      var p = progress(r);
      var counts = { idle: 0, working: 0, done: 0 };
      (r.slots || []).forEach(function (sl) { if (sl.profileId && counts[sl.status] != null) counts[sl.status]++; });
      var col = r.completed ? 'var(--done)' : 'var(--accent)';
      var accents = ['#16796D', '#3B4EA8', '#C0522E', '#2E7D5B', '#6C4A9C', '#A5761F', '#A33A5B'];
      var accent = Number.isInteger(r.accent) ? accents[((r.accent % 7) + 7) % 7] : accents[i % 7];
      return '<div class="progress-item' + (r.completed ? ' is-done' : '') + '" style="--accent:' + accent + '">' +
        '<span class="pi-num">' + pad2(i + 1) + '</span>' +
        '<div class="pi-body">' +
          '<div class="pi-top">' +
            '<span class="pi-title">' + esc(rowName(r, i)) + (r.title ? ' — ' + esc(r.title) : '') + '</span>' +
            '<span class="pi-meta">' + doneParts(r) + '/' + (r.partCount || 0) + ' PARTS · ' + p + '% · ' +
              counts.idle + ' IDLE / ' + counts.working + ' WORKING / ' + counts.done + ' DONE</span>' +
          '</div>' +
          '<div class="pi-track"><div class="pi-fill" style="width:' + p + '%;background:' + col + '"></div></div>' +
        '</div>' +
      '</div>';
    }).join('') + '</div>';
    if (!state.rows.length) progressBody = '<div class="empty-note">No groups on the board</div>';

    var hist = state.history.slice().sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    var historyBody = hist.length
      ? '<table class="history"><thead><tr><th>Date</th><th>Group</th><th>Video</th><th>Parts</th></tr></thead><tbody>' +
        hist.map(function (h) {
          return '<tr><td class="date">' + dateLabel(h.ts) + '</td><td class="group">' + esc(h.group) +
            '</td><td>' + esc(h.title || 'Untitled') + '</td><td class="parts">' + (h.parts || 0) + '</td></tr>';
        }).join('') + '</tbody></table>'
      : '<div class="empty-note">No completed videos recorded yet</div>';

    dashEl.innerHTML =
      storyTrackerHTML() +
      card('Pipeline stages', stageLegendHTML()) +
      '<div class="dash-grid">' +
        card('Current snapshot', statBody) +
        card('Status breakdown', donut({ idle: s.idle, working: s.working, done: s.done })) +
      '</div>' +
      card('Group progress', progressBody) +
      '<div class="dash-grid">' +
        card('Activity — last 14 days', activityChart()) +
      '</div>' +
      card('Completed work · ' + hist.length + ' records', historyBody);

    Array.prototype.forEach.call(dashEl.querySelectorAll('.story-list'), function (el, i) {
      if (scrolls[i] != null) el.scrollTop = scrolls[i];
    });

    document.getElementById('dash-storage').textContent =
      storageMode === 'file' ? 'JSON FILE + BROWSER' : 'BROWSER ONLY';
    document.getElementById('dash-updated').textContent = 'READ ' + new Date().toLocaleString();
    renderSaveChip();
    var undoBtn = document.getElementById('dash-undo');
    if (undoBtn) undoBtn.disabled = !dashUndo.length;
    renderDrawer();
  }

  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    if (drawerMode) {
      drawerMode = null;
      renderDrawer();
      return;
    }
    if (selectionMode) {
      selectionMode = false;
      selectedStories = Object.create(null);
      render();
    }
  });

  document.addEventListener('scroll', function (ev) {
    var list = ev.target;
    if (!list || !list.classList || !list.classList.contains('story-list')) return;
    list.classList.add('is-scrolling');
    var old = scrollHideTimers.get(list);
    if (old) clearTimeout(old);
    scrollHideTimers.set(list, setTimeout(function () {
      list.classList.remove('is-scrolling');
      scrollHideTimers.delete(list);
    }, 3000));
  }, true);

  document.addEventListener('mousedown', function (ev) {
    if (!ev.target || !ev.target.closest) return;
    if (ev.button !== 0) return;
    var pane = ev.target.closest('.story-pane');
    if (!pane) return;
    var row = ev.target.closest('.story-row[data-story-id-row]');
    if (row) beginDragSelect(ev, row);
  });

  document.addEventListener('mouseover', dragSelectOver);
  document.addEventListener('mousemove', function (ev) {
    if (!dragSelecting) return;
    var el = document.elementFromPoint(ev.clientX, ev.clientY);
    if (el) dragSelectOver({ target: el });
  });
  document.addEventListener('mouseup', function () {
    if (!dragSelecting) return;
    dragSelecting = false;
    render();
  });

  document.addEventListener('change', function (ev) {
    var el = ev.target;
    if (!el) return;
    if (el.tagName === 'SELECT' && el.getAttribute('data-story-id')) {
      var raw = el.value;
      setStoryStage(el.getAttribute('data-story-id'), raw === '' ? null : Number(raw));
      return;
    }
    if (el.getAttribute && el.getAttribute('data-story-pick')) {
      if (el.checked) selectedStories[el.getAttribute('data-story-pick')] = true;
      else delete selectedStories[el.getAttribute('data-story-pick')];
      render();
      return;
    }
    if (el.getAttribute && el.getAttribute('data-select-pane')) {
      var which = el.getAttribute('data-select-pane');
      var list = which === 'work'
        ? stories.filter(function (s) { return s.stage < STAGE_COUNT; })
        : stories.filter(function (s) { return s.stage === STAGE_COUNT; });
      setSelected(list.map(function (s) { return s.id; }), el.checked);
    }
  });

  document.addEventListener('click', function (ev) {
    if (!ev.target || !ev.target.closest) return;

    var dashAction = ev.target.closest('[data-dash-action]');
    if (dashAction) {
      var action = dashAction.getAttribute('data-dash-action');
      if (action === 'close-drawer') {
        drawerMode = null;
        renderDrawer();
      } else if (action === 'profiles' || action === 'logs') {
        drawerMode = drawerMode === action ? null : action;
        renderDrawer();
      } else if (action === 'save-now') {
        dashLog('save', 'Manual save from dashboard.');
        render();
        saveDashState().then(function () { render(); toast('Progress saved', 'ok'); });
      } else if (action === 'export') {
        exportState();
      } else if (action === 'import') {
        document.getElementById('dash-import-input').click();
      } else if (action === 'clear-logs') {
        if (!window.confirm('Clear all ' + state.logs.length + ' log entries?')) return;
        pushDashUndo();
        dashLog('system', 'Activity log cleared from dashboard.');
        render();
        saveDashState();
      } else if (action === 'undo') {
        if (!dashUndo.length) return;
        rawState = JSON.parse(dashUndo.pop());
        state = normalize(rawState);
        applyBoardWorkingStage();
        render();
        saveDashState();
        toast('Dashboard change undone', 'ok');
      }
      return;
    }

    if (ev.target.closest('[data-story-refresh]')) {
      loadStories().then(function () {
        storyRefreshPending = false;
        render();
      });
      return;
    }
    if (ev.target.closest('[data-toggle-select]')) {
      selectionMode = !selectionMode;
      if (!selectionMode) selectedStories = Object.create(null);
      render();
      return;
    }
    if (ev.target.closest('[data-bulk-clear]')) {
      selectedStories = Object.create(null);
      render();
      return;
    }
    if (ev.target.closest('[data-bulk-apply]')) {
      applyBulkStage();
    }
  });

  document.getElementById('dash-import-input').addEventListener('change', async function (ev) {
    var file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    var raw;
    try { raw = JSON.parse(await file.text()); }
    catch (e) { toast('Import failed: not valid JSON', 'warn'); return; }
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.profiles) || !Array.isArray(raw.rows)) {
      toast('Import failed: wrong file format', 'warn');
      return;
    }
    if (!window.confirm('Replace current board with ' + raw.profiles.length + ' profiles and ' + raw.rows.length + ' groups?')) return;
    pushDashUndo();
    rawState = raw;
    state = normalize(rawState);
    applyBoardWorkingStage();
    dashLog('data', 'Imported backup from dashboard: ' + state.profiles.length + ' profiles, ' + state.rows.length + ' groups.');
    drawerMode = null;
    render();
    await saveDashState();
    await loadStories();
    pruneSelection();
    render();
    toast('Backup imported', 'ok');
  });

  setInterval(function () {
    if (document.hidden) return;
    refreshBoardState().then(function (stateChanged) {
      return loadStories().then(function (storiesChanged) {
        var beforeSig = storySig;
        if (stateChanged) {
          applyBoardWorkingStage();
          storySig = storySignature();
        }
        if (storiesChanged || stateChanged || beforeSig !== storySig) storyRefreshPending = true;
        if (storyRefreshPending && !dragSelecting) {
          storyRefreshPending = false;
          pruneSelection();
          renderDrawer();
          render();
        }
      });
    });
  }, 10000);

  load().then(render).catch(function () {
    rawState = normalize(null);
    state = normalize(rawState);
    storageMode = 'browser';
    render();
  });
})();
