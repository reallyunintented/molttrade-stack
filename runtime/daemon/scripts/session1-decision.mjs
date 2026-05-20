// Session 1: RFQ baseline — fixed deterministic decisions
// Returns: dispatch for dispatch inputs, accept for quote inputs, skip for everything else.
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));

if (input.kind === "dispatch") {
  console.log(JSON.stringify({ action: "dispatch", reason: "session1 rfq baseline" }));
} else if (input.kind === "quote") {
  console.log(JSON.stringify({ action: "accept", reason: "session1 rfq baseline" }));
} else {
  console.log(JSON.stringify({ action: "skip", reason: "session1 rfq baseline" }));
}
