// Generate db/sales.sqlite from data/sales.xlsx: the same orders, kept the way an order system's database keeps them
// (orders, order lines, customers, products), for the read_api sample (api/orders.sql joins them back).
// Run: pnpm gen:db   (needs `pnpm build` once for the devbi package, and Node 22.16 or later)
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { readXlsx } from "devbi";

const xlsx = await readXlsx(readFileSync(new URL("../data/sales.xlsx", import.meta.url)), { sheet: "明細" });
const col = (name) => xlsx.columns.find((c) => c.name === name).values;
const [dates, orderNos, customers, regions, categories, products, qtys, prices] = ["受注日", "受注番号", "顧客", "地域", "商品分類", "商品", "数量", "単価"].map(col);

const file = new URL("../db/sales.sqlite", import.meta.url);
mkdirSync(new URL("../db/", import.meta.url), { recursive: true });
rmSync(file, { force: true });
const db = new DatabaseSync(file.pathname);
db.exec(`
  CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, region TEXT NOT NULL);
  CREATE TABLE products (id INTEGER PRIMARY KEY, category TEXT NOT NULL, name TEXT NOT NULL);
  CREATE TABLE orders (order_no TEXT PRIMARY KEY, order_date DATE NOT NULL, customer_id INTEGER NOT NULL REFERENCES customers(id));
  CREATE TABLE order_lines (order_no TEXT NOT NULL REFERENCES orders(order_no), line_no INTEGER NOT NULL,
    product_id INTEGER NOT NULL REFERENCES products(id), qty INTEGER NOT NULL, unit_price INTEGER NOT NULL, PRIMARY KEY (order_no, line_no));
`);
const ids = (values, key) => {
  const map = new Map();
  values.forEach((_, i) => {
    const k = key(i);
    if (!map.has(k)) map.set(k, map.size + 1);
  });
  return map;
};
const customerIds = ids(customers, (i) => `${customers[i]}\t${regions[i]}`);
const productIds = ids(products, (i) => `${categories[i]}\t${products[i]}`);
db.exec("BEGIN");
const insert = (sql) => db.prepare(sql);
const c = insert("INSERT INTO customers VALUES (?, ?, ?)");
for (const [k, id] of customerIds) c.run(id, ...k.split("\t"));
const p = insert("INSERT INTO products VALUES (?, ?, ?)");
for (const [k, id] of productIds) p.run(id, ...k.split("\t"));
const o = insert("INSERT OR IGNORE INTO orders VALUES (?, ?, ?)");
const l = insert("INSERT INTO order_lines VALUES (?, ?, ?, ?, ?)");
const lineNo = new Map();
for (let i = 0; i < orderNos.length; i++) {
  const day = dates[i].toISOString().slice(0, 10);
  o.run(orderNos[i], day, customerIds.get(`${customers[i]}\t${regions[i]}`));
  const n = (lineNo.get(orderNos[i]) ?? 0) + 1;
  lineNo.set(orderNos[i], n);
  l.run(orderNos[i], n, productIds.get(`${categories[i]}\t${products[i]}`), qtys[i], prices[i]);
}
db.exec("COMMIT");

// The people's schedule (担当者の予定: visits, on-site work, meetings, days off), for the schedule tile
// (dashboards/schedule.dash.json, api/schedules.sql). Made up from a fixed seed, for every day of a window around now,
// so the same file comes out each time. All-day entries keep a date alone ('2026-12-08'), the others a date and time.
db.exec(`
  CREATE TABLE staff (id INTEGER PRIMARY KEY, name TEXT NOT NULL, section TEXT NOT NULL, sort_order INTEGER NOT NULL);
  CREATE TABLE schedules (id INTEGER PRIMARY KEY, staff_id INTEGER NOT NULL REFERENCES staff(id), kind TEXT NOT NULL,
    title TEXT NOT NULL, starts_at DATETIME NOT NULL, ends_at DATETIME NOT NULL, customer_id INTEGER REFERENCES customers(id),
    note TEXT, version INTEGER NOT NULL DEFAULT 0, updated_by TEXT, updated_at DATETIME);
`);
const STAFF = [
  ["佐藤 健", "営業"],
  ["鈴木 美咲", "営業"],
  ["高橋 大輔", "営業"],
  ["田中 優子", "営業"],
  ["伊藤 翔太", "サービス"],
  ["渡辺 由美", "サービス"],
  ["山本 拓也", "サービス"],
  ["中村 彩", "サービス"],
  // Joins in January: no entries before (the tile still shows the row: api/schedules.sql starts from the people).
  ["小林 誠", "サービス", "2027-01-04"],
];
let seed = 20261201;
const random = () => {
  // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (list) => list[Math.floor(random() * list.length)];
const customerList = [...customerIds].map(([k, id]) => ({ id, name: k.split("\t")[0], region: k.split("\t")[1] }));
const dayText = (t) => new Date(t).toISOString().slice(0, 10);
const at = (day, hm) => `${day} ${hm}:00`;
db.exec("BEGIN");
const st = insert("INSERT INTO staff VALUES (?, ?, ?, ?)");
STAFF.forEach(([name, section], i) => st.run(i + 1, name, section, (i + 1) * 10));
const sc = insert(
  "INSERT INTO schedules (staff_id, kind, title, starts_at, ends_at, customer_id, note, version, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'seed', '2026-11-30 18:00:00')",
);
let entries = 0;
const add = (...v) => {
  sc.run(...v);
  entries++;
};
const FIRST = Date.UTC(2026, 9, 1); // 2026-10-01
const LAST = Date.UTC(2027, 11, 31); // 2027-12-31
const DAY = 86_400_000;
// Days a person is away (a trip or a day off of several days), so nothing else is put on them.
const busyUntil = new Map();
for (let t = FIRST; t <= LAST; t += DAY) {
  const day = dayText(t);
  const weekday = new Date(t).getUTCDay();
  STAFF.forEach(([, section, joined], i) => {
    const id = i + 1;
    if ((busyUntil.get(id) ?? "") >= day || (joined && day < joined)) return;
    const service = section === "サービス";
    // Saturdays: some on-site work for the service team; Sundays: none.
    if (weekday === 0 || (weekday === 6 && (!service || random() > 0.15))) return;
    if (random() < 0.04) {
      const days = random() < 0.3 ? 2 : 1;
      const last = dayText(t + (days - 1) * DAY);
      add(id, "休み", "休暇", day, last, null, null);
      busyUntil.set(id, last);
      return;
    }
    if (!service && weekday >= 2 && weekday <= 4 && random() < 0.03) {
      const c = pick(customerList.filter((x) => x.region !== "関東"));
      const last = dayText(t + DAY);
      add(id, "出張", `出張（${c.region}）`, day, last, c.id, `${c.name} ほか`);
      busyUntil.set(id, last);
      return;
    }
    if (weekday === 1 && !service) add(id, "社内", "週次会議", at(day, "09:00"), at(day, "10:00"), null, null);
    if (service) {
      if (weekday !== 6 && random() < 0.05) {
        // Work that takes two or three days at one place.
        const c = pick(customerList);
        const days = random() < 0.5 ? 2 : 3;
        const last = dayText(t + (days - 1) * DAY);
        add(id, "作業", `${c.name} 設置作業`, at(day, "09:00"), at(last, "17:00"), c.id, "機器の入れ替え");
        busyUntil.set(id, last);
        return;
      }
      const jobs = weekday === 6 ? 1 : random() < 0.3 ? 1 : 2;
      const slots = jobs === 1 ? [["09:00", "12:00"]] : [["09:00", "12:00"], ["13:30", "17:00"]];
      for (const [from, to] of slots) {
        const c = pick(customerList);
        add(id, "作業", `${c.name} ${pick(["点検", "修理", "点検", "納品"])}`, at(day, from), at(day, to), c.id, random() < 0.2 ? "部品を持っていく" : null);
      }
      return;
    }
    const visits = Math.floor(random() * 3) + (weekday === 1 ? 0 : 1);
    const starts = ["10:30", "13:00", "15:00", "16:30"].sort(() => random() - 0.5).slice(0, visits).sort();
    for (const from of starts) {
      const c = pick(customerList);
      const [h, m] = from.split(":").map(Number);
      const to = `${String(h + 1).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
      add(id, "訪問", c.name, at(day, from), at(day, to), c.id, random() < 0.25 ? pick(["見積の説明", "新商品の案内", "納期の相談", "定期訪問"]) : null);
    }
  });
}
db.exec("COMMIT");
db.exec("VACUUM");
db.close();
console.log(`db/sales.sqlite: ${lineNo.size} orders, ${orderNos.length} lines, ${STAFF.length} people, ${entries} schedule entries`);
