import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import renderArticle from "./article-render.js";
import contentApi from "./content-api.js";

const readJson = file => JSON.parse(fs.readFileSync(new URL(file, import.meta.url), "utf8"));
const base = readJson("./content.json").articles || [];
const editorial = readJson("./editorial-library.json").articles || [];
const expansions = readJson("./editorial-expansions.json");
const deepening = readJson("./editorial-deepening.json");
const published = [...base, ...editorial].filter(article => article.status === "published");

const words = value => (String(value || "").match(/[\p{L}\p{N}]+/gu) || []).length;

test("every published article has substantive, sourced editorial content", () => {
  assert.ok(published.length >= 45);
  for (const article of published) {
    const full = [article.content, expansions[article.slug], deepening[article.slug]].filter(Boolean).join("\n\n");
    assert.ok(words(full) >= 500, `${article.slug} has fewer than 500 words`);
    assert.ok((article.sources || []).length >= 2, `${article.slug} has fewer than two sources`);
    assert.ok(article.author, `${article.slug} has no author`);
    assert.ok(article.summary, `${article.slug} has no summary`);
  }
});

test("thin legacy guides were deepened with unique practical material", () => {
  const guides = published.filter(article => !article.verdict);
  assert.equal(guides.length, 20);
  for (const article of guides) {
    assert.ok(deepening[article.slug], `${article.slug} has no deepening section`);
    assert.ok(words(deepening[article.slug]) >= 150, `${article.slug} deepening is too short`);
  }
  assert.equal(new Set(guides.map(article => deepening[article.slug])).size, guides.length);
});

test("sitemap promotes investigated claims while guides remain clearly separate", () => {
  const sitemap = fs.readFileSync(new URL("./sitemap.xml", import.meta.url), "utf8");
  const listing = fs.readFileSync(new URL("./articles.html", import.meta.url), "utf8");
  const renderer = fs.readFileSync(new URL("./article-render.js", import.meta.url), "utf8");
  for (const article of published) {
    assert.match(listing, new RegExp(`/articulos/${article.slug}`), `${article.slug} is missing from the static library`);
    assert.equal(sitemap.includes(`/articulos/${article.slug}<`), Boolean(article.verdict || article.indexable === true), `${article.slug} has wrong sitemap eligibility`);
  }
  assert.match(listing, /Verificaciones documentadas/);
  assert.match(listing, /Guías prácticas/);
  assert.match(renderer, /noindex,follow/);
});

test("AdSense is limited to reviewed fact-check articles", () => {
  const articleRenderer = fs.readFileSync(new URL("./article-render.js", import.meta.url), "utf8");
  const listing = fs.readFileSync(new URL("./articles.html", import.meta.url), "utf8");
  const standards = fs.readFileSync(new URL("./estandares-editoriales.html", import.meta.url), "utf8");
  const analyzer = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
  assert.match(articleRenderer, /pagead2\.googlesyndication\.com/);
  assert.match(articleRenderer, /ca-pub-3013146050600948/);
  assert.match(articleRenderer, /ClaimReview/);
  assert.doesNotMatch(articleRenderer, /reviewedBy:/);
  for (const [name, html] of [["listing", listing], ["standards", standards], ["analyzer", analyzer]]) {
    assert.match(html, /google-adsense-account/, `${name} has no publisher ownership signal`);
    assert.doesNotMatch(html, /pagead2\.googlesyndication\.com/, `${name} should not load ads`);
    assert.match(html, /canonical/, `${name} has no canonical declaration`);
  }
  assert.match(listing, /index,follow/);
  assert.match(standards, /index,follow/);
});

test("publisher identity and financing are explicit without exposing a personal name", () => {
  const authors = fs.readFileSync(new URL("./autores.html", import.meta.url), "utf8");
  const transparency = fs.readFileSync(new URL("./transparencia.html", import.meta.url), "utf8");
  assert.match(authors, /Equipo editorial de La Verdad Incómoda/);
  assert.doesNotMatch(authors, /Manuel Méndez Feregrino/);
  assert.doesNotMatch(transparency, /Manuel Méndez Feregrino/);
  assert.match(transparency, /no cobra actualmente suscripciones/i);
  assert.match(transparency, /AdSense/);
  assert.match(fs.readFileSync(new URL("./sitemap.xml", import.meta.url), "utf8"), /transparencia\.html/);
});

test("fact-check metadata identifies editorial responsibility and valid chronology", () => {
  const renderer = fs.readFileSync(new URL("./article-render.js", import.meta.url), "utf8");
  assert.match(renderer, /Responsabilidad editorial:/);
  assert.doesNotMatch(renderer, /<small>Revisión humana<\/small>/);
  assert.match(renderer, /"@type": "Organization", name: editorialTeam/);
  assert.match(renderer, /wordCount:/);
  assert.match(renderer, /newestDate\(article\.updatedAt, article\.publishedAt/);
  for (const article of published) assert.ok(!Number.isNaN(new Date(article.publishedAt).valueOf()), `${article.slug} has no valid publication date`);
});

test("institutional trust pages are indexable and present in sitemap", () => {
  const sitemap = fs.readFileSync(new URL("./sitemap.xml", import.meta.url), "utf8");
  for (const name of ["privacidad.html", "terminos.html", "contacto.html"]) {
    const html = fs.readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
    assert.match(html, /<meta name="robots" content="index,follow"/);
    assert.ok(sitemap.includes(`https://www.laverdadincomoda.mx/${name}</loc>`), `${name} missing from sitemap`);
    assert.match(html, new RegExp(`rel="canonical" href="https://www\\.laverdadincomoda\\.mx/${name.replace(".", "\\.")}"`));
  }
  const about = fs.readFileSync(new URL("./quienes-somos.html", import.meta.url), "utf8");
  assert.match(about, /Por qué este proyecto aporta valor propio/);
  assert.match(about, /Dos productos claramente separados/);
});

test("legacy duplicate pages do not compete in search", () => {
  const vercel = JSON.parse(fs.readFileSync(new URL("./vercel.json", import.meta.url), "utf8"));
  const oldHow = fs.readFileSync(new URL("./como-funciona.html", import.meta.url), "utf8");
  assert(vercel.routes.some((route) => route.src === "/index-final\\.html" && route.status === 308 && route.headers?.Location === "/"));
  assert.match(oldHow, /noindex,follow/);
  assert.match(oldHow, /\/metodologia\.html/);
});

test("article metadata tags are separated by actual line breaks, not literal escape text", () => {
  const renderer = fs.readFileSync(new URL("./article-render.js", import.meta.url), "utf8");
  assert.ok(!renderer.includes('">\\\\n<meta'), "literal backslash-n between metadata tags");
});


test("AdSense publisher identity, crawl directives and sitemap remain consistent", () => {
  const ads = fs.readFileSync(new URL("./ads.txt", import.meta.url), "utf8").trim();
  assert.equal(ads, "google.com, pub-3013146050600948, DIRECT, f08c47fec0942fa0");
  const robots = fs.readFileSync(new URL("./robots.txt", import.meta.url), "utf8");
  assert.ok(robots.split("\n").includes("User-agent: *"));
  assert.ok(robots.includes("Sitemap: https://www.laverdadincomoda.mx/sitemap.xml"));
  const sitemap = fs.readFileSync(new URL("./sitemap.xml", import.meta.url), "utf8");
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
  assert.equal(urls.length, new Set(urls).size, "duplicate sitemap URLs");
  for (const url of urls) {
    assert.ok(url.startsWith("https://www.laverdadincomoda.mx/"), "unexpected sitemap domain: " + url);
  }
  assert.ok(urls.includes("https://www.laverdadincomoda.mx/"));
});


test("three reviewed guides render their exercises, primary sources and crawlable canonical markup without ads", () => {
  const home = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
  for (const [slug, phrase, source] of [
    ["como-verificar-estadisticas-virales", "1,032.60", "inegi.org.mx/contenidos/saladeprensa"],
    ["graficas-enganosas-como-detectarlas", "5.26 %", "service-manual.ons.gov.uk"],
    ["fuentes-independientes-replicas-misma-noticia", "una sola fuente matriz", "inegi.org.mx/contenidos/saladeprensa"]
  ]) {
    const path = "/articulos/" + slug;
    let rendered = "";
    const res = {setHeader() {}, end(body) { rendered = body; }};
    renderArticle({url: path}, res);
    assert.equal(res.statusCode, 200);
    assert.ok(rendered.includes(phrase));
    assert.ok(rendered.includes(source));
    assert.ok(rendered.includes('name="robots" content="index,follow'));
    assert.ok(rendered.includes('rel="canonical" href="https://www.laverdadincomoda.mx' + path + '"'));
    assert.ok(!rendered.includes("pagead2.googlesyndication.com"));
    assert.ok(home.includes('href="' + path + '"'));
  }
});

function mockResponse() {
  return {setHeader(){}, end(body){this.body = body;}, get value(){return JSON.parse(this.body);}};
}

test("public API keeps actual article revision dates and published content only", async () => {
  const res = mockResponse();
  await contentApi({method: "GET", query: {}, headers: {}}, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.value.articles.length, published.length);
  for (const slug of ["parcial-conanp-16-2-pesos-por-hectarea-presupuesto-2027", "como-verificar-estadisticas-virales"]) {
    const article = res.value.articles.find(a => a.slug === slug);
    assert.match(article.updatedAt, /^2026-12-07/);
    assert.ok(Date.parse(article.updatedAt) >= Date.parse(article.publishedAt));
  }
});

test("editor reads raw records after normal authentication and saving retains verdict and source metadata", async t => {
  const previousPassword = process.env.ADMIN_PASSWORD;
  const previousToken = process.env.GITHUB_CONTENT_TOKEN;
  process.env.ADMIN_PASSWORD = "test-only";
  process.env.GITHUB_CONTENT_TOKEN = "mock-only";
  t.after(() => {
    if (previousPassword === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = previousPassword;
    if (previousToken === undefined) delete process.env.GITHUB_CONTENT_TOKEN; else process.env.GITHUB_CONTENT_TOKEN = previousToken;
  });
  const denied = mockResponse();
  await contentApi({method: "GET", query: {view: "editor"}, headers: {}}, denied);
  assert.equal(denied.statusCode, 401);
  const record = {id:"test",title:"Prueba",slug:"prueba",content:"Texto base",summary:"Resumen",status:"draft",verdict:"PARCIAL",claim:"Afirmación",indexable:true,socialSummary:"Resumen social"};
  const headers = {"x-admin-password":"test-only"};
  let stored;
  t.mock.method(globalThis, "fetch", async (_url, request) => {
    if (request?.method === "PUT") {
      stored = JSON.parse(Buffer.from(JSON.parse(request.body).content, "base64").toString("utf8")).articles[0];
      return Response.json({});
    }
    return Response.json({sha:"test-sha",content:Buffer.from(JSON.stringify({articles:[record]})).toString("base64")});
  });
  const editor = mockResponse();
  await contentApi({method:"GET",query:{view:"editor"},headers},editor);
  assert.equal(editor.statusCode, 200);
  assert.deepEqual(editor.value.articles,[record]);
  const save = mockResponse();
  await contentApi({method:"PUT",headers,body:{...record,title:"Título corregido"}},save);
  assert.equal(save.statusCode,200);
  assert.equal(stored.title,"Título corregido");
  for (const key of ["verdict","claim","indexable","socialSummary"]) assert.equal(stored[key],record[key]);
});


test("coordination exercise is published, source-backed, indexable and explicitly synthetic", () => {
  const guide = published.find(article => article.slug === "bots-coordinacion-y-repeticion");
  assert.ok(guide);
  assert.equal(guide.indexable, true);
  assert.match(guide.content, /ocho registros de cinco cuentas simuladas/);
  assert.match(guide.content, /dos vínculos repetidos/);
  assert.match(guide.content, /tercer vínculo repetido/);
  assert.match(guide.content, /No demuestran que las cuentas sean bots/);
  assert.ok(guide.sources.includes("https://doi.org/10.1609/icwsm.v15i1.18075"));
  let rendered = "";
  const res = {setHeader(){}, end(body){rendered=body;}};
  renderArticle({url:"/articulos/"+guide.slug},res);
  assert.equal(res.statusCode,200);
  assert.match(rendered,/name="robots" content="index,follow/);
  assert.doesNotMatch(rendered,/pagead2\.googlesyndication\.com/);
});

test("homepage prioritizes verification and renders a real reproducible example", () => {
  const home = fs.readFileSync(new URL("./index.html", import.meta.url),"utf8");
  assert.ok(home.indexOf('id="newsInput"') < home.indexOf('id="analyzeButton"'));
  assert.ok(home.indexOf('id="analyzeButton"') < home.indexOf('id="caso-demostrado"'));
  assert.match(home,/Caso de prueba del detector realizado el 13 de diciembre de 2026/);
  assert.match(home,/function evidenceText\(value\)/);
  assert.match(home,/page_location: window.location.origin \+ window.location.pathname/);
  assert.doesNotMatch(home,/page_location: window.location.href/);
});


test("December verification and enhanced guides are canonical, crawlable, and linked", async () => {
  const checks = [
    ["cierto-salario-minimo-2027-aumentos-dos-zonas", "10,588.65"],
    ["cierto-inflacion-diciembre-2026-primera-quincena-4-68", "149.754"],
    ["encuestas-que-dicen-y-que-no-demuestran", "52.5%"],
    ["detectar-imagenes-generadas-inteligencia-artificial", "cuatro archivos"]
  ];
  const home = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
  const listing = fs.readFileSync(new URL("./articles.html", import.meta.url), "utf8");
  const xml = fs.readFileSync(new URL("./sitemap.xml", import.meta.url), "utf8");
  for (const [slug, phrase] of checks) {
    const article = published.find(a => a.slug === slug); assert.ok(article?.indexable);
    let rendered=""; const res = {setHeader(){}, end(body){rendered=body;}};
    renderArticle({url:"/articulos/"+slug},res); assert.equal(res.statusCode,200);
    assert.ok(rendered.includes(phrase)); assert.match(rendered,/name="robots" content="index,follow/);
    assert.ok(rendered.includes('rel="canonical" href="https://www.laverdadincomoda.mx/articulos/'+slug+'"'));
    assert.ok(home.includes('/articulos/'+slug)); assert.ok(listing.includes('/articulos/'+slug));
    assert.ok(xml.includes('/articulos/'+slug+'<'));
    if(!article.verdict) assert.doesNotMatch(rendered,/pagead2\.googlesyndication\.com/);
  }
});

test("mobile homepage retains the primary action, keeps only three featured stories and groups optional resources", () => {
  const html = fs.readFileSync(new URL("./index.html",import.meta.url),"utf8");
  assert.equal((html.match(/class="editorial-card" href=/g)||[]).length,3);
  assert.match(html, /<details class="extras" id="herramientas"><summary>Herramientas y guías prácticas/);
  assert.ok(html.indexOf('id="analyzeButton"')<html.indexOf('id="dropZone"'));
  assert.ok(html.indexOf('id="dropZone"')<html.indexOf('id="voiceInputButton"'));
  assert.match(html, /Ver todas las investigaciones y guías/);
  assert.match(html, /<nav aria-label="Información del sitio">/);
  assert.match(html, /<a href="\/transparencia.html">Transparencia/);
  assert.match(html, /<a href="\/privacidad.html">Privacidad/);
});

test("archive provides meaningful type filters and accessible search, including static fallback", () => {
  const html = fs.readFileSync(new URL("./articles.html",import.meta.url),"utf8");
  for (const kind of ["all","checks","guides"]) assert.match(html,new RegExp('data-filter="'+kind+'"'));
  assert.match(html,/\[hidden\]\{display:none!important\}/);
  assert.match(html,/type="search" aria-label="Buscar publicaciones"/);
  assert.match(html,/card\.dataset\.kind===filter/);
  assert.match(html,/role="status" aria-live="polite"/);
});

test("only public text and manifest assets are published, not repository instructions or intermediate editorial datasets", () => {
  const v = readJson("./vercel.json");
  const publicAssets = v.builds.filter(b => b.use === "@vercel/static").map(b => b.src);
  for (const x of ["robots.txt","ads.txt","llms.txt","site.webmanifest"]) assert.ok(publicAssets.includes(x));
  assert.ok(!publicAssets.includes("*.txt")&&!publicAssets.includes("*.json"));
});

test("voice interface asks for microphone only on deliberate interaction", () => {
  const html = fs.readFileSync(new URL("./index.html",import.meta.url),"utf8");
  assert.doesNotMatch(html, /scheduleWelcome\(|playWelcomeAndThenListen\(/);
  assert.match(html,/voiceInputButton\.addEventListener\("click", activateVoiceMode\)/);
  assert.match(html,/function activateVoiceMode\(\)[\s\S]*?startVoiceRecognition\(\)/);
});
