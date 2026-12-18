export const getContactTicketAccessState = ({ authStatus, profileStatus, user }) => {
  if (authStatus === 'unauthenticated') return 'signed_out';
  if (authStatus === 'loading') return 'auth_loading';
  if (authStatus === 'authenticated' && profileStatus === 'loading') {
    return 'profile_loading';
  }
  if (
    authStatus === 'authenticated'
    && profileStatus === 'resolved'
    && typeof user?.authUserId === 'string'
    && user.authUserId.length > 0
  ) {
    return 'ready';
  }
  return 'profile_unavailable';
};

export const invokeTicketCreateIfProfileResolved = (authState, createTicket) => {
  const accessState = getContactTicketAccessState(authState);
  if (accessState !== 'ready') return { accessState, request: null };

  return { accessState, request: createTicket() };
};
