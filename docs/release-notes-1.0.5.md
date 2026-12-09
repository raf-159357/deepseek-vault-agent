## 1.0.5

### Highlights
- **Notebook Studio UI rebuilt in Editorial Craft v2**: three clean segmented pill tabs (`Deck` / `Grounded Q&A` / `Studio`), a 2×3 bespoke monochrome SVG icon grid (`Study Guide`, `Briefing`, `FAQ`, `Timeline`, `Mind Map`, `Quiz Cards`) with soft lavender-violet active highlight, grouped source cards, full-modal drag-and-drop for PDF / PPTX / Markdown / TXT / CSV, collapsible `[1][2]` citations, and a sticky `Save as note` + cache-hit footer (Light & Dark themes).
- **Scanned / Exam PDF batch OCR & one-click exam solver**: detects low-text/scanned PDF pages (`< 40` non-whitespace chars), adds batch Vision OCR (`AI 识别全部扫描页`, automatically using `deepseek-flash` on the official endpoint with stop & retry controls) and a one-click `一键识别并解试题` flow. The Notebook prompt now explicitly supports solving exam questions with clear answers and labelled reference analysis.
- **Reliable >12-slide PPTX background chunking**: `NotebookModal` parses PPTX with `skipMedia: true` so large decks with embedded images never hit the 48 MiB / 100 MB media limits; each deck renders as one grouped card with a prominent background queue button + progress bar, and Studio automatically routes oversized (>40k-char) PPTX decks into the background queue. Whole-PPT study notes use a dedicated courseware-organising prompt with slide page numbers and automatic 2.5 s retry on 429/5xx.
- **Thinking Framework Extraction paper/DOI expert-review path**: identifies the sub-field, proposes 2–3 candidate scholars for user selection, distills the chosen scholar into `思维顾问/{专家名}-视角.md`, and reviews the paper against that lens.

### Fixes
- **Background job snapshot directory creation**: ensures the parent folder exists (`vault.adapter.mkdir`) before writing `jobs.json`.
- **PDF whitespace cleanup & case-insensitive PPTX entry matching**: collapses stray whitespace in extracted PDF text and matches PPTX slide/media entries case-insensitively.
