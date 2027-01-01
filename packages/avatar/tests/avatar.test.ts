import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import DefaultAvatar, {
  Avatar,
  DEFAULT_COLORS,
  generateBeamData,
} from "../src/index.js";

const HEART_COLORS = [
  "#ffdb01",
  "#00eaff",
  "#00ff99",
  "#ff0f6f",
  "#8000ff",
] as const;

describe("@heartdapp/avatar", () => {
  it("exports Avatar as both default and named export", () => {
    expect(DefaultAvatar).toBe(Avatar);
  });

  it("is deterministic for identical inputs and distinct across different addresses", () => {
    const first = renderToStaticMarkup(
      createElement(Avatar, {
        name: "0xd8da6bf26964af9d7eed9e03e53415d37aa96045",
        colors: HEART_COLORS,
        size: "100%",
        square: true,
        className: "avatar",
        "aria-hidden": "true",
      }),
    );
    const second = renderToStaticMarkup(
      createElement(Avatar, {
        name: "0xd8da6bf26964af9d7eed9e03e53415d37aa96045",
        colors: HEART_COLORS,
        size: "100%",
        square: true,
        className: "avatar",
        "aria-hidden": "true",
      }),
    );
    const other = renderToStaticMarkup(
      createElement(Avatar, {
        name: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
        colors: HEART_COLORS,
        size: "100%",
        square: true,
        className: "avatar",
        "aria-hidden": "true",
      }),
    );

    expect(first).toBe(second);
    expect(first).not.toBe(other);
  });

  it("matches boring-avatars@2.0.4 beam geometry and exact hex colors across Ethereum addresses", () => {
    // Golden outputs captured directly from boring-avatars@2.0.4 beam variant.
    const cases: Array<{
      address: string;
      expectedSvg: string;
      expectedData: ReturnType<typeof generateBeamData>;
    }> = [
      {
        address: "0x0000000000000000000000000000000000000000",
        expectedData: {
          wrapperColor: "#ffdb01",
          faceColor: "#000000",
          backgroundColor: "#ff0f6f",
          wrapperTranslateX: 4,
          wrapperTranslateY: 4,
          wrapperRotate: 280,
          wrapperScale: 1.1,
          isMouthOpen: true,
          isCircle: true,
          eyeSpread: 0,
          mouthSpread: 1,
          faceRotate: 0,
          faceTranslateX: 0,
          faceTranslateY: -4,
        },
        expectedSvg:
          '<svg viewBox="0 0 36 36" fill="none" role="img" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" class="avatar" aria-hidden="true"><mask id="_R_0_" maskUnits="userSpaceOnUse" x="0" y="0" width="36" height="36"><rect width="36" height="36" fill="#FFFFFF"></rect></mask><g mask="url(#_R_0_)"><rect width="36" height="36" fill="#ff0f6f"></rect><rect x="0" y="0" width="36" height="36" transform="translate(4 4) rotate(280 18 18) scale(1.1)" fill="#ffdb01" rx="36"></rect><g transform="translate(0 -4) rotate(0 18 18)"><path d="M15 20c2 1 4 1 6 0" stroke="#000000" fill="none" stroke-linecap="round"></path><rect x="14" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#000000"></rect><rect x="20" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#000000"></rect></g></g></svg>',
      },
      {
        address: "0xd8da6bf26964af9d7eed9e03e53415d37aa96045",
        expectedData: {
          wrapperColor: "#ffdb01",
          faceColor: "#000000",
          backgroundColor: "#ff0f6f",
          wrapperTranslateX: 5,
          wrapperTranslateY: -1,
          wrapperRotate: 215,
          wrapperScale: 1.2,
          isMouthOpen: true,
          isCircle: false,
          eyeSpread: 0,
          mouthSpread: 2,
          faceRotate: 5,
          faceTranslateX: 7,
          faceTranslateY: -6,
        },
        expectedSvg:
          '<svg viewBox="0 0 36 36" fill="none" role="img" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" class="avatar" aria-hidden="true"><mask id="_R_0_" maskUnits="userSpaceOnUse" x="0" y="0" width="36" height="36"><rect width="36" height="36" fill="#FFFFFF"></rect></mask><g mask="url(#_R_0_)"><rect width="36" height="36" fill="#ff0f6f"></rect><rect x="0" y="0" width="36" height="36" transform="translate(5 -1) rotate(215 18 18) scale(1.2)" fill="#ffdb01" rx="6"></rect><g transform="translate(7 -6) rotate(5 18 18)"><path d="M15 21c2 1 4 1 6 0" stroke="#000000" fill="none" stroke-linecap="round"></path><rect x="14" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#000000"></rect><rect x="20" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#000000"></rect></g></g></svg>',
      },
      {
        address: "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
        expectedData: {
          wrapperColor: "#00ff99",
          faceColor: "#000000",
          backgroundColor: "#ffdb01",
          wrapperTranslateX: 6,
          wrapperTranslateY: 2,
          wrapperRotate: 112,
          wrapperScale: 1.1,
          isMouthOpen: true,
          isCircle: false,
          eyeSpread: 2,
          mouthSpread: 1,
          faceRotate: -2,
          faceTranslateX: 0,
          faceTranslateY: -6,
        },
        expectedSvg:
          '<svg viewBox="0 0 36 36" fill="none" role="img" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" class="avatar" aria-hidden="true"><mask id="_R_0_" maskUnits="userSpaceOnUse" x="0" y="0" width="36" height="36"><rect width="36" height="36" fill="#FFFFFF"></rect></mask><g mask="url(#_R_0_)"><rect width="36" height="36" fill="#ffdb01"></rect><rect x="0" y="0" width="36" height="36" transform="translate(6 2) rotate(112 18 18) scale(1.1)" fill="#00ff99" rx="6"></rect><g transform="translate(0 -6) rotate(-2 18 18)"><path d="M15 20c2 1 4 1 6 0" stroke="#000000" fill="none" stroke-linecap="round"></path><rect x="12" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#000000"></rect><rect x="22" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#000000"></rect></g></g></svg>',
      },
      {
        address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
        expectedData: {
          wrapperColor: "#ff0f6f",
          faceColor: "#FFFFFF",
          backgroundColor: "#00eaff",
          wrapperTranslateX: 7,
          wrapperTranslateY: 7,
          wrapperRotate: 333,
          wrapperScale: 1,
          isMouthOpen: false,
          isCircle: false,
          eyeSpread: 3,
          mouthSpread: 0,
          faceRotate: -3,
          faceTranslateX: 3.5,
          faceTranslateY: 3.5,
        },
        expectedSvg:
          '<svg viewBox="0 0 36 36" fill="none" role="img" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" class="avatar" aria-hidden="true"><mask id="_R_0_" maskUnits="userSpaceOnUse" x="0" y="0" width="36" height="36"><rect width="36" height="36" fill="#FFFFFF"></rect></mask><g mask="url(#_R_0_)"><rect width="36" height="36" fill="#00eaff"></rect><rect x="0" y="0" width="36" height="36" transform="translate(7 7) rotate(333 18 18) scale(1)" fill="#ff0f6f" rx="6"></rect><g transform="translate(3.5 3.5) rotate(-3 18 18)"><path d="M13,19 a1,0.75 0 0,0 10,0" fill="#FFFFFF"></path><rect x="11" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#FFFFFF"></rect><rect x="23" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#FFFFFF"></rect></g></g></svg>',
      },
      {
        address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        expectedData: {
          wrapperColor: "#00eaff",
          faceColor: "#000000",
          backgroundColor: "#8000ff",
          wrapperTranslateX: 6,
          wrapperTranslateY: 6,
          wrapperRotate: 36,
          wrapperScale: 1,
          isMouthOpen: false,
          isCircle: false,
          eyeSpread: 1,
          mouthSpread: 0,
          faceRotate: 6,
          faceTranslateX: 4,
          faceTranslateY: 4,
        },
        expectedSvg:
          '<svg viewBox="0 0 36 36" fill="none" role="img" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" class="avatar" aria-hidden="true"><mask id="_R_0_" maskUnits="userSpaceOnUse" x="0" y="0" width="36" height="36"><rect width="36" height="36" fill="#FFFFFF"></rect></mask><g mask="url(#_R_0_)"><rect width="36" height="36" fill="#8000ff"></rect><rect x="0" y="0" width="36" height="36" transform="translate(6 6) rotate(36 18 18) scale(1)" fill="#00eaff" rx="6"></rect><g transform="translate(4 4) rotate(6 18 18)"><path d="M13,19 a1,0.75 0 0,0 10,0" fill="#000000"></path><rect x="13" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#000000"></rect><rect x="21" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#000000"></rect></g></g></svg>',
      },
      {
        address: "0x7a250d5630b4cf539739df2c5dacb4c659f2488d",
        expectedData: {
          wrapperColor: "#ff0f6f",
          faceColor: "#FFFFFF",
          backgroundColor: "#00eaff",
          wrapperTranslateX: 1,
          wrapperTranslateY: 1,
          wrapperRotate: 103,
          wrapperScale: 1.1,
          isMouthOpen: true,
          isCircle: true,
          eyeSpread: 3,
          mouthSpread: 1,
          faceRotate: 3,
          faceTranslateX: -7,
          faceTranslateY: -5,
        },
        expectedSvg:
          '<svg viewBox="0 0 36 36" fill="none" role="img" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" class="avatar" aria-hidden="true"><mask id="_R_0_" maskUnits="userSpaceOnUse" x="0" y="0" width="36" height="36"><rect width="36" height="36" fill="#FFFFFF"></rect></mask><g mask="url(#_R_0_)"><rect width="36" height="36" fill="#00eaff"></rect><rect x="0" y="0" width="36" height="36" transform="translate(1 1) rotate(103 18 18) scale(1.1)" fill="#ff0f6f" rx="36"></rect><g transform="translate(-7 -5) rotate(3 18 18)"><path d="M15 20c2 1 4 1 6 0" stroke="#FFFFFF" fill="none" stroke-linecap="round"></path><rect x="11" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#FFFFFF"></rect><rect x="23" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#FFFFFF"></rect></g></g></svg>',
      },
      {
        address: "0x8888888888888888888888888888888888888888",
        expectedData: {
          wrapperColor: "#8000ff",
          faceColor: "#FFFFFF",
          backgroundColor: "#00ff99",
          wrapperTranslateX: 0,
          wrapperTranslateY: 8,
          wrapperRotate: 144,
          wrapperScale: 1,
          isMouthOpen: false,
          isCircle: true,
          eyeSpread: 4,
          mouthSpread: 0,
          faceRotate: 4,
          faceTranslateX: 0,
          faceTranslateY: 4,
        },
        expectedSvg:
          '<svg viewBox="0 0 36 36" fill="none" role="img" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" class="avatar" aria-hidden="true"><mask id="_R_0_" maskUnits="userSpaceOnUse" x="0" y="0" width="36" height="36"><rect width="36" height="36" fill="#FFFFFF"></rect></mask><g mask="url(#_R_0_)"><rect width="36" height="36" fill="#00ff99"></rect><rect x="0" y="0" width="36" height="36" transform="translate(0 8) rotate(144 18 18) scale(1)" fill="#8000ff" rx="36"></rect><g transform="translate(0 4) rotate(4 18 18)"><path d="M13,19 a1,0.75 0 0,0 10,0" fill="#FFFFFF"></path><rect x="10" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#FFFFFF"></rect><rect x="24" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#FFFFFF"></rect></g></g></svg>',
      },
    ];

    for (const { address, expectedData, expectedSvg } of cases) {
      expect(generateBeamData(address, HEART_COLORS)).toEqual(expectedData);

      const rendered = renderToStaticMarkup(
        createElement(Avatar, {
          className: "avatar",
          variant: "beam",
          colors: HEART_COLORS,
          name: address,
          size: "100%",
          square: true,
          "aria-hidden": "true",
        }),
      );
      expect(rendered).toBe(expectedSvg);
    }
  });

  it("generates unique mask IDs when rendering multiple avatars in one tree", () => {
    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(Avatar, {
          name: "0x0000000000000000000000000000000000000000",
          colors: HEART_COLORS,
        }),
        createElement(Avatar, {
          name: "0x0000000000000000000000000000000000000000",
          colors: HEART_COLORS,
        }),
        createElement(Avatar, {
          name: "0xd8da6bf26964af9d7eed9e03e53415d37aa96045",
          colors: HEART_COLORS,
        }),
      ),
    );

    const maskIds = Array.from(
      html.matchAll(/<mask id="([^"]+)"/g),
      (m) => m[1],
    );
    const maskUrls = Array.from(
      html.matchAll(/<g mask="url\(#([^)]+)\)"/g),
      (m) => m[1],
    );

    expect(maskIds).toHaveLength(3);
    expect(new Set(maskIds).size).toBe(3);
    expect(maskUrls).toEqual(maskIds);
  });

  it("applies rounded mask by default and square mask when square is true", () => {
    const rounded = renderToStaticMarkup(
      createElement(Avatar, {
        name: "0xd8da6bf26964af9d7eed9e03e53415d37aa96045",
        colors: HEART_COLORS,
      }),
    );
    const squared = renderToStaticMarkup(
      createElement(Avatar, {
        name: "0xd8da6bf26964af9d7eed9e03e53415d37aa96045",
        colors: HEART_COLORS,
        square: true,
      }),
    );

    expect(rounded).toContain(
      '<rect width="36" height="36" rx="72" fill="#FFFFFF"></rect></mask>',
    );
    expect(squared).toContain(
      '<rect width="36" height="36" fill="#FFFFFF"></rect></mask>',
    );
  });

  it("selects #000000 or #FFFFFF face contrast based on wrapper color luminance", () => {
    expect(generateBeamData("any", ["#ffdb01"]).faceColor).toBe("#000000");
    expect(generateBeamData("any", ["#00eaff"]).faceColor).toBe("#000000");
    expect(generateBeamData("any", ["#00ff99"]).faceColor).toBe("#000000");
    expect(generateBeamData("any", ["#ffffff"]).faceColor).toBe("#000000");
    expect(generateBeamData("any", ["#fff"]).faceColor).toBe("#000000");
    expect(generateBeamData("any", ["#808080"]).faceColor).toBe("#000000");

    expect(generateBeamData("any", ["#ff0f6f"]).faceColor).toBe("#FFFFFF");
    expect(generateBeamData("any", ["#8000ff"]).faceColor).toBe("#FFFFFF");
    expect(generateBeamData("any", ["#000000"]).faceColor).toBe("#FFFFFF");
    expect(generateBeamData("any", ["#000"]).faceColor).toBe("#FFFFFF");
    expect(generateBeamData("any", ["#7f7f7f"]).faceColor).toBe("#FFFFFF");
    expect(generateBeamData("any", ["not-a-hex"]).faceColor).toBe("#FFFFFF");
  });

  it("handles empty and edge-case name and colors inputs safely", () => {
    const emptyNameData = generateBeamData("", HEART_COLORS);
    expect(emptyNameData.wrapperColor).toBe("#ffdb01");
    expect(emptyNameData.backgroundColor).toBe("#ff0f6f");
    expect(emptyNameData.faceColor).toBe("#000000");

    const emptyNameSvg = renderToStaticMarkup(
      createElement(Avatar, {
        name: "",
        colors: HEART_COLORS,
        size: "100%",
        square: true,
        className: "avatar",
        "aria-hidden": "true",
      }),
    );
    expect(emptyNameSvg).toBe(
      '<svg viewBox="0 0 36 36" fill="none" role="img" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" class="avatar" aria-hidden="true"><mask id="_R_0_" maskUnits="userSpaceOnUse" x="0" y="0" width="36" height="36"><rect width="36" height="36" fill="#FFFFFF"></rect></mask><g mask="url(#_R_0_)"><rect width="36" height="36" fill="#ff0f6f"></rect><rect x="0" y="0" width="36" height="36" transform="translate(4 4) rotate(0 18 18) scale(1)" fill="#ffdb01" rx="36"></rect><g transform="translate(0 0) rotate(0 18 18)"><path d="M15 19c2 1 4 1 6 0" stroke="#000000" fill="none" stroke-linecap="round"></path><rect x="14" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#000000"></rect><rect x="20" y="14" width="1.5" height="2" rx="1" stroke="none" fill="#000000"></rect></g></g></svg>',
    );

    // Empty colors array falls back safely to DEFAULT_COLORS instead of crashing.
    const emptyColorsData = generateBeamData("alice.eth", []);
    const defaultColorsData = generateBeamData("alice.eth");
    expect(emptyColorsData).toEqual(defaultColorsData);
    expect(DEFAULT_COLORS).toContain(emptyColorsData.wrapperColor);
    expect(DEFAULT_COLORS).toContain(emptyColorsData.backgroundColor);

    // Unicode / emoji and long names produce valid deterministic SVGs.
    const unicodeSvg = renderToStaticMarkup(
      createElement(Avatar, {
        name: "🦊 heartican — 日本語",
        colors: HEART_COLORS,
      }),
    );
    expect(unicodeSvg).toContain("<svg ");
    expect(unicodeSvg).not.toContain("NaN");

    const longNameSvg = renderToStaticMarkup(
      createElement(Avatar, { name: "a".repeat(2048), colors: HEART_COLORS }),
    );
    expect(longNameSvg).toContain("<svg ");
    expect(longNameSvg).not.toContain("NaN");
  });

  it("supports title, numeric/string size, SVGProps forwarding, and does not leak variant", () => {
    const html = renderToStaticMarkup(
      createElement(Avatar, {
        name: "vitalik.eth <script>",
        colors: HEART_COLORS,
        size: 48,
        variant: "beam",
        title: true,
        className: "custom-avatar",
        id: "wallet-avatar",
        focusable: "false",
        "aria-label": "Wallet avatar",
      }),
    );

    expect(html).toContain('width="48" height="48"');
    expect(html).toContain('class="custom-avatar"');
    expect(html).toContain('id="wallet-avatar"');
    expect(html).toContain('focusable="false"');
    expect(html).toContain('aria-label="Wallet avatar"');
    expect(html).toContain("<title>vitalik.eth &lt;script&gt;</title>");
    expect(html).not.toContain("variant=");
  });

  it("omits title by default and defaults size to 40px", () => {
    const html = renderToStaticMarkup(
      createElement(Avatar, { name: "0x1234", colors: HEART_COLORS }),
    );

    expect(html).toContain('width="40px" height="40px"');
    expect(html).not.toContain("<title>");
  });
});
