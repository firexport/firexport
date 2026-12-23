import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { WxtVitest } from 'wxt/testing/vitest-plugin'
import { DEV_SERVER_PORT } from './scripts/dev-paths.mjs'

// Keeps tests that draw dates as text from depending on the machine's time zone. US time zones even print differently,
// by name (`PDT`).
process.env.TZ = 'UTC'

export default defineConfig({
  // WxtVitest does not set envPrefix — that lives in WXT's vite *builder*, which vitest
  // never invokes. Without this, import.meta.env.WXT_* is undefined in tests.
  // Prefer vi.stubEnv() in a test; never snapshot a payload built from a real token.
  envPrefix: ['VITE_', 'WXT_'],

  // The same name as the define in wxt.config.ts. For the unofficial side, test/officialBuild.test.ts swaps out
  // utils/officialBuild.
  define: { __FIREXPORT_OFFICIAL__: 'true' },

  plugins: [
    // Required: WxtVitest never reads wxt.config.ts's `vite` key, so the React plugin
    // that @wxt-dev/module-react normally injects is absent here.
    react(),
    // An explicit strict port stops registerWxt('serve') from probing localhost:3000-3010.
    // Same port as wxt.config.ts, so tests see the dev server `pnpm dev` runs.
    WxtVitest({ dev: { server: { port: DEV_SERVER_PORT, strictPort: true } } }),
  ],

  test: {
    environment: 'node',
    // Keeps tests that click a link from really loading that page (firexport.dev).
    environmentOptions: { happyDOM: { settings: { navigation: { disableChildPageNavigation: true } } } },
    globals: false,
    // Vitest 4's default exclude covers only node_modules and .git. .wxt/chrome-data is a
    // ~270MB Chrome profile, .dev-profile is the live one `pnpm dev` writes to, and .output
    // holds every build and release zip — never scan them. .claude/worktrees holds whole
    // checkouts that Claude Code sessions create inside the repo; their test/ copies import
    // their own sources and fail here in bulk while the real test/ is green.
    exclude: ['**/node_modules/**', '**/.git/**', '.output/**', '.wxt/**', '.dev-profile/**', '.claude/**'],
    setupFiles: ['./test/setup.ts'],
    restoreMocks: true,
    testTimeout: 30_000,
    // Keeps a real token from changing test results. A clone without `.env` and CI run with the same value.
    env: { WXT_MIXPANEL_PROJECT_TOKEN: 'TEST-TOKEN' },
  },
})
