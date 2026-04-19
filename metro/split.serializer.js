// metro/split.serializer.js
//
// Custom Metro serializer that partitions a single dependency graph into
// two bundles without recompiling any module twice:
//
//   vendor  — node_modules only, includes polyfills, does NOT call __r()
//   user    — project files only (+ any extras not in vendor), DOES call __r()
//
// Activation: the HTTP middleware (split.middleware.js) rewrites the URL
//   /vendor.bundle?platform=web  →  /index.bundle?platform=web&__split=vendor
//   /user.bundle?platform=web    →  /index.bundle?platform=web&__split=user
//
// Cross-project vendor sharing (optional):
//   Pass { vendorUrl: 'http://localhost:8081' } to createSplitSerializer().
//   The user serializer will fetch /vendor-manifest.json from that server and
//   automatically include any node_modules NOT covered by the shared vendor
//   bundle (e.g. firebase installed only in proj2) — no manual lists needed.
//
// WHY "(2501 modules)" looks the same in both Metro logs:
//   Metro's terminal reporter prints `progress.totalFileCount`, which is the
//   number of modules Metro TRAVERSED while building the dependency graph —
//   this is always the full graph size regardless of the serializer filter.
//   The actual serialized __d() calls (and therefore byte sizes) ARE different:
//   vendor emits only node_modules __d() calls; user emits only project-file ones.
//   Watch the "[split] vendor: X / user: Y" lines below for the real counts.
//
// By encoding the split mode in a plain URL param (__split, not
// customTransformOptions) the per-module Babel transform cache is shared
// between the two splits — no double compilation.
//
// Module-ID consistency: baseJSBundleWithDependencies calls createModuleId()
// for EVERY module in the passed dependencies array before filtering (line 63-65
// of the expo fork). We pass ALL graph dependencies unchanged; only
// processModuleFilter controls what is actually emitted as __d() calls. Both
// splits therefore agree on the numeric ID for every module.

'use strict';

const http  = require('http');
const https = require('https');
const path  = require('path');

const { baseJSBundle }    = require('@expo/metro-config/build/serializer/fork/baseJSBundle');
const bundleToStringRaw   = require('@expo/metro/metro/lib/bundleToString');
const { isJscSafeUrl, toNormalUrl } = require('jsc-safe-url');

// Handles both CJS default export shapes
const bundleToString = typeof bundleToStringRaw === 'function'
  ? bundleToStringRaw
  : bundleToStringRaw.default;

const IS_NODE_MODULE = /[/\\]node_modules[/\\]/;
const NM_MARKER = `${path.sep}node_modules${path.sep}`;

// ── Vendor manifest ───────────────────────────────────────────────────────────
// Populated whenever THIS server builds a vendor bundle. Exported so that
// split.middleware.js can serve GET /vendor-manifest.json.
// Keys are project-root-independent paths (from the last /node_modules/ onward),
// matching the normalisation used by stable-module-ids.js.
const localVendorKeys = new Set();

module.exports.getVendorManifest = () => [...localVendorKeys];

// Cache of remote manifest fetches (one per vendorUrl, lives for the Metro
// server's lifetime — node_modules don't change during a dev session).
const remoteManifestCache = new Map(); // vendorUrl → Promise<Set<string>|null>

function normalizeKey(filePath) {
  const idx = filePath.lastIndexOf(NM_MARKER);
  return idx !== -1 ? filePath.slice(idx) : filePath;
}

function fetchRemoteManifest(vendorUrl) {
  if (remoteManifestCache.has(vendorUrl)) return remoteManifestCache.get(vendorUrl);

  const promise = new Promise((resolve) => {
    const url = `${vendorUrl}/vendor-manifest.json`;
    const get = url.startsWith('https') ? https.get : http.get;
    get(url, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve(new Set(JSON.parse(data)));
          console.log(`[split] fetched vendor manifest from ${url} (${JSON.parse(data).length} keys)`);
        } catch {
          console.warn(`[split] failed to parse vendor manifest from ${url}`);
          resolve(null);
        }
      });
    }).on('error', (err) => {
      console.warn(`[split] could not reach vendor server at ${url}: ${err.message}`);
      resolve(null);
    });
  });

  remoteManifestCache.set(vendorUrl, promise);
  return promise;
}

/** Decode jsc-safe-url encoding that expo uses in dev mode. */
function normalizeSourceUrl(raw) {
  if (!raw) return null;
  try {
    const decoded = isJscSafeUrl(raw) ? toNormalUrl(raw) : raw;
    return new URL(decoded, 'http://localhost');
  } catch {
    return null;
  }
}

/**
 * Returns a Metro customSerializer function.
 *
 * @param {object} [opts]
 * @param {string} [opts.vendorUrl]
 *   Base URL of the vendor server, e.g. 'http://localhost:8081'.
 *   Required only for projects that serve a user bundle but load the vendor
 *   bundle from a different server. When omitted the local manifest is used.
 *
 * Expo's withExpoSerializers preserves config.serializer.customSerializer and
 * calls it as a fallback after running its own processors (env-vars, tree-shake,
 * reconcile). Our function receives the already-processed graph and options.
 *
 * Return contract (from withExpoSerializers.js lines 88-95):
 *   string        → used directly as bundleCode
 *   { code, map } → code used as bundleCode, map as bundleMap
 */
module.exports = function createSplitSerializer(opts = {}) {
  const vendorUrl = opts.vendorUrl ?? null; // e.g. 'http://localhost:8081'

  return async function splitSerializer(entryPoint, preModules, graph, options) {
    // ── Detect split mode from the request URL ────────────────────────────
    // options.sourceUrl carries the request URL (possibly jsc-safe-url encoded).
    // We read __split from it rather than customTransformOptions so that both
    // splits share the same per-module transform cache entry.
    const parsedUrl = normalizeSourceUrl(options.sourceUrl);
    const split = parsedUrl?.searchParams.get('__split') ?? null; // 'vendor' | 'user' | null

    const allModules  = [...graph.dependencies.values()];
    const nmModules   = allModules.filter(m => IS_NODE_MODULE.test(m.path));
    const srcModules  = allModules.filter(m => !IS_NODE_MODULE.test(m.path));

    if (split === 'vendor') {
      // ── Vendor bundle ───────────────────────────────────────────────────
      // • Includes all preModules (polyfills + metro runtime + HMR client)
      // • Emits __d() only for node_modules modules
      // • Does NOT emit __r() — vendor must not boot the app
      //
      // processModuleFilter is applied to preModules AND graph deps by
      // baseJSBundle. PreModules define __DEV__, __d, __r, etc. — they must
      // always pass through regardless of path. Build a Set so the check is O(1).
      const preModulePaths = new Set(preModules.map(m => m.path));

      // Rebuild the manifest so HMR-triggered re-serializations stay accurate.
      localVendorKeys.clear();
      for (const m of nmModules) localVendorKeys.add(normalizeKey(m.path));
      // Invalidate any cached remote fetches that pointed at us (forces refetch
      // by other servers that reload their user bundle after a vendor rebuild).
      remoteManifestCache.clear();

      console.log(`[split] vendor: emitting ${nmModules.length} node_modules modules`
        + ` (skipping ${srcModules.length} project files)`
        + ` | preModules: ${preModules.length}`
        + ` | manifest: ${localVendorKeys.size} keys`);

      const bundle = baseJSBundle(entryPoint, preModules, graph, {
        ...options,
        // ALL deps passed → every module ID registered consistently.
        // processModuleFilter decides which ones are emitted as __d().
        processModuleFilter: (m) =>
          preModulePaths.has(m.path) || IS_NODE_MODULE.test(m.path),
        runModule: false, // no __r() in vendor
      });
      return bundleToString(bundle).code;
    }

    if (split === 'user') {
      // ── User bundle ─────────────────────────────────────────────────────
      // • Empty preModules — polyfills already loaded from vendor bundle
      // • Emits __d() for project files PLUS any node_modules NOT in vendor
      // • Emits __r(entryModuleId) to start the application
      //
      // Automatic extra-package detection:
      //   vendorKeys = the Set of normalised node_module keys that the vendor
      //   bundle registered. Any node_module absent from vendorKeys is included
      //   here automatically — no manual listing required.

      let vendorKeys;
      if (vendorUrl) {
        // Cross-project: fetch manifest from the remote vendor server.
        vendorKeys = await fetchRemoteManifest(vendorUrl) ?? new Set();
      } else {
        // Same server: use the in-memory manifest populated during vendor build.
        vendorKeys = localVendorKeys;
      }

      const extraNmModules = nmModules.filter(m => !vendorKeys.has(normalizeKey(m.path)));

      console.log(`[split] user: emitting ${srcModules.length} project-file modules`
        + (extraNmModules.length
          ? ` + ${extraNmModules.length} extra node_modules not in vendor`
            + ` (${extraNmModules.map(m => normalizeKey(m.path).split(NM_MARKER).pop()?.split(path.sep)[0]).join(', ')})`
          : '')
        + ` | skipping ${nmModules.length - extraNmModules.length} vendor node_modules`);

      const bundle = baseJSBundle(entryPoint, /* preModules = */ [], graph, {
        ...options,
        processModuleFilter: (m) => {
          if (!IS_NODE_MODULE.test(m.path)) return true; // always include project files
          if (vendorKeys.size === 0) return false;        // vendor not built yet — exclude all
          return !vendorKeys.has(normalizeKey(m.path));   // include only non-vendor extras
        },
        runModule: true, // __r(entryModuleId) boots the app
      });
      return bundleToString(bundle).code;
    }

    // ── Default: full unsplit bundle ──────────────────────────────────────
    // Expo always calls us because we are set as the __originalSerializer.
    // For requests without __split we reproduce expo's dev-mode path so
    // normal `expo start --web` is unaffected.
    console.log(`[split] full bundle: ${allModules.length} modules`
      + (split ? ` (unknown split="${split}", falling back to full)` : ''));

    const bundle = baseJSBundle(entryPoint, preModules, graph, options);
    return "";
  };
};
