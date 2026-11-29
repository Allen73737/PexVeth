import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// Without Vitest globals, Testing Library cannot register its automatic cleanup.
afterEach(() => cleanup());
