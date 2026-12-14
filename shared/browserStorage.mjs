const reportStorageError = (operation, storageName, error) => {
  console.warn(`Could not ${operation} browser ${storageName}:`, {
    name: error?.name,
    code: error?.code,
  });
};

const getStorage = (storageName) => {
  if (typeof window === 'undefined') return null;

  try {
    return window[storageName] || null;
  } catch (error) {
    reportStorageError('access', storageName, error);
    return null;
  }
};

const readItem = (storageName, key) => {
  const storage = getStorage(storageName);
  if (!storage) return null;

  try {
    return storage.getItem(key);
  } catch (error) {
    reportStorageError('read from', storageName, error);
    return null;
  }
};

const writeItem = (storageName, key, value) => {
  const storage = getStorage(storageName);
  if (!storage) return false;

  try {
    storage.setItem(key, value);
    return true;
  } catch (error) {
    reportStorageError('write to', storageName, error);
    return false;
  }
};

export const readLocalStorage = (key) => readItem('localStorage', key);
export const readSessionStorage = (key) => readItem('sessionStorage', key);
export const writeLocalStorage = (key, value) => writeItem('localStorage', key, value);
export const writeSessionStorage = (key, value) => writeItem('sessionStorage', key, value);

export const removeSessionStorage = (key) => {
  const storage = getStorage('sessionStorage');
  if (!storage) return false;

  try {
    storage.removeItem(key);
    return true;
  } catch (error) {
    reportStorageError('remove from', 'sessionStorage', error);
    return false;
  }
};

export const getLocalStorageKeys = () => {
  const storage = getStorage('localStorage');
  if (!storage) return [];

  try {
    return Object.keys(storage);
  } catch (error) {
    reportStorageError('list keys in', 'localStorage', error);
    return [];
  }
};
