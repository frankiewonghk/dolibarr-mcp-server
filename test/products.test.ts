import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { DolibarrClient } from "../src/dolibarr/client.js";
import { registerProductTools } from "../src/tools/products.js";

type Tool = { handler: (args: unknown, extra: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }> };

const UNITS = [
  { rowid: "102", code: "KG", short_label: "kg" },
  { rowid: "103", code: "G", short_label: "g" },
  { rowid: "2", code: "2", short_label: "pcs" },
  { rowid: "7", code: "7", short_label: "box" },
  { rowid: "20", code: "20", short_label: "box" },
];

function setup(product: Record<string, unknown>) {
  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  const fetchImpl = vi.fn(async (url: URL | RequestInfo, init?: RequestInit) => {
    const path = new URL(String(url)).pathname.replace("/api/index.php", "");
    const method = init?.method ?? "GET";
    sent.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path === "/setup/dictionary/units") return new Response(JSON.stringify(UNITS));
    if (method === "POST" && path === "/products") return new Response("77");
    if (method === "PUT") return new Response("{}");
    return new Response(JSON.stringify(product));
  });
  const api = new DolibarrClient({ baseUrl: "https://dolibarr.example.test", apiKey: "k", fetchImpl: fetchImpl as unknown as typeof fetch });
  const server = new McpServer({ name: "t", version: "0" });
  registerProductTools(server, { config: loadConfig({ DOLIBARR_URL: "https://dolibarr.example.test" }), api, canWrite: true });
  const tools = (server as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
  return { tools, sent };
}

describe("product write tools", () => {
  it("create without a ref asks Dolibarr to number it, and resolves the unit", async () => {
    const { tools, sent } = setup({ id: 77, ref: "PR2612-0001", type: "0", status: "1", status_buy: "1" });
    const result = await tools.dolibarr_product_create!.handler(
      { label: "Widget", kind: "product", for_sale: true, for_purchase: true, unit: "kg", min_price: 4, customs_code: "2106" },
      {},
    );
    expect(result.isError).not.toBe(true);
    const post = sent.find((s) => s.method === "POST")!;
    expect(post.body).toEqual({
      ref: "",
      label: "Widget",
      type: 0,
      price_min: 4,
      price_base_type: "HT",
      status: 1,
      status_buy: 1,
      fk_unit: 102,
      customcode: "2106",
    });
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({ created: true, id: 77, ref: "PR2612-0001" });
  });

  it("create keeps a ref that is given", async () => {
    const { tools, sent } = setup({ id: 77 });
    await tools.dolibarr_product_create!.handler({ ref: "W-1", label: "Widget", kind: "service", for_sale: true, for_purchase: false }, {});
    expect(sent.find((s) => s.method === "POST")!.body).toMatchObject({ ref: "W-1", type: 1, status_buy: 0 });
  });

  it("refuses an ambiguous or unknown unit before writing", async () => {
    const { tools, sent } = setup({ id: 77 });
    const ambiguous = await tools.dolibarr_product_create!.handler({ label: "X", kind: "product", for_sale: true, for_purchase: true, unit: "box" }, {});
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.content[0]!.text).toMatch(/Ambiguous unit "box"/);
    const unknown = await tools.dolibarr_product_create!.handler({ label: "X", kind: "product", for_sale: true, for_purchase: true, unit: "lbs" }, {});
    expect(unknown.content[0]!.text).toMatch(/Unknown unit "lbs"/);
    expect(sent.some((s) => s.method === "POST")).toBe(false);
  });

  it("update by ref sends only the fields given", async () => {
    const { tools, sent } = setup({ id: 9, ref: "W-9" });
    const result = await tools.dolibarr_product_update!.handler({ product: "W-9", label: "New", for_purchase: false }, {});
    expect(result.isError).not.toBe(true);
    expect(sent[0]).toMatchObject({ method: "GET", path: "/products/ref/W-9" });
    const put = sent.find((s) => s.method === "PUT")!;
    expect(put.path).toBe("/products/9");
    expect(put.body).toEqual({ label: "New", status_buy: 0 });
  });

  it("update still takes product_id, and refuses an empty change", async () => {
    const { tools, sent } = setup({ id: 9 });
    await tools.dolibarr_product_update!.handler({ product_id: 9, price: 5 }, {});
    expect(sent.find((s) => s.method === "PUT")).toMatchObject({ path: "/products/9", body: { price: 5, price_base_type: "HT" } });
    const empty = await tools.dolibarr_product_update!.handler({ product_id: 9 }, {});
    expect(empty.isError).toBe(true);
    const none = await tools.dolibarr_product_update!.handler({ label: "X" }, {});
    expect(none.isError).toBe(true);
  });
});
