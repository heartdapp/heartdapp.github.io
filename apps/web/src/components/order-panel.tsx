import { useTranslate } from "../i18n";
import { CheckIcon, LimitIcon, MarketIcon } from "./icons";

/** Market is the only order type so far, so there is nothing to save. */
export function OrderPanel({ onDone }: { onDone: () => void }) {
  const t = useTranslate();
  return (
    <ul className="wallet-list">
      <li>
        <button
          type="button"
          className="order-option"
          aria-pressed="true"
          onClick={onDone}
        >
          <MarketIcon />
          <span className="row-label">
            {t("market")}
            <small>{t("marketDetail")}</small>
          </span>
          <CheckIcon />
        </button>
      </li>
      <li>
        <button type="button" className="order-option" disabled>
          <LimitIcon />
          <span className="row-label">
            {t("limit")} <span className="badge">{t("comingSoon")}</span>
            <small>{t("limitDetail")}</small>
          </span>
        </button>
      </li>
    </ul>
  );
}
