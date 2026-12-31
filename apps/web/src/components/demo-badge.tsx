import { useTranslate } from "../i18n";
import { mode } from "../lib/settings";

/** Goes after the name of something that isn't real. Not there in Live. */
export function DemoBadge() {
  const t = useTranslate();
  return (
    mode.use() === "demo" && <span className="demo-badge">{t("demo")}</span>
  );
}
