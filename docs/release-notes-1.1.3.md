## What's New in 1.1.3 / 1.1.3 iPhone 关键崩溃修复

### Critical iOS Safari / WebKit Fix / 根治苹果真机弹窗空白与悬浮球兼容问题

- **Fixes Empty Modal Crash on iPhone (`createSvg` `InvalidCharacterError`) / 根治弹窗打开变空白的真机崩溃**：
  - Fixed `src/ui/icons.ts` passing space-separated class strings to Obsidian's `createSvg()`, which threw `InvalidCharacterError` on iOS WebKit and aborted `AgentModal`, `NotebookModal`, and `AppearanceDrawer` right after the first icon. Classes are now added one token at a time with full `try/catch` safety.
- **Hardened v1.0.6 Big Fat Fish FAB Positioning & Visibility / 大肥鱼悬浮球双写定位与 49 层级加固**：
  - Keeps exact `1.0.6` `48×48` (`object-fit: contain`) appearance & animations while adding CSS variable defaults (`right: var(--dsv-fab-right, 16px); bottom: var(--dsv-fab-bottom, 112px)`), dual `setCssProps` + `setCssStyles` coordinate writes, `z-index: 49` (above all mobile toolbars, strictly below `--layer-modal: 50`), delayed cold-boot layout checks (`500ms` / `1600ms`), and live status feedback on Settings → **Reset position (重置回右下角)**.
- **Cleaner Mobile Top Header / 消除原生 `✕` 与提示文字重叠**：
  - Higher-specificity suppression of Obsidian's native `.modal-close-button` on `.dsv-sheet-modal` and cleaner grabber bar without colliding corner hint text.

---

> Passed `eslint-plugin-obsidianmd` (0 errors), all 18 automated test suites, and strict real-Obsidian `createSvg` E2E mobile + desktop verification.
