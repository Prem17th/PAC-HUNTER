# PAC-HUNTER

Real-time **3v2 asymmetrical multiplayer browser maze game** (up to 3 Runners vs. 2 Hunters) built with Node.js, Express, Socket.io, and HTML5 Canvas.

## Features
- **3v2 Flexible Lobbies:** Start with any combination from 1v1 up to 3v2, with QR code LAN/tunnel join links and host persistence.
- **Dark POV Maze:** `45x45` procedural maze with a tight spotlight, `65` sparse pellets, and `04:30` match timer.
- **Combat & Abilities:**
  - **Runners (100 HP):** `SHOT` (`10 DMG`, friendly fire enabled), `DASH [-10]` (`10s` speed boost), and `VIEW` (`15s` movement charge -> `5s` full-map reveal).
  - **Hunters (100 HP):** `SHOT` (`15 DMG`, `8%` charge cost), contact elimination, and `VIEW` (`5s` reveal + `10s` elimination boost).
- **Zero-Asset 8-Bit Web Audio:** Procedural Web Audio synthesizer with customizable volume and keybinds.

## Local Setup
```bash
npm install
npm start
```
Open `http://localhost:3000` (or scan the lobby QR code from mobile devices on the same Wi-Fi/hotspot).

## Render Deployment
- **Build Command:** `npm install`
- **Start Command:** `npm start`
- **Port:** Automatically binds to `process.env.PORT || 3000` on `0.0.0.0`.
