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
