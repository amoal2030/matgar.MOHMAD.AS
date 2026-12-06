export function getApiBaseUrl(overrideBase?: string): string {
  const envBase =
    typeof import.meta !== 'undefined' &&
    (import.meta as { env?: { VITE_API_BASE_URL?: string } }).env?.VITE_API_BASE_URL
      ? (import.meta as { env?: { VITE_API_BASE_URL?: string } }).env!.VITE_API_BASE_URL!
      : '';

  const raw = (overrideBase ?? envBase).trim().replace(/\/+$/, '');
  if (!raw) return '';
  if (!/^https?:\/\/[^/\s]+/i.test(raw)) {
    return '';
  }
  return raw;
}

export function resolveApiUrl(endpointPath: string, overrideBase?: string): string {
  const normalizedPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  const baseUrl = getApiBaseUrl(overrideBase);
  return baseUrl ? `${baseUrl}${normalizedPath}` : normalizedPath;
}

export function buildInviteUrl(
  code: string,
  options?: { origin?: string; basePath?: string }
): string {
  const origin =
    options?.origin ?? (typeof window !== 'undefined' ? window.location.origin : '');
  const envBase =
    typeof import.meta !== 'undefined' &&
    (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL
      ? (import.meta as { env?: { BASE_URL?: string } }).env!.BASE_URL!
      : '/';

  let rawBase = (options?.basePath ?? envBase).trim() || '/';
  if (!rawBase.startsWith('/')) rawBase = `/${rawBase}`;
  if (!rawBase.endsWith('/')) rawBase = `${rawBase}/`;

  return `${origin}${rawBase}?invite=${encodeURIComponent(code.trim())}`;
}
