import { render } from "ink";
import { App } from "./app";

const siteUrl =
  process.argv[2] ?? process.env.HEARTICAN_URL ?? "http://localhost:4321";

if (!URL.canParse(siteUrl)) {
  console.error(`Not a valid URL: ${siteUrl}\nUsage: heartican [site-url]`);
  process.exit(1);
}

render(<App siteUrl={siteUrl} />);
