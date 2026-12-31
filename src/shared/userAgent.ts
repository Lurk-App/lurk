// The name a request carries (User-Agent); src/main/network.ts asks for it before every request. What
// passes no listener there, such as the question to a proxy, carries Lurk's own name.
//
// Lurk gives its own name, its version and the system, not the exact builds of Electron and Chromium. It
// never passes for a browser or for a service's own page: a service that refuses the name gets no other
// one, and Lurk says what it answered.

import type { Platform } from './ipc';

/**
 * Who asks for what. The host alone would not tell enough: a page embedded in Lurk can ask the same one
 * as Lurk itself.
 */
export interface Asking {
  /** The session's name in network.ts. */
  session: string;
  host: string;
  /** The origin of the page that asks, null for the main process. */
  origin: string | null;
}

/** A name, and the requests it is for: all with these parts, whatever the others are. */
export interface NameRow {
  asking: Partial<Asking>;
  userAgent: string;
}

const systems: Record<Platform, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

/** Lurk's own name. */
export function lurkName(version: string, platform: Platform): string {
  return `Lurk/${version} (${systems[platform]})`;
}

/** The first row that fits a request counts, and the last one fits all. */
export function nameTable(own: string): NameRow[] {
  return [{ asking: {}, userAgent: own }];
}

export function userAgentFor(asking: Asking, table: readonly NameRow[]): string {
  const fits = (row: NameRow) =>
    Object.entries(row.asking).every(([part, value]) => asking[part as keyof Asking] === value);
  return table.find(fits)!.userAgent;
}

/** The headers under this name. Chromium's hints (sec-ch-ua…) go: they name it and its version as well. */
export function withUserAgent(headers: Record<string, string>, userAgent: string): Record<string, string> {
  const others = Object.entries(headers).filter(([name]) => !/^(user-agent$|sec-ch-ua)/i.test(name));
  return { ...Object.fromEntries(others), 'User-Agent': userAgent };
}
