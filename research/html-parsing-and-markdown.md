# HTML parsing and HTML→Markdown for the description pipeline

Observed 2026-11-20. Registry metadata from `npm view`; behaviour from a throwaway install in `/tmp/hpm` (Node v26.13.0). Nothing in the repo, `data/` or any database was touched, and no real job pages were used.

## Recommendation

Use **`linkedom@0.18.15`** as the one parser (CSS selectors, `textContent` for `application/ld+json` and other script text, `.remove()`, tree walking) and **`turndown@7.2.5`** as the one HTML→Markdown converter, with **`@types/turndown@5.0.6`** as a dev-only types package. Turndown accepts a DOM node, so the pipeline parses once: parse the cached HTML with `parseHTML`, query and prune the tree, then pass `document.body` (or any subtree) straight to `turndown()`. That check worked in the hands-on run. Both are MIT/ISC, install no network client and execute no page JavaScript. Installed together they come to 16 packages. For ATS API fields (Greenhouse `content`, Workday `jobDescription`, JobPosting `description`), feed the string to the same `parseHTML` and convert. Fallback if linkedom ever disappoints: `cheerio@1.2.0` + `turndown`, at the cost of a second parse (re-serialising to a string) and a stack overflow on pathological nesting (below).

## What was measured

Synthetic fragment with escaped entities (`&amp;`, `&lt;`, `&nbsp;`), nested ul/ol/ul, `<p>` inside `<li>`, unclosed `<p>`, `<br>`, a link with `&amp;` in the query string, markdown-special characters (`*`, `_`, `[x]`, `#`), plus `<script>`, `<style>`, `<nav>`, `<form>`, `<img>` and a JSON-LD script.

| Stack | Output on the fragment | Notes |
| --- | --- | --- |
| linkedom + turndown (DOM node) | Headings, bold, `_italic_`, link, 3-level nested lists, `<p>` in `<li>`, `<br>` all correct. Markdown-special characters escaped (`a\*b\_c \[x\]`). | Identical output to cheerio + turndown. Reads JSON-LD via `querySelector(...).textContent`; `</b>` inside the JSON text survived. |
| cheerio + turndown (string) | Same as above. | Needs `$('body').html()` then turndown re-parses with its own domino. Two parses. |
| node-html-markdown 2.0.0 | Correct headings, lists, links. `<p>` inside `<li>` was merged onto one line (`Top two  \npara in li`), and `<table>` becomes a one-cell table. | 2.0.0 last published 2025-11-14. |
| unified: rehype-parse + hast-util-select + hast-util-to-mdast + mdast-util-to-markdown | Correct and the cleanest Markdown (`-` bullets, `\&` escaping), but loose nested lists (blank lines between items). | Throws on `<table>` (`Cannot handle unknown node table`) unless `mdast-util-gfm-table` is added; five-plus packages to wire. |

Other measurements on this machine (single run of 5 averaged iterations, so treat as rough):

- **Speed, 345 KB synthetic HTML, full parse + convert:** linkedom+turndown 56 ms, cheerio+turndown 203 ms, unified/hast 542 ms, node-html-markdown 1223 ms. Parse only: cheerio 27 ms, node-html-parser 35 ms, linkedom 44 ms. Job descriptions are small, so every option is fast enough; speed is not a deciding factor.
- **Script execution:** parsing `<script>globalThis.pwned=true</script><img onerror=...>` with linkedom left the flag false. linkedom does not run scripts by design.
- **Hostile input:** 5000 nested `<div>`s: cheerio + turndown threw `Maximum call stack size exceeded`; linkedom + turndown returned (an empty string) without throwing. Cap input size in the pipeline regardless.
- **Escaped Greenhouse content:** the API returns HTML that is itself entity-escaped (the existing note `research/apply-url-hosts.md` records this). Parsing it once and reading `textContent` yields the real HTML string (`<h2>About &amp; Role</h2>…`), which is then parsed a second time; in the test this worked in cheerio and linkedom. Do the decode-then-parse only for fields known to be escaped, since a double decode corrupts legitimate `&amp;`.
- **Audit:** `npm audit` reported 0 vulnerabilities across the full candidate set at install time (this says nothing about future advisories).
- **Install size** (isolated installs, `du`): `node-html-parser`+`node-html-markdown` 3.7 MB / 12 packages; `linkedom`+`turndown` 17 MB / 16 packages; `cheerio`+`turndown` 18 MB / 23 packages. These `du` figures include everything npm installs under `node_modules`; I did not break down which transitive packages dominate.

## Candidate survey (registry data)

| Package | Version / last publish | Role | Dependencies | Unpacked size | Notes |
| --- | --- | --- | --- | --- | --- |
| linkedom | 0.18.15 / 2026-11-01 | DOM (document, `querySelector`, `remove`, `textContent`) | uhyphen, cssomnom, css-select ^7, htmlparser2 ^10.1, html-escaper | 1.19 MB | ESM (`type: module`) with bundled types; no JS execution; lenient htmlparser2 parser (not spec-exact). Does not run scripts. |
| cheerio | 1.2.0 / 2026-07-17 | jQuery-style API over parse5 or htmlparser2 | parse5, undici, domutils, domhandler, htmlparser2, cheerio-select, others | 1.01 MB | Nicest query API; pulls undici for its fetch helpers we do not need. Its nodes are not DOM nodes, so turndown cannot take them directly. |
| parse5 | 8.1.1 / 2026-11-07 | Spec-compliant parser only | entities | 0.39 MB | No selectors or serialiser-to-Markdown; would need extra libraries. |
| htmlparser2 | 12.0.0 / 2026-07-17 | Streaming/lenient parser | domutils, entities, domhandler, domelementtype | 0.24 MB | Low level; no DOM API to hand to a converter. |
| node-html-parser | 9.0.7 / 2026-11-06 | Fast light DOM-ish parser | entities, css-select ^5 | 0.69 MB | Lenient, fast; its tree is its own type. |
| jsdom | 31.0.1 / 2026-11-13 | Full DOM | many (saxes, undici, whatwg-url, parse5…) | 6.9 MB | Heaviest; scripting is off by default but far more surface than needed. |
| happy-dom | 21.0.4 / 2026-10-20 | Full-ish DOM | ws, entities, others | 9.2 MB | Heavy; security history not checked in this run. |
| turndown | 7.2.5 / 2026-11-04 | HTML→Markdown | @mixmark-io/domino ^2.2 | 0.19 MB | MIT; accepts string or DOM node; `.remove()`/`.addRule()` extensibility. No `exports` map and no bundled types: CJS `main` plus an ESM `module` field, which Node's native ESM `import` resolves to the CJS build and works; types come from `@types/turndown` 5.0.6. |
| node-html-markdown | 2.0.0 / 2025-11-14 | HTML→Markdown | node-html-parser ^6 | 0.11 MB | Shares a parser family but pins node-html-parser 6 (not 9), so no actual shared parse with a newer node-html-parser; list-paragraph handling was worse in the test; slowest in the benchmark. |
| rehype-parse + hast-util-to-mdast + mdast-util-to-markdown (+ hast-util-select, unified) | hast-util-to-mdast 10.1.4 (2026-11-20), rehype-parse 9.0.1 (2024-09), unified 11.0.5 (2024-06) | One-tree parse → Markdown | Many small packages | each small | Single shared tree and the cleanest Markdown, but the most moving parts and tables need an extra plugin. |
| html-to-text | 10.0.1 / 2026-08-19 | HTML→plain text | selderee, htmlparser2, others | 0.18 MB | Plain text, not Markdown; not applicable. |
| @mozilla/readability, defuddle | 0.6.0 (2025-03), 0.19.13 | Main-content extraction | defuddle: commander, mathml-to-latex | 0.15 MB, 2.8 MB | Out of scope here (extraction, not conversion); possibly relevant later for unstructured career pages. Not evaluated. |

## Assumed, not measured

- Correctness on real-world ATS HTML: only a synthetic fragment was run. Real Workday/Greenhouse/Lever fragments may expose cases (inline styles, `<span>` soup, `&nbsp;` runs) that this test did not.
- linkedom's lenience vs spec parsing (it uses htmlparser2, not a browser-grade tree builder): unusual malformed markup, such as misnested tables, could produce a different tree than a browser would. Parse5-based tools (cheerio default, rehype-parse) follow the HTML spec.
- Turndown's handling of a linkedom node relies on linkedom implementing the DOM properties turndown reads. It worked in this test and may not for every node type; the string path (`document.body.innerHTML`) is the fallback.
- Release recency was read as a proxy for maintenance; issue backlog and bus factor were not assessed. Release-date strings come from the registry and may be later than the date used for the claims in this file.

## Sources

- npm registry metadata via `npm view <pkg> version time dependencies dist.unpackedSize license` for each package above, run 2026-11-20.
- Repos: <https://github.com/WebReflection/linkedom>, <https://github.com/mixmark-io/turndown>, <https://github.com/cheeriojs/cheerio>.
- Throwaway scripts and installs lived outside the repo (`/tmp/hpm`, `/tmp/hpm-scripts`) and are not preserved.
