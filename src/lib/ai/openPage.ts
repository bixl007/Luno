// Opens a page of the public web, for web search.
import axios, { type AxiosRequestConfig, type AxiosResponse } from "axios";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

const subnets = (family: "ipv4" | "ipv6", ranges: string[]) => {
  const list = new BlockList();
  for (const range of ranges) {
    const [net, prefix] = range.split("/");
    list.addSubnet(net, Number(prefix), family);
  }
  return list;
};

// Private, shared, loopback, link-local, protocol, documentation, 6to4 relay, benchmark, multicast and reserved ranges.
const SPECIAL_V4 = subnets("ipv4", [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
  "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
]);
// Public IPv6 is 2000::/3. Everything else (loopback, local, multicast, IPv4-mapped, NAT64) falls outside it.
const GLOBAL_V6 = subnets("ipv6", ["2000::/3"]);
// The parts of 2000::/3 that are not ordinary hosts: protocol assignments (Teredo included), documentation and 6to4.
const SPECIAL_V6 = subnets("ipv6", ["2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"]);

/** Whether an IP address belongs to the public internet. Anything that is not an IP address does not. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !SPECIAL_V4.check(ip, "ipv4");
  return family === 6 && GLOBAL_V6.check(ip, "ipv6") && !SPECIAL_V6.check(ip, "ipv6");
}

type AddressRule = (ip: string) => boolean;

/** Whether an address may be asked for: http or https, and public if the host is an IP address. Names are checked when they resolve. */
export function canOpen({ protocol, hostname }: URL, isAllowed: AddressRule = isPublicAddress): boolean {
  const host = hostname.replace(/^\[|\]$/g, "");
  return /^https?:$/.test(protocol) && (!isIP(host) || isAllowed(host));
}

const refusal = () => Object.assign(new Error("Address not allowed"), { code: "ERR_ADDRESS_NOT_ALLOWED" });

type PageOptions = Pick<AxiosRequestConfig, "headers" | "timeout" | "signal" | "maxContentLength" | "maxRedirects"> & {
  /** Looks a name up; replaced in tests. */
  resolve?: (hostname: string, options: dns.LookupAllOptions, done: (error: Error | null, addresses: dns.LookupAddress[]) => void) => void;
  /** Which IP addresses may be connected to; replaced in tests. */
  isAllowed?: AddressRule;
};

/** Fetches a page as text, following redirects. `url` is the final address. Throws on any failure. */
export async function fetchPublicPage(
  url: string,
  { resolve = dns.lookup, isAllowed = isPublicAddress, ...limits }: PageOptions
): Promise<{ data: string; headers: AxiosResponse["headers"]; url: string }> {
  const check = (address: string) => {
    if (!canOpen(new URL(address), isAllowed)) throw refusal();
  };
  // Runs as the socket connects, so the addresses checked are the ones used.
  const lookup: LookupFunction = (hostname, options, done) =>
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return done(error, "");
      if (!addresses.length || !addresses.every(({ address }) => isAllowed(address))) return done(refusal(), "");
      if (options.all) return done(null, addresses);
      done(null, addresses[0].address, addresses[0].family);
    });

  check(url);
  const response = await axios.get<string>(url, {
    ...limits,
    responseType: "text",
    adapter: "http", // the only adapter that uses the agents
    httpAgent: new http.Agent({ lookup }),
    httpsAgent: new https.Agent({ lookup }),
    proxy: false,
    beforeRedirect: (next) => check(next.href),
  });
  return { data: response.data, headers: response.headers, url: response.request?.res?.responseUrl ?? url };
}
