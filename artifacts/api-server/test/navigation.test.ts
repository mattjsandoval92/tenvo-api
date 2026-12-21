// The owner dashboard menu comes from core pages plus each business's modules, never from its name.
import { describe, expect, it } from "vitest";
import { buildNav, buildPlaces, groupNav, staffPage, type NavContext } from "../admin/src/navigation";

const keys = (ctx: NavContext) => buildNav(ctx).map((i) => i.key).sort();
const base: NavContext = { role: "owner", club: false, modules: [], coldBeer: false, allowedSections: null };

// Hammer Burger today: club mode, club + points + square modules.
const hammer: NavContext = { ...base, club: true, modules: ["club", "points", "square"] };
// Cold Beer today: Cold Beer directory with the platform's allow-list of sections.
const coldBeer: NavContext = { ...base, coldBeer: true, allowedSections: ["coldbeer", "members", "events", "push", "socials", "brand", "staff", "settings"] };

describe("dashboard menu", () => {
  it("gives Hammer Burger's owner the same pages as before modules, minus App content", () => {
    expect(keys(hammer)).toEqual([
      "attendance", "catalog", "checkin", "clubtiers", "events", "locations", "members",
      "overview", "payments", "push", "reports", "settings", "socials", "square", "staff",
    ]);
  });

  it("gives Cold Beer's owner the same pages as before modules, minus App content", () => {
    expect(keys(coldBeer)).toEqual(["coldbeer", "events", "members", "push", "settings", "socials", "staff"]);
  });

  it("gives a new business core pages only, with no POS, Square or catalog until switched on", () => {
    const k = keys(base);
    expect(k).toEqual(["events", "locations", "members", "overview", "payments", "plans", "push", "redeem", "reports", "settings", "socials", "staff"]);
    for (const m of ["square", "catalog", "integrations", "points", "checkin", "coldbeer"]) expect(k).not.toContain(m);
  });

  it("adds a module's pages when it is switched on", () => {
    expect(keys({ ...base, modules: ["points", "shift4", "square"] })).toEqual(expect.arrayContaining(["points", "integrations", "square", "catalog"]));
  });

  it("shows the Shop tab to owners of businesses with the Shopify module", () => {
    expect(keys({ ...base, modules: ["shopify"] })).toContain("shop");
    expect(keys(base)).not.toContain("shop");
    expect(keys({ ...base, role: "manager", modules: ["shopify"] })).not.toContain("shop");
  });

  it("does not show a Hammer Burger page to a second club business that lacks the module", () => {
    const second = keys({ ...base, club: true, modules: ["club"] });
    expect(second).toContain("checkin");
    expect(second).not.toContain("square");
    expect(second).not.toContain("points");
  });

  it("keeps owner-only pages from managers", () => {
    const k = keys({ ...hammer, role: "manager" });
    for (const m of ["payments", "push", "events", "socials", "square"]) expect(k).not.toContain(m);
    expect(k).toContain("members");
  });

  it("gives staff one service page", () => {
    expect(keys({ ...hammer, role: "staff" })).toEqual(["checkin"]);
    expect(keys({ ...coldBeer, role: "staff" })).toEqual(["coldbeer"]);
    expect(keys({ ...base, role: "staff" })).toEqual(["redeem"]);
    expect(keys({ ...base, role: "staff", modules: ["points"] })).toEqual(["points", "redeem"]);
    expect(staffPage({ ...hammer, role: "staff" })).toBe("checkin");
  });

  it("shows platform tools only to platform administrators, who ignore the allow-list", () => {
    const admin = keys({ ...coldBeer, role: "platform_admin", allowedSections: null });
    expect(admin).toEqual(expect.arrayContaining(["rewards-test", "design", "overview", "payments"]));
    expect(keys(hammer)).not.toContain("design");
    expect(keys({ ...hammer, role: "platform_admin", dev: false })).not.toContain("pos-test");
  });

  it("groups pages under core, module and settings headings, leaving empty groups out", () => {
    expect(groupNav(buildNav(hammer), hammer).map((g) => g.label)).toEqual(["Everyone", "Club memberships", "Content", "Settings"]);
    expect(groupNav(buildNav(base), base).map((g) => g.label)).toEqual(["Everyone", "Memberships", "Content", "Settings"]);
    expect(groupNav(buildNav(coldBeer), coldBeer).map((g) => g.label)).toEqual(["Everyone", "Cold Beer", "Content", "Settings"]);
  });
});

describe("v2 places", () => {
  const places = (ctx: NavContext) => buildPlaces(buildNav(ctx), ctx).map((p) => [p.label, p.pages.map((i) => i.key)]);

  it("opens Loyalty on Points for a points business, before the membership lookup", () => {
    const bar: NavContext = { ...base, modules: ["points"] };
    const loyalty = places(bar).find(([label]) => label === "Loyalty")!;
    expect((loyalty[1] as string[]).slice(0, 2)).toEqual(["points", "rewards"]);
    expect(places(bar)[0][0]).toBe("Today");
    expect(buildNav({ ...bar, role: "staff" }).map((i) => i.key)).toEqual(["points", "redeem"]);
    expect(buildNav(hammer).map((i) => i.key).indexOf("points")).toBe(-1);
  });

  it("gives Cold Beer's owner Bars, Members, Content and Settings, every page kept", () => {
    expect(places(coldBeer)).toEqual([
      ["Bars", ["coldbeer"]], ["Members", ["members"]],
      ["Content", ["push", "events", "socials"]], ["Settings", ["staff", "settings"]],
    ]);
  });

  it("gives Hammer Burger's owner Today, Club, Members, Content and Settings with all their pages", () => {
    const p = places(hammer);
    expect(p.map(([label]) => label)).toEqual(["Today", "Club", "Members", "Content", "Settings"]);
    expect(p.flatMap(([, pages]) => pages as string[]).sort()).toEqual(keys(hammer));
  });

  it("keeps Tenvo's own tools in a Tenvo place for platform admins only", () => {
    expect(places({ ...coldBeer, role: "platform_admin", allowedSections: null }).map(([l]) => l)).toContain("Tenvo");
    expect(places(coldBeer).map(([l]) => l)).not.toContain("Tenvo");
  });
});

describe("app design", () => {
  it("is a Tenvo page: owners never see App content, platform admins do", () => {
    expect(keys(hammer)).not.toContain("brand");
    expect(keys({ ...hammer, role: "platform_admin" })).toContain("brand");
  });
  it("puts Insights in the Tenvo place for platform admins, never in a business's own place", () => {
    const admin: NavContext = { ...coldBeer, role: "platform_admin" };
    const places = buildPlaces(buildNav(admin), admin);
    expect(places.find((p) => p.key === "tenvo")?.pages.map((i) => i.key)).toContain("insights");
    expect(places.find((p) => p.key === "module")?.pages.map((i) => i.key)).not.toContain("insights");
    expect(keys(coldBeer)).not.toContain("insights");
  });
});
