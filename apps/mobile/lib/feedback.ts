import {
  FEEDBACK_IMAGE_TYPES,
  MAX_FEEDBACK_UPLOAD_BYTES,
  type FeedbackContext,
  type FeedbackKind,
} from "@deephaus/shared";
import * as Application from "expo-application";
import * as Device from "expo-device";
import { Dimensions, Platform } from "react-native";
import { api } from "@/lib/api";
import { posthog } from "@/lib/posthog";
import { typedImageUpload } from "./upload-media";

export type FeedbackShot = { uri: string; blob: Blob; filename: string };

/** What goes with a report so the problem can be found. The form says so. */
export function feedbackContext(): FeedbackContext {
  const { width, height } = Dimensions.get("window");
  const version = Application.nativeApplicationVersion ?? "development";
  const build = Application.nativeBuildVersion;
  return {
    version: build ? `${version} (${build})` : version,
    device: [Device.modelName, Device.osName, Device.osVersion].filter(Boolean).join(" "),
    screen: `${Math.round(width)}×${Math.round(height)}`,
  };
}

/** Reads a picked picture, refusing one the server wouldn't take. */
export async function readShot(asset: {
  uri: string;
  mimeType?: string | null;
  fileName?: string | null;
}): Promise<FeedbackShot> {
  const raw = await (await fetch(asset.uri)).blob();
  const { blob, filename } = typedImageUpload(raw, asset);
  if (!(FEEDBACK_IMAGE_TYPES as readonly string[]).includes(blob.type)) {
    throw new Error("Screenshots must be PNG, JPEG or WebP.");
  }
  return { uri: asset.uri, blob, filename };
}

/** As many of the new pictures as fit in one request with those already added. */
export function addShots<T extends { blob: { size: number } }>(
  current: T[],
  added: T[],
): { shots: T[]; tooLarge: boolean } {
  const shots = [...current];
  let total = current.reduce((sum, shot) => sum + shot.blob.size, 0);
  for (const shot of added) {
    if (total + shot.blob.size > MAX_FEEDBACK_UPLOAD_BYTES) continue;
    total += shot.blob.size;
    shots.push(shot);
  }
  return { shots, tooLarge: shots.length < current.length + added.length };
}

export async function sendFeedback(report: {
  id: string;
  kind: FeedbackKind;
  message: string;
  shots: FeedbackShot[];
}): Promise<void> {
  await api.sendFeedback({
    id: report.id,
    kind: report.kind,
    message: report.message,
    surface: Platform.OS === "ios" ? "ios" : "android",
    context: feedbackContext(),
    screenshots: report.shots,
  });
  posthog.capture("feedback_sent", { kind: report.kind, screenshots: report.shots.length });
}
