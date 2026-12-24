import { isIP } from "node:net";

// The development proxy is the first trusted hop when accessed over the LAN.
// Never forward a browser's self-reported forwarding headers.
export function sanitizeDevProxyHeaders(proxyReq, req) {
  for (const header of [
    "forwarded", "x-forwarded-for", "x-real-ip", "cf-connecting-ip",
    "true-client-ip", "x-forwarded-host", "x-forwarded-proto", "x-forwarded-port",
  ]) {
    proxyReq.removeHeader(header);
  }
  const peer = req.socket.remoteAddress;
  if (typeof peer === "string" && isIP(peer)) {
    proxyReq.setHeader("x-forwarded-for", peer);
  }
}

export function configureDevProxy(proxy) {
  proxy.on("proxyReq", sanitizeDevProxyHeaders);
}
