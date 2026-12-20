import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Native from "./native";
import { parseCd, resolveCd } from "./terminal-cd";

const spawned: { command: string; dir: string; interactive: boolean }[] = [];
const written: [number, string][] = [];
const closed: number[] = [];
const folders = new Set(["", "src", "src/lib"]);
vi.mock("./native", async (orig) => {
  const real = await orig<typeof Native>();
  return {
    ...real,
    spawnProcess: vi.fn(async (_root: string, command: string, dir = "", interactive = false) => {
      spawned.push({ command, dir, interactive });
      return spawned.length;
    }),
    listDir: vi.fn(async (_root: string, dir: string) => {
      if (!folders.has(dir)) throw { code: "not_found", message: `not found: ${dir}` };
      return [];
    }),
    writeProcess: vi.fn(async (id: number, line: string) => {
      written.push([id, line]);
    }),
    closeProcessInput: vi.fn(async (id: number) => {
      closed.push(id);
      return true;
    }),
    killProcess: vi.fn(async () => true),
    onProcessEvents: vi.fn(async () => () => {}),
  };
});

const { useStudio, joinRoot } = await import("./store");
const { TerminalPanel } = await import("./TerminalPanel");

beforeEach(() => {
  spawned.length = 0;
  written.length = 0;
  closed.length = 0;
  useStudio.getState().openRoot({ path: "C:\\work\\app", name: "app", trusted: true });
});

describe("cd parsing", () => {
  it("recognises cd on its own only", () => {
    expect(parseCd("cd src")).toBe("src");
    expect(parseCd("CD /d ..\\lib")).toBe("..\\lib");
    expect(parseCd("cd")).toBe("");
    expect(parseCd("chdir src")).toBe("src");
    expect(parseCd("cd src && pnpm test")).toBeNull();
    expect(parseCd("cdk deploy")).toBeNull();
    expect(parseCd("echo cd")).toBeNull();
  });

  it("resolves inside the project and refuses to leave it", () => {
    expect(resolveCd("", "src/lib")).toEqual({ kind: "move", dir: "src/lib" });
    expect(resolveCd("src/lib", "..\\..")).toEqual({ kind: "move", dir: "" });
    expect(resolveCd("src", '"./lib/"')).toEqual({ kind: "move", dir: "src/lib" });
    expect(resolveCd("src", "")).toEqual({ kind: "print" });
    expect(resolveCd("", "..").kind).toBe("error");
    expect(resolveCd("src", "../..").kind).toBe("error");
    for (const abs of ["C:\\Windows", "/etc", "~"]) expect(resolveCd("", abs).kind).toBe("error");
    expect(joinRoot("C:\\work\\app", "src/lib")).toBe("C:\\work\\app\\src\\lib");
    expect(joinRoot("/home/a/app/", "src")).toBe("/home/a/app/src");
  });
});

describe("terminal", () => {
  it("keeps cd between commands and runs user commands there with input", async () => {
    const s = useStudio.getState();
    await s.run("cd src", "user");
    expect(useStudio.getState().cwd).toBe("src");
    await s.run("cd missing", "user");
    expect(useStudio.getState().cwd).toBe("src");
    expect(useStudio.getState().runs.at(-1)).toMatchObject({ exitCode: 1, output: "not found: src/missing\n" });
    await s.run("cd ../..", "user");
    expect(useStudio.getState().runs.at(-1)?.output).toMatch(/outside the project/);
    expect(spawned).toEqual([]);

    await s.run("pnpm test", "user");
    expect(spawned).toEqual([{ command: "pnpm test", dir: "src", interactive: true }]);
  });

  it("runs assistant commands at the root without input, and never treats them as cd", async () => {
    const s = useStudio.getState();
    await s.run("cd src", "user");
    await s.run("cd ..", "assistant");
    expect(spawned).toEqual([{ command: "cd ..", dir: "", interactive: false }]);
    expect(useStudio.getState().cwd).toBe("src");
    expect(useStudio.getState().runs.at(-1)?.acceptsInput).toBe(false);
  });

  it("sends typed lines to a running command and ends its input", async () => {
    await useStudio.getState().run("python ask.py", "user");
    render(<QueryClientProvider client={new QueryClient()}><TerminalPanel /></QueryClientProvider>);
    const input = screen.getByLabelText("Input for python ask.py");
    fireEvent.change(input, { target: { value: "Ada" } });
    fireEvent.submit(input);
    await act(async () => {});
    expect(written).toEqual([[1, "Ada"]]);
    expect(screen.getByText("Ada", { selector: "pre" })).toBeTruthy();

    fireEvent.keyDown(screen.getByLabelText("Input for python ask.py"), { key: "z", ctrlKey: true });
    await act(async () => {});
    expect(closed).toEqual([1]);
    expect(screen.queryByLabelText("Input for python ask.py")).toBeNull();

    act(() => useStudio.getState().finishRun(1, 0));
    expect(screen.getByText("exit 0")).toBeTruthy();
  });
});
