# Intelligent Scrolling

What if the scrollbar knew what was on the page? Intelligent Scrolling replaces the scrollbar on long documents and long AI chats with a map of the content: AI-written labels for each part, a preview on hover, search by meaning as well as by exact words, and Back/Forward to return to where you were.

- **Try it:** https://scroll-delta-beige.vercel.app (laptop or desktop)
- **Demo video (3 min):** https://youtu.be/CWzvOX678_I
- **Write-up of the user study:** [The Idea Landed, the Controls Didn't: Testing Intelligent Scrolling](https://medium.com/@gaodegao35/66651d66b93b)

![A long article with the color-coded rail on the right in place of the scrollbar, a search box at the top, and Back/Forward at the top left](docs/screenshots/article-view.png)

## How to use it

1. Read the short introduction and continue to the first page, a long AI chat.
2. **Look at the rail on the right.** Each mark is one part of the page; its color says what is there (text, picture, code or table). Drag the thumb, or click a mark to jump.
3. **Hover a mark** to preview what that part says in one sentence.
4. **Open the outline** with the ‹ arrow at the top of the rail to see every part's label.
5. **Search** in the box at the top: *Exact words* finds the words you typed; *✦ Related* asks the AI for passages that mean the same thing.
6. **Use Back and Forward** (top left) to return to a spot you left.

## Run it locally

You need **Node.js 18 or newer** and an **Anthropic API key**. There is nothing to install: no `npm install`, no build step.

```bash
git clone https://github.com/gaodegao35/AI-Widget---Scroll.git
cd AI-Widget---Scroll
ANTHROPIC_API_KEY=sk-ant-your-key node dev-server.js
```

On Windows PowerShell, set the key first: `$env:ANTHROPIC_API_KEY="sk-ant-your-key"; node dev-server.js`

Then open **http://localhost:3000**. To skip the introduction, go straight to a page:

| URL | Opens |
|---|---|
| `http://localhost:3000/` | the introduction, then both pages in order |
| `http://localhost:3000/?page=chat` | page 1, the AI chat |
| `http://localhost:3000/?page=doc` | page 2, the article |

Use another port with `PORT=4000 node dev-server.js`.

**Without a key** the pages still load. The rail colors, Exact words search, and Back/Forward work, because they don't use AI. The outline shows "The AI didn't respond" with a **Try again** button, and Related search and previews return nothing.

`dev-server.js` serves the static files and runs `api/claude.js` at `POST /api/claude`, the same way Vercel does in production. If you use the Vercel CLI, `vercel dev` works too.

## Deploy

On Vercel: import the repo, add **`ANTHROPIC_API_KEY`** under Project Settings → Environment Variables, and deploy. Turn **Deployment Protection off** for the production URL, or visitors hit a Vercel login page. Pages are served with `X-Robots-Tag: noindex, nofollow`.

## How it works

Static pages in vanilla JavaScript, plus one serverless function that calls Claude. No framework and no database.

```
index.html              the app shell
study/app.js            flow: introduction, the two pages, end screen
study/pages.js          all on-screen wording
study/content-chat.js   page 1: a 60-message (30-exchange) chat about redesigning a Tesla Model 3 dashboard
study/content-doc.js    page 2: a 28-section article about a city fighting extreme heat
study/study.css         page styling
widget/widget.js        the scrolling widget (all four features)
widget/widget.css       widget styling, all scoped under .isw-*
api/claude.js           server-side Claude proxy; the only place the API key is read
dev-server.js           local server for running without Vercel
vercel.json             clean URLs, noindex
```

The design rule is **AI only where meaning matters**. Anything you navigate with works without AI, so a slow or wrong answer never breaks the basics.

| Feature | Uses AI? | When it calls Claude |
|---|---|---|
| **Rail and outline**: a proportional map of the page, colored by content type, with an outline of AI-written labels | labels only | once, when a page loads |
| **Hover preview**: the label and one sentence on what that part says | yes | the first hover on a part; later hovers reuse it |
| **Search**: one box with two tabs, *Exact words* and *✦ Related* | Related only | when the Related tab opens |
| **Back / Forward** | no | never |

The model is `claude-opus-5`.

### The rail and outline

The rail replaces the native scrollbar, which is hidden. Each mark's color comes from the page itself, never from the AI:

| Color | Content | On which page |
|---|---|---|
| soft blue | text | both |
| magenta | a picture or chart | both |
| green | code | the chat only |
| amber | a table | both |

The ‹ arrow at the top of the rail opens the outline, and › closes it. The outline shows each part's label with a colored dot, and a legend of only the kinds on that page. A one-time hint points at the arrow when the labels are ready. Before each part is sent to the AI, any picture, code block or table in it is described in one line (its caption, language, or column names), so a label can name the artifact and not just the prose around it.

### Hover preview

The preview shows the part's label and one sentence of at most 20 words. It is generated on the first hover and kept in memory for the rest of the page, so the same part shows the same text instantly (`CONFIG.cachePreviews` in `widget/widget.js`). The preview stays open while the cursor moves onto it.

### Search

As soon as you type, a dropdown opens with two tabs:

- **Exact words** (the default) runs in the browser as you type, with no AI. It lists each part that contains the words, with the first occurrence in context, and highlights every occurrence on the page (yellow, the current one orange) and on the rail. When a long sentence has no exact match, it offers to find related passages with AI.
- **✦ Related** asks the AI when the tab opens. Results are ranked best match first. Each shows the part's label, the matching sentence with the key words in bold, and a short "Why it matched" line. On the page, the matching sentence is highlighted in purple. When the match is a picture, code block or table, the block is ringed and its title highlighted.

**‹ ›**, or Enter and Shift+Enter in the box, step through the results. Every jump highlights where you land. **✕** or **Esc** clears the search, and emptying the box clears the results.

### Back and Forward

**Back** returns to your previous spot. A spot is saved in two ways: every jump (from the outline, the rail, or a search result), and every place you stay for 3 seconds and then scroll more than a screen away from. A quick scroll-through saves nothing. **Forward** undoes Back. Each button explains itself in a tooltip for its first three hovers, then stops. Both timings are in `CONFIG` in `widget/widget.js` (`dwellMs`, `leaveFraction`).

No keyboard shortcut is bound anywhere, so the browser's own find (Ctrl/Cmd+F) always works. Enter, Shift+Enter and Esc are handled only inside the focused search box.

## Privacy

Nothing is stored. There is no database, no `localStorage`, `sessionStorage`, `IndexedDB` or cookies, and no analytics. Everything lives in one in-memory object, so refreshing the page clears it.

The browser makes one kind of request, `POST /api/claude`. The function accepts only the page content and the search text, and drops any other field before building a prompt. `ANTHROPIC_API_KEY` is read on the server and never reaches the browser.

## The user study

This prototype was the instrument for an IRB-approved study, *Including Artificial Intelligence in a UI Widget: Intelligent Scrolling* (CMU STUDY2026-00000426). Twenty people took part in moderated think-aloud sessions on both pages, then talked about how they find things on long pages today. The researcher read each task aloud, so the site shows no tasks, timers or questionnaires.

The two pages test two kinds of finding. The chat stands in for a conversation people roughly remember, so it tests getting back to things. The article is new to everyone, so it tests finding your way in. The same widget runs on both. All content is fictional and written for the study, and the chat carries no product name; its speakers are "You" and "Assistant". The findings, and the changes they led to, are in the [Medium post](https://medium.com/@gaodegao35/66651d66b93b).

## About the project

An independent study in the CMU Human-Computer Interaction Institute (AI Widgets, Fall 2026). Gaode Gao is the researcher and designer and built the app; Brad Myers and Dan Saffer advise.
