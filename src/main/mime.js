// Builds RFC 5322 / MIME messages for Gmail's send endpoint. Pure functions, no Electron.
const crypto = require('crypto');
const path = require('path');

const ASCII = /^[\x20-\x7e]*$/;
const oneLine = (s) => String(s || '').replace(/[\r\n]+/g, ' ').trim();
const encodeWord = (s) => (ASCII.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const wrap76 = (b64) => (b64.match(/.{1,76}/g) || []).join('\r\n');

function splitAddresses(list) {
  const out = [];
  let cur = '', quoted = false, angled = false;
  for (const ch of String(list || '')) {
    if (ch === '"') quoted = !quoted;
    if (ch === '<') angled = true;
    if (ch === '>') angled = false;
    if ((ch === ',' || ch === ';') && !quoted && !angled) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function formatAddress(raw) {
  const m = raw.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  const email = (m ? m[2] : raw).trim();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error(`"${raw}" isn't a valid email address.`);
  const name = m ? m[1].trim() : '';
  if (!name) return email;
  return `${ASCII.test(name) ? `"${name.replace(/"/g, '')}"` : encodeWord(name)} <${email}>`;
}

const addressHeader = (list) => splitAddresses(oneLine(list)).map(formatAddress).join(', ');

const TYPES = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.txt': 'text/plain', '.csv': 'text/csv', '.html': 'text/html', '.zip': 'application/zip',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.json': 'application/json',
};
const mimeType = (name) => TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream';

/**
 * @param {object} m  { from, to, cc, bcc, subject, body, inReplyTo, references,
 *                      attachments: [{ name, data: Buffer }] }
 */
function buildMime(m) {
  const to = addressHeader(m.to);
  const cc = addressHeader(m.cc);
  const bcc = addressHeader(m.bcc);
  if (!to && !cc && !bcc) throw new Error('Add at least one recipient.');

  const headers = [
    `From: ${addressHeader(m.from)}`,
    to && `To: ${to}`,
    cc && `Cc: ${cc}`,
    bcc && `Bcc: ${bcc}`,
    `Subject: ${encodeWord(oneLine(m.subject))}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    m.inReplyTo && `In-Reply-To: ${oneLine(m.inReplyTo)}`,
    m.references && `References: ${oneLine(m.references)}`,
    'MIME-Version: 1.0',
  ].filter(Boolean);

  const text = [
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(Buffer.from(String(m.body || '').replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64')),
  ].join('\r\n');

  const files = m.attachments || [];
  if (!files.length) return `${headers.join('\r\n')}\r\n${text}\r\n`;

  const boundary = `mix_${crypto.randomBytes(12).toString('hex')}`;
  const parts = [text, ...files.map((f) => {
    const ascii = f.name.replace(/[^\x20-\x7e]|"/g, '_');
    return [
      `Content-Type: ${mimeType(f.name)}; name="${ascii}"`,
      `Content-Disposition: attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'Content-Transfer-Encoding: base64',
      '',
      wrap76(f.data.toString('base64')),
    ].join('\r\n');
  })];
  return `${headers.join('\r\n')}\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n`
    + parts.map((p) => `--${boundary}\r\n${p}\r\n`).join('')
    + `--${boundary}--\r\n`;
}

module.exports = { buildMime, splitAddresses };
