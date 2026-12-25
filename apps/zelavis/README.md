# @zelavis/client

Official Zelavis client app built with [Fuzor](https://fuzor.dev) from one source tree for web, desktop, iOS, and Android. Currently renders a minimal `Hello Zelavis` screen across all targets.

## Commands

Run from the repository root with `pnpm --filter @zelavis/client <script>` or from `apps/zelavis/`:

```bash
pnpm dev                     # development server
pnpm dev:desktop             # desktop host with Vite HMR (requires Electron)
pnpm build                   # .fuzor/web/dist/: default mixed web build
pnpm build:desktop           # .fuzor/dist-desktop/: inline SPA + Electron host scaffold
pnpm build:mobile            # .fuzor/dist-mobile/: inline SPA for native mobile hosts
pnpm mobile:android          # prepare/sync .fuzor/mobile/android/
pnpm mobile:ios              # prepare/sync .fuzor/mobile/ios/
pnpm mobile:android:build    # Android debug APK (requires Android SDK)
pnpm mobile:ios:build        # iOS simulator app (requires macOS + Xcode)
pnpm preview                 # serve a finished build locally
pnpm routes                  # inspect compiled routes
pnpm typecheck               # type-check TypeScript and HTML components
```

## Layout

| Path | Purpose |
| --- | --- |
| `document.html` | Document shell with `<fz-outlet></fz-outlet>` |
| `pages/` | Routes (`pages/index.html`) |
| `style.css` | Shared base styles with safe-area padding |
| `fuzor.mobile.json` | Mobile host identity (`com.zelavis.app` / `Zelavis`) |
| `vite.config.ts` | Fuzor Vite plugin configuration |
| `scripts/` | Local Fuzor checkout vs. pinned npm resolution (same pattern as `@zelavis/ui`) |

## Fuzor version note

Like `@zelavis/ui`, `scripts/fuzor-source.mjs` uses the sibling Fuzor checkout (`FUZOR_DIR`, default `../fuzor`) when present and falls back to the pinned npm `fuzor` package elsewhere (or when `ZELAVIS_FUZOR=npm` is set). The unified `fuzor/native` interface and `fuzor.mobile.json` / `fuzor mobile sync|build` commands come from Fuzor commit `43a1146` and are not yet published past `0.10.0` on npm; keep this app free of `fuzor/native` imports until that Fuzor version is published and pinned here.

The generated native projects live under `.fuzor/mobile/` (gitignored) and require the platform SDKs (Electron for desktop runtime, Xcode for iOS, Android SDK/Gradle for Android) to run or build binaries.
