const isAppOriginNavigation = (target, appUrl) => {
  try {
    return new URL(target).origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
};

const isHttpsExternalUrl = (value) => {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
};

const attachNavigationPolicy = (webContents, appUrl, openExternal, reportError) => {
  const preventCrossOriginNavigation = (event, url) => {
    if (!isAppOriginNavigation(url, appUrl)) event.preventDefault();
  };

  webContents.on('will-navigate', preventCrossOriginNavigation);
  webContents.on('will-redirect', preventCrossOriginNavigation);
  webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpsExternalUrl(url)) {
      Promise.resolve()
        .then(() => openExternal(url))
        .catch(reportError);
    }
    return { action: 'deny' };
  });
};

module.exports = {
  attachNavigationPolicy,
  isAppOriginNavigation,
  isHttpsExternalUrl,
};
