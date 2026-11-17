# Changelog

This file records notable changes to the player library. The version in `package.json` is authoritative.

## Unreleased

- Rename the workspace package from `player` to `@camthink/player`; update imports and workspace dependencies.

- Breaking: rename `CKPlayer` and the `CK`-prefixed public types and framework hooks to `CTPlayer` and the `CT` prefix. Update existing imports (for example, `useCKPlayer` to `useCTPlayer`).

- Pace timestamped WASM video frames according to the selected jitter buffer.
- Add optional timestamp-based audio-clock synchronization for live WASM playback.
- Use automatic stream format detection when no adapter is specified.
- Export `VERSION` for runtime access to the library version.

## 0.1.0

- Establish the initial development baseline.
