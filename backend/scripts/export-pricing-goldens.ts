// Prices about 30 carts with the real OrderPricingService and writes them to
// packages/api-client, whose estimateOrder() has to give the same totals.
// Run it after changing how orders are priced, and commit the result.
//
//   npx tsx scripts/export-pricing-goldens.ts
//
// Needs no database: pricing only reads the store's two rates from it, and
// they are supplied here.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Prisma } from "@prisma/client";

type Line = { basePrice: number; quantity: number; modifiers?: Array<{ extraCost: number; quantity?: number }> };
type Rates = { taxRate: number; serviceChargeRate: number };

const OUT = fileURLToPath(new URL("../../packages/api-client/src/money/pricing-goldens.json", import.meta.url));

let rates: Rates = { taxRate: 0, serviceChargeRate: 0 };
Object.assign(globalThis, {
    prisma: {
        store: {
            findUnique: async () => ({
                taxRate: new Prisma.Decimal(rates.taxRate),
                serviceChargeRate: new Prisma.Decimal(rates.serviceChargeRate),
            }),
        },
    },
});
// Imported after that: config/prisma.ts uses the global one if there is one
const { OrderPricingService } = await import("../src/services/order/OrderPricing.service.ts");

const line = (basePrice: number, quantity = 1, ...modifiers: Array<[extraCost: number, quantity?: number]>): Line => ({
    basePrice,
    quantity,
    ...(modifiers.length > 0 && {
        modifiers: modifiers.map(([extraCost, count]) => ({ extraCost, ...(count !== undefined && { quantity: count }) })),
    }),
});

const latte = line(450, 2, [75], [50, 2]);
const cases: Array<[name: string, taxRate: number, serviceChargeRate: number, cart: Line[]]> = [
    ["one item, no tax", 0, 0, [line(350)]],
    ["several of one item", 0, 0, [line(350, 3)]],
    ["free item", 5, 10, [line(0)]],
    ["one cent", 5, 10, [line(1)]],
    ["modifier without a quantity", 0, 0, [line(450, 1, [75])]],
    ["modifier with a quantity", 0, 0, [line(450, 1, [75, 3])]],
    ["free modifier", 0, 0, [line(450, 1, [0, 2])]],
    ["modifiers count for each item", 0, 0, [latte]],
    ["whole percent tax", 5, 0, [latte]],
    ["tax on several lines, rounded once", 5, 0, [line(333), line(333), line(333)]],
    ["fractional tax", 8.25, 0, [latte, line(299)]],
    ["fractional tax, small total", 8.25, 0, [line(99)]],
    ["fractional tax, large total", 8.25, 0, [line(12999, 40)]],
    ["two decimals in the rate", 8.88, 0, [line(1234, 3)]],
    ["service charge only", 0, 10, [latte]],
    ["fractional service charge", 0, 12.5, [line(333)]],
    ["tax and service charge", 5, 10, [latte, line(299, 2)]],
    ["both fractional", 8.25, 12.5, [latte, line(299, 2)]],
    ["both round up", 5, 5, [line(110)]],
    ["both round down", 5, 5, [line(109)]],
    ["tax of exactly half a cent", 5, 0, [line(10)]],
    ["half a cent above a whole", 5, 0, [line(30)]],
    ["service charge of half a cent", 0, 2.5, [line(20)]],
    ["half a cent at 7.5%", 7.5, 0, [line(20)]],
    // Half a cent on paper, but not in binary: amount * rate / 100 rounds these up
    ["7.25% of 2.00", 7.25, 0, [line(200)]],
    ["7.25% of 30.00", 7.25, 0, [line(1000, 3)]],
    ["1.15% service charge on 30.00", 0, 1.15, [line(3000)]],
    ["100% tax", 100, 0, [line(123)]],
    ["smallest rates", 0.01, 0.01, [line(4999), line(5001)]],
    ["large order", 5, 10, [line(1250, 200, [150, 2]), line(999, 100), line(25000)]],
];

const goldens = [];
for (const [name, taxRate, serviceChargeRate, cart] of cases) {
    rates = { taxRate, serviceChargeRate };
    const products = cart.map(({ basePrice, modifiers = [] }, i) => ({
        uuid: `product-${i}`,
        name: `Product ${i}`,
        basePrice,
        optionGroups: [{
            uuid: `group-${i}`,
            name: "Extras",
            selectionType: "MULTIPLE",
            options: modifiers.map(({ extraCost }, j) => ({ uuid: `option-${i}-${j}`, name: `Extra ${j}`, extraCost })),
        }],
    }));
    const { subtotal, taxAmount, serviceCharge, totalAmount } = await OrderPricingService.resolveItems(
        "tenant",
        "store",
        { categories: [{ name: "Menu", products }] },
        cart.map(({ quantity, modifiers }, i) => ({
            productUuid: `product-${i}`,
            quantity,
            modifiers: modifiers?.map((modifier, j) => ({ optionUuid: `option-${i}-${j}`, quantity: modifier.quantity })),
        }))
    );
    goldens.push({ name, rates, cart, expected: { subtotal, taxAmount, serviceCharge, totalAmount } });
}

writeFileSync(OUT, `${JSON.stringify(goldens, null, 2)}\n`);
console.log(`${goldens.length} carts written to ${OUT}`);
