// Stock management: items and an append-only movement log, both in Netlify Database.
import { sql } from "./db.mts";

export type StockItem = {
  id: number;
  name: string;
  sku: string;
  category: string;
  location: string;
  unit: string;
  quantity: number;
  reorder_point: number;
  updated_at: string;
};

export type StockMove = {
  id: number;
  item_id: number;
  item_name: string;
  sku: string;
  delta: number;
  quantity_after: number;
  reason: string;
  author: string;
  created_at: string;
};

let stockReady: Promise<void> | null = null;

/** Creates the stock tables once per warm instance (call after ensureSchema). */
export function ensureStockSchema(): Promise<void> {
  stockReady ??= createStockSchema().catch((err) => {
    stockReady = null;
    throw err;
  });
  return stockReady;
}

async function createStockSchema() {
  const s = sql();
  await s`CREATE TABLE IF NOT EXISTS stock_items (
    id SERIAL PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sku TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL DEFAULT 'pcs',
    quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    reorder_point INTEGER NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, sku)
  )`;
  await s`CREATE TABLE IF NOT EXISTS stock_moves (
    id SERIAL PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
    delta INTEGER NOT NULL,
    quantity_after INTEGER NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  await s`CREATE INDEX IF NOT EXISTS stock_moves_ws ON stock_moves (workspace_id, created_at DESC)`;
}

export async function listStock(workspaceId: string) {
  const s = sql();
  const [items, moves] = await Promise.all([
    s<StockItem>`
      SELECT id, name, sku, category, location, unit, quantity, reorder_point, updated_at
      FROM stock_items WHERE workspace_id = ${workspaceId}
      ORDER BY (quantity <= reorder_point) DESC, name ASC`,
    s<StockMove>`
      SELECT m.id, m.item_id, i.name AS item_name, i.sku, m.delta, m.quantity_after, m.reason, m.author, m.created_at
      FROM stock_moves m JOIN stock_items i ON i.id = m.item_id
      WHERE m.workspace_id = ${workspaceId}
      ORDER BY m.created_at DESC, m.id DESC LIMIT 40`,
  ]);
  return { items, moves };
}

export async function createItem(
  workspaceId: string,
  it: { name: string; sku: string; category: string; location: string; unit: string; quantity: number; reorder_point: number },
  author: string,
) {
  const rows = await sql()<StockItem>`
    INSERT INTO stock_items (workspace_id, name, sku, category, location, unit, quantity, reorder_point)
    VALUES (${workspaceId}, ${it.name}, ${it.sku}, ${it.category}, ${it.location}, ${it.unit}, ${it.quantity}, ${it.reorder_point})
    RETURNING id, name, sku, category, location, unit, quantity, reorder_point, updated_at`;
  const item = rows[0];
  if (item.quantity > 0) {
    await sql()`
      INSERT INTO stock_moves (workspace_id, item_id, delta, quantity_after, reason, author)
      VALUES (${workspaceId}, ${item.id}, ${item.quantity}, ${item.quantity}, ${"Opening stock"}, ${author})`;
  }
  return item;
}

export async function updateItem(
  workspaceId: string,
  id: number,
  it: { name: string; sku: string; category: string; location: string; unit: string; reorder_point: number },
) {
  const rows = await sql()<StockItem>`
    UPDATE stock_items SET name = ${it.name}, sku = ${it.sku}, category = ${it.category}, location = ${it.location},
      unit = ${it.unit}, reorder_point = ${it.reorder_point}, updated_at = now()
    WHERE workspace_id = ${workspaceId} AND id = ${id}
    RETURNING id, name, sku, category, location, unit, quantity, reorder_point, updated_at`;
  return rows[0] ?? null;
}

/** Atomic adjust: refuses to go below zero, and logs the movement in the same statement. */
export async function adjustItem(workspaceId: string, id: number, delta: number, reason: string, author: string) {
  const rows = await sql()<StockItem>`
    WITH upd AS (
      UPDATE stock_items SET quantity = quantity + ${delta}, updated_at = now()
      WHERE workspace_id = ${workspaceId} AND id = ${id} AND quantity + ${delta} >= 0
      RETURNING id, name, sku, category, location, unit, quantity, reorder_point, updated_at
    ), mv AS (
      INSERT INTO stock_moves (workspace_id, item_id, delta, quantity_after, reason, author)
      SELECT ${workspaceId}, id, ${delta}, quantity, ${reason}, ${author} FROM upd
    )
    SELECT * FROM upd`;
  return rows[0] ?? null;
}

export async function deleteItem(workspaceId: string, id: number) {
  const rows = await sql()<{ id: number }>`
    DELETE FROM stock_items WHERE workspace_id = ${workspaceId} AND id = ${id} RETURNING id`;
  return rows.length > 0;
}

const DEMO_STOCK = [
  { name: "USB-C charging cable (2 m)", sku: "CAB-USBC-2M", category: "Cables", location: "Shelf A1", unit: "pcs", quantity: 64, reorder_point: 20 },
  { name: "Wireless mouse", sku: "PER-MOUSE-W", category: "Peripherals", location: "Shelf A2", unit: "pcs", quantity: 7, reorder_point: 10 },
  { name: "27\" monitor", sku: "MON-27-4K", category: "Displays", location: "Storeroom", unit: "pcs", quantity: 4, reorder_point: 2 },
  { name: "Laptop stand", sku: "ACC-STAND", category: "Accessories", location: "Shelf B1", unit: "pcs", quantity: 0, reorder_point: 3 },
  { name: "Printer paper (A4)", sku: "OFF-A4-500", category: "Office", location: "Cupboard 2", unit: "reams", quantity: 18, reorder_point: 10 },
  { name: "Noise-cancelling headset", sku: "AUD-HEADSET", category: "Audio", location: "Shelf A3", unit: "pcs", quantity: 12, reorder_point: 5 },
  { name: "Whiteboard markers", sku: "OFF-MARK-4", category: "Office", location: "Cupboard 1", unit: "packs", quantity: 3, reorder_point: 6 },
  { name: "HDMI adapter", sku: "CAB-HDMI-AD", category: "Cables", location: "Shelf A1", unit: "pcs", quantity: 22, reorder_point: 8 },
];

const DEMO_MOVES: [string, number, string, string][] = [
  ["PER-MOUSE-W", -3, "New starters: Priya, Jun, Ana", "Sofia"],
  ["ACC-STAND", -2, "Issued to design team", "Jun"],
  ["CAB-USBC-2M", 40, "Supplier delivery #4821", "Dev"],
  ["OFF-MARK-4", -2, "Sprint planning room", "Marcus"],
  ["MON-27-4K", -1, "Replaced a faulty unit", "Dev"],
  ["ACC-STAND", -1, "Issued to Marcus", "Sofia"],
];

export async function seedStock(workspaceId: string) {
  const s = sql();
  const ids: Record<string, number> = {};
  for (const it of DEMO_STOCK) {
    // Start from the quantity before the demo movements, then replay them so the log adds up.
    const net = DEMO_MOVES.filter((m) => m[0] === it.sku).reduce((a, m) => a + m[1], 0);
    const opening = it.quantity - net;
    const rows = await s<{ id: number }>`
      INSERT INTO stock_items (workspace_id, name, sku, category, location, unit, quantity, reorder_point, created_at)
      VALUES (${workspaceId}, ${it.name}, ${it.sku}, ${it.category}, ${it.location}, ${it.unit}, ${opening}, ${it.reorder_point}, now() - interval '10 days')
      RETURNING id`;
    ids[it.sku] = rows[0].id;
    await s`INSERT INTO stock_moves (workspace_id, item_id, delta, quantity_after, reason, author, created_at)
      VALUES (${workspaceId}, ${rows[0].id}, ${opening}, ${opening}, ${"Opening stock"}, ${"Sofia"}, now() - interval '10 days')`;
  }
  let hoursAgo = DEMO_MOVES.length * 9;
  for (const [sku, delta, reason, author] of DEMO_MOVES) {
    const id = ids[sku];
    await s`
      WITH upd AS (UPDATE stock_items SET quantity = quantity + ${delta} WHERE id = ${id} RETURNING id, quantity)
      INSERT INTO stock_moves (workspace_id, item_id, delta, quantity_after, reason, author, created_at)
      SELECT ${workspaceId}, id, ${delta}, quantity, ${reason}, ${author}, now() - make_interval(hours => ${hoursAgo}) FROM upd`;
    hoursAgo -= 9;
  }
}
