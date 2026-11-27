const fs = require("fs");
const path = require("path");

const OUTDIR = "./public/";
const EXPECTED_POSTS = 56;

const files = fs.readdirSync(OUTDIR).filter((x) => !x.endsWith(".map"));
const posts = files.filter((x) => /\d{4}-\d{2}-\d{2}-/.test(x));

if (posts.length < EXPECTED_POSTS) {
  console.error(
    `Did not find at least ${EXPECTED_POSTS} posts, only found ${posts.length}.`
  );
  posts.map(console.log);
  process.exit(1);
}

const noIndex = posts.filter(
  (x) => !fs.existsSync(path.join(OUTDIR, x, "index.html"))
);

if (noIndex.length) {
  console.error(`Found ${noIndex.length} posts without an index file.`);
  process.exit(1);
}

const requiredFiles = [
  // Structure
  "index.html",
  "404.html",
  "robots.txt",
  "rss.xml",
  "sitemap.xml",
  // Pages
  "posts/index.html",
  "colophon/index.html",
  "cv/index.html",
  "projects/index.html",
];

const missingRequiredFiles = requiredFiles.filter(
  (x) => !fs.existsSync(path.join(OUTDIR, x))
);

if (missingRequiredFiles.length) {
  console.error(`Missing required files: ${missingRequiredFiles.join(", ")}.`);
  process.exit(1);
}

const rss = fs.readFileSync(path.join(OUTDIR, "rss.xml"), "utf8");
const rssItems = rss.match(/<item>[\s\S]*?<\/item>/g) || [];
if (rssItems.length !== 20) {
  console.error(`Expected 20 RSS items, found ${rssItems.length}.`);
  process.exit(1);
}
for (const item of rssItems) {
  const links = item.match(/<link>.*?<\/link>/g) || [];
  if (links.length !== 1) {
    console.error(`Expected 1 <link> per RSS item, found ${links.length}.`);
    process.exit(1);
  }
}
if (rss.includes('src="wingspan_page.jpg"') || rss.includes('src=&quot;wingspan_page.jpg&quot;')) {
  console.error("Found unresolved relative image src in rss.xml.");
  process.exit(1);
}

function findDSStore(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.name === ".DS_Store") {
      return full;
    }
    if (entry.isDirectory()) {
      const hit = findDSStore(full);
      if (hit) return hit;
    }
  }
  return null;
}

const dsStore = findDSStore(OUTDIR);
if (dsStore) {
  console.error(`Found leaked .DS_Store file in build output: ${dsStore}`);
  process.exit(1);
}
