import { requestMediaApi as sendMediaApiRequest } from './mediaApiClient.mjs';

const getAccessToken = async (supabase) => {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!data.session?.access_token) throw new Error('You must be signed in to upload images');
  return data.session.access_token;
};

const requestMediaApi = (supabase, payload) => sendMediaApiRequest({
  configuration: {
    environment: import.meta.env?.VITE_MEDIA_API_ENV,
    url: import.meta.env?.VITE_MEDIA_API_URL,
    allowedOrigins: import.meta.env?.VITE_MEDIA_API_ALLOWED_ORIGINS,
    mode: import.meta.env?.MODE,
    isDevelopmentServer: import.meta.env?.DEV === true,
    isProductionBuild: import.meta.env?.PROD === true,
    runtimeOrigin: typeof window === 'undefined' ? undefined : window.location.origin,
  },
  getAccessToken: () => getAccessToken(supabase),
  payload,
});

export const uploadImageToR2 = async (supabase, file, kind, mapId = null) => {
  const extension = file?.name?.slice(file.name.lastIndexOf('.')).toLowerCase() || '';
  const contentType = file?.type || '';
  const size = file?.size;
  const { uploadUrl, key, headers } = await requestMediaApi(supabase, {
    action: 'presign',
    kind,
    mapId,
    extension,
    contentType,
    size,
  });

  const discardUpload = async () => {
    try {
      await requestMediaApi(supabase, { action: 'discard', key });
    } catch (cleanupError) {
      console.warn(
        'R2 staging cleanup was not completed; the staged object may remain:',
        cleanupError?.message || 'Unknown error',
      );
    }
  };

  let uploadResponse;
  try {
    uploadResponse = await fetch(uploadUrl, {
      method: 'PUT',
      headers,
      body: file,
    });
  } catch {
    await discardUpload();
    throw new Error('Image upload failed. Please try again.');
  }
  if (!uploadResponse.ok) {
    await discardUpload();
    throw new Error('Image upload failed. Please try again.');
  }

  try {
    const result = await requestMediaApi(supabase, { action: 'complete', key });
    if (result.r2Cleanup?.status === 'not_performed') {
      console.warn('Image was published, but its staging object was not deleted from R2.');
    }
    return result;
  } catch (error) {
    await discardUpload();
    throw error;
  }
};

export const deleteR2Image = async (supabase, url) => {
  if (!url || typeof url !== 'string') return { status: 'skipped' };
  if (!/^https:\/\//i.test(url) || url.startsWith(import.meta.env?.VITE_SUPABASE_URL || '')) {
    return { status: 'skipped' };
  }

  const result = await requestMediaApi(supabase, { action: 'delete', url });
  if (result?.alreadyDeleted || result?.status === 'completed') {
    return { status: 'completed' };
  }
  if (result?.status === 'pending' || result?.status === 'processing') {
    return { status: result.status, requestId: result.requestId };
  }
  return { status: 'unconfirmed' };
};

export const deleteR2Images = async (supabase, urls) => {
  const uniqueUrls = [...new Set(urls.filter(Boolean))];
  const results = await Promise.allSettled(uniqueUrls.map((url) => deleteR2Image(supabase, url)));
  const report = {
    requested: uniqueUrls.length,
    completed: 0,
    pending: 0,
    failed: 0,
    skipped: 0,
  };

  results.forEach((result) => {
    if (result.status === 'rejected') {
      report.failed += 1;
      console.error(
        'R2 image deletion request failed; the object may remain:',
        result.reason?.message || 'Unknown error',
      );
      return;
    }

    if (result.value.status === 'completed') {
      report.completed += 1;
    } else if (result.value.status === 'pending' || result.value.status === 'processing') {
      report.pending += 1;
      console.warn('R2 image deletion is pending; object removal is not confirmed.');
    } else if (result.value.status === 'skipped') {
      report.skipped += 1;
    } else {
      report.failed += 1;
      console.error('R2 image deletion response did not confirm object removal.');
    }
  });

  return report;
};
