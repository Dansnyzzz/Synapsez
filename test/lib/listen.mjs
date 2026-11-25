// A local server on a port `fetch` will talk to.
//
// `listen(0)` takes any free port, and `fetch` refuses some ("bad port", fetch.spec.whatwg.org/#port-blocking).
// Where the dynamic range starts at 1024 (netsh int ipv4 show dynamicport tcp), as it does on this machine, a
// suite that asked for any port was now and then handed 6665 and stopped where it stood. The ones below 1024 are
// outside any dynamic range.
export const PORTS_FETCH_REFUSES = [1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080];

/**
 * The server, listening. A refused port is let go and another asked for.
 *
 * @template {import('node:net').Server} T
 * @param {() => T} make  a new server each time: a closed one cannot listen again at once
 * @returns {T}
 */
export function listening(make) {
  for (let tries = 0; tries < 50; tries += 1) {
    const server = /** @type {T} */ (make().listen(0));
    const at = /** @type {import('node:net').AddressInfo} */ (server.address());
    if (!PORTS_FETCH_REFUSES.includes(at.port)) return server;
    server.close();
  }
  throw new Error('No port here that fetch will talk to.');
}
