const PRODUCTION_MEDIA_API_URL = 'https://nexa-strike.com/api/media';
const PRODUCTION_MEDIA_API_ORIGIN = 'https://nexa-strike.com';
const MEDIA_API_PATH = '/api/media';
const MEDIA_API_ERROR = 'Media API configuration is invalid for this build';

const isLoopbackHost = (hostname) => (
  hostname === 'localhost'
  || hostname === '127.0.0.1'
  || hostname === '::1'
  || hostname === '[::1]'
);

const parseApiUrl = (value) => {
  if (typeof value !== 'string' || value.trim() !== value || value === '') {
    throw new Error(MEDIA_API_ERROR);
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(MEDIA_API_ERROR);
  }

  if (
    !['http:', 'https:'].includes(url.protocol)
    || url.username
    || url.password
    || url.search
    || url.hash
    || url.pathname !== MEDIA_API_PATH
    || url.href !== value
  ) {
    throw new Error(MEDIA_API_ERROR);
  }

  return url;
};

const parseAllowedOrigins = (value) => {
  if (typeof value !== 'string' || value.trim() === '') return new Set();

  const entries = value.split(',').map((entry) => entry.trim());
  if (entries.some((entry) => entry === '' || entry.includes('*'))) {
    throw new Error(MEDIA_API_ERROR);
  }

  const origins = new Set();
  for (const entry of entries) {
    let url;
    try {
      url = new URL(entry);
    } catch {
      throw new Error(MEDIA_API_ERROR);
    }

    if (
      url.protocol !== 'https:'
      || url.username
      || url.password
      || url.pathname !== '/'
      || url.search
      || url.hash
      || url.origin !== entry
    ) {
      throw new Error(MEDIA_API_ERROR);
    }
    origins.add(url.origin);
  }
  return origins;
};

export const resolveMediaApiUrl = ({
  environment,
  url: configuredUrl,
  allowedOrigins,
  mode,
  isDevelopmentServer,
  isProductionBuild,
  runtimeOrigin,
}) => {
  if (
    typeof mode !== 'string'
    || mode === ''
    || typeof isDevelopmentServer !== 'boolean'
    || typeof isProductionBuild !== 'boolean'
    || isDevelopmentServer === isProductionBuild
    || (isProductionBuild && mode === 'development')
  ) {
    throw new Error(MEDIA_API_ERROR);
  }

  const url = parseApiUrl(configuredUrl);

  if (environment === 'local') {
    if (!isLoopbackHost(url.hostname)) throw new Error(MEDIA_API_ERROR);
    return url.href;
  }

  if (environment === 'staging') {
    const origins = parseAllowedOrigins(allowedOrigins);
    if (
      url.protocol !== 'https:'
      || url.origin === PRODUCTION_MEDIA_API_ORIGIN
      || !origins.has(url.origin)
    ) {
      throw new Error(MEDIA_API_ERROR);
    }
    return url.href;
  }

  // Runtime origin blocks normal local launches but is not signed build provenance.
  if (
    environment === 'production'
    && mode === 'production'
    && isDevelopmentServer === false
    && isProductionBuild === true
    && runtimeOrigin === PRODUCTION_MEDIA_API_ORIGIN
    && url.href === PRODUCTION_MEDIA_API_URL
  ) {
    return url.href;
  }

  throw new Error(MEDIA_API_ERROR);
};

export const requestMediaApi = async ({
  configuration,
  getAccessToken,
  payload,
  fetchImpl = globalThis.fetch,
}) => {
  const url = resolveMediaApiUrl(configuration);
  const token = await getAccessToken();
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error('Media service is unavailable. Please try again.');
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('Media service returned an invalid response');
  }
  if (!response.ok) throw new Error(result.error || 'Media request failed');
  return result;
};
