/**
 * app.json plus the map: @rnmapbox/maps on iOS and Android (the dashboard uses Mapbox too). Set
 * MAPBOX_PUBLIC_TOKEN (a pk... public token) as an EAS environment variable, never in this repo;
 * without it the map shows blank and the pin still works from "Use my location".
 */
module.exports = ({ config }) => ({
  ...config,
  extra: { ...(config.extra ?? {}), mapboxToken: process.env.MAPBOX_PUBLIC_TOKEN },
  plugins: [...(config.plugins ?? []), ["@rnmapbox/maps", { RNMapboxMapsImpl: "mapbox" }]],
});
