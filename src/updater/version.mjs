// Chrome manifest version helpers: 1–4 dot-separated integers in 0–65535.

const PART_PATTERN = /^(0|[1-9]\d{0,4})$/;

/**
 * Parse a Chrome manifest version string (a leading "v" is tolerated).
 * @param {string} str
 * @returns {number[] | null} numeric parts, or null when the string is invalid
 */
export function parseVersion(str) {
  if (typeof str !== 'string') return null;
  const text = str.trim().replace(/^v/i, '');
  if (!text) return null;
  const parts = text.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const numbers = [];
  for (const part of parts) {
    if (!PART_PATTERN.test(part)) return null;
    const value = Number(part);
    if (value > 65535) return null;
    numbers.push(value);
  }
  return numbers;
}

/**
 * Normalize a version string (drops the leading "v"); null when invalid.
 * @param {string} str
 * @returns {string | null}
 */
export function normalizeVersion(str) {
  const parts = parseVersion(str);
  return parts ? parts.join('.') : null;
}

/**
 * Compare two version strings. Missing parts count as 0.
 * @param {string} a
 * @param {string} b
 * @returns {-1 | 0 | 1}
 * @throws {TypeError} when either version is invalid
 */
export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) throw new TypeError(`无效的版本号：${!left ? a : b}`);
  for (let i = 0; i < 4; i += 1) {
    const x = left[i] ?? 0;
    const y = right[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/**
 * True when `candidate` is a valid version strictly newer than `installed`.
 * @param {string} candidate
 * @param {string} installed
 * @returns {boolean}
 */
export function isNewer(candidate, installed) {
  if (!parseVersion(candidate) || !parseVersion(installed)) return false;
  return compareVersions(candidate, installed) > 0;
}
