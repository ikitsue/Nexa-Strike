const allowedTicketCategories = new Set([
  "bug",
  "feature",
  "account",
  "other",
  "ban_appeal",
]);

const jwtPattern = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/**
 * @param {string | null} authorization
 * @param {string | null} apiKey
 * @returns {string | null}
 */
export const getTicketAccessToken = (authorization, apiKey) => {
  if (typeof authorization !== "string") return null;

  const token = authorization.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token || token === apiKey || !jwtPattern.test(token)) return null;
  return token;
};

/**
 * @param {{ id?: unknown, email?: unknown, is_anonymous?: unknown } | null | undefined} authUser
 * @returns {string | null}
 */
export const getVerifiedTicketOwnerId = (authUser) => {
  if (
    typeof authUser?.id !== "string" ||
    typeof authUser.email !== "string" ||
    !authUser.email ||
    authUser.is_anonymous === true
  ) {
    return null;
  }
  return authUser.id;
};

/** @param {unknown} category */
export const isAllowedTicketCategory = (category) =>
  typeof category === "string" && allowedTicketCategories.has(category);
