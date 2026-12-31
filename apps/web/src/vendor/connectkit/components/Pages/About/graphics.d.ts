// Patch: framer-motion 13 no longer re-exports EasingFunction; this is
// the exact definition motion-utils ships (`type EasingFunction = (v: number)
// => number`).
type EasingFunction = (v: number) => number;
export type Easing = [number, number, number, number] | 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'circIn' | 'circOut' | 'circInOut' | 'backIn' | 'backOut' | 'backInOut' | 'anticipate' | EasingFunction;
type Slide = {
    layoutId?: string;
    duration: number;
    ease: Easing;
};
export declare const SlideOne: ({ layoutId }: Slide) => import("react/jsx-runtime").JSX.Element;
export declare const SlideTwo: ({ layoutId }: Slide) => import("react/jsx-runtime").JSX.Element;
export declare const SlideThree: ({ layoutId }: Slide) => import("react/jsx-runtime").JSX.Element;
export {};
