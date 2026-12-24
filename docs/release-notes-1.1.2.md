## What's New in 1.1.2 / 1.1.2 移动端兼容修复与稳定加固

### Hotfix & Mobile Compatibility / iPhone 与安卓真机修复

- **Restores Exact v1.0.6 Big Fat Fish FAB + Safe-Area Auto-Recovery / 悬浮球完全延续 1.0.6 尺寸动效并根治消失与卡顶**：
  - Restores the exact `1.0.6` `48×48` (`object-fit: contain`) FAB icon appearance and classic breathing/walking/tap/landing animations.
  - Adds safe-area coordinate clamping (`minRight: 12px`, `minBottom: 96px` above the mobile bottom bar, `maxBottom` clearing the top status bar / Dynamic Island) and **automatic self-healing** on launch so any previously trapped top-edge coordinates immediately snap back to bottom-right (`16px, 112px`).
  - Inserts the FAB cleanly before any open `.modal-container` (so enabling the plugin in Settings never overlaps the Settings title), and auto-verifies DOM attachment & safe coordinates on `layout-change`, `active-leaf-change`, `resize`, and `visibilitychange` so returning to normal note pages always keeps it visible.
  - Adds a **Reset position (重置回右下角)** button and **Gentle walk (悬浮球小步走动)** toggle in Settings.
- **Fixes Reading View Launch Crash / 修复阅读视图下点不开弹窗的崩溃**：
  - Guards `view.editor` in `buildContext()` so tapping the FAB or running commands from Reading View, non-editor panes, or empty workspaces always opens cleanly.
- **Zero-Overhead Default Rendering & Faster Mobile Startup / 零负担按需 WebGL 与无卡顿冷启动**：
  - Default `静谧纸墨 (Washi)` theme allocates zero WebGL contexts and runs zero idle RAF ticks; WebGL activates on demand only when selecting dynamic optical themes (`窗边树影 / 窗前微雨 / 晴光水影 / 丝绸流光`), wrapped with defensive `try/catch` fallbacks.
  - Defers cold-start SAG2 vault scan by 600ms so app launch and plugin enable never block mobile UI.
- **Header & Sticky Footer Polish / 细节修复**：
  - Fixes `学习资料 AI 分析` header subtitle truncation on narrow phones and aligns the sticky footer flush on both Mobile and Desktop.

---

> Passed `eslint-plugin-obsidianmd` (0 errors), all 18 automated test suites, and end-to-end mobile/desktop Chromium verification.
