const { Server } = require("node:net");

const marker = process.env.DELIVERY_PREVIEW_MARKER;
if (marker) {
  const listen = Server.prototype.listen;
  Server.prototype.listen = function (...args) {
    const first = args[0];
    if (first && typeof first === "object" && first.port != null) {
      args[0] = { ...first, host: "127.0.0.1" };
    } else if (typeof first === "number" || /^\d+$/.test(String(first))) {
      if (typeof args[1] === "string") args[1] = "127.0.0.1";
      else args.splice(1, 0, "127.0.0.1");
    }
    this.once("listening", () => {
      const address = this.address();
      if (address && address.address === "127.0.0.1")
        process.stdout.write("\n" + marker + ":" + address.port + "\n");
    });
    return listen.apply(this, args);
  };
}
