export interface ContentPolicyCheckResult {
  allowed: boolean;
  matchedTerm?: string;
  reason?: string;
}

/**
 * Exact and domain/substring keywords prohibited under Clickbarry's Strict Content Policy.
 * Uses boundary-aware checks for short words (like "sex" or "xxx") so legitimate terms
 * such as "unisex" or "Sussex" are not falsely blocked, while blocking adult/sexual terms
 * across titles, domains, paths, and query parameters.
 */
const PROHIBITED_WHOLE_WORDS = [
  'adult',
  'adults',
  'porn',
  'porno',
  'pornography',
  'pornographic',
  'xxx',
  'nsfw',
  'sex',
  'sexual',
  'sexuality',
  'sexy',
  'erotic',
  'erotica',
  'escort',
  'escorts',
  'nude',
  'nudes',
  'nudity',
  'naked',
  'fetish',
  'bdsm',
  'hentai',
  'lingerie-sex',
  'webcam',
  'camgirl',
  'camboy',
  'stripper',
  'stripclub',
  'vibrator',
  'dildo',
  'fleshlight',
  'aphrodisiac',
  'brothel',
  'milf',
  'playboy',
  'boudoir',
];

const PROHIBITED_SUBSTRINGS = [
  'pornhub',
  'xvideos',
  'xnxx',
  'xhamster',
  'onlyfans',
  'brazzers',
  'chaturbate',
  'stripchat',
  'livejasmin',
  'bongacams',
  'redtube',
  'youporn',
  'spankbang',
  'adultwork',
  'adultfriendfinder',
  'sextoy',
  'sex-toy',
  'adult-toy',
  'adulttoy',
  'nsfw',
  'erotica',
  'porn',
];

export function checkAffiliateContentPolicy(
  title: string,
  url: string
): ContentPolicyCheckResult {
  const combinedNormalized = `${title} ${url}`.toLowerCase();

  for (const sub of PROHIBITED_SUBSTRINGS) {
    if (combinedNormalized.includes(sub)) {
      return {
        allowed: false,
        matchedTerm: sub,
        reason: `Blocked by Strict Content Policy: "${sub}" is prohibited. Adult or sexual products are strictly banned and will result in a permanent account ban without refund.`,
      };
    }
  }

  // Tokenize on non-alphanumeric boundaries so URL paths/query slugs like /adult-toys or ?cat=sex match cleanly
  const tokens = combinedNormalized.split(/[^a-z0-9]+/).filter(Boolean);
  for (const word of PROHIBITED_WHOLE_WORDS) {
    if (tokens.includes(word)) {
      return {
        allowed: false,
        matchedTerm: word,
        reason: `Blocked by Strict Content Policy: "${word}" is not permitted. Only legitimate, non-adult affiliate products are allowed on Clickbarry.`,
      };
    }
  }

  return { allowed: true };
}

export function validateAffiliateUrl(rawUrl: string): {
  valid: boolean;
  normalizedUrl: string;
  error?: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, normalizedUrl: '', error: 'Affiliate URL is required.' };
  }

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        valid: false,
        normalizedUrl: '',
        error: 'Only valid http:// or https:// affiliate links are supported.',
      };
    }
    if (!parsed.hostname.includes('.')) {
      return {
        valid: false,
        normalizedUrl: '',
        error: 'Please enter a complete affiliate URL with a valid domain.',
      };
    }
    return { valid: true, normalizedUrl: parsed.toString() };
  } catch {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'Please enter a valid affiliate link (e.g., https://partner.example.com/offer).',
    };
  }
}

export function validateUpiId(upi: string): boolean {
  if (!upi.trim()) return true; // optional if bank details are provided
  return /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/.test(upi.trim());
}

export function validateIfscCode(ifsc: string): boolean {
  if (!ifsc.trim()) return true;
  return /^[A-Z]{4}0[A-Z0-9]{6}$/i.test(ifsc.trim());
}
