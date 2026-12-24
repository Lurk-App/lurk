import { WatchTime } from '@shared/watchTime';

/**
 * Counts the watch time of the stream's video from its own events: Chromium goes on sending them while
 * the timers of a hidden page without sound come only once a minute (measured on macOS). Returns how
 * to stop.
 */
export function countWatchTime(
  video: HTMLVideoElement,
  /** The channel that counts now, or null. */
  channel: () => string | null,
  add: (channelId: string, seconds: number) => void,
): () => void {
  const watchTime = new WatchTime(add);
  const onTime = () => watchTime.look(channel(), video.currentTime, !video.paused && !video.seeking);
  // However short a jump is: from its new place on.
  const onSeeking = () => watchTime.look(channel(), video.currentTime, false);
  video.addEventListener('timeupdate', onTime);
  video.addEventListener('seeking', onSeeking);
  return () => {
    video.removeEventListener('timeupdate', onTime);
    video.removeEventListener('seeking', onSeeking);
  };
}
