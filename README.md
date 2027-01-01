# Communication Hub

Gmail, Google Calendar, Google Meet and Google Chat in one Windows desktop app, with a tray icon and an installer. It's built on Google's official APIs, and you sign in through your normal web browser. You can sign in to several Google accounts and switch between them.

| Account type | Mail | Calendar | Meet | Chat |
|---|---|---|---|---|
| Personal (@gmail.com etc.) | ✓ | ✓ | ✓ | — (Google doesn't offer Chat to other apps for personal accounts) |
| Google Workspace (work/school) | ✓ | ✓ | ✓ | ✓ |

The account type is detected automatically after sign-in.

## Quick start

You need [Node.js](https://nodejs.org/) 20 or later, and a Google OAuth client file (see the next section).

```
git clone https://github.com/newblord/CommunicationHub.git
cd CommunicationHub
npm install
node node_modules/electron/install.js
npm start
```

`node node_modules/electron/install.js` downloads Electron itself. Newer versions of npm skip that step during `npm install` unless install scripts are allowed; running it again is harmless.

The client file (`google-oauth.json`) holds a secret, so it is **not** in this repository (see `.gitignore`). Put your own copy next to `package.json`, or click **Choose client file…** on the app's setup screen. Share it only privately.

## One-time setup: your Google OAuth client

Communication Hub talks to Google as an app that you register yourself. This takes about 10 minutes.

1. Go to <https://console.cloud.google.com/> and create a project (for example, "Communication Hub").
2. **APIs & Services → Library.** Enable each of these:
   - Gmail API
   - Google Calendar API
   - Google Meet REST API
   - Google Chat API (needed for Workspace accounts only)
   - People API (shows coworkers' names in Chat)
3. **Google Auth Platform → Branding.** Enter an app name (for example, "Communication Hub") and your support email.
4. **Google Auth Platform → Audience.**
   - **External:** use this for personal accounts, or Workspace accounts outside your organization. Leave it in **Testing** and add every Google account that will sign in under **Test users**.
   - **Internal:** use this when the project belongs to your Workspace organization and only its users will sign in. Internal has no test-user list and no weekly sign-in.
5. **Google Auth Platform → Clients → Create client.** Choose **Application type: Desktop app**, then **Download JSON**.
6. **Workspace accounts that use Chat:** open **Google Chat API → Configuration**. Enter an app name, an avatar URL and a description, then save. You can switch off the interactive features. Google requires this page to be filled in before the Chat API works, even though Communication Hub only acts as you.
7. Save the downloaded JSON as `google-oauth.json` in the project folder, next to `package.json`. `npm start` and `npm run dist` pick it up, and the installer includes it, so people who install Communication Hub only see **Sign in with Google**. You can also click **Choose client file…** on the setup screen, and the app keeps a copy in its data folder.

### Good to know
- **Weekly sign-in:** while an *External* app is in **Testing**, Google expires the sign-in after 7 days, and you'll see the login screen again. *Internal* apps don't have this limit. Publishing an External app to production needs Google's review, because Gmail access is a restricted scope.
- **Workspace admins** can block unverified third-party apps. If sign-in says the app is blocked, ask your admin to allow it under *Admin console → Security → API controls*.
- **Chat permissions:** the first time you open Chat on a Workspace account, the app asks for extra Chat permissions in the browser. It asks once. Sign-ins from before the newer Chat features keep working and show an **Allow** button that asks for the rest.
- **Calendar permissions:** new sign-ins include full calendar access. If you signed in before Calendar was added, the Calendar view shows your main calendar read-only with an *Allow* button. Click it once to approve the extra calendar permissions.

## Personal and work accounts (two Google clients)

Communication Hub can carry two OAuth clients at once:

| File (next to `package.json`) | Google Cloud project | Who can sign in |
|---|---|---|
| `google-oauth.json` | Your own project, audience **External**, in Testing | Accounts listed under *Test users* (up to 100). Weekly sign-in. |
| `google-oauth-work.json` | A project created in the company's Google Workspace, audience **Internal** | Everyone in the company. No test-user list, no "unverified app" warning, no weekly sign-in. |

With both files present, the sign-in screen shows **Sign in with personal Google account** and **Sign in with *Company* account**.

Optional `work-account.json` names the company and limits the work sign-in to its domain:

```json
{ "name": "Acme", "domain": "acme.com" }
```

**Setup package for a company:** the `setup-package` folder holds two printable guides that need no outside help: *Google Workspace setup for IT.html* (click-by-click Google Cloud and Admin console steps) and *Building the work installer.html*. Double-click **Build work installer.cmd** to turn IT's client file into `setup-package\Communication Hub Work Setup 1.4.1.exe`; it asks for the file, company name and domain, and needs only Node.js installed.

**Creating the work client** (sign in to <https://console.cloud.google.com/> with your *work* account; if it says you can't create projects, ask IT to do these steps or to give you the *Project Creator* role):

1. Create a project (for example, "Communication Hub") under the company's organization.
2. Enable the same APIs as above: Gmail, Google Calendar, Google Meet REST, Google Chat, People.
3. **Google Auth Platform → Branding:** app name and support email. **Audience:** choose **Internal**.
4. **Google Chat API → Configuration:** fill in app name, avatar URL and description (see step 6 above).
5. **Google Auth Platform → Clients → Create client → Desktop app → Download JSON.** Save it as `google-oauth-work.json` next to `package.json`.

**Installers:**

- `npm run dist` → `Communication Hub Setup 1.4.1.exe`: includes every client file present (yours: personal + work buttons).
- `npm run dist:work` → `Communication Hub Work Setup 1.4.1.exe`: work client only, for coworkers. Their sign-in screen shows just the company button.

If the company's admin restricts third-party apps, they can allow Communication Hub under *Admin console → Security → API controls → Manage third-party app access* (search for the client ID).

## GIF search

The GIF button in Chat searches [GIPHY](https://giphy.com). It needs a GIPHY API key, one for everyone who uses the app:

1. In the [GIPHY developer dashboard](https://developers.giphy.com/dashboard/), choose *Create an API Key*, then *API* (not SDK).
2. Save it as `gif-key.json` next to `package.json`: `{ "giphy": "YOUR_KEY" }`. It is left out of git and included in the installers.

A new key allows 100 requests an hour, shared by everyone using that installer. Apply for a production key in the dashboard to raise it. Without a key, the GIF button can still send a GIF file from the PC.

What you search for goes to GIPHY, without your name or account, and only GIFs rated G are shown. GIFs from the search are sent as links, because GIPHY doesn't allow copies; Communication Hub shows them as pictures.

## How it works

- **Sign-in** happens in your default browser through OAuth with PKCE, which returns to the app on a local `127.0.0.1` address. Communication Hub never sees your password. The refresh token is encrypted with Windows' data protection, via Electron `safeStorage`.
- **Mail:**
  - Folders and labels, search, threads, and reading messages. Drag the lines between the three panels to resize them (double-click a line to reset it); the sizes are remembered.
  - Archive, delete, restore from Trash, star, and mark as unread.
  - Reply, reply all, forward, and compose, with file attachments up to 25 MB.
  - Download attachments.
  - Emails show in a locked-down frame with no scripts. Web images load automatically (except in Spam); turn that off in Settings → Mail. Emails designed for a wider screen are shrunk to fit the reading pane.
- **Chat (Workspace):** laid out and behaving like Google Chat on the web
  - Home (every conversation, newest first, with an Unread switch), Mentions, and your own sections, which you can add to, rename and move conversations between
  - Chats with several people are under Group Messages, and meeting chats under Meetings
  - Each section shows its 15 most recent conversations; *Show all* shows the rest. *Pin to top of section* in a conversation's menu keeps it at the top (saved on this PC)
  - Drag a section's name to rearrange the sections, or use *Move section up* and *Move section down* in its menu. Google Chat gets the same order; Group Messages and Meetings exist only here, so their place is saved on this PC
  - Apps and agents show by name. If Google sends no name for one, *Name this app* in its menu sets one on this PC
  - Threads open in a side panel, next to pinned messages, files, members and search. Messages sit in a centered column, and the lines beside the conversation can be dragged to resize the panels, as in Mail
  - Point at an @name to see that person's card (photo, email, and job title, phone and location when your company directory has them); click it to open a direct message with them
  - Formatting, emoji, @mentions, quotes, attachments (pick, paste or drag in), GIFs (see *GIF search* below) and Meet links
  - React, edit, delete, forward, pin, copy a link, mark as unread
  - Start direct messages, group chats and spaces; add or remove people; rename; history on or off; mute and notification choices; your status
  - Google Chat's keyboard shortcuts, such as Enter to send, Up to edit your last message, `Ctrl+Shift+K` for a new chat and `/` to search
  - Google doesn't offer these to other apps: typing dots, read receipts, starred messages, coworkers' status, calls inside Chat, Google's GIF picker and AI summaries. *Open in Google Chat* in a conversation's menu opens it on the web.
- **Meet:**
  - Create a meeting link, or join with a code or link.
  - See one day of meetings that have Meet links. The strip on top shows 7 days (3 before today, today, 3 after) with the number of meetings on each; click a day, or use the arrows to go back and forward.
  - Calls open in a pop-up window of their own, without tabs or an address bar. Google doesn't let other apps host a call, so the window belongs to your default browser (Chrome, Edge or Brave), where you're already signed in. With any other default browser, calls open in a normal tab.
- **Calendar:**
  - Week and agenda views across all your calendars, with checkboxes to show or hide each one.
  - A small month calendar in the sidebar, like Google Calendar's: click any date to jump to it, and use its arrows to look at other months. Today is circled and the week on screen is highlighted.
  - Create, edit and delete events, with guests, location, description and an optional Google Meet link. Click an empty time slot to start a new event there.
  - See guests' replies and answer invitations (Yes / No / Maybe). Join Meet calls from the event.
- **Notifications:**
  - New mail and chat messages show as Windows notifications; click one to open the message or chat.
  - **Event reminders** show in their own pop-up window on top of other windows (bottom right by default; see *Settings*), and stay until you act on them: *Join* (events with a Meet link), *Open*, *Snooze* (5 min to 1 hour, or *0 min before start*, which brings it back when the event begins) or *Dismiss*. Several reminders stack in one window with *Dismiss all*. They work for every timed event, not just meetings. Times come from each event's own popup reminder, else the calendar's default, else 10 minutes before. All-day events, declined events and hidden calendars don't remind.
  - Turn each kind and the sound on or off in **Settings**. *Send a test notification* checks Windows notifications; *Preview event reminders* shows the pop-up with a sample meeting (with *Join*) and a sample personal event. If Windows notifications don't pop up, check *Windows Settings → System → Notifications* and *Do not disturb*.
  - When running from source (`npm start`), the app adds a *Communication Hub (dev)* Start menu shortcut, because Windows only shows notifications for apps that have one.
- Unread counts show on the sidebar and the taskbar icon (99+ at most), and the tray icon gets a dot. The taskbar count covers Mail, Chat and your other signed-in accounts. Windows can turn it off: *Settings → Personalization → Taskbar → Taskbar behaviors → Show badges on taskbar apps*.

## Several accounts

You can sign in to more than one Google account, like in Gmail:

- Click your picture at the bottom left and choose **Add another account**. Your browser opens so you can pick or sign in to the account; it becomes the account on screen. This isn't offered while an organization (Google Workspace) account is on screen.
- Click your picture to switch: the other accounts are listed with their unread counts. Mail, Calendar and Meet show the account you pick. You can also switch from the tray icon's menu.
- Every account gets new-mail notifications, even when it isn't on screen; clicking one switches to that account and opens the message. A red dot on your picture means another account has unread mail.
- Event reminders come from the account on screen.
- **Sign out of this account** keeps you signed in to the others; **Sign out of all accounts** returns to the login screen.
- With the personal Google client in *Testing*, every account you add must be listed under **Test users** in the Google Cloud project (*Google Auth Platform → Audience*), or Google shows "Access blocked".

## Settings

Click your picture at the bottom left and choose **Settings** (or press `Ctrl+,`). Settings has these sections:

- **Appearance:** the theme (*Follow Windows*, the default, *Light* or *Dark*), an accent color, the font (seven that come with Windows), the text size (*Small*, *Normal*, *Large* or *Extra large*), and the zoom of Mail and Chat. Text size changes only the words; zoom changes everything in the view. The theme, color, font and text size apply to the whole app, including the reminder pop-up. Emails are still shown on white in dark mode, because most are designed for it, and keep their own font if they have one.
- **Notifications:** New mail, Chat messages (work accounts), Event reminders, Play sound, a test notification and a reminder preview. Under Event reminders, *Pop-up position* picks where the reminder pop-up opens: bottom right (the default), bottom left, center, top right or top left of the screen you're using.
- **Mail:** *Always show images* (on by default) loads pictures in emails without asking. Senders can tell when an email is opened this way. Emails in Spam always ask first. When it's off, each email has *Show images* and *Always show images* buttons.
- **General:** *Start with Windows* (installed app only).
- **Accounts:** every signed-in account, with *Switch* and *Sign out* for each, *Add another account* (personal accounts only), and *Sign out of all accounts*.
- **About:** the version.

Settings are saved in `settings.json` in the app's data folder (`%APPDATA%\Communication Hub`, or `%APPDATA%\Comms Hub` on PCs that had the app under its old name). The installer never deletes that folder, so settings are kept when the app restarts, is reinstalled or is upgraded.

## Tray

- Once you're signed in, minimizing or closing the window minimizes it to the taskbar, and notifications keep coming. To exit, use *Quit* in the tray icon's menu or `Ctrl+Q`. On the login screen, closing the window quits.
- Click the tray icon to show or minimize the window. Right-click it for:
  - *Switch account* (when more than one account is signed in), with unread counts
  - Mail / Chat / Calendar / Meet, with unread counts
  - *Start with Windows*
  - *Sign out* of the account on screen
  - *Quit*
- `Ctrl+1` to `Ctrl+4` switch between views, in sidebar order. `Ctrl+,` opens Settings. `Ctrl+W` minimizes the window and `Ctrl+Q` quits.
- In Mail and Chat, `Ctrl` with `+`, `-` or the mouse wheel zooms, and `Ctrl+0` goes back to 100%. Each keeps its own zoom, also set in Settings → Appearance.

## Windows installer

```
npm run dist
```

This writes `dist/Communication Hub Setup 1.4.1.exe`. The installer is per-user, lets you choose the install folder, and adds Start menu and desktop shortcuts. It isn't code-signed, so SmartScreen will warn the first time. Click *More info → Run anyway*. If Communication Hub is open, the installer closes it before it starts copying files, and so does the uninstaller (`build/installer.nsh`).

If the build fails with `!include: could not open file`, the project folder's path is too long for the installer compiler (Windows' 260-character limit). Build from a folder with a shorter path.

## Files

- `src/main/`: the main process
  - `main.js`: window, tray, notifications, IPC and the self-tests below
  - `auth.js`: Google sign-in and the signed-in accounts
  - `google.js`: API calls, made as a specific account
  - `background.js`: new-mail checks for accounts that aren't on screen
  - `reminders.js`: the event reminder pop-up window
  - `settings.js`: saved settings (`settings.json`)
  - `mail.js`, `mime.js`: sending mail and saving attachments
- `src/preload.js`, `src/reminder-preload.js`: the bridges between the UI and the main process. Tokens never reach the UI.
- `src/renderer/`: the UI: `app.js` (shell, login, account menu), `util.js` (helpers, notifications), `mail.js`, `chat.js`, `calendar.js`, `meet.js`, `settings.js`, and `reminder.html`/`reminder.js` for the pop-up
- `build/installer.nsh`: closes the app before installing or uninstalling
- `setup-package/`: printable guides for IT and for building the work installer
- `build-work-installer.ps1`, `Build work installer.cmd`, `builder-work.js`: build the coworker installer

Not in the repository: `google-oauth.json`, `google-oauth-work.json`, `work-account.json` (company details), `node_modules/`, and built installers (`dist/`, `setup-package/*.exe`).

## Self-tests

Set one of these environment variables before `npm start`. The app does the check, prints the result, and quits. None of them print message contents or your email address. They only work when run from source with `npm start`: the installed app ignores them.

| Variable | What it checks |
|---|---|
| `SMOKE_TEST=1` | Sign-in state and which screen shows |
| `NOTIFY_TEST=1` | Sends one Windows notification and reports what Windows did |
| `REMINDER_TEST=<file.png>` | Reminder pop-up: always on top, survives minimize, hide and crash; Snooze and Dismiss |
| `PREVIEW_TEST=1` or `<file.png>` | The *Preview event reminders* button |
| `POSITION_TEST=<file.png>` | Every reminder pop-up position |
| `SETTINGS_TEST=<file.png>` | Settings, Mail and Calendar pictures in light and dark |
| `MAIL_TEST=<file.png>` | Opens an email (`MAIL_INDEX` picks which) and checks images and sizing |
| `MULTI_TEST=<file.png>` | Account switching, using a temporary stand-in second account that is removed afterwards |
| `BG_TEST=1` | New-mail notifications for an account that isn't on screen: puts a stand-in account on screen, replays your newest inbox email as new, checks Windows shows the notification and that clicking it switches back and opens the email. Sends no email. |
| `SHOT=<file.png>` | A picture of the main window |

PNG files are written to the path you give, so use a folder outside the project.
