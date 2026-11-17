# Contributing

## Commit messages

Use Conventional Commits, for example `feat: add playback controls` or `fix(player): handle reconnect`.

Allowed types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `chore`, `ci`, `build`, and `revert`. Use a lowercase type and a nonempty subject without a trailing period. Keep the header within 72 characters. English subjects should start with a lowercase letter and may include acronyms. Body lines have no length limit.

## Local checks

Run `pnpm install` at the repository root to install dependencies and enable Husky. When committing, `commit-msg` validates the commit message and `pre-commit` runs ESLint on staged JS and TS files. Staged player or Playground source files also trigger type checks. Documentation-only commits do not run code type checks.

- `pnpm lint`: check all applicable code.
- `pnpm lint:fix`: automatically fix problems supported by ESLint.
- `pnpm lint:check`: check all applicable code and treat warnings as errors.

The rules follow neoruntime's Airbnb and TypeScript configuration. Generated files, dependencies, generated WASM kernel assets, and historical reports are excluded. Existing code has outstanding lint issues; when you modify affected files, staged checks require those files to comply with the rules.
