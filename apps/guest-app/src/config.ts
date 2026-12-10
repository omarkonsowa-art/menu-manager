import Constants from "expo-constants";

interface Extra {
  brandSlug: string;
  guestBaseUrl: string;
  apiBaseUrl: string;
}

const extra = (Constants.expoConfig?.extra ?? {}) as Partial<Extra>;

/** Staging by default; production builds set these in app.json / eas.json. */
export const config: Extra = {
  brandSlug: extra.brandSlug ?? "mabroom",
  guestBaseUrl: extra.guestBaseUrl ?? "https://menu-test.crumblabs.app",
  apiBaseUrl: extra.apiBaseUrl ?? "https://admin-test.crumblabs.app/api",
};
