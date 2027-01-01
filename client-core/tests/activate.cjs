// Node test processes have no esbuild injection. Require the compiled module,
// failing the suite at startup if the tested artifact was never produced.
globalThis.__SEROTINE_CLIENT__ = require('../pkg/serotine_client_compat.js')
require("node:assert/strict").equal(typeof globalThis.__SEROTINE_CLIENT__.messagingModel, "function")
