const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');
const crypto = require('crypto');

// ── Bundle-split support ──────────────────────────────────────────────────────
// Activated by metro/split.server.js (or any server using /vendor.bundle and
// /user.bundle URLs). Safe to leave enabled for normal `expo start --web` runs:
// the serializer only activates when the request URL contains __split=vendor|user,
// and the enhanceMiddleware only intercepts /vendor.bundle and /user.bundle paths.
const createSplitSerializer        = require('./metro/split.serializer');
const createSplitEnhanceMiddleware = require('./metro/split.middleware');
const createStableModuleIdFactory  = require('./metro/stable-module-ids');

module.exports = (async () => {
    try {
        const projectRoot = __dirname;
        const config = getDefaultConfig(projectRoot);

        // Prevent cross-project transform cache sharing. Metro intentionally excludes
        // asyncRequireModulePath from cache keys; identical source files in two projects
        // would share a cached transform that has the other project's absolute path
        // baked into dynamic import() calls → "Unable to resolve" errors at runtime.
        config.cacheVersion = crypto.createHash('md5').update(projectRoot).digest('hex');
        config.watchFolders = [projectRoot];
        config.resolver.nodeModulesPaths = [
            path.resolve(projectRoot, 'node_modules')
        ];
        config.resolver.extraNodeModules = {
            '@wavemaker/wmx-component': path.join(projectRoot, 'wmx-components', 'src')
        };
        config.resolver.watchFolders = [
             path.join(projectRoot, 'wmx-components')
        ];
        config.transformer = {
            ...config.transformer,
            minifierPath: 'metro-minify-terser',
            minifierConfig: {
                compress:{
                    drop_debugger: false
                }
            },
            babelTransformerPath: require.resolve('react-native-svg-transformer'),
            getTransformOptions: async () => ({
                transform: {
                    experimentalImportSupport: false,
                    inlineRequires: false
                }
            })
        }

        // ── Split-bundle serializer ───────────────────────────────────────────
        // expo's withExpoSerializers (called inside withMetroMultiPlatformAsync)
        // stores our serializer as `__originalSerializer` on its own wrapper and
        // calls us as a fallback after running its own processors. We handle the
        // __split URL param; for all other requests we call baseJSBundle directly
        // (identical to expo's own dev-mode path).
        config.serializer = {
            ...config.serializer,
            customSerializer: createSplitSerializer(),
            // Stable hash-based IDs so node_modules always get the same numeric ID
            // across all projects that share this vendor bundle.
            createModuleIdFactory: createStableModuleIdFactory,
        };

        // ── Split-bundle HTTP route middleware ────────────────────────────────
        // expo's instantiateMetroAsync preserves enhanceMiddleware and calls it
        // first, then mounts the return value in its connect stack. We wrap metro's
        // processRequest to intercept /vendor.bundle and /user.bundle and rewrite
        // them to /index.bundle?...&__split=vendor|user before metro sees them.
        const originalEnhanceMiddleware = config.server?.enhanceMiddleware;
        config.server = {
            ...config.server,
            enhanceMiddleware: createSplitEnhanceMiddleware(originalEnhanceMiddleware),
        };

        return config;
    }
    catch (e) {
        console.log('error in metro config file');
    }
})();