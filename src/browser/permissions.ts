import { isSupportedHttpUrl, sanitizePageUrl } from '../core/contracts/messages';

const RESTRICTED_HOST_PREFIXES = ['chromewebstore.google.com'];

export interface TabAccessCheck {
  supported: boolean;
  sanitizedUrl: string | null;
  origin: string | null;
  reason?: 'no-url' | 'restricted-protocol' | 'restricted-host' | 'permission-missing';
}

export function classifyTabUrl(rawUrl: string | undefined): TabAccessCheck {
  if (!rawUrl) {
    return {
      supported: false,
      sanitizedUrl: null,
      origin: null,
      reason: 'permission-missing',
    };
  }

  if (!isSupportedHttpUrl(rawUrl)) {
    return {
      supported: false,
      sanitizedUrl: null,
      origin: null,
      reason: 'restricted-protocol',
    };
  }

  try {
    const parsed = new URL(rawUrl);
    if (RESTRICTED_HOST_PREFIXES.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`))) {
      return {
        supported: false,
        sanitizedUrl: sanitizePageUrl(rawUrl),
        origin: parsed.origin,
        reason: 'restricted-host',
      };
    }

    return {
      supported: true,
      sanitizedUrl: sanitizePageUrl(rawUrl),
      origin: parsed.origin,
    };
  } catch {
    return {
      supported: false,
      sanitizedUrl: null,
      origin: null,
      reason: 'no-url',
    };
  }
}
