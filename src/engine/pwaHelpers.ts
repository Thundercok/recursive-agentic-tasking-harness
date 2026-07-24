const KEEP_AWAKE_STORAGE_KEY = 'rat.supervise.keepAwake';

export interface AppleDeviceEnv {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
}

/**
 * Detects iOS and iPadOS devices, including iPadOS 13+ Safari which reports a
 * Macintosh user agent alongside maxTouchPoints > 1.
 */
export function isAppleTouchDevice(env: AppleDeviceEnv): boolean {
  const ua = (env.userAgent ?? '').toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return true;
  const platform = (env.platform ?? '').toLowerCase();
  const touchPoints = typeof env.maxTouchPoints === 'number' ? env.maxTouchPoints : 0;
  if ((platform === 'macintel' || ua.includes('macintosh')) && touchPoints > 1) {
    return true;
  }
  return false;
}

export function isRunningStandalone(env: {
  matchMediaStandalone?: boolean;
  navigatorStandalone?: boolean;
}): boolean {
  return Boolean(env.matchMediaStandalone || env.navigatorStandalone);
}

export function readKeepAwakePref(storage?: Pick<Storage, 'getItem'> | null): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(KEEP_AWAKE_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function writeKeepAwakePref(
  enabled: boolean,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  if (!storage) return;
  try {
    storage.setItem(KEEP_AWAKE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export function shouldHoldWakeLock(params: {
  superviseMode: boolean;
  keepAwakeEnabled: boolean;
  hasActiveRun: boolean;
  documentHidden: boolean;
}): boolean {
  return (
    params.superviseMode &&
    params.keepAwakeEnabled &&
    params.hasActiveRun &&
    !params.documentHidden
  );
}
