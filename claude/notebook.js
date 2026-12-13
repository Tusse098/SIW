// Connects Claude to the website's MCP server through the mounted socket.
const socket = require("node:net").connect("/run/ideas/mcp.sock");
process.stdin.pipe(socket).pipe(process.stdout);
socket.on("error", (err) => {
  console.error(err.message);
  process.exit(1);
});
socket.on("close", () => process.exit());
