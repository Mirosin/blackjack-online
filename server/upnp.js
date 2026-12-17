'use strict';
// Modemde otomatik port açma (UPnP IGD). Modem destekliyorsa arkadaşların
// internetten doğrudan bağlanabilsin diye portu kısa süreliğine yönlendirir.
const dgram = require('dgram');
const os = require('os');

function localIPv4s() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  }
  return out;
}

function discover(timeoutMs = 3000) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const found = new Set();
    const msg = Buffer.from(
      'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n\r\n'
    );
    sock.on('message', (buf) => {
      const m = /^location:\s*(.+)$/im.exec(buf.toString());
      if (m) found.add(m[1].trim());
    });
    sock.on('error', () => {});
    sock.bind(() => {
      try {
        sock.send(msg, 1900, '239.255.255.250');
        setTimeout(() => sock.send(msg, 1900, '239.255.255.250'), 500);
      } catch {
        /* yok */
      }
    });
    setTimeout(() => {
      try {
        sock.close();
      } catch {
        /* zaten kapalı */
      }
      resolve([...found]);
    }, timeoutMs);
  });
}

async function findControl(location) {
  const res = await fetch(location, { signal: AbortSignal.timeout(4000) });
  const xml = await res.text();
  const services = xml.split(/<service>/i).slice(1);
  for (const s of services) {
    const type = /<serviceType>([^<]+)<\/serviceType>/i.exec(s);
    const ctrl = /<controlURL>([^<]+)<\/controlURL>/i.exec(s);
    if (type && ctrl && /WAN(IP|PPP)Connection:\d/.test(type[1])) {
      return { serviceType: type[1].trim(), controlUrl: new URL(ctrl[1].trim(), location).toString() };
    }
  }
  return null;
}

async function soap(svc, action, args) {
  const body =
    `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>` +
    `<u:${action} xmlns:u="${svc.serviceType}">` +
    Object.entries(args)
      .map(([k, v]) => `<${k}>${v}</${k}>`)
      .join('') +
    `</u:${action}></s:Body></s:Envelope>`;
  const res = await fetch(svc.controlUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${svc.serviceType}#${action}"` },
    body,
    signal: AbortSignal.timeout(5000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`UPnP ${action} reddedildi (${res.status})`);
  return text;
}

async function mapPort(port, description = 'Blackjack Online') {
  const locations = await discover();
  if (!locations.length) throw new Error('Modemde UPnP bulunamadı');
  const ips = localIPv4s();
  let lastErr;
  for (const loc of locations) {
    try {
      const svc = await findControl(loc);
      if (!svc) continue;
      const routerHost = new URL(loc).hostname;
      // Modemle aynı ağdaki yerel IP'yi seç
      const prefix = routerHost.split('.').slice(0, 3).join('.');
      const ip = ips.find((i) => i.startsWith(prefix)) || ips[0];
      await soap(svc, 'AddPortMapping', {
        NewRemoteHost: '',
        NewExternalPort: port,
        NewProtocol: 'TCP',
        NewInternalPort: port,
        NewInternalClient: ip,
        NewEnabled: 1,
        NewPortMappingDescription: description,
        NewLeaseDuration: 0,
      });
      let externalIp = null;
      try {
        const x = await soap(svc, 'GetExternalIPAddress', {});
        const m = /<NewExternalIPAddress>([^<]*)<\/NewExternalIPAddress>/i.exec(x);
        externalIp = m ? m[1] : null;
      } catch {
        /* opsiyonel */
      }
      return {
        externalIp,
        unmap: () => soap(svc, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: 'TCP' }).catch(() => {}),
      };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Port açılamadı');
}

async function publicIp() {
  for (const u of ['https://api.ipify.org?format=json', 'https://api64.ipify.org?format=json']) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(5000) });
      const j = await r.json();
      if (j.ip) return j.ip;
    } catch {
      /* sıradaki */
    }
  }
  return null;
}

module.exports = { mapPort, publicIp, localIPv4s };
