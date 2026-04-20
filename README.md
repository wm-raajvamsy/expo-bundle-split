# Metro Split Bundle Architecture

## Overview

The split bundle system partitions the Metro JavaScript bundle into two independently served files:

| Bundle | URL param | Contains | Boots app? |
|--------|-----------|----------|-----------|
| **vendor** | `__split=vendor` | All `node_modules` + Metro runtime polyfills | No |
| **user** | `__split=user` | All project source files (`src/`, `App.js`, etc.) | Yes (`__r()`) |

The browser loads vendor first (cached aggressively), then user. On a warm reload only the user bundle (typically 10–50 KB) is re-fetched.

---

## Request Flow

```
Browser
  │
  ├─► GET /index.bundle?platform=web&dev=true&__split=vendor
  │       │
  │       ▼
  │   Metro (enhanceMiddleware — split.middleware.js)
  │       │  URL already has __split=vendor — pass through to Metro
  │       ▼
  │   Metro processRequest → serializer (split.serializer.js)
  │       │  split=vendor detected
  │       │  processModuleFilter: preModulePaths ∪ IS_NODE_MODULE
  │       │  runModule: false  (no __r() call)
  │       ▼
  │   Response: polyfills + all node_modules __d() calls
  │
  └─► GET /index.bundle?platform=web&dev=true&__split=user
          │
          ▼
      Metro → serializer (split.serializer.js)
          │  split=user detected
          │  processModuleFilter: NOT IS_NODE_MODULE
          │  preModules: []  (already loaded by vendor)
          │  runModule: true  (__r(entryModuleId) included)
          ▼
      Response: project source __d() calls + __r() boot call
```

---

## Component Map

```
repo_9Feb-native-mobile_0.0.1/
├── metro.config.js                  ← wires all three modules below
├── public/index.html                ← loads vendor then user <script> tags
└── metro/
    ├── split.serializer.js          ← core: filters modules per split
    ├── split.middleware.js          ← HTTP: rewrites legacy /vendor.bundle URLs
    ├── split.server.js              ← starts Expo DevServerManager (replaces npx expo start --web)
    └── stable-module-ids.js         ← hash-based module IDs for cross-project sharing
```

---

## Module Files In Detail

### `split.serializer.js`

Called by Metro after Expo's own serializer processors run. Reads `__split` from the request's `sourceUrl`.

```
baseJSBundle(entryPoint, preModules, graph, options)
         │
         ├── split=vendor
         │     preModules  : ALL (polyfills, require.js, HMR client)
         │     dependencies: node_modules only
         │     runModule   : false
         │
         ├── split=user
         │     preModules  : NONE (already executed by vendor)
         │     dependencies: project files only
         │     runModule   : true
         │
         └── no split param
               passthrough → default Expo behaviour
```

**Critical detail — preModules must always pass the vendor filter.**
`baseJSBundle` applies `processModuleFilter` to BOTH preModules AND graph
dependencies. PreModules (`__prelude__`, `require.js`) are not node_modules
so a naive `IS_NODE_MODULE` filter silently drops them, causing
`__DEV__ is not defined` and `__d is not defined` at runtime.

Fix: build `preModulePaths = new Set(preModules.map(m => m.path))` and
use `m => preModulePaths.has(m.path) || IS_NODE_MODULE.test(m.path)`.

---

### `split.middleware.js`

Optional compatibility layer. Rewrites legacy `/vendor.bundle` and
`/user.bundle` URLs to `/index.bundle?...&__split=vendor|user` before Metro
sees them, so both the middleware and direct `?__split=` param forms work.

---

### `split.server.js`

Replaces `npx expo start --web`. Starts Expo's internal `DevServerManager`
directly so the Metro config (including `enhanceMiddleware` and
`customSerializer`) is fully respected. Binds to port 8081 by default.

---

### `stable-module-ids.js`

**Why it exists:** Metro's default factory assigns sequential IDs (0, 1, 2…)
in dependency-graph traversal order. Two projects with the same packages but
different source code traverse `node_modules` in different orders → same
package gets different IDs → `require()` across a cross-project vendor/user
bundle boundary returns `undefined`.

**How it works:**

```
filePath
  │
  ├── contains /node_modules/  ?
  │     YES → key = path from last /node_modules/ onward
  │            e.g. /node_modules/react/index.js
  │            (project-root-independent — same across all projects)
  │
  └── NO  → key = full absolute path
             (project files; only consistent within one project)
  │
  ▼
MD5(key) → first 12 hex chars → 48-bit integer (< Number.MAX_SAFE_INTEGER)
  │
  ├── collision? → assign fallback sequential ID above 2^48, log warning
  └── no collision → use hash as module ID
```

48-bit IDs: collision probability with 5 000 modules < 1-in-a-billion.

---

## Cross-Project Vendor Sharing

```
                    Browser (proj3 page)
                          │
          ┌───────────────┴──────────────────┐
          │                                  │
          ▼                                  ▼
  http://localhost:8081              http://localhost:8082
  /index.bundle?__split=vendor      /index.bundle?__split=user
          │                                  │
  Project 1 Metro server             Proj3 Metro server
  (base project)                     (split.server.js --port 8082)
          │                                  │
  All node_modules __d()             Project source __d() + __r()
  + polyfills                        NO node_modules
          │                                  │
          └──────────── merged in browser ───┘
                  (sequential <script defer> tags)
```

**Both projects must use `stable-module-ids.js`** so that every
`node_modules` module gets the same numeric ID regardless of which project's
Metro resolved it. Without this, `_dependencyMap` entries in proj3's user
`__d()` calls point to wrong IDs in the shared vendor bundle → blank screen.

---

## public/index.html Load Order

```html
<!-- vendor: loads node_modules, polyfills, HMR client — no __r() -->
<script src="http://localhost:8081/index.bundle?platform=web&dev=true&__split=vendor" defer></script>

<!-- user: loads project source files, calls __r() to boot the app -->
<script src="/index.bundle?platform=web&dev=true&__split=user" defer></script>
```

`defer` guarantees sequential execution: vendor fully registers all
`node_modules` modules before user's `__r()` fires.

---

## Setting Up a New "User" Project Against an Existing Vendor

These are the only steps required for any new project that shares the same
`node_modules` set as the base:

### 1. Copy the metro/ folder

```bash
cp -r /path/to/base-project/metro/ /path/to/new-project/metro/
```

Files needed:
- `split.serializer.js`
- `split.middleware.js`
- `split.server.js`  (edit the port inside to a unique value, e.g. 8083)
- `stable-module-ids.js`

### 2. Update `metro.config.js`

```js
const crypto = require('crypto');
const createSplitSerializer        = require('./metro/split.serializer');
const createSplitEnhanceMiddleware = require('./metro/split.middleware');
const createStableModuleIdFactory  = require('./metro/stable-module-ids');

// inside the async config factory:
config.cacheVersion = crypto.createHash('md5').update(projectRoot).digest('hex');

config.serializer = {
  ...config.serializer,
  customSerializer: createSplitSerializer(),
  createModuleIdFactory: createStableModuleIdFactory,
};

const originalEnhanceMiddleware = config.server?.enhanceMiddleware;
config.server = {
  ...config.server,
  enhanceMiddleware: createSplitEnhanceMiddleware(originalEnhanceMiddleware),
};
```

### 3. Update `public/index.html`

```html
<!-- vendor always served from the one base project (port 8081) -->
<script src="http://localhost:8081/index.bundle?platform=web&dev=true&__split=vendor" defer></script>
<!-- user from this project's own port -->
<script src="/index.bundle?platform=web&dev=true&__split=user" defer></script>
```

### 4. Edit `split.server.js` port

Change `port: 8081` → `port: 8082` (or 8083, 8084… — any unique port).

### 5. Start servers

```bash
# Terminal 1 — base project (vendor provider)
cd /path/to/base-project
node metro/split.server.js

# Terminal 2 — new project (user bundle only)
cd /path/to/new-project
node metro/split.server.js
```

---

## Custom Dependencies Per Project (e.g. Firebase)

The shared vendor bundle includes **every** `node_modules` module that the
base project sees. If another project (proj2) installs an extra package
(e.g. `firebase`) that the base project does NOT have, that package will
**not** be in the shared vendor bundle.

### Option A — Include unique deps in the user bundle (recommended)

Modify `split.serializer.js` (or pass config) so the user bundle's
`processModuleFilter` also passes through project-specific extra packages:

```js
// In split.serializer.js — user filter
const SHARED_VENDOR_ROOTS = [
  '/node_modules/react/',
  '/node_modules/react-native/',
  // ... the full shared set
];

// During user bundle:
processModuleFilter: (m) => {
  if (!IS_NODE_MODULE.test(m.path)) return true;   // project file — always include
  // include node_modules that are NOT in the shared vendor
  return !SHARED_VENDOR_ROOTS.some(root => m.path.includes(root));
}
```

This keeps firebase exclusively in proj2's user bundle. No changes to the
base project or other projects.

### Option B — Add the package to the base project (simple but wasteful)

Install firebase in the base project too. It will be compiled into the
shared vendor bundle for all projects, even those that don't use it. Fine
for small packages, wasteful for large ones like firebase.

### Option C — Each project serves its own full vendor bundle

Remove cross-project vendor sharing for proj2. proj2 loads its own vendor
from its own port. Simple but defeats the purpose of sharing.

---

## HMR (Hot Module Replacement)

HMR works automatically because:
- The vendor bundle includes the full Metro HMR client (part of preModules).
- The HMR client connects to `/hot` on whichever server served the vendor
  bundle (port 8081) and registers `index.js` as the watched entry point.
- When project source files change, the user bundle is re-fetched. The HMR
  client applies the update without a full page reload.
- Node_modules changes require a full page reload (vendor re-fetch), which
  is expected — those almost never change in development.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| `__d is not defined` or `__DEV__ is not defined` | preModules filtered out of vendor | Ensure `preModulePaths.has(m.path)` check is in vendor filter |
| Blank screen, no errors | CSS height: 0 on root container | Add `#root > div { height: 100vh; }` to `public/index.html` |
| `(0, _foo.default) is not a function` | Module ID hash collision | Upgrade to 48-bit IDs in `stable-module-ids.js`; check console for collision warnings |
| `Unable to resolve /path/to/other-project/async-require.js` | Metro transform cache shared across projects (Metro omits `asyncRequireModulePath` from cache key) | Add `config.cacheVersion = crypto.createHash('md5').update(projectRoot).digest('hex')` |
| User bundle modules return `undefined` | `stable-module-ids.js` not used in both projects → ID mismatch | Add `createModuleIdFactory: createStableModuleIdFactory` to both `metro.config.js` files |
| Port conflict | Two servers on same port | Edit `port:` in `split.server.js` for each project |
