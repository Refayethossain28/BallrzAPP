# Wisp

See movement at home from Wi-Fi signals alone, with no cameras. A small ESP32 board listens to your router; people
moving between the two disturb the signal, and the dashboard shows it. Without a board, it runs on sample scenes.

## Try it without hardware

```
npm run wisp          # then open http://localhost:3001
```

## Use it with a board

**You need:** an ESP32, ESP32-S2, S3 or C3 development board (about $5 to $10), a USB *data* cable, a 2.4 GHz Wi-Fi
network, and a computer with Chrome or Edge. ESP8266 and ESP32-C5/C6 boards don't work with this sketch.

1. Install [Arduino IDE](https://www.arduino.cc/en/software). In **Boards Manager**, install **esp32 by Espressif Systems** (3.x).
2. Open `wisp/firmware/wisp-node/wisp-node.ino`. Set `WIFI_NAME` and `WIFI_PASS`. Don't commit them.
3. Plug the board in, choose it under **Tools → Board** ("ESP32 Dev Module" fits most) and its port, then **Upload**.
   If upload stalls on "Connecting…", hold the board's BOOT button.
4. Close Serial Monitor if it's open. Run `npm run wisp`, open <http://localhost:3001>, press **Connect over USB**.
5. Put the board 3 to 6 m from the router so people pass between them. Leave the room empty and press
   **Calibrate empty room**. Recalibrate after moving the board, the router or large furniture.

**To watch from a phone,** set `PC_IP` in the sketch to your computer's local address and upload again. The board can then
run from any USB charger. Start the server with `HOST=0.0.0.0 npm run wisp`, open `http://<computer's address>:3001`
on the phone, and press **Use the Wi-Fi stream** if it doesn't start by itself. There is no password, so anyone on
your Wi-Fi can open it and see whether you're home.

## What's real and what isn't

| | Your board | Sample scenes |
|---|---|---|
| Someone present, moving or still | Measured | Measured, from simulated radio data |
| Breathing rate | Measured when one person is still for about 15 s; not always found | Same |
| Number of people | Not measurable with one link (shows "1+") | Scripted |
| Position and pose | Not measurable; the figure is an illustration | Scripted |
| Heart rate | Not measurable | Scripted |
| Fall | Only "movement stopped suddenly", which sitting down also triggers | Same rule, scripted scene |

A very still person can eventually read as an empty room. Pets, fans and neighbours through thin walls can read as
movement. Don't rely on it as a medical device, fall detector or burglar alarm. The away alarm only works while the
page is open. Only monitor people who know about it.

## How it works

- `firmware/wisp-node/` pings the router 25 times a second and sends the strength of 52 slices of the channel per reply.
- `engine.js` holds the whole detector plus the radio model behind the sample scenes, which feed the same detector.
- `server.mjs` relays the board's Wi-Fi stream to browsers. Not needed over USB.
- `npm run test:wisp` covers the detector, the line format and the board-to-browser path.

Inspired by [RuView](https://github.com/ruvnet/RuView), a much larger project (multi-board meshes, pose research).
Wisp shares no code with it.
