import { saveEntry } from "@/lib/transactions/save-entry";
import type { EntryAction, EntryPlan } from "@/lib/transactions/entry-plan";
import type { Business } from "@/types/domain";

type Ref = { name: string; id?: string; field?: string; value?: string };
let mockRecords = new Map<string, Record<string, unknown>>();
let mockTail = Promise.resolve();
const collection = (name: string) => ({
  name,
  doc: (id: string): Ref => ({ name, id }),
  where: (field: string, _operator: string, value: string) => ({
    limit: (_count: number): Ref => ({ name, field, value }),
  }),
});
const mockDb = {
  collection,
  runTransaction: jest.fn((callback: (tx: unknown) => Promise<unknown>) => {
    const run = mockTail.then(async () => {
      const staged = structuredClone(mockRecords);
      const tx = {
        get: async (ref: Ref) => {
          if (ref.id) {
            const data = staged.get(`${ref.name}/${ref.id}`);
            return { exists: !!data, data: () => data };
          }
          const docs = [...staged.entries()].filter(([key, data]) => key.startsWith(`${ref.name}/`) && data[ref.field!] === ref.value)
            .map(([key, data]) => ({ id: key.split("/")[1], data: () => data }));
          return { docs, size: docs.length };
        },
        set: (ref: Ref, data: Record<string, unknown>) => staged.set(`${ref.name}/${ref.id}`, data),
        create: (ref: Ref, data: Record<string, unknown>) => {
          const key = `${ref.name}/${ref.id}`;
          if (staged.has(key)) throw new Error("Already exists");
          staged.set(key, data);
        },
      };
      const result = await callback(tx);
      mockRecords = staged;
      return result;
    });
    mockTail = run.then(() => undefined, () => undefined);
    return run;
  }),
};
jest.mock("@/lib/firebase/admin", () => ({ getAdminDb: () => mockDb }));

const action = (input: Partial<EntryAction>): EntryAction => ({ type: "stock_purchase", sourceText: "", amount: null, quantity: null, unit: null, productName: null, customerName: null, paymentMethod: "unknown", ...input });
const text = "received 234 kg gari, add 45 litres oil then sold 34 soap for GH₵68";
const plan: EntryPlan = { questions: [], actions: [
  action({ sourceText: "received 234 kg gari", quantity: 234, unit: "kg", productName: "gari (kg)" }),
  action({ sourceText: "add 45 litres oil", quantity: 45, unit: "litres", productName: "oil (litres)" }),
  action({ sourceText: "sold 34 soap for GH₵68", type: "sale", quantity: 34, unit: "pieces", amount: 68, productName: "soap" }),
] };
const input = { uid: "owner", businessId: "shop", requestId: "11111111-1111-4111-8111-111111111111", text, plan };
const recordsOf = (name: string) => [...mockRecords.entries()].filter(([key]) => key.startsWith(`${name}/`)).map(([, value]) => value);
beforeEach(() => {
  mockTail = Promise.resolve();
  mockRecords = new Map([
    ["businesses/shop", { ownerId: "owner" } satisfies Pick<Business, "ownerId">],
    ["inventory/soap", { id: "soap", businessId: "shop", productName: "Soap", quantity: 100 }],
  ]);
  mockDb.runTransaction.mockClear();
});

test("saves three distinct actions, adds inventory, and records only actual money", async () => {
  const result = await saveEntry(input);
  expect(result.transactions).toHaveLength(3);
  expect(result.transactions.map((t) => t.amount)).toEqual([0, 0, 68]);
  expect(result.transactions.map((t) => t.rawText)).toEqual(plan.actions.map((a) => a.sourceText));
  expect(mockRecords.get("inventory/soap")?.quantity).toBe(66);
  expect(result.inventory.find((i) => i.productName === "gari (kg)")?.quantity).toBe(234);
  expect(result.inventory.find((i) => i.productName === "oil (litres)")?.quantity).toBe(45);
});
test("a network retry returns the same receipt without repeating stock or sales", async () => {
  const first = await saveEntry(input);
  expect(await saveEntry(input)).toEqual(first);
  expect(recordsOf("transactions")).toHaveLength(3);
  expect(mockRecords.get("inventory/soap")?.quantity).toBe(66);
});
test("concurrent submissions sharing an ID have one committed result", async () => {
  const [first, second] = await Promise.all([saveEntry(input), saveEntry(input)]);
  expect(first).toEqual(second);
  expect(recordsOf("transactions")).toHaveLength(3);
  expect(mockRecords.get("inventory/soap")?.quantity).toBe(66);
});
test("insufficient inventory rolls back the entire message", async () => {
  mockRecords.get("inventory/soap")!.quantity = 10;
  await expect(saveEntry(input)).rejects.toThrow(/Not enough/);
  expect(recordsOf("transactions")).toHaveLength(0);
  expect(recordsOf("inventory")).toHaveLength(1);
  expect(mockRecords.get("inventory/soap")?.quantity).toBe(10);
});
test("missing prices or units cannot save a partial entry", async () => {
  await expect(saveEntry({ ...input, plan: { ...plan, questions: ["What is the price?"] } })).rejects.toThrow(/missing details/);
  expect(mockDb.runTransaction).not.toHaveBeenCalled();
});
test("ownership is checked even when a receipt exists", async () => {
  await saveEntry(input);
  mockRecords.get("businesses/shop")!.ownerId = "someone-else";
  await expect(saveEntry(input)).rejects.toThrow(/not available/);
});
test("the same request ID cannot be reused for changed money or quantities", async () => {
  await saveEntry(input);
  await expect(saveEntry({ ...input, text: `${text} today` })).rejects.toThrow(/changed/);
  expect(recordsOf("transactions")).toHaveLength(3);
});

test("a misleading userId cannot authorize any financial writes", async () => {
  mockRecords.set("businesses/shop", { ownerId: "someone-else", userId: "owner" });
  await expect(saveEntry(input)).rejects.toThrow(/not available/);
  expect(recordsOf("transactions")).toHaveLength(0);
  expect(mockRecords.get("inventory/soap")?.quantity).toBe(100);
});
test("debt and repayment side effects are in the same commit", async () => {
  const debtText = "Ama owes me 100 and Ama paid 20";
  const result = await saveEntry({ ...input, text: debtText, plan: { questions: [], actions: [
    action({ type: "debt", sourceText: "Ama owes me 100", customerName: "Ama", amount: 100 }),
    action({ type: "repayment", sourceText: "Ama paid 20", customerName: "Ama", amount: 20 }),
  ] } });
  expect(result.debts[0].outstandingAmount).toBe(80);
  expect(result.debts[0].repaymentHistory).toHaveLength(1);
  expect(result.transactions).toHaveLength(2);
});
test("a loan repayment closes the loan without repeating on retry", async () => {
  const loanText = "borrowed 100 from Kofi and paid back 100 to Kofi";
  const loanInput = { ...input, text: loanText, plan: { questions: [], actions: [
    action({ type: "borrow_in", sourceText: "borrowed 100 from Kofi", customerName: "Kofi", amount: 100 }),
    action({ type: "loan_repay_out", sourceText: "paid back 100 to Kofi", customerName: "Kofi", amount: 100 }),
  ] } };
  const result = await saveEntry(loanInput);
  expect(result.loans[0].status).toBe("settled");
  expect(result.loans[0].outstandingAmount).toBe(0);
  expect(await saveEntry(loanInput)).toEqual(result);
});
