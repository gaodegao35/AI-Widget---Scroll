/* Intelligent Scrolling widget.
 *
 * Features:
 *   1. Labeled outline + rail. A narrow RAIL replaces the native scrollbar: a proportional map of
 *      the page with a draggable thumb, colored by content kind. An arrow at the top of the rail
 *      opens the OUTLINE, which lists the AI labels. Labels are generated when the page loads.
 *   2. Hover preview of a part (generated on hover). The bubble can be hovered and read; it does not
 *      vanish while the cursor travels to it. Picture parts show the picture straight away.
 *   3. Search, in two modes:
 *        Exact — runs in the browser as you type, no AI. Every occurrence is highlighted on the page
 *                and pinned on the rail; ‹ › step through them.
 *        Smart — AI search on Enter. Finds paraphrases and related passages, highlights the matching
 *                sentence (or the title of a matching code block, table or picture), and lists why
 *                each part matched.
 *   4. Back / Forward (no AI): Back returns to where you were before your last jump (outline, rail,
 *      or search result); Forward undoes Back. Plain scrolling never records a spot.
 *
 * Constraints respected here:
 *   - No storage of any kind: no localStorage, sessionStorage, IndexedDB, or cookies.
 *   - No analytics, no logging of what the participant does.
 *   - No global keyboard shortcuts, so the browser's own find (Ctrl/Cmd+F) is never intercepted.
 *     Enter and Esc are handled only inside the focused search box.
 *   - Every AI call goes to /api/claude and carries only study content and the typed search text.
 */
(() => {
  'use strict';

  const CONFIG = {
    // Set to true to reuse a preview within a page; it would not change what is sent to the AI.
    cachePreviews: false,
    hoverDelayMs: 320,     // only a deliberate hover asks for a preview
    hideGraceMs: 300,      // time to move the cursor from a marker onto its preview
    maxResults: 6,
    exactDelayMs: 120,     // Exact search waits this long after the last keystroke
    outlineWidth: 300,     // px; the page narrows by this much while the outline is open
    railWidth: 40,         // keep in step with .scrollwrap .page-scroll { right } in study.css
    defaultMode: 'smart'
  };

  // Content kind is read from the page itself, never from the AI, so its color cannot be wrong.
  const KINDS = {
    text:  { label: 'Text',    color: '#8fa9dc' },
    image: { label: 'Picture', color: '#d1467f' },
    code:  { label: 'Code',    color: '#2e9e5b' },
    table: { label: 'Table',   color: '#d9a406' }
  };
  const typeOf = (part) => {
    const n = part.el;
    if (n.querySelector('svg, img, figure')) return 'image';
    if (n.querySelector('pre')) return 'code';
    if (n.querySelector('table')) return 'table';
    return 'text';
  };

  // Small inline icons (static markup written here, never user input).
  const ICON = {
    chevL: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    chevR: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    search: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m10.4 10.4 3.4 3.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    sparkle: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 1.5c.5 3.3 1.9 4.9 5.2 5.4v.2C9.9 7.6 8.5 9.2 8 12.5h-.2c-.5-3.3-1.9-4.9-5.2-5.4v-.2C5.9 6.4 7.3 4.8 7.8 1.5z" fill="currentColor"/><path d="M13 10.5c.2 1.3.8 2 2 2.2-1.2.2-1.8.9-2 2.2-.2-1.3-.8-2-2-2.2 1.2-.2 1.8-.9 2-2.2z" fill="currentColor"/></svg>',
    close: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
  };

  const el = (tag, attrs = {}, kids = []) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'html') n.innerHTML = v;          // only ever ICON markup
      else if (k === 'style') n.style.cssText = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of [].concat(kids)) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  };
  const icon = (name, cls) => el('span', { class: 'isw-icon' + (cls ? ' ' + cls : ''), html: ICON[name] });
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactRegex = (q) => new RegExp(esc(q.trim()).replace(/\s+/g, '\\s+'), 'gi');

  // A "?" that opens a short explanation on hover or keyboard focus.
  const helpTip = (label, paras) => el('span', { class: 'isw-help' }, [
    el('button', { class: 'isw-help-btn', type: 'button', 'aria-label': label, text: '?' }),
    el('span', { class: 'isw-help-pop', role: 'tooltip' }, paras.map(p => el('span', { class: 'isw-help-p' }, p)))
  ]);

  async function askClaude(task, payload) {
    const r = await fetch('/api/claude', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ task, payload })   // nothing else is ever sent
    });
    const data = await r.json().catch(() => null);
    if (!data || !data.ok) throw new Error((data && data.reason) || 'failed');
    return data.result;
  }

  // Adds a scroll position to a stack unless it is next to the last one; keeps the stack short.
  function addSpot(stack, y) {
    const last = stack[stack.length - 1];
    if (last != null && Math.abs(last - y) < 24) return false;
    stack.push(y);
    if (stack.length > 40) stack.shift();
    return true;
  }

  /* ---------- in-page highlighting ---------- */

  // Text is grouped by the block it sits in, so a phrase split across <strong> or `code` still matches.
  const BLOCK_SEL = 'p, li, td, th, figcaption, h1, h2, .msg-code-lang, pre';
  const SKIP_SEL = 'svg, .who, .avatar, .isw-tools, .isw-rail, .isw-outline';

  function textBlocks(root) {
    const map = new Map();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (!n.nodeValue || n.parentElement.closest(SKIP_SEL)) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const b = n.parentElement.closest(BLOCK_SEL);
      if (!b || !root.contains(b)) continue;
      let g = map.get(b);
      if (!g) { g = { el: b, nodes: [], starts: [], text: '' }; map.set(b, g); }
      g.starts.push(g.text.length);
      g.nodes.push(n);
      g.text += n.nodeValue;
    }
    return [...map.values()];
  }

  // Wraps the given [start, end) ranges of one block in <mark>. Ranges must be sorted and must not
  // overlap; they are wrapped last-first so earlier offsets stay valid. Returns marks per range.
  function wrapRanges(block, ranges, cls) {
    const out = [];
    for (let r = ranges.length - 1; r >= 0; r--) {
      const [start, end] = ranges[r];
      const marks = [];
      for (let i = block.nodes.length - 1; i >= 0; i--) {
        const node = block.nodes[i], s = block.starts[i];
        const a = Math.max(start, s) - s, b = Math.min(end, s + node.nodeValue.length) - s;
        if (b <= a) continue;
        let target = node;
        if (a > 0) target = node.splitText(a);
        if (b - a < target.nodeValue.length) target.splitText(b - a);
        const mark = el('mark', { class: cls });
        target.parentNode.insertBefore(mark, target);
        mark.append(target);
        marks.unshift(mark);
      }
      out.unshift(marks);
    }
    return out;
  }

  class ScrollWidget {
    /** @param {HTMLElement} scroller scrolling content element (absolutely positioned in its parent)
     *  @param {Array} parts [{id, el, heading, text}] in document order
     *  @param {'conversation'|'document'} kind
     *  @param {HTMLElement} headerHost the right side of the page's title bar: Back and search go here */
    constructor(scroller, parts, kind, headerHost) {
      this.scroller = scroller;
      this.wrap = scroller.parentElement;
      this.parts = parts;
      this.kind = kind;
      this.history = [];          // saved scroll positions, in memory only
      this.forward = [];          // spots left by pressing Back, for Forward
      this.previews = new Map();
      this.inflight = new Set();
      this.hits = new Set();      // ids of parts that hold a search match
      this.matches = [];          // [{part, marks, blockEl, why, quote, tag}] for the active search
      this.cur = -1;              // index of the current match
      this.query = '';            // the search the results belong to
      this.mode = CONFIG.defaultMode;
      this.searchSeq = 0;
      this.expanded = false;
      this.parts.forEach(p => { p.type = typeOf(p); });
      this.scroller.classList.add('isw-native-off');

      this.buildHeader(headerHost);
      this.buildRail();
      this.buildOutline();
      this.preview = el('div', { class: 'isw-preview', hidden: true, role: 'tooltip' });
      // The preview can be hovered and read; leaving it closes it.
      this.preview.addEventListener('mouseenter', () => { clearTimeout(this.hideTimer); this.overPreview = true; });
      this.preview.addEventListener('mouseleave', () => { this.overPreview = false; this.unhover(); });
      document.body.append(this.preview);
      this.bindPage();
      this.setMode(this.mode, { quiet: true });
      this.render();
      this.loadLabels();
    }

    /* ---------- title bar: back/forward + search ---------- */
    buildHeader(host) {
      this.headerHost = host;
      this.tools = el('div', { class: 'isw-tools' }, [
        this.status = el('span', { class: 'isw-status', role: 'status', 'aria-live': 'polite' }),

        el('div', { class: 'isw-navgroup' }, [
          el('div', { class: 'isw-nav', role: 'group', 'aria-label': 'Back and forward on this page' }, [
            this.backBtn = el('button', {
              class: 'isw-navbtn', type: 'button', disabled: true,
              title: 'Back to where you were before your last jump',
              onclick: () => this.goBack()
            }, [icon('chevL'), 'Back']),
            this.nextBtn = el('button', {
              class: 'isw-navbtn', type: 'button', disabled: true,
              title: 'Forward: undo Back',
              onclick: () => this.goNext()
            }, ['Forward', icon('chevR')])
          ]),
          helpTip('What do Back and Forward do?', [
            [el('b', { text: 'Back' }), ' returns you to where you were before your last jump — a click in the outline, on the scrollbar, or on a search result.'],
            [el('b', { text: 'Forward' }), ' undoes Back.'],
            ['Scrolling by itself never saves a spot.']
          ])
        ]),

        el('div', { class: 'isw-search' }, [
          this.form = el('form', { class: 'isw-searchform', onsubmit: (e) => { e.preventDefault(); this.onEnter(false); } }, [
            el('div', { class: 'isw-mode', role: 'group', 'aria-label': 'Search mode' }, [
              this.exactBtn = el('button', { class: 'isw-modebtn', type: 'button', onclick: () => this.setMode('exact') }, 'Exact'),
              this.smartBtn = el('button', { class: 'isw-modebtn isw-modebtn-smart', type: 'button', onclick: () => this.setMode('smart') }, [icon('sparkle'), 'Smart'])
            ]),
            this.field = el('div', { class: 'isw-field' }, [
              this.fieldIcon = el('span', { class: 'isw-field-icon' }),
              this.input = el('input', {
                class: 'isw-input', type: 'text', autocomplete: 'off', spellcheck: 'false',
                onkeydown: (e) => this.onKey(e),
                oninput: () => this.onInput(),
                onfocus: () => { if (this.matches.length || this.resultsPanel.childNodes.length) this.showPanel(true); }
              }),
              this.counter = el('button', { class: 'isw-count', type: 'button', hidden: true, onclick: () => this.showPanel(this.resultsPanel.hidden) }),
              this.prevBtn = el('button', { class: 'isw-step', type: 'button', hidden: true, title: 'Previous result', 'aria-label': 'Previous result', html: ICON.chevL, onclick: () => this.step(-1) }),
              this.nextResBtn = el('button', { class: 'isw-step', type: 'button', hidden: true, title: 'Next result', 'aria-label': 'Next result', html: ICON.chevR, onclick: () => this.step(1) }),
              this.clearBtn = el('button', { class: 'isw-clearx', type: 'button', hidden: true, title: 'Clear search', 'aria-label': 'Clear search', html: ICON.close, onclick: () => { this.clearSearch(); this.input.focus(); } })
            ]),
            this.searchBtn = el('button', { class: 'isw-go', type: 'submit' }, 'Search'),
            helpTip('How does search work?', [
              [el('b', { text: 'Exact' }), ' finds the exact word or short phrase you type, as you type. Every match is highlighted on the page and on the scrollbar.'],
              [el('b', { text: '✦ Smart' }), ' is AI search. Describe what you remember in your own words — a paraphrase, a related idea, or a whole question — and press Enter. It finds passages that mean the same thing, even with different words, and tells you why each one matched.'],
              ['Use ‹ › to hop between results. Esc or ✕ clears the search.']
            ])
          ]),
          this.resultsPanel = el('div', { class: 'isw-results-panel', hidden: true })
        ])
      ]);
      host.append(this.tools);
    }

    setMode(mode, opts = {}) {
      this.mode = mode;
      const smart = mode === 'smart';
      this.exactBtn.setAttribute('aria-pressed', String(!smart));
      this.smartBtn.setAttribute('aria-pressed', String(smart));
      this.field.classList.toggle('isw-field-smart', smart);
      this.fieldIcon.innerHTML = smart ? ICON.sparkle : ICON.search;
      this.searchBtn.hidden = !smart;
      this.input.placeholder = smart ? 'Describe it in your own words…' : 'Type a word or short phrase…';
      this.input.setAttribute('aria-label', smart
        ? 'Smart search: describe what you are looking for in your own words, then press Enter'
        : 'Exact search: type a word or short phrase');
      if (opts.quiet) return;
      const q = this.input.value.trim();
      this.resetResults();
      if (!q) return;
      if (smart) { if (opts.run) this.runSmart(); else this.showPending(); }
      else this.runExact();
      this.input.focus();
    }

    onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); this.clearSearch(); }
      else if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); this.onEnter(true); }
    }

    onEnter(back) {
      const q = this.input.value.trim();
      if (!q) { this.clearSearch(); return; }
      if (this.mode === 'smart' && q !== this.query) { this.runSmart(); return; }
      if (this.mode === 'exact' && q !== this.query) { clearTimeout(this.exactTimer); this.runExact(); }
      this.step(back ? -1 : 1);
    }

    onInput() {
      const q = this.input.value.trim();
      this.clearBtn.hidden = !this.input.value;
      if (!q) { this.resetResults(); return; }        // an empty box means no search
      if (this.mode === 'exact') {
        clearTimeout(this.exactTimer);
        this.exactTimer = setTimeout(() => this.runExact(), CONFIG.exactDelayMs);
      } else if (q !== this.query) {
        this.showPending();
      } else {
        this.updateCounter();
      }
    }

    /* ---------- the rail: a proportional scrollbar ---------- */
    buildRail() {
      this.rail = el('div', { class: 'isw-rail' }, [
        this.toggleBtn = el('button', {
          class: 'isw-toggle', type: 'button', 'aria-expanded': 'false',
          title: 'Open the outline: an AI label for every part of this page',
          'aria-label': 'Open the outline',
          html: ICON.chevL,
          onclick: () => this.setExpanded(true)
        }),
        this.track = el('div', { class: 'isw-track' }, [
          this.segs = el('div', { class: 'isw-segs', role: 'navigation', 'aria-label': 'Page map' }),
          this.pins = el('div', { class: 'isw-pins', 'aria-hidden': 'true' }),
          this.thumb = el('div', { class: 'isw-thumb', 'aria-hidden': 'true' })
        ])
      ]);
      this.wrap.append(this.rail);

      this.thumb.addEventListener('mousedown', (e) => this.startDrag(e));
      this.track.addEventListener('mousedown', (e) => {
        if (e.target.closest('.isw-seg') || e.target === this.thumb) return;
        this.pushHistory(this.scroller.scrollTop);     // clicking the bar is a jump
        this.scrubTo(e.clientY);
        this.startDrag(e);
      });
    }

    // A one-time pointer to the arrow, shown when the labels are ready.
    showHint() {
      if (this.hinted || this.expanded) return;
      this.hinted = true;
      this.hint = el('div', { class: 'isw-hint', role: 'status' }, [
        el('span', { text: 'Labels are ready — open the outline to see every part' }),
        el('span', { class: 'isw-hint-arrow', 'aria-hidden': 'true' })
      ]);
      this.wrap.append(this.hint);
      this.hintTimer = setTimeout(() => this.hideHint(), 7000);
    }
    hideHint() {
      clearTimeout(this.hintTimer);
      if (this.hint) { this.hint.remove(); this.hint = null; }
    }

    /* ---------- the outline: the AI labels as a list, opened by the arrow ---------- */
    buildOutline() {
      this.outline = el('div', { class: 'isw-outline', hidden: true, role: 'navigation', 'aria-label': 'Page outline' }, [
        el('div', { class: 'isw-outline-head' }, [
          this.closeBtn = el('button', {
            class: 'isw-close', type: 'button', title: 'Hide the outline', 'aria-label': 'Hide the outline',
            html: ICON.chevR,
            onclick: () => this.setExpanded(false)
          }),
          el('div', { class: 'isw-outline-titles' }, [
            el('div', { class: 'isw-outline-title', text: this.kind === 'conversation' ? 'Outline of this chat' : 'Outline of this article' }),
            this.outlineSub = el('div', { class: 'isw-outline-sub', text: 'Labels written by AI' })
          ])
        ]),
        this.list = el('ol', { class: 'isw-list' }),
        el('div', { class: 'isw-legend', 'aria-hidden': 'true' }, Object.values(KINDS).map(k =>
          el('span', { class: 'isw-legend-item' }, [el('span', { class: 'isw-dot', style: `background:${k.color}` }), k.label])))
      ]);
      this.outline.style.width = CONFIG.outlineWidth + 'px';
      this.outline.style.right = '0px';
      this.outline.addEventListener('mouseenter', () => { this.overOutline = true; });
      this.outline.addEventListener('mouseleave', () => { this.overOutline = false; });
      this.wrap.append(this.outline);
    }

    setExpanded(open) {
      this.hideHint();
      this.expanded = open;
      this.outline.hidden = !open;
      this.rail.hidden = open;
      this.toggleBtn.setAttribute('aria-expanded', String(open));
      const anchor = this.scroller.scrollTop / Math.max(1, this.scroller.scrollHeight);
      this.scroller.style.right = open ? CONFIG.outlineWidth + 'px' : '';
      this.suppress = true;
      this.scroller.scrollTop = anchor * this.scroller.scrollHeight;
      requestAnimationFrame(() => { this.suppress = false; this.layout(); this.revealCurrent(true); });
      this.hidePreview();
      (open ? this.closeBtn : this.toggleBtn).focus({ preventScroll: true });
    }

    /* ---------- page listeners ---------- */
    bindPage() {
      this.selPop = el('div', { class: 'isw-selpop', hidden: true });
      document.body.append(this.selPop);
      this.onSelect = () => this.onSelection();
      this.scroller.addEventListener('mouseup', this.onSelect);
      this.onDocDown = (e) => {
        if (!e.target.closest('.isw-selpop')) this.selPop.hidden = true;
        if (!e.target.closest('.isw-search')) this.resultsPanel.hidden = true;
        if (this.hint && !e.target.closest('.isw-hint')) this.hideHint();
      };
      document.addEventListener('mousedown', this.onDocDown);

      this.onScroll = () => this.updateThumb();
      this.scroller.addEventListener('scroll', this.onScroll, { passive: true });
      this.resizeObs = new ResizeObserver(() => this.layout());
      this.resizeObs.observe(this.scroller);
    }

    // Selecting a phrase offers it to the search box — the same feature, reached by pointing.
    onSelection() {
      setTimeout(() => {
        const sel = window.getSelection();
        const text = sel && sel.toString().trim();
        if (!text || text.length < 3 || text.length > 160 || !sel.rangeCount) { this.selPop.hidden = true; return; }
        const r = sel.getRangeAt(0).getBoundingClientRect();
        this.selPop.textContent = '';
        this.selPop.append(el('button', {
          class: 'isw-selbtn', type: 'button',
          onclick: () => { this.selPop.hidden = true; sel.removeAllRanges(); this.searchFor(text); }
        }, [icon('search'), ' Search for this']));
        this.selPop.hidden = false;
        this.selPop.style.left = clamp(r.left + r.width / 2 - this.selPop.offsetWidth / 2, 8, window.innerWidth - this.selPop.offsetWidth - 8) + 'px';
        this.selPop.style.top = Math.max(8, r.top - this.selPop.offsetHeight - 8) + 'px';
      }, 10);
    }

    searchFor(text) {
      this.input.value = text;
      this.clearBtn.hidden = false;
      if (this.mode === 'smart') this.runSmart(); else this.runExact();
    }

    destroy() {
      clearTimeout(this.hoverTimer); clearTimeout(this.hideTimer); clearTimeout(this.exactTimer);
      clearInterval(this.anim);
      this.hideHint();
      this.clearMarks();
      this.scroller.removeEventListener('mouseup', this.onSelect);
      this.scroller.removeEventListener('scroll', this.onScroll);
      document.removeEventListener('mousedown', this.onDocDown);
      window.removeEventListener('mousemove', this.dragMove);
      window.removeEventListener('mouseup', this.dragEnd);
      this.resizeObs.disconnect();
      this.scroller.style.right = '';
      this.scroller.classList.remove('isw-native-off');
      [this.selPop, this.rail, this.outline, this.tools, this.preview].forEach(n => n.remove());
    }

    /* ---------- rendering ---------- */
    render() {
      this.segs.textContent = '';
      this.list.textContent = '';
      const handlers = (p, node) => ({
        onclick: () => this.jumpTo(p),
        onmouseenter: () => this.hover(p, node()),
        onmouseleave: () => this.unhover(),
        onfocus: () => this.hover(p, node()),
        onblur: () => this.unhover()
      });

      this.segEls = this.parts.map((p, i) => {
        let seg;
        seg = el('button', Object.assign({
          class: 'isw-seg', type: 'button',
          'aria-label': p.label ? `Go to: ${p.label}` : `Go to part ${i + 1}`
        }, handlers(p, () => seg)), [el('span', { class: 'isw-tick', style: `background:${KINDS[p.type].color}`, 'aria-hidden': 'true' })]);
        seg._part = p;
        this.segs.append(seg);
        return seg;
      });

      this.itemEls = this.parts.map((p, i) => {
        let item;
        item = el('button', Object.assign({ class: 'isw-item' + (p.label ? '' : ' isw-item-wait'), type: 'button' }, handlers(p, () => item)), [
          el('span', { class: 'isw-item-num', text: String(i + 1) }),
          el('span', { class: 'isw-dot', style: `background:${KINDS[p.type].color}`, title: KINDS[p.type].label }),
          el('span', { class: 'isw-item-label', text: p.label || 'Loading label…' })
        ]);
        item._part = p;
        this.list.append(el('li', {}, [item]));
        return item;
      });

      this.markHits();
      this.layout();
    }

    offsetOf(node) {
      return node.getBoundingClientRect().top - this.scroller.getBoundingClientRect().top + this.scroller.scrollTop;
    }

    // Each tick covers the same share of the rail as its part covers of the page.
    layout() {
      if (!this.segEls || !this.segEls.length) return;
      const total = Math.max(1, this.scroller.scrollHeight);
      const h = this.segs.clientHeight;
      const MIN = 6;
      const tops = this.parts.map(p => this.offsetOf(p.el));
      this.segEls.forEach((seg, i) => {
        const start = tops[i];
        const end = i + 1 < tops.length ? tops[i + 1] : total;
        const top = (start / total) * h;
        const height = Math.max(MIN, ((end - start) / total) * h);
        seg.style.top = clamp(top, 0, Math.max(0, h - MIN)) + 'px';
        seg.style.height = Math.min(height, Math.max(MIN, h - top)) + 'px';
      });
      this.placePins();
      this.updateThumb();
    }

    // A thin pin on the rail for every search match, at the match's own height on the page.
    placePins() {
      this.pins.textContent = '';
      if (!this.matches.length) return;
      const total = Math.max(1, this.scroller.scrollHeight);
      const h = this.segs.clientHeight;
      this.matches.forEach((m, i) => {
        const target = m.marks[0] || m.blockEl || m.part.el;
        const y = clamp((this.offsetOf(target) / total) * h, 0, h - 3);
        const pin = el('span', { class: 'isw-pin' + (m.smart ? ' isw-pin-smart' : '') + (i === this.cur ? ' isw-pin-cur' : ''), style: `top:${y}px` });
        this.pins.append(pin);
      });
    }

    updateThumb() {
      const total = Math.max(1, this.scroller.scrollHeight);
      const h = this.segs.clientHeight;
      const view = this.scroller.clientHeight;
      this.thumb.style.top = (this.scroller.scrollTop / total) * h + 'px';
      this.thumb.style.height = Math.max(22, (view / total) * h) + 'px';
      if (!this.segEls) return;
      const top = this.scroller.scrollTop, bottom = top + view;
      this.parts.forEach((p, i) => {
        const y = this.offsetOf(p.el);
        const next = i + 1 < this.parts.length ? this.offsetOf(this.parts[i + 1].el) : this.scroller.scrollHeight;
        const here = next > top + 40 && y < bottom - 40;
        this.segEls[i].classList.toggle('isw-here', here);
        this.itemEls[i].classList.toggle('isw-here', here);
      });
      this.revealCurrent(false);
    }

    revealCurrent(force) {
      if (!this.expanded || (this.overOutline && !force)) return;
      const cur = this.itemEls.find(n => n.classList.contains('isw-here'));
      if (!cur) return;
      const box = this.list, r = cur.offsetTop, hgt = cur.offsetHeight;
      if (r < box.scrollTop + 8 || r + hgt > box.scrollTop + box.clientHeight - 8) {
        box.scrollTop = r - box.clientHeight / 3;
      }
    }

    markHits() {
      const all = (this.segEls || []).concat(this.itemEls || []);
      all.forEach(n => n.classList.toggle('isw-hit', this.hits.has(n._part.id)));
    }

    startDrag(e) {
      e.preventDefault();
      this.rail.classList.add('isw-dragging');
      this.dragMove = (ev) => this.scrubTo(ev.clientY);
      this.dragEnd = () => {
        this.rail.classList.remove('isw-dragging');
        window.removeEventListener('mousemove', this.dragMove);
        window.removeEventListener('mouseup', this.dragEnd);
      };
      window.addEventListener('mousemove', this.dragMove);
      window.addEventListener('mouseup', this.dragEnd);
    }

    scrubTo(clientY) {
      const r = this.segs.getBoundingClientRect();
      const frac = clamp((clientY - r.top) / Math.max(1, r.height), 0, 1);
      this.scroller.scrollTop = frac * this.scroller.scrollHeight - this.scroller.clientHeight / 2;
    }

    /* ---------- feature 1: labels ---------- */
    async loadLabels() {
      this.setStatus('Loading labels… about 10 seconds', 'busy');
      this.outlineSub.textContent = 'Loading labels… about 10 seconds';
      let ok = false;
      try {
        const sections = this.parts.map(p => ({ id: p.id, text: (p.heading ? p.heading + '. ' : '') + p.text.slice(0, 1150) }));
        const out = await askClaude('labels', { kind: this.kind, sections });
        const byId = new Map((Array.isArray(out) ? out : []).map(r => [String(r.id), r]));
        this.parts.forEach(p => {
          const r = byId.get(p.id);
          if (r && r.label) { p.label = String(r.label).slice(0, 60); p.fallback = false; }
        });
        this.setStatus('');
        this.outlineSub.textContent = 'Labels written by AI';
        ok = true;
      } catch {
        this.parts.forEach((p, i) => { if (!p.label) { p.label = p.heading || `Part ${i + 1}`; p.fallback = true; } });
        this.setStatus("The AI didn't respond.", 'error', () => this.loadLabels());
        this.outlineSub.textContent = "AI labels didn't load";
      }
      this.render();
      if (ok) this.showHint();
    }

    /* ---------- feature 2: hover preview ---------- */
    hover(part, anchor) {
      clearTimeout(this.hoverTimer);
      clearTimeout(this.hideTimer);
      this.hoverPart = part;
      this.hoverAnchor = anchor;
      const cached = CONFIG.cachePreviews ? this.previews.get(part.id) : null;
      if (cached) return this.showPreview(part, anchor, cached);
      this.hoverTimer = setTimeout(() => this.fetchPreview(part, anchor), CONFIG.hoverDelayMs);
    }

    unhover() {
      clearTimeout(this.hoverTimer);
      clearTimeout(this.hideTimer);
      this.hideTimer = setTimeout(() => { if (!this.overPreview) this.hidePreview(); }, CONFIG.hideGraceMs);
    }

    hidePreview() { this.preview.hidden = true; this.hoverPart = null; this.overPreview = false; }

    async fetchPreview(part, anchor) {
      const key = part.id;
      if (this.inflight.has(key)) return;
      this.inflight.add(key);
      this.showPreview(part, anchor, { loading: true });
      try {
        // The search is not sent: whether a part matches comes from the search results themselves.
        const out = await askClaude('preview', { kind: this.kind, heading: part.heading || '', text: part.text.slice(0, 6000), query: '' });
        const data = { here: String(out && (out.here || out.summary) || '') };
        if (CONFIG.cachePreviews) this.previews.set(key, data);
        if (this.hoverPart === part) this.showPreview(part, anchor, data);
      } catch {
        if (this.hoverPart === part) this.showPreview(part, anchor, { error: true });
      } finally {
        this.inflight.delete(key);
      }
    }

    showPreview(part, anchor, data) {
      clearTimeout(this.hideTimer);
      const i = this.parts.indexOf(part);
      const kind = KINDS[part.type];

      const body = [
        el('div', { class: 'isw-pv-head' }, [
          el('span', { class: 'isw-pv-title', text: part.label || part.heading || `Part ${i + 1}` }),
          el('span', { class: 'isw-pv-kind' }, [el('span', { class: 'isw-dot', style: `background:${kind.color}` }), kind.label])
        ])
      ];
      // A picture part shows the picture itself, straight away, while the summary loads.
      const art = part.type === 'image' && part.el.querySelector('.msg-figure-art svg');
      if (art) body.push(el('div', { class: 'isw-pv-thumb' }, [art.cloneNode(true)]));

      if (data.loading) {
        body.push(el('div', { class: 'isw-pv-loading' }, [el('span', { class: 'isw-spin', 'aria-hidden': 'true' }), 'AI is summarizing this part… about 3–5 seconds']));
      } else if (data.error) {
        body.push(el('div', { class: 'isw-pv-error', text: "The AI didn't respond. Move away and hover again to retry." }));
      } else if (data.here) {
        body.push(el('p', { class: 'isw-pv-text', text: data.here }));
      }
      // Only a part that is in the search results says it matches, with the reason from the search.
      const m = this.matches.find(x => x.part === part);
      if (m && this.query) {
        body.push(el('p', { class: 'isw-pv-match' }, [
          el('span', { class: 'isw-pv-match-q', text: `Matches “${this.query}”` }),
          m.why ? ' — ' + m.why : ''
        ]));
      }

      this.preview.textContent = '';
      body.forEach(n => this.preview.append(n));
      this.preview.hidden = false;
      const r = anchor.getBoundingClientRect();
      this.preview.style.right = (window.innerWidth - r.left + 8) + 'px';
      this.preview.style.top = clamp(r.top + r.height / 2 - this.preview.offsetHeight / 2, 8, Math.max(8, window.innerHeight - this.preview.offsetHeight - 8)) + 'px';
    }

    /* ---------- feature 3: search ---------- */

    clearMarks() {
      const parents = new Set();
      this.scroller.querySelectorAll('mark.isw-mark').forEach(m => {
        parents.add(m.parentNode);
        m.replaceWith(...m.childNodes);
      });
      parents.forEach(p => p.normalize());
      this.scroller.querySelectorAll('.isw-block-hit, .isw-block-cur').forEach(n => n.classList.remove('isw-block-hit', 'isw-block-cur'));
    }

    // Drops the results and highlights but leaves the typed text alone.
    resetResults() {
      this.searchSeq++;
      clearTimeout(this.exactTimer);
      this.clearMarks();
      this.matches = [];
      this.cur = -1;
      this.query = '';
      this.searchJumped = false;
      this.hits = new Set();
      this.markHits();
      this.placePins();
      this.resultsPanel.textContent = '';
      this.resultsPanel.hidden = true;
      this.searchBtn.disabled = false;
      this.setStatus('');
      this.updateCounter();
    }

    clearSearch() {
      this.input.value = '';
      this.clearBtn.hidden = true;
      this.resetResults();
    }

    // Exact: every occurrence of the typed word or phrase, found in the browser. No AI.
    runExact() {
      const q = this.input.value.trim();
      this.resetResults();
      if (q.length < 2) return;
      this.query = q;
      const re = exactRegex(q);
      const blocks = textBlocks(this.scroller);
      const found = [];
      blocks.forEach(b => {
        const part = this.parts.find(p => p.el.contains(b.el));
        if (!part) return;
        const ranges = [];
        re.lastIndex = 0;
        for (let m = re.exec(b.text); m; m = re.exec(b.text)) {
          if (!m[0].length) { re.lastIndex++; continue; }
          ranges.push([m.index, m.index + m[0].length]);
        }
        if (ranges.length) wrapRanges(b, ranges, 'isw-mark isw-mark-exact').forEach(marks => found.push({ part, marks }));
      });
      // order by position on the page
      found.sort((a, b) => this.offsetOf(a.marks[0]) - this.offsetOf(b.marks[0]));
      this.matches = found;
      this.hits = new Set(found.map(f => f.part.id));
      this.markHits();
      this.placePins();
      this.updateCounter();
      if (!found.length) this.showNoExact(q);
    }

    showNoExact(q) {
      this.resultsPanel.textContent = '';
      const long = q.split(/\s+/).length > 4;
      this.resultsPanel.append(
        el('div', { class: 'isw-noresult' }, [
          el('div', { text: `No exact match for “${q}”.` }),
          el('div', { class: 'isw-noresult-sub', text: long
            ? 'Exact search works best for a word or a short phrase. Smart search can find a whole sentence, or the same idea in other words.'
            : 'Smart search can find the same idea in other words.' })
        ]),
        el('button', { class: 'isw-try-smart', type: 'button', onclick: () => this.setMode('smart', { run: true }) }, [icon('sparkle'), ` Try Smart search for “${q.length > 40 ? q.slice(0, 40) + '…' : q}”`])
      );
      this.showPanel(true);
    }

    showPending() {
      this.counter.hidden = false;
      this.counter.textContent = 'Press Enter to search';
      this.counter.classList.add('isw-count-hint');
      this.prevBtn.hidden = this.nextResBtn.hidden = true;
    }

    // Smart: AI search. The AI returns the matching parts, a verbatim quote, and why each matched.
    async runSmart() {
      const q = this.input.value.trim();
      this.resetResults();
      if (!q) return;
      const seq = this.searchSeq;
      this.searchBtn.disabled = true;
      this.setStatus('');
      this.resultsPanel.textContent = '';
      this.resultsPanel.append(el('div', { class: 'isw-searching' }, [el('span', { class: 'isw-spin', 'aria-hidden': 'true' }), `Smart search is reading the page for “${q}”… about 4 seconds`]));
      this.showPanel(true);
      this.counter.hidden = false;
      this.counter.classList.add('isw-count-hint');
      this.counter.textContent = 'Searching…';
      try {
        const sections = this.parts.map(p => ({ id: p.id, text: (p.heading ? p.heading + '. ' : '') + p.text.slice(0, 1150) }));
        const out = await askClaude('search', { kind: this.kind, query: q, sections });
        if (seq !== this.searchSeq) return;                // a newer search or a clear replaced this one
        const list = (Array.isArray(out) ? out : []).slice(0, CONFIG.maxResults);
        const seen = new Set();
        const results = [];
        list.forEach(r => {
          const part = this.parts.find(p => p.id === String(r.id));
          if (!part || seen.has(part.id)) return;
          seen.add(part.id);
          results.push(this.placeSmart(part, r, q));
        });
        this.query = q;
        this.matches = results.sort((a, b) => this.parts.indexOf(a.part) - this.parts.indexOf(b.part));
        this.hits = new Set(results.map(r => r.part.id));
        this.markHits();
        this.placePins();
        this.updateCounter();
        this.renderSmartResults();
      } catch {
        if (seq !== this.searchSeq) return;
        this.resultsPanel.textContent = '';
        this.resultsPanel.append(el('div', { class: 'isw-noresult' }, [
          el('div', { text: "Smart search didn't get an answer from the AI." }),
          el('button', { class: 'isw-retry', type: 'button', onclick: () => this.runSmart() }, 'Try again')
        ]));
        this.updateCounter();
      } finally {
        if (seq === this.searchSeq) this.searchBtn.disabled = false;
      }
    }

    // Highlights where a Smart result sits: the quoted sentence, and for a picture, code block or
    // table, that block's title. Falls back to the part's heading, then to the whole part.
    placeSmart(part, r, q) {
      const blocks = textBlocks(part.el);
      const quote = String(r.quote || '').trim();
      const why = String(r.why || '').trim();
      const kind = ['picture', 'code', 'table'].includes(r.block) ? r.block : null;
      let marks = [], blockEl = null;

      if (quote) {
        const words = quote.match(/[\p{L}\p{N}]+/gu) || [];
        const tries = [words];
        if (words.length > 8) tries.push(words.slice(0, 8), words.slice(-8));
        outer: for (const w of tries) {
          if (w.length < 2) continue;
          const re = new RegExp(w.map(esc).join('[^\\p{L}\\p{N}]+'), 'iu');
          for (const b of blocks) {
            const m = re.exec(b.text);
            if (m) { marks = wrapRanges(b, [[m.index, m.index + m[0].length]], 'isw-mark isw-mark-smart')[0]; break outer; }
          }
        }
      }

      if (kind) {
        const sel = { picture: 'figure', code: 'pre', table: '.table-wrap' }[kind];
        blockEl = part.el.querySelector(sel);
        if (blockEl) {
          blockEl.classList.add('isw-block-hit');
          const titleSel = { picture: 'figcaption', code: '.msg-code-lang', table: 'thead tr' }[kind];
          const title = blockEl.querySelector(titleSel);
          if (title && kind !== 'table' && !title.querySelector('mark')) {
            const tb = textBlocks(title)[0];
            if (tb) marks = marks.concat(wrapRanges(tb, [[0, tb.text.length]], 'isw-mark isw-mark-smart')[0]);
          }
        }
      }

      if (!marks.length && !blockEl) {
        const h = part.el.querySelector('h2');
        const hb = h && textBlocks(part.el).find(b => b.el === h);
        if (hb) marks = wrapRanges(hb, [[0, hb.text.length]], 'isw-mark isw-mark-smart')[0];
        else { blockEl = part.el; part.el.classList.add('isw-block-hit'); }
      }

      // Say plainly whether the typed words themselves are in this part, or only the idea.
      const exact = exactRegex(q).test(textBlocks(part.el).map(b => b.text).join(' '));
      let shown = quote;
      if (!marks.some(m => m.classList.contains('isw-mark-smart')) || !quote) {
        shown = kind === 'code' ? 'Code: ' + ((part.el.querySelector('.msg-code-lang') || {}).textContent || 'code block')
          : kind === 'picture' ? 'Picture: ' + ((part.el.querySelector('figcaption') || {}).textContent || '')
          : kind === 'table' ? 'Table: ' + [...part.el.querySelectorAll('thead th')].map(t => t.textContent).filter(Boolean).join(' · ')
          : quote;
      }
      return { part, marks, blockEl, why, quote: shown, tag: exact ? 'exact' : 'related', block: kind, smart: true };
    }

    renderSmartResults() {
      this.resultsPanel.textContent = '';
      if (!this.matches.length) {
        this.resultsPanel.append(el('div', { class: 'isw-noresult' }, [
          el('div', { text: `Nothing on this page seems to match “${this.query}”.` }),
          el('div', { class: 'isw-noresult-sub', text: 'Try describing it another way.' })
        ]));
        this.showPanel(true);
        return;
      }
      const nExact = this.matches.filter(m => m.tag === 'exact').length;
      this.resultsPanel.append(el('div', { class: 'isw-results-head' }, [
        icon('sparkle'),
        el('span', { class: 'isw-results-titles' }, [
          el('span', { class: 'isw-results-title', text: `${this.matches.length} part${this.matches.length === 1 ? '' : 's'} match “${this.query}”` }),
          el('span', { class: 'isw-results-sub', text: (nExact ? `${nExact} use your exact words` : 'None use your exact words — all are related meaning') + ' · in page order' })
        ])
      ]));
      this.resultEls = this.matches.map((m, i) => {
        const btn = el('button', { class: 'isw-result', type: 'button', onclick: () => { this.goTo(i); this.showPanel(false); } }, [
          el('span', { class: 'isw-result-top' }, [
            el('span', { class: 'isw-dot', style: `background:${KINDS[m.part.type].color}`, title: KINDS[m.part.type].label }),
            el('span', { class: 'isw-result-label', text: m.part.label || m.part.heading || `Part ${this.parts.indexOf(m.part) + 1}` }),
            el('span', { class: 'isw-tag isw-tag-' + m.tag, text: m.tag === 'exact' ? 'Exact words' : 'Related' })
          ]),
          m.quote ? el('span', { class: 'isw-result-quote' }, this.boldTerms(m.quote)) : null,
          m.why ? el('span', { class: 'isw-result-why' }, [el('span', { class: 'isw-result-why-k', text: 'Why it matched: ' }), m.why]) : null
        ]);
        this.resultsPanel.append(btn);
        return btn;
      });
      this.showPanel(true);
    }

    // The searched words, in bold, inside a quote shown in the results.
    boldTerms(text) {
      const terms = this.query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [];
      const STOP = new Set(['the', 'and', 'for', 'that', 'this', 'with', 'what', 'how', 'was', 'were', 'are', 'from', 'about', 'did', 'does', 'you', 'they']);
      const keep = terms.filter(t => !STOP.has(t));
      if (/^(Code|Picture|Table): /.test(text)) return [text];
      if (!keep.length) return ['“' + text + '”'];
      const re = new RegExp('(' + keep.map(esc).join('|') + ')', 'giu');
      const out = ['“'];
      text.split(re).forEach((s, i) => { if (s) out.push(i % 2 ? el('b', { text: s }) : s); });
      out.push('”');
      return out;
    }

    showPanel(open) {
      if (open && !this.resultsPanel.childNodes.length) return;
      this.resultsPanel.hidden = !open;
    }

    updateCounter() {
      const n = this.matches.length;
      this.counter.classList.remove('isw-count-hint');
      const active = !!this.query;
      this.counter.hidden = !active;
      this.prevBtn.hidden = this.nextResBtn.hidden = !active || !n;
      this.clearBtn.hidden = !this.input.value;
      if (!active) return;
      const [one, many] = this.mode === 'smart' ? ['result', 'results'] : ['match', 'matches'];
      this.counter.textContent = !n ? `No ${many}`
        : this.cur < 0 ? `${n} ${n === 1 ? one : many}`
        : `${this.cur + 1} of ${n}`;
      this.counter.title = this.mode === 'smart' ? 'Show the list of results' : '';
    }

    // ‹ › and Enter: step to the previous or next result. From no current result, start from
    // wherever the reader is on the page, as a browser's find does.
    step(dir) {
      const n = this.matches.length;
      if (!n) return;
      let i;
      if (this.cur < 0) {
        const top = this.scroller.scrollTop + 8;
        const ys = this.matches.map(m => this.offsetOf(this.targetOf(m)));
        if (dir > 0) { i = ys.findIndex(y => y >= top); if (i < 0) i = 0; }
        else { i = -1; ys.forEach((y, k) => { if (y < top) i = k; }); if (i < 0) i = n - 1; }
      } else {
        i = (this.cur + dir + n) % n;
      }
      this.goTo(i);
    }

    targetOf(m) { return m.marks[0] || m.blockEl || m.part.el; }

    // Go to one result and highlight where you land.
    goTo(i) {
      const m = this.matches[i];
      if (!m) return;
      if (!this.searchJumped) { this.pushHistory(this.scroller.scrollTop); this.searchJumped = true; }
      this.scroller.querySelectorAll('.isw-mark-cur').forEach(n => n.classList.remove('isw-mark-cur'));
      this.scroller.querySelectorAll('.isw-block-cur').forEach(n => n.classList.remove('isw-block-cur'));
      this.cur = i;
      m.marks.forEach(n => n.classList.add('isw-mark-cur'));
      if (m.blockEl) m.blockEl.classList.add('isw-block-cur');
      (this.resultEls || []).forEach((b, k) => b.classList.toggle('isw-result-on', k === i && this.mode === 'smart'));
      this.updateCounter();
      this.placePins();
      this.hidePreview();
      const target = this.targetOf(m);
      const y = this.offsetOf(target) - Math.min(this.scroller.clientHeight / 3, 200);
      this.scrollTo(y).then(() => {
        m.marks.forEach(n => this.flash(n, 'isw-mark-flash', true));
        if (m.blockEl) this.flash(m.blockEl, 'isw-block-flash', true);
      });
    }

    setStatus(text, kind, retry) {
      this.status.textContent = '';
      this.status.className = 'isw-status' + (kind ? ' isw-' + kind : '');
      if (text) this.status.append(el('span', { text }));
      if (retry) this.status.append(el('button', { class: 'isw-retry', type: 'button', onclick: retry }, 'Try again'));
    }

    /* ---------- feature 4: back / forward ---------- */

    jumpTo(part) {
      // clicking the outline or the rail is a jump: remember where you were
      this.pushHistory(this.scroller.scrollTop);
      this.hidePreview();
      this.scrollTo(this.offsetOf(part.el) - 24);
      this.flash(part.el, 'isw-flash');
    }

    // Works like a browser: a new jump clears Forward.
    pushHistory(y) {
      this.forward = [];
      const saved = addSpot(this.history, y);
      this.updateBack(saved);
    }

    goBack() {
      const y = this.history.pop();
      if (y == null) return;
      addSpot(this.forward, this.scroller.scrollTop);
      this.scrollTo(y);
      this.updateBack(false);
    }

    goNext() {
      const y = this.forward.pop();
      if (y == null) return;
      addSpot(this.history, this.scroller.scrollTop);
      this.scrollTo(y);
      this.updateBack(false);
    }

    updateBack(saved) {
      this.backBtn.disabled = this.history.length === 0;
      this.nextBtn.disabled = this.forward.length === 0;
      this.backBtn.title = this.history.length
        ? 'Back to where you were before your last jump'
        : 'Back: nothing yet — jump somewhere with the outline, the scrollbar, or search first';
      if (saved) {
        this.backBtn.classList.remove('isw-saved');
        void this.backBtn.offsetWidth;            // restart the animation
        this.backBtn.classList.add('isw-saved');
      }
    }

    // Hand-rolled ease: native smooth scrolling does not fire reliably inside the scroller.
    scrollTo(y) {
      return new Promise((resolve) => {
        this.suppress = true;
        const to = clamp(y, 0, Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight));
        const from = this.scroller.scrollTop, t0 = performance.now(), ms = 380;
        clearInterval(this.anim);
        this.anim = setInterval(() => {
          const t = Math.min(1, (performance.now() - t0) / ms);
          this.scroller.scrollTop = from + (to - from) * (1 - Math.pow(1 - t, 3));
          if (t >= 1) {
            clearInterval(this.anim);
            this.updateThumb();
            setTimeout(() => { this.suppress = false; resolve(this.scroller.scrollTop); }, 60);
          }
        }, 16);
      });
    }

    flash(node, cls, keepOthers) {
      if (!keepOthers) document.querySelectorAll('.' + cls).forEach(n => n.classList.remove(cls));
      node.classList.remove(cls);
      void node.offsetWidth;
      node.classList.add(cls);
      setTimeout(() => node.classList.remove(cls), 2400);
    }
  }

  window.ScrollWidget = ScrollWidget;
  window.ScrollWidget.CONFIG = CONFIG;
})();
