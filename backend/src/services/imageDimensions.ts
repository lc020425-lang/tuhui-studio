const LEGACY_MAX_DIMENSION = 2048;
const MAX_STORED_DIMENSION = 4096;

/**
 * Longest edge kept when a result is stored: the requested size (e.g. a 2880px
 * "4K" preset) up to 4096px, never below the long-standing 2048px cap.
 */
export function storedImageMaxDimension(width?: number, height?: number): number {
  const requested = Math.max(width || 0, height || 0);
  return Math.min(MAX_STORED_DIMENSION, Math.max(LEGACY_MAX_DIMENSION, requested));
}
