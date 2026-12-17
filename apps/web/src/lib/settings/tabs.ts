export const SETTINGS_TABS = [
  "account",
  "billing",
  "university",
  "study",
  "reminders",
  "controller",
  "generation",
  "connections",
  "appearance",
  "downloads",
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number];

export const SETTINGS_TAB_LABELS: Record<SettingsTab, string> = {
  account: "Account",
  appearance: "Appearance",
  study: "Study",
  controller: "Controller",
  generation: "Card generation",
  reminders: "Reminders",
  billing: "Usage & billing",
  university: "University",
  downloads: "Offline downloads",
  connections: "Connections",
};

/** The side nav's headings, in order; the phone's Settings list follows the same order. */
export const SETTINGS_GROUPS: ReadonlyArray<{ label: string; tabs: readonly SettingsTab[] }> = [
  { label: "Account", tabs: ["account", "billing", "university"] },
  { label: "Studying", tabs: ["study", "reminders", "controller"] },
  { label: "Creating", tabs: ["generation", "connections"] },
  { label: "App", tabs: ["appearance", "downloads"] },
];

export function isSettingsTab(value: string | null | undefined): value is SettingsTab {
  return (SETTINGS_TABS as readonly (string | null | undefined)[]).includes(value);
}

export function settingsPath(tab: SettingsTab = "account"): string {
  return `/settings/${tab}`;
}

/**
 * Old links carry the tab as `?settings=<tab>` on any page: the OAuth and
 * checkout round-trips, /profile, emails. Keep every other param so billing
 * flags, `discount_code` and the `notion`/`googleDrive` results reach the tab.
 */
export function settingsRedirectFromQuery(params: URLSearchParams): string | null {
  const tab = params.get("settings");
  if (!isSettingsTab(tab)) return null;
  const rest = new URLSearchParams(params);
  rest.delete("settings");
  const query = rest.toString();
  return query ? `${settingsPath(tab)}?${query}` : settingsPath(tab);
}
