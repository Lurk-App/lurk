// "Bevorzugte Qualität": the choice in Einstellungen → Wiedergabe → Video and how it picks a
// variant from a master playlist. Port of QualityPreference from the macOS app (lurk-macos,
// Sources/Lurk/Models.swift), with the same raw values, so the macOS app's "preferredQuality" can be
// taken over as it is; of the variant choice of WarmChannel.open (Sources/Lurk/AdBreak.swift) for
// the sessions read in the background; and the player bar's quality menu with "Nur Audio", which
// plays the stream's audio-only playlist.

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

/**
 * The bar's choice "Nur Audio", beside -1 for "Automatisch" (hls.js's own word for automatic). It is
 * no level of hls.js, which leaves a master's audio-only variants out of its levels: the stream's
 * audio-only playlist plays instead (entryUrl).
 */
export const audioOnlyLevel = -2;

/** An entry of the bar's quality menu. */
export interface QualityLevel {
  /** Its key: its place among the master's video variants, or audioOnlyLevel for "Nur Audio". */
  index: number;
  /** Twitch's own name for the variant ("1080p60", "480p", "audio_only"). */
  name: string;
  height: number | null;
  /** The variant's BANDWIDTH, which hls.js reports as its level's bitrate. */
  bitrate: number;
  isSource: boolean;
}

/**
 * The bar's quality menu after "Automatisch", from the stream's master playlist (hls.js's levels lack
 * the audio-only variant): its video variants in the master's order – by bandwidth –, then "Nur Audio"
 * when there is one, last, as the macOS app lists them.
 */
export function qualityMenu(variants: readonly StreamVariant[]): QualityLevel[] {
  const audio = variants.find(isAudioOnly);
  const entries = variants
    .filter((variant) => !isAudioOnly(variant))
    .map(({ name, height, bandwidth, isSource }, index) => ({ index, name, height, bitrate: bandwidth, isSource }));
  if (audio)
    entries.push({ index: audioOnlyLevel, name: audio.name, height: null, bitrate: audio.bandwidth, isSource: false });
  return entries;
}

/**
 * The menu's entry for a level of hls.js: the variant of the same bandwidth, else the first of its
 * height (another session of the stream may differ in bandwidth); null for none. Never "Nur Audio".
 */
export function menuEntryFor(
  menu: readonly QualityLevel[],
  level: { bitrate: number; height: number },
): QualityLevel | null {
  const video = menu.filter((entry) => entry.index !== audioOnlyLevel);
  return (
    video.find((entry) => entry.bitrate === level.bitrate) ??
    (level.height ? video.find((entry) => entry.height === level.height) : undefined) ??
    null
  );
}

/**
 * The level of hls.js that plays a menu entry: the one of the same bandwidth, else the widest of its
 * height; -1 for none (automatic).
 */
export function levelIndexFor(
  levels: readonly { bitrate: number; height: number }[],
  entry: { bitrate: number; height: number | null },
): number {
  const exact = levels.findIndex((level) => level.bitrate === entry.bitrate);
  if (exact >= 0) return exact;
  let chosen = -1;
  levels.forEach((level, index) => {
    if (entry.height && level.height === entry.height && (chosen < 0 || level.bitrate > levels[chosen]!.bitrate))
      chosen = index;
  });
  return chosen;
}

/**
 * What hls.js is given for a session of the stream: its audio-only playlist while "Nur Audio" plays –
 * hls.js leaves a master's audio-only variants out of its levels, so the playlist is attached itself –,
 * else its master. A master without an audio-only variant plays as it is (automatically, as on macOS).
 */
export function entryUrl(session: { url: string; variants: readonly StreamVariant[] }, audio: boolean): string {
  return (audio ? session.variants.find(isAudioOnly)?.url : undefined) ?? session.url;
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
