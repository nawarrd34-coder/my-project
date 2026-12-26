/* Supabase's transaction pooler hands a connection to somebody else as soon as it has seen one answer. A second query sent before that
   answer can hang, or come back with another person's rows. This stand-in for the database counts every query that arrives too early. */
import assert from 'node:assert/strict';
import net from 'node:net';
import { after, before, test } from 'node:test';

let early = 0, asked = 0;
const msg = (type: string, body: Buffer | string = '') => { const b = Buffer.from(body as string), h = Buffer.alloc(5); h.write(type); h.writeInt32BE(b.length + 4, 1); return Buffer.concat([h, b]); };
/** What kind of value each $1, $2 … is: int for `$1::int`, text for the rest. */
const kinds = (sql: string) => { const n = Math.max(0, ...[...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]))), b = Buffer.alloc(2 + 4 * n); b.writeInt16BE(n); for (let i = 0; i < n; i++) b.writeInt32BE(sql.includes(`$${i + 1}::int`) ? 23 : 25, 2 + 4 * i); return msg('t', b); };
const server = net.createServer((socket) => {
  let buf = Buffer.alloc(0), started = false, open = false, waiting = 0, text = '', reply: Buffer[] = [], line = Promise.resolve();
  const answer = () => {
    asked++; if (++waiting > 1) early++;
    const sql = text, parts = reply; reply = [];
    line = line.then(() => new Promise((done) => setTimeout(() => {
      const word = sql.trim().split(/\s/)[0].toUpperCase();
      if (word === 'BEGIN') open = true; if (word === 'COMMIT' || word === 'ROLLBACK') open = false;
      socket.write(Buffer.concat([...parts, msg('C', `${word}\0`), msg('Z', open ? 'T' : 'I')])); waiting--; done();
    }, 2)));
  };
  socket.on('error', () => {});
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d as Buffer]);
    for (;;) {
      const at = started ? 1 : 0; if (buf.length < at + 4) return;
      const size = buf.readInt32BE(at) + at; if (buf.length < size) return;
      const type = started ? String.fromCharCode(buf[0]) : 'startup', body = buf.subarray(at + 4, size); buf = buf.subarray(size);
      if (type === 'startup') { started = true; socket.write(Buffer.concat([msg('R', Buffer.alloc(4)), msg('S', 'server_version\x0017.4\0'), msg('K', Buffer.alloc(8)), msg('Z', 'I')])); }
      else if (type === 'Q') { text = body.toString('utf8', 0, body.length - 1); answer(); }
      else if (type === 'P') { text = body.toString('utf8', body.indexOf(0) + 1); reply.push(msg('1')); }
      else if (type === 'B') reply.push(msg('2'));
      else if (type === 'D') { if (body[0] === 83) reply.push(kinds(text)); reply.push(msg('n')); }
      else if (type === 'H') { socket.write(Buffer.concat(reply)); reply = []; }
      else if (type === 'S') answer();
      else if (type === 'X') socket.end();
    }
  });
});

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.DATABASE_URL = `postgres://u:p@127.0.0.1:${(server.address() as net.AddressInfo).port}/x`;
});
after(() => { server.close(); setTimeout(() => process.exit(), 50); });

test('a connection never carries a second query before the first is answered', async () => {
  const { asCompany, q, tx } = await import('../src/hq/db/client');
  const many = <T,>(n: number, fn: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
  const count = async (fn: () => Promise<unknown>) => { early = 0; asked = 0; await fn(); assert.ok(asked > 0, 'the stand-in was asked'); return early; };
  const got = {
    start: await count(() => q('select 1')),
    server: await count(() => many(30, (i) => q('select $1::int', [i]))),
    company: await count(() => asCompany('c1', () => many(30, (i) => q('select $1::int', [i])))),
    transaction: await count(() => asCompany('c1', () => tx((d) => many(5, (i) => d.q('select $1::int', [i]))))),
  };
  assert.deepEqual(got, { start: 0, server: 0, company: 0, transaction: 0 });
});
