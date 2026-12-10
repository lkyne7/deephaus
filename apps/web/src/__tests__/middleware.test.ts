import { NextRequest, NextResponse } from "next/server";
import { expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/middleware", () => ({
  updateSession: async (request: NextRequest) => ({ response: NextResponse.next({ request }), signedIn: false }),
}));

import { middleware } from "@/middleware";
import { REQUEST_PATH_HEADER } from "@/lib/auth-next";

it("tells the page which address it is rendering, whatever the visitor sent", async () => {
  const response = await middleware(
    new NextRequest("https://app.test/community/deck-1?tab=cards", {
      headers: { [REQUEST_PATH_HEADER]: "/somewhere-else" },
    }),
  );
  expect(response.headers.get(`x-middleware-request-${REQUEST_PATH_HEADER}`)).toBe("/community/deck-1?tab=cards");
});
