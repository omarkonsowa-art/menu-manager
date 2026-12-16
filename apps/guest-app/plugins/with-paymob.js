/**
 * Paymob's native SDK (paymob-reactnative) in the Expo build: what its install guide asks for by hand,
 * applied on every prebuild so it can't be lost.
 *  - Android: its bundled Maven repo (node_modules/paymob-reactnative/android/libs) and jitpack in the
 *    project build.gradle, and dataBinding on in the app build.gradle.
 *  - iOS: Apple Pay ("in-app payments") for our own Apple merchant ID, only when APPLE_PAY_MERCHANT_ID is
 *    set as an EAS environment variable (a build without it just has no Apple Pay; signing a merchant ID
 *    the Apple account doesn't have would fail the build).
 */
const { withAndroidManifest, withAppBuildGradle, withEntitlementsPlist, withProjectBuildGradle } = require("@expo/config-plugins");

const LOCAL_REPO = `    maven { url "$rootDir/../node_modules/paymob-reactnative/android/libs" }`;
const JITPACK = `    maven { url "https://jitpack.io" }`;

function addRepos(gradle) {
  if (gradle.includes("paymob-reactnative/android/libs")) return gradle;
  // Expo's template already lists jitpack; add it only where it's missing.
  const REPOS = /jitpack\.io/.test(gradle) ? LOCAL_REPO : `${LOCAL_REPO}\n${JITPACK}`;
  // The allprojects { repositories { ... } } block every module resolves from.
  const at = gradle.search(/allprojects\s*\{\s*repositories\s*\{/);
  if (at < 0) throw new Error("with-paymob: no allprojects { repositories { } } in android/build.gradle");
  const open = gradle.indexOf("{", gradle.indexOf("repositories", at)) + 1;
  return `${gradle.slice(0, open)}\n${REPOS}${gradle.slice(open)}`;
}

function addDataBinding(gradle) {
  if (/dataBinding\s*(=\s*)?true/.test(gradle)) return gradle;
  const at = gradle.search(/\nandroid\s*\{/);
  if (at < 0) throw new Error("with-paymob: no android { } in android/app/build.gradle");
  const open = gradle.indexOf("{", at) + 1;
  return `${gradle.slice(0, open)}\n    buildFeatures {\n        dataBinding = true\n    }\n${gradle.slice(open)}`;
}

module.exports = function withPaymob(config, { merchantId } = {}) {
  config = withAndroidManifest(config, (c) => {
    const manifest = c.modResults.manifest;
    manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";
    const application = manifest.application?.[0];
    if (!application) throw new Error("with-paymob: no application in AndroidManifest.xml");
    const replace = new Set((application.$["tools:replace"] ?? "").split(",").map((v) => v.trim()).filter(Boolean));
    replace.add("android:enableOnBackInvokedCallback");
    application.$["tools:replace"] = [...replace].join(",");
    return c;
  });
  config = withProjectBuildGradle(config, (c) => {
    c.modResults.contents = addRepos(c.modResults.contents);
    return c;
  });
  config = withAppBuildGradle(config, (c) => {
    c.modResults.contents = addDataBinding(c.modResults.contents);
    return c;
  });
  if (merchantId)
    config = withEntitlementsPlist(config, (c) => {
      const list = new Set(c.modResults["com.apple.developer.in-app-payments"] ?? []);
      list.add(merchantId);
      c.modResults["com.apple.developer.in-app-payments"] = [...list];
      return c;
    });
  return config;
};

module.exports.addRepos = addRepos;
module.exports.addDataBinding = addDataBinding;
