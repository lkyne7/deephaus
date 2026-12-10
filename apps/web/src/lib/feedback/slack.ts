import "server-only";

import { feedbackKindLabel, type FeedbackContext, type FeedbackKind, type FeedbackSurface } from "@deephaus/shared";

const SURFACES: Record<FeedbackSurface, string> = {
  web: "Web",
  desktop: "Desktop app",
  ios: "iPhone app",
  android: "Android app",
};

const ICONS: Record<FeedbackKind, string> = { bug: "🐞", feature: "💡", feedback: "💬" };

type Alert = {
  id: string;
  kind: FeedbackKind;
  message: string;
  surface: FeedbackSurface;
  context: FeedbackContext;
  screenshots: number;
  /** The sender's account email, so the team can write to them. */
  email: string | null;
};

/**
 * The Slack message for one report. What the person wrote goes in plain-text
 * blocks, so it can't mention the channel or hide a link. Screenshots stay in
 * the admin page.
 */
export function slackMessage(alert: Alert, origin: string) {
  const title = `${ICONS[alert.kind]} New ${feedbackKindLabel(alert.kind).toLowerCase()}`;
  const text = alert.message.length > 1500 ? `${alert.message.slice(0, 1500)}…` : alert.message;
  const details = [
    alert.email,
    SURFACES[alert.surface],
    alert.context.page,
    alert.screenshots ? `${alert.screenshots} screenshot${alert.screenshots === 1 ? "" : "s"}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    // The notification preview. No user text: Slack would format it.
    text: title,
    blocks: [
      { type: "header", text: { type: "plain_text", text: title, emoji: true } },
      { type: "section", text: { type: "plain_text", text, emoji: false } },
      { type: "context", elements: [{ type: "plain_text", text: details, emoji: false }] },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            text: { type: "plain_text", text: "Open in admin" },
            url: `${origin}/admin?tab=feedback&item=${alert.id}`,
          },
        ],
      },
    ],
  };
}

/**
 * Post a new report to the team's Slack channel. Does nothing until
 * FEEDBACK_SLACK_WEBHOOK_URL is set, and never throws: the report is saved
 * already, and the admin page has it.
 */
export async function alertSlack(alert: Alert, origin: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const url = env.FEEDBACK_SLACK_WEBHOOK_URL;
  if (!url) return;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(slackMessage(alert, origin)),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) console.error("[feedback] Slack refused the alert", response.status);
  } catch (error) {
    // The name only: a message can carry the webhook's address, which is a secret.
    console.error("[feedback] could not reach Slack", error instanceof Error ? error.name : "unknown");
  }
}
