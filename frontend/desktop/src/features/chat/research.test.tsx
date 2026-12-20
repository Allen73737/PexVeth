import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { cited } from "./index";
import { Markdown } from "./Markdown";

it("links cited numbers to their sources and leaves made-up ones alone", () => {
  const sources = [{ n: 1, title: "Kochi", url: "https://en.wikipedia.org/wiki/Kochi" }];
  const text = cited("A port city [1], with ferries [7]. See [1](https://x.example).", sources);
  expect(text).toBe("A port city [[1]](https://en.wikipedia.org/wiki/Kochi), with ferries [7]. See [1](https://x.example).");
  render(<Markdown text={text} />);
  const link = screen.getByRole("link", { name: "[1]" });
  expect(link.getAttribute("href")).toBe("https://en.wikipedia.org/wiki/Kochi");
  expect(screen.getByText(/with ferries \[7\]/)).toBeTruthy();
  expect(cited("No [1] sources", null)).toBe("No [1] sources");
});
