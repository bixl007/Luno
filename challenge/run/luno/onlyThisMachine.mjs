// Loaded into Luno's servers: a connection to any other machine fails before it starts, its name is not even looked up.
import net from "node:net";

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : typeof args[0] === "object" ? args[0] : { host: args[1] };
  const host = options.host ?? "localhost";
  if (options.path || ["127.0.0.1", "::1", "localhost"].includes(host)) return connect.apply(this, args);
  process.nextTick(() => this.destroy(Object.assign(new Error("Only this machine can be reached"), { code: "ECONNREFUSED" })));
  return this;
};
