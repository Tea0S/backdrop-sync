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

let n = 0;
for (const slug of fs
  .readdirSync(root, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)) {
  const wiki = path.join(root, slug, "wiki");
  if (!fs.existsSync(wiki)) continue;
  for (const file of walk(wiki)) {
    let t = fs.readFileSync(file, "utf8");
    if (t.startsWith("---\n\n")) {
      fs.writeFileSync(file, "---\n" + t.slice(5));
      n += 1;
    }
  }
}
console.log("fixed", n);
