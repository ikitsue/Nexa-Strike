const requireAccessToken = (accessToken) => {
  if (typeof accessToken !== 'string' || accessToken.trim() === '') {
    throw new Error('Authenticated session is unavailable');
  }

  return accessToken;
};

export const createAuthApiOperations = (supabase) => ({
  register: async (email, password, username, captchaToken) => {
    try {
      if (!captchaToken) {
        throw new Error('Captcha token not found. Please complete the captcha verification.');
      }

      const { data: authData, error: authError } = await supabase.auth.signUp({
        email,
        password,
        options: {
          captchaToken,
          data: {
            username,
          },
        },
      });
      if (authError) throw authError;

      if (!authData.session) {
        return { data: null, token: null, requiresEmailConfirmation: true };
      }

      const accessToken = requireAccessToken(authData.session.access_token);
      return { data: null, token: accessToken };
    } catch (error) {
      throw new Error(error.message || 'Registration failed');
    }
  },

  login: async (email, password, captchaToken) => {
    try {
      if (!captchaToken) {
        throw new Error('Captcha token not found. Please complete the captcha verification.');
      }

      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
        options: { captchaToken },
      });

      if (error) throw error;

      const accessToken = requireAccessToken(data?.session?.access_token);
      return { data: null, token: accessToken };
    } catch (error) {
      throw new Error(error.message || 'Login failed');
    }
  },
});
