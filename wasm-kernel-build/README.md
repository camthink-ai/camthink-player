# WASM decoder build

This directory contains the player-specific FFmpeg decoder glue, build scripts,
and diagnostics. The generated decoder assets are stored under
`packages/player/src/wasm-kernel/` and copied into `dist` by the player build.

## Files

- `glue.c`: FFmpeg decoder API and frame callback used by the player worker.
- `build.sh`: builds the single-threaded and optional pthread decoder assets.
- `link-mt-variant.sh`: experimental multithreaded relink helper; see its
  usage comments before running it, since it overwrites playground assets.
- `smoke.cjs`: Node smoke test for a supplied Annex B stream.
- `mt-probe.c`: standalone pthread diagnostic.

The local `ffmpeg/` and `ffmpeg-mt/` checkouts, `out/`, and build logs are
generated or third-party files and are intentionally excluded from this
repository. `build.sh` downloads the FFmpeg source when a checkout is absent.

## Build

From the repository root, with Docker installed:

```bash
docker run --rm -v "<absolute-repository-path>:/workspace" \
  -w /workspace/wasm-kernel-build emscripten/emsdk:latest bash build.sh
pnpm build
```

The default FFmpeg reference is `n7.1`. The local source trees used for the
current development build resolve this tag to commit
`b08d7969c550a804a59511c7b83f2dd8cc0499b8`; the toolchain reports Emscripten
6.0.13. The `latest` image tag can change, and an existing source checkout is
reused, so these commands alone do not guarantee bit-for-bit reproducibility.
For a release, record and verify the exact FFmpeg source, toolchain image,
configuration and any local changes corresponding to the distributed binaries.

Set `BUILD_MT=0` to build only the single-threaded decoder. After replacing
kernel assets, update `ASSET_VER` and `KERNEL_VERSION` together, then rebuild the
player. For asset deployment and cross-origin isolation requirements, see the
[WASM kernel documentation](../apps/docs/reference/WASM-KERNEL.md).

## Smoke test

```bash
cd wasm-kernel-build
node smoke.cjs ../packages/player/src/wasm-kernel <stream.265> <expected-frames>
```

This exercises the single-threaded decoder in Node. It does not replace browser
tests for Workers, multithreading, rendering or end-to-end playback.

## Third-party code

The decoder uses FFmpeg. FFmpeg's applicable license depends on the enabled
components and build configuration; see the [FFmpeg license and legal
information](https://ffmpeg.org/legal.html). The build statically links FFmpeg
libraries into the WASM decoder. Before distributing a release, review the
applicable source, attribution, license and relinking requirements for the
exact build; publishing this directory alone does not establish compliance.
