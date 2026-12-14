import assert from "node:assert/strict";
import test from "node:test";
import {
  getTicketAccessToken,
  getVerifiedTicketOwnerId,
  isAllowedTicketCategory,
} from "./ticketRequestPolicy.mjs";

test("ticket creation requires a bearer JWT distinct from the API key", () => {
  assert.equal(getTicketAccessToken(null, "anon-key"), null);
  assert.equal(getTicketAccessToken("Bearer anon-key", "anon-key"), null);
  assert.equal(getTicketAccessToken("Bearer sb_publishable_key", "anon-key"), null);
  assert.equal(
    getTicketAccessToken("Bearer header.payload.signature", "anon-key"),
    "header.payload.signature",
  );
});

test("the ticket owner comes from a verified Auth user with an email", () => {
  assert.equal(getVerifiedTicketOwnerId(null), null);
  assert.equal(getVerifiedTicketOwnerId({ id: "user-id" }), null);
  assert.equal(
    getVerifiedTicketOwnerId({
      id: "anonymous-user-id",
      email: "anonymous@example.test",
      is_anonymous: true,
    }),
    null,
  );
  assert.equal(
    getVerifiedTicketOwnerId({ id: "verified-user-id", email: "user@example.test" }),
    "verified-user-id",
  );
});

test("ticket category validation accepts only supported categories", () => {
  assert.equal(isAllowedTicketCategory("ban_appeal"), true);
  assert.equal(isAllowedTicketCategory("bug"), true);
  assert.equal(isAllowedTicketCategory("moderation"), false);
  assert.equal(isAllowedTicketCategory(null), false);
});
