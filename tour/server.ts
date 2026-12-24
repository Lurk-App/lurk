// A server on this computer that answers in place of the services: Lurk asks it over real TLS and
// through Chromium's own network, so its requests pass everything they pass in real use, and none
// leaves the computer. It notes what it was asked, and sets cookies on every answer.

import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { createServer } from 'node:https';
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Asked {
  host: string;
  path: string;
  query: URLSearchParams;
  /** WebSocket handshakes are GET requests with an `upgrade` header. */
  method: string;
  headers: IncomingHttpHeaders;
  body: string;
}
export interface Answer {
  status?: number;
  headers?: OutgoingHttpHeaders;
  body?: string | Buffer;
}
export interface TourServer {
  asked: Asked[];
  /** The requests that brought a cookie back, with the cookies' names. */
  cookiesSent(): string[];
  /** Electron's flags that lead `hosts` ("*": every one) here; `dataDir` as in startLurk. */
  flags(dataDir: string, ...hosts: string[]): string[];
  close(): Promise<void>;
}

export const json = (body: unknown, status = 200): Answer => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** Every kind of cookie a service can set. */
const lasting = 'Path=/; Max-Age=31536000';
const cookies = [
  `plain=1; ${lasting}`,
  `cross=1; ${lasting}; Secure; SameSite=None`,
  `partitioned=1; ${lasting}; Secure; SameSite=None; Partitioned`,
  'session=1; Path=/; Secure; HttpOnly; SameSite=None',
];

export async function startServer(answer: (asked: Asked) => Answer | Promise<Answer>): Promise<TourServer> {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const asked: Asked[] = [];
  const note = (request: IncomingMessage, body: string): Asked => {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'https://lurk.invalid');
    const { method = '', headers } = request;
    const host = (headers.host ?? '').replace(/:\d+$/, '');
    const entry = { host, path: pathname, query: searchParams, method, headers, body };
    asked.push(entry);
    return entry;
  };

  const server = createServer(
    { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: certificate(spki, privateKey) },
    (request, response) => {
      const parts: Buffer[] = [];
      request.on('data', (part: Buffer) => parts.push(part));
      request.on('end', async () => {
        const { status = 200, headers = {}, body = '' } = await answer(note(request, Buffer.concat(parts).toString()));
        // Lurk's page asks from lurk://app: the services allow any origin, and so does this.
        const allowed = { 'Access-Control-Allow-Origin': request.headers.origin ?? '*' };
        const common = { ...allowed, 'Cache-Control': 'no-store', 'Set-Cookie': cookies };
        response.writeHead(status, { ...common, ...headers }).end(body);
      });
    },
  );
  // A WebSocket is accepted and closed again.
  server.on('upgrade', (request, socket) => {
    socket.on('error', () => undefined);
    note(request, '');
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.end(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        ...cookies.map((cookie) => `Set-Cookie: ${cookie}`),
        '\r\n',
      ].join('\r\n'),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    asked,
    cookiesSent: () =>
      asked.flatMap(({ host, path, headers }) =>
        headers.cookie ? [`${host}${path}: ${headers.cookie.replace(/=[^;]*/g, '')}`] : [],
      ),
    flags: (dataDir, ...hosts) => [
      `--host-resolver-rules=${hosts.map((host) => `MAP ${host} 127.0.0.1:${port}`).join(',')}`,
      // Only this one key is trusted beyond the system's; Chromium wants to see a data folder with it.
      `--ignore-certificate-errors-spki-list=${createHash('sha256').update(spki).digest('base64')}`,
      `--user-data-dir=${dataDir}`,
    ],
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** The shortest certificate TLS takes, made anew for every run: no key lies in the repository. */
function certificate(spki: Buffer, key: KeyObject): string {
  const der = (tag: number, ...parts: Buffer[]): Buffer => {
    const { length } = Buffer.concat(parts);
    // Chromium takes only the shortest way to write a length.
    const size = length < 0x80 ? [length] : length < 0x100 ? [0x81, length] : [0x82, length >> 8, length & 0xff];
    return Buffer.concat([Buffer.from([tag, ...size]), ...parts]);
  };
  const sequence = (...parts: Buffer[]) => der(0x30, ...parts);
  const ecdsaWithSha256 = sequence(Buffer.from('06082a8648ce3d040302', 'hex'));
  const commonName = sequence(Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from('Lurk tour')));
  const name = sequence(der(0x31, commonName));
  const time = (text: string) => der(0x17, Buffer.from(text));
  const content = sequence(
    der(0x02, Buffer.from([1])),
    ecdsaWithSha256,
    name,
    sequence(time('200101000000Z'), time('491231235959Z')),
    name,
    spki,
  );
  const signature = der(0x03, Buffer.from([0]), sign('sha256', content, key));
  const lines =
    sequence(content, ecdsaWithSha256, signature)
      .toString('base64')
      .match(/.{1,64}/g) ?? [];
  return ['-----BEGIN CERTIFICATE-----', ...lines, '-----END CERTIFICATE-----', ''].join('\n');
}
