// metro/split.middleware.js
//
// Metro enhanceMiddleware hook that:
//   1. Adds friendly URL aliases for split bundles:
//        /vendor.bundle → /index.bundle?...&__split=vendor
//        /user.bundle   → /index.bundle?...&__split=user
//
//   2. Serves GET /vendor-manifest.json — a JSON array of normalised
//      node_module keys emitted by the most recent vendor bundle build.
//      User projects on other ports fetch this to automatically determine
//      which node_modules are already covered by the shared vendor bundle
//      (so they can include only their own extra packages, e.g. firebase).
//      CORS header allows cross-origin fetches from any dev port.
//
// The URL rewrite uses a plain URL param (__split), NOT customTransformOptions,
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

    // Lazy-require to avoid a module load order problem: split.serializer.js
    // sets module.exports = createSplitSerializer AND module.exports.getVendorManifest,
    // but the require() resolves when this middleware factory runs (at server
    // start), before the first bundle build. That is fine — getVendorManifest()
    // is called lazily inside the request handler, by which point the serializer
    // module is fully initialised.
    const { getVendorManifest } = require('./split.serializer');

    function splitRouter(req, res, next) {
      const rawUrl = req.url || '/';
      const questionMark = rawUrl.indexOf('?');
      const pathname = questionMark === -1 ? rawUrl : rawUrl.slice(0, questionMark);
      const search   = questionMark === -1 ? ''    : rawUrl.slice(questionMark);

      // ── Vendor manifest endpoint ────────────────────────────────────────
      // Served with CORS so that user-bundle servers on different ports can
      // fetch it via http.get() in split.serializer.js.
      if (pathname === '/vendor-manifest.json') {
        const keys = getVendorManifest();
        const body = JSON.stringify(keys);
        res.writeHead(200, {
          'Content-Type':                'application/json',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control':               'no-store',
          'Content-Length':              Buffer.byteLength(body),
        });
        res.end(body);
        return;
      }

      // ── Split bundle URL aliases ────────────────────────────────────────
      let splitMode = null;
      if (pathname === '/vendor.bundle') splitMode = 'vendor';
      else if (pathname === '/user.bundle') splitMode = 'user';

      if (splitMode) {
        const params = new URLSearchParams(search.slice(1)); // strip leading '?'
        params.set('__split', splitMode);
        req.url = '/index.bundle?' + params.toString();
      }

      // Delegate to metro (or the already-enhanced baseMiddleware).
      if (typeof baseMiddleware === 'function') {
        baseMiddleware(req, res, next);
      } else if (baseMiddleware && typeof baseMiddleware.handle === 'function') {
        baseMiddleware.handle(req, res, next);
      } else {
        next && next();
      }
    }

    return splitRouter;
  };
};
