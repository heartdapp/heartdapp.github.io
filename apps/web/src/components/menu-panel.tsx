import { type ReactNode, useState } from "react";
import { useConnection } from "wagmi";
import { useTranslate } from "../i18n";
import { useFormat } from "../lib/format";
import { useSavedWallets } from "../lib/saved-wallets";
import { denomination, language, mode, slippage } from "../lib/settings";
import { currentTheme, setTheme } from "../lib/theme";
import { ShortAddress } from "./address";
import { AddressAvatar } from "./address-avatar";
import {
  CoinsIcon,
  DarkIcon,
  DemoIcon,
  DollarIcon,
  ForwardIcon,
  LightIcon,
  LiveIcon,
  OrderIcon,
  ReceiptIcon,
  SettingsIcon,
  SlippageIcon,
  SystemIcon,
  TransactionIcon,
  WalletIcon,
  WalletsIcon,
} from "./icons";
import { LANGUAGE_INFO } from "./language-panel";
import { SegmentedControl } from "./segmented-control";

export type MenuTarget =
  | "connect"
  | "account"
  | "wallets"
  | "settings"
  | "transaction"
  | "language"
  | "order"
  | "slippage"
  | "fees";

function MenuRow({
  icon,
  label,
  value,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  value?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" className="menu-row" onClick={onClick}>
      <span className="menu-row-icon">{icon}</span>
      <span className="row-label">{label}</span>
      {value && <span className="menu-row-value">{value}</span>}
      <ForwardIcon />
    </button>
  );
}

type PanelProps = { onOpen: (target: MenuTarget) => void };

export function MenuPanel({ onOpen }: PanelProps) {
  const t = useTranslate();
  const fmt = useFormat();
  const { address } = useConnection();
  const wallets = useSavedWallets();

  return (
    <div className="menu">
      {address ? (
        <MenuRow
          icon={<AddressAvatar address={address} />}
          label={t("disconnect")}
          value={<ShortAddress address={address} />}
          onClick={() => onOpen("account")}
        />
      ) : (
        <MenuRow
          icon={<WalletIcon />}
          label={t("connect")}
          onClick={() => onOpen("connect")}
        />
      )}
      <MenuRow
        icon={<WalletsIcon />}
        label={t("wallets")}
        value={fmt.integer(wallets.length)}
        onClick={() => onOpen("wallets")}
      />
      <MenuRow
        icon={<SettingsIcon />}
        label={t("settings")}
        onClick={() => onOpen("settings")}
      />
      <MenuRow
        icon={<TransactionIcon />}
        label={t("transaction")}
        onClick={() => onOpen("transaction")}
      />
      <SegmentedControl
        label={t("mode")}
        options={[
          { value: "demo", label: t("demo"), icon: <DemoIcon /> },
          { value: "live", label: t("live"), icon: <LiveIcon /> },
        ]}
        value={mode.use()}
        onChange={mode.set}
      />
    </div>
  );
}

export function SettingsPanel({ onOpen }: PanelProps) {
  const t = useTranslate();
  const [theme, setThemeState] = useState(currentTheme);
  const { name, flag } = LANGUAGE_INFO[language.use()];

  return (
    <div className="menu">
      <MenuRow
        icon={<img src={flag} alt="" />}
        label={t("language")}
        value={name}
        onClick={() => onOpen("language")}
      />
      <SegmentedControl
        label={t("theme")}
        options={[
          { value: "system", label: t("system"), icon: <SystemIcon /> },
          { value: "light", label: t("light"), icon: <LightIcon /> },
          { value: "dark", label: t("dark"), icon: <DarkIcon /> },
        ]}
        value={theme}
        onChange={(next) => {
          setTheme(next);
          setThemeState(next);
        }}
      />
      <SegmentedControl
        label={t("amounts")}
        options={[
          { value: "usd", label: t("dollars"), icon: <DollarIcon /> },
          { value: "units", label: t("units"), icon: <CoinsIcon /> },
        ]}
        value={denomination.use()}
        onChange={denomination.set}
      />
    </div>
  );
}

export function TransactionPanel({ onOpen }: PanelProps) {
  const t = useTranslate();
  const fmt = useFormat();

  return (
    <div className="menu">
      <MenuRow
        icon={<OrderIcon />}
        label={t("order")}
        value={t("market")}
        onClick={() => onOpen("order")}
      />
      <MenuRow
        icon={<SlippageIcon />}
        label={t("slippage")}
        value={fmt.slippage(slippage.use())}
        onClick={() => onOpen("slippage")}
      />
      <MenuRow
        icon={<ReceiptIcon />}
        label={t("feeBreakdown")}
        value="—"
        onClick={() => onOpen("fees")}
      />
    </div>
  );
}
