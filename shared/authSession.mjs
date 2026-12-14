export const signOutCurrentSession = async (auth) => {
  const { error } = await auth.signOut({ scope: 'local' });
  if (error) throw error;
};
