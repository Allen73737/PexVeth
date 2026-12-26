# tests

`e2e/` drives the real page in a browser, against the real engine with an in-memory database and one
stand-in model (`e2e/engine.ts`). Run it with `pnpm test:e2e`; the first time, get the browser with
`pnpm exec playwright install chromium`. It uses ports 1421 and 7411, so it can run beside the app.

Unit and component tests live beside the code: `backend/tests` and `*.test.tsx` in `frontend`.
What only the Windows app can do (files, terminals, using the PC) is tested in Rust: `pnpm test:rust`.
