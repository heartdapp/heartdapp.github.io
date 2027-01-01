import Avatar from "@heartdapp/avatar";

// Gold, cyan, mint, rose and violet from palette.css. Hex, because the library picks a black or white face
// from it; styles.css swaps in the P3 versions. It pairs each color with the one three places on, so
// this order keeps cyan and mint apart.
const COLORS = ["#ffdb01", "#00eaff", "#00ff99", "#ff0f6f", "#8000ff"];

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
      className="avatar"
      variant="beam"
      colors={COLORS}
      name={address.toLowerCase()}
      size={size}
      square
      aria-hidden="true"
    />
  );
}
