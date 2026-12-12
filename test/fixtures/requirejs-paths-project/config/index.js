/*eslint-env node*/
// Fixture gmeConfig, shaped like a webgme app's config/index.js. webdot reads only
// requirejsPaths from it; the mongo settings below must never be used.
"use strict";

module.exports = {
  storage: { database: { type: "mongo" } },
  mongo: { uri: "mongodb://127.0.0.1:1/webdot-fixture-must-not-connect" },
  requirejsPaths: {
    "webdot-fixture-lib": "./src/common",
  },
};
