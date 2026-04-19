// expo.web.server.js
//
// Replicates the exact function call chain of: npx expo start --web
//
// Flow:
//   startAsync
//     └─ getConfig                          (@expo/config)
//     └─ getPlatformBundlers                (CLI: platformBundlers)
//     └─ resolvePortsAsync                  (CLI: resolveOptions)
//     └─ DevServerManager.startAsync        (CLI: DevServerManager)
//          └─ MetroBundlerDevServer.startAsync
//               └─ startImplementationAsync
//                    └─ instantiateMetroAsync
//                         └─ loadMetroConfigAsync
//                         |    └─ resolveConfig          (@expo/metro/metro-config)
//                         |    └─ loadConfig             (@expo/metro/metro-config)
//                         |    └─ withMetroMultiPlatformAsync
//                         └─ createMetroMiddleware        (connect + sockets)
//                         └─ createCorsMiddleware
//                         └─ createDebugMiddleware
//                         └─ runServer (fork)
//                              └─ createConnectMiddleware (@expo/metro/metro)
//                              └─ http.createServer
//                              └─ websockets: /hot (HMR), /message, /events

'use strict';

const path = require('path');

// ─── Resolve the Expo CLI internals path ─────────────────────────────────────
// expo ships its own copy of @expo/cli inside expo/node_modules
const EXPO_CLI_SRC = path.resolve(
  __dirname,
  '../node_modules/expo/node_modules/@expo/cli/build/src'
);

// ─── Step 1 — same imports startAsync.js uses ────────────────────────────────
const { getConfig }            = require('@expo/config');
const { getPlatformBundlers }  = require(path.join(EXPO_CLI_SRC, 'start/server/platformBundlers'));
const { resolvePortsAsync }    = require(path.join(EXPO_CLI_SRC, 'start/resolveOptions'));
const { DevServerManager }     = require(path.join(EXPO_CLI_SRC, 'start/server/DevServerManager'));

const projectRoot = path.resolve(__dirname, '..');

// ─── Inline of startAsync.js:getMultiBundlerStartOptions ─────────────────────
// (not exported from startAsync, so reproduced verbatim)
async function getMultiBundlerStartOptions(projectRoot, options, settings, platformBundlers) {
  const commonOptions = {
    mode:            options.dev ? 'development' : 'production',
    devClient:       options.devClient,
    privateKeyPath:  options.privateKeyPath ?? undefined,
    https:           options.https,
    maxWorkers:      options.maxWorkers,
    resetDevServer:  options.clear,
    minify:          options.minify,
    location: {
      hostType: options.host,
      scheme:   options.scheme,
    },
  };

  // resolvePortsAsync — same call as in startAsync
  const multiBundlerSettings = await resolvePortsAsync(projectRoot, options, settings);

  const optionalBundlers = { ...platformBundlers };

  // --web flag: keep the web bundler; without it, web is dropped (legacy native priority)
  if (!options.web) {
    delete optionalBundlers['web'];
  }

  const bundlers = [...new Set(Object.values(optionalBundlers))];

  const multiBundlerStartOptions = bundlers.map((bundler) => {
    const port =
      bundler === 'webpack'
        ? multiBundlerSettings.webpackPort
        : multiBundlerSettings.metroPort;
    return {
      type: bundler,
      options: { ...commonOptions, port },
    };
  });

  return [commonOptions, multiBundlerStartOptions];
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function start() {
  console.log(`Starting project at ${projectRoot}`);

  // ── Same as startAsync line 129 ──────────────────────────────────────────
  // getConfig loads app.json / app.config.js and returns { exp, pkg }
  const { exp } = getConfig(projectRoot);

  // ── Same as startAsync line 140 ─────────────────────────────────────────
  // Maps each platform (ios/android/web) to its bundler type (metro/webpack)
  const platformBundlers = getPlatformBundlers(projectRoot, exp);

  // ── CLI options that --web sets (same as resolveOptionsAsync output) ─────
  const options = {
    dev:           true,
    web:           true,   // <-- the --web flag
    devClient:     false,
    minify:        false,
    https:         false,
    maxWorkers:    undefined,
    clear:         false,
    port:          undefined,
    host:          'lan',
    scheme:        undefined,
    privateKeyPath: undefined,
  };

  // settings.webOnly is false for `expo start --web` (it's only true for webpack-only mode)
  const settings = { webOnly: false };

  // ── Same as startAsync lines 141-148 ────────────────────────────────────
  // resolves metro port (default 8081) and builds per-bundler option objects
  const [commonOptions, startOptions] = await getMultiBundlerStartOptions(
    projectRoot,
    options,
    settings,
    platformBundlers
  );

  // ── Same as startAsync line 142 ─────────────────────────────────────────
  // DevServerManager owns the set of running dev servers and coordinates them
  const devServerManager = new DevServerManager(projectRoot, commonOptions);

  // ── Same as startAsync line 148 ─────────────────────────────────────────
  // Internally per bundler entry in startOptions this does:
  //   new MetroBundlerDevServer(projectRoot, platformBundlers, { ... })
  //   server.startAsync(options)
  //     -> startImplementationAsync(options)
  //        -> instantiateMetroAsync(this, parsedOptions, { isExporting: false, exp })
  //           -> loadMetroConfigAsync   (resolveConfig + loadConfig + withMetroMultiPlatformAsync)
  //           -> createMetroMiddleware  (connect stack, message socket, events socket)
  //           -> createCorsMiddleware
  //           -> createDebugMiddleware  (CDP/inspector endpoints)
  //           -> runServer (fork of metro/index.flow.js)
  //              -> createConnectMiddleware(config) from @expo/metro/metro
  //              -> http.createServer(connectApp)
  //              -> server.listen(port)
  //              -> HmrServer + websocket upgrade handler (/hot, /message, /events)
  //        then adds middleware layers (in order):
  //           ContextModuleSourceMapsMiddleware
  //           ManifestMiddleware           (ExpoGoManifestHandlerMiddleware)
  //           InterstitialPageMiddleware
  //           DevToolsPluginMiddleware
  //           RuntimeRedirectMiddleware
  //           DomComponentsMiddleware
  //           CreateFileMiddleware
  //           ServeStaticMiddleware        (only when targeting web)
  //           FaviconMiddleware            (only when targeting web)
  //           HistoryFallbackMiddleware    (only when targeting web)
  await devServerManager.startAsync(startOptions);

  // ── Same as startAsync CI branch (lines 172-182) ────────────────────────
  // Print the server URL to stdout (mirrors what expo prints in non-interactive mode)
  const url = devServerManager.getDefaultDevServer()?.getDevServerUrl();
  if (url) {
    console.log(`Metro running at: ${url}`);
    console.log(`App bundle:    ${url}/index.bundle?platform=web`);
    console.log(`Vendor bundle: ${url}/vendor.bundle?platform=web`);
  }

  console.log('Logs for your project will appear below. Press Ctrl+C to exit.');
}

start().catch((err) => {
  console.error('Server error:', err);
  process.exit(1);
});
