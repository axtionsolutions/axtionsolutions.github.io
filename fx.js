/* Axtion interface effects: scroll progress, glass navigation, scroll reveals, parallax, spotlight hover. */
(function () {
  'use strict';
  var root = document.documentElement;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* Scroll progress bar */
  var bar = document.createElement('div');
  bar.className = 'ax-progress';
  bar.setAttribute('aria-hidden', 'true');
  document.body.appendChild(bar);

  /* Floating glass navigation, cloned from the page header once it scrolls out of view */
  var glass = null;
  function buildGlassNav() {
    var header = document.querySelector('#page header');
    if (!header || glass) return;
    var inner = header.firstElementChild;
    if (!inner) return;
    glass = document.createElement('div');
    glass.className = 'ax-glassnav';
    glass.setAttribute('aria-hidden', 'true');
    glass.innerHTML = inner.innerHTML;
    glass.querySelectorAll('a').forEach(function (a) { a.setAttribute('tabindex', '-1'); });
    document.body.appendChild(glass);
  }

  /* Scroll reveal: content blocks fade and rise as they enter */
  var io = null;
  function markReveals() {
    if (reduce || !('IntersectionObserver' in window)) return;
    if (!io) {
      io = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (e.isIntersecting) { e.target.setAttribute('data-fx', 'in'); io.unobserve(e.target); }
        });
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    }
    var sections = document.querySelectorAll('#page section');
    sections.forEach(function (sec, si) {
      if (si === 0) return; /* the first section is already in view */
      var wrap = sec.children.length === 1 ? sec.firstElementChild : sec;
      var kids = wrap ? wrap.children : [];
      Array.prototype.forEach.call(kids, function (el, i) {
        if (el.hasAttribute('data-fx') || el.getAttribute('aria-hidden') === 'true') return;
        var r = el.getBoundingClientRect();
        if (r.top < window.innerHeight * 0.9) return; /* already on screen: leave it */
        el.style.setProperty('--fx-delay', Math.min(i, 5) * 70 + 'ms');
        el.setAttribute('data-fx', 'out');
        io.observe(el);
      });
    });
  }

  /* Spotlight: a soft light that follows the cursor over cards */
  document.addEventListener('pointermove', function (e) {
    var card = e.target.closest && e.target.closest('[data-spot]');
    if (!card) return;
    var r = card.getBoundingClientRect();
    card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
    card.style.setProperty('--my', (e.clientY - r.top) + 'px');
  }, { passive: true });


  /* Count-up: numbers count from zero to their value when they scroll into view */
  var NUM = /^(\$)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(\s?(?:%|h|hrs|hours|sec|min|x|\+))?$/;
  var countIO = null;
  function fmt(v, decimals, commas) {
    var t = v.toFixed(decimals);
    if (commas) { var p = t.split('.'); p[0] = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ','); t = p.join('.'); }
    return t;
  }
  function runCount(el) {
    var node = el.firstChild; if (!node || node.nodeType !== 3) return;
    var text = node.nodeValue.trim(); var m = text.match(NUM); if (!m) return;
    var target = parseFloat((m[2] + (m[3] || '')).replace(/,/g, ''));
    var decimals = m[3] ? m[3].length - 1 : 0, commas = m[2].indexOf(',') > -1 || target >= 10000;
    var pre = m[1] || '', post = m[4] || '';
    var start = null, dur = Math.min(1600, 700 + Math.log10(target + 1) * 260), last = null;
    function frame(t) {
      if (last !== null && node.nodeValue !== last) return; /* the page changed it: stop */
      if (start === null) start = t;
      var k = Math.min(1, (t - start) / dur); var e = 1 - Math.pow(1 - k, 3);
      last = pre + fmt(target * e, decimals, commas) + post;
      node.nodeValue = last;
      if (k < 1) requestAnimationFrame(frame); else node.nodeValue = text;
    }
    requestAnimationFrame(frame);
  }
  function markCounts() {
    if (reduce || !('IntersectionObserver' in window)) return;
    if (!countIO) countIO = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { countIO.unobserve(e.target); runCount(e.target); } });
    }, { threshold: 0.6 });
    document.querySelectorAll('#page *, .ax-float *').forEach(function (el) {
      if (el.__axc || el.children.length || el.closest('header,footer,nav,option,select,label,button')) return;
      var t = (el.textContent || '').trim(); var m = t.match(NUM);
      if (!m || (!m[1] && !m[4] && +m[2] < 10) || /^0\d/.test(m[2]) || (!m[1] && /^(19|20)\d\d$/.test(t)) || parseFloat(m[2].replace(/,/g, '')) === 0) return;
      el.__axc = true; countIO.observe(el);
    });
  }

  /* Spotlight and lift on cards across every page */
  function markCards() {
    document.querySelectorAll('#page section div[style]').forEach(function (el) {
      if (el.hasAttribute('data-spot') || el.closest('[data-spot]') || el.querySelector('[data-spot]')) return;
      var st = el.getAttribute('style') || '';
      var r = /border-radius:\s*(\d+)px/.exec(st);
      if (!r || +r[1] < 16 || !/padding:\s*\d{2}px/.test(st) || /position:\s*absolute/.test(st)) return;
      if (el.getBoundingClientRect().width < 220) return;
      var dark = /background:\s*(#111111|#1B1C1E|rgba\(255,255,255,0\.0)/.test(st);
      el.setAttribute('data-spot', dark ? 'light' : 'dark');
    });
  }

  /* Back-to-top glass button */
  var topBtn = document.createElement('button');
  topBtn.type = 'button'; topBtn.className = 'ax-top'; topBtn.setAttribute('aria-label', 'Back to top');
  topBtn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
  topBtn.addEventListener('click', function () { window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' }); });
  document.body.appendChild(topBtn);


  /* Hero glass cards: on narrower screens, sit the right card in the space under the menu
     and the left card in the space under the buttons (diagonal), making room if needed. */
  var floatCss = document.createElement('style'); document.head.appendChild(floatCss);
  function placeFloats() {
    var fl = document.querySelector('.ax-float-l'), fr = document.querySelector('.ax-float-r');
    floatCss.textContent = '';
    if (!fl || !fr || window.innerWidth > 1240) return;
    var hero = fl.parentElement, body = hero.querySelector('.ax-hero-body'), hdr = hero.querySelector('header');
    var eyebrow = body && body.firstElementChild, cta = hero.querySelector('.ax-hero-cta'), build = hero.querySelector('.ax-hero-build');
    if (!body || !hdr || !eyebrow || !cta || !build) return;
    var vw = window.innerWidth, pad = 18, bob = 14;
    var sR = Math.max(0.6, Math.min(1, (vw * 0.5) / fr.offsetWidth)), sL = Math.max(0.6, Math.min(1, (vw * 0.62) / fl.offsetWidth));
    var hR = fr.offsetHeight * sR, hL = fl.offsetHeight * sL;
    var bt = parseFloat(getComputedStyle(body).paddingTop), bb = parseFloat(getComputedStyle(body).paddingBottom);
    var top0 = hdr.getBoundingClientRect().bottom, top1 = eyebrow.getBoundingClientRect().top;
    var bot0 = cta.getBoundingClientRect().bottom, bot1 = build.getBoundingClientRect().top;
    var needTop = Math.max(0, hR + 2 * pad + bob - (top1 - top0)), needBot = Math.max(0, hL + 2 * pad + bob - (bot1 - bot0));
    var css = '.ax-hero-body{padding-top:' + (bt + needTop) + 'px !important;padding-bottom:' + (bb + needBot) + 'px !important}.ax-hero{min-height:' + Math.ceil(hero.offsetHeight + needTop + needBot) + 'px !important}';
    floatCss.textContent = css;
    var hTop = hero.getBoundingClientRect().top;
    top0 = hdr.getBoundingClientRect().bottom - hTop; top1 = eyebrow.getBoundingClientRect().top - hTop;
    bot0 = cta.getBoundingClientRect().bottom - hTop; bot1 = build.getBoundingClientRect().top - hTop;
    var rTop = top0 + bob + Math.max(pad, (top1 - top0 - bob - hR) / 2), lTop = bot0 + bob + Math.max(pad, (bot1 - bot0 - bob - hL) / 2);
    floatCss.textContent = css + '.ax-float-r{top:' + Math.round(rTop) + 'px !important;scale:' + sR.toFixed(3) + '}.ax-float-l{top:' + Math.round(lTop) + 'px !important;scale:' + sL.toFixed(3) + '}';
  }
  var rz; window.addEventListener('resize', function () { clearTimeout(rz); rz = setTimeout(placeFloats, 80); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(placeFloats);

  var ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () {
      ticking = false;
      var y = window.scrollY || 0;
      var max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      bar.style.transform = 'scaleX(' + Math.min(1, y / max) + ')';
      root.style.setProperty('--sy', y);
      buildGlassNav();
      if (glass) glass.classList.toggle('is-on', y > 520);
      topBtn.classList.toggle('is-on', y > 900);
    });
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  function init() { placeFloats(); markCards(); markReveals(); markCounts(); onScroll(); }
  window.addEventListener('load', init);
  setTimeout(init, 60);
  document.addEventListener('click', function () { setTimeout(function () { markCards(); markCounts(); }, 50); });
})();

/* Jump to #section links after the page has rendered (the page is drawn by script, so the browser's own jump misses) */
(function () {
  var ALIAS = { analytics: 'datalens', datalens: 'analytics' };
  function go() {
    var h = decodeURIComponent((location.hash || '').slice(1));
    if (!h) return;
    var el = document.getElementById(h) || (ALIAS[h] && document.getElementById(ALIAS[h]));
    if (!el) return false;
    var y = el.getBoundingClientRect().top + window.pageYOffset - 96;
    window.scrollTo({ top: Math.max(0, y), behavior: 'auto' });
    return true;
  }
  function settle() {
    if (!location.hash) return;
    var n = 0;
    (function tick() { go(); if (++n < 8) setTimeout(tick, 150 * n); })();
  }
  if (document.readyState === 'complete') settle(); else window.addEventListener('load', settle);
  window.addEventListener('hashchange', go);
})();
