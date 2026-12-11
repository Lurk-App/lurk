// "Bevorzugte Qualität": the choice in Einstellungen → Wiedergabe → Video and how it picks a
// variant from a master playlist. Port of QualityPreference from the macOS app (lurk-macos,
// Sources/Lurk/Models.swift), with the same raw values, so the macOS app's "preferredQuality" can be
// taken over as it is; and of the variant choice of WarmChannel.open (Sources/Lurk/AdBreak.swift)
// for the sessions read in the background.

import { isAudioOnly, type StreamVariant } from './m3u8';

/** In the macOS app's order (its menu lists them so); "auto" is the default. */
export const qualityPreferences = ['auto', 'source', '1080', '720', '480', '360', '160', 'audio'] as const;
export type QualityPreference = (typeof qualityPreferences)[number];

/** The highest picture this choice wants; null for no limit ("Automatisch", "Quelle"). */
export function qualityMaxHeight(preference: QualityPreference): number | null {
  if (preference === 'auto' || preference === 'source') return null;
  if (preference === 'audio') return 360;
  return Number(preference);
}

/**
 * The variant this choice plays; null for automatic (the master playlist adapts). "Nur Audio" is
 * null too when the master has no audio-only variant.
 */
export function pickQuality(preference: QualityPreference, variants: readonly StreamVariant[]): StreamVariant | null {
  const video = variants.filter((variant) => !isAudioOnly(variant));
  switch (preference) {
    case 'auto':
      return null;
    case 'source':
      return video.find((variant) => variant.isSource) ?? widest(video);
    case 'audio':
      return variants.find(isAudioOnly) ?? null;
    default: {
      const limit = Number(preference);
      return widest(video.filter((variant) => (variant.height ?? 0) <= limit)) ?? narrowest(video);
    }
  }
}

/** The first variant with the highest bandwidth, as Swift's max(by:) finds it. */
function widest(variants: readonly StreamVariant[]): StreamVariant | null {
  return variants.reduce<StreamVariant | null>(
    (best, variant) => (!best || variant.bandwidth > best.bandwidth ? variant : best),
    null,
  );
}

/** The first variant with the lowest bandwidth, as Swift's min(by:) finds it. */
function narrowest(variants: readonly StreamVariant[]): StreamVariant | null {
  return variants.reduce<StreamVariant | null>(
    (best, variant) => (!best || variant.bandwidth < best.bandwidth ? variant : best),
    null,
  );
}

/**
 * What a channel of the ad-break switch plays: the choice itself, but 720p for "Automatisch" and
 * "Nur Audio" (the macOS app's WarmChannel.open).
 */
export function candidateQuality(preference: QualityPreference): QualityPreference {
  return preference === 'auto' || preference === 'audio' ? '720' : preference;
}

/**
 * The variant a session read in the background is read in and plays (the macOS app's
 * WarmChannel.open). With a height (the playing channel's other session): the tallest video variant
 * up to it, the higher bandwidth among equals. Otherwise, or when none is that small: the preferred
 * quality's variant, 720p for "Automatisch" and "Nur Audio" (candidateQuality), else the first video
 * variant. Never audio only; null for a master without video.
 */
export function warmVariant(
  preference: QualityPreference,
  variants: readonly StreamVariant[],
  height: number | null = null,
): StreamVariant | null {
  const video = variants.filter((variant) => !isAudioOnly(variant));
  const matching = height === null ? null : tallest(video.filter((variant) => (variant.height ?? 0) <= height));
  return matching ?? pickQuality(candidateQuality(preference), variants) ?? video[0] ?? null;
}

/**
 * The height the playing channel's other session is read in (the macOS app's startBackup): the
 * chosen quality's (the preferred one from the start, or the one picked in the bar), for
 * "Automatisch" the master's tallest; null for a master without heights.
 */
export function secondSourceHeight(chosen: number | null, variants: readonly StreamVariant[]): number | null {
  if (chosen !== null) return chosen;
  const heights = variants.map((variant) => variant.height).filter((height) => height !== null);
  return heights.length ? Math.max(...heights) : null;
}

/** The first of the tallest variants with the highest bandwidth, as Swift's max(by:) on (height, bandwidth). */
function tallest(variants: readonly StreamVariant[]): StreamVariant | null {
  return variants.reduce<StreamVariant | null>((best, variant) => {
    if (!best) return variant;
    const height = variant.height ?? 0;
    const bestHeight = best.height ?? 0;
    return height > bestHeight || (height === bestHeight && variant.bandwidth > best.bandwidth) ? variant : best;
  }, null);
}
