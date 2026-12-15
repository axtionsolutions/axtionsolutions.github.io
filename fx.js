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
    });
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  window.addEventListener('load', function () { markReveals(); onScroll(); });
  setTimeout(function () { markReveals(); onScroll(); }, 60);
})();
