// A Bambu printer's status link, in-process: what it says is up to the test.
// For a whole printer (files, prints, camera) there is fake-printer/.
// Speaks just enough MQTT 3.1.1 over TLS for rumqttc: CONNECT -> CONNACK,
// SUBSCRIBE -> SUBACK + immediate push_status report, PINGREQ -> PINGRESP.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";

function mqttLength(n) {
  const bytes = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    bytes.push(b);
  } while (n > 0);
  return Buffer.from(bytes);
}

function mqttPublish(topic, payloadObj) {
  const t = Buffer.from(topic, "utf8");
  const p = Buffer.from(JSON.stringify(payloadObj), "utf8");
  const header = Buffer.alloc(2);
  header.writeUInt16BE(t.length, 0);
  const body = Buffer.concat([header, t, p]);
  return Buffer.concat([Buffer.from([0x30]), mqttLength(body.length), body]);
}

function selfSignedCert() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fs-bambu-cert-"));
  const keyPath = path.join(dir, "key.pem");
  const certPath = path.join(dir, "cert.pem");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyPath, "-out", certPath,
    "-days", "1", "-subj", "/CN=localhost",
  ], { stdio: "ignore" });
  const key = fs.readFileSync(keyPath);
  const cert = fs.readFileSync(certPath);
  fs.rmSync(dir, { recursive: true, force: true });
  return { key, cert };
}

/** `push(report)` changes what the printer says. */
export async function startFakeBambuMqtt(serial, initialReport, listenOn = 0) {
  const { key, cert } = selfSignedCert();
  let report = initialReport;
  const sockets = new Set();
  const server = tls.createServer({ key, cert }, (sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    let buf = Buffer.alloc(0);
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const firstByte = buf[0];
        const type = firstByte >> 4;
        let mult = 1, rem = 0, i = 1, more = true;
        while (more) {
          if (i >= buf.length) return;
          const b = buf[i++];
          rem += (b & 0x7f) * mult;
          mult *= 128;
          more = (b & 0x80) !== 0;
        }
        if (buf.length < i + rem) return;
        const body = buf.subarray(i, i + rem);
        buf = buf.subarray(i + rem);
        if (type === 1) {
          // CONNECT -> CONNACK (accepted)
          sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
        } else if (type === 8) {
          // SUBSCRIBE -> SUBACK + push initial status
          const pid = body.subarray(0, 2);
          sock.write(Buffer.concat([Buffer.from([0x90, 0x03]), pid, Buffer.from([0x00])]));
          sock.write(mqttPublish(`device/${serial}/report`, { print: { command: "push_status", ...report } }));
        } else if (type === 3) {
          // PUBLISH (e.g. pushall) -> PUBACK if QoS 1, then re-send report
          const qos = (firstByte >> 1) & 3;
          if (qos === 1) {
            const tlen = body.readUInt16BE(0);
            const pid = body.subarray(2 + tlen, 4 + tlen);
            sock.write(Buffer.concat([Buffer.from([0x40, 0x02]), pid]));
          }
          sock.write(mqttPublish(`device/${serial}/report`, { print: { command: "push_status", ...report } }));
        } else if (type === 12) {
          // PINGREQ -> PINGRESP
          sock.write(Buffer.from([0xd0, 0x00]));
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(listenOn, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    address: `127.0.0.1:${port}`,
    push(next) {
      report = next;
      const pkt = mqttPublish(`device/${serial}/report`, { print: { command: "push_status", ...report } });
      for (const s of sockets) s.write(pkt);
    },
    close: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(resolve);
      }),
  };
}
