import type { FeedbackKind } from "@deephaus/shared";

const SUBJECTS: Record<FeedbackKind, string> = {
  bug: "Your Dekki bug report",
  feature: "Your Dekki feature request",
  feedback: "Your Dekki feedback",
};

/** Some mail apps drop a link much longer than this many quoted characters makes. */
const MAX_QUOTE_CHARS = 600;

/** A link that starts an email to the sender, with what they wrote quoted below. */
export function feedbackMailto(
  email: string,
  item: { kind: FeedbackKind; message: string },
  sentOn: string,
): string {
  // By character, so an emoji at the cut isn't split, which can't be encoded.
  const chars = [...item.message];
  const message = chars.length > MAX_QUOTE_CHARS ? `${chars.slice(0, MAX_QUOTE_CHARS).join("")}…` : item.message;
  const quote = message
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\r\n");
  const body = `Hi,\r\n\r\n\r\n\r\nOn ${sentOn}, you wrote:\r\n${quote}`;
  return `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(SUBJECTS[item.kind])}&body=${encodeURIComponent(body)}`;
}

/** Apple's "Hide My Email" addresses only take mail from senders registered with Apple. */
export function isAppleRelay(email: string): boolean {
  return email.toLowerCase().endsWith("@privaterelay.appleid.com");
}
