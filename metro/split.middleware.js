// metro/split.middleware.js
//
// Metro enhanceMiddleware hook that adds friendly URL aliases for split bundles.
//
// Metro's server.enhanceMiddleware(metroMiddleware, server) → enhanced
//   expo preserves the project's existing enhanceMiddleware and calls it first,
//   then mounts the return value in its outer connect stack.
//
// This module wraps metroMiddleware with two extra routes:
//
//   /vendor.bundle → /index.bundle?...&__split=vendor
//   /user.bundle   → /index.bundle?...&__split=user
//
// The rewrite uses a plain URL param (__split), NOT customTransformOptions,
// so it does not pollute the per-module Babel transform cache key — both
// splits reuse the same compiled module artifacts.
//
// Usage in metro.config.js:
//   const originalEnhance = config.server?.enhanceMiddleware;
//   config.server.enhanceMiddleware = require('./metro/split.middleware')(originalEnhance);

'use strict';

/**
 * @param {Function|undefined} originalEnhanceMiddleware
 *   The project's existing enhanceMiddleware (if any).
 * @returns {Function} A new enhanceMiddleware function.
 */
module.exports = function createSplitEnhanceMiddleware(originalEnhanceMiddleware) {
  return function splitEnhanceMiddleware(metroMiddleware, server) {
    // Let the original hook transform the middleware first (respects any
    // existing metro.config.js enhanceMiddleware customisation).
    const baseMiddleware = originalEnhanceMiddleware
      ? originalEnhanceMiddleware(metroMiddleware, server)
      : metroMiddleware;

    // Build a minimal connect-compatible handler that intercepts the two
    // split bundle paths and rewrites them before passing to metro.
    function splitRouter(req, res, next) {
      const rawUrl = req.url || '/';
      const questionMark = rawUrl.indexOf('?');
      const pathname = questionMark === -1 ? rawUrl : rawUrl.slice(0, questionMark);
      const search   = questionMark === -1 ? ''    : rawUrl.slice(questionMark);

      let splitMode = null;
      if (pathname === '/vendor.bundle') splitMode = 'vendor';
      else if (pathname === '/user.bundle') splitMode = 'user';

      if (splitMode) {
        // Rewrite path to /index.bundle and append __split marker.
        // URLSearchParams handles existing params correctly.
        const params = new URLSearchParams(search.slice(1)); // strip leading '?'
        params.set('__split', splitMode);
        req.url = '/index.bundle?' + params.toString();
      }

      // Delegate to metro (or the already-enhanced baseMiddleware).
      if (typeof baseMiddleware === 'function') {
        baseMiddleware(req, res, next);
      } else if (baseMiddleware && typeof baseMiddleware.handle === 'function') {
        // connect app exposes .handle()
        baseMiddleware.handle(req, res, next);
      } else {
        next && next();
      }
    }

    return splitRouter;
  };
};
