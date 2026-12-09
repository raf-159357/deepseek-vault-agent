## 1.0.5

### Changes
- **Whole-PPT study notes now use a dedicated courseware prompt**: upgraded from "extract key points only" to a professional courseware-organising assistant that produces structured notes ready to paste into Obsidian. Each point keeps its slide page reference (e.g. P.14), and the output must cover core concepts, key mechanisms/numbers and common pitfalls. Images that were not OCR'd are marked "contains figure — verify" instead of being guessed. A 429 or 5xx response now waits 2.5 s and retries once, so a long mobile job is less likely to fail as a whole.
- **Notebook Studio prompt relaxed from "only the source" to "prefer the source"**: added an explicit question-answering path. When the material itself is a quiz, exercise or case question and the user asks for answers, the model first restores the question text with its source number, then answers and explains each item using subject knowledge, labelling the reasoning as "reference analysis" so original text and derived answers stay distinguishable. Citation rules narrowed accordingly: only points and question stems quoted from the source must carry a number.
- **Thinking Framework Extraction gained a paper/DOI expert-review path**: when the user supplies a DOI, article link or note and wants an authoritative review, the model identifies the sub-field, proposes 2–3 candidate scholars and waits for the user to pick one, then researches that scholar's first-hand public material into `思维顾问/{专家名}-视角.md` and reviews the original work against that lens.

### Fixes
- **Background job snapshot could fail to write**: the target directory is now created first (`vault.adapter.mkdir`) so the first write no longer fails when the plugin folder does not exist yet.
- **PDF text extraction left stray whitespace**: trailing spaces and runs of three or more blank lines are collapsed before the text is sent to the model.
- **PPTX parsing is tolerant of mixed-case entry names**: slide and media paths now match case-insensitively, and a new `skipMedia` option lets callers read the text structure without decoding images.
