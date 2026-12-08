# Changelog

All notable changes to SpendWise are documented here.

## 1.1.0 — 2026-12-08

### Performance & Architecture

- Cut static entry JavaScript by 64% (1,033 → 373 KiB) by loading Chart.js, PDF, and spreadsheet chunks on demand.
- Added Dexie schema v5 indexes for category and date (`[categoryId+date]`) and tags (`*tags`), database-level pagination at 200 rows per page, and indexed duplicate matching.
- Consolidated analytics and comparison calculations into single-pass queries with caches invalidated on commit. Bounded Gmail sync concurrency and debounced atomic local backups.

### Financial Accuracy & Data Integrity

- Calculate with integer cents and format amounts through `Intl.NumberFormat` with explicit expense signs. Corrected comparison percentages for negative balances.
- Fixed card-email parsing and deduplication across Gmail and statement imports. Revalidate categories at import commit and sanitize spreadsheet exports against formula injection.
- Added weekly and monthly budget periods with spending projections.

### UX, Accessibility & Features

- Added CSV import and support for reimporting SpendWise XLSX exports, with filterable and paginated previews that show proposed changes.
- Added bulk categorization and deletion, undo for individual deletions, and mobile Quick Add and theme controls.
- Use modifier shortcuts by default for WCAG 2.1.4 (`Alt+N`, `Alt+/`, and `Alt+1` through `Alt+8`), with a persistent opt-in for single-key shortcuts.
- Improved light-mode contrast to at least 6.2:1 for danger text and 3:1 for control borders. Added accessible chart data tables and monochrome print styles.
- Wrapped long text in multi-page Reports PDFs and corrected the “Net Cash Flow” label.

### Security & Privacy

- Recorded zero known vulnerabilities in the production dependency audit. Updated DOMPurify to 3.5.1, updated Vite, Vitest 5, and Happy DOM 21, and moved CI to Node.js 22.
- Made the privacy gate fail closed and enforce GitHub `noreply` metadata.

## 1.0.1 — 2026-07-10

### Privacy

- Add versioned commit and push hooks that block real e-mail addresses in staged files, commit
  trees, messages, and annotated tags.
- Require effective author, committer, and tagger metadata to use GitHub `noreply` addresses.
- Redact rejected addresses from privacy-gate output so logs cannot leak them.

## 1.0.0 — 2026-07-10

First formal public release.

### Added

- Versioned, validated JSON backup restore with atomic IndexedDB replacement.
- URL-addressable navigation with reload and browser-history support.
- Playwright coverage for desktop, mobile, accessibility, CSP, restore, and PWA offline behavior.
- Shared accessible native dialog system and bounded 200-row ledger pagination.
- Gmail pagination, retry, expiry, partial-failure, and duplicate-safety handling.

### Improved

- Financial validation, import/update atomicity, analytics correctness, and async error states.
- Responsive navigation, keyboard focus, chart alternatives, contrast, and touch targets.
- Production CSP, GitHub Pages CI gates, PWA assets, and dependency verification.

### Privacy

- Uses synthetic `example.com` identities and `EXAMPLE_*` transaction fixtures.
- Keeps optional Gmail access tokens in session storage and exposes no analytics or telemetry.
