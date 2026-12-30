import { defineConfig } from 'vite-plus'

// The checker's config. admin/ has its own vite.config.ts for its build,
// lint and tests; formatting is set here for the whole repo.
export default defineConfig({
  // The checker has no VITE_* variables. Root .env may be a 1Password named
  // pipe that blocks every read while 1Password is locked.
  envDir: false,
  fmt: {
    trailingComma: 'es5',
    tabWidth: 2,
    semi: false,
    singleQuote: true,
    printWidth: 80,
    sortPackageJson: false,
    ignorePatterns: [
      '.env',
      'admin/.env',
      '.wrangler/**',
      'admin/next-env.d.ts',
      'admin/dist/**',
      'admin/.cloudflare/**',
      // Written by the checker and the admin (ADR 0001), never by hand.
      'state.json',
      'shows.json',
      'platforms.json',
    ],
  },
  // The pre-commit hook (.vite-hooks/pre-commit) fixes what it can in staged files.
  staged: {
    '*': 'vp check --fix',
  },
  lint: {
    // admin/ lints with its own config and tsconfig (pnpm --filter ./admin check).
    ignorePatterns: ['admin/**', '.env'],
    options: { typeAware: true, typeCheck: true },
  },
  test: {
    include: ['src/**/*.test.ts', 'shared/**/*.test.ts'],
  },
})
