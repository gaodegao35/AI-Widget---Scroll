# Intelligent Scrolling

What if the scrollbar knew what was on the page? Intelligent Scrolling replaces the scrollbar on long documents and long AI chats with a map of the content: AI-written labels for each part, a preview on hover, search by meaning as well as by exact words, and Back/Forward to return to where you were.

**Try it:** https://scroll-delta-beige.vercel.app (laptop or desktop)

![A long article with the color-coded rail on the right in place of the scrollbar, a search box at the top, and Back/Forward at the top left](docs/screenshots/article-view.png)

## How to use it

1. Read the short introduction and continue to the first page, a long AI chat.
2. **Look at the rail on the right.** Each mark is one part of the page; its color says what is there (text, picture, code or table). Drag the thumb, or click a mark to jump.
3. **Hover a mark** to preview what that part says in one sentence.
4. **Open the outline** with the ‹ arrow at the top of the rail to see every part's label.
5. **Search** in the box at the top: *Exact words* finds the words you typed; *✦ Related* asks the AI for passages that mean the same thing.
6. **Use Back and Forward** (top left) to return to a spot you left.

## About the project

An independent study in the CMU Human-Computer Interaction Institute (AI Widgets, Fall 2026), run as an IRB-approved study (STUDY2026-00000426). Gaode Gao is the researcher and designer and built the app; Brad Myers and Dan Saffer advise. Vanilla JavaScript with one serverless function that calls Claude; no framework and no database.

---

## Study app reference

The website for the IRB-approved study *Including Artificial Intelligence in a UI Widget: Intelligent
Scrolling* (CMU STUDY2026-00000426). Built to `Intelligent_Scrolling_Study_App_Spec.md`.

Static pages plus one serverless function. No build step, no framework, no database.

---

## The tool

**Intelligent Scrolling** — exactly the four features the protocol allows, and no others:

| Feature | AI? | When it calls Claude | Where it is |
|---|---|---|---|
| Labeled markers | yes | once, when a page loads (`labels`) | an **outline** panel, opened by the **‹ arrow** at the top of the rail and closed with its **›**; while it is open the rail is hidden. A one-time hint points at the arrow when the labels are ready |
| Hover preview of a part | yes | the first hover on a rail mark or outline item (`preview`); later hovers on the same part reuse it | dark card beside the pointer; it stays open while the cursor moves onto it |
| Search box with two tabs: **Exact words** and **✦ Related** | Related only | when the participant opens the Related tab (`search`). Exact words never calls the AI | right side of the page's title bar |
| **Back / Forward** | no | never | a floating bubble at the top left of the page, just below the title bar |

The **rail** replaces the native scrollbar (which is hidden): a proportional map of the page with a
draggable thumb. Each mark's **color** says what kind of content is there, read from the page and
never from the AI. The outline shows the same color as a small dot before each label, and its
legend lists only the kinds that appear on that page. Parts holding a search match get a dark ring
on the rail and in the outline.

| Color | Content | On which page |
|---|---|---|
| soft blue | text | both |
| magenta | a picture or chart | both |
| green | code or data | the chat only |
| amber | a table | both |

The two pages deliberately differ: code belongs in an AI chat, not in a magazine article, so the
article has text, pictures and tables only.

The **preview** shows the label and one sentence (at most 20 words) on what the part says. It is
generated on the first hover and kept in memory for the rest of the page, so hovering the same part
again shows the same text at once (`CONFIG.cachePreviews`). The reason a part matched a search is
shown in the search results, not in the preview. The preview never receives the search text.

**Search** is one box. As soon as the participant types, a dropdown opens with two tabs:

- **Exact words** (the default) runs in the browser as they type, with no AI. It lists each part
  that contains the word or phrase, with the first occurrence in context, and highlights every
  occurrence on the page (yellow; the current one orange). It is meant for words and short phrases;
  when a long sentence has no exact match it offers **Find related passages with AI**.
- **✦ Related** asks the AI when the tab is opened. Results are listed best match first. Each
  shows the part's label, the matching sentence with the words that carry the match in bold, and a
  smaller "Why it matched" line. On the page the matching sentence is
  highlighted in purple; when the match is a picture, code block or table, that block is ringed and
  its title (caption or code-file name) is highlighted. Parts the AI does not consider a match are
  never listed. Switching tabs swaps the highlights without asking the AI again.
- **‹ ›** (or Enter / Shift+Enter in the box) hop between the results of the tab that is showing (Exact words in page order, Related best first),
  and every jump highlights where you land. **✕** or **Esc** clears the search, and emptying the
  box clears the results and highlights straight away. Typing new text returns to Exact words.

**Back** returns to the previous spot. A spot is saved in two ways: every jump (a click in the
outline, on the rail, or on a search result; a run of ‹ › steps counts as one jump), and every place
the participant stays for 3 seconds (`CONFIG.dwellMs`) and then scrolls more than a screen away
from. A quick scroll-through saves nothing. **Forward** undoes Back. Each button explains itself in
a tooltip on its first three hovers on each page, then the tooltip stops appearing.

No global keyboard shortcut is bound anywhere in the app, so the browser's own find (Ctrl/Cmd+F) is
never intercepted. Enter, Shift+Enter and Esc are handled only inside the focused search box.

## Running a session (moderated)

The researcher reads every task aloud from the session script (kept outside this repo, as a doc).
The website shows only context, the two long pages, and a button to move on — no setup screen, no
session number, no task panel, no on-screen timer, no questionnaires.

Flow: one-page introduction (the study, what they will do, the context of both pages) →
**conversation** → **article** → end screen. **Both pages always have the AI scrolling tool.**

```
/                 start of the session (send this link)
/?page=chat       jump straight to the conversation, for rehearsing
/?page=doc        jump straight to the article
```

## What is never stored or sent

No database, no `localStorage`, `sessionStorage`, `IndexedDB`, or cookies; no analytics, no session
replay, no error reporter. Everything lives in one in-memory object, so a refresh clears it, and the
end screen has a **Clear my answers** button as well.

The only request the browser makes is `POST /api/claude`, and the function whitelists the payload
before building a prompt: the fictional study content and the participant's typed search text, and
nothing else. A session code, a timestamp, or anything else a client sent would be dropped on the
server before the model saw it. `ANTHROPIC_API_KEY` is read from the environment and never reaches
the browser. The model is `claude-opus-5`, as named in the protocol and consent forms.

## Deploying

Vercel: import the repo, set **`ANTHROPIC_API_KEY`** in Project Settings → Environment Variables for
Production, deploy. Deployment Protection should be **off** for the production URL, or participants
hit a Vercel login wall. The pages are served with `X-Robots-Tag: noindex, nofollow`.

Locally, `vercel dev` gives the same thing including the function.

## Content

| File | Holds |
|---|---|
| `study/content-chat.js` | Page 1: a 60-message (30-exchange) chat about redesigning a Tesla Model 3 dashboard for a course project, with 5 pictures, 4 code blocks and 8 tables |
| `study/content-doc.js` | Page 2: a 28-section fictional long-form article about a city cooling its neighborhoods, with 4 figures, 2 code/data blocks and 6 tables |
| `study/pages.js` | all participant-facing wording: welcome, page intros, end screen |

All of it is fictional and researcher-written. The simulated chat page carries no product name or
branding; the two speakers are labelled "You" and "Assistant". Messages support blank-line
paragraphs, `- ` and `1. ` lists, `**bold**` and `` `code` ``.

Each part sent to the AI starts with a one-line description of any picture, code block or table it
holds (its caption, language and first lines, or column names), so labels and search can name the
artifact rather than only the prose around it. This is still only study content.

## Decisions for the PI

1. **IRB fit.** The moderated format, AI on both pages (no in-session baseline), the new pages, the
   pre-test interview and the per-page ease rating differ from the approved protocol (Phase 1 /
   Phase 2, timed on-screen tasks, SUS). Check
   whether a modification is needed before the first participant. The four features and the data
   rules are unchanged.
2. **Preview caching.** `widget/widget.js` → `CONFIG.cachePreviews` is still **false**.
3. **Reference jump buttons** are removed (no `refs` in the new content, no code for them), which
   settles the earlier "fifth feature" question.
4. **Failed-label fallback** is unchanged: on failure a marker shows its section heading or "Part N"
   plus a **Try again** button.

## Acceptance checklist

- [x] No database, storage APIs, cookies for input, or analytics anywhere in the code
- [x] Refreshing any page clears all typed text and selections
- [x] Anthropic calls only from the server, only in the IS condition, carrying only content and search text
- [x] No keyboard shortcut is bound, so Ctrl/Cmd+F always works
- [x] The site opens on the welcome screen; both pages load the AI tool
- [ ] Labels, preview and search checked against the real API on the new, longer pages
- [ ] Checked in current Chrome, Edge, Firefox, and Safari on a laptop *(verified in Chrome so far)*

## Layout

```
index.html              the whole app shell
study/app.js            flow: setup, context screens, the two pages
study/study.css         shell styling
study/content-chat.js   page 1, the conversation
study/content-doc.js    page 2, the article
study/pages.js          participant-facing wording
widget/widget.js        the four features
widget/widget.css       widget styling
api/claude.js           server-side Claude proxy; the only place the key is read
vercel.json             clean URLs, noindex
```
