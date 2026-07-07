export interface ShellEnvSnapshot {
  search?: string;
  hash?: string;
  hasWebKitMessageHandlers?: boolean;
}

function readBrowserEnv(): ShellEnvSnapshot {
  if (typeof window === 'undefined') {
    return {};
  }
  const webkit = (
    window as unknown as {
      webkit?: {
        messageHandlers?: Record<string, unknown>;
      };
    }
  ).webkit;
  const handlers = webkit?.messageHandlers;
  const hasHandlers = Boolean(
    handlers && (typeof handlers === 'object') && ('shell' in handlers || Object.keys(handlers).length > 0)
  );
  return {
    search: window.location?.search ?? '',
    hash: window.location?.hash ?? '',
    hasWebKitMessageHandlers: hasHandlers,
  };
}

function parseBoolParam(params: URLSearchParams, key: string): boolean | null {
  const val = params.get(key);
  if (val === '1' || val === 'true') return true;
  if (val === '0' || val === 'false') return false;
  return null;
}

/**
 * Detects whether the web desk is running inside a native WebKit desktop wrapper
 * (e.g. macOS WKWebView float shell) or explicitly requested via `?desktop=1`.
 */
export function isDesktopShell(snapshot?: ShellEnvSnapshot): boolean {
  const env = snapshot ?? readBrowserEnv();
  const params = new URLSearchParams(env.search ?? '');
  const desktopParam = parseBoolParam(params, 'desktop');
  if (desktopParam !== null) {
    return desktopParam;
  }
  return Boolean(env.hasWebKitMessageHandlers);
}

/**
 * Determines whether the floral Linen/Lantern wallpaper should be rendered as
 * the simulated desktop stage.
 * - Transparent (`false`) inside a native WebKit desktop wrapper or `?desktop=1`
 * - Floral wallpaper (`true`) in browser preview or `?debug=1` (unless `?desktop=1` or `?wallpaper=0`)
 */
export function resolveShowWallpaper(snapshot?: ShellEnvSnapshot): boolean {
  const env = snapshot ?? readBrowserEnv();
  const params = new URLSearchParams(env.search ?? '');

  const wallpaperParam = parseBoolParam(params, 'wallpaper');
  if (wallpaperParam !== null) {
    return wallpaperParam;
  }

  const desktopParam = parseBoolParam(params, 'desktop');
  if (desktopParam !== null) {
    return !desktopParam;
  }

  const debugParam = parseBoolParam(params, 'debug');
  if (debugParam === true || env.hash === '#debug') {
    return true;
  }

  return !isDesktopShell(env);
}
