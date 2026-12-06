import { expect, test, type Locator, type Page } from "@playwright/test";

const LISTING = "/fr/achat/voitures";
const VEHICLE_LINKS = 'a[href^="/fr/achat/voiture/"]';
const NOT_ELIGIBLE = "Non éligible au financement";

/* ───────────────────────────── Helpers ───────────────────────────── */

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The site may use non-breaking spaces in prices ("145 000 DH"): normalise before comparing.
const normalise = (s: string) =>
  s
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The detail page shows mileage as "143.9k km": build a regex tolerant to rounding and "." / ",". */
function mileageRegex(km: number): RegExp {
  const k = km / 1000;
  const candidates = new Set([
    k.toFixed(1),
    k.toFixed(0),
    String(Math.floor(k * 10) / 10),
  ]);
  const alternatives = [...candidates]
    .map((c) => escapeRegExp(c).replace("\\.", "[.,]"))
    .join("|");
  return new RegExp(`(?:${alternatives})\\s*k\\s*km`, "i");
}

/** Reads the "N Annonces" counter. */
async function readCount(page: Page): Promise<number> {
  const text = await page
    .getByText(/\d+\s+Annonces?/)
    .first()
    .innerText();
  return Number(text.match(/\d+/)![0]);
}

/** aria-label of each vehicle link = "Brand Model". */
const readNames = (page: Page) =>
  page
    .locator(VEHICLE_LINKS)
    .evaluateAll((links) =>
      links.map((l) => l.getAttribute("aria-label") ?? ""),
    );

/** Text of each vehicle card (the parent of the link). */
const readCardTexts = (page: Page) =>
  page
    .locator(VEHICLE_LINKS)
    .evaluateAll((links) => links.map((l) => l.parentElement?.innerText ?? ""));

/** Returns the filter panel: a sidebar on desktop, a dialog on small screens. */
async function openFilters(page: Page): Promise<Locator> {
  if ((page.viewportSize()?.width ?? 1280) >= 1024) {
    const sidebar = page.locator("main");
    await expect(
      sidebar.getByRole("button", {
        name: "Éligible au financement",
        exact: true,
      }),
    ).toBeVisible();
    return sidebar;
  }
  await page.getByRole("button", { name: "Filtrer" }).first().click();
  const dialog = page
    .getByRole("dialog")
    .filter({ has: page.getByRole("button", { name: "Marque", exact: true }) });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Expands a filter group only if it is collapsed. */
async function expandFilter(panel: Locator, name: string) {
  const section = panel.getByRole("button", { name, exact: true });
  if ((await section.getAttribute("aria-expanded")) !== "true")
    await section.click();
}

/** Mobile layout has an "Appliquer" button; desktop applies filters immediately. */
async function applyFilters(panel: Locator) {
  const apply = panel.getByRole("button", { name: "Appliquer" });
  if (await apply.isVisible().catch(() => false)) await apply.click();
}

/** Applies the "Éligible au financement" filter (Oui = true / Non = false). */
async function filterByEligibility(page: Page, eligible: boolean) {
  const panel = await openFilters(page);
  await expandFilter(panel, "Éligible au financement");
  await panel.locator(eligible ? "#true" : "#false").click();
  await applyFilters(panel);
  await expect(page).toHaveURL(new RegExp(`eligibleAuFinancement=${eligible}`));
}

/* ───────────────────────────── Setup ───────────────────────────── */

test.beforeEach(async ({ page }) => {
  // Auto-close the cookie banner whenever it appears (isVisible() would not wait for it).
  await page.addLocatorHandler(
    page.getByRole("dialog").filter({ hasText: "Nous utilisons des cookies" }),
    () => page.getByRole("button", { name: "Accepter" }).click(),
  );
});

/* ───────────────────────── Scenario 1: home + filters ───────────────────────── */

test.describe("1. Home page and search", () => {
  test("the home page loads and leads to the listing", async ({ page }) => {
    await test.step("Open the home page", async () => {
      const response = await page.goto("/fr");
      expect(response?.status()).toBeLessThan(400);
      await expect(page).toHaveTitle(/autocash/i);
    });

    await test.step("Main navigation is visible", async () => {
      for (const name of ["Achat", "Vente", "Financement"]) {
        await expect(
          page.getByRole("link", { name, exact: true }).first(),
        ).toBeVisible();
      }
    });

    await test.step('"Achat" opens the listing with results', async () => {
      await page
        .getByRole("link", { name: "Achat", exact: true })
        .first()
        .click();
      await expect(page).toHaveURL(/\/fr\/achat\/voitures/);
      await expect(page.locator(VEHICLE_LINKS).first()).toBeVisible();
      expect(await readCount(page)).toBeGreaterThan(0);
    });
  });

  test("brand and category filters are applied to the results", async ({
    page,
  }) => {
    await page.goto(LISTING);
    await expect(page.locator(VEHICLE_LINKS).first()).toBeVisible();
    const total = await readCount(page);
    const panel = await openFilters(page);

    await test.step("Filter by brand = Volkswagen", async () => {
      await expandFilter(panel, "Marque");
      await panel.getByTestId("marque-Volkswagen").click();
      await applyFilters(panel);
      await expect(page).toHaveURL(/marque=Volkswagen/);

      // poll: the URL changes before the new list arrives, so retry until the list is filtered
      // checks that the list is not empty and every name starts with “Volkswagen,”
      await expect
        .poll(async () => {
          const names = await readNames(page);
          return names.length > 0 && names.every((n) => /^Volkswagen/i.test(n));
        })
        .toBe(true);
      await expect.poll(() => readCount(page)).toBeLessThan(total);
    });

    const afterBrand = await readCount(page);

    await test.step("Add category = SUV (brand filter must stay active)", async () => {
      await expandFilter(panel, "Catégorie");
      await panel.getByTestId("categorie-SUV").click();
      await applyFilters(panel);
      await expect(page).toHaveURL(/categorie=SUV/);
      await expect(page).toHaveURL(/marque=Volkswagen/);

      // cards do not display the category, so we check the counter and that the brand still matches
      await expect.poll(() => readCount(page)).toBeLessThanOrEqual(afterBrand);
      await expect
        .poll(async () => {
          const names = await readNames(page);
          return names.length > 0 && names.every((n) => /^Volkswagen/i.test(n));
        })
        .toBe(true);
    });
  });
});

/* ───────────────────────── Scenario 2: financing eligibility ───────────────────────── */

test.describe("2. Financing eligibility", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(LISTING);
    await expect(page.locator(VEHICLE_LINKS).first()).toBeVisible();
  });

  test("non-eligible vehicles are flagged and show no monthly payment", async ({
    page,
  }) => {
    await test.step("Filter: not eligible", async () => {
      await filterByEligibility(page, false);
    });

    await test.step('Every card says "Non éligible" and has no monthly payment', async () => {
      await expect
        .poll(async () => {
          const texts = await readCardTexts(page);
          return (
            texts.length > 0 &&
            texts.every((t) => t.includes(NOT_ELIGIBLE) && !/DH\/mois/.test(t))
          );
        })
        .toBe(true);
    });

    await test.step("The counter matches a non-empty list", async () => {
      const count = await readCount(page);
      expect(count).toBeGreaterThan(0);
      expect((await readNames(page)).length).toBeLessThanOrEqual(count);
    });
  });

  test('eligible vehicles show a monthly payment and no "Non éligible" flag', async ({
    page,
  }) => {
    await filterByEligibility(page, true);
    await expect
      .poll(async () => {
        const texts = await readCardTexts(page);
        return (
          texts.length > 0 &&
          texts.every((t) => /DH\/mois/.test(t) && !t.includes(NOT_ELIGIBLE))
        );
      })
      .toBe(true);
  });

  /* ───────────────────────── Scenario 3: card vs detail page ───────────────────────── */

  test.describe("3. Card vs detail page consistency", () => {
    test("first eligible listing: card matches detail page", async ({
      page,
    }) => {
      await page.goto(LISTING);
      await expect(page.locator(VEHICLE_LINKS).first()).toBeVisible();
      await filterByEligibility(page, true);

      // wait until the list really is filtered (no card flagged "Non éligible")
      await expect
        .poll(async () => {
          const texts = await readCardTexts(page);
          return (
            texts.length > 0 && texts.every((t) => !t.includes(NOT_ELIGIBLE))
          );
        })
        .toBe(true);

      const link = page.locator(VEHICLE_LINKS).first();
      const card = link.locator("xpath=..");

      const card_ =
        await test.step("Read the data shown on the card", async () => {
          // keep line breaks: otherwise the date "01/2015" and the mileage "125 249 km" get glued together
          const text = (await card.innerText()).replace(/[\u00a0\u202f]/g, " ");
          const data = {
            name: await link.getAttribute("aria-label"),
            price: text.match(/\b\d{1,3}(?: \d{3})+ DH\b/)?.[0],
            mileage: text.match(/(?<![\d/])(\d{1,3}(?: \d{3})*) km\b/)?.[1],
            transmission: text.match(/\b(Automatique|Manuelle)\b/)?.[0],
            fuel: text.match(/\b(Diesel|Essence|Hybride|Électrique)\b/)?.[0],
          };
          for (const [key, value] of Object.entries(data))
            expect(value, `card ${key}`).toBeTruthy();
          return data;
        });

      await test.step("Open the detail page", async () => {
        await Promise.all([
          page.waitForURL(/\/fr\/achat\/voiture\/\d+/),
          link.click(),
        ]);
        await expect(page.getByRole("heading").first()).toBeVisible();
      });

      await test.step("Compare card and detail page", async () => {
        const nameRegex = new RegExp(escapeRegExp(normalise(card_.name!)), "i");
        const km = Number(card_.mileage!.replace(/ /g, ""));

        await expect(async () => {
          // keep only the main vehicle: the "Véhicules similaires" section below has other cars
          const detail = normalise(
            await page.locator("body").innerText(),
          ).split("Véhicules similaires")[0];
          expect(detail).toMatch(nameRegex);
          expect(detail).toContain(card_.price!);
          expect(detail).toMatch(mileageRegex(km));
          expect(detail).toContain(card_.transmission!);
          expect(detail).toContain(card_.fuel!);
          expect(detail).not.toContain(NOT_ELIGIBLE);
        }).toPass({ timeout: 10_000 });
      });
    });
  });
});
