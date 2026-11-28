// The page's entry point: the catalog is in the page (<script type="application/json" id="devbi-catalog">), so the
// page needs nothing else and opens from a file share or file:// too.
import { createRoot } from "react-dom/client";
import type { Catalog } from "../src/types.js";
import { App } from "./app.js";
import "./style.css";

const data = document.getElementById("devbi-catalog");
const root = document.getElementById("root");
if (data && root) {
  const catalog = JSON.parse(data.textContent ?? "") as Catalog;
  createRoot(root).render(<App catalog={catalog} />);
}
