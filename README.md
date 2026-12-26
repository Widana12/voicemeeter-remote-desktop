# VM Remote Desktop

Windows tray companion for **VM Remote** — the Voicemeeter remote-control app. It runs the bundled `vm-agent` for you, shows the pairing information and answers the phone's auto search.

| Part | Repository | What it is |
| --- | --- | --- |
| **VM Remote Desktop** | this repo | Windows tray app for the PC: bundled agent, pairing code |
| VM Agent | [voicemeeter-agent](https://github.com/Widana12/voicemeeter-agent) | the Node HTTP agent that runs on the PC (bundled inside this app) |
| VM Remote | [voicemeeter-remote-android](https://github.com/Widana12/voicemeeter-remote-android) | Android app that controls Voicemeeter |

## Features

- **Runs the agent for you** — starts the bundled `vm-agent/server.mjs` with the built-in Node (no Node install needed) and restarts it automatically if it stops.
- **Random pairing code** — on first run the app creates `%APPDATA%\VM Remote\config.json` with port `8789` and a fresh random 8-character code. Nothing is bundled with the exe, so every PC gets its own code.
- **New code** — asks for confirmation, writes a new random code and restarts the agent. Your phone needs the new code to connect again.
- **Auto search** — the agent answers discovery probes on **UDP 8797**, so **Auto search for PC** in the phone app finds this PC (name, address, port) without typing anything.
- **Pairing window** — PC name, LAN address (copy), MAC address, last phone connection, pairing code (Show / Hide / Copy) and Open at login.
- **Tray icon** — closing the window keeps the app in the tray. The tray menu shows the status, copies the pairing code or address, has Open at login, and Quit.
- **Open at login** — starts VM Remote hidden in the tray when you sign in to Windows, with no taskbar button. Click the tray icon to open the window on the taskbar.

## How it works

1. On launch the app makes sure `%APPDATA%\VM Remote\config.json` exists (creating it with a random pairing code if needed).
2. It spawns the bundled agent as a child process: Electron itself runs `resources\agent\server.mjs` with `ELECTRON_RUN_AS_NODE=1`, `VM_AGENT_CONFIG` pointing at that config file and `VM_DISCOVERY_PORT=8797`. The agent listens on TCP `8789` (HTTP API) and UDP `8797` (auto search), bound to all interfaces.
3. The tray and the window poll `GET /api/status` every 2 seconds to show whether the agent is running, the agent version and the last phone that connected.
4. **New code** writes a new random token to the config and restarts the agent.

The portable exe bundles a copy of `vm-agent` (`server.mjs`, `vm-helper.ps1`, and `app/` with the published APK — no `config.json`).

Voicemeeter must be installed and running on the PC (`VoicemeeterRemote64.dll` in `C:\Program Files (x86)\VB\Voicemeeter`). The app works with Voicemeeter Standard, Banana and Potato; the phone UI adapts to the detected version.

## Firewall

Allow TCP `8789` (phone → agent) and UDP `8797` (auto search) on **Private** networks in Windows Firewall; Windows may prompt the first time the agent starts. LAN only — never forward these ports or expose them to the internet.

## Config

`%APPDATA%\VM Remote\config.json`:

```json
{ "port": 8789, "token": "a1b2c3d4" }
```

- `token` is the pairing code the phone must send; generated randomly on first run; use **New code** (or delete the file and restart) to replace it.
- `port` defaults to `8789`; edit it if the port is taken.
- `VM_AGENT_CONFIG` overrides the config path (useful for tests on a spare port).

## Run from source

Requires Node 24 and Windows.

```powershell
npm install
npx electron .
```

When run unpackaged the app uses `../vm-agent` as the agent folder and `../vm-agent/config.json` as the config unless `VM_AGENT_CONFIG` is set — so clone the agent repo into a folder named `vm-agent` next to this one (see Build).

## Build

The portable exe bundles the agent, so clone [voicemeeter-agent](https://github.com/Widana12/voicemeeter-agent) **next to this folder** first, using the folder names shown (the build reads `../vm-agent`):

```
your-workspace/
  vm-agent/            <- clone of voicemeeter-agent; agent files are bundled from here
  vm-remote-desktop/   <- this repo
```

```powershell
git clone https://github.com/Widana12/voicemeeter-agent vm-agent
git clone https://github.com/Widana12/voicemeeter-remote-desktop vm-remote-desktop
```

```powershell
npm install
node scripts\build-dist.cjs
```

Output: `VM-Remote-Desktop-<version>.exe` in `output/` (in the original monorepo it is copied to the workspace `output/` folder next to the other builds). The working files are built in a temp folder first.

Quit the running VM Remote tray app before rebuilding — Windows locks the exe in `output/` while it runs, so copying over it fails with `EBUSY`.

## Files

| File | What it is |
| --- | --- |
| `main.js` | Electron main process: tray, window, config and pairing code, agent child process, IPC |
| `preload.js` | `window.vmRemote` bridge for the renderer |
| `renderer/` | Window UI (`index.html`, `style.css`, `app.js`) |
| `build/icon.png`, `build/tray.png` | App and tray icons, generated by `scripts/make-icon.ps1` |
| `scripts/build-dist.cjs` | Builds the portable exe with electron-builder and copies it to `output/` |
| `scripts/make-icon.ps1` | Redraws the icon PNGs with System.Drawing |
