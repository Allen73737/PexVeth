import { afterEach } from "vitest";
import { cleanup, configure } from "@testing-library/react";

// Workspaces are lazy chunks; the first on-demand transform can exceed 1 s on low-spec machines.
configure({ asyncUtilTimeout: 15_000 });

// jsdom has no matchMedia; the theme hook needs it.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

// jsdom does not implement layout or scrolling.
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

afterEach(() => {
  cleanup();
  localStorage.clear();
});
