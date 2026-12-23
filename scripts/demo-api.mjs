// A tiny API for the example workflow, so it needs no keys and no internet.
import http from "node:http";

const PORT = Number(process.env.PORT ?? 4010);
const routes = {
  "GET /orders/42": { id: 42, total: 150, currency: "usd" },
  "GET /customers/7": { id: 7, name: 'Tom & "Jerry"' },
  "POST /reviews": { id: "review-1", status: "open" },
  "POST /approvals": { id: "approval-1", status: "approved" },
  "POST /receipts": { id: "receipt-1", status: "sent" },
};

http
  .createServer((req, res) => {
    req.resume();
    const reply = routes[`${req.method} ${req.url}`];
    // Slow enough to see parallel nodes running in the editor.
    setTimeout(() => {
      res.writeHead(reply ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(reply ?? { error: "Not found" }));
    }, 800);
  })
  .listen(PORT, () => console.log(`Demo API on port ${PORT}`));
