import type { Locale } from "@menu/core";
import type { MenuData, OrderLine } from "./view";

/**
 * What the menu page hands the checkout script (src/checkout.ts) once it has loaded. Types only,
 * so the menu page carries none of the checkout's code.
 */
export interface CheckoutContext {
  /** The QR token of this menu: orders go to /m/<token>/order. */
  token: string;
  lang: Locale;
  data: MenuData;
  lines: OrderLine[];
  /** Draws the checkout in the Order sheet, in place. */
  sheet(html: string): HTMLElement;
  /** Back to the Order. */
  back(): void;
  close(): void;
  /** The order went through: empty the guest's Order. */
  placed(): void;
  /** Set when the guest comes back from paying online (?payment=…): show how the payment went. */
  payment?: string;
}

declare global {
  interface Window {
    menuCheckout?: (ctx: CheckoutContext) => void;
  }
}
