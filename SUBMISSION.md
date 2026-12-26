# Marketplace submission sheet / 上架提交材料

Everything needed to submit version **1.1.4**

- **Community Plugins Scanner Compliance & Reproducible Build**:
  - Eliminates both `obsidianmd/no-static-styles-assignment` findings flagged by the `community.obsidian.md` automated scanner by driving the FAB progress ring's `stroke-dasharray` / `stroke-dashoffset` (`src/main.ts`) via CSS custom properties (`--dsv-ring-dash`, `--dsv-ring-offset`) in `styles.css`.
  - Migrates optical background dimming and custom background opacity/blur to CSS classes (`.dsv-bg-gl.is-dimmed`, `.dsv-bg-photo.is-active`, `.has-blur`) and CSS custom properties (`--dsv-photo-opacity`, `--dsv-photo-blur`), removing 3 unnecessary `!important` overrides in `styles.css`.
  - Makes `esbuild.config.mjs` produce a deterministic byte-for-byte reproducible `main.js` (version banner instead of wall-clock timestamp + normalized LF newlines) and includes `package-lock.json` so Obsidian Portal build verification can validate the build cleanly.
- **Includes all 1.1.0–1.1.3 fixes & features**: Critical iPhone Safari/WebKit `createSvg` fix, v1.0.6-style Big Fat Fish FAB with dual positioning & safe-area bounds recovery, SAG2 local vault pre-indexing & 0-token multi-hop DPP retrieval, DeepSeek web-research custom skill builder, NotebookLM grounded Q&A, and live in-modal ⚙️ appearance drawer.
- Passes `eslint-plugin-obsidianmd` (0 errors), all 18 test suites, and Playwright iOS WebKit + desktop E2E verification.

**1.1.3**

- **Critical iPhone Safari/WebKit Hotfix**:
  - Fixes a real-device iOS Safari/WebKit `InvalidCharacterError` where passing space-separated class strings to `createSvg()` aborted `AgentModal`, `NotebookModal`, and `AppearanceDrawer` rendering mid-open (leaving an empty modal shell). SVG classes are now applied token-by-token via `classList.add()` with error boundaries.
  - Hardens the v1.0.6-style Big Fat Fish FAB with CSS variable defaults (`right: var(--dsv-fab-right, 16px); bottom: var(--dsv-fab-bottom, 112px)`), dual `setCssProps` + `setCssStyles` positioning, `z-index: 49` (above mobile toolbars, strictly below `--layer-modal: 50`), delayed mobile layout checks, and diagnostic feedback on the Settings **Reset position** button.
  - Hides Obsidian's native mobile `.modal-close-button` cleanly with higher specificity and removes colliding grabber corner hint text.
- **Includes all 1.1.0–1.1.2 features**: SAG2 local vault pre-indexing & 0-token multi-hop DPP retrieval, DeepSeek web-research custom skill builder, NotebookLM grounded Q&A with `[1][2]` drawers, live in-modal ⚙️ appearance drawer, and on-demand WebGL.
- Passes `eslint-plugin-obsidianmd` (0 errors), all 18 test suites, and strict Obsidian `createSvg` E2E verification.

**1.1.2**

- **Mobile Compatibility & v1.0.6 FAB Restoration Hotfix**:
  - Restores exact v1.0.6 Big Fat Fish FAB sizing (`48×48`, `object-fit: contain`) and classic animations while adding mobile safe-area bounds clamping & automatic recovery (prevents the FAB from getting trapped near the top status bar / Dynamic Island or disappearing after switching from Settings back to normal notes), inserts the FAB cleanly behind open modals, and adds a **Reset position** button plus **Gentle walk** toggle in Settings.
  - Fixes a Reading View launch crash in `buildContext()` when `view.editor` is unavailable, adds defensive error boundaries around visual atmosphere layers, defers cold-start SAG2 indexing by 600ms so startup never blocks mobile UI, switches WebGL optical shaders to zero-overhead on-demand activation (0 WebGL / 0 idle RAF on default `Washi` theme), and fixes mobile header subtitle truncation + sticky footer alignment.
- **Includes all 1.1.0–1.1.1 features**: SAG2 zero-dependency local vault pre-indexing & 0-token multi-hop DPP retrieval, DeepSeek web-research custom skill builder, NotebookLM grounded Q&A with clickable `[1][2]` citation drawers, and live in-modal ⚙️ appearance drawer.
- Passes `eslint-plugin-obsidianmd` with 0 errors, all 18 automated test suites, and headless mobile/desktop E2E verification.

**1.1.1**

- **Full Desktop & Mobile Visual UI Overhaul + Live In-Modal Appearance Drawer**: Brings the complete visual & ergonomics polish into both Desktop and Mobile modals — unified rounded glass sheet framing (hiding Obsidian's redundant top-right close button), single-row header with circular-badge droplet skill switcher, `SAG2 · N` emerald status pill, ⚙️ **Live Appearance Drawer** (instant Lucide / Phosphor Duotone icon pack switch, local custom photo upload with live 10%–88% opacity & 0–12px blur sliders, 5 lightweight 30fps/0.5x WebGL optical shaders with CSS fallback, Linear skylight / Apple breathing composer glow, tactile press feels without bounce-drop, and safe-area close placement), unified top `AI Command | Study Material AI Analysis` segmented switcher, floating 3-metric SAG2 pre-search drawer with quick abbreviation samples, enriched Studio 2×3 cards with descriptions & semantic icon badges, and Big Fat Fish primary CTA button.
- **Includes all 1.1.0 SAG2 & Custom Skill upgrades**: Zero-dependency local vault pre-indexing (`sag2-index.json`), 0-Token abbreviation expansion + BM25 + 2-hop + DPP deduplication, deterministic vault map prefix for higher DeepSeek Prompt Cache hit rates, DeepSeek web-research custom skill builder, and NotebookLM-style grounded Q&A with clickable `[1][2]` source excerpt drawers.
- Passes `eslint-plugin-obsidianmd` with 0 errors and all 18 test suites.

**1.1.0**

- **SAG2 Zero-Dependency Local Vault Pre-Indexing & Cache Optimization**: Automatically scans and incrementally indexes vault Markdown notes (`sag2-index.json`, live create/modify/rename/delete watchers) on iPhone, Android, and desktop with zero external API cost. Adds `rag_search_vault` and upgrades `search_notes` with abbreviation/synonym expansion (built-in + custom rules), BM25 + 2-hop expansion + greedy DPP deduplication under a sentence-safe character budget, plus a deterministic lexicographical vault map prefix to boost DeepSeek Prompt Cache hit rates and sharply reduce token consumption.
- **Custom Learning Skills + DeepSeek Web-Research Skill Builder**: Keeps all six built-in skills (`Study`, `Exam Review`, `Paper`, `Journal`, `Thinking Framework`, `Free`) and lets users create, edit, and delete custom skills — or describe a study goal and let DeepSeek search the web to auto-generate a structured skill template.
- **NotebookLM-Style Grounded Q&A & Actionable Empty States**: Upgrades Grounded Q&A with a **SAG2 Vault Linkage** toggle, multi-turn thread history, clickable `[1][2]` citation pills that expand inline source excerpts, and follow-up chips; replaces bare empty space with a clickable **Study Material AI Analysis** workspace and smart deck suggestions.
- **Mobile Ergonomics, Safe-Area Swipe Sheet & Appearance Controls**: Adds a safe-area top grabber drawer (avoids phone top-right Control Center gestures, drag down to close, customizable close placement), top-level non-overlapping droplet skill menu, full-coverage mascot FAB preserving proven iOS/Android tap/drag handling, selectable open-source icon packs (`Lucide` ISC / `Phosphor Duotone` MIT), user-uploaded custom background photos (no bundled presets) with opacity & blur sliders, procedural optical backgrounds, ambient lighting, and subtle tactile press feedback.
- Passes `eslint-plugin-obsidianmd` with 0 errors and all 18 test suites (including 11 new SAG2 & custom skill assertions).

**1.0.6**

- **Notebook Studio UI rebuilt in Editorial Craft v2**: three segmented pill tabs (`Deck` / `Grounded Q&A` / `Studio`), 2×3 bespoke monochrome SVG card grid, full-modal drag-and-drop, grouped source cards, and sticky `Save as note` + cache-hit footer (Light & Dark themes).
- **Scanned / Exam PDF batch OCR & one-click exam solver**: detects low-text/scanned PDF pages, runs batch Vision OCR with stop/retry (auto-selecting `deepseek-flash` on the official endpoint), and connects directly to the exam-solving workflow.
- **Reliable >12-slide PPTX background chunking**: `skipMedia: true` prevents embedded-image memory/expansion crashes, each deck displays a single grouped card with a progress bar, and Studio auto-routes oversized (>40k-char) PPTX decks into the background queue.
- Includes all **1.0.5** parser, prompt, background snapshot directory creation, and Thinking Framework DOI expert-review improvements.

**0.7.2**

- Cache work that goes beyond "we put the static part first": the note being edited now lives in its own message so repeated edits of the same note hit cache from the second pass; duplicate reads inside one run are answered with a pointer instead of the text; tool output is capped at 9k characters keeping the tail, because it is re-sent on every later step.
- Settings show a running tally (requests, cache hit rate of all input, spent, saved) with a reset.
- Interface rework: the dialogs now use one accent colour, one hairline and one grey surface, all driven by the active theme's variables. No gradients, no glow, no coloured pills — it should read as part of Obsidian, not as a chat overlay.

**0.5.0**

- Photos: camera / photo library in both dialogs, up to 4 images, downscaled to 1400 px before upload. Vision runs on `deepseek-flash`; requests with an image switch to it automatically when another model is selected.
- Long tasks: 8 steps by default (cap 24, was 12), 24 queued writes, 8-minute wall clock, and a **Keep going** button that resumes the same conversation instead of restarting.
- The confirmation queue is persisted under the plugin folder, so an app kill on the phone no longer loses prepared edits.
- Cache-friendly prompt layout: the system prompt and tool schemas are byte-identical between runs (variable context moved into the user message), history is append-only, and each answer reports cache hit rate plus estimated cost.

**0.4.0**

- Bilingual interface (English / Chinese), following the app language, overridable in settings.
- Floating button on mobile: tap for an AI instruction, long-press for a voice note, draggable.
- Model replies follow the language of the instruction.

**0.7.2** at <https://community.obsidian.md>.
上一版（0.7.1）已通过门户进目录，这次发布 0.7.2 只改版本号与变更说明，门户里点 **Check for updates** 即可。

---

## 1. Store description / 商店简介

This is the `description` field in `manifest.json` — it is what users see in the plugin browser.
门户里显示的简介就是 `manifest.json` 的 `description`，别在门户里另写一份。

**EN (143 chars, ends with a period, does not contain "obsidian")**

> Speak or type — DeepSeek plans, searches the web, reads links, and writes notes or folders in your vault. Bring your own key; runs on iPhone.

**中文对照（仅供人读，门户只收英文）**

> 说一句或打一句 —— DeepSeek 自己规划、联网查、读链接，然后在你的库里写笔记、建文件夹。自带 API Key，iPhone 上也能用。

Rules this satisfies: ≤ 250 characters, sentence case, ends with a period, the word "obsidian" is not used (required by the portal).

---

## 2. Portal fields / 门户要填的字段

| Field | Value |
| --- | --- |
| Repository | `raf-159357/deepseek-vault-agent` |
| Release / tag | `0.7.2` (no `v` prefix) |
| Release assets | `main.js`, `manifest.json`, `styles.css` only |
| Plugin ID | `deepseek-vault-agent` |
| Min app version | `1.7.2` |
| Desktop only | No — `isDesktopOnly: false` |
| Categories | 按门户给出的分类勾选（建议 AI、搜索、笔记；以门户实际列表为准） |
| License | MIT |
| Payment | **Optional payment** (the plugin is free; the user pays DeepSeek for their own API usage) |

---

## 3. Notes for the reviewer / 给审核员的话

**EN**

> **What it does.** A voice-first AI agent for a vault. The user records or types an instruction; the plugin calls DeepSeek's chat completions API with function-calling tools that read and write vault files, search the web, and fetch a URL. Read tools execute immediately; every write is queued and executed only after the user presses "Run these actions".
>
> **No bundled credentials.** The plugin ships with an empty API key. Until the user pastes their own key in settings, every action stops with a readable message and a button that opens the settings tab. To evaluate the code without a key, open Settings → DeepSeek Vault Agent: the tab renders fully, and "Test connection" reports `还没有填写 DeepSeek API Key` (no key yet) rather than failing silently.
>
> **Network.** One host only: the user's configured base URL, default `https://api.deepseek.com`. Endpoints used: `/chat/completions` (OpenAI-compatible, with tools), `/tools/search`, `/tools/fetch`, `/tools/asr` (audio transcription). No other requests, no telemetry, no analytics, no remote config.
>
> **File access.** Uses the public `Vault` / `FileManager` / `MetadataCache` APIs only. Paths are validated: no `..`, no absolute paths, no dot-folders (`.obsidian`, `.git`, `.trash`), no `node_modules`. Deleting is off by default; when on, it calls `FileManager.trashFile()` (the user's own trash preference), never a hard delete.
>
> **Photo attachments.** Since 0.7.0 there is one more write path, and it is never the model that triggers it: when the user presses "Use this" on a framed photo with *Also save into the note* ticked, the plugin calls `FileManager.getAvailablePathForAttachment()` (so the user's own attachment folder setting decides the location) and `Vault.createBinary()` to store one JPEG, then inserts `![[path]]` at the cursor. No other binary is ever created, and no image is written unless the user confirms the crop.
>
> **Language.** UI strings are English or Chinese depending on Obsidian's language setting (overridable per plugin). The model is instructed to answer in the language of the instruction.
>
> **Mobile.** `isDesktopOnly: false` and no Node/Electron APIs are used. Audio is captured with `getUserMedia` + `AudioContext` + `ScriptProcessorNode` and encoded to 16-bit PCM WAV in JS (MediaRecorder is not used, because iOS gives it mp4/aac, which the ASR endpoint rejects). Settings and dialogs are laid out for narrow screens.
>
> **Clipboard.** Write-only, and only after the user presses "Copy reply": `navigator.clipboard.writeText(reply)`. The plugin never reads the clipboard and never watches for clipboard changes.
>
> **Vault enumeration.** `getFiles()` / `getMarkdownFiles()` are used to list candidate notes for the model's `search` and `list` tools — the agent has to know what exists before it can work on it. No path is read until one of those tools asks for a specific file, and every read goes through the path validation above.
>
> **Review status.** `eslint` with `eslint-plugin-obsidianmd` reports 0 errors. Five warnings remain and are expected: four are `no-deprecated` on `ScriptProcessorNode` (the recording path, no AudioWorklet equivalent available across the Obsidian WebViews), one is `prefer-setting-definitions` (the declarative settings API from 1.13 is additive; the plugin supports 1.7.2 and keeps the classic tab for compatibility).

**中文**

> **它做什么。** 库里的语音优先 AI 助手。用户录音或打字给一句指令，插件带着函数调用工具去请求 DeepSeek 的 chat completions：工具能读笔记、写笔记、搜库、联网搜索、读网页。读类工具直接执行；所有写操作进队列，用户点「执行这些操作」才真正落盘。
>
> **不内置任何密钥。** 插件出厂 API Key 为空。用户没填之前，所有操作都会停下来给一句可读提示，并给一个直接跳到设置页的按钮。没有 key 也能审代码：打开 设置 → DeepSeek Vault Agent，整个设置页能正常渲染，「测试连接」会明确报 `还没有填写 DeepSeek API Key`，不会静默失败。
>
> **联网。** 只连一个主机：用户配置的 Base URL，默认 `https://api.deepseek.com`。用到的接口：`/chat/completions`（OpenAI 兼容，带 tools）、`/tools/search`、`/tools/fetch`、`/tools/asr`（语音转写）。没有其他请求，没有遥测、统计或远程配置。
>
> **文件访问。** 只用 `Vault` / `FileManager` / `MetadataCache` 公开 API。路径做校验：拒绝 `..`、绝对路径、点目录（`.obsidian`、`.git`、`.trash`）、`node_modules`。删除默认关闭；开启后走 `FileManager.trashFile()`（尊重用户自己的删除偏好），绝不硬删除。
>
> **照片附件。** 0.7.0 多了一条写入路径，而且这条路径永远不会由模型触发：用户在框选层点「用这块」、并且勾着「同时存进笔记」时，插件用 `FileManager.getAvailablePathForAttachment()`（落点由用户自己的附件目录设置决定）和 `Vault.createBinary()` 存一张 JPEG，然后在光标处插入 `![[路径]]`。除此之外不创建任何二进制文件，不确认框选就不会写图。
>
> **语言。** 界面文案按 Obsidian 的语言设置走中英两套（插件里可单独指定）；模型被要求用用户指令的语言回答。
>
> **手机。** `isDesktopOnly: false`，不使用 Node/Electron 专有 API；录音是 `getUserMedia` + `AudioContext` + `ScriptProcessorNode`，在 JS 里自己编 16-bit PCM WAV（不用 MediaRecorder，因为 iOS 上它只给 mp4/aac，转写接口不收）；弹窗和设置页按窄屏排版。
>
> **剪贴板。** 只写不读，且只在用户点「复制回答」时写一次：`navigator.clipboard.writeText(reply)`。插件不读剪贴板，也不监听剪贴板变化。
>
> **枚举库文件。** `getFiles()` / `getMarkdownFiles()` 用来给模型的 `search`、`list` 工具列出候选笔记 —— 助手得先知道库里有什么才能干活。具体文件内容要等某个工具点名读取，每次读取都过上面那套路径校验。
>
> **审核状态。** 用 `eslint-plugin-obsidianmd` 跑 `eslint`：0 errors。剩余 5 条 warning 是预期内的：4 条是 `ScriptProcessorNode` 的 `no-deprecated`（录音链路，Obsidian 各平台 WebView 上还没有等价的 AudioWorklet 方案），1 条是 `prefer-setting-definitions`（1.13 才有的声明式设置 API，本插件要兼容 1.7.2，所以保留经典设置页）。

---

## 4. Changelog for this submission / 本次提交的变更

**0.7.2**

- **Follow-up turns.** The dialog used to end each run with nothing but *Copy answer*: sending another line started a brand new conversation, so the previous answer, the notes it read and the pages it searched were all gone. Typing now continues the same thread — the previous turn's question and answer stay in context, and every reply offers **Ask a follow-up** next to *Copy*. A *New chat* control in the header starts over when you want to.
- **Nothing is thrown away after applying.** Running the queued writes used to clear the conversation; it no longer does, and the model is told the actions landed so it will not prepare them again.
- **The thread survives closing the dialog** (until Obsidian restarts). Reopening it picks the conversation up and says what turn it is on.
- **History cap.** A long thread keeps the system prompt plus the last 48 messages, cutting at a turn boundary so a tool result is never left without its call.
- **Images can now actually be referenced.** A photo taken or picked was saved into the vault, but the model was never told where — so when it wrote the note it could only say "here is an image" instead of embedding it. The path is now passed with the turn (`![[…]]` included), and `write_note` says to embed rather than describe.
- Photos are saved even when no note is open (previously the file was never written, so there was nothing to reference); re-framing a photo overwrites the same file, so the embed and what the model sees stay the same image.
- Tool results and images now stay consistent across follow-up turns: read de-duplication resets each turn, and a conversation that started with a photo keeps using the vision model.

**0.7.1**

- Store description now leads with what the plugin is for: `Phone-first DeepSeek agent for your vault: speak or type and it searches, reads links, and writes notes. Bring your own key; works on iPhone.` (141 characters, no "obsidian", ends with a period.)
- README rewritten around the gap it fills — most AI plugins in this ecosystem assume a desktop with a local process or bridge, which cannot work on iOS. Both READMEs now say plainly what phone-first means, compare the cost shape against subscriptions, and list the contact routes.
- `llms.txt` added, so an agent that is asked about the repo can summarise it accurately instead of guessing: requirements, install, cost, and the limits it does not have.
- No code changes in this release.

**0.7.0**

- Framing after capture: a photo is not sent straight to the model any more. A crop layer opens first — drag the four corners or the frame itself — and only what is inside the frame is uploaded. Built for the classroom case: photograph the projector, keep the slide, drop the room.
- A `16:9` button snaps the frame to slide proportions in one tap.
- *Also save into the note* stores the cropped JPEG through `getAvailablePathForAttachment()` + `createBinary()` and inserts `![[…]]` at the cursor. Off with one tap, remembered afterwards.
- Tapping a thumbnail reopens the frame against the untouched original, so re-cropping does not lose quality.
- Two new settings (crop after capture, save the framed photo) under a new **Photos** heading.

**0.6.0**

- Cache work that goes beyond "we put the static part first": the note being edited now lives in its own message so repeated edits of the same note hit cache from the second pass; duplicate reads inside one run are answered with a pointer instead of the text; tool output is capped at 9k characters keeping the tail, because it is re-sent on every later step.
- Settings show a running tally (requests, cache hit rate of all input, spent, saved) with a reset.
- Interface rework: the dialogs now use one accent colour, one hairline and one grey surface, all driven by the active theme's variables. No gradients, no glow, no coloured pills — it should read as part of Obsidian, not as a chat overlay.

**0.5.0**

- Photos: camera / photo library in both dialogs, up to 4 images, downscaled to 1400 px before upload. Vision runs on `deepseek-flash`; requests with an image switch to it automatically when another model is selected.
- Long tasks: 8 steps by default (cap 24, was 12), 24 queued writes, 8-minute wall clock, and a **Keep going** button that resumes the same conversation instead of restarting.
- The confirmation queue is persisted under the plugin folder, so an app kill on the phone no longer loses prepared edits.
- Cache-friendly prompt layout: the system prompt and tool schemas are byte-identical between runs (variable context moved into the user message), history is append-only, and each answer reports cache hit rate plus estimated cost.

**0.4.0**

- Bilingual interface (English / Chinese), following the app language, overridable in settings.
- Floating button on mobile: tap for an AI instruction, long-press for a voice note, draggable.
- Model replies follow the language of the instruction.

**0.3.2**

- Deletion now goes through `app.fileManager.trashFile()`, so it follows the user's own trash preference.
- `extractFrontmatter` annotated explicitly; no `any` left on that path.
- Agent dialog stays open after a write, so the next instruction can be issued without reopening.
- Model replies follow the language of the instruction instead of always answering in Chinese.

**0.3.1**

- Settings headings via `new Setting(el).setName(...).setHeading()`.
- `element.style.*` → `setCssProps`; timers via `window.*`.
- `src/json.ts`: every API response narrowed from `unknown`.
- `minAppVersion` raised to 1.7.2.

---

## 5. Not built yet — do not claim these / 还没做，别在说明里承诺

No background jobs, no email inbox, no streaming, no chat memory, no semantic search, per-tool prompts. The English UI exists but is a translation of Chinese-first copy. Vision requires `deepseek-flash`; a photo request silently switches to it. Details and workarounds are in the "Status" section of both READMEs.

---

## 6. Shipping 0.6.0 / 怎么把 0.6.0 发上去

The portal has no "cancel review" button, and you do not need one. A version is published by making a GitHub **Release**; the portal scans the newest release and the old result is replaced.

门户没有「取消审核」，也不需要取消。版本是靠 GitHub 的 **Release** 发布的：发了新 Release，门户会去扫最新的那个，旧结果自动被替换。

### 6.1 Release on GitHub / 在 GitHub 发版

Either run the script (needs a fine-grained token with Contents: read and write on this repo only):

```bash
node scripts/release.mjs <token>
```

Or do it by hand at <https://github.com/raf-159357/deepseek-vault-agent/releases/new>:

| Field | Value |
| --- | --- |
| Tag | `0.7.2` — no `v`, must equal `manifest.json` `version` |
| Target | `main` |
| Title | `0.7.2` |
| Assets | exactly these three, names unchanged: `main.js`, `manifest.json`, `styles.css` |

Anything else attached to the release (source zips are added automatically) is ignored, but do not attach a second `main.js`.

### 6.2 Then on the portal / 然后回门户

1. Open the plugin page → **Check for updates** (top right of Reviews). This re-runs the scan against the newest release; the header should switch from `0.3.1` to `0.7.2`.
2. Nothing else to submit. The listing text comes from `manifest.json`; the categories and payment choice were already set on the first submission.
3. Only **Error** blocks a release. **Recommendation** and **Warning** do not — the three entries currently shown (release attestation, vault enumeration, clipboard) are all Recommendations, and two of them are answered in section 3 above.
4. Do not press **Archive** in the `…` menu: that takes the plugin off the list and the whole submission has to start over.
