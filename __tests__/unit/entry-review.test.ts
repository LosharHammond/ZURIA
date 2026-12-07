/**
 * Deterministic review of Groq proposals. The model is NOT called here:
 * each test supplies a proposal (sometimes deliberately wrong, as a model
 * might produce) and checks that review accepts only what the owner wrote.
 */
import {
  planSchema, reviewPlan, toLedgerActions, draftText, inventoryName, numbersIn, ReviewMismatch,
  type EntryPlan, type PlanAction,
} from "@/lib/transactions/entry-plan";

type Clause = EntryPlan["clauses"][number];
const act = (a: Partial<PlanAction> & Pick<PlanAction, "type" | "clauses">): PlanAction => ({
  quantity: null, unit: null, productName: null, unitPrice: null, amount: null,
  currency: null, customerName: null, paymentMethod: "unknown", ...a,
});
const record = (clauses: Array<string | Clause>, actions: PlanAction[], questions: EntryPlan["questions"] = []): EntryPlan =>
  planSchema.parse({
    kind: "record", query: null, command: null, reply: null,
    clauses: clauses.map((c) => (typeof c === "string" ? { text: c, role: "action" } : c)),
    actions, questions,
  });
const asked = (r: ReturnType<typeof reviewPlan>) => r.questions.map((q) => q.text).join(" | ");

describe("the reported three-action message", () => {
  const text = "I received 234 gari today, add 45 oil to the inventory then sold 34 soap";
  const good = record(
    ["I received 234 gari today", "add 45 oil to the inventory", "sold 34 soap"],
    [
      act({ type: "stock_purchase", clauses: [0], quantity: 234, productName: "gari" }),
      act({ type: "stock_purchase", clauses: [1], quantity: 45, productName: "oil" }),
      act({ type: "sale", clauses: [2], quantity: 34, unit: "pieces", productName: "soap" }),
    ],
  );

  it("keeps three separate actions and asks only for what is missing", () => {
    const r = reviewPlan(text, good);
    expect(r.actions.map((a) => [a.type, a.quantity, a.amount])).toEqual([
      ["stock_purchase", 234, null], ["stock_purchase", 45, null], ["sale", 34, null],
    ]);
    expect(asked(r)).toMatch(/unit is the 234 gari/);
    expect(asked(r)).toMatch(/unit is the 45 oil/);
    expect(asked(r)).toMatch(/total sale value for soap/);
    expect(r.questions.find((q) => q.text.includes("soap"))?.action).toBe(2);
    expect(r.ready).toBe(false);
    expect(() => toLedgerActions(r)).toThrow(); // no partial batch while questions remain
  });

  it("never turns 234 into GH₵234 sales, 45 into an expense, or 34 into revenue", () => {
    const wrong = record(
      ["I received 234 gari today", "add 45 oil to the inventory", "sold 34 soap"],
      [
        act({ type: "sale", clauses: [0], amount: 234, productName: "gari" }),
        act({ type: "expense", clauses: [1], amount: 45, productName: "oil" }),
        act({ type: "sale", clauses: [2], quantity: 34, unit: "pieces", amount: 34, productName: "soap" }),
      ],
    );
    const r = reviewPlan(text, wrong);
    expect(r.actions.map((a) => a.amount)).toEqual([null, null, null]);
    expect(r.ready).toBe(false);
    expect(asked(r)).toMatch(/Is 234 the number of gari/);
    expect(asked(r)).toMatch(/Is 45 the number of oil/);
    expect(asked(r)).toMatch(/Is 34 the number of soap or the money/);
  });

  it("refuses a proposal that silently drops an action", () => {
    const dropped = record(
      ["I received 234 gari today", "add 45 oil to the inventory", "sold 34 soap"],
      [act({ type: "stock_purchase", clauses: [0], quantity: 234, productName: "gari" })],
    );
    expect(asked(reviewPlan(text, dropped))).toMatch(/"add 45 oil to the inventory" was not turned into an entry/);
  });

  it("refuses clauses that skip words of the message", () => {
    const partial = record(["I received 234 gari", "sold 34 soap"], [
      act({ type: "stock_purchase", clauses: [0], quantity: 234, unit: "kg", productName: "gari" }),
      act({ type: "sale", clauses: [1], quantity: 34, unit: "pieces", productName: "soap", amount: 34 }),
    ]);
    expect(asked(reviewPlan(text, partial))).toMatch(/didn't follow "today, add 45 oil to the inventory then"/);
  });

  it("is complete once the owner answers with units and a total", () => {
    const full = draftText(text, ["gari is bags, oil is litres", "soap total was 68 cedis"]);
    const answered = record(
      ["I received 234 gari today", "add 45 oil to the inventory", "sold 34 soap", { text: "gari is bags, oil is litres", role: "detail" }, { text: "soap total was 68 cedis", role: "detail" }],
      [
        act({ type: "stock_purchase", clauses: [0, 3], quantity: 234, unit: "bags", productName: "gari" }),
        act({ type: "stock_purchase", clauses: [1, 3], quantity: 45, unit: "litres", productName: "oil" }),
        act({ type: "sale", clauses: [2, 4], quantity: 34, unit: "pieces", productName: "soap", amount: 68, currency: "cedis" }),
      ],
    );
    const r = reviewPlan(full, answered);
    expect(r.questions).toEqual([]);
    expect(r.ready).toBe(true);
    expect(toLedgerActions(r).map((a) => [a.type, a.productName, a.quantity, a.amount])).toEqual([
      ["stock_purchase", "gari (bags)", 234, 0],
      ["stock_purchase", "oil (litres)", 45, 0],
      ["sale", "soap", 34, 68],
    ]);
  });
});

describe("quantities and money", () => {
  it.each([5, 34, 234, 1000])("'sold %s soap' is a quantity of any size, never money", (n) => {
    const text = `sold ${n} soap`;
    const r = reviewPlan(text, record([text], [act({ type: "sale", clauses: [0], amount: n, productName: "soap" })]));
    expect(r.actions[0].amount).toBeNull();
    expect(r.ready).toBe(false);
  });

  it("accepts explicit money: 'sold soap for GH₵34'", () => {
    const text = "sold soap for GH₵34";
    const r = reviewPlan(text, record([text], [act({ type: "sale", clauses: [0], amount: 34, productName: "soap", currency: "GHS" })]));
    expect(r).toMatchObject({ ready: true, actions: [{ amount: 34, quantity: null }] });
  });

  it("computes 'sold 3 soap at GH₵20 each' as quantity 3 and total 60", () => {
    const text = "sold 3 soap at GH₵20 each";
    const r = reviewPlan(text, record([text], [act({ type: "sale", clauses: [0], quantity: 3, unit: "pieces", unitPrice: 20, productName: "soap" })]));
    expect(r.ready).toBe(true);
    expect(r.actions[0]).toMatchObject({ quantity: 3, unitPrice: 20, amount: 60, inventoryName: "soap" });
  });

  it("corrects a model that multiplied wrongly", () => {
    const text = "sold 3 soap at GH₵20 each";
    const r = reviewPlan(text, record([text], [act({ type: "sale", clauses: [0], quantity: 3, unit: "pieces", unitPrice: 20, amount: 80, productName: "soap" })]));
    expect(r.actions[0].amount).toBe(60);
  });

  it("reads '34 gari, 1 is 15 cedis' as a unit price and asks for the gari unit", () => {
    const text = "I sold 34 gari, 1 is 15 cedis";
    const r = reviewPlan(text, record(["I sold 34 gari", { text: "1 is 15 cedis", role: "detail" }], [
      act({ type: "sale", clauses: [0, 1], quantity: 34, unitPrice: 15, productName: "gari", unit: "pieces" }),
    ]));
    expect(r.actions[0]).toMatchObject({ quantity: 34, unitPrice: 15, amount: 510, unit: null });
    expect(asked(r)).toMatch(/unit is the 34 gari/);
  });

  it("does not let a model invent kg or litres", () => {
    const text = "received 20 rice";
    const r = reviewPlan(text, record([text], [act({ type: "stock_purchase", clauses: [0], quantity: 20, unit: "kg", productName: "rice" })]));
    expect(r.actions[0].unit).toBeNull();
    expect(asked(r)).toMatch(/unit/);
  });

  it("rejects numbers that are not in the message", () => {
    const text = "sold soap";
    const r = reviewPlan(text, record([text], [act({ type: "sale", clauses: [0], amount: 25, productName: "soap" })]));
    expect(r.actions[0].amount).toBeNull();
    expect(r.ready).toBe(false);
  });

  it("does not invent a cost for stock received", () => {
    const text = "received 10 crates eggs";
    const r = reviewPlan(text, record([text], [act({ type: "stock_purchase", clauses: [0], quantity: 10, unit: "crates", productName: "eggs" })]));
    expect(r.ready).toBe(true);
    expect(toLedgerActions(r)[0]).toMatchObject({ amount: 0, quantity: 10, productName: "eggs (crates)" });
  });

  it("does not convert currency silently", () => {
    for (const text of ["sold soap for 50 dollars", "sold soap for $50", "bought stock for 20 USD"]) {
      const r = reviewPlan(text, record([text], [act({ type: text.startsWith("bought") ? "expense" : "sale", clauses: [0], amount: 50, productName: "soap", currency: "USD" })]));
      expect(r.actions[0].amount).toBeNull();
      expect(asked(r)).toMatch(/GH₵/);
    }
  });
});

describe("people, loans and ambiguity", () => {
  it("records 'I loan 14 cedis to Stephen' as a loan given", () => {
    const text = "I loan 14 cedis to Stephen";
    const r = reviewPlan(text, record([text], [act({ type: "borrow_out", clauses: [0], amount: 14, customerName: "Stephen", currency: "cedis" })]));
    expect(r.ready).toBe(true);
    expect(toLedgerActions(r)[0]).toMatchObject({ type: "borrow_out", amount: 14, customerName: "Stephen" });
  });

  it("asks what 'change' means instead of inventing an entry", () => {
    const text = "pay a change of 32 to Gloria";
    const guessed = reviewPlan(text, record([text], [act({ type: "expense", clauses: [0], amount: 32, customerName: "Gloria" })]));
    expect(guessed.ready).toBe(false);
    expect(asked(guessed)).toMatch(/change/);
    const unclear = reviewPlan(text, record([{ text, role: "unclear" }], [], [{ action: null, text: "What is the change of 32 for?" }]));
    expect(unclear.ready).toBe(false);
    expect(unclear.actions).toEqual([]);
  });

  it("accepts the change once the owner explains it", () => {
    const text = draftText("pay a change of 32 to Gloria", ["it was change I owed her from a sale"]);
    const r = reviewPlan(text, record(["pay a change of 32 to Gloria", { text: "it was change I owed her from a sale", role: "detail" }], [
      act({ type: "refund_out", clauses: [0, 1], amount: 32, customerName: "Gloria" }),
    ]));
    expect(r.ready).toBe(true);
  });

  it("requires a person for debts and loans, taken from the message", () => {
    const text = "someone owes me 50";
    const r = reviewPlan(text, record([text], [act({ type: "debt", clauses: [0], amount: 50, customerName: "Kofi" })]));
    expect(asked(r)).toMatch(/Who is the person/);
  });

  it("ignores greetings but keeps them visible", () => {
    const text = "good morning, sold bread for 20 cedis";
    const r = reviewPlan(text, record([{ text: "good morning", role: "not_business" }, "sold bread for 20 cedis"], [
      act({ type: "sale", clauses: [1], amount: 20, productName: "bread" }),
    ]));
    expect(r).toMatchObject({ ready: true, ignored: ["good morning"] });
  });

  it("throws for clauses that are not in the message at all", () => {
    expect(() => reviewPlan("sold bread", record(["sold rice for 500"], [act({ type: "sale", clauses: [0], amount: 500 })]))).toThrow(ReviewMismatch);
    expect(() => reviewPlan("sold bread", record(["sold bread"], [act({ type: "sale", clauses: [3] })]))).toThrow(ReviewMismatch);
  });

  it("schema rejects invalid numbers before review", () => {
    for (const quantity of [-1, 0, Infinity, NaN]) {
      expect(() => record(["x"], [act({ type: "sale", clauses: [0], quantity })])).toThrow();
    }
  });
});

describe("helpers", () => {
  it("keeps units apart in inventory names", () => {
    expect(inventoryName("Gari", "kg", 3)).toBe("gari (kg)");
    expect(inventoryName("gari", "bag", 3)).toBe("gari (bags)");
    expect(inventoryName("Soap", "pieces", 3)).toBe("soap");
    expect(inventoryName("gari (kg)", "kg", 3)).toBe("gari (kg)");
  });
  it("finds digits, thousands separators and number words", () => {
    expect(numbersIn("sold two bags for 1,200.50").map((n) => n.value)).toEqual([2, 1200.5]);
  });
});
