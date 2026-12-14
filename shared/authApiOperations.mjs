import {
  isValidAuthUserId,
  ProfileResolutionError,
  requireResolvedProfile,
} from './profileResolution.mjs';

const requireAccessToken = (accessToken) => {
  if (typeof accessToken !== 'string' || accessToken.trim() === '') {
    throw new Error('Authenticated session is unavailable');
  }

  return accessToken;
};

const resolveSessionProfile = async (supabase, session) => {
  const expectedAuthUserId = session?.user?.id;
  if (!isValidAuthUserId(expectedAuthUserId)) {
    throw new ProfileResolutionError('technical_error');
  }

  return requireResolvedProfile(supabase, expectedAuthUserId);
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
      const userData = await resolveSessionProfile(supabase, authData.session);

      return { data: userData, token: accessToken };
    } catch (error) {
      if (error instanceof ProfileResolutionError) throw error;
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

      const userData = await resolveSessionProfile(supabase, data.session);

      return { data: userData, token: accessToken };
    } catch (error) {
      if (error instanceof ProfileResolutionError) throw error;
      throw new Error(error.message || 'Login failed');
    }
  },
});
