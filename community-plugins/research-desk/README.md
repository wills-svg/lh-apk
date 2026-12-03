# Research Desk (LearnHarness community plugin)

A literature workbench for learners, built on indexes that need **no API key**:

| Need | Source | Notes |
| --- | --- | --- |
| Search | OpenAlex | DOI, year, venue, citations, open-access link, abstract (~1.5 s). ~100 searches/day/network without a free key |
| Preprints | arXiv | Atom API |
| Abstract, TL;DR, PDF, citations with context | Semantic Scholar | keyless for lookups; search is rate-limited without a key |
| BibTeX | Crossref | for any DOI |
| Research answers | Perplexity (optional) | your own free-account session cookie; answers are leads, sources are listed for verification |

## Use
1. Sidebar → **Research Desk**. Type a question, pick a source, **Search**.
2. Click a title: abstract, TL;DR, open-access link, BibTeX, citations with the sentence that cites it.
3. **Save to library**, add notes and tags, open **BibTeX** per paper.
4. The researcher agent gets `paper_search`, `paper_details` and `cite`, and is told to cite DOIs from results, never memory.

## Settings
- **Perplexity session cookie** (optional): signed in to perplexity.ai in a desktop browser, copy the `__Secure-pplx.session.<id>=…` cookie value and paste it here. It stays in this plugin's data directory on the device.
- **OpenAlex API key** (optional): anonymous use is limited to ~100 searches per day per network (10 credits each out of 1000). A free key from openalex.org removes that limit.
- **Results per search** (3–25).

## Agent tools
- `paper_search` — OpenAlex (default) or arXiv; returns citable identifiers.
- `paper_details` — abstract, TLDR, authors, OA PDF, BibTeX, optionally citing papers with context.
- `cite` — BibTeX for a DOI.

## Privacy
Requests go to OpenAlex, arXiv, Semantic Scholar, Crossref and (if configured) Perplexity. No analytics. The Perplexity cookie is stored only in the plugin's data directory.
