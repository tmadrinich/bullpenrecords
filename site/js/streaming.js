// ---------- Streaming (staff only) ----------
// Artist list on the left, one record per artist on the right. Reads the Supabase stream_* tables.
// Row Level Security lets admins read and write them and nobody else.
// Requires /js/auth.js (window.bullpenAuth) to be loaded first.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var body = $('st-body'), status = $('st-status'), list = $('st-list');
  if (!body) return;

  var COLORS = ['var(--rally-red)', 'var(--chalk)', 'var(--infield-dust)', 'var(--stitch-red)', 'var(--clay-brick)'];
  var KINDS = { meta_ads: 'Meta ads', spotify_ads: 'Spotify ads', playlist_pitch: 'Playlist pitch', radio: 'Radio', press: 'Press', other: 'Other' };
  var TABS = { overview: 'Overview', songs: 'Songs', playlists: 'Playlists', audience: 'Audience', activity: 'Activity' };
  var ALL = { id: null, name: 'All artists' };

  var sb = null, db = {}, view = { artist: ALL, tab: 'overview', pull: null }, rangeKey = '28', sorts = {}, redraw = null, turn = 0;
  try { rangeKey = localStorage.getItem('bullpen-streaming-range') || '28'; } catch (e) {}

  // ---- helpers ----
  function el(tag, cls, text, kids) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== null && text !== undefined) n.textContent = text;
    (kids || []).forEach(function (k) { if (k) n.appendChild(typeof k === 'string' ? document.createTextNode(k) : k); });
    return n;
  }
  function svg(tag, attrs, text) {
    var n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function set(n, attrs) { Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); }); return n; }
  // Dates are plain days, so read and print them in UTC.
  function day(s) { return new Date(s + 'T00:00:00Z'); }
  function fmt(s, year) { return day(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: year ? 'numeric' : undefined, timeZone: 'UTC' }); }
  function month(s, long) { return day(s).toLocaleDateString('en-US', { month: 'short', year: long ? 'numeric' : '2-digit', timeZone: 'UTC' }).replace(/ (\d\d)$/, ' ’$1'); }
  function plus(s, days) { return new Date(day(s).getTime() + days * 86400000).toISOString().slice(0, 10); }
  function range(p, year) { return fmt(p.period_start) + ' – ' + fmt(p.period_end, year); }
  function days(p) { return Math.round((day(p.period_end) - day(p.period_start)) / 86400000) + 1; }
  function n(v) { return v === null || v === undefined ? '—' : Number(v).toLocaleString('en-US'); }
  function signed(d) { return (d > 0 ? '+' : d < 0 ? '−' : '') + n(Math.abs(d)); }
  function sum(rows, k) { return rows.reduce(function (t, r) { return t + (Number(r[k]) || 0); }, 0); }
  function slug(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
  function find(rows, k, v) { return rows.filter(function (r) { return r[k] === v; }); }
  // Percentages only when both counts are 100 or more. Smaller counts show the plain difference.
  function change(now, was) {
    if (now === null || now === undefined || was === null || was === undefined) return null;
    var d = now - was;
    if (now >= 100 && was >= 100) return { text: (d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(100 * d / was).toFixed(1) + '%', down: d < 0 };
    return { text: signed(d), down: d < 0 };
  }
  function say(msg, kind) { status.textContent = msg || ''; status.className = 'status-message' + (kind ? ' ' + kind : ''); status.hidden = !msg; }
  function fail(e) { say('Could not load streaming: ' + (e && e.message ? e.message : 'try again.'), 'error'); }
  function card(title, note, kids, side) { return el('section', 'st-card', null, [el('div', 'st-cardhead', null, [el('h2', '', title), side]), note ? el('p', 'st-note', note) : null].concat(kids)); }
  function btn(cls, text, fn) { var b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; }

  // Sortable table. cols: {t: heading, k: key, num, show: fn(row) -> text | node | {text, down}}
  function table(id, cols, rows, first) {
    var sort = sorts[id] || (sorts[id] = first), wrap = el('div', 'table-wrap');
    function draw() {
      wrap.textContent = '';
      var tr = el('tr');
      cols.forEach(function (c) {
        var th = set(el('th', c.num ? 'num' : ''), { scope: 'col' });
        if (c.k) {
          th.appendChild(btn('st-sort', c.t, function () {
            sort.desc = sort.k === c.k ? !sort.desc : !!c.num; sort.k = c.k; draw();
            var again = wrap.querySelector('th[aria-sort] .st-sort'); if (again) again.focus();
          }));
          if (sort.k === c.k) th.setAttribute('aria-sort', sort.desc ? 'descending' : 'ascending');
        } else th.textContent = c.t;
        tr.appendChild(th);
      });
      var tb = el('tbody');
      rows.slice().sort(function (a, b) {
        var x = a[sort.k], y = b[sort.k];
        if (x === y) return 0;
        if (x === null || x === undefined) return 1;  // blanks last either way
        if (y === null || y === undefined) return -1;
        return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * (sort.desc ? -1 : 1);
      }).forEach(function (r) {
        tb.appendChild(el('tr', '', null, cols.map(function (c) {
          var v = c.show ? c.show(r) : c.num ? n(r[c.k]) : r[c.k];
          var cls = c.num ? 'num' : '';
          if (v && v.nodeType) return el('td', cls, null, [v]);
          if (v && typeof v === 'object') return el('td', cls + (v.down ? ' down' : ''), v.text);
          return el('td', cls, v === null || v === undefined || v === '' ? '—' : v);
        })));
      });
      wrap.appendChild(el('table', 'table', null, [el('thead', '', null, [tr]), tb]));
    }
    draw();
    return wrap;
  }
  function delta(k) { return function (r) { return r[k] === null || r[k] === undefined ? '—' : { text: signed(r[k]), down: r[k] < 0 }; }; }

  // ---- load ----
  function get(q) { return q.then(function (r) { if (r.error) throw r.error; return r.data || []; }); }
  function start() {
    var t = { artists: ['stream_artists', 'id, name'], pulls: ['stream_pulls', 'id, artist_id, pulled_on, period_start, period_end'], stats: ['stream_artist_stats', '*'],
      songs: ['stream_songs', 'id, artist_id, title, release_date'], songStats: ['stream_song_stats', '*'], playlists: ['stream_playlist_stats', '*'], cities: ['stream_city_stats', '*'],
      sources: ['stream_source_stats', '*'], reports: ['stream_reports', '*'], activity: ['stream_campaigns', '*'], months: ['stream_artist_monthly', '*'], songMonths: ['stream_song_monthly', '*'] };
    Promise.all(Object.keys(t).map(function (k) { return get(sb.from(t[k][0]).select(t[k][1])).then(function (r) { db[k] = r; }); })).then(function () {
      db.artists = db.artists.filter(function (a) { return reports(a).length; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
      if (!db.artists.length) { say('No streaming reports yet.'); return; }
      window.addEventListener('hashchange', route);
      route();
    }).catch(fail);
  }

  // Periods with a written report, newest first. Older filled-in periods are only used for comparison.
  function reports(a) {
    return db.pulls.filter(function (p) { return p.artist_id === a.id && find(db.reports, 'pull_id', p.id).length; }).sort(function (x, y) { return y.period_end.localeCompare(x.period_end); });
  }
  // The most recent earlier period of the same length that doesn't overlap.
  function priorOf(p) {
    return db.pulls.filter(function (q) { return q.artist_id === p.artist_id && q.period_end < p.period_start && days(q) === days(p); }).sort(function (x, y) { return y.period_end.localeCompare(x.period_end); })[0] || null;
  }
  // One line per artist for the current view: its report period, the one before, and both sets of numbers.
  function lines() {
    var picks;
    if (view.artist.id) picks = [view.pull];
    else {
      var newest = db.artists.map(function (a) { return reports(a)[0]; }).sort(function (x, y) { return y.period_end.localeCompare(x.period_end); })[0];
      picks = db.artists.map(function (a) { return reports(a).filter(function (p) { return p.period_end === newest.period_end && p.period_start === newest.period_start; })[0]; }).filter(Boolean);
    }
    return picks.map(function (p) {
      var was = priorOf(p);
      return { artist: find(db.artists, 'id', p.artist_id)[0], pull: p, was: was, now: find(db.stats, 'pull_id', p.id)[0] || {}, then: was ? find(db.stats, 'pull_id', was.id)[0] || {} : {}, report: find(db.reports, 'pull_id', p.id)[0] };
    });
  }
  function mine(rows) { return view.artist.id ? find(rows, 'artist_id', view.artist.id) : rows; }

  // ---- routing: #matt-mueller/songs ----
  function go(artist, tab) { location.hash = slug(artist.name) + (tab && tab !== 'overview' ? '/' + tab : ''); }
  function route() {
    var parts = decodeURIComponent(location.hash.slice(1)).split('/');
    var a = db.artists.filter(function (x) { return slug(x.name) === parts[0]; })[0] || ALL;
    if (a !== view.artist || !view.pull) view.pull = a.id ? reports(a)[0] : null;
    view.artist = a;
    view.tab = tabs().indexOf(parts[1]) !== -1 ? parts[1] : 'overview';
    render();
  }
  function tabs() { return view.artist.id ? ['overview', 'songs', 'playlists', 'audience', 'activity'] : ['overview', 'songs', 'activity']; }

  // ---- page ----
  function render() {
    say(''); redraw = null; body.textContent = '';
    drawList();
    var L = lines(), p = L[0].pull, was = L[0].was;

    var pick = null;
    if (view.artist.id) {
      var sel = set(el('select'), { id: 'st-period' });
      reports(view.artist).forEach(function (r) { sel.appendChild(new Option(range(r, true), r.id)); });
      sel.value = view.pull.id;
      sel.addEventListener('change', function () { view.pull = find(db.pulls, 'id', sel.value)[0]; render(); });
      pick = el('div', 'field', null, [set(el('label', '', 'Period'), { 'for': 'st-period' }), sel]);
    }
    body.appendChild(el('div', 'st-head', null, [el('div', '', null, [
      el('h1', '', view.artist.name),
      el('p', 'st-meta', (view.artist.id ? '' : L.length + ' artists, ') + range(p, true) + (was ? ', compared with ' + range(was) : '') + '. Next report due ' + fmt(plus(p.period_end, 28)) + '.')
    ]), pick]));

    var bar = set(el('div', 'st-tabs'), { role: 'tablist', 'aria-label': 'Sections' });
    tabs().forEach(function (k) {
      var b = set(btn('', TABS[k], function () { go(view.artist, k); }), { role: 'tab', id: 'tab-' + k, 'aria-selected': String(k === view.tab), 'aria-controls': 'st-panel', tabindex: k === view.tab ? '0' : '-1' });
      b.addEventListener('keydown', function (e) {
        var step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!step) return;
        var all = tabs(), next = all[(all.indexOf(k) + step + all.length) % all.length];
        go(view.artist, next); setTimeout(function () { var t = $('tab-' + next); if (t) t.focus(); }, 30);
      });
      bar.appendChild(b);
    });
    body.appendChild(bar);
    var panel = set(el('div', view.artist.id ? '' : 'st-all'), { id: 'st-panel', role: 'tabpanel', 'aria-labelledby': 'tab-' + view.tab });
    body.appendChild(panel);
    ({ overview: overview, songs: songsTab, playlists: playlistsTab, audience: audienceTab, activity: activityTab })[view.tab](panel, L);
    if (redraw) redraw();
  }

  function drawList() {
    list.textContent = '';
    [ALL].concat(db.artists).forEach(function (a) {
      var now, was;
      if (a.id) { var p = reports(a)[0], q = priorOf(p); now = (find(db.stats, 'pull_id', p.id)[0] || {}).streams; was = q ? (find(db.stats, 'pull_id', q.id)[0] || {}).streams : null; }
      var c = a.id ? change(now, was) : null;
      var link = set(el('a', '', null, [el('b', '', a.name), el('span', '', a.id ? n(now) + ' streams' + (c ? ', ' + c.text : '') : db.artists.length + ' artists')]), { href: '#' + slug(a.name) });
      if (a === view.artist) link.setAttribute('aria-current', 'page');
      list.appendChild(el('li', '', null, [link]));
    });
  }

  function kpi(label, now, was, note) {
    var c = change(now, was);
    return el('div', 'st-kpi', null, [el('div', 'st-label', label), el('div', 'v', n(now)), c ? el('div', 'st-chg', null, [el('b', c.down ? 'down' : '', c.text), ' from ' + n(was)]) : el('div', 'st-chg', note || '')]);
  }

  // ---- overview ----
  function overview(panel, L) {
    var one = view.artist.id ? L[0] : null;
    var compare = L.every(function (l) { return l.was; });
    var total = function (side, k) { return side === 'then' && !compare ? null : sum(L.map(function (l) { return l[side]; }), k); };
    if (one && one.report) panel.appendChild(el('p', 'st-lead', one.report.bottom_line));

    var months = mine(db.months), first = months.map(function (m) { return m.month; }).filter(function (m, i) { return months[i].streams > 0; }).sort()[0];
    var tiles = [kpi('Streams', total('now', 'streams'), total('then', 'streams'))];
    if (one) tiles.push(kpi('Listeners', one.now.listeners, one.then.listeners));
    tiles.push(kpi('Followers', total('now', 'followers'), total('then', 'followers')), kpi('Saves', total('now', 'saves'), total('then', 'saves')), kpi('Playlist adds', total('now', 'playlist_adds'), total('then', 'playlist_adds')),
      kpi('All-time streams', sum(months, 'streams'), null, first ? 'since ' + month(first, true) : ''));
    if (tiles.length % 2) tiles[tiles.length - 1].classList.add('wide');
    panel.appendChild(el('div', 'st-kpis', null, tiles));
    if (!one) panel.appendChild(el('p', 'st-note', 'Listeners aren’t added up, because one person can listen to more than one artist. Someone who follows two artists counts twice in followers.'));

    panel.appendChild(chartCard(L));

    if (!one) panel.appendChild(card('Artists', '', [table('artists', [
      { t: 'Artist', k: 'name', show: function (r) { return set(el('a', 'text-link', r.name), { href: '#' + slug(r.name) }); } },
      { t: 'Streams', k: 'streams', num: 1 }, { t: 'Change', k: 'change', num: 1, show: delta('change') }, { t: 'Listeners', k: 'listeners', num: 1 }, { t: 'Followers', k: 'followers', num: 1 },
      { t: 'Saves', k: 'saves', num: 1 }, { t: 'All time', k: 'all', num: 1 }, { t: 'Open moves', k: 'open', num: 1 }],
      L.map(function (l) {
        return { name: l.artist.name, streams: l.now.streams, change: l.was ? l.now.streams - l.then.streams : null, listeners: l.now.listeners, followers: l.now.followers, saves: l.now.saves,
          all: sum(find(db.months, 'artist_id', l.artist.id), 'streams'), open: l.report.moves.filter(function (m) { return !m.done; }).length };
      }), { k: 'streams', desc: true })]));

    var two = el('div', 'st-two');
    two.appendChild(movesCard(L));
    var recent = mine(db.activity).sort(function (a, b) { return b.starts_on.localeCompare(a.starts_on); }).slice(0, 5);
    var more = btn('st-x', recent.length ? 'See all' : 'Log one', function () { go(view.artist, 'activity'); });
    two.appendChild(card('Recent activity', recent.length ? '' : 'No ads, pitches, radio or press logged yet. Log them and they’ll show on the 28-day chart.', recent.length ? [activityTable(recent, 'recent', false)] : [], more));
    panel.appendChild(two);

    if (one && one.report && one.report.gaps.length) {
      var ul = el('ul', 'feature-list'); one.report.gaps.forEach(function (g) { ul.appendChild(el('li', '', g)); });
      panel.appendChild(card('What’s missing', '', [ul]));
    }
  }

  function movesCard(L) {
    var ul = el('ul', 'st-moves'), msg = set(el('div', 'status-message'), { role: 'status' });
    L.forEach(function (l) {
      l.report.moves.forEach(function (m, i) {
        var box = set(el('input'), { type: 'checkbox' }); box.checked = !!m.done;
        var li = el('li', m.done ? 'done' : '', null, [el('label', '', null, [box, el('span', '', null, [view.artist.id ? null : el('small', '', l.artist.name), el('b', '', m.title), el('span', '', m.text)])])]);
        box.addEventListener('change', function () {
          var next = l.report.moves.map(function (x, j) { return j === i ? Object.assign({}, x, { done: box.checked }) : x; });
          box.disabled = true;
          sb.from('stream_reports').update({ moves: next }).eq('pull_id', l.report.pull_id).select('pull_id').then(function (r) {
            box.disabled = false;
            if (r.error || !(r.data || []).length) { box.checked = !box.checked; msg.textContent = 'Could not save that. Try again.'; msg.className = 'status-message error'; return; }
            l.report.moves = next; li.className = box.checked ? 'done' : ''; msg.textContent = ''; msg.className = 'status-message';
          });
        });
        ul.appendChild(li);
      });
    });
    return card('Next moves', '', [ul, msg]);
  }

  // ---- songs ----
  function songsTab(panel, L) {
    var rows = [];
    L.forEach(function (l) {
      find(db.songs, 'artist_id', l.artist.id).forEach(function (s) {
        var st = find(find(db.songStats, 'pull_id', l.pull.id), 'song_id', s.id)[0] || {}, old = l.was ? find(find(db.songStats, 'pull_id', l.was.id), 'song_id', s.id)[0] : null;
        var ms = find(db.songMonths, 'song_id', s.id), best = ms.slice().sort(function (a, b) { return b.streams - a.streams; })[0];
        rows.push({ title: s.title, artist: l.artist.name, released: s.release_date, streams: st.streams, change: old && st.streams !== undefined ? st.streams - old.streams : null, listeners: st.listeners, saves: st.saves,
          rate: st.streams >= 100 && st.saves !== null ? 100 * st.saves / st.streams : null, all: sum(ms, 'streams'), best: best ? best.streams : null, bestMonth: best ? best.month : null });
      });
    });
    var cols = [{ t: 'Song', k: 'title' }, { t: 'Released', k: 'released', show: function (r) { return r.released ? fmt(r.released, true) : '—'; } }, { t: 'Streams', k: 'streams', num: 1 }, { t: 'Change', k: 'change', num: 1, show: delta('change') },
      { t: 'Listeners', k: 'listeners', num: 1 }, { t: 'Saves', k: 'saves', num: 1 }, { t: 'Saves per 100', k: 'rate', num: 1, show: function (r) { return r.rate === null ? 'too few' : r.rate.toFixed(1); } },
      { t: 'All time', k: 'all', num: 1 }, { t: 'Best month', k: 'best', num: 1, show: function (r) { return r.best ? n(r.best) + ' (' + month(r.bestMonth) + ')' : '—'; } }];
    if (!view.artist.id) cols.splice(1, 0, { t: 'Artist', k: 'artist' });
    panel.appendChild(chartCard(L));
    panel.appendChild(card('Songs', 'Saves per 100 streams shows once a song passes 100 streams in the period. Below that it’s too few to judge.', [table('songs' + (view.artist.id ? '' : '-all'), cols, rows, { k: 'streams', desc: true })]));
  }

  // ---- playlists ----
  function playlistsTab(panel, L) {
    var l = L[0], now = find(db.playlists, 'pull_id', l.pull.id), old = l.was ? find(db.playlists, 'pull_id', l.was.id) : [];
    var match = function (rows, x) { return find(rows, 'playlist', x.playlist)[0]; };
    var lost = old.filter(function (x) { return !match(now, x); }).map(function (x) { return x.playlist; });
    var note = !old.length ? 'New and lost playlists show after the next report.' : lost.length ? 'Lost since last period: ' + lost.join(', ') + '.' : 'No playlists lost since last period.';
    var cols = [{ t: 'Playlist', k: 'playlist' }, { t: 'Made by', k: 'made_by' }, { t: 'Streams', k: 'streams', num: 1 }, { t: 'Listeners', k: 'listeners', num: 1 }];
    if (old.length) cols.push({ t: 'Change', k: 'change', num: 1, show: function (r) { return r.change === null ? 'New' : delta('change')(r); } });
    panel.appendChild(card('Playlists', note, [table('playlists', cols, now.map(function (x) { var o = match(old, x); return Object.assign({ change: o ? x.streams - o.streams : null }, x); }), { k: 'streams', desc: true })]));
  }

  // ---- audience ----
  function audienceTab(panel, L) {
    var l = L[0], two = el('div', 'st-two');
    var all = find(db.sources, 'pull_id', l.pull.id), total = sum(all, 'streams');
    two.appendChild(card('Where listeners are', 'Spotify only gives the last 28 days here, so each report saves its own copy.', [table('cities', [{ t: 'City', k: 'place' }, { t: 'Listeners', k: 'listeners', num: 1 }],
      find(db.cities, 'pull_id', l.pull.id).map(function (c) { return { place: c.city + ', ' + (c.country === 'United States' ? c.region : c.country), listeners: c.listeners }; }), { k: 'listeners', desc: true })]));
    two.appendChild(card('How people got there', 'Active: people chose the song from search, the profile, or their own library and playlists. Programmed: it was served to them by Radio, Mixes or other people’s playlists.', [
      table('sources', [{ t: 'Source', k: 'source' }, { t: 'Streams', k: 'streams', num: 1 }, { t: 'Share', k: 'share', num: 1, show: function (r) { return Math.round(r.share) + '%'; } }, { t: 'Prior period', k: 'was', num: 1 }],
        all.map(function (s) { var o = l.was ? find(find(db.sources, 'pull_id', l.was.id), 'source', s.source)[0] : null; return { source: s.source, streams: s.streams, share: total ? 100 * s.streams / total : 0, was: o ? o.streams : null }; }), { k: 'streams', desc: true })]));
    panel.appendChild(two);
  }

  // ---- activity ----
  function activityTable(rows, id, canRemove) {
    var cols = [{ t: 'Date', k: 'starts_on', show: function (r) { return fmt(r.starts_on, true) + (r.ends_on && r.ends_on !== r.starts_on ? ' – ' + fmt(r.ends_on) : ''); } }];
    if (!view.artist.id) cols.push({ t: 'Artist', k: 'artist' });
    cols.push({ t: 'Type', k: 'type' }, { t: 'Song', k: 'song' }, { t: 'Spend', k: 'cost', num: 1, show: function (r) { return r.cost ? '$' + r.cost.toLocaleString('en-US', { minimumFractionDigits: 2 }) : '—'; } });
    if (canRemove) cols.push({ t: 'Notes', k: 'notes' }, { t: '', show: function (r) {
      var b = btn('st-x', 'Remove', function () {
        if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Remove for good?'; return; }
        b.disabled = true;
        sb.from('stream_campaigns').delete().eq('id', r.id).select('id').then(function (x) {
          if (x.error || !(x.data || []).length) { b.disabled = false; b.textContent = 'Could not remove. Try again'; return; }
          db.activity = db.activity.filter(function (y) { return y.id !== r.id; }); render();
        });
      });
      b.setAttribute('aria-label', 'Remove ' + r.type + ', ' + fmt(r.starts_on));
      return b;
    } });
    return table('act-' + id, cols, rows.map(function (r) {
      var s = find(db.songs, 'id', r.song_id)[0];
      return Object.assign({}, r, { artist: find(db.artists, 'id', r.artist_id)[0].name, type: KINDS[r.kind], song: s ? s.title : null, cost: Number(r.spend) || 0 });
    }), { k: 'starts_on', desc: true });
  }

  function activityTab(panel) {
    var f = el('form', 'st-form'), field = function (label, input, cls) { input.id = 'act-' + slug(label); return el('div', 'field' + (cls ? ' ' + cls : ''), null, [set(el('label', '', label), { 'for': input.id }), input]); };
    var select = function (opts) { var s = el('select'); opts.forEach(function (o) { s.appendChild(new Option(o[1], o[0])); }); return s; };
    var input = function (attrs) { return set(el('input'), attrs); };
    var who = view.artist.id ? null : select(db.artists.map(function (a) { return [a.id, a.name]; }));
    var kind = select(Object.keys(KINDS).map(function (k) { return [k, KINDS[k]]; })), song = el('select');
    var from = input({ type: 'date', required: '' }), to = input({ type: 'date' }), spend = input({ type: 'number', min: '0', step: '0.01', placeholder: '0.00', inputmode: 'decimal' }), notes = input({ type: 'text', maxlength: '300' });
    var save = el('button', 'btn btn-solid', 'Log it'); save.type = 'submit';
    var msg = set(el('div', 'status-message'), { role: 'status' });
    function artistId() { return who ? who.value : view.artist.id; }
    function fillSongs() { song.textContent = ''; song.appendChild(new Option('No one song', '')); find(db.songs, 'artist_id', artistId()).forEach(function (s) { song.appendChild(new Option(s.title, s.id)); }); }
    if (who) { who.addEventListener('change', fillSongs); f.appendChild(field('Artist', who)); }
    fillSongs();
    [field('Type', kind), field('Song', song), field('Start', from), field('End', to), field('Spend', spend), field('Notes', notes, 'wide'), save].forEach(function (x) { f.appendChild(x); });
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var bad = function (t) { msg.textContent = t; msg.className = 'status-message error'; };
      if (to.value && to.value < from.value) { bad('The end date is before the start date.'); return; }
      save.disabled = true;
      sb.from('stream_campaigns').insert({ artist_id: artistId(), song_id: song.value || null, kind: kind.value, starts_on: from.value, ends_on: to.value || null, spend: Number(spend.value) || 0, notes: notes.value.trim() || null }).select('*').then(function (r) {
        save.disabled = false;
        if (r.error || !(r.data || []).length) { bad('Could not save: ' + (r.error ? r.error.message : 'try again.')); return; }
        db.activity.push(r.data[0]); render(); say('Logged.', 'success');
      });
    });
    panel.appendChild(card('Log activity', 'Ads, playlist pitches, radio and press. Entries show on the 28-day chart so you can see what moved the numbers.', [f, msg]));
    var rows = mine(db.activity), spent = sum(rows, 'spend');
    panel.appendChild(card('Activity', rows.length ? rows.length + (rows.length === 1 ? ' entry' : ' entries') + ', $' + spent.toLocaleString('en-US', { minimumFractionDigits: 2 }) + ' spent.' : 'Nothing logged yet.', rows.length ? [activityTable(rows, 'all', true)] : []));
  }

  // ---- charts ----
  function chartCard(L) {
    var box = el('div', 'st-chart'), legend = el('div', 'st-legend'), note = el('p', 'st-note'), seg = set(el('div', 'st-seg'), { role: 'group', 'aria-label': 'Chart range' });
    [['28', '28 days'], ['12', '12 months'], ['all', 'All time']].forEach(function (o) {
      seg.appendChild(set(btn('', o[1], function () {
        rangeKey = o[0]; try { localStorage.setItem('bullpen-streaming-range', rangeKey); } catch (e) {}
        Array.prototype.forEach.call(seg.children, function (b) { b.setAttribute('aria-pressed', String(b === this)); }, this);
        draw();
      }), { 'aria-pressed': String(rangeKey === o[0]) }));
    });
    var what = view.artist.id ? 'song' : 'artist';
    function key(items) { legend.textContent = ''; items.forEach(function (i) { var sw = el('i'); sw.style.background = i[1]; legend.appendChild(el('span', '', null, [sw, i[0]])); }); }
    function draw() {
      if (rangeKey === '28') {
        var p = L[0].pull, was = L.every(function (l) { return l.was; }) ? L[0].was : null, ids = L.map(function (l) { return l.artist.id; }), mark = ++turn;
        note.textContent = 'All ' + (view.artist.id ? 'songs' : 'artists') + ' combined, by day.';
        key([[range(p), COLORS[0]]].concat(was ? [[range(was), COLORS[2]]] : []));
        get(sb.from('stream_daily').select('artist_id, day, streams').in('artist_id', ids).gte('day', was ? was.period_start : p.period_start).lte('day', p.period_end).order('day')).then(function (rows) {
          if (mark !== turn) return;
          var by = {}; rows.forEach(function (r) { by[r.day] = (by[r.day] || 0) + Number(r.streams); });
          var pts = Object.keys(by).sort().map(function (d) { return { day: d, streams: by[d] }; });
          redraw = function () { lineChart(box, pts, p, mine(db.activity)); };
          redraw();
        }).catch(function (e) { if (mark === turn) { box.textContent = ''; box.appendChild(el('p', 'status-message error', 'Could not load the chart: ' + e.message)); } });
      } else {
        turn++;
        var src = view.artist.id ? mine(db.songMonths) : db.months, idKey = view.artist.id ? 'song_id' : 'artist_id', names = view.artist.id ? db.songs : db.artists;
        src = src.filter(function (r) { return Number(r.streams) > 0; });
        var last = db.months.filter(function (m) { return !view.artist.id || m.artist_id === view.artist.id; }).sort(function (a, b) { return b.through.localeCompare(a.through); })[0];
        var end = last.month, begin = src.map(function (r) { return r.month; }).sort()[0], ms = [], d = day(end);
        while (ms.length < 240) { var iso = d.toISOString().slice(0, 10); if (iso < begin || (rangeKey === '12' && ms.length === 12)) break; ms.unshift(iso); d.setUTCMonth(d.getUTCMonth() - 1); }
        var totals = {}; src.forEach(function (r) { if (ms.indexOf(r.month) !== -1) totals[r[idKey]] = (totals[r[idKey]] || 0) + Number(r.streams); });
        var order = Object.keys(totals).sort(function (a, b) { return totals[b] - totals[a]; });
        var series = order.slice(0, order.length > 5 ? 4 : 5).map(function (id, i) { var x = find(names, 'id', id)[0]; return { ids: [id], name: x.title || x.name, color: COLORS[i] }; });
        if (order.length > 5) series.push({ ids: order.slice(4), name: 'Everything else', color: COLORS[4] });
        var data = ms.map(function (m) { return { month: m, parts: series.map(function (s) { return sum(src.filter(function (r) { return r.month === m && s.ids.indexOf(r[idKey]) !== -1; }), 'streams'); }) }; });
        note.textContent = 'All music combined by month, split by ' + what + '. ' + month(end, true) + ' runs through ' + fmt(last.through) + '.';
        key(series.map(function (s) { return [s.name, s.color]; }));
        redraw = function () { barChart(box, data, series); };
        redraw();
      }
    }
    redraw = draw;
    return card('Streams over time', '', [note, legend, box], seg);
  }

  // Shared frame: gridlines, y labels, tooltip.
  function frame(box, top, label, H) {
    box.textContent = '';
    var step = Math.pow(10, Math.floor(Math.log10(Math.max(top, 4) / 4)));
    step = [1, 2, 5, 10].map(function (k) { return k * step; }).filter(function (k) { return k >= 1 && top / k <= 5; })[0] || step * 10;
    var max = Math.max(1, Math.ceil(top / step)) * step;
    var f = { W: Math.max(240, box.clientWidth), H: H, L: 18 + 8 * n(max).length, R: 10, T: 34, B: 26, max: max };
    f.y = function (v) { return f.H - f.B - (f.H - f.B - f.T) * v / max; };
    f.s = svg('svg', { width: f.W, height: H, role: 'img', 'aria-label': label });
    for (var v = 0; v <= max; v += step) {
      f.s.appendChild(svg('line', { x1: f.L, x2: f.W - f.R, y1: f.y(v), y2: f.y(v), stroke: 'var(--baseline)' }));
      f.s.appendChild(svg('text', { x: f.L - 8, y: f.y(v) + 4, 'text-anchor': 'end' }, n(v)));
    }
    var tip = el('div', 'st-tip'); tip.hidden = true;
    box.appendChild(f.s); box.appendChild(tip);
    f.tip = function (x, text) { tip.hidden = false; tip.textContent = text; tip.style.left = Math.max(0, Math.min(f.W - tip.offsetWidth, x - tip.offsetWidth / 2)) + 'px'; };
    f.hide = function () { tip.hidden = true; };
    f.on = function (at, off) {
      var h = function (e) { at(e.clientX - f.s.getBoundingClientRect().left); };
      f.s.addEventListener('pointermove', h); f.s.addEventListener('pointerdown', h);
      f.s.addEventListener('pointerleave', function () { f.hide(); off(); });
    };
    return f;
  }

  function lineChart(box, rows, p, activity) {
    if (rows.length < 2) { box.textContent = ''; box.appendChild(el('p', 'st-note', 'No daily numbers for this period.')); return; }
    var top = Math.max.apply(null, rows.map(function (r) { return r.streams; }));
    var f = frame(box, top, 'Daily streams for ' + view.artist.name + ', ' + fmt(rows[0].day) + ' to ' + fmt(rows[rows.length - 1].day) + '. Highest day: ' + n(top) + '.', 260);
    var x = function (i) { return f.L + (f.W - f.L - f.R) * i / (rows.length - 1); };
    var gap = f.W < 560 ? 14 : 7;
    rows.forEach(function (r, i) { if (i % gap === 0 && x(i) < f.W - 28) f.s.appendChild(svg('text', { x: x(i), y: f.H - 6, 'text-anchor': i ? 'middle' : 'start' }, fmt(r.day))); });
    // Logged ads and pitches: a dashed line on the day each one started
    var logged = {};
    activity.forEach(function (a) { (logged[a.starts_on] = logged[a.starts_on] || []).push(KINDS[a.kind]); });
    rows.forEach(function (r, i) { if (logged[r.day]) f.s.appendChild(svg('line', { x1: x(i), x2: x(i), y1: f.T, y2: f.H - f.B, stroke: 'var(--chalk)', 'stroke-dasharray': '3 4' })); });
    var cut = rows.findIndex(function (r) { return r.day >= p.period_start; });
    var line = function (from, to, color, w) {
      if (to <= from) return;
      var pts = []; for (var i = from; i <= to; i++) pts.push(x(i).toFixed(1) + ',' + f.y(rows[i].streams).toFixed(1));
      f.s.appendChild(svg('polyline', { points: pts.join(' '), fill: 'none', stroke: color, 'stroke-width': w, 'stroke-linejoin': 'round' }));
    };
    line(0, cut, COLORS[2], 2); line(cut, rows.length - 1, COLORS[0], 2.5);
    var dot = svg('circle', { r: 4.5, fill: 'var(--chalk)', visibility: 'hidden' }); f.s.appendChild(dot);
    f.on(function (px) {
      var i = Math.max(0, Math.min(rows.length - 1, Math.round((px - f.L) / (f.W - f.L - f.R) * (rows.length - 1))));
      set(dot, { cx: x(i), cy: f.y(rows[i].streams), visibility: 'visible' });
      f.tip(x(i), fmt(rows[i].day) + ': ' + n(rows[i].streams) + ' streams' + (logged[rows[i].day] ? '\n' + logged[rows[i].day].join(', ') + ' started' : ''));
    }, function () { dot.setAttribute('visibility', 'hidden'); });
  }

  function barChart(box, data, series) {
    if (!data.length) { box.textContent = ''; box.appendChild(el('p', 'st-note', 'No history yet.')); return; }
    var totals = data.map(function (d) { return d.parts.reduce(function (a, b) { return a + b; }, 0); }), top = Math.max.apply(null, totals), hi = totals.indexOf(top);
    var f = frame(box, top, 'Monthly streams for ' + view.artist.name + ', ' + month(data[0].month, true) + ' to ' + month(data[data.length - 1].month, true) + '. Best month: ' + month(data[hi].month, true) + ' with ' + n(top) + '.', 300);
    var slot = (f.W - f.L - f.R) / data.length, w = Math.max(2, Math.min(56, slot * 0.72)), every = Math.ceil(50 / slot);
    data.forEach(function (d, i) {
      var cx = f.L + slot * (i + 0.5), base = 0;
      d.parts.forEach(function (v, j) {
        if (!v) return;
        var y1 = f.y(base), y2 = f.y(base + v); base += v;
        f.s.appendChild(svg('rect', { x: cx - w / 2, width: w, y: y2, height: Math.max(0.5, y1 - y2 - (y1 - y2 > 3 ? 1 : 0)), fill: series[j].color }));
      });
      if ((data.length - 1 - i) % every === 0) f.s.appendChild(svg('text', { x: Math.min(cx, f.W - 22), y: f.H - 6, 'text-anchor': 'middle' }, month(d.month)));
    });
    f.s.appendChild(svg('text', { x: Math.max(f.L + 14, Math.min(f.W - 20, f.L + slot * (hi + 0.5))), y: f.y(top) - 7, 'text-anchor': 'middle', style: 'fill:var(--chalk);font-weight:600' }, n(top)));
    var shade = svg('rect', { y: f.T, height: f.H - f.B - f.T, width: slot, fill: 'var(--chalk)', opacity: 0.08, visibility: 'hidden' }); f.s.appendChild(shade);
    f.on(function (px) {
      var i = Math.max(0, Math.min(data.length - 1, Math.floor((px - f.L) / slot)));
      set(shade, { x: f.L + slot * i, visibility: 'visible' });
      var parts = series.map(function (s, j) { return data[i].parts[j] ? s.name + ': ' + n(data[i].parts[j]) : null; }).filter(Boolean);
      f.tip(f.L + slot * (i + 0.5), month(data[i].month, true) + ': ' + n(totals[i]) + ' streams' + (series.length > 1 && parts.length ? '\n' + parts.join('\n') : ''));
    }, function () { shade.setAttribute('visibility', 'hidden'); });
  }

  // ---- wire up ----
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
