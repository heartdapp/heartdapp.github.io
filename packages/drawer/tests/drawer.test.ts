import {
  type ComponentProps,
  type CSSProperties,
  createElement,
  Fragment,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  acquireScrollLock,
  CLOSE_DURATION_MS,
  Close,
  Content,
  computeDismissDuration,
  computeDragOffset,
  computeOverlayOpacity,
  computeVelocity,
  createScrollLockManager,
  DEFAULT_DISMISS_THRESHOLD,
  DEFAULT_VELOCITY_THRESHOLD,
  type DragTargetNodeLike,
  Drawer,
  type FocusableNodeLike,
  findScrollableAncestor,
  getFocusableElements,
  getScrollLockCount,
  Handle,
  isDragBlockedByElement,
  Overlay,
  Portal,
  parseTranslateYFromTransform,
  Root,
  releaseScrollLock,
  type ScrollableNodeLike,
  type ScrollLockTarget,
  shouldDismissDrag,
  Title,
  Trigger,
  transitionDrawerPhase,
} from "../src/index.js";

function CustomTriggerButton(props: ComponentProps<"button">) {
  return createElement(
    "button",
    {
      ...props,
      type: "button",
      className: [props.className, "connect-button"].filter(Boolean).join(" "),
      "aria-label": "Menu",
    },
    "Connect",
  );
}

describe("Drawer exports & API shape", () => {
  it("exposes all expected Drawer namespace and named component exports", () => {
    expect(Drawer.Root).toBe(Root);
    expect(Drawer.Trigger).toBe(Trigger);
    expect(Drawer.Portal).toBe(Portal);
    expect(Drawer.Overlay).toBe(Overlay);
    expect(Drawer.Content).toBe(Content);
    expect(Drawer.Handle).toBe(Handle);
    expect(Drawer.Title).toBe(Title);
    expect(Drawer.Close).toBe(Close);
  });

  it("throws a clear error when subcomponents render outside Drawer.Root", () => {
    expect(() =>
      renderToStaticMarkup(createElement(Drawer.Trigger, null, "Open")),
    ).toThrow("Drawer.Trigger must be used within Drawer.Root");
    expect(() =>
      renderToStaticMarkup(createElement(Drawer.Content, null, "Body")),
    ).toThrow("Drawer.Content must be used within Drawer.Root");
    expect(() =>
      renderToStaticMarkup(createElement(Drawer.Title, null, "Heading")),
    ).toThrow("Drawer.Title must be used within Drawer.Root");
    expect(() =>
      renderToStaticMarkup(createElement(Drawer.Close, null, "Close")),
    ).toThrow("Drawer.Close must be used within Drawer.Root");
    expect(() =>
      renderToStaticMarkup(createElement(Drawer.Overlay, null)),
    ).toThrow("Drawer.Overlay must be used within Drawer.Root");
    expect(() =>
      renderToStaticMarkup(createElement(Drawer.Portal, null, "Portal")),
    ).toThrow("Drawer.Portal must be used within Drawer.Root");
  });
});

describe("SSR rendering via renderToStaticMarkup", () => {
  it("returns null from Drawer.Portal on the server while keeping Drawer.Trigger rendered", () => {
    const html = renderToStaticMarkup(
      createElement(
        Drawer.Root,
        {
          open: true,
          autoFocus: true,
          repositionInputs: false,
          dismissible: true,
        },
        createElement(Drawer.Trigger, null, "Open Menu"),
        createElement(
          Drawer.Portal,
          null,
          createElement(Drawer.Overlay, { className: "drawer-overlay" }),
          createElement(
            Drawer.Content,
            { className: "drawer" },
            createElement(Drawer.Title, null, "Menu"),
          ),
        ),
      ),
    );

    expect(html).toContain("<button");
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-controls="');
    expect(html).toContain('data-state="open"');
    expect(html).toContain("Open Menu");
    // Portal must not attempt createPortal in Node SSR where document is undefined.
    expect(html).not.toContain("drawer-overlay");
    expect(html).not.toContain('role="dialog"');
  });

  it("clones props cleanly onto a custom trigger component when asChild is true", () => {
    const html = renderToStaticMarkup(
      createElement(
        Drawer.Root,
        { open: false },
        createElement(
          Drawer.Trigger,
          { asChild: true, className: "extra-trigger" },
          createElement(CustomTriggerButton),
        ),
      ),
    );

    // Only one button element is rendered (no nested <button><button>!).
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain("connect-button");
    expect(html).toContain("extra-trigger");
    expect(html).toContain('aria-label="Menu"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="');
    expect(html).toContain('data-state="closed"');
    expect(html).toContain("Connect");
  });

  it("merges className and style when asChild clones a native button directly", () => {
    const html = renderToStaticMarkup(
      createElement(
        Drawer.Root,
        { defaultOpen: true },
        createElement(
          Drawer.Trigger,
          {
            asChild: true,
            className: "slot-cls",
            style: { color: "red", opacity: 0.5 },
          },
          createElement(
            "button",
            {
              type: "button",
              className: "child-cls",
              style: { opacity: 1 },
            },
            "Launch",
          ),
        ),
      ),
    );

    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('class="slot-cls child-cls"');
    expect(html).toContain("color:red");
    expect(html).toContain("opacity:1");
    expect(html).toContain('aria-expanded="true"');
  });

  it("wires Drawer.Content aria-labelledby to Drawer.Title id and emits vaul data attributes", () => {
    const html = renderToStaticMarkup(
      createElement(
        Drawer.Root,
        { open: true, onOpenChange: () => {} },
        createElement(Drawer.Trigger, null, "Open"),
        createElement(Drawer.Overlay, { className: "drawer-overlay" }),
        createElement(
          Drawer.Content,
          {
            className: "drawer",
            "aria-describedby": undefined,
            style: { "--keyboard": "24px" } as CSSProperties,
            onCloseAutoFocus: () => {},
          },
          createElement(
            Fragment,
            null,
            createElement(Drawer.Handle),
            createElement(Drawer.Title, null, "Wallet Settings"),
            createElement(
              Drawer.Close,
              { className: "drawer-close", "aria-label": "Close" },
              "X",
            ),
          ),
        ),
      ),
    );

    // Match Trigger aria-controls -> Content id
    const controlsMatch = /aria-controls="([^"]+)"/.exec(html);
    const contentIdMatch =
      /role="dialog"[^>]*id="([^"]+)"|id="([^"]+)"[^>]*role="dialog"/.exec(
        html,
      );
    const contentId = contentIdMatch?.[1] ?? contentIdMatch?.[2];
    expect(controlsMatch?.[1]).toBeTruthy();
    expect(contentId).toBe(controlsMatch?.[1]);

    // Match Content aria-labelledby -> Title <h2 id="...">
    const labelledByMatch = /aria-labelledby="([^"]+)"/.exec(html);
    const titleIdMatch = /<h2[^>]*id="([^"]+)"[^>]*>Wallet Settings<\/h2>/.exec(
      html,
    );
    expect(labelledByMatch?.[1]).toBeTruthy();
    expect(titleIdMatch?.[1]).toBe(labelledByMatch?.[1]);

    // Content attributes
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('data-vaul-drawer=""');
    expect(html).toContain('data-drawer-content=""');
    expect(html).toContain('data-vaul-drawer-direction="bottom"');
    expect(html).toContain('data-state="open"');
    expect(html).toContain("--keyboard:24px");
    expect(html).not.toContain("aria-describedby=");

    // Overlay attributes
    expect(html).toContain('data-vaul-overlay=""');
    expect(html).toContain('data-drawer-overlay=""');
    expect(html).toContain('class="drawer-overlay"');

    // Handle attributes & hitarea
    expect(html).toContain('data-vaul-handle=""');
    expect(html).toContain('data-drawer-handle=""');
    expect(html).toContain('data-vaul-handle-hitarea=""');
    expect(html).toContain('aria-hidden="true"');

    // Close button
    expect(html).toContain('class="drawer-close"');
    expect(html).toContain('aria-label="Close"');
  });

  it("supports Drawer.Close with asChild", () => {
    const html = renderToStaticMarkup(
      createElement(
        Drawer.Root,
        { open: true },
        createElement(
          Drawer.Close,
          { asChild: true, className: "close-slot" },
          createElement(
            "button",
            { type: "button", className: "inner-close" },
            "Done",
          ),
        ),
      ),
    );

    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('class="close-slot inner-close"');
    expect(html).toContain("Done");
  });

  it("renders null for Overlay and Content when closed even without Drawer.Portal", () => {
    const html = renderToStaticMarkup(
      createElement(
        Drawer.Root,
        { open: false },
        createElement(Drawer.Trigger, null, "Open"),
        createElement(Drawer.Overlay, { className: "drawer-overlay" }),
        createElement(
          Drawer.Content,
          { className: "drawer" },
          createElement(Drawer.Title, null, "Hidden"),
        ),
      ),
    );

    expect(html).toContain("Open");
    expect(html).not.toContain("drawer-overlay");
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain("Hidden");
  });
});

describe("computeDragOffset (1:1 downward tracking & upward rubber-band)", () => {
  it("tracks downward drags 1:1 with zero distortion", () => {
    expect(computeDragOffset(0)).toBe(0);
    expect(computeDragOffset(1)).toBe(1);
    expect(computeDragOffset(42.5)).toBe(42.5);
    expect(computeDragOffset(350)).toBe(350);
  });

  it("rubber-band dampens upward drags monotonically without exceeding maxUpwardOffset", () => {
    const small = computeDragOffset(-10);
    const medium = computeDragOffset(-100);
    const huge = computeDragOffset(-10_000);

    expect(small).toBeLessThan(0);
    expect(small).toBeGreaterThan(-10);
    expect(medium).toBeLessThan(small);
    expect(huge).toBeLessThan(medium);
    expect(huge).toBeGreaterThan(-48);
  });

  it("handles custom damping/limit and non-finite inputs safely", () => {
    expect(computeDragOffset(Number.NaN)).toBe(0);
    expect(computeDragOffset(Number.POSITIVE_INFINITY)).toBe(0);
    expect(computeDragOffset(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(computeDragOffset(-50, { damping: 0 })).toBe(0);
    expect(computeDragOffset(-50, { maxUpwardOffset: 0 })).toBe(0);
    expect(
      computeDragOffset(-1000, { damping: 0.5, maxUpwardOffset: 24 }),
    ).toBeGreaterThan(-24);
  });
});

describe("shouldDismissDrag (35% height threshold & 0.45 px/ms flick)", () => {
  it("exports expected default thresholds", () => {
    expect(DEFAULT_DISMISS_THRESHOLD).toBe(0.35);
    expect(DEFAULT_VELOCITY_THRESHOLD).toBe(0.45);
  });

  it("dismisses when dragged past 35% of drawer height", () => {
    expect(shouldDismissDrag({ offset: 141, velocity: 0, height: 400 })).toBe(
      true,
    );
    expect(shouldDismissDrag({ offset: 140, velocity: 0, height: 400 })).toBe(
      false,
    );
    expect(shouldDismissDrag({ offset: 100, velocity: 0.2, height: 400 })).toBe(
      false,
    );
  });

  it("dismisses on fast downward flick above 0.45 px/ms even for short distances", () => {
    expect(shouldDismissDrag({ offset: 25, velocity: 0.46, height: 400 })).toBe(
      true,
    );
    expect(shouldDismissDrag({ offset: 25, velocity: 0.45, height: 400 })).toBe(
      false,
    );
    expect(shouldDismissDrag({ offset: 12, velocity: 0.9, height: 600 })).toBe(
      true,
    );
  });

  it("never dismisses upward or zero drags, and cancels on strong upward flick", () => {
    expect(shouldDismissDrag({ offset: 0, velocity: 1.2, height: 400 })).toBe(
      false,
    );
    expect(shouldDismissDrag({ offset: -20, velocity: 1.2, height: 400 })).toBe(
      false,
    );
    // Dragged past 35% then flicked sharply upward -> keep open.
    expect(
      shouldDismissDrag({ offset: 220, velocity: -0.6, height: 400 }),
    ).toBe(false);
    // Minor negative jitter on release still dismisses past 35%.
    expect(
      shouldDismissDrag({ offset: 220, velocity: -0.05, height: 400 }),
    ).toBe(true);
  });

  it("handles zero/non-finite heights and offsets safely", () => {
    expect(shouldDismissDrag({ offset: 50, velocity: 0, height: 0 })).toBe(
      false,
    );
    expect(shouldDismissDrag({ offset: 50, velocity: 0.6, height: 0 })).toBe(
      true,
    );
    expect(
      shouldDismissDrag({ offset: Number.NaN, velocity: 1, height: 400 }),
    ).toBe(false);
  });
});

describe("linked overlay opacity, velocity, dismiss duration & transform parsing", () => {
  it("maps overlay opacity linearly from 1 at rest to 0 at full drawer height", () => {
    expect(computeOverlayOpacity(0, 400)).toBe(1);
    expect(computeOverlayOpacity(-30, 400)).toBe(1);
    expect(computeOverlayOpacity(200, 400)).toBe(0.5);
    expect(computeOverlayOpacity(400, 400)).toBe(0);
    expect(computeOverlayOpacity(600, 400)).toBe(0);
    expect(computeOverlayOpacity(100, 0)).toBe(1);
  });

  it("computes rolling pointer velocity over the last 100ms window", () => {
    expect(computeVelocity([])).toBe(0);
    expect(computeVelocity([{ y: 10, time: 100 }])).toBe(0);
    expect(
      computeVelocity([
        { y: 0, time: 100 },
        { y: 50, time: 150 },
        { y: 100, time: 200 },
      ]),
    ).toBeCloseTo(1.0);
    // Older samples beyond 100ms window are ignored.
    expect(
      computeVelocity([
        { y: 0, time: 0 },
        { y: 10, time: 250 },
        { y: 60, time: 300 },
      ]),
    ).toBeCloseTo(1.0);
    // Paused finger > 100ms before release has zero release velocity.
    expect(
      computeVelocity(
        [
          { y: 0, time: 100 },
          { y: 100, time: 150 },
        ],
        300,
      ),
    ).toBe(0);
  });

  it("scales dismiss duration smoothly from velocity and remaining travel", () => {
    expect(computeDismissDuration(0, 0, 400)).toBe(CLOSE_DURATION_MS);
    expect(computeDismissDuration(200, 2.0, 400)).toBe(140); // fast flick clamps to min
    expect(computeDismissDuration(200, 0.8, 400)).toBe(250);
    expect(computeDismissDuration(400, 0.1, 400)).toBe(140);
    expect(computeDismissDuration(100, 0, 0)).toBe(CLOSE_DURATION_MS);
  });

  it("parses translateY from 2D and 3D CSS transform matrices", () => {
    expect(parseTranslateYFromTransform("none")).toBe(0);
    expect(parseTranslateYFromTransform("")).toBe(0);
    expect(parseTranslateYFromTransform("matrix(1, 0, 0, 1, 0, 128.5)")).toBe(
      128.5,
    );
    expect(
      parseTranslateYFromTransform(
        "matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 212, 0, 1)",
      ),
    ).toBe(212);
    expect(parseTranslateYFromTransform("invalid")).toBe(0);
  });
});

describe("findScrollableAncestor & isDragBlockedByElement", () => {
  it("finds the nearest vertically scrollable ancestor inside the drawer boundary", () => {
    const drawerRoot: ScrollableNodeLike = {
      scrollTop: 0,
      scrollHeight: 600,
      clientHeight: 600,
      overflowY: "clip",
      parentElement: null,
    };
    const drawerBody: ScrollableNodeLike = {
      scrollTop: 40,
      scrollHeight: 900,
      clientHeight: 300,
      overflowY: "auto",
      parentElement: drawerRoot,
    };
    const listItem: ScrollableNodeLike = {
      scrollTop: 0,
      scrollHeight: 48,
      clientHeight: 48,
      overflowY: "visible",
      parentElement: drawerBody,
    };

    expect(findScrollableAncestor(listItem, drawerRoot)).toBe(drawerBody);
    expect(findScrollableAncestor(drawerRoot, drawerRoot)).toBeNull();
  });

  it("ignores containers with overflow auto/scroll that do not actually overflow", () => {
    const drawerRoot: ScrollableNodeLike = {
      scrollTop: 0,
      scrollHeight: 400,
      clientHeight: 400,
      overflowY: "clip",
      parentElement: null,
    };
    const shortBody: ScrollableNodeLike = {
      scrollTop: 0,
      scrollHeight: 200,
      clientHeight: 200,
      overflowY: "auto",
      parentElement: drawerRoot,
    };
    const child: ScrollableNodeLike = {
      scrollTop: 0,
      scrollHeight: 40,
      clientHeight: 40,
      overflowY: "visible",
      parentElement: shortBody,
    };

    expect(findScrollableAncestor(child, drawerRoot)).toBeNull();
  });

  it("blocks drag on data-vaul-no-drag, data-drawer-no-drag, and editable controls", () => {
    const makeNode = (
      opts: Partial<DragTargetNodeLike> & { attrs?: Record<string, string> },
    ): DragTargetNodeLike => ({
      tagName: opts.tagName ?? "DIV",
      parentElement: opts.parentElement ?? null,
      isContentEditable: opts.isContentEditable ?? false,
      getAttribute: (name: string) => opts.attrs?.[name] ?? null,
    });

    const root = makeNode({ tagName: "DIV" });
    const noDragWrapper = makeNode({
      attrs: { "data-vaul-no-drag": "" },
      parentElement: root,
    });
    const innerSpan = makeNode({
      tagName: "SPAN",
      parentElement: noDragWrapper,
    });
    const customNoDrag = makeNode({
      attrs: { "data-drawer-no-drag": "true" },
      parentElement: root,
    });
    const explicitFalse = makeNode({
      attrs: { "data-vaul-no-drag": "false" },
      parentElement: root,
    });
    const input = makeNode({ tagName: "INPUT", parentElement: root });
    const editable = makeNode({ isContentEditable: true, parentElement: root });
    const plainButton = makeNode({ tagName: "BUTTON", parentElement: root });

    expect(isDragBlockedByElement(innerSpan, root)).toBe(true);
    expect(isDragBlockedByElement(customNoDrag, root)).toBe(true);
    expect(isDragBlockedByElement(input, root)).toBe(true);
    expect(isDragBlockedByElement(editable, root)).toBe(true);
    expect(isDragBlockedByElement(explicitFalse, root)).toBe(false);
    expect(isDragBlockedByElement(plainButton, root)).toBe(false);
  });
});

describe("getFocusableElements (focus trap helper)", () => {
  it("returns only visible, enabled, non-inert focusable elements", () => {
    const activeButton: FocusableNodeLike = { tabIndex: 0 };
    const link: FocusableNodeLike = { tabIndex: 0 };
    const disabledButton: FocusableNodeLike = { disabled: true, tabIndex: 0 };
    const hiddenEl: FocusableNodeLike = { hidden: true, tabIndex: 0 };
    const negativeTab: FocusableNodeLike = { tabIndex: -1 };
    const ariaHidden: FocusableNodeLike = {
      tabIndex: 0,
      getAttribute: (n) => (n === "aria-hidden" ? "true" : null),
    };
    const inertDirect: FocusableNodeLike = { inert: true, tabIndex: 0 };
    const inertDescendant: FocusableNodeLike = {
      tabIndex: 0,
      closest: (selector) => (selector === "[inert]" ? {} : null),
    };
    const displayNone: FocusableNodeLike = {
      tabIndex: 0,
      style: { display: "none" },
    };
    const visibilityHidden: FocusableNodeLike = {
      tabIndex: 0,
      style: { visibility: "hidden" },
    };

    const container = {
      querySelectorAll: () => [
        activeButton,
        disabledButton,
        hiddenEl,
        negativeTab,
        ariaHidden,
        inertDirect,
        inertDescendant,
        displayNone,
        visibilityHidden,
        link,
      ],
    };

    expect(getFocusableElements(container)).toEqual([activeButton, link]);
    expect(getFocusableElements(null)).toEqual([]);
  });
});

describe("scroll-lock reference counting", () => {
  it("locks once, preserves original overflow & paddingRight, and restores on final release", () => {
    const manager = createScrollLockManager();
    const body: ScrollLockTarget = {
      style: { overflow: "auto", paddingRight: "4px" },
    };

    expect(manager.count(body)).toBe(0);
    expect(manager.acquire(body, 15)).toBe(1);
    expect(body.style.overflow).toBe("hidden");
    expect(body.style.paddingRight).toBe("15px");

    // Second concurrent drawer increments count without overwriting saved overflow.
    expect(manager.acquire(body, 15)).toBe(2);
    expect(manager.count(body)).toBe(2);
    expect(body.style.overflow).toBe("hidden");

    // First release keeps body locked.
    expect(manager.release(body)).toBe(1);
    expect(body.style.overflow).toBe("hidden");

    // Final release restores original styles cleanly.
    expect(manager.release(body)).toBe(0);
    expect(body.style.overflow).toBe("auto");
    expect(body.style.paddingRight).toBe("4px");

    // Extra release is a safe no-op without underflow.
    expect(manager.release(body)).toBe(0);
    expect(manager.count(body)).toBe(0);
  });

  it("isolates multiple targets and exposes singleton helpers", () => {
    const targetA: ScrollLockTarget = { style: { overflow: "" } };
    const targetB: ScrollLockTarget = { style: { overflow: "scroll" } };

    expect(acquireScrollLock(targetA)).toBe(1);
    expect(acquireScrollLock(targetB)).toBe(1);
    expect(getScrollLockCount(targetA)).toBe(1);
    expect(targetA.style.overflow).toBe("hidden");
    expect(targetB.style.overflow).toBe("hidden");

    expect(releaseScrollLock(targetA)).toBe(0);
    expect(targetA.style.overflow).toBe("");
    expect(targetB.style.overflow).toBe("hidden");

    expect(releaseScrollLock(targetB)).toBe(0);
    expect(targetB.style.overflow).toBe("scroll");
  });
});

describe("transitionDrawerPhase (open/close/interrupt state machine)", () => {
  it("walks the normal closed -> entering -> open -> closing -> closed lifecycle", () => {
    let phase = transitionDrawerPhase("closed", "open");
    expect(phase).toBe("entering");

    phase = transitionDrawerPhase(phase, "enterFrame");
    expect(phase).toBe("open");

    phase = transitionDrawerPhase(phase, "close");
    expect(phase).toBe("closing");

    phase = transitionDrawerPhase(phase, "exitComplete");
    expect(phase).toBe("closed");
  });

  it("interrupts closing smoothly when reopened before exit finishes", () => {
    expect(transitionDrawerPhase("closing", "open")).toBe("open");
    // Stale exitComplete after reopening must NOT unmount the open drawer!
    expect(transitionDrawerPhase("open", "exitComplete")).toBe("open");
  });

  it("cancels entering cleanly if closed immediately, and keeps transitions idempotent", () => {
    expect(transitionDrawerPhase("entering", "close")).toBe("closing");
    expect(transitionDrawerPhase("closed", "close")).toBe("closed");
    expect(transitionDrawerPhase("closed", "enterFrame")).toBe("closed");
    expect(transitionDrawerPhase("closed", "exitComplete")).toBe("closed");
    expect(transitionDrawerPhase("open", "open")).toBe("open");
    expect(transitionDrawerPhase("closing", "close")).toBe("closing");
  });
});
