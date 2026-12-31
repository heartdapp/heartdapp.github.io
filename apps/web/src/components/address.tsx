import { AddressAvatar } from "./address-avatar";

export const shortAddress = (address: string) =>
  `${address.slice(0, 6)}••••${address.slice(-4)}`;

/** A shortened address on its own. In plain text, use shortAddress. */
export const ShortAddress = ({ address }: { address: string }) => (
  <span className="short-address">{shortAddress(address)}</span>
);

/** An address with its avatar. Use this wherever the site shows an address. */
export function Address({ address, name }: { address: string; name?: string }) {
  return (
    <span className="address" title={address}>
      <span className="address-avatar">
        <AddressAvatar address={address} />
      </span>
      <span className="address-label">
        {name ?? <ShortAddress address={address} />}
      </span>
    </span>
  );
}
