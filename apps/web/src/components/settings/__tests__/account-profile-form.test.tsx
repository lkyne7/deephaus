// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const prepareImageForUpload = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/offline/db", () => ({ teardownPowerSync: vi.fn(), waitForPowerSyncUploads: vi.fn() }));
vi.mock("@/lib/notifications/client", () => ({ releaseThisDeviceBeforeSignOut: vi.fn() }));
vi.mock("@/components/settings/settings-shell", () => ({ SettingsLoadingState: () => null }));
vi.mock("@/lib/sources/prepare-image", () => ({ prepareImageForUpload }));

import { useState } from "react";
import { AccountSection } from "@/components/settings/account-section";
import type { SettingsProfile } from "@/components/settings/settings-shell";

const account = { id: "user-1", name: "Sam", email: "sam@example.com", initials: "S", memberSince: "May 2026" };
let root: Root;
let host: HTMLDivElement;

function Page() {
  const [profile, setProfile] = useState<SettingsProfile>({
    user_id: "user-1",
    username: "sam",
    full_name: "Sam",
    avatar_url: null,
    university_name: null,
    university_domain: null,
    university_email: null,
    university_email_verified_at: null,
  });
  return <AccountSection account={account} profile={profile} onProfileUpdated={setProfile} />;
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<Page />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("scales a photo to what the host accepts, and keeps a name still being typed", async () => {
  const small = new File(["small"], "me.jpg", { type: "image/jpeg" });
  prepareImageForUpload.mockResolvedValue(small);
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ avatar_url: "https://files.test/me.jpg" }),
  );
  vi.stubGlobal("fetch", fetchMock);

  const name = host.querySelector<HTMLInputElement>("#settings-full-name")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Samantha");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });

  const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const photo = new File(["large"], "me.jpg", { type: "image/jpeg" });
  Object.defineProperty(picker, "files", { value: [photo] });
  await act(async () => {
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });

  expect(prepareImageForUpload).toHaveBeenCalledWith(photo, 4 * 1024 * 1024);
  expect((fetchMock.mock.calls[0]![1].body as FormData).get("file")).toMatchObject({ size: small.size });
  expect(host.querySelector("img")?.getAttribute("src")).toBe("https://files.test/me.jpg");
  expect(name.value).toBe("Samantha");
});
