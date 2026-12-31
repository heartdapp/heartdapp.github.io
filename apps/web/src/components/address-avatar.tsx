import Avatar from "boring-avatars";

/** An address's avatar. It is drawn from the address itself, so nothing is fetched. */
export function AddressAvatar({
  address,
  size = "100%",
}: {
  address: string;
  size?: number | string;
}) {
  // Lowercase, so an address gets the same avatar with or without checksum capitals.
  // Square, so the element around it sets the corners.
  return (
    <Avatar
      variant="beam"
      name={address.toLowerCase()}
      size={size}
      square
      aria-hidden="true"
    />
  );
}
