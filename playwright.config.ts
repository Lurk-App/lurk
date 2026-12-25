import { defineConfig } from '@playwright/test';

// The tour drives the built app (`npm run tour` builds it first) with real clicks and keeps
// screenshots per system in tour/out/<platform>/. GitHub sets CI: its log is public, so there the tour's own
// reporter writes it, without anything a page said; the details go into the run's artifact.
export default defineConfig({
  testDir: 'tour',
  timeout: 60_000,
  workers: 1,
  outputDir: 'test-results',
  reporter: process.env['CI'] ? [['./tour/publicLog.ts'], ['json', { outputFile: 'test-results/tour.json' }]] : 'list',
});
