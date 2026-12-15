/* Axtion site runtime: renders the page template and keeps it in sync with page state. */
(function () {
  'use strict';

  function DCLogic(props) {
    this.props = props || {};
    this.state = {};
  }
  DCLogic.prototype.setState = function (patch) {
    Object.assign(this.state, typeof patch === 'function' ? patch(this.state) : patch);
    schedule();
  };
  window.DCLogic = DCLogic;

  var comp, tpl, root, handlers = [], queued = false;
  var EVENTS = { onclick: 'click', oninput: 'input', onchange: 'input' };
  var BOOL = { disabled: 1, checked: 1, selected: 1, hidden: 1 };

  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () { queued = false; render(); });
  }

  function lookup(path, scope) {
    path = path.trim();
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (/^-?\d+(\.\d+)?$/.test(path)) return +path;
    var parts = path.split('.'), v;
    for (var i = scope.length - 1; i >= 0; i--) {
      if (scope[i] && Object.prototype.hasOwnProperty.call(scope[i], parts[0])) { v = scope[i][parts[0]]; break; }
    }
    for (var j = 1; j < parts.length && v != null; j++) v = v[parts[j]];
    return v;
  }

  var WHOLE = /^\s*\{\{([^}]+)\}\}\s*$/;
  function interp(str, scope) {
    return str.replace(/\{\{([^}]+)\}\}/g, function (_, p) {
      var v = lookup(p, scope);
      return v == null ? '' : String(v);
    });
  }

  function build(node, scope, out) {
    if (node.nodeType === 3) { out.appendChild(document.createTextNode(interp(node.nodeValue, scope))); return; }
    if (node.nodeType !== 1) return;
    var tag = node.tagName.toLowerCase();
    if (tag === 'sc-for') {
      var list = lookup((node.getAttribute('list').match(WHOLE) || [])[1] || '', scope) || [];
      var as = node.getAttribute('as') || 'item';
      list.forEach(function (item, idx) {
        var s = {}; s[as] = item; s[as + 'Index'] = idx;
        kids(node, scope.concat([s]), out);
      });
      return;
    }
    if (tag === 'sc-if') {
      var m = (node.getAttribute('value') || '').match(WHOLE);
      if (m && lookup(m[1], scope)) kids(node, scope, out);
      return;
    }
    var el = document.createElementNS(node.namespaceURI, node.localName);
    for (var i = 0; i < node.attributes.length; i++) {
      var a = node.attributes[i], name = a.name, low = name.toLowerCase();
      if (low.indexOf('hint-') === 0) continue;
      var whole = a.value.match(WHOLE);
      if (EVENTS[low]) {
        var fn = whole ? lookup(whole[1], scope) : null;
        if (typeof fn === 'function') { handlers.push(fn); el.setAttribute('data-ev-' + EVENTS[low], String(handlers.length - 1)); }
        continue;
      }
      var val = whole ? lookup(whole[1], scope) : interp(a.value, scope);
      if (BOOL[low]) { if (val && val !== 'false') el.setAttribute(name, ''); continue; }
      el.setAttribute(name, val == null ? '' : String(val));
    }
    kids(tag === 'template' ? node.content : node, scope, el);
    out.appendChild(el);
  }
  function kids(node, scope, out) {
    for (var c = node.firstChild; c; c = c.nextSibling) build(c, scope, out);
  }

  /* Patch the live page to match the new render without replacing elements,
     so sliders keep dragging and text boxes keep focus. */
  function morph(cur, next) {
    if (cur.nodeType === 3) { if (cur.nodeValue !== next.nodeValue) cur.nodeValue = next.nodeValue; return; }
    var i, a;
    for (i = cur.attributes.length - 1; i >= 0; i--) {
      a = cur.attributes[i].name;
      if (a === 'data-fx' || a === 'data-spot' || (cur === root && a === 'id')) continue; /* kept for scroll effects */
      if (!next.hasAttribute(a)) cur.removeAttribute(a);
    }
    for (i = 0; i < next.attributes.length; i++) {
      a = next.attributes[i];
      if (cur.getAttribute(a.name) !== a.value) cur.setAttribute(a.name, a.value);
    }
    var tag = cur.tagName;
    if (tag === 'INPUT' && cur.type !== 'range' || tag === 'TEXTAREA') {
      var want = tag === 'TEXTAREA' ? next.textContent : (next.getAttribute('value') || '');
      if (cur.value !== want) cur.value = want;
      if (tag === 'TEXTAREA') return;
    } else if (tag === 'INPUT' && cur.type === 'range') {
      var w = next.getAttribute('value');
      if (w != null && cur.value !== w && document.activeElement !== cur) cur.value = w;
    }
    var c = cur.firstChild, n = next.firstChild;
    while (n) {
      var nn = n.nextSibling;
      if (c && c.nodeType === n.nodeType && (c.nodeType !== 1 || c.tagName === n.tagName)) {
        morph(c, n); c = c.nextSibling;
      } else if (c) {
        cur.insertBefore(n, c);
      } else {
        cur.appendChild(n);
      }
      n = nn;
    }
    while (c) { var cn = c.nextSibling; cur.removeChild(c); c = cn; }
  }

  function render() {
    handlers = [];
    var vals = comp.renderVals ? comp.renderVals() : {};
    var frag = document.createElement('div');
    kids(tpl.content, [vals], frag);
    if (!root.firstChild) { while (frag.firstChild) root.appendChild(frag.firstChild); }
    else morph(root, frag);
  }

  function dispatch(type) {
    return function (e) {
      var el = e.target.closest ? e.target.closest('[data-ev-' + type + ']') : null;
      if (!el || !root.contains(el)) return;
      var fn = handlers[+el.getAttribute('data-ev-' + type)];
      if (fn) fn(e);
    };
  }

  window.axtionStart = function (Component) {
    tpl = document.getElementById('page-template');
    root = document.getElementById('page');
    comp = new Component({});
    root.addEventListener('click', dispatch('click'));
    root.addEventListener('input', dispatch('input'));
    render();
  };
})();
