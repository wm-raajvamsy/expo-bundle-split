// metro/split.serializer.js
//
// Custom Metro serializer that partitions a single dependency graph into
// two bundles without recompiling any module twice:
//
//   vendor  — node_modules only, includes polyfills, does NOT call __r()
//   user    — project files only, no polyfills, DOES call __r() to boot the app
//
// Activation: the HTTP middleware (split.middleware.js) rewrites the URL
//   /vendor.bundle?platform=web  →  /index.bundle?platform=web&__split=vendor
//   /user.bundle?platform=web    →  /index.bundle?platform=web&__split=user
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

const { baseJSBundle }    = require('@expo/metro-config/build/serializer/fork/baseJSBundle');
const bundleToStringRaw   = require('@expo/metro/metro/lib/bundleToString');
const { isJscSafeUrl, toNormalUrl } = require('jsc-safe-url');

// Handles both CJS default export shapes
const bundleToString = typeof bundleToStringRaw === 'function'
  ? bundleToStringRaw
  : bundleToStringRaw.default;

const IS_NODE_MODULE = /[/\\]node_modules[/\\]/;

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
 * Expo's withExpoSerializers preserves config.serializer.customSerializer and
 * calls it as a fallback after running its own processors (env-vars, tree-shake,
 * reconcile). Our function receives the already-processed graph and options.
 *
 * Return contract (from withExpoSerializers.js lines 88-95):
 *   string        → used directly as bundleCode
 *   { code, map } → code used as bundleCode, map as bundleMap
 */
module.exports = function createSplitSerializer() {
  return async function splitSerializer(entryPoint, preModules, graph, options) {
    // ── Detect split mode from the request URL ────────────────────────────
    // options.sourceUrl carries the request URL (possibly jsc-safe-url encoded).
    // We read __split from it rather than customTransformOptions so that both
    // splits share the same per-module transform cache entry.
    const parsedUrl = normalizeSourceUrl(options.sourceUrl);
    const split = parsedUrl?.searchParams.get('__split') ?? null; // 'vendor' | 'user' | null

    const allModules   = [...graph.dependencies.values()];
    const vendorCount  = allModules.filter(m => IS_NODE_MODULE.test(m.path)).length;
    const userCount    = allModules.filter(m => !IS_NODE_MODULE.test(m.path)).length;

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

      console.log(`[split] vendor: emitting ${vendorCount} node_modules modules`
        + ` (skipping ${userCount} project files)`
        + ` | preModules: ${preModules.length}`);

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
      // • Emits __d() only for project files
      // • Emits __r(entryModuleId) to start the application
      console.log(`[split] user: emitting ${userCount} project-file modules`
        + ` (skipping ${vendorCount} node_modules)`
        + ` | preModules: 0 (already in vendor)`);

      const bundle = baseJSBundle(entryPoint, /* preModules = */ [], graph, {
        ...options,
        processModuleFilter: (m) => !IS_NODE_MODULE.test(m.path),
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
    return bundleToString(bundle).code;
  };
};
