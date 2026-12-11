// Anonymous, read-only Twitch chat over IRC/WebSocket (nick justinfan…), as the macOS app's
// ChatClient: at most 250 messages, collected for 150 ms so busy chats do not slow the page down,
// deletions applied, emotes of BTTV, 7TV and FFZ added once their lists have arrived. Every connect
// asks the ad blocker first; a blocked chat says so in a line of its own and stops until it is
// opened anew.

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { applyWordEmotes, messageFrom, parseIrc, systemLine, twitchChatUrl, type ChatMessage } from '@shared/chat';

/** 'blocked': an ad-blocker rule matches the chat; it does not connect again (until it is opened anew). */
export type ChatStatus = 'connecting' | 'connected' | 'blocked';

export const chatLimit = 250;
const flushMs = 150;

export interface ChatState {
  status: ChatStatus;
  messages: ChatMessage[];
  /** Images of third-party emotes by id. */
  emoteUrls: ReadonlyMap<string, string>;
}

export function useChat(login: string, thirdPartyEmotes: boolean): ChatState {
  const [status, setStatus] = useState<ChatStatus>('connecting');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [emoteUrls, setEmoteUrls] = useState<ReadonlyMap<string, string>>(new Map());
  const wordEmotes = useRef<ReadonlyMap<string, string>>(new Map());
  // The line is worded when it is made; a new `t` does not restart the chat.
  const { t } = useTranslation('chat');
  const translate = useRef(t);
  translate.current = t;

  useEffect(() => {
    let closed = false;
    let socket: WebSocket | null = null;
    let pending: ChatMessage[] = [];
    let timer: number | undefined;
    let retry: number | undefined;
    let failures = 0;
    let room: string | null = null;
    wordEmotes.current = new Map();
    setMessages([]);
    setEmoteUrls(new Map());

    const flush = () => {
      timer = undefined;
      if (pending.length === 0) return;
      const batch = pending;
      pending = [];
      setMessages((current) => [...current, ...batch].slice(-chatLimit));
    };

    const enqueue = (message: ChatMessage) => {
      pending.push(message);
      timer ??= window.setTimeout(flush, flushMs);
    };

    const markDeleted = (matches: (message: ChatMessage) => boolean) => {
      const mark = (message: ChatMessage) =>
        !message.isSystem && matches(message) ? { ...message, isDeleted: true } : message;
      pending = pending.map(mark);
      setMessages((current) => current.map(mark));
    };

    const loadEmotes = (roomId: string) => {
      if (!thirdPartyEmotes || roomId === room) return;
      room = roomId;
      void window.lurk.chat.thirdPartyEmotes(roomId).then(
        (byName) => {
          if (closed || room !== roomId) return;
          const names = new Map(Object.entries(byName).map(([name, emote]) => [name, emote.id]));
          wordEmotes.current = names;
          setEmoteUrls(new Map(Object.values(byName).map((emote) => [emote.id, emote.url])));
          // Messages that came before the lists get their emotes afterwards.
          const apply = (message: ChatMessage) =>
            message.isSystem ? message : { ...message, segments: applyWordEmotes(names, message.segments) };
          pending = pending.map(apply);
          setMessages((current) => current.map(apply));
        },
        () => {
          room = null;
        },
      );
    };

    const open = () => {
      const ws = new WebSocket(twitchChatUrl);
      socket = ws;
      ws.addEventListener('open', () => {
        const nick = `justinfan${10_000 + Math.floor(Math.random() * 90_000)}`;
        for (const line of [
          'CAP REQ :twitch.tv/tags twitch.tv/commands',
          'PASS SCHMOOPIIE',
          `NICK ${nick}`,
          `JOIN #${login.toLowerCase()}`,
        ]) {
          ws.send(line);
        }
      });
      ws.addEventListener('message', (event) => {
        for (const raw of String(event.data).split('\r\n')) {
          if (!raw) continue;
          const irc = parseIrc(raw);
          if (!irc) continue;
          const roomId = irc.tags['room-id'];
          if (roomId) loadEmotes(roomId);
          switch (irc.command) {
            case 'PING':
              ws.send(`PONG :${irc.trailing ?? 'tmi.twitch.tv'}`);
              break;
            case '001':
            case 'JOIN':
            case 'ROOMSTATE':
              failures = 0;
              setStatus('connected');
              break;
            case 'RECONNECT':
              ws.close();
              break;
            case 'CLEARMSG': {
              const target = irc.tags['target-msg-id'];
              if (target) markDeleted((message) => message.id === target);
              break;
            }
            case 'CLEARCHAT':
              if (irc.trailing) markDeleted((message) => message.login === irc.trailing);
              else markDeleted(() => true);
              break;
            default: {
              const message = messageFrom(irc, wordEmotes.current);
              if (message) enqueue(message);
            }
          }
        }
      });
      ws.addEventListener('close', () => {
        if (closed) return;
        setStatus('connecting');
        failures += 1;
        retry = window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(failures, 5)));
      });
    };

    // As the macOS app (ChatClient.connect): WebSockets are checked against the ad blocker's filters
    // before each connect. On a block the line says which rule, the header shows no status, and no
    // retry follows – also not when the filters change; the chat checks again when it is opened anew
    // or its emote setting changes (both run this effect again).
    // Should the question fail, the chat connects as before.
    const connect = () => {
      setStatus('connecting');
      void window.lurk.blocker.checkSocket(twitchChatUrl).then(
        (rule) => {
          if (closed) return;
          if (rule === null) {
            open();
            return;
          }
          setStatus('blocked');
          enqueue(systemLine(translate.current('blocked', { rule })));
        },
        () => {
          if (!closed) open();
        },
      );
    };

    connect();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      window.clearTimeout(retry);
      socket?.close();
    };
  }, [login, thirdPartyEmotes]);

  return { status, messages, emoteUrls };
}
