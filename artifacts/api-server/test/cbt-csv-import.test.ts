import { describe, expect, it } from "vitest";
import { addressesNeedingPins, buildPlan, findLikely, fixCase, guessMapping, laToUtc, parseCoords, parseCsv, parseDate, parseTemp, splitCity, type Existing } from "../src/cbt/csv-import";

const NOW = new Date("2026-12-30T20:00:00Z");
const opts = { defaultUnit: "F" as const };
const bar = (o: Partial<Existing>): Existing => ({ id: crypto.randomUUID(), name: "", city: "", address: "", lat: null, lng: null, verification: "unverified", source_key: `directory:${Math.random()}`, ...o });

describe("reading the file", () => {
  it("handles quotes, commas inside quotes, semicolons, tabs, CRLF and a BOM", () => {
    expect(parseCsv('\uFEFFName,City\r\n"Joe\'s, Bar","Long Beach"\r\n\r\n')).toEqual([["Name", "City"], ["Joe's, Bar", "Long Beach"]]);
    expect(parseCsv("Name;City\nA;B")).toEqual([["Name", "City"], ["A", "B"]]);
    expect(parseCsv("Name\tCity\nA\tB")).toEqual([["Name", "City"], ["A", "B"]]);
    expect(parseCsv('Name,Notes\nA,"line one\nline ""two"""')).toEqual([["Name", "Notes"], ["A", 'line one\nline "two"']]);
  });
  it("guesses columns from many header styles", () => {
    expect(guessMapping(["Bar Name", "City", "Temp (°F)", "Date Visited", "Notes"])).toEqual(["name", "city", "temperature", "date", "ignore"]);
    expect(guessMapping(["Venue", "Street Address", "Zip Code", "Latitude", "Longitude", "Verified?"])).toEqual(["name", "address", "zip", "lat", "lng", "verification"]);
    expect(guessMapping(["Location", "Town", "Reading"])).toEqual(["name", "city", "temperature"]);
    expect(guessMapping(["Spot", "Where", "Col"], [["A", "B", "34°"], ["C", "D", "31 F"]])).toEqual(["name", "ignore", "temperature"]);
  });
});

describe("cleaning values", () => {
  it("fixes ALL CAPS and lowercase but leaves mixed case alone", () => {
    expect(fixCase("THE BAR AT THE BEACH")).toBe("The Bar at the Beach");
    expect(fixCase("o'malley's pub")).toBe("O'Malley's Pub");
    expect(fixCase("BJ's Restaurant")).toBe("BJ's Restaurant");
  });
  it("splits state and ZIP out of a city", () => {
    expect(splitCity("Long Beach, CA 90802")).toEqual({ city: "Long Beach", state: "CA", zip: "90802" });
    expect(splitCity("Santa Ana California")).toEqual({ city: "Santa Ana", state: "California", zip: "" });
  });
  it("reads temperatures however they're written", () => {
    expect(parseTemp("34")).toEqual({ value: 34, unit: null });
    expect(parseTemp("34.5 °F")).toEqual({ value: 34.5, unit: "F" });
    expect(parseTemp("1.5C")).toEqual({ value: 1.5, unit: "C" });
    expect(parseTemp("33-35°")).toMatchObject({ value: 34, note: "range 33–35 averaged" });
    expect(parseTemp("cold")).toBeNull();
  });
  it("reads dates in common spreadsheet formats, as noon in Los Angeles", () => {
    const noon = laToUtc(2026, 12, 3).toISOString();
    expect(noon).toBe("2026-12-03T20:00:00.000Z");
    for (const s of ["2026-12-03", "12/3/2026", "12/03/26", "Dec 3, 2026", "December 3rd 2026", "3 Dec 2026", "46359"]) expect(parseDate(s, NOW)?.at.toISOString()).toBe(noon);
    expect(parseDate("25/11/2026", NOW)).toMatchObject({ note: "read as day/month" });
    expect(parseDate("Dec 3", NOW)?.at.toISOString()).toBe(noon);
    expect(parseDate("12/3/2026 7:45 PM", NOW)?.at.toISOString()).toBe("2026-12-04T03:45:00.000Z");
    expect(parseDate("2026-07-04", NOW)?.at.toISOString()).toBe("2026-07-04T19:00:00.000Z");
    expect(parseDate("13/13/2026", NOW)).toBeNull();
    expect(parseDate("soon", NOW)).toBeNull();
  });
  it("reads coordinates from columns, one cell, or a map link, and fixes swapped ones", () => {
    expect(parseCoords("33.77", "-118.19", "")).toEqual({ lat: 33.77, lng: -118.19 });
    expect(parseCoords("-118.19", "33.77", "")).toMatchObject({ lat: 33.77, lng: -118.19, note: "latitude and longitude were swapped" });
    expect(parseCoords("", "", "https://www.google.com/maps/place/X/@33.7701,-118.1937,17z")).toEqual({ lat: 33.7701, lng: -118.1937 });
    expect(parseCoords("", "", "33.77, -118.19")).toEqual({ lat: 33.77, lng: -118.19 });
    expect(parseCoords("", "", "https://maps.app.goo.gl/abc")).toMatchObject({ error: expect.stringContaining("short links") });
  });
});

describe("the plan", () => {
  const existing = [
    bar({ id: "geezers", name: "Geezer's", city: "Santa Fe Springs", lat: 33.94, lng: -118.07 }),
    bar({ id: "ourbar", name: "Our Bar", city: "Long Beach" }),
  ];
  const readings = [{ bar_id: "geezers", temperature: 28, unit: "F", measured_at: null }];

  it("cleans a messy sheet and matches bars already in the directory", () => {
    const csv = [
      "Brian's cold beer ratings,,,,",
      "BAR NAME,City,Temp,Date,Verified",
      "GEEZERS,\"Santa Fe Springs, CA\",28°,,yes",
      "our bar ,LONG BEACH ,  34 F,12/20/2026,",
      "The Thirsty Fox,\"Fullerton, CA 92832\",33-35,Dec 21,",
      "Thirsty Fox,Fullerton,31,12/27/2026,",
      ",Anaheim,30,,",
      "Hot Spot,Irvine,95,,",
      "Cold Spot,Irvine,2,,",
    ].join("\n");
    const plan = buildPlan(csv, opts, existing, readings, NOW);
    expect(plan.headerRow).toBe(1);
    expect(plan.mapping).toEqual(["name", "city", "temperature", "date", "verification"]);
    const [geezers, ourBar, fox, fox2, noName, hot, celsius] = plan.rows;

    expect(geezers).toMatchObject({ status: "update", match: { id: "geezers" }, changes: ["verified"], reading: { temperature: 28, status: "duplicate" } });
    expect(geezers.bar.name).toBe("Geezer's");
    expect(ourBar).toMatchObject({ status: "reading", match: { id: "ourbar" }, reading: { temperature: 34, unit: "F", measuredAt: "2026-12-20T20:00:00.000Z", status: "new" } });
    expect(fox).toMatchObject({ status: "new", bar: { name: "The Thirsty Fox", city: "Fullerton" }, reading: { temperature: 34 } });
    expect(fox.fixes).toEqual(expect.arrayContaining(["Moved state/ZIP out of the city", "Temperature range 33–35 averaged", "Date no year given, read as 2026"]));
    expect(fox2).toMatchObject({ status: "reading", reading: { temperature: 31, status: "new" } });
    expect(fox2.warnings[0]).toMatch(/^Same bar as row 5/);
    expect(noName).toMatchObject({ status: "error", errors: ["No bar name"] });
    expect(hot.errors[0]).toMatch(/isn't a believable beer temperature/);
    expect(celsius.errors[0]).toMatch(/looks like Celsius/);
    expect(plan.summary).toMatchObject({ rows: 7, newBars: 1, updatedBars: 1, newReadings: 3, duplicateReadings: 1, errors: 3, notOnMap: 1 });
  });

  it("uploading the same readings again adds nothing", () => {
    const plan = buildPlan("Name,City,Temp\nGeezer's,Santa Fe Springs,28", opts, existing, readings, NOW);
    expect(plan.rows[0]).toMatchObject({ status: "unchanged", reading: { status: "duplicate" } });
    expect(plan.summary).toMatchObject({ newBars: 0, newReadings: 0 });
  });

  it("refuses to guess between two bars with the same name", () => {
    const twins = [bar({ name: "Tap House", city: "Brea" }), bar({ name: "Tap House", city: "Orange" })];
    expect(buildPlan("Name,Temp\nTap House,33", opts, twins, [], NOW).rows[0].errors[0]).toMatch(/Matches 2 bars/);
    expect(buildPlan("Name,City,Temp\nTap House,Brea,33", opts, twins, [], NOW).rows[0].status).toBe("reading");
  });

  it("uses a mapping the owner picked over the guess", () => {
    const plan = buildPlan("A,B\nGeezer's,Santa Fe Springs", { ...opts, mapping: ["name", "city"] }, existing, [], NOW);
    expect(plan.rows[0].match?.id).toBe("geezers");
    expect(() => buildPlan("A,B\nx,y", opts, existing, [], NOW)).toThrow(/bar names/);
  });

  it("stores Celsius when the sheet says so, and adds the city to a bare street address", () => {
    const plan = buildPlan("Name,Address,City,Zip,Temp (C)\nNew Spot,123 main st,Orange,92866,1.5", opts, [], [], NOW);
    expect(plan.rows[0]).toMatchObject({ status: "new", bar: { address: "123 main st, Orange, 92866" }, reading: { temperature: 1.5, unit: "C" } });
    expect(buildPlan("Name,Address,City\nA,7821 Westminster Blvd,Westminster", opts, [], [], NOW).rows[0].bar.address).toBe("7821 Westminster Blvd, Westminster");
    expect(buildPlan("Name,Address,City\nA,\"1 Main St, Orange, CA\",Orange", opts, [], [], NOW).rows[0].bar.address).toBe("1 Main St, Orange, CA");
  });

  it("places new bars on the map from their address, without moving pins that already exist", () => {
    const pinned = bar({ name: "Old Pin", city: "Orange", lat: 33.78, lng: -117.85, address: "1 Old St, Orange" });
    const unpinned = bar({ name: "No Pin", city: "Orange" });
    const csv = "Name,Address,City\nNew Spot,123 Main St,Orange\nOld Pin,9 Other St,Orange\nNo Pin,5 Glassell St,Orange\nLost Bar,nowhere,Orange\nSlow Bar,7 Slow St,Orange";
    const first = buildPlan(csv, opts, [pinned, unpinned], [], NOW);
    expect(addressesNeedingPins(first, [pinned, unpinned])).toEqual(["123 Main St, Orange", "5 Glassell St, Orange", "nowhere, Orange", "7 Slow St, Orange"]);
    const pins = new Map<string, { lat: number; lng: number; matched: string; via: "census" } | null>([
      ["123 main st orange", { lat: 33.787, lng: -117.853, matched: "123 MAIN ST, ORANGE, CA, 92866", via: "census" }],
      ["5 glassell st orange", { lat: 33.788, lng: -117.854, matched: "5 GLASSELL ST, ORANGE, CA", via: "census" }],
      ["nowhere orange", null],
    ]);
    const plan = buildPlan(csv, opts, [pinned, unpinned], [], NOW, pins);
    expect(plan.rows[0]).toMatchObject({ status: "new", bar: { lat: 33.787, lng: -117.853 } });
    expect(plan.rows[0].fixes.join()).toMatch(/Placed the map pin from the address \(found 123 MAIN ST/);
    expect(plan.rows[1]).toMatchObject({ status: "update", changes: ["address"], bar: { lat: null } });
    expect(plan.rows[2]).toMatchObject({ status: "update", changes: ["address", "map pin"], bar: { lat: 33.788 } });
    expect(plan.rows[3].warnings.join()).toMatch(/Couldn't find this address/);
    expect(plan.rows[4].warnings.join()).toMatch(/timed out/);
    expect(plan.summary).toMatchObject({ newBars: 3, pinned: 2, notOnMap: 2 });
  });

  it("spots bars already in the app under a slightly different name", () => {
    const bars = [bar({ name: "Capri Bar", city: "Orange" }), bar({ name: "3rd Base", city: "Upland" }), bar({ name: "Islands", city: "Anaheim Hills", address: "105 S Festival Dr, Anaheim" }),
      bar({ name: "Bobby V's", city: "Garden Grove" }), bar({ name: "Ojos Locos", city: "Chino" }), bar({ name: "Ojos Locos", city: "Downey" }), bar({ name: "Harry's", city: "Santa Ana", lat: 33.745, lng: -117.867 })];
    const hit = (n: string, c: string, a = "", pin: { lat: number; lng: number } | null = null) => { const r = findLikely(n, c, a, pin, bars); return r && "bar" in r ? r.bar.name : r; };
    expect(hit("Capri Bar & Grill", "Orange")).toBe("Capri Bar");
    expect(hit("3rd Base Sports Bar", "Upland")).toBe("3rd Base");
    expect(hit("Islands", "Anaheim", "105 S Festival Dr")).toBe("Islands");
    expect(hit("Bobby V's", "Anaheim")).toBeNull();
    expect(findLikely("Islands Burgers", "Anaheim", "105 S. Festival Drive", null, bars)).toMatchObject({ reason: "similar name at the same address" });
    expect(hit("Ojos Locos", "Riverside")).toBeNull();
    expect(hit("Harry's Irish Pub", "Tustin", "", { lat: 33.7451, lng: -117.8671 })).toBe("Harry's");
    expect(hit("Sports Bar", "Orange")).toBeNull();
    const plan = buildPlan("Name,City,Temp\nCapri Bar & Grill,Orange,33\nCapri Bar & Grill,Orange,34", opts, bars, [], NOW);
    expect(plan.rows[0]).toMatchObject({ status: "reading", match: { name: "Capri Bar" }, likely: { reason: "similar name in the same city", separate: false } });
    expect(plan.rows[1]).toMatchObject({ status: "reading", match: { name: "Capri Bar" } });
    expect(buildPlan("Name,City,Temp\nCapri Bar & Grill,Orange,33", { ...opts, separate: [2] }, bars, [], NOW).rows[0]).toMatchObject({ status: "new", match: null });
  });
});
