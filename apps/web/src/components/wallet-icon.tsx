export function WalletIcon({ src, name }: { src?: string; name: string }) {
  return (
    <span className="wallet-icon" aria-hidden="true">
      {src ? <img src={src} alt="" /> : name.charAt(0)}
    </span>
  );
}
