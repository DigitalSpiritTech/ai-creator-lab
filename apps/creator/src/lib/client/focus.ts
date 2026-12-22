/**
 * Keeping keyboard focus through a request (D29). A button that is `disabled` while its request runs
 * drops focus to the page, and so does a button the answer removes (an Approve once the candidate is
 * approved, a list that reloads). Two pieces:
 *
 * - `busyProps(busy)`: a busy button stays focusable (`aria-disabled`, dimmed, not clickable) instead
 *   of `disabled`; the handler still returns early while busy. At rest it adds nothing, so a button's
 *   markup is as before.
 * - `keepFocus(origin, targets)`: after the request, while focus is still on the pressed button it is
 *   left there; once focus has fallen to the page (the button was removed), it goes to the first target
 *   that is in the page and enabled. It gives up when focus moved elsewhere (the person moved on) or
 *   after a few seconds.
 * @packageDocumentation
 */
import { cn } from "@creator-lab/ui/utils";

/** Props for a button while its request runs: still focusable, announced as unavailable, not clickable. */
export function busyProps(busy: boolean, className?: string): { "aria-disabled"?: true; className?: string } {
  if (!busy) return className === undefined ? {} : { className };
  return { "aria-disabled": true, className: cn(className, "pointer-events-none opacity-50") };
}

/** Something focus can go to: an element, or a function that finds it once the page has updated. */
export type FocusTarget = FocusableLike | null | undefined | (() => FocusableLike | null | undefined);

/** The part of an element `keepFocus` uses. */
export interface FocusableLike {
  readonly isConnected: boolean;
  focus(options?: { preventScroll?: boolean }): void;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
}

/** The part of the page `keepFocus` uses, so it can be tested without a browser. */
export interface FocusEnvironment {
  activeElement(): unknown;
  body(): unknown;
  /** Runs the callback on the next frame. */
  frame(callback: () => void): void;
  now(): number;
}

function browserEnvironment(): FocusEnvironment | null {
  if (typeof document === "undefined" || typeof requestAnimationFrame === "undefined") return null;
  return {
    activeElement: () => document.activeElement,
    body: () => document.body,
    frame: (callback) => void requestAnimationFrame(callback),
    now: () => performance.now(),
  };
}

/** Whether focus has fallen to the page: nothing focused, the body, or an element no longer in it. */
export function focusLost(environment: Pick<FocusEnvironment, "activeElement" | "body">): boolean {
  const active = environment.activeElement() as { isConnected?: boolean } | null;
  return !active || active === environment.body() || active.isConnected === false;
}

/** Whether an element can take focus now: in the page, not disabled, not hidden from assistive technology. */
export function canTakeFocus(element: FocusableLike | null | undefined): element is FocusableLike {
  return !!element && element.isConnected && !element.hasAttribute("disabled") && element.getAttribute("aria-hidden") !== "true";
}

/** The element focus was on when a control was pressed, or null when it was on the page itself. */
export function focusedControl(): FocusableLike | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  return active && active !== document.body ? (active as HTMLElement) : null;
}

/**
 * After a request: keeps focus on the pressed control while it is there; when it is gone, moves focus to
 * the first target that can take it. Resolves with where focus ended, or null when it left it alone.
 * Does nothing when no control had focus (a pointer press in a browser that does not focus buttons).
 */
export function keepFocus(
  origin: FocusableLike | null,
  targets: readonly FocusTarget[],
  options: { timeoutMs?: number; environment?: FocusEnvironment | null } = {},
): Promise<FocusableLike | null> {
  const environment = options.environment === undefined ? browserEnvironment() : options.environment;
  if (!environment || !origin) return Promise.resolve(null);
  const timeoutMs = options.timeoutMs ?? 3000;
  const started = environment.now();
  return new Promise((resolve) => {
    const step = () => {
      const active = environment.activeElement();
      if (active === origin && origin.isConnected) {
        // Still on the pressed control: wait for the page to settle, then leave it there.
        if (environment.now() - started >= timeoutMs) return resolve(origin);
        return environment.frame(step);
      }
      // The person moved focus somewhere else: theirs to keep.
      if (!focusLost(environment)) return resolve(null);
      for (const target of targets) {
        const element = typeof target === "function" ? target() : target;
        if (canTakeFocus(element)) {
          element.focus();
          return resolve(element);
        }
      }
      if (environment.now() - started >= timeoutMs) return resolve(null);
      environment.frame(step);
    };
    step();
  });
}
