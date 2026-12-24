// Google Chat actions that move files: uploading attachments, showing pictures and saving downloads.
// They run here because they need the access token, which never reaches the UI.
const { app, dialog } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const google = require('./google');
const mail = require('./mail');

const MAX_FILE = 200 * 1024 * 1024; // Google Chat's own limit
const MAX_PREVIEW = 20 * 1024 * 1024;
const SPACE = /^spaces\/[\w-]+$/;
const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', mp4: 'video/mp4', mp3: 'audio/mpeg', zip: 'application/zip',
};
const cleanName = (n) => path.basename(String(n || 'attachment')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'attachment';

/** file: { path } picked in our own dialog, or { name, data } for a pasted or dropped file. */
async function upload({ accountId, space, file }) {
  if (!SPACE.test(space)) throw new Error('Unknown conversation.');
  let name;
  let data;
  if (file?.path) {
    if (!mail.pickedFiles.has(file.path)) throw new Error('Attachment not allowed.');
    name = path.basename(file.path);
    if (fs.statSync(file.path).size > MAX_FILE) throw new Error(`${name} is over Google Chat's 200 MB limit.`);
    data = fs.readFileSync(file.path);
  } else {
    name = cleanName(file?.name);
    data = Buffer.from(file?.data || []);
    if (data.length > MAX_FILE) throw new Error(`${name} is over Google Chat's 200 MB limit.`);
  }
  const type = TYPES[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
  const boundary = `chat_${crypto.randomBytes(12).toString('hex')}`;
  const r = await google.request({
    method: 'POST',
    url: `https://chat.googleapis.com/upload/v1/${space}/attachments:upload`,
    query: { uploadType: 'multipart' },
    rawBody: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ filename: name })}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`),
      data,
      Buffer.from(`\r\n--${boundary}--`),
    ]),
    contentType: `multipart/related; boundary=${boundary}`,
    accountId,
  });
  if (!r.ok) throw new Error(r.message);
  return { attachmentDataRef: r.data.attachmentDataRef };
}

async function fetchMedia({ accountId, resourceName }) {
  const r = await google.request({
    url: `https://chat.googleapis.com/v1/media/${String(resourceName).split('/').map(encodeURIComponent).join('/')}`,
    query: { alt: 'media' },
    binary: true,
    accountId,
  });
  if (!r.ok) throw new Error(r.message);
  return r.data;
}

/** A picture as a data: URI. Only real picture types, so nothing else can be shown as one. */
async function preview(args) {
  const type = String(args?.contentType || '').toLowerCase();
  if (!/^image\/(png|jpe?g|gif|webp|bmp)$/.test(type)) throw new Error('Not a picture.');
  const data = await fetchMedia(args);
  if (data.length > MAX_PREVIEW) throw new Error('Too large to preview.');
  return `data:${type};base64,${data.toString('base64')}`;
}

async function save(win, args) {
  const res = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), cleanName(args?.filename)) });
  if (res.canceled || !res.filePath) return { saved: false };
  fs.writeFileSync(res.filePath, await fetchMedia(args));
  mail.savedFiles.add(res.filePath);
  return { saved: true, path: res.filePath };
}

module.exports = { upload, preview, save };
