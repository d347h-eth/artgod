import { zeroAddress } from "viem";
import { ceilWeiPerUnit } from "../trading/open-sea-bidding-offers.js";

type PaymentItem = {
    itemType: string;
    token: string;
    startAmount: string;
    endAmount: string;
};
type CashTerms = { offer: PaymentItem[]; consideration: PaymentItem[] };

/** The canonical gross bid remains the funding requirement. The public route
 * quotes the seller's proceeds in wei, at the same per-NFT scale as the bid. */
export function sellerProceeds(
    quoted: string | null,
    quantity: string | null | undefined,
    terms: CashTerms | null | undefined,
    weth: string,
): string | null {
    if (!quoted || !terms) return quoted;
    const cash = (item: PaymentItem) =>
        item.itemType === "0" || item.itemType === "1";
    if (!terms.offer.every(cash)) return null;
    const gross = terms.offer.reduce(
        (sum, item) => sum + BigInt(item.startAmount),
        0n,
    );
    let net = gross;
    for (const fee of terms.consideration) {
        if (!cash(fee)) continue;
        if (
            ![zeroAddress, weth.toLowerCase()].includes(
                fee.token.toLowerCase(),
            ) ||
            fee.startAmount !== fee.endAmount
        )
            return null;
        net -= BigInt(fee.startAmount);
    }
    if (net <= 0n) return null;
    const units = BigInt(quantity ?? "1");
    const perUnit =
        units > 1n &&
        BigInt(quoted) !== gross &&
        ceilWeiPerUnit(gross, units) === BigInt(quoted);
    return (perUnit ? ceilWeiPerUnit(net, units) : net).toString();
}
