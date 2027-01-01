import type { SVGProps } from "react";
import { useId } from "react";

const SIZE = 36;

export const DEFAULT_COLORS = [
  "#92A1C6",
  "#146A7C",
  "#F0AB3D",
  "#C271B4",
  "#C20D90",
] as const;

export type AvatarVariant = "beam";

export interface BeamData {
  wrapperColor: string;
  faceColor: "#000000" | "#FFFFFF";
  backgroundColor: string;
  wrapperTranslateX: number;
  wrapperTranslateY: number;
  wrapperRotate: number;
  wrapperScale: number;
  isMouthOpen: boolean;
  isCircle: boolean;
  eyeSpread: number;
  mouthSpread: number;
  faceRotate: number;
  faceTranslateX: number;
  faceTranslateY: number;
}

export interface AvatarProps
  extends Omit<SVGProps<SVGSVGElement>, "name" | "title"> {
  name: string;
  colors?: readonly string[];
  size?: number | string;
  square?: boolean;
  variant?: AvatarVariant;
  className?: string;
  title?: boolean;
}

function hashCode(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    const character = name.charCodeAt(i);
    hash = ((hash << 5) - hash + character) | 0;
  }
  return Math.abs(hash);
}

function getDigit(num: number, position: number): number {
  return Math.floor((num / 10 ** position) % 10);
}

function getBoolean(num: number, position: number): boolean {
  return getDigit(num, position) % 2 === 0;
}

function getUnit(num: number, range: number, index?: number): number {
  const value = num % range;
  if (index && getDigit(num, index) % 2 === 0) {
    return value === 0 ? 0 : -value;
  }
  return value;
}

function getColor(
  num: number,
  colors: readonly string[],
  range: number,
): string {
  return colors[num % range] ?? DEFAULT_COLORS[0];
}

function getContrast(hexColor: string): "#000000" | "#FFFFFF" {
  let hex = hexColor.startsWith("#") ? hexColor.slice(1) : hexColor;
  if (hex.length === 3) {
    const r0 = hex[0] ?? "";
    const g0 = hex[1] ?? "";
    const b0 = hex[2] ?? "";
    hex = `${r0}${r0}${g0}${g0}${b0}${b0}`;
  }

  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;

  return yiq >= 128 ? "#000000" : "#FFFFFF";
}

/** Deterministically derives the colors and geometry for a beam avatar. */
export function generateBeamData(
  name: string,
  colors: readonly string[] = DEFAULT_COLORS,
): BeamData {
  const palette = colors.length > 0 ? colors : DEFAULT_COLORS;
  const numFromName = hashCode(name);
  const range = palette.length;
  const wrapperColor = getColor(numFromName, palette, range);
  const preTranslateX = getUnit(numFromName, 10, 1);
  const wrapperTranslateX =
    preTranslateX < 5 ? preTranslateX + SIZE / 9 : preTranslateX;
  const preTranslateY = getUnit(numFromName, 10, 2);
  const wrapperTranslateY =
    preTranslateY < 5 ? preTranslateY + SIZE / 9 : preTranslateY;

  return {
    wrapperColor,
    faceColor: getContrast(wrapperColor),
    backgroundColor: getColor(numFromName + 13, palette, range),
    wrapperTranslateX,
    wrapperTranslateY,
    wrapperRotate: getUnit(numFromName, 360),
    wrapperScale: 1 + getUnit(numFromName, SIZE / 12) / 10,
    isMouthOpen: getBoolean(numFromName, 2),
    isCircle: getBoolean(numFromName, 1),
    eyeSpread: getUnit(numFromName, 5),
    mouthSpread: getUnit(numFromName, 3),
    faceRotate: getUnit(numFromName, 10, 3),
    faceTranslateX:
      wrapperTranslateX > SIZE / 6
        ? wrapperTranslateX / 2
        : getUnit(numFromName, 8, 1),
    faceTranslateY:
      wrapperTranslateY > SIZE / 6
        ? wrapperTranslateY / 2
        : getUnit(numFromName, 7, 2),
  };
}

/** Deterministic SVG beam avatar with unique SSR-safe mask IDs. */
export function Avatar({
  name = "",
  colors = DEFAULT_COLORS,
  size = "40px",
  square = false,
  variant: _variant = "beam",
  title = false,
  className,
  ...svgProps
}: AvatarProps) {
  const data = generateBeamData(name, colors);
  const maskId = useId();

  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: Title is optional via the title prop; decorative callers pass aria-hidden="true".
    <svg
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      fill="none"
      role="img"
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      className={className}
      {...svgProps}
    >
      {title && <title>{name}</title>}
      <mask
        id={maskId}
        maskUnits="userSpaceOnUse"
        x={0}
        y={0}
        width={SIZE}
        height={SIZE}
      >
        <rect
          width={SIZE}
          height={SIZE}
          rx={square ? undefined : SIZE * 2}
          fill="#FFFFFF"
        />
      </mask>
      <g mask={`url(#${maskId})`}>
        <rect width={SIZE} height={SIZE} fill={data.backgroundColor} />
        <rect
          x={0}
          y={0}
          width={SIZE}
          height={SIZE}
          transform={`translate(${data.wrapperTranslateX} ${data.wrapperTranslateY}) rotate(${data.wrapperRotate} ${SIZE / 2} ${SIZE / 2}) scale(${data.wrapperScale})`}
          fill={data.wrapperColor}
          rx={data.isCircle ? SIZE : SIZE / 6}
        />
        <g
          transform={`translate(${data.faceTranslateX} ${data.faceTranslateY}) rotate(${data.faceRotate} ${SIZE / 2} ${SIZE / 2})`}
        >
          {data.isMouthOpen ? (
            <path
              d={`M15 ${19 + data.mouthSpread}c2 1 4 1 6 0`}
              stroke={data.faceColor}
              fill="none"
              strokeLinecap="round"
            />
          ) : (
            <path
              d={`M13,${19 + data.mouthSpread} a1,0.75 0 0,0 10,0`}
              fill={data.faceColor}
            />
          )}
          <rect
            x={14 - data.eyeSpread}
            y={14}
            width={1.5}
            height={2}
            rx={1}
            stroke="none"
            fill={data.faceColor}
          />
          <rect
            x={20 + data.eyeSpread}
            y={14}
            width={1.5}
            height={2}
            rx={1}
            stroke="none"
            fill={data.faceColor}
          />
        </g>
      </g>
    </svg>
  );
}

export default Avatar;
