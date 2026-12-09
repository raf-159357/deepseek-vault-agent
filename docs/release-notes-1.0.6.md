## 1.0.6

### Highlights
- **Notebook Studio UI rebuilt in Editorial Craft v2**: three clean segmented pill tabs (`Deck` / `Grounded Q&A` / `Studio`), a 2×3 bespoke monochrome SVG icon grid (`Study Guide`, `Briefing`, `FAQ`, `Timeline`, `Mind Map`, `Quiz Cards`) with soft lavender-violet active highlight, grouped source cards, full-modal drag-and-drop for PDF / PPTX / Markdown / TXT / CSV, collapsible `[1][2]` citations, and a sticky `Save as note` + cache-hit footer (Light & Dark themes).
- **Scanned / Exam PDF batch OCR & one-click exam solver**: detects low-text/scanned PDF pages (`< 40` non-whitespace chars), adds batch Vision OCR (`AI 识别全部扫描页`, automatically using `deepseek-flash` on the official endpoint with stop & retry controls) and a one-click `一键识别并解试题` flow.
- **Reliable >12-slide PPTX background chunking**: `NotebookModal` parses PPTX with `skipMedia: true` so large decks with embedded images never hit the 48 MiB / 100 MB media limits; each deck renders as one grouped card with a prominent background queue button + progress bar, and Studio automatically routes oversized (>40k-char) PPTX decks into the background queue.
