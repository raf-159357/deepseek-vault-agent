## 1.0.4

### Fixes (Mobile Notebook Studio)
- **Fixed mobile file picker returning empty on Android WebView**: Switched `NotebookModal` local file picking to the body-mounted `dsv-file-input` pattern proven on iOS/Android, removed the `.md` extension `accept` filter on mobile that broke Android's `onShowFileChooser`, and added extension + MIME + ZIP/PDF magic-byte detection (`WholePptModal` hardened as well).
- **Direct Vault PPTX / PDF picker**: The Notebook Studio vault picker now discovers and reads `.pptx`, `.pdf`, `.md`, `.txt`, and `.csv` files directly from the vault via `vault.readBinary()`, bypassing mobile WebView file-picker quirks completely.
- **Fixed "Add current note" on mobile**: Captures the active note before opening `NotebookModal` (including when launched from `AgentModal`) with multi-level fallback (`getActiveFile` → `initialFile` → most recent leaf → last open files) and immediate inline status feedback.
- **Android modal visibility safeguard**: Applied `revealModal()` and `.dsv-studio-modal.dsv-nofx` to `NotebookModal` and `WholePptModal`.

### Notices
- Added MIT attribution and license text in `THIRD-PARTY-NOTICES.md` and READMEs acknowledging [alchaincyf/nuwa-skill](https://github.com/alchaincyf/nuwa-skill) as inspiration for the lightweight Thinking Framework Extraction skill, and updated the English setting description accordingly.
