/**
 * app.json plus the map: @rnmapbox/maps on iOS and Android (the dashboard uses Mapbox too). Set
 * MAPBOX_PUBLIC_TOKEN (a pk... public token) as an EAS environment variable, never in this repo;
 * without it the map shows blank and the pin still works from "Use my location".
 * Paymob's native SDK (plugins/with-paymob.js): APPLE_PAY_MERCHANT_ID (merchant.com.mabroom...), also an
 * EAS environment variable, turns Apple Pay on in the iPhone build once that merchant ID exists in
 * Apple's account and is linked in Paymob.
 */
module.exports = ({ config }) => ({
  ...config,
  extra: { ...(config.extra ?? {}), mapboxToken: process.env.MAPBOX_PUBLIC_TOKEN },
  plugins: [
    ...(config.plugins ?? []),
    ["@rnmapbox/maps", { RNMapboxMapsImpl: "mapbox" }],
    ["./plugins/with-paymob", { merchantId: process.env.APPLE_PAY_MERCHANT_ID }],
  ],
});
