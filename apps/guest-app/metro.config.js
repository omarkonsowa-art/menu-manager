// The app sits outside the npm workspaces (its native dependencies would slow every CI install), so
// Expo's automatic monorepo setup doesn't apply. It only shares @menu/core, which has no dependencies:
// watch that one folder and resolve everything else from the app's own node_modules.
const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
config.watchFolders = [path.resolve(__dirname, "../../packages/core")];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, "node_modules")];
module.exports = config;
