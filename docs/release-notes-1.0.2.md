# 1.0.2 — Android 悬浮球点击与误跳旧版语音弹窗彻底修复

### 修复
- **彻底移除大肥鱼悬浮球 550ms 长按跳旧版语音弹窗**：消除 Android WebView 吞 `pointerup` 或轻微长按时误弹出旧版 `VoiceModal` 的问题；新版 AI 指令弹窗底部工具坞已内置语音按钮，现在点击悬浮球 **100% 打开新版 AI 指令**。
- **重写悬浮球指针状态机**：用 `activePointerId` 严格守卫 `pointermove`，移除原生 `click` 兜底中会误拦点击的 `downAt > 700ms` 限制，仅在刚拖动结束 450ms 内防误触。
- **主入口优化**：将新版 AI 指令图标（`sparkles`）置于侧边栏首位。

包含 `1.0.0` / `1.0.1` 的全部功能（Editorial Craft 视觉重构、整套 PPT 官方 Files API + OCR、资料工作台 Notebook Studio、期末复习 / 思维框架提取技能、图片两阶段延迟归档）。

**Bring your own API key** — this release contains no key.
