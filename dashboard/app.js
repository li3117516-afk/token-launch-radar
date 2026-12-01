// Launch Radar dashboard. Reads window.RADAR (written beside dashboard/ by main.ts as data.js)
// and renders four views with no network and no framework:
//   #board            the ranked board, searchable, filterable, sortable
//   #board?cat=..&seg=watch&sort=..&q=..   the same board with a filter applied
//   #p/<slug>         one protocol: its record, the arithmetic of its implied value, its farm plan
//   #live             protocols whose token already trades, at the market's own values
//   #model            how every number on the board is priced, with the category multiples table
(function () {
  'use strict';

  var D = window.RADAR;
  var app = document.getElementById('app');
  if (!D || !app) return;
  document.getElementById('snapshot-tag').textContent = 'snapshot ' + D.as_of + ' · ' + D.rows.length + ' ranked';
  app.setAttribute('aria-busy', 'false');

  /* ---------------- formatting ---------------- */

  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function usd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var a = Math.abs(n);
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function usdFull(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
  function pct(n) {
    if (n === null || n === undefined || !isFinite(n)) return null;
    return (n > 0 ? '+' : '') + n.toFixed(1) + '%';
  }
  function ageLabel(days) {
    if (days === null || days === undefined) return 'unrecorded';
    if (days >= 730) return (days / 365).toFixed(1) + ' yrs';
    if (days >= 60) return Math.round(days / 30.4) + ' mo';
    return days + ' d';
  }
  function mult(x) { return 'x' + x.toFixed(2); }
  function pill(change) {
    var t = pct(change);
    if (t === null) return '<span class="pill flat">no data</span>';
    var cls = change > 0.05 ? 'up' : change < -0.05 ? 'down' : 'flat';
    return '<span class="pill ' + cls + '">' + t + '</span>';
  }

  /* ---------------- shared bits ---------------- */

  var bySlug = {};
  D.rows.forEach(function (r) { bySlug[r.slug] = r; });
  var categories = [];
  var seenCat = {};
  D.rows.forEach(function (r) {
    var c = r.category || 'Uncategorised';
    if (!seenCat[c]) { seenCat[c] = true; categories.push(c); }
  });
  categories.sort();
  var chainsAll = [];
  var seenChain = {};
  D.rows.forEach(function (r) {
    r.chains.forEach(function (c) { if (!seenChain[c]) { seenChain[c] = true; chainsAll.push(c); } });
  });
  chainsAll.sort();

  function setActiveTab(name) {
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) tabs[i].classList.toggle('is-active', tabs[i].getAttribute('data-nav') === name);
  }
  var navButtons = document.querySelectorAll('.tab');
  for (var i = 0; i < navButtons.length; i++) {
    navButtons[i].addEventListener('click', function () {
      var target = this.getAttribute('data-nav');
      location.hash = target === 'board' ? 'board' : target;
    });
  }

  /* ---------------- board view ---------------- */

  var PAGE = 60;
  var boardState = { shown: PAGE };

  function parseParams(hash) {
    var out = {};
    var at = hash.indexOf('?');
    if (at < 0) return out;
    hash.slice(at + 1).split('&').forEach(function (pair) {
      var kv = pair.split('=');
      if (kv.length === 2) out[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1]);
    });
    return out;
  }

  function filteredRows(st) {
    var rows = D.rows.filter(function (r) {
      if (st.seg === 'watch' && !r.watchlist) return false;
      if (st.seg === 'early' && r.watchlist) return false;
      if (st.cat !== 'all' && (r.category || 'Uncategorised') !== st.cat) return false;
      if (st.chain !== 'all' && r.chains.indexOf(st.chain) < 0) return false;
      if (st.q) {
        var hay = (r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase();
        if (hay.indexOf(st.q.toLowerCase()) < 0) return false;
      }
      return true;
    });
    var key = {
      implied: function (r) { return r.implied_value_usd; },
      tvl: function (r) { return r.tvl_usd; },
      change: function (r) { return r.change_7d === null ? -Infinity : r.change_7d; },
      age: function (r) { return r.age_days === null ? -1 : r.age_days; },
      multiple: function (r) { return r.peer_multiple; },
      readiness: function (r) { return r.readiness; },
    }[st.sort] || function (r) { return r.implied_value_usd; };
    rows.sort(function (a, b) { return key(b) - key(a) || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1); });
    return rows;
  }

  function heroHtml() {
    var watchRows = D.rows.filter(function (r) { return r.watchlist; });
    var watchImplied = watchRows.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
    return '<section class="hero">' +
      '<div class="stat"><p class="k">Board implied value</p><p class="v">' + usd(D.total_implied_usd) + '</p><p class="d">summed over ' + D.board_size + ' pre-token protocols</p></div>' +
      '<div class="stat"><p class="k">Watchlist covered</p><p class="v"><span class="amber">' + D.watchlist_size + ' / ' + D.watchlist_size + '</span></p><p class="d">house floor met in full · ' + usd(watchImplied) + ' of implied value</p></div>' +
      '<div class="stat"><p class="k">Early finds below the floor</p><p class="v"><em>' + D.early_size + '</em></p><p class="d">pre-token protocols under the $' + (D.floor_usd / 1e6) + 'M watchlist floor</p></div>' +
      '<div class="stat"><p class="k">Market yardstick</p><p class="v">' + mult(D.global_multiple) + '</p><p class="d">median mcap / TVL across ' + D.global_peers + ' live-token protocols</p></div>' +
      '</section>' +
      '<div class="formula-strip"><b>How a row is priced:</b> <code>implied = TVL x peer multiple x momentum x maturity x breadth</code> — the peer multiple is the median market-cap-per-TVL of the same category\'s live-token protocols in this snapshot. Full method on the <b>How it is priced</b> tab; every row\'s own arithmetic is on its detail page.</div>';
  }

  function controlsHtml(st) {
    var catOpts = '<option value="all">All categories</option>' + categories.map(function (c) {
      return '<option value="' + esc(c) + '"' + (st.cat === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    var chainOpts = '<option value="all">All chains</option>' + chainsAll.map(function (c) {
      return '<option value="' + esc(c) + '"' + (st.chain === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    var sortOpts = [['implied', 'Implied value'], ['tvl', 'TVL'], ['change', '7d change'], ['age', 'Time without a token'], ['multiple', 'Peer multiple'], ['readiness', 'Readiness']]
      .map(function (o) { return '<option value="' + o[0] + '"' + (st.sort === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('');
    return '<div class="controls">' +
      '<input type="search" id="f-q" placeholder="Search name, slug, category…" value="' + esc(st.q) + '" aria-label="Search">' +
      '<select id="f-cat" aria-label="Category">' + catOpts + '</select>' +
      '<select id="f-chain" aria-label="Chain">' + chainOpts + '</select>' +
      '<span class="seg" role="group" aria-label="Segment">' +
      '<button type="button" data-seg="all" class="' + (st.seg === 'all' ? 'is-on' : '') + '">All</button>' +
      '<button type="button" data-seg="watch" class="watch ' + (st.seg === 'watch' ? 'is-on' : '') + '">Watchlist</button>' +
      '<button type="button" data-seg="early" class="' + (st.seg === 'early' ? 'is-on' : '') + '">Early</button>' +
      '</span>' +
      '<select id="f-sort" aria-label="Sort by">' + sortOpts + '</select>' +
      '<span class="count-note" id="count-note"></span>' +
      '</div>';
  }

  function rowHtml(r, maxTvl) {
    var barW = Math.max(3, Math.round(Math.sqrt(r.tvl_usd / maxTvl) * 100));
    return '<tr data-slug="' + esc(r.slug) + '" class="' + (r.rank <= 3 ? 'top' + r.rank : '') + '">' +
      '<td class="rank">' + r.rank + '</td>' +
      '<td><span class="pname">' + esc(r.name) + (r.watchlist ? '<span class="watch-dot">WATCHLIST</span>' : '') + '<span class="slug">' + esc(r.slug) + '</span></span></td>' +
      '<td class="cat">' + esc(r.category || '—') + '</td>' +
      '<td class="chains">' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</td>' +
      '<td class="num">' + usd(r.tvl_usd) + '<span class="tvlbar"><i style="width:' + barW + '%"></i></span></td>' +
      '<td class="num">' + pill(r.change_7d) + '</td>' +
      '<td class="num">' + mult(r.peer_multiple) + '</td>' +
      '<td class="num implied">' + usd(r.implied_value_usd) + '</td>' +
      '<td class="num">' + (r.implied_value_usd / r.tvl_usd).toFixed(2) + '</td>' +
      '<td class="num">' + ageLabel(r.age_days) + '</td>' +
      '<td><span class="meter"><i style="width:' + r.readiness + '%"></i></span><span class="meter-num">' + r.readiness + '</span></td>' +
      '<td class="chev">›</td></tr>';
  }

  function renderBoard(params) {
    setActiveTab('board');
    var st = {
      q: params.q || '',
      cat: params.cat || 'all',
      chain: params.chain || 'all',
      seg: params.seg || 'all',
      sort: params.sort || 'implied',
    };
    var rows = filteredRows(st);
    var maxTvl = rows.reduce(function (m, r) { return Math.max(m, r.tvl_usd); }, 1);
    var shown = rows.slice(0, boardState.shown);
    var head = '<div class="board-wrap"><table class="board"><thead><tr>' +
      '<th>#</th><th>Protocol</th><th>Category</th><th>Chains</th>' +
      '<th class="num sortable" data-sort="tvl">TVL' + (st.sort === 'tvl' ? ' <span class="arrow">▾</span>' : '') + '</th>' +
      '<th class="num sortable" data-sort="change">7d' + (st.sort === 'change' ? ' <span class="arrow">▾</span>' : '') + '</th>' +
      '<th class="num sortable" data-sort="multiple">Peer x' + (st.sort === 'multiple' ? ' <span class="arrow">▾</span>' : '') + '</th>' +
      '<th class="num sortable" data-sort="implied">Implied value' + (st.sort === 'implied' ? ' <span class="arrow">▾</span>' : '') + '</th>' +
      '<th class="num">per $1 TVL</th>' +
      '<th class="num sortable" data-sort="age">No token for' + (st.sort === 'age' ? ' <span class="arrow">▾</span>' : '') + '</th>' +
      '<th>Readiness</th><th></th></tr></thead><tbody>';
    var body = shown.length > 0
      ? shown.map(function (r) { return rowHtml(r, maxTvl); }).join('')
      : '<tr><td colspan="12"><p class="empty-note">No protocol matches this filter. Loosen the search, or clear the category and chain.</p></td></tr>';
    var more = rows.length > shown.length
      ? '<div class="more-row"><button type="button" class="more-btn" id="more">Show more — ' + (rows.length - shown.length) + ' of ' + rows.length + ' still hidden</button></div>'
      : '';
    app.innerHTML = heroHtml() + controlsHtml(st) + head + body + '</tbody></table></div>' + more;
    document.getElementById('count-note').textContent = 'showing ' + shown.length + ' of ' + rows.length + ' protocols';

    function apply(patch) {
      var next = { q: st.q, cat: st.cat, chain: st.chain, seg: st.seg, sort: st.sort };
      Object.keys(patch).forEach(function (k) { next[k] = patch[k]; });
      boardState.shown = PAGE;
      var qs = Object.keys(next).filter(function (k) { return next[k] && next[k] !== 'all' && next[k] !== 'implied'; })
        .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(next[k]); }).join('&');
      location.hash = 'board' + (qs ? '?' + qs : '');
    }
    var q = document.getElementById('f-q');
    var debounce = null;
    q.addEventListener('input', function () {
      clearTimeout(debounce);
      debounce = setTimeout(function () { apply({ q: q.value }); }, 220);
    });
    document.getElementById('f-cat').addEventListener('change', function () { apply({ cat: this.value }); });
    document.getElementById('f-chain').addEventListener('change', function () { apply({ chain: this.value }); });
    document.getElementById('f-sort').addEventListener('change', function () { apply({ sort: this.value }); });
    var segs = app.querySelectorAll('[data-seg]');
    for (var i = 0; i < segs.length; i++) segs[i].addEventListener('click', function () { apply({ seg: this.getAttribute('data-seg') }); });
    var heads = app.querySelectorAll('th.sortable');
    for (var j = 0; j < heads.length; j++) heads[j].addEventListener('click', function () { apply({ sort: this.getAttribute('data-sort') }); });
    var trs = app.querySelectorAll('tbody tr[data-slug]');
    for (var k = 0; k < trs.length; k++) trs[k].addEventListener('click', function () { location.hash = 'p/' + this.getAttribute('data-slug'); });
    var moreBtn = document.getElementById('more');
    if (moreBtn) moreBtn.addEventListener('click', function () { boardState.shown += PAGE; renderBoard(params); });
  }

  /* ---------------- detail view ---------------- */

  function splitStep(text) {
    var ci = text.indexOf(' Cost: ');
    if (ci < 0) return { action: text, cost: null, time: null };
    var rest = text.slice(ci + 7);
    var ti = rest.indexOf('. Time: ');
    if (ti < 0) return { action: text.slice(0, ci), cost: rest.replace(/\.$/, ''), time: null };
    return {
      action: text.slice(0, ci),
      cost: rest.slice(0, ti),
      time: rest.slice(ti + 8).replace(/\.$/, ''),
    };
  }

  function renderDetail(slug) {
    setActiveTab('board');
    var r = bySlug[slug];
    if (!r) { app.innerHTML = '<p class="empty-note">That protocol is not on this board.</p>'; return; }
    var catPeer = null;
    D.category_multiples.forEach(function (c) { if (c.category === (r.category || 'Uncategorised')) catPeer = c; });
    var steps = r.farm_steps.map(function (s) {
      var parts = splitStep(s);
      return '<li><span class="n"></span><div><p>' + esc(parts.action) + '</p>' +
        (parts.cost || parts.time
          ? '<p class="meta">' + (parts.cost ? '<span class="chip">cost <b>' + esc(parts.cost) + '</b></span>' : '') +
            (parts.time ? '<span class="chip">time <b>' + esc(parts.time) + '</b></span>' : '') + '</p>'
          : '') + '</div></li>';
    }).join('');
    app.innerHTML =
      '<button type="button" class="back-btn" id="back">← Back to the board</button>' +
      '<div class="detail-head"><h1>' + esc(r.name) + '</h1>' +
      '<span class="rank-chip">rank #' + r.rank + ' of ' + D.board_size + '</span>' +
      (r.watchlist ? '<span class="watch-chip">ON THE HOUSE WATCHLIST</span>' : '<span class="rank-chip">EARLY FIND · BELOW THE FLOOR</span>') + '</div>' +
      '<p class="detail-sub">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.join(', ') || 'no chains recorded') +
      ' · <span class="mono">' + esc(r.slug) + '</span> · records no token in the ' + D.as_of + ' snapshot</p>' +
      '<div class="detail-grid">' +
      '<section class="panel"><h2>How this number is built</h2><div class="arith">' +
      '<div class="line"><span class="op"></span><span class="what">Total value locked<small>the protocol\'s own figure in the snapshot</small></span><span class="val">' + usdFull(r.tvl_usd) + '</span></div>' +
      '<div class="line"><span class="op">x</span><span class="what">Peer multiple ' + mult(r.peer_multiple) + '<small>median mcap/TVL of ' + (catPeer ? catPeer.peers : 0) + ' live-token ' + esc(r.category || 'Uncategorised') + ' protocols' + (r.peer_fallback ? ' — too few live peers, so the global median stands in' : '') + '</small></span><span class="val">' + mult(r.peer_multiple) + '</span></div>' +
      '<div class="line"><span class="op">x</span><span class="what">Momentum<small>TVL change over 7 days: ' + (pct(r.change_7d) || 'not reported, scored as flat') + ', damped so one hot week cannot double a value</small></span><span class="val">' + mult(r.momentum) + '</span></div>' +
      '<div class="line"><span class="op">x</span><span class="what">Maturity<small>' + (r.age_assumed ? 'listing date unrecorded; scored at the board\'s median age of ' + ageLabel(D.median_age_days) : 'running without a token for ' + ageLabel(r.age_days) + ' — a longer record earns more credit') + '</small></span><span class="val">' + mult(r.maturity) + '</span></div>' +
      '<div class="line"><span class="op">x</span><span class="what">Breadth<small>live on ' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's') + '</small></span><span class="val">' + mult(r.breadth) + '</span></div>' +
      '<div class="line total"><span class="op">=</span><span class="what">Implied value</span><span class="val">' + usdFull(r.implied_value_usd) + '</span></div>' +
      '</div></section>' +
      '<section class="panel"><h2>The record</h2><div class="kv">' +
      '<div><span class="k">TVL</span><span class="v">' + usdFull(r.tvl_usd) + '</span></div>' +
      '<div><span class="k">7d TVL change</span><span class="v">' + (pct(r.change_7d) || 'not reported') + '</span></div>' +
      '<div><span class="k">Tracked since</span><span class="v">' + (r.listed_at || 'unrecorded') + '</span></div>' +
      '<div><span class="k">Without a token</span><span class="v">' + ageLabel(r.age_days) + '</span></div>' +
      '<div><span class="k">Implied per $1 of TVL</span><span class="v">$' + (r.implied_value_usd / r.tvl_usd).toFixed(2) + '</span></div>' +
      '<div><span class="k">Readiness score</span><span class="v">' + r.readiness + ' / 100</span></div>' +
      '<div><span class="k">Chains</span><span class="v">' + r.chains.length + '</span></div>' +
      '<div><span class="k">Token status</span><span class="v">none recorded</span></div>' +
      '</div>' +
      '<p style="color:var(--ink-dim);font-size:13px;margin:14px 0 0">Readiness blends size, record length and momentum for display only; the ranking itself is the implied value above, and nothing else.</p>' +
      '</section>' +
      '<section class="panel" style="grid-column:1 / -1"><h2>Farm plan <span class="accent">— what to do, what it costs, how long it takes</span></h2><ol class="steps">' + steps + '</ol></section>' +
      '</div>';
    document.getElementById('back').addEventListener('click', function () { location.hash = 'board'; });
    window.scrollTo(0, 0);
  }

  /* ---------------- live view ---------------- */

  function renderLive() {
    setActiveTab('live');
    var rows = D.live.map(function (r) {
      return '<tr><td><span class="pname">' + esc(r.name) + '<span class="slug">' + esc(r.symbol || r.slug) + '</span></span></td>' +
        '<td class="cat">' + esc(r.category || '—') + '</td>' +
        '<td class="num">' + usd(r.tvl_usd) + '</td>' +
        '<td class="num">' + usd(r.mcap_usd) + '</td>' +
        '<td class="num">' + mult(r.multiple) + '</td>' +
        '<td class="num">' + pill(r.change_7d) + '</td></tr>';
    }).join('');
    app.innerHTML = '<div class="prose"><h2>Already trading — the yardstick, not the board</h2>' +
      '<p>These protocols\' tokens exist, so the market prices them and the model does not rank them. They are shown because they set the board\'s prices: each category\'s peer multiple is the median of these mcap/TVL ratios within that category. The global median across all ' + D.global_peers + ' live-token protocols in the snapshot is <code>' + mult(D.global_multiple) + '</code>.</p></div>' +
      '<div class="board-wrap"><table class="board"><thead><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">mcap / TVL</th><th class="num">7d</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  /* ---------------- model view ---------------- */

  function renderModel() {
    setActiveTab('model');
    var catRows = D.category_multiples.map(function (c) {
      return '<tr><td>' + esc(c.category) + '</td><td class="num">' + c.peers + '</td><td class="num">' + mult(c.multiple) + '</td><td>' + (c.fallback ? 'global median stands in' : 'its own median') + '</td></tr>';
    }).join('');
    app.innerHTML = '<div class="prose">' +
      '<h2>How it is priced</h2>' +
      '<p>Model <code>' + esc(D.model_version) + '</code>. One formula, applied to every protocol alike, from the snapshot\'s own figures only — no protocol is named, boosted or excluded by hand:</p>' +
      '<p class="formula-big">implied value = TVL x peer multiple x momentum x maturity x breadth</p>' +
      '<h2>The four factors</h2>' +
      '<p><b>Peer multiple.</b> For the protocol\'s category, the median market-cap-per-TVL of the protocols in this same snapshot whose token already trades. A category with fewer than four live peers is priced at the global median (' + mult(D.global_multiple) + ' across ' + D.global_peers + ' protocols) instead of a thin sample, and every multiple is clamped between x0.05 and x3.00 so no category can price a row at an absurd figure.</p>' +
      '<p><b>Momentum.</b> The protocol\'s seven-day TVL change, clamped to [-50%, +100%] and weighted at 0.75, then bounded to [x0.60, x1.75]: growth lifts a value, one hot week never doubles it, and an unreported change scores as flat.</p>' +
      '<p><b>Maturity.</b> Time tracked without a token, from x0.75 when new to x1.25 at four years: the longer a protocol has run on its record alone, the more a launch can credibly be worth. An unrecorded listing date is scored at the board\'s median age (' + ageLabel(D.median_age_days) + ') and the detail page says so.</p>' +
      '<p><b>Breadth.</b> +3% per chain beyond the first, capped at eight extra chains: a protocol already live in nine places has more surface for a launch than a single-chain one.</p>' +
      '<h2>Who is on the board</h2>' +
      '<p>Every protocol on the house watchlist (TVL at or above ' + usd(D.floor_usd) + ', no token recorded, not a wrapped, staked or bridged product of a token that trades), plus the early finds: below that floor, every protocol that records no token and is neither an exchange nor a versioned pool of another protocol — ' + D.board_size + ' rows in all, ' + D.early_size + ' of them early. Above the floor the board adds nothing the watchlist leaves out: a protocol that size which failed the house\'s product screens (a wrapped or staked product of a token that already trades, an exchange\'s own product) is not a launch candidate, however large it is. Protocols whose token already trades are never ranked; they sit on the <b>Already trading</b> tab at the market\'s own values.</p>' +
      '<h2>Category peer multiples</h2>' +
      '<table class="mini"><thead><tr><th>Category</th><th class="num">Live peers</th><th class="num">Multiple used</th><th>Basis</th></tr></thead><tbody>' + catRows + '</tbody></table>' +
      '<h2>What this is not</h2>' +
      '<p>The snapshot says a protocol <em>records</em> no token; it cannot prove none exists, and this page never claims otherwise. An implied value is the value a launch could carry if the protocol\'s record stayed exactly as the snapshot found it — a yardstick for comparing protocols and for deciding where farming time is best spent, not a prediction that any token will be issued, or when, or at what price. Data: ' + esc(D.source) + '.</p>' +
      '</div>';
  }

  /* ---------------- router ---------------- */

  function route() {
    var hash = location.hash.replace(/^#/, '');
    if (hash.indexOf('p/') === 0) renderDetail(decodeURIComponent(hash.slice(2)));
    else if (hash === 'live') renderLive();
    else if (hash === 'model') renderModel();
    else renderBoard(parseParams(hash));
  }
  window.addEventListener('hashchange', route);
  route();
})();
