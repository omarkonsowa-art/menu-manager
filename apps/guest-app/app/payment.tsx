import { useEffect } from "react";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";

/**
 * mabroom://payment?id=…: where the payment page sends the guest back. On iOS the browser sheet catches
 * it and this screen never shows; on Android the link can open the app, so close the sheet and step
 * back to the order, which is already checking the payment.
 */
WebBrowser.maybeCompleteAuthSession();

export default function PaymentReturn() {
  useEffect(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, []);
  return null;
}
