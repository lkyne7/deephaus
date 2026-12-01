import { describe, expect, it } from "vitest";
import {
  invitationAnswer,
  invitationAnswerLabel,
  isInvitationSettled,
  rememberInvitationAnswer,
} from "../lib/inbox-invitations";

describe("inbox invitations", () => {
  it("still knows an invitation was answered after the inbox reloads it unanswered", () => {
    const reloaded = { id: "invite-1", data: { role: "maintainer" } };
    expect(invitationAnswer(reloaded)).toBeNull();
    rememberInvitationAnswer("invite-1", "accepted");
    expect(invitationAnswer(reloaded)).toBe("accepted");
    expect(invitationAnswer({ id: "invite-2", data: {} })).toBeNull();
  });

  it("goes by the item itself when it says how it was answered", () => {
    rememberInvitationAnswer("invite-3", "accepted");
    expect(invitationAnswer({ id: "invite-3", data: { answered: "declined" } })).toBe("declined");
  });

  it("treats an invitation the server reports as closed as answered", () => {
    expect(invitationAnswer({ id: "invite-4", data: {}, invitation_open: false })).toBe("answered");
    expect(invitationAnswer({ id: "invite-5", data: {}, invitation_open: true })).toBeNull();
    rememberInvitationAnswer("invite-6", "declined");
    expect(invitationAnswer({ id: "invite-6", data: {}, invitation_open: false })).toBe("declined");
  });

  it("reads the server's reply for an invitation that is already settled", () => {
    expect(isInvitationSettled(new Error("There is no invitation to answer"))).toBe(true);
    expect(isInvitationSettled(new Error("Request failed: 500"))).toBe(false);
    expect(isInvitationSettled("There is no invitation to answer")).toBe(false);
    expect(invitationAnswerLabel("answered")).toBe("Already answered");
    expect(invitationAnswerLabel("declined")).toBe("Declined");
  });
});
