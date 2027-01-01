/** True on phones and tablets, including an iPad, which reports itself as a Mac. */
export const isPhone = () => {
  if (typeof navigator === "undefined") return false;
  const userAgent = navigator.userAgent ?? "";
  return (
    /iPhone|iPad|iPod|Android/i.test(userAgent) ||
    (/Macintosh/.test(userAgent) && (navigator.maxTouchPoints ?? 0) > 1)
  );
};
