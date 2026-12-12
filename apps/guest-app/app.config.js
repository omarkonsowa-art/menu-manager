/**
 * app.json plus the map: react-native-maps uses Apple Maps on iOS (no key) and Google Maps on
 * Android, which needs a Maps SDK key. Set GOOGLE_MAPS_ANDROID_KEY as an EAS environment variable
 * (never in this repo); without it the Android map shows blank and the pin still works from
 * "Use my location".
 */
module.exports = ({ config }) => ({
  ...config,
  plugins: [...(config.plugins ?? []), ["react-native-maps", { androidGoogleMapsApiKey: process.env.GOOGLE_MAPS_ANDROID_KEY }]],
});
