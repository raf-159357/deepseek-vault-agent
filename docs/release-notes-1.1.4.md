## What's New in 1.1.4 / 1.1.4 社区插件商店合规与可复现构建修复

### Community Plugins Automated Scan & Reproducible Build / 消除自动扫描样式风险并恢复商店收录

- **Resolved `obsidianmd/no-static-styles-assignment` Scanner Risks (`0` remaining) / 彻底清零社区商店扫描样式风险**：
  - Moved FAB progress-ring SVG `stroke-dasharray` and `stroke-dashoffset` assignments in `src/main.ts` to CSS custom properties (`--dsv-ring-dash`, `--dsv-ring-offset`) consumed in `styles.css`.
  - Migrated optical WebGL canvas dimming and custom background photo opacity/blur to CSS classes (`.dsv-bg-gl.is-dimmed`, `.dsv-bg-photo.is-active`, `.has-blur`) + CSS custom properties (`--dsv-photo-opacity`, `--dsv-photo-blur`), also removing 3 unnecessary `!important` rules.
- **Deterministic Reproducible Build / 支持商店门户逐字节构建校验**：
  - Replaced the wall-clock build timestamp in `esbuild.config.mjs` with deterministic `v${pkg.version}` and normalized LF newlines, and committed `package-lock.json` so `community.obsidian.md` can verify `main.js` byte-for-byte.
- **Preserves Full 1.1.3 iPhone & Desktop Experience / 完整保留 1.1.3 真机修复与全部功能**：
  - Keeps iOS WebKit `createSvg` token-by-token class fix, v1.0.6 `48×48` Big Fat Fish FAB with mobile safe-area bounds & auto-recovery, Reading View launch safety, SAG2 local vault retrieval, custom skills, and live ⚙️ appearance drawer.

---

> Verified with `npm run build`, `eslint-plugin-obsidianmd` (`0` errors), all 18 automated test suites, static AST style checks (`0` hits), and Playwright iOS WebKit + desktop E2E verification.
