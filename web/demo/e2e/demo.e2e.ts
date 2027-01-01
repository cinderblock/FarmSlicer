// The built demo in a real browser: `bun run test:demo` (web/demo/README.md).
import { test as base, expect, type Locator, type Page } from "@playwright/test";

/** What the demo says no to on purpose; the browser logs it all the same. */
const EXPECTED = [/\/api\/shares\?/];
/** Firefox's word for a live stream (/api/printers/events) ending with its page. */
const LEFT = /Failed to load ‘’. A ServiceWorker intercepted the request/;
/** Playwright's own code in Firefox, when the test leaves a page whose worker was still loading something. */
const CUT_OFF = /NS_BINDING_ABORTED.*chrome:\/\/juggler\//;

const test = base.extend<{ page: Page }>({
  page: async ({ page }, run) => {
    const wrong: string[] = [];
    page.on("pageerror", (e) => wrong.push(`uncaught: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      if (EXPECTED.some((x) => x.test(m.location().url)) || LEFT.test(m.text()) || CUT_OFF.test(m.text())) return;
      wrong.push(`console: ${m.text()} (${m.location().url})`);
    });
    page.on("response", (r) => {
      if (r.status() >= 400 && !EXPECTED.some((x) => x.test(r.url()))) wrong.push(`${r.status()}: ${r.request().method()} ${r.url()} ${r.request().postData() ?? ""}`);
    });
    await run(page);
    expect(wrong, "errors while the test ran").toEqual([]);
  },
});

interface Job {
  id: string;
  model_name: string;
  username: string;
  status: string;
}
interface Print {
  id: string;
  job_id: string;
  printer_name: string;
}

const api = <T>(page: Page, path: string): Promise<T> => page.evaluate(async (p) => (await fetch(p)).json(), `/api${path}`);

/** Opens the demo, and waits until it runs. */
async function open(page: Page, path = "/") {
  await page.goto(path);
  await expect(page.locator(".demo-strip")).toBeVisible();
  await expect(page.locator(".app")).toBeVisible();
}

/** The visitor's own jobs of a model, newest first. */
const mine = async (page: Page, model: string) =>
  (await api<Job[]>(page, "/jobs")).filter((j) => j.model_name.startsWith(model) && j.username === "demo");

/** A printer's card on the home page. */
const card = (page: Page, name: string) => page.locator(".printer-card").filter({ has: page.getByRole("heading", { name }) });

test("every page opens", async ({ page }) => {
  await open(page);
  const [job] = await api<Job[]>(page, "/jobs");
  const [print] = await api<Print[]>(page, "/prints");
  const [project] = await api<{ id: string; name: string }[]>(page, "/projects");
  const pages = [
    ["/jobs", "Jobs"],
    [`/jobs/${job.id}`, job.model_name],
    ["/prints", "Prints"],
    [`/prints/${print.id}`, "3DBenchy"],
    ["/projects", "Projects"],
    [`/projects/${project.id}`, project.name],
    ["/queue", "Queue"],
    ["/guide", "How to print"],
    ["/printers", "Printers"],
    ["/profiles", "Profiles"],
    ["/library", "Library"],
    ["/account", "Account"],
    ["/groups", "Groups"],
    ["/labels", "Labels"],
    ["/filament", "Filament"],
    ["/filament/spools/1", "Spool 1"],
    ["/slice", "Settings"],
  ];
  for (const [path, heading] of pages) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: heading }).first(), path).toBeVisible();
    // What a page asks for after it shows.
    await page.waitForTimeout(400);
  }
});

test("two printers are printing when it opens", async ({ page }) => {
  await open(page);
  await expect(card(page, "X1C Left")).toContainText("Printing");
  await expect(card(page, "X1C Left")).toContainText("Twisted planter");
  await expect(card(page, "X1C Left")).toContainText(/3[5-7]\s*%/);
  await expect(card(page, "Voron")).toContainText("3DBenchy");
  await expect(card(page, "A1 mini")).toContainText("Offline");
});

test("the cameras show what the printers do", async ({ page, browserName }) => {
  test.skip(browserName === "webkit" && process.platform !== "darwin", "only Apple's WebKit has WebGL in workers");
  // Drawn without a graphics card in CI.
  test.setTimeout(150_000);
  await open(page);
  // A picture that came, and how wide it is.
  const width = (at: Locator) => at.evaluate((img: HTMLImageElement) => img.naturalWidth);
  for (const name of ["X1C Left", "X1C Right", "Voron"]) {
    // A card out of sight has no picture yet.
    await card(page, name).scrollIntoViewIfNeeded();
    const preview = card(page, name).getByRole("img", { name: `${name} camera` });
    await expect(preview, name).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => width(preview), { message: name, timeout: 60_000 }).toBeGreaterThan(400);
  }
  for (const name of ["MK4S", "A1 mini"]) await expect(card(page, name).getByRole("button", { name: "live camera" })).toHaveCount(0);

  await page.getByRole("button", { name: "Open X1C Left live camera" }).click();
  const live = page.getByRole("dialog").getByRole("img", { name: "X1C Left camera" });
  await expect.poll(() => width(live), { timeout: 60_000 }).toBeGreaterThan(600);
  // It moves.
  const first = await live.getAttribute("src");
  await expect.poll(() => live.getAttribute("src"), { timeout: 30_000 }).not.toBe(first);
});

test("a print can be followed, paused, resumed and stopped", async ({ page }) => {
  await open(page);
  const print = (await api<Print[]>(page, "/prints?active=1")).find((p) => p.printer_name === "Voron")!;
  await page.goto(`/prints/${print.id}`);
  await expect(page.locator("canvas").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/layer \d+ of 240/)).toBeVisible();
  await page.getByRole("button", { name: "Pause" }).first().click();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("button", { name: "Pause" }).first()).toBeVisible();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByText("Cancelled").first()).toBeVisible();
});

test("a plate sent to a printer prints, and asks how it went", async ({ page }) => {
  // Over a minute of printing.
  test.setTimeout(150_000);
  await open(page);
  const [job] = await mine(page, "3DBenchy");
  await page.goto(`/jobs/${job.id}`);
  await page.getByRole("button", { name: "Print…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator(".target", { hasText: "X1C Right" }).locator(".target-radio").click();
  await dialog.locator(".btn-primary").click();
  await expect(page).toHaveURL("/prints");
  const print = (await api<Print[]>(page, "/prints?active=1")).find((p) => p.printer_name === "X1C Right")!;
  expect(print.job_id).toBe(job.id);
  await page.goto(`/prints/${print.id}`);
  await expect(page.getByText("Printing").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "How did it go?" })).toBeVisible({ timeout: 110_000 });
});

test("a page slower than its poll still changes", async ({ page }) => {
  // The list of prints asks every 3 s; here each answer takes 4.
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = async (...ask) => {
      const res = await real(...ask);
      if (String(ask[0]).startsWith("/api/prints?limit")) await new Promise((r) => setTimeout(r, 4000));
      return res;
    };
  });
  await open(page, "/prints");
  const print = (await api<Print[]>(page, "/prints?active=1")).find((p) => p.printer_name === "X1C Left")!;
  const row = page.getByRole("row").filter({ has: page.locator(`a[href="/prints/${print.id}"]`) });
  await expect(row).toContainText("Printing");
  // Not with the page's own button, which would ask again by itself.
  await page.evaluate(async (id) => {
    await fetch(`/api/prints/${id}/control`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"action":"stop"}' });
  }, print.id);
  await expect(row).toContainText("Cancelled");
});

test("clearing the bed sends the next plate from the queue", async ({ page }) => {
  await open(page, "/queue");
  await page.getByRole("button", { name: "Bed is clear", exact: true }).first().click();
  await expect(page.getByText(/MK4S is \w+ Shelf bracket/)).toBeVisible();
});

test("two slices of a model, side by side", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  const [job] = await mine(page, "3DBenchy");
  await page.goto(`/jobs/${job.id}`);
  await page.getByRole("button", { name: "Compare with…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: `Other slices of ${job.model_name}` })).toBeVisible();
  await dialog.locator(".compare-pick").first().click();
  // Comes once both slices are read and drawn: 13 s on 4 cores without a graphics card.
  await expect(page.getByRole("button", { name: "Stop comparing" }).first()).toBeVisible({ timeout: 60_000 });
});

test("a model is sliced here, and the result is a job", async ({ page }) => {
  test.setTimeout(270_000);
  await open(page);
  const before = await api<Job[]>(page, "/jobs");
  const small = before.find((j) => j.model_name.startsWith("Cable clip"))!;
  await page.goto(`/slice?from=${small.id}`);
  await page.locator(".slice-button:enabled").click();
  // Slow where there's no graphics card: the page draws the slicing as it goes.
  await expect.poll(async () => (await api<Job[]>(page, "/jobs")).length, { timeout: 120_000 }).toBe(before.length + 1);
  await expect.poll(async () => (await api<Job[]>(page, "/jobs"))[0].status, { timeout: 120_000 }).toBe("done");
  const [made] = await api<Job[]>(page, "/jobs");
  const picture = await page.evaluate(async (id) => (await fetch(`/api/jobs/${id}/thumbnail`)).headers.get("content-type"), made.id);
  expect(picture).toBe("image/png");
  await page.goto(`/jobs/${made.id}`);
  await expect(page.getByRole("button", { name: "Print…" })).toBeVisible();
});

test("G-code downloads", async ({ page }) => {
  await open(page);
  const [job] = await api<Job[]>(page, "/jobs");
  await page.goto(`/jobs/${job.id}`);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download G-code" }).click()]);
  expect(download.suggestedFilename()).toContain("gcode");
  expect(await download.failure()).toBeNull();
});

test("starting over undoes what was done", async ({ page }) => {
  await open(page, "/queue");
  await page.getByRole("button", { name: "Bed is clear", exact: true }).first().click();
  await expect(page.getByText(/MK4S is/)).toBeVisible();
  const strip = page.locator(".demo-strip");
  await strip.getByRole("button", { name: "Start over" }).click();
  await strip.getByRole("button", { name: "Start over" }).click();
  await expect(page).toHaveURL("/");
  await page.goto("/queue");
  await expect(page.getByRole("button", { name: "Bed is clear", exact: true }).first()).toBeVisible();
});

test("it runs after a reload past the service worker", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium's protocol can do a hard reload");
  await open(page);
  const cdp = await page.context().newCDPSession(page);
  await Promise.all([page.waitForEvent("load"), cdp.send("Page.reload", { ignoreCache: true })]);
  await expect(page.locator(".demo-strip")).toBeVisible();
  await expect(card(page, "X1C Left")).toContainText("Printing");
});

test("it fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  for (const path of ["/", "/queue", "/jobs", "/slice"]) {
    await open(page, path);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(360);
  }
});
