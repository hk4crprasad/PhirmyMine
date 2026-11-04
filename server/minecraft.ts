import net from 'node:net';
function vi(n: number): Buffer {
  const a = [];
  do {
    let b = n & 127;
    n >>>= 7;
    if (n) b |= 128;
    a.push(b);
  } while (n);
  return Buffer.from(a);
}
function readVi(b: Buffer, offset = 0): [number, number] | null {
  let result = 0;
  for (let i = 0; i < 5; i++) {
    if (offset + i >= b.length) return null;
    result |= (b[offset + i] & 127) << (7 * i);
    if (!(b[offset + i] & 128)) return [result, offset + i + 1];
  }
  throw new Error('Invalid VarInt');
}
export function playerCount(port: number, host = '10.0.0.7'): Promise<number | null> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let buffer: Buffer = Buffer.alloc(0),
      done = false;
    function finish(n: number | null) {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(n);
    }
    socket.setTimeout(3000, () => finish(null));
    socket.on('error', () => finish(null));
    socket.on('close', () => finish(null));
    socket.on('connect', () => {
      const host = Buffer.from('mc.phirmy.com'),
        p = Buffer.alloc(2);
      p.writeUInt16BE(port);
      const packet = Buffer.concat([vi(0), vi(0xffffffff), vi(host.length), host, p, vi(1)]);
      socket.write(Buffer.concat([vi(packet.length), packet, Buffer.from([1, 0])]));
    });
    socket.on('data', (data) => {
      try {
        buffer = Buffer.concat([buffer, data]);
        if (buffer.length > 32768) return finish(null);
        const len = readVi(buffer);
        if (!len || buffer.length < len[0] + len[1]) return;
        const packet = readVi(buffer, len[1]);
        if (!packet || packet[0] !== 0) return finish(null);
        const size = readVi(buffer, packet[1]);
        if (!size || size[0] < 0 || size[0] > 32000) return finish(null);
        const value = JSON.parse(buffer.subarray(size[1], size[1] + size[0]).toString());
        finish(
          Number.isInteger(value.players?.online) && value.players.online >= 0
            ? value.players.online
            : null,
        );
      } catch {
        finish(null);
      }
    });
  });
}

export function parseBedrockPlayerList(line: string, requestedAt: number): number | null {
  const match = line.match(
    /\[(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}):(\d{3}) INFO\] There are (\d+)\/(\d+) players online:/,
  );
  if (!match) return null;
  const timestamp = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
    Number(match[7]),
  );
  const count = Number(match[8]),
    maximum = Number(match[9]);
  return timestamp >= requestedAt &&
    timestamp <= Date.now() + 2000 &&
    count >= 0 &&
    count <= maximum &&
    maximum <= 6
    ? count
    : null;
}
export async function bedrockPlayerCount(port: number): Promise<number | null> {
  const { createSocket } = await import('node:dgram');
  return new Promise((resolve) => {
    const socket = createSocket('udp4');
    let complete = false;
    const finish = (value: number | null) => {
      if (complete) return;
      complete = true;
      clearTimeout(timer);
      socket.close();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 3000);
    socket.on('error', () => finish(null));
    socket.on('message', (message, source) => {
      try {
        if (
          source.address !== '10.0.0.7' ||
          source.port !== port ||
          message[0] !== 0x1c ||
          message.length < 35
        )
          return;
        const size = message.readUInt16BE(33),
          fields = message
            .subarray(35, 35 + size)
            .toString()
            .split(';');
        const count = Number(fields[4]);
        finish(fields[0] === 'MCPE' && Number.isInteger(count) && count >= 0 ? count : null);
      } catch {
        finish(null);
      }
    });
    const packet = Buffer.alloc(33);
    packet[0] = 1;
    packet.writeBigInt64BE(BigInt(Date.now()), 1);
    Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex').copy(packet, 9);
    packet.writeBigInt64BE(12345n, 25);
    socket.send(packet, port, '10.0.0.7');
  });
}

export function legacyPlayerCount(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '10.0.0.7', port });
    let done = false,
      buffer = Buffer.alloc(0);
    const finish = (value: number | null) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(3000, () => finish(null));
    socket.on('error', () => finish(null));
    socket.on('close', () => finish(null));
    socket.on('connect', () => socket.write(Buffer.from([0xfe, 1])));
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data]);
      if (buffer.length > 8192) return finish(null);
      if (buffer.length < 3) return;
      if (buffer[0] !== 0xff) return finish(null);
      const bytes = buffer.readUInt16BE(1) * 2;
      if (buffer.length < 3 + bytes) return;
      const encoded = Buffer.from(buffer.subarray(3, 3 + bytes));
      encoded.swap16();
      const text = encoded.toString('utf16le'),
        fields = text.includes('\0') ? text.split('\0') : text.split('§');
      const count = Number(fields[fields.length - 2]);
      finish(Number.isInteger(count) && count >= 0 ? count : null);
    });
  });
}
