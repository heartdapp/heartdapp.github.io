/** True on phones and tablets, including an iPad, which reports itself as a Mac. */
export const isPhone = () =>
  /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
