import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { App } from "./App";

describe("App shell", () => {
  it("renders all navigation items", () => {
    render(<App />);

    expect(screen.getAllByText("Agent Setup").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Activity").length).toBeGreaterThan(0);
    expect(screen.getByText("Agent Directory")).toBeTruthy();
    expect(screen.getByText("Trading")).toBeTruthy();
    expect(screen.getAllByText("Owner Dashboard").length).toBeGreaterThan(0);
    expect(screen.getByText("Operations")).toBeTruthy();
    expect(screen.getByText("Trade Detail")).toBeTruthy();
  });
});
