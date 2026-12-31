import { useTranslate } from "../i18n";
import { formatAmount, formatUsd } from "../lib/format";
import { denomination } from "../lib/settings";
import { portfolioChains } from "../lib/snapshot";
import { tokenInfo } from "../lib/token-info";
import type { Valuation } from "../lib/valuation";
import "./asset-list.css";

function Asset({
  symbol,
  chainId,
  amount,
  usd,
}: {
  symbol: string;
  /** Set when the row is for one chain only. */
  chainId?: number;
  amount: number;
  /** Missing when there is no price. */
  usd?: number;
}) {
  const inUnits = denomination.use() === "units";
  const { name, logo, isStablecoin } = tokenInfo(symbol);
  const network = portfolioChains.find(({ id }) => id === chainId)?.name;
  const units = formatAmount(amount);
  const value = usd === undefined ? undefined : formatUsd(usd);
  const [main, detail] =
    value === undefined
      ? [units]
      : inUnits
        ? [units, value]
        : // A stablecoin's amount would only repeat its value.
          [value, isStablecoin ? undefined : units];

  return (
    <li className="asset">
      <span className="asset-logo">
        {logo ? <img src={logo} alt="" /> : symbol.charAt(0)}
      </span>
      <span className="asset-name">
        <span>{name}</span>
        <small>{network ? `${symbol} · ${network}` : symbol}</small>
      </span>
      <span className="asset-value">
        {main}
        {detail && <small>{detail}</small>}
      </span>
    </li>
  );
}

/** Every asset held, largest first, then those without a price. */
export function AssetList({ holdings, unpriced }: Valuation) {
  const t = useTranslate();
  if (holdings.length + unpriced.length === 0) return null;
  return (
    <ul className="assets" aria-label={t("assets")}>
      {holdings.map((holding) => (
        <Asset key={holding.symbol} {...holding} />
      ))}
      {unpriced.map((holding) => (
        <Asset key={`${holding.symbol} ${holding.chainId}`} {...holding} />
      ))}
    </ul>
  );
}
