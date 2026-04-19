// metro/stable-module-ids.js
//
// Hash-based createModuleIdFactory for cross-project vendor sharing.
//
// WHY this is needed:
//   Metro's default factory is a sequential counter (0, 1, 2, …) whose order
//   depends on the dependency graph traversal starting from each project's own
//   entry point.  Two projects with identical node_modules but different source
//   code will traverse node_modules in a different order and therefore assign
//   different numeric IDs to the same package.
//
//   When a shared vendor bundle (project A, port 8081) is combined with a user
//   bundle from a different project (project B, port 8082), every __d() call in
//   project B's user bundle uses _dependencyMap entries whose IDs were computed
//   by project B's Metro instance.  If those IDs don't match the IDs that the
//   vendor bundle used to register the same modules, every cross-bundle
//   require() call silently returns undefined → blank screen.
//
// HOW this works:
//   For node_modules files: derive the key from the path BELOW the last
//   /node_modules/ segment (e.g. "/node_modules/react/index.js").  This is the
//   same in every project that has the same package installed, regardless of
//   project root location or traversal order.
//
//   For project files: use the full absolute path, which is only consistent
//   within the same project (acceptable — project files are never shared across
//   the vendor/user boundary between different projects).
//
//   A 48-bit prefix of MD5 is used as the numeric ID (12 hex chars, safely
//   below Number.MAX_SAFE_INTEGER). Collision probability with ~5 000 modules
//   is under 1-in-a-billion. If a collision does occur the factory detects it,
//   logs a warning, and assigns a fallback sequential ID — the app still works.
//
// Usage (metro.config.js, both projects):
//   const createStableModuleIdFactory = require('./metro/stable-module-ids');
//   config.serializer = {
//     ...config.serializer,
//     createModuleIdFactory: createStableModuleIdFactory,
//   };

'use strict';

const crypto = require('crypto');

const NM_MARKER = `${require('path').sep}node_modules${require('path').sep}`;

// Fallback counter starts above the 48-bit hash space so it never aliases a
// real hash. We increment from this base for each collision detected.
const FALLBACK_BASE = 0x1_0000_0000_0000; // 2^48

module.exports = function createStableModuleIdFactory() {
  const fileToIdMap = new Map();  // filePath → id
  const idToFileMap = new Map();  // id → filePath (collision detection)
  let fallbackCounter = FALLBACK_BASE;

  return function stableModuleId(filePath) {
    let id = fileToIdMap.get(filePath);
    if (id != null) return id;

    // Normalise node_modules paths to be project-root-independent.
    const nmIdx = filePath.lastIndexOf(NM_MARKER);
    const key = nmIdx !== -1
      ? filePath.slice(nmIdx)   // e.g. /node_modules/react/index.js
      : filePath;               // project file — full absolute path

    // 48-bit unsigned integer from the first 12 hex chars of an MD5 hash.
    // Stays well below Number.MAX_SAFE_INTEGER (2^53-1).
    const hash = parseInt(
      crypto.createHash('md5').update(key).digest('hex').slice(0, 12),
      16
    );

    if (!idToFileMap.has(hash)) {
      id = hash;
    } else {
      // Collision — two different paths mapped to the same hash.
      // Assign a unique fallback ID and warn so the pair can be investigated.
      id = fallbackCounter++;
      console.warn(
        `[stable-module-ids] hash collision detected!\n` +
        `  existing : ${idToFileMap.get(hash)}\n` +
        `  collider : ${filePath}\n` +
        `  hash     : 0x${hash.toString(16)}\n` +
        `  fallback : ${id}`
      );
    }

    idToFileMap.set(id, filePath);
    fileToIdMap.set(filePath, id);
    return id;
  };
};
