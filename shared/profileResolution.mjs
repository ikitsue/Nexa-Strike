const PROFILE_STATUSES = new Set([
  'resolved',
  'not_found',
  'reconciliation_required',
  'identity_conflict',
]);

const PROFILE_ERROR_MESSAGES = {
  not_found: 'No profile is available for this account',
  reconciliation_required: 'The account profile requires reconciliation',
  identity_conflict: 'The account profile identity is inconsistent',
  technical_error: 'The account profile could not be loaded',
};

export const isValidAuthUserId = (authUserId) => (
  typeof authUserId === 'string'
  && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(authUserId)
);

export const isResolvedProfile = (profile) => (
  profile !== null
  && typeof profile === 'object'
  && !Array.isArray(profile)
  && Number.isSafeInteger(profile.id)
  && profile.id > 0
  && typeof profile.email === 'string'
  && profile.email.trim() !== ''
  && (profile.role === 'admin' || profile.role === 'user')
  && typeof profile.banned === 'boolean'
);

const technicalError = (error) => ({
  status: 'technical_error',
  profile: null,
  user: null,
  error,
});

export class ProfileResolutionError extends Error {
  constructor(status) {
    super(PROFILE_ERROR_MESSAGES[status] || PROFILE_ERROR_MESSAGES.technical_error);
    this.name = 'ProfileResolutionError';
    this.status = PROFILE_STATUSES.has(status) ? status : 'technical_error';
  }
}

export const resolveMyProfile = async (supabase, authUserId) => {
  let resolvedAuthUserId = authUserId;
  if (resolvedAuthUserId === undefined) {
    try {
      const { data, error } = await supabase.auth.getUser();
      if (error) return technicalError(error);
      resolvedAuthUserId = data?.user?.id;
    } catch (error) {
      return technicalError(error);
    }
  }

  if (!isValidAuthUserId(resolvedAuthUserId)) {
    return technicalError(new Error('Invalid authenticated user ID'));
  }

  let response;
  try {
    response = await supabase.rpc('get_my_profile');
  } catch (error) {
    return technicalError(error);
  }

  if (response?.error) {
    return technicalError(response.error);
  }

  const result = response?.data;
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return technicalError(new Error('Invalid profile RPC response'));
  }

  if (result.status === 'resolved') {
    const profile = result.profile;
    if (!isResolvedProfile(profile)) {
      return technicalError(new Error('Invalid resolved profile payload'));
    }

    return { status: 'resolved', profile };
  }

  if (PROFILE_STATUSES.has(result.status) && result.profile == null) {
    return {
      status: result.status,
      reason: typeof result.reason === 'string' ? result.reason : null,
      profile: null,
      user: null,
    };
  }

  return technicalError(new Error('Invalid profile resolution status'));
};

export const requireResolvedProfile = async (supabase, expectedAuthUserId) => {
  let initialData;
  let initialError;
  try {
    ({ data: initialData, error: initialError } = await supabase.auth.getUser());
  } catch {
    throw new ProfileResolutionError('technical_error');
  }

  const resolvedAuthUserId = initialData?.user?.id;
  if (
    initialError
    || !isValidAuthUserId(resolvedAuthUserId)
    || (expectedAuthUserId !== undefined && expectedAuthUserId !== resolvedAuthUserId)
  ) {
    throw new ProfileResolutionError('technical_error');
  }

  const resolution = await resolveMyProfile(supabase, resolvedAuthUserId);
  let currentData;
  let currentError;
  try {
    ({ data: currentData, error: currentError } = await supabase.auth.getUser());
  } catch {
    throw new ProfileResolutionError('technical_error');
  }

  if (currentError || currentData?.user?.id !== resolvedAuthUserId) {
    throw new ProfileResolutionError('technical_error');
  }
  if (resolution.status !== 'resolved') {
    throw new ProfileResolutionError(resolution.status);
  }
  return resolution.profile;
};

export const getCurrentUserProfile = async (supabase, expectedAuthUserId) => {
  const { data: initialData, error: initialError } = await supabase.auth.getUser();
  if (initialError) throw initialError;

  const authUserId = initialData?.user?.id;
  if (
    !isValidAuthUserId(authUserId)
    || (expectedAuthUserId !== undefined && authUserId !== expectedAuthUserId)
  ) {
    throw new ProfileResolutionError('technical_error');
  }

  const resolution = await resolveMyProfile(supabase, authUserId);
  const { data: currentData, error: currentError } = await supabase.auth.getUser();
  if (currentError) throw currentError;

  if (
    currentData?.user?.id !== authUserId
    || (expectedAuthUserId !== undefined && currentData?.user?.id !== expectedAuthUserId)
  ) {
    throw new ProfileResolutionError('technical_error');
  }

  if (resolution.status !== 'resolved') {
    throw new ProfileResolutionError(resolution.status);
  }

  return { ...resolution.profile, authUserId };
};
