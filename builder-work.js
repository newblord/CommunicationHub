// Installer for coworkers: `npm run dist:work`.
// Same app, but it bundles only the company's (Internal) Google client, so the sign-in screen
// shows just the work account button. Your personal google-oauth.json is left out.
const fs = require('fs');
const path = require('path');
const base = require('./package.json').build;

if (!fs.existsSync(path.join(__dirname, 'google-oauth-work.json'))) {
  throw new Error('google-oauth-work.json is missing. Download the Desktop app client from the company Google Cloud project and save it next to package.json under that name.');
}

module.exports = {
  ...base,
  files: [...base.files.filter((f) => f !== 'google-oauth.json'), 'google-oauth-work.json', 'work-account.json'],
  artifactName: 'Communication Hub Work Setup ${version}.${ext}',
};
