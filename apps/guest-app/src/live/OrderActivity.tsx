import { HStack, Image, ProgressView, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import { activityBackgroundTint, font, foregroundStyle, minimumScaleFactor, monospacedDigit, padding, tint } from "@expo/ui/swift-ui/modifiers";
import { createLiveActivity, type LiveActivityEnvironment } from "expo-widgets";
import type { LiveProps } from "./props";

/**
 * The order on the Lock Screen and in the Dynamic Island (iOS). Brand colours from the kit: forest
 * background, cream and sunshine text, an orange progress bar. The words arrive ready in the
 * guest's language (from the app, or from the server's APNs pushes), since a widget can't look
 * anything up. Name must match LIVE_ACTIVITY_NAME in apps/api/src/customer-push.ts.
 */
const OrderActivityLayout = (props: LiveProps, _env: LiveActivityEnvironment) => {
  "widget";
  const cream = "#F3E8CC";
  const sunshine = "#FFC926";
  const orange = "#F96015";
  const progress = props.steps > 1 ? Math.min(1, Math.max(0, props.step / (props.steps - 1))) : 1;
  const failed = props.status === "failed" || props.status === "cancelled";
  return {
    banner: (
      <VStack spacing={10} modifiers={[padding({ all: 16 }), activityBackgroundTint("#18542A")]}>
        <HStack spacing={10}>
          <Image systemName="takeoutbag.and.cup.and.straw.fill" size={26} color={sunshine} />
          <VStack spacing={2} alignment={props.rtl ? "trailing" : "leading"}>
            <Text modifiers={[font({ size: 18, weight: "heavy" }), foregroundStyle(sunshine), minimumScaleFactor(0.8)]}>{props.title}</Text>
            <Text modifiers={[font({ size: 13 }), foregroundStyle(cream)]}>{props.body}</Text>
          </VStack>
          <Spacer />
          {props.pin ? (
            <VStack spacing={0}>
              <Text modifiers={[font({ size: 11 }), foregroundStyle(cream)]}>PIN</Text>
              <Text modifiers={[font({ size: 20, weight: "black" }), monospacedDigit(), foregroundStyle(sunshine)]}>{props.pin}</Text>
            </VStack>
          ) : (
            <Text modifiers={[font({ size: 12, weight: "semibold" }), foregroundStyle(cream)]}>{props.number}</Text>
          )}
        </HStack>
        <ProgressView value={progress} modifiers={[tint(failed ? "#D52518" : orange)]} />
      </VStack>
    ),
    compactLeading: <Image systemName="takeoutbag.and.cup.and.straw.fill" color={orange} />,
    compactTrailing: <Text modifiers={[font({ size: 13, weight: "bold" }), foregroundStyle(sunshine)]}>{`${Math.min(props.step + 1, props.steps)}/${props.steps}`}</Text>,
    minimal: <Image systemName="takeoutbag.and.cup.and.straw.fill" color={orange} />,
    expandedLeading: <Image systemName="takeoutbag.and.cup.and.straw.fill" size={28} color={orange} />,
    expandedTrailing: props.pin ? (
      <Text modifiers={[font({ size: 18, weight: "black" }), monospacedDigit(), foregroundStyle(sunshine)]}>{props.pin}</Text>
    ) : (
      <Text modifiers={[font({ size: 12 }), foregroundStyle(cream)]}>{props.number}</Text>
    ),
    expandedCenter: <Text modifiers={[font({ size: 16, weight: "heavy" }), foregroundStyle(sunshine)]}>{props.title}</Text>,
    expandedBottom: (
      <VStack spacing={6}>
        <Text modifiers={[font({ size: 13 }), foregroundStyle(cream)]}>{props.body}</Text>
        <ProgressView value={progress} modifiers={[tint(failed ? "#D52518" : orange)]} />
      </VStack>
    ),
  };
};

export const OrderActivity = createLiveActivity<LiveProps>("OrderActivity", OrderActivityLayout);
