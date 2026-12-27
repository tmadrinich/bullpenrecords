// ---------- Streaming reports (staff only) ----------
// Reads the Supabase stream_* tables. Row Level Security lets admins read them and nobody else.
// Requires /js/auth.js (window.bullpenAuth) to be loaded first.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var body = $('st-body'), status = $('st-status'), artistSel = $('st-artist'), periodSel = $('st-period');
  if (!body) return;

  var sb = null, artists = [], pulls = [], songs = {}, drawn = 0, redraw = null;

  // ---- helpers ----
  function el(tag, cls, text, kids) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== null && text !== undefined) n.textContent = text;
    (kids || []).forEach(function (k) { if (k) n.appendChild(k); });
    return n;
  }
  function svg(tag, attrs, text) {
    var n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (text !== undefined) n.textContent = text;
    return n;
  }
  // Dates are plain days, so read and print them in UTC.
  function day(s) { return new Date(s + 'T00:00:00Z'); }
  function fmt(s, year) { return day(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: year ? 'numeric' : undefined, timeZone: 'UTC' }); }
  function range(p, year) { return fmt(p.period_start) + ' – ' + fmt(p.period_end, year); }
  function days(p) { return Math.round((day(p.period_end) - day(p.period_start)) / 86400000) + 1; }
  function n(v) { return v === null || v === undefined ? '—' : Number(v).toLocaleString('en-US'); }
  // Percentages only when both counts are 100 or more. Smaller counts show the plain difference.
  function change(now, was) {
    if (now === null || now === undefined || was === null || was === undefined) return null;
    var d = now - was, sign = d > 0 ? '+' : d < 0 ? '−' : '';
    if (now >= 100 && was >= 100) return { text: sign + Math.abs(100 * d / was).toFixed(1) + '%', down: d < 0 };
    return { text: sign + Math.abs(d), down: d < 0 };
  }
  function say(msg, kind) { status.textContent = msg || ''; status.className = 'status-message' + (kind ? ' ' + kind : ''); status.hidden = !msg; }
  function card(title, note, kids) { return el('div', 'st-card', null, [el('h2', '', title), note ? el('p', 'st-note', note) : null].concat(kids)); }
  function table(heads, rows) {
    var tr = el('tr');
    heads.forEach(function (h, i) { var th = el('th', i && h.num !== false ? 'num' : '', h.t); th.scope = 'col'; tr.appendChild(th); });
    var tb = el('tbody');
    rows.forEach(function (r) {
      var row = el('tr');
      r.forEach(function (c, i) {
        var o = c && typeof c === 'object' ? c : { text: c };
        row.appendChild(el('td', (i && heads[i].num !== false ? 'num' : '') + (o.down ? ' down' : ''), o.text === null || o.text === undefined ? '—' : o.text));
      });
      tb.appendChild(row);
    });
    return el('div', 'table-wrap', null, [el('table', 'table', null, [el('thead', '', null, [tr]), tb])]);
  }
  function byStreams(a, b) { return (b.streams || 0) - (a.streams || 0); }

  // The most recent earlier period of the same length that doesn't overlap.
  function priorOf(p) {
    return pulls.filter(function (q) { return q.artist_id === p.artist_id && q.period_end < p.period_start && days(q) === days(p); })[0] || null;
  }

  // ---- load ----
  function get(q) { return q.then(function (r) { if (r.error) throw r.error; return r.data || []; }); }

  function start() {
    Promise.all([
      get(sb.from('stream_artists').select('id, name').order('name')),
      get(sb.from('stream_pulls').select('id, artist_id, pulled_on, period_start, period_end, stream_reports(pull_id)').order('period_end', { ascending: false })),
      get(sb.from('stream_songs').select('id, title'))
    ]).then(function (r) {
      artists = r[0]; pulls = r[1];
      r[2].forEach(function (s) { songs[s.id] = s.title; });
      artists = artists.filter(function (a) { return reports(a.id).length; });
      if (!artists.length) { say('No streaming reports yet.'); return; }
      artists.forEach(function (a) { artistSel.appendChild(new Option(a.name, a.id)); });
      var hash = decodeURIComponent(location.hash.slice(1));
      var saved = null; try { saved = localStorage.getItem('bullpen-streaming-artist'); } catch (e) {}
      var first = artists.filter(function (a) { return slug(a.name) === hash; })[0] || artists.filter(function (a) { return a.id === saved; })[0] || artists[0];
      artistSel.value = first.id;
      $('st-picks').hidden = false;
      fillPeriods(); show();
    }).catch(fail);
  }
  function slug(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, '-'); }
  function fail(e) { body.textContent = ''; say('Could not load streaming reports: ' + (e && e.message ? e.message : 'try again.'), 'error'); }
  // Periods with a written report. Older filled-in periods are only used for comparison.
  function reports(id) {
    return pulls.filter(function (p) { var r = p.stream_reports; return p.artist_id === id && (Array.isArray(r) ? r.length : r); });
  }
  function fillPeriods() {
    periodSel.textContent = '';
    reports(artistSel.value).forEach(function (p) { periodSel.appendChild(new Option(range(p, true), p.id)); });
  }

  function show() {
    var turn = ++drawn;
    var p = pulls.filter(function (x) { return x.id === periodSel.value; })[0];
    var was = priorOf(p);
    var ids = was ? [p.id, was.id] : [p.id];
    var name = artistSel.options[artistSel.selectedIndex].text;
    say('Loading…');
    Promise.all([
      get(sb.from('stream_artist_stats').select('*').in('pull_id', ids)),
      get(sb.from('stream_song_stats').select('*').in('pull_id', ids)),
      get(sb.from('stream_playlist_stats').select('*').in('pull_id', ids)),
      get(sb.from('stream_city_stats').select('*').eq('pull_id', p.id)),
      get(sb.from('stream_source_stats').select('*').in('pull_id', ids)),
      get(sb.from('stream_reports').select('*').eq('pull_id', p.id)),
      get(sb.from('stream_daily').select('day, streams').eq('artist_id', p.artist_id).gte('day', was ? was.period_start : p.period_start).lte('day', p.period_end).order('day'))
    ]).then(function (r) {
      if (turn !== drawn) return; // a newer pick is already loading
      say('');
      $('st-title').textContent = name;
      render(p, was, { stats: r[0], songs: r[1], playlists: r[2], cities: r[3], sources: r[4], report: r[5][0], daily: r[6] }, name);
    }).catch(function (e) { if (turn === drawn) fail(e); });
  }

  // ---- page ----
  function render(p, was, d, name) {
    var mine = function (list) { return list.filter(function (x) { return x.pull_id === p.id; }); };
    var old = function (list) { return was ? list.filter(function (x) { return x.pull_id === was.id; }) : []; };
    body.textContent = '';

    body.appendChild(el('p', 'st-dates', 'Spotify, ' + range(p, true) + '. Pulled ' + fmt(p.pulled_on, true) + '. ' +
      (was ? 'Changes compare with ' + range(was) + '. Counts under 100 show the difference, not a percentage.' : 'No earlier period of the same length to compare with yet.')));
    if (d.report) body.appendChild(el('p', 'st-lead', d.report.bottom_line));

    // Key numbers
    var now = mine(d.stats)[0] || {}, then = old(d.stats)[0] || {};
    body.appendChild(el('div', 'stat-row', null, [['Streams', 'streams'], ['Listeners', 'listeners'], ['Followers', 'followers'], ['Saves', 'saves'], ['Playlist adds', 'playlist_adds']].map(function (m) {
      var c = change(now[m[1]], then[m[1]]), line = null;
      if (c) line = el('div', 'st-chg', null, [el('b', c.down ? 'down' : '', c.text), document.createTextNode(' from ' + n(then[m[1]]))]);
      return el('div', 'stat', null, [el('div', 'n', n(now[m[1]])), el('div', 'l', m[0]), line]);
    })));

    // Chart
    var legend = el('div', 'st-legend', null, [el('span', '', null, [el('i'), document.createTextNode(range(p))]), was ? el('span', '', null, [el('i', 'old'), document.createTextNode(range(was))]) : null]);
    var box = el('div', 'st-chart');
    body.appendChild(card('Streams over time', '', [legend, box]));
    redraw = function () { chart(box, d.daily, p, name); };
    redraw();

    // Songs
    var oldSongs = {}; old(d.songs).forEach(function (s) { oldSongs[s.song_id] = s.streams; });
    body.appendChild(card('Songs', 'Save rate shows once a song passes 100 streams. Below that it’s too few to judge.', [
      table([{ t: 'Song' }, { t: 'Streams' }, { t: 'Change' }, { t: 'Listeners' }, { t: 'Saves' }, { t: 'Saves per 100 streams' }],
        mine(d.songs).sort(byStreams).map(function (s) {
          var diff = oldSongs[s.song_id] === undefined ? null : s.streams - oldSongs[s.song_id];
          return [songs[s.song_id], n(s.streams), diff === null ? null : { text: (diff > 0 ? '+' : diff < 0 ? '−' : '') + n(Math.abs(diff)), down: diff < 0 }, n(s.listeners), n(s.saves),
            s.streams >= 100 && s.saves !== null ? (100 * s.saves / s.streams).toFixed(1) : 'too few'];
        }))
    ]));

    var two = el('div', 'st-two'), left = el('div'), right = el('div');
    two.appendChild(left); two.appendChild(right); body.appendChild(two);

    // Playlists, with new and lost once an earlier run has them
    var pl = mine(d.playlists).sort(byStreams), oldPl = old(d.playlists);
    var has = function (list, x) { return list.some(function (y) { return y.playlist === x.playlist; }); };
    var lost = oldPl.filter(function (x) { return !has(pl, x); }).map(function (x) { return x.playlist; });
    var plNote = !oldPl.length ? 'New and lost playlists show after the next run.' : lost.length ? 'Lost since last period: ' + lost.join(', ') + '.' : 'No playlists lost since last period.';
    left.appendChild(card('Playlists', plNote, [table([{ t: 'Playlist' }, { t: 'Made by', num: false }, { t: 'Streams' }, { t: 'Listeners' }],
      pl.map(function (x) { return [x.playlist + (oldPl.length && !has(oldPl, x) ? ' (new)' : ''), x.made_by, n(x.streams), n(x.listeners)]; }))]));

    // Sources
    var oldSrc = {}; old(d.sources).forEach(function (s) { oldSrc[s.source] = s.streams; });
    left.appendChild(card('How people got there', 'Active: people chose the song from search, the profile, or their own library and playlists. Programmed: it was served to them by Radio, Mixes or other people’s playlists.', [
      table([{ t: 'Source' }, { t: 'Streams' }, { t: 'Prior period' }], ['Active', 'Programmed', 'Other'].map(function (k) {
        var s = mine(d.sources).filter(function (x) { return x.source === k; })[0];
        return [k, n(s && s.streams), n(oldSrc[k])];
      }))]));

    // Cities
    right.appendChild(card('Where listeners are', '', [table([{ t: 'City' }, { t: 'Listeners' }],
      d.cities.sort(function (a, b) { return b.listeners - a.listeners || a.city.localeCompare(b.city); }).map(function (c) {
        return [c.city + ', ' + (c.country === 'United States' ? c.region : c.country), n(c.listeners)];
      }))]));

    // Next moves and gaps
    if (d.report) {
      var ol = el('ol', 'st-moves');
      d.report.moves.forEach(function (m) { ol.appendChild(el('li', '', null, [el('b', '', m.title), document.createTextNode(' ' + m.text)])); });
      if (d.report.moves.length) body.appendChild(card('Next moves', '', [ol]));
      var ul = el('ul', 'feature-list');
      d.report.gaps.forEach(function (g) { ul.appendChild(el('li', '', g)); });
      if (d.report.gaps.length) body.appendChild(card('Gaps', '', [ul]));
    }
  }

  // ---- chart ----
  function chart(box, rows, p, name) {
    box.textContent = '';
    if (rows.length < 2) { box.appendChild(el('p', 'st-note', 'No daily numbers for this period.')); return; }
    var W = Math.max(240, box.clientWidth), H = 250, L = 34, R = 14, T = 30, B = 26;
    var top = Math.max.apply(null, rows.map(function (r) { return r.streams; })) || 1;
    var step = Math.pow(10, Math.floor(Math.log10(top / 4 || 1)));
    step = Math.max(1, [1, 2, 5, 10].map(function (k) { return k * step; }).filter(function (k) { return top / k <= 5; })[0] || step * 10);
    var max = Math.ceil(top / step) * step;
    var x = function (i) { return L + (W - L - R) * i / (rows.length - 1); };
    var y = function (v) { return H - B - (H - B - T) * v / max; };
    var s = svg('svg', { width: W, height: H, role: 'img', 'aria-label': 'Daily streams for ' + name + ', ' + fmt(rows[0].day) + ' to ' + fmt(rows[rows.length - 1].day) + '. Highest day: ' + top + '.' });
    for (var v = 0; v <= max; v += step) {
      s.appendChild(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--baseline)' }));
      s.appendChild(svg('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }, n(v)));
    }
    var gap = W < 560 ? 14 : 7;
    rows.forEach(function (r, i) { if (i % gap === 0 && x(i) < W - 28) s.appendChild(svg('text', { x: x(i), y: H - 6, 'text-anchor': i ? 'middle' : 'start' }, fmt(r.day))); });
    var cut = rows.findIndex(function (r) { return r.day >= p.period_start; });
    var line = function (from, to, color, w) {
      if (to <= from) return;
      var pts = []; for (var i = from; i <= to; i++) pts.push(x(i).toFixed(1) + ',' + y(rows[i].streams).toFixed(1));
      s.appendChild(svg('polyline', { points: pts.join(' '), fill: 'none', stroke: color, 'stroke-width': w, 'stroke-linejoin': 'round' }));
    };
    line(0, cut, 'var(--infield-dust)', 2);
    line(cut, rows.length - 1, 'var(--rally-red)', 2.5);
    var dot = svg('circle', { r: 4.5, fill: 'var(--chalk)', visibility: 'hidden' });
    s.appendChild(dot);
    var tip = el('div', 'st-tip'); tip.hidden = true;
    box.appendChild(s); box.appendChild(tip);
    function point(e) {
      var i = Math.round((e.clientX - s.getBoundingClientRect().left - L) / (W - L - R) * (rows.length - 1));
      i = Math.max(0, Math.min(rows.length - 1, i));
      dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(rows[i].streams)); dot.setAttribute('visibility', 'visible');
      tip.hidden = false; tip.textContent = fmt(rows[i].day) + ': ' + n(rows[i].streams) + ' streams';
      tip.style.left = Math.max(0, Math.min(W - tip.offsetWidth, x(i) - tip.offsetWidth / 2)) + 'px';
    }
    s.addEventListener('pointermove', point);
    s.addEventListener('pointerdown', point);
    s.addEventListener('pointerleave', function () { dot.setAttribute('visibility', 'hidden'); tip.hidden = true; });
  }

  // ---- wire up ----
  artistSel.addEventListener('change', function () {
    try { localStorage.setItem('bullpen-streaming-artist', artistSel.value); } catch (e) {}
    history.replaceState(null, '', '#' + slug(artistSel.options[artistSel.selectedIndex].text));
    fillPeriods(); show();
  });
  periodSel.addEventListener('change', show);
  var lastWidth = window.innerWidth, timer = null;
  window.addEventListener('resize', function () {
    if (window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    clearTimeout(timer); timer = setTimeout(function () { if (redraw) redraw(); }, 120);
  });

  var auth = window.bullpenAuth;
  if (!auth || !auth.sb) { say('Could not connect. Refresh to try again.', 'error'); return; }
  sb = auth.sb;
  auth.profile.then(function (me) { if (me && me.role === 'admin') start(); });
})();
