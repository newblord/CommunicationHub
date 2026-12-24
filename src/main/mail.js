// Gmail actions that touch local files: picking/sending attachments and saving downloads.
const { app, dialog } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const google = require('./google');
const { buildMime } = require('./mime');

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const MAX_TOTAL = 25 * 1024 * 1024;

// Only files the user picked in our own dialog may be attached, so the UI can't send arbitrary files.
const pickedFiles = new Set();
const savedFiles = new Set();

async function pickAttachments(win, kind) {
  const r = await dialog.showOpenDialog(win, kind === 'gif'
    ? { title: 'Choose a GIF', properties: ['openFile'], filters: [{ name: 'GIFs', extensions: ['gif'] }] }
    : { title: 'Attach files', properties: ['openFile', 'multiSelections'] });
  if (r.canceled) return [];
  return r.filePaths.map((p) => {
    pickedFiles.add(p);
    return { path: p, name: path.basename(p), size: fs.statSync(p).size };
  });
}

async function send(msg, profile) {
  const files = (msg.attachments || []).map((p) => {
    if (!pickedFiles.has(p)) throw new Error('Attachment not allowed.');
    return { name: path.basename(p), data: fs.readFileSync(p) };
  });
  if (files.reduce((n, f) => n + f.data.length, 0) > MAX_TOTAL) throw new Error('Attachments are over Gmail\'s 25 MB limit.');

  const mime = buildMime({
    from: profile.name ? `${profile.name} <${profile.email}>` : profile.email,
    to: msg.to, cc: msg.cc, bcc: msg.bcc, subject: msg.subject, body: msg.body,
    inReplyTo: msg.inReplyTo, references: msg.references, attachments: files,
  });

  const boundary = `rel_${crypto.randomBytes(12).toString('hex')}`;
  const meta = JSON.stringify(msg.threadId ? { threadId: msg.threadId } : {});
  const rawBody = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: message/rfc822\r\n\r\n`),
    Buffer.from(mime, 'utf8'),
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const r = await google.request({
    method: 'POST',
    url: 'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send',
    query: { uploadType: 'multipart' },
    rawBody,
    contentType: `multipart/related; boundary=${boundary}`,
  });
  if (!r.ok) throw new Error(r.message);
  return r.data;
}

async function saveAttachment(win, { messageId, attachmentId, filename }) {
  const r = await google.request({
    url: `${GMAIL}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
  });
  if (!r.ok) throw new Error(r.message);
  const safeName = path.basename(String(filename || 'attachment')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  const res = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), safeName) });
  if (res.canceled || !res.filePath) return { saved: false };
  fs.writeFileSync(res.filePath, Buffer.from(r.data.data, 'base64url'));
  savedFiles.add(res.filePath);
  return { saved: true, path: res.filePath };
}

module.exports = { pickAttachments, send, saveAttachment, savedFiles, pickedFiles };
