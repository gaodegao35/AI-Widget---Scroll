/* Intelligent Scrolling widget.
 *
 * Features:
 *   1. Labeled outline + rail. A narrow RAIL replaces the native scrollbar: a proportional map of
 *      the page with a draggable thumb, colored by content kind. An arrow at the top of the rail
 *      opens the OUTLINE, which lists the AI labels. Labels are generated when the page loads.
 *   2. Hover preview of a part, generated on the first hover and then kept for this page, so a
 *      second hover shows the same text at once. The bubble can be hovered and read; it does not
 *      vanish while the cursor travels to it.
 *   3. One search box whose dropdown has two tabs:
 *        Exact words (default) — runs in the browser as you type, no AI. Every occurrence is
 *                highlighted on the page; parts holding one are ringed on the rail.
 *        ✦ Related — AI search, run when the tab is chosen. Finds paraphrases and related passages,
 *                highlights the matching sentence (or the title of a matching code block, table or
 *                picture), and says why each part matched.
 *      ‹ › step through the results of the tab that is showing.
 *   4. Back / Forward (no AI), a floating bubble at the top left, just below the title bar: Back returns to where you were
 *      before your last jump (outline, rail, or search result); Forward undoes Back. Plain
 *      scrolling never records a spot. Each button explains itself in a tooltip on its first hovers.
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
    // A preview is generated on the first hover of a part and reused for the rest of the page.
    // In memory only, so a refresh or the next page starts fresh. Sends nothing extra to the AI.
    cachePreviews: true,
    hoverDelayMs: 320,     // only a deliberate hover asks for a preview
    hideGraceMs: 300,      // time to move the cursor from a marker onto its preview
    maxResults: 6,
    exactDelayMs: 120,     // search waits this long after the last keystroke
    outlineWidth: 300,     // px; the page narrows by this much while the outline is open
    railWidth: 40,         // keep in step with .scrollwrap .page-scroll { right } in study.css
    tipShows: 3            // the Back / Forward tooltips appear on this many hovers, then stop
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
     *  @param {HTMLElement} headerHost the right side of the page's title bar: search goes here
     *  @param {HTMLElement} [navHost] optional slot for Back / Forward; by default they float as a
     *         bubble in the page's top-left corner, just below the title bar's bottom line */
    constructor(scroller, parts, kind, headerHost, navHost) {
      this.navHost = navHost;
      this.scroller = scroller;
      this.wrap = scroller.parentElement;
      this.parts = parts;
      this.kind = kind;
      this.history = [];          // saved scroll positions, in memory only
      this.forward = [];          // spots left by pressing Back, for Forward
      this.previews = new Map();
      this.inflight = new Set();
      this.hits = new Set();      // ids of parts that hold a search match
      this.matches = [];          // [{part, marks, blockEl?, why?, quote?, snip?}] for the tab showing
      this.cur = -1;              // index of the current match
      this.query = '';            // the search the results belong to
      this.tab = 'exact';         // 'exact' or 'related'
      this.related = null;        // {query, list} from the AI, kept until the text changes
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
      this.updateBack(false);
      this.render();
      this.loadLabels();
    }

    /* ---------- title bar: back/forward + search ---------- */
    buildHeader(host) {
      this.headerHost = host;

      // Back / Forward float as a bubble just below the title bar, top left. Each button explains
      // itself in a tooltip on hover or focus, so no separate "?" is needed.
      // A tooltip is shown on the first few hovers only, then stays out of the way. The count lives
      // in memory for this page, like everything else.
      const tipped = (btn, tip) => {
        const wrap = el('span', { class: 'isw-tipwrap' }, [btn, tip]);
        let shown = 0, timer = null;
        const start = () => { clearTimeout(timer); timer = setTimeout(() => { shown++; }, 300); };
        const stop = () => {
          clearTimeout(timer);
          if (shown >= CONFIG.tipShows) wrap.classList.add('isw-tip-off');
        };
        wrap.addEventListener('mouseenter', start);
        wrap.addEventListener('mouseleave', stop);
        wrap.addEventListener('focusin', start);
        wrap.addEventListener('focusout', stop);
        return wrap;
      };
      this.navFloat = el('div', { class: 'isw-navfloat' }, [
        el('div', { class: 'isw-nav', role: 'group', 'aria-label': 'Back and forward on this page' }, [
          tipped(this.backBtn = el('button', {
            class: 'isw-navbtn', type: 'button', disabled: true, 'aria-describedby': 'isw-tip-back',
            onclick: () => this.goBack()
          }, [icon('chevL'), 'Back']), this.backTip = el('span', { class: 'isw-tip', id: 'isw-tip-back', role: 'tooltip' })),
          tipped(this.nextBtn = el('button', {
            class: 'isw-navbtn', type: 'button', disabled: true, 'aria-describedby': 'isw-tip-fwd',
            onclick: () => this.goNext()
          }, ['Forward', icon('chevR')]), this.nextTip = el('span', { class: 'isw-tip', id: 'isw-tip-fwd', role: 'tooltip' }))
        ])
      ]);
      if (this.navHost) this.navHost.append(this.navFloat);
      else { this.navFloat.classList.add('isw-navfloat-over'); this.wrap.append(this.navFloat); }

      this.tools = el('div', { class: 'isw-tools' }, [
        this.status = el('span', { class: 'isw-status', role: 'status', 'aria-live': 'polite' }),

        // One search box. Its dropdown has two tabs: Exact words (default, no AI) and ✦ Related (AI).
        el('div', { class: 'isw-search' }, [
          this.form = el('form', { class: 'isw-searchform', onsubmit: (e) => { e.preventDefault(); this.onEnter(false); } }, [
            this.field = el('div', { class: 'isw-field' }, [
              el('span', { class: 'isw-field-icon', html: ICON.search }),
              this.input = el('input', {
                class: 'isw-input', type: 'text', autocomplete: 'off', spellcheck: 'false',
                placeholder: 'Search a word, or an idea…',
                'aria-label': 'Search this page. Exact matches show first; choose Related to let AI find passages with the same meaning.',
                onkeydown: (e) => this.onKey(e),
                oninput: () => this.onInput(),
                onfocus: () => { if (this.query) this.showPanel(true); },
                onclick: () => { if (this.query) this.showPanel(true); }
              }),
              this.counter = el('button', { class: 'isw-count', type: 'button', hidden: true, title: 'Show the results', onclick: () => this.showPanel(this.resultsPanel.hidden) }),
              this.prevBtn = el('button', { class: 'isw-step', type: 'button', hidden: true, title: 'Previous result', 'aria-label': 'Previous result', html: ICON.chevL, onclick: () => { this.showPanel(false); this.step(-1); } }),
              this.nextResBtn = el('button', { class: 'isw-step', type: 'button', hidden: true, title: 'Next result', 'aria-label': 'Next result', html: ICON.chevR, onclick: () => { this.showPanel(false); this.step(1); } }),
              this.clearBtn = el('button', { class: 'isw-clearx', type: 'button', hidden: true, title: 'Clear search', 'aria-label': 'Clear search', html: ICON.close, onclick: () => { this.clearSearch(); this.input.focus(); } })
            ]),
            helpTip('How does search work?', [
              ['Type a word or phrase. ', el('b', { text: 'Exact words' }), ' shows every place it appears, highlighted on the page and marked on the scrollbar.'],
              ['Switch to ', el('b', { text: '✦ Related' }), ' to let AI find passages that mean the same thing, even in different words — a paraphrase, a related idea, or a whole question — and see why each one matched.'],
              ['Use ‹ › or Enter to hop between results. Esc or ✕ clears the search.']
            ])
          ]),
          this.resultsPanel = el('div', { class: 'isw-results-panel', hidden: true }, [
            el('div', { class: 'isw-tabs', role: 'tablist', 'aria-label': 'Search results' }, [
              this.exactTab = el('button', { class: 'isw-tab', type: 'button', role: 'tab', onclick: () => this.setTab('exact') }),
              this.relatedTab = el('button', { class: 'isw-tab isw-tab-related', type: 'button', role: 'tab', onclick: () => this.setTab('related') })
            ]),
            this.panelBody = el('div', { class: 'isw-panel-body', role: 'tabpanel' })
          ])
        ])
      ]);
      host.append(this.tools);
    }

    onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); this.clearSearch(); }
      else if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); this.onEnter(true); }
    }

    // Enter: on Exact, hop to the next match; on Related, ask the AI if it hasn't answered yet.
    onEnter(back) {
      const q = this.input.value.trim();
      if (!q) { this.clearSearch(); return; }
      if (q !== this.query) { clearTimeout(this.typeTimer); this.newQuery(q); }
      if (this.tab === 'related' && !this.relatedFor(q)) { if (!this.relatedLoading) this.runRelated(); return; }
      if (this.matches.length) { this.showPanel(false); this.step(back ? -1 : 1); }
    }

    onInput() {
      this.clearBtn.hidden = !this.input.value;
      clearTimeout(this.typeTimer);
      const q = this.input.value.trim();
      if (!q) { this.resetResults(); return; }        // an empty box means no search
      this.typeTimer = setTimeout(() => this.newQuery(q), CONFIG.exactDelayMs);
    }

    // New text in the box: show the Exact tab, which needs no AI.
    newQuery(q) {
      if (q === this.query) return;
      this.searchSeq++;                                 // a Related answer for older text is dropped
      this.relatedLoading = false;
      this.query = q;
      this.tab = 'exact';
      this.searchJumped = false;
      this.applyTab();
      this.showPanel(true);
    }

    relatedFor(q) { return !!(this.related && this.related.query === q); }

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
        el('div', { class: 'isw-legend', 'aria-hidden': 'true' }, Object.keys(KINDS).filter(k => this.parts.some(p => p.type === k)).map(k => KINDS[k]).map(k =>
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
      this.newQuery(text);
    }

    destroy() {
      clearTimeout(this.hoverTimer); clearTimeout(this.hideTimer); clearTimeout(this.typeTimer);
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
      [this.selPop, this.rail, this.outline, this.tools, this.navFloat, this.preview].forEach(n => n.remove());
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
      this.updateThumb();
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
      if (this.query && !this.resultsPanel.hidden) this.renderPanel();   // results show the new labels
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
      if (data.loading) {
        body.push(el('div', { class: 'isw-pv-loading' }, [el('span', { class: 'isw-spin', 'aria-hidden': 'true' }), 'AI is summarizing this part… about 3–5 seconds']));
      } else if (data.error) {
        body.push(el('div', { class: 'isw-pv-error', text: "The AI didn't respond. Move away and hover again to retry." }));
      } else if (data.here) {
        body.push(el('p', { class: 'isw-pv-text', text: data.here }));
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
      clearTimeout(this.typeTimer);
      this.clearMarks();
      this.matches = [];
      this.cur = -1;
      this.query = '';
      this.tab = 'exact';
      this.related = null;
      this.relatedLoading = false;
      this.relatedError = false;
      this.searchJumped = false;
      this.hits = new Set();
      this.markHits();
      this.panelBody.textContent = '';
      this.resultsPanel.hidden = true;
      this.updateCounter();
    }

    clearSearch() {
      this.input.value = '';
      this.clearBtn.hidden = true;
      this.resetResults();
    }

    setTab(tab) {
      if (!this.query) return;
      this.tab = tab;
      this.applyTab();
      if (tab === 'related' && !this.relatedFor(this.query) && !this.relatedLoading) this.runRelated();
      this.input.focus({ preventScroll: true });
    }

    // Highlights and lists the results of the tab that is showing.
    applyTab() {
      this.clearMarks();
      this.cur = -1;
      if (this.tab === 'exact') this.matches = this.findExact(this.query);
      else this.matches = this.relatedFor(this.query) ? this.related.list.map(r => this.placeRelated(r.part, r.raw)) : [];
      this.hits = new Set(this.matches.map(m => m.part.id));
      this.markHits();
      this.renderPanel();
      this.updateCounter();
    }

    // Exact words: every occurrence of the typed word or phrase, found in the browser. No AI.
    findExact(q) {
      this.exactN = 0;
      if (q.length < 2) return [];
      const re = exactRegex(q);
      const found = [];
      textBlocks(this.scroller).forEach(b => {
        const part = this.parts.find(p => p.el.contains(b.el));
        if (!part) return;
        const ranges = [];
        re.lastIndex = 0;
        for (let m = re.exec(b.text); m; m = re.exec(b.text)) {
          if (!m[0].length) { re.lastIndex++; continue; }
          ranges.push([m.index, m.index + m[0].length]);
        }
        if (!ranges.length) return;
        const snips = ranges.map(([a, z]) => ({ before: b.text.slice(Math.max(0, a - 45), a), hit: b.text.slice(a, z), after: b.text.slice(z, z + 60), cut: a > 45 }));
        wrapRanges(b, ranges, 'isw-mark isw-mark-exact').forEach((marks, k) => found.push({ part, marks, snip: snips[k] }));
      });
      found.sort((a, b) => this.offsetOf(a.marks[0]) - this.offsetOf(b.marks[0]));
      this.exactN = found.length;
      return found;
    }

    // ✦ Related: AI search. The AI returns the matching parts, a verbatim quote, and why each matched.
    async runRelated() {
      const q = this.query;
      const seq = ++this.searchSeq;
      this.relatedLoading = true;
      this.relatedError = false;
      this.renderPanel();
      this.updateCounter();
      try {
        const sections = this.parts.map(p => ({ id: p.id, text: (p.heading ? p.heading + '. ' : '') + p.text.slice(0, 1150) }));
        const out = await askClaude('search', { kind: this.kind, query: q, sections });
        if (seq !== this.searchSeq) return;            // newer text or a clear replaced this search
        const list = [], seen = new Set();
        (Array.isArray(out) ? out : []).slice(0, CONFIG.maxResults).forEach(r => {
          const part = this.parts.find(p => p.id === String(r.id));
          if (!part || seen.has(part.id)) return;
          seen.add(part.id);
          list.push({ part, raw: r });
        });
        // kept in the AI's order: the best match first
        this.related = { query: q, list };
      } catch {
        if (seq !== this.searchSeq) return;
        this.relatedError = true;
      }
      this.relatedLoading = false;
      if (this.tab === 'related' && this.query === q) this.applyTab();
      else { this.renderPanel(); this.updateCounter(); }
    }

    // Highlights where a Related result sits: the quoted sentence, and for a picture, code block or
    // table, that block's title. Falls back to the part's heading, then to the whole part.
    placeRelated(part, r) {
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
      const foundQuote = marks.length > 0;

      if (kind) {
        blockEl = part.el.querySelector({ picture: 'figure', code: 'pre', table: '.table-wrap' }[kind]);
        if (blockEl) {
          blockEl.classList.add('isw-block-hit');
          const title = kind === 'table' ? null : blockEl.querySelector(kind === 'picture' ? 'figcaption' : '.msg-code-lang');
          if (title && !title.querySelector('mark')) {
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

      let shown = foundQuote ? quote : '';
      if (!shown && kind === 'code') shown = 'Code: ' + ((part.el.querySelector('.msg-code-lang') || {}).textContent || 'code block');
      if (!shown && kind === 'picture') shown = 'Picture: ' + ((part.el.querySelector('figcaption') || {}).textContent || '');
      if (!shown && kind === 'table') shown = 'Table: ' + [...part.el.querySelectorAll('thead th')].map(t => t.textContent).filter(Boolean).join(' · ');
      if (!shown) shown = quote;
      const focus = shown === quote ? String(r.focus || '').trim() : '';
      return { part, marks, blockEl, why, quote: shown, focus };
    }

    renderPanel() {
      const q = this.query;
      const nRel = this.relatedFor(q) ? this.related.list.length : null;
      this.exactTab.textContent = '';
      this.exactTab.append(el('span', { text: 'Exact words' }), el('span', { class: 'isw-tab-n', text: String(this.exactN || 0) }));
      this.relatedTab.textContent = '';
      this.relatedTab.append(icon('sparkle'), el('span', { text: 'Related' }),
        el('span', { class: 'isw-tab-n', text: nRel != null ? String(nRel) : this.relatedLoading ? '…' : 'AI' }));
      [[this.exactTab, 'exact'], [this.relatedTab, 'related']].forEach(([t, name]) => {
        t.setAttribute('aria-selected', String(this.tab === name));
        t.classList.toggle('isw-tab-on', this.tab === name);
      });

      const body = this.panelBody;
      body.textContent = '';
      this.resultEls = [];
      if (this.tab === 'exact') {
        if (!this.matches.length) {
          const long = q.split(/\s+/).length > 4;
          body.append(el('div', { class: 'isw-noresult' }, [
            el('div', { text: q.length < 2 ? 'Keep typing…' : `No exact match for “${q}”.` }),
            long ? el('div', { class: 'isw-noresult-sub', text: 'Exact search works best for a word or a short phrase. Related can find a whole sentence, or the same idea in other words.' }) : null
          ]));
          if (q.length >= 2) body.append(el('button', { class: 'isw-try-smart', type: 'button', onclick: () => this.setTab('related') }, [icon('sparkle'), ' Find related passages with AI']));
          return;
        }
        // one row per part, showing the first occurrence in context
        const groups = [];
        this.matches.forEach((m, i) => {
          const g = groups[groups.length - 1];
          if (g && g.part === m.part) g.idx.push(i); else groups.push({ part: m.part, idx: [i], snip: m.snip });
        });
        groups.slice(0, 40).forEach(g => {
          const btn = el('button', { class: 'isw-result', type: 'button', onclick: () => { this.showPanel(false); this.goTo(g.idx[0]); } }, [
            el('span', { class: 'isw-result-top' }, [
              el('span', { class: 'isw-dot', style: `background:${KINDS[g.part.type].color}`, title: KINDS[g.part.type].label }),
              el('span', { class: 'isw-result-label', text: this.labelOf(g.part) }),
              g.idx.length > 1 ? el('span', { class: 'isw-result-n', text: `${g.idx.length} times` }) : null
            ]),
            el('span', { class: 'isw-result-quote' }, [(g.snip.cut ? '…' : '') + g.snip.before, el('b', { text: g.snip.hit }), g.snip.after + '…'])
          ]);
          g.idx.forEach(i => { this.resultEls[i] = btn; });
          body.append(btn);
        });
        return;
      }

      // Related tab
      if (this.relatedLoading) {
        body.append(el('div', { class: 'isw-searching' }, [el('span', { class: 'isw-spin', 'aria-hidden': 'true' }), `AI is reading the page for passages related to “${q}”… about 4 seconds`]));
        return;
      }
      if (this.relatedError) {
        body.append(el('div', { class: 'isw-noresult' }, [
          el('div', { text: "The AI didn't answer." }),
          el('button', { class: 'isw-retry', type: 'button', onclick: () => this.runRelated() }, 'Try again')
        ]));
        return;
      }
      if (!this.matches.length) {
        body.append(el('div', { class: 'isw-noresult' }, [
          el('div', { text: nRel === 0 ? `Nothing on this page seems related to “${q}”.` : 'Press Enter to search with AI.' }),
          nRel === 0 ? el('div', { class: 'isw-noresult-sub', text: 'Try describing it another way.' }) : null
        ]));
        return;
      }
      body.append(el('div', { class: 'isw-results-sub', text: 'Found by AI, including other words with the same meaning · best match first' }));
      this.matches.forEach((m, i) => {
        const btn = el('button', { class: 'isw-result', type: 'button', onclick: () => { this.showPanel(false); this.goTo(i); } }, [
          el('span', { class: 'isw-result-top' }, [
            el('span', { class: 'isw-dot', style: `background:${KINDS[m.part.type].color}`, title: KINDS[m.part.type].label }),
            el('span', { class: 'isw-result-label', text: this.labelOf(m.part) })
          ]),
          m.quote ? el('span', { class: 'isw-result-quote' }, this.boldFocus(m.quote, m.focus)) : null,
          m.why ? el('span', { class: 'isw-result-why' }, [el('span', { class: 'isw-result-why-k', text: 'Why it matched: ' }), m.why]) : null
        ]);
        this.resultEls[i] = btn;
        body.append(btn);
      });
    }

    labelOf(part) { return part.label || part.heading || `Part ${this.parts.indexOf(part) + 1}`; }

    // The quote, with the words the AI says carry the match in bold. Words that merely repeat the
    // search text are not bolded, because a shared word can mean something else in the quote.
    boldFocus(text, focus) {
      if (/^(Code|Picture|Table): /.test(text)) return [text];
      const at = focus && focus.length < text.length + 1 ? text.toLowerCase().indexOf(focus.toLowerCase()) : -1;
      if (at < 0) return ['“' + text + '”'];
      return ['“' + text.slice(0, at), el('b', { text: text.slice(at, at + focus.length) }), text.slice(at + focus.length) + '”'];
    }

    showPanel(open) {
      if (open && !this.query) return;
      this.resultsPanel.hidden = !open;
    }

    updateCounter() {
      const n = this.matches.length;
      const active = !!this.query;
      this.counter.hidden = !active;
      this.prevBtn.hidden = this.nextResBtn.hidden = !active || !n;
      this.clearBtn.hidden = !this.input.value;
      if (!active) return;
      const what = this.tab === 'exact' ? 'exact' : 'related';
      this.counter.classList.toggle('isw-count-related', this.tab === 'related');
      this.counter.textContent = this.tab === 'related' && this.relatedLoading ? 'Searching…'
        : !n ? `No ${what}`
        : this.cur < 0 ? `${n} ${what}`
        : `${this.cur + 1} of ${n} ${what}`;
    }

    // ‹ › and Enter: step to the previous or next result. Related results go best match first.
    // Exact matches, from no current one, start from wherever the reader is on the page, as a
    // browser's find does.
    step(dir) {
      const n = this.matches.length;
      if (!n) return;
      let i;
      if (this.cur < 0 && this.tab === 'related') {
        i = dir > 0 ? 0 : n - 1;
      } else if (this.cur < 0) {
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
      const on = this.resultEls && this.resultEls[i];
      (this.resultEls || []).forEach(b => b && b.classList.toggle('isw-result-on', b === on));
      this.updateCounter();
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
      this.backTip.textContent = this.history.length
        ? 'Go back to where you were before your last jump — a click in the outline, on the scrollbar, or on a search result. Scrolling doesn’t count.'
        : 'Nothing to go back to yet. Back returns you to where you were before a jump — a click in the outline, on the scrollbar, or on a search result.';
      this.nextTip.textContent = this.forward.length
        ? 'Undo Back: return to where you were before you pressed it.'
        : 'Forward undoes Back. Nothing to undo yet.';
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
