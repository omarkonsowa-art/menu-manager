import { useEffect, useRef, useState } from "react";
import { Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View, type TextInputInstance } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ApiError, askCode, checkCode, type CodeSent } from "../src/api";
import { useI18n } from "../src/i18n";
import { Grain, Rise, useOpened } from "../src/motion";
import { useSession } from "../src/session";
import { useStore } from "../src/store";
import { colors } from "../src/theme";
import { Body, Button, Field, Heading, Strong, ui } from "../src/ui";

const LOGO = require("../assets/logo-cream.png");

type Step = { at: "phone" } | { at: "code"; phone: string; sent: CodeSent; sentAt: number } | { at: "name" } | { at: "address" };

/**
 * Sign in or create an account with a mobile number: number, then the 6-digit code, then a name the
 * first time. The app opens here until someone is signed in (see Gate in _layout). Same screen for
 * new and returning guests: the server makes the account on the first code.
 */
export default function LoginScreen() {
  const session = useSession();
  const store = useStore();
  const { t, lang, rtl, font } = useI18n();
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<Step>(session.token && !session.customer?.name ? { at: "name" } : { at: "phone" });
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState(session.customer?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const codeInput = useRef<TextInputInstance>(null);
  const phoneInput = useRef<TextInputInstance>(null);
  // Raise the keyboard only once the opening screen has gone, not under it (Omar, 12 Dec).
  const opened = useOpened();
  useEffect(() => {
    if (!opened || step.at !== "phone") return;
    const id = setTimeout(() => phoneInput.current?.focus(), 200);
    return () => clearTimeout(id);
  }, [opened, step.at]);

  useEffect(() => {
    if (step.at !== "code") return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [step.at]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : t.somethingWrong);
    } finally {
      setBusy(false);
    }
  };

  const send = (number: string, channel?: "sms" | "whatsapp") =>
    run(async () => {
      if (number.replace(/\D/g, "").length < 10) throw new ApiError(400, t.needMobile);
      const sent = await askCode(number, lang, channel);
      setCode("");
      setStep({ at: "code", phone: number, sent, sentAt: Date.now() });
      setTimeout(() => codeInput.current?.focus(), 250);
    });

  const verify = (phoneNumber: string, typed: string) =>
    run(async () => {
      const r = await checkCode(phoneNumber, typed, lang);
      await session.signedIn(r.token, r.customer);
      if (!r.customer.name) setStep({ at: "name" });
      else router.replace("/");
    });

  // A new account with no saved address is asked for one next, with Later to skip.
  const saveName = () =>
    run(async () => {
      await session.setName(name.trim());
      if (store.addresses.length) router.replace("/");
      else setStep({ at: "address" });
    });

  const addAddress = () => {
    router.replace("/");
    router.push("/address");
  };

  const onCode = (v: string) => {
    const digits = v.replace(/\D/g, "").slice(0, 6);
    setCode(digits);
    if (digits.length === 6 && step.at === "code" && !busy) void verify(step.phone, digits);
  };

  const wait = step.at === "code" ? Math.max(0, Math.ceil(step.sent.resendIn - (now - step.sentAt) / 1000)) : 0;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1 }}>
        <View style={[styles.top, { paddingTop: insets.top + 28 }]}>
          <Grain />
          <Image source={LOGO} style={styles.logo} resizeMode="contain" accessibilityLabel="Mabroom" />
          <Heading style={styles.hero}>{step.at === "address" ? t.addressAskTitle : step.at === "name" ? t.nameTitle : step.at === "code" ? t.codeTitle : t.signInTitle}</Heading>
          <Body style={styles.lead}>{step.at === "address" ? t.addressBody : step.at === "name" ? t.nameBody : step.at === "code" ? t.codeSentTo(step.phone, step.sent.channel) : t.signInBody}</Body>
        </View>

        <View style={[styles.body, { paddingBottom: insets.bottom + 28 }]}>
          {step.at === "phone" && (
            <Rise>
              <View style={styles.gap}>
                <Field
                  label={t.mobile}
                  value={phone}
                  onChangeText={setPhone}
                  placeholder="01xxxxxxxxx"
                  keyboardType="phone-pad"
                  autoComplete="tel"
                  textContentType="telephoneNumber"
                  inputRef={phoneInput}
                  returnKeyType="send"
                  onSubmitEditing={() => void send(phone)}
                  style={{ direction: "ltr" }}
                />
                <Button label={busy ? t.sendingCode : t.sendCode} onPress={() => void send(phone)} disabled={busy || !phone.trim()} />
              </View>
            </Rise>
          )}

          {step.at === "code" && (
            <Rise>
              <View style={styles.gap}>
                {step.sent.testCode && (
                  <View style={styles.test}>
                    <Strong style={{ color: colors.ink }}>{t.testCode(step.sent.testCode)}</Strong>
                  </View>
                )}
                <TextInput
                  ref={codeInput}
                  value={code}
                  onChangeText={onCode}
                  keyboardType="number-pad"
                  textContentType="oneTimeCode"
                  autoComplete="sms-otp"
                  maxLength={6}
                  placeholder="••••••"
                  placeholderTextColor={colors.muted}
                  accessibilityLabel={t.codeTitle}
                  style={[ui.input, styles.code, { fontFamily: font.bodyBold }]}
                />
                <Button label={t.confirm} onPress={() => void verify(step.phone, code)} disabled={busy || code.length !== 6} />
                <View style={styles.links}>
                  <Pressable accessibilityRole="button" onPress={() => setStep({ at: "phone" })} hitSlop={8}>
                    <Strong style={styles.link}>{t.changeNumber}</Strong>
                  </Pressable>
                  {wait > 0 ? (
                    <Body style={styles.muted}>{t.resendIn(wait)}</Body>
                  ) : (
                    // A WhatsApp code that didn't come: the new one goes by SMS.
                    <Pressable accessibilityRole="button" onPress={() => void send(step.phone, step.sent.channel === "whatsapp" ? "sms" : undefined)} disabled={busy} hitSlop={8}>
                      <Strong style={styles.link}>{step.sent.channel === "whatsapp" ? t.resendSms : t.resend}</Strong>
                    </Pressable>
                  )}
                </View>
              </View>
            </Rise>
          )}

          {step.at === "name" && (
            <Rise>
              <View style={styles.gap}>
                <Field label={t.name} value={name} onChangeText={setName} autoComplete="name" textContentType="name" autoFocus returnKeyType="done" onSubmitEditing={() => name.trim().length > 1 && void saveName()} />
                <Button label={t.letsEat} onPress={() => void saveName()} disabled={busy || name.trim().length < 2} />
              </View>
            </Rise>
          )}

          {step.at === "address" && (
            <Rise>
              <View style={styles.gap}>
                <Button label={t.addAddressNow} onPress={addAddress} />
                <Button kind="plain" label={t.later} onPress={() => router.replace("/")} />
              </View>
            </Rise>
          )}

          {!!problem && (
            <View accessibilityLiveRegion="polite">
              <Body style={styles.problem}>{problem}</Body>
            </View>
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  top: { backgroundColor: colors.forest, paddingHorizontal: 24, paddingBottom: 28, gap: 10, overflow: "hidden" },
  logo: { width: 120, height: 70, marginBottom: 6 },
  hero: { color: colors.sunshine, fontSize: 34, lineHeight: 42 },
  lead: { color: colors.cream, fontSize: 15 },
  body: { padding: 24, gap: 14 },
  gap: { gap: 14 },
  test: { backgroundColor: colors.sunshine, borderWidth: 2, borderColor: colors.ink, borderRadius: 14, padding: 12 },
  code: { fontSize: 28, letterSpacing: 10, textAlign: "center", direction: "ltr" },
  links: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  link: { color: colors.forest, textDecorationLine: "underline" },
  muted: { color: colors.muted, fontSize: 13 },
  problem: { color: colors.tomato, fontSize: 14 },
});
