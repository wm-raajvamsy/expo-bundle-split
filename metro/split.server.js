// metro/split.server.js
//
// Wrapper around `npx expo start --web` that serves the app as two separate
// bundles loaded by the browser in sequence:
//
//   vendor bundle  http://localhost:8081/vendor.bundle?platform=web
//                  → node_modules only + polyfills; no __r() call
//
//   user bundle    http://localhost:8081/user.bundle?platform=web
//                  → src/pages, src/partials, theme, assets; calls __r() to boot
//
// How it works:
//   1. Starts expo's full Metro dev server (exact same function chain as
//      `npx expo start --web`: getConfig → getPlatformBundlers → resolvePortsAsync
//      → DevServerManager → MetroBundlerDevServer → instantiateMetroAsync
//      → loadMetroConfigAsync → withMetroMultiPlatformAsync → runServer).
//
//   2. metro.config.js already has both hooks wired up (no changes needed here):
//      • server.enhanceMiddleware  — intercepts /vendor.bundle and /user.bundle,
//        rewrites to /index.bundle?__split=vendor|user before metro sees them.
//        Uses a plain URL param so the per-module transform cache is shared
//        between the two splits (zero double-compilation).
//      • serializer.customSerializer — reads __split from options.sourceUrl,
//        applies processModuleFilter to emit only vendor or user __d() calls,
//        and controls runModule so __r() only fires in the user bundle.
//
//   3. Module-ID consistency: both splits pass ALL graph dependencies to
//      baseJSBundleWithDependencies so createModuleId() is called for every
//      module. Only the processModuleFilter controls what is emitted. Both
//      bundles therefore agree on the numeric ID for every module.
//
// public/index.html loads vendor first, then user:
//   <script src="/vendor.bundle?platform=web&dev=true"></script>
//   <script src="/user.bundle?platform=web&dev=true"></script>
//
// Run:  node metro/split.server.js
// Or add to package.json scripts:  "split": "node metro/split.server.js"

'use strict';

const path = require('path');

// ─── Expo CLI internals (exact same imports as expo start --web) ──────────────
const EXPO_CLI_SRC = path.resolve(
  __dirname,
  '../node_modules/expo/node_modules/@expo/cli/build/src'
);

const { getConfig }           = require('@expo/config');
const { getPlatformBundlers } = require(path.join(EXPO_CLI_SRC, 'start/server/platformBundlers'));
const { resolvePortsAsync }   = require(path.join(EXPO_CLI_SRC, 'start/resolveOptions'));
const { DevServerManager }    = require(path.join(EXPO_CLI_SRC, 'start/server/DevServerManager'));

const projectRoot = path.resolve(__dirname, '..');

// ─── Inline of startAsync.js:getMultiBundlerStartOptions (not exported) ──────
async function getMultiBundlerStartOptions(projectRoot, options, settings, platformBundlers) {
  const commonOptions = {
    mode:           options.dev ? 'development' : 'production',
    devClient:      options.devClient,
    privateKeyPath: options.privateKeyPath ?? undefined,
    https:          options.https,
    maxWorkers:     options.maxWorkers,
    resetDevServer: options.clear,
    minify:         options.minify,
    location: {
      hostType: options.host,
      scheme:   options.scheme,
    },
  };

  const multiBundlerSettings = await resolvePortsAsync(projectRoot, options, settings);

  const optionalBundlers = { ...platformBundlers };
  if (!options.web) delete optionalBundlers['web'];

  const bundlers = [...new Set(Object.values(optionalBundlers))];

  const multiBundlerStartOptions = bundlers.map((bundler) => {
    const port =
      bundler === 'webpack'
        ? multiBundlerSettings.webpackPort
        : multiBundlerSettings.metroPort;
    return { type: bundler, options: { ...commonOptions, port } };
  });

  return [commonOptions, multiBundlerStartOptions];
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function start() {
  console.log(`Starting split bundle server for: ${projectRoot}`);

  // Step 1 — load expo config (same as startAsync)
  const { exp } = getConfig(projectRoot);

  // Step 2 — determine which bundler handles each platform
  const platformBundlers = getPlatformBundlers(projectRoot, exp);

  // Step 3 — CLI options matching `expo start --web`
  const options = {
    dev:            true,
    web:            true,
    devClient:      false,
    minify:         false,
    https:          false,
    maxWorkers:     undefined,
    clear:          false,
    port:           undefined,
    host:           'lan',
    scheme:         undefined,
    privateKeyPath: undefined,
  };

  const settings = { webOnly: false };

  // Step 4 — resolve ports and build per-bundler option objects
  const [commonOptions, startOptions] = await getMultiBundlerStartOptions(
    projectRoot, options, settings, platformBundlers
  );

  // Step 5 — create DevServerManager (same as startAsync line 142)
  const devServerManager = new DevServerManager(projectRoot, commonOptions);

  // Step 6 — start the server
  //   Internally: MetroBundlerDevServer.startAsync → startImplementationAsync
  //   → instantiateMetroAsync → loadMetroConfigAsync (picks up metro.config.js
  //   with our split serializer + enhanceMiddleware already wired in)
  //   → withMetroMultiPlatformAsync (chains our customSerializer as __originalSerializer)
  //   → runServer (createConnectMiddleware → http.createServer → listen)
  //   → enhanceMiddleware called by createConnectMiddleware → our splitRouter added
  //   Then: ManifestMiddleware, ServeStaticMiddleware, FaviconMiddleware, etc.
  await devServerManager.startAsync(startOptions);

  // Step 7 — print URLs
  const devServer = devServerManager.getDefaultDevServer();
  const baseUrl   = devServer?.getDevServerUrl() ?? `http://localhost:8081`;
  const port      = new URL(baseUrl).port || '8081';

  console.log('');
  console.log('Split bundle server ready');
  console.log('');
  console.log(`  Full bundle  →  ${baseUrl}/index.bundle?platform=web&dev=true`);
  console.log('');
  console.log('  Split bundles (HTML loads these in order — vendor first, user second):');
  console.log(`  Vendor  →  http://localhost:${port}/index.bundle?platform=web&dev=true&__split=vendor`);
  console.log(`  User    →  http://localhost:${port}/index.bundle?platform=web&dev=true&__split=user`);
  console.log('');
  console.log('  Friendly aliases (via split.middleware.js):');
  console.log(`  /vendor.bundle  →  rewrites to index.bundle?__split=vendor`);
  console.log(`  /user.bundle    →  rewrites to index.bundle?__split=user`);
  console.log('');
  console.log('  NOTE: The Metro log "(X modules)" shows the full graph traversal count,');
  console.log('  not the filtered serializer output. Watch the [split] log lines for real counts.');
  console.log('');
  console.log(`  HTML    →  http://localhost:${port}/`);
  console.log('');
  console.log('Logs appear below. Press Ctrl+C to exit.');
}

start().catch((err) => {
  console.error('Split server error:', err);
  process.exit(1);
});
