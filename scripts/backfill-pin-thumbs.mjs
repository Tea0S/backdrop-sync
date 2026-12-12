import fs from "fs";
import path from "path";

const root = "C:/Users/Bambi/Documents/Roleplay Writing/BackDrop";

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.name.endsWith(".md")) out.push(p);
  }
  return out;
}

function parseFm(text) {
  if (!text.startsWith("---")) return null;
  const end = text.indexOf("\n---", 3);
  if (end < 0) return null;
  const fm = text.slice(3, end).replace(/^\r?\n/, "");
  const body = text.slice(end + 4).replace(/^\r?\n/, "");
  return { fm, body };
}

for (const slug of fs
  .readdirSync(root, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)) {
  const packPath = path.join(root, slug, "map", "pack.json");
  if (!fs.existsSync(packPath)) continue;
  const pack = JSON.parse(fs.readFileSync(packPath, "utf8"));
  const mediaDir = path.join(root, slug, "map", "media");
  const mediaFiles = fs.existsSync(mediaDir) ? fs.readdirSync(mediaDir) : [];
  const byTitle = new Map();
  for (const pin of pack.pins || []) {
    const title = String(pin.name || "")
      .trim()
      .toLowerCase();
    const hover = String(pin.hover_thumbnail_url || "").trim();
    if (!title || !hover) continue;
    let vaultPath = null;
    if (hover.startsWith("media://")) {
      const id = hover.slice("media://".length).replace(/[^a-zA-Z0-9_-]/g, "");
      const hit = mediaFiles.find((f) => f.startsWith(id));
      if (hit) vaultPath = `BackDrop/${slug}/map/media/${hit}`;
    } else if (/^https?:/i.test(hover)) {
      vaultPath = hover;
    }
    if (vaultPath) byTitle.set(title, vaultPath);
  }
  const wikiRoot = path.join(root, slug, "wiki");
  if (!fs.existsSync(wikiRoot)) continue;
  let n = 0;
  for (const file of walk(wikiRoot)) {
    const text = fs.readFileSync(file, "utf8");
    const parsed = parseFm(text);
    if (!parsed) continue;
    if (!/backdrop_type:\s*wiki/.test(parsed.fm)) continue;
    const tm = parsed.fm.match(/title:\s*(.+)/);
    const title = (
      tm ? tm[1].trim().replace(/^"|"$/g, "") : path.basename(file, ".md")
    ).toLowerCase();
    const thumb = byTitle.get(title);
    if (!thumb) continue;
    const isPin = /backdrop_source:\s*pin/.test(parsed.fm);
    const curM = parsed.fm.match(/thumbnail_url:\s*(.*)/);
    const cur = curM ? curM[1].trim() : "";
    if (!isPin && cur && cur !== "null" && cur !== "") continue;
    if (cur === thumb || cur === JSON.stringify(thumb)) continue;
    const lines = parsed.fm.split(/\r?\n/);
    let found = false;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith("thumbnail_url:")) {
        lines[i] = `thumbnail_url: ${JSON.stringify(thumb)}`;
        found = true;
        break;
      }
    }
    if (!found) lines.push(`thumbnail_url: ${JSON.stringify(thumb)}`);
    const proper = `---\n${lines.join("\n")}\n---\n${parsed.body}`;
    fs.writeFileSync(file, proper);
    n += 1;
  }
  console.log(slug, "thumbs", byTitle.size, "notes updated", n);
}
