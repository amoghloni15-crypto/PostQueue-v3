# Testing Strategy & Verification Matrix — PostQueue V3

## 1. Test Stack
- **Type Checking:** `tsc --noEmit` for both `server/` (`tsconfig.server.json`) and `client/` (`tsconfig.json`)
- **Linting:** ESLint across TypeScript/React files
- **Unit & Integration Tests:** `vitest` + `supertest` against isolated temporary SQLite databases (`data/tmp-test-*`) and mocked Instagram/Cloudinary/Shopify adapters
- **Browser / Visual E2E:** Playwright (chromium stored on `D:\Projects\PostQueue-V3\.pw-browsers`) verifying routes, dark mode, responsive viewports (`1920x1080`, `1366x768`, mobile), layout stability, and zero console errors

> **Safety Rule:** All automated tests strictly use mocked Instagram & Cloudinary adapters. Zero real Reels or DMs are sent during test runs.

---

## 2. Required 62-Scenario Coverage Map

| Range | Domain | Scenarios Covered |
| --- | --- | --- |
| **1–17** | Scheduling & Reliability | 600 unique videos into 600 slots (0 repeats); 30-day 05:30–05:48 & 22:30–22:48 IST schedule (20/day); midnight rollover; UTC↔IST conversion; month & year rollover; insufficient inventory warning; duplicate batch prevention; transaction rollback on failure; paused profile skip; server restart recovery (`publishing_started_at`); uncertain `media_publish` reconciliation |
| **18–28** | Instagram OAuth & Accounts | OAuth callback success; user cancellation; invalid state; expired session; token exchange failure; token refresh; revoked token detection; missing permissions; account reconnection; multi-account isolation; cross-account credential non-leakage |
| **29–50** | Automation Engine | Keyword matching (`TRIM`, `trim`, `TRIM ❤️`, unrelated, multiple); webhook deduplication; repeated comments on same vs different Reels; private reply success vs failure (no false public claim); quick reply interaction vs external `web_url` click only; no response; 24h window expiry during delay; `STOP` opt-out; human takeover pause; paused automation; multi-product branching; early webhook before media association completes; worker restart cursor persistence; uncertain send reconciliation; deterministic competing rule priority |
| **51–62** | UI & Interactions | All routes reachable; no dead buttons; working dropdowns; no hover flicker/CLS; dark mode; mobile layout; inline validation errors; empty states; loading/error states; account switcher state refresh; Flow Builder save & reload |
