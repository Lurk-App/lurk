// "Bevorzugte Qualität": the choice in Einstellungen → Wiedergabe → Video and how it picks a
// variant from a master playlist. Port of QualityPreference from the macOS app (lurk-macos,
// Sources/Lurk/Models.swift), with the same raw values, so the macOS app's "preferredQuality" can be
// taken over as it is.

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
