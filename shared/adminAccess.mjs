export const isActiveAdminProfile = (user) => (
  user?.role === 'admin'
  && user?.banned === false
);
