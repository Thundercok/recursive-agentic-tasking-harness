/** A failed lazy import stays rejected in React.lazy, so remounting cannot repair a stale bundle. */
export function isBundleError(message: string): boolean {
  return /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|loading chunk [\w-]+ failed|unable to preload css/i.test(message);
}
