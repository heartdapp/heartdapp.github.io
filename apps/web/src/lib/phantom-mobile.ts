/** Phantom's documented link for opening a page in its in-app browser. */
export function phantomMobileBrowseUrl(pageUrl: string): string {
  const { href, origin } = new URL(pageUrl);
  return `https://phantom.app/ul/browse/${encodeURIComponent(href)}?ref=${encodeURIComponent(origin)}`;
}
