import { useTranslate } from "../i18n";
import { mode } from "../lib/settings";

/** Says that nothing on the page is real. Not there in Live. */
export function DemoBadge() {
  const t = useTranslate();
  return (
    mode.use() === "demo" && <span className="demo-badge">{t("demo")}</span>
  );
}

/** Goes before the name of something that isn't real. Not there in Live. */
export function DemoMark() {
  const t = useTranslate();
  return (
    mode.use() === "demo" && (
      <>
        <span className="demo-mark">{t("demo")}</span>{" "}
      </>
    )
  );
}
