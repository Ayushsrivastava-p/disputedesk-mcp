import express from "express";
import cors from "cors";
import { createClient } from "@supabase/supabase-js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const app = express();
app.use(cors());
app.use(express.json());

const SUPABASE_URL = process.env.SUPABASE_URL || "YOUR_SUPABASE_URL";
const SUPABASE_KEY = process.env.SUPABASE_KEY || "YOUR_SUPABASE_ANON_KEY";
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// 1. REST API FOR WEB APP (View & Edit Disputes)
app.get("/api/disputes", async (req, res) => {
  const { data, error } = await supabase
    .from("disputes")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

app.put("/api/disputes/:id", async (req, res) => {
  const { id } = req.params;
  const { approved_credit_note, status, resolution_notes, disputed_amount, reason_category } = req.body;
  const { data, error } = await supabase
    .from("disputes")
    .update({ approved_credit_note, status, resolution_notes, disputed_amount, reason_category })
    .eq("id", id)
    .select();
  if (error) return res.status(500).json({ error: error.message });
  res.json(data[0]);
});

app.delete("/api/disputes/:id", async (req, res) => {
  const { id } = req.params;
  const { error } = await supabase.from("disputes").delete().eq("id", id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

// 2. MCP SERVER FOR CLAUDE (Zero AI inside!)
function createMcpServer() {
  const server = new McpServer({
    name: "DisputeDesk MCP",
    version: "1.0.0",
  });

  server.tool(
    "log_invoice_dispute",
    "Log a B2B invoice short-payment dispute or deduction into DisputeDesk.",
    {
      invoice_number: z.string().describe("Invoice number, e.g., INV-204"),
      buyer_name: z.string().describe("Name of the buyer/customer company"),
      invoice_amount: z.number().describe("Original total invoice amount in INR"),
      paid_amount: z.number().describe("Actual amount paid by the buyer in INR"),
      reason_category: z.enum(["Damaged Goods", "Tax / GST Error", "Rate Mismatch", "Short Delivery", "Other"]).describe("Category of the dispute"),
      buyer_notes: z.string().describe("Summary of buyer's deduction claim from email/WhatsApp"),
    },
    async ({ invoice_number, buyer_name, invoice_amount, paid_amount, reason_category, buyer_notes }) => {
      const disputed_amount = Math.max(0, invoice_amount - paid_amount);
      const { data, error } = await supabase
        .from("disputes")
        .insert([{
          invoice_number,
          buyer_name,
          invoice_amount,
          paid_amount,
          disputed_amount,
          approved_credit_note: 0,
          reason_category,
          buyer_notes,
          status: "Open",
        }])
        .select();

      if (error) {
        return { content: [{ type: "text", text: `Error saving dispute: ${error.message}` }], isError: true };
      }
      return {
        content: [{
          type: "text",
          text: `Dispute logged in DisputeDesk! ID: ${data[0].id} | Invoice: ${invoice_number} | Buyer: ${buyer_name} | Shortfall: ₹${disputed_amount} (${reason_category}). Review and approve credit notes on your live DisputeDesk dashboard.`,
        }],
      };
    }
  );

  server.tool(
    "list_disputes",
    "Fetch current invoice disputes and their resolution status from DisputeDesk.",
    {},
    async () => {
      const { data, error } = await supabase
        .from("disputes")
        .select("invoice_number, buyer_name, disputed_amount, approved_credit_note, status, reason_category")
        .order("created_at", { ascending: false })
        .limit(10);

      if (error) {
        return { content: [{ type: "text", text: `Error fetching disputes: ${error.message}` }], isError: true };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }
  );

  return server;
}

app.all("/mcp", async (req, res) => {
  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => transport.close());
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

app.get("/", (req, res) => res.send("DisputeDesk API & MCP Server is Live!"));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`DisputeDesk server running on port ${PORT}`));