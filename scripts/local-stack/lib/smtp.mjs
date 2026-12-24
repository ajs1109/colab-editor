// A mail server that delivers to memory. Speaks just enough SMTP for GoTrue.
import net from 'node:net';

const decodeQuotedPrintable = (text) =>
  Buffer.from(
    text.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))),
    'latin1'
  ).toString('utf8');

const decodeHeader = (text) =>
  text.replace(/=\?utf-8\?(q|b)\?(.*?)\?=/gi, (_, kind, body) =>
    kind.toLowerCase() === 'b'
      ? Buffer.from(body, 'base64').toString('utf8')
      : decodeQuotedPrintable(body.replace(/_/g, ' '))
  );

function parseMail(raw, to) {
  const split = raw.indexOf('\r\n\r\n');
  const head = raw.slice(0, split).replace(/\r\n[ \t]+/g, ' ');
  const header = (name) => new RegExp(`^${name}: *(.*)$`, 'im').exec(head)?.[1] ?? '';
  let body = raw.slice(split + 4);
  if (/quoted-printable/i.test(raw)) body = decodeQuotedPrintable(body);
  const links = [...body.matchAll(/href="([^"]+)"/g)].map(([, href]) => href.replace(/&amp;/g, '&'));
  return { to, subject: decodeHeader(header('Subject')), body, links, receivedAt: new Date().toISOString() };
}

export class Mailbox {
  constructor() {
    this.mails = [];
    this.waiting = new Set();
  }

  add(mail) {
    this.mails.push({ id: this.mails.length + 1, ...mail });
    for (const check of this.waiting) check();
  }

  clear() {
    this.mails = [];
  }

  /** The newest mail to `to` with an id above `after`, waiting for it up to `waitMs`. */
  find(to, { after = 0, waitMs = 0 } = {}) {
    const search = () => this.mails.findLast((m) => m.to === to.toLowerCase() && m.id > after) ?? null;
    return new Promise((resolve) => {
      const check = () => {
        const mail = search();
        if (mail) finish(mail);
      };
      const finish = (mail) => {
        clearTimeout(timer);
        this.waiting.delete(check);
        resolve(mail);
      };
      const timer = setTimeout(() => finish(null), waitMs);
      this.waiting.add(check);
      check();
    });
  }
}

export async function startSmtp(mailbox, port = 0) {
  const server = net.createServer((socket) => {
    let buffer = '';
    let recipients = [];
    let inData = false;
    const reply = (line) => socket.write(`${line}\r\n`);
    reply('220 local-stack');
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      for (;;) {
        const end = buffer.indexOf(inData ? '\r\n.\r\n' : '\r\n');
        if (end < 0) return;
        const text = buffer.slice(0, end);
        buffer = buffer.slice(end + (inData ? 5 : 2));
        if (inData) {
          inData = false;
          const raw = Buffer.from(text.replace(/^\.\./gm, '.'), 'latin1').toString('utf8');
          for (const to of recipients) mailbox.add(parseMail(raw, to));
          reply('250 OK');
          continue;
        }
        const command = text.slice(0, 4).toUpperCase();
        if (command === 'EHLO' || command === 'HELO') reply('250 local-stack');
        else if (command === 'MAIL') { recipients = []; reply('250 OK'); }
        else if (command === 'RCPT') {
          recipients.push((/<([^>]*)>/.exec(text)?.[1] ?? '').toLowerCase());
          reply('250 OK');
        } else if (command === 'DATA') { inData = true; reply('354 Go ahead'); }
        else if (command === 'QUIT') { reply('221 Bye'); socket.end(); }
        else reply('250 OK');
      }
    });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  return server;
}
