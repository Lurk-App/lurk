// Raids of the channel on screen, from Twitch's event channel (Hermes) – the way twitch.tv learns
// of them. As in the macOS app's PlayerModel: a raid being prepared shows a banner; when it starts,
// the player follows unless the user stays or switched "Raids folgen" off (checked at that moment).
// The connection itself – watched, subscribed again, reconnected – is the shared RaidWatcher's; this
// hook only hands it a WebSocket and the ad blocker's question.

import { useEffect, useRef, useState } from 'react';
import type { ChannelRef } from '@shared/models';
import { RaidWatcher, type RaidEvent, type RaidSocket, type RaidSocketEvents } from '@shared/raids';
import { twitchWebClientId } from '@shared/twitchClient';

export interface PendingRaid {
  id: string;
  target: ChannelRef;
  viewers: number;
}

/** The browser's WebSocket for the watcher: text frames only, as the macOS app reads them. */
function openSocket(url: string, on: RaidSocketEvents): RaidSocket {
  const ws = new WebSocket(url);
  ws.addEventListener('message', (message) => {
    if (typeof message.data === 'string') on.message(message.data);
  });
  ws.addEventListener('close', () => on.close());
  return {
    send: (text) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(text);
    },
    close: () => ws.close(),
  };
}

/** `channelId`: the channel whose raids are watched, or null for none (see PlayerPage). */
export function useRaids(channelId: string | null, followRaids: boolean, follow: (target: ChannelRef) => void) {
  const [pending, setPending] = useState<PendingRaid | null>(null);
  const ignored = useRef<string | null>(null);
  const settings = useRef({ followRaids, follow });
  settings.current = { followRaids, follow };

  useEffect(() => {
    if (!channelId) return;
    const handle = (event: RaidEvent) => {
      if (event.kind === 'cancel') {
        setPending((current) => (current?.id === event.id ? null : current));
      } else if (event.kind === 'update') {
        if (settings.current.followRaids && event.id !== ignored.current) {
          setPending({ id: event.id, target: event.target, viewers: event.viewers });
        }
      } else {
        setPending(null);
        if (settings.current.followRaids && event.id !== ignored.current) settings.current.follow(event.target);
      }
    };
    const watcher = new RaidWatcher({
      channelId,
      clientId: twitchWebClientId,
      newId: () => crypto.randomUUID(),
      open: openSocket,
      // As the chat: a rule of the ad blocker that matches the connection ends it silently.
      blockedBy: (url) => window.lurk.blocker.checkSocket(url),
      onEvent: handle,
    });
    watcher.start();
    return () => watcher.stop();
  }, [channelId]);

  return {
    pending,
    /** "Hierbleiben": not this raid. */
    stay: () => {
      ignored.current = pending?.id ?? null;
      setPending(null);
    },
    /** "Jetzt mitgehen". */
    goNow: () => {
      if (pending) settings.current.follow(pending.target);
      setPending(null);
    },
  };
}
